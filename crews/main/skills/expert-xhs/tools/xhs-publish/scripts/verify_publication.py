#!/usr/bin/env python3
"""Observe a submitted note in the Creator list without resubmitting it."""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path
import re
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts'))
from creator_session import creator_api  # noqa: E402

MAX_ATTEMPTS = 3
POLL_INTERVAL = 3
VERIFY_BUDGET = 20
QUERY_TIMEOUT = 5


def _observed(note: dict) -> dict:
    """Retain only list evidence; these fields do not prove public playback."""
    result = {}
    for key in ('tab_status', 'permission_code', 'permission_msg', 'view_count', 'time'):
        value = note.get(key)
        if isinstance(value, (str, int, float)) and not isinstance(value, bool):
            if isinstance(value, float) and not math.isfinite(value):
                continue
            result[key] = value[:240] if isinstance(value, str) else value
    video = note.get('video_info')
    if isinstance(video, dict):
        duration = video.get('duration')
        if (isinstance(duration, (int, float)) and not isinstance(duration, bool)
                and (not isinstance(duration, float) or math.isfinite(duration)) and duration >= 0):
            result['video_duration'] = duration
    cover = note.get('cover')
    if isinstance(cover, dict):
        urls = [cover.get(key) for key in ('url', 'url_default', 'url_pre')]
        cover = any(isinstance(value, str) and value.strip() for value in urls)
    if isinstance(cover, (str, bool)):
        result['cover_present'] = bool(cover.strip()) if isinstance(cover, str) else cover
    return result


def verify_with_api(api, note_id: str) -> dict:
    started = time.monotonic()
    verification = {'method': 'creator_posted_notes', 'state': 'not_observed',
                    'attempts': 0, 'observed': {}}
    try:
        for index in range(MAX_ATTEMPTS):
            remaining = VERIFY_BUDGET - (time.monotonic() - started)
            if remaining <= 0:
                break
            verification['attempts'] += 1
            success, _message, response = api.get_posted_notes_page(
                page=0, timeout=min(QUERY_TIMEOUT, remaining),
            )
            if not success:
                verification['state'] = 'query_failed'
                code = response.get('code') if isinstance(response, dict) else None
                if isinstance(code, (int, str)) and not isinstance(code, bool):
                    verification['code'] = code
                break  # Authentication/rate limits/errors must not be retried here.
            data = response.get('data') if isinstance(response, dict) else None
            notes = data.get('notes') if isinstance(data, dict) else None
            if not isinstance(notes, list) or any(not isinstance(note, dict) for note in notes):
                verification['state'] = 'invalid_response'
                break
            matches = [note for note in notes if str(
                note.get('note_id') or note.get('noteId') or note.get('id') or ''
            ) == note_id]
            if len(matches) > 1:
                verification['state'] = 'ambiguous_response'
                break
            if matches:
                verification.update(state='listed', observed=_observed(matches[0]))
                break
            if index + 1 < MAX_ATTEMPTS:
                time.sleep(min(POLL_INTERVAL, max(0, VERIFY_BUDGET - (time.monotonic() - started))))
    except Exception as exc:
        verification.update(state='query_failed', error_type=type(exc).__name__)
    verification['latency_ms'] = round((time.monotonic() - started) * 1000)
    return verification


def verify_publication(note_id: str) -> dict:
    verification = {'method': 'creator_posted_notes', 'state': 'query_failed',
                    'attempts': 0, 'observed': {}, 'latency_ms': 0}
    try:
        with creator_api() as api:
            verification = verify_with_api(api, note_id)
    except Exception as exc:
        # Session persistence can fail after a successful read; keep its evidence.
        verification['session_error'] = type(exc).__name__
    return verification


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(prog='xhs-publish verify', description='只读核对已提交作品的 Creator 列表记录')
    parser.add_argument('--note-id', required=True, help='发布回执中的真实作品 ID')
    args = parser.parse_args(argv)
    if not re.fullmatch(r'[A-Za-z0-9_-]{1,128}', args.note_id):
        parser.error('--note-id 应为作品 ID，不是链接')
    verification = verify_publication(args.note_id)
    ok = verification['state'] in {'listed', 'not_observed'}
    print(json.dumps({'ok': ok, 'note_id': args.note_id,
                      'url': f'https://www.xiaohongshu.com/explore/{args.note_id}',
                      'public': None, 'playable': None, 'verification': verification,
                      'message': '仅核对当前 Creator 账号的作品列表；未查到不代表未发布，不能据此重发。'
                                 '列表记录、封面、时长和浏览数均不单独证明公开可见或可播放。'},
                     ensure_ascii=False))
    return 0 if ok else 1


if __name__ == '__main__':
    sys.exit(main())
