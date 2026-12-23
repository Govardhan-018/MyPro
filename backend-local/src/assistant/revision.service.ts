import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { createHash } from 'crypto';
import { SupabaseService } from '../common/supabase.service';
import type { AuthUser } from '../common/auth.guard';
import { LlmService } from '../llm/llm.service';
import { env } from '../config/env';
import {
  composeRevisionEssay,
  revisionContentHash,
  revisionWordCount,
  REVISION_FORMAT_VERSION,
  type RevisionCheckpoint,
  type RevisionModelRequest,
  type RevisionSourceUnit,
} from './revision-composer';

type SourceType = 'book' | 'podcast';

interface AnnotationRow {
  id: string;
  kind: string;
  page: number | null;
  paragraph: number | null;
  anchor_text: string | null;
  title: string | null;
  body: string | null;
  chapter: string | null;
  created_at: string;
  updated_at: string;
  annotation_tags?: Array<{ tags?: { name?: string } | Array<{ name?: string }> | null }>;
}

interface BookmarkRow {
  id: string;
  page: number;
  title: string | null;
  created_at: string;
}

interface RevisionRow {
  id: string;
  library_item_id: string;
  source_type: SourceType;
  content: string;
  source_fingerprint: string | null;
  pending_fingerprint?: string | null;
  processed_state: ProcessedState;
  processed_position: number;
  revision_version: number;
  generation_status: 'idle' | 'generating' | 'complete' | 'failed';
  generation_started_at?: string | null;
  generation_state?: RevisionCheckpoint | Record<string, never>;
  pending_content?: string | null;
  pending_content_hash?: string | null;
  content_hash?: string | null;
  source_manifest?: Record<string, unknown>;
  format_version?: number;
  last_error: string | null;
  last_successful_update_at: string | null;
}

interface ProcessedState {
  annotations?: Record<string, string>;
  bookmarks?: Record<string, string>;
  contentVersion?: string;
}

interface SourceSnapshot {
  itemId: string;
  type: SourceType;
  title: string;
  creator: string | null;
  position: number;
  contentVersion: string;
  pdfPath: string | null;
  annotations: AnnotationRow[];
  bookmarks: BookmarkRow[];
  state: ProcessedState;
  fingerprint: string;
}

const PDF_BUCKET = 'pdf-text';
// Matches the existing claim RPC's recovery window (migration 0031).
const GENERATION_LEASE_MS = 10 * 60 * 1000;
const NO_MATERIAL = 'There is not enough readable material to revise yet.';

const digest = (value: unknown): string =>
  createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');

function rowMap(rows: Array<{ id: string }>): Record<string, string> {
  return Object.fromEntries(rows.map((row) => [row.id, digest(row)]));
}

@Injectable()
export class RevisionService {
  private readonly logger = new Logger(RevisionService.name);
  private readonly inFlight = new Map<string, Promise<Record<string, unknown>>>();

  constructor(
    private readonly supabase: SupabaseService,
    private readonly llm: LlmService,
  ) {}

  async status(user: AuthUser, itemId: string) {
    const [snapshot, revision] = await Promise.all([
      this.snapshot(user, itemId),
      this.revisionRow(user, itemId),
    ]);
    const interrupted = revision?.generation_status === 'generating' &&
      !this.inFlight.has(`${user.id}:${itemId}`) &&
      Boolean(revision.generation_started_at) &&
      Date.now() - Date.parse(revision.generation_started_at!) >= GENERATION_LEASE_MS;
    return this.response(revision, snapshot, revision?.source_fingerprint !== snapshot.fingerprint, interrupted);
  }

  generate(user: AuthUser, itemId: string, force = false): Promise<Record<string, unknown>> {
    const key = `${user.id}:${itemId}`;
    const running = this.inFlight.get(key);
    if (running) return running;
    // Keep the in-process guard for the whole job, but acknowledge as soon as
    // the database claim succeeds. A long model pass must not hold an HTTP
    // request open (mobile connections and hosting proxies can drop it).
    let accept!: (result: Record<string, unknown>) => void;
    let reject!: (error: unknown) => void;
    const accepted = new Promise<Record<string, unknown>>((resolve, fail) => {
      accept = resolve;
      reject = fail;
    });
    this.inFlight.set(key, accepted);
    void this.generateOnce(user, itemId, force, accept).then(
      (result) => { this.inFlight.delete(key); accept(result); },
      (error) => { this.inFlight.delete(key); reject(error); },
    );
    return accepted;
  }

  private async generateOnce(
    user: AuthUser,
    itemId: string,
    force: boolean,
    accept: (result: Record<string, unknown>) => void,
  ): Promise<Record<string, unknown>> {
    const snapshot = await this.snapshot(user, itemId);
    const existing = await this.revisionRow(user, itemId);
    if (!force && existing?.content && existing.source_fingerprint === snapshot.fingerprint &&
      existing.generation_status !== 'failed' && existing.generation_status !== 'generating') {
      return this.response(existing, snapshot, false);
    }

    const podcastNotes = snapshot.annotations.filter((row) => row.kind === 'note' && (row.body || row.anchor_text));
    if (snapshot.type === 'podcast' && podcastNotes.length === 0) {
      return {
        revision: existing?.content ? this.publicRow(existing) : null,
        stale: Boolean(existing?.content),
        generating: false,
        empty_reason: 'Add a note to this podcast before creating a revision.',
      };
    }

    const db = this.supabase.forUser(user.token);
    const claim = await db.rpc('claim_library_revision_generation', {
      p_library_item_id: itemId,
      p_source_type: snapshot.type,
      p_fingerprint: snapshot.fingerprint,
    });
    if (claim.error) throw new BadRequestException(claim.error.message);
    if (!claim.data) {
      const current = await this.revisionRow(user, itemId);
      return this.response(current, snapshot, true);
    }

    // The claim timestamp doubles as a lease token. Checking it as well as
    // the fingerprint prevents an interrupted worker from writing over a
    // newer retry of the same source, even across a deployment/restart.
    const claimed = await this.revisionRow(user, itemId);
    if (!claimed?.generation_started_at || claimed.generation_status !== 'generating' ||
      claimed.pending_fingerprint !== snapshot.fingerprint) {
      return this.response(claimed, snapshot, true);
    }
    let lease = claimed.generation_started_at;
    accept({
      ...this.response(existing, snapshot, true),
      generating: true,
      generation_error: null,
      empty_reason: null,
    });

    try {
      // A forced refresh may have failed even though the old note has the
      // current fingerprint. Retry that full pass rather than returning the
      // unchanged old note or attempting an incremental pass over no changes.
      const refreshingSameSource = existing?.source_fingerprint === snapshot.fingerprint &&
        (existing.generation_status === 'failed' || existing.generation_status === 'generating');
      const full = force || refreshingSameSource || this.needsFullRegeneration(existing, snapshot);
      const units = await this.units(user, snapshot, existing, full);
      if (!units.length) {
        const empty = await db.from('library_revisions').update({
          generation_status: 'failed',
          pending_fingerprint: null,
          generation_started_at: null,
          last_error: NO_MATERIAL,
        }).eq('library_item_id', itemId)
          .eq('pending_fingerprint', snapshot.fingerprint)
          .eq('generation_started_at', lease).select('id').maybeSingle();
        if (empty.error) throw new Error(empty.error.message);
        if (!empty.data) return this.response(await this.revisionRow(user, itemId), snapshot, true);
        return {
          revision: existing?.content ? this.publicRow(existing) : null,
          stale: Boolean(existing?.content),
          generating: false,
          empty_reason: 'Read or mark a little more before creating a revision.',
        };
      }

      const composed = await composeRevisionEssay({
        source: {
          title: snapshot.title,
          creator: snapshot.creator,
          type: snapshot.type,
          position: snapshot.position,
        },
        units,
        fingerprint: snapshot.fingerprint,
        checkpoint: force ? undefined : existing?.generation_state,
        call: (request) => this.revisionModelCall(request),
        saveCheckpoint: async (generationState) => {
          const nextLease = new Date().toISOString();
          const saved = await db.from('library_revisions').update({
            generation_state: generationState,
            // A long book is still alive if its checkpoints are advancing.
            generation_started_at: nextLease,
          })
            .eq('library_item_id', itemId)
            .eq('generation_status', 'generating')
            .eq('pending_fingerprint', snapshot.fingerprint)
            .eq('generation_started_at', lease).select('id').maybeSingle();
          if (saved.error) throw new Error(`Could not save revision progress: ${saved.error.message}`);
          if (!saved.data) throw new Error('Revision generation claim expired');
          lease = nextLease;
        },
      });
      const content = composed.content.replace(/<script[\s\S]*?<\/script>/gi, '').trim();
      const contentHash = revisionContentHash(content);
      const sourceManifest = {
        hash: digest(units.map(({ label, text }) => ({ label, text }))),
        unit_count: units.length,
        character_count: units.reduce((total, unit) => total + unit.text.length, 0),
        coverage_position: snapshot.position,
        generated_words: revisionWordCount(content),
        target_words: composed.wordBudget,
        format: REVISION_FORMAT_VERSION,
      };

      // Stage the candidate separately so the previous successful note remains
      // visible until the complete candidate has been read back byte-for-byte.
      const staged = await db.from('library_revisions').update({
        pending_content: content,
        pending_content_hash: contentHash,
      })
        .eq('library_item_id', itemId)
        .eq('generation_status', 'generating')
        .eq('pending_fingerprint', snapshot.fingerprint)
        .eq('generation_started_at', lease)
        .select('id').maybeSingle();
      if (staged.error) throw new Error(staged.error.message);
      if (!staged.data) return this.response(await this.revisionRow(user, itemId), snapshot, true);

      const stagedRead = await this.revisionRow(user, itemId);
      if (
        stagedRead?.pending_content !== content ||
        stagedRead.pending_content_hash !== contentHash ||
        revisionContentHash(stagedRead.pending_content ?? '') !== contentHash
      ) throw new Error('The staged revision failed its database read-back check');

      const completed = await db.from('library_revisions').update({
        content,
        content_hash: contentHash,
        pending_content: null,
        pending_content_hash: null,
        source_fingerprint: snapshot.fingerprint,
        pending_fingerprint: null,
        processed_state: snapshot.state,
        processed_position: snapshot.position,
        revision_version: (existing?.revision_version ?? 0) + 1,
        format_version: REVISION_FORMAT_VERSION,
        source_manifest: sourceManifest,
        generation_status: 'complete',
        generation_state: {},
        generation_started_at: null,
        last_error: null,
        last_successful_update_at: new Date().toISOString(),
      })
        .eq('library_item_id', itemId)
        .eq('generation_status', 'generating')
        .eq('pending_fingerprint', snapshot.fingerprint)
        .eq('generation_started_at', lease)
        .select('id').maybeSingle();
      if (completed.error) throw new Error(completed.error.message);
      if (!completed.data) {
        // A stale worker lost its claim; never let it overwrite the winner.
        const current = await this.revisionRow(user, itemId);
        return this.response(current, snapshot, true);
      }
      const verified = await this.revisionRow(user, itemId);
      if (
        !verified ||
        verified.content !== content ||
        verified.content_hash !== contentHash ||
        verified.source_fingerprint !== snapshot.fingerprint ||
        verified.source_manifest?.hash !== sourceManifest.hash ||
        verified.source_manifest?.unit_count !== sourceManifest.unit_count ||
        verified.source_manifest?.character_count !== sourceManifest.character_count ||
        verified.generation_status !== 'complete'
      ) throw new Error('The completed revision failed its database read-back check');
      return this.response(verified, snapshot, false);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Revision generation failed';
      this.logger.warn(`revision ${itemId} failed: ${message}`);
      await db.from('library_revisions').update({
        generation_status: 'failed',
        pending_fingerprint: null,
        pending_content: null,
        pending_content_hash: null,
        generation_started_at: null,
        last_error: message.slice(0, 500),
      })
        .eq('library_item_id', itemId)
        .eq('pending_fingerprint', snapshot.fingerprint)
        .eq('generation_started_at', lease);
      throw new BadRequestException('The revision could not be updated. Your last saved revision is still safe.');
    }
  }

  private async snapshot(user: AuthUser, itemId: string): Promise<SourceSnapshot> {
    const db = this.supabase.forUser(user.token);
    const [itemResult, annotationsResult, bookmarksResult] = await Promise.all([
      db.from('library_items')
        .select('id, type, title, creator, updated_at, book_details(*), podcast_details(*)')
        .eq('id', itemId).maybeSingle(),
      db.from('annotations').select('id, kind, page, paragraph, anchor_text, title, body, chapter, created_at, updated_at, annotation_tags(tags(name))')
        .eq('library_item_id', itemId).order('page'),
      db.from('bookmarks').select('id, page, title, created_at')
        .eq('library_item_id', itemId).order('page'),
    ]);
    if (itemResult.error) throw new BadRequestException(itemResult.error.message);
    if (!itemResult.data) throw new NotFoundException('Source not found');
    const item = itemResult.data as Record<string, unknown>;
    if (item.type !== 'book' && item.type !== 'podcast') {
      throw new BadRequestException('Revisions are available for books and podcasts only');
    }
    if (annotationsResult.error) throw new BadRequestException(annotationsResult.error.message);
    if (bookmarksResult.error) throw new BadRequestException(bookmarksResult.error.message);

    const detailRaw = item.type === 'book' ? item.book_details : item.podcast_details;
    const detail = (Array.isArray(detailRaw) ? detailRaw[0] : detailRaw) as Record<string, unknown> | null;
    const allAnnotations = (annotationsResult.data ?? []) as AnnotationRow[];
    // Podcast revision state deliberately ignores every non-note annotation.
    const annotations = item.type === 'podcast'
      ? allAnnotations.filter((row) => row.kind === 'note')
      : allAnnotations;
    const bookmarks = (bookmarksResult.data ?? []) as BookmarkRow[];
    const position = item.type === 'book'
      ? Number(detail?.current_page ?? 0)
      : Number(detail?.current_time_seconds ?? 0);
    const contentVersion = item.type === 'book'
      ? String(detail?.last_synced_at ?? detail?.pdf_json_path ?? item.updated_at ?? '')
      : String(item.updated_at ?? '');
    const state: ProcessedState = {
      annotations: rowMap(annotations),
      bookmarks: rowMap(bookmarks),
      contentVersion,
    };
    // A format bump intentionally refreshes saved revisions when the reading
    // experience changes, even if the source itself did not.
    const fingerprint = digest({ type: item.type, position, state, format: REVISION_FORMAT_VERSION });
    return {
      itemId,
      type: item.type,
      title: String(item.title ?? 'Untitled'),
      creator: typeof item.creator === 'string' ? item.creator : null,
      position,
      contentVersion,
      pdfPath: item.type === 'book' && typeof detail?.pdf_json_path === 'string' ? detail.pdf_json_path : null,
      annotations,
      bookmarks,
      state,
      fingerprint,
    };
  }

  private async revisionRow(user: AuthUser, itemId: string): Promise<RevisionRow | null> {
    const result = await this.supabase.forUser(user.token).from('library_revisions')
      .select('*').eq('library_item_id', itemId).maybeSingle();
    if (result.error) {
      if (/does not exist|schema cache/i.test(result.error.message)) {
        throw new BadRequestException('Revision storage is not ready. Apply migration 0031 first.');
      }
      throw new BadRequestException(result.error.message);
    }
    return result.data as RevisionRow | null;
  }

  private needsFullRegeneration(existing: RevisionRow | null, snapshot: SourceSnapshot): boolean {
    if (!existing?.content) return true;
    if ((existing.format_version ?? 1) !== REVISION_FORMAT_VERSION) return true;
    const previous = existing.processed_state ?? {};
    if (previous.contentVersion !== snapshot.contentVersion) return true;
    const oldAnnotations = previous.annotations ?? {};
    const oldBookmarks = previous.bookmarks ?? {};
    if (Object.keys(oldAnnotations).some((id) => !snapshot.state.annotations?.[id])) return true;
    if (Object.keys(oldBookmarks).some((id) => !snapshot.state.bookmarks?.[id])) return true;
    return snapshot.position < existing.processed_position;
  }

  private async units(
    user: AuthUser,
    snapshot: SourceSnapshot,
    existing: RevisionRow | null,
    full: boolean,
  ): Promise<RevisionSourceUnit[]> {
    const previous = existing?.processed_state ?? {};
    const changedAnnotations = full
      ? snapshot.annotations
      : snapshot.annotations.filter((row) => previous.annotations?.[row.id] !== snapshot.state.annotations?.[row.id]);
    const changedBookmarks = full
      ? snapshot.bookmarks
      : snapshot.bookmarks.filter((row) => previous.bookmarks?.[row.id] !== snapshot.state.bookmarks?.[row.id]);
    const units: RevisionSourceUnit[] = [];
    if (!full && existing?.content) {
      units.push({ label: 'Previous saved revision', text: existing.content, priority: 10 });
    }
    for (const row of changedAnnotations) {
      if (snapshot.type === 'podcast' && row.kind !== 'note') continue;
      const text = [row.body, row.anchor_text].filter(Boolean).join('\nOriginal passage: ');
      if (!text) continue;
      units.push({
        label: `${row.kind.toUpperCase()}${row.chapter ? ` — ${row.chapter}` : ''} @ ${snapshot.type === 'book' ? `page ${row.page ?? 0}` : `${row.page ?? 0}s`}${this.tagLabel(row)}`,
        text,
        priority: 20,
      });
    }
    for (const row of changedBookmarks) {
      if (snapshot.type === 'book') {
        units.push({ label: `BOOKMARK — page ${row.page}`, text: row.title || `Saved page ${row.page}`, priority: 8 });
      }
    }
    if (snapshot.type === 'book') {
      // Keep a small look-back window so newly read material continues the
      // book's thread instead of beginning in a vacuum.
      const fromPage = full ? 1 : Math.max(1, (existing?.processed_position ?? 0) - 2);
      units.push(...await this.bookUnits(user, snapshot, fromPage));
    }
    // Order is meaningful: prior revision, personal annotations, bookmarks,
    // then current-book pages in reading order. No outside material is used.
    return units;
  }

  private tagLabel(row: AnnotationRow): string {
    const names = (row.annotation_tags ?? []).flatMap((link) => {
      const tags = link.tags;
      if (Array.isArray(tags)) return tags.map((tag) => tag.name).filter((name): name is string => Boolean(name));
      return tags?.name ? [tags.name] : [];
    });
    return names.length ? ` [${names.join(', ')}]` : '';
  }

  private async bookUnits(user: AuthUser, snapshot: SourceSnapshot, fromPage: number): Promise<RevisionSourceUnit[]> {
    if (!snapshot.pdfPath || snapshot.position < fromPage) return [];
    const storage = this.supabase.forUser(user.token).storage.from(PDF_BUCKET);
    const signed = await storage.createSignedUrl(snapshot.pdfPath, 300);
    if (signed.error || !signed.data?.signedUrl) {
      throw new Error(`Could not read the extracted book: ${signed.error?.message ?? 'signed URL missing'}`);
    }
    const response = await fetch(signed.data.signedUrl);
    if (!response.ok) throw new Error(`Could not read the extracted book (${response.status})`);
    const doc = await response.json() as {
      pages?: Record<string, { heading?: string; blocks?: Array<{ kind: string; text: string }>; paragraphs?: string[] }>;
    };
    const units: RevisionSourceUnit[] = [];
    const missingPages: number[] = [];
    for (let page = fromPage; page <= snapshot.position; page += 1) {
      const source = doc.pages?.[String(page)];
      if (!source) {
        missingPages.push(page);
        continue;
      }
      const blocks = source.blocks?.length
        ? source.blocks
        : (source.paragraphs ?? []).map((text) => ({ kind: 'paragraph', text }));
      for (const block of blocks) {
        if (!block.text?.trim()) continue;
        units.push({
          label: `${block.kind.toUpperCase()} — page ${page}${source.heading ? ` (${source.heading})` : ''}`,
          text: block.text.trim(),
          priority: block.kind === 'heading' || block.kind === 'subheading' ? 12 : 2,
        });
      }
    }
    if (missingPages.length) {
      const sample = missingPages.slice(0, 5).join(', ');
      throw new Error(`Extracted book is incomplete; missing page${missingPages.length === 1 ? '' : 's'} ${sample}${missingPages.length > 5 ? '…' : ''}`);
    }
    return units;
  }

  private async revisionModelCall(request: RevisionModelRequest): Promise<string> {
    const result = await this.llm.generate({
      model: env().REVISION_MODEL || env().ASSISTANT_MODEL,
      fallbackModels: env().REVISION_FALLBACK_MODEL,
      temperature: request.kind === 'section' ? 0.42 : 0.2,
      maxTokens: request.maxTokens,
      reasoningEffort: 'low',
      system: request.system,
      messages: [{ role: 'user', text: request.user }],
    });
    if (result.finishReason && !['stop', 'complete', 'end_turn', 'finished'].includes(result.finishReason)) {
      throw new Error(`Revision model stopped before completion (${result.finishReason})`);
    }
    return result.text;
  }

  private publicRow(row: RevisionRow) {
    return {
      id: row.id,
      source_id: row.library_item_id,
      source_type: row.source_type,
      content: row.content,
      version: row.revision_version,
      status: row.generation_status,
      last_error: row.last_error,
      updated_at: row.last_successful_update_at,
    };
  }

  private response(row: RevisionRow | null, snapshot: SourceSnapshot, stale: boolean, interrupted = false) {
    const failed = row?.generation_status === 'failed';
    const empty = failed && row?.last_error === NO_MATERIAL;
    const error = interrupted
      ? 'The previous generation was interrupted. Retry to resume your saved progress.'
      : failed && !empty
        ? /extracted book|missing page/i.test(row?.last_error ?? '')
          ? 'The extracted book text is not ready. Open the book and let it sync, then retry.'
          : 'The revision could not be completed. Retry to continue; your previous note is safe.'
        : null;
    return {
      revision: row?.content ? this.publicRow(row) : null,
      source: { id: snapshot.itemId, type: snapshot.type, title: snapshot.title, creator: snapshot.creator },
      stale,
      generating: row?.generation_status === 'generating' && !interrupted,
      empty_reason: empty ? 'Read or mark a little more before creating a revision.' : null,
      generation_error: error,
    };
  }
}
