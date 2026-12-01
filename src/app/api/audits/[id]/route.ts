/**
 * GET /api/audits/:id
 * DELETE /api/audits/:id
 * Plan 09 §GET /api/audits/:id & DELETE /api/audits/:id
 */

import { NextResponse } from "next/server";
import {
  deleteAudit,
  getAudit,
  getPreviousCompletedAudit,
  listEventsSince,
} from "@/db";
import { apiError } from "@/lib/apiResponse";
import { requestCancel } from "@/queue/auditWorker";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  ctx: { params: Promise<{ id: string }> }
) {
  const { id } = await ctx.params;
  const audit = getAudit(id);
  if (!audit) {
    return apiError(404, "Audit not found.", "not_found");
  }

  const previous = getPreviousCompletedAudit(audit.domain, audit.createdAt);
  const inProgress =
    audit.status === "queued" ||
    audit.status === "crawling" ||
    audit.status === "analyzing";
  const allEvents = inProgress ? listEventsSince(id, 0) : [];
  const latestEventId =
    allEvents.length > 0 ? allEvents[allEvents.length - 1].id : 0;
  const recentEvents = allEvents.slice(-200);

  return NextResponse.json(
    { audit, previous, recentEvents, latestEventId },
    { status: 200 }
  );
}

export async function DELETE(
  _req: Request,
  ctx: { params: Promise<{ id: string }> }
) {
  const { id } = await ctx.params;
  const audit = getAudit(id);
  if (!audit) {
    return apiError(404, "Audit not found.", "not_found");
  }

  // Cancel first if queued or running
  if (
    audit.status === "queued" ||
    audit.status === "crawling" ||
    audit.status === "analyzing"
  ) {
    requestCancel(id);
  }

  deleteAudit(id);
  return new NextResponse(null, { status: 204 });
}
