#!/usr/bin/env python3
"""阿里云百炼：业务空间 / Token Plan HappyWan 视频，Wan3.0 回退。

直连百炼异步任务端点：
  - POST /services/aigc/video-generation/video-synthesis  → 创建任务，返回 task_id
  - GET  /tasks/{task_id}                                  → 轮询 task_status
  - 成功时 output.video_url 即成片下载地址。

模型候选链：
  - 业务空间 / Token Plan：happywan → wan3.0-video（仅回退兼容当前输入的模型）
  - legacy：happyhorse-1.1-{mode} → happyhorse-1.0-{mode} → wan2.7-{mode}

端点/key 双模式（2026-09 provider 收敛，ds_resolve）：
  - 业务空间（优先）：WORKSPACE_ID + MODELSTUDIO_API_KEY/DASHSCOPE_API_KEY
    → https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/api/v1
  - agent plan：否则 AWK_API_KEY → https://token-plan.cn-beijing.maas.aliyuncs.com/api/v1
  - legacy 兼容：都没有但 MODELSTUDIO/DASHSCOPE 在 → 默认 dashscope.aliyuncs.com
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from pathlib import Path

# aigc_common.py 与本脚本同目录（skills/aigc-video-gen/scripts/）
sys.path.insert(0, str(Path(__file__).resolve().parent))
from aigc_common import (  # noqa: E402
    HttpError,
    TaskFailed,
    die,
    download,
    ensure_safe_output,
    generate,
    get_json,
    log,
    post_json,
    resolve_image,
    resolve_media_url,
    resolve_prev_segment,
)

# ---- 百炼端点与常量 -----------------------------------------------------------

DS_DEFAULT_BASE = "https://dashscope.aliyuncs.com/api/v1"  # legacy 兼容端点
DS_WS_BASE_TEMPLATE = "https://{wsid}.cn-beijing.maas.aliyuncs.com/api/v1"
DS_AGENT_PLAN_BASE = "https://token-plan.cn-beijing.maas.aliyuncs.com/api/v1"
DS_CREATE_PATH = "/services/aigc/video-generation/video-synthesis"
DS_QUERY_PATH = "/tasks/{task_id}"

# 两种套餐共用统一模型，不按 t2v/i2v/r2v 拼接模型 ID。
DS_WS_MODEL_CHAIN = ["happywan", "wan3.0-video"]
DS_PLAN_MODEL_CHAIN = ["happywan", "wan3.0-video"]
WAN3_MODELS = {"wan3.0-video", "wan3.0-video-prime"}
DS_UNIFIED_MODELS = {"happywan"} | WAN3_MODELS
# legacy 默认保留原有每模式候选链；Token Plan 可显式指定旧模型。
# generate() 在 TaskFailed / HttpError 时自动沿链 fallback；--model 显式指定时只用该模型。
DS_MODEL_CHAIN = {
    "t2v": ["happyhorse-1.1-t2v", "happyhorse-1.0-t2v", "wan2.7-t2v"],
    "i2v": ["happyhorse-1.1-i2v", "happyhorse-1.0-i2v", "wan2.7-i2v"],
    "r2v": ["happyhorse-1.1-r2v", "happyhorse-1.0-r2v", "wan2.7-r2v"],
}

DS_POLL_INTERVAL = 15
DS_TIMEOUT = 900
WAN3_RATIOS = {"adaptive", "21:9", "16:9", "4:3", "1:1", "3:4", "9:16"}


def ds_resolve() -> tuple[str, str, str]:
    """解析百炼端点模式。返回 (base, api_key, mode)。

    - 业务空间（优先）：WORKSPACE_ID + MODELSTUDIO_API_KEY/DASHSCOPE_API_KEY
    - agent plan：否则 AWK_API_KEY（token-plan 端点）
    - legacy 兼容：都没有但 MODELSTUDIO/DASHSCOPE 在 → 默认端点（老部署无 AWK_API_KEY 时）
    - 都不可用 → die
    """
    wsid = (os.environ.get("WORKSPACE_ID") or "").strip()
    ws_key = (
        (os.environ.get("MODELSTUDIO_API_KEY") or "").strip()
        or (os.environ.get("DASHSCOPE_API_KEY") or "").strip()
    )
    if wsid and ws_key:
        return DS_WS_BASE_TEMPLATE.format(wsid=wsid), ws_key, "workspace"
    if wsid:
        log("WORKSPACE_ID 已配置但 MODELSTUDIO_API_KEY/DASHSCOPE_API_KEY 缺失，尝试 agent plan")
    awk_key = (os.environ.get("AWK_API_KEY") or "").strip()
    if awk_key:
        return DS_AGENT_PLAN_BASE, awk_key, "agent-plan"
    if ws_key:
        return DS_DEFAULT_BASE, ws_key, "legacy"
    die("百炼视频生成凭据未配置：需 WORKSPACE_ID+MODELSTUDIO_API_KEY/DASHSCOPE_API_KEY（业务空间）或 AWK_API_KEY（agent plan）")

# ---- 百炼视频生成 -------------------------------------------------------------

def references(value) -> list[str]:
    """兼容单个引用和 CLI 的可重复参数。"""
    return [value] if isinstance(value, str) else (value or [])


def ds_mode(args: argparse.Namespace) -> str:
    if any(references(getattr(args, name, None)) for name in ("ref_image", "ref_video", "ref_audio")):
        return "r2v"
    return "i2v" if args.image or args.last_frame or args.prev_segment else "t2v"


def ds_image(value: str, unified: bool) -> str:
    if unified:
        if value.startswith(("data:image/", "oss://")):
            return value
    return resolve_image(value)


def ds_media_url(value: str, kind: str, unified: bool) -> str:
    if unified and value.startswith("oss://"):
        return value
    return resolve_media_url(value, kind)


def ds_build_input(args: argparse.Namespace, model: str) -> dict:
    unified = model in DS_UNIFIED_MODELS
    inp: dict = {"prompt": args.prompt} if args.prompt else {}

    media: list[dict] = []
    if args.image:
        media.append({"type": "first_frame", "url": ds_image(args.image, unified)})
    if args.last_frame:
        media.append({"type": "last_frame", "url": ds_image(args.last_frame, unified)})
    for ref in references(args.ref_image):
        media.append({"type": "reference_image", "url": ds_image(ref, unified)})
    for kind in ("video", "audio"):
        for ref in references(getattr(args, f"ref_{kind}", None)):
            media.append({"type": f"reference_{kind}", "url": ds_media_url(ref, f"ref-{kind}", unified)})
    if media:
        inp["media"] = media
    return inp


def ds_effective_ratio(args: argparse.Namespace, model: str) -> str:
    return "adaptive" if model in DS_UNIFIED_MODELS and (args.image or args.last_frame) else args.ratio


def ds_reference_task_type(args: argparse.Namespace) -> str:
    return args.reference_task_type or ("reference" if ds_mode(args) == "r2v" else "auto")


def ds_submit(model: str, args: argparse.Namespace, api_key: str, base: str) -> str:
    parameters = {
        "resolution": args.resolution.upper(),
        "ratio": ds_effective_ratio(args, model),
        "duration": args.duration,
        "watermark": False,
    }
    if model in DS_UNIFIED_MODELS:
        parameters["audio"] = args.audio
    if model == "happywan":
        parameters["reference_task_type"] = ds_reference_task_type(args)
    payload: dict = {
        "model": model,
        "input": ds_build_input(args, model),
        "parameters": parameters,
    }
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
        "X-DashScope-Async": "enable",
    }
    resp = post_json(f"{base}{DS_CREATE_PATH}", payload, headers, timeout=60)
    task_id = (resp.get("output") or {}).get("task_id")
    if not task_id:
        die(f"dashscope submit: no task id in response: {json.dumps(resp, ensure_ascii=False)}")
    return task_id


def ds_poll(task_id: str, api_key: str, base: str) -> str:
    headers = {"Authorization": f"Bearer {api_key}"}
    url = f"{base}{DS_QUERY_PATH.format(task_id=task_id)}"
    deadline = time.time() + DS_TIMEOUT
    attempt = 0
    while time.time() < deadline:
        attempt += 1
        resp = get_json(url, headers, timeout=30)
        out = resp.get("output") or {}
        status = out.get("task_status", "")
        log(f"dashscope poll #{attempt}: status={status}")
        if status == "SUCCEEDED":
            video_url = out.get("video_url")
            if not video_url:
                die(f"dashscope succeeded but no video_url: {json.dumps(resp, ensure_ascii=False)}")
            return video_url
        if status in {"FAILED", "CANCELED", "UNKNOWN"}:
            raise TaskFailed(
                f"dashscope task {status}: {out.get('code', '')} {out.get('message', '')}"
            )
        time.sleep(DS_POLL_INTERVAL)
    die(f"dashscope timed out after {DS_TIMEOUT}s (task {task_id})")


def ds_validation_error(args: argparse.Namespace, model: str, provider_mode: str) -> str | None:
    """返回输入不兼容的原因，用于提交前校验和筛除不适用的回退模型。"""
    has_frames = bool(args.image or args.last_frame or args.prev_segment)
    refs = {kind: references(getattr(args, f"ref_{kind}", None)) for kind in ("image", "video", "audio")}
    has_ref = any(refs.values())
    if args.image and args.prev_segment:
        return "--prev-segment 与 --image 互斥"
    if model != "happywan" and args.last_frame and not (args.image or args.prev_segment):
        return "该模型 --last-frame 需要 --image 或 --prev-segment"
    if has_frames and has_ref:
        return "首帧/尾帧/首尾帧与参考素材不可混用"

    if model in DS_UNIFIED_MODELS:
        if provider_mode not in ('workspace', 'agent-plan') or (
                provider_mode == 'agent-plan' and model == 'wan3.0-video-prime'):
            return '该端点未登记此模型；HappyWan/Wan3.0 使用业务空间或 Token Plan，wan3.0-video-prime 仅业务空间支持'
        happywan = model == "happywan"
        name = "HappyWan" if happywan else "Wan3.0"
        if not args.prompt and not (has_frames or has_ref):
            return f"{name} 需要提示词或媒体素材"
        prompt_limit = 25000 if happywan else 20000
        if args.prompt and len(args.prompt) > prompt_limit:
            return f"{name} 提示词不能超过{prompt_limit}字符"
        maximum = 45 if happywan else 30
        if args.duration != -1 and not 2 <= args.duration <= maximum:
            return f"{name} --duration 必须为2–{maximum}秒或 -1（智能时长）"
        if args.resolution.upper() not in {"480P", "720P", "1080P"}:
            return f"{name} --resolution 仅支持480P/720P/1080P"
        if args.ratio not in WAN3_RATIOS:
            return f"{name} --ratio 仅支持 adaptive/21:9/16:9/4:3/1:1/3:4/9:16"
        limits = (50, 10, 10) if happywan else (10, 5, 5)
        for kind, limit in zip(("image", "video", "audio"), limits):
            if len(refs[kind]) > limit:
                return f"{name} 参考{kind}数量上限为{limit}"
        image_limit = 30 if happywan else 20
        images = [value for value in (args.image, args.last_frame) if value] + refs["image"]
        for value in images:
            if not value.startswith(("http://", "https://", "data:image/", "oss://")):
                path = Path(value)
                if path.is_file() and path.stat().st_size > image_limit * 1024 * 1024:
                    return f"{name} 图片超过{image_limit}MB：{value}"
        task_type = args.reference_task_type
        if not happywan and task_type:
            return "--reference-task-type 仅支持 HappyWan；Wan3.0 通过提示词识别任务"
        if happywan:
            task_type = ds_reference_task_type(args)
            if task_type == "auto" and has_ref:
                return "HappyWan 参考素材需使用 --reference-task-type reference（默认自动选择）"
            if task_type == "reference" and not has_ref:
                return "HappyWan reference 任务需要 --ref-image/--ref-video/--ref-audio"
            if task_type in {"edit", "extend"}:
                if not refs["video"]:
                    return f"HappyWan {task_type} 任务需要 --ref-video"
                if args.ratio != "adaptive":
                    return f"HappyWan {task_type} 任务需要 --ratio adaptive"
                if task_type == "edit" and args.duration != -1:
                    return "HappyWan edit 任务需要 --duration -1"
                if task_type == "extend" and (refs["image"] or refs["audio"]):
                    return "HappyWan extend 任务仅支持 --ref-video，不可混入图片或音频"
        return None

    if model.startswith("wan3."):
        return "Wan3.0 模型ID应为 wan3.0-video 或 wan3.0-video-prime"
    if model.startswith("happywan"):
        return "当前仅接入 happywan 标准版；不使用 happywan-prime 或 4K/HDR"
    if args.reference_task_type:
        return "--reference-task-type 仅支持 HappyWan"
    if not args.prompt:
        return "HappyHorse/Wan2.7 需要 --prompt"
    if not 3 <= args.duration <= 15:
        return "HappyHorse/Wan2.7 --duration 必须在3–15秒之间"
    if args.resolution.upper() not in {"720P", "1080P"}:
        return "HappyHorse/Wan2.7 --resolution 仅支持720P/1080P"
    if args.last_frame:
        return "HappyHorse/Wan2.7 i2v 仅支持首帧，不支持 --last-frame"
    if refs["video"] or refs["audio"] or len(refs["image"]) > 1:
        return "HappyHorse/Wan2.7 参考模式仅支持一张 --ref-image"
    if not args.audio:
        return "--no-audio 当前仅支持 HappyWan/Wan3.0"
    return None


def ds_validate(args: argparse.Namespace, model: str, provider_mode: str) -> None:
    reason = ds_validation_error(args, model, provider_mode)
    if reason:
        die(f"{model}: {reason}")


def ds_candidates(args: argparse.Namespace, mode: str, provider_mode: str) -> list[str]:
    candidates = [args.model] if args.model else (
        list(DS_WS_MODEL_CHAIN) if provider_mode == "workspace" else
        list(DS_PLAN_MODEL_CHAIN) if provider_mode == 'agent-plan' else list(DS_MODEL_CHAIN[mode])
    )
    ds_validate(args, candidates[0], provider_mode)
    compatible = [candidates[0]]
    for model in candidates[1:]:
        reason = ds_validation_error(args, model, provider_mode)
        if reason:
            log(f"跳过不兼容的回退模型 {model}: {reason}")
        else:
            compatible.append(model)
    return compatible


# ---- 调度 --------------------------------------------------------------------

def run_one(platform: str, model: str, args: argparse.Namespace, api_key: str) -> str:
    """Submit + poll for a single DashScope model. Returns video URL or raises."""
    base = args.provider_base
    task_id = ds_submit(model, args, api_key, base)
    log(f"dashscope task submitted: {task_id} (model={model} base={base})")
    video_url = ds_poll(task_id, api_key, base)
    args.used_model = model
    args.effective_ratio = ds_effective_ratio(args, model)
    return video_url


def cmd_video(args: argparse.Namespace) -> None:
    base, api_key, provider_mode = ds_resolve()
    args.provider_base = base
    mode = ds_mode(args)
    candidates = ds_candidates(args, mode, provider_mode)

    # --prev-segment: 抽取上一段末帧作为本段首帧（人物故事首尾帧对齐）
    resolve_prev_segment(args)

    output_path = ensure_safe_output(args.output)
    output_path.parent.mkdir(parents=True, exist_ok=True)

    log(
        f"platform=dashscope provider={provider_mode} mode={mode} candidates={candidates} "
        f"duration={args.duration}s ratio={args.ratio} resolution={args.resolution}"
    )
    video_url = generate("dashscope", candidates, args, api_key, run_one)
    download(video_url, output_path)

    meta = output_path.with_suffix(".json")
    meta.write_text(
        json.dumps(
            {
                "platform": "dashscope",
                "provider_mode": provider_mode,
                "mode": mode,
                "model_candidates": candidates,
                "model": args.used_model,
                "duration": args.duration,
                "ratio": args.effective_ratio,
                "requested_ratio": args.ratio,
                "resolution": args.resolution,
                "audio": args.audio,
                "reference_task_type": ds_reference_task_type(args) if args.used_model == "happywan" else None,
                "video_url": video_url,
                "file": str(output_path),
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )
    print(f"[done] video saved: {output_path}")
    print(f"[done] metadata:    {meta}")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Aliyun workspace / Token Plan HappyWan video, with Wan3.0 fallback."
    )
    sub = parser.add_subparsers(dest="command")

    # ── 默认子命令：video ──
    p_video = sub.add_parser("video", help="视频生成(默认,可省略 video 子命令)")
    p_video.add_argument("--prompt", default=None, help="画面+音频描述；HappyWan/Wan3.0 传媒体时可省略，其他模型必需")
    p_video.add_argument("--image", default=None, help="首帧图片：URL 或本地路径（→ i2v）")
    p_video.add_argument("--prev-segment", default=None, dest="prev_segment",
                         help="上一段视频本地路径：脚本自动抽取其末帧作为本段首帧（人物故事首尾帧对齐）。与 --image 互斥")
    p_video.add_argument("--last-frame", default=None, dest="last_frame", help="尾帧图片：URL 或本地路径；HappyWan 支持仅尾帧")
    p_video.add_argument("--ref-image", action="append", default=None, dest="ref_image", help="参考图；HappyWan 最多50张，Wan3.0 最多10张，URL / 本地路径")
    p_video.add_argument("--ref-video", action="append", default=None, dest="ref_video", help="参考视频；HappyWan 最多10段，Wan3.0 最多5段；公网 URL / OSS 临时 URL")
    p_video.add_argument("--ref-audio", action="append", default=None, dest="ref_audio", help="参考音频；HappyWan 最多10段，Wan3.0 最多5段；公网 URL / OSS 临时 URL")
    p_video.add_argument("--reference-task-type", choices=["auto", "reference", "edit", "extend"], default=None,
                         help="HappyWan 任务类型；默认按输入选择 auto/reference，编辑或延长需显式指定")
    p_video.add_argument("--no-audio", action="store_false", dest="audio", help="HappyWan/Wan3.0 输出无声视频；默认包含声音")
    p_video.add_argument("--duration", type=int, default=8, help="时长（秒），默认8；HappyWan 为2–45，Wan3.0 为2–30，均支持 -1；其他模型3–15")
    p_video.add_argument("--ratio", default="9:16", help="宽高比，默认 9:16")
    p_video.add_argument("--resolution", default="720P", type=str.upper, choices=["480P", "720P", "1080P"], help="分辨率，默认720P；480P 仅 HappyWan/Wan3.0 支持")
    p_video.add_argument("--model", default=None, help="指定模型 id（关闭候选链 fallback）")
    p_video.add_argument("--output", required=True, help="输出 MP4 路径（相对工作区，须在 output_videos/tmp/fragments/artifacts 或 <platform>/outputs/ 下）")

    return parser


def main() -> None:
    parser = build_parser()

    # 向后兼容：无子命令时，把全部 argv 当成 video 子命令的参数
    argv = sys.argv[1:]
    if not argv or argv[0].startswith("-"):
        argv = ["video"] + argv

    args = parser.parse_args(argv)
    cmd_video(args)


if __name__ == "__main__":
    main()
