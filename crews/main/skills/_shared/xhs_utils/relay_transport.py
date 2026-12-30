"""Bounded Relay-only HTTP recovery and one shared budget for Python and Node."""
from contextlib import contextmanager
from contextvars import ContextVar
from functools import wraps
import hmac
import re
import hashlib
import json
import os
from pathlib import Path
import subprocess

BUDGET = Path(__file__).with_name('relay_budget.mjs')
HEADERS = ('x-ofb-ratelimit-limit', 'x-ofb-ratelimit-remaining', 'x-ofb-ratelimit-reset-ms',
           'retry-after', 'x-ofb-retry-after-ms')


_actor = ContextVar('ofb_sign_actor', default=None)


@contextmanager
def signing_as(platform, uid):
    token = _actor.set((platform, uid))
    try:
        yield
    finally:
        _actor.reset(token)


def xhs_actor(fn):
    """Bind nested metadata and signature calls to this auth object only."""
    @wraps(fn)
    def wrapped(self, *args, **kwargs):
        auth = getattr(self, 'auth', self)
        with signing_as('xhs', getattr(auth, 'user_id', None)):
            return fn(self, *args, **kwargs)
    return wrapped


def account_headers(key, body):
    actor = _actor.get()
    if not actor or not isinstance(body, dict):
        return {}
    platform, uid = actor
    profiles = {'pc', 'creator'} if platform == 'xhs' else {'web', 'creator', 'im', 'media', 'live', 'passport'}
    if body.get('profile') not in profiles:
        return {}
    if not isinstance(uid, (str, int)) or isinstance(uid, bool) or not re.fullmatch(r'[A-Za-z0-9_.:@-]{1,128}', str(uid)):
        return {}
    message = f'ofb-account-v1\0{platform}\0{uid}'.encode()
    return {'X-OFB-Account': hmac.new(key.encode(), message, hashlib.sha256).hexdigest()}


class RelayBudgetError(RuntimeError):
    def __init__(self, retry_after_seconds=None):
        super().__init__('RELAY_RATE_LIMITED')
        self.retry_after_seconds = retry_after_seconds


class RelayLoopError(RelayBudgetError):
    pass


def loop_signal(url, body):
    if not isinstance(body, dict):
        return None
    operation = body.get('operation')
    inputs = body.get('inputs') or {}
    if url.endswith('/sign/douyin/v2'):
        if body.get('profile') == 'passport' and operation == 'initialize':
            return 'dy_init'
        if inputs.get('action') != 'bootstrap':
            return 'dy_progress'
    if url.endswith('/sign/xhs/v2') and body.get('profile') == 'pc' and operation in ('sign', 'sign-request', 'bundle-sign'):
        path = str(inputs.get('api', '')).split('?', 1)[0]
        return 'xhs_self' if path == '/api/sns/web/v2/user/me' else 'xhs_progress'
    return None


def budget(action, base, key, **extra):
    data = {'action': action, 'base': base, 'digest': hashlib.sha256(key.encode()).hexdigest(), **extra}
    try:
        result = subprocess.run(['node', str(BUDGET)], input=json.dumps(data), text=True, encoding="utf-8", errors="replace",
                                capture_output=True, timeout=40, check=False)
        value = json.loads(result.stdout)
    except (OSError, subprocess.TimeoutExpired, ValueError) as exc:
        raise RuntimeError('RELAY_BUDGET_UNAVAILABLE') from exc
    if not value.get('ok'):
        if value.get('error') == 'RELAY_LOOP_COOLDOWN':
            raise RelayLoopError(value.get('retry_after_seconds'))
        if value.get('error') == 'RELAY_RATE_LIMITED':
            raise RelayBudgetError(value.get('retry_after_seconds'))
        raise RuntimeError('RELAY_BUDGET_UNAVAILABLE')


def post(url, *, key, request, **kwargs):
    body = kwargs.get('json', {})
    kwargs['headers'] = {**kwargs.get('headers', {}), **account_headers(key, body)}
    kwargs['allow_redirects'] = False
    for attempt in range(2):
        budget('acquire', url, key, signal=None if attempt else loop_signal(url, body))
        response = request(url, **kwargs)
        headers = getattr(response, 'headers', {})
        status = getattr(response, 'status_code', None)
        feedback = {name: headers[name] for name in HEADERS if isinstance(headers.get(name), str)}
        if feedback or status == 429:
            budget('observe', url, key, headers=feedback, status=status)
        if status != 429 or attempt:
            return response
    raise AssertionError('unreachable')
