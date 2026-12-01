/**
 * validate_structured_data — validates JSON-LD blocks extracted from a page
 * Performs syntax checks, type detection, recommended-field audits, and DOM contradiction checks.
 * Plan 04 §validate_structured_data
 */

import { z } from "zod";
import { guardUrl } from "@/security/urlGuard";
import type { InspectRenderedPageResult, JsonLdBlock } from "./inspectRenderedPage";

// ─── Zod schema ────────────────────────────────────────────────────────────────

export const ValidateStructuredDataArgsSchema = z.object({
  url: z.string().min(1, "url is required"),
});

export type ValidateStructuredDataArgs = z.infer<typeof ValidateStructuredDataArgsSchema>;

// ─── Output types ──────────────────────────────────────────────────────────────

export interface SyntaxError {
  blockIndex: number;
  message: string;
}

export interface MissingFields {
  type: string;
  missingFields: string[];
}

export interface Contradiction {
  field: string;
  jsonLdValue: string;
  domValue: string;
  description: string;
}

export interface ValidateStructuredDataResult {
  blockCount: number;
  validSyntaxCount: number;
  syntaxErrors: SyntaxError[];
  detectedTypes: string[];
  missingRecommendedFields: MissingFields[];
  contradictionsWithDom: Contradiction[];
  error?: string;
}

// ─── Recommended field map ─────────────────────────────────────────────────────

type FieldCheck = { required: string[]; recommended: string[] };

const RECOMMENDED_FIELDS: Record<string, FieldCheck> = {
  Organization: { required: [], recommended: ["url", "logo", "sameAs"] },
  WebSite: { required: [], recommended: ["url", "name"] },
  BreadcrumbList: { required: [], recommended: ["itemListElement"] },
  Article: { required: [], recommended: ["headline", "author", "datePublished"] },
  BlogPosting: { required: [], recommended: ["headline", "author", "datePublished"] },
  Product: { required: [], recommended: ["name", "offers", "aggregateRating"] },
  Offer: { required: [], recommended: ["name", "offers", "aggregateRating"] },
  FAQPage: { required: [], recommended: ["mainEntity"] },
  LocalBusiness: { required: [], recommended: ["name", "address", "telephone"] },
};

// ─── Helpers ───────────────────────────────────────────────────────────────────

function getTypes(block: Record<string, unknown>): string[] {
  const raw = block["@type"];
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.map(String);
  return [String(raw)];
}

function hasSchemaContext(block: Record<string, unknown>): boolean {
  const ctx = block["@context"];
  if (!ctx) return false;
  const str = String(ctx).toLowerCase();
  return str.includes("schema.org");
}

function checkMissingFields(type: string, block: Record<string, unknown>): string[] {
  const spec = RECOMMENDED_FIELDS[type];
  if (!spec) return [];

  const missing: string[] = [];
  for (const field of spec.recommended) {
    if (block[field] === undefined || block[field] === null) {
      missing.push(field);
    }
  }

  // FAQPage: must have ≥2 Questions with acceptedAnswer
  if (type === "FAQPage") {
    const mainEntity = block["mainEntity"];
    if (!Array.isArray(mainEntity) || mainEntity.length < 2) {
      if (!missing.includes("mainEntity")) missing.push("mainEntity (≥2 Questions with acceptedAnswer required)");
    } else {
      const validQuestions = mainEntity.filter(
        (item) =>
          typeof item === "object" &&
          item !== null &&
          (item as Record<string, unknown>)["acceptedAnswer"] !== undefined
      );
      if (validQuestions.length < 2) {
        missing.push("mainEntity.acceptedAnswer (≥2 Questions required)");
      }
    }
  }

  return missing;
}

function normalizeText(str: string): string {
  return str.toLowerCase().trim().replace(/\s+/g, " ");
}

// ─── Main tool function ────────────────────────────────────────────────────────

/**
 * Validates structured data from a page inspection result.
 * Pass `pageResult` if you already have an inspection (from crawl cache);
 * otherwise pass `inspectFn` to run a fresh inspection.
 */
export async function validateStructuredData(
  args: ValidateStructuredDataArgs,
  options: {
    pageResult?: InspectRenderedPageResult;
    inspectFn?: (url: string) => Promise<InspectRenderedPageResult>;
  } = {}
): Promise<ValidateStructuredDataResult> {
  const { url } = args;

  // SSRF guard
  try {
    await guardUrl(url);
  } catch (err: unknown) {
    return {
      blockCount: 0,
      validSyntaxCount: 0,
      syntaxErrors: [],
      detectedTypes: [],
      missingRecommendedFields: [],
      contradictionsWithDom: [],
      error: err instanceof Error ? err.message : "URL rejected",
    };
  }

  // Get page data
  let page: InspectRenderedPageResult | undefined = options.pageResult;
  if (!page && options.inspectFn) {
    try {
      page = await options.inspectFn(url);
    } catch (err: unknown) {
      return {
        blockCount: 0,
        validSyntaxCount: 0,
        syntaxErrors: [],
        detectedTypes: [],
        missingRecommendedFields: [],
        contradictionsWithDom: [],
        error: err instanceof Error ? err.message : "Failed to inspect page",
      };
    }
  }

  if (!page) {
    return {
      blockCount: 0,
      validSyntaxCount: 0,
      syntaxErrors: [],
      detectedTypes: [],
      missingRecommendedFields: [],
      contradictionsWithDom: [],
      error: "No page data available; provide pageResult or inspectFn",
    };
  }

  const rawBlocks: JsonLdBlock[] = page.jsonLdBlocks ?? [];
  const blockCount = rawBlocks.length;
  const syntaxErrors: SyntaxError[] = [];
  const detectedTypes: string[] = [];
  const missingRecommendedFieldsMap = new Map<string, string[]>();
  const contradictionsWithDom: Contradiction[] = [];

  let validSyntaxCount = 0;
  const validBlocks: Record<string, unknown>[] = [];

  // ── Syntax + context check ────────────────────────────────────────────────
  for (let i = 0; i < rawBlocks.length; i++) {
    const block = rawBlocks[i];

    if ("rawParseError" in block) {
      syntaxErrors.push({ blockIndex: i, message: (block as { rawParseError: string }).rawParseError });
      continue;
    }

    const typedBlock = block as Record<string, unknown>;

    if (!hasSchemaContext(typedBlock)) {
      syntaxErrors.push({
        blockIndex: i,
        message: "Missing or non-schema.org @context",
      });
      // Still process for types
    } else {
      validSyntaxCount++;
    }

    validBlocks.push(typedBlock);

    // Collect types
    const types = getTypes(typedBlock);
    for (const t of types) {
      if (!detectedTypes.includes(t)) detectedTypes.push(t);
    }

    // Check missing recommended fields per type
    for (const type of types) {
      const missing = checkMissingFields(type, typedBlock);
      if (missing.length > 0) {
        const existing = missingRecommendedFieldsMap.get(type) ?? [];
        missingRecommendedFieldsMap.set(type, [...existing, ...missing]);
      }
    }

    // ── URL field SSRF safety check ───────────────────────────────────────
    for (const [key, val] of Object.entries(typedBlock)) {
      if (key === "url" || key === "contentUrl" || key === "embedUrl") {
        const urlVal = typeof val === "string" ? val : null;
        if (urlVal) {
          try {
            await guardUrl(urlVal);
          } catch {
            contradictionsWithDom.push({
              field: key,
              jsonLdValue: urlVal,
              domValue: "",
              description: `${key} fails SSRF guard (private/invalid URL)`,
            });
          }
        }
      }
    }
  }

  // ── DOM contradiction checks ──────────────────────────────────────────────
  const pageTitle = page.title ?? "";
  const firstH1 = page.headings.find((h) => h.level === 1)?.text ?? "";

  for (const block of validBlocks) {
    const types = getTypes(block);

    // headline vs <title> / h1
    if ("headline" in block && typeof block.headline === "string") {
      const headline = normalizeText(block.headline);
      const titleNorm = normalizeText(pageTitle);
      const h1Norm = normalizeText(firstH1);

      if (
        titleNorm &&
        !titleNorm.includes(headline) &&
        !headline.includes(titleNorm) &&
        h1Norm &&
        !h1Norm.includes(headline) &&
        !headline.includes(h1Norm)
      ) {
        contradictionsWithDom.push({
          field: "headline",
          jsonLdValue: block.headline,
          domValue: pageTitle,
          description: "JSON-LD headline does not match page <title> or first <h1>",
        });
      }
    }

    // Organization.name vs title brand token
    if (types.includes("Organization") && "name" in block && typeof block.name === "string") {
      const orgName = normalizeText(block.name);
      const titleNorm = normalizeText(pageTitle);
      if (titleNorm && !titleNorm.includes(orgName) && !orgName.includes(titleNorm.split(/[|–—-]/)[0].trim())) {
        contradictionsWithDom.push({
          field: "Organization.name",
          jsonLdValue: block.name,
          domValue: pageTitle,
          description: "Organization.name does not appear in page title brand token",
        });
      }
    }
  }

  const missingRecommendedFields: MissingFields[] = [];
  for (const [type, fields] of missingRecommendedFieldsMap.entries()) {
    // Deduplicate fields
    missingRecommendedFields.push({ type, missingFields: [...new Set(fields)] });
  }

  return {
    blockCount,
    validSyntaxCount,
    syntaxErrors,
    detectedTypes,
    missingRecommendedFields,
    contradictionsWithDom,
  };
}

// ─── JSON Schema ───────────────────────────────────────────────────────────────

export const VALIDATE_STRUCTURED_DATA_SCHEMA = {
  type: "object",
  properties: {
    url: { type: "string", description: "URL whose structured data to validate" },
  },
  required: ["url"],
  additionalProperties: false,
} as const;
