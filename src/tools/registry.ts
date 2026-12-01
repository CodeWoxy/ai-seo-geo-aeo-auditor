/**
 * src/tools/registry.ts
 * Central tool registry — exposes OpenAI-compatible function schemas,
 * validates incoming model-generated arguments (Zod), dispatches to handlers,
 * and enforces a 30 s per-call timeout.
 * Plan 04 §registry.ts
 */

import type { Browser } from "playwright";
import { ZodSchema } from "zod";

import {
  checkDomainManifests,
  CheckDomainManifestsArgsSchema,
  CHECK_DOMAIN_MANIFESTS_SCHEMA,
} from "./checkDomainManifests";

import {
  inspectRenderedPage,
  InspectRenderedPageArgsSchema,
  INSPECT_RENDERED_PAGE_SCHEMA,
} from "./inspectRenderedPage";

import {
  validateStructuredData,
  ValidateStructuredDataArgsSchema,
  VALIDATE_STRUCTURED_DATA_SCHEMA,
} from "./validateStructuredData";

import {
  checkUrlBatchStatus,
  CheckUrlBatchStatusArgsSchema,
  CHECK_URL_BATCH_STATUS_SCHEMA,
} from "./checkUrlBatchStatus";

import {
  measureCoreVitals,
  MeasureCoreVitalsArgsSchema,
  MEASURE_CORE_VITALS_SCHEMA,
} from "./measureCoreVitals";

// ─── Types ─────────────────────────────────────────────────────────────────────

export interface ToolContext {
  /** The origin being audited (scheme + host). */
  origin: string;
  /** Shared Playwright browser instance (null when unavailable). */
  browser: Browser | null;
  /** User-agent profile label for crawling. */
  uaProfile: string;
}

export type ToolHandler = (args: unknown, ctx: ToolContext) => Promise<unknown>;

export interface ToolEntry {
  schema: Record<string, unknown>;
  zodSchema: ZodSchema;
  handler: ToolHandler;
  description: string;
}

// ─── Registry ──────────────────────────────────────────────────────────────────

export const TOOLS: Record<string, ToolEntry> = {
  check_domain_manifests: {
    schema: CHECK_DOMAIN_MANIFESTS_SCHEMA,
    zodSchema: CheckDomainManifestsArgsSchema,
    description:
      "Probe an origin's robots.txt, sitemap.xml, llms.txt, and llms-full.txt. Returns manifest sections including bot rules, sitemap stats, and LLM file presence.",
    handler: async (args, _ctx) => {
      const parsed = CheckDomainManifestsArgsSchema.parse(args);
      return checkDomainManifests(parsed);
    },
  },

  inspect_rendered_page: {
    schema: INSPECT_RENDERED_PAGE_SCHEMA,
    zodSchema: InspectRenderedPageArgsSchema,
    description:
      "Render a URL in a headless browser and extract SEO telemetry: title, meta, headings, word count, links, images, JSON-LD blocks, Open Graph tags, and more.",
    handler: async (args, ctx) => {
      const parsed = InspectRenderedPageArgsSchema.parse(args);
      return inspectRenderedPage(parsed, ctx.browser);
    },
  },

  validate_structured_data: {
    schema: VALIDATE_STRUCTURED_DATA_SCHEMA,
    zodSchema: ValidateStructuredDataArgsSchema,
    description:
      "Validate JSON-LD structured data on a page: syntax, @context, type detection, missing recommended fields, and contradictions with DOM content.",
    handler: async (args, ctx) => {
      const parsed = ValidateStructuredDataArgsSchema.parse(args);
      return validateStructuredData(parsed, {
        inspectFn: async (url: string) => {
          const result = await inspectRenderedPage(
            { url, userAgentType: "desktop" },
            ctx.browser
          );
          return result;
        },
      });
    },
  },

  check_url_batch_status: {
    schema: CHECK_URL_BATCH_STATUS_SCHEMA,
    zodSchema: CheckUrlBatchStatusArgsSchema,
    description:
      "Check HTTP status of up to 50 URLs in parallel, following redirects and recording response times. Returns per-URL status, redirect hops, and final URLs.",
    handler: async (args, _ctx) => {
      const parsed = CheckUrlBatchStatusArgsSchema.parse(args);
      return checkUrlBatchStatus(parsed);
    },
  },

  measure_core_vitals: {
    schema: MEASURE_CORE_VITALS_SCHEMA,
    zodSchema: MeasureCoreVitalsArgsSchema,
    description:
      "Estimate Core Web Vitals (LCP, CLS, TTFB, DCL, Load) and resource metrics (transfer size, script count) for a URL on mobile or desktop. All values are estimated probes, not lab-grade scores.",
    handler: async (args, ctx) => {
      const parsed = MeasureCoreVitalsArgsSchema.parse(args);
      return measureCoreVitals(parsed, ctx.browser);
    },
  },
};

// ─── OpenAI function-calling definitions ───────────────────────────────────────

/**
 * Returns OpenAI-compatible tool definitions for the given tool names.
 * Pass `allowed` as a subset to restrict which tools agents can call.
 */
export function openAiToolDefs(allowed: string[]) {
  return allowed
    .filter((name) => name in TOOLS)
    .map((name) => {
      const tool = TOOLS[name];
      return {
        type: "function" as const,
        function: {
          name,
          description: tool.description,
          parameters: tool.schema,
        },
      };
    });
}

// ─── Dispatcher ────────────────────────────────────────────────────────────────

const CALL_TIMEOUT_MS = 30_000;

/**
 * Dispatch a tool call by name.
 * - Parses `argsJson` as JSON.
 * - Validates against the tool's Zod schema.
 * - Runs the handler with a 30 s timeout.
 * - On any error, returns `{ error: string }` instead of throwing.
 */
export async function dispatchTool(
  name: string,
  argsJson: string,
  ctx: ToolContext
): Promise<unknown> {
  const tool = TOOLS[name];
  if (!tool) {
    return { error: `Unknown tool: ${name}` };
  }

  // Parse JSON
  let rawArgs: unknown;
  try {
    rawArgs = JSON.parse(argsJson);
  } catch (err: unknown) {
    return {
      error: `Invalid JSON for tool arguments: ${err instanceof Error ? err.message : "parse error"}`,
    };
  }

  // Zod validation
  const parsed = tool.zodSchema.safeParse(rawArgs);
  if (!parsed.success) {
    return {
      error: `Invalid arguments for ${name}: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
    };
  }

  // Execute with timeout
  const timeoutPromise = new Promise<{ error: string }>((resolve) =>
    setTimeout(() => resolve({ error: `Tool ${name} timed out after ${CALL_TIMEOUT_MS / 1000}s` }), CALL_TIMEOUT_MS)
  );

  const handlerPromise = tool.handler(parsed.data, ctx).catch((err: unknown) => ({
    error: err instanceof Error ? err.message : "Tool handler threw an unexpected error",
  }));

  return Promise.race([handlerPromise, timeoutPromise]);
}
