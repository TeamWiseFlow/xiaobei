#!/usr/bin/env python3
"""Publish one note through the local Creator HTTP client."""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import re
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
from creator_session import CreatorSessionMissing, creator_api, observe  # noqa: E402
from apis.xhs_readiness import VideoReadinessError  # noqa: E402
from apis.xhs_submission import NoteSubmissionError  # noqa: E402
from verify_publication import verify_with_api  # noqa: E402
sys.path.insert(0, str(Path(__file__).resolve().parents[4] / "_shared"))
from publish_text import PublishTextError, read_publish_text  # noqa: E402
from video_version import verified_video  # noqa: E402

SUBMISSION_RECOVERY = (
    "先用 xhs-engagement list 核查；列表可能滞后，未查到也不要自动重发。"
    "仍不确定时请用户在 App 确认并提供链接，确认成功后按实际发布日补录 published-track"
)


def _note_id(response: dict) -> str:
    data = response.get("data") or {}
    for source in (data, response):
        if isinstance(source, dict):
            for key in ("note_id", "noteId", "id"):
                value = source.get(key)
                if value:
                    return str(value)
    return ""


def publish(args, body: str, topics: list[dict]) -> dict:
    note_info = {
        "title": args.title,
        "desc": body,
        "media_type": args.mode,
        "type": 1 if args.private else 0,
        "topics": [topic["name"] for topic in topics],
        "ai_declaration": args.ai_declaration,
        "original_declaration": args.original,
    }
    if args.mode == "image":
        note_info["images"] = args.images
    else:
        note_info["video"] = args.video
        if args.cover:
            note_info["cover"] = args.cover

    success, message, response = False, '', None
    verification, session_error = None, None
    try:
        with creator_api() as api:
            success, message, response = api.post_note(note_info)
            if success and (submitted_id := _note_id(response if isinstance(response, dict) else {})):
                # Keep the same locked account/client throughout submission and observation.
                verification = verify_with_api(api, submitted_id)
    except CreatorSessionMissing:
        raise
    except VideoReadinessError as exc:
        progress = getattr(exc, 'submission', {'stage': 'readiness', 'submission_attempted': False,
                                             'media_uploaded': True})
        observe("publish", "not_submitted", reason=exc.readiness.get('reason', 'pending'), **progress)
        return {"ok": False, "error": "VIDEO_READINESS_UNCONFIRMED", "accepted": False,
                **progress, "readiness": exc.readiness,
                "message": "媒体已上传，但转码状态未确认；尚未提交笔记，先处理查询错误或等待转码"}
    except NoteSubmissionError as exc:
        pending = exc.progress['submission_attempted']
        observe('publish', 'unknown' if pending else 'not_submitted', error=exc.code, **exc.progress)
        return {'ok': False, 'error': exc.code, **exc.progress,
                'accepted': None if pending else False, 'id_resolved': False,
                'message': (f'提交结果待核实；{SUBMISSION_RECOVERY}。' if pending
                            else '尚未提交笔记；按错误修正后可在原发布授权内继续，无需用户重复固定口令。')
                           + str(exc)[:160]}
    except Exception as exc:
        if success and _note_id(response if isinstance(response, dict) else {}):
            # A local session-save failure cannot undo known platform acceptance.
            session_error = type(exc).__name__
        else:
            observe("publish", "unknown", error_type=type(exc).__name__)
            return {
                "ok": False,
                "error": "SUBMISSION_UNKNOWN",
                "stage": "unknown", "submission_attempted": None, "accepted": None,
                "message": f"提交结果不确定，平台可能已收单。{SUBMISSION_RECOVERY}。错误：{str(exc)[:160]}",
            }

    code = response.get("code") if isinstance(response, dict) else None
    progress = ((response.get('_xiaobei_publication') or {}) if isinstance(response, dict) else {})
    if not success:
        observe("publish", "rejected", code=code, **progress)
        return {
            "ok": False,
            "error": "PUBLISH_REJECTED",
            "accepted": False,
            "submission_attempted": True,
            **progress,
            "code": code,
            "message": message,
        }
    note_id = _note_id(response if isinstance(response, dict) else {})
    if not note_id:
        observe("publish", "unconfirmed", **progress)
        return {
            "ok": False,
            "error": "SUBMISSION_UNCONFIRMED",
            "accepted": True, "submission_attempted": True, "id_resolved": False, "public": None, "playable": None,
            **progress,
            "message": f"平台返回成功但未给出笔记 ID。{SUBMISSION_RECOVERY}",
        }
    observe("publish", "ok", **progress)
    if verification is None:
        verification = {'method': 'creator_posted_notes', 'state': 'query_failed',
                        'attempts': 0, 'observed': {}, 'latency_ms': 0}
    if session_error:
        verification['session_error'] = session_error
    if verification['state'] == 'listed':
        receipt_message = "平台已接受，Creator 作品列表已查到该 ID；无需重发。公开可见与可播放状态尚未独立核实"
    else:
        receipt_message = "平台已接受并返回作品 ID；列表暂未核实，不改变提交成功结果，无需重发"
    if (progress.get('readiness') or {}).get('reason') == 'auth_unavailable':
        receipt_message += "。转码查询缺少 PC 网页认证，工具未核实可播放状态；无需因此重新登录 Creator。"
    return {
        "ok": True,
        "accepted": True,
        "submission_attempted": True,
        "status": "submitted",
        "message": receipt_message,
        "id_resolved": True,
        "visibility_requested": "private" if args.private else "public",
        "public": None,
        "playable": None,
        **progress,
        "verification": verification,
        "note_id": note_id,
        "url": f"https://www.xiaohongshu.com/explore/{note_id}",
    }


BOM = "\uFEFF"
TOPIC_RE = re.compile(r"#([^\[\]#\s" + BOM + r"]+)(\[话题\]#)?")


def normalize_body_newlines(body: str) -> str:
    return body.replace("\\r\\n", "\n").replace("\\n", "\n")


def extract_topics(body: str, extra_topics: list[str] | None = None) -> list[dict]:
    names: list[str] = []
    for match in re.finditer(r"#([^#\s\[\]]+)(?:\[话题\]#)?", body):
        name = match.group(1)
        if name not in names:
            names.append(name)
    for raw in extra_topics or []:
        name = raw.strip().lstrip("#")
        if name and name not in names:
            names.append(name)
    return [{"name": name} for name in names]


def rewrite_topics_in_body(body: str, topics: list[dict]) -> str:
    names = {topic["name"] for topic in topics}
    return TOPIC_RE.sub(
        lambda match: (
            f"{BOM}#{match.group(1)}[话题]#{BOM}"
            if not match.group(2) and match.group(1) in names else match.group(0)
        ),
        body,
    )


def emit(value: dict) -> None:
    print(json.dumps(value, ensure_ascii=False))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="发布小红书 Creator 笔记")
    parser.add_argument("--mode", required=True, choices=["image", "video"])
    parser.add_argument("--title", required=True)
    parser.add_argument("--body", required=True, help="正文文字或 @UTF-8正文文件路径")
    parser.add_argument("--images", nargs="+")
    parser.add_argument("--video")
    parser.add_argument("--video-approval", help="video-edit confirm-preview 生成的确认记录")
    parser.add_argument("--cover")
    parser.add_argument("--topics", nargs="*")
    parser.add_argument("--private", action="store_true")
    parser.add_argument("--ai-declaration", action="store_true",
                        help="声明笔记含 AI 合成内容")
    parser.add_argument("--original", action="store_true", help="声明原创内容")
    args = parser.parse_args(argv)
    try:
        body = read_publish_text(args.body)
    except PublishTextError as exc:
        emit({"ok": False, "error": "BODY_FILE_INVALID", "message": str(exc)})
        return 1
    if not args.body.startswith('@'):
        body = normalize_body_newlines(body)
    if not args.title.strip() or len(args.title) > 20:
        emit({"ok": False, "error": "TITLE_INVALID", "message": "标题须为 1–20 字"})
        return 1
    if not body.strip() or len(body) > 1000:
        emit({"ok": False, "error": "BODY_INVALID", "message": "正文须为 1–1000 字"})
        return 1
    if args.mode == "image" and not (args.images and 1 <= len(args.images) <= 18):
        emit({"ok": False, "error": "IMAGES_INVALID", "message": "图文需 1–18 张图片"})
        return 1
    if args.mode == "video" and not args.video:
        emit({"ok": False, "error": "VIDEO_REQUIRED", "message": "视频模式需 --video"})
        return 1
    if args.video_approval is not None and args.mode != 'video':
        parser.error('--video-approval 只用于视频发布')
    topics = extract_topics(body, args.topics)
    if len(topics) > 10:
        emit({"ok": False, "error": "TOO_MANY_TOPICS", "message": "最多 10 个话题"})
        return 1
    try:
        with verified_video(args.video, args.video_approval) as (path, confirmation):
            args.video = path
            result = publish(args, rewrite_topics_in_body(body, topics), topics)
        if confirmation is not None:
            result['video_confirmation'] = confirmation
    except CreatorSessionMissing as exc:
        emit({"ok": False, "error": "SESSION_MISSING", "message": str(exc)})
        return 2
    except (ValueError, OSError) as exc:
        emit({'ok': False, 'error': str(exc), 'submission_attempted': False})
        return 1
    emit(result)
    return 0 if result.get("ok") else 1


if __name__ == "__main__":
    sys.exit(main())
