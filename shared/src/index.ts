/**
 * @mypro/shared — the platform-injected core shared by the web app and the
 * Android app. Give it a {@link Platform} and get back a configured client:
 *
 *   const { api, auth, env } = createClient({
 *     env: { apiUrl, agentUrl },   // Render only — auth is brokered by Render
 *     storage,                     // web: localStorage adapter; RN: AsyncStorage
 *   });
 */
import type { Platform } from './platform';
import { normalizeEnv } from './env';
import { createAuth } from './auth';
import { createApi } from './api';

export function createClient(platform: Platform) {
  const env = normalizeEnv(platform.env);
  const auth = createAuth(env, {
    storage: platform.storage,
    fetch: platform.fetch,
    refreshMode: platform.refreshMode,
  });
  const { api, forgetAgentBase } = createApi(env, auth, platform.fetch);
  return { env, auth, api, forgetAgentBase };
}

/** The fully-configured client, as returned by {@link createClient}. */
export type MyProClient = ReturnType<typeof createClient>;

export type { Platform, EnvConfig, AuthStorage } from './platform';
export {
  normalizeEnv,
  isApiConfigured,
  isAgentConfigured,
  isBackendConfigured,
  assertApiConfigured,
  assertAgentConfigured,
} from './env';
export {
  createAuth,
  type Auth,
  type AuthOptions,
  type AuthSession,
  type AuthUser,
} from './auth';
export {
  createApi,
  type ApiClient,
  type GmailOAuthStatus,
  type ReaderAskRequest,
  type RevisionNote,
  type RevisionResponse,
  ApiError,
  AgentOfflineError,
} from './api';
export {
  createPdfTextSource,
  groupBlocks,
  ocrParagraphs,
  paragraphsOf,
  groupParagraphs,
  outlineToToc,
  chapterAt,
  emptyDoc,
  isComplete,
  isPdfTextDoc,
  type PdfEngine,
  type PdfHandle,
  type PdfOcr,
  type PdfOcrRegion,
  type PdfPageImage,
  type PdfOutlineNode,
  type PdfBlock,
  type PdfBlockKind,
  type PdfDocInfo,
  type PdfPage,
  type PdfStatus,
  type PdfTextDoc,
  type PdfTextItem,
  type PdfTextRemote,
  type PdfTextSource,
  type PdfTextSourceOptions,
  type PdfTextStore,
  type PdfTocEntry,
} from './pdf';
export { createPdfTextRemote, type PdfTextApi } from './pdfRemote';
export {
  computeReadingStats,
  SESSION_CAP_MIN,
  SESSION_MIN_SECONDS,
  PACE_WINDOW_DAYS,
  type ReadingSessionRow,
  type StatsBook,
  type DayStat,
  type BookPace,
  type ReadingStats,
} from './readingStats';
export {
  computePeriodStats,
  periodRange,
  ringAgainst,
  FINISH_SLACK_SECONDS,
  type StatsPeriod,
  type ListeningSessionRow,
  type PeriodItem,
  type PeriodTotals,
  type PeriodStats,
} from './periodStats';
export {
  nativeOccurrencePlan,
  notificationChannelFor,
  notificationHash,
  notificationLabel,
  notificationCategoryFor,
  hashFromDeeplink,
  pushPresentation,
  ledgerReminderHash,
  parseLedgerReminder,
  type LedgerReminderRoute,
  habitDoneHash,
  parseHabitDone,
  NOTIFICATION_VIEWS,
  NOTIFICATION_ACTIONS,
  SNOOZE_MINUTES,
  type NotificationChannel,
  type NotificationCategory,
  type NotificationView,
} from './notify';
export {
  createNotificationStream,
  type NotificationStream,
  type NotificationStreamOptions,
  type RealtimeConfig,
  type RealtimeState,
} from './realtime';
export { gmailScopesGrantSend } from './types';
export type {
  AnnotationKind,
  LibraryType,
  LibraryItemRow,
  AnnotationRow,
  GmailAccountRow,
  GmailAccessLevel,
  ScheduleOccurrence,
  ScheduleRow,
  AssistantMessageRow,
  AssistantSettingsRow,
  ReceiptRow,
  SendResult,
  EffortMode,
  AgentTurnSummary,
  DisplayBlock,
  AgentPlanStepSummary,
  AgentCapabilityReadout,
  AgentPlanRow,
  ResearchProviderRow,
  InterestRow,
  InterestFindingRow,
  StravaStatus,
  PendingActionRow,
  SkillRow,
  NotificationRow,
  NodeStatus,
  HabitFrequencyType,
  HabitRow,
  HabitListResponse,
  HabitResponse,
  HabitInput,
  HabitInsight,
  HealthSeverity,
  MedicationForm,
  HealthMedicationRow,
  HealthRecordRow,
  HealthTrashRow,
  HealthRecordInput,
  HealthUpdateRow,
  HealthUpdateInput,
} from './types';
export {
  WEEKDAY_SHORT,
  addDays,
  cadenceMode,
  computeStreaks,
  consistency,
  dayNumber,
  frequencyLabel,
  isDueToday,
  isIsoDate,
  localDate,
  localTime,
  nextDueDate,
  normalizeTime,
  recentCycles,
  streakUnit,
  summarizeHabit,
  weekdayOf,
  weekStartDay,
  type CycleState,
  type HabitCadence,
  type HabitSummary,
} from './habits';

export * from './ledger';

export * from './habitReminders';
export { matchesLocalRevision, type LocalRevisionInput, type LocalRevisionRecord, type LocalRevisionSection, type LocalRevisionPart } from './localRevision';
