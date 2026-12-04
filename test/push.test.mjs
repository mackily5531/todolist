// 送信判定と入力チェックのテスト: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickDue, pruneSent, isValidSubscription, cleanTasks } from '../netlify/lib/push.mjs';

const MIN = 60000;
const now = Date.UTC(2026, 11, 4, 3, 0);
const task = (o) => ({ id: 'a', title: 'テスト', due: now + 10 * MIN, pre: 5, done: false, ...o });

test('事前通知:時刻前は送らない、時刻になったら送る', () => {
  assert.equal(pickDue([task()], {}, now).length, 0);
  const jobs = pickDue([task({ due: now + 4 * MIN })], {}, now);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].payload.title, 'あと4分');
});

test('期限:時刻が来たら1回だけ送る', () => {
  const t = task({ due: now - 1000 });
  const jobs = pickDue([t], {}, now);
  assert.deepEqual(jobs.map((j) => j.payload.title), ['時間になりました']);
  assert.equal(pickDue([t], { [jobs[0].key]: now }, now).length, 0);
});

test('事前通知を逃して期限を過ぎていたら、期限の通知だけ送る', () => {
  assert.deepEqual(pickDue([task({ due: now - MIN })], {}, now).map((j) => j.key), [`a:${now - MIN}:due`]);
});

test('完了済み・24時間以上前の期限は送らない', () => {
  assert.equal(pickDue([task({ due: now - MIN, done: true })], {}, now).length, 0);
  assert.equal(pickDue([task({ due: now - 25 * 60 * MIN })], {}, now).length, 0);
});

test('期限を延長すると、また通知される', () => {
  const sent = { [`a:${now - MIN}:due`]: now };
  assert.equal(pickDue([task({ due: now + 2 * MIN })], sent, now).length, 1);
  assert.deepEqual(pruneSent([task({ due: now + 2 * MIN })], sent), {});
});

test('購読情報のチェック', () => {
  const keys = { p256dh: 'x', auth: 'y' };
  assert.ok(isValidSubscription({ endpoint: 'https://web.push.apple.com/abc', keys }));
  assert.ok(isValidSubscription({ endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys }));
  assert.ok(!isValidSubscription({ endpoint: 'https://evil.example.com/x', keys }));
  assert.ok(!isValidSubscription({ endpoint: 'http://web.push.apple.com/x', keys }));
  assert.ok(!isValidSubscription({ endpoint: 'https://web.push.apple.com/x' }));
});

test('タスクの整形:不正な値を落とし、長さを制限', () => {
  const out = cleanTasks([{ id: '1', title: ' a '.repeat(50), due: now, pre: 7 }, { id: '', title: 'x', due: now }, { id: '2', title: 'b', due: 'x' }]);
  assert.equal(out.length, 1);
  assert.equal(out[0].pre, 0);
  assert.ok(out[0].title.length <= 80);
  assert.equal(cleanTasks('x'), null);
});
