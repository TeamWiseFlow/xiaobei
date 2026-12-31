import { createHash } from "node:crypto";
import { getAwadaRuntime } from "./runtime.js";
import type { InboundEvent } from "./redis-types.js";
import { parseAwadaJson, type GatewayCredentials, type OperationResult } from "./api.js";
import { observeAwadaOperationResult } from "./operation-results.js";

export function awadaAccountScope(accountId: string, lane: string): string {
  return createHash("sha256")
    .update(JSON.stringify([accountId, lane]))
    .digest("hex")
    .slice(0, 24);
}

function eventStore(accountId: string) {
  return getAwadaRuntime().state.openKeyedStore<{ event: InboundEvent; configuredLane: string }>({
    namespace: `events-${awadaAccountScope(accountId, "")}`,
    maxEntries: 2000,
  });
}

/** System events remain inspectable without becoming user turns or triggering an LLM. */
export async function recordAwadaSystemEvent(
  accountId: string,
  event: InboundEvent,
  configuredLane = event.meta.lane ?? "",
  credentials?: GatewayCredentials,
): Promise<void> {
  await eventStore(accountId).register(
    JSON.stringify([event.meta.lane, event.event_id]),
    { event, configuredLane },
    { ttlMs: 7 * 86_400_000 },
  );
  if (
    event.type !== "OPERATION_RESULT" ||
    event.meta.actor_type !== "system" ||
    !credentials ||
    (credentials.lane && credentials.lane !== event.meta.lane)
  )
    return;
  const id = event.meta.operation_id;
  if (!id || (event.correlation_id && event.correlation_id !== id)) return;
  for (const item of event.payload) {
    if (item.type !== "text") continue;
    try {
      const result = parseAwadaJson(item.text) as OperationResult | null;
      if (
        result?.operationId === id &&
        ["queued", "running", "submitted", "succeeded", "failed", "unknown"].includes(result.state)
      )
        observeAwadaOperationResult(credentials, id, result);
    } catch {
      // Keep malformed system events inspectable; never let them settle a customer reply.
    }
  }
}

export async function listAwadaSystemEvents(
  accountId: string,
  lane: string,
  options: {
    type?: string;
    operationId?: string;
    eventId?: string;
    senderId?: string;
    channelId?: string;
    limit?: number;
  } = {},
) {
  const rows = await eventStore(accountId).entries();
  return rows
    .filter((row) => row.value.configuredLane === lane)
    .map((row) => row.value.event)
    .filter(
      (event) =>
        (!options.type || event.type === options.type) &&
        (!options.operationId || event.meta.operation_id === options.operationId) &&
        (!options.eventId ||
          event.event_id === options.eventId ||
          event.correlation_id === options.eventId) &&
        (!options.senderId ||
          (event.type === "MESSAGE_NEW" &&
            event.meta.user_id_external === options.senderId &&
            (!options.channelId ||
              event.meta.channel_id === options.channelId ||
              (event.meta.channel_id === "0" &&
                options.channelId === event.meta.user_id_external)))),
    )
    .sort((a, b) => b.timestamp - a.timestamp)
    .slice(0, Math.min(100, Math.max(1, options.limit ?? 20)));
}
