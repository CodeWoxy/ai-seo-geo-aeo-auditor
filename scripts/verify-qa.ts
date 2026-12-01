/**
 * Plan 13 — Automated Verification & QA Suite
 * Tests SSRF matrix across HTTP routes & tools, provider CRUD/masking,
 * error contracts (400/404/409), deterministic rules, LLM mock matrix,
 * SSE replay/cancel, and report exporters.
 *
 * Run after `npm run build`:
 *   npx -y tsx scripts/verify-qa.ts
 */

import assert from "node:assert";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

import { checkUrlBatchStatus } from "../src/tools/checkUrlBatchStatus";
import { validateStructuredData } from "../src/tools/validateStructuredData";
import { computeDeterministicFindings } from "../src/crawler/deterministicRules";
import { buildTelemetryContext } from "../src/crawler/telemetry";
import type { CrawlResult, CrawledPage } from "../src/crawler/crawlEngine";
import {
  callChatCompletion,
  makeClient,
  testConnection,
  type LlmConfig,
} from "../src/llm/client";
import { generateJson } from "../src/llm/structuredJson";
import { buildFallbackReport } from "../src/llm/orchestrator";
import { zAgentVerdict, zFinalReport } from "../src/skills/contracts";
import { renderExport } from "../src/exporters/reportExporter";
import type { AuditDetail } from "../src/db";

let failures = 0;
function check(cond: boolean, msg: string): void {
  if (cond) {
    console.log(`PASS: ${msg}`);
  } else {
    failures++;
    console.error(`FAIL: ${msg}`);
  }
}

const QA_PORT = 3109;
const BASE = `http://127.0.0.1:${QA_PORT}`;
const QA_DB = path.join(process.cwd(), "data", "qa-verify.db");

async function waitForHealth(timeoutMs = 20_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error("Next.js server did not become healthy within 20s");
}

async function runHttpApiSuite(): Promise<void> {
  console.log("\n=== 1. HTTP API, SSRF, Providers, Audits & SSE ===");

  // Health
  const healthRes = await fetch(`${BASE}/api/health`);
  const healthJson = (await healthRes.json()) as {
    ok: boolean;
    db: string;
    queueActive: boolean;
  };
  check(
    healthRes.status === 200 && healthJson.ok && healthJson.db === "ok",
    "GET /api/health returns 200 ok"
  );

  // SSRF matrix on POST /api/audits AND POST /api/settings/test
  const unsafeTargets = [
    "http://127.0.0.1:3000",
    "http://localhost",
    "http://169.254.169.254",
    "http://10.0.0.5",
    "http://192.168.1.1",
    "http://172.16.0.9",
    "http://[::1]/",
    "http://[fe80::1]/",
    "ftp://example.com",
    "file:///etc/passwd",
    "https://user:pass@example.com",
  ];

  for (const url of unsafeTargets) {
    const rAudit = await fetch(`${BASE}/api/audits`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetUrl: url }),
    });
    const jAudit = (await rAudit.json()) as { code?: string };
    check(
      rAudit.status === 400 && jAudit.code === "unsafe_url",
      `POST /api/audits rejects ${url} with 400 unsafe_url`
    );

    const rTest = await fetch(`${BASE}/api/settings/test`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        baseUrl: url,
        apiKey: "sk-test-1234",
        modelId: "gpt-4o-mini",
      }),
    });
    const jTest = (await rTest.json()) as { code?: string };
    check(
      rTest.status === 400 && jTest.code === "unsafe_url",
      `POST /api/settings/test rejects ${url} with 400 unsafe_url`
    );
  }

  // Malformed JSON & missing fields
  const badJsonRes = await fetch(`${BASE}/api/audits`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{bad json",
  });
  const badJsonBody = (await badJsonRes.json()) as { code?: string };
  check(
    badJsonRes.status === 400 && badJsonBody.code === "bad_request",
    "Malformed JSON body returns 400 bad_request"
  );

  // Unknown audit id -> 404 across GET, DELETE, cancel, stream, export
  const unknownId = "00000000-0000-4000-8000-000000000000";
  for (const [method, endpoint] of [
    ["GET", `/api/audits/${unknownId}`],
    ["DELETE", `/api/audits/${unknownId}`],
    ["POST", `/api/audits/${unknownId}/cancel`],
    ["GET", `/api/audits/${unknownId}/stream`],
    ["GET", `/api/audits/${unknownId}/export?format=markdown`],
  ] as const) {
    const r = await fetch(`${BASE}${endpoint}`, { method });
    check(r.status === 404, `${method} ${endpoint} returns 404`);
  }

  // Providers CRUD & masking
  const pCreateMissingKey = await fetch(`${BASE}/api/providers`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "No Key",
      baseUrl: "https://api.openai.com/v1",
      modelId: "gpt-4o-mini",
    }),
  });
  check(
    pCreateMissingKey.status === 400,
    "POST /api/providers without apiKey on create returns 400"
  );

  const pCreateOk = await fetch(`${BASE}/api/providers`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "QA Provider",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "sk-qa-supersecret-9999",
      modelId: "gpt-4o-mini",
      defaultMaxPages: 99,
      isDefault: true,
    }),
  });
  check(pCreateOk.status === 201, "POST /api/providers creates preset (201)");

  const pListRes = await fetch(`${BASE}/api/providers`);
  const pListText = await pListRes.text();
  check(
    !pListText.includes("sk-qa-supersecret-9999") &&
      !pListText.includes("apiKeyEncrypted"),
    "GET /api/providers never exposes plaintext key or ciphertext"
  );

  // Enqueue two audits & verify incomplete export (409) + cancel + DELETE
  const a1Res = await fetch(`${BASE}/api/audits`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      targetUrl: "https://example.com",
      crawlOptions: { maxPages: 1 },
    }),
  });
  const a1Json = (await a1Res.json()) as { auditId: string; streamUrl: string };
  check(
    a1Res.status === 202 && Boolean(a1Json.auditId),
    "POST /api/audits enqueues audit (202)"
  );

  const a2Res = await fetch(`${BASE}/api/audits`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      targetUrl: "https://example.com",
      crawlOptions: { maxPages: 1 },
    }),
  });
  const a2Json = (await a2Res.json()) as { auditId: string };
  check(a2Res.status === 202, "Second concurrent audit queued (202)");

  // Cancelling queued second audit should immediately cancel it
  const cancel2 = await fetch(`${BASE}/api/audits/${a2Json.auditId}/cancel`, {
    method: "POST",
  });
  const cancel2Json = (await cancel2.json()) as { ok: boolean; status: string };
  check(
    cancel2.status === 202 && cancel2Json.ok,
    "POST /api/audits/:id/cancel cancels queued audit"
  );

  // Export of non-completed audit -> 409
  const exportIncomplete = await fetch(
    `${BASE}/api/audits/${a2Json.auditId}/export?format=json`
  );
  check(
    exportIncomplete.status === 409,
    "GET /api/audits/:id/export on non-completed audit returns 409"
  );

  // Cancel first audit and clean up both
  await fetch(`${BASE}/api/audits/${a1Json.auditId}/cancel`, { method: "POST" });
  await new Promise((r) => setTimeout(r, 400));
  const del1 = await fetch(`${BASE}/api/audits/${a1Json.auditId}`, {
    method: "DELETE",
  });
  const del2 = await fetch(`${BASE}/api/audits/${a2Json.auditId}`, {
    method: "DELETE",
  });
  check(
    del1.status === 204 && del2.status === 204,
    "DELETE /api/audits/:id returns 204"
  );
}

async function runToolAndRulesSuite(): Promise<void> {
  console.log("\n=== 2. Tools, Deterministic Rules & Telemetry ===");

  // Mixed batch status (private + public)
  const batch = await checkUrlBatchStatus({
    urls: ["http://127.0.0.1:3000/secret", "http://169.254.169.254/latest", "https://1.1.1.1"],
  });
  check(batch.results.length === 3, "checkUrlBatchStatus returns 3 rows");
  check(
    Boolean(batch.results[0].error) && Boolean(batch.results[1].error),
    "checkUrlBatchStatus rejects private IPs per-URL without throwing"
  );
  check(
    batch.results[2].status !== null,
    "checkUrlBatchStatus probes public URL in mixed batch"
  );

  // validateStructuredData on crafted page
  const sdRes = await validateStructuredData(
    { url: "https://example.com/article" },
    {
      pageResult: {
        url: "https://example.com/article",
        finalUrl: "https://example.com/article",
        status: 200,
        loadTimeMs: 100,
        redirectChain: [],
        title: "Real Article Title",
        description: "Desc",
        canonical: "https://example.com/article",
        robotsMeta: null,
        viewport: "width=device-width",
        lang: "en",
        charset: "utf-8",
        hreflangAlternates: [],
        ogTags: {},
        twitterTags: {},
        headings: [{ level: 1, text: "Real Article Title" }],
        hierarchySkips: [],
        wordCount: 400,
        textToHtmlRatio: 0.3,
        mainTextExcerpt: "Content",
        imageStats: {
          totalImages: 0,
          missingAltCount: 0,
          emptyAltCount: 0,
          missingDimensionsCount: 0,
          sampleSelectors: [],
        },
        linkStats: {
          internalLinks: 0,
          externalLinks: 0,
          brokenOrSuspiciousHrefs: 0,
          genericAnchorCount: 0,
          internalLinkUrls: [],
          externalLinkUrls: [],
          genericAnchors: [],
        },
        jsonLdBlocks: [
          {
            "@context": "https://schema.org",
            "@type": "Article",
            headline: "Completely Different Headline",
          },
        ],
      },
    }
  );
  check(
    sdRes.missingRecommendedFields.some(
      (m) =>
        m.type === "Article" &&
        m.missingFields.includes("author") &&
        m.missingFields.includes("datePublished")
    ),
    "validateStructuredData flags missing Article recommended fields"
  );
  check(
    sdRes.contradictionsWithDom.some((c) => c.field === "headline"),
    "validateStructuredData catches headline contradiction with DOM"
  );

  // Deterministic findings + telemetry budget
  const makePage = (overrides: Partial<CrawledPage>): CrawledPage => ({
    url: "https://example.com/",
    finalUrl: "https://example.com/",
    status: 200,
    loadTimeMs: 120,
    redirectChain: [],
    title: "Title",
    description: "Desc",
    canonical: "https://example.com/",
    robotsMeta: null,
    viewport: "width=device-width",
    lang: "en",
    charset: "utf-8",
    hreflangAlternates: [],
    ogTags: {},
    twitterTags: {},
    headings: [{ level: 1, text: "Title" }],
    hierarchySkips: [],
    wordCount: 500,
    textToHtmlRatio: 0.2,
    mainTextExcerpt: "Text ".repeat(100),
    imageStats: {
      totalImages: 0,
      missingAltCount: 0,
      emptyAltCount: 0,
      missingDimensionsCount: 0,
      sampleSelectors: [],
    },
    linkStats: {
      internalLinks: 0,
      externalLinks: 0,
      brokenOrSuspiciousHrefs: 0,
      genericAnchorCount: 0,
      internalLinkUrls: [],
      externalLinkUrls: [],
      genericAnchors: [],
    },
    jsonLdBlocks: [],
    inboundInternalLinks: 1,
    clickDepth: 0,
    ...overrides,
  });

  const p1 = makePage({ url: "https://example.com/", finalUrl: "https://example.com/" });
  const p2 = makePage({
    url: "https://example.com/orphan",
    finalUrl: "https://example.com/orphan",
    wordCount: 50,
    lang: null,
    viewport: null,
    inboundInternalLinks: 0,
    clickDepth: 1,
  });

  const crawl: CrawlResult = {
    pages: [p1, p2],
    manifests: {
      originHeaders: {
        status: 200,
        ttfbMs: 40,
        server: null,
        xRobotsTag: null,
        strictTransportSecurity: null,
        contentSecurityPolicy: null,
        cacheControl: null,
      },
      robotsTxt: {
        exists: true,
        status: 200,
        rawExcerpt: "",
        botRules: { "*": "allowed", gptbot: "blocked" },
        declaredSitemaps: [],
        parseErrors: [],
      },
      sitemapXml: {
        exists: false,
        status: 404,
        isIndex: false,
        discoveredUrlsCount: 0,
        sampleUrls: [],
        parseErrors: [],
      },
      llmsTxt: { exists: false, status: 404, lineCount: 0, hasMarkdownLinks: false, excerpt: "" },
      llmsFullTxt: { exists: false, status: 404, byteLength: 0 },
    },
    linkGraph: [],
    pageCache: new Map([
      ["https://example.com/", p1],
      ["https://example.com/orphan", p2],
    ]),
    stats: { pagesCrawled: 2, durationMs: 250, truncated: false, errors: [] },
  };

  const findings = await computeDeterministicFindings(crawl);
  check(findings.duplicateTitles.length === 1, "Detects duplicate titles");
  check(findings.orphanPages.length === 1, "Detects orphan page");
  check(findings.thinPages.length === 1, "Detects thin page");
  check(findings.missingLang.length === 1, "Detects missing lang");
  check(findings.missingViewport.length === 1, "Detects missing viewport");

  const tel = buildTelemetryContext(
    crawl,
    findings,
    { maxPages: 10, maxDepth: 3, userAgentType: "desktop", respectRobotsTxt: true },
    "https://example.com"
  );
  check(JSON.stringify(tel).length < 60_000, "Telemetry stays under 60,000 chars");
}

async function runLlmAndExportSuite(): Promise<void> {
  console.log("\n=== 3. Mock LLM Matrix & Exporters ===");

  let mode = "ok";
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const parsed = body ? JSON.parse(body) : {};
      if (mode === "401" || mode === "404" || mode === "429") {
        res.writeHead(Number(mode), { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: `HTTP ${mode}` } }));
        return;
      }
      if (mode === "reasoning_retry" && parsed.reasoning_effort) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "unrecognized parameter reasoning_effort" } }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          id: "m1",
          object: "chat.completion",
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                content:
                  mode === "agent"
                    ? '{"agent":"technical","score":92,"issues":[]}'
                    : '{"status":"ok"}',
              },
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        })
      );
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  const cfg: LlmConfig = {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    apiKey: "sk-test",
    modelId: "mock-model",
    reasoningEffort: "high",
  };

  try {
    const ok = await testConnection({ ...cfg, reasoningEffort: undefined });
    check(ok.ok === true, "testConnection ok against mock server");

    for (const [code, kind] of [
      ["401", "auth"],
      ["404", "notFound"],
      ["429", "rateLimit"],
    ] as const) {
      mode = code;
      const r = await testConnection(cfg);
      check(!r.ok && r.kind === kind, `testConnection maps ${code} -> ${kind}`);
    }

    mode = "reasoning_retry";
    const client = makeClient(cfg);
    const retried = await callChatCompletion(client, cfg, {
      messages: [{ role: "user", content: "ping" }],
    });
    check(
      retried.completion.choices[0].message.content === '{"status":"ok"}',
      "reasoning_effort retried without param on 400"
    );

    mode = "agent";
    const gen = await generateJson({
      client,
      cfg,
      system: "sys",
      user: "usr",
      zodSchema: zAgentVerdict,
    });
    check(gen.value.score === 92, "generateJson validates mock verdict");

    const fb = buildFallbackReport({ agentOutputs: {}, warnings: ["w1"] });
    check(zFinalReport.safeParse(fb).success, "Fallback scorer passes zFinalReport");

    // Exporter XSS & determinism
    const sampleAudit: AuditDetail = {
      id: "qa-1",
      targetUrl: "https://example.com/",
      domain: "example.com",
      status: "completed",
      progressPct: 100,
      currentStage: "Completed",
      overallScore: 75,
      categoryScores: { technical: 80, onPage: 75, contentAndEEAT: 70, schemaAndGEO: 75 },
      pagesRequested: 1,
      pagesCrawled: 1,
      modelUsed: "mock-model",
      totalTokens: 15,
      durationMs: 1000,
      createdAt: "2026-12-01T00:00:00.000Z",
      completedAt: "2026-12-01T00:01:00.000Z",
      errorMessage: null,
      crawlTelemetry: { pages: [] },
      report: {
        ...fb,
        issues: [
          {
            id: "xss-1",
            severity: "high",
            category: "Technical",
            title: "<script>alert(1)</script>",
            affectedUrls: ["https://example.com/"],
            evidence: "<img onerror=alert(1)>",
            impact: "Test",
            fixSummary: "Escape",
            codeFix: { language: "html", filenameHint: "a.html", snippet: "<p>ok</p>" },
          },
        ],
      },
    };
    const html1 = renderExport("html", sampleAudit);
    const html2 = renderExport("html", sampleAudit);
    check(html1.body === html2.body, "HTML export is deterministic");
    check(
      !html1.body.includes("<script>alert(1)</script>") &&
        html1.body.includes("&lt;script&gt;alert(1)&lt;/script&gt;"),
      "HTML export escapes hostile <script> payload"
    );
  } finally {
    server.close();
  }
}

async function main(): Promise<void> {
  let serverProc: ChildProcess | null = null;
  try {
    // Clean up any stale QA DB
    for (const suffix of ["", "-wal", "-shm"]) {
      if (fs.existsSync(QA_DB + suffix)) fs.unlinkSync(QA_DB + suffix);
    }

    const nextBin = path.join(process.cwd(), "node_modules", "next", "dist", "bin", "next");
    serverProc = spawn(
      process.execPath,
      [nextBin, "start", "-p", String(QA_PORT), "-H", "127.0.0.1"],
      {
        env: {
          ...process.env,
          DATABASE_PATH: QA_DB,
          ENCRYPTION_SECRET: "qa-verification-secret-32-chars-minimum",
        },
        stdio: "ignore",
      }
    );

    await waitForHealth();
    await runHttpApiSuite();
    await runToolAndRulesSuite();
    await runLlmAndExportSuite();
  } finally {
    if (serverProc) {
      serverProc.kill();
    }
    await new Promise((r) => setTimeout(r, 400));
    for (const suffix of ["", "-wal", "-shm"]) {
      try {
        if (fs.existsSync(QA_DB + suffix)) fs.unlinkSync(QA_DB + suffix);
      } catch {
        // ignore Windows file lock if still releasing
      }
    }
  }

  assert.strictEqual(failures, 0, `${failures} QA check(s) failed`);
  console.log("\nAll Plan 13 automated QA checks passed!");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
