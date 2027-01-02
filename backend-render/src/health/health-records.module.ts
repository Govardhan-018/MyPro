import {
  BadRequestException, ConflictException,
  Body, Controller, Delete, ForbiddenException, Get, Injectable, Module, NotFoundException, Param, Patch, Post,
  ServiceUnavailableException, UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { SupabaseService } from '../common/supabase.service';
import { AuditService } from '../common/audit.service';
import { AuthGuard, CurrentUser, type AuthUser } from '../common/auth.guard';
import { many, none, one } from '../common/crud';

/** Owner-only episode CRUD. PostgreSQL owns recovery/lock/date rules and
 * serializes mutations in health_episode_write (0040). The assistant consent
 * shutdown from 0036 remains unchanged. */
export const SEVERITIES = ['mild', 'moderate', 'severe'] as const;

const day = z.string().date();
const opt = <T extends z.ZodType>(t: T) => t.nullable().optional();

const medication = z.object({
  id: z.string().uuid().optional(),
  course_status: opt(z.enum(['active', 'completed', 'stopped'])),
  name: z.string().trim().min(1, 'Name the medicine').max(200),
  form: opt(z.enum(['pills', 'syrup', 'other'])),
  /** Number of pills / fills. */
  quantity: opt(z.number().int().min(1).max(10_000)),
  dosage: opt(z.string()), frequency: opt(z.string()), started_on: opt(day),
  ended_on: opt(day), reason: opt(z.string()), observations: opt(z.string()),
});

const recordFields = {
  /** The symptom / sickness name. */
  name: z.string().trim().min(1, 'Name the symptom').max(200),
  started_on: day,
  ended_on: opt(day),
  severity: opt(z.enum(SEVERITIES)),
  parent_record_id: opt(z.string().uuid()),
  doctor_visited: opt(z.boolean()),
  /** Doctor or hospital name. */
  doctor: opt(z.string().trim().max(200)),
  hospital_location: opt(z.string().trim().max(200)),
  /** When you went to the doctor / hospital. */
  consultation_on: opt(day),
  recovery_days: opt(z.number().int().min(0).max(3650)),
  notes: opt(z.string().max(10_000)),
  medications: z.array(medication).max(30).optional(),
  // Older clients (the native Android screen) still send these.
  status: opt(z.string().max(60)),
  diagnosis: opt(z.string().max(2000)),
};

const revision = z.number().int().nonnegative().optional();
const requestId = z.string().uuid().optional();
const createRecord = z.object({...recordFields, previous_episode_id: opt(z.string().uuid()), recovery_note: opt(z.string().max(10000)), request_id: requestId}).superRefine(checkDates);

function checkDates(v: { started_on?: string; ended_on?: string | null }, ctx: z.RefinementCtx) {
  if (v.started_on && v.ended_on && v.ended_on < v.started_on) {
    ctx.addIssue({ code: 'custom', message: 'It cannot end before it started', path: ['ended_on'] });
  }
}

const symptom = z.object({
  name: z.string().min(1).max(200),
  started_on: z.string().date().optional(),
  severity: z.string().max(60).optional(),
  notes: z.string().max(2000).optional(),
});

/** zod's message as a 400, not the 500 an uncaught ZodError would be. */
function parse<T extends z.ZodType>(schema: T, body: unknown): z.infer<T> {
  const res = schema.safeParse(body ?? {});
  if (!res.success) throw new BadRequestException(res.error.issues[0]?.message ?? 'Invalid request');
  return res.data;
}

const followup = z.object({
  ...recordFields,
  name: recordFields.name.optional(),
  update_on: day,
  expected_revision: revision,
  request_id: requestId,
  confirm_reopen: z.boolean().optional(), // accepted for older clients; explicit reopen is separate
  expected_update_id: z.string().uuid(),
}).omit({ started_on: true, ended_on: true, parent_record_id: true }).strict();
const editUpdate = z.object({
  ...recordFields,
  name: recordFields.name.optional(), started_on: day.optional(),
  update_id: z.string().uuid().optional(), expected_update_id: z.string().uuid().optional(),
  update_on: day.optional(), expected_revision: revision,
}).superRefine(checkDates);
const recovery = z.object({ ended_on: day, expected_update_id: z.string().uuid(), recovery_note: opt(z.string().max(10000)), expected_revision: revision }).strict();
const episodeEdit = z.object({ title: recordFields.name, started_on: day, expected_revision: revision }).strict();
const reopen = z.object({ expected_revision: revision }).strict();
const uuid = z.string().uuid();

type Row = Record<string, unknown> & { id: string; updates?: Row[] };
function present(row: Row): Row {
  const sev = typeof row.severity === 'string' ? row.severity.toLowerCase() : null;
  return { ...row, severity: (SEVERITIES as readonly string[]).includes(sev ?? '') ? sev : null,
    ...(row.updates ? { updates: row.updates.map(present) } : {}) };
}
function rpcError(error: { code?: string; message: string }): never {
  if (error.code === 'PGRST202' || error.code === '42883') throw new ServiceUnavailableException('Health is upgrading. Apply database migrations 0040 and 0044, then retry. Your existing records are unchanged.');
  if (error.code === '42501') throw new ForbiddenException(error.message);
  if (error.code === 'P0002') throw new NotFoundException(error.message);
  if (error.code === '40001') throw new ConflictException(error.message);
  throw new BadRequestException(error.message);
}

@Injectable()
export class HealthService {
  constructor(
    private readonly supabase: SupabaseService,
    private readonly audit: AuditService,
  ) {}

  async list(user: AuthUser, id?: string): Promise<Row[]> {
    const db = this.supabase.forUser(user.token);
    const res = await db.rpc('health_episode_list_v2', { p_id: id ?? null });
    if (res.error) rpcError(res.error);
    return ((res.data ?? []) as Row[]).map(present);
  }
  async trash(user: AuthUser) {
    const res = await this.supabase.forUser(user.token).rpc('health_episode_trash');
    if (res.error) rpcError(res.error);
    return res.data ?? [];
  }
  async get(user: AuthUser, id: string) {
    if (!uuid.safeParse(id).success) throw new NotFoundException('No such episode');
    const row = (await this.list(user, id))[0];
    if (!row) throw new NotFoundException('No such episode');
    return row;
  }
  private async mutate(user: AuthUser, action: string, id: string | null, payload: unknown) {
    if (id && !uuid.safeParse(id).success) throw new NotFoundException('No such episode');
    const db = this.supabase.forUser(user.token);
    const res = await db.rpc('health_episode_write_v2', { p_action: action, p_id: id, p_payload: payload });
    if (res.error) rpcError(res.error);
    return res.data as string;
  }
  async offlineChange(user:AuthUser,id:string,body:unknown) {
    const v=parse(z.object({operation:uuid,action:z.enum(['create','continue','edit','episode','recover','reopen','delete_episode','delete_update','restore_episode','restore_update']),expected:z.string().optional(),previous:uuid.optional(),update:uuid.optional(),payload:z.unknown()}).strict(),body);
    const schema={create:createRecord,continue:followup,edit:editUpdate,episode:episodeEdit,recover:recovery,reopen,delete_episode:z.object({}).strict(),restore_episode:z.object({}).strict(),delete_update:z.object({update_id:uuid}).strict(),restore_update:z.object({update_id:uuid}).strict()}[v.action];
    const parsed=schema.safeParse(v.payload??{});if(!parsed.success)throw new BadRequestException('Invalid Health change');
    const result=await this.supabase.forUser(user.token).rpc('offline_health_write',{p_operation:v.operation,p_action:v.action,p_id:parse(uuid,id),p_payload:parsed.data,p_expected:v.expected??null,p_previous:v.previous??null,p_update:v.update??null});
    if(result.error)rpcError(result.error);
    return {id:result.data as string};
  }
  async create(user: AuthUser, body: unknown) {
    const fields = parse(createRecord, body);
    return this.get(user, await this.mutate(user, 'create', null, fields));
  }
  async update(user: AuthUser, id: string, body: unknown) {
    return this.get(user, await this.mutate(user, 'edit', id, parse(editUpdate, body)));
  }
  async continue(user: AuthUser, id: string, body: unknown) {
    return this.get(user, await this.mutate(user, 'continue', id, parse(followup, body)));
  }
  async recover(user: AuthUser, id: string, body: unknown) {
    return this.get(user, await this.mutate(user, 'recover', id, parse(recovery, body)));
  }
  async editEpisode(user: AuthUser, id: string, body: unknown) {
    return this.get(user, await this.mutate(user, 'episode', id, parse(episodeEdit, body)));
  }
  async reopen(user: AuthUser, id: string, body: unknown) {
    return this.get(user, await this.mutate(user, 'reopen', id, parse(reopen, body)));
  }
  async restore(user: AuthUser, id: string) {
    return this.get(user, await this.mutate(user, 'restore_episode', id, {}));
  }
  async restoreUpdate(user: AuthUser, id: string, updateId: string) {
    if (!uuid.safeParse(updateId).success) throw new NotFoundException('No such update');
    return this.get(user, await this.mutate(user, 'restore_update', id, {update_id: updateId}));
  }
  async removeUpdate(user: AuthUser, id: string, updateId: string) {
    if (!uuid.safeParse(updateId).success) throw new NotFoundException('No such update');
    return this.get(user, await this.mutate(user, 'delete_update', id, { update_id: updateId }));
  }
  async remove(user: AuthUser, id: string) {
    await this.mutate(user, 'delete_episode', id, {});
    return { ok: true };
  }
  async addSymptom(user: AuthUser, id: string, body: unknown) {
    return this.get(user, await this.mutate(user, 'symptom', id, parse(symptom, body)));
  }

  // ---- assistant access grants ----
  async activeGrant(user: AuthUser) {
    const db = this.supabase.forUser(user.token);
    const res = await db
      .from('health_access_grants')
      .select('*')
      .eq('grantee', 'assistant')
      .is('revoked_at', null)
      .gt('expires_at', new Date().toISOString())
      .order('expires_at', { ascending: false })
      .limit(1);
    return many(res)[0] ?? null;
  }

  async grant(user: AuthUser, minutes: number, scope: 'read' | 'read_write') {
    const db = this.supabase.forUser(user.token);
    const expires = new Date(Date.now() + minutes * 60_000).toISOString();
    const created = one(
      await db
        .from('health_access_grants')
        .insert({ user_id: user.id, grantee: 'assistant', scope, expires_at: expires })
        .select('*')
        .single(),
    );
    await this.audit.record({
      userId: user.id,
      actor: 'user',
      action: 'health.grant.create',
      detail: { minutes, scope },
    });
    return created;
  }

  async revoke(user: AuthUser) {
    const db = this.supabase.forUser(user.token);
    none(
      await db
        .from('health_access_grants')
        .update({ revoked_at: new Date().toISOString() })
        .eq('grantee', 'assistant')
        .is('revoked_at', null),
    );
    await this.audit.record({ userId: user.id, actor: 'user', action: 'health.grant.revoke' });
    return { ok: true };
  }
}

@Controller('health/records')
@UseGuards(AuthGuard)
export class HealthRecordsController {
  constructor(private readonly health: HealthService) {}

  @Get() list(@CurrentUser() u: AuthUser) { return this.health.list(u); }

  @Post() create(@CurrentUser() u: AuthUser, @Body() b: unknown) {
    return this.health.create(u, b);
  }

  @Get(':id') get(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.health.get(u, id);
  }

  /** Edit at any point in the episode lifecycle. */
  @Patch(':id') update(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: unknown) {
    return this.health.update(u, id, b);
  }

  @Post(':id/offline-change') offlineChange(@CurrentUser() u:AuthUser,@Param('id') id:string,@Body() b:unknown){return this.health.offlineChange(u,id,b);}
  @Post(':id/updates') continue(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: unknown) {
    return this.health.continue(u, id, b);
  }
  @Post(':id/recover') recover(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: unknown) {
    return this.health.recover(u, id, b);
  }
  @Patch(':id/episode') editEpisode(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: unknown) {
    return this.health.editEpisode(u,id,b);
  }
  @Post(':id/reopen') reopen(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: unknown) {
    return this.health.reopen(u,id,b);
  }
  @Post(':id/restore') restore(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.health.restore(u,id);
  }
  @Post(':id/updates/:updateId/restore') restoreUpdate(@CurrentUser() u: AuthUser, @Param('id') id: string, @Param('updateId') updateId: string) {
    return this.health.restoreUpdate(u,id,updateId);
  }
  @Delete(':id/updates/:updateId') removeUpdate(@CurrentUser() u: AuthUser, @Param('id') id: string, @Param('updateId') updateId: string) {
    return this.health.removeUpdate(u, id, updateId);
  }
  @Delete(':id') remove(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.health.remove(u, id);
  }

  @Post(':id/symptoms') addSymptom(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: unknown) {
    return this.health.addSymptom(u, id, b);
  }
}

@Controller('health')
@UseGuards(AuthGuard)
export class HealthMetaController {
  constructor(private readonly health: HealthService) {}

  @Get('trash') trash(@CurrentUser() u: AuthUser) { return this.health.trash(u); }

  /** Is the assistant currently allowed to read health data? */
  @Get('grant') grant(@CurrentUser() u: AuthUser) {
    return this.health.activeGrant(u);
  }

  /** Give the assistant time-boxed access. */
  @Post('grant') createGrant(@CurrentUser() u: AuthUser, @Body() b: unknown) {
    const { minutes, scope } = z
      .object({
        minutes: z.number().int().min(1).max(1440).default(60),
        scope: z.enum(['read', 'read_write']).default('read'),
      })
      .parse(b ?? {});
    return this.health.grant(u, minutes, scope);
  }

  @Delete('grant') revokeGrant(@CurrentUser() u: AuthUser) {
    return this.health.revoke(u);
  }
}

@Module({
  controllers: [HealthRecordsController, HealthMetaController],
  providers: [HealthService],
})
export class HealthRecordsModule {}
