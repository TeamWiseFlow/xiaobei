"""Bounded trends and public live discovery through the existing API session."""
import json
import re
from urllib.parse import urlsplit
from .api import call
from . import http


def hot_keywords():
    rows = (call('hot_search').get('data') or {}).get('word_list')
    if not isinstance(rows, list):
        raise ValueError('HOT_SEARCH_INVALID_RESPONSE')
    result = []
    for row in rows:
        if not isinstance(row, dict) or not row.get('word'):
            continue
        heat = row.get('hot_value')
        if isinstance(heat, str) and heat.strip().isdecimal():
            heat = int(heat)
        if type(heat) in (int, float) and 0 < heat < float('inf'):
            result.append({'text': str(row['word']), 'heat': heat})
    return {'ok': True, 'data': result, 'scope': 'hot_search_excluding_pinned_and_trending'}


def parse_categories(html):
    if not isinstance(html, str) or len(html) > 8 * 1024**2:
        raise ValueError('LIVE_CATEGORIES_INVALID_RESPONSE')
    tree = None
    for match in re.finditer(r'self\.__pace_f\.push\((\[[\s\S]*?\])\)\s*;?\s*</script>', html):
        if 'categoryData' not in match.group(1):
            continue
        try:
            row = json.loads(match.group(1))[1]
            index = row.index('"categoryData":')
            tree, _ = json.JSONDecoder().raw_decode(row[row.index('[', index):])
        except (ValueError, IndexError, TypeError, AttributeError):
            continue
        if isinstance(tree, list):
            break
    if not isinstance(tree, list):
        raise ValueError('LIVE_CATEGORIES_UNAVAILABLE')
    result = []
    def visit(rows, parent=None, depth=0):
        if depth > 4 or len(result) > 1000:
            raise ValueError('LIVE_CATEGORIES_INVALID_RESPONSE')
        for row in rows:
            if not isinstance(row, dict):
                continue
            partition = row.get('partition') or {}
            if not isinstance(partition, dict):
                continue
            kind = str(partition.get('type', ''))
            ident = str(partition.get('id_str') or partition.get('id', ''))
            if not kind.isdigit() or not ident.isdigit():
                continue
            path = f'{kind}_{ident}' if parent is None else f'{parent}_{kind}_{ident}'
            result.append({'id': path, 'name': str(partition.get('title') or ''), 'parent_id': parent})
            children = row.get('sub_partition') or []
            if isinstance(children, list):
                visit(children, path, depth + 1)
    visit(tree)
    return result


def categories():
    current = http.session()
    http.require_runtime(current)
    url = 'https://live.douyin.com/'
    response = http._send('GET', url, headers={'User-Agent': current.ua,
        'Cookie': current.cookies(url), 'Accept': 'text/html', 'Referer': url}, data=None, timeout=30)
    if response.status_code != 200:
        raise http.DouyinRequestError('PLATFORM_HTTP_ERROR', status=response.status_code)
    if len(response.content) > 8 * 1024**2:
        raise ValueError('LIVE_CATEGORIES_INVALID_RESPONSE')
    return {'ok': True, 'data': parse_categories(response.content.decode('utf-8', errors='replace')),
            'scope': 'web_category_tree', 'complete': False}


def category_path(value):
    if '://' in value:
        url = urlsplit(value)
        if url.scheme != 'https' or url.hostname != 'live.douyin.com':
            raise ValueError('INVALID_LIVE_CATEGORY')
        value = url.path.removeprefix('/categorynew/').strip('/')
    if re.fullmatch(r'\d+_\d+(?:_\d+_\d+)*', value):
        return value
    matches = [row for row in categories()['data'] if row['name'] == value or row['id'].split('_')[-1] == value]
    if len(matches) != 1:
        raise ValueError('LIVE_CATEGORY_NOT_UNIQUE')
    return matches[0]['id']


def live_list(category=None, limit=20, cursor='0'):
    if not 1 <= limit <= 100 or not isinstance(cursor, str) or not re.fullmatch(r'\d{1,20}(?::\d{1,3})?', cursor):
        raise ValueError('INVALID_LIVE_PAGE')
    raw_cursor, _, offset = cursor.partition(':')
    cursor, skip = raw_cursor, int(offset or 0)
    path = category_path(category) if category else None
    result, seen, visited = [], set(), set()
    more = False
    for _ in range(10):
        if cursor in visited:
            raise ValueError('LIVE_CURSOR_STALLED')
        visited.add(cursor)
        if path:
            kind, ident = path.split('_')[-2:]
            body = call('live_partition', {'partition_type': kind, 'partition': ident,
                        'count': '15', 'offset': cursor})
            data = body.get('data') or {}
            if not isinstance(data, dict):
                raise ValueError('LIVE_FEED_INVALID_RESPONSE')
            rows, next_cursor = data.get('data'), data.get('offset')
            more = bool(rows)
        else:
            body = call('live_feed', {'custom_count': '20', 'maxtime': cursor})
            rows = body.get('data')
            extra = body.get('extra') or {}
            next_cursor, more = extra.get('max_time'), bool(extra.get('has_more'))
        if not isinstance(rows, list):
            raise ValueError('LIVE_FEED_INVALID_RESPONSE')
        request_cursor = cursor
        for index, row in enumerate(rows):
            if index < skip or not isinstance(row, dict):
                continue
            room = row.get('room') or row.get('data') or {}
            if not isinstance(room, dict) or not isinstance(room.get('owner') or {}, dict):
                raise ValueError('LIVE_FEED_INVALID_RESPONSE')
            owner = room.get('owner') or {}
            web_rid = str(row.get('web_rid') or owner.get('web_rid') or '')
            if not web_rid or web_rid in seen:
                continue
            seen.add(web_rid)
            result.append({'id': web_rid, 'url': f'https://live.douyin.com/{web_rid}',
                'title': room.get('title'), 'status': 'offline' if str(room.get('status')) == '4' else 'live',
                'host': {'uid': str(owner.get('id_str') or owner.get('id') or ''), 'name': owner.get('nickname')},
                'viewers': room.get('user_count')})
            if len(result) == limit and index + 1 < len(rows):
                return {'ok': True, 'data': result, 'page': {'cursor': f'{request_cursor}:{index + 1}', 'has_more': True}, 'category': path}
        skip = 0
        more = bool(more and rows and next_cursor is not None)
        cursor = str(next_cursor) if more else None
        if not more or len(result) >= limit:
            break
    return {'ok': True, 'data': result[:limit], 'page': {'cursor': cursor, 'has_more': more}, 'category': path}
