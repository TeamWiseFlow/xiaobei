"""HTTP transport and integration errors for experimental Reddit tools."""
import re

from curl_cffi import requests as cr


class RedditError(Exception):
    def __init__(self, code, message, exit_code=1):
        super().__init__(message)
        self.code = code
        self.exit_code = exit_code


class Session(cr.Session):
    def request(self, method, url, **kwargs):
        headers = dict(kwargs.pop('headers', {}) or {})
        headers['User-Agent'] = self.headers['User-Agent']
        response = super().request(method, url, headers=headers, **kwargs)
        self.last_response = response
        if response.status_code == 429:
            raise RedditError('RATE_LIMITED', 'Reddit 限频；停止本次请求，按平台提示稍后处理。')
        if response.status_code == 401:
            raise RedditError('AUTH_REQUIRED', 'Reddit 会话失效；使用 reddit-hunter login/export 重新登录。', 2)
        if response.status_code == 403 or 'js_challenge' in response.text[:2000] or re.search(
            r'<title[^>]*>[^<]*prove your humanity|name=["\']jsc_token["\']|blocked by network security',
            response.text, re.I,
        ):
            raise RedditError('RISK_CONTROL', 'Reddit 拒绝请求或要求人工验证；停止并在平台处理，不自动重试。')
        if response.status_code >= 400:
            raise RedditError('PLATFORM_ERROR', f'Reddit HTTP {response.status_code}；未自动重试。')
        return response


def get_session(proxies=None):
    session = Session(impersonate='chrome', proxies=proxies, verify=True,
                      trust_env=False, timeout=30)
    session.headers.update({
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36',
        'Accept-Language': 'zh-CN,zh;q=0.9',
    })
    return session


def merge_set_cookies(response):
    return {cookie.name: cookie.value for cookie in response.cookies.jar}
