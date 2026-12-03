import type { GatewayCredentials } from "./api.js";
import { awadaAccountScope } from "./events.js";
import { awadaSubmissionNamespace } from "./ledger.js";
import { getAwadaRuntime } from "./runtime.js";

/** A replacement edge only; accepted sends and execution results remain authoritative. */
export async function recordAwadaReplyCoalesced(params: {
  accountId: string;
  sessionKey: string;
  inboundEventId: string;
  successorEventId: string;
  credentials: GatewayCredentials;
  submissionLane: string;
}): Promise<void> {
  const { accountId, sessionKey, inboundEventId, successorEventId, credentials } = params;
  const store = getAwadaRuntime().state.openKeyedStore({
    namespace: "reply-coalescing",
    maxEntries: 5000,
  });
  await store.register(
    JSON.stringify([accountId, sessionKey, inboundEventId]),
    {
      version: 1,
      accountId,
      sessionKey,
      inboundEventId,
      successorEventId,
      lane: credentials.lane,
      // Outbound submissions use the configured account lane; inbound events may name it explicitly.
      submissionNamespace: awadaSubmissionNamespace({
        ...credentials,
        lane: params.submissionLane,
      }),
      eventNamespace: `events-${awadaAccountScope(accountId, "")}`,
      recordedAt: Date.now(),
    },
    { ttlMs: 7 * 86_400_000 },
  );
}
