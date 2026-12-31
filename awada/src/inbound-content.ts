import type { InboundEvent } from "./redis-types.js";

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** Recover known callback content without promoting arbitrary metadata or file paths to media. */
export function resolveAwadaInboundContent(event: InboundEvent): {
  text: string;
  notices: string[];
  unresolved: boolean;
} {
  const parts = event.payload
    .filter((item) => item.type === "text")
    .map((item) => (item.type === "text" ? item.text : ""));
  const notices: string[] = [];
  let unresolved = false;
  for (const item of event.payload) {
    if (item.type !== "provider") continue;
    if (event.meta.platform !== "worktool") {
      unresolved = true;
      continue;
    }
    const raw = record(item.data);
    const details = event.meta.provider_raw;
    const spoken =
      text(raw?.spoken) ||
      text(details?.spoken) ||
      text(raw?.rawSpoken) ||
      text(details?.rawSpoken);
    if (spoken && !parts.some((part) => part.trim() === spoken)) parts.push(spoken);
    const kind = String(raw?.textType ?? details?.textType ?? item.provider_type);
    if (kind === "9") {
      const name = text(raw?.fileName) || text(details?.fileName);
      if (!event.payload.some((part) => part.type === "file"))
        notices.push(
          `[收到文件${name ? `：${JSON.stringify(name)}` : ""}。附件内容暂不可用；文件引用不代表本机已有附件。需要内容时请客户重新发送可读取的附件或粘贴文字，不要根据文件名推断内容。]`,
        );
    } else if (!["0", "1", "3", "15"].includes(kind) || !spoken) {
      // Captions on images, videos, cards, etc. do not stand in for their full content.
      unresolved = true;
    }
  }
  return { text: parts.join("\n").trim(), notices, unresolved };
}
