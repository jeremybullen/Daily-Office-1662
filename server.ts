import express from "express";
import path from "path";
import fs from "fs";
import { Readable } from "stream";
import { createServer as createViteServer } from "vite";
import fetch from "node-fetch"; // we'll just use global fetch in Node 20+
import dotenv from "dotenv";
import { isApocryphaPassage } from "./src/utils/apocryphaAudioResolver";

dotenv.config();

const bookMap: Record<string, number> = {
  "genesis": 1, "exodus": 2, "leviticus": 3, "numbers": 4, "deuteronomy": 5, "joshua": 6, "judges": 7, "ruth": 8, "1 samuel": 9, "2 samuel": 10, "1 kings": 11, "2 kings": 12, "1 chronicles": 13, "2 chronicles": 14, "ezra": 15, "nehemiah": 16, "esther": 17, "job": 18, "psalm": 19, "psalms": 19, "proverbs": 20, "ecclesiastes": 21, "song of solomon": 22, "isaiah": 23, "jeremiah": 24, "lamentations": 25, "ezekiel": 26, "daniel": 27, "hosea": 28, "joel": 29, "amos": 30, "obadiah": 31, "jonah": 32, "micah": 33, "nahum": 34, "habakkuk": 35, "zephaniah": 36, "haggai": 37, "zechariah": 38, "malachi": 39, "matthew": 40, "mark": 41, "luke": 42, "john": 43, "acts": 44, "romans": 45, "1 corinthians": 46, "2 corinthians": 47, "galatians": 48, "ephesians": 49, "philippians": 50, "colossians": 51, "1 thessalonians": 52, "2 thessalonians": 53, "1 timothy": 54, "2 timothy": 55, "titus": 56, "philemon": 57, "hebrews": 58, "james": 59, "1 peter": 60, "2 peter": 61, "1 john": 62, "2 john": 63, "3 john": 64, "jude": 65, "revelation": 66
};

// In-memory cache for ESV passage -> direct audio CDN URLs
const esvAudioUrlCache = new Map<string, string>();

// Bounded in-memory caches & in-flight deduplication for Bible text
const TEXT_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const TEXT_CACHE_MAX_ENTRIES = 500;
const RETRYABLE_STATUSES = new Set([429, 502, 503, 504]);
const BOLLS_MIN_SPACING_MS = 300;
const ALLOWED_TRANSLATIONS = new Set(["esv", "kjv", "web"]);

const esvTextCache = new Map<string, { text: string; ts: number }>();
const inFlightEsvText = new Map<string, Promise<string>>();
const bollsChapterCache = new Map<string, { data: any[]; ts: number }>();
const inFlightBollsChapters = new Map<string, Promise<any[]>>();

let bollsQueueTail: Promise<void> = Promise.resolve();
let bollsNextAllowedAt = 0;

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

function setBoundedCache<T>(map: Map<string, { ts: number } & T>, key: string, value: { ts: number } & T) {
  map.delete(key);
  map.set(key, value);
  while (map.size > TEXT_CACHE_MAX_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

function scheduleBollsTask<T>(task: () => Promise<T>): Promise<T> {
  const run = bollsQueueTail.then(async () => {
    const waitMs = bollsNextAllowedAt - Date.now();
    if (waitMs > 0) await sleep(waitMs);
    bollsNextAllowedAt = Date.now() + BOLLS_MIN_SPACING_MS;
    return task();
  });
  bollsQueueTail = run.then(() => undefined, () => undefined);
  return run;
}

async function fetchWithRetry(
  url: string,
  init?: RequestInit,
  options: { maxRetries?: number; onRateLimit?: (delayMs: number) => void } = {}
): Promise<Response> {
  const maxRetries = options.maxRetries ?? 3;
  let lastRes: Response | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const res = await fetch(url, init as any) as unknown as Response;
    if (res.ok || !RETRYABLE_STATUSES.has(res.status) || attempt === maxRetries) {
      return res;
    }
    lastRes = res;
    const retryAfterMs = parseRetryAfterMs(res.headers.get("retry-after"));
    const baseDelay = retryAfterMs ?? (1000 * Math.pow(2, attempt));
    const delayMs = Math.min(baseDelay + Math.floor(Math.random() * 350), 9000);
    if (res.status === 429 && options.onRateLimit) {
      options.onRateLimit(delayMs);
    }
    await sleep(delayMs);
  }

  return lastRes as Response;
}

async function startServer() {
  const app = express();
  const PORT = 3000;

  // Middleware to parse JSON
  app.use(express.json());

  // Helper to fetch ESV HTML text from Crossway API (cached & deduplicated)
  async function fetchEsvTextCached(rawPassage: string): Promise<string> {
    const cleanPassage = rawPassage.replace(/Psalms\b/gi, 'Psalm').trim();
    const cacheKey = cleanPassage.toLowerCase().replace(/\s+/g, ' ');

    const cached = esvTextCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < TEXT_CACHE_TTL_MS) {
      setBoundedCache(esvTextCache, cacheKey, cached);
      return cached.text;
    }

    const existing = inFlightEsvText.get(cacheKey);
    if (existing) return existing;

    const apiKey = process.env.ESV_API_KEY || "3f7fb8c898296bcae9d9988bf04855d467d844e9";
    const esvUrl = `https://api.esv.org/v3/passage/html/?q=${encodeURIComponent(cleanPassage)}&include-headings=false&include-footnotes=false&include-short-copyright=false`;

    const promise = (async () => {
      const upstreamRes = await fetchWithRetry(
        esvUrl,
        { headers: { Authorization: `Token ${apiKey}` } },
        { maxRetries: 2 }
      );
      if (!upstreamRes.ok) {
        const err: any = new Error(`ESV API responded with ${upstreamRes.status}`);
        err.status = upstreamRes.status;
        throw err;
      }
      const data = await upstreamRes.json() as any;
      if (data.passages && data.passages.length > 0) {
        const text = data.passages.join("\n").trim();
        setBoundedCache(esvTextCache, cacheKey, { text, ts: Date.now() });
        return text;
      }
      const notFound: any = new Error("No passage text returned from ESV.");
      notFound.status = 404;
      throw notFound;
    })().finally(() => {
      inFlightEsvText.delete(cacheKey);
    });

    inFlightEsvText.set(cacheKey, promise);
    return promise;
  }

  // Helper to fetch a single query from bible-api.com
  async function fetchFromBibleApi(query: string, trans: string) {
    const response = await fetchWithRetry(
      `https://bible-api.com/${encodeURIComponent(query)}?translation=${trans}`,
      undefined,
      { maxRetries: 2 }
    );
    if (!response.ok) {
      const err = await response.json().catch(() => ({})) as any;
      const error: any = new Error(err.error || `Bible API responded with ${response.status}`);
      error.status = response.status;
      throw error;
    }
    let data; try { data = await response.json() as any; } catch(e) { throw new Error("Invalid JSON from Bible API or Bolls API"); }
    if (data.verses) {
      return data.verses.map((v: any) => `<sup>${v.verse}</sup> ${v.text.replace(/\n+/g, " ").trim()}`).join(" ");
    }
    return data.text.replace(/\n+/g, " ").trim();
  }

  // Helper to fetch a chapter from bolls.life (cached, deduplicated, queued, retried)
  async function fetchBollsChapterCached(transUpper: string, bookId: number, chapter: number): Promise<any[]> {
    const cacheKey = `${transUpper}:${bookId}:${chapter}`;
    const cached = bollsChapterCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < TEXT_CACHE_TTL_MS) {
      setBoundedCache(bollsChapterCache, cacheKey, cached);
      return cached.data;
    }

    const existing = inFlightBollsChapters.get(cacheKey);
    if (existing) return existing;

    const promise = scheduleBollsTask(async () => {
      const res = await fetchWithRetry(
        `https://bolls.life/get-text/${transUpper}/${bookId}/${chapter}/`,
        undefined,
        {
          maxRetries: 3,
          onRateLimit: (delayMs) => {
            bollsNextAllowedAt = Math.max(bollsNextAllowedAt, Date.now() + delayMs);
          }
        }
      );
      if (!res.ok) {
        const error: any = new Error(
          res.status === 429
            ? "Scripture service is temporarily rate-limited (429). Please wait a moment and try again."
            : `Bolls API responded with ${res.status}`
        );
        error.status = res.status;
        throw error;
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
      setBoundedCache(bollsChapterCache, cacheKey, { data, ts: Date.now() });
      return data;
    }).finally(() => {
      inFlightBollsChapters.delete(cacheKey);
    });

    inFlightBollsChapters.set(cacheKey, promise);
    return promise;
  }

  // Helper to fetch a single query from bolls.life
  async function fetchFromBollsApi(query: string, trans: string) {
    const transUpper = trans.toUpperCase();
    // Check chapter span: Book 1:20-2:4
    const spanMatch = query.match(/^(\d?\s*[a-zA-Z\s]+?)\s+(\d+):(\d+)-(\d+):(\d+)$/);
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
        const data = await fetchBollsChapterCached(transUpper, bookId, c);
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
    const match = query.match(/^(\d?\s*[a-zA-Z\s]+?)\s+(\d+)(?::(\d+)(?:-(\d+))?)?$/);
    if (!match) throw new Error(`Could not parse passage for Bolls API: ${query}`);
    
    const bookName = match[1].trim().toLowerCase();
    const bookId = bookMap[bookName];
    if (!bookId) throw new Error(`Unknown book: ${bookName}`);
    
    const chapter = parseInt(match[2]);
    const startVerse = match[3] ? parseInt(match[3]) : null;
    const endVerse = match[4] ? parseInt(match[4]) : (startVerse !== null ? startVerse : null);
    
    const data = await fetchBollsChapterCached(transUpper, bookId, chapter);
    
    let filtered = data;
    if (startVerse !== null && endVerse !== null) {
      filtered = data.filter((v: any) => v.verse >= startVerse && v.verse <= endVerse);
    }
    
    return filtered.map((v: any) => `<sup>${v.verse}</sup> ${v.text.replace(/<[^>]+>/g, '').trim()}`).join(" ");
  }

  // Helper to proxy an audio stream with Range support for mobile scrub/seek
  async function proxyAudioStream(targetUrl: string, req: express.Request, res: express.Response, customHeaders?: Record<string, string>) {
    const fetchHeaders: Record<string, string> = {
      "User-Agent": "1662-Daily-Office-Audio/1.0",
      ...(customHeaders || {})
    };
    if (req.headers.range) {
      fetchHeaders["Range"] = req.headers.range;
    }

    const upstreamRes = await fetch(targetUrl, {
      headers: fetchHeaders
    });

    res.status(upstreamRes.status);

    const contentType = upstreamRes.headers.get("content-type") || "audio/mpeg";
    const contentLength = upstreamRes.headers.get("content-length");
    const contentRange = upstreamRes.headers.get("content-range");
    const acceptRanges = upstreamRes.headers.get("accept-ranges") || "bytes";

    res.setHeader("Content-Type", contentType);
    if (contentLength) res.setHeader("Content-Length", contentLength);
    if (contentRange) res.setHeader("Content-Range", contentRange);
    res.setHeader("Accept-Ranges", acceptRanges);
    res.setHeader("Cache-Control", "public, max-age=604800");

    if (typeof (upstreamRes.body as any)?.pipe === "function") {
      return (upstreamRes.body as any).pipe(res);
    } else if (upstreamRes.body) {
      return Readable.fromWeb(upstreamRes.body as any).pipe(res);
    } else {
      return res.status(500).json({ error: "No audio stream returned." });
    }
  }

  // API Route for ESV Passage Audio Proxy
  app.get("/api/esv-audio", async (req, res) => {
    try {
      const { passage } = req.query;
      const apiKey = process.env.ESV_API_KEY || "3f7fb8c898296bcae9d9988bf04855d467d844e9";

      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Range");
      res.setHeader("Access-Control-Expose-Headers", "Content-Range, Content-Length, Accept-Ranges");

      if (req.method === "OPTIONS") {
        return res.status(204).end();
      }

      if (!passage || typeof passage !== "string") {
        return res.status(400).json({ error: "Missing passage query parameter." });
      }

      // Check if passage contains an Apocryphal book
      if (isApocryphaPassage(passage)) {
        return res.status(404).json({ error: "Apocryphal books do not have audio." });
      }

      if (!apiKey) {
        return res.status(503).json({ error: "ESV_API_KEY is not configured." });
      }

      // Clean passage query for ESV API:
      // Replace 'Psalms' with 'Psalm', fix colon spacing, replace '&' with ';', normalize whitespace
      const cleanPassage = passage
        .replace(/Psalms\b/gi, 'Psalm')
        .replace(/:/g, ':')
        .replace(/\s*&\s*/g, '; ')
        .replace(/\s+/g, ' ')
        .trim();

      // Retrieve the direct CDN audio URL (from cache if available)
      let audioUrl = esvAudioUrlCache.get(cleanPassage);
      if (!audioUrl) {
        const esvLookupUrl = `https://api.esv.org/v3/passage/audio/?q=${encodeURIComponent(cleanPassage)}`;
        try {
          const esvLookupRes = await fetch(esvLookupUrl, {
            headers: { Authorization: `Token ${apiKey}` },
            redirect: 'manual'
          });

          audioUrl = esvLookupRes.headers.get("location") || undefined;
          if (audioUrl) {
            esvAudioUrlCache.set(cleanPassage, audioUrl);
          }
        } catch (lookupErr) {
          console.warn("ESV API lookup failed, falling back to CDN URL:", lookupErr);
        }

        // If ESV API lookup failed or returned non-302, use the direct Crossway CDN endpoint
        if (!audioUrl) {
          audioUrl = `https://audio.esv.org/hw/${encodeURIComponent(cleanPassage)}.mp3`;
          esvAudioUrlCache.set(cleanPassage, audioUrl);
        }
      }

      // Fetch audio from direct CDN URL (or fallback API URL) forwarding client Range headers
      const audioTarget = audioUrl || `https://api.esv.org/v3/passage/audio/?q=${encodeURIComponent(cleanPassage)}`;
      return proxyAudioStream(audioTarget, req, res, !audioUrl ? { Authorization: `Token ${apiKey}` } : undefined);
    } catch (err: any) {
      console.error("ESV Audio Proxy error:", err);
      if (!res.headersSent) {
        res.status(500).json({ error: err.message || "Failed to retrieve ESV audio." });
      }
    }
  });

  // API Route for ESV Bible Text (official Crossway API with developer key)
  app.get("/api/esv-text", async (req, res) => {
    try {
      const { passage } = req.query;
      if (!passage || typeof passage !== "string" || passage.trim().length === 0 || passage.length > 200) {
        return res.status(400).json({ error: "Invalid passage query parameter." });
      }

      const text = await fetchEsvTextCached(passage);
      res.setHeader("Cache-Control", "public, max-age=86400, stale-while-revalidate=604800");
      return res.json({ reference: passage, text });
    } catch (err: any) {
      console.error("ESV Text API error:", err);
      const status = typeof err?.status === "number" ? err.status : 500;
      return res.status(status).json({ error: err.message || "Failed to retrieve ESV text." });
    }
  });

  // API Route for Bible Readings
  app.get("/api/bible", async (req, res) => {
    try {
      const { passage, translation = "ESV" } = req.query;
      
      if (!passage || typeof passage !== "string" || passage.trim().length === 0 || passage.length > 200) {
        return res.status(400).json({ error: "Invalid passage query parameter." });
      }

      const trans = translation.toString().toLowerCase();
      if (!ALLOWED_TRANSLATIONS.has(trans)) {
        return res.status(400).json({ error: "Unsupported translation." });
      }

      // Process '&' split
      const subPassagesRaw = passage.split(/\s*&\s*/);
      const subPassages: string[] = [];
      let currentBook = "";
      for (const sub of subPassagesRaw) {
        const matchBook = sub.match(/^(\d?\s*[a-zA-Z\s]+?)\s+\d+/);
        if (matchBook) {
          currentBook = matchBook[1];
          subPassages.push(sub);
        } else {
          // It's just a chapter number or chapter:verse, prepend book
          subPassages.push(currentBook + " " + sub);
        }
      }

      // Then for each subPassage, we can still have things like "Psalm 1-5" which need splitting
      const finalSubPassages: string[] = [];
      for (const sub of subPassages) {
        const match = sub.match(/^(.+?)\s+(\d+)-(\d+)$/);
        if (match && !sub.includes(':')) {
          const book = match[1];
          const start = parseInt(match[2]);
          const end = parseInt(match[3]);
          if (end > start && end - start <= 150) {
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

      // Fetch all sub-passages sequentially (with cache, ESV-first for ESV, and rate-limited Bolls fallback)
      const passages: { reference: string, text: string }[] = [];
      for (const sub of finalSubPassages) {
        let text = "";
        if (trans === 'esv') {
          try {
            text = await fetchEsvTextCached(sub);
          } catch {
            text = await fetchFromBollsApi(sub, trans);
          }
        } else {
          text = await fetchFromBibleApi(sub, trans);
        }
        passages.push({ reference: sub, text });
      }

      res.setHeader("Cache-Control", "public, max-age=86400, stale-while-revalidate=604800");
      return res.json({ passages });

    } catch (error: any) {
      console.error("Bible Fetch Error:", error);
      const status = typeof error?.status === "number" ? error.status : 500;
      return res.status(status).json({ error: error.message || "Failed to fetch passage." });
    }
  });

  // Serve local liturgical audio recordings explicitly: check public/audio first (for newly added files), then dist/audio
  if (fs.existsSync(path.join(process.cwd(), 'public', 'audio'))) {
    app.use('/audio', express.static(path.join(process.cwd(), 'public', 'audio')));
  }
  if (fs.existsSync(path.join(process.cwd(), 'dist', 'audio'))) {
    app.use('/audio', express.static(path.join(process.cwd(), 'dist', 'audio')));
  }
  app.all('/audio/*', (req, res) => {
    res.status(404).send('Audio file not found');
  });

  // Serve local hymn images explicitly: check public/hymns first, then dist/hymns
  if (fs.existsSync(path.join(process.cwd(), 'public', 'hymns'))) {
    app.use('/hymns', express.static(path.join(process.cwd(), 'public', 'hymns')));
  }
  if (fs.existsSync(path.join(process.cwd(), 'dist', 'hymns'))) {
    app.use('/hymns', express.static(path.join(process.cwd(), 'dist', 'hymns')));
  }

  // Vite middleware for development vs static serving in production
  const distPath = path.join(process.cwd(), 'dist');
  const isProduction = process.env.NODE_ENV === "production" || fs.existsSync(path.join(distPath, 'index.html'));

  if (!isProduction) {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
      },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    // Production serving of static files
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
