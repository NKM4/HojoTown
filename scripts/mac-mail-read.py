"""Mac Mailで同期・有効アカウント確認後、保存済み受信メールを読み取り専用で照合する。"""
import email
import email.policy
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import time
from datetime import datetime, timezone

ACCOUNT_SCRIPT = '''tell application "Mail"
  check for new mail
  set rows to {}
  repeat with a in accounts
    if enabled of a then
      set addresses to email addresses of a
      if (count of addresses) is 0 then error "Enabled account has no address"
      set end of rows to (id of a as text) & (ASCII character 31) & (item 1 of addresses as text)
    end if
  end repeat
  set AppleScript's text item delimiters to (ASCII character 30)
  return rows as text
end tell'''
BRAND = re.compile(r'clip[\s_-]*scope|クリップスコープ', re.I)


def body_matches(path):
    with path.open('rb') as source:
        length = int(source.readline())
        message = email.message_from_bytes(source.read(length), policy=email.policy.default)
    for part in message.walk():
        if part.get_content_type() not in ('text/plain', 'text/html') or part.get_content_disposition() == 'attachment':
            continue
        try:
            text = part.get_content()
        except (LookupError, UnicodeError):
            text = (part.get_payload(decode=True) or b'').decode('utf-8', errors='replace')
        if BRAND.search(text):
            return True
    return False


def read_mail():
    started = time.monotonic()
    result = subprocess.run(['osascript', '-'], input=ACCOUNT_SCRIPT, text=True, capture_output=True, timeout=45, check=True)
    accounts = dict(row.split('\x1f', 1) for row in result.stdout.strip().split('\x1e') if row)
    if not accounts:
        raise RuntimeError('No enabled Mail account')
    mail_root = Path.home() / 'Library/Mail'
    versions = [p for p in mail_root.glob('V*') if p.name[1:].isdigit() and (p / 'MailData/Envelope Index').exists()]
    root = max(versions, key=lambda p: int(p.name[1:]))
    db = sqlite3.connect((root / 'MailData/Envelope Index').as_uri() + '?mode=ro', uri=True)
    db.row_factory = sqlite3.Row
    rows = []
    fallback_count = 0
    for account_id, address in accounts.items():
        box = db.execute('SELECT ROWID FROM mailboxes WHERE url = ?', (f'imap://{account_id}/INBOX',)).fetchone()
        if not box:
            raise RuntimeError(f'Inbox missing for enabled account: {address}')
        items = db.execute('''SELECT m.ROWID AS id, a.address AS sender, s.subject, m.date_received, m.read
            FROM messages m LEFT JOIN addresses a ON a.ROWID=m.sender LEFT JOIN subjects s ON s.ROWID=m.subject
            WHERE m.deleted=0 AND m.date_received>?
              AND (m.mailbox=? OR EXISTS(SELECT 1 FROM labels l WHERE l.message_id=m.ROWID AND l.mailbox_id=?))
            ORDER BY m.date_received DESC''', (time.time() - 2 * 86400, box[0], box[0])).fetchall()
        wanted = {str(item['id']) for item in items}
        paths = {}
        # Gmailは受信箱の実体を「すべてのメール」に保存するため、同じアカウント配下から探す。
        for directory, subdirs, files in os.walk(root / account_id):
            subdirs[:] = [name for name in subdirs if name != 'Attachments']
            for name in files:
                key = name.split('.')[0]
                if key in wanted and name.endswith('.emlx'):
                    candidate = Path(directory) / name
                    if key not in paths or '.partial.' not in name:
                        paths[key] = candidate
        for item in items:
            key = str(item['id'])
            subject, sender = item['subject'] or '', item['sender'] or ''
            matched = bool(BRAND.search(subject + ' ' + sender))
            path = paths.get(key)
            body_checked = False
            if path:
                matched = matched or body_matches(path)
                body_checked = '.partial.' not in path.name
            # 未保存・部分保存の少数メールだけはMail本体から取得。本文はMac外へ返さない。
            if not body_checked and fallback_count < 4 and time.monotonic() - started < 65:
                fallback_count += 1
                if not re.fullmatch(r'[A-Fa-f0-9-]+', account_id):
                    raise RuntimeError('Unexpected Mail account identifier')
                script = f'''tell application "Mail"
set a to first account whose id is "{account_id}"
return content of (first message of mailbox "INBOX" of a whose id is {int(key)})
end tell'''
                try:
                    body = subprocess.run(['osascript', '-'], input=script, text=True, capture_output=True, timeout=5, check=True)
                    matched = matched or bool(BRAND.search(body.stdout))
                    body_checked = True
                except (subprocess.TimeoutExpired, subprocess.CalledProcessError):
                    pass
            rows.append({'id': key, 'from': sender, 'subject': subject,
                         'date': datetime.fromtimestamp(item['date_received'], timezone.utc).isoformat(),
                         'read': bool(item['read']), 'account': address.lower(),
                         'clipScope': matched, 'bodyChecked': body_checked})
    db.close()
    return {'accounts': list(accounts.values()), 'rows': rows,
            'missingBodies': sum(not row['bodyChecked'] for row in rows)}


if __name__ == '__main__':
    print(json.dumps(read_mail(), ensure_ascii=False))
