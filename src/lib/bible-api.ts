const bookMap: Record<string, number> = {
  "genesis": 1, "exodus": 2, "leviticus": 3, "numbers": 4, "deuteronomy": 5, "joshua": 6, "judges": 7, "ruth": 8,
  "1 samuel": 9, "2 samuel": 10, "1 kings": 11, "2 kings": 12, "1 chronicles": 13, "2 chronicles": 14,
  "ezra": 15, "nehemiah": 16, "esther": 17, "job": 18, "psalm": 19, "psalms": 19, "proverbs": 20,
  "ecclesiastes": 21, "song of solomon": 22, "isaiah": 23, "jeremiah": 24, "lamentations": 25, "ezekiel": 26,
  "daniel": 27, "hosea": 28, "joel": 29, "amos": 30, "obadiah": 31, "jonah": 32, "micah": 33, "nahum": 34,
  "habakkuk": 35, "zephaniah": 36, "haggai": 37, "zechariah": 38, "malachi": 39, "matthew": 40, "mark": 41,
  "luke": 42, "john": 43, "acts": 44, "romans": 45, "1 corinthians": 46, "2 corinthians": 47, "galatians": 48,
  "ephesians": 49, "philippians": 50, "colossians": 51, "1 thessalonians": 52, "2 thessalonians": 53,
  "1 timothy": 54, "2 timothy": 55, "titus": 56, "philemon": 57, "hebrews": 58, "james": 59, "1 peter": 60,
  "2 peter": 61, "1 john": 62, "2 john": 63, "3 john": 64, "jude": 65, "revelation": 66,
  // Apocrypha books (available on Bolls KJV)
  "1 esdras": 67, "tobit": 68, "judith": 69, "wisdom": 70, "wisdom of solomon": 70,
  "sirach": 71, "ecclesiasticus": 71, "baruch": 73, "1 maccabees": 74, "2 maccabees": 75,
  "prayer of manasseh": 76, "prayer of manasses": 76, "2 esdras": 77
};

const singleChapterBooks = [
  'obadiah', 'philemon', '2 john', '3 john', 'jude',
  'prayer of manasseh', 'prayer of manasses', 'susanna', 'bel and the dragon'
];

const PASSAGE_CACHE_KEY = 'bcp-passage-cache-v1';
const PASSAGE_CACHE_MAX_ENTRIES = 120;
const PASSAGE_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const ESV_PROXY_UNAVAILABLE_COOLDOWN_MS = 5 * 60 * 1000; // 5 minutes
const BOLLS_MIN_SPACING_MS = 350;
const RETRYABLE_STATUSES = new Set([429, 502, 503, 504]);

interface CacheEntry {
  text: string;
  ts: number;
}

const memoryPassageCache = new Map<string, CacheEntry>();
const memoryBollsChapterCache = new Map<string, any[]>();
const inFlightPassages = new Map<string, Promise<string>>();
const inFlightBollsChapters = new Map<string, Promise<any[]>>();

let esvProxyUnavailableUntil = 0;
let bollsQueueTail: Promise<void> = Promise.resolve();
let bollsNextAllowedAt = 0;
let storageCacheLoaded = false;

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function parseRetryAfterMs(headerValue: string | null): number | null {
  if (!headerValue) return null;
  const seconds = Number(headerValue);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1000, 10000);
  }
  const dateMs = Date.parse(headerValue);
  if (Number.isFinite(dateMs)) {
    const delta = dateMs - Date.now();
    if (delta > 0) return Math.min(delta, 10000);
  }
  return null;
}

function loadStorageCache(): void {
  if (storageCacheLoaded || typeof window === 'undefined' || !window.localStorage) return;
  storageCacheLoaded = true;
  try {
    const raw = window.localStorage.getItem(PASSAGE_CACHE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, CacheEntry>;
    const now = Date.now();
    for (const [k, entry] of Object.entries(parsed)) {
      if (entry && typeof entry.text === 'string' && typeof entry.ts === 'number' && now - entry.ts < PASSAGE_CACHE_TTL_MS) {
        memoryPassageCache.set(k, entry);
      }
    }
  } catch {
    // Ignore corrupt cache
  }
}

function saveStorageCache(): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    const obj: Record<string, CacheEntry> = {};
    for (const [k, v] of memoryPassageCache.entries()) {
      obj[k] = v;
    }
    window.localStorage.setItem(PASSAGE_CACHE_KEY, JSON.stringify(obj));
  } catch {
    // Prune oldest half on quota error and retry once
    try {
      const keys = Array.from(memoryPassageCache.keys());
      const dropCount = Math.ceil(keys.length / 2);
      for (let i = 0; i < dropCount; i++) {
        memoryPassageCache.delete(keys[i]);
      }
      const obj: Record<string, CacheEntry> = {};
      for (const [k, v] of memoryPassageCache.entries()) {
        obj[k] = v;
      }
      window.localStorage.setItem(PASSAGE_CACHE_KEY, JSON.stringify(obj));
    } catch {
      // Give up silently if storage is disabled/full
    }
  }
}

function getCachedPassage(key: string): string | null {
  loadStorageCache();
  const entry = memoryPassageCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.ts >= PASSAGE_CACHE_TTL_MS) {
    memoryPassageCache.delete(key);
    return null;
  }
  // Refresh LRU order
  memoryPassageCache.delete(key);
  memoryPassageCache.set(key, entry);
  return entry.text;
}

function setCachedPassage(key: string, text: string): void {
  if (!text) return;
  loadStorageCache();
  memoryPassageCache.delete(key);
  memoryPassageCache.set(key, { text, ts: Date.now() });
  while (memoryPassageCache.size > PASSAGE_CACHE_MAX_ENTRIES) {
    const oldestKey = memoryPassageCache.keys().next().value;
    if (oldestKey === undefined) break;
    memoryPassageCache.delete(oldestKey);
  }
  saveStorageCache();
}

function scheduleBollsTask<T>(task: () => Promise<T>): Promise<T> {
  const run = bollsQueueTail.then(async () => {
    const waitMs = bollsNextAllowedAt - Date.now();
    if (waitMs > 0) {
      await sleep(waitMs);
    }
    bollsNextAllowedAt = Date.now() + BOLLS_MIN_SPACING_MS;
    return task();
  });
  bollsQueueTail = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

async function fetchWithRetry(
  url: string,
  options: { maxRetries?: number; onRateLimit?: (delayMs: number) => void } = {}
): Promise<Response> {
  const maxRetries = options.maxRetries ?? 3;
  let lastResponse: Response | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const res = await fetch(url);
    if (res.ok || !RETRYABLE_STATUSES.has(res.status) || attempt === maxRetries) {
      return res;
    }
    lastResponse = res;
    const retryAfterMs = parseRetryAfterMs(res.headers.get('retry-after'));
    const baseDelay = retryAfterMs ?? (1000 * Math.pow(2, attempt));
    const jitter = Math.floor(Math.random() * 350);
    const delayMs = Math.min(baseDelay + jitter, 9000);
    if (res.status === 429 && options.onRateLimit) {
      options.onRateLimit(delayMs);
    }
    await sleep(delayMs);
  }

  return lastResponse as Response;
}

export function normalizeSingleChapterReference(query: string): string {
  const trimmed = query.trim();
  // Bare single-chapter book name (e.g. "2 John", "Jude", "Philemon")
  if (singleChapterBooks.includes(trimmed.toLowerCase())) {
    return `${trimmed} 1`;
  }
  const match = trimmed.match(/^(\d?\s*[a-zA-Z\s]+?)\s+(\d+)(?:-(\d+))?$/);
  if (match) {
    const bookName = match[1].trim().toLowerCase();
    if (singleChapterBooks.includes(bookName)) {
      const start = match[2];
      const end = match[3];
      return end ? `${match[1].trim()} 1:${start}-${end}` : `${match[1].trim()} 1:${start}`;
    }
  }
  return trimmed;
}

function getEsvQueryString(query: string): string {
  const clean = query.replace(/-end$/i, '').trim();
  // Keep bare single-chapter books without appending " 1" so Crossway returns the full book
  if (singleChapterBooks.includes(clean.toLowerCase())) {
    return clean;
  }
  return normalizeSingleChapterReference(clean);
}

// Helper to fetch text from official Crossway ESV API server proxy
async function fetchFromEsvApi(query: string): Promise<string> {
  if (typeof window !== 'undefined' && Date.now() < esvProxyUnavailableUntil) {
    throw new Error('ESV proxy temporarily unavailable');
  }

  const clean = getEsvQueryString(query);
  const url = typeof window !== 'undefined'
    ? `/api/esv-text?passage=${encodeURIComponent(clean)}`
    : `http://localhost:3000/api/esv-text?passage=${encodeURIComponent(clean)}`;

  const res = await fetchWithRetry(url, { maxRetries: 2 });
  const contentType = res.headers.get('content-type') || '';

  // Static deployments without backend proxy often return 404 or SPA HTML
  if (res.status === 404 || (res.ok && !contentType.includes('application/json'))) {
    if (typeof window !== 'undefined') {
      esvProxyUnavailableUntil = Date.now() + ESV_PROXY_UNAVAILABLE_COOLDOWN_MS;
    }
    throw new Error(`ESV proxy returned ${res.status}`);
  }

  if (!res.ok) {
    throw new Error(`ESV API returned ${res.status}`);
  }
  const data = await res.json() as any;
  if (!data.text) {
    throw new Error("No text returned from ESV API");
  }
  return data.text;
}

// Helper to fetch a single query from bible-api.com
async function fetchFromBibleApi(query: string, trans: string) {
  let apiQuery = normalizeSingleChapterReference(query.replace(/-end$/i, ''));
  let startVerse: number | null = null;

  // If the query specifies a starting verse but no ending verse (e.g., "Ezekiel 3:15" or "1 John 4:7"),
  // fetch the whole chapter and filter to the end.
  const singleVerseMatch = query.match(/^(\d?\s*[a-zA-Z\s]+?)\s+(\d+):(\d+)(?:-end)?$/i);
  if (singleVerseMatch) {
    apiQuery = `${singleVerseMatch[1]} ${singleVerseMatch[2]}`;
    startVerse = parseInt(singleVerseMatch[3]);
  }

  const response = await fetchWithRetry(
    `https://bible-api.com/${encodeURIComponent(apiQuery)}?translation=${trans}`,
    { maxRetries: 2 }
  );
  if (!response.ok) {
    const err = await response.json().catch(() => ({})) as any;
    throw new Error(err.error || `Bible API responded with ${response.status}`);
  }

  let data;
  try {
    data = await response.json() as any;
  } catch {
    throw new Error("Invalid JSON from Bible API");
  }

  if (data.verses) {
    let verses = data.verses;
    if (startVerse !== null) {
      verses = verses.filter((v: any) => v.verse >= startVerse);
    }
    return verses.map((v: any) => `<sup>${v.verse}</sup> ${v.text.replace(/\n+/g, " ").trim()}`).join(" ");
  }

  return data.text.replace(/\n+/g, " ").trim();
}

async function fetchBollsChapter(transUpper: string, bookId: number, chapter: number): Promise<any[]> {
  const chapterKey = `${transUpper}:${bookId}:${chapter}`;
  const cached = memoryBollsChapterCache.get(chapterKey);
  if (cached) return cached;

  const existing = inFlightBollsChapters.get(chapterKey);
  if (existing) return existing;

  const promise = scheduleBollsTask(async () => {
    const url = `https://bolls.life/get-text/${transUpper}/${bookId}/${chapter}/`;
    const res = await fetchWithRetry(url, {
      maxRetries: 3,
      onRateLimit: (delayMs) => {
        // Pause the shared queue so other queued readings don't slam into 429 immediately
        bollsNextAllowedAt = Math.max(bollsNextAllowedAt, Date.now() + delayMs);
      }
    });
    if (!res.ok) {
      if (res.status === 429) {
        throw new Error('Scripture service is temporarily rate-limited (429). Please wait a moment and try again.');
      }
      throw new Error(`Bolls API responded with ${res.status}`);
    }
    let data: any;
    try {
      data = await res.json();
    } catch {
      throw new Error("Invalid JSON from Bolls API");
    }
    if (!Array.isArray(data)) {
      throw new Error("Unexpected response from Bolls API");
    }
    memoryBollsChapterCache.set(chapterKey, data);
    return data;
  }).finally(() => {
    inFlightBollsChapters.delete(chapterKey);
  });

  inFlightBollsChapters.set(chapterKey, promise);
  return promise;
}

// Helper to fetch a single query from bolls.life (queued, cached, deduplicated, retried)
async function fetchFromBollsApi(query: string, trans: string) {
  const cleanQuery = normalizeSingleChapterReference(query.replace(/-end$/i, ''));
  const transUpper = trans.toUpperCase();

  // Check chapter span: Book 1:20-2:4
  const spanMatch = cleanQuery.match(/^(\d?\s*[a-zA-Z\s]+?)\s+(\d+):(\d+)-(\d+):(\d+)$/);
  if (spanMatch) {
    const bookName = spanMatch[1].trim().toLowerCase();
    const bookId = bookMap[bookName];
    if (!bookId) throw new Error(`Unknown book: ${bookName}`);

    const startChap = parseInt(spanMatch[2]);
    const startVerse = parseInt(spanMatch[3]);
    const endChap = parseInt(spanMatch[4]);
    const endVerse = parseInt(spanMatch[5]);

    const allText = [];
    for (let c = startChap; c <= endChap; c++) {
      const data = await fetchBollsChapter(transUpper, bookId, c);
      let filtered = data;
      if (c === startChap) {
        filtered = filtered.filter((v: any) => v.verse >= startVerse);
      }
      if (c === endChap) {
        filtered = filtered.filter((v: any) => v.verse <= endVerse);
      }
      allText.push(filtered.map((v: any) => `<sup>${v.verse}</sup> ${v.text.replace(/<[^>]+>/g, '').trim()}`).join(" "));
    }
    return allText.join(" ");
  }

  // Normal single chapter match
  const match = cleanQuery.match(/^(\d?\s*[a-zA-Z\s]+?)\s+(\d+)(?::(\d+)(?:-(\d+))?)?$/);
  if (!match) throw new Error(`Could not parse passage for Bolls API: ${cleanQuery}`);

  const bookName = match[1].trim().toLowerCase();
  const bookId = bookMap[bookName];
  if (!bookId) throw new Error(`Unknown book: ${bookName}`);

  const chapter = parseInt(match[2]);
  const startVerse = match[3] ? parseInt(match[3]) : null;
  const endVerse = match[4] ? parseInt(match[4]) : null;

  const data = await fetchBollsChapter(transUpper, bookId, chapter);

  let filtered = data;
  if (startVerse !== null) {
    filtered = data.filter((v: any) => v.verse >= startVerse && (endVerse !== null ? v.verse <= endVerse : true));
  }

  return filtered.map((v: any) => `<sup>${v.verse}</sup> ${v.text.replace(/<[^>]+>/g, '').trim()}`).join(" ");
}

async function fetchSingleSubPassage(rawSub: string): Promise<string> {
  const sub = normalizeSingleChapterReference(rawSub);
  const bookNameMatch = sub.match(/^(\d?\s*[a-zA-Z\s]+?)\s+\d+/);
  const bookName = bookNameMatch ? bookNameMatch[1].trim().toLowerCase() : "";
  const bookId = bookMap[bookName];
  const isApocrypha = Boolean(bookId && bookId >= 67);
  const cacheKey = `${isApocrypha ? 'kjv' : 'esv'}:${sub.toLowerCase().replace(/\s+/g, ' ').trim()}`;

  const cached = getCachedPassage(cacheKey);
  if (cached) return cached;

  const inFlight = inFlightPassages.get(cacheKey);
  if (inFlight) return inFlight;

  const promise = (async () => {
    let text = "";
    if (!isApocrypha) {
      // All non-apocrypha lessons and psalms are strictly ESV
      try {
        // Tier 1: Official Crossway ESV API server proxy (clean HTML, verse numbers, headings)
        text = await fetchFromEsvApi(rawSub);
      } catch (esvErr: any) {
        console.warn("Crossway ESV API fetch failed, falling back to Bolls ESV mirror:", esvErr);
        // Tier 2: Bolls ESV mirror (queued, cached, retried with backoff)
        text = await fetchFromBollsApi(sub, 'esv');
      }
    } else {
      // Apocrypha books are not in the ESV Protestant canon; use KJV Apocrypha text
      try {
        text = await fetchFromBollsApi(sub, 'kjv');
      } catch {
        text = await fetchFromBibleApi(sub, 'kjv');
      }
    }
    setCachedPassage(cacheKey, text);
    return text;
  })().finally(() => {
    inFlightPassages.delete(cacheKey);
  });

  inFlightPassages.set(cacheKey, promise);
  return promise;
}

export async function fetchPassages(passage: string, translation: string = "ESV"): Promise<{ reference: string, text: string }[]> {
  if (!passage || typeof passage !== "string") {
    throw new Error("Missing passage.");
  }

  // Pre-normalize passage
  let cleanPassage = passage.trim();

  // If cross-chapter end like "Isaiah 52:13-53-end", expand to "Isaiah 52:13-end & Isaiah 53"
  const crossChapterEnd = cleanPassage.match(/^(\d?\s*[a-zA-Z\s]+?)\s+(\d+):(\d+)-(\d+)-end$/i);
  if (crossChapterEnd) {
    cleanPassage = `${crossChapterEnd[1]} ${crossChapterEnd[2]}:${crossChapterEnd[3]}-end & ${crossChapterEnd[1]} ${crossChapterEnd[4]}`;
  }

  // Process '&' split
  const subPassagesRaw = cleanPassage.split(/\s*&\s*/);
  const subPassages: string[] = [];
  let currentBook = "";
  for (const sub of subPassagesRaw) {
    const matchBook = sub.match(/^(\d?\s*[a-zA-Z\s]+?)\s+\d+/);
    if (matchBook) {
      currentBook = matchBook[1].trim();
      subPassages.push(sub.trim());
    } else {
      // Prepend current book
      subPassages.push(currentBook ? `${currentBook} ${sub.trim()}` : sub.trim());
    }
  }

  // Process Psalm ranges like "Psalm 1-5" into individual psalms
  const finalSubPassages: string[] = [];
  for (const sub of subPassages) {
    const match = sub.match(/^(.+?)\s+(\d+)-(\d+)$/);
    if (match && !sub.includes(':')) {
      const book = match[1].trim();
      const start = parseInt(match[2]);
      const end = parseInt(match[3]);
      if (book.toLowerCase().startsWith('psalm') && end > start && end - start <= 150) {
        for (let i = start; i <= end; i++) {
          finalSubPassages.push(`${book} ${i}`);
        }
      } else {
        finalSubPassages.push(sub);
      }
    } else {
      finalSubPassages.push(sub);
    }
  }

  // Fetch sub-passages sequentially (with cache + deduplication + queued Bolls fallback)
  const passages: { reference: string, text: string }[] = [];
  for (const rawSub of finalSubPassages) {
    const text = await fetchSingleSubPassage(rawSub);
    passages.push({ reference: rawSub, text });
  }

  return passages;
}
