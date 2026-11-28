const {test} = require('node:test');
const assert = require('node:assert/strict');
const {notifyStatus} = require('./nkm4-refresh-line-token.cjs');

test('更新結果をメンションなしで通知し、配送失敗を検出する', async () => {
  const originalFetch = global.fetch;
  const sent = [];
  try {
    global.fetch = async (url, options) => {
      sent.push({url, options});
      return {ok: sent.length === 1, status: sent.length === 1 ? 204 : 403};
    };
    await notifyStatus('https://example.invalid/webhook', '更新完了', 'Bot: test', 3066993);
    assert.deepEqual(JSON.parse(sent[0].options.body).allowed_mentions.parse, []);
    assert.equal(sent[0].options.method, 'POST');
    await assert.rejects(
      notifyStatus('https://example.invalid/webhook', '更新失敗', '確認が必要です', 15158332),
      /Discord通知失敗: HTTP 403/,
    );
    assert.equal(sent.length, 2);
  } finally {
    global.fetch = originalFetch;
  }
});
