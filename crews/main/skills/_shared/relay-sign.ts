/**
 * relay-sign.ts — client 侧调用 relay sign 服务的统一入口（TS）
 *
 * 平台规则：relay 只计算签名，
 * 实际平台调用由客户端完成。本模块供其他平台的客户端共用。
 * RELAY_BASE_URL + OFB_KEY 由 entrypoint 从 daemon.env 注入。
 *
 * 端点对应 relay 仓 services/sign/。
 */

// 默认指向官方中转 relay（VIP Club 会员默认走我们中转，零配置起手）。
// 仅当用户自建 relay 时才需要在 daemon.env 覆盖 RELAY_BASE_URL。
const RELAY_BASE_URL =
  process.env.RELAY_BASE_URL ?? "https://relay.openclaw-for-business.com";
const OFB_KEY = process.env.OFB_KEY;

function assertOfbKey(): string {
  if (!OFB_KEY) {
    throw new Error(
      "OFB_KEY 未配置。OFB_KEY 是 VIP Club 会员凭证，由 ofb 掌柜签发——请向 ofb 掌柜索取该 key，交由 IT engineer 写入 daemon.env 后重启实例。",
    );
  }
  return OFB_KEY;
}

interface RelayEnvelope<T> {
  success: boolean;
  data: T | null;
  error: string | null;
  meta?: Record<string, unknown>;
}

async function postJson<T>(path: string, body: unknown): Promise<T> {
  const key = assertOfbKey();
  const resp = await fetch(`${RELAY_BASE_URL}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-OFB-Key": key,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const env = (await resp.json()) as RelayEnvelope<T>;
  if (!resp.ok || !env.success) {
    throw new Error(`relay ${path} 失败 (${resp.status}): ${env.error ?? resp.statusText}`);
  }
  return env.data as T;
}

export interface DouyinSignInput {
  queryString: string;
  postData?: string;
  ua?: string;
}

/** Legacy web-detail signature; platform requests stay on the client. */
export async function douyinSign(input: DouyinSignInput): Promise<string> {
  const data = await postJson<{ a_bogus: string }>("/api/v1/sign/douyin", {
    queryString: input.queryString,
    postData: input.postData ?? "",
    ua: input.ua,
  });
  return data.a_bogus;
}

export { RELAY_BASE_URL };
