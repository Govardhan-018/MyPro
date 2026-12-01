import {
  BadRequestException,
  Body, Controller, Delete, ForbiddenException, Get, Injectable, Module, NotFoundException, Param, Patch, Post,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { SupabaseService } from '../common/supabase.service';
import { AuditService } from '../common/audit.service';
import { AuthGuard, CurrentUser, type AuthUser } from '../common/auth.guard';
import { many, none, one } from '../common/crud';

/**
 * The OWNER's own access to their health data. The assistant does NOT use
 * these routes — it can only go through assistant_read_health() in the
 * database, which requires a live grant (see 0002_rls.sql).
 *
 * Records are logged quickly while unwell — only the symptom and its start
 * date are required — and may be filled in later, within a 10-day window
 * from the last edit (`last_edited_at`, migration 0030). After that the
 * record is locked: every write to it answers 403.
 *
 * No documents or photos: the app does not upload or store any.
 */

/** How long after its last edit a record may still be changed. */
export const EDIT_WINDOW_MS = 10 * 24 * 60 * 60 * 1000;

export const SEVERITIES = ['mild', 'moderate', 'severe'] as const;

const day = z.string().date();
const opt = <T extends z.ZodType>(t: T) => t.nullable().optional();

const medication = z.object({
  name: z.string().trim().min(1, 'Name the medicine').max(200),
  form: opt(z.enum(['pills', 'syrup', 'other'])),
  /** Number of pills / fills. */
  quantity: opt(z.number().int().min(1).max(10_000)),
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

const createRecord = z.object(recordFields).superRefine(checkDates);
const patchRecord = z
  .object({ ...recordFields, name: recordFields.name.optional(), started_on: day.optional() })
  .superRefine(checkDates);
type CreateRecord = z.infer<typeof createRecord>;
type PatchRecord = z.infer<typeof patchRecord>;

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

/**
 * Whether a record may still be edited, and until when. Pure, so the rule
 * is pinned by tests; the web app mirrors it from `editable_until`.
 */
export function editWindow(
  record: { last_edited_at?: string | null; updated_at?: string | null; created_at?: string | null },
  now: number = Date.now(),
): { open: boolean; until: string | null } {
  const from = record.last_edited_at ?? record.updated_at ?? record.created_at;
  const at = from ? new Date(from).getTime() : NaN;
  if (!Number.isFinite(at)) return { open: true, until: null };
  const until = at + EDIT_WINDOW_MS;
  return { open: now - at <= EDIT_WINDOW_MS, until: new Date(until).toISOString() };
}

const SELECT = '*, health_symptoms(*), health_medications(*)';

type Row = Record<string, unknown> & {
  id: string;
  last_edited_at?: string | null;
  updated_at?: string | null;
  created_at?: string | null;
  severity?: string | null;
};

/** The row as the client sees it: normalised severity and the edit window. */
function present(row: Row) {
  const sev = typeof row.severity === 'string' ? row.severity.toLowerCase() : null;
  const window = editWindow(row);
  return {
    ...row,
    severity: (SEVERITIES as readonly string[]).includes(sev ?? '') ? sev : null,
    editable: window.open,
    editable_until: window.until,
  };
}

@Injectable()
export class HealthService {
  constructor(
    private readonly supabase: SupabaseService,
    private readonly audit: AuditService,
  ) {}

  async list(user: AuthUser) {
    const db = this.supabase.forUser(user.token);
    const rows = many<Row>(
      await db.from('health_records').select(SELECT).order('started_on', { ascending: false }),
    );
    return rows.map(present);
  }

  async get(user: AuthUser, id: string) {
    return present(await this.row(user, id));
  }

  private async row(user: AuthUser, id: string): Promise<Row> {
    if (!z.string().uuid().safeParse(id).success) throw new NotFoundException('No such record');
    const db = this.supabase.forUser(user.token);
    const res = await db.from('health_records').select(SELECT).eq('id', id).maybeSingle();
    if (res.error) throw new BadRequestException(res.error.message);
    if (!res.data) throw new NotFoundException('No such record');
    return res.data as Row;
  }

  /** 403 once the 10-day window since the last edit has passed. */
  private assertEditable(row: Row) {
    if (!editWindow(row).open) throw new ForbiddenException('Editing window (10 days) has expired');
  }

  async create(user: AuthUser, body: unknown) {
    const { medications, ...fields } = parse(createRecord, body);
    const db = this.supabase.forUser(user.token);
    const created = one<{ id: string }>(
      await db
        .from('health_records')
        .insert({ ...this.columns(fields), user_id: user.id, last_edited_at: new Date().toISOString() })
        .select('id')
        .single(),
    );
    if (medications?.length) await this.replaceMedications(user, created.id, medications);
    return this.get(user, created.id);
  }

  async update(user: AuthUser, id: string, body: unknown) {
    const existing = await this.row(user, id);
    this.assertEditable(existing);
    const { medications, ...fields } = parse(patchRecord, body);
    if (fields.parent_record_id === id) throw new BadRequestException('A record cannot continue itself');
    const started = fields.started_on ?? (existing.started_on as string | undefined);
    const ended = fields.ended_on === undefined ? (existing.ended_on as string | null) : fields.ended_on;
    if (started && ended && ended < started) throw new BadRequestException('It cannot end before it started');

    const db = this.supabase.forUser(user.token);
    none(
      await db
        .from('health_records')
        .update({ ...this.columns(fields), last_edited_at: new Date().toISOString() })
        .eq('id', id),
    );
    if (medications) await this.replaceMedications(user, id, medications);
    return this.get(user, id);
  }

  /** Only the fields actually sent; `undefined` is "not changing". */
  private columns(fields: Omit<Partial<CreateRecord> & PatchRecord, 'medications'>) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(fields)) {
      if (v === undefined) continue;
      out[k] = typeof v === 'string' && v.trim() === '' ? null : v;
    }
    return out;
  }

  private async replaceMedications(user: AuthUser, recordId: string, list: z.infer<typeof medication>[]) {
    const db = this.supabase.forUser(user.token);
    none(await db.from('health_medications').delete().eq('health_record_id', recordId));
    if (!list.length) return;
    none(
      await db.from('health_medications').insert(
        list.map((m) => ({
          health_record_id: recordId,
          name: m.name,
          form: m.form ?? null,
          quantity: m.quantity ?? null,
        })),
      ),
    );
  }

  async remove(user: AuthUser, id: string) {
    const db = this.supabase.forUser(user.token);
    // Deleting your own record is always allowed — the lock guards edits.
    return none(await db.from('health_records').delete().eq('id', id));
  }

  /** The native Android screen still adds symptoms one by one. Same lock. */
  async addSymptom(user: AuthUser, recordId: string, body: unknown) {
    this.assertEditable(await this.row(user, recordId));
    const db = this.supabase.forUser(user.token);
    return one(
      await db
        .from('health_symptoms')
        .insert({ ...parse(symptom, body), health_record_id: recordId })
        .select('*')
        .single(),
    );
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

  /** Edit within 10 days of the last edit; 403 after. */
  @Patch(':id') update(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: unknown) {
    return this.health.update(u, id, b);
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
