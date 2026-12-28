#!/usr/bin/env python3
"""List/read mail and download attachments over TLS IMAP."""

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

from attachment_files import save_attachment


MAX_MESSAGE_BYTES = 10 * 1024 * 1024
ATTACHMENT_CHUNK_BYTES = 256 * 1024
HEADER_QUERY = "(UID FLAGS BODY.PEEK[HEADER.FIELDS (SUBJECT FROM TO DATE MESSAGE-ID)])"


def positive_int(value):
    number = int(value)
    if number < 1:
        raise argparse.ArgumentTypeError("must be a positive integer")
    return number


def part_number(value):
    if not re.fullmatch(r"[1-9][0-9]*(?:\.[1-9][0-9]*)*", value):
        raise argparse.ArgumentTypeError("must be a MIME part number returned by read, such as 2 or 1.2")
    return value


def output_directory(value):
    if not value.strip() or "\x00" in value:
        raise argparse.ArgumentTypeError("must be a non-empty directory path")
    return value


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


def parse_bodystructure(data):
    """Parse RFC 3501 lists, quoted strings and imaplib's split literals."""
    raw = b"".join(
        item[0] + b"\r\n" + item[1] if isinstance(item, tuple) else item
        for item in data if isinstance(item, (bytes, tuple))
    )
    match = re.search(rb"\bBODYSTRUCTURE\s+(?=\()", raw, re.I)
    if not match:
        raise ValueError("Email MIME structure is unavailable; list the mailbox again")
    position = match.end()

    def parse(depth=0):
        nonlocal position
        if depth > 64:
            raise ValueError("Email MIME structure is too deeply nested")
        while position < len(raw) and raw[position:position + 1].isspace():
            position += 1
        if position >= len(raw):
            raise ValueError("Invalid email MIME structure")
        char = raw[position:position + 1]
        position += 1
        if char == b"(":
            values = []
            while True:
                while position < len(raw) and raw[position:position + 1].isspace():
                    position += 1
                if raw[position:position + 1] == b")":
                    position += 1
                    return values
                values.append(parse(depth + 1))
        if char == b'"':
            value = bytearray()
            while position < len(raw):
                char = raw[position:position + 1]
                position += 1
                if char == b'"':
                    return bytes(value)
                if char == b"\\":
                    char = raw[position:position + 1]
                    position += 1
                value.extend(char)
            raise ValueError("Invalid email MIME string")
        if char == b"{":
            literal = re.match(rb"(\d+)\}\r\n", raw[position:])
            if not literal:
                raise ValueError("Invalid email MIME literal")
            position += literal.end()
            end = position + int(literal[1])
            if end > len(raw):
                raise ValueError("Incomplete email MIME literal")
            value = raw[position:end]
            position = end
            return value
        if char == b")":
            raise ValueError("Invalid email MIME structure")
        start = position - 1
        while position < len(raw) and raw[position:position + 1] not in b" ()\r\n\t":
            position += 1
        value = raw[start:position]
        return None if value.upper() == b"NIL" else value

    return parse()


def mime_header(name, value, parameters=None):
    """Rebuild MIME headers so email's parser handles RFC 2047/2231 names."""
    def checked(value):
        if not isinstance(value, bytes) or any(char in value for char in (b"\r", b"\n", b"\x00")):
            raise ValueError("Invalid email MIME header")
        return value

    header = name + b": " + checked(value)
    if parameters is not None:
        if not isinstance(parameters, list) or len(parameters) % 2:
            raise ValueError("Invalid email MIME parameters")
        for key, value in zip(parameters[::2], parameters[1::2]):
            value = checked(value).replace(b"\\", b"\\\\").replace(b'"', b'\\"')
            header += b"; " + checked(key) + b'="' + value + b'"'
    return header + b"\r\n"


def mime_tree(structure, section=""):
    """Build a payload-free MIME tree; never retrieve attached message bodies."""
    if not isinstance(structure, list) or not structure:
        raise ValueError("Invalid email MIME structure")
    children = 0
    while children < len(structure) and isinstance(structure[children], list):
        children += 1
    if children:
        if children >= len(structure) or not isinstance(structure[children], bytes):
            raise ValueError("Invalid email multipart structure")
        content_type = b"multipart/" + structure[children]
        parameters = structure[children + 1] if len(structure) > children + 1 else None
        disposition_index = children + 2
    else:
        if len(structure) < 7 or not all(isinstance(structure[i], bytes) for i in (0, 1, 5, 6)) or not structure[6].isdigit():
            raise ValueError("Invalid email MIME part")
        content_type = structure[0] + b"/" + structure[1]
        parameters = structure[2]
        disposition_index = 9 if structure[0].upper() == b"TEXT" else 8
        if content_type.lower() == b"message/rfc822":
            disposition_index = 11
    headers = mime_header(b"Content-Type", content_type, parameters)
    disposition = structure[disposition_index] if len(structure) > disposition_index else None
    if disposition is not None:
        if not isinstance(disposition, list) or len(disposition) != 2:
            raise ValueError("Invalid email MIME disposition")
        headers += mime_header(b"Content-Disposition", disposition[0], disposition[1])
    if not children:
        headers += mime_header(b"Content-Transfer-Encoding", structure[5])
        if structure[3] is not None:
            headers += mime_header(b"Content-ID", structure[3])
    message = BytesParser(policy=policy.default).parsebytes(headers + b"\r\n")
    message.imap_section = section if children else section or "1"
    message.imap_size = None if children else int(structure[6])
    # Named text files belong in the attachment list, even without a disposition.
    if message.get_filename() and message.get_content_disposition() != "attachment":
        filename = message.get_filename()
        if "Content-Disposition" in message:
            del message["Content-Disposition"]
        message.add_header("Content-Disposition", "attachment", filename=filename)
    if children:
        message.set_payload([])
        for index, child in enumerate(structure[:children], 1):
            child_section = f"{section}.{index}" if section else str(index)
            message.attach(mime_tree(child, child_section))
    return message


def attachment_parts(message, section=""):
    if message.get_content_disposition() == "attachment" or message.get_filename():
        yield section or ("" if message.get_content_maintype() == "multipart" else "1"), message
    if message.get_content_maintype() == "multipart":
        for index, child in enumerate(message.iter_parts(), 1):
            yield from attachment_parts(child, f"{section}.{index}" if section else str(index))


def attachment_metadata(message):
    result = []
    for section, part in attachment_parts(message):
        entry = {"filename": part.get_filename() or "", "content_type": part.get_content_type(), "part": section}
        if hasattr(part, "imap_size"):
            entry["encoded_size_bytes"] = part.imap_size
        result.append(entry)
    return result


def read_large_message(client, uid, max_chars):
    message, metadata = parse_message(fetch(client, uid, HEADER_QUERY))
    tree = mime_tree(parse_bodystructure(fetch(client, uid, "(UID BODYSTRUCTURE)")))
    attachments = attachment_metadata(tree)
    part = tree.get_body(preferencelist=("plain", "html"))
    bytes_truncated = False
    if part is not None and part.imap_size:
        count = min(part.imap_size, MAX_MESSAGE_BYTES)
        data = fetch(client, uid, f"(UID BODY.PEEK[{part.imap_section}]<0.{count}>)")
        payload = next((item[1] for item in data if isinstance(item, tuple) and isinstance(item[1], bytes)), None)
        if payload is None:
            raise ValueError("Email body is unavailable; list the mailbox again")
        if len(payload) > count:
            raise ValueError("IMAP server exceeded the requested body byte limit")
        bytes_truncated = len(payload) < part.imap_size
        if bytes_truncated and str(part.get("Content-Transfer-Encoding", "")).lower() == "base64":
            # A partial fetch can end inside a base64 quartet or CRLF sequence.
            payload = re.sub(rb"\s+", b"", payload)
            payload = payload[:len(payload) - len(payload) % 4]
        part.set_payload(payload)
    body, content_type = body_text(tree)
    result = message_headers(message, uid, metadata)
    result.update({
        "body": body[:max_chars], "source_content_type": content_type,
        "body_truncated": bytes_truncated or len(body) > max_chars,
        "body_bytes_truncated": bytes_truncated, "attachments": attachments,
    })
    return result


def read_message(client, uid, max_chars):
    data = fetch(client, uid, "(UID RFC822.SIZE)")
    sizes = [re.search(rb"RFC822\.SIZE (\d+)", item) for item in data if isinstance(item, bytes)]
    size = next((int(match[1]) for match in sizes if match), None)
    if size is None:
        raise ValueError("Email size is unavailable; list the mailbox again")
    if size > MAX_MESSAGE_BYTES:
        result = read_large_message(client, uid, max_chars)
        result.update({"size_bytes": size, "size_exceeded": True})
        return {"message": result}
    message, metadata = parse_message(fetch(client, uid, "(UID FLAGS BODY.PEEK[])"))
    body, content_type = body_text(message)
    result = message_headers(message, uid, metadata)
    result.update({
        "size_bytes": size,
        "size_exceeded": False,
        "body": body[:max_chars],
        "source_content_type": content_type,
        "body_truncated": len(body) > max_chars,
        "attachments": attachment_metadata(message),
    })
    return {"message": result}


def attachment_chunks(client, uid, section, size):
    offset = 0
    while offset < size:
        count = min(ATTACHMENT_CHUNK_BYTES, size - offset)
        try:
            data = fetch(client, uid, f"(UID BODY.PEEK[{section}]<{offset}.{count}>)")
        except (OSError, imaplib.IMAP4.error):
            raise ValueError("IMAP attachment download failed; check server settings and connectivity") from None
        expected = rb"\bBODY\[" + re.escape(section.encode("ascii")) + rb"\]<" + str(offset).encode("ascii") + rb">\s+\{"
        payload = next((item[1] for item in data if isinstance(item, tuple)
                        and isinstance(item[1], bytes) and re.search(expected, item[0], re.I)), None)
        if not payload:
            raise ValueError("Attachment download ended before the expected encoded size; no partial file was saved")
        if len(payload) > count:
            raise ValueError("IMAP server exceeded the requested attachment chunk size")
        offset += len(payload)
        yield payload


def download_attachments(client, uid, output_dir, section=None, max_bytes=None):
    tree = mime_tree(parse_bodystructure(fetch(client, uid, "(UID BODYSTRUCTURE)")))
    selected = [(number, part) for number, part in attachment_parts(tree) if section is None or number == section]
    if not selected:
        raise ValueError("No matching attachment; read the message again and use a part from its attachment list")
    downloads = []
    for number, part in selected:
        try:
            if part.imap_size is None:
                raise ValueError("Multipart attachment containers cannot be saved as a single file; select their file parts")
            saved = save_attachment(
                attachment_chunks(client, uid, number, part.imap_size),
                str(part.get("Content-Transfer-Encoding", "7bit")), output_dir,
                part.get_filename() or "", number, part.get_content_type(), max_bytes,
            )
            downloads.append(saved)
        except (ValueError, OSError, imaplib.IMAP4.error) as error:
            if isinstance(error, ValueError):
                detail = str(error)
            elif isinstance(error, OSError) and not isinstance(error, (TimeoutError, ssl.SSLError)) and error.errno is not None:
                detail = f"Cannot save attachment: {error.strerror}"
            else:
                detail = "IMAP attachment download failed; check server settings and connectivity"
            return {"ok": False, "uid": uid, "downloads": downloads, "failed_part": number, "error": detail}
    return {"uid": uid, "downloads": downloads}


def main():
    parser = argparse.ArgumentParser(description="List/read mail and download attachments via TLS IMAP; leave mailbox flags unchanged")
    commands = parser.add_subparsers(dest="command", required=True)
    listing = commands.add_parser("list", help="List newest messages (headers only)")
    listing.add_argument("--unread", action="store_true", help="Only list unread messages")
    listing.add_argument("--limit", type=positive_int, default=20, help="Number of headers to return (1-100, default 20)")
    reading = commands.add_parser("read", help="Read one message body and attachment names")
    reading.add_argument("--uid", type=positive_int, required=True, help="UID returned by list")
    reading.add_argument("--uidvalidity", type=positive_int, help="UIDVALIDITY returned by list; reject changed mailbox UIDs")
    reading.add_argument("--max-chars", type=positive_int, default=20000, help="Maximum body characters (default 20000)")
    download = commands.add_parser("download", help="Save all attachments, or one MIME part, with size and SHA-256 receipts")
    download.add_argument("--uid", type=positive_int, required=True, help="UID returned by list")
    download.add_argument("--uidvalidity", type=positive_int, required=True, help="UIDVALIDITY returned by list")
    download.add_argument("--output-dir", type=output_directory, required=True, help="Destination directory; create if missing, never overwrite existing files")
    download.add_argument("--part", type=part_number, help="Only save this MIME part from read's attachment list (default all attachments)")
    download.add_argument("--max-bytes", type=positive_int, help="Optional decoded size limit per attachment; default no size limit")
    for command in (listing, reading, download):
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
                if args.command == "download":
                    result = download_attachments(client, str(args.uid), args.output_dir, args.part, args.max_bytes)
                else:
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
