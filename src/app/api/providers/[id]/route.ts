/**
 * DELETE /api/providers/:id
 * Deletes a saved provider preset (and its encrypted API key) from SQLite.
 */

import { NextResponse } from "next/server";
import { deleteProvider } from "@/db";
import { apiError } from "@/lib/apiResponse";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function DELETE(
  _req: Request,
  ctx: { params: Promise<{ id: string }> }
) {
  const { id } = await ctx.params;
  const deleted = deleteProvider(id);
  if (!deleted) {
    return apiError(404, "Provider preset not found.", "not_found");
  }
  return new NextResponse(null, { status: 204 });
}
