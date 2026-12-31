"""Shared persistent browser transport and cross-tool fail-first lock."""
import contextlib
import getpass
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

if os.name == 'nt':
    import msvcrt
else:
    import fcntl

sys.path.insert(0, str(Path(__file__).resolve().parents[6] / 'browser/bridge'))
from xiaobei_browser import run_cli

SESSION = 'douyin'
UPLOAD_URL = 'https://creator.douyin.com/creator-micro/content/upload?enter_from=dou_web'
MANAGE_URL = 'https://creator.douyin.com/creator-micro/content/manage'


class PublicationPending(RuntimeError):
    code = 'PUBLISH_PENDING'

    def __init__(self):
        super().__init__('抖音视频提交尚未结案，先用 douyin-publish video resume 或 douyin-publish video verify-code 核查或完成验证；保留当前浏览器')

def video_publish_state_path():
    override = os.environ.get('DOUYIN_VIDEO_PUBLISH_STATE')
    return Path(override).expanduser() if override else Path.home() / '.camoufox-cli/publications/douyin-video.json'


@contextlib.contextmanager
def publish_lock(*, allow_pending_video=False):
    owner = str(os.getuid()) if os.name != 'nt' else hashlib.sha256(getpass.getuser().encode()).hexdigest()[:16]
    path = Path(tempfile.gettempdir()) / f'xiaobei-douyin-publication-{owner}.lock'
    with path.open('a+b') as handle:
        if os.name == 'nt':
            if not path.stat().st_size:
                handle.write(b'\0')
                handle.flush()
            handle.seek(0)
        try:
            if os.name == 'nt':
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            raise RuntimeError('session douyin 正忙,请等待当前操作完成后再试')
        try:
            # A released process lock must not let login/metrics/note close a paused challenge.
            pending_path = video_publish_state_path()
            if not allow_pending_video and pending_path.exists():
                try:
                    state = json.loads(pending_path.read_text('utf-8'))
                    if not isinstance(state, dict) or state.get('session') != SESSION:
                        raise ValueError('invalid publication state')
                except (ValueError, OSError) as exc:
                    raise RuntimeError('抖音视频任务状态损坏，先核查原任务；不关闭其浏览器') from exc
                if state.get('state') in {'submitted', 'awaiting_verification', 'unconfirmed'}:
                    raise PublicationPending()
            yield
        finally:
            if os.name == 'nt':
                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(handle, fcntl.LOCK_UN)

class Browser:
    def __init__(self, headed=False):
        self.headed = headed

    def command(self, *args, timeout=60):
        cmd = ['--session', SESSION, '--persistent', '--json']
        if self.headed:
            cmd.append('--headed')
        result = run_cli(cmd + list(args), timeout=timeout)
        if result.returncode:
            raise RuntimeError(result.stderr.strip() or result.stdout.strip() or 'camoufox-cli failed')
        envelope = json.loads(result.stdout)
        if envelope.get('ok') is False or envelope.get('success') is False:
            raise RuntimeError(str(envelope.get('error', envelope)))
        data = envelope.get('data') if 'data' in envelope else envelope
        return data.get('result') if isinstance(data, dict) and 'result' in data else data

    def eval(self, js):
        return self.command('eval', js)

    def close(self):
        self.command('close', timeout=15)
