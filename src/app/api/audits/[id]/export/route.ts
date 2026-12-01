/**
 * GET /api/audits/:id/export?format=markdown|json|html
 * Plan 09 §GET /api/audits/:id/export
 */

import { NextResponse } from "next/server";
import { getAudit } from "@/db";
import { renderExport, type ExportFormat } from "@/exporters/reportExporter";
import { apiError } from "@/lib/apiResponse";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_FORMATS = new Set<ExportFormat>(["markdown", "json", "html"]);

export async function GET(
  req: Request,
  ctx: { params: Promise<{ id: string }> }
) {
  const { id } = await ctx.params;
  const { searchParams } = new URL(req.url);
  const format = (searchParams.get("format") ?? "markdown") as ExportFormat;

  if (!ALLOWED_FORMATS.has(format)) {
    return apiError(
      400,
      `Unsupported export format "${format}". Use markdown, json, or html.`,
      "bad_request"
    );
  }

  const audit = getAudit(id);
  if (!audit) {
    return apiError(404, "Audit not found.", "not_found");
  }

  if (audit.status !== "completed") {
    return NextResponse.json(
      { error: "Audit not completed", code: "bad_request" },
      { status: 409 }
    );
  }

  const rendered = renderExport(format, audit);

  return new Response(rendered.body, {
    status: 200,
    headers: {
      "Content-Type": rendered.contentType,
      "Content-Disposition": `attachment; filename="${rendered.filename}"`,
      "Cache-Control": "no-store",
    },
  });
}
