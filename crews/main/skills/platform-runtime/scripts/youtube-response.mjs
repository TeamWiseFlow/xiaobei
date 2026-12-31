// A reauth URL is an API continuation, not evidence of a visible password prompt.
// Stop before media submission and let the caller hand control to Studio.
export async function checkYoutubeStudioResponse(input, response, RuntimeError, parseJson) {
  const url = new URL(input.url);
  if (url.origin !== 'https://studio.youtube.com' || url.pathname !== '/youtubei/v1/security/get_web_reauth_url'
      || input.method !== 'POST' || response.status !== 200) return;
  let body;
  try { body = await parseJson(response.clone()); } catch { return; }
  if (!body?.encodedReauthProofToken && body?.webReauthUrl) {
    throw new RuntimeError('RISK_CONTROL', '发布 API 未取得 Studio 操作凭据；请在原专属窗口继续，页面是否要求验证以实际显示为准',
      { detail: { kind: 'studio_handoff' } });
  }
}

// 分轨下载每段都必须完整，防止 CDN 返回短片段或错误页后仍保存为媒体。
export async function checkYoutubeMediaResponse(input, response, RuntimeError) {
  const url = new URL(input.url);
  if (!/(^|\.)googlevideo\.com$/.test(url.hostname) || !response.ok) return;
  const range = /^(\d+)-(\d+)$/.exec(url.searchParams.get('range') || '');
  if (!range) return;
  const expected = Number(range[2]) - Number(range[1]) + 1;
  if (!Number.isSafeInteger(expected) || expected < 1 || expected > 10 * 1024 * 1024) {
    throw new RuntimeError('UPSTREAM', 'YouTube 媒体分段范围无效');
  }
  const type = response.headers.get('content-type') || '';
  if (/text\/|json|xml/i.test(type)) throw new RuntimeError('UPSTREAM', 'YouTube 媒体分段返回了错误页');
  const size = (await response.clone().arrayBuffer()).byteLength;
  if (size !== expected) throw new RuntimeError('UPSTREAM', 'YouTube 媒体分段不完整，停止下载', { detail: { expected_bytes: expected, actual_bytes: size } });
}
