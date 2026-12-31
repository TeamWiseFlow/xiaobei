"""Account-bound, read-only conversation snapshots and resumable history export."""
import json
from pathlib import Path
import re
import time
from . import http
from .api import call
from .im_client import binding, numeric
from .im_wire import MAX_WIRE_BYTES, blob, number, text, envelope, fields, first, string
from .session import read_private, write_private, session_lock, SessionError

BASE = 'https://imapi.douyin.com'


def account():
    current = http.session()
    uid = str(numeric(current.state.get('uid', '')))
    fingerprint = binding(current)
    call('self', expected_uid=uid)
    if binding() != fingerprint or str(http.session().state.get('uid')) != uid:
        raise ValueError('IM_SESSION_CHANGED')
    return uid


def _object(value):
    if not isinstance(value, bytes):
        raise ValueError('IM_HISTORY_INVALID_RESPONSE')
    return fields(value)


def _int(value, default=0):
    if value is None:
        return default
    if not isinstance(value, int) or isinstance(value, bool):
        raise ValueError('IM_HISTORY_INVALID_RESPONSE')
    return value


@http.serialized
def _request(command, path, body, uid):
    current = http.session()
    if str(current.state.get('uid')) != uid:
        raise ValueError('API_ACCOUNT_MISMATCH')
    http.require_runtime(current)
    fingerprint = binding(current)
    payload = envelope(command, body, current.ua, device=current.state.get('device', {}),
                       protocol=current.state.get('im_protocol', {}))
    url = BASE + path
    # These read endpoints require the authenticated Cookie and protobuf envelope;
    # they do not use the dynamic computation required by message submission.
    response = http._send('POST', url, headers={
        'User-Agent': current.ua, 'Cookie': current.cookies(url),
        'Content-Type': 'application/x-protobuf', 'Accept': 'application/x-protobuf',
        'Origin': 'https://www.douyin.com', 'Referer': 'https://www.douyin.com/chat?isPopup=1',
    }, data=payload, timeout=30)
    if binding() != fingerprint or str(http.session().state.get('uid')) != uid:
        raise ValueError('IM_SESSION_CHANGED')
    if response.status_code != 200:
        code = 'PLATFORM_AUTH_REJECTED' if response.status_code == 401 else 'PLATFORM_RISK_CONTROL' if response.status_code in (403, 461, 471) else 'PLATFORM_RATE_LIMITED' if response.status_code == 429 else 'PLATFORM_HTTP_ERROR'
        raise http.DouyinRequestError(code, status=response.status_code)
    if not response.content or len(response.content) > MAX_WIRE_BYTES:
        raise ValueError('IM_HISTORY_INVALID_RESPONSE')
    outer = fields(response.content)
    if any(len(outer.get(key, [])) > 1 for key in (1, 3, 4, 6)):
        raise ValueError('IM_HISTORY_INVALID_RESPONSE')
    if first(outer, 1) not in (None, command) or _int(first(outer, 3)) != 0:
        raise ValueError('PLATFORM_IM_REJECTED')
    description = string(first(outer, 4))
    if description not in ('', 'OK'):
        raise ValueError('PLATFORM_IM_REJECTED')
    current.harvest(response, url)
    return _object(first(_object(first(outer, 6)), command))


def _conversation(value, short_id, kind, uid):
    if not isinstance(value, str) or not re.fullmatch(r'[A-Za-z0-9:_-]{1,200}', value):
        raise ValueError('INVALID_CONVERSATION_ID')
    numeric(short_id)
    if kind not in (1, 2):
        raise ValueError('INVALID_CONVERSATION_TYPE')
    if kind == 1:
        match = re.fullmatch(r'0:1:([1-9][0-9]*):([1-9][0-9]*)', value)
        if not match or uid not in match.groups():
            raise ValueError('CONVERSATION_ACCOUNT_MISMATCH')


def conversations(uid, limit=20):
    if not 1 <= limit <= 100:
        raise ValueError('INVALID_COLLECTION_LIMIT')
    body = _request(2043, '/v1/message/get_message_by_init', number(2, 0), uid)
    result = []
    for raw in body.get(1, []):
        entry = _object(raw)
        core = _object(first(entry, 1))
        cid = string(first(core, 1))
        short = str(_int(first(core, 2)))
        kind = _int(first(core, 3), 1)
        _conversation(cid, short, kind, uid)
        result.append({'conversation_id': cid, 'conversation_short_id': short,
                       'conversation_type': kind, 'name': string(first(core, 5))})
    return {'ok': True, 'account_uid': uid, 'data': result[:limit],
            'scope': 'initial_snapshot', 'complete': False, 'snapshot_count': len(result)}


def _message(raw, cid):
    value = _object(raw)
    conversation_id = string(first(value, 1))
    if conversation_id and conversation_id != cid:
        raise ValueError('IM_HISTORY_CONVERSATION_MISMATCH')
    content = string(first(value, 8))
    try:
        decoded = json.loads(content)
    except (ValueError, TypeError):
        decoded = content
    message = {'conversation_id': cid, 'server_message_id': str(_int(first(value, 3))),
               'index_in_conversation': str(_int(first(value, 4))),
               'message_type': _int(first(value, 6)), 'sender_uid': str(_int(first(value, 7))),
               'timestamp_ms': _int(first(value, 10)), 'content': decoded}
    if message['server_message_id'] == '0' and message['index_in_conversation'] == '0':
        raise ValueError('IM_HISTORY_MESSAGE_ID_MISSING')
    if isinstance(decoded, dict) and message['message_type'] in (8, 77, 105, 110):
        info = decoded.get('aweme_info')
        item = decoded.get('itemId') or decoded.get('item_id') or (info.get('item_id') if isinstance(info, dict) else None)
        if re.fullmatch(r'[1-9][0-9]*', str(item)):
            media_type = str(decoded.get('media_type')) if message['message_type'] == 105 else None
            path = 'video' if message['message_type'] == 8 or media_type == '1' else 'note' if message['message_type'] == 77 or media_type == '2' else None
            message['aweme_url'] = f'https://www.douyin.com/{path}/{item}' if path else f'https://www.douyin.com/discover?modal_id={item}'
    return message


def history(uid, cid, short_id, *, kind=1, cursor=0, count=50):
    _conversation(cid, short_id, kind, uid)
    if type(cursor) is not int or not 0 <= cursor < 2**63 or not 1 <= count <= 50:
        raise ValueError('INVALID_HISTORY_PAGE')
    payload = b''.join((text(1, cid), number(2, kind), number(3, int(short_id)),
                        number(4, 1), number(5, cursor), number(6, count)))
    body = _request(301, '/v1/message/get_by_conversation', payload, uid)
    messages = [_message(raw, cid) for raw in body.get(1, [])]
    next_cursor = _int(first(body, 2))
    if next_cursor and next_cursor == cursor:
        raise ValueError('IM_HISTORY_CURSOR_STALLED')
    return {'ok': True, 'account_uid': uid, 'data': messages,
            'page': {'cursor': str(next_cursor) if next_cursor else None,
                     'has_more': bool(next_cursor)}}


def _key(message):
    return str(message['server_message_id']), str(message['index_in_conversation'])


def export(uid, cid, short_id, output, *, kind=1, mode='sync', pages=10, count=50, days=None):
    _conversation(cid, short_id, kind, uid)
    if mode not in ('sync', 'backfill') or not 1 <= pages <= 20 or not 1 <= count <= 50:
        raise ValueError('INVALID_HISTORY_EXPORT')
    if days is not None and not 1 <= days <= 36500:
        raise ValueError('INVALID_HISTORY_DAYS')
    path = Path(output).expanduser().absolute()
    with session_lock(path):
        exists = path.exists() or path.is_symlink()
        if exists and path.stat().st_size > 64 * 1024**2:
            raise ValueError('IM_HISTORY_TOO_LARGE')
        try:
            previous = read_private(path) if exists else None
        except SessionError as error:
            raise ValueError('IM_HISTORY_INVALID_STATE') from error
        state = previous if exists else {'version': 1, 'account_uid': uid,
            'conversation_id': cid, 'conversation_short_id': str(short_id), 'conversation_type': kind,
            'messages': [], 'backfill_cursor': '0', 'history_complete': False, 'sync_cursor': None}
        if (state.get('version'), state.get('account_uid'), state.get('conversation_id'),
                state.get('conversation_short_id'), state.get('conversation_type')) != (1, uid, cid, str(short_id), kind):
            raise ValueError('IM_HISTORY_ACCOUNT_MISMATCH')
        if not isinstance(state.get('messages'), list) or len(state['messages']) > 100000:
            raise ValueError('IM_HISTORY_INVALID_STATE')
        if any(not isinstance(message, dict) or any(not isinstance(message.get(key), str) or not message[key].isdigit()
                for key in ('server_message_id', 'index_in_conversation')) or type(message.get('timestamp_ms')) is not int
                for message in state['messages']):
            raise ValueError('IM_HISTORY_INVALID_STATE')
        known = {_key(message): message for message in state['messages']}
        baseline = set(known)
        initial = not exists
        cursor = state.get('backfill_cursor') if mode == 'backfill' else state.get('sync_cursor') or '0'
        complete = mode == 'backfill' and state.get('history_complete') is True
        added, requested = 0, 0
        visited = set()
        sync_complete = False
        fingerprint = binding()
        if not complete:
            for _ in range(pages):
                if not isinstance(cursor, str) or not cursor.isdigit() or cursor in visited:
                    raise ValueError('IM_HISTORY_INVALID_CURSOR')
                visited.add(cursor)
                page = history(uid, cid, short_id, kind=kind, cursor=int(cursor), count=count)
                requested += 1
                overlap = any(_key(message) in baseline for message in page['data'])
                for message in page['data']:
                    key = _key(message)
                    added += int(key not in known)
                    known[key] = message
                if len(known) > 100000:
                    raise ValueError('IM_HISTORY_TOO_LARGE')
                cursor = page['page']['cursor']
                if mode == 'backfill' or initial:
                    state['backfill_cursor'] = cursor
                    state['history_complete'] = not page['page']['has_more']
                if not page['page']['has_more'] or (mode == 'sync' and not initial and overlap):
                    sync_complete = True
                    cursor = None
                    break
        if binding() != fingerprint or str(http.session().state.get('uid')) != uid:
            raise ValueError('IM_SESSION_CHANGED')
        if mode == 'sync':
            state['sync_cursor'] = None if initial or sync_complete else cursor
        state['messages'] = sorted(known.values(), key=lambda item: (item['timestamp_ms'], int(item['index_in_conversation']), int(item['server_message_id'])))
        state['updated_at'] = int(time.time())
        if len(json.dumps(state, ensure_ascii=False).encode()) > 64 * 1024**2:
            raise ValueError('IM_HISTORY_TOO_LARGE')
        write_private(path, state)
        result = {'ok': True, 'account_uid': uid, 'mode': mode, 'output': str(path),
                  'count': len(known), 'added': added, 'pages': requested,
                  'history_complete': state['history_complete'], 'backfill_cursor': state['backfill_cursor'],
                  'sync_complete': initial or sync_complete, 'sync_cursor': state.get('sync_cursor')}
        result['complete'] = state['history_complete'] is True and state.get('sync_cursor') is None
        if days is not None:
            recent = path.with_name(path.stem + f'.recent-{days}d.json')
            messages = [message for message in state['messages'] if message['timestamp_ms'] >= (time.time() - days * 86400) * 1000]
            write_private(recent, {'account_uid': uid, 'conversation_id': cid, 'days': days,
                                   'history_complete': state['history_complete'], 'messages': messages})
            result.update(recent_output=str(recent), recent_count=len(messages))
        return result
