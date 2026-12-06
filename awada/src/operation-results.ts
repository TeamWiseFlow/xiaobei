import { createHash } from "node:crypto";
import type { GatewayCredentials, OperationResult } from "./api.js";

const RESULT_TTL_MS = 5 * 60_000;
const MAX_RESULTS = 2000;
// Leave half of the default 60RPM budget for sends and other business calls.
const RESULT_QUERY_INTERVAL_MS = 2000;
const results = new Map<string, { result: OperationResult; expiresAt: number; version: number }>();
let resultVersion = 0;
const listeners = new Map<string, Set<() => void>>();
const readBudgets = new Map<string, { nextAt: number; expiresAt: number }>();

function credentialScope(credentials: GatewayCredentials): string {
  const url = new URL(credentials.relayBaseUrl);
  return createHash("sha256")
    .update(JSON.stringify([url.origin, credentials.awadaKey]))
    .digest("hex");
}

function resultKey(credentials: GatewayCredentials, id: string): string {
  const url = new URL(credentials.relayBaseUrl);
  const prefix = url.pathname.replace(/\/+$/, "").replace(/\/api\/v[12]\/awada$/, "");
  return JSON.stringify([credentialScope(credentials), prefix, credentials.lane, id]);
}

export function isAwadaOperationTerminal(result: OperationResult): boolean {
  return ["succeeded", "failed", "unknown"].includes(result.state);
}

export function cachedAwadaOperationResult(
  credentials: GatewayCredentials,
  id: string,
  afterVersion = 0,
): OperationResult | undefined {
  const key = resultKey(credentials, id);
  const cached = results.get(key);
  if (cached && cached.expiresAt <= Date.now()) {
    results.delete(key);
    return undefined;
  }
  return cached && cached.version > afterVersion ? cached.result : undefined;
}

export function awadaOperationResultVersion(credentials: GatewayCredentials, id: string): number {
  cachedAwadaOperationResult(credentials, id); // Discard expired observations first.
  return results.get(resultKey(credentials, id))?.version ?? 0;
}

/** HTTP and durably admitted WS results share the same bounded observation cache. */
export function observeAwadaOperationResult(
  credentials: GatewayCredentials,
  id: string,
  result: OperationResult,
): OperationResult {
  const key = resultKey(credentials, id);
  const previous = cachedAwadaOperationResult(credentials, id);
  if (
    previous &&
    ((previous.state !== "unknown" &&
      isAwadaOperationTerminal(previous) &&
      !isAwadaOperationTerminal(result)) ||
      (typeof previous.updatedAt === "number" &&
        typeof result.updatedAt === "number" &&
        previous.updatedAt > result.updatedAt))
  ) {
    return previous;
  }
  const now = Date.now();
  for (const [entryKey, entry] of results) {
    if (entry.expiresAt <= now) results.delete(entryKey);
  }
  results.delete(key);
  results.set(key, { result, expiresAt: now + RESULT_TTL_MS, version: ++resultVersion });
  while (results.size > MAX_RESULTS) results.delete(results.keys().next().value!);
  for (const notify of listeners.get(key) ?? []) notify();
  return result;
}

/** Wake on a new observation, cancellation, or the next fallback read; retain no idle listeners. */
export function waitForAwadaOperationUpdate(
  credentials: GatewayCredentials,
  id: string,
  timeoutMs: number,
  options: { signal?: AbortSignal; terminalOnly?: boolean; afterVersion?: number } = {},
): Promise<void> {
  const { signal, terminalOnly, afterVersion = 0 } = options;
  signal?.throwIfAborted();
  const cached = cachedAwadaOperationResult(credentials, id, afterVersion);
  if (cached && isAwadaOperationTerminal(cached)) return Promise.resolve();
  const key = resultKey(credentials, id);
  return new Promise<void>((resolve, reject) => {
    const subscriptions = listeners.get(key) ?? new Set<() => void>();
    listeners.set(key, subscriptions);
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      subscriptions.delete(onUpdate);
      if (!subscriptions.size) listeners.delete(key);
    };
    const onAbort = () => {
      cleanup();
      reject(signal?.reason);
    };
    const finish = () => {
      cleanup();
      resolve();
    };
    const onUpdate = () => {
      const latest = cachedAwadaOperationResult(credentials, id, afterVersion);
      if (!terminalOnly || (latest && isAwadaOperationTerminal(latest))) finish();
    };
    const timer = setTimeout(finish, timeoutMs);
    subscriptions.add(onUpdate);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Claim at dispatch time so completed/cancelled waiters never reserve future slots. */
export function claimAwadaResultQuery(credentials: GatewayCredentials): number {
  const now = Date.now();
  for (const [key, budget] of readBudgets) {
    if (budget.expiresAt <= now) readBudgets.delete(key);
  }
  const key = credentialScope(credentials);
  const nextAt = readBudgets.get(key)?.nextAt ?? 0;
  if (nextAt > now) return nextAt - now;
  if (readBudgets.size >= 256 && !readBudgets.has(key))
    readBudgets.delete(readBudgets.keys().next().value!);
  readBudgets.set(key, { nextAt: now + RESULT_QUERY_INTERVAL_MS, expiresAt: now + RESULT_TTL_MS });
  return 0;
}

export function deferAwadaResultQueries(
  credentials: GatewayCredentials,
  retryAfterMs = 5000,
): void {
  const key = credentialScope(credentials);
  const nextAt = Math.max(readBudgets.get(key)?.nextAt ?? 0, Date.now() + retryAfterMs);
  readBudgets.set(key, { nextAt, expiresAt: nextAt + RESULT_TTL_MS });
}
