import {
  Body, Controller, Delete, Get, Injectable, Module, Param, Patch, Post, Query, UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { PodcastAudioController } from './podcast-audio';
import { patchOf } from '../common/zod-patch';
import { SupabaseService } from '../common/supabase.service';
import { AuthGuard, CurrentUser, type AuthUser } from '../common/auth.guard';
import { many, none, one, orIlike } from '../common/crud';

const itemType = z.enum(['book', 'podcast', 'article', 'note']);

const bookDetails = z.object({
  total_pages: z.number().int().positive().optional(),
  current_page: z.number().int().min(0).optional(),
  is_physical: z.boolean().optional(),
  pdf_filename: z.string().max(300).optional(),
  pdf_storage: z.enum(['device', 'sync']).optional(),
  pdf_json_path: z.string().max(500).optional(),
  sync_status: z.enum(['local', 'synced', 'uploading', 'pending']).optional(),
  file_size_bytes: z.number().int().nonnegative().optional(),
});
const podcastDetails = z.object({
  youtube_url: z.string().url().max(500).optional(),
  channel: z.string().max(200).optional(),
  episode_title: z.string().max(300).optional(),
  duration_seconds: z.number().int().nonnegative().optional(),
  current_time_seconds: z.number().int().nonnegative().optional(),
  playback_speed: z.number().min(0.25).max(4).optional(),
});
const articleDetails = z.object({
  source_url: z.string().url().max(500).optional(),
  author: z.string().max(200).optional(),
  read_time_minutes: z.number().int().nonnegative().optional(),
  content_ref: z.string().max(500).optional(),
});
const noteDetails = z.object({ body: z.string().max(100_000).optional() });

const createItem = z.object({
  type: itemType,
  title: z.string().min(1).max(300),
  creator: z.string().max(200).optional(),
  status: z.enum(['in_progress', 'completed', 'want', 'favorite']).default('want'),
  progress: z.number().int().min(0).max(100).default(0),
  cover_url: z.string().max(1000).optional(),
  tone: z.string().max(40).optional(),
  details: z.record(z.string(), z.unknown()).optional(),
});

const patchItem = patchOf(createItem)
  .omit({ type: true })
  .extend({
    /**
     * When the client recorded the reading/listening position it is sending.
     * An offline device can deliver its queue hours later; a position older
     * than the one already stored (another device read further since) must
     * not overwrite it. The comparison and update are atomic (migration 0038).
     */
    position_at: z.string().datetime().optional(),
  });

/**
 * Last-writer-wins on the position, by the time it was *recorded* on the
 * device, not the time it arrived. Pure; unit-tested.
 */
export function isStalePosition(stored: string | null | undefined, incoming: string | undefined): boolean {
  if (!stored || !incoming) return false;
  const a = Date.parse(stored);
  const b = Date.parse(incoming);
  return Number.isFinite(a) && Number.isFinite(b) && b < a;
}

const SELECT = '*, book_details(*), podcast_details(*), article_details(*), note_details(*)';

function parseDetails(type: z.infer<typeof itemType>, raw: unknown) {
  if (raw === undefined) return undefined;
  switch (type) {
    case 'book': return bookDetails.parse(raw);
    case 'podcast': return podcastDetails.parse(raw);
    case 'article': return articleDetails.parse(raw);
    case 'note': return noteDetails.parse(raw);
  }
}

@Injectable()
export class LibraryService {
  constructor(private readonly supabase: SupabaseService) {}

  async list(user: AuthUser, filters: { type?: string; status?: string; q?: string }) {
    const db = this.supabase.forUser(user.token);
    let q = db.from('library_items').select(SELECT).order('accessed_at', { ascending: false, nullsFirst: false });
    if (filters.type) q = q.eq('type', filters.type);
    if (filters.status) q = q.eq('status', filters.status);
    if (filters.q) q = q.or(orIlike(filters.q, ['title', 'creator']));
    return many(await q);
  }

  async get(user: AuthUser, id: string) {
    const db = this.supabase.forUser(user.token);
    return one(await db.from('library_items').select(SELECT).eq('id', id).maybeSingle());
  }

  async create(user: AuthUser, input: z.infer<typeof createItem>) {
    const db = this.supabase.forUser(user.token);
    const { details, ...item } = input;
    // Validate before writing; parent + subtype are one DB transaction.
    const parsed = parseDetails(input.type, details ?? {});
    const id = one<string>(await db.rpc('mypro_create_library_item', {
      p_item: item, p_details: parsed ?? {},
    }));
    return this.get(user, id);
  }

  async update(user: AuthUser, id: string, input: z.infer<typeof patchItem>) {
    const db = this.supabase.forUser(user.token);
    const existing = (await this.get(user, id)) as { type: z.infer<typeof itemType> };
    const { details, position_at, ...item } = input;
    const parsed = parseDetails(existing.type, details);
    // The database locks the item before comparing the offline timestamp.
    one<string>(await db.rpc('mypro_patch_library_item', {
      p_id: id, p_item: item, p_details: parsed ?? null, p_position_at: position_at ?? null,
    }));
    return this.get(user, id);
  }

  async remove(user: AuthUser, id: string) {
    const db = this.supabase.forUser(user.token);
    return none(await db.from('library_items').delete().eq('id', id));
  }

  // ---- collections ----
  async collections(user: AuthUser) {
    const db = this.supabase.forUser(user.token);
    return many(
      await db
        .from('collections')
        .select('*, collection_items(library_item_id)')
        .order('sort_order'),
    );
  }

  async createCollection(user: AuthUser, name: string, sortOrder: number) {
    const db = this.supabase.forUser(user.token);
    return one(
      await db
        .from('collections')
        .insert({ user_id: user.id, name, sort_order: sortOrder })
        .select('*')
        .single(),
    );
  }

  async renameCollection(user: AuthUser, id: string, patch: { name?: string; sort_order?: number }) {
    const db = this.supabase.forUser(user.token);
    return one(await db.from('collections').update(patch).eq('id', id).select('*').single());
  }

  async deleteCollection(user: AuthUser, id: string) {
    const db = this.supabase.forUser(user.token);
    return none(await db.from('collections').delete().eq('id', id));
  }

  async addToCollection(user: AuthUser, collectionId: string, itemId: string) {
    const db = this.supabase.forUser(user.token);
    return none(
      await db
        .from('collection_items')
        .upsert({ collection_id: collectionId, library_item_id: itemId }),
    );
  }

  async removeFromCollection(user: AuthUser, collectionId: string, itemId: string) {
    const db = this.supabase.forUser(user.token);
    return none(
      await db
        .from('collection_items')
        .delete()
        .eq('collection_id', collectionId)
        .eq('library_item_id', itemId),
    );
  }
}

@Controller('library')
@UseGuards(AuthGuard)
export class LibraryController {
  constructor(private readonly library: LibraryService) {}

  @Get()
  list(
    @CurrentUser() user: AuthUser,
    @Query('type') type?: string,
    @Query('status') status?: string,
    @Query('q') q?: string,
  ) {
    return this.library.list(user, { type, status, q });
  }

  @Post()
  create(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    return this.library.create(user, createItem.parse(body));
  }

  @Get(':id')
  get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.library.get(user, id);
  }

  @Patch(':id')
  update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.library.update(user, id, patchItem.parse(body));
  }

  @Delete(':id')
  remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.library.remove(user, id);
  }
}

@Controller('collections')
@UseGuards(AuthGuard)
export class CollectionsController {
  constructor(private readonly library: LibraryService) {}

  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.library.collections(user);
  }

  @Post()
  create(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    const { name, sort_order } = z
      .object({ name: z.string().min(1).max(120), sort_order: z.number().int().default(0) })
      .parse(body);
    return this.library.createCollection(user, name, sort_order);
  }

  @Patch(':id')
  rename(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    const patch = z
      .object({ name: z.string().min(1).max(120).optional(), sort_order: z.number().int().optional() })
      .parse(body);
    return this.library.renameCollection(user, id, patch);
  }

  @Delete(':id')
  remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.library.deleteCollection(user, id);
  }

  @Post(':id/items/:itemId')
  add(@CurrentUser() user: AuthUser, @Param('id') id: string, @Param('itemId') itemId: string) {
    return this.library.addToCollection(user, id, itemId);
  }

  @Delete(':id/items/:itemId')
  drop(@CurrentUser() user: AuthUser, @Param('id') id: string, @Param('itemId') itemId: string) {
    return this.library.removeFromCollection(user, id, itemId);
  }
}

@Module({
  controllers: [LibraryController, CollectionsController, PodcastAudioController],
  providers: [LibraryService],
})
export class LibraryModule {}
