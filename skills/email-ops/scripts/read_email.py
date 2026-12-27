#!/usr/bin/env python3
"""List and read mail over TLS IMAP using only the Python standard library."""

import argparse
import base64
import imaplib
import json
import os
import re
import ssl
from contextlib import contextmanager, suppress
from email import policy
from email.parser import BytesParser
from html.parser import HTMLParser


MAX_MESSAGE_BYTES = 10 * 1024 * 1024
HEADER_QUERY = "(UID FLAGS BODY.PEEK[HEADER.FIELDS (SUBJECT FROM TO DATE MESSAGE-ID)])"


def positive_int(value):
    number = int(value)
    if number < 1:
        raise argparse.ArgumentTypeError("must be a positive integer")
    return number


def require_env(name):
    value = os.environ.get(name, "")
    if not value.strip():
        raise ValueError(f"Environment variable {name} is not set")
    return value


def quote_mailbox(name):
    """Encode IMAP modified UTF-7 and quote folder names, including spaces."""
    if not name or any(char in name for char in "\r\n\x00"):
        raise ValueError("Invalid mailbox name")

    def encode_chunk(match):
        encoded = base64.b64encode(match.group().encode("utf-16-be")).decode("ascii")
        return "&" + encoded.rstrip("=").replace("/", ",") + "-"

    encoded = re.sub(r"[^\x20-\x7e]+", encode_chunk, name.replace("&", "&-"))
    return '"' + encoded.replace("\\", "\\\\").replace('"', '\\"') + '"'


def check_status(status, operation):
    if status != "OK":
        raise ValueError(f"IMAP {operation} failed")


@contextmanager
def open_mailbox(mailbox):
    folder = quote_mailbox(mailbox)
    host = require_env("IMAP_SERVER").strip()
    user = require_env("IMAP_USER").strip()
    password = require_env("IMAP_PASSWORD")
    try:
        port = int(os.environ.get("IMAP_PORT", "993"))
    except ValueError:
        raise ValueError("IMAP_PORT must be an integer from 1 to 65535") from None
    if not 1 <= port <= 65535:
        raise ValueError("IMAP_PORT must be an integer from 1 to 65535")

    client = imaplib.IMAP4_SSL(host, port, ssl_context=ssl.create_default_context(), timeout=30)
    try:
        try:
            status, _ = client.login(user, password)
            check_status(status, "authentication")
        except imaplib.IMAP4.error:
            raise ValueError("IMAP authentication failed; check IMAP_USER / IMAP_PASSWORD") from None
        status, _ = client.select(folder, readonly=True)
        check_status(status, "mailbox selection")
        _, values = client.response("UIDVALIDITY")
        validity = values[0].decode("ascii") if values and values[0] else ""
        if not validity.isdecimal():
            raise ValueError("IMAP server did not return a valid UIDVALIDITY")
        yield client, validity
    finally:
        # LOGOUT releases the connection without CLOSE/EXPUNGE or flag updates.
        with suppress(imaplib.IMAP4.error, OSError):
            client.logout()


def fetch(client, uid, query):
    status, data = client.uid("fetch", uid, query)
    check_status(status, "message fetch")
    return data or []


def parse_message(data):
    for item in data:
        if isinstance(item, tuple) and len(item) == 2 and isinstance(item[1], bytes):
            return BytesParser(policy=policy.default).parsebytes(item[1]), item[0]
    raise ValueError("Email no longer exists; list the mailbox again")


def message_headers(message, uid, metadata):
    return {
        "uid": uid,
        "subject": str(message.get("Subject", "")),
        "from": str(message.get("From", "")),
        "to": str(message.get("To", "")),
        "date": str(message.get("Date", "")),
        "message_id": str(message.get("Message-ID", "")),
        "unread": b"\\Seen" not in imaplib.ParseFlags(metadata),
    }


class HTMLText(HTMLParser):
    """Extract visible text without opening links or loading remote content."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.chunks = []
        self.hidden = 0

    def handle_starttag(self, tag, attrs):
        if tag in {"script", "style", "head"}:
            self.hidden += 1
        if not self.hidden and tag in {"br", "p", "div", "li", "tr", "h1", "h2", "h3"}:
            self.chunks.append("\n")

    def handle_endtag(self, tag):
        if tag in {"script", "style", "head"}:
            self.hidden = max(0, self.hidden - 1)
        if not self.hidden and tag in {"p", "div", "li", "tr", "h1", "h2", "h3"}:
            self.chunks.append("\n")

    def handle_data(self, data):
        if not self.hidden:
            self.chunks.append(data)


def body_text(message):
    part = message.get_body(preferencelist=("plain", "html"))
    if part is None:
        return "", ""
    payload = part.get_payload(decode=True)
    if isinstance(payload, bytes):
        try:
            text = payload.decode(part.get_content_charset() or "utf-8", errors="replace")
        except LookupError:
            text = payload.decode("utf-8", errors="replace")
    else:
        text = str(part.get_payload() or "")
    if part.get_content_type() == "text/html":
        parser = HTMLText()
        parser.feed(text)
        text = "\n".join(line.strip() for line in "".join(parser.chunks).splitlines() if line.strip())
    return text, part.get_content_type()


def list_messages(client, limit, unread):
    status, data = client.uid("search", None, "UNSEEN" if unread else "ALL")
    check_status(status, "message search")
    uids = (data[0] or b"").split() if data else []
    if any(not uid.isdigit() for uid in uids):
        raise ValueError("IMAP server returned an invalid message UID")
    selected = sorted(uids, key=int, reverse=True)[:limit]
    messages = []
    for uid in selected:
        message, metadata = parse_message(fetch(client, uid.decode("ascii"), HEADER_QUERY))
        messages.append(message_headers(message, uid.decode("ascii"), metadata))
    return {"messages": messages, "total_matched": len(uids), "has_more": len(uids) > limit}


def read_message(client, uid, max_chars):
    data = fetch(client, uid, "(UID RFC822.SIZE)")
    sizes = [re.search(rb"RFC822\.SIZE (\d+)", item) for item in data if isinstance(item, bytes)]
    size = next((int(match[1]) for match in sizes if match), None)
    if size is None:
        raise ValueError("Email size is unavailable; list the mailbox again")
    if size > MAX_MESSAGE_BYTES:
        raise ValueError("Email exceeds the 10 MiB read limit (including attachments); use your mail client")
    message, metadata = parse_message(fetch(client, uid, "(UID FLAGS BODY.PEEK[])"))
    body, content_type = body_text(message)
    result = message_headers(message, uid, metadata)
    result.update({
        "body": body[:max_chars],
        "source_content_type": content_type,
        "body_truncated": len(body) > max_chars,
        "attachments": [
            {"filename": part.get_filename() or "", "content_type": part.get_content_type()}
            for part in message.walk()
            if part.get_content_disposition() == "attachment" or part.get_filename()
        ],
    })
    return {"message": result}


def main():
    parser = argparse.ArgumentParser(description="List and read mail via TLS IMAP; leave mailbox flags unchanged")
    commands = parser.add_subparsers(dest="command", required=True)
    listing = commands.add_parser("list", help="List newest messages (headers only)")
    listing.add_argument("--unread", action="store_true", help="Only list unread messages")
    listing.add_argument("--limit", type=positive_int, default=20, help="Number of headers to return (1-100, default 20)")
    reading = commands.add_parser("read", help="Read one message body and attachment names")
    reading.add_argument("--uid", type=positive_int, required=True, help="UID returned by list")
    reading.add_argument("--uidvalidity", type=positive_int, help="UIDVALIDITY returned by list; reject changed mailbox UIDs")
    reading.add_argument("--max-chars", type=positive_int, default=20000, help="Maximum body characters (default 20000)")
    for command in (listing, reading):
        command.add_argument("--mailbox", default=os.environ.get("IMAP_MAILBOX", "INBOX"), help="Mailbox name (default IMAP_MAILBOX or INBOX)")
    args = parser.parse_args()
    if args.command == "list" and args.limit > 100:
        parser.error("--limit must be between 1 and 100")
    try:
        with open_mailbox(args.mailbox) as (client, validity):
            if args.command == "list":
                result = list_messages(client, args.limit, args.unread)
            else:
                if args.uidvalidity is not None and str(args.uidvalidity) != validity:
                    raise ValueError("Mailbox UIDVALIDITY changed; list the mailbox again before reading")
                result = read_message(client, str(args.uid), args.max_chars)
        result = {"ok": True, "mailbox": args.mailbox, "uidvalidity": validity, **result}
    except ValueError as error:
        result = {"ok": False, "error": str(error)}
    except ssl.SSLError:
        result = {"ok": False, "error": "IMAP TLS connection failed; check the server certificate and IMAP_PORT"}
    except (OSError, imaplib.IMAP4.error):
        result = {"ok": False, "error": "IMAP connection or request failed; check server settings and connectivity"}
    print(json.dumps(result, ensure_ascii=False))
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
