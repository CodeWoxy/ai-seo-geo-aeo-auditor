/**
 * src/queue/eventBus.ts
 * In-process SSE fan-out over the audit_events table.
 * Single-instance server is a stated constraint (one serialized worker),
 * so no cross-process pub/sub is needed in v1.
 * Plan 08 §eventBus.ts
 */

import { listEventsSince, type AuditEventOut } from "@/db";

export type AuditEvent = AuditEventOut;

type Listener = (event: AuditEvent) => void;

const globalForBus = globalThis as unknown as {
  __seoAuditorEventBus?: Map<string, Set<Listener>>;
};

const listenersByAudit: Map<string, Set<Listener>> =
  globalForBus.__seoAuditorEventBus ?? new Map<string, Set<Listener>>();

if (process.env.NODE_ENV !== "production") {
  globalForBus.__seoAuditorEventBus = listenersByAudit;
}

/**
 * Subscribe to live events for a given auditId.
 * Returns an unsubscribe function.
 */
export function subscribe(auditId: string, fn: Listener): () => void {
  let set = listenersByAudit.get(auditId);
  if (!set) {
    set = new Set<Listener>();
    listenersByAudit.set(auditId, set);
  }
  set.add(fn);

  return () => {
    const current = listenersByAudit.get(auditId);
    if (!current) return;
    current.delete(fn);
    if (current.size === 0) {
      listenersByAudit.delete(auditId);
    }
  };
}

/**
 * Fan-out a persisted AuditEvent to all active subscribers for `auditId`.
 */
export function publish(auditId: string, event: AuditEvent): void {
  const set = listenersByAudit.get(auditId);
  if (!set || set.size === 0) return;

  for (const fn of set) {
    try {
      fn(event);
    } catch {
      // Never let a disconnected SSE subscriber break the worker
    }
  }
}

/**
 * Read missed events from SQLite for `Last-Event-ID` replay.
 */
export function historySince(auditId: string, lastEventId: number): AuditEvent[] {
  return listEventsSince(auditId, lastEventId);
}
