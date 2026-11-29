import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import { SupabaseService } from '../common/supabase.service';
import { AuditService } from '../common/audit.service';
import { ResearchService } from '../research/research.service';
import { StravaClientService } from '../fitness/strava-client.service';
import type { EffortBudget } from '../agent/effort';
import type { AuthUser } from '../common/auth.guard';
import { SKILLS } from './definitions';
import { failedSummary, forPeople } from './receipt-text';
import type { InvocationReceipt, Skill, SkillContext } from './types';
import { RenderMailService } from '../gmail/render-mail.service';
import { consentCovers } from './consent';

export interface ToolDefinition {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

export interface ExecutionOutcome {
  /** What goes back to the model as the tool result. */
  content: string;
  isError: boolean;
  receipt: InvocationReceipt;
}

/** Just the host, for a receipt that reads like a sentence. */
function hostOf(url?: string): string {
  if (!url) return 'a page';
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return 'a page';
  }
}

/**
 * A skill's argument schema as the JSON Schema handed to the model.
 *
 * zod 4's own converter, in OpenAPI 3.0 form (what the Groq/Gemini tool APIs
 * accept), for the INPUT side (what the model must send), inlined with no
 * `$ref`s. The `$schema` marker is dropped: tool APIs reject unknown
 * top-level keywords, and the old converter never emitted it.
 */
export function toolSchemaFor(schema: z.ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(schema, {
    target: 'openapi-3.0',
    io: 'input',
    reused: 'inline',
    cycles: 'throw',
    unrepresentable: 'any',
  }) as Record<string, unknown>;
  delete json.$schema;
  tidy(json);
  // The model has always been told arguments are closed; keep telling it.
  if (json.type === 'object' && json.additionalProperties === undefined) json.additionalProperties = false;
  return json;
}

const SAFE_BOUNDS = new Set([Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER]);

/**
 * Keep the schema exactly as the model has always seen it. zod 4 adds a
 * regex `pattern` beside every `format` (uuid, email…) and ±2^53 bounds on
 * every int — noise to the model, and keywords some tool APIs (Gemini's
 * OpenAPI subset) are stricter about. Validation is unaffected: zod still
 * checks the arguments when the tool runs.
 */
function tidy(node: unknown): void {
  if (Array.isArray(node)) {
    node.forEach(tidy);
    return;
  }
  if (!node || typeof node !== 'object') return;
  const o = node as Record<string, unknown>;
  if (typeof o.format === 'string' && typeof o.pattern === 'string') delete o.pattern;
  for (const k of ['maximum', 'minimum'] as const) {
    if (typeof o[k] === 'number' && SAFE_BOUNDS.has(o[k] as number)) delete o[k];
  }
  Object.values(o).forEach(tidy);
}

/** Derived once at load — the registry is static. */
const TOOL_SCHEMAS: ReadonlyMap<string, Record<string, unknown>> = new Map(
  SKILLS.map((s) => [s.name, toolSchemaFor(s.schema)]),
);

@Injectable()
export class SkillsService {
  private readonly logger = new Logger(SkillsService.name);
  private readonly byName = new Map<string, Skill<any>>(SKILLS.map((s) => [s.name, s]));

  constructor(
    private readonly supabase: SupabaseService,
    private readonly audit: AuditService,
    private readonly research: ResearchService,
    private readonly fitness: StravaClientService,
    private readonly mail: RenderMailService,
  ) {}

  /**
   * The tools this user may use *right now*. Health skills simply do not
   * appear unless a live grant exists, so the model cannot be tempted into
   * asking for something it is not allowed to have.
   */
  async toolsFor(user: AuthUser): Promise<ToolDefinition[]> {
    const healthOk = await this.hasHealthGrant(user.id);
    return SKILLS.filter((s) => !s.requiresGrant || (s.requiresGrant === 'health' && healthOk)).map(
      (s) => ({
        name: s.name,
        description: s.description,
        input_schema: TOOL_SCHEMAS.get(s.name) ?? { type: 'object', properties: {} },
      }),
    );
  }

  /**
   * Run one tool call. Never throws: a failure becomes an error result the
   * model can read and recover from, plus a receipt recording what happened.
   */
  async execute(
    user: AuthUser,
    name: string,
    rawArgs: unknown,
    context: { conversationId?: string; timezone: string; budget?: EffortBudget; userMessage?: string },
  ): Promise<ExecutionOutcome> {
    const started = Date.now();
    const skill = this.byName.get(name);

    if (!skill) {
      return this.failure(user, name, 'read', {}, `Unknown skill "${name}"`, context, 0);
    }

    const parsed = skill.schema.safeParse(rawArgs ?? {});
    if (!parsed.success) {
      const detail = parsed.error.issues
        .map((i) => `${i.path.join('.') || 'input'}: ${i.message}`)
        .join('; ');
      return this.failure(
        user,
        name,
        skill.sideEffect,
        rawArgs as Record<string, unknown>,
        `Invalid arguments — ${detail}`,
        context,
        Date.now() - started,
      );
    }
    const args = parsed.data as Record<string, unknown>;

    // Grants are re-checked at call time, not just at tool-listing time.
    if (skill.requiresGrant === 'health' && !(await this.hasHealthGrant(user.id))) {
      const receipt = await this.record(user, skill, args, {
        status: 'denied',
        error: 'no active health grant',
        context,
        durationMs: Date.now() - started,
        summary: 'Health access is not granted',
      });
      return {
        content: 'Denied: the user has not granted health access. Ask them to enable it.',
        isError: true,
        receipt,
      };
    }

    // Outward actions never run on the model's say-so.
    if (skill.sideEffect === 'outward') {
      const summary = this.summarise(skill, args, null);

      // …but the user can approve in the same breath: "email x@y.com …, send
      // it directly". Read from the user's own message only, and only when it
      // names this exact recipient (skills/consent.ts).
      if (skill.name === 'send_email' && consentCovers(context.userMessage, String(args.to ?? ''))) {
        const sent = await this.mail.send({
          userId: user.id,
          to: String(args.to),
          subject: String(args.subject ?? ''),
          body: String(args.body ?? ''),
        });
        if (sent.ok) {
          const receipt = await this.record(user, skill, args, {
            status: 'success',
            result: { sent: true, id: sent.id, from: sent.from, approval: 'in your message' },
            context,
            durationMs: Date.now() - started,
            summary: `Sent to ${String(args.to)} (approved in your message)`,
          });
          await this.supabase.admin.from('pending_actions').insert({
            user_id: user.id,
            invocation_id: receipt.id,
            skill: skill.name,
            args,
            summary,
            state: 'approved',
            resolved_at: new Date().toISOString(),
            result: `Sent from ${sent.from || 'your mailbox'} (Gmail id ${sent.id}) — approved in your message.`,
          });
          await this.audit.record({
            userId: user.id,
            actor: 'assistant',
            action: 'email.send',
            targetType: 'skill_invocation',
            targetId: receipt.id,
            detail: { to: args.to, approval: 'message' },
          });
          return {
            content: `Sent — the email to ${String(args.to)} went out from ${sent.from || 'their mailbox'} (the user approved sending in their message).`,
            isError: false,
            receipt,
          };
        }
        if (sent.ambiguous) {
          const receipt = await this.record(user, skill, args, {
            status: 'failed',
            error: sent.reason,
            context,
            durationMs: Date.now() - started,
            summary: `Unclear whether the email to ${String(args.to)} was sent`,
          });
          return {
            content: `It is unclear whether it was sent: ${sent.reason} Tell the user to check their Sent folder before trying again.`,
            isError: true,
            receipt,
          };
        }
        // Certainly not sent: fall through to the approval card, with the
        // reason, so the user can fix it (reconnect, edit) and press Send.
        const receipt = await this.record(user, skill, args, {
          status: 'needs_approval',
          error: sent.reason,
          context,
          durationMs: Date.now() - started,
          summary,
        });
        await this.supabase.admin.from('pending_actions').insert({
          user_id: user.id,
          invocation_id: receipt.id,
          skill: skill.name,
          args,
          summary,
          result: `Not sent: ${sent.reason}`,
        });
        return {
          content:
            `NOT sent: ${sent.reason}. It is waiting in the approvals list so the user can fix it and send. ` +
            `Tell them plainly.`,
          isError: true,
          receipt,
        };
      }

      const receipt = await this.record(user, skill, args, {
        status: 'needs_approval',
        context,
        durationMs: Date.now() - started,
        summary,
      });
      await this.supabase.admin.from('pending_actions').insert({
        user_id: user.id,
        invocation_id: receipt.id,
        skill: skill.name,
        args,
        summary,
      });
      return {
        content:
          `Queued for approval — NOT done yet. The user must approve "${summary}" before it happens. ` +
          `Tell them plainly that it is waiting on them.`,
        isError: false,
        receipt,
      };
    }

    try {
      const ctx: SkillContext = {
        user,
        db: this.supabase.forUser(user.token),
        admin: this.supabase.admin,
        now: new Date(),
        timezone: context.timezone,
        research: this.research,
        fitness: this.fitness,
        mail: this.mail,
        budget: context.budget,
        userMessage: context.userMessage,
      };
      const result = await skill.run(parsed.data, ctx);
      const receipt = await this.record(user, skill, args, {
        status: 'success',
        result,
        context,
        durationMs: Date.now() - started,
        summary: this.summarise(skill, args, result),
      });
      return { content: JSON.stringify(result ?? { ok: true }), isError: false, receipt };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`skill ${name} failed: ${message}`);
      return this.failure(
        user,
        name,
        skill.sideEffect,
        args,
        message,
        context,
        Date.now() - started,
      );
    }
  }

  // ---- helpers ----------------------------------------------------------

  private async hasHealthGrant(userId: string): Promise<boolean> {
    const { data } = await this.supabase.admin
      .from('health_access_grants')
      .select('id')
      .eq('user_id', userId)
      .eq('grantee', 'assistant')
      .is('revoked_at', null)
      .gt('expires_at', new Date().toISOString())
      .limit(1);
    return Boolean(data?.length);
  }

  private async failure(
    user: AuthUser,
    name: string,
    sideEffect: Skill['sideEffect'],
    args: Record<string, unknown>,
    error: string,
    context: { conversationId?: string },
    durationMs: number,
  ): Promise<ExecutionOutcome> {
    // The model gets the whole message (it steers what it says next); the
    // receipt card gets one calm line without the steering.
    const receipt = await this.record(
      user,
      { name, sideEffect } as Skill,
      args,
      { status: 'failed', error: forPeople(error), context, durationMs, summary: failedSummary(name) },
    );
    return { content: `Error: ${error}`, isError: true, receipt };
  }

  private async record(
    user: AuthUser,
    skill: Pick<Skill, 'name' | 'sideEffect'>,
    args: Record<string, unknown>,
    opts: {
      status: InvocationReceipt['status'];
      result?: unknown;
      error?: string;
      summary: string;
      durationMs: number;
      context: { conversationId?: string };
    },
  ): Promise<InvocationReceipt> {
    const row = {
      user_id: user.id,
      conversation_id: opts.context.conversationId ?? null,
      skill: skill.name,
      side_effect: skill.sideEffect,
      args,
      result: opts.result === undefined ? null : (opts.result as Record<string, unknown>),
      status: opts.status,
      error: opts.error ?? null,
      duration_ms: opts.durationMs,
    };

    const { data, error } = await this.supabase.admin
      .from('skill_invocations')
      .insert(row)
      .select('id')
      .single();

    if (error) this.logger.error(`receipt write failed: ${error.message}`);

    // Anything that changes state or reaches outward is worth auditing.
    if (skill.sideEffect !== 'read') {
      await this.audit.record({
        userId: user.id,
        actor: 'assistant',
        action: `skill.${skill.name}`,
        detail: { status: opts.status, side_effect: skill.sideEffect },
      });
    }

    return {
      id: (data as { id: string } | null)?.id ?? 'unrecorded',
      skill: skill.name,
      side_effect: skill.sideEffect,
      args,
      status: opts.status,
      summary: opts.summary,
      error: opts.error,
    };
  }

  /** Short human sentence for the receipt card in the chat. */
  private summarise(skill: Pick<Skill, 'name'>, args: Record<string, unknown>, result: unknown): string {
    const pick = (o: unknown, k: string): string | undefined => {
      const v = (o as Record<string, unknown> | null)?.[k];
      return typeof v === 'string' ? v : undefined;
    };
    const title = pick(result, 'title') ?? pick(args, 'title') ?? pick(args, 'name');

    switch (skill.name) {
      case 'create_event':
        return `Scheduled "${title ?? 'event'}"`;
      case 'update_event':
        return `Updated "${title ?? 'event'}"`;
      case 'delete_event':
        return 'Deleted an event';
      case 'create_task':
        return `Added task "${title ?? ''}"`.trim();
      case 'update_task':
        return pick(args, 'status') === 'done'
          ? `Completed "${title ?? 'task'}"`
          : `Updated task "${title ?? ''}"`.trim();
      case 'add_library_item':
        return `Added "${title ?? 'item'}" to the library`;
      case 'update_reading_progress':
        return `Updated progress on "${title ?? 'item'}"`;
      case 'save_note':
        return 'Saved a note';
      case 'send_notification':
        return `Notified: "${title ?? ''}"`.trim();
      case 'create_schedule':
        return `Created schedule "${title ?? ''}"`.trim();
      case 'delete_schedule':
        return 'Removed a schedule';
      case 'web_search':
        return `Searched the web for "${pick(args, 'query') ?? ''}"`.trim();
      case 'news_search':
        return `Looked for news on "${pick(args, 'query') ?? pick(args, 'topic') ?? ''}"`.trim();
      case 'fetch_page':
        return `Read ${hostOf(pick(args, 'url'))}`;
      case 'sports_fixtures':
        return `Checked fixtures for ${pick(args, 'team') ?? 'a team'}`;
      case 'get_weather':
        return `Checked the weather in ${pick(args, 'place') ?? 'their area'}`;
      case 'search_media':
        return pick(args, 'query')
          ? `Looked up "${pick(args, 'query')}" on TMDB`
          : 'Checked what is trending to watch';
      case 'list_activities':
        return 'Looked at your training history';
      case 'follow_interest':
        return `Now following ${pick(args, 'entity') ?? 'that'}`;
      case 'update_interest':
        return `Updated ${pick(args, 'entity') ?? 'an interest'}`;
      case 'list_interests':
        return 'Checked what it follows for you';
      case 'send_email':
        return `Send email to ${pick(args, 'to') ?? 'recipient'} — "${pick(args, 'subject') ?? ''}"`;
      default:
        return skill.name.replace(/_/g, ' ');
    }
  }
}
