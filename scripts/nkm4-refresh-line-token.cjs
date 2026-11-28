/** NKM4からLINEトークンを更新し、Cloudflare Workerへ反映する。 */
const fs = require('fs');
const path = require('path');
const {spawnSync} = require('child_process');

const root = path.resolve(__dirname, '..');
const workerDir = path.join(root, 'worker');
const wrangler = path.join(workerDir, 'node_modules', '.bin', 'wrangler');
const botEnv = process.env.HOJOTOWN_BOT_ENV || '/home/nkm4/BOT/hojotown-bot/.env';
const healthUrl = 'https://hojotown-api.taitatu4barisuta.workers.dev/health';
let statusWebhook = '';

function envValue(name) {
  const row = fs.readFileSync(botEnv, 'utf8').split(/\r?\n/).find(line => line.startsWith(`${name}=`));
  return row ? row.slice(name.length + 1).trim().replace(/^(['"])(.*)\1$/, '$2') : '';
}

function runWrangler(args, input) {
  const result = spawnSync(wrangler, args, {
    cwd: workerDir, env: process.env, input, encoding: 'utf8', timeout: 120000, maxBuffer: 1024 * 1024,
  });
  if (result.error || result.status !== 0) throw new Error(`Wrangler失敗: ${args[0]}（終了値 ${result.status ?? '不明'}）`);
}

async function getJson(url, options) {
  const response = await fetch(url, {...options, signal: AbortSignal.timeout(20000)});
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`API失敗: HTTP ${response.status}`);
  return body;
}

async function notifyStatus(webhook, title, description, color) {
  const response = await fetch(webhook, {
    method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({allowed_mentions: {parse: []}, embeds: [{title, description, color}]}),
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`Discord通知失敗: HTTP ${response.status}`);
}

async function main() {
  const channelId = envValue('LINE_CHANNEL_ID');
  const channelSecret = envValue('LINE_CHANNEL_SECRET');
  statusWebhook = envValue('DISCORD_DEPLOY_WEBHOOK');
  if (!channelId || !channelSecret) throw new Error('LINEの設定が不足しています');
  if (!statusWebhook) console.error('Discordの更新結果通知先がないため、結果はjournalのみへ記録します');
  if (!process.env.CLOUDFLARE_ACCOUNT_ID) throw new Error('CloudflareアカウントIDがありません');
  if (!fs.existsSync(wrangler)) throw new Error('Wranglerがありません');

  // 新トークン発行前に、Workerへの認証と現行の到達性を確かめる。
  runWrangler(['secret', 'list', '--name', 'hojotown-api']);
  const before = await getJson(healthUrl);
  if (!before.worker || !before.db) throw new Error('WorkerまたはDBが正常ではありません');
  if (process.argv.includes('--preflight')) {
    console.log('事前確認成功: LINE設定、Cloudflare認証、Worker、DB');
    return;
  }

  const issued = await getJson('https://api.line.me/v2/oauth/accessToken', {
    method: 'POST', headers: {'Content-Type': 'application/x-www-form-urlencoded'},
    body: new URLSearchParams({grant_type: 'client_credentials', client_id: channelId, client_secret: channelSecret}),
  });
  const token = issued.access_token;
  if (!token) throw new Error('LINEトークンが発行されませんでした');
  const bot = await getJson('https://api.line.me/v2/bot/info', {headers: {Authorization: `Bearer ${token}`}});
  if (!bot.displayName) throw new Error('LINEトークンの検証に失敗しました');

  runWrangler(['secret', 'put', 'LINE_CHANNEL_TOKEN', '--name', 'hojotown-api'], `${token}\n`);
  for (let attempt = 0; attempt < 6; attempt++) {
    const health = await getJson(healthUrl);
    if (health.worker && health.db && health.line_token) {
      console.log('LINEトークンの更新とWorkerの実API検証に成功しました');
      if (statusWebhook) {
        try {
          await notifyStatus(statusWebhook, '✅ HojoTown LINEトークン更新完了', `Bot: ${bot.displayName}`, 3066993);
        } catch (error) {
          console.error(error.message);
        }
      }
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 5000));
  }
  throw new Error('Worker反映後のLINE認証を確認できませんでした');
}

module.exports = {notifyStatus};
if (require.main === module) main().catch(async error => {
  console.error(error.message);
  try {
    if (statusWebhook) await notifyStatus(statusWebhook, '❌ HojoTown LINEトークン更新失敗', error.message, 15158332);
  } catch (notifyError) {
    console.error(notifyError.message);
  }
  process.exitCode = 1;
});
