import html as _html
import json
import re
from html.parser import HTMLParser

class _AttrScanner(HTMLParser):
    _CAMEL = ('thingId', 'thingid')

    def __init__(self, tags):
        super().__init__(convert_charrefs=True)
        self.tags = set(tags)
        self.found = []

    def handle_starttag(self, tag, attrs):
        if tag in self.tags:
            d = {}
            for k, v in attrs:
                if k == 'thingid':
                    k = 'thingId'
                d[k] = _html.unescape(v) if v is not None else ''
            self.found.append((tag, d))

def scan_tags(text, tags):
    p = _AttrScanner(tags)
    p.feed(text)
    return p.found

def unescape(s):
    return _html.unescape(s or '')

def parse_post_attrs(el_attrs):
    keep = ('id', 'post-title', 'author', 'author-id', 'subreddit-name', 'subreddit-prefixed-name', 'subreddit-id', 'permalink', 'comment-count', 'created-timestamp', 'domain', 'post-type', 'score', 'upvote-ratio', 'post-language', 'content-href', 'is-embeddable', 'item-state', 'thing-id')
    out = {k: el_attrs.get(k, '') for k in keep}
    out['flair'] = el_attrs.get('post-flair-text', '')
    return out

def parse_feed(text):
    posts = []
    for tag, attrs in scan_tags(text, ('shreddit-post',)):
        posts.append(parse_post_attrs(attrs))
    if not posts:
        seen = set()
        for m in re.finditer('permalink="(/r/[^"]+/comments/[^"]+/[^"]*/)"', text):
            if m.group(1) not in seen:
                seen.add(m.group(1))
                posts.append({'permalink': m.group(1)})
    cursors = re.findall('cursor=([^"&\\s]+)', text)
    return {'posts': posts, 'cursors': [unescape(c) for c in cursors]}

def parse_comments(text):
    out = []
    for tag, attrs in scan_tags(text, ('shreddit-comment',)):
        keep = ('thingId', 'author', 'created', 'depth', 'score', 'comment-position', 'comment-parent-positions', 'permalink')
        c = {k: attrs.get(k, '') for k in keep}
        c['reload_url'] = attrs.get('reload-url', '')
        out.append(c)
    return out

def parse_more_comments_links(text):
    return re.findall('class="[^"]*more-comments-link[^"]*"[^>]*href="([^"]+)"', text)

def parse_search(text):
    posts = []
    seen = set()
    for m in re.finditer('<a[^>]+href="(/r/[^"]+/comments/[0-9a-z]+/[^"]*/)"[^>]*>', text):
        p = m.group(1)
        if p not in seen:
            seen.add(p)
            posts.append({'permalink': p})
    title_blocks = re.findall('post-title[^>]*>([^<]{2,200})<', text)
    for i, p in enumerate(posts):
        if i < len(title_blocks):
            p['title'] = unescape(title_blocks[i].strip())
    m = re.search('src="[^"]*[?&]cursor=([^"&\\\\]+)', text)
    return {'posts': posts, 'next_cursor': unescape(m.group(1)) if m else None}

def parse_faceplate_client_props(text):
    m = re.findall('<faceplate-client-props[^>]*>(\\{.*?\\})</faceplate-client-props>', text, re.S)
    out = []
    for s in m:
        try:
            out.append(json.loads(_html.unescape(s)))
        except Exception:
            continue
    return out
