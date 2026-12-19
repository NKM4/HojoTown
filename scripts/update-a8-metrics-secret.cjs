const fs = require('fs');
const { spawnSync } = require('child_process');
const { parseSnapshot } = require('./a8-metrics.cjs');

const file = process.argv[2];
const apply = process.argv.includes('--apply');

if (!file) {
  console.error('Usage: node scripts/update-a8-metrics-secret.cjs <metrics.json> [--apply]');
  process.exit(2);
}

let raw;
try {
  raw = fs.readFileSync(file, 'utf8');
} catch (error) {
  console.error(`A8 metrics file could not be read: ${error.message}`);
  process.exit(1);
}

const metrics = parseSnapshot(raw);
if (metrics.unavailable) {
  console.error('A8実績を登録できません。対象期間・取得日時・成果数・未確定件数・報酬額を確認してください。');
  process.exit(1);
}

const secret = JSON.stringify({
  source: metrics.source,
  range: metrics.range,
  conversions: metrics.conversions,
  pending: metrics.pending,
  revenue: metrics.revenue,
  clicks: metrics.clicks,
  updatedAt: metrics.updatedAt,
});

if (!apply) {
  console.log('A8 metrics validated. Re-run with --apply to update the GitHub Secret.');
  process.exit(0);
}

const result = spawnSync(
  process.platform === 'win32' ? 'gh.exe' : 'gh',
  ['secret', 'set', 'A8_METRICS_JSON', '--repo', 'NKM4/HojoTown'],
  { input: secret, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 60000 },
);

if (result.status !== 0) {
  console.error('GitHub Secret の更新を確認できません。登録状況を確認してください。');
  process.exit(result.status || 1);
}

console.log('A8_METRICS_JSON was updated without printing its value.');
