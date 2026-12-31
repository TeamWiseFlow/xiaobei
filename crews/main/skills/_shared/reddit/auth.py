import base64
import http.cookiejar
import json
import os
import re
import time
import urllib.parse
import uuid
from .transport import get_session, merge_set_cookies
UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36'
CLIENT_VERSION = '2026-11-20T08:33Z~521329a5'

class RedditAuth:
    GUEST_KEYS = ('loid', 'csrf_token', 'token_v2', 'csv', 'session_tracker', 'edgebucket')

    def __init__(self, cookies=None, proxies=None):
        self.proxies = proxies
        self.cookie = dict(cookies) if cookies else {}
        self._sources = {}
        self.logged_in = False
        self.username = None

    def cookie_header(self):
        return '; '.join((f'{k}={v}' for k, v in self.cookie.items()))

    def get(self, name, default=''):
        return self.cookie.get(name, default)

    @property
    def csrf(self):
        return self.cookie.get('csrf_token', '')

    @property
    def token_v2(self):
        return self.cookie.get('token_v2', '')

    def bootstrap_guest(self, session=None):
        s = session or get_session(self.proxies)
        response = s.get('https://www.reddit.com/', headers={'User-Agent': UA, 'Accept': 'text/html'})
        self._absorb(response, 'bootstrap')
        return self

    def login_with_password(self, username, password, session=None, recaptcha_token=None, recaptcha_action=None):
        s = session or get_session(self.proxies)
        form = {'username': username, 'password': password, 'dest': 'https://www.reddit.com/', 'csrf_token': self.cookie.get('csrf_token', ''), 'recaptcha_token': recaptcha_token or '', 'recaptcha_use_checkbox': 'false', 'recaptcha_action': recaptcha_action or 'v1/web/login_with_password'}
        r = s.post('https://www.reddit.com/svc/shreddit/account/login', data=form, headers={'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded', 'Origin': 'https://www.reddit.com', 'Referer': 'https://www.reddit.com/login/', 'Accept': 'text/vnd.reddit.partial+html, text/html;q=0.9'}, allow_redirects=True)
        self._absorb(r, 'login')
        sub = self._token_sub()
        ok = sub not in (None, 'loid')
        self.logged_in = ok
        self.username = username if ok else None
        return ok

    def _token_sub(self):
        tok = self.cookie.get('token_v2', '')
        try:
            payload = tok.split('.')[1]
            payload += '=' * (-len(payload) % 4)
            return json.loads(base64.urlsafe_b64decode(payload)).get('sub')
        except Exception:
            return None

    def import_reddit_session(self, reddit_session_jwt, session=None):
        self.cookie['reddit_session'] = reddit_session_jwt
        self._sources['reddit_session'] = 'import'
        if session is not None:
            session.cookies.set('reddit_session', reddit_session_jwt, domain='.reddit.com')
            r = session.get('https://www.reddit.com/', headers={'User-Agent': UA, 'Accept': 'text/html'})
            self._absorb(r, 'import')
        self.logged_in = True
        return self

    def save(self, path):
        data = {'cookies': self.cookie, 'sources': self._sources, 'logged_in': self.logged_in, 'username': self.username, 'saved_at': time.time()}
        os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
        with open(path, 'w', encoding='utf-8') as f:
            json.dump(data, f, ensure_ascii=False, indent=2)

    @classmethod
    def load(cls, path, proxies=None):
        with open(path, encoding='utf-8') as f:
            data = json.load(f)
        auth = cls(cookies=data.get('cookies'), proxies=proxies)
        auth._sources = data.get('sources', {})
        auth.logged_in = bool(data.get('logged_in'))
        auth.username = data.get('username')
        return auth

    def _absorb(self, resp, source):
        merged = merge_set_cookies(resp)
        for k, v in merged.items():
            self.cookie[k] = v
            self._sources[k] = source
        return merged
