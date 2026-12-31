"""Role-scoped command entry points for experimental Reddit capabilities."""
import argparse
import json
from pathlib import Path
import re
import sys
from urllib.parse import unquote, urlparse

if __package__ in (None, ''):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    __package__ = 'reddit'

from . import browser, state
from .transport import RedditError


def emit(data):
    print(json.dumps({'experimental': True, **data}, ensure_ascii=False))


def bounded_pages(value):
    value = int(value)
    if not 1 <= value <= 40:
        raise argparse.ArgumentTypeError('页数范围为 1–40')
    return value


def identifier(prefix):
    def parse(value):
        if not re.fullmatch(prefix + r'_[a-z0-9]+', value):
            raise argparse.ArgumentTypeError(f'需要完整 {prefix}_ 标识')
        return value
    return parse


def community(value):
    if not re.fullmatch(r'[A-Za-z0-9_]{1,64}', value):
        raise argparse.ArgumentTypeError('需要社区名，不带 r/ 或 URL')
    return value


def post_link(value):
    url = urlparse(value)
    if url.scheme != 'https' or url.hostname not in ('www.reddit.com', 'reddit.com', 'old.reddit.com'):
        raise argparse.ArgumentTypeError('需要 Reddit 帖子的完整 HTTPS permalink')
    match = re.fullmatch(r'/r/([A-Za-z0-9_]+)/comments/([a-z0-9]+)(?:/([^/]+))?/?', url.path)
    if not match:
        raise argparse.ArgumentTypeError('需要包含社区和帖子 ID 的 permalink')
    return match.group(1), match.group(2), unquote(match.group(3) or '')


def parser(access):
    program = {'read': 'reddit-hunter', 'publish': 'reddit-publish', 'interact': 'reddit-interact'}[access]
    root = argparse.ArgumentParser(prog=program, description='Reddit 实验功能；接口与数据完整性尚未全面验收。')
    root.add_argument('--account', default='default')
    children = root.add_subparsers(dest='action', required=True)

    def command(name):
        child = children.add_parser(name)
        child.add_argument('--account', default=argparse.SUPPRESS)
        return child

    if access == 'read':
        for name in ('login', 'login-status', 'export', 'check'):
            command(name)
        search = command('search')
        search.add_argument('query')
        search.add_argument('--sort', choices=('relevance', 'hot', 'top', 'new', 'comments'), default='relevance')
        search.add_argument('--time', choices=('hour', 'day', 'week', 'month', 'year', 'all'), default='all')
        search.add_argument('--cursor')
        search.add_argument('--max-pages', type=bounded_pages, default=1)
        feed = command('feed')
        feed.add_argument('--subreddit', type=community)
        feed.add_argument('--sort', choices=('best', 'hot', 'top', 'new', 'rising'), default='best')
        feed.add_argument('--cursor')
        for action in ('post', 'comments'):
            child = command(action)
            child.add_argument('link', type=post_link)
            if action == 'comments':
                child.add_argument('--max-pages', type=bounded_pages, default=1)
        for action in ('user', 'user-posts'):
            child = command(action)
            child.add_argument('username', type=community)
    elif access == 'publish':
        create = command('create')
        create.add_argument('--subreddit', type=community, required=True)
        create.add_argument('--title', required=True)
        create.add_argument('--body-file', type=Path, required=True)
        create.add_argument('--flair-id')
        create.add_argument('--flair-text')
        create.add_argument('--nsfw', action='store_true')
        create.add_argument('--spoiler', action='store_true')
        create.add_argument('--confirm', action='store_true')
        validate = command('validate')
        validate.add_argument('--subreddit-id', type=identifier('t5'), required=True)
        validate.add_argument('--title', required=True)
        validate.add_argument('--body-file', type=Path, required=True)
        delete = command('delete')
        delete.add_argument('--post-id', type=identifier('t3'), required=True)
        delete.add_argument('--confirm', action='store_true')
    else:
        for name in ('comment', 'reply'):
            child = command(name)
            child.add_argument('--post-id', type=identifier('t3'), required=True)
            child.add_argument('--body-file', type=Path, required=True)
            if name == 'reply':
                child.add_argument('--comment-id', type=identifier('t1'), required=True)
            child.add_argument('--confirm', action='store_true')
        delete = command('delete-comment')
        delete.add_argument('--comment-id', type=identifier('t1'), required=True)
        delete.add_argument('--confirm', action='store_true')
        vote = command('vote')
        target = vote.add_mutually_exclusive_group(required=True)
        target.add_argument('--post-id', type=identifier('t3'))
        target.add_argument('--comment-id', type=identifier('t1'))
        vote.add_argument('--direction', choices=('UP', 'DOWN', 'NONE'), required=True)
        vote.add_argument('--confirm', action='store_true')
        save = command('save')
        save.add_argument('--post-id', type=identifier('t3'), required=True)
        save.add_argument('--state', choices=('SAVED', 'NONE'), required=True)
        save.add_argument('--confirm', action='store_true')
    return root


def clean(value):
    if isinstance(value, dict):
        return {key: clean(item) for key, item in value.items() if key not in ('_raw', '_partial')}
    if isinstance(value, list):
        return [clean(item) for item in value]
    return value


def read(api, args):
    if args.action == 'search':
        return api.search(args.query, sort=args.sort, time_filter=args.time,
                          cursor=args.cursor, max_pages=args.max_pages)
    if args.action == 'feed':
        if args.subreddit:
            return api.get_subreddit_feed(args.subreddit, sort=args.sort, cursor=args.cursor)
        return api.get_popular_feed(sort=args.sort.upper(), cursor=args.cursor)
    if args.action in ('post', 'comments'):
        subreddit, post_id, slug = args.link
        if args.action == 'post':
            return api.get_post_page(subreddit, post_id, slug)
        return api.get_all_comments(subreddit, post_id, slug=slug or None, max_pages=args.max_pages)
    if args.action == 'user-posts':
        return api.get_user_posts(args.username)
    return api.get_user_about(args.username)


def write(api, args, body):
    if args.action == 'create':
        return api.create_post(args.subreddit, args.title, body=body,
                               flair_id=args.flair_id, flair_text=args.flair_text,
                               nsfw=args.nsfw, spoiler=args.spoiler)
    if args.action == 'delete':
        return api.delete_post(args.post_id)
    if args.action in ('comment', 'reply'):
        return api.create_comment(args.post_id, body, getattr(args, 'comment_id', None))
    if args.action == 'delete-comment':
        return api.delete_comment(args.comment_id)
    if args.action == 'vote':
        if args.post_id:
            return api.vote_post(args.post_id, args.direction)
        return api.vote_comment(args.comment_id, args.direction)
    return api.save_post(args.post_id, args.state == 'SAVED')


def check_result(result):
    if isinstance(result, dict):
        if result.get('errors') or result.get('error'):
            raise RedditError('PLATFORM_REJECTED', 'Reddit 返回业务错误；未自动重试，按平台结果处理。')
        data = result.get('data')
        if isinstance(data, dict) and any(isinstance(item, dict) and item.get('ok') is False for item in data.values()):
            raise RedditError('PLATFORM_REJECTED', 'Reddit 未接受本次操作；未自动重试。')


def main(argv=None):
    arguments = list(sys.argv[1:] if argv is None else argv)
    if len(arguments) < 2 or arguments[0] != '--access' or arguments[1] not in ('read', 'publish', 'interact'):
        raise RedditError('USAGE', '请通过 reddit-hunter、reddit-publish 或 reddit-interact wrapper 调用。')
    access = arguments[1]
    args = parser(access).parse_args(arguments[2:])
    args.account = state.account_name(args.account)
    if access == 'read' and args.action in ('login', 'login-status'):
        result = browser.login() if args.action == 'login' else browser.status()
        emit({'ok': True, 'account': args.account, **result})
        return
    body = None
    if getattr(args, 'body_file', None):
        body = args.body_file.expanduser().read_text(encoding='utf-8')
        if not body.strip():
            raise RedditError('USAGE', '正文文件不能为空。')
    is_write = access != 'read' and args.action != 'validate'
    if is_write and not args.confirm:
        preview = {key: str(value) if isinstance(value, Path) else value for key, value in vars(args).items() if key not in ('confirm', 'body_file')}
        if body is not None:
            preview['body'] = body
        emit({'ok': True, 'status': 'preview', 'submitted': False, 'preview': preview})
        return
    with state.lock('account-' + args.account):
        if access == 'read' and args.action == 'export':
            emit({'ok': True, 'account': args.account, **browser.export(args.account)})
            return
        api, user = state.load_api(args.account)
        dispatched = False
        try:
            if args.action == 'check':
                checked = state.verify(api)
                if checked['id'] != user['id']:
                    raise RedditError('ACCOUNT_MISMATCH', 'Reddit 返回用户与保存账号不符。')
                result = {'logged_in': True, 'user': checked}
            elif args.action == 'validate':
                result = api.validate_create_post(args.subreddit_id, args.title, body)
            elif is_write:
                dispatched = True
                result = write(api, args, body)
            else:
                result = read(api, args)
            check_result(result)
            state.save_api(api, args.account, user)
            output = {'ok': True, 'account': args.account, 'user': user, 'data': clean(result)}
            if is_write:
                output.update(status='submitted', visibility_verified=False,
                              message='已收到平台响应；公开可见性和最终账号状态尚未核验，不自动重复提交。')
            else:
                output['completeness'] = 'not_verified'
            emit(output)
        except RedditError as error:
            if dispatched and error.code not in ('AUTH_REQUIRED', 'RISK_CONTROL', 'RATE_LIMITED', 'PLATFORM_REJECTED'):
                raise RedditError('OUTCOME_UNKNOWN', 'Reddit 写请求结果未知；不要重发，请在平台核实原动作。') from None
            raise
        except Exception:
            if dispatched:
                raise RedditError('OUTCOME_UNKNOWN', 'Reddit 写请求结果未知；不要重发，请在平台核实原动作。') from None
            raise
        finally:
            api.session.close()


if __name__ == '__main__':
    try:
        main()
    except RedditError as error:
        emit({'ok': False, 'error': {'code': error.code, 'message': str(error)}})
        sys.exit(error.exit_code)
    except Exception:
        emit({'ok': False, 'error': {'code': 'REQUEST_FAILED', 'message': 'Reddit 命令失败；检查文件、网络和运行环境，未自动重试。'}})
        sys.exit(1)
