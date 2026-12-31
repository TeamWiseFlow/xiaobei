"""Persist the browser-exported Reddit HTTP session under OpenClaw state."""
from contextlib import contextmanager
import http.cookiejar
from html.parser import HTMLParser
import json
import os
from pathlib import Path
import re
import tempfile
import time
from urllib.parse import urlparse

from .auth import RedditAuth
from .client import RedditAPI
from .transport import RedditError


def home():
    return Path(os.environ.get('REDDIT_API_HOME', Path.home() / '.openclaw/logins/reddit')).expanduser()


def account_name(value):
    if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_-]{0,63}', value):
        raise RedditError('USAGE', '--account 只能使用字母、数字、下划线和连字符。')
    return value


def proxy():
    for key in ('PLATFORM_API_REDDIT_PROXY', 'PLATFORM_API_PROXY'):
        if key in os.environ:
            value = os.environ[key]
            break
    else:
        try:
            config = json.loads(Path(os.environ.get('CAMOUFOX_CLI_CONFIG', Path.home() / '.camoufox-cli/config.json')).read_text())
            value = config.get('sessions', {}).get('reddit', {}).get('proxy', config.get('default', {}).get('proxy'))
        except (OSError, ValueError, TypeError, AttributeError):
            value = None
    if not value:
        return None
    parsed = urlparse(value)
    if parsed.scheme not in ('http', 'https', 'socks4', 'socks5', 'socks5h') or not parsed.hostname:
        raise RedditError('PROXY_INVALID', 'Reddit 代理地址或协议无效。')
    return value


@contextmanager
def lock(name):
    directory = home() / 'locks'
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    target = directory / name
    try:
        target.mkdir(mode=0o700)
    except FileExistsError:
        raise RedditError('BUSY', 'Reddit 同一账号或登录窗口正被其他命令使用。') from None
    try:
        yield
    finally:
        target.rmdir()


def credential_path(account):
    return home() / (account_name(account) + '.json')


def read_state(account):
    try:
        data = json.loads(credential_path(account).read_text())
    except FileNotFoundError:
        raise RedditError('AUTH_REQUIRED', '尚未保存 Reddit 会话；先运行 reddit-hunter login，再由用户确认后 export。', 2) from None
    except (OSError, ValueError):
        raise RedditError('AUTH_REQUIRED', 'Reddit 会话文件不可用；重新执行 login/export。', 2) from None
    if not isinstance(data, dict) or data.get('version') != 1 or not isinstance(data.get('cookies'), list):
        raise RedditError('AUTH_REQUIRED', 'Reddit 会话文件格式不可用；重新执行 login/export。', 2)
    if (not isinstance(data.get('user'), dict) or not isinstance(data['user'].get('id'), str)
            or not re.fullmatch(r't2_[a-z0-9]+', data['user']['id'])):
        raise RedditError('AUTH_REQUIRED', 'Reddit 会话缺少已验证账号；重新执行 login/export。', 2)
    return data


def make_api(cookies, user_agent=None):
    selected_proxy = proxy()
    proxies = {'http': selected_proxy, 'https': selected_proxy} if selected_proxy else None
    api = RedditAPI(auth=RedditAuth(proxies=proxies), proxies=proxies)
    if user_agent:
        api.session.headers['User-Agent'] = user_agent
    now = time.time()
    for item in cookies:
        domain = str(item.get('domain', ''))
        host = domain.lstrip('.')
        expiry = item.get('expires')
        if host != 'reddit.com' and not host.endswith('.reddit.com'):
            continue
        if expiry is not None and 0 < expiry <= now:
            continue
        name, value = item.get('name'), item.get('value')
        if not isinstance(name, str) or not isinstance(value, str):
            continue
        cookie = http.cookiejar.Cookie(
            0, name, value, None, False, domain,
            item.get('domain_specified', True), domain.startswith('.'),
            item.get('path') or '/', True, bool(item.get('secure', True)),
            int(expiry) if expiry and expiry > 0 else None,
            not bool(expiry and expiry > 0), None, None,
            {'HttpOnly': True} if item.get('httpOnly') else {}, False,
        )
        api.session.cookies.jar.set_cookie(cookie)
        api.auth.cookie[name] = value
    if not api.auth.cookie.get('reddit_session'):
        api.session.close()
        raise RedditError('AUTH_REQUIRED', '缺少有效 reddit_session；请在专用窗口登录后 export。', 2)
    return api


def load_api(account):
    data = read_state(account)
    return make_api(data['cookies'], data.get('user_agent')), data['user']


class IdentityParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.user = None

    def handle_starttag(self, tag, attrs):
        values = dict(attrs)
        identifier = values.get('logged-in-user-id', '')
        if identifier and re.fullmatch(r't2_[a-z0-9]+', identifier):
            self.user = {'id': identifier}


def verify(api, response=None):
    if response is None:
        response = api.session.get('https://www.reddit.com/', headers={'Accept': 'text/html'})
    parser = IdentityParser()
    parser.feed(response.text)
    if not parser.user:
        raise RedditError('AUTH_REQUIRED', '没有从 Reddit 响应确认已登录用户；保留窗口及原会话，请在平台完成登录或验证后再 export。', 2)
    api._sync_jar()
    return parser.user


def save_api(api, account, user):
    path = credential_path(account)
    previous = None
    if path.exists():
        try:
            previous = read_state(account)
        except RedditError as error:
            if error.code != 'AUTH_REQUIRED':
                raise
    if previous and previous['user']['id'] != user['id']:
        raise RedditError('ACCOUNT_MISMATCH', '此 alias 已保存另一 Reddit 用户；请换用新的 --account。')
    cookies = [
        {'name': c.name, 'value': c.value, 'domain': c.domain,
         'domain_specified': c.domain_specified, 'path': c.path,
         'secure': c.secure, 'expires': c.expires, 'httpOnly': c.has_nonstandard_attr('HttpOnly')}
        for c in api.session.cookies.jar
    ]
    data = {'version': 1, 'user': user, 'cookies': cookies,
            'user_agent': api.session.headers['User-Agent'], 'saved_at': time.time()}
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    descriptor, temporary = tempfile.mkstemp(prefix='.reddit-', dir=path.parent)
    try:
        with os.fdopen(descriptor, 'w') as stream:
            json.dump(data, stream, ensure_ascii=False)
        os.replace(temporary, path)
    finally:
        Path(temporary).unlink(missing_ok=True)
    return str(path)
