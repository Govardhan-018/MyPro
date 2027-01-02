import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  Injectable,
  Module,
  NotFoundException,
  Param,
  Patch,
  Post,
  ServiceUnavailableException,
  UseGuards,
} from "@nestjs/common";
import { z } from "zod";
import { AuthGuard, CurrentUser, type AuthUser } from "../common/auth.guard";
import { SupabaseService } from "../common/supabase.service";

const uuid = z.string().uuid();
const entry = z
  .object({
    kind: z.enum(["income", "expense", "receivable", "payable", "repayment_in", "repayment_out", "transfer"]),
    amount_paise: z.number().int().min(1).max(1_000_000_000_000),
    occurred_at: z.string().datetime({ offset: true }),
    person: z.string().trim().min(1).max(200),
    category: z.string().trim().max(100).default(""),
    classification: z.string().trim().min(1).max(100).nullable().optional(),
    note: z.string().trim().max(2000).default(""),
    due_on: z.string().date().nullable().default(null),
    iou_id: uuid.nullable().default(null),
    source: z.literal("manual").default("manual"),
    reference_id: z.string().trim().min(1).max(200).nullable().default(null),
    status: z.enum(["confirmed", "needs_review"]).default("confirmed"),
  })
  .strict();
const create = entry.extend({ id: uuid });

function parse<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const r = schema.safeParse(value);
  if (!r.success) throw new BadRequestException(r.error.issues[0]?.message ?? "Invalid entry");
  return r.data;
}
function fail(e: { code?: string; message: string }): never {
  if (["PGRST202", "PGRST205", "42P01", "42883"].includes(e.code ?? ""))
    throw new ServiceUnavailableException("Ledger needs database migrations 0041 and 0042.");
  if (e.code === "40001") throw new ConflictException("Entry changed; review the saved change.");
  if (e.code === "23505") throw new ConflictException("Duplicate entry or reference ID.");
  if (e.code === "P0002") throw new NotFoundException("Entry not found.");
  if (
    e.code === "23514" ||
    e.code === "P0001" ||
    e.code === "23503" ||
    e.code === "23502" ||
    e.code === "22007"
  )
    throw new BadRequestException(e.message);
  throw new ServiceUnavailableException("Ledger could not be loaded or updated. Please retry.");
}

@Injectable()
export class LedgerService {
  constructor(private readonly supabase: SupabaseService) {}
  async list(u: AuthUser) {
    const db = this.supabase.forUser(u.token);
    const rows: unknown[] = [];
    for (let offset = 0; ; offset += 500) {
      const r = await db
        .from("ledger_entries")
        .select("*")
        .eq("user_id", u.id)
        .order("occurred_at", { ascending: false })
        .order("id")
        .range(offset, offset + 499);
      if (r.error) fail(r.error);
      rows.push(...(r.data ?? []));
      if ((r.data ?? []).length < 500) return rows;
    }
  }
  /** The sole entry-write path, also suitable for a future importer. */
  async write(u: AuthUser, action: "create" | "edit" | "delete", id: string, body: unknown) {
    const r = await this.supabase.forUser(u.token).rpc("ledger_write", {
      p_action: action,
      p_id: parse(uuid, id),
      p_body: body,
    });
    if (r.error) fail(r.error);
    return { id: r.data as string };
  }
  async offlineChange(u:AuthUser,id:string,body:unknown){
    const v=parse(z.object({operation:uuid,action:z.enum(['create','edit','delete']),expected:z.string().optional(),previous:uuid.optional(),payload:z.unknown()}).strict(),body);
    const payload=v.action==='delete'?parse(z.object({}).strict(),v.payload):parse(entry,v.payload);
    const r=await this.supabase.forUser(u.token).rpc('offline_ledger_write',{p_operation:v.operation,p_action:v.action,p_id:parse(uuid,id),p_payload:payload,p_expected:v.expected??null,p_previous:v.previous??null});
    if(r.error)fail(r.error);
    return {id:r.data as string};
  }
  async reminderAction(u: AuthUser, id: string, body: unknown) {
    const { action } = parse(z.object({ action: z.enum(["done", "snooze"]) }).strict(), body);
    const r = await this.supabase
      .forUser(u.token)
      .rpc("ledger_reminder_action", { p_job: parse(uuid, id), p_action: action });
    if (r.error) fail(r.error);
    return r.data;
  }
  create(u: AuthUser, body: unknown) {
    const { id, ...fields } = parse(create, body);
    return this.write(u, "create", id, fields);
  }
  edit(u: AuthUser, id: string, body: unknown) {
    return this.write(u, "edit", id, parse(entry, body));
  }
}
@Controller("ledger")
@UseGuards(AuthGuard)
class LedgerController {
  constructor(private readonly ledger: LedgerService) {}
  @Get() list(@CurrentUser() u: AuthUser) {
    return this.ledger.list(u);
  }
  @Post() create(@CurrentUser() u: AuthUser, @Body() b: unknown) {
    return this.ledger.create(u, b);
  }
  @Post("reminders/:id/action") reminderAction(
    @CurrentUser() u: AuthUser,
    @Param("id") id: string,
    @Body() b: unknown,
  ) {
    return this.ledger.reminderAction(u, id, b);
  }
  @Post(":id/offline-change") offlineChange(@CurrentUser() u: AuthUser,@Param("id") id:string,@Body() b:unknown){return this.ledger.offlineChange(u,id,b);}
  @Patch(":id") edit(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() b: unknown) {
    return this.ledger.edit(u, id, b);
  }
  @Delete(":id") remove(@CurrentUser() u: AuthUser, @Param("id") id: string) {
    return this.ledger.write(u, "delete", id, {});
  }
}
@Module({ controllers: [LedgerController], providers: [LedgerService] })
export class LedgerModule {}
