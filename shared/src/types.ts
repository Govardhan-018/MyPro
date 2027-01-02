/**
 * Row/DTO shapes. These mirror the database rows and the backend-render /
 * backend-local responses; widen them as the backends grow. Shared verbatim by
 * the web app and the Android app.
 */

export type AnnotationKind = 'note' | 'quote' | 'summary' | 'question' | 'highlight';
export type LibraryType = 'book' | 'podcast' | 'article' | 'note';

export interface LibraryItemRow {
  id: string;
  type: LibraryType;
  title: string;
  creator: string | null;
  status: string;
  progress: number;
  cover_url: string | null;
  tone: string | null;
  accessed_at: string | null;
  book_details?: Record<string, unknown> | null;
  podcast_details?: Record<string, unknown> | null;
  article_details?: Record<string, unknown> | null;
  note_details?: Record<string, unknown> | null;
}

export interface AnnotationRow {
  id: string;
  library_item_id: string;
  kind: AnnotationKind;
  page: number | null;
  paragraph: number | null;
  anchor_text: string | null;
  playback_source?: "youtube" | "rss" | null;
  playback_source_id?: string | null;
  title: string | null;
  body: string | null;
  color: string | null;
  chapter: string | null;
  created_at: string;
}

export interface ScheduleRow {
  id: string;
  revision?: string;
  name: string;
  description?: string | null;
  action_type: 'notify' | 'report' | 'email' | 'chat_message';
  action_payload: Record<string, unknown>;
  channel: string;
  recurrence: 'once' | 'daily' | 'weekly' | 'monthly' | 'cron';
  run_at: string | null;
  time_of_day: string | null;
  day_of_month: number | null;
  cron_expr: string | null;
  timezone: string;
  enabled: boolean;
  requires_confirmation: boolean;
  next_run_at: string | null;
  last_run_at: string | null;
  /** Attempts made at the current occurrence; > 0 while a retry is pending. */
  deferred_count?: number;
  assistant_schedule_days?: { day_of_week: number }[];
  /** The most recent run, when the API includes it (`GET /schedules`). */
  last_run?: {
    status: 'success' | 'failed' | 'skipped' | 'pending_confirmation' | 'deferred' | 'retrying' | 'running' | 'uncertain';
    detail: string | null;
    ran_at: string;
  } | null;
}

export interface AssistantMessageRow {
  /** Present on stored assistant turns once migration 0017 is applied. */
  blocks?: DisplayBlock[] | null;
  id: string;
  role: 'user' | 'assistant' | 'tool' | 'system';
  content: string | null;
  created_at: string;
  /** True when the assistant sent this unprompted (the Pulse). */
  is_proactive?: boolean;
  /** Which signal sent it: discovery | morning | interest | task | email | … */
  proactive_signal?: string | null;
}

export interface AssistantSettingsRow {
  context_message_limit: number;
  model: string | null;
  temperature: number;
  allow_auto_send_email: boolean;
  /** How hard the agent thinks. Optional: absent until migration 0012 lands. */
  effort_mode?: EffortMode;
}

/**
 * Light is one cheap pass, Default is the everyday companion, Deep plans
 * explicitly and reads more of your history. Budgets live on the agent
 * (`backend-local/src/agent/effort.ts`); this is just the dial.
 */
export type EffortMode = 'light' | 'default' | 'deep';

/**
 * What the agent set out to do this turn, and what the receipt trail says
 * actually happened. `status` is settled against `skill_invocations`, never
 * against the model's own account — so `verified` means verified.
 */
export interface AgentPlanStepSummary {
  id: string;
  goal: string;
  capability: string;
  status: 'pending' | 'verified' | 'queued' | 'failed' | 'not_attempted';
}

/**
 * A card rendered under a reply. Built on the agent from what the tools
 * actually returned, never from the model's prose — so a source shown here
 * was genuinely fetched, and a date shown here came from the provider.
 */
export type DisplayBlock =
  | {
      kind: 'sources';
      from: string;
      items: {
        title: string;
        url: string;
        publisher?: string;
        published_at?: string;
        published_at_local?: string;
        fetched_at_local?: string;
        snippet?: string;
      }[];
    }
  | {
      kind: 'fixtures';
      from: string;
      resolved?: { kind: string; name: string; team: string; sport?: string };
      items: {
        home: string;
        away: string;
        starts_at?: string;
        starts_at_local?: string;
        format?: string;
        source_url?: string;
        /** No confirmed kickoff — never render midnight as a time. */
        time_unknown?: boolean;
        venue?: string;
        status?: string;
        score?: string;
        league?: string;
      }[];
    }
  | {
      kind: 'weather';
      from: string;
      place: string;
      timezone?: string;
      now?: { temperature_c?: number; summary?: string; wind_kph?: number };
      days: {
        date: string;
        min_c?: number;
        max_c?: number;
        precipitation_chance?: number;
        summary?: string;
      }[];
    }
  | {
      kind: 'media';
      from: string;
      items: {
        id: number;
        type: 'movie' | 'tv';
        title: string;
        released?: string;
        /** 0..10 audience score. */
        rating?: number;
        overview?: string;
        genres?: string[];
        poster_url?: string;
        url: string;
        watch?: { region: string; stream: string[]; rent: string[]; buy: string[]; link?: string };
      }[];
    };

export interface AgentTurnSummary {
  mode: EffortMode;
  /** The capabilities offered to the model this turn, strongest first. */
  capabilities: string[];
  model_calls: number;
  /** Null when the request did not warrant an agenda. */
  plan: { intent: string; steps: AgentPlanStepSummary[] } | null;
  /** Cards to render under the reply. Empty for a plain conversational turn. */
  blocks?: DisplayBlock[];
}

/** A thing the companion actually did, rendered as a card in the chat. */
export interface ReceiptRow {
  id: string;
  skill: string;
  side_effect: 'read' | 'write' | 'outward';
  args: Record<string, unknown>;
  status: 'success' | 'failed' | 'needs_approval' | 'denied';
  summary: string;
  error?: string;
}

/**
 * Something the companion watches for you (Phase 20.6).
 *
 * Distinct from a remembered fact: memory records that something is true
 * about you, an interest is a standing instruction to go and look.
 */
export interface InterestRow {
  id: string;
  entity: string;
  category: 'team' | 'player' | 'company' | 'technology' | 'person' | 'topic' | 'other';
  aliases: string[];
  /** 1 mildly curious … 5 tell me quickly. */
  interest_level: number;
  importance_threshold: number;
  /** push interrupts, chat waits in the thread, none just collects. */
  notify: 'push' | 'chat' | 'none';
  check_every_hours: number;
  active: boolean;
  last_checked_at: string | null;
  created_at: string;
}

/** What one check turned up — the "why am I being told this?" trail. */
export interface InterestFindingRow {
  id: string;
  interest_id: string;
  title: string;
  url: string | null;
  publisher: string | null;
  published_at: string | null;
  importance: number | null;
  outcome: 'delivered' | 'suppressed' | 'stored';
  reason: string | null;
  created_at: string;
}

export interface StravaStatus {
  /** False when the server has no Strava app configured at all. */
  configured: boolean;
  account: {
    id: string;
    athlete_name: string | null;
    scopes: string | null;
    created_at: string;
    last_synced_at: string | null;
  } | null;
}

/** One research kind and which external services would answer it right now. */
export interface ResearchProviderRow {
  /** search | news | sports | extract | weather */
  kind: string;
  /** Tried left to right; a failure falls through to the next. */
  active: { id: string; free: boolean; note: string }[];
  /** Installed but switched off, usually for want of a key. */
  inactive: string[];
}

/** `GET /assistant/capabilities` — the registry readout, derived from code. */
export interface AgentCapabilityReadout {
  effort: {
    current: EffortMode;
    modes: readonly EffortMode[];
    /** The active budget. Shape follows the agent; treat as advisory. */
    budget: Record<string, unknown>;
  };
  /** Absent on an agent older than Phase 20. */
  research_providers?: ResearchProviderRow[];
  capabilities: {
    name: string;
    version: string;
    category: string;
    description: string;
    permission: 'read' | 'write' | 'outward';
    requires_grant: string | null;
    enabled: boolean;
  }[];
}

/** `GET /assistant/plans` — one planned turn and how each step landed. */
export interface AgentPlanRow {
  id: string;
  request: string;
  intent: string | null;
  mode: EffortMode;
  status: 'running' | 'completed' | 'partial' | 'failed';
  step_count: number;
  created_at: string;
  completed_at: string | null;
  steps: {
    step_key: string;
    ordinal: number;
    goal: string;
    capability: string;
    status: AgentPlanStepSummary['status'];
    detail: string | null;
  }[];
}

export interface SendResult {
  message: AssistantMessageRow;
  receipts: ReceiptRow[];
  /** Added in Phase 19. Absent from older agents, so always optional. */
  agent?: AgentTurnSummary;
}

export interface PendingActionRow {
  id: string;
  skill: string;
  args: Record<string, unknown>;
  summary: string | null;
  state: string;
  created_at: string;
  expires_at: string;
  /** Why the last attempt did not go through (shown so it can be fixed and retried). */
  result?: string | null;
}

export interface SkillRow {
  name: string;
  description: string;
  side_effect: 'read' | 'write' | 'outward';
  requires_grant: string | null;
}

export interface NotificationRow {
  id: string;
  title: string;
  body: string | null;
  kind: string | null;
  /** In-app route a tap opens, e.g. '/assistant'. */
  deeplink?: string | null;
  /** The schedule that produced it, if any. */
  schedule_id?: string | null;
  read_at: string | null;
  created_at: string;
}

export interface NodeStatus {
  agent: {
    online: boolean;
    last_heartbeat_at: string | null;
    base_url: string | null;
  };
}

/**
 * One moment a schedule will fire, expanded server-side (Phase 11.2).
 *
 * The phone registers a local notification per occurrence and re-arms on
 * every launch, so the OS fires it whether or not the laptop is open and
 * whether or not render is awake. Flat on purpose: a notification needs a
 * time, something to say, and a stable id to deduplicate against.
 */
export interface ScheduleOccurrence {
  /** `<source id>:<ISO instant>` — stable, so a re-arm replaces rather than duplicates. */
  id: string;
  /** The source row's id. A schedule id for `kind:'schedule'`, an event id for `kind:'calendar'`. */
  schedule_id: string;
  name: string;
  action_type: 'notify' | 'report' | 'email' | 'chat_message';
  title: string;
  body: string | null;
  /** ISO 8601, UTC. */
  at: string;
  /**
   * What produced this moment. `'schedule'` is a standing assistant schedule;
   * `'calendar'` is a calendar event's reminder (1h before and at the start,
   * plus any custom reminders). Optional for back-compat — absent means
   * `'schedule'`.
   */
  kind?: 'schedule' | 'calendar';
  /** Which app section tapping the notification should open. */
  deeplink?: 'today' | 'calendar' | 'assistant' | 'schedules';
  /** The specific row to focus on tap (a calendar event id), if any. */
  deeplink_id?: string;
  /** The focused item's instant, so the app can jump to the right day. */
  deeplink_at?: string;
}

/**
 * A connected mailbox, as the client sees it (Phase 7.2).
 *
 * Token columns are never selected, let alone sent. `sync_error` carries the
 * one thing the user can act on — most often "reconnect this mailbox", which
 * is what the 7-day Testing-mode trap looks like from the outside.
 */
export interface GmailAccountRow {
  id: string;
  email: string;
  /**
   * The space-separated OAuth scopes this mailbox was connected with. Presence
   * of `gmail.send` is what distinguishes a read-only mailbox from one MyPro
   * may reply from. Null on rows connected before scopes were recorded.
   */
  scopes: string | null;
  sync_state: 'idle' | 'syncing' | 'error' | string;
  sync_error: string | null;
  /** Non-null once a first backfill has completed. */
  history_id: string | null;
  created_at: string;
}

/** The access a mailbox is connected with (mirror of the server's union). */
export type GmailAccessLevel = 'read' | 'send';

/** Whether a stored scope string grants send. Shared by client and server. */
export function gmailScopesGrantSend(scopes: string | null | undefined): boolean {
  return (scopes ?? '').split(/\s+/).filter(Boolean).includes(
    'https://www.googleapis.com/auth/gmail.send',
  );
}

/* ---- Habits (migration 0027) ----------------------------------------- */

export type HabitFrequencyType = 'daily' | 'every_n_days' | 'weekly' | 'custom' | 'times_per_week';

/** A habit with its completion dates, as `GET /habits` returns it. */
export interface HabitRow {
  id: string;
  title: string;
  icon: string;
  accent_color: string;
  frequency_type: HabitFrequencyType;
  interval_days: number;
  /** Weekdays 0 (Sun) – 6 (Sat) for a custom weekly schedule; empty otherwise. */
  custom_days: number[];
  /** Completions wanted per Mon–Sun week, for `times_per_week`; else null. */
  weekly_target: number | null;
  /** Stay on the daily list every day, even once its target is met. */
  show_every_day: boolean;
  start_date: string;
  reminder_enabled: boolean;
  /** `HH:mm`, in the user's own timezone. */
  reminder_time: string | null;
  last_notified_date: string | null;
  next_run_at?: string | null;
  archived: boolean;
  sort_order: number;
  created_at: string;
  /** Server revision; older cached records must refresh before offline metadata edits. */
  updated_at?: string;
  /** Every local date (`YYYY-MM-DD`) it was done, ascending. */
  logs: string[];
}

/** `GET /habits`: the list plus the server's idea of "today" for this user. */
export interface HabitListResponse {
  today: string;
  timezone: string;
  habits: HabitRow[];
}

/** One habit plus the same `today`, as every single-habit endpoint returns. */
export interface HabitResponse {
  today: string;
  timezone: string;
  habit: HabitRow;
}

export interface HabitInput {
  title: string;
  icon?: string;
  accent_color?: string;
  frequency_type: HabitFrequencyType;
  interval_days?: number;
  custom_days?: number[];
  weekly_target?: number | null;
  show_every_day?: boolean;
  reminder_enabled?: boolean;
  reminder_time?: string | null;
  archived?: boolean;
}

export interface HabitInsight {
  text: string;
  /** 'ai' came from the model; 'fallback' is a rule-based line (agent offline). */
  source: 'ai' | 'fallback';
  cached: boolean;
}

/* ---- Health (migration 0030) ----------------------------------------- */

export type HealthSeverity = 'mild' | 'moderate' | 'severe';
export type MedicationForm = 'pills' | 'syrup' | 'other';

export type HealthMedicationRow = {
  id?: string;
  name: string;
  course_status?: 'active' | 'completed' | 'stopped' | null;
  form?: MedicationForm | null;
  /** Number of pills / fills. */
  quantity?: number | null;
  dosage?: string | null;
  frequency?: string | null;
  started_on?: string | null;
  ended_on?: string | null;
  reason?: string | null;
  observations?: string | null;
};

/**
 * A sickness as `GET /health/records` returns it. A type alias (not an
 * interface) so older callers can still treat it as a plain record.
 */
export type HealthRecordRow = {
  id: string;
  /** The symptom / sickness name. */
  name: string;
  started_on: string;
  /** Null while it is still going on. */
  ended_on: string | null;
  severity: HealthSeverity | null;
  /** Legacy provenance only; episodes have independent membership. */
  parent_record_id?: string | null;
  doctor_visited?: boolean | null;
  /** Doctor or hospital name. */
  doctor?: string | null;
  hospital_location?: string | null;
  /** When you went to the doctor / hospital. */
  consultation_on?: string | null;
  recovery_days?: number | null;
  notes?: string | null;
  health_medications?: HealthMedicationRow[];
  created_at: string;
  last_edited_at?: string | null;
  revision?: number;
  previous_episode_id?: string | null;
  recovery_note?: string | null;
  recovery_history?: { ended_on: string; note: string | null }[];
  /** Always editable, even after recovery. */
  editable: boolean;
  /** Exclusive deadline (ISO), or null for ongoing episodes. */
  editable_until: string | null;
  updates?: HealthUpdateRow[];
};

export type HealthUpdateRow = Omit<HealthRecordRow, 'updates' | 'editable' | 'editable_until'> & {
  update_on: string;
  episode_position: number;
  status?: string | null;
  diagnosis?: string | null;
  health_documents?: { id: string; filename: string; kind?: string | null }[];
  health_symptoms?: { id: string; name: string; started_on?: string | null; severity?: string | null; notes?: string | null }[];
};

export type HealthUpdateInput = Partial<Omit<HealthRecordInput, 'started_on' | 'ended_on' | 'parent_record_id'>> & {
  update_on: string;
  expected_update_id: string;
  expected_revision?: number;
  request_id?: string;
};

export type HealthTrashRow = {id:string; episode_id:string; name:string; deleted_at:string; kind:"episode"|"update"};

export type HealthRecordInput = {
  name: string;
  previous_episode_id?: string | null;
  recovery_note?: string | null;
  request_id?: string;
  update_on?: string;
  expected_revision?: number;
  started_on: string;
  ended_on?: string | null;
  severity?: HealthSeverity | null;
  parent_record_id?: string | null;
  doctor_visited?: boolean | null;
  doctor?: string | null;
  hospital_location?: string | null;
  consultation_on?: string | null;
  recovery_days?: number | null;
  notes?: string | null;
  medications?: HealthMedicationRow[];
};
