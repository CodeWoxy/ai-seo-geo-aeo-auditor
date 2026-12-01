/**
 * GET /api/audits/:id/stream — SSE
 * Plan 08 & Plan 09 §GET /api/audits/:id/stream
 */

import { getAudit } from "@/db";
import { apiError } from "@/lib/apiResponse";
import { historySince, subscribe, type AuditEvent } from "@/queue/eventBus";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

const HEARTBEAT_INTERVAL_MS = 15_000;

function formatSseEvent(evt: AuditEvent): string {
  return `id: ${evt.id}\nevent: ${evt.eventType}\ndata: ${JSON.stringify(evt.payload)}\n\n`;
}

export async function GET(
  req: Request,
  ctx: { params: Promise<{ id: string }> }
) {
  const { id } = await ctx.params;
  const audit = getAudit(id);
  if (!audit) {
    return apiError(404, "Audit not found.", "not_found");
  }

  const url = new URL(req.url);
  const rawLastId =
    req.headers.get("last-event-id") ?? url.searchParams.get("lastEventId") ?? "0";
  const parsedLastId = parseInt(rawLastId, 10);
  const lastEventId = Number.isFinite(parsedLastId) && parsedLastId > 0 ? parsedLastId : 0;

  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      let lastSentId = lastEventId;
      let heartbeat: ReturnType<typeof setInterval> | null = null;
      let unsubscribe: (() => void) | null = null;

      const cleanup = () => {
        if (closed) return;
        closed = true;
        if (heartbeat) {
          clearInterval(heartbeat);
          heartbeat = null;
        }
        if (unsubscribe) {
          unsubscribe();
          unsubscribe = null;
        }
        try {
          controller.close();
        } catch {
          // already closed
        }
      };

      const sendEvent = (evt: AuditEvent) => {
        if (closed) return;
        if (evt.id <= lastSentId) return; // dedupe during replay/subscribe handover
        lastSentId = evt.id;
        try {
          controller.enqueue(encoder.encode(formatSseEvent(evt)));
        } catch {
          cleanup();
          return;
        }
        if (evt.eventType === "complete" || evt.eventType === "error") {
          cleanup();
        }
      };

      // Subscribe first so no live event is missed between historySince and subscribe
      unsubscribe = subscribe(id, sendEvent);

      // Replay missed events
      const missed = historySince(id, lastEventId);
      for (const evt of missed) {
        sendEvent(evt);
        if (closed) return;
      }

      // If audit already finished and we didn't see a terminal event (e.g. reconnected after end),
      // close cleanly so the client doesn't hang.
      const current = getAudit(id);
      if (
        current &&
        (current.status === "completed" ||
          current.status === "failed" ||
          current.status === "cancelled")
      ) {
        cleanup();
        return;
      }

      // Heartbeat every 15s (comment, never counted as an event)
      heartbeat = setInterval(() => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(": ping\n\n"));
        } catch {
          cleanup();
        }
      }, HEARTBEAT_INTERVAL_MS);

      req.signal.addEventListener("abort", cleanup);
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
