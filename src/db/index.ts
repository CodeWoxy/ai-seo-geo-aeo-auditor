import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import Database from "better-sqlite3";
import { and, desc, eq, gt, lt } from "drizzle-orm";
import { drizzle } from "drizzle-orm/better-sqlite3";

import {
  auditEvents,
  audits,
  providerConfigs,
  type Audit,
  type AuditStatus,
  type CategoryScores,
} from "./schema";

// ---------------------------------------------------------------------------
// Output shapes (routes consume these; JSON columns are parsed at this boundary)
// ---------------------------------------------------------------------------

export type AuditEventOut = {
  id: number;
  eventType: string;
  payload: unknown;
  createdAt: string;
};

export type AuditListItem = {
  id: string;
  targetUrl: string;
  domain: string;
  status: AuditStatus;
  progressPct: number;
  currentStage: string | null;
  overallScore: number | null;
  categoryScores: CategoryScores | null;
  pagesRequested: number;
  pagesCrawled: number;
  modelUsed: string | null;
  totalTokens: number;
  durationMs: number | null;
  createdAt: string;
  completedAt: string | null;
};

export type AuditDetail = AuditListItem & {
  crawlTelemetry: unknown;
  report: unknown;
  errorMessage: string | null;
};

export type ProviderPublic = {
  id: string;
  name: string;
  baseUrl: string;
  modelId: string;
  reasoningEffort: string;
  defaultMaxPages: number;
  isDefault: boolean;
  hasApiKey: boolean;
  apiKeyPreview: string;
  createdAt: string;
  updatedAt: string;
};

// ---------------------------------------------------------------------------
// Connection (singleton, HMR-safe) + idempotent schema bootstrap
// ---------------------------------------------------------------------------

const SCHEMA_DDL = `
CREATE TABLE IF NOT EXISTS provider_configs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  base_url TEXT NOT NULL,
  api_key_encrypted TEXT NOT NULL,
  model_id TEXT NOT NULL,
  reasoning_effort TEXT NOT NULL DEFAULT 'medium',
  default_max_pages INTEGER NOT NULL DEFAULT 10,
  is_default INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audits (
  id TEXT PRIMARY KEY,
  target_url TEXT NOT NULL,
  domain TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  progress_pct INTEGER NOT NULL DEFAULT 0,
  current_stage TEXT,
  pages_requested INTEGER NOT NULL,
  pages_crawled INTEGER NOT NULL DEFAULT 0,
  overall_score INTEGER,
  category_scores_json TEXT,
  crawl_telemetry_json TEXT,
  report_json TEXT,
  model_used TEXT,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER,
  error_message TEXT,
  created_at TEXT NOT NULL,
  completed_at TEXT
);
CREATE TABLE IF NOT EXISTS audit_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  audit_id TEXT NOT NULL REFERENCES audits(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_events_audit_id ON audit_events (audit_id, id);
CREATE INDEX IF NOT EXISTS idx_audits_domain_created ON audits (domain, created_at);
`;

function resolveDatabasePath(): string {
  const configured = process.env.DATABASE_PATH ?? "./data/seo-auditor.db";
  return path.isAbsolute(configured)
    ? configured
    : path.join(process.cwd(), configured);
}

function openDatabase(): Database.Database {
  const resolved = resolveDatabasePath();
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  const conn = new Database(resolved);
  conn.pragma("busy_timeout = 5000");
  conn.pragma("journal_mode = WAL");
  conn.pragma("foreign_keys = ON");
  conn.exec(SCHEMA_DDL);
  return conn;
}

const globalForSqlite = globalThis as unknown as {
  __seoAuditorSqlite?: Database.Database;
  __seoAuditorDrizzle?: ReturnType<typeof drizzle>;
};

function getSqlite(): Database.Database {
  if (!globalForSqlite.__seoAuditorSqlite) {
    globalForSqlite.__seoAuditorSqlite = openDatabase();
  }
  return globalForSqlite.__seoAuditorSqlite;
}

function getDb() {
  if (!globalForSqlite.__seoAuditorDrizzle) {
    globalForSqlite.__seoAuditorDrizzle = drizzle(getSqlite());
  }
  return globalForSqlite.__seoAuditorDrizzle;
}

function makeLazyProxy<T extends object>(getter: () => T): T {
  return new Proxy({} as T, {
    get(_target, prop) {
      const instance = getter();
      const value = Reflect.get(instance, prop, instance);
      return typeof value === "function" ? value.bind(instance) : value;
    },
  });
}

export const sqlite: Database.Database = makeLazyProxy(getSqlite);
export const db: ReturnType<typeof drizzle> = makeLazyProxy(getDb);

/** Idempotent bootstrap — runs automatically on first DB access; `npm run db:push` remains available for dev migrations. */
export function ensureSchema(): void {
  getSqlite().exec(SCHEMA_DDL);
}

/** Used by GET /api/health (plan 09). */
export function readiness(): boolean {
  try {
    getSqlite().prepare("SELECT 1").get();
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function parseJsonOr<T>(raw: string | null, fallback: T): T {
  if (raw == null) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function parseCategoryScores(raw: string | null): CategoryScores | null {
  return parseJsonOr<CategoryScores | null>(raw, null);
}

/** Masked preview ("sk-…9f2a" style) computed over the stored value. Plaintext API keys are never stored or seen here — plan 03's `maskKey` supersedes this for plaintext previews. */
function maskApiKeyPreview(value: string): string {
  if (value.length < 8) return "…";
  return `${value.slice(0, 3)}…${value.slice(-4)}`;
}

function toProviderPublic(row: typeof providerConfigs.$inferSelect): ProviderPublic {
  return {
    id: row.id,
    name: row.name,
    baseUrl: row.baseUrl,
    modelId: row.modelId,
    reasoningEffort: row.reasoningEffort,
    defaultMaxPages: row.defaultMaxPages,
    isDefault: row.isDefault === 1,
    hasApiKey: row.apiKeyEncrypted.length > 0,
    apiKeyPreview: maskApiKeyPreview(row.apiKeyEncrypted),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapListItem(row: Audit): AuditListItem {
  return {
    id: row.id,
    targetUrl: row.targetUrl,
    domain: row.domain,
    status: row.status,
    progressPct: row.progressPct,
    currentStage: row.currentStage,
    overallScore: row.overallScore,
    categoryScores: parseCategoryScores(row.categoryScoresJson),
    pagesRequested: row.pagesRequested,
    pagesCrawled: row.pagesCrawled,
    modelUsed: row.modelUsed,
    totalTokens: row.totalTokens,
    durationMs: row.durationMs,
    createdAt: row.createdAt,
    completedAt: row.completedAt,
  };
}

function mapDetail(row: Audit): AuditDetail {
  return {
    ...mapListItem(row),
    crawlTelemetry: parseJsonOr<unknown>(row.crawlTelemetryJson, null),
    report: parseJsonOr<unknown>(row.reportJson, null),
    errorMessage: row.errorMessage,
  };
}

function clampScore(value: number): number {
  return Math.min(100, Math.max(0, Math.round(value)));
}

// ---------------------------------------------------------------------------
// Audits
// ---------------------------------------------------------------------------

export function createAudit(input: {
  id?: string;
  targetUrl: string;
  domain: string;
  pagesRequested: number;
  modelUsed?: string | null;
}): string {
  const id = input.id ?? randomBytes(12).toString("hex");
  db.insert(audits)
    .values({
      id,
      targetUrl: input.targetUrl,
      domain: input.domain,
      status: "queued",
      pagesRequested: input.pagesRequested,
      modelUsed: input.modelUsed ?? null,
      createdAt: new Date().toISOString(),
    })
    .run();
  return id;
}

export function getAudit(id: string): AuditDetail | null {
  const row = db.select().from(audits).where(eq(audits.id, id)).get();
  return row ? mapDetail(row) : null;
}

export function listAudits(
  opts: { domain?: string; limit?: number } = {},
): AuditListItem[] {
  const limit = Math.min(Math.max(opts.limit ?? 20, 1), 50);
  const where = opts.domain ? eq(audits.domain, opts.domain) : undefined;
  const rows = db
    .select()
    .from(audits)
    .where(where)
    .orderBy(desc(audits.createdAt))
    .limit(limit)
    .all();
  return rows.map(mapListItem);
}

export function updateAuditProgress(
  auditId: string,
  patch: {
    status?: AuditStatus;
    progressPct?: number;
    currentStage?: string;
    pagesCrawled?: number;
  },
): void {
  const set: Partial<typeof audits.$inferInsert> = {};
  if (patch.status !== undefined) set.status = patch.status;
  if (patch.progressPct !== undefined) {
    set.progressPct = clampScore(patch.progressPct);
  }
  if (patch.currentStage !== undefined) set.currentStage = patch.currentStage;
  if (patch.pagesCrawled !== undefined) set.pagesCrawled = patch.pagesCrawled;
  if (Object.keys(set).length === 0) return;
  db.update(audits).set(set).where(eq(audits.id, auditId)).run();
}

export function finalizeAudit(
  auditId: string,
  patch: {
    status: "completed" | "failed" | "cancelled";
    overallScore?: number;
    categoryScores?: CategoryScores;
    crawlTelemetry?: unknown;
    report?: unknown;
    pagesCrawled?: number;
    modelUsed?: string | null;
    totalTokens?: number;
    durationMs?: number;
    errorMessage?: string | null;
  },
): void {
  const set: Partial<typeof audits.$inferInsert> = {
    status: patch.status,
    completedAt: new Date().toISOString(),
    errorMessage: patch.errorMessage ?? null,
  };
  if (patch.overallScore !== undefined) set.overallScore = clampScore(patch.overallScore);
  if (patch.categoryScores !== undefined) {
    set.categoryScoresJson = JSON.stringify(patch.categoryScores);
  }
  if (patch.crawlTelemetry !== undefined) {
    set.crawlTelemetryJson = JSON.stringify(patch.crawlTelemetry);
  }
  if (patch.report !== undefined) set.reportJson = JSON.stringify(patch.report);
  if (patch.pagesCrawled !== undefined) set.pagesCrawled = patch.pagesCrawled;
  if (patch.modelUsed !== undefined) set.modelUsed = patch.modelUsed;
  if (patch.totalTokens !== undefined) set.totalTokens = patch.totalTokens;
  if (patch.durationMs !== undefined) set.durationMs = patch.durationMs;
  db.update(audits).set(set).where(eq(audits.id, auditId)).run();
}

export function deleteAudit(id: string): void {
  db.delete(audits).where(eq(audits.id, id)).run(); // events cascade (FK ON DELETE CASCADE)
}

export function getPreviousCompletedAudit(
  domain: string,
  beforeCreatedAt: string,
): {
  id: string;
  overallScore: number | null;
  categoryScores: CategoryScores | null;
  createdAt: string;
} | null {
  const row = db
    .select()
    .from(audits)
    .where(
      and(
        eq(audits.domain, domain),
        eq(audits.status, "completed"),
        lt(audits.createdAt, beforeCreatedAt),
      ),
    )
    .orderBy(desc(audits.createdAt))
    .limit(1)
    .get();
  if (!row) return null;
  return {
    id: row.id,
    overallScore: row.overallScore,
    categoryScores: parseCategoryScores(row.categoryScoresJson),
    createdAt: row.createdAt,
  };
}

// ---------------------------------------------------------------------------
// Audit events (SSE replay cursor)
// ---------------------------------------------------------------------------

export function insertEvent(
  auditId: string,
  eventType: string,
  payload: unknown,
): AuditEventOut {
  const row = db
    .insert(auditEvents)
    .values({
      auditId,
      eventType,
      payloadJson: JSON.stringify(payload ?? null),
      createdAt: new Date().toISOString(),
    })
    .returning()
    .get();
  return {
    id: row.id,
    eventType: row.eventType,
    payload: parseJsonOr<unknown>(row.payloadJson, null),
    createdAt: row.createdAt,
  };
}

export function listEventsSince(
  auditId: string,
  lastEventId: number,
): AuditEventOut[] {
  const rows = db
    .select()
    .from(auditEvents)
    .where(and(eq(auditEvents.auditId, auditId), gt(auditEvents.id, lastEventId)))
    .orderBy(auditEvents.id)
    .all();
  return rows.map((row) => ({
    id: row.id,
    eventType: row.eventType,
    payload: parseJsonOr<unknown>(row.payloadJson, null),
    createdAt: row.createdAt,
  }));
}

// ---------------------------------------------------------------------------
// Provider configs (ciphertext never leaves this module)
// ---------------------------------------------------------------------------

export function listProviders(): ProviderPublic[] {
  const rows = db
    .select()
    .from(providerConfigs)
    .orderBy(desc(providerConfigs.isDefault), desc(providerConfigs.createdAt))
    .all();
  return rows.map(toProviderPublic);
}

export function upsertProvider(input: {
  id?: string;
  name: string;
  baseUrl: string;
  /** Already-encrypted payload (caller encrypts via plan 03's `encryptSecret`). Omit on update to keep the stored value. */
  apiKeyEncrypted?: string;
  modelId: string;
  reasoningEffort?: "low" | "medium" | "high";
  defaultMaxPages?: number;
  isDefault?: boolean;
}): ProviderPublic {
  const now = new Date().toISOString();
  const maxPages = Math.min(25, Math.max(1, input.defaultMaxPages ?? 10));
  const effort = input.reasoningEffort ?? "medium";

  return db.transaction((tx) => {
    if (input.isDefault) {
      tx
        .update(providerConfigs)
        .set({ isDefault: 0 })
        .where(eq(providerConfigs.isDefault, 1))
        .run();
    }

    let targetId = input.id;
    if (targetId) {
      const existing = tx
        .select()
        .from(providerConfigs)
        .where(eq(providerConfigs.id, targetId))
        .get();
      if (!existing) throw new Error(`Provider not found: ${targetId}`);
      tx
        .update(providerConfigs)
        .set({
          name: input.name,
          baseUrl: input.baseUrl,
          apiKeyEncrypted: input.apiKeyEncrypted ?? existing.apiKeyEncrypted,
          modelId: input.modelId,
          reasoningEffort: effort,
          defaultMaxPages: maxPages,
          isDefault:
            input.isDefault === true
              ? 1
              : input.isDefault === false
                ? 0
                : existing.isDefault,
          updatedAt: now,
        })
        .where(eq(providerConfigs.id, targetId))
        .run();
    } else {
      targetId = randomUUID();
      tx.insert(providerConfigs)
        .values({
          id: targetId,
          name: input.name,
          baseUrl: input.baseUrl,
          apiKeyEncrypted: input.apiKeyEncrypted ?? "",
          modelId: input.modelId,
          reasoningEffort: effort,
          defaultMaxPages: maxPages,
          isDefault: input.isDefault ? 1 : 0,
          createdAt: now,
          updatedAt: now,
        })
        .run();
    }

    const row = tx
      .select()
      .from(providerConfigs)
      .where(eq(providerConfigs.id, targetId))
      .get();
    if (!row) throw new Error("Provider upsert failed");
    return toProviderPublic(row);
  });
}

export function deleteProvider(id: string): boolean {
  const existing = db
    .select({ id: providerConfigs.id })
    .from(providerConfigs)
    .where(eq(providerConfigs.id, id))
    .get();
  if (!existing) return false;
  db.delete(providerConfigs).where(eq(providerConfigs.id, id)).run();
  return true;
}
