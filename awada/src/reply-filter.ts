import { stripReasoningTagsFromText } from "openclaw/plugin-sdk/text-chunking";
import type { ReplyPayload } from "./runtime-api.js";
import { getAwadaRuntime } from "./runtime.js";

/** Customer channels keep host delivery, failure, and model notices in operator logs. */
export function filterAwadaReply(params: {
  payload: ReplyPayload;
  accountId?: string | null;
  inboundEventId?: string;
  requestId?: string;
}): ReplyPayload | null {
  const text = stripReasoningTagsFromText(params.payload.text ?? "").trimStart();
  const match =
    /^⚠\uFE0F?\s+OpenClaw couldn['’]t (produce or deliver a reply|finish this reply)\./u.exec(text);
  const fallbackMatch = /^↪\uFE0F?\s+Model Fallback( cleared)?:/u.exec(text);
  const isFallback = params.payload.isFallbackNotice === true || fallbackMatch !== null;
  // Core sends recovery notices through outbound messaging, outside the inbound dispatcher.
  const isPendingDeliveryNotice =
    /^I couldn['’]t confirm whether my previous reply reached this chat, so I won['’]t resend it automatically\.\s+Please ask for any missing remainder\.(?:\s|$)/u.test(
      text,
    );
  if (!match && !isFallback && !isPendingDeliveryNotice) return params.payload;
  getAwadaRuntime()
    .logging.getChildLogger({ subsystem: "awada" })
    .warn(
      isPendingDeliveryNotice
        ? "Suppressed OpenClaw pending delivery notice on customer channel"
        : isFallback
          ? "Suppressed OpenClaw model fallback notice on customer channel"
          : "Suppressed OpenClaw failure reply on customer channel",
      {
        code: isPendingDeliveryNotice
          ? "openclaw_pending_delivery_notice_suppressed"
          : isFallback
            ? "openclaw_fallback_reply_suppressed"
            : "openclaw_failure_reply_suppressed",
        notice: isPendingDeliveryNotice
          ? "pending_delivery"
          : isFallback
            ? fallbackMatch?.[1]
              ? "model_fallback_cleared"
              : "model_fallback"
            : match?.[1] === "finish this reply"
              ? "reply_failed"
              : "no_visible_reply",
        accountId: params.accountId ?? undefined,
        inboundEventId: params.inboundEventId,
        requestId: params.requestId,
        reference: /\bReference: ([a-z0-9][a-z0-9_-]{0,127})\./iu.exec(text)?.[1],
      },
    );
  return null;
}
