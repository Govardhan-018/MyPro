import {
  BadRequestException, ConflictException, Body, Controller, Delete, Get, Injectable, Module, Param, Patch, Post,
  Query, ServiceUnavailableException, UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { patchOf } from '../common/zod-patch';
import { SupabaseService } from '../common/supabase.service';
import { AuthGuard, CurrentUser, type AuthUser } from '../common/auth.guard';
import { many, none, one } from '../common/crud';

const offlineAnnotation = z.discriminatedUnion('action', [
  z.object({ action:z.literal('edit'), expected:z.string().datetime({offset:true}), body:z.string().max(50_000) }).strict(),
  z.object({ action:z.literal('delete'), expected:z.string().datetime({offset:true}) }).strict(),
]);
const annotationKind = z.enum(['note', 'quote', 'summary', 'question', 'highlight']);

/**
 * A client-generated id, so a create retried by the offline outbox (the first
 * attempt may have landed before the connection dropped) is recognised as the
 * same row instead of inserted twice.
 */
const clientId = z.string().uuid().optional();

const createAnnotation = z.object({
  id: clientId,
  kind: annotationKind,
  page: z.number().int().min(0).optional(),
  paragraph: z.number().int().min(0).optional(),
  anchor_text: z.string().max(10_000).optional(),
  playback_source: z.enum(['youtube', 'rss']).optional(),
  playback_source_id: z.string().max(1000).optional(),
  title: z.string().max(300).optional(),
  body: z.string().max(50_000).optional(),
  color: z.string().max(32).optional(),
  chapter: z.string().max(300).optional(),
  tags: z.array(z.string().min(1).max(60)).max(20).optional(),
});
const patchAnnotation = patchOf(createAnnotation.omit({ id: true }));

const createBookmark = z.object({
  id: clientId,
  page: z.number().int().min(0),
  title: z.string().max(300).optional(),
});

const sessionInput = z.object({
  id: clientId,
  started_at: z.string().datetime(),
  ended_at: z.string().datetime().optional(),
  start_page: z.number().int().optional(),
  end_page: z.number().int().optional(),
  start_seconds: z.number().int().optional(),
  end_seconds: z.number().int().optional(),
  notes: z.string().max(5000).optional(),
});
const listeningSessionInput = sessionInput.extend({
  playback_source: z.enum(['youtube','rss']).optional(),
  playback_source_id: z.string().max(1000).optional(),
});

/**
 * How far back `GET /reading/sessions` looks (Phase 14.4). Bounded both
 * ways: the stats need a few weeks, and an unbounded window is a full-table
 * read on every Library visit. Exported for tests.
 */
export const sessionsWindow = z.coerce.number().int().min(1).max(400).default(120);

/** The most rows one stats read returns — years of daily reading. */
export const SESSIONS_LIMIT = 5000;

/** A rollout may temporarily have the old schema or a stale PostgREST schema
 * cache. Only the two new provenance columns qualify; never hide other DB
 * failures (especially permissions). */
function missingPlaybackSourceColumns(error: { code?: string; message: string } | null): boolean {
  return Boolean(error && ['42703', 'PGRST204'].includes(error.code ?? '') &&
    /\bplayback_source(?:_id)?\b/i.test(error.message));
}

/**
 * Insert a row; if it carries an id that already exists (a retried offline
 * write whose first attempt succeeded), return the existing row instead of
 * failing or duplicating. Exported for tests.
 */
export async function insertOnce(
  db: ReturnType<SupabaseService['forUser']>,
  table: string,
  row: Record<string, unknown>,
): Promise<unknown> {
  const res = await db.from(table).insert(row).select('*').single();
  if ((row.playback_source !== undefined || row.playback_source_id !== undefined) &&
      missingPlaybackSourceColumns(res.error)) {
    // A 503 keeps this durable client operation queued; a 400 would discard
    // it. Never strip source identity and silently sync an ambiguous timestamp.
    throw new ServiceUnavailableException('Podcast timestamp sync needs migration 0043. Your device will retry.');
  }
  if (res.error && (res.error as { code?: string }).code === '23505' && row.id) {
    return one(await db.from(table).select('*').eq('id', row.id as string).maybeSingle());
  }
  return one(res);
}

@Injectable()
export class ReaderService {
  constructor(private readonly supabase: SupabaseService) {}

  // ---- annotations ----
  async listAnnotations(user: AuthUser, itemId: string) {
    const db = this.supabase.forUser(user.token);
    return many(
      await db
        .from('annotations')
        .select('*, annotation_tags(tag_id)')
        .eq('library_item_id', itemId)
        .order('page', { ascending: true }),
    );
  }

  async createAnnotation(user: AuthUser, itemId: string, input: z.infer<typeof createAnnotation>) {
    const db = this.supabase.forUser(user.token);
    const { tags, ...row } = input;
    const created = (await insertOnce(db, 'annotations', {
      ...row,
      user_id: user.id,
      library_item_id: itemId,
    })) as { id: string };
    if (tags?.length) await this.setTags(user, created.id, tags);
    return created;
  }

  async updateAnnotation(user: AuthUser, id: string, input: z.infer<typeof patchAnnotation>) {
    const db = this.supabase.forUser(user.token);
    const { tags, ...row } = input;
    if (Object.keys(row).length) none(await db.from('annotations').update(row).eq('id', id));
    if (tags) await this.setTags(user, id, tags);
    return one(await db.from('annotations').select('*').eq('id', id).maybeSingle());
  }

  async mutateOfflineAnnotation(user: AuthUser, id: string, input: z.infer<typeof offlineAnnotation>) {
    const db = this.supabase.forUser(user.token);
    const current = await db.from('annotations').select('*').eq('id',id).maybeSingle();
    if (current.error) throw new BadRequestException(current.error.message);
    if (!current.data) {
      if (input.action==='delete') return {id,deleted:true};
      throw new ConflictException('The annotation no longer exists.');
    }
    if (input.action==='edit' && current.data.body===input.body) return current.data;
    if (Date.parse(current.data.updated_at)!==Date.parse(input.expected)) throw new ConflictException('The annotation changed on another device.');
    const mutation = input.action==='delete'
      ? db.from('annotations').delete()
      : db.from('annotations').update({body:input.body});
    const res = await mutation.eq('id',id).eq('updated_at',input.expected).select('*').maybeSingle();
    if (res.error) throw new BadRequestException(res.error.message);
    if (!res.data) throw new ConflictException('The annotation changed during sync.');
    return input.action==='delete' ? {id,deleted:true} : res.data;
  }

  async deleteAnnotation(user: AuthUser, id: string) {
    const db = this.supabase.forUser(user.token);
    return none(await db.from('annotations').delete().eq('id', id));
  }

  /** Tags are a shared vocabulary; create missing ones, then rewrite the junction. */
  private async setTags(user: AuthUser, annotationId: string, names: string[]) {
    const db = this.supabase.forUser(user.token);
    const unique = [...new Set(names.map((n) => n.trim()).filter(Boolean))];
    const ids: string[] = [];
    for (const name of unique) {
      const existing = await db.from('tags').select('id').eq('name', name).maybeSingle();
      if (existing.data) {
        ids.push((existing.data as { id: string }).id);
      } else {
        const created = one(
          await db.from('tags').insert({ user_id: user.id, name }).select('id').single(),
        ) as { id: string };
        ids.push(created.id);
      }
    }
    await db.from('annotation_tags').delete().eq('annotation_id', annotationId);
    if (ids.length) {
      none(
        await db
          .from('annotation_tags')
          .insert(ids.map((tag_id) => ({ annotation_id: annotationId, tag_id }))),
      );
    }
  }

  // ---- bookmarks ----
  async listBookmarks(user: AuthUser, itemId: string) {
    const db = this.supabase.forUser(user.token);
    return many(
      await db.from('bookmarks').select('*').eq('library_item_id', itemId).order('page'),
    );
  }

  async createBookmark(user: AuthUser, itemId: string, input: z.infer<typeof createBookmark>) {
    const db = this.supabase.forUser(user.token);
    return one(
      await db
        .from('bookmarks')
        .upsert(
          { ...input, user_id: user.id, library_item_id: itemId },
          { onConflict: 'library_item_id,page' },
        )
        .select('*')
        .single(),
    );
  }

  async deleteBookmark(user: AuthUser, id: string) {
    const db = this.supabase.forUser(user.token);
    return none(await db.from('bookmarks').delete().eq('id', id));
  }

  // ---- sessions ----
  async addSession(
    user: AuthUser,
    itemId: string,
    table: 'reading_sessions' | 'listening_sessions',
    input: z.infer<typeof listeningSessionInput>,
  ) {
    const db = this.supabase.forUser(user.token);
    return insertOnce(db, table, { ...input, user_id: user.id, library_item_id: itemId });
  }

  /**
   * Your reading sessions over the last `days`, oldest first — the raw
   * material for the Library's reading stats. Aggregated on the client
   * (shared `computeReadingStats`), which knows the device's time zone and
   * already holds the book titles, so nothing is duplicated here.
   */
  async recentSessions(user: AuthUser, days: number, now = new Date()) {
    const db = this.supabase.forUser(user.token);
    const since = new Date(now.getTime() - days * 86_400_000).toISOString();
    return many(
      await db
        .from('reading_sessions')
        .select('id, library_item_id, started_at, ended_at, start_page, end_page')
        .gte('started_at', since)
        .order('started_at', { ascending: true })
        .limit(SESSIONS_LIMIT),
    );
  }

  /** Your listening sessions over the last `days`, oldest first — the
   *  Library's week/month "Listened" ring. Same bounds as reading. */
  async recentListening(user: AuthUser, days: number, now = new Date()) {
    const db = this.supabase.forUser(user.token);
    const since = new Date(now.getTime() - days * 86_400_000).toISOString();
    const base = 'id, library_item_id, started_at, ended_at, start_seconds, end_seconds';
    const query = (columns: string) => db
        .from('listening_sessions')
        .select(columns)
        .gte('started_at', since)
        .order('started_at', { ascending: true })
        .limit(SESSIONS_LIMIT);
    const result = await query(base + ', playback_source, playback_source_id');
    return many(missingPlaybackSourceColumns(result.error) ? await query(base) : result);
  }

  // ---- knowledge (derived, never duplicated) ----
  async knowledge(user: AuthUser) {
    const db = this.supabase.forUser(user.token);
    // Continue serving existing Knowledge entries during a rolling migration.
    const fields = 'id, kind, page, chapter, title, body, anchor_text, color, created_at, updated_at';
    const relation = ', library_item_id, library_items(id, title, type, creator, cover_url)';
    const query = (columns: string) => db.from('annotations').select(columns).order('created_at', { ascending: false });
    const result = await query(fields + ', playback_source, playback_source_id' + relation);
    const annotations = many(missingPlaybackSourceColumns(result.error) ? await query(fields + relation) : result);
    const bookmarks = many(
      await db
        .from('bookmarks')
        .select('id, page, title, created_at, library_item_id, library_items(id, title, type, creator, cover_url)')
        .order('created_at', { ascending: false }),
    );
    return { annotations, bookmarks };
  }
}

@Controller('library/:itemId')
@UseGuards(AuthGuard)
export class ReaderItemController {
  constructor(private readonly reader: ReaderService) {}

  @Get('annotations')
  listAnnotations(@CurrentUser() user: AuthUser, @Param('itemId') itemId: string) {
    return this.reader.listAnnotations(user, itemId);
  }

  @Post('annotations')
  createAnnotation(
    @CurrentUser() user: AuthUser,
    @Param('itemId') itemId: string,
    @Body() body: unknown,
  ) {
    return this.reader.createAnnotation(user, itemId, createAnnotation.parse(body));
  }

  @Get('bookmarks')
  listBookmarks(@CurrentUser() user: AuthUser, @Param('itemId') itemId: string) {
    return this.reader.listBookmarks(user, itemId);
  }

  @Post('bookmarks')
  createBookmark(
    @CurrentUser() user: AuthUser,
    @Param('itemId') itemId: string,
    @Body() body: unknown,
  ) {
    return this.reader.createBookmark(user, itemId, createBookmark.parse(body));
  }

  @Post('reading-sessions')
  readingSession(
    @CurrentUser() user: AuthUser,
    @Param('itemId') itemId: string,
    @Body() body: unknown,
  ) {
    return this.reader.addSession(user, itemId, 'reading_sessions', sessionInput.parse(body));
  }

  @Post('listening-sessions')
  listeningSession(
    @CurrentUser() user: AuthUser,
    @Param('itemId') itemId: string,
    @Body() body: unknown,
  ) {
    return this.reader.addSession(user, itemId, 'listening_sessions', listeningSessionInput.parse(body));
  }
}

@Controller()
@UseGuards(AuthGuard)
export class ReaderController {
  constructor(private readonly reader: ReaderService) {}

  @Patch('annotations/:id')
  update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.reader.updateAnnotation(user, id, patchAnnotation.parse(body));
  }

  @Post('annotations/:id/offline')
  mutateOffline(@CurrentUser() user:AuthUser,@Param('id') id:string,@Body() body:unknown) {
    return this.reader.mutateOfflineAnnotation(user,z.string().uuid().parse(id),offlineAnnotation.parse(body));
  }

  @Delete('annotations/:id')
  remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.reader.deleteAnnotation(user, id);
  }

  @Delete('bookmarks/:id')
  removeBookmark(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.reader.deleteBookmark(user, id);
  }

  @Get('knowledge')
  knowledge(@CurrentUser() user: AuthUser) {
    return this.reader.knowledge(user);
  }

  @Get('reading/sessions')
  readingSessions(@CurrentUser() user: AuthUser, @Query('days') days?: string) {
    const parsed = sessionsWindow.safeParse(days === undefined || days === '' ? undefined : days);
    if (!parsed.success) throw new BadRequestException('days must be a whole number from 1 to 400');
    return this.reader.recentSessions(user, parsed.data);
  }

  @Get('listening/sessions')
  listeningSessions(@CurrentUser() user: AuthUser, @Query('days') days?: string) {
    const parsed = sessionsWindow.safeParse(days === undefined || days === '' ? undefined : days);
    if (!parsed.success) throw new BadRequestException('days must be a whole number from 1 to 400');
    return this.reader.recentListening(user, parsed.data);
  }
}

@Module({
  controllers: [ReaderItemController, ReaderController],
  providers: [ReaderService],
})
export class ReaderModule {}
