"""Manual login and active-window export for the dedicated Reddit profile."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from urllib.parse import urlparse

from . import state
from .transport import RedditError

sys.path.insert(0, str(Path(__file__).resolve().parents[5] / 'browser/bridge'))
from xiaobei_browser import run_cli

SESSION = 'reddit'


def call(*args):
    proxy = state.proxy()
    if proxy and urlparse(proxy).scheme not in ('http', 'https'):
        raise RedditError('PROXY_INVALID', 'Reddit 浏览器登录需要 HTTP(S) 代理。')
    command = ['--session', SESSION, '--persistent', '--headed', '--json']
    if proxy:
        command.extend(['--proxy', proxy])
    try:
        result = run_cli(command + list(args), timeout=75, check=True)
        output = json.loads(result.stdout)
        if not (output.get('success') is True or output.get('ok') is True or
                args[0] == 'info' and isinstance(output.get('running'), bool)):
            raise ValueError('browser response')
        return output.get('data', output)
    except (OSError, subprocess.SubprocessError, ValueError, TypeError):
        raise RedditError('BROWSER_FAILED', 'Reddit 专用窗口操作失败；检查显示环境与浏览器安装，保留原会话。') from None


def status():
    info = call('info')
    result = {'browser_session': SESSION, 'browser_status': 'not_running',
              'headed': False, 'persistent': False, 'browser_launched': False}
    if not info.get('running'):
        return result
    if info.get('session') != SESSION:
        raise RedditError('BROWSER_FAILED', '浏览器返回的 session 与 Reddit 专用窗口不符。')
    result['headed'] = info.get('headed') is True
    if not result['headed']:
        return {**result, 'browser_status': 'not_headed'}
    identity = call('identity', 'show')
    profile = identity.get('persistent')
    expected = Path.home() / '.camoufox-cli/profiles' / SESSION
    result['persistent'] = isinstance(profile, str) and Path(profile).resolve() == expected.resolve()
    page = call('url')
    url = urlparse(page.get('url', ''))
    result['url'] = f'{url.scheme}://{url.netloc}{url.path}' if url.scheme in ('http', 'https') else None
    result['browser_launched'] = True
    result['browser_status'] = 'ready' if result['persistent'] else 'wrong_profile'
    return result


def require_ready(result):
    if result['browser_status'] != 'ready':
        raise RedditError('BROWSER_FAILED', 'Reddit 专用有头持久窗口未就绪；运行 reddit-hunter login 或检查 login-status。')


def login():
    with state.lock('browser'):
        call('open', 'https://www.reddit.com/login/')
        result = status()
        require_ready(result)
        return {**result, 'awaiting_user_login': True,
                'message': '在此 Reddit 专用窗口完成登录和人工验证；用户确认后执行 reddit-hunter export。窗口已打开不代表已登录。'}


def export(account):
    with state.lock('browser'):
        require_ready(status())
        snapshot = call('eval', '(() => ({origin: location.origin, user_agent: navigator.userAgent}))()').get('result')
        if not isinstance(snapshot, dict) or urlparse(snapshot.get('origin', '')).hostname not in ('reddit.com', 'www.reddit.com'):
            raise RedditError('ORIGIN_MISMATCH', '专用窗口当前页面不属于 Reddit，停止导出。')
        if not isinstance(snapshot.get('user_agent'), str) or not snapshot['user_agent']:
            raise RedditError('BROWSER_FAILED', '未取得当前窗口的浏览器身份。')
        temporary_home = state.home() / 'temporary'
        temporary_home.mkdir(parents=True, exist_ok=True, mode=0o700)
        with tempfile.TemporaryDirectory(dir=temporary_home) as temporary:
            path = Path(temporary) / 'cookies.json'
            call('cookies', 'export', str(path))
            raw = json.loads(path.read_text())
            cookies = raw if isinstance(raw, list) else raw.get('cookies', [])
            require_ready(status())
            api = state.make_api(cookies, snapshot['user_agent'])
            try:
                api.auth.import_reddit_session(api.auth.cookie['reddit_session'], api.session)
                user = state.verify(api, api.session.last_response)
                saved = state.save_api(api, account, user)
            finally:
                api.session.close()
        closed = True
        try:
            call('close')
        except RedditError:
            closed = False
        return {'user': user, 'credential_file': saved, 'browser_session': SESSION,
                'browser_closed': closed, 'message': '会话已保存并通过在线身份校验；日常命令复用此 API 会话。'}
