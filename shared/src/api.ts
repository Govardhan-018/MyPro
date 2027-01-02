import type { LocalRevisionInput, LocalRevisionRecord } from './localRevision';
import type { LedgerInput, LedgerRow } from './ledger';
import type { EnvConfig } from './platform';
import type { RealtimeConfig } from './realtime';
import type { ReadingSessionRow } from './readingStats';
import type { ListeningSessionRow } from './periodStats';
import type { Auth } from './auth';
import { assertAgentConfigured, assertApiConfigured } from './env';
import type {
  AnnotationKind,
  AnnotationRow,
  GmailAccountRow,
  GmailAccessLevel,
  AssistantMessageRow,
  AssistantSettingsRow,
  LibraryItemRow,
  LibraryType,
  NodeStatus,
  NotificationRow,
  PendingActionRow,
  ReceiptRow,
  ScheduleOccurrence,
  ScheduleRow,
  AgentCapabilityReadout,
  AgentPlanRow,
  EffortMode,
  InterestRow,
  InterestFindingRow,
  StravaStatus,
  SendResult,
  SkillRow,
  HabitInput,
  HabitInsight,
  HabitListResponse,
  HabitResponse,
  HealthRecordInput,
  HealthUpdateInput,
  HealthRecordRow,
  HealthTrashRow,
} from './types';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export class AgentOfflineError extends Error {
  constructor() {
    super('Your laptop agent is offline');
    this.name = 'AgentOfflineError';
  }
}

type Query = Record<string, string | number | boolean | undefined>;

/** What the reader sends with "Ask AI" (backend-local `reader-ask.ts`). */
export interface ReaderAskRequest {
  action: 'explain' | 'summarize' | 'define' | 'ask';
  passage: string;
  /** Required for `ask`. */
  question?: string;
  book: { title: string; creator?: string };
  chapter?: string;
  page?: number;
  /** The paragraph around the selection. */
  context?: string;
}

export interface RevisionNote {
  id: string;
  source_id: string;
  source_type: 'book' | 'podcast';
  content: string;
  version: number;
  status: 'idle' | 'generating' | 'complete' | 'failed';
  last_error: string | null;
  updated_at: string | null;
}

export interface RevisionResponse {
  revision: RevisionNote | null;
  source?: {
    id: string;
    type: 'book' | 'podcast';
    title: string;
    creator: string | null;
  };
  stale: boolean;
  generating: boolean;
  empty_reason: string | null;
  /** A failed background job can have no saved revision yet. */
  generation_error?: string | null;
  progress?: { stage: "reading" | "writing" | "saving"; completed: number; total: number } | null;
}

/** What `/gmail/status` reports. */
export interface GmailOAuthStatus {
  configured: boolean;
  source: 'settings' | 'env' | null;
  /** This server's OAuth callback URL (derived server-side), or null if unknown. */
  redirect_uri: string | null;
  /** What a deployer must add (env var names / migration); empty when configured. */
  missing?: string[];
}

function withQuery(path: string, query?: Query): string {
  if (!query) return path;
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== '') params.set(k, String(v));
  }
  const qs = params.toString();
  return qs ? `${path}?${qs}` : path;
}

/** This device's IANA zone, or undefined where Intl cannot say. */
function deviceTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

/** 'api' → backend-render (always on) · 'agent' → backend-local (laptop). */
type Base = 'api' | 'agent';

const AGENT_CACHE_MS = 60_000;

/** What {@link createApi} returns: the typed client plus the agent-cache reset. */
export type ApiClient = ReturnType<typeof createApi>;

/**
 * Build the typed API client. Everything host-specific is injected:
 *   - `env`    resolved configuration (which URLs, whether configured)
 *   - `auth`   source of the bearer token (and, implicitly, the session)
 *   - `fetchImpl` the fetch to use (web/RN global, or a test double)
 *
 * The laptop's URL is normally ephemeral (a Cloudflare quick tunnel changes on
 * every start), so it is discovered from node_status via render rather than
 * baked in. `env.agentUrl`, when set, wins — use it for a fixed tunnel or local
 * development.
 */
export function createApi(
  env: EnvConfig,
  auth: Pick<Auth, 'getAccessToken'> & Partial<Pick<Auth, 'handleUnauthorized' | 'getSession'>>,
  fetchImpl?: typeof fetch,
) {
  const doFetch: typeof fetch =
    fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init));

  let agentBase: { url: string; at: number } | null = null;

  async function resolveAgentBase(): Promise<string> {
    if (env.agentUrl) return env.agentUrl;
    if (agentBase && Date.now() - agentBase.at < AGENT_CACHE_MS) return agentBase.url;

    assertApiConfigured(env);
    const status = await api.nodes.status().catch(() => null);
    const base = status?.agent?.online ? status.agent.base_url : null;
    if (!base) {
      agentBase = null;
      throw new AgentOfflineError();
    }
    const url = `${base.replace(/\/$/, '')}/api/v1`;
    agentBase = { url, at: Date.now() };
    return url;
  }

  /** Call after a failed agent request so the next one re-discovers. */
  function forgetAgentBase(): void {
    agentBase = null;
  }

  async function request<T>(
    base: Base,
    method: string,
    path: string,
    body?: unknown,
    query?: Query,
  ): Promise<T> {
    // Start the revision deadline before agent discovery or auth. A delayed
    // discovery must not send a POST after the UI has timed out and offered Retry.
    const revisionSignal = base === 'agent' && path.startsWith('/assistant/revisions/')
      ? AbortSignal.timeout(15_000) : undefined;
    let root: string;
    if (base === 'agent') {
      // Only the Supabase half must be configured; the URL may be discovered.
      assertAgentConfigured(env);
      root = await resolveAgentBase();
    } else {
      assertApiConfigured(env);
      root = env.apiUrl;
    }

    const token = await auth.getAccessToken();
    if (!token) throw new ApiError('Not signed in', 401);

    const send = (bearer: string) =>
      doFetch(`${root}${withQuery(path, query)}`, {
        method,
        headers: {
          Authorization: `Bearer ${bearer}`,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        ...(revisionSignal ? { signal: revisionSignal } : {}),
      });

    let res = await send(token);

    // The one place an expired/revoked session is detected. A 401 means the
    // server rejected the bearer (expired early, revoked on another device, a
    // clock skew): refresh once (shared across concurrent callers) and retry.
    // If the refresh token is dead the auth layer clears the session and fires
    // the expiry event exactly once — the UI then routes to sign-in. Every
    // later call short-circuits on "Not signed in" without touching the
    // network, so nothing keeps hammering the API with a dead token.
    if (res.status === 401 && auth.handleUnauthorized) {
      const retryWith = await auth.handleUnauthorized(token);
      if (retryWith) {
        res = await send(retryWith);
      } else {
        const still = auth.getSession ? await auth.getSession() : null;
        if (!still) throw new ApiError('Your session has expired. Sign in again.', 401);
        // The session survives (a transient refresh failure): say so honestly
        // instead of pretending the user was signed out.
        throw new ApiError('Could not renew your session — check your connection.', 503);
      }
    }

    if (res.status === 204) return undefined as T;

    const text = await res.text();
    // A cold Render instance or a proxy answers with an HTML error page; never
    // surface "Unexpected token <" to a person.
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        if (res.ok) throw new ApiError('The server sent an unreadable response.', res.status);
        parsed = null;
      }
    }

    if (!res.ok) {
      const message =
        parsed && typeof parsed === 'object' && 'message' in parsed
          ? String((parsed as { message: unknown }).message)
          : `Request failed (${res.status})`;
      throw new ApiError(message, res.status);
    }
    return parsed as T;
  }

  const get = <T>(path: string, query?: Query) => request<T>('api', 'GET', path, undefined, query);
  const post = <T>(path: string, body?: unknown) => request<T>('api', 'POST', path, body);
  const patch = <T>(path: string, body?: unknown) => request<T>('api', 'PATCH', path, body);
  const del = <T>(path: string) => request<T>('api', 'DELETE', path);

  // The personal agent on your laptop — assistant traffic only.
  const agentGet = <T>(path: string, query?: Query) =>
    request<T>('agent', 'GET', path, undefined, query);
  const agentPost = <T>(path: string, body?: unknown) => request<T>('agent', 'POST', path, body);
  const agentPatch = <T>(path: string, body?: unknown) => request<T>('agent', 'PATCH', path, body);

  const api = {
    profile: {
      get: () => get<Record<string, unknown>>('/me'),
      update: (patchBody: Record<string, unknown>) => patch('/me', patchBody),
      heartbeat: (client = 'web') => post('/me/activity', { client }),
      /**
       * Connection details for the notifications socket. The publishable key
       * is the only Supabase value a client ever holds, and it arrives at
       * runtime rather than in the bundle.
       */
      realtime: () => get<RealtimeConfig>('/me/realtime'),
      /**
       * The VAPID public key for `pushManager.subscribe`, or `key: null` when
       * web push is not configured on the server. Served rather than bundled,
       * for the same reason as the realtime config.
       */
      pushKey: () => get<{ key: string | null }>('/me/push'),
    },

    library: {
      list: (q?: { type?: string; status?: string; q?: string }) =>
        get<LibraryItemRow[]>('/library', q),
      get: (id: string) => get<LibraryItemRow>(`/library/${id}`),
      create: (body: {
        type: LibraryType;
        title: string;
        creator?: string;
        status?: string;
        progress?: number;
        cover_url?: string;
        tone?: string;
        details?: Record<string, unknown>;
      }) => post<LibraryItemRow>('/library', body),
      update: (id: string, body: Record<string, unknown>) =>
        patch<LibraryItemRow>(`/library/${id}`, body),
      remove: (id: string) => del(`/library/${id}`),
    },

    collections: {
      list: () => get<Record<string, unknown>[]>('/collections'),
      create: (name: string, sort_order = 0) => post('/collections', { name, sort_order }),
      update: (id: string, body: { name?: string; sort_order?: number }) =>
        patch(`/collections/${id}`, body),
      remove: (id: string) => del(`/collections/${id}`),
      addItem: (id: string, itemId: string) => post(`/collections/${id}/items/${itemId}`),
      removeItem: (id: string, itemId: string) => del(`/collections/${id}/items/${itemId}`),
    },

    reader: {
      localRevisions: (itemId: string) => get<LocalRevisionRecord[]>(`/library/${itemId}/local-revisions`),
      saveLocalRevision: (itemId: string, body: LocalRevisionInput) =>
        post<LocalRevisionRecord>(`/library/${itemId}/local-revisions`, body),

      annotations: (itemId: string) => get<AnnotationRow[]>(`/library/${itemId}/annotations`),
      createAnnotation: (
        itemId: string,
        body: Partial<AnnotationRow> & { kind: AnnotationKind; tags?: string[] },
      ) => post<AnnotationRow>(`/library/${itemId}/annotations`, body),
      updateAnnotation: (id: string, body: Partial<AnnotationRow> & { tags?: string[] }) =>
        patch<AnnotationRow>(`/annotations/${id}`, body),
      mutateOfflineAnnotation: (id: string, body: {action:'edit';expected:string;body:string}|{action:'delete';expected:string}) => post<Record<string,unknown>>(`/annotations/${id}/offline`,body),
      deleteAnnotation: (id: string) => del(`/annotations/${id}`),

      bookmarks: (itemId: string) =>
        get<Record<string, unknown>[]>(`/library/${itemId}/bookmarks`),
      createBookmark: (itemId: string, body: { id?: string; page: number; title?: string }) =>
        post(`/library/${itemId}/bookmarks`, body),
      deleteBookmark: (id: string) => del(`/bookmarks/${id}`),

      readingSession: (itemId: string, body: Record<string, unknown>) =>
        post(`/library/${itemId}/reading-sessions`, body),
      /** Your reading sessions over the last `days` (1–400), oldest first (Phase 14.4). */
      recentSessions: (days = 120) =>
        get<ReadingSessionRow[]>('/reading/sessions', { days }),
      listeningSession: (itemId: string, body: Record<string, unknown>) =>
        post(`/library/${itemId}/listening-sessions`, body),
      /** Your listening sessions over the last `days` (1–400), oldest first. */
      recentListening: (days = 120) =>
        get<ListeningSessionRow[]>('/listening/sessions', { days }),
    },

    /**
     * Extracted PDF text (Phase 10.2). The raw PDF never leaves the device
     * that holds it; only the structured JSON is synced, and Render brokers
     * short-lived signed URLs so the client needs no Supabase credentials.
     */
    pdfText: {
      uploadUrl: (itemId: string) =>
        post<{ url: string; path: string }>(`/library/${itemId}/pdf-text/upload-url`),
      downloadUrl: (itemId: string) =>
        get<{ url: string | null; path: string | null }>(`/library/${itemId}/pdf-text/url`),
      confirm: (itemId: string, body: { path: string; page_count: number; scanned?: boolean }) =>
        post<{ ok: true }>(`/library/${itemId}/pdf-text/confirm`, body),
    },

    knowledge: {
      get: () =>
        get<{ annotations: Record<string, unknown>[]; bookmarks: Record<string, unknown>[] }>(
          '/knowledge',
        ),
    },

    calendar: {
      events: (range?: { from?: string; to?: string }) =>
        get<Record<string, unknown>[]>('/calendar/events', range),
      createEvent: (body: Record<string, unknown>) => post('/calendar/events', body),
      changeOfflineEvent: (id:string, body:{operation:string;expected:string;action:'edit'|'delete'|'complete'|'uncomplete';patch?:Record<string,unknown>}) => post<Record<string,unknown>>(`/calendar/events/${id}/offline-change`,body),
      createOfflineEvent: (body: Record<string, unknown>) => post<Record<string, unknown>>('/calendar/events/offline-create', body),
      updateEvent: (id: string, body: Record<string, unknown>) =>
        patch(`/calendar/events/${id}`, body),
      deleteEvent: (id: string) => del(`/calendar/events/${id}`),
      /** Mark an event done (server enforces the on-the-day, 12h window). */
      completeEvent: (id: string) =>
        post<Record<string, unknown>>(`/calendar/events/${id}/complete`, {}),
      /** Clear a completion. */
      uncompleteEvent: (id: string) => del(`/calendar/events/${id}/complete`),
      categories: () => get<Record<string, unknown>[]>('/calendar/categories'),
      createCategory: (name: string, tone?: string) =>
        post('/calendar/categories', { name, tone }),
      deleteCategory: (id: string) => del(`/calendar/categories/${id}`),
    },

    tasks: {
      list: (status?: string) => get<Record<string, unknown>[]>('/tasks', { status }),
      create: (body: Record<string, unknown>) => post('/tasks', body),
      update: (id: string, body: Record<string, unknown>) => patch(`/tasks/${id}`, body),
      remove: (id: string) => del(`/tasks/${id}`),
    },

    ledger: {
      list: () => get<LedgerRow[]>('/ledger'),
      offlineChange:(id:string,body:Record<string,unknown>)=>post<{id:string}>(`/ledger/${id}/offline-change`,body),
      reminderAction: (id:string,action:'done'|'snooze') => post<{status:'settled'|'snoozed'|'obsolete';repayment_id?:string}>(`/ledger/reminders/${id}/action`,{action}),
      create: (body: LedgerInput & {id:string}) => post<{id:string}>('/ledger', body),
      edit: (id:string, body:LedgerInput) => patch<{id:string}>(`/ledger/${id}`,body),
      remove: (id:string) => del(`/ledger/${id}`),
    },
    health: {
      records: () => get<HealthRecordRow[]>('/health/records'),
      offlineChange:(id:string,body:Record<string,unknown>)=>post<{id:string}>(`/health/records/${id}/offline-change`,body),
      trash: () => get<HealthTrashRow[]>('/health/trash'),
      /** Only `name` and `started_on` are required; medications ride along. */
      create: (body: HealthRecordInput | Record<string, unknown>) =>
        post<HealthRecordRow>('/health/records', body),
      /** Corrections remain available after recovery. */
      update: (id: string, body: Partial<HealthRecordInput> | Record<string, unknown>) =>
        patch<HealthRecordRow>(`/health/records/${id}`, body),
      continue: (id: string, body: HealthUpdateInput) =>
        post<HealthRecordRow>(`/health/records/${id}/updates`, body),
      recover: (id: string, ended_on: string, expected_update_id: string, recovery_note?: string | null, expected_revision?: number) =>
        post<HealthRecordRow>(`/health/records/${id}/recover`, { ended_on, expected_update_id, recovery_note, expected_revision }),
      reopen: (id: string, expected_revision?: number) =>
        post<HealthRecordRow>(`/health/records/${id}/reopen`, { expected_revision }),
      editEpisode: (id: string, body: {title: string; started_on: string; expected_revision?: number}) =>
        patch<HealthRecordRow>(`/health/records/${id}/episode`, body),
      restore: (id: string) => post<HealthRecordRow>(`/health/records/${id}/restore`, {}),
      restoreUpdate: (id: string, updateId: string) => post<HealthRecordRow>(`/health/records/${id}/updates/${updateId}/restore`, {}),
      removeUpdate: (id: string, updateId: string) => del(`/health/records/${id}/updates/${updateId}`) as Promise<HealthRecordRow>,
      remove: (id: string) => del(`/health/records/${id}`),
      /** Legacy native Android symptom route. */
      addSymptom: (id: string, body: Record<string, unknown>) =>
        post(`/health/records/${id}/symptoms`, body),
      // assistant consent
      grant: () => get<Record<string, unknown> | null>('/health/grant'),
      createGrant: (minutes = 60, scope: 'read' | 'read_write' = 'read') =>
        post('/health/grant', { minutes, scope }),
      revokeGrant: () => del('/health/grant'),
    },

    notifications: {
      list: (unread = false) => get<NotificationRow[]>('/notifications', { unread }),
      markRead: (id: string) => patch(`/notifications/${id}/read`),
      markAllRead: () => patch('/notifications/read-all'),
      /** Delete the read ones; unread notifications are kept. */
      clearRead: () => del('/notifications'),
    },

    devices: {
      list: () => get<Record<string, unknown>[]>('/devices'),
      register: (body: {
        channel_type: 'web_push' | 'fcm' | 'telegram';
        token: string;
        platform?: string;
        /** ISO time this device last armed its local notifications. */
        armed_at?: string;
        armed_occurrences?: string[];
      }) => post<{ id: string; channel_type: string; platform: string | null }>('/devices', body),
      remove: (id: string) => del(`/devices/${id}`),
      /**
       * Withdraw by the token itself — a browser that has just unsubscribed
       * knows its subscription but not the row id we filed it under.
       */
      unregister: (token: string) => post('/devices/unregister', { token }),
      channels: () => get<Record<string, unknown>[]>('/devices/channels'),
      setChannel: (type: string, enabled: boolean) =>
        post('/devices/channels', { type, enabled }),
    },

    /**
     * Gmail (Phase 7). Render owns all of it: it is the only half holding the
     * OAuth tokens and the key that decrypts them.
     */
    gmail: {
      /**
       * Whether the server can run a connect flow at all, where its Google app
       * credentials come from, and the callback URL the server answers on (for
       * the one-time developer setup — never something a user types).
       */
      status: () => get<GmailOAuthStatus>('/gmail/status'),
      /** Status of the in-app Google OAuth app credentials (never the secret). */
      oauthConfig: () => get<GmailOAuthStatus>('/gmail/oauth-config'),
      /** Save the Google OAuth app credentials (stored encrypted, write-only). */
      saveOauthConfig: (body: { client_id: string; client_secret: string }) =>
        post<GmailOAuthStatus>('/gmail/oauth-config', body),
      /** Delete the in-app credentials. */
      deleteOauthConfig: () => del<GmailOAuthStatus>('/gmail/oauth-config'),
      accounts: () => get<GmailAccountRow[]>('/gmail/accounts'),
      /**
       * Start connecting a mailbox: returns Google's consent URL. Google's
       * redirect lands on render, which returns to the web app (`?gmail=…`)
       * or, from the Android app, to `mypro://gmail?…`. `mode` chooses the
       * access requested for this mailbox: read-only, or read + send.
       */
      connect: (mode: GmailAccessLevel = 'send', returnTo: 'web' | 'app' = 'web') =>
        post<{ url: string }>('/gmail/connect', { mode, return_to: returnTo }),
      removeAccount: (id: string) => del(`/gmail/accounts/${id}`),
      /** Send a real test email now (to yourself by default) — no approval step. */
      testSend: (to?: string) =>
        post<{ ok: true; id: string; from: string }>('/gmail/test-send', to ? { to } : {}),
      /**
       * Sync now. Request-driven on purpose — render is allowed to sleep, so
       * there is no cron to be killed by it (the lesson of Phase 11).
       */
      sync: () =>
        post<{
          results: {
            account: string;
            fetched: number;
            stored: number;
            mode: string;
            error?: string;
          }[];
        }>('/gmail/sync'),
      messages: (accountId?: string, limit = 50) =>
        get<Record<string, unknown>[]>('/gmail/messages', { accountId, limit }),
    },

    schedules: {
      list: () => get<ScheduleRow[]>('/schedules'),
      get: (id: string) => get<ScheduleRow>(`/schedules/${id}`),
      create: (body: Record<string, unknown>) => post<ScheduleRow>('/schedules', body),
      update: (id: string, body: Record<string, unknown>) =>
        patch<ScheduleRow>(`/schedules/${id}`, body),
      remove: (id: string) => del(`/schedules/${id}`),
      offlineChange: (id:string,body:{operation:string;action:'create'|'edit'|'delete';expected?:string;previous?:string;queued_at?:string;legacy_queued_at?:string;input?:Record<string,unknown>})=>
        post<ScheduleRow|{id:string;deleted?:true}>(`/schedules/${id}/offline-change`,body),
      runs: (id: string) => get<Record<string, unknown>[]>(`/schedules/${id}/runs`),
      /**
       * Flattened firing times for the next `hours` (Phase 11.2). The phone
       * arms one local notification per occurrence, which is what makes a
       * brief land on time with the laptop shut and render asleep. Expanded
       * server-side so the recurrence maths — and luxon — stay off the device.
       */
      /** `tz` (the device's zone) places an all-day item's morning reminder. */
      upcoming: (hours = 48, tz = deviceTimeZone()) =>
        get<ScheduleOccurrence[]>('/schedules/upcoming', { hours, tz }),
    },

    /** All assistant traffic goes straight to the laptop (backend-local). */
    assistant: {
      conversation: () => agentGet<Record<string, unknown>>('/assistant/conversation'),
      messages: (limit = 50) => agentGet<AssistantMessageRow[]>('/assistant/messages', { limit }),
      /**
       * Returns the reply, receipts for anything it did along the way, and —
       * since Phase 19 — what it planned and what verification made of it.
       * `mode` overrides the stored effort for this one message only.
       */
      send: (content: string, mode?: EffortMode) =>
        agentPost<SendResult>('/assistant/messages', mode ? { content, mode } : { content }),
      /** What this agent can do right now, plus the effort modes. */
      capabilities: () => agentGet<AgentCapabilityReadout>('/assistant/capabilities'),
      /** Recent plans with each step's verified outcome. */
      plans: (limit = 10) => agentGet<AgentPlanRow[]>('/assistant/plans', { limit }),
      clear: (mode: 'wipe' | 'archive' = 'wipe') => agentPost<{ ok: true; mode: 'wipe' | 'archive' }>('/assistant/clear', { mode }),
      notificationSettings: () => agentGet<{automatic_enabled:boolean;categories:Record<string,boolean>;quiet_start:string;quiet_end:string;daily_limit:number}>('/assistant/notifications/settings'),
      updateNotificationSettings: (body:{automatic_enabled:boolean;categories:Record<string,boolean>;quiet_start:string;quiet_end:string;daily_limit:number}) => agentPatch<typeof body>('/assistant/notifications/settings',body),
      testNotification: (delay_minutes:0|2=0) => agentPost<{id:string;status:string;reason:string}>('/assistant/notifications/test',{delay_minutes}),
      notificationDebug: () => agentGet<{clock:{started_at:string;finished_at:string|null;status:string;reason:string|null;queued:number|null}|null;devices:{id:string;channel_type:string;platform:string}[];deliveries:{job_id:string;device_id:string;status:string;reason:string;updated_at:string;received_at:string|null}[];web_push_configured:boolean;action_configured:boolean}>('/assistant/notifications/debug'),
      notificationJobs: () => agentGet<Array<{id:string;category:string;due_at:string;status:string;reason:string;attempts:number}>>('/assistant/notifications/jobs'),
      settings: () => agentGet<AssistantSettingsRow>('/assistant/settings'),
      updateSettings: (body: Partial<AssistantSettingsRow>) =>
        agentPatch<AssistantSettingsRow>('/assistant/settings', body),
      persona: () => agentGet<Record<string, unknown>>('/assistant/persona'),
      updatePersona: (body: Record<string, unknown>) => agentPatch('/assistant/persona', body),
      /**
       * "Ask AI" on a passage in the reader: one answer, outside the chat, so
       * reading questions do not fill the conversation (Phase 14.5).
       */
      readerAsk: (body: ReaderAskRequest) =>
        agentPost<{ answer: string }>('/assistant/reader/ask', body),
      /** Read cached state without spending an AI call. */
      revision: (itemId: string) =>
        agentGet<RevisionResponse>(`/assistant/revisions/${itemId}`),
      /** Generates only when the server detects relevant source changes. */
      generateRevision: (itemId: string) =>
        agentPost<RevisionResponse>(`/assistant/revisions/${itemId}`, {}),
      /** Rebuilds the complete note while keeping the saved copy until success. */
      regenerateRevision: (itemId: string) =>
        agentPost<RevisionResponse>(`/assistant/revisions/${itemId}`, { force: true }),
    },

    /** Things the companion watches for you (Phase 20.6). Render-owned, so
     *  the list works whether or not the laptop is awake. */
    interests: {
      list: (includePaused = false) =>
        get<InterestRow[]>('/interests', includePaused ? { include_paused: 'true' } : {}),
      findings: (limit = 20) => get<InterestFindingRow[]>('/interests/findings', { limit }),
      create: (body: Partial<InterestRow> & { entity: string }) =>
        post<InterestRow>('/interests', body),
      update: (id: string, body: Partial<InterestRow>) =>
        patch<InterestRow>(`/interests/${id}`, body),
      remove: (id: string) => del(`/interests/${id}`),
    },

    /** Strava, connected and read on render — it holds the tokens. */
    strava: {
      status: () => get<StravaStatus>('/strava/status'),
      connect: () => post<{ url: string }>('/strava/connect', {}),
      disconnect: () => del('/strava/account'),
    },

    /** What the companion can do, what it did, and what awaits your approval. */
    skills: {
      list: () => agentGet<SkillRow[]>('/skills'),
      invocations: () => agentGet<ReceiptRow[]>('/skills/invocations'),
      pending: () => agentGet<PendingActionRow[]>('/skills/pending'),
      /**
       * Approve (and, for an email, send). `edits` replaces the drafted
       * recipient/subject/text first. `retry: true` in the answer means it
       * certainly was not sent and is back in the queue.
       */
      approve: (id: string, edits?: { to?: string; subject?: string; body?: string }) =>
        agentPost<{ ok: boolean; executed: boolean; reason?: string; retry?: boolean; id?: string }>(
          `/skills/pending/${id}/approve`,
          edits ?? {},
        ),
      reject: (id: string) => agentPost<{ ok: boolean }>(`/skills/pending/${id}/reject`),
    },

    /**
     * Habits (migration 0027). Binary, today-only: `toggleToday` is the one
     * write to a habit's history, and the server refuses any date that is not
     * today in your timezone. The insight is generated on the agent by the
     * lightest configured model and cached server-side.
     */
    habits: {
      list: () => get<HabitListResponse>('/habits'),
      get: (id: string) => get<HabitResponse>(`/habits/${id}`),
      create: (body: HabitInput) => post<HabitResponse>('/habits', body),
      update: (id: string, body: Partial<HabitInput>) =>
        patch<HabitResponse>(`/habits/${id}`, body),
      editOfflineMetadata: (id: string, body: {expected:string; patch:Partial<Pick<HabitInput,'title'|'icon'|'accent_color'>>}) =>
        post<HabitResponse>(`/habits/${id}/offline-metadata`,body),
      remove: (id: string) => del(`/habits/${id}`),
      /** `done` sets the state (idempotent); omitted, it flips it. */
      toggleToday: (id: string, body: { date?: string; done?: boolean } = {}) =>
        post<HabitResponse>(`/habits/${id}/toggle-today`, body),
      snooze: (id:string,date:string) => post<{at:string}>(`/habits/${id}/snooze`,{date}),
      insight: (id: string) => get<HabitInsight>(`/habits/${id}/insight`),
    },

    /** Presence — lets the UI grey the assistant out when the laptop is asleep. */
    nodes: {
      status: () => get<NodeStatus>('/nodes/status'),
    },
  };

  return { api, forgetAgentBase };
}
