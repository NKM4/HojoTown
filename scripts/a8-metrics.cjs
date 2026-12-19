const fs = require('node:fs');
const { isDate, tokyoDate } = require('./report-period.cjs');

function metric(value, unit) {
  if (typeof value === 'string') {
    let digits = value.trim();
    if (digits.endsWith(unit)) digits = digits.slice(0, -1).trim();
    if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(digits)) throw new Error('invalid number');
    value = Number(digits.replaceAll(',', ''));
  }
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('invalid number');
  return value;
}

function unavailable(reason, range = '', updatedAt = '') {
  return {
    source: 'A8.net', range, updatedAt, unavailable: true, reason,
    conversions: null, pending: null, revenue: null, clicks: null,
  };
}

// 登録時も参照時も、欠損した実績や取得時刻を補完しない。
function parseSnapshot(text, now = new Date()) {
  try {
    const raw = JSON.parse(text);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return unavailable('invalid');
    const range = raw.range ?? raw.period;
    if (typeof range !== 'string') return unavailable('invalid');
    const [start, end, ...rest] = range.split('..');
    if (rest.length || !isDate(start) || !isDate(end) || start > end) return unavailable('invalid');
    const updatedAt = raw.updatedAt ?? raw.updated_at;
    if (typeof updatedAt !== 'string' ||
        !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(updatedAt) ||
        !isDate(updatedAt.slice(0, 10))) return unavailable('invalid', range);
    const captured = new Date(updatedAt);
    if (!Number.isFinite(captured.getTime()) || captured > now || tokyoDate(captured) < end) {
      return unavailable('invalid', range);
    }
    return {
      source: 'A8.net', range, updatedAt, unavailable: false,
      conversions: metric(raw.conversions ?? raw.conversionCount ?? raw.approvedCount ?? raw.salesCount, '件'),
      pending: metric(raw.pending ?? raw.pendingCount ?? raw.unapprovedCount, '件'),
      revenue: metric(raw.revenue ?? raw.reward ?? raw.commission ?? raw.approvedReward, '円'),
      clicks: raw.clicks == null ? null : metric(raw.clicks, '件'),
    };
  } catch {
    // 構文エラーに含まれる元のJSON断片をログに出さない。
    return unavailable('invalid');
  }
}

function readA8Metrics(dateRange, env = process.env, now = new Date()) {
  let text = env.A8_METRICS_JSON;
  if (!text && env.A8_METRICS_FILE) {
    try {
      text = fs.readFileSync(env.A8_METRICS_FILE, 'utf8');
    } catch {
      return unavailable('read_error');
    }
  }
  if (!text) return unavailable('not_configured');
  const data = parseSnapshot(text, now);
  if (data.unavailable) return data;
  const { startDate, endDate } = dateRange;
  if (data.range !== startDate + '..' + endDate) {
    return unavailable('period_mismatch', data.range, data.updatedAt);
  }
  if (endDate < tokyoDate(now) && tokyoDate(new Date(data.updatedAt)) === endDate) {
    return unavailable('incomplete', data.range, data.updatedAt);
  }
  return data;
}

function a8Fields(data) {
  const reasons = {
    not_configured: '未登録', read_error: '読込失敗', invalid: '登録データ不正',
    period_mismatch: '期間不一致', incomplete: '最終日の途中集計',
  };
  if (data.unavailable) {
    const period = data.range ? '（登録期間 ' + data.range + '）' : '';
    return [{ name: 'A8の成果・未確定・報酬', value: '未取得 · ' + reasons[data.reason] + period, inline: false }];
  }
  return [
    { name: 'A8成果数', value: data.conversions + '件', inline: true },
    { name: 'A8未確定', value: data.pending + '件', inline: true },
    { name: 'A8報酬', value: data.revenue.toLocaleString('ja-JP') + '円', inline: true },
    { name: 'A8実績の取得日時', value: new Date(data.updatedAt).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' }) + ' JST', inline: false },
  ];
}

// 公開リポジトリの実行ログには登録値を展開しない。
function logSummary(data) {
  const { range, unavailable, reason } = data;
  return { range, unavailable, reason: reason || 'available' };
}

module.exports = { readA8Metrics, parseSnapshot, a8Fields, logSummary };
