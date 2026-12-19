/**
 * 週次レポート: サイト統計をDiscord Webhookに送信
 *
 * 環境変数:
 *   WEBHOOK_ACCESS - Discord Webhook URL (#アクセスチャンネル)
 *   WEBHOOK_CLICKS - Discord Webhook URL (#成果報酬チャンネル)
 */
const fs = require('fs');
const path = require('path');
const https = require('https');
const { readA8Metrics, a8Fields, logSummary } = require('./a8-metrics.cjs');
const { weeklyPeriod, ga4Calendar } = require('./report-period.cjs');
const preview = process.argv.includes('--dry-run');

const WEBHOOK_ACCESS = process.env.WEBHOOK_ACCESS;
const WEBHOOK_CLICKS = process.env.WEBHOOK_CLICKS;
const GA4_PROPERTY_ID = '531123324';
const DEDUPE_FILE = process.env.WEEKLY_REPORT_DEDUPE_FILE || '';
const AB_TESTS = ['article_cta_copy', 'shindan_result_cta_position'];

if (!preview && !WEBHOOK_ACCESS) {
  console.error('WEBHOOK_ACCESS 環境変数が未設定');
  process.exit(1);
}

// --- 統計収集 ---

const dataDir = path.join(__dirname, '..', 'src', 'data');
const subsidiesDir = path.join(dataDir, 'subsidies');

// 1. src/pages内の全.astroファイル数
function countPages() {
  const pagesDir = path.join(__dirname, '..', 'src', 'pages');
  let count = 0;
  function walk(dir) {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.astro')) count++;
    }
  }
  walk(pagesDir);
  return count;
}

// 2. 対応市区町村数（subsidies JSONファイル数）
function countCities() {
  if (!fs.existsSync(subsidiesDir)) return 0;
  return fs.readdirSync(subsidiesDir).filter(f => f.endsWith('.json')).length;
}

// 3. 全補助金件数
function countSubsidies() {
  if (!fs.existsSync(subsidiesDir)) return 0;
  let total = 0;
  for (const file of fs.readdirSync(subsidiesDir).filter(f => f.endsWith('.json'))) {
    try {
      const data = JSON.parse(fs.readFileSync(path.join(subsidiesDir, file), 'utf-8'));
      if (Array.isArray(data)) {
        total += data.length;
      } else if (data.subsidies && Array.isArray(data.subsidies)) {
        total += data.subsidies.length;
      }
    } catch (_) {}
  }
  return total;
}

// 4. 最終更新日（subsidiesディレクトリの最新ファイル）
function getLastModified() {
  if (!fs.existsSync(subsidiesDir)) return '不明';
  let latest = 0;
  for (const f of fs.readdirSync(subsidiesDir)) {
    const stat = fs.statSync(path.join(subsidiesDir, f));
    if (stat.mtimeMs > latest) latest = stat.mtimeMs;
  }
  return latest ? new Date(latest).toISOString().split('T')[0] : '不明';
}

// 5. affiliate.ts からアフィリエイトプログラム数をカウント
function countAffiliatePrograms() {
  const affiliatePath = path.join(dataDir, 'affiliate.ts');
  if (!fs.existsSync(affiliatePath)) return 0;
  const content = fs.readFileSync(affiliatePath, 'utf-8');
  // programId の出現数をカウント
  const matches = content.match(/a8mat=/g);
  return matches ? matches.length : 0;
}

// --- Discord送信 ---

function sendWebhook(webhookUrl, payload) {
  return new Promise((resolve, reject) => {
    const url = new URL(webhookUrl);
    const postData = JSON.stringify(payload);
    const options = {
      hostname: url.hostname,
      port: 443,
      path: url.pathname + url.search,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(postData),
      },
    };
    const req = https.request(options, (res) => {
      let body = '';
      res.on('data', (chunk) => body += chunk);
      res.on('end', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve(body);
        } else {
          reject(new Error(`Discord webhook failed: ${res.statusCode} ${body}`));
        }
      });
    });
    req.setTimeout(20000, () => req.destroy(new Error('Discord送信タイムアウト')));
    req.on('error', reject);
    req.write(postData);
    req.end();
  });
}

function hasAlreadySentThisWeek(weekKey) {
  if (!DEDUPE_FILE || !fs.existsSync(DEDUPE_FILE)) return false;
  try {
    const data = JSON.parse(fs.readFileSync(DEDUPE_FILE, 'utf-8'));
    return data.weekKey === weekKey && data.sent === true;
  } catch (_) {
    return false;
  }
}

function markSentThisWeek(weekKey) {
  if (!DEDUPE_FILE) return;
  fs.writeFileSync(DEDUPE_FILE, JSON.stringify({
    weekKey,
    sent: true,
    sentAt: new Date().toISOString(),
  }, null, 2));
}

function toInt(value) {
  const n = Number.parseInt(value || '0', 10);
  return Number.isFinite(n) ? n : 0;
}

function formatRate(numerator, denominator) {
  if (!denominator) return '0.0%';
  return `${((numerator / denominator) * 100).toFixed(1)}%`;
}

function normalizeAbRows(rows) {
  const byTest = new Map();
  for (const row of rows || []) {
    const testName = row.dimensionValues?.[0]?.value || '';
    const variant = row.dimensionValues?.[1]?.value || '';
    const count = toInt(row.metricValues?.[0]?.value);
    if (!AB_TESTS.includes(testName) || !variant) continue;
    if (!byTest.has(testName)) byTest.set(testName, {});
    byTest.get(testName)[variant] = (byTest.get(testName)[variant] || 0) + count;
  }
  return Object.fromEntries(byTest.entries());
}

function buildAbSummary(clickRowsByTest, assignmentRowsByTest) {
  return AB_TESTS.map((testName) => {
    const clicks = clickRowsByTest[testName] || {};
    const assignments = assignmentRowsByTest[testName] || {};
    const variants = [...new Set([...Object.keys(clicks), ...Object.keys(assignments), 'a', 'b'])].sort();
    const rows = variants.map((variant) => {
      const assigned = assignments[variant] || 0;
      const clicked = clicks[variant] || 0;
      return { variant, assigned, clicks: clicked, clickRate: formatRate(clicked, assigned) };
    });
    const winner = rows.reduce((best, row) => {
      if (!best) return row;
      if (row.clicks !== best.clicks) return row.clicks > best.clicks ? row : best;
      return Number.parseFloat(row.clickRate) > Number.parseFloat(best.clickRate) ? row : best;
    }, null);
    return { testName, rows, winner };
  });
}

function formatAbFieldValue(summary) {
  const lines = [];
  for (const test of summary) {
    lines.push(`**${test.testName}**`);
    for (const row of test.rows) {
      lines.push(`${row.variant}: ${row.clicks} click / ${row.assigned} assigned (${row.clickRate})`);
    }
    if (test.winner) {
      lines.push(`暫定: ${test.winner.variant}`);
    }
  }
  return lines.join('\n').slice(0, 1024) || 'データなし';
}

function normalizeAdRows(rows) {
  return (rows || []).map((row) => ({
    adId: row.dimensionValues?.[0]?.value || '(not set)',
    clicks: toInt(row.metricValues?.[0]?.value),
  }));
}

function formatAdFieldValue(rows) {
  return rows.map((row) => `${row.adId}: ${row.clicks} click`).join('\n').slice(0, 1024) || 'クリックなし';
}

async function safeRunReport(client, request, label) {
  try {
    const [response] = await client.runReport(request);
    return response;
  } catch (e) {
    console.error(`GA4 ${label} error:`, e.message);
    return null;
  }
}

// GA4 Data API - affiliate_click集計
async function getGA4AffiliateClicks(dateRange) {
  const tmpKey = path.join(__dirname, '..', '.ga4-tmp-key.json');
  let wroteKey = false;
  try {
    // サービスアカウントキーがある場合のみ実行
    const keyPath = process.env.GOOGLE_APPLICATION_CREDENTIALS;
    if (!keyPath && !process.env.GA4_SERVICE_ACCOUNT_KEY) return null;

    // 環境変数からキーを書き出す（GitHub Actions用）
    if (process.env.GA4_SERVICE_ACCOUNT_KEY && !keyPath) {
      fs.writeFileSync(tmpKey, process.env.GA4_SERVICE_ACCOUNT_KEY);
      wroteKey = true;
      process.env.GOOGLE_APPLICATION_CREDENTIALS = tmpKey;
    }

    const { BetaAnalyticsDataClient } = require('@google-analytics/data');
    const client = new BetaAnalyticsDataClient();

    // affiliate_click total
    const clickResponse = await safeRunReport(client, {
      property: `properties/${GA4_PROPERTY_ID}`,
      dimensions: [{ name: 'eventName' }],
      metrics: [{ name: 'eventCount' }],
      dateRanges: [dateRange],
      dimensionFilter: {
        filter: { fieldName: 'eventName', stringFilter: { value: 'affiliate_click' } }
      }
    }, 'affiliate_click total');
    const clicks = clickResponse ? (clickResponse.rows?.[0]?.metricValues?.[0]?.value ?? '0') : '取得不可';

    // Page views + users
    const summaryResponse = await safeRunReport(client, {
      property: `properties/${GA4_PROPERTY_ID}`,
      metrics: [
        { name: 'screenPageViews' },
        { name: 'activeUsers' },
        { name: 'newUsers' },
        { name: 'sessions' },
      ],
      dateRanges: [dateRange],
    }, 'summary');
    const summary = summaryResponse?.rows?.[0]?.metricValues || [];

    const abClickResponse = await safeRunReport(client, {
      property: `properties/${GA4_PROPERTY_ID}`,
      dimensions: [
        { name: 'customEvent:ab_test' },
        { name: 'customEvent:ab_variant' },
      ],
      metrics: [{ name: 'eventCount' }],
      dateRanges: [dateRange],
      dimensionFilter: {
        filter: { fieldName: 'eventName', stringFilter: { value: 'affiliate_click' } }
      },
    }, 'AB affiliate_click breakdown');

    const abAssignmentResponse = await safeRunReport(client, {
      property: `properties/${GA4_PROPERTY_ID}`,
      dimensions: [
        { name: 'customEvent:ab_test' },
        { name: 'customEvent:ab_variant' },
      ],
      metrics: [{ name: 'eventCount' }],
      dateRanges: [dateRange],
      dimensionFilter: {
        filter: { fieldName: 'eventName', stringFilter: { value: 'ab_test_assigned' } }
      },
    }, 'AB assignment breakdown');

    const adClickResponse = await safeRunReport(client, {
      property: `properties/${GA4_PROPERTY_ID}`,
      dimensions: [{ name: 'customEvent:ad_id' }],
      metrics: [{ name: 'eventCount' }],
      dateRanges: [dateRange],
      dimensionFilter: {
        filter: { fieldName: 'eventName', stringFilter: { value: 'affiliate_click' } }
      },
      orderBys: [{ metric: { metricName: 'eventCount' }, desc: true }],
      limit: 10,
    }, 'affiliate ad_id breakdown');

    const abClicksByTest = normalizeAbRows(abClickResponse?.rows || []);
    const abAssignmentsByTest = normalizeAbRows(abAssignmentResponse?.rows || []);
    const abSummary = buildAbSummary(abClicksByTest, abAssignmentsByTest);

    return {
      affiliateClicks: clicks,
      timeZone: summaryResponse?.metadata?.timeZone || clickResponse?.metadata?.timeZone,
      pageViews: summary[0]?.value || '?',
      activeUsers: summary[1]?.value || '?',
      newUsers: summary[2]?.value || '?',
      sessions: summary[3]?.value || '?',
      abSummary,
      abBreakdownAvailable: Boolean(abClickResponse && abAssignmentResponse),
      adClicks: normalizeAdRows(adClickResponse?.rows || []),
      adBreakdownAvailable: Boolean(adClickResponse),
    };
  } catch (e) {
    console.error('GA4 API error:', e.message);
    return null;
  } finally {
    // 一時キーファイルを確実に削除
    if (wroteKey) {
      try { fs.unlinkSync(tmpKey); } catch (_) {}
    }
  }
}

async function main() {
  const runAt = new Date();
  const { weekKey, dateRange } = weeklyPeriod(runAt);
  if (!preview && hasAlreadySentThisWeek(weekKey)) {
    console.log(`週次レポート送信済みのためスキップ: ${weekKey}`);
    return;
  }

  const pages = countPages();
  const cities = countCities();
  const subsidies = countSubsidies();
  const lastModified = getLastModified();
  const affiliatePrograms = countAffiliatePrograms();
  const ga4 = await getGA4AffiliateClicks(dateRange);
  const a8 = readA8Metrics(dateRange, process.env, runAt);

  const now = runAt.toISOString();
  const weekOf = `${dateRange.startDate}〜${dateRange.endDate}`;
  const calendar = ga4Calendar(ga4?.timeZone, dateRange.endDate, runAt);
  const ga4Label = `GA4は${calendar.ga4TimeZone || '集計時間帯不明'}${calendar.ga4PeriodOpen ? '（集計途中）' : ''}`;

  // アクセスレポート（サイト統計 + GA4）
  const accessFields = [
    { name: 'HTMLページ数', value: `${pages}`, inline: true },
    { name: '対応市区町村数', value: `${cities}`, inline: true },
    { name: '補助金掲載件数', value: `${subsidies}`, inline: true },
  ];
  if (ga4) {
    accessFields.push(
      { name: 'PV (7日間)', value: ga4.pageViews, inline: true },
      { name: 'ユーザー', value: ga4.activeUsers, inline: true },
      { name: '新規ユーザー', value: ga4.newUsers, inline: true },
      { name: 'セッション', value: ga4.sessions, inline: true },
    );
  }
  accessFields.push(
    { name: 'アフィリエイト数', value: `${affiliatePrograms}`, inline: true },
    { name: '最終ビルド日', value: lastModified, inline: true },
  );
  const accessEmbed = {
    title: `週次レポート (${weekOf})`,
    description: ga4Label,
    color: 0x1a5c3a,
    fields: accessFields,
    footer: { text: 'GitHub Actions 自動レポート' },
    timestamp: now,
  };

  console.log('=== 週次レポート ===');
  console.log(`ページ数: ${pages}`);
  console.log(`対応市区町村: ${cities}`);
  console.log(`補助金件数: ${subsidies}`);
  console.log(`アフィリエイト: ${affiliatePrograms}件`);
  console.log(`最終ビルド: ${lastModified}`);

  if (!preview) {
    await sendWebhook(WEBHOOK_ACCESS, { embeds: [accessEmbed] });
    console.log('Discord (#アクセス) に送信完了');
  }

  // LINE登録ユーザー数を取得
  let lineUsers = '取得不可';
  const LINE_PUSH_URL = process.env.LINE_PUSH_URL;
  const LINE_PUSH_SECRET = process.env.LINE_PUSH_SECRET;
  if (!preview && LINE_PUSH_URL && LINE_PUSH_SECRET) {
    try {
      const usersUrl = LINE_PUSH_URL.replace('/line/push', '/line/users');
      const lineRes = await new Promise((resolve) => {
        const url = new URL(usersUrl);
        const req = https.request({
          hostname: url.hostname, path: url.pathname, method: 'GET',
          headers: { 'Authorization': `Bearer ${LINE_PUSH_SECRET}` },
        }, (res) => {
          let body = '';
          res.on('data', d => body += d);
          res.on('end', () => resolve(body));
        });
        req.setTimeout(15000, () => req.destroy(new Error('LINE取得タイムアウト')));
        req.on('error', () => resolve('null'));
        req.end();
      });
      const users = JSON.parse(lineRes);
      if (Array.isArray(users)) lineUsers = `${users.length}人`;
    } catch (_) {}
  }

  // 成果報酬チャンネル
  if (WEBHOOK_CLICKS || preview) {
    const clicksFields = [
      { name: 'アフィリエイトクリック (7日)', value: ga4 ? ga4.affiliateClicks : '取得不可', inline: true },
      ...a8Fields(a8),
      { name: 'プログラム数', value: `${affiliatePrograms}`, inline: true },
      { name: 'LINE登録ユーザー', value: lineUsers, inline: true },
    ];
    if (ga4?.abSummary?.length) {
      clicksFields.push({
        name: 'ABテスト別クリック (7日)',
        value: ga4.abBreakdownAvailable ? formatAbFieldValue(ga4.abSummary) : 'GA4カスタムディメンション未反映のため取得不可',
        inline: false,
      });
    }
    if (ga4) {
      clicksFields.push({
        name: '広告ID別クリック (7日)',
        value: ga4.adBreakdownAvailable ? formatAdFieldValue(ga4.adClicks) : 'GA4カスタムディメンション未反映のため取得不可',
        inline: false,
      });
    }
    const clicksEmbed = {
      title: `A8.net 週次サマリー (${weekOf})`,
      description: `${ga4Label}、A8は日本時間で集計します。`,
      color: 0xc8a84b,
      fields: clicksFields,
      footer: { text: 'GitHub Actions 自動レポート' },
      timestamp: now,
    };
    if (preview) {
      const result = process.env.GITHUB_ACTIONS === 'true'
        ? { weekOf, ...calendar, affiliateClicks: ga4?.affiliateClicks, a8: logSummary(a8),
            fields: a8Fields(a8).map(field => field.name) }
        : [accessEmbed, clicksEmbed];
      console.log('HOJOTOWN_WEEKLY_PREVIEW ' + JSON.stringify(result));
      return;
    }
    await sendWebhook(WEBHOOK_CLICKS, { embeds: [clicksEmbed] });
    console.log('Discord (#成果報酬) に送信完了');
  }

  markSentThisWeek(weekKey);
}

main().catch((e) => {
  console.error('レポート送信失敗:', e.message);
  process.exit(1);
});
