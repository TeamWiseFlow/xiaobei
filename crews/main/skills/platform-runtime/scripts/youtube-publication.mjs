const idOf = value => typeof value === 'string' && /^[A-Za-z0-9_-]{11}$/.test(value) ? value : undefined;

export function youtubePublicationObserver(parseJson) {
  const state = { stage: 'preparing', submission_attempted: false };
  return {
    state,
    request(input) {
      const url = new URL(input.url);
      if (url.hostname === 'upload.youtube.com') state.stage = 'media_upload';
      if (url.origin !== 'https://studio.youtube.com') return;
      if (url.pathname === '/youtubei/v1/upload/createvideo' && input.method === 'POST') {
        state.stage = 'post_submit';
        state.submission_attempted = true;
      } else if (url.pathname === '/youtubei/v1/video_manager/metadata_update') state.stage = 'metadata_update';
    },
    async response(input, response) {
      const url = new URL(input.url);
      if (url.origin !== 'https://studio.youtube.com' || url.pathname !== '/youtubei/v1/upload/createvideo' || input.method !== 'POST' || response.status !== 200) return;
      let body;
      try { body = await parseJson(response.clone()); } catch { return; }
      const id = idOf(body?.videoId);
      if (id) { state.video_id = id; state.stage = 'post_response'; }
    },
  };
}

export function youtubePublicationFailure(diagnostic) {
  const observation = diagnostic?.detail?.youtube_publication;
  const id = idOf(observation?.video_id);
  const handoff = diagnostic?.code === 'STUDIO_ACTION_REQUIRED'
    || diagnostic?.code === 'RISK_CONTROL' && diagnostic?.detail?.kind === 'studio_handoff';
  if (!id && observation?.submission_attempted === false && handoff)
    return { state: 'awaiting_studio', submission_attempted: false, stage: 'studio_handoff' };
  return { state: id ? 'created' : observation?.submission_attempted === false ? 'failed' : 'unknown',
    submission_attempted: observation?.submission_attempted !== false, stage: observation?.stage || 'unknown',
    ...(id ? { video_id: id, url: 'https://www.youtube.com/watch?v=' + id } : {}) };
}

export function youtubePublicationFlags(result) {
  const publication = result?.publication || {};
  return { created: true, published: publication.source === 'manual_studio_publish', public: result?.status === 'private' ? false : publication.source === 'manual_studio_publish' && publication.visibility === 'public' ? true : null,
    playable: null, metadata_complete: publication.metadata_complete !== false,
    ...(publication.scheduled_at ? { scheduled_at: publication.scheduled_at } : {}) };
}
