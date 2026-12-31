import { createHash, randomUUID } from "node:crypto";
import { tryGetAwadaRuntime } from "./runtime.js";

type Credentials = { relayBaseUrl: string; lane: string; awadaKey: string };
export type AwadaSendContext = Record<string, string>;
type SendEvent =
  | "submission.start"
  | "submission.registered"
  | "submission.ready"
  | "submission.reused"
  | "submission.accepted"
  | "submission.persisted"
  | "submission.failed"
  | "http.start"
  | "http.response"
  | "http.complete"
  | "http.failed"
  | "outbound.failed"
  | "reply.failed";
type Details = {
  stage?: string;
  endpoint?: string;
  method?: "GET" | "POST";
  durationMs?: number;
  status?: number;
  aborted?: boolean;
  receiptReceived?: boolean;
  relayRequestId?: unknown;
  eventId?: unknown;
  operationId?: unknown;
  streamId?: unknown;
  error?: unknown;
};
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const uuid = "[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}";
const opaqueId = new RegExp(
  `^(?:(?:evt_)?${uuid}|reply-evt_${uuid}-(?:final|block|tool)-\\d+-\\d+|tool-[a-f0-9]{64}|delivery-${uuid}-\\d+-\\d+)$`,
  "i",
);

/** Unknown IDs can contain customer input. Preserve correlation using a fingerprint. */
function identity(fields: Record<string, unknown>, key: string, value: unknown): void {
  if (typeof value !== "string" || !value) return;
  if (value.length <= 200 && opaqueId.test(value)) fields[key] = value;
  else fields[`${key}Fp`] = hash(value).slice(0, 24);
}

export function awadaSendContext(
  credentials: Credentials,
  ids: { requestId?: string; inboundEventId?: string; accountId?: string } = {},
): AwadaSendContext {
  const fields: Record<string, unknown> = { attemptId: randomUUID() };
  fields.scopeFp = hash(
    JSON.stringify([credentials.relayBaseUrl, credentials.lane, credentials.awadaKey]),
  ).slice(0, 24);
  fields.keyFp = hash(credentials.awadaKey).slice(0, 16);
  fields.laneFp = hash(credentials.lane).slice(0, 16);
  identity(fields, "requestId", ids.requestId);
  identity(fields, "inboundEventId", ids.inboundEventId);
  if (ids.accountId) {
    if (/^[a-z][a-z0-9-]{0,63}$/i.test(ids.accountId)) fields.accountId = ids.accountId;
    else fields.accountFp = hash(ids.accountId).slice(0, 24);
  }
  return fields as AwadaSendContext;
}

/** Retain bounded error causes/codes, never exception messages, stacks or request data. */
function errorChain(error: unknown): Record<string, unknown>[] {
  const queue = [error];
  const seen = new Set<unknown>();
  const result: Record<string, unknown>[] = [];
  while (queue.length && result.length < 6) {
    const current = queue.shift();
    if (!current || typeof current !== "object" || seen.has(current)) continue;
    seen.add(current);
    const e = current as Record<string, unknown>;
    const item: Record<string, unknown> = {};
    if (typeof e.name === "string" && /^[A-Za-z]{1,48}Error$|^Error$/.test(e.name))
      item.name = e.name;
    const code = typeof e.code === "string" ? e.code.toUpperCase() : "";
    if (/^[A-Z][A-Z0-9_]{1,63}$/.test(code) && !/^(?:OFB|AWD|OSBI)_/.test(code)) item.code = code;
    if (typeof e.errno === "number" && Number.isFinite(e.errno)) item.errno = e.errno;
    if (
      typeof e.syscall === "string" &&
      /^(?:getaddrinfo|connect|read|write|open|send|recv)$/.test(e.syscall)
    )
      item.syscall = e.syscall;
    result.push(item);
    if (e.cause) queue.push(e.cause);
    if (Array.isArray(e.errors)) queue.push(...e.errors.slice(0, 6));
  }
  return result;
}

/** Diagnostics are observational: a logger failure must not affect a send or its receipt. */
export function logAwadaSend(
  event: SendEvent,
  context: AwadaSendContext,
  details: Details = {},
): void {
  try {
    const { error, relayRequestId, eventId, operationId, streamId } = details;
    const fields: Record<string, unknown> = {
      schema: "awada.client.send.v1",
      event,
      ...context,
    };
    for (const key of [
      "stage",
      "endpoint",
      "method",
      "durationMs",
      "status",
      "aborted",
      "receiptReceived",
    ] as const)
      if (details[key] !== undefined) fields[key] = details[key];
    identity(fields, "relayRequestId", relayRequestId);
    identity(fields, "eventId", eventId);
    identity(fields, "operationId", operationId);
    if (typeof streamId === "string" && /^\d{1,18}-\d{1,12}$/.test(streamId))
      fields.streamId = streamId;
    if (error !== undefined) fields.errorChain = errorChain(error);
    // Keep this small diagnostic stream even when the global file level is warn.
    const logger = tryGetAwadaRuntime()?.logging.getChildLogger(
      { subsystem: "awada/send" },
      { level: "info" },
    );
    logger?.[event.endsWith("failed") ? "error" : "info"](`awada send ${event}`, fields);
  } catch {
    /* Logging never changes delivery behavior. */
  }
}
