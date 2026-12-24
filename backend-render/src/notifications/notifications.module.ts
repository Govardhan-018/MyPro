import {
  Body, Controller, Delete, Get, Injectable, Module, Param, Patch, Post, Query, UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { SupabaseService } from '../common/supabase.service';
import { AuthGuard, CurrentUser, type AuthUser } from '../common/auth.guard';
import { many, none, one } from '../common/crud';

const registerDevice = z.object({
  channel_type: z.enum(['web_push', 'fcm', 'telegram']),
  token: z.string().min(4).max(4000),
  platform: z.string().max(60).optional(),
  /**
   * When this device last armed its local notifications (Android clock). The
   * laptop skips pushing a reminder the phone already holds locally, so a
   * reminder is never shown twice. Needs migration 0022; ignored without it.
   */
  armed_at: z.string().datetime().optional(),
  armed_occurrences: z.array(z.string().max(200)).max(500).optional(),
});

@Injectable()
export class NotificationsService {
  constructor(private readonly supabase: SupabaseService) {}

  async list(user: AuthUser, unreadOnly: boolean) {
    const db = this.supabase.forUser(user.token);
    let q = db.from('notifications').select('*').order('created_at', { ascending: false }).limit(100);
    if (unreadOnly) q = q.is('read_at', null);
    return many(await q);
  }

  async markRead(user: AuthUser, id: string) {
    const db = this.supabase.forUser(user.token);
    return one(
      await db
        .from('notifications')
        .update({ read_at: new Date().toISOString() })
        .eq('id', id)
        .select('*')
        .single(),
    );
  }

  async markAllRead(user: AuthUser) {
    const db = this.supabase.forUser(user.token);
    return none(
      await db
        .from('notifications')
        .update({ read_at: new Date().toISOString() })
        .is('read_at', null),
    );
  }

  /**
   * Clear history: delete the notifications already read. Unread ones stay,
   * so clearing never hides something not yet seen.
   */
  async clearRead(user: AuthUser) {
    const db = this.supabase.forUser(user.token);
    return none(await db.from('notifications').delete().not('read_at', 'is', null));
  }

  async devices(user: AuthUser) {
    const db = this.supabase.forUser(user.token);
    return many(await db.from('device_tokens').select('id, channel_type, platform, last_seen_at'));
  }

  async registerDevice(user: AuthUser, input: z.infer<typeof registerDevice>) {
    // A device belongs to one account at a time. When someone else signs in on
    // this phone/browser, the previous owner's row for the same token must go,
    // or their reminders keep arriving on a device they no longer use — on the
    // lock screen, to whoever holds it now.
    await this.supabase.admin
      .from('device_tokens')
      .delete()
      .eq('token', input.token)
      .neq('user_id', user.id);

    const db = this.supabase.forUser(user.token);
    const upsert = (row: Record<string, unknown>) =>
      db
        .from('device_tokens')
        .upsert(
          { ...row, user_id: user.id, last_seen_at: new Date().toISOString() },
          { onConflict: 'user_id,token' },
        )
        .select('id, channel_type, platform')
        .single();

    const first = await upsert(input);
    // Before migration 0022 the column does not exist; register without it
    // rather than losing push entirely.
    if (first.error && /armed_at|armed_occurrences/.test(first.error.message)) {
      const { armed_at: _ignored, armed_occurrences: _occurrences, ...rest } = input;
      return one(await upsert(rest));
    }
    return one(first);
  }

  async removeDevice(user: AuthUser, id: string) {
    const db = this.supabase.forUser(user.token);
    return none(await db.from('device_tokens').delete().eq('id', id));
  }

  /**
   * Withdraw a device by the token itself rather than by row id.
   *
   * A browser that unsubscribes knows its own push subscription but not the
   * `device_tokens.id` we filed it under, and `GET /devices` deliberately does
   * not return tokens. Without this, unsubscribing in one browser would leave
   * a dead row that the fan-out retries on every single notification until a
   * push service finally answers 410.
   */
  async removeDeviceByToken(user: AuthUser, token: string) {
    const db = this.supabase.forUser(user.token);
    return none(await db.from('device_tokens').delete().eq('user_id', user.id).eq('token', token));
  }

  async channels(user: AuthUser) {
    const db = this.supabase.forUser(user.token);
    return many(await db.from('notification_channels').select('*'));
  }

  async setChannel(user: AuthUser, type: string, enabled: boolean) {
    const db = this.supabase.forUser(user.token);
    return one(
      await db
        .from('notification_channels')
        .upsert({ user_id: user.id, type, enabled }, { onConflict: 'user_id,type' })
        .select('*')
        .single(),
    );
  }
}

@Controller('notifications')
@UseGuards(AuthGuard)
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  list(@CurrentUser() user: AuthUser, @Query('unread') unread?: string) {
    return this.notifications.list(user, unread === 'true');
  }

  @Patch('read-all')
  readAll(@CurrentUser() user: AuthUser) {
    return this.notifications.markAllRead(user);
  }

  /** Delete every read notification (Settings → Notifications → Clear history). */
  @Delete()
  clearRead(@CurrentUser() user: AuthUser) {
    return this.notifications.clearRead(user);
  }

  @Patch(':id/read')
  read(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.notifications.markRead(user, id);
  }
}

@Controller('devices')
@UseGuards(AuthGuard)
export class DevicesController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.notifications.devices(user);
  }

  @Post()
  register(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    return this.notifications.registerDevice(user, registerDevice.parse(body));
  }

  /** Must precede `:id`, or Nest matches 'unregister' as a device id. */
  @Post('unregister')
  unregister(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    const { token } = z.object({ token: z.string().min(4).max(4000) }).parse(body);
    return this.notifications.removeDeviceByToken(user, token);
  }

  @Delete(':id')
  remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.notifications.removeDevice(user, id);
  }

  @Get('channels')
  channels(@CurrentUser() user: AuthUser) {
    return this.notifications.channels(user);
  }

  @Post('channels')
  setChannel(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    const { type, enabled } = z
      .object({
        type: z.enum(['web_push', 'fcm', 'telegram', 'email']),
        enabled: z.boolean(),
      })
      .parse(body);
    return this.notifications.setChannel(user, type, enabled);
  }
}

@Module({
  controllers: [NotificationsController, DevicesController],
  providers: [NotificationsService],
})
export class NotificationsModule {}
