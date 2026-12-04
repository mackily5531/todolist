// APIと定期実行の結合テスト(Blobsとweb-pushの送信部分だけ差し替え)
// 実行: node --experimental-test-module-mocks --test test/
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import * as realWebpush from 'web-push';

const data = new Map();
const fakeStore = {
  get: async (k) => (data.has(k) ? structuredClone(data.get(k)) : null),
  setJSON: async (k, v, o = {}) => { if (o.onlyIfNew && data.has(k)) return {}; data.set(k, structuredClone(v)); return {}; },
  delete: async (k) => { data.delete(k); },
  list: async ({ prefix = '' } = {}) => ({ blobs: [...data.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })) }),
};
mock.module('@netlify/blobs', { namedExports: { getStore: () => fakeStore } });

const sent = [];
let failWith = null;
mock.module('web-push', {
  namedExports: {
    ...realWebpush,
    sendNotification: async (sub, payload) => {
      // 本物の暗号化処理が通ることも確認する
      realWebpush.generateRequestDetails(sub, payload);
      if (failWith) { const e = new Error('gone'); e.statusCode = failWith; throw e; }
      sent.push(JSON.parse(payload));
    },
  },
});

const { default: vapid } = await import('../netlify/functions/vapid-key.mjs');
const { default: sync } = await import('../netlify/functions/sync.mjs');
const { default: sendDue } = await import('../netlify/functions/send-due.mjs');

// ブラウザ側の購読鍵を本物の形式で作る
import { createECDH, randomBytes } from 'node:crypto';
const ecdh = createECDH('prime256v1'); ecdh.generateKeys();
const subscription = {
  endpoint: 'https://fcm.googleapis.com/fcm/send/test123',
  keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') },
};
const post = (body, method = 'POST') => sync(new Request('https://x/api/sync', { method, body: JSON.stringify(body) }));

test('公開鍵は初回に作られ、2回目も同じ', async () => {
  const a = await (await vapid(new Request('https://x/api/vapid-key'))).json();
  const b = await (await vapid(new Request('https://x/api/vapid-key'))).json();
  assert.ok(a.publicKey.length > 80);
  assert.equal(a.publicKey, b.publicKey);
});

test('同期 → 定期実行で期限の通知が1回だけ送られる', async () => {
  const now = Date.now();
  const res = await post({ subscription, tasks: [
    { id: 't1', title: '請求書を送る', due: now - 1000, pre: 5, done: false },
    { id: 't2', title: '会議', due: now + 3 * 60000, pre: 5, done: false },
    { id: 't3', title: 'まだ先', due: now + 60 * 60000, pre: 5, done: false },
  ] });
  assert.equal(res.status, 200);
  await sendDue();
  assert.deepEqual(sent.map((p) => p.title + '/' + p.body).sort(), ['あと3分/会議', '時間になりました/請求書を送る']);
  await sendDue();
  assert.equal(sent.length, 2, '2回目の実行では送らない');
});

test('不正なリクエストは拒否', async () => {
  assert.equal((await post({ subscription: { ...subscription, endpoint: 'https://evil.example.com/' }, tasks: [] })).status, 400);
  assert.equal((await sync(new Request('https://x/api/sync', { method: 'POST', body: '{' }))).status, 400);
  assert.equal((await sync(new Request('https://x/api/sync'))).status, 405);
});

test('購読が無効(410)なら削除される', async () => {
  await post({ subscription, tasks: [{ id: 't9', title: 'x', due: Date.now() - 1000, pre: 0 }] });
  failWith = 410;
  await sendDue();
  failWith = null;
  assert.equal([...data.keys()].filter((k) => k.startsWith('subs/')).length, 0);
});

test('購読解除(DELETE)', async () => {
  await post({ subscription, tasks: [] });
  assert.equal((await post({ endpoint: subscription.endpoint }, 'DELETE')).status, 204);
  assert.equal([...data.keys()].filter((k) => k.startsWith('subs/')).length, 0);
});
