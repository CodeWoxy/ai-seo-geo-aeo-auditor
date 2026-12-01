/**
 * POST /api/audits/:id/cancel
 * Plan 09 §POST /api/audits/:id/cancel
 */

import { NextResponse } from "next/server";
import { getAudit } from "@/db";
import { apiError } from "@/lib/apiResponse";
import { requestCancel } from "@/queue/auditWorker";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  _req: Request,
  ctx: { params: Promise<{ id: string }> }
) {
  const { id } = await ctx.params;
  const audit = getAudit(id);
  if (!audit) {
    return apiError(404, "Audit not found.", "not_found");
  }

  // Already finished -> no-op returning current status
  if (
    audit.status === "completed" ||
    audit.status === "failed" ||
    audit.status === "cancelled"
  ) {
    return NextResponse.json({ ok: true, status: audit.status }, { status: 202 });
  }

  requestCancel(id);
  const updated = getAudit(id);

  return NextResponse.json(
    { ok: true, status: updated?.status ?? "cancelled" },
    { status: 202 }
  );
}
