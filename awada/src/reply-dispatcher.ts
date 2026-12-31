import { createChannelMessageReplyPipeline } from "openclaw/plugin-sdk/channel-outbound";
import type { ClawdbotConfig, RuntimeEnv } from "./runtime-api.js";
import type { OutboundTarget } from "./redis-types.js";
import { deliverAwadaReply } from "./outbound.js";
import { waitForAwadaOperation } from "./api.js";
import { awadaSendContext, logAwadaSend } from "./send-diagnostics.js";

export type CreateAwadaReplyDispatcherParams = {
  cfg: ClawdbotConfig;
  agentId: string;
  runtime: RuntimeEnv;
  relayBaseUrl: string;
  awadaKey: string;
  lane: string;
  target: OutboundTarget;
  inboundEventId: string;
  accountId?: string;
  getReplySuccessor?: () => string | undefined;
  onReplyCoalesced?: (successorEventId: string) => void;
};

export function formatAwadaReplyRecipient(target: OutboundTarget): string {
  const user = target.user_id_external?.trim() ?? "";
  const channel = target.channel_id?.trim() ?? "";
  return channel ? `${user}[${channel}]` : user || "[unknown-channel]";
}

/** Let core own the same buffered dispatcher, prefix, hooks, and error semantics as Feishu. */
export function createAwadaReplyDispatcher(params: CreateAwadaReplyDispatcherParams) {
  const pipeline = createChannelMessageReplyPipeline({
    cfg: params.cfg,
    agentId: params.agentId,
    channel: "awada",
    accountId: params.accountId,
  });
  const suppressSupersededReply = () => {
    const successor = params.getReplySuccessor?.();
    if (!successor) return false;
    params.onReplyCoalesced?.(successor);
    params.runtime.log(
      `awada: reply coalesced into next turn; account=${params.accountId ?? "default"} inboundEventId=${params.inboundEventId} successorEventId=${successor}`,
    );
    return true;
  };
  let deliveryIndex = 0;
  return {
    dispatcherOptions: {
      responsePrefix: pipeline.responsePrefix,
      responsePrefixContextProvider: pipeline.responsePrefixContextProvider,
    },
    replyOptions: { onModelSelected: pipeline.onModelSelected, disableBlockStreaming: true },
    delivery: {
      observeMessageSent: true as const,
      onError: (error: unknown) => {
        logAwadaSend(
          "reply.failed",
          awadaSendContext(params, {
            inboundEventId: params.inboundEventId,
            accountId: params.accountId,
          }),
          { stage: "reply_dispatch", error },
        );
      },
      preparePayload: (
        payload: Parameters<typeof deliverAwadaReply>[0]["payload"],
        info: { kind: string },
      ) => {
        if (info.kind !== "final") return null;
        if (suppressSupersededReply()) return null;
        return pipeline.transformReplyPayload ? pipeline.transformReplyPayload(payload) : payload;
      },
      deliver: async (
        payload: Parameters<typeof deliverAwadaReply>[0]["payload"],
        info: { kind: string },
      ) => {
        const { getAgentScopedMediaLocalRoots } = await import("openclaw/plugin-sdk/media-runtime");
        // Stable IDs make a repeated accepted HTTP submission safe without replaying unknown writes.
        const messageIds = await deliverAwadaReply({
          ...params,
          shouldSuppressReply: suppressSupersededReply,
          payload,
          mediaLocalRoots: getAgentScopedMediaLocalRoots(params.cfg, params.agentId),
          requestId: `reply-${params.inboundEventId}-${info.kind}-${deliveryIndex++}`,
        });
        return {
          messageIds,
          visibleReplySent: false,
          finalization: Promise.all(
            messageIds.map((id) => waitForAwadaOperation(params, id, { timeoutMs: 120_000 })),
          ).then((results) => {
            const failed = results.find((result) => result.state !== "succeeded");
            if (failed) {
              const error = new Error(
                `Awada execution ${failed.state}; operationIds=${messageIds.join(",")}; inspect operation results before retrying`,
              );
              params.runtime.error(error.message);
              throw error;
            }
            return {
              messageIds,
              visibleReplySent:
                results.length > 0 && results.every((result) => result.state === "succeeded"),
            };
          }),
        };
      },
    },
  };
}
