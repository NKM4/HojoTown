const {test} = require('node:test');
const assert = require('node:assert/strict');
const {category, mailKey, pendingMails, notificationPayload} = require('./mac-mail-notify.cjs');
const legacy = 'taitatu4alexandros@gmail.com';
const owner = 'taitatu4barisuta@gmail.com';
const row = (extra = {}) => ({id: '42', from: 'sender@example.org', subject: '掲載のご相談', date: '2026-11-12', read: false, account: owner, clipScope: false, ...extra});

test('本文一致の既読CLIPSCOPEを拾い、受信先とIDで重複を防ぐ', () => {
  const mail = row({read: true, clipScope: true});
  assert.equal(pendingMails([mail], new Set()).length, 1);
  assert.equal(pendingMails([mail], new Set([mailKey(mail)])).length, 0);
  assert.equal(pendingMails([mail], new Set([`${legacy}:42`])).length, 1);
});

test('従来の未読・分類・通知済みIDを保ち、他アカウントの無関係メールを出さない', () => {
  const mail = row({account: legacy, from: 'info@a8.net'});
  assert.equal(category(mail), 'A8.net');
  assert.equal(pendingMails([mail], new Set(['42'])).length, 0);
  assert.equal(pendingMails([{...mail, read: true}], new Set()).length, 0);
  assert.equal(category({...mail, account: owner}), null);
  assert.equal(category(row({account: legacy, subject: '[HojoTown] PR', from: 'github'})), 'GitHub (HojoTown)');
  assert.equal(category(row({account: legacy, subject: '[Other] PR', from: 'github'})), null);
});

test('各表記と正式ドメインからCLIPSCOPEを分類する', () => {
  for (const subject of ['CLIPSCOPE NIGHT', 'Clip Scope', 'clip-scope', 'clip_scope', 'クリップスコープ', 'https://clipscope-night.duckdns.org']) {
    assert.equal(category(row({subject})), 'CLIPSCOPE / NIGHT');
  }
  assert.equal(category(row({subject: 'Night sale'})), null);
});

test('Discordには実受信先を表示し本文とメンションを送らない', () => {
  const payload = notificationPayload(row({body: '非公開の本文', subject: '@everyone 相談'}), 'CLIPSCOPE / NIGHT');
  assert.deepEqual(payload.allowed_mentions.parse, []);
  assert.equal(payload.embeds[0].footer.text, `📬 ${owner}`);
  assert.ok(!JSON.stringify(payload).includes('非公開の本文'));
});
