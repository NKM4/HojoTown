const DAY = 86_400_000;

function tokyoDate(now) {
  return new Date(now.getTime() + 9 * 3600_000).toISOString().slice(0, 10);
}

function isDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

function daysBefore(date, days) {
  return new Date(Date.parse(date) - days * DAY).toISOString().slice(0, 10);
}

// 相対日は一度だけ解決し、GA4への全リクエストとA8照合に同じ両端を使う。
function reportPeriod(start, end, now = new Date()) {
  const today = tokyoDate(now);
  function resolve(value) {
    if (value === 'today') return today;
    if (value === 'yesterday') return daysBefore(today, 1);
    const ago = /^(\d{1,5})daysAgo$/.exec(value);
    if (ago) return daysBefore(today, Number(ago[1]));
    if (!isDate(value)) throw new Error('集計日が不正です');
    return value;
  }
  const startDate = resolve(start);
  const endDate = resolve(end);
  if (startDate > endDate || endDate > today) throw new Error('集計期間が逆順または未来です');
  return { startDate, endDate };
}

function weeklyPeriod(now = new Date()) {
  const today = tokyoDate(now);
  const monday = daysBefore(today, (new Date(today).getUTCDay() + 6) % 7);
  return {
    weekKey: monday,
    dateRange: { startDate: daysBefore(monday, 7), endDate: daysBefore(monday, 1) },
  };
}

// GA4の日付はプロパティの時間帯に従う。日付が一致しても日本の一日とは限らない。
function ga4Calendar(timeZone, endDate, now) {
  try {
    if (timeZone) {
      const localDay = new Intl.DateTimeFormat('sv-SE', { timeZone }).format(now);
      return { ga4TimeZone: timeZone, ga4PeriodOpen: endDate >= localDay };
    }
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
  }
  return { ga4TimeZone: null, ga4PeriodOpen: null };
}

module.exports = { isDate, tokyoDate, reportPeriod, weeklyPeriod, ga4Calendar };
