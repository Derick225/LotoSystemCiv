
import express from "express";
import crypto from "crypto";
import { createServer as createViteServer } from "vite";
import path from "path";
import { fileURLToPath } from "url";
import dotenv from 'dotenv';
import {
  buildRecentFrenchMonths,
  fetchLotobonheurMonthDraws,
  normalizeMonthParam,
  type ParsedOfficialDraw,
} from "./src/shared/lotobonheurParser";

dotenv.config();

interface ResultsCacheEntry {
  expiresAt: number;
  payload: unknown;
}

const RESULTS_CACHE_TTL_MS = 60 * 1000;
const MAX_RESULTS_CACHE_ENTRIES = 64;
const resultsApiCache = new Map<string, ResultsCacheEntry>();

const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX_REQUESTS = 60;
const MAX_RATE_LIMIT_KEYS = 1024;
const ipRateBuckets = new Map<string, { count: number; resetAt: number }>();

function checkApiRateLimit(ip: string): boolean {
  const now = Date.now();
  if (ipRateBuckets.size >= MAX_RATE_LIMIT_KEYS) {
    for (const [k, v] of ipRateBuckets.entries()) {
      if (v.resetAt <= now) ipRateBuckets.delete(k);
    }
    if (ipRateBuckets.size >= MAX_RATE_LIMIT_KEYS) {
      const oldestKey = ipRateBuckets.keys().next().value;
      if (oldestKey) ipRateBuckets.delete(oldestKey);
    }
  }
  const bucket = ipRateBuckets.get(ip);
  if (!bucket || bucket.resetAt <= now) {
    ipRateBuckets.set(ip, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return true;
  }
  if (bucket.count >= RATE_LIMIT_MAX_REQUESTS) {
    return false;
  }
  bucket.count += 1;
  return true;
}

function sanitizeDrawNameInput(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const cleaned = raw.replace(/[\r\n\t]/g, " ").trim().slice(0, 64);
  if (!cleaned) return undefined;
  return /^[a-zA-Z0-9À-ÿ\s\-']+$/.test(cleaned) ? cleaned : undefined;
}

function clampMonthsBack(raw: unknown, fallback = 1): number {
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(6, Math.floor(n)));
}

function verifyOptionalSyncSecret(req: express.Request): boolean {
  const configured = (process.env.SYNC_API_SECRET || "").trim();
  if (!configured) return true;
  const headerVal =
    req.header("x-sync-secret") ||
    (req.header("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (!headerVal) return false;
  const expectedBuf = Buffer.from(configured, "utf8");
  const actualBuf = Buffer.from(headerVal, "utf8");
  if (expectedBuf.length !== actualBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

function setBoundedCacheEntry(key: string, payload: unknown): void {
  const now = Date.now();
  if (resultsApiCache.size >= MAX_RESULTS_CACHE_ENTRIES) {
    for (const [k, entry] of resultsApiCache.entries()) {
      if (entry.expiresAt <= now) resultsApiCache.delete(k);
    }
    if (resultsApiCache.size >= MAX_RESULTS_CACHE_ENTRIES) {
      const oldestKey = resultsApiCache.keys().next().value;
      if (oldestKey) resultsApiCache.delete(oldestKey);
    }
  }
  resultsApiCache.set(key, {
    expiresAt: now + RESULTS_CACHE_TTL_MS,
    payload,
  });
}

async function fetchOfficialLotobonheurResults(options: {
  months: string[];
  drawName?: string;
  bypassCache?: boolean;
}) {
  const { months, drawName, bypassCache } = options;
  const cacheKey = `${months.join(',')}|${drawName || 'ALL'}`;

  if (!bypassCache) {
    const cached = resultsApiCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.payload as {
        success: boolean;
        source: string;
        months: string[];
        count: number;
        draws: ParsedOfficialDraw[];
        dayBlocks: string[];
        unknownDrawNames: string[];
        skippedInvalidCount: number;
        httpErrors: Array<{ month: string; drawType?: string; status: number | string }>;
        fetchedAt: string;
      };
    }
  }

  const drawsByKey = new Map<string, ParsedOfficialDraw>();
  const allDays = new Set<string>();
  const allUnknown = new Set<string>();
  const httpErrors: Array<{ month: string; drawType?: string; status: number | string }> = [];
  let skippedInvalidCount = 0;
  const nowYear = new Date().getFullYear();

  for (const monthParam of months) {
    try {
      const parsed = await fetchLotobonheurMonthDraws({
        monthLabel: monthParam,
        targetDrawName: drawName,
        fallbackYear: nowYear,
        timeoutMs: 15000,
      });
      for (const d of parsed.draws) {
        const key = `${d.drawName}|${d.date}`;
        const prev = drawsByKey.get(key);
        if (!prev || (!prev.machine && d.machine)) {
          drawsByKey.set(key, d);
        }
      }
      parsed.dayBlocks.forEach((d) => allDays.add(d));
      parsed.unknownDrawNames.forEach((u) => allUnknown.add(u));
      skippedInvalidCount += parsed.skippedInvalidCount;
      httpErrors.push(...parsed.httpErrors);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      httpErrors.push({ month: monthParam, status: msg });
    }
  }

  const allDraws = Array.from(drawsByKey.values()).sort((a, b) => b.date.localeCompare(a.date));

  const payload = {
    success: allDraws.length > 0 || httpErrors.length === 0,
    source: "lotobonheur-api",
    months,
    count: allDraws.length,
    draws: allDraws,
    dayBlocks: Array.from(allDays).sort(),
    unknownDrawNames: Array.from(allUnknown),
    skippedInvalidCount,
    httpErrors,
    fetchedAt: new Date().toISOString(),
  };

  if (allDraws.length > 0 || httpErrors.length === 0) {
    setBoundedCacheEntry(cacheKey, payload);
  }

  return payload;
}

async function persistDrawsToSupabaseRest(draws: ParsedOfficialDraw[]): Promise<{ persisted: boolean; upserted: number; error?: string }> {
  const supabaseUrl = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || "").replace(/["']/g, "").trim();
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").replace(/["']/g, "").trim();
  if (!supabaseUrl || !serviceKey || draws.length === 0) {
    return { persisted: false, upserted: 0 };
  }

  let upserted = 0;
  const nowIso = new Date().toISOString();
  for (let i = 0; i < draws.length; i += 200) {
    const slice = draws.slice(i, i + 200);
    const chunk = slice.map((d) => ({
      draw_name: d.drawName,
      date: d.date,
      gagnants: d.gagnants,
      machine: d.machine && d.machine.length === 5 ? d.machine : null,
      version: d.version || 1,
      updated_at: nowIso,
    }));

    const resp = await fetch(`${supabaseUrl}/rest/v1/draw_results?on_conflict=draw_name,date`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        Prefer: "resolution=merge-duplicates,return=representation",
      },
      body: JSON.stringify(chunk),
      signal: AbortSignal.timeout(15000),
    });

    if (!resp.ok) {
      const errText = await resp.text().catch(() => resp.statusText);
      return { persisted: false, upserted, error: errText };
    }
    const inserted = (await resp.json().catch(() => [])) as unknown[];
    upserted += Array.isArray(inserted) ? inserted.length : chunk.length;

    // Nettoyer d'éventuelles annulations auto erronées pour les dates effectivement publiées
    const minDate = slice.reduce((acc, d) => (d.date < acc ? d.date : acc), slice[0].date);
    const maxDate = slice.reduce((acc, d) => (d.date > acc ? d.date : acc), slice[0].date);
    const uniqueNames = [...new Set(slice.map((d) => d.drawName))];
    if (uniqueNames.length > 0) {
      const inList = uniqueNames.map((n) => `"${n.replace(/"/g, '\\"')}"`).join(',');
      await fetch(
        `${supabaseUrl}/rest/v1/draw_cancellations?source=eq.auto&date=gte.${encodeURIComponent(minDate)}&date=lte.${encodeURIComponent(maxDate)}&draw_name=in.(${encodeURIComponent(inList)})`,
        {
          method: "DELETE",
          headers: {
            apikey: serviceKey,
            Authorization: `Bearer ${serviceKey}`,
          },
          signal: AbortSignal.timeout(8000),
        }
      ).catch(() => {});
    }
  }

  return { persisted: true, upserted };
}

// Résolution universelle __dirname pour ESM (dev) et CJS (build)
const _filename = typeof __filename !== 'undefined' ? __filename : (typeof import.meta !== 'undefined' && import.meta.url ? fileURLToPath(import.meta.url) : '');
const _dirname = typeof __dirname !== 'undefined' ? __dirname : (_filename ? path.dirname(_filename) : process.cwd());

function parseCliPort(): number | null {
  const portIdx = process.argv.indexOf("--port");
  if (portIdx !== -1 && process.argv[portIdx + 1]) {
    const val = Number(process.argv[portIdx + 1]);
    if (!isNaN(val) && val > 0) return val;
  }
  const pIdx = process.argv.indexOf("-p");
  if (pIdx !== -1 && process.argv[pIdx + 1]) {
    const val = Number(process.argv[pIdx + 1]);
    if (!isNaN(val) && val > 0) return val;
  }
  return null;
}

function parseCliHost(): string | null {
  const hostIdx = process.argv.indexOf("--host");
  if (hostIdx !== -1 && process.argv[hostIdx + 1]) {
    return process.argv[hostIdx + 1];
  }
  const hIdx = process.argv.indexOf("-h");
  if (hIdx !== -1 && process.argv[hIdx + 1]) {
    return process.argv[hIdx + 1];
  }
  return null;
}

async function startServer() {
  const app = express();

  // CLI argument takes precedence (--port), then 3000 in dev (constraints), then PORT env var in prod
  const cliPort = parseCliPort();
  const PORT = cliPort ?? (process.env.NODE_ENV === "production" && process.env.PORT ? Number(process.env.PORT) : 3000);
  const HOST = parseCliHost() ?? process.env.HOST ?? "0.0.0.0";

  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.get("/api/health", (_req, res) => {
    res.json({ status: "ok", port: PORT });
  });

  app.get("/api/results", async (req, res) => {
    try {
      const clientIp = req.ip || req.socket.remoteAddress || "unknown";
      if (!checkApiRateLimit(clientIp)) {
        res.status(429).json({ success: false, error: "Trop de requêtes sur /api/results. Réessayez dans une minute." });
        return;
      }

      const monthQuery = typeof req.query.month === "string" ? req.query.month.trim().slice(0, 128) : "";
      const monthsBack = clampMonthsBack(req.query.monthsBack, 1);
      const drawName = sanitizeDrawNameInput(req.query.drawName);
      const limitRaw = Number(req.query.limit);
      const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(2000, Math.floor(limitRaw))) : 2000;
      const bypassCache = req.query.refresh === "1" || req.query.refresh === "true";

      const months = monthQuery
        ? monthQuery.split(",").map((m) => normalizeMonthParam(m)).filter(Boolean).slice(0, 6)
        : buildRecentFrenchMonths(monthsBack);

      const result = await fetchOfficialLotobonheurResults({ months, drawName, bypassCache });
      const limitedDraws = result.draws.slice(0, limit);
      res.status(result.success ? 200 : 502).json({
        ...result,
        count: limitedDraws.length,
        totalAvailable: result.draws.length,
        draws: limitedDraws,
      });
    } catch (error: unknown) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : "Erreur récupération API résultats",
      });
    }
  });

  app.post("/api/results/sync", async (req, res) => {
    try {
      const clientIp = req.ip || req.socket.remoteAddress || "unknown";
      if (!checkApiRateLimit(clientIp)) {
        res.status(429).json({ success: false, error: "Trop de requêtes sur /api/results/sync." });
        return;
      }

      if (!verifyOptionalSyncSecret(req)) {
        res.status(401).json({ success: false, error: "Non autorisé pour la synchronisation." });
        return;
      }

      const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
      const drawName = sanitizeDrawNameInput(body.drawName);
      const requestedMonths = Array.isArray(body.months)
        ? body.months.slice(0, 6).map((m) => String(m).slice(0, 32))
        : [];
      const monthsBack = clampMonthsBack(body.monthsBack, 1);
      const persist = body.persist !== false;

      const months = requestedMonths.length > 0
        ? requestedMonths.map((m) => normalizeMonthParam(m)).filter(Boolean)
        : buildRecentFrenchMonths(monthsBack);

      const fetched = await fetchOfficialLotobonheurResults({
        months,
        drawName,
        bypassCache: true,
      });

      const dbRes = persist
        ? await persistDrawsToSupabaseRest(fetched.draws)
        : { persisted: false, upserted: 0 };

      res.status(fetched.success ? 200 : 502).json({
        ...fetched,
        persisted: dbRes.persisted,
        upserted: dbRes.upserted,
        persistError: dbRes.error,
      });
    } catch (error: unknown) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : "Erreur synchronisation résultats",
      });
    }
  });

  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false, // HMR désactivé pour éviter les conflits WebSocket
      },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(path.join(_dirname, "dist")));
    app.get("*all", (_req, res) => {
      res.sendFile(path.join(_dirname, "dist", "index.html"));
    });
  }

  const server = app.listen(PORT, HOST, () => {
    console.log(`Server running on http://${HOST}:${PORT}`);
  });

  server.on("error", (err: any) => {
    console.error("Server error:", err);
  });

  process.on("SIGTERM", () => {
    server.close(() => {
      process.exit(0);
    });
  });
}

process.on("unhandledRejection", (reason) => {
  console.warn("Unhandled Rejection in server:", reason);
});

startServer().catch((err) => {
  console.error("Failed to start server:", err);
});
