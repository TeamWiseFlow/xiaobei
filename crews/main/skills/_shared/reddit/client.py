import html as _html_mod
import json
import re
import time
import urllib.parse
import uuid
from .auth import RedditAuth, UA, CLIENT_VERSION
from . import parser
from .transport import get_session
BASE = 'https://www.reddit.com'
_html_unescape = _html_mod.unescape

def _partial_headers(referer=BASE + '/'):
    return {'User-Agent': UA, 'Accept': 'text/vnd.reddit.partial+html, text/html;q=0.9', 'Accept-Language': 'zh-CN,zh;q=0.9', 'Content-Type': 'application/x-www-form-urlencoded', 'Referer': referer, 'x-reddit-client-version': CLIENT_VERSION, 'x-reddit-retry': 'attempt=0, max=2'}

class RedditAPI:

    def __init__(self, auth: RedditAuth=None, proxies=None):
        self.auth = auth or RedditAuth(proxies=proxies)
        self.session = get_session(proxies)

    def _sync_jar(self):
        try:
            for c in self.session.cookies.jar:
                self.auth.cookie[c.name] = c.value
                self.auth._sources.setdefault(c.name, 'session')
        except Exception:
            pass

    def _get(self, url, referer=BASE + '/', **params):
        headers = _partial_headers(referer)
        r = self.session.get(url, params=params or None, headers=headers)
        self._sync_jar()
        if r.status_code == 403 or 'js_challenge' in r.text[:2000]:
            self.auth.bootstrap_guest(self.session)
            r = self.session.get(url, params=params or None, headers=headers)
            self._sync_jar()
        return r

    def _post_form(self, url, form, referer=BASE + '/'):
        headers = _partial_headers(referer)
        headers['Origin'] = BASE
        r = self.session.post(url, data=form, headers=headers)
        self._sync_jar()
        return r

    def _post_json(self, url, payload, referer=BASE + '/'):
        headers = {'User-Agent': UA, 'Accept': 'application/json', 'Content-Type': 'application/json', 'Accept-Language': 'zh-CN,zh;q=0.9', 'Origin': BASE, 'Referer': referer}
        r = self.session.post(url, json=payload, headers=headers)
        self._sync_jar()
        return r

    def _get_json(self, url, referer=BASE + '/'):
        headers = {'User-Agent': UA, 'Accept': 'application/json', 'Accept-Language': 'zh-CN,zh;q=0.9', 'Referer': referer}
        try:
            r = self.session.get(url, headers=headers)
            self._sync_jar()
            if 'application/json' in r.headers.get('content-type', ''):
                return r.json()
        except Exception:
            pass
        return None

    def graphql(self, operation, variables, referer=BASE + '/'):
        payload = {'operation': operation, 'variables': variables, 'csrf_token': self.auth.csrf}
        return self._post_json(f'{BASE}/svc/shreddit/graphql', payload, referer).json()

    def get_popular_feed(self, sort='BEST', cursor=None, distance='4', ad_distance='2'):
        params = {'sort': sort, 'distance': distance, 'adDistance': ad_distance, 'navigationSessionId': str(uuid.uuid4()), 'ad_posts_served': '1'}
        if cursor:
            params['cursor'] = cursor
            params['after'] = cursor
        r = self._get(f'{BASE}/svc/shreddit/feeds/popular-feed', **params)
        return parser.parse_feed(r.text)

    def get_subreddit_feed(self, subreddit, sort='best', t='DAY', cursor=None, feed_length=4):
        params = {'t': t, 'name': subreddit, 'adDistance': '2', 'ad_posts_served': '1', 'feedLength': str(feed_length)}
        if cursor:
            params['after'] = cursor
        r = self._get(f'{BASE}/svc/shreddit/community-more-posts/{sort}/', referer=f'{BASE}/r/{subreddit}/', **params)
        out = parser.parse_feed(r.text)
        out['_raw'] = r.text
        return out

    def search(self, query, sort='relevance', time_filter='all', type_='posts', cursor=None, max_pages=1):
        q = urllib.parse.quote_plus(query)
        url = f'{BASE}/svc/shreddit/search/?q={q}&type={type_}&sort={sort}&t={time_filter}'
        if cursor:
            url += f'&cursor={urllib.parse.quote_plus(cursor)}'
        r = self._get(url, referer=f'{BASE}/search/')
        result = parser.parse_search(r.text)
        result['_raw'] = r.text
        pages = 1
        while pages < max_pages:
            m = re.search('src="(/svc/shreddit/search/\\?[^"]+)"', r.text)
            if not m:
                break
            next_url = _html_unescape(m.group(1))
            r = self._get(f'{BASE}{next_url}', referer=f'{BASE}/search/')
            page = parser.parse_search(r.text)
            result['posts'].extend(page['posts'])
            result['_raw'] = r.text
            pages += 1
        result['pages'] = pages
        return result

    def get_post_page(self, subreddit, post_id, slug=''):
        if not slug:
            slug = self._probe_slug(subreddit, post_id)
        url = f'{BASE}/r/{subreddit}/comments/{post_id}/' + (slug + '/' if slug else 'x/')
        r = self._get(url)
        text = r.text
        posts = [parser.parse_post_attrs(a) for _, a in parser.scan_tags(text, ('shreddit-post',))]
        comments = parser.parse_comments(text)
        m = re.search('total-comments="(\\d+)"', text)
        return {'posts': posts, 'comments': comments, 'total_comments': int(m.group(1)) if m else None, 'raw_len': len(text)}

    def get_post_detail_modules(self, subreddit, post_id, canonical_url=''):
        params = {'render-mode': 'partial', 'seeker-session': 'true', 'referer': '', 'pdpCanonicalUrl': canonical_url}
        return self._get(f'{BASE}/svc/shreddit/post-detail-modules/r/{subreddit}/{post_id}', referer=f'{BASE}/r/{subreddit}/comments/{post_id}/', **params).text

    def get_comment_subtree(self, comment_id, subreddit, depth=0):
        return self._get(f'{BASE}/svc/shreddit/comment/{comment_id}', referer=f'{BASE}/r/{subreddit}/', depth=str(depth), subredditName=subreddit).text

    def get_all_comments(self, subreddit, post_id, slug=None, max_pages=30):
        if not slug:
            slug = self._probe_slug(subreddit, post_id)
        r = self._get(f'{BASE}/r/{subreddit}/comments/{post_id}/{slug}/')
        text = r.text
        all_comments = {}
        queue = parser.parse_more_comments_links(text)
        for c in parser.parse_comments(text):
            if c.get('thingId'):
                all_comments[c['thingId']] = c
        visited = set()
        pages = 0
        while queue and pages < max_pages:
            link = queue.pop(0)
            if link in visited:
                continue
            visited.add(link)
            pages += 1
            rr = self._get(f'{BASE}{link}', referer=f'{BASE}/r/{subreddit}/comments/{post_id}/{slug}/')
            for c in parser.parse_comments(rr.text):
                if c.get('thingId'):
                    all_comments.setdefault(c['thingId'], c)
            queue.extend(parser.parse_more_comments_links(rr.text))
        return {'comments': list(all_comments.values()), 'pages_walked': pages, 'slug': slug}

    def get_related_posts(self, subreddit, post_fullname):
        return self._get(f'{BASE}/svc/shreddit/pdp-right-rail/related/{subreddit}/{post_fullname}', **{'render-mode': 'partial', 'seeker-session': 'true'}).text

    def _probe_slug(self, subreddit, post_id):
        r = self.session.get(f'{BASE}/r/{subreddit}/comments/{post_id}/', headers={'User-Agent': UA, 'Accept': 'text/html'}, allow_redirects=False)
        loc = r.headers.get('location', '')
        m = re.search('/comments/[0-9a-z]+/([^/]+)/?', loc)
        if m and m.group(1):
            return m.group(1)
        m2 = re.search('canonical-url-updater" value="[^"]*/comments/[0-9a-z]+/([^/]+)/"', r.text or '')
        if m2 and m2.group(1):
            return m2.group(1)
        return None

    def get_user_posts(self, username):
        r = self._get(f'{BASE}/user/{username}/', referer=BASE + '/')
        posts = [parser.parse_post_attrs(a) for _, a in parser.scan_tags(r.text, ('shreddit-post',))]
        return {'posts': posts, '_raw': r.text}

    def get_user_about(self, username):
        headers = {'User-Agent': UA, 'Accept': 'text/html,application/xhtml+xml'}
        r = self.session.get(f'{BASE}/user/{username}/about.json', headers=headers)
        self._sync_jar()
        if r.headers.get('content-type', '').startswith('application/json'):
            return r.json()
        r2 = self.session.get(f'{BASE}/user/{username}/', headers=headers)
        return {'_partial': r2.text[:4000]}

    def login(self, username, password, recaptcha_token=None):
        return self.auth.login_with_password(username, password, session=self.session, recaptcha_token=recaptcha_token)

    def _gql(self, operation, input_, referer=BASE + '/'):
        payload = {'operation': operation, 'variables': {'input': input_}, 'csrf_token': self.auth.csrf}
        return self._post_json(f'{BASE}/svc/shreddit/graphql', payload, referer=referer)

    def create_post(self, subreddit, title, body=None, url=None, subreddit_id=None, flair_id=None, flair_text=None, nsfw=False, spoiler=False):
        inp = {'title': title, 'isNsfw': bool(nsfw), 'isSpoiler': bool(spoiler), 'subredditName': subreddit, 'correlationId': str(uuid.uuid4())}
        if subreddit_id:
            inp['subredditId'] = subreddit_id
        if body is not None:
            inp['content'] = {'markdown': body}
        elif url:
            inp['content'] = {'markdown': url}
        if flair_id and flair_text:
            inp['flair'] = {'id': flair_id, 'text': flair_text}
        return self._gql('CreatePost', inp, referer=f'{BASE}/r/{subreddit}/submit/').json()

    def validate_create_post(self, subreddit_id, title, body=None, post_type='TEXT'):
        inp = {'subredditId': subreddit_id, 'postType': post_type, 'title': title}
        if body:
            inp['content'] = {'markdown': body}
        return self._gql('ValidateCreatePostInput', inp).json()

    def create_comment(self, post_id, body, parent_comment_id=None):
        inp = {'postId': post_id, 'content': {'markdown': body}}
        if parent_comment_id:
            inp['parentCommentId'] = parent_comment_id
        return self._gql('CreateComment', inp, referer=f'{BASE}/comments/{post_id}/').json()

    def delete_comment(self, comment_id):
        return self._gql('DeleteComment', {'commentId': comment_id}).json()

    def vote_post(self, post_id, direction):
        return self._gql('UpdatePostVoteState', {'postId': post_id, 'voteState': direction}).json()

    def vote_comment(self, comment_id, direction):
        return self._gql('UpdateCommentVoteState', {'commentId': comment_id, 'voteState': direction}).json()

    def save_post(self, post_id, saved=True):
        return self._gql('UpdatePostSaveState', {'postId': post_id, 'saveState': 'SAVED' if saved else 'NONE'}).json()

    def delete_post(self, post_id):
        return self._gql('DeletePost', {'postId': post_id}).json()
