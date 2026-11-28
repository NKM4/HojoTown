/** Mac Mailの案件メールをDiscord #メールへ通知する。本文自体は転送しない。 */
const fs = require('fs');
const path = require('path');
const https = require('https');
const { spawnSync } = require('child_process');

const root = path.join(__dirname, '..');
const statePath = path.join(root, 'bot', 'mac-mail-notify-state.json');
const envPath = path.join(root, 'bot', '.env');
const host = process.env.MAC_MAIL_SSH_HOST || 'miwaakihiro@192.168.1.43';
const legacyAccount = 'taitatu4alexandros@gmail.com';

const mailReader = fs.readFileSync(path.join(__dirname, 'mac-mail-read.py'), 'utf8');

function loadWebhook() {
  const line = fs.readFileSync(envPath, 'utf8').split(/\r?\n/).find(x => x.startsWith('DISCORD_MAIL_WEBHOOK='));
  if (!line) throw new Error('DISCORD_MAIL_WEBHOOK missing');
  return line.slice('DISCORD_MAIL_WEBHOOK='.length).trim();
}

function category(mail) {
  const from = mail.from.toLowerCase();
  const subject = mail.subject.toLowerCase();
  if (mail.clipScope || /clip[\s_-]*scope|クリップスコープ/i.test(`${from} ${subject}`)) return 'CLIPSCOPE / NIGHT';
  // 従来のHojoTown分類は従来の受信先に限定する。
  if ((mail.account || legacyAccount) !== legacyAccount) return null;
  if (from.includes('a8.net')) return 'A8.net';
  if (from.includes('adsense') || subject.includes('adsense')) return 'AdSense';
  if (from.includes('search-console') || from.includes('sc-noreply') || subject.includes('search console')) return 'Search Console';
  if (from.includes('github')) return subject.includes('hojotown') ? 'GitHub (HojoTown)' : null;
  if (subject.includes('hojotown') || subject.includes('ホジョタウン')) return 'ホジョタウン';
  return null;
}

function mailKey(mail) { return `${mail.account || legacyAccount}:${mail.id}`; }

function pendingMails(rows, seen) {
  return rows.map(mail => ({mail, label: category(mail)})).filter(({mail, label}) =>
    label && (!mail.read || label === 'CLIPSCOPE / NIGHT') && !seen.has(mailKey(mail)) &&
    !((mail.account || legacyAccount) === legacyAccount && seen.has(mail.id)));
}

function notificationPayload(mail, label) {
  return {allowed_mentions: {parse: []}, embeds: [{
    title: `📧 ${label}`,
    description: `**${mail.subject || '(件名なし)'}**\n\n差出人: ${mail.from}\n日時: ${mail.date}`.slice(0, 4000),
    color: 0x1a5c3a,
    footer: {text: `📬 ${mail.account || legacyAccount}`},
  }]};
}

function send(webhook, mail, label) {
  return new Promise((resolve, reject) => {
    const url = new URL(webhook);
    const data = JSON.stringify(notificationPayload(mail, label));
    const req = https.request(url, {method: 'POST', headers: {'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data)}}, res => {
      res.resume();
      res.on('end', () => res.statusCode >= 200 && res.statusCode < 300 ? resolve() : reject(new Error(`Discord webhook HTTP ${res.statusCode}`)));
    });
    req.on('error', reject);
    req.setTimeout(30000, () => req.destroy(new Error('Discord webhook timed out')));
    req.end(data);
  });
}

async function main() {
  if (process.argv.includes('--test-notification')) {
    await send(loadWebhook(), {subject: '【動作確認】CLIPSCOPE通知を追加しました（実メールではありません）', from: '通知システムの動作確認', date: new Date().toISOString(), account: 'Mac Mailの有効アカウント'}, 'CLIPSCOPE / NIGHT・動作確認');
    console.log('CLIPSCOPE test notification sent');
    return;
  }
  const result = spawnSync('ssh', ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', host, 'python3', '-'], {
    input: mailReader, encoding: 'utf8', timeout: 90000, maxBuffer: 1024 * 1024,
  });
  if (result.error || result.status !== 0) throw new Error(`Mac Mail read failed: ${result.error?.message || result.stderr?.trim() || result.status}`);
  const snapshot = JSON.parse(result.stdout);
  const rows = snapshot.rows;
  if (!Array.isArray(rows) || !Array.isArray(snapshot.accounts) || !snapshot.accounts.length) throw new Error('Mac Mail response malformed');
  if (snapshot.missingBodies) console.error(`Mac Mail: ${snapshot.missingBodies} bodies not fully cached; headers checked`);
  const state = fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, 'utf8')) : {seen: []};
  const seen = new Set(state.seen || []);
  const pending = pendingMails(rows, seen);
  if (process.argv.includes('--dry-run')) {
    console.log(JSON.stringify({recent: rows.length, accounts: snapshot.accounts, missingBodies: snapshot.missingBodies, pending: pending.map(({mail, label}) => ({id: mail.id, account: mail.account, subject: mail.subject, label}))}, null, 2));
    return;
  }
  const webhook = loadWebhook();
  for (const {mail, label} of pending.reverse()) {
    await send(webhook, mail, label);
    seen.add(mailKey(mail));
    fs.writeFileSync(statePath, JSON.stringify({seen: [...seen].slice(-500), lastCheck: new Date().toISOString()}, null, 2));
  }
  if (!pending.length) fs.writeFileSync(statePath, JSON.stringify({seen: [...seen].slice(-500), lastCheck: new Date().toISOString()}, null, 2));
  console.log(`Mac Mail checked: ${rows.length} recent, ${pending.length} notified`);
}

module.exports = {category, mailKey, pendingMails, notificationPayload};
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
