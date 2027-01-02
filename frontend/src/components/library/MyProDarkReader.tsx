import { readerLocalContext } from "../../lib/localAiContext";
import { routedAi,getAiMode,setAiMode,type AiMode,type AiSource } from "../../lib/aiRouting";
import type { ReaderAction } from "../../lib/localAi";
import { appendAiHistory,readAiHistory,type ReaderAiEntry } from "../../lib/readerAiHistory";
import { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback } from "react";
import { createPortal } from "react-dom";
import { Loading } from "../ui";
import { DEFAULT_READER_FONT, READER_FONTS, readerFontStack, type ReaderFontId } from "../../lib/fonts";
import {
  AlignLeft,
  AlignJustify,
  ArrowLeft,
  Bookmark,
  BookmarkCheck,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  Columns2,
  Copy,
  FileText,
  Focus,
  HelpCircle,
  Highlighter,
  Keyboard,
  Layers,
  List,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  Pencil,
  Plus,
  Quote,
  Search,
  Send,
  SlidersHorizontal,
  StickyNote,
  Tag,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
  MessageCircle as Sparkles,
  Info,
  Check,
} from "lucide-react";
import type {
  LibraryItem,
  ReaderTheme,
  BookmarkItem,
  NoteItem,
  HighlightItem,
  TocChapter,
  Annotation,
  AnnotationKind,
  AnnotationColor,
} from "../../types/library";
import {
  sampleBookPages,
  creativeActToc,
  type BookPageContent,
} from "../../data/sampleReadingData";
import { chapterAt, type ReaderAskRequest } from "@mypro/shared";
import { usePdfText, type PdfDownloadProgress } from "../../lib/usePdfText";
import { uuid } from "../../lib/outbox";
import { writeHighlightOffset, removeHighlightOffset } from "../../lib/highlightOffsets";
import { api, AgentOfflineError, forgetAgentBase } from "../../lib/api";
import { Markdown } from "../assistant/Markdown";
import { annotationsToMarkdown, exportFileName } from "../../lib/annotationExport";
import { inShell } from "../../lib/shell";
import { motion } from "framer-motion";
import { Segment, tapFeedback } from "../settings/MotionControls";
import { pageAtReadingLine } from "./readerNavigation";
import { usePageSwipe } from "./usePageSwipe";
import { selectedPassages, completePassageWords, highlightSegments, type PassagePart } from "./readerSelection";
import { captureReadingAnchor, readReadingPositions, restoreReadingAnchor, saveReadingAnchor, type ReadingAnchor } from "../../lib/readingHabit";
import { OriginalPdfPage } from "./OriginalPdfPage";
import { normalizeExperience, appearanceFor, READER_EXPERIENCES, type ReaderExperience } from "./readerAppearance";

interface MyProDarkReaderProps {
  book: LibraryItem;
  isOpen: boolean;
  onClose: () => void;
  onOpenAiSettings?:()=>void;
  onSaveProgress: (
    itemKey: string,
    currentPage: number,
    totalPages: number,
    bookmarks: BookmarkItem[],
    notes: NoteItem[],
    highlights: HighlightItem[],
    annotations: Annotation[],
    removedAnnotations: ReadonlySet<string>,
    removedBookmarks: ReadonlySet<number>,
  ) => void;
  colorMode?: boolean;
  /** Fired after the requested page has committed and the browser has painted it. */
  onFirstPageRendered?: () => void;
  /** Honest byte progress from a remote PDF, when its response exposes it. */
  onLoadProgress?: (progress: PdfDownloadProgress) => void;
  /** Opening failures belong to the opening surface, which owns Retry. */
  onLoadError?: (message: string) => void;
  /**
   * Open on this paragraph rather than the remembered page — a library-wide
   * search result (Phase 14.1). The query carries over into the in-book
   * search so the next match is one key away.
   */
  openAt?: { page: number; paragraph: number; query?: string; anchor?: ReadingAnchor } | null;
}

type AnnFilter = "All" | AnnotationKind | "bookmark";
type AnnSort = "page" | "recent" | "type";
type ReadingMode = "paginated" | "continuous";

const ANNOTATION_META: Record<
  AnnotationKind,
  { label: string; plural: string; color: AnnotationColor; Icon: typeof StickyNote }
> = {
  note: { label: "Note", plural: "Notes", color: "lavender", Icon: StickyNote },
  quote: { label: "Quote", plural: "Quotes", color: "cyan", Icon: Quote },
  summary: { label: "Summary", plural: "Summaries", color: "mint", Icon: FileText },
  question: { label: "Question", plural: "Questions", color: "coral", Icon: HelpCircle },
  highlight: { label: "Highlight", plural: "Highlights", color: "yellow", Icon: Highlighter },
};

const HIGHLIGHT_COLORS: AnnotationColor[] = ["yellow", "lavender", "cyan", "mint", "coral"];

/** Enough hits to be useful; past this the count is shown as "200+". */
const SEARCH_LIMIT = 200;

/** The three spacings worth one tap; the slider covers everything between. */
const LINE_PRESETS = [
  { value: 1.5, label: "Snug" },
  { value: 1.7, label: "Normal" },
  { value: 1.9, label: "Airy" },
] as const;

/** Any spacing the slider can produce, not just the presets. */
const LINE_MIN = 1.2;
const LINE_MAX = 2.4;

/** Type size range, px. 26 is for reading on a phone at arm's length. */
const FONT_MIN = 14;
const FONT_MAX = 26;

/** A laptop: the panel can sit beside the page instead of over it. */
const DESKTOP_QUERY = "(min-width: 1024px)";
/** Wide enough for two pages side by side at a readable measure. */
const SPREAD_QUERY = "(min-width: 1180px)";

/** Average adult reading speed for prose, words per minute. */
const READING_WPM = 230;

const matchesMedia = (query: string) =>
  typeof window !== "undefined" && window.matchMedia(query).matches;

/** Live `matchMedia`, so resizing the window re-lays the reader. */
function useMedia(query: string): boolean {
  const [matches, setMatches] = useState(() => matchesMedia(query));
  useEffect(() => {
    const mq = window.matchMedia(query);
    const update = () => setMatches(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, [query]);
  return matches;
}

/** "12 min", "1 h 5 min". */
function formatMinutes(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length;

/** The quick questions "Ask AI" offers before you type your own. */
const ASK_ACTIONS: { id: Exclude<ReaderAction, "ask">; label: string }[] = [
  { id: "explain", label: "Explain" },
  { id: "simpler", label: "Simpler" },
  { id: "example", label: "Example" },
  { id: "summarize", label: "Summarize" },
  { id: "define", label: "Define" },
  { id: "quiz", label: "Quiz me" },
];
const ASK_LABEL: Record<ReaderAction, string> = {
  explain: "Explanation",
  simpler:"Simpler explanation",
  example:"Example",
  quiz:"Recall question",
  summarize: "Summary",
  define: "Definition",
  ask: "Answer",
};

/** One "Ask AI" exchange about a selected passage. */
interface AskState {
  passage: string;
  page: number;
  paragraph: number;
  /** The paragraph the selection sits in. */
  context?: string;
  chapter?: string;
  question: string;
  /** What the shown answer (or the pending request) was for. */
  action?: ReaderAction;
  source?: AiSource;
  phase?: string;
  historyWarning?: string;
  anchorStart?:number;
  followup?:string;
  loading: boolean;
  answer?: string;
  error?: string;
  /** Set once the answer is filed as a note, so it is not filed twice. */
  saved?: boolean;
}

/** Every shortcut, for the `?` sheet. One list, so the sheet cannot drift from the handler. */
const SHORTCUTS: { keys: string[]; label: string }[] = [
  { keys: ["←", "→"], label: "Previous / next page" },
  { keys: ["/"], label: "Search the book" },
  { keys: ["Ctrl", "F"], label: "Search the book" },
  { keys: ["T"], label: "Contents" },
  { keys: ["N"], label: "Notes & highlights" },
  { keys: ["B"], label: "Bookmark this page" },
  { keys: ["S"], label: "Reading settings" },
  { keys: ["F"], label: "Focus mode" },
  { keys: ["+", "−"], label: "Larger / smaller text" },
  { keys: ["?"], label: "This list" },
  { keys: ["Esc"], label: "Close / leave focus mode" },
];

/**
 * Column width presets, stored as their desktop measure. On a desktop they set
 * the column's max width; on a phone — where every one of them is wider than
 * the screen, so they used to do nothing — they set the page margins instead.
 */
const WIDTH_PRESETS = [
  { value: 640, label: "Narrow", id: "narrow", measure: 600 },
  { value: 720, label: "Comfort", id: "comfort", measure: 720 },
  { value: 800, label: "Wide", id: "wide", measure: 900 },
] as const;
const widthPreset = (value: number) => WIDTH_PRESETS.find((w) => w.value === value) ?? WIDTH_PRESETS[1];

/* ---- Display preferences -------------------------------------------------
 * Theme, type size, spacing, column width, ruled paper and reading mode are
 * how *you* read, not properties of one book, and they were state with a
 * hard-coded default — so every book opened back at dark/17px/continuous no
 * matter what you had set a minute earlier. They live on the device.
 * ------------------------------------------------------------------------ */
const PREFS_KEY = 'mypro.reader.display';

interface ReaderPrefs {
  theme: ReaderTheme;
  fontSize: number;
  lineSpacing: number;
  readingWidth: number;
  experience: ReaderExperience;
  haptics: boolean;
  readingMode: ReadingMode;
  /** The typeface the page is set in (lib/fonts READER_FONTS). */
  readerFont: ReaderFontId;
  /** Paginated mode on a wide screen shows two pages, like an open book. */
  spread: boolean;
  /** On a laptop, whether the Contents/Notes panel was left open beside the page. */
  panelPinned: boolean;
}

/**
 * A laptop is read from further away than a phone, so it starts a size up.
 * Only the default: anything you have set yourself is kept.
 */
const defaultFontSize = () => 19;

const DEFAULT_PREFS: ReaderPrefs = {
  theme: 'original',
  fontSize: 19,
  lineSpacing: 1.6,
  readingWidth: 720,
  experience: 'leaf',
  haptics: true,
  readingMode: 'paginated',
  readerFont: DEFAULT_READER_FONT,
  spread: true,
  panelPinned: false,
};

function readPrefs(): ReaderPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return { ...DEFAULT_PREFS, fontSize: defaultFontSize() };
    const saved = JSON.parse(raw) as Partial<ReaderPrefs>;
    // Validate rather than trust: a stale or hand-edited value must not be
    // able to render the page unreadable.
    const oneOf = <T,>(value: unknown, allowed: readonly T[], fallback: T): T =>
      allowed.includes(value as T) ? (value as T) : fallback;
    const clamp = (value: unknown, min: number, max: number, fallback: number) =>
      typeof value === 'number' && value >= min && value <= max ? value : fallback;
    return {
      theme: appearanceFor(normalizeExperience(saved.experience, saved.theme)).theme,
      fontSize: clamp(saved.fontSize, FONT_MIN, FONT_MAX, defaultFontSize()),
      // A free range now, not three fixed steps — the slider can land anywhere.
      lineSpacing: clamp(saved.lineSpacing, LINE_MIN, LINE_MAX, DEFAULT_PREFS.lineSpacing),
      readingWidth: oneOf(saved.readingWidth, [640, 720, 800] as const, DEFAULT_PREFS.readingWidth),
      experience: normalizeExperience(saved.experience, saved.theme),
      haptics: saved.haptics !== false,
      readingMode: oneOf(
        saved.readingMode,
        ['paginated', 'continuous'] as const,
        DEFAULT_PREFS.readingMode,
      ),
      readerFont: oneOf(
        saved.readerFont,
        READER_FONTS.map((f) => f.id),
        DEFAULT_PREFS.readerFont,
      ),
      spread: saved.spread !== false,
      panelPinned: saved.panelPinned === true,
    };
  } catch {
    return { ...DEFAULT_PREFS, fontSize: defaultFontSize() };
  }
}

function writePrefs(prefs: ReaderPrefs): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* private mode / storage disabled — the session keeps them anyway */
  }
}

const ANN_FILTERS: { id: AnnFilter; label: string }[] = [
  { id: "All", label: "All" },
  { id: "note", label: "Notes" },
  { id: "highlight", label: "Highlights" },
  { id: "quote", label: "Quotes" },
  { id: "summary", label: "Summaries" },
  { id: "question", label: "Questions" },
  { id: "bookmark", label: "Bookmarks" },
];

/** Map a legacy HighlightItem color onto the annotation accent palette. */
function toAnnotationColor(color: string): AnnotationColor {
  if (color === "peach") return "coral";
  if (color === "monochrome") return "yellow";
  if (color === "lavender" || color === "cyan" || color === "mint" || color === "yellow") {
    return color;
  }
  return "yellow";
}

/** Map an annotation accent back onto the legacy HighlightItem palette. */
function toHighlightColor(color?: AnnotationColor): HighlightItem["color"] {
  if (color === "coral") return "peach";
  if (color === "yellow") return "monochrome";
  if (color === "lavender" || color === "cyan" || color === "mint") return color;
  return "monochrome";
}

/**
 * When an annotation was made, as a sortable number.
 *
 * `createdAt` is an ISO timestamp for anything loaded from the server and a
 * human phrase ("Just now", "Earlier") for the rest, so neither string
 * comparison nor `Date.parse` alone can order the list. Annotations created in
 * this session carry their time in their id, which covers the gap.
 */
function recencyOf(a: Annotation): number {
  const parsed = Date.parse(a.createdAt);
  if (!Number.isNaN(parsed)) return parsed;
  const fromId = /^ann-(\d+)$/.exec(a.id);
  return fromId ? Number(fromId[1]) : 0;
}

/** `createdAt` for the sidebar: an ISO stamp read as a date, anything else as-is. */
function stampLabel(value: string): string {
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed) || !/^\d{4}-\d{2}-\d{2}/.test(value)) return value;
  const date = new Date(parsed);
  const now = new Date();
  return date.toDateString() === now.toDateString()
    ? date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
    : date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** Seed the unified annotation list from any legacy notes/highlights on the book. */
function seedAnnotations(book: LibraryItem): Annotation[] {
  if (book.annotations?.length) return book.annotations;
  const seeded: Annotation[] = [];
  book.highlights?.forEach((hl, index) =>
    seeded.push({
      id: hl.id || `seed-hl-${index}`,
      kind: "highlight",
      page: hl.page,
      paragraph: 0,
      anchorText: hl.text,
      color: toAnnotationColor(hl.color),
      createdAt: "Earlier",
    }),
  );
  book.notes?.forEach((note, index) =>
    seeded.push({
      id: note.id || `seed-nt-${index}`,
      kind: "note",
      page: note.page,
      paragraph: 0,
      anchorText: note.text,
      body: note.text,
      color: "lavender",
      createdAt: note.createdAt,
    }),
  );
  return seeded;
}

export function MyProDarkReader({
  book,
  isOpen,
  onClose,
  onOpenAiSettings,
  onSaveProgress,
  colorMode = false,
  openAt = null,
  onFirstPageRendered,
  onLoadProgress,
  onLoadError,
}: MyProDarkReaderProps) {
  // Real PDF text (Roadmap Phase 10). Extraction runs on whichever device
  // holds the file; every other device reads the JSON it produced. The sample
  // pages below are the fallback for items with no PDF attached at all.
  const { source: pdfText, revision: pdfRevision } = usePdfText(book, isOpen, onLoadProgress);
  const pdfStatus = pdfText?.status ?? "unavailable";
  const hasAttachedPdf = Boolean(book.pdfFileName || book.pdfUrl || book.pdfStorageOption);
  const hasPdfText = hasAttachedPdf && pdfStatus !== "unavailable";
  const totalPages = pdfText?.pageCount || book.totalPages || 1;
  // Page 1, not 128. The old default opened a book you had never read in the
  // middle, while `flowStart` below still began at 1 — so the crumb and the
  // page you were looking at disagreed until the first scroll corrected it.
  const [currentPage, setCurrentPage] = useState<number>(book.currentPage || 1);
  const currentPageRef = useRef(currentPage);
  const updatePage = useCallback((page: number) => {
    if (currentPageRef.current === page) return;
    currentPageRef.current = page;
    setCurrentPage(page);
  }, []);
  /** This device's reading preferences, restored from the last session. */
  const [prefs] = useState<ReaderPrefs>(readPrefs);
  const [experience, setExperience] = useState<ReaderExperience>(prefs.experience);
  const [haptics, setHaptics] = useState(prefs.haptics);
  const appearance = appearanceFor(experience);
  const theme = appearance.theme;
  const [zoomLevel, setZoomLevel] = useState<number>(100);
  /** A laptop-width window: the panel docks beside the page, focus mode, shortcuts. */
  const isDesktop = useMedia(DESKTOP_QUERY);
  const spreadFits = useMedia(SPREAD_QUERY);
  const reducedMotion = useMedia("(prefers-reduced-motion: reduce)");
  // On a phone the panel slides over the page, so it starts closed — reading
  // is the default state of a reader. On a laptop it sits beside the page
  // without covering anything, so it comes back however you left it.
  const [isSidebarOpen, setIsSidebarOpen] = useState(
    () => prefs.panelPinned && matchesMedia(DESKTOP_QUERY),
  );
  const [panelPinned, setPanelPinned] = useState<boolean>(prefs.panelPinned);
  const [sidebarTab, setSidebarTab] = useState<
    "toc" | "thumbnails" | "bookmarks" | "annotations"
  >("toc");
  const [searchQuery, setSearchQuery] = useState("");
  const [isSearching, setIsSearching] = useState(false);
  /** Which hit of {@link searchHits} is showing. */
  const [searchIndex, setSearchIndex] = useState(0);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [fontSize, setFontSize] = useState<number>(prefs.fontSize);
  const [lineSpacing, setLineSpacing] = useState<number>(prefs.lineSpacing);
  const [readingWidth, setReadingWidth] = useState<number>(prefs.readingWidth);
  const [readerFont, setReaderFont] = useState<ReaderFontId>(prefs.readerFont);
  // Continuous is the default: one column you scroll top to bottom, pages
  // loading in as you reach them. Paged mode is still a setting.
  const [readingMode, setReadingMode] = useState<ReadingMode>(prefs.readingMode);
  const [spread, setSpread] = useState<boolean>(prefs.spread);
  /** Two pages side by side: paged mode, the setting on, and room for both. */
  const spreadActive = readingMode === "paginated" && spread && spreadFits;
  /** How far one page turn goes. */
  const pageStep = spreadActive ? 2 : 1;
  const [isFullscreen, setIsFullscreen] = useState(false);
  /** Laptop focus mode: the bars leave until the pointer reaches an edge. */
  const [focusMode, setFocusMode] = useState(false);
  const [reveal, setReveal] = useState<"top" | "bottom" | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [quietChrome, setQuietChrome] = useState(false);
  const [turnMotion, setTurnMotion] = useState<1 | -1 | null>(null);
  const chromeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** What is being typed in the page box, until Enter or blur commits it. */
  const [pageDraft, setPageDraft] = useState<string | null>(null);
  /** First page shown in the thumbnails panel (24 at a time). */
  const [thumbStart, setThumbStart] = useState(1);

  // Never seed demo bookmarks: `readerSync.flush` treats anything not loaded
  // from the server as new, so these two were *created* against whichever book
  // you opened without any.
  const [bookmarks, setBookmarks] = useState<BookmarkItem[]>(book.bookmarks ?? []);
  const [annotations, setAnnotations] = useState<Annotation[]>(() => seedAnnotations(book));
  const [pagePainted, setPagePainted] = useState(false);
  const bookmarksTouched = useRef(false);
  const annotationsTouched = useRef(false);
  const removedBookmarkPages = useRef(new Set<number>());
  const removedAnnotationIds = useRef(new Set<string>());

  // The reader now opens before the notes request finishes. Hydrate those
  // secondary details when they arrive, without discarding anything the user
  // has already created during this reading session.
  useEffect(() => {
    if (!book.bookmarks) return;
    setBookmarks((current) => {
      if (!bookmarksTouched.current) return book.bookmarks ?? current;
      const pages = new Set(current.map((bookmark) => bookmark.page));
      return [...current, ...book.bookmarks!.filter((bookmark) => !pages.has(bookmark.page) && !removedBookmarkPages.current.has(bookmark.page))];
    });
  }, [book.bookmarks]);
  useEffect(() => {
    if (!book.annotations) return;
    setAnnotations((current) => {
      if (!annotationsTouched.current) return book.annotations ?? current;
      const ids = new Set(current.map((annotation) => annotation.id));
      return [...current, ...book.annotations!.filter((annotation) => !ids.has(annotation.id) && !removedAnnotationIds.current.has(annotation.id))];
    });
  }, [book.annotations]);

  // Native selection drives the docked contextual toolbar.
  const [selection, setSelection] = useState<{
    text: string;
    page: number;
    paragraph: number;
    parts: PassagePart[];
  } | null>(null);
  const [highlightPicker, setHighlightPicker] = useState(false);
  const [originalPage, setOriginalPage] = useState<number | null>(null);
  /** The "Ask AI" panel, when open. */
  const [ask, setAsk] = useState<AskState | null>(null);
  /** Ignores an answer that arrives after its panel was closed or re-asked. */
  const askSeq = useRef(0);
  const askCancel=useRef<(()=>void)|null>(null);
  const [aiMode,setMode]=useState<AiMode>(getAiMode);
  const [askFull,setAskFull]=useState(false);
  const dragY=useRef<number|null>(null);
  const dragged=useRef(false);
  const askSheetRef=useRef<HTMLElement|null>(null);
  const askBodyRef=useRef<HTMLDivElement|null>(null);
  const askResultRef=useRef<HTMLDivElement|null>(null);
  const revealedResult=useRef(false);
  const [aiHistory,setAiHistory]=useState<ReaderAiEntry[]>([]);
  const [showAiHistory,setShowAiHistory]=useState(false);
  const [recallEnabled,setRecallEnabled]=useState(()=>{try{return localStorage.getItem("mypro.reader-recall")!=="off";}catch{return true;}});
  useEffect(()=>{let live=true;if(book.id)void readAiHistory(book.id).then(v=>{if(live)setAiHistory(v);}).catch(()=>{});return()=>{live=false;askSeq.current++;askCancel.current?.();};},[book.id]);

  // Open annotation editor (compact popover / mobile bottom-sheet).
  const [editor, setEditor] = useState<{
    id?: string;
    kind: AnnotationKind;
    page: number;
    paragraph: number;
    anchorText: string;
    title: string;
    body: string;
    tags: string;
  } | null>(null);

  // The continuous column runs from `flowStart` to `flowEnd`; the end grows as
  // you approach the bottom, and jumping (TOC, scrubber, page box) restarts
  // the flow at that page rather than rendering a whole book at once.
  const [flowStart, setFlowStart] = useState<number>(book.currentPage || 1);
  const [flowEnd, setFlowEnd] = useState<number>((book.currentPage || 1) + 3);
  const canvasRef = useRef<HTMLDivElement>(null);
  const bottomSentinel = useRef<HTMLDivElement>(null);
  const sheets = useRef<HTMLElement[]>([]);
  const readingFrame = useRef<number | null>(null);
  const pendingJump = useRef(false);
  const pendingPrepend = useRef<{ height: number; top: number } | null>(null);

  const readVisiblePage = useCallback(() => {
    if (readingMode !== "continuous" || pendingJump.current || pendingPrepend.current) return currentPageRef.current;
    const root = canvasRef.current;
    if (!root) return currentPageRef.current;
    return pageAtReadingLine(root, sheets.current) ?? currentPageRef.current;
  }, [readingMode]);

  const scheduleReadingPage = useCallback(() => {
    if (!pagePainted || readingMode !== "continuous" || readingFrame.current !== null) return;
    readingFrame.current = requestAnimationFrame(() => {
      readingFrame.current = null;
      updatePage(readVisiblePage());
    });
  }, [pagePainted, readingMode, readVisiblePage, updatePage]);

  /**
   * The dock gets out of the way while you read.
   *
   * It floats over the column, so on a phone it sat on top of whatever line
   * happened to be at the bottom of the screen. Reading downward hides it;
   * pausing, or scrolling back up, brings it straight back — the same bargain
   * Books and Readwise make, and the reason the page feels taller than it is.
   */
  const [readingMoment, setReadingMoment] = useState<"chapter" | null>(null);
  const anchorTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const restorePending = useRef(Boolean(openAt?.anchor));
  const saveAnchor = useRef<() => void>(() => {});
  saveAnchor.current = () => {
    if (!hasAttachedPdf || !pagePainted || !canvasRef.current || restorePending.current || pendingJump.current) return;
    const anchor = captureReadingAnchor(canvasRef.current, readVisiblePage());
    if (anchor) {
      const old = readReadingPositions().anchors[book.id ?? book.title];
      if (!old || old.page !== anchor.page || old.paragraph !== anchor.paragraph || old.offset !== anchor.offset)
        saveReadingAnchor(book.id ?? book.title, anchor);
    }
  };
  const [dockHidden, setDockHidden] = useState(false);
  const lastScrollTop = useRef(0);
  const dockIdle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  /**
   * Bound to the canvas itself rather than attached in an effect: the canvas
   * only exists once the book's text has arrived, so an effect that ran on
   * mount found `canvasRef.current` empty and never listened to anything.
   */
  const onCanvasScroll = (event: React.UIEvent<HTMLElement>) => {
    scheduleReadingPage();
    clearTimeout(anchorTimer.current);
    anchorTimer.current = setTimeout(() => saveAnchor.current(), 450);
    const top = event.currentTarget.scrollTop;
    const delta = top - lastScrollTop.current;
    lastScrollTop.current = top;
    // Ignore the jitter of a finger resting on the glass.
    if (Math.abs(delta) > 6) setDockHidden(delta > 0 && top > 80);
    clearTimeout(dockIdle.current);
    dockIdle.current = setTimeout(() => setDockHidden(false), 900);
  };

  useEffect(() => () => { clearTimeout(dockIdle.current); clearTimeout(anchorTimer.current); }, []);

  const [activeMarker, setActiveMarker] = useState<string | null>(null);
  const [emphasis, setEmphasis] = useState<string | null>(null);
  const [pendingScroll, setPendingScroll] = useState<string | null>(null);

  const busyChrome = Boolean(selection || editor || ask || originalPage !== null || isSidebarOpen || isSettingsOpen || moreOpen || isSearching || activeMarker || shortcutsOpen || focusMode);
  useEffect(() => {
    if (!readingMoment) return;
    const timer = setTimeout(() => setReadingMoment(null), 12_000);
    return () => clearTimeout(timer);
  }, [readingMoment]);
  const revealChrome = useCallback(() => {
    setQuietChrome(false);
    clearTimeout(chromeTimer.current);
    chromeTimer.current = setTimeout(() => setQuietChrome(true), 5500);
  }, []);
  useEffect(() => {
    clearTimeout(chromeTimer.current);
    setQuietChrome(false);
    if (isOpen && pagePainted && !busyChrome) revealChrome();
    return () => clearTimeout(chromeTimer.current);
  }, [isOpen, pagePainted, busyChrome, revealChrome]);

  const onCanvasTap = (event: React.MouseEvent<HTMLElement>) => {
    if (swipe.consumeClick() || busyChrome || window.getSelection()?.toString() ||
        (event.target as HTMLElement).closest("button, a, input, select, textarea, mark")) return;
    if (quietChrome) revealChrome();
    else {
      clearTimeout(chromeTimer.current);
      setQuietChrome(true);
    }
  };


  const [annFilter, setAnnFilter] = useState<AnnFilter>("All");
  const [annSort, setAnnSort] = useState<AnnSort>("page");
  const [annSearch, setAnnSearch] = useState("");

  const [toastMessage, setToastMessage] = useState("");
  const readerContainerRef = useRef<HTMLDivElement>(null);
  const paraRefs = useRef<Map<string, HTMLElement>>(new Map());

  const isNarrow = () =>
    typeof window !== "undefined" && window.matchMedia("(max-width: 1023px)").matches;

  // Robust selection detection — a selectionchange listener works for native
  // mobile long-press selection and handle-dragging, not just mouse-up.
  useEffect(() => {
    if (!isOpen) return;
    let raf = 0;
    const onSelectionChange = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        if (editor) return;
        const sel = window.getSelection();
        const text = sel?.toString().trim() ?? "";
        if (!sel || sel.isCollapsed || !text) {
          setSelection(null);
          return;
        }
        const root = canvasRef.current;
        const parts = root && sel.rangeCount ? selectedPassages(sel.getRangeAt(0), root) : [];
        if (!parts.length) {
          setSelection(null);
          return;
        }
        setSelection({
          text: parts.map((part) => part.text).join("\n"),
          page: parts[0].page,
          paragraph: parts[0].paragraph,
          parts,
        });
      });
    };
    document.addEventListener("selectionchange", onSelectionChange);
    return () => {
      document.removeEventListener("selectionchange", onSelectionChange);
      cancelAnimationFrame(raf);
    };
  }, [isOpen, editor]);

  useEffect(() => { if (!selection) setHighlightPicker(false); }, [selection]);

  // Save the initial position once to start the reading session, then batch
  // page turns and scrolling. The final snapshot is flushed before the parent
  // closes/reconciles the session, even when Back unmounts the reader.
  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lastSaved = useRef<{ page: number; total: number; bookmarks: BookmarkItem[]; annotations: Annotation[] } | null>(null);
  const flushProgress = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    flushProgress.current = () => {
      clearTimeout(saveTimer.current);
      if (!isOpen || !pagePainted) return;
      const page = readVisiblePage();
      saveAnchor.current();
      const last = lastSaved.current;
      if (last?.page === page && last.total === totalPages &&
          last.bookmarks === bookmarks && last.annotations === annotations) return;
      lastSaved.current = { page, total: totalPages, bookmarks, annotations };
      const derivedNotes: NoteItem[] = annotations
        .filter((a) => a.kind === "note")
        .map((a) => ({ id: a.id, page: a.page, text: a.body || a.anchorText, createdAt: a.createdAt }));
      const derivedHighlights: HighlightItem[] = annotations
        .filter((a) => a.kind === "highlight")
        .map((a) => ({ id: a.id, page: a.page, text: a.anchorText, color: toHighlightColor(a.color) }));
      onSaveProgress(book.id ?? book.title, page, totalPages, bookmarks, derivedNotes,
        derivedHighlights, annotations, removedAnnotationIds.current, removedBookmarkPages.current);
    };
  });
  useEffect(() => {
    if (!isOpen || !pagePainted) return;
    if (!lastSaved.current) flushProgress.current();
    else {
      clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => flushProgress.current(), 400);
    }
    return () => clearTimeout(saveTimer.current);
  }, [currentPage, totalPages, bookmarks, annotations, isOpen, pagePainted]);
  useLayoutEffect(() => {
    const onHidden = () => {
      if (document.visibilityState === "hidden") flushProgress.current();
    };
    const onHide = () => flushProgress.current();
    document.addEventListener("visibilitychange", onHidden);
    window.addEventListener("pagehide", onHide);
    return () => {
      flushProgress.current();
      document.removeEventListener("visibilitychange", onHidden);
      window.removeEventListener("pagehide", onHide);
      clearTimeout(saveTimer.current);
    };
  }, []);
  const close = () => {
    flushProgress.current();
    onClose();
  };

  const toastTimer = useRef<number | undefined>(undefined);
  const triggerToast = (msg: string) => {
    setToastMessage(msg);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToastMessage(""), 2200);
  };
  useEffect(() => () => window.clearTimeout(toastTimer.current), []);

  // ----- Page content -----
  /** The PDF's own outline when it has one, else the item's, else the sample. */
  const tocEntries = useMemo<TocChapter[]>(() => {
    const fromPdf = pdfText?.toc ?? [];
    if (fromPdf.length) return fromPdf;
    if (book.toc?.length) return book.toc;
    return hasAttachedPdf ? [] : creativeActToc;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pdfText, pdfRevision, book.toc, hasAttachedPdf]);

  const getPageContent = useCallback(
    (page: number): BookPageContent => {
      if (hasPdfText) {
        const chapter = chapterAt(tocEntries, page);
        const extracted = pdfText?.page(page);
        return {
          pageNumber: page,
          // A heading found on the page itself beats the outline's guess.
          chapterTitle: extracted?.heading || chapter?.title || book.title,
          partTitle: chapter?.part,
          blocks: extracted?.blocks,
          runningHead: extracted?.runningHead,
          // Empty until this page is extracted; the sheet shows the state.
          paragraphs: extracted?.paragraphs ?? [],
        };
      }
      // A real PDF that is still loading must stay blank/skeletal. Falling
      // through to sample prose here made an unrelated demo book flash before
      // the user's page appeared.
      if (hasAttachedPdf) {
        return {
          pageNumber: page,
          chapterTitle: book.title,
          paragraphs: [],
        };
      }
      if (sampleBookPages[page]) return sampleBookPages[page];
      const chapterNum = Math.floor(page / 15) + 1;
      return {
        pageNumber: page,
        chapterTitle: `Chapter ${chapterNum} · Reflections on Form`,
        partTitle: page < 100 ? "Part I: Looking" : "Part II: Crafting",
        paragraphs: [
          `The practice of art requires daily devotion to simple observation. On page ${page}, consider how the structure of your day shapes the nature of your thoughts.`,
          "When we create from a place of unhurried presence, our instincts speak louder than our anxieties. There is no urgency in nature: the tree does not hurry to blossom, yet the flower appears on schedule.",
          "Take a moment to absorb this chapter’s essence before turning the page. Your notes, highlights, and markers in the sidebar help you revisit these reflections later.",
        ],
      };
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [hasAttachedPdf, hasPdfText, pdfText, pdfRevision, tocEntries, book.title],
  );

  const firstPage = pdfText?.page(currentPage);
  // Once the real PDF is open, a scan or blank cover can be read from
  // the original-page view while text recognition continues. Do not keep
  // the full-screen opening overlay hostage to an entire OCR pass.
  const originalAvailable = Boolean(pdfText?.originalPage && (pdfText?.pageCount ?? 0) > 0);
  const pageReady = !hasAttachedPdf || (pdfStatus !== "error" && (
    Boolean(firstPage && (firstPage.blocks?.length || firstPage.paragraphs.length ||
      pdfStatus === "ready" || pdfStatus === "scanned" || (firstPage.empty && originalAvailable))) ||
    (pdfStatus === "ocr" && originalAvailable)
  ));
  useLayoutEffect(() => {
    if (pagePainted || !isOpen || !pageReady) return;
    let firstFrame = 0;
    let paintedFrame = 0;
    firstFrame = window.requestAnimationFrame(() => {
      paintedFrame = window.requestAnimationFrame(() => {
        if (!canvasRef.current?.querySelector(`[data-sheet-page="${currentPage}"]`)) return;
        setPagePainted(true);
        onFirstPageRendered?.();
      });
    });
    return () => {
      window.cancelAnimationFrame(firstFrame);
      window.cancelAnimationFrame(paintedFrame);
    };
  }, [currentPage, isOpen, onFirstPageRendered, pagePainted, pageReady]);

  useEffect(() => {
    if (pagePainted || !hasAttachedPdf || !pdfText) return;
    if (pdfStatus !== "error" && pdfStatus !== "unavailable") return;
    const message = pdfText.error || "The book could not be opened on this device.";
    onLoadError?.(message);
  }, [hasAttachedPdf, onLoadError, pagePainted, pdfStatus, pdfText]);

  // Extract the page being read (and the next couple) on demand.
  useEffect(() => {
    if (!pdfText || pdfText.status === "ready") return;
    if ([currentPage, currentPage + 1, currentPage + 2].some((page) => page <= totalPages && !pdfText.page(page))) {
      void pdfText.ensure(currentPage);
    }
  }, [pdfText, currentPage, totalPages]);

  // A remembered page (or the sample default) can sit past the real last page
  // once the PDF tells us how long it actually is.
  useEffect(() => {
    const count = pdfText?.pageCount ?? 0;
    if (count && currentPage > count) {
      pendingJump.current = true;
      updatePage(count);
      setFlowStart(count);
      setFlowEnd(count);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pdfText, pdfRevision, currentPage]);

  const chapterForPage = useCallback(
    (page: number) => {
      const found = chapterAt(tocEntries, page);
      return found ? found.title : getPageContent(page).chapterTitle;
    },
    [tocEntries, getPageContent],
  );

  const pageContent = useMemo(
    () => getPageContent(currentPage),
    [currentPage, getPageContent],
  );
  const currentChapter = useMemo(() => chapterForPage(currentPage), [currentPage, chapterForPage]);
  const currentChapterId = chapterAt(tocEntries, currentPage)?.id;
  const previousChapter = useRef<{ id?: string; page: number } | null>(null);
  useEffect(() => {
    if (!pagePainted || !currentChapterId || !hasAttachedPdf || restorePending.current) return;
    const last = previousChapter.current;
    // A sequential turn across a real chapter boundary, not a TOC/search jump.
    if (last?.id && last.id !== currentChapterId && currentPage > last.page && currentPage - last.page <= pageStep)
      setReadingMoment("chapter");
    previousChapter.current = { id: currentChapterId, page: currentPage };
  }, [currentChapterId, currentPage, pagePainted, pageStep, hasAttachedPdf]);
  const currentTocRow = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (isSidebarOpen && sidebarTab === "toc") {
      currentTocRow.current?.scrollIntoView({ block: "nearest", behavior: "instant" });
    }
  }, [isSidebarOpen, sidebarTab, currentChapterId]);
  const progressPercent = totalPages
    ? Math.min(100, Math.round((currentPage / totalPages) * 100))
    : 0;

  /**
   * Zoom scales the type, in both modes. Paginated mode used to `scale()` the
   * whole page wrapper instead, which on a phone pushed the text past the
   * screen edge, where it was clipped; scaling the type reflows it.
   */
  const sheetFontSize = (fontSize * zoomLevel) / 100;

  // The continuous range is independent of the active page. Scrolling
  // updates the chrome without rebuilding the entire column.
  const continuousPages = useMemo(() => {
    const pages: number[] = [];
    for (let p = Math.max(1, flowStart); p <= Math.min(totalPages, flowEnd); p++) pages.push(p);
    return pages.length ? pages : [1];
  }, [flowStart, flowEnd, totalPages]);
  const visiblePages = useMemo(() => readingMode === "continuous" ? continuousPages :
    spreadActive && currentPage < totalPages ? [currentPage, currentPage + 1] : [currentPage],
  [readingMode, continuousPages, spreadActive, currentPage, totalPages]);

  /** Explicit navigation starts the target sheet at its top, in either mode.
   * Apply the scroll only after the new sheets have committed. */
  const flowTo = useCallback((page: number) => {
    const target = Math.min(Math.max(1, page), totalPages);
    pendingJump.current = true;
    pendingPrepend.current = null;
    updatePage(target);
    if (readingMode === "continuous") {
      setFlowStart(target);
      setFlowEnd(target + 3);
    }
    // A jump to the same page/range still needs to return to its start.
    if (target === currentPage && (readingMode === "paginated" || target === flowStart)) {
      if (canvasRef.current) canvasRef.current.scrollTop = 0;
      pendingJump.current = false;
    }
    setDockHidden(false);
  }, [readingMode, totalPages, currentPage, flowStart, updatePage]);

  const switchReadingMode = (mode: ReadingMode) => {
    if (mode === readingMode) return;
    const page = readVisiblePage();
    updatePage(page);
    const root = canvasRef.current;
    const sheet = root?.querySelector<HTMLElement>(`[data-sheet-page="${page}"]`);
    const readingLine = (root?.getBoundingClientRect().top ?? 0) + 30;
    const paragraph = [...(sheet?.querySelectorAll<HTMLElement>("[data-para]") ?? [])].find((p) => p.getBoundingClientRect().bottom >= readingLine);
    pendingJump.current = true;
    pendingPrepend.current = null;
    setFlowStart(page);
    setFlowEnd(page + 3);
    setReadingMode(mode);
    if (paragraph && Number(paragraph.dataset.para) > 0) setPendingScroll(`${page}|${paragraph.dataset.para}|`);
    setDockHidden(false);
  };

  const chooseExperience = (next: ReaderExperience) => {
    setExperience(next);
    if (next === "river") switchReadingMode("continuous");
    else switchReadingMode("paginated");
  };

  /** Prepend while holding the currently visible place. */
  const loadEarlier = useCallback(() => {
    const root = canvasRef.current;
    if (!root || flowStart <= 1) return;
    pendingPrepend.current = { height: root.scrollHeight, top: root.scrollTop };
    setFlowStart((start) => Math.max(1, start - 4));
  }, [flowStart]);

  useLayoutEffect(() => {
    const root = canvasRef.current;
    if (!root) return;
    sheets.current = Array.from(root.querySelectorAll<HTMLElement>("[data-sheet-page]"));
    if (pendingJump.current) {
      root.scrollTop = 0;
      lastScrollTop.current = 0;
      pendingJump.current = false;
    } else if (pendingPrepend.current) {
      const { height, top } = pendingPrepend.current;
      root.scrollTop = top + (root.scrollHeight - height);
      lastScrollTop.current = root.scrollTop;
      pendingPrepend.current = null;
    }
    scheduleReadingPage();
  }, [isOpen, visiblePages, readingMode, scheduleReadingPage]);

  // Remember how this device likes to read, for the next book and the next
  // session.
  useEffect(() => {
    writePrefs({
      theme,
      fontSize,
      lineSpacing,
      readingWidth,
      experience,
      haptics,
      readingMode,
      readerFont,
      spread,
      panelPinned,
    });
  }, [theme, fontSize, lineSpacing, readingWidth, experience, haptics, readingMode, readerFont, spread, panelPinned]);

  // Only a laptop remembers the panel: on a phone it covers the page, so it
  // must never come back open on its own.
  useEffect(() => {
    if (isDesktop) setPanelPinned(isSidebarOpen);
  }, [isDesktop, isSidebarOpen]);

  // Esc (or the browser's own control) can leave fullscreen without our
  // button knowing, which left it showing the wrong icon.
  useEffect(() => {
    const sync = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);

  // Focus mode is a laptop affordance; a narrowed window drops it rather
  // than stranding you without bars.
  useEffect(() => {
    if (!isDesktop) setFocusMode(false);
  }, [isDesktop]);

  // A half-typed page number must not outlive the page it was typed against:
  // jumping by the scrubber or the contents left the box showing a number
  // that had nothing to do with what was on screen.
  useEffect(() => {
    setPageDraft(null);
  }, [currentPage]);

  // Load the next pages as the bottom of the column comes into view.
  useEffect(() => {
    if (!isOpen || !pagePainted || readingMode !== "continuous") return;
    const sentinel = bottomSentinel.current;
    const root = canvasRef.current;
    if (!sentinel || !root) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries[0]?.isIntersecting) return;
        setFlowEnd((end) => (end >= totalPages ? end : Math.min(totalPages, end + 4)));
      },
      { root, rootMargin: "600px 0px" },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [isOpen, pagePainted, readingMode, totalPages, flowEnd]);

  // Scroll drives the current page; also sample when extraction, font
  // changes or resizing change the geometry without a scroll event.
  useEffect(() => {
    if (!isOpen || !pagePainted || readingMode !== "continuous") return;
    const root = canvasRef.current;
    const column = root?.querySelector(".reader-page-wrapper");
    if (!root || !column) return;
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(scheduleReadingPage) : null;
    observer?.observe(root);
    observer?.observe(column);
    scheduleReadingPage();
    return () => {
      observer?.disconnect();
      if (readingFrame.current !== null) cancelAnimationFrame(readingFrame.current);
      readingFrame.current = null;
    };
  }, [isOpen, pagePainted, readingMode, scheduleReadingPage]);

  // ----- Bookmarks -----
  const isCurrentPageBookmarked = bookmarks.some((b) => b.page === currentPage);
  const toggleBookmark = () => {
    bookmarksTouched.current = true;
    if (isCurrentPageBookmarked) {
      removedBookmarkPages.current.add(currentPage);
      setBookmarks((cur) => cur.filter((b) => b.page !== currentPage));
      triggerToast(`Removed bookmark for page ${currentPage}`);
    } else {
      removedBookmarkPages.current.delete(currentPage);
      setBookmarks((cur) => [
        ...cur,
        {
          id: `bm-${Date.now()}`,
          page: currentPage,
          title: chapterForPage(currentPage) || `Page ${currentPage}`,
          createdAt: "Just now",
        },
      ]);
      triggerToast(`Page ${currentPage} bookmarked`);
    }
  };
  const removeBookmark = (id: string) => {
    bookmarksTouched.current = true;
    const removed = bookmarks.find((bookmark) => bookmark.id === id);
    if (removed) removedBookmarkPages.current.add(removed.page);
    setBookmarks((cur) => cur.filter((b) => b.id !== id));
    triggerToast("Bookmark removed");
  };

  // ----- Annotation CRUD -----
  const createAnnotation = (
    partial: Pick<Annotation, "kind" | "page" | "paragraph" | "anchorText"> &
      Partial<Annotation>,
  ) => {
    annotationsTouched.current = true;
    const ann: Annotation = {
      id: uuid(),
      color: ANNOTATION_META[partial.kind].color,
      chapter: chapterForPage(partial.page),
      createdAt: new Date().toISOString(),
      ...partial,
    };
    if (ann.kind === "highlight") writeHighlightOffset(ann.id, ann.anchorStart);
    setAnnotations((cur) => [ann, ...cur]);
    return ann;
  };

  const updateAnnotation = (id: string, patch: Partial<Annotation>) => {
    annotationsTouched.current = true;
    setAnnotations((cur) => cur.map((a) => (a.id === id ? { ...a, ...patch } : a)));
  };

  const deleteAnnotation = (id: string) => {
    annotationsTouched.current = true;
    removedAnnotationIds.current.add(id);
    removeHighlightOffset(id);
    setAnnotations((cur) => cur.filter((a) => a.id !== id));
    if (activeMarker === id) setActiveMarker(null);
    triggerToast("Annotation deleted");
  };

  const openEditor = (kind: AnnotationKind) => {
    if (!selection) return;
    setEditor({
      kind,
      page: selection.page,
      paragraph: selection.paragraph,
      anchorText: selection.text,
      title: "",
      body: "",
      tags: "",
    });
    setSelection(null);
    window.getSelection()?.removeAllRanges();
  };

  const openEditExisting = (a: Annotation) => {
    setActiveMarker(null);
    setEditor({
      id: a.id,
      kind: a.kind,
      page: a.page,
      paragraph: a.paragraph,
      anchorText: a.anchorText,
      title: a.title || "",
      body: a.body || "",
      tags: (a.tags || []).join(", "),
    });
  };

  const saveEditor = () => {
    if (!editor) return;
    const tags = editor.tags
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);
    if (editor.id) {
      updateAnnotation(editor.id, { title: editor.title, body: editor.body, tags });
      triggerToast(`${ANNOTATION_META[editor.kind].label} updated`);
    } else {
      createAnnotation({
        kind: editor.kind,
        page: editor.page,
        paragraph: editor.paragraph,
        anchorText: editor.anchorText,
        title: editor.title || undefined,
        body: editor.body || undefined,
        tags,
      });
      triggerToast(`${ANNOTATION_META[editor.kind].label} saved to page ${editor.page}`);
    }
    setEditor(null);
  };

  const applyHighlight = (color: AnnotationColor) => {
    if (!selection) return;
    for (const part of selection.parts) {
      createAnnotation({
        kind: "highlight",
        page: part.page,
        paragraph: part.paragraph,
        anchorText: part.text,
        anchorStart: part.start,
        color,
      });
    }
    triggerToast("Passage highlighted");
    setSelection(null);
    setHighlightPicker(false);
    window.getSelection()?.removeAllRanges();
  };

  /* ----- Ask AI ------------------------------------------------------------
   * The selected passage, the paragraph around it and where it sits in the
   * book go to the agent's reader endpoint — one answer, not a chat turn.
   * -------------------------------------------------------------------- */
  const openAsk = () => {
    if (!selection) return;
    // Read the final native range at tap time (selectionchange is RAF-batched).
    const native=window.getSelection(),root=canvasRef.current;
    const fresh=root&&native?.rangeCount&&!native.isCollapsed?selectedPassages(native.getRangeAt(0),root):[];
    const parts=(fresh.length?fresh:selection.parts).map(part=>completePassageWords(part,getPageContent(part.page).paragraphs[part.paragraph]??part.text));
    const first=parts[0];if(!first)return;
    const context=getPageContent(first.page).paragraphs[first.paragraph];
    askSeq.current += 1;
    setAskFull(false);setShowAiHistory(false);
    setAsk({passage:parts.map(p=>p.text).join("\n"),page:first.page,paragraph:first.paragraph,anchorStart:first.start,context,chapter:chapterForPage(first.page),question:"",loading:false});
    setSelection(null);window.getSelection()?.removeAllRanges();
  };

  const runAsk = async (action: ReaderAction, draft: AskState|null=ask) => {
    if(!draft||draft.loading)return;
    const question=draft.question.trim();
    if(action==="ask"&&!question)return;
    const seq=++askSeq.current;
    revealedResult.current=false;
    const previous=action==="ask"?draft.answer??draft.followup:undefined;
    setAsk({...draft,action,loading:true,answer:undefined,error:undefined,saved:false,source:undefined,phase:"Choosing AI…",followup:previous});
    const extra=action==="ask"?'\nReader question: '+question.slice(0,350)+(previous?'\nPrevious response (context): '+previous.slice(0,250):''):'';
    // Reserve space for the follow-up without dropping the selected passage.
    const inputForLimit=(limit:number)=>readerLocalContext({type:"book",title:book.title,creator:book.creator},draft.page,draft.chapter,draft.passage,draft.context,Math.max(0,limit-extra.length))+extra;
    const input=inputForLimit(2400);
    const cloudQuestions:Partial<Record<ReaderAction,string>>={simpler:"Explain in simpler words.",example:"Give one illustrative example, clearly labelled as hypothetical.",quiz:"Ask one recall question about this passage; do not reveal the answer."};
    const cloudAction:ReaderAskRequest["action"]=cloudQuestions[action]?"ask":action as ReaderAskRequest["action"];
    const cloudQuestion=cloudQuestions[action]??(question+(previous?"\nPrevious answer: "+previous.slice(0,600):""));
    const req=routedAi({mode:aiMode,task:"reader",input,inputForLimit,readerAction:action,
      onSource:source=>{if(seq===askSeq.current)setAsk(c=>c?{...c,source}:c);},
      onPhase:phase=>{if(seq===askSeq.current)setAsk(c=>c?{...c,phase}:c);},
      onChunk:text=>{if(seq===askSeq.current)setAsk(c=>c?{...c,answer:(c.answer??"")+text}:c);},
      cloud:async()=>{const {answer}=await api.assistant.readerAsk({action:cloudAction,passage:draft.passage.slice(0,4000),
        ...(cloudAction==="ask"?{question:cloudQuestion.slice(0,1000)}:{}),book:{title:book.title.slice(0,300),...(book.creator?{creator:book.creator.slice(0,200)}:{})},page:draft.page,
        ...(draft.chapter?{chapter:draft.chapter.slice(0,300)}:{}),...(draft.context?{context:draft.context.slice(0,3000)}:{})});return answer;}
    });
    askCancel.current=req.cancel;
    try{
      const result=await req.promise;
      if(seq!==askSeq.current)return;
      setAsk(c=>c?{...c,loading:false,answer:result.text,source:result.source}:c);
      if(book.id){
        try{const history=await appendAiHistory(book.id,{id:uuid(),page:draft.page,paragraph:draft.paragraph,passage:draft.passage,chapter:draft.chapter,action,question,answer:result.text,source:result.source,at:new Date().toISOString()});if(seq===askSeq.current)setAiHistory(history);}
        catch{if(seq===askSeq.current)setAsk(c=>c?{...c,historyWarning:"Answer history could not be saved on this device."}:c);}
      }
    }catch(caught){
      if(seq!==askSeq.current)return;
      if(caught instanceof AgentOfflineError)forgetAgentBase();
      setAsk(c=>c?{...c,loading:false,error:caught instanceof Error?caught.message:"AI could not answer. Retry."}:c);
    }finally{if(seq===askSeq.current)askCancel.current=null;}
  };
  useEffect(()=>{
    if(!ask?.source||revealedResult.current||!askBodyRef.current)return;
    revealedResult.current=true;askBodyRef.current.scrollTop=0;
  },[ask?.source]);
  const stopAsk=()=>{askSeq.current++;askCancel.current?.();askCancel.current=null;setAsk(c=>c?{...c,loading:false,error:"Stopped."}:c);};
  const closeAsk=()=>{askSeq.current++;askCancel.current?.();askCancel.current=null;setAsk(null);};

  /** File the answer as a note on the passage, where the sidebar can find it. */
  const saveAskAsNote = () => {
    if (!ask?.answer || ask.saved) return;
    createAnnotation({
      kind: "note",
      page: ask.page,
      paragraph: ask.paragraph,
      anchorText: ask.passage,
      anchorStart:ask.anchorStart,
      title: `AI · ${ASK_LABEL[ask.action ?? "explain"]}${
        ask.action === "ask" && ask.question.trim() ? `: ${ask.question.trim().slice(0, 80)}` : ""
      }`,
      body: ask.answer,
      tags: ["ai"],
    });
    setAsk({ ...ask, saved: true });
    triggerToast(`Saved as a note on page ${ask.page}`);
  };

  const copyAskAnswer = () => {
    if (!ask?.answer) return;
    if(!navigator.clipboard){triggerToast("Clipboard unavailable");return;}
    void navigator.clipboard.writeText(ask.answer).then(()=>triggerToast("Answer copied")).catch(()=>triggerToast("Could not copy answer"));
  };

  /* ----- Export ------------------------------------------------------- */
  const exportMarkdown = () =>
    annotationsToMarkdown(
      { title: book.title, creator: book.creator || undefined },
      annotations,
      bookmarks,
      { chapterFor: chapterForPage },
    );

  const copyExport = () => {
    if (!navigator.clipboard) {
      triggerToast("Copying isn’t available here");
      return;
    }
    navigator.clipboard
      .writeText(exportMarkdown())
      .then(() => triggerToast("Notes copied as Markdown"))
      .catch(() => triggerToast("Couldn’t copy — try Download"));
  };

  /** A browser download; the Android shell's WebView cannot save blobs. */
  const downloadExport = () => {
    const url = URL.createObjectURL(new Blob([exportMarkdown()], { type: "text/markdown;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = exportFileName(book.title);
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    triggerToast("Notes downloaded");
  };

  const copyQuote = (a: Annotation) => {
    navigator.clipboard?.writeText(`“${a.anchorText}” — ${book.title}, p.${a.page}`).catch(() => {});
    triggerToast("Quote copied");
  };

  // ----- Jump to an annotation's original passage -----
  const jumpToAnnotation = (a: Annotation) => {
    setActiveMarker(a.id);
    // Either mode needs the page actually rendered before we can scroll to it.
    const loaded = readingMode === "continuous" && a.page >= flowStart && a.page <= flowEnd;
    if (a.page !== currentPage && !loaded) flowTo(a.page);
    setPendingScroll(`${a.page}|${a.paragraph}|${a.id}`);
    if (isNarrow()) setIsSidebarOpen(false);
  };

  useEffect(() => {
    if (!pendingScroll) return;
    const [page, para, id] = pendingScroll.split("|");
    let attempts = 0;
    let timer = 0;
    // The target page may still be loading into the flow, so look for the
    // paragraph a few times before giving up rather than once at 120ms.
    const run = () => {
      const el = paraRefs.current.get(`${page}-${para}`);
      const anchor = resumeAnchor.current;
      if (anchor && canvasRef.current && restoreReadingAnchor(canvasRef.current, anchor)) {
        resumeAnchor.current = null;
        restorePending.current = false;
        setPendingScroll(null);
        return;
      }
      if (el && !anchor) {
        el.scrollIntoView({ behavior: reducedMotion ? "instant" : "smooth", block: "center" });
        setEmphasis(`${page}-${para}`);
        setTimeout(() => setEmphasis(null), 1700);
      } else if (attempts < 8) {
        attempts += 1;
        timer = window.setTimeout(run, 120);
        return;
      }
      if (anchor) {
        resumeAnchor.current = null;
        restorePending.current = false;
        if (el) el.scrollIntoView?.({ block: "center" });
      }
      // A search jump carries no annotation id; don't clear the current one.
      if (id) setActiveMarker(id);
      setPendingScroll(null);
    };
    timer = window.setTimeout(run, 120);
    return () => window.clearTimeout(timer);
  }, [pendingScroll, reducedMotion]);

  const toggleFullscreen = () => {
    if (!readerContainerRef.current) return;
    if (!document.fullscreenElement) {
      readerContainerRef.current.requestFullscreen().catch(() => {});
      setIsFullscreen(true);
    } else {
      document.exitFullscreen().catch(() => {});
      setIsFullscreen(false);
    }
  };

  // ----- Derived annotation list for the sidebar -----
  const sidebarEntries = useMemo(() => {
    let list = annotations.slice();
    if (annFilter !== "All" && annFilter !== "bookmark") {
      list = list.filter((a) => a.kind === annFilter);
    }
    if (annSearch.trim()) {
      const q = annSearch.toLowerCase();
      list = list.filter((a) =>
        `${a.title ?? ""} ${a.body ?? ""} ${a.anchorText} ${(a.tags || []).join(" ")}`
          .toLowerCase()
          .includes(q),
      );
    }
    if (annSort === "page") list.sort((a, b) => a.page - b.page);
    else if (annSort === "type") list.sort((a, b) => a.kind.localeCompare(b.kind));
    // "Recently created" was offered in the select and never implemented, so
    // it silently showed whatever order the server happened to return.
    else if (annSort === "recent") list.sort((a, b) => recencyOf(b) - recencyOf(a));
    return list;
  }, [annotations, annFilter, annSearch, annSort]);

  const activeAnnotation = annotations.find((a) => a.id === activeMarker) || null;

  /* ----- Document search -------------------------------------------------
   * This was a text field next to a hardcoded "3 matches": typing did
   * nothing. It now searches the pages whose text has been extracted — all
   * of them once extraction finishes, and the loaded ones before that —
   * which is the only text the device actually holds.
   * -------------------------------------------------------------------- */
  const searchHits = useMemo(() => {
    const needle = searchQuery.trim().toLowerCase();
    if (needle.length < 2) return [] as { page: number; paragraph: number; excerpt: string }[];
    const hits: { page: number; paragraph: number; excerpt: string }[] = [];
    for (let page = 1; page <= totalPages && hits.length < SEARCH_LIMIT; page++) {
      const paragraphs = getPageContent(page).paragraphs;
      paragraphs.forEach((text, paragraph) => {
        const at = text.toLowerCase().indexOf(needle);
        if (at === -1) return;
        hits.push({
          page,
          paragraph,
          excerpt: `${at > 24 ? "…" : ""}${text.slice(Math.max(0, at - 24), at + needle.length + 40)}…`,
        });
      });
    }
    return hits;
  }, [searchQuery, totalPages, getPageContent]);

  /* ----- Opened from a library search result -----------------------------
   * Waits for that page's text (cached, so it is quick), then scrolls to the
   * paragraph and leaves the query in the in-book search. */
  const openAtDone = useRef(false);
  const resumeAnchor = useRef(openAt?.anchor ?? null);
  useEffect(() => {
    if (!openAt || openAtDone.current || !isOpen || !pdfText) return;
    const extracted = pdfText.page(openAt.page);
    if (!extracted) {
      void pdfText.ensure(openAt.page);
      return;
    }
    openAtDone.current = true;
    const loaded =
      readingMode === "continuous" && openAt.page >= flowStart && openAt.page <= flowEnd;
    if (openAt.page !== currentPage || !loaded) flowTo(openAt.page);
    setPendingScroll(`${openAt.page}|${openAt.paragraph}|`);
    if (openAt.query) {
      setSearchQuery(openAt.query);
      // The input takes focus when shown; on a phone that would throw up the
      // keyboard over the very passage you came to read.
      if (!isNarrow()) setIsSearching(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openAt, isOpen, pdfText, pdfRevision]);

  // Line the match counter up with the hit you arrived at.
  const alignedSearch = useRef(false);
  useEffect(() => {
    if (!openAt || alignedSearch.current || !openAtDone.current || !searchHits.length) return;
    const at = searchHits.findIndex(
      (hit) => hit.page === openAt.page && hit.paragraph === openAt.paragraph,
    );
    if (at === -1) return;
    alignedSearch.current = true;
    setSearchIndex(at);
  }, [openAt, searchHits]);

  const goToHit = (index: number) => {
    const hit = searchHits[index];
    if (!hit) return;
    setSearchIndex(index);
    const loaded =
      readingMode === "continuous" && hit.page >= flowStart && hit.page <= flowEnd;
    if (hit.page !== currentPage && !loaded) flowTo(hit.page);
    setPendingScroll(`${hit.page}|${hit.paragraph}|`);
  };

  const pageHaptic = () => {
    if (!haptics || reducedMotion) return;
    try { navigator.vibrate?.(8); } catch { /* no supported actuator */ }
  };
  /** Turn by one page, or by a whole spread when two are showing. */
  const swipe = usePageSwipe(
    readingMode === "paginated" && pagePainted && !isSidebarOpen && !selection &&
      !editor && !highlightPicker && !isSettingsOpen && !moreOpen && !isSearching && !ask && originalPage === null,
    reducedMotion, currentPage, totalPages,
    (direction) => { setTurnMotion(null); pageHaptic(); flowTo(currentPageRef.current + direction * pageStep); },
    { step: pageStep, duration: appearance.turnMs, folio: experience === "folio" },
  );
  const turnPage = (direction: 1 | -1) => {
    swipe.cancel();
    const page = readVisiblePage();
    const target = Math.min(totalPages, Math.max(1, page + direction * pageStep));
    if (target !== page) {
      setTurnMotion(readingMode === "paginated" ? direction : null);
      pageHaptic();
      flowTo(target);
    }
  };
  const atFirstPage = currentPage <= 1;
  const atLastPage = currentPage + pageStep > totalPages;

  /** Open the panel on `tab`, or close it if that is what it already shows. */
  const togglePanel = (tab: typeof sidebarTab) => {
    if (isSidebarOpen && sidebarTab === tab) {
      setIsSidebarOpen(false);
      return;
    }
    setSidebarTab(tab);
    setIsSidebarOpen(true);
  };

  /* ----- Time left ---------------------------------------------------------
   * Measured from the words actually on the next few pages, not a guess per
   * page, so a dense textbook and a sparse novel both come out honest. Pages
   * not extracted yet count for nothing, and with no words at all there is
   * no estimate rather than a wrong one.
   * ---------------------------------------------------------------------- */
  const timeLeft = useMemo(() => {
    const sample: number[] = [];
    for (let p = currentPage; p <= Math.min(totalPages, currentPage + 2); p++) {
      const words = getPageContent(p).paragraphs.reduce((n, text) => n + wordCount(text), 0);
      if (words > 0) sample.push(words);
    }
    if (!sample.length) return null;
    const perPage = sample.reduce((a, b) => a + b, 0) / sample.length;
    const nextChapter = tocEntries
      .map((entry) => entry.page)
      .filter((page) => page > currentPage)
      .sort((a, b) => a - b)[0];
    const chapterPages = (nextChapter ? nextChapter - 1 : totalPages) - currentPage + 1;
    const bookPages = totalPages - currentPage + 1;
    const minutes = (pages: number) => Math.max(1, Math.round((pages * perPage) / READING_WPM));
    return { chapter: minutes(chapterPages), book: minutes(bookPages) };
  }, [currentPage, totalPages, getPageContent, tocEntries]);

  /* ----- Keyboard ----------------------------------------------------------
   * Read through a ref, so every key sees this render's bookmarks, panel and
   * page — an effect closing over them went stale between its re-runs (the
   * bookmark key toggled against the bookmarks of an earlier render).
   * ---------------------------------------------------------------------- */
  const keyHandler = useRef<(e: KeyboardEvent) => void>(() => {});
  keyHandler.current = (e: KeyboardEvent) => {
    if (originalPage !== null) { if (e.key === "Escape") setOriginalPage(null); return; }
    if (e.key === "Tab" && !busyChrome) revealChrome();
    const target = e.target as HTMLElement | null;
    const typing =
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement ||
      !!target?.isContentEditable;
    if (typing || editor) {
      if (e.key === "Escape" && editor) setEditor(null);
      else if (e.key === "Escape" && ask) closeAsk();
      return;
    }
    // The browser's own find only sees the few pages in the page; this
    // searches the whole book.
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "f") {
      e.preventDefault();
      setIsSearching(true);
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (selection && ["ArrowLeft", "ArrowRight", "PageUp", "PageDown"].includes(e.key)) return;

    // `setCurrentPage` alone only moved the label in continuous mode — and
    // the scroll observer then put it straight back. `flowTo` (via
    // `turnPage`) actually turns the page in both modes.
    switch (e.key) {
      case "ArrowRight":
      case "PageDown":
        e.preventDefault();
        turnPage(1);
        return;
      case "ArrowLeft":
      case "PageUp":
        e.preventDefault();
        turnPage(-1);
        return;
      case "/":
        e.preventDefault();
        setIsSearching(true);
        return;
      case "?":
        e.preventDefault();
        setShortcutsOpen((v) => !v);
        return;
      case "b":
      case "B":
        toggleBookmark();
        return;
      case "t":
      case "T":
        togglePanel("toc");
        return;
      case "n":
      case "N":
        togglePanel("annotations");
        return;
      case "s":
      case "S":
        setIsSettingsOpen((v) => !v);
        return;
      case "f":
      case "F":
        if (isDesktop) setFocusMode((v) => !v);
        return;
      case "+":
      case "=":
        setFontSize((s) => Math.min(FONT_MAX, s + 1));
        return;
      case "-":
      case "_":
        setFontSize((s) => Math.max(FONT_MIN, s - 1));
        return;
      case "Escape":
        if (shortcutsOpen) setShortcutsOpen(false);
        else if (ask) closeAsk();
        else if (moreOpen) setMoreOpen(false);
        else if (isSettingsOpen) setIsSettingsOpen(false);
        else if (isSearching) setIsSearching(false);
        else if (activeMarker) setActiveMarker(null);
        else if (selection) { setSelection(null); window.getSelection()?.removeAllRanges(); }
        else if (focusMode) setFocusMode(false);
        else if (isNarrow() && isSidebarOpen) setIsSidebarOpen(false);
        return;
    }
  };
  useEffect(() => {
    if (!isOpen || !pagePainted) return;
    const onKey = (e: KeyboardEvent) => keyHandler.current(e);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen, pagePainted]);

  // Entering focus mode says how to get out of it, once.
  useEffect(() => {
    if (focusMode) triggerToast("Focus mode · move to an edge for controls, F or Esc to leave");
    else setReveal(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusMode]);

  /** In focus mode the bars come back when the pointer reaches their edge. */
  const onReaderPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!focusMode || event.pointerType !== "mouse") return;
    const next =
      event.clientY < 72 ? "top" : event.clientY > window.innerHeight - 110 ? "bottom" : null;
    // Keep the bar while the pointer is on it, even past the trigger band.
    const onBar = (event.target as HTMLElement).closest(".reader-top-toolbar, .reader-bottom-dock");
    if (onBar) return;
    if (next !== reveal) setReveal(next);
  };

  // Highlight the matching run of a paragraph's text with any highlight annotations.
  const renderParagraphContent = (text: string, page: number, para: number, isFirst: boolean) => {
    const hls = annotations.filter(
      (a) => a.kind === "highlight" && a.page === page && a.paragraph === para,
    );
    if (hls.length === 0) {
      if (isFirst) {
        return (
          <>
            <span className="drop-cap">{text.charAt(0)}</span>
            {text.slice(1)}
          </>
        );
      }
      return text;
    }
    const segments = highlightSegments(text, hls);
    return segments.map((seg, i) =>
      seg.color ? (
        <mark key={i} className={`reader-highlight hl-${seg.color}`}>
          {seg.text}
        </mark>
      ) : (
        <span key={i}>{seg.text}</span>
      ),
    );
  };

  /** One body paragraph, with its annotation markers. Shared by the block
   *  renderer (real PDFs) and the flat renderer (sample pages). */
  const renderParagraph = (
    page: number,
    pText: string,
    idx: number,
    content: BookPageContent,
    preview = false,
  ) => {
const key = `${page}-${idx}`;
    const paraAnns = annotations.filter((a) => a.page === page && a.paragraph === idx);
    return (
      <div
        className={`sheet-para-row ${emphasis === key ? "emphasized" : ""}`}
        key={key}
      >
        <p
          className="sheet-body-text"
          data-page={preview ? undefined : page}
          data-para={preview ? undefined : idx}
          ref={preview ? undefined : (el) => {
            if (el) paraRefs.current.set(key, el);
            else paraRefs.current.delete(key);
          }}
        >
          {renderParagraphContent(pText, page, idx, idx === 0 && !content.quote)}
        </p>
        {paraAnns.length > 0 && (
          <div className="para-marker-gutter" aria-hidden={false}>
            {paraAnns.map((a, markerIndex) => {
              const meta = ANNOTATION_META[a.kind];
              return (
                <button
                  type="button"
                  key={a.id}
                  className={`annotation-marker marker-${a.color || meta.color} ${
                    activeMarker === a.id ? "active" : ""
                  }`}
                  style={{ marginTop: markerIndex === 0 ? 0 : -4 }}
                  title={`${meta.label} · page ${a.page}`}
                  onClick={() => {
                    setActiveMarker(a.id);
                    setEmphasis(key);
                    setTimeout(() => setEmphasis(null), 1700);
                  }}
                  aria-label={`${meta.label} marker on page ${a.page}`}
                >
                  <meta.Icon size={11} />
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  /** What to say on a page whose text is not there (yet, or at all). */
  const pageStatusMessage = (page: number): string => {
    if (pdfStatus === "error") {
      return pdfText?.error || "This PDF could not be read on this device.";
    }
    if (pdfStatus === "scanned") {
      return "This PDF has no text in it, and reading it as an image found none either — it may be photographs or a blank scan.";
    }
    if (pdfStatus === "ocr") {
      // Recognition runs front to back and saves as it goes, so saying which
      // page is being read is the difference between "working" and "stuck".
      return `MyPro is recognizing text on this scan. Open Original page to read page ${page} now.`;
    }
    if (pdfStatus === "paused") return "Text extraction paused. Resume to prepare more pages, or open Original page.";
    if (pdfStatus === "loading") return "Opening the PDF…";
    if (pdfText?.page(page)?.empty) return "This page has no text (it may be an image or a blank page).";
    return `Extracting page ${page}…`;
  };

  /** The toolbar's one-line account of what extraction is doing. */
  const extractionNote = (): string | null => {
    if (!hasPdfText) return null;
    if (pdfStatus === "loading") return "Opening PDF…";
    if (pdfStatus === "extracting") {
      const count = pdfText?.extracted ?? 0;
      const total = pdfText?.pageCount ?? 0;
      return total ? `Extracting text · ${count}/${total}` : "Extracting text…";
    }
    if (pdfStatus === "ocr") {
      const count = pdfText?.extracted ?? 0;
      const total = pdfText?.pageCount ?? 0;
      // Slow enough — seconds a page, not milliseconds — that a count is the
      // only honest way to show it is progressing.
      return total ? `Reading the scan · ${count}/${total}` : "Reading the scan…";
    }
    if (pdfStatus === "paused") return `Paused · ${pdfText?.extracted ?? 0}/${pdfText?.pageCount ?? 0}`;
    if (pdfStatus === "scanned") return "Scanned PDF · no readable text";
    if (pdfStatus === "error") return "PDF unreadable";
    return null;
  };

  const renderSheet = (page: number, preview = false, firstPage = visiblePages[0]) => {
    const content = getPageContent(page);
    // Scrolling through a chapter should not re-announce it on every page;
    // the heading appears where the chapter actually changes — and always on
    // the first sheet of the column, which has no page above it to have
    // announced the chapter. Without that, opening a book mid-chapter showed
    // a wall of paragraphs with nothing saying what you were reading.
    const previous = page > 1 ? getPageContent(page - 1) : null;
    const isFirstLoaded = page === firstPage;
    // In a spread the right-hand page continues the left one, so it only
    // announces a chapter that actually starts on it.
    const continuesSpread = spreadActive && page !== firstPage;
    const showHeading =
      (readingMode === "paginated" && !continuesSpread) ||
      isFirstLoaded ||
      !previous ||
      previous.chapterTitle !== content.chapterTitle;
    return (
      <article
        key={page}
        data-sheet-page={preview ? undefined : page}
        className={`reader-page-sheet ${theme} ${
          spreadActive ? (continuesSpread ? "spread-right" : "spread-left") : ""
        }`}
        style={
          {
            fontSize: `${sheetFontSize.toFixed(2)}px`,
            lineHeight: lineSpacing,
            fontFamily: readerFontStack(readerFont),
            "--rule-step": `${(sheetFontSize * lineSpacing).toFixed(2)}px`,
          } as React.CSSProperties
        }
      >
        <div className="sheet-top-meta">
          <span className="sheet-book-name">{book.title}</span>
          <span className="sheet-part-name">
            {content.partTitle || (hasAttachedPdf ? "" : "Part III: Crafting")}
          </span>
          <span className="sheet-page-marker">{page}</span>
          {hasAttachedPdf && (
            <button type="button" className="reader-original-link" onClick={preview ? undefined : () => {
              window.getSelection()?.removeAllRanges();
              setSelection(null);
              setOriginalPage(page);
            }}>Original page</button>
          )}
        </div>

        {showHeading && (
          <header className="sheet-heading">
            <h2>{content.chapterTitle}</h2>
            <div className="sheet-divider" />
          </header>
        )}

        {content.quote && (
          <blockquote className="sheet-quote-callout">
            <p>“{content.quote}”</p>
            {content.quoteAuthor && <cite>— {content.quoteAuthor}</cite>}
          </blockquote>
        )}

        {hasPdfText && content.paragraphs.length === 0 && (
          <div className="sheet-text-status" role="status">
            <span className="sheet-text-status-dot" aria-hidden="true" />
            <span>{pageStatusMessage(page)}</span>
          </div>
        )}

        {pdfText?.page(page)?.reviewRequired && <div className="sheet-text-status" role="status"><details><summary>OCR contains uncertain words. Compare with the original page.</summary>
          {pdfText?.page(page)?.regions?.flatMap(region=>region.uncertain).map((word,i)=><span key={i} style={{display:'inline-block',marginInlineEnd:'0.5em'}}>{word.text}{word.alternative?` → ${word.alternative}?`:''}</span>)}</details></div>}
        {content.blocks?.length ? (
          <div className="sheet-paragraphs">
            {(() => {
              // Paragraph indices must stay aligned with `paragraphs`, since
              // annotations are anchored to that index.
              let paragraphIndex = -1;
              return content.blocks.map((block, blockIndex) => {
                if (block.kind === "heading" || block.kind === "subheading") {
                  const Tag = block.level === 1 ? "h3" : "h4";
                  return (
                    <Tag className={`sheet-block-${block.kind}`} key={`b-${blockIndex}`}>
                      {block.text}
                    </Tag>
                  );
                }
                if (block.kind === "caption") {
                  return (
                    <p className="sheet-block-caption" key={`b-${blockIndex}`}>
                      {block.text}
                    </p>
                  );
                }
                paragraphIndex += 1;
                const rendered=renderParagraph(page, block.text, paragraphIndex, content, preview);
                if(block.region==='margin') return <aside key={`margin-${blockIndex}`} className="sheet-block-caption" style={{borderInlineStart:'2px solid currentColor',paddingInlineStart:'1em'}}>
                  {content.blocks?.[blockIndex-1]?.region!=='margin' && <div className="sheet-block-subheading">Margin story</div>}{rendered}
                </aside>;
                return rendered;
              });
            })()}
          </div>
        ) : (
        <div className="sheet-paragraphs">
          {content.paragraphs.map((pText, idx) => renderParagraph(page, pText, idx, content, preview))}
        </div>
        )}

        {content.diagram && (
          <div className="sheet-diagram-container">
            <div className="natural-diagram-frame">
              <svg viewBox="0 0 400 180" className="diagram-svg" aria-label={content.diagram.title}>
                <circle cx="120" cy="90" r="60" fill="rgba(182, 154, 245, 0.12)" stroke="#b69af5" strokeWidth="1.5" strokeDasharray="4 4" />
                <circle cx="280" cy="90" r="60" fill="rgba(112, 220, 229, 0.12)" stroke="#70dce5" strokeWidth="1.5" />
                <circle cx="200" cy="90" r="35" fill="rgba(255, 255, 255, 0.08)" stroke="#ffffff" strokeWidth="1.5" />
                <text x="120" y="95" textAnchor="middle" fill="#b69af5" fontSize="12" fontFamily="Outfit">Observation</text>
                <text x="280" y="95" textAnchor="middle" fill="#70dce5" fontSize="12" fontFamily="Outfit">Execution</text>
                <text x="200" y="95" textAnchor="middle" fill="#ffffff" fontSize="11" fontWeight="600" fontFamily="Outfit">Presence</text>
              </svg>
            </div>
            <span className="diagram-caption">
              <strong>Figure 18.1: {content.diagram.title}</strong> — {content.diagram.caption}
            </span>
          </div>
        )}

        <div className="sheet-bottom-meta">
          <span>Page {page} of {totalPages}</span>
        </div>
      </article>
    );
  };

  // Keep the sheet subtree stable when only the page label, dock or a menu
  // changes. In a long continuous column its paragraphs can number thousands.
  const renderedSheets = useMemo(() => visiblePages.map((page) => renderSheet(page)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [visiblePages, getPageContent, theme, spreadActive, readingMode, sheetFontSize,
      lineSpacing, readerFont, annotations, activeMarker, emphasis, pdfStatus, totalPages, book.title]);
  // The inert animation strip is clipped to the reading viewport. Keep all
  // three sheets ready; the active reader remains the only interactive copy.
  const swipePreviews = useMemo(() => {
    if (readingMode !== "paginated" || reducedMotion || !pagePainted) return null;
    return ([-1, 0, 1] as const).map((direction) => {
      if ((direction === -1 && currentPage <= 1) || (direction === 1 && currentPage + pageStep > totalPages)) return null;
      const target = Math.max(1, currentPage + direction * pageStep);
      const pages = spreadActive && target < totalPages ? [target, target + 1] : [target];
      return (
        <div key={target} data-swipe-preview={direction === 1 ? "next" : direction === -1 ? "previous" : "current"}
          className="reader-swipe-slide" aria-hidden="true" inert>
          <div className={`reader-page-wrapper paginated ${spreadActive ? "spread" : ""}`}
            style={{ maxWidth: spreadActive ? widthPreset(readingWidth).measure * 2 + 4 : widthPreset(readingWidth).measure }}>
            {pages.map((page) => renderSheet(page, true, target))}
          </div>
        </div>
      );
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentPage, totalPages, pageStep, readingMode, reducedMotion, pagePainted, getPageContent, theme,
    spreadActive, readingWidth, sheetFontSize, lineSpacing, readerFont, annotations, activeMarker, emphasis, pdfStatus, book.title]);
  if (!isOpen) return null;

  const momentHighlight = [...annotations].reverse().find(a => a.kind === "highlight" && a.anchorText.trim());
  return (
    <div
      ref={readerContainerRef}
      data-no-tab-swipe
      className={`mypro-dark-reader ${theme}-theme experience-${experience} ${quietChrome && !busyChrome ? "quiet-chrome" : ""} ${colorMode ? "color-mode" : ""} mode-${readingMode} width-${widthPreset(readingWidth).id} ${
        isSidebarOpen ? "panel-open" : ""
      } ${spreadActive ? "spread-on" : ""} ${focusMode ? "focus-mode" : ""} ${
        reveal ? `reveal-${reveal}` : ""
      }`}
      onPointerMove={onReaderPointerMove}
    >
      {/* How far through the book, as a hairline under the bar — readable
          at a glance without the dock. */}
      <div className="reader-progress-line" aria-hidden="true">
        <span style={{ transform: `scaleX(${progressPercent / 100})` }} />
      </div>

      {readingMoment && <aside className="reader-reading-moment" role="status">
        <button type="button" aria-label="Dismiss reading moment" onClick={() => setReadingMoment(null)}><X size={16} /></button>
        <strong>A chapter finished.</strong>
        {momentHighlight && <blockquote>{momentHighlight.anchorText}</blockquote>}
      </aside>}
      {/* ================= TOP TOOLBAR ================= */}
      <header className="reader-top-toolbar">
        <div className="toolbar-left">
          <button type="button" className="reader-back-button" onClick={close} aria-label="Back to Library">
            <ArrowLeft size={16} />
            <span>Library</span>
          </button>
          <div className="reader-title-group">
            <span className="reader-book-title" title={book.title}>{book.title}</span>
            <span className="reader-crumb-separator">/</span>
            <span className="reader-chapter-title">{currentChapter}</span>
          </div>
          {extractionNote() && !["ocr", "extracting", "paused"].includes(pdfStatus) && (
            <span
              className={`reader-pdf-status ${
                pdfStatus === "error" || pdfStatus === "scanned" ? "warn" : ""
              }`}
              role="status"
            >
              {extractionNote()}
            </span>
          )}
        </div>

        <div className="toolbar-center">
          {isSearching ? (
            <div className="reader-inline-search">
              <Search size={15} />
              <input
                autoFocus
                placeholder="Search words in document..."
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setSearchIndex(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Escape") setIsSearching(false);
                  if (e.key === "Enter" && searchHits.length) {
                    e.preventDefault();
                    goToHit(
                      e.shiftKey
                        ? (searchIndex - 1 + searchHits.length) % searchHits.length
                        : searchHits.length === 1 || !searchHits[searchIndex]
                          ? 0
                          : (searchIndex + 1) % searchHits.length,
                    );
                  }
                }}
              />
              {searchQuery.trim().length >= 2 && (
                <span className="match-count">
                  {searchHits.length === 0
                    ? "No matches"
                    : `${Math.min(searchIndex + 1, searchHits.length)} of ${searchHits.length}${
                        searchHits.length >= SEARCH_LIMIT ? "+" : ""
                      }`}
                </span>
              )}
              {searchHits.length > 1 && (
                <>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label="Previous match"
                    onClick={() =>
                      goToHit((searchIndex - 1 + searchHits.length) % searchHits.length)
                    }
                  >
                    <ChevronLeft size={14} />
                  </button>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label="Next match"
                    onClick={() => goToHit((searchIndex + 1) % searchHits.length)}
                  >
                    <ChevronRight size={14} />
                  </button>
                </>
              )}
              <button
                type="button"
                className="icon-button"
                aria-label="Close search"
                onClick={() => setIsSearching(false)}
              >
                <X size={14} />
              </button>
            </div>
          ) : (
            <button type="button" className="toolbar-pill-button" onClick={() => setIsSearching(true)} title="Search the book ( / )">
              <Search size={14} />
              <span>Search</span>
              <kbd className="toolbar-kbd reader-desktop-only">/</kbd>
            </button>
          )}
        </div>

        <div className="toolbar-right">
          <button
            type="button"
            className={`toolbar-icon-button ${isSidebarOpen ? "active" : ""}`}
            onClick={() => setIsSidebarOpen((v) => !v)}
            title="Contents & notes ( T )"
            aria-label="Contents and notes"
            aria-pressed={isSidebarOpen}
          >
            <List size={17} />
          </button>
          <button
            type="button"
            className={`toolbar-icon-button reader-hide-mobile ${isCurrentPageBookmarked ? "bookmarked" : ""}`}
            onClick={toggleBookmark}
            title={isCurrentPageBookmarked ? "Remove bookmark ( B )" : "Bookmark this page ( B )"}
          >
            {isCurrentPageBookmarked ? <BookmarkCheck size={17} /> : <Bookmark size={17} />}
          </button>

          <div className="settings-popover-anchor">
            <button
              type="button"
              className={`toolbar-icon-button reader-hide-mobile ${isSettingsOpen ? "active" : ""}`}
              onClick={() => setIsSettingsOpen((v) => !v)}
              title="Reading settings ( S )"
            >
              <SlidersHorizontal size={17} />
            </button>

            {/*
              Portalled to the reader root, outside the toolbar.

              The toolbar carries `backdrop-filter`, and a filtered element
              becomes the containing block for any `position: fixed`
              descendant — which pinned this sheet to the toolbar's own 52px
              box, so on a phone it opened above the top of the screen. Taking
              it out of the toolbar keeps the settings above the page and
              inside the reader modal, without escaping its stacking context.
            */}
            {isSettingsOpen && createPortal(
              /*
                The wrapper repeats the reader's own classes so the sheet's
                `.mypro-dark-reader …` rules keep matching outside the reader
                subtree, and `display: contents` keeps it out of layout so it
                adds no box of its own.
              */
              <div
                className={`mypro-dark-reader ${theme}-theme ${
                  colorMode ? "color-mode" : ""
                } mode-${readingMode}`}
                style={{ display: "contents" }}
              >
                <div
                  className="reader-settings-backdrop"
                  onClick={() => setIsSettingsOpen(false)}
                />
                <div className="reading-settings-menu glass-card" onMouseDown={(e) => e.stopPropagation()}>
                  <div className="settings-sheet-handle" aria-hidden="true" />
                  <div className="settings-menu-header">
                  <span className="section-kicker">READING ENVIRONMENT</span>
                  <h4>Reading appearance</h4>
                </div>

                <div className="setting-section">
                  <span className="setting-label">READING EXPERIENCE</span>
                  <div className="reader-experience-options" role="radiogroup" aria-label="Reading experience">
                    {READER_EXPERIENCES.map(option => (
                      <button key={option.id} type="button" role="radio" aria-checked={experience === option.id}
                        className={experience === option.id ? "active" : ""} onClick={() => chooseExperience(option.id)}>
                        <strong>{option.label}</strong><small>{option.hint}</small>
                      </button>
                    ))}
                  </div>
                </div>
                <div className="setting-section">
                  <span className="setting-label">READING MODE</span>
                  <div className="reader-segmented">
                    <button className={readingMode === "paginated" ? "active" : ""} onClick={() => switchReadingMode("paginated")}>
                      <BookOpen size={13} /> Paginated
                    </button>
                    <button className={readingMode === "continuous" ? "active" : ""} onClick={() => switchReadingMode("continuous")}>
                      <AlignLeft size={13} /> Continuous
                    </button>
                  </div>
                  {/* A laptop-only layout: on anything narrower two pages
                      would each be too thin to read. */}
                  {spreadFits && (
                    <button
                      type="button"
                      className={`reader-toggle-row reader-spread-toggle ${spreadActive ? "on" : ""}`}
                      role="switch"
                      aria-checked={spreadActive}
                      onClick={() => {
                        if (spreadActive) {
                          setSpread(false);
                        } else {
                          setSpread(true);
                          switchReadingMode("paginated");
                        }
                      }}
                    >
                      <span className="reader-toggle-text">
                        <Columns2 size={14} />
                        Two pages side by side
                      </span>
                      <span className="reader-toggle-switch" aria-hidden="true" />
                    </button>
                  )}
                </div>

                <div className="setting-section">
                  <span className="setting-label">TYPEFACE</span>
                  <div className="reader-font-grid" role="radiogroup" aria-label="Typeface">
                    {READER_FONTS.map((font) => (
                      <button
                        key={font.id}
                        type="button"
                        role="radio"
                        aria-checked={readerFont === font.id}
                        className={`reader-font-option ${readerFont === font.id ? "active" : ""}`}
                        onClick={() => setReaderFont(font.id)}
                      >
                        <span className="reader-font-sample" style={{ fontFamily: font.stack }}>
                          Aa
                        </span>
                        <span className="reader-font-name">{font.label}</span>
                        <small>{font.hint}</small>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="setting-section">
                  <span className="setting-label">FONT SIZE ({fontSize}px)</span>
                  <div className="font-size-row">
                    <button type="button" aria-label="Smaller text" onClick={() => setFontSize((s) => Math.max(FONT_MIN, s - 1))} disabled={fontSize <= FONT_MIN}>A-</button>
                    <input type="range" min={FONT_MIN} max={FONT_MAX} value={fontSize} aria-label="Font size" onChange={(e) => setFontSize(Number(e.target.value))} />
                    <button type="button" aria-label="Larger text" onClick={() => setFontSize((s) => Math.min(FONT_MAX, s + 1))} disabled={fontSize >= FONT_MAX}>A+</button>
                  </div>
                </div>

                <div className="setting-section">
                  <span className="setting-label">
                    LINE SPACING ({lineSpacing.toFixed(2)}×)
                  </span>
                  <div className="reader-segmented">
                    {LINE_PRESETS.map(({ value, label }) => (
                      <button
                        key={value}
                        className={Math.abs(lineSpacing - value) < 0.001 ? "active" : ""}
                        onClick={() => setLineSpacing(value)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  {/* The three presets are the quick answer; this is for
                      anyone who wants the gap exactly where they like it. */}
                  <div className="line-gap-row">
                    <AlignJustify size={13} aria-hidden="true" />
                    <input
                      type="range"
                      min={1.2}
                      max={2.4}
                      step={0.05}
                      value={lineSpacing}
                      aria-label="Line spacing"
                      onChange={(e) => setLineSpacing(Number(e.target.value))}
                    />
                    <span className="line-gap-value">{lineSpacing.toFixed(2)}×</span>
                  </div>
                </div>

                <div className="setting-section">
                  <span className="setting-label">READING WIDTH</span>
                  <div className="reader-segmented">
                    {WIDTH_PRESETS.map(({ value, label }) => (
                      <button key={value} className={readingWidth === value ? "active" : ""} onClick={() => setReadingWidth(value)}>
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="setting-section">
                  <button
                    type="button"
                    className={`reader-toggle-row ${haptics ? "on" : ""}`}
                    role="switch"
                    aria-checked={haptics}
                    onClick={() => setHaptics((v) => !v)}
                  >
                    <span className="reader-toggle-text">
                      Light page-turn haptics
                    </span>
                    <span className="reader-toggle-switch" aria-hidden="true" />
                  </button>
                </div>

                  <div className="setting-note">
                    <Info size={13} />
                    <span>Markers stay anchored when the layout changes.</span>
                  </div>
                </div>
              </div>,
              readerContainerRef.current ?? document.body,
            )}
          </div>

          <button
            type="button"
            className="toolbar-icon-button reader-hide-mobile"
            onClick={toggleFullscreen}
            title={isFullscreen ? "Exit fullscreen" : "Fullscreen"}
          >
            {isFullscreen ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
          </button>

          <button
            type="button"
            className={`toolbar-icon-button reader-desktop-only ${focusMode ? "active" : ""}`}
            onClick={() => setFocusMode((v) => !v)}
            title="Focus mode ( F )"
            aria-label="Focus mode"
            aria-pressed={focusMode}
          >
            <Focus size={17} />
          </button>
          <button
            type="button"
            className={`toolbar-icon-button reader-desktop-only ${shortcutsOpen ? "active" : ""}`}
            onClick={() => setShortcutsOpen((v) => !v)}
            title="Keyboard shortcuts ( ? )"
            aria-label="Keyboard shortcuts"
          >
            <Keyboard size={17} />
          </button>

          {/* Mobile overflow: secondary controls move here so the header never overflows */}
          <div className="toolbar-more-anchor reader-only-mobile">
            <button
              type="button"
              className={`toolbar-icon-button ${moreOpen ? "active" : ""}`}
              onClick={() => setMoreOpen((v) => !v)}
              title="More options"
              aria-label="More options"
            >
              <MoreHorizontal size={18} />
            </button>
            {moreOpen && (
              <>
                <div className="reader-more-backdrop" onClick={() => setMoreOpen(false)} />
                <div className="reader-more-menu glass-card" onMouseDown={(e) => e.stopPropagation()}>
                  <button
                    onClick={() => {
                      toggleBookmark();
                      setMoreOpen(false);
                    }}
                  >
                    {isCurrentPageBookmarked ? <BookmarkCheck size={15} /> : <Bookmark size={15} />}
                    <span>{isCurrentPageBookmarked ? "Remove bookmark" : "Bookmark page"}</span>
                  </button>
                  <button
                    onClick={() => {
                      setMoreOpen(false);
                      setIsSettingsOpen(true);
                    }}
                  >
                    <SlidersHorizontal size={15} />
                    <span>Reading settings</span>
                  </button>
                  <button
                    onClick={() => {
                      toggleFullscreen();
                      setMoreOpen(false);
                    }}
                  >
                    {isFullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
                    <span>{isFullscreen ? "Exit fullscreen" : "Fullscreen"}</span>
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </header>

      {pdfText && ["ocr", "extracting", "paused"].includes(pdfStatus) && (
        <div className="reader-extraction-controls" data-no-tab-swipe>
          <span role="status">{pdfText.pauseRequested && pdfStatus !== "paused" ? "Pausing after this page…" : extractionNote()}</span>
          <button type="button" onClick={() => pdfText.pauseRequested ? pdfText.resume?.() : pdfText.pause?.()}>{pdfText.pauseRequested ? "Resume" : "Pause"}</button>
          <button type="button" onClick={close} aria-label="Cancel extraction and close book">Cancel &amp; close</button>
        </div>
      )}
      {/* ================= READER BODY ================= */}
      <div className="reader-body">
        {isSidebarOpen && (
          <div className="reader-sidebar-backdrop" onClick={() => setIsSidebarOpen(false)} />
        )}
        <aside className={`reader-sidebar ${isSidebarOpen ? "open" : "collapsed"}`}>
          <div className="reader-sidebar-tabs">
            <button type="button" className={`sidebar-tab-btn ${sidebarTab === "toc" ? "active" : ""}`} onClick={() => setSidebarTab("toc")}>
              <List size={14} />
              <span>Contents</span>
            </button>
            <button
              type="button"
              className={`sidebar-tab-btn ${sidebarTab === "thumbnails" ? "active" : ""}`}
              onClick={() => {
                // Open on the page being read, not always at the front.
                setThumbStart(
                  Math.max(1, Math.min(Math.max(1, totalPages - 23), currentPage - 11)),
                );
                setSidebarTab("thumbnails");
              }}
            >
              <Layers size={14} />
              <span>Pages</span>
            </button>
            <button type="button" className={`sidebar-tab-btn ${sidebarTab === "bookmarks" ? "active" : ""}`} onClick={() => setSidebarTab("bookmarks")}>
              <Bookmark size={14} />
              <span>Marks</span>
            </button>
            <button type="button" className={`sidebar-tab-btn ${sidebarTab === "annotations" ? "active" : ""}`} onClick={() => setSidebarTab("annotations")}>
              <StickyNote size={14} />
              <span>Notes</span>
            </button>
          </div>

          <div className="reader-sidebar-scroll">
            {sidebarTab === "toc" && (
              <div className="toc-list">
                <span className="toc-heading">TABLE OF CONTENTS</span>
                {tocEntries.map((chap: TocChapter) => (
                  <button
                    type="button"
                    key={chap.id}
                    ref={chap.id === currentChapterId ? currentTocRow : undefined}
                    aria-current={chap.id === currentChapterId ? "location" : undefined}
                    className={`toc-item ${chap.id === currentChapterId ? "current" : ""} ${currentPage >= chap.page ? "visited" : ""}`}
                    onClick={() => { flowTo(chap.page); if (isNarrow()) setIsSidebarOpen(false); }}
                  >
                    <div className="toc-item-info">
                      <strong>{chap.title}</strong>
                      {chap.preview && <p>{chap.preview}</p>}
                    </div>
                    <span className="toc-page-num">{chap.id === currentChapterId && <span className="toc-current-label">Reading</span>}p. {chap.page}</span>
                  </button>
                ))}
              </div>
            )}

            {sidebarTab === "thumbnails" && (
              <div className="thumbnails-grid">
                {/* A window around where you are. Fixed at pages 1–24, this
                    panel could not reach page 25 of a 320-page book. */}
                {Array.from({ length: Math.min(24, totalPages) }, (_, i) => {
                  const pageNum = thumbStart + i;
                  return (
                    <button
                      type="button"
                      key={pageNum}
                      className={`thumbnail-card ${pageNum === currentPage ? "active" : ""}`}
                      onClick={() => { flowTo(pageNum); if (isNarrow()) setIsSidebarOpen(false); }}
                    >
                      <div className="thumbnail-paper">
                        <span className="thumb-lines" />
                        <span className="thumb-lines short" />
                      </div>
                      <span className="thumbnail-label">{pageNum}</span>
                    </button>
                  );
                })}
                {totalPages > 24 && (
                  <div className="thumbnails-pager">
                    <button
                      type="button"
                      onClick={() => setThumbStart((s) => Math.max(1, s - 24))}
                      disabled={thumbStart <= 1}
                    >
                      <ChevronLeft size={13} /> Earlier
                    </button>
                    <span>
                      {thumbStart}–{Math.min(totalPages, thumbStart + 23)} of {totalPages}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setThumbStart((s) => Math.min(Math.max(1, totalPages - 23), s + 24))
                      }
                      disabled={thumbStart + 24 > totalPages}
                    >
                      Later <ChevronRight size={13} />
                    </button>
                  </div>
                )}
              </div>
            )}

            {sidebarTab === "bookmarks" && (
              <div className="bookmarks-notes-pane">
                <div className="bookmarks-list-group">
                  <div className="group-header">
                    <span className="section-kicker">SAVED BOOKMARKS</span>
                    <span className="badge-count">{bookmarks.length}</span>
                  </div>
                  {bookmarks.length === 0 ? (
                    <p className="empty-subtext">No bookmarks yet.</p>
                  ) : (
                    [...bookmarks]
                      .sort((a, b) => a.page - b.page)
                      .map((bm) => (
                        <div key={bm.id} className="bookmark-item-row">
                          <button type="button" className="bookmark-jump-btn" onClick={() => { flowTo(bm.page); if (isNarrow()) setIsSidebarOpen(false); }}>
                            <BookmarkCheck size={14} className="bm-icon" />
                            <div>
                              <strong>Page {bm.page}</strong>
                              <span>{bm.title}</span>
                            </div>
                          </button>
                          <button type="button" className="icon-button delete-btn" onClick={() => removeBookmark(bm.id)} title="Remove bookmark">
                            <Trash2 size={13} />
                          </button>
                        </div>
                      ))
                  )}
                </div>
              </div>
            )}

            {sidebarTab === "annotations" && (
              <div className="annotations-pane">
                <div className="annotations-search">
                  <Search size={14} />
                  <input
                    placeholder="Search annotations"
                    value={annSearch}
                    onChange={(e) => setAnnSearch(e.target.value)}
                  />
                </div>
                <div className="annotations-filter-row">
                  {ANN_FILTERS.map((f) => {
                    const count =
                      f.id === "All"
                        ? annotations.length
                        : f.id === "bookmark"
                          ? bookmarks.length
                          : annotations.filter((a) => a.kind === f.id).length;
                    return (
                      <button
                        key={f.id}
                        className={annFilter === f.id ? "active" : ""}
                        onClick={() => setAnnFilter(f.id)}
                      >
                        {f.label}
                        <kbd>{count}</kbd>
                      </button>
                    );
                  })}
                </div>
                {(annotations.length > 0 || bookmarks.length > 0) && (
                  <div className="annotations-export-row">
                    <span>Export all as Markdown</span>
                    <button type="button" onClick={copyExport} title="Copy every highlight, note and bookmark">
                      <Copy size={12} /> Copy
                    </button>
                    {!inShell && (
                      <button type="button" onClick={downloadExport} title="Save as a .md file">
                        <Download size={12} /> .md
                      </button>
                    )}
                  </div>
                )}
                <div className="annotations-sort-row">
                  <span>Sort</span>
                  <select value={annSort} onChange={(e) => setAnnSort(e.target.value as AnnSort)}>
                    <option value="page">Page order</option>
                    <option value="recent">Recently created</option>
                    <option value="type">Type</option>
                  </select>
                </div>

                <div className="annotations-list">
                  {annFilter === "bookmark"
                    ? [...bookmarks]
                        .sort((a, b) => a.page - b.page)
                        .map((bm) => (
                          <button key={bm.id} className="annotation-entry" onClick={() => { flowTo(bm.page); if (isNarrow()) setIsSidebarOpen(false); }}>
                            <span className="entry-dot marker-yellow">
                              <Bookmark size={11} />
                            </span>
                            <div className="entry-body">
                              <strong>{bm.title}</strong>
                              <span className="entry-source">Page {bm.page}</span>
                            </div>
                          </button>
                        ))
                    : sidebarEntries.map((a) => {
                        const meta = ANNOTATION_META[a.kind];
                        return (
                          <div key={a.id} className={`annotation-entry ${activeMarker === a.id ? "active" : ""}`}>
                            <button className="entry-main" onClick={() => jumpToAnnotation(a)}>
                              <span className={`entry-dot marker-${a.color || meta.color}`}>
                                <meta.Icon size={11} />
                              </span>
                              <div className="entry-body">
                                <strong>{a.title || a.body || a.anchorText}</strong>
                                {(a.body || a.anchorText) && (
                                  <p>{a.title ? a.body || a.anchorText : a.anchorText}</p>
                                )}
                                <span className="entry-source">
                                  {meta.label} · p. {a.page}
                                  {a.chapter ? ` · ${a.chapter}` : ""} · {stampLabel(a.createdAt)}
                                </span>
                              </div>
                            </button>
                            <div className="entry-actions">
                              <button onClick={() => openEditExisting(a)} aria-label="Edit"><Pencil size={12} /></button>
                              {a.kind === "quote" && (
                                <button onClick={() => copyQuote(a)} aria-label="Copy quote"><Copy size={12} /></button>
                              )}
                              <button onClick={() => deleteAnnotation(a.id)} aria-label="Delete"><Trash2 size={12} /></button>
                            </div>
                          </div>
                        );
                      })}
                  {annFilter !== "bookmark" && sidebarEntries.length === 0 && (
                    <p className="empty-subtext">
                      Select any passage to add a note, quote, summary, question or highlight.
                    </p>
                  )}
                </div>
              </div>
            )}
          </div>
        </aside>

        {/* ================= MAIN READING CANVAS ================= */}
        <main className="reader-main-canvas" ref={canvasRef} onScroll={onCanvasScroll} onClick={onCanvasTap}>
          {readingMode === "paginated" && (
            <button
              type="button"
              className="canvas-nav-arrow left"
              onClick={() => turnPage(-1)}
              disabled={atFirstPage}
              aria-label="Previous Page"
            >
              <ChevronLeft size={28} />
            </button>
          )}

          <div
            ref={swipe.ref}
            {...(readingMode === "paginated" ? swipe.handlers : {})}
            onAnimationEnd={(event) => { if (event.animationName === "adaptive-turn" || event.animationName === "adaptive-folio-turn") setTurnMotion(null); }}
            className={`reader-page-wrapper ${readingMode} ${spreadActive ? "spread" : ""} ${turnMotion === 1 ? "reader-turn-next" : turnMotion === -1 ? "reader-turn-prev" : ""}`}
            style={{
              // A spread is two columns of the chosen measure and the spine.
              maxWidth: spreadActive
                ? widthPreset(readingWidth).measure * 2 + 4
                : widthPreset(readingWidth).measure,
            }}
          >
            {readingMode === "continuous" && flowStart > 1 && (
              <button type="button" className="reader-load-earlier" onClick={loadEarlier}>
                <ChevronLeft size={14} />
                Load earlier pages
              </button>
            )}

            {renderedSheets}

            {readingMode === "continuous" && (
              <div className="reader-flow-foot" ref={bottomSentinel}>
                {flowEnd < totalPages ? (
                  <span className="reader-flow-loading">
                    <Loading variant="inline" size={14} />
                    Loading page {Math.min(totalPages, flowEnd + 1)}…
                  </span>
                ) : (
                  <span className="reader-flow-end">End of {book.title}</span>
                )}
              </div>
            )}
          </div>

          {readingMode === "paginated" && (
            <button
              type="button"
              className="canvas-nav-arrow right"
              onClick={() => turnPage(1)}
              disabled={atLastPage}
              aria-label="Next Page"
            >
              <ChevronRight size={28} />
            </button>
          )}
        </main>
        {readingMode === "paginated" && !reducedMotion && (
          <div ref={swipe.stageRef} className="reader-swipe-stage" aria-hidden="true" inert>
            <div ref={swipe.stripRef} className="reader-swipe-strip">{swipePreviews}</div>
          </div>
        )}
      </div>

      {/* ================= BOTTOM DOCK ================= */}
      <footer hidden={!!selection && !editor} className={`reader-bottom-dock glass-card ${dockHidden ? "dock-hidden" : ""}`}>
        <div className="dock-left">
          <button type="button" className="dock-icon-btn" onClick={() => turnPage(-1)} disabled={atFirstPage} title="Previous page ( ← )">
            <ChevronLeft size={18} />
          </button>
          <div className="page-indicator-pill">
            <span>Page</span>
            {/* Committed on Enter or blur. Jumping on every keystroke meant
                typing "50" went to page 5 first — restarting the flow and
                scrolling to the top — before it ever saw the 0. */}
            <input
              type="number"
              inputMode="numeric"
              min={1}
              max={totalPages}
              aria-label={`Page number, 1 to ${totalPages}`}
              value={pageDraft ?? currentPage}
              onChange={(e) => setPageDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
                if (e.key === "Escape") setPageDraft(null);
              }}
              onBlur={() => {
                const val = parseInt(pageDraft ?? "", 10);
                setPageDraft(null);
                if (!Number.isNaN(val)) flowTo(Math.min(Math.max(1, val), totalPages));
              }}
            />
            <span className="total-of">
              {visiblePages.length === 2 && readingMode === "paginated" ? `–${currentPage + 1} ` : ""}
              of {totalPages}
            </span>
          </div>
          <button type="button" className="dock-icon-btn" onClick={() => turnPage(1)} disabled={atLastPage} title="Next page ( → )">
            <ChevronRight size={18} />
          </button>
        </div>

        <div className="dock-center">
          <div className="scrubber-track-wrap">
            <input
              type="range"
              min={1}
              max={totalPages}
              value={currentPage}
              onChange={(e) => flowTo(Number(e.target.value))}
              className="reader-scrubber-slider"
            />
            <div className="scrubber-fill" style={{ transform: `scaleX(${progressPercent / 100})` }} />
          </div>
          <span className="scrubber-percent">{progressPercent}%</span>
          {timeLeft && (
            <span
              className="dock-time-left"
              title={`About ${formatMinutes(timeLeft.book)} left in the book, at ${READING_WPM} words a minute`}
            >
              <Clock size={13} aria-hidden="true" />
              {formatMinutes(timeLeft.chapter)} left in chapter
            </span>
          )}
        </div>

        <div className="dock-right">
          <button type="button" className="dock-icon-btn" onClick={() => setZoomLevel((z) => Math.max(75, z - 15))} title="Zoom Out">
            <ZoomOut size={16} />
          </button>
          <span className="zoom-level-text" onClick={() => setZoomLevel(100)} title="Reset to 100%">{zoomLevel}%</span>
          <button type="button" className="dock-icon-btn" onClick={() => setZoomLevel((z) => Math.min(150, z + 15))} title="Zoom In">
            <ZoomIn size={16} />
          </button>
        </div>
      </footer>

      {/* ================= FLOATING SELECTION TOOLBAR ================= */}
      {selection && !editor && (
        <div
          className="selection-toolbar reader-bottom-dock reader-selection-dock glass-card"
          role="toolbar"
          aria-label="Selected passage actions"
          onPointerDown={(e) => e.preventDefault()}
          onMouseDown={(e) => e.preventDefault()}
        >
          {highlightPicker ? (
            <div className="selection-highlight-colors">
              <button type="button" className="reader-selection-back" onClick={() => setHighlightPicker(false)} aria-label="Back to selection actions"><ArrowLeft size={16} /></button>
              {HIGHLIGHT_COLORS.map((color) => (
                <button
                  key={color}
                  className={`hl-swatch marker-${color}`}
                  onClick={() => applyHighlight(color)}
                  aria-label={`Highlight ${color}`}
                />
              ))}
            </div>
          ) : (
            <>
              <button onClick={() => setHighlightPicker(true)} title="Highlight" aria-label="Highlight">
                <Highlighter size={15} />
                <span>Highlight</span>
              </button>
              <button onClick={() => openEditor("note")} title="Add Note">
                <StickyNote size={15} />
                <span>Note</span>
              </button>
              <button onClick={() => openEditor("quote")} title="Save Quote">
                <Quote size={15} />
                <span>Quote</span>
              </button>
              <button onClick={() => openEditor("summary")} title="Write Summary">
                <FileText size={15} />
                <span>Summary</span>
              </button>
              <button onClick={() => openEditor("question")} title="Add Question">
                <HelpCircle size={15} />
                <span>Question</span>
              </button>
              <button onClick={openAsk} title="Ask AI about this passage">
                <Sparkles size={15} />
                <span>Ask AI</span>
              </button>
            </>
          )}
        </div>
      )}

      {originalPage !== null && (
        <OriginalPdfPage page={originalPage} source={pdfText} onClose={() => setOriginalPage(null)} />
      )}

      {/* ================= ANNOTATION EDITOR ================= */}
      {editor && (
        <>
          <div className="annotation-editor-backdrop" onClick={() => setEditor(null)} />
          <div className="annotation-editor glass-card">
            <div className="editor-head">
              <span className={`entry-dot marker-${ANNOTATION_META[editor.kind].color}`}>
                {(() => {
                  const EditorIcon = ANNOTATION_META[editor.kind].Icon;
                  return <EditorIcon size={12} />;
                })()}
              </span>
              <strong>
                {editor.id ? "Edit " : ""}
                {ANNOTATION_META[editor.kind].label}
              </strong>
              <span className="editor-loc">Page {editor.page}</span>
              <button className="icon-button" onClick={() => setEditor(null)} aria-label="Close">
                <X size={15} />
              </button>
            </div>

            {editor.kind !== "note" && editor.anchorText && (
              <blockquote className="editor-source">“{editor.anchorText}”</blockquote>
            )}

            {editor.kind === "note" && (
              <input
                className="editor-title"
                placeholder="Title (optional)"
                value={editor.title}
                onChange={(e) => setEditor({ ...editor, title: e.target.value })}
              />
            )}

            <textarea
              className="editor-body"
              autoFocus
              rows={4}
              placeholder={
                editor.kind === "note"
                  ? "Write a personal thought..."
                  : editor.kind === "quote"
                    ? "Add a personal comment (optional)..."
                    : editor.kind === "summary"
                      ? "Write your summary of this passage or chapter..."
                      : "Write your question about this passage..."
              }
              value={editor.body}
              onChange={(e) => setEditor({ ...editor, body: e.target.value })}
            />

            <div className="editor-tags">
              <Tag size={13} />
              <input
                placeholder="Tags, comma separated"
                value={editor.tags}
                onChange={(e) => setEditor({ ...editor, tags: e.target.value })}
              />
            </div>

            <div className="editor-actions">
              <button className="cancel-btn" onClick={() => setEditor(null)}>Cancel</button>
              <button className="save-btn" onClick={saveEditor}>
                <Check size={14} /> Save
              </button>
            </div>
          </div>
        </>
      )}

      {/* ================= MARKER CONTEXTUAL CARD ================= */}
      {activeAnnotation && !editor && (
        <>
          <div className="annotation-card-backdrop" onClick={() => setActiveMarker(null)} />
          <div className="annotation-card glass-card">
            <div className="ann-card-head">
              <span className={`entry-dot marker-${activeAnnotation.color || ANNOTATION_META[activeAnnotation.kind].color}`}>
                {(() => {
                  const CardIcon = ANNOTATION_META[activeAnnotation.kind].Icon;
                  return <CardIcon size={12} />;
                })()}
              </span>
              <div>
                <strong>{ANNOTATION_META[activeAnnotation.kind].label}</strong>
                <span className="ann-card-loc">
                  Page {activeAnnotation.page}
                  {activeAnnotation.chapter ? ` · ${activeAnnotation.chapter}` : ""}
                </span>
              </div>
              <button className="icon-button" onClick={() => setActiveMarker(null)} aria-label="Close">
                <X size={15} />
              </button>
            </div>

            {activeAnnotation.anchorText && (
              <blockquote className="ann-card-source">“{activeAnnotation.anchorText}”</blockquote>
            )}
            {activeAnnotation.title && <h4>{activeAnnotation.title}</h4>}
            {activeAnnotation.body && <p className="ann-card-body">{activeAnnotation.body}</p>}

            {activeAnnotation.kind === "highlight" && (
              <div className="ann-card-colors">
                {HIGHLIGHT_COLORS.map((color) => (
                  <button
                    key={color}
                    className={`hl-swatch marker-${color} ${activeAnnotation.color === color ? "active" : ""}`}
                    onClick={() => updateAnnotation(activeAnnotation.id, { color })}
                    aria-label={`Set ${color}`}
                  />
                ))}
              </div>
            )}

            {activeAnnotation.tags && activeAnnotation.tags.length > 0 && (
              <div className="ann-card-tags">
                {activeAnnotation.tags.map((t) => (
                  <span key={t}>#{t}</span>
                ))}
              </div>
            )}

            <div className="ann-card-actions">
              <button onClick={() => jumpToAnnotation(activeAnnotation)}>
                <ArrowLeft size={13} style={{ transform: "rotate(-45deg)" }} /> Jump
              </button>
              {activeAnnotation.kind === "quote" && (
                <button onClick={() => copyQuote(activeAnnotation)}>
                  <Copy size={13} /> Copy
                </button>
              )}
              {activeAnnotation.kind !== "highlight" && (
                <button onClick={() => openEditExisting(activeAnnotation)}>
                  <Pencil size={13} /> Edit
                </button>
              )}
              <button className="danger" onClick={() => deleteAnnotation(activeAnnotation.id)}>
                <Trash2 size={13} /> Delete
              </button>
            </div>
          </div>
        </>
      )}

      {recallEnabled&&!ask&&!selection&&(tocEntries.some(ch=>ch.page===currentPage+1)||currentPage===totalPages)&&pageContent.paragraphs.length>0&& !aiHistory.some(entry=>entry.action==="quiz"&&entry.page===currentPage)&&<button className="reader-chapter-recall" onClick={()=>{const paragraph=pageContent.paragraphs.length-1;const passage=pageContent.paragraphs[paragraph];setAskFull(false);void runAsk("quiz",{passage,page:currentPage,paragraph,chapter:chapterForPage(currentPage),question:"",loading:false});}}>Chapter end · Recall question</button>}
      {/* ================= ASK AI ================= */}
      {ask && (
        <>
          <div className="reader-ask-backdrop" onClick={closeAsk} />
          <motion.section ref={askSheetRef} data-no-tab-swipe className={`reader-ask glass-card ${askFull?'ai-full':'ai-half'} ${ask.loading||ask.answer||ask.error?'has-result':''}`} role="dialog" aria-label="Ask AI about this passage" onClickCapture={tapFeedback} layout={reducedMotion?false:"position"} initial={reducedMotion?false:{y:45,opacity:0}} animate={{y:0,opacity:1}} transition={{type:"spring",stiffness:380,damping:34}}>
            <button type="button" className="reader-ai-grip" aria-label={askFull?"Collapse AI sheet":"Expand AI sheet"} onClick={()=>{if(dragged.current){dragged.current=false;return;}setAskFull(v=>!v);}}
              onPointerDown={e=>{dragged.current=false;dragY.current=e.clientY;e.currentTarget.setPointerCapture(e.pointerId);}}
              onPointerUp={e=>{if(dragY.current!==null&&Math.abs(e.clientY-dragY.current)>30){dragged.current=true;setAskFull(e.clientY<dragY.current);}dragY.current=null;}} onPointerCancel={()=>{dragY.current=null;dragged.current=false;}}><i/></button>
            <div className="reader-ask-head">
              <span className="reader-ask-badge" aria-hidden="true">
                <Sparkles size={13} />
              </span>
              <div className="reader-ask-title">
                <strong>Ask AI</strong>
                <span>
                  Page {ask.page}
                  {ask.chapter ? ` · ${ask.chapter}` : ""}
                </span>
              </div>
              <button type="button" className="icon-button" onClick={closeAsk} aria-label="Close">
                <X size={15} />
              </button>
            </div>

            <div className="reader-ai-controls"><details className="reader-ai-options"><summary>{aiMode==="auto"?"Auto":aiMode==="device"?"On-device":"Cloud"} · Options</summary><Segment label="AI mode" value={aiMode} options={[{value:"auto",label:"Auto"},{value:"device",label:"On-device"},{value:"cloud",label:"Cloud"}]} onChange={next=>{if(ask.loading)stopAsk();setMode(next);setAiMode(next);}}/><label className="settings-switch-row reader-ai-recall"><span>Chapter recall prompts</span><input type="checkbox" role="switch" className="ui-switch" checked={recallEnabled} onChange={e=>{setRecallEnabled(e.target.checked);try{localStorage.setItem("mypro.reader-recall",e.target.checked?"on":"off");}catch{}}}/></label></details><button onClick={()=>setShowAiHistory(v=>!v)} aria-expanded={showAiHistory}>History ({aiHistory.length})</button></div>
            <div className="reader-ai-body" ref={askBodyRef}>
            {showAiHistory&&<div className="reader-ai-history">{aiHistory.length?aiHistory.map(entry=><button key={entry.id} onClick={()=>{stopAsk();setAsk({...entry,loading:false});setShowAiHistory(false);}}><strong>{ASK_LABEL[entry.action]} · Page {entry.page}</strong><small>{entry.source} · {entry.answer.slice(0,90)}</small></button>):<p>No saved answers yet.</p>}</div>}
            {ask.loading||ask.answer||ask.error?<details className="reader-passage-details"><summary>Selected passage</summary><blockquote className="reader-ask-passage">“{ask.passage}”</blockquote></details>:<blockquote className="reader-ask-passage">“{ask.passage}”</blockquote>}
            {(ask.loading || ask.answer || ask.error) && (
              <div ref={askResultRef} className="reader-ask-result" aria-live="polite">
                {ask.source&&<span className="reader-ask-kicker">{ask.source} · {ASK_LABEL[ask.action??"explain"]}</span>}
                {ask.loading&&<div className="reader-ask-thinking"><span className="thinking-dots" aria-hidden="true"><i/><i/><i/></span>{ask.phase??"Thinking…"}<button onClick={stopAsk}>Stop</button></div>}
                {ask.answer&&<div className="reader-ask-answer"><Markdown text={ask.answer}/></div>}
                {ask.error&&<div role="alert" className="reader-ask-error"><p>{ask.error}</p><div className="reader-ask-footer"><button onClick={()=>void runAsk(ask.action??"explain")}>Retry</button>{onOpenAiSettings&&/download|model/i.test(ask.error)&&<button onClick={onOpenAiSettings}>Download model</button>}</div></div>}
                {ask.historyWarning&&<p role="status">{ask.historyWarning}</p>}
                {ask.answer&&!ask.loading&&!ask.error&&<div className="reader-ask-footer">
                  <button type="button" onClick={copyAskAnswer}><Copy size={13}/> Copy</button>
                  <button type="button" onClick={saveAskAsNote} disabled={ask.saved}>{ask.saved?<Check size={13}/>:<StickyNote size={13}/>} {ask.saved?"Saved":"Save as note"}</button>
                  <button onClick={()=>void runAsk(ask.action??"explain")}>Retry</button>
                </div>}
              </div>
            )}
            </div>
            <div className="reader-ask-actions" role="group" aria-label="Quick questions">
              {ASK_ACTIONS.map(({ id, label }) => (
                <button
                  key={id}
                  type="button"
                  className={ask.action === id ? "active" : ""}
                  onClick={() => runAsk(id)}
                  disabled={ask.loading}
                >
                  {label}
                </button>
              ))}
            </div>

            <form
              className="reader-ask-input"
              onSubmit={(e) => {
                e.preventDefault();
                void runAsk("ask");
              }}
            >
              <input
                value={ask.question}
                maxLength={1000}
                placeholder={ask.answer?"Ask a follow-up…":"Ask your own question…"}
                aria-label="Your question about this passage"
                onChange={(e) => setAsk({ ...ask, question: e.target.value })}
              />
              <button
                type="submit"
                aria-label="Ask"
                disabled={ask.loading || !ask.question.trim()}
              >
                <Send size={14} />
              </button>
            </form>

          </motion.section>
        </>
      )}

      {/* ================= KEYBOARD SHORTCUTS ================= */}
      {shortcutsOpen && (
        <>
          <div className="reader-shortcuts-backdrop" onClick={() => setShortcutsOpen(false)} />
          <div
            className="reader-shortcuts glass-card"
            role="dialog"
            aria-modal="true"
            aria-label="Keyboard shortcuts"
          >
            <div className="reader-shortcuts-head">
              <div>
                <span className="section-kicker">READER</span>
                <h4>Keyboard shortcuts</h4>
              </div>
              <button
                type="button"
                className="icon-button"
                onClick={() => setShortcutsOpen(false)}
                aria-label="Close"
              >
                <X size={15} />
              </button>
            </div>
            <ul className="reader-shortcuts-list">
              {SHORTCUTS.map(({ keys, label }) => (
                <li key={`${keys.join("+")}-${label}`}>
                  <span>{label}</span>
                  <span className="reader-shortcut-keys">
                    {keys.map((k) => (
                      <kbd key={k}>{k}</kbd>
                    ))}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </>
      )}

      {toastMessage && (
        <div className="reader-toast" role="status">
          <Check size={14} />
          <span>{toastMessage}</span>
        </div>
      )}
    </div>
  );
}
