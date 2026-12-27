import { Body, Controller, Get, Injectable, Module, Patch, Post, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { SupabaseService } from '../common/supabase.service';
import { env } from '../config/env';
import { AuthGuard, CurrentUser, type AuthUser } from '../common/auth.guard';
import { one } from '../common/crud';

const profilePatch = z.object({
  display_name: z.string().max(120).optional(),
  avatar_url: z.string().url().max(500).optional(),
  timezone: z.string().max(64).refine(zone=>{try{new Intl.DateTimeFormat('en',{timeZone:zone});return true;}catch{return false;}},'Invalid timezone').optional(),
  locale: z.string().max(16).optional(),
  color_mode: z.boolean().optional(),
});

@Injectable()
export class ProfileService {
  constructor(private readonly supabase: SupabaseService) {}

  async get(user: AuthUser) {
    const db = this.supabase.forUser(user.token);
    const res = await db.from('profiles').select('*').eq('user_id', user.id).maybeSingle();
    if (res.data) return res.data;
    return one(await db.from('profiles').insert({ user_id: user.id }).select('*').single());
  }

  async update(user: AuthUser, patch: z.infer<typeof profilePatch>) {
    const db = this.supabase.forUser(user.token);
    await this.get(user);
    return one(
      await db.from('profiles').update(patch).eq('user_id', user.id).select('*').single(),
    );
  }

  /**
   * What a client needs to open a Supabase Realtime socket for its own
   * notifications: the project URL and the *publishable* key.
   *
   * This is the one Supabase value a client ever receives, and deliberately
   * so — the publishable key is designed to be public, every table it can
   * reach is behind default-deny RLS, and the socket additionally carries the
   * caller's own JWT. Serving it here instead of baking it into the web and
   * Android bundles keeps the thin-client property: one configured URL, and
   * rotating the key needs no client release.
   */
  realtimeConfig() {
    const { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } = env();
    return { url: SUPABASE_URL, publishable_key: SUPABASE_PUBLISHABLE_KEY };
  }

  /**
   * The VAPID **public** key, for `pushManager.subscribe` (Phase 6.2).
   *
   * It is served rather than bundled for the same reason as the realtime
   * config: one configured URL per client, and rotating the key pair needs no
   * client release. A VAPID public key is meant to be public — it identifies
   * the sender to the push service and can verify nothing on its own.
   *
   * The matching **private** key lives only in `backend-local/.env`, because
   * since Phase 11 the laptop is the half that actually sends. Render must be
   * reachable to subscribe, which it is: subscribing happens while you are
   * looking at the app.
   *
   * `key: null` is the honest answer when push is not configured, and the UI
   * says so rather than offering a button that cannot work.
   */
  pushConfig() {
    return { key: env().WEB_PUSH_PUBLIC_KEY ?? null };
  }

  /** Heartbeat from any client — drives the "you went quiet" nudge. */
  async heartbeat(user: AuthUser, client: string) {
    const db = this.supabase.forUser(user.token);
    const now = new Date().toISOString();
    const existing = await db.from('user_activity').select('user_id').eq('user_id', user.id).maybeSingle();
    if (existing.data) {
      await db
        .from('user_activity')
        .update({ last_active_at: now, last_seen_client: client, inactive_notified_at: null })
        .eq('user_id', user.id);
    } else {
      await db
        .from('user_activity')
        .insert({ user_id: user.id, last_active_at: now, last_seen_client: client });
    }
    return { ok: true, at: now };
  }
}

@Controller('me')
@UseGuards(AuthGuard)
export class ProfileController {
  constructor(private readonly profile: ProfileService) {}

  @Get('realtime')
  realtime() {
    return this.profile.realtimeConfig();
  }

  @Get('push')
  push() {
    return this.profile.pushConfig();
  }

  @Get()
  get(@CurrentUser() user: AuthUser) {
    return this.profile.get(user);
  }

  @Patch()
  update(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    return this.profile.update(user, profilePatch.parse(body));
  }

  @Post('activity')
  activity(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    const { client } = z.object({ client: z.string().max(32).default('web') }).parse(body ?? {});
    return this.profile.heartbeat(user, client);
  }
}

@Module({ controllers: [ProfileController], providers: [ProfileService] })
export class ProfileModule {}
