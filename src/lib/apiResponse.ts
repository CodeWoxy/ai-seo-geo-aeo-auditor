/**
 * src/lib/apiResponse.ts
 * Shared HTTP JSON error helper and Zod body parser for API routes.
 * Plan 09 §Global error shape & Route module conventions
 */

import { NextResponse } from "next/server";
import type { ZodType, ZodTypeDef } from "zod";

export type ApiErrorCode =
  | "bad_request"
  | "not_found"
  | "unsafe_url"
  | "provider_error"
  | "internal";

export function apiError(
  status: number,
  error: string,
  code: ApiErrorCode
): NextResponse {
  return NextResponse.json({ error, code }, { status });
}

export async function parseJsonBody<T>(
  req: Request,
  schema: ZodType<T, ZodTypeDef, unknown>
): Promise<{ ok: true; data: T } | { ok: false; response: NextResponse }> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return {
      ok: false,
      response: apiError(400, "Malformed JSON request body.", "bad_request"),
    };
  }

  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const path = first?.path?.length ? `${first.path.join(".")}: ` : "";
    const msg = first ? `${path}${first.message}` : "Invalid request body.";
    return {
      ok: false,
      response: apiError(400, msg, "bad_request"),
    };
  }

  return { ok: true, data: parsed.data };
}
