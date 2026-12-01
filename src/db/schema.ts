import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const providerConfigs = sqliteTable("provider_configs", {
  id: text("id").primaryKey(), // UUID
  name: text("name").notNull(), // e.g. "GLM-5.3 Z.ai"
  baseUrl: text("base_url").notNull(), // e.g. https://api.z.ai/api/paas/v4
  apiKeyEncrypted: text("api_key_encrypted").notNull(), // AES-256-GCM "iv:authTag:ciphertext" (base64 parts) — never leaves this module
  modelId: text("model_id").notNull(), // e.g. "glm-5.3"
  reasoningEffort: text("reasoning_effort")
    .$type<"low" | "medium" | "high">()
    .notNull()
    .default("medium"),
  defaultMaxPages: integer("default_max_pages").notNull().default(10), // 1..25
  isDefault: integer("is_default").notNull().default(0), // 0 | 1
  createdAt: text("created_at").notNull(), // ISO timestamp
  updatedAt: text("updated_at").notNull(), // ISO timestamp
});

export const audits = sqliteTable("audits", {
  id: text("id").primaryKey(), // UUID
  targetUrl: text("target_url").notNull(), // normalized start URL
  domain: text("domain").notNull(), // hostname, groups history
  status: text("status")
    .$type<"queued" | "crawling" | "analyzing" | "completed" | "failed" | "cancelled">()
    .notNull()
    .default("queued"),
  progressPct: integer("progress_pct").notNull().default(0), // 0..100
  currentStage: text("current_stage"), // human-readable line
  pagesRequested: integer("pages_requested").notNull(),
  pagesCrawled: integer("pages_crawled").notNull().default(0),
  overallScore: integer("overall_score"), // 0..100
  categoryScoresJson: text("category_scores_json"), // {"technical":n,"onPage":n,"contentAndEEAT":n,"schemaAndGEO":n}
  crawlTelemetryJson: text("crawl_telemetry_json"), // manifests + pages + deterministic findings
  reportJson: text("report_json"), // executive summary, issues, quickWins, assets, warnings
  modelUsed: text("model_used"),
  totalTokens: integer("total_tokens").notNull().default(0),
  durationMs: integer("duration_ms"),
  errorMessage: text("error_message"),
  createdAt: text("created_at").notNull(), // ISO timestamp
  completedAt: text("completed_at"), // ISO timestamp
});

export const auditEvents = sqliteTable("audit_events", {
  id: integer("id").primaryKey({ autoIncrement: true }), // monotonic SSE cursor
  auditId: text("audit_id")
    .notNull()
    .references(() => audits.id, { onDelete: "cascade" }), // FK -> audits.id
  eventType: text("event_type").notNull(), // stage|page_crawled|agent_update|complete|error
  payloadJson: text("payload_json").notNull(),
  createdAt: text("created_at").notNull(), // ISO timestamp
});

export type ProviderConfig = typeof providerConfigs.$inferSelect;
export type Audit = typeof audits.$inferSelect;
export type AuditEvent = typeof auditEvents.$inferSelect;

export type AuditStatus =
  | "queued"
  | "crawling"
  | "analyzing"
  | "completed"
  | "failed"
  | "cancelled";

export type CategoryScores = {
  technical: number;
  onPage: number;
  contentAndEEAT: number;
  schemaAndGEO: number;
};
