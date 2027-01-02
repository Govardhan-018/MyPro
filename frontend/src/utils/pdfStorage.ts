/**
 * MyPro IndexedDB & Supabase Storage Utility
 * Manages privacy-conscious local storage in browser IndexedDB
 * and handles encrypted cross-device cloud sync with Supabase.
 */

import {offlineOwner,offlineGeneration} from "../lib/offlineStore";

const DB_NAME = "mypro_storage_vault";
// v2 adds the extracted-text store (Phase 10.1) alongside the PDF blobs.
// v3 adds the offline-download records (what was saved for offline reading).
const DB_VERSION = 4;
const STORE_NAME = "pdf_documents";
const TEXT_STORE_NAME = "pdf_text";
const OCR_PAGE_STORE = "pdf_ocr_pages";
const OFFLINE_STORE_NAME = "offline_books";

export interface StoredPdfRecord {
  id: string; // book title or unique identifier
  owner?:string; // new imports identify the account; legacy rows stay intact
  fileName: string;
  blob?: Blob;
  sizeBytes: number;
  uploadedAt: string;
  storageType: "device" | "sync";
}

/** Open or initialize the MyPro IndexedDB vault */
function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof window === "undefined" || !window.indexedDB) {
      reject(new Error("IndexedDB is not supported in this browser"));
      return;
    }
    const request = window.indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(TEXT_STORE_NAME)) {
        db.createObjectStore(TEXT_STORE_NAME, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(OCR_PAGE_STORE)) {
        const pages=db.createObjectStore(OCR_PAGE_STORE,{keyPath:["bookKey","page"]});
        pages.createIndex("bookKey","bookKey");
      }
      if (!db.objectStoreNames.contains(OFFLINE_STORE_NAME)) {
        db.createObjectStore(OFFLINE_STORE_NAME, { keyPath: "id" });
      }
    };
    // Another tab still holds the old version open: let it close, don't hang.
    request.onblocked = () => reject(new Error("Storage is busy in another tab — close it and retry."));

    request.onsuccess = () => {
      const db = request.result;
      // A newer version opened elsewhere (a fresh deploy in another tab):
      // step aside so its upgrade is not blocked by this old connection.
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  });
}

/**
 * Stores a PDF file locally in IndexedDB without uploading to Supabase.
 * Enables full offline reading.
 */
export async function storePdfLocally(
  bookId: string,
  file: File | Blob,
  fileName: string,
): Promise<StoredPdfRecord> {
  const owner=offlineOwner(),generation=offlineGeneration();
  const db = await openDb();
  if(offlineOwner()!==owner||offlineGeneration()!==generation){db.close();throw new Error("Account changed");}
  const record: StoredPdfRecord = {
    id: bookId,
    ...(owner?{owner}:{}),
    fileName,
    blob: file,
    sizeBytes: file.size,
    uploadedAt: new Date().toISOString(),
    storageType: "device",
  };

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    const request = store.put(record);

    tx.oncomplete = () => { db.close(); resolve(record); };
    tx.onerror = () => { db.close(); reject(tx.error ?? request.error); };
    tx.onabort = () => { db.close(); reject(tx.error ?? new Error("PDF storage transaction aborted")); };
  });
}

/** Old UUID-keyed blobs are associated by the current account's library ID.
 * Unowned title keys cannot safely be assigned to another signed-in account.
 * Keep them on disk without auto-migrating or deleting. */
export function canReadPdf(record:StoredPdfRecord,owner:string|null):boolean{
  if(record.owner)return record.owner===owner;
  return !owner||/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(record.id);
}
/**
 * Retrieves a locally stored PDF from IndexedDB.
 */
export async function getPdfLocally(bookId: string): Promise<StoredPdfRecord | null> {
  try {
    const owner=offlineOwner(),generation=offlineGeneration();
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const request = store.get(bookId);

      tx.oncomplete = () => { db.close(); const record=request.result as StoredPdfRecord|undefined; resolve(record&&owner===offlineOwner()&&generation===offlineGeneration()&&canReadPdf(record,owner)?record:null); };
      tx.onerror = tx.onabort = () => { db.close(); reject(tx.error ?? request.error); };
    });
  } catch {
    return null;
  }
}

/**
 * Deletes a PDF record from IndexedDB.
 */
export async function deletePdfLocally(bookId: string): Promise<boolean> {
  const owner=offlineOwner(),generation=offlineGeneration();
  const db=await openDb();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(STORE_NAME,"readwrite"),store=tx.objectStore(STORE_NAME);
    let deleted=false;const read=store.get(bookId);
    read.onsuccess=()=>{
      const row=read.result as StoredPdfRecord|undefined;
      if(offlineOwner()!==owner||offlineGeneration()!==generation){tx.abort();return;}
      if(row&&canReadPdf(row,owner)){store.delete(bookId);deleted=true;}
    };
    tx.oncomplete=()=>{db.close();resolve(deleted);};
    tx.onabort=tx.onerror=()=>{db.close();reject(tx.error??read.error??new Error("Could not remove local PDF"));};
  });
}

/**
 * Calculates current total storage usage in IndexedDB.
 */
export async function getLocalDbUsage(): Promise<{ totalBytes: number; count: number }> {
  try {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const request = store.getAll();

      request.onsuccess = () => {
        const records: StoredPdfRecord[] = request.result || [];
        const totalBytes = records.reduce((acc, r) => acc + (r.sizeBytes || 0), 0);
        resolve({ totalBytes, count: records.length });
      };
      request.onerror = () => reject(request.error);
    });
  } catch {
    return { totalBytes: 0, count: 0 };
  }
}

/**
 * Helper to format byte counts into clean human-readable text.
 */
export function formatBytes(bytes: number): string {
  if (bytes === 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}

/** Thrown while cloud storage for PDF files does not exist on the server. */
export class CloudSyncUnavailableError extends Error {
  constructor() {
    super(
      "Cloud storage for PDF files isn’t available yet, so this book stays on this device. " +
        "Your reading progress and highlights still sync.",
    );
    this.name = "CloudSyncUnavailableError";
  }
}

/**
 * Upload a PDF to cloud storage.
 *
 * There is no PDF-file storage endpoint on the server yet (only the extracted
 * text is cached). This used to *simulate* an upload — a progress bar and a
 * made-up URL — after which "Move to cloud" deleted the only real copy on the
 * device. It now refuses honestly, so callers keep the local file.
 */
export async function performSupabaseUpload(
  _fileName: string,
  _totalBytes: number,
  _onProgress: (percent: number, uploadedBytes: number) => void,
): Promise<{ success: boolean; url: string }> {
  throw new CloudSyncUnavailableError();
}

// ---------------------------------------------------------------------------
// Extracted text (Phase 10.1) — the reader's cache
// ---------------------------------------------------------------------------

/**
 * The blob vault is keyed by whatever identifier the importer had to hand:
 * `BookOptionsModal` has always used the book's title, while newer code uses
 * the library item id. Try each in turn so books imported before the id was
 * available keep opening.
 */
export async function getPdfBlobByAnyKey(keys: (string | undefined)[]): Promise<Blob | null> {
  for (const key of keys) {
    if (!key) continue;
    const record = await getPdfLocally(key);
    if (record?.blob) return record.blob;
  }
  return null;
}

/** The extracted-text JSON for a book, as cached on this device. */
export async function loadExtractedText<T>(key: string): Promise<T | null> {
  try {
    const db = await openDb();
    return await new Promise<T | null>((resolve, reject) => {
      const tx = db.transaction([TEXT_STORE_NAME,OCR_PAGE_STORE], "readonly");
      const request = tx.objectStore(TEXT_STORE_NAME).get(key);
      const pages=tx.objectStore(OCR_PAGE_STORE).index("bookKey").getAll(key);
      tx.oncomplete = () => {
        const row = request.result as { doc?: T } | undefined;
        const doc=row?.doc as (T & {pages?:Record<string,unknown>;extractedAt?:string})|undefined;
        if(doc?.pages && doc.extractedAt) for(const entry of pages.result) if(entry.extractedAt===doc.extractedAt) doc.pages[String(entry.page)]=entry.value;
        resolve(doc ?? null);
      };
      request.onerror = () => reject(request.error);
    });
  } catch {
    return null;
  }
}

/** Cache extracted text so re-opening a book is instant and offline-safe. */
export async function saveExtractedText(key: string, doc: unknown): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([TEXT_STORE_NAME,OCR_PAGE_STORE], "readwrite");
      tx.objectStore(TEXT_STORE_NAME).put({ id:key,doc,savedAt:new Date().toISOString() });
      const req=tx.objectStore(OCR_PAGE_STORE).index("bookKey").openKeyCursor(key);
      req.onsuccess=()=>{const c=req.result;if(c){tx.objectStore(OCR_PAGE_STORE).delete(c.primaryKey);c.continue();}};
      tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);
    });
  } catch {
    // A full or unavailable vault must never break reading.
  }
}

/** Store a page and its resume manifest atomically, without rewriting previous pages. */
export async function saveOcrPage(key:string, doc:import('@mypro/shared').PdfTextDoc, page:import('@mypro/shared').PdfPage):Promise<void>{
  const db=await openDb();
  await new Promise<void>((resolve,reject)=>{
    const tx=db.transaction([TEXT_STORE_NAME,OCR_PAGE_STORE],'readwrite');
    const manifest=tx.objectStore(TEXT_STORE_NAME), pages=tx.objectStore(OCR_PAGE_STORE);
    const old=manifest.get(key);
    old.onsuccess=()=>{
      const previous=old.result?.doc;
      // A previously consolidated partial cache can be resumed too. Never
      // lose native pages in a mixed PDF while saving a recognized page.
      const base:typeof doc.pages={};
      if(previous?.extractedAt===doc.extractedAt) for(const [n,p] of Object.entries(previous.pages??{}) as [string,typeof page][]) if(doc.pages[n]) base[n]=p;
      manifest.put({id:key,doc:{...doc,pages:base},savedAt:new Date().toISOString()});
      pages.put({bookKey:key,page:page.page,extractedAt:doc.extractedAt,value:page});
    };
    tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);
  });
}

/** Forget a book's extracted text (re-import, or freeing space). */
export async function deleteExtractedText(key: string): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction([TEXT_STORE_NAME,OCR_PAGE_STORE], "readwrite");
      tx.objectStore(TEXT_STORE_NAME).delete(key);
      const req=tx.objectStore(OCR_PAGE_STORE).index("bookKey").openKeyCursor(key);
      req.onsuccess=()=>{const c=req.result;if(c){tx.objectStore(OCR_PAGE_STORE).delete(c.primaryKey);c.continue();}};
      tx.oncomplete=()=>resolve();tx.onerror=()=>resolve();tx.onabort=()=>resolve();
    });
  } catch {
    // Graceful fallback
  }
}

/* ------------------------------------------------------------------ */
/* Offline downloads — which books were saved for offline reading.      */
/* The book text itself lives in the pdf_text store (same key the       */
/* reader opens), so a download is exactly what the reader reads.       */
/* ------------------------------------------------------------------ */

export interface OfflineBookRecord {
  /** Library item id (or title for an unsaved book). */
  id: string;
  /** The pdf_text key holding the book's structured text. */
  textKey: string;
  title: string;
  creator?: string;
  cover?: string;
  pageCount: number;
  chapters: number;
  /** The text's own version (its extraction time) — re-downloads compare it. */
  version: string;
  sizeBytes: number;
  savedAt: string;
}

async function offlineTx<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest,
): Promise<T> {
  const db = await openDb();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(OFFLINE_STORE_NAME, mode);
    const request = run(tx.objectStore(OFFLINE_STORE_NAME));
    request.onsuccess = () => resolve(request.result as T);
    request.onerror = () => reject(request.error);
  });
}

export async function listOfflineBooks(): Promise<OfflineBookRecord[]> {
  try {
    return (await offlineTx<OfflineBookRecord[]>("readonly", (s) => s.getAll())) ?? [];
  } catch {
    return [];
  }
}

export async function saveOfflineBook(record: OfflineBookRecord): Promise<void> {
  await offlineTx("readwrite", (s) => s.put(record));
}

export async function deleteOfflineBook(id: string): Promise<void> {
  try {
    await offlineTx("readwrite", (s) => s.delete(id));
  } catch {
    /* already gone */
  }
}
