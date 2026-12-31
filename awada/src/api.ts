import { randomUUID } from "node:crypto";
import { awadaSendContext, logAwadaSend, type AwadaSendContext } from "./send-diagnostics.js";
import { awadaCatalogView, awadaKnownAction, awadaTransportAction } from "./action-catalog.js";
import { assertAwadaPublicAction, awadaTranscriptionAction } from "./action-policy.js";
import { awadaDriveSendAction, awadaDriveSendRequest } from "./drive.js";
import {
  awadaOperationResultVersion,
  cachedAwadaOperationResult,
  claimAwadaResultQuery,
  deferAwadaResultQueries,
  isAwadaOperationTerminal,
  observeAwadaOperationResult,
  waitForAwadaOperationUpdate,
} from "./operation-results.js";
import {
  awadaOperationView,
  awadaPublicValue,
  awadaTechnicalText,
  type AwadaCatalogOperation,
} from "./presentation.js";

export const AWADA_API_PATH = "/api/v2/awada";
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
export type GatewayCredentials = { relayBaseUrl: string; awadaKey: string; lane: string };
export type OperationState =
  | "queued"
  | "running"
  | "submitted"
  | "succeeded"
  | "failed"
  | "unknown";
export type OperationReceipt = {
  streamId: string;
  eventId: string;
  operationId?: string;
  state?: OperationState;
};
export type OperationResult = {
  state: OperationState;
  eventId?: string;
  operationId?: string;
  results?: unknown[];
  error?: unknown;
  [key: string]: unknown;
};
export type ProviderOperation = {
  operation: string;
  params?: Record<string, unknown> | unknown[];
  query?: Record<string, unknown>;
  file?: { filename: string; base64: string; contentType?: string };
  request_id?: string;
};

/** Accept existing origin-only settings and full API URLs; never silently use v1. */
export function awadaApiUrl(base: string, endpoint: string, lane?: string): URL {
  const url = new URL(base);
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error("Invalid awada relayBaseUrl");
  }
  let prefix = url.pathname.replace(/\/+$/, "");
  if (/\/api\/v[12]\/awada$/.test(prefix)) prefix = prefix.replace(/\/api\/v[12]\/awada$/, "");
  url.pathname = prefix + AWADA_API_PATH + endpoint;
  if (lane) url.searchParams.set("lane", lane);
  return url;
}

/** Preserve the original JSON token for identifiers beyond the safe integer range. */
export function parseAwadaJson(text: string): unknown {
  return JSON.parse(text, ((_key: string, value: unknown, context?: { source?: string }) => {
    if (typeof value === "number" && Number.isInteger(value) && !Number.isSafeInteger(value)) {
      if (context?.source && /^-?\d+$/.test(context.source)) return context.source;
      throw new Error("Unsafe numeric identifier in awada response");
    }
    return value;
  }) as Parameters<typeof JSON.parse>[1]);
}

export function stringifyAwadaJson(value: unknown): string {
  return JSON.stringify(value, (_key, item) => {
    if (
      typeof item === "number" &&
      (!Number.isFinite(item) || (Number.isInteger(item) && !Number.isSafeInteger(item)))
    ) {
      throw new Error("Pass large awada identifiers as strings");
    }
    return item;
  });
}

export class AwadaApiError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 0,
    public readonly retryAfterMs?: number,
  ) {
    super(`awada ${awadaTechnicalText(code)}: ${awadaTechnicalText(message)}`);
    this.code = awadaTechnicalText(code);
  }
}

export async function awadaRequest<T>(
  credentials: GatewayCredentials,
  endpoint: string,
  options: {
    body?: unknown;
    signal?: AbortSignal;
    timeoutMs?: number;
    query?: Record<string, unknown>;
    public?: boolean;
    diagnostic?: AwadaSendContext;
  } = {},
): Promise<T> {
  const input = options.body as
    | { request_id?: string; meta?: { source_event_id?: string } }
    | undefined;
  const diagnostic =
    options.diagnostic ??
    awadaSendContext(credentials, {
      requestId: typeof input?.request_id === "string" ? input.request_id : undefined,
      inboundEventId:
        typeof input?.meta?.source_event_id === "string" ? input.meta.source_event_id : undefined,
    });
  const method = options.body === undefined ? "GET" : "POST";
  const route = endpoint.startsWith("/operations/")
    ? "/operations/:id"
    : ["/outbound", "/operations", "/inbound", "/capabilities", "/health"].includes(endpoint)
      ? endpoint
      : "<other>";
  const started = performance.now();
  let stage = "request_build";
  let status: number | undefined;
  let relayRequestId: string | null = null;
  let timeout: AbortSignal | undefined;
  try {
    const url = awadaApiUrl(
      credentials.relayBaseUrl,
      endpoint,
      options.public ? undefined : credentials.lane,
    );
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    const body = options.body === undefined ? undefined : stringifyAwadaJson(options.body);
    if (body && Buffer.byteLength(body) > 32 * 1024 * 1024)
      throw new Error("Awada request exceeds 32 MiB");
    timeout = AbortSignal.timeout(options.timeoutMs ?? 30_000);
    stage = "http_fetch";
    if (method === "POST") logAwadaSend("http.start", diagnostic, { endpoint: route, method });
    const res = await fetch(url, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        ...(!options.public ? { "X-OFB-Key": credentials.awadaKey } : {}),
        "Content-Type": "application/json",
      },
      body,
      signal: options.signal ? AbortSignal.any([timeout, options.signal]) : timeout,
    });
    status = res.status;
    relayRequestId = res.headers.get("x-request-id");
    if (method === "POST")
      logAwadaSend("http.response", diagnostic, {
        endpoint: route,
        method,
        status,
        relayRequestId,
        durationMs: Math.round(performance.now() - started),
      });
    stage = "response_read";
    const text = await res.text();
    stage = "response_parse";
    const response = parseAwadaJson(text) as {
      success?: boolean;
      data?: T;
      error?: { code?: string; message?: string };
    };
    stage = "response_validation";
    if (
      !res.ok ||
      response.success !== true ||
      response.data === undefined ||
      response.data === null
    ) {
      const retryAfter = res.headers.get("retry-after");
      const retryAfterMs = retryAfter
        ? /^\d+(?:\.\d+)?$/.test(retryAfter)
          ? Number(retryAfter) * 1000
          : Date.parse(retryAfter) - Date.now()
        : undefined;
      const cooldownMs = Number.isFinite(retryAfterMs) ? Math.max(1000, retryAfterMs!) : 5000;
      if (res.status === 429) deferAwadaResultQueries(credentials, cooldownMs);
      throw new AwadaApiError(
        response.error?.code ?? `HTTP_${res.status}`,
        response.error?.message ?? res.statusText,
        res.status,
        res.status === 429 ? cooldownMs : undefined,
      );
    }
    if (method === "POST")
      logAwadaSend("http.complete", diagnostic, {
        endpoint: route,
        method,
        status,
        relayRequestId,
        durationMs: Math.round(performance.now() - started),
      });
    return response.data;
  } catch (error) {
    // Result waits deliberately cancel GETs when a pushed result wins the race.
    // Keep those cancellations out of send-failure diagnostics.
    if (method === "POST")
      logAwadaSend("http.failed", diagnostic, {
        stage,
        endpoint: route,
        method,
        status,
        relayRequestId,
        durationMs: Math.round(performance.now() - started),
        aborted: Boolean(timeout?.aborted || options.signal?.aborted),
        error,
      });
    throw error;
  }
}

export async function getAwadaCapabilities(
  credentials: GatewayCredentials,
  operation?: string,
  signal?: AbortSignal,
) {
  if (!operation) {
    const remote = await awadaRequest<Record<string, unknown>>(credentials, "/capabilities", {
      signal,
    });
    return awadaCatalogView(credentials, remote);
  }
  assertAwadaPublicAction(operation);
  if (operation === awadaTranscriptionAction.id)
    return awadaOperationView(awadaTranscriptionAction, true);
  if (operation === awadaDriveSendAction.id) return awadaOperationView(awadaDriveSendAction, true);
  const transportAction = awadaTransportAction(credentials, operation);
  assertAwadaPublicAction(transportAction);
  try {
    const remote = await awadaRequest<AwadaCatalogOperation>(
      credentials,
      `/capabilities/${encodeURIComponent(transportAction)}`,
      { signal },
    );
    return awadaOperationView({ ...awadaKnownAction(operation), ...remote }, true);
  } catch (error) {
    const known = awadaKnownAction(operation);
    // Older servers scope discovery to one account. Keep the full contract available;
    // execution support and permissions are always decided by the server.
    if (known && error instanceof AwadaApiError && error.status === 404)
      return awadaOperationView(known, true);
    throw error;
  }
}

export function submitAwadaOperation(
  credentials: GatewayCredentials,
  input: ProviderOperation,
  signal?: AbortSignal,
) {
  if (typeof input.operation !== "string" || !input.operation.trim())
    throw new Error("Invalid Awada action ID");
  assertAwadaPublicAction(input.operation);
  const drive =
    input.operation === awadaDriveSendAction.id ? awadaDriveSendRequest(input.params) : undefined;
  if (drive && (input.file || (input.query && Object.keys(input.query).length)))
    throw new Error("drive.send accepts params only; the file must already exist in the drive");
  const operation = drive?.operation ?? awadaTransportAction(credentials, input.operation);
  if (!drive) assertAwadaPublicAction(operation);
  if (input.operation === awadaTranscriptionAction.id)
    throw new Error("Use transcribeAwadaVoice or awada_api operation voice.transcribe");
  if (input.file && Buffer.from(input.file.base64, "base64").length > MAX_UPLOAD_BYTES) {
    throw new Error("Awada upload exceeds 20 MiB");
  }
  return awadaRequest<OperationReceipt>(credentials, "/operations", {
    body: {
      ...input,
      operation,
      ...(drive ? { params: drive.params } : {}),
      request_id: input.request_id ?? randomUUID(),
    },
    signal,
  });
}

export async function getAwadaOperation(
  credentials: GatewayCredentials,
  id: string,
  signal?: AbortSignal,
) {
  // Explicit result reads refresh the original operation; old cached receipts cannot reconcile it.
  const afterVersion = awadaOperationResultVersion(credentials, id);
  while (true) {
    signal?.throwIfAborted();
    const cached = cachedAwadaOperationResult(credentials, id, afterVersion);
    if (cached && isAwadaOperationTerminal(cached))
      return awadaPublicValue(cached) as OperationResult;
    const delayMs = claimAwadaResultQuery(credentials);
    if (!delayMs) break;
    await waitForAwadaOperationUpdate(credentials, id, delayMs, { signal, afterVersion });
  }
  const readAbort = new AbortController();
  const observerAbort = new AbortController();
  const readSignal = AbortSignal.any([readAbort.signal, ...(signal ? [signal] : [])]);
  const observerSignal = AbortSignal.any([observerAbort.signal, ...(signal ? [signal] : [])]);
  try {
    const result = await Promise.race([
      awadaRequest<OperationResult>(credentials, `/operations/${encodeURIComponent(id)}`, {
        signal: readSignal,
      }).then((result) => {
        const concurrent = cachedAwadaOperationResult(credentials, id, afterVersion);
        const observed = observeAwadaOperationResult(credentials, id, result);
        // A fresh explicit read reports its HTTP result unless a newer terminal event raced it.
        return concurrent && isAwadaOperationTerminal(concurrent) ? observed : result;
      }),
      waitForAwadaOperationUpdate(credentials, id, 30_000, {
        signal: observerSignal,
        terminalOnly: true,
        afterVersion,
      }).then(() => {
        const pushed = cachedAwadaOperationResult(credentials, id, afterVersion);
        if (!pushed || !isAwadaOperationTerminal(pushed))
          throw new Error("Awada result query timed out");
        return pushed;
      }),
    ]);
    return awadaPublicValue(result) as OperationResult;
  } finally {
    readAbort.abort();
    observerAbort.abort();
  }
}

/** Prefer pushed results; sparse reads recover missed events without replaying writes. */
export async function waitForAwadaOperation(
  credentials: GatewayCredentials,
  id: string,
  options: { timeoutMs?: number; signal?: AbortSignal } = {},
) {
  const timeoutMs = options.timeoutMs ?? 30_000;
  if (!Number.isFinite(timeoutMs)) throw new Error("Awada result timeoutMs must be finite");
  if (timeoutMs <= 0) return getAwadaOperation(credentials, id, options.signal);
  const afterVersion =
    cachedAwadaOperationResult(credentials, id)?.state === "unknown"
      ? awadaOperationResultVersion(credentials, id)
      : 0;
  const deadline = Date.now() + timeoutMs;
  let nextQueryAt = Date.now() + Math.min(2000, timeoutMs / 2);
  let intervalMs = 5000;
  let lastResult: OperationResult | undefined;
  while (true) {
    options.signal?.throwIfAborted();
    lastResult = cachedAwadaOperationResult(credentials, id, afterVersion) ?? lastResult;
    if (lastResult && isAwadaOperationTerminal(lastResult))
      return awadaPublicValue(lastResult) as OperationResult;
    if (Date.now() >= deadline)
      return awadaPublicValue(
        lastResult ?? { operationId: id, state: "unknown" },
      ) as OperationResult;
    if (Date.now() < nextQueryAt) {
      await waitForAwadaOperationUpdate(
        credentials,
        id,
        Math.min(nextQueryAt, deadline) - Date.now(),
        { signal: options.signal, afterVersion },
      );
      continue;
    }
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), deadline - Date.now());
    try {
      lastResult = await getAwadaOperation(
        credentials,
        id,
        AbortSignal.any([timeout.signal, ...(options.signal ? [options.signal] : [])]),
      );
    } catch (error) {
      options.signal?.throwIfAborted();
      if (!timeout.signal.aborted && !(error instanceof AwadaApiError && error.status === 429))
        throw error;
      // A throttled GET says nothing about the original write. Keep waiting for its result.
    } finally {
      clearTimeout(timer);
    }
    nextQueryAt = Date.now() + intervalMs;
    intervalMs = Math.min(15_000, intervalMs * 2);
  }
}

export function readAwadaInbound(
  credentials: GatewayCredentials,
  options: { count?: number; block_ms?: number; last_id?: string; signal?: AbortSignal } = {},
) {
  const { signal, ...query } = options;
  return awadaRequest<{ events: Array<{ id: string; event: unknown }>; lastId: string }>(
    credentials,
    "/inbound",
    { query, signal },
  );
}
