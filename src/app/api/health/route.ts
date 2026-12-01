/**
 * GET /api/health
 * Plan 09 §GET /api/health
 */

import { NextResponse } from "next/server";
import { readiness } from "@/db";
import { queueStats } from "@/queue/auditWorker";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const dbOk = readiness();
  const stats = queueStats();

  return NextResponse.json(
    {
      ok: dbOk,
      db: dbOk ? "ok" : "error",
      queueActive: stats.active,
    },
    { status: dbOk ? 200 : 503 }
  );
}
