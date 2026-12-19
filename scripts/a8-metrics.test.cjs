const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { parseSnapshot, readA8Metrics, a8Fields, logSummary } = require('./a8-metrics.cjs');
const { weeklyPeriod, reportPeriod, ga4Calendar } = require('./report-period.cjs');

const now = new Date('2026-12-15T05:45:00Z');
const { dateRange } = weeklyPeriod(now);
const sample = {
  range: '2026-12-07..2026-12-13', updatedAt: '2026-12-14T00:00:00+09:00',
  conversions: 0, pending: 0, revenue: 0,
};
const read = (values) => readA8Metrics(dateRange, { A8_METRICS_JSON: JSON.stringify(values) }, now);
function noNumbers(data, reason) {
  assert.equal(data.unavailable, true);
  assert.equal(data.reason, reason);
  for (const key of ['conversions', 'pending', 'revenue', 'clicks']) assert.equal(data[key], null);
  assert.doesNotMatch(JSON.stringify(a8Fields(data)), /\d[円件]/);
}

test('火曜に遅延した週報でも前週月曜〜日曜を集計する', () => {
  assert.deepEqual(dateRange, { startDate: '2026-12-07', endDate: '2026-12-13' });
  assert.deepEqual(weeklyPeriod(now), weeklyPeriod(new Date('2026-12-13T15:00:00Z')));
  assert.equal(weeklyPeriod(new Date('2026-12-13T14:59:59Z')).weekKey, '2026-12-07');
  assert.deepEqual(weeklyPeriod(new Date('2027-01-03T15:00:00Z')).dateRange,
    { startDate: '2026-12-28', endDate: '2027-01-03' });
});

test('手動の相対日付と明示日付は同じ日本時間で解決する', () => {
  assert.deepEqual(reportPeriod('7daysAgo', 'yesterday', now), { startDate:'2026-12-08', endDate:'2026-12-14' });
  assert.deepEqual(reportPeriod('2024-02-29', 'today', now), { startDate:'2024-02-29', endDate:'2026-12-15' });
  for (const d of ['2026-02-29', '2027-01-01', '7days', 'today']) assert.throws(() => reportPeriod(d,'yesterday',now));
});

test('日本で日付が変わってもGA4の日付が変わるまで集計途中とする', () => {
  const at = new Date('2026-12-19T20:30:00Z');
  assert.equal(ga4Calendar('America/Los_Angeles', '2026-12-19', at).ga4PeriodOpen, true);
  assert.equal(ga4Calendar('Asia/Tokyo', '2026-12-19', at).ga4PeriodOpen, false);
  assert.equal(ga4Calendar('America/Los_Angeles', '2026-12-18', at).ga4PeriodOpen, false);
  assert.equal(ga4Calendar('unknown', '2026-12-19', at).ga4PeriodOpen, null);
});

test('8月のゼロは12月のゼロとして返さない。同じ終了日だけでも不可', () => {
  for (const range of ['2026-08-05..2026-08-11','2026-12-06..2026-12-13','2026-12-07..2026-12-12']) {
    const d = read({ ...sample, range, clicks: 5 });
    noNumbers(d, 'period_mismatch');
    assert.ok(a8Fields(d)[0].value.includes(range));
  }
});

test('締め後に取得した実測のゼロは保持し、任意のクリック未入力はnullのまま', () => {
  const data = read(sample);
  assert.equal(data.unavailable, false);
  assert.equal(read(data).clicks, null);
  assert.deepEqual(a8Fields(data).slice(0, 3).map(x => x.value), ['0件','0件','0円']);
});

test('日本時間で締める前の値を確定済みの日に使わない', () => {
  noNumbers(read({ ...sample, updatedAt: '2026-12-13T14:59:59Z' }), 'incomplete');
  assert.equal(read({ ...sample, updatedAt: '2026-12-13T15:00:00Z' }).unavailable, false);
});

test('別名、単位、桁区切り、明示的なclicks:nullに対応', () => {
  const d = read({period: sample.range, updated_at: sample.updatedAt,
    conversionCount: '2件', pendingCount: 1, approvedReward: '1,234円', clicks: null});
  assert.deepEqual(a8Fields(d).slice(0,3).map(f=>f.value), ['2件','1件','1,234円']);
});

test('空値、異常値、暦にない日付、時差不明や未来の更新を拒否', () => {
  for (const v of [null,42,[],{}, {clicks:5}]) noNumbers(read(v), 'invalid');
  for (const field of Object.keys(sample)) {
    for (const v of [undefined,null,false,'',' 円 ','-','12,34','2e3',-1,0.5,1e19,[],{}]) {
      noNumbers(read({...sample, [field]:v}), 'invalid');
    }
  }
  for (const range of ['7days','2026-02-30..2026-03-01','2026-12-13..2026-12-07']) {
    noNumbers(read({...sample,range}), 'invalid');
  }
  for (const updatedAt of ['2026-12-14T01:00:00','2026-12-16T01:00:00Z','2026-12-12T00:00:00Z']) {
    noNumbers(read({...sample,updatedAt}), 'invalid');
  }
  noNumbers(read({...sample,clicks:''}), 'invalid');
  assert.ok(!JSON.stringify(parseSnapshot('{"private_marker":bad}')).includes('private_marker'));
});

test('未設定と読込失敗は区別する。壊れた環境変数を別ファイルで隠さない', () => {
  noNumbers(readA8Metrics(dateRange,{},now),'not_configured');
  noNumbers(readA8Metrics(dateRange,{A8_METRICS_FILE:__dirname},now),'read_error');
  noNumbers(readA8Metrics(dateRange,{A8_METRICS_JSON:'{',A8_METRICS_FILE:__dirname},now),'invalid');
});

test('週報CLIのプレビューは送信先がなくても動作し、古い数値を含めない', () => {
  const result = spawnSync(process.execPath,[path.join(__dirname,'weekly-report.cjs'),'--dry-run'],{
    encoding:'utf8', timeout:15000, env: {SystemRoot:process.env.SystemRoot,
      A8_METRICS_JSON: JSON.stringify({...sample,range:'2005-01-01..2005-01-07',updatedAt:'2005-01-09T00:00:00Z',revenue:9876543}),
      WEBHOOK_ACCESS:'invalid', WEBHOOK_CLICKS:'invalid', WEEKLY_REPORT_DEDUPE_FILE: __dirname },
  });
  assert.equal(result.status,0,result.stderr);
  const [access,affiliate]=JSON.parse(result.stdout.split('HOJOTOWN_WEEKLY_PREVIEW ')[1]);
  assert.ok(access.title.includes(affiliate.title.split('(')[1]));
  assert.match(JSON.stringify(affiliate),/期間不一致/);
  assert.doesNotMatch(result.stdout,/9,876,543|9876543|0円|送信完了/);
});

test('公開ログは数値も取得日時も展開しない', () => {
  const data = read({ ...sample, clicks: 51, revenue: 123456 });
  assert.deepEqual(logSummary(data), { range: sample.range, unavailable: false, reason: 'available' });
  assert.equal(a8Fields(data)[2].value, '123,456円');
  const result = spawnSync(process.execPath, [path.join(__dirname, 'weekly-report.cjs'), '--dry-run'], {
    encoding: 'utf8', timeout: 15000,
    env: { SystemRoot: process.env.SystemRoot, GITHUB_ACTIONS: 'true', A8_METRICS_JSON: JSON.stringify(data) },
  });
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout.split('HOJOTOWN_WEEKLY_PREVIEW ')[1]);
  assert.equal(output.a8.range, data.range);
  assert.doesNotMatch(result.stdout, /123,?456|updatedAt|revenue/);
});
