/**
 * Plan 02 acceptance smoke test: exercises the DB helpers end-to-end.
 * Run with: bun scripts/verify-db.ts   (bun executes TS natively)
 */
import {
  createAudit,
  deleteAudit,
  finalizeAudit,
  getAudit,
  getPreviousCompletedAudit,
  insertEvent,
  listAudits,
  listEventsSince,
  listProviders,
  readiness,
  sqlite,
  updateAuditProgress,
  upsertProvider,
} from "../src/db/index";

const TEST_DOMAIN = "verify-db.test";
let failures = 0;

function check(cond: boolean, msg: string): void {
  if (cond) {
    console.log(`PASS: ${msg}`);
  } else {
    failures += 1;
    console.error(`FAIL: ${msg}`);
  }
}

// clean slate for the test domain + test providers from previous runs
for (const stale of listAudits({ domain: TEST_DOMAIN, limit: 50 })) {
  deleteAudit(stale.id);
}
sqlite
  .prepare("DELETE FROM provider_configs WHERE name LIKE 'Verify%' OR name = 'Second Provider'")
  .run();

check(readiness(), "readiness() runs SELECT 1");

const auditId = createAudit({
  targetUrl: "https://verify-db.test/",
  domain: TEST_DOMAIN,
  pagesRequested: 5,
});
check(auditId.length > 10, `createAudit returns an id (${auditId.slice(0, 8)}…)`);

const e1 = insertEvent(auditId, "stage", { stage: "crawling", progressPct: 10 });
const e2 = insertEvent(auditId, "page_crawled", {
  url: "https://verify-db.test/a",
  loadTimeMs: 123,
});
check(e1.id < e2.id, "insertEvent assigns monotonic ids");

const all = listEventsSince(auditId, 0);
check(all.length === 2, `listEventsSince(id, 0) replays both events (got ${all.length})`);
const payload2 = all[1]?.payload as { url?: string } | undefined;
check(payload2?.url === "https://verify-db.test/a", "event payload JSON round-trips");

const newer = listEventsSince(auditId, e1.id);
check(
  newer.length === 1 && newer[0]?.id === e2.id,
  "listEventsSince(id, lastId) returns only newer events",
);

updateAuditProgress(auditId, {
  status: "crawling",
  progressPct: 150, // intentionally out of range; helper clamps
  currentStage: "Crawling (2/5)",
  pagesCrawled: 2,
});
const mid = getAudit(auditId);
check(mid !== null && mid.progressPct === 100, "updateAuditProgress clamps progressPct to 0-100");

finalizeAudit(auditId, {
  status: "completed",
  overallScore: 64,
  categoryScores: { technical: 72, onPage: 61, contentAndEEAT: 70, schemaAndGEO: 55 },
  report: {
    executiveSummary: "smoke test",
    issues: [],
    quickWins: [],
    generatedAssets: {},
    warnings: [],
  },
  crawlTelemetry: { origin: "https://verify-db.test", pages: [] },
  pagesCrawled: 5,
  modelUsed: "verify-model",
  totalTokens: 1234,
  durationMs: 5000,
});

const done = getAudit(auditId);
check(done !== null && done.status === "completed", "finalizeAudit persists status");
check(done !== null && done.overallScore === 64, "overallScore persisted");
check(done !== null && done.categoryScores?.technical === 72, "categoryScores parsed from JSON column");
check(done !== null && done.report !== null && typeof done.report === "object", "report parsed from JSON column");
check(done !== null && done.crawlTelemetry !== null, "crawlTelemetry parsed from JSON column");

const prev = getPreviousCompletedAudit(TEST_DOMAIN, new Date().toISOString());
check(prev !== null && prev.id === auditId, "getPreviousCompletedAudit finds the completed audit");

const provider = upsertProvider({
  name: "Verify Provider",
  baseUrl: "https://provider.verify-db.test/v1",
  apiKeyEncrypted: "ivx9:tagq2:cipherz7",
  modelId: "verify-model",
  reasoningEffort: "low",
  defaultMaxPages: 40, // intentionally out of range; helper clamps
  isDefault: true,
});
check(provider.defaultMaxPages === 25, "upsertProvider clamps defaultMaxPages to 1-25");
check(provider.isDefault, "isDefault persisted");

const providers = listProviders();
check(providers.some((p) => p.id === provider.id), "listProviders returns the upserted provider");
check(!JSON.stringify(providers).includes("cipherz7"), "ciphertext never appears in listProviders output");
check(provider.apiKeyPreview === "ivx…erz7", `apiKeyPreview masked (got "${provider.apiKeyPreview}")`);

const second = upsertProvider({
  name: "Second Provider",
  baseUrl: "https://second.verify-db.test/v1",
  apiKeyEncrypted: "aaaa:bbbb:cccc",
  modelId: "m2",
  isDefault: true,
});
const afterTwo = listProviders();
check(
  afterTwo.find((p) => p.id === provider.id)?.isDefault === false &&
    afterTwo.find((p) => p.id === second.id)?.isDefault === true,
  "setting a new default clears the previous default",
);

deleteAudit(auditId);
check(getAudit(auditId) === null, "deleteAudit removes the audit");
check(listEventsSince(auditId, 0).length === 0, "audit events cascade-deleted with the audit");

// provider cleanup (test data must not linger in the dev database)
sqlite
  .prepare("DELETE FROM provider_configs WHERE id IN (?, ?)")
  .run(provider.id, second.id);
check(
  !listProviders().some((p) => p.id === provider.id || p.id === second.id),
  "test providers cleaned up",
);

if (failures > 0) {
  console.error(`\n${failures} check(s) FAILED.`);
  process.exit(1);
}
console.log("\nAll plan-02 DB checks passed.");
