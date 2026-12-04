// 1分ごとに実行:期限・事前通知の時刻が来たタスクにWeb Pushを送る
import { sendNotification } from 'web-push';
import { store, setupWebPush, pickDue, pruneSent } from '../lib/push.mjs';

const STALE = 60 * 24 * 60 * 60 * 1000; // 60日更新のない購読は削除

export default async () => {
  await setupWebPush();
  const s = store();
  const now = Date.now();
  const { blobs } = await s.list({ prefix: 'subs/' });
  let sentCount = 0;

  await Promise.all(blobs.map(async ({ key }) => {
    const id = key.slice('subs/'.length);
    const rec = await s.get(key, { type: 'json' });
    if (!rec) return;

    if (now - rec.updatedAt > STALE) {
      await Promise.all([s.delete(key), s.delete(`sent/${id}`)]);
      return;
    }

    const sent = (await s.get(`sent/${id}`, { type: 'json' })) || {};
    const jobs = pickDue(rec.tasks, sent, now);
    if (!jobs.length) return;

    for (const job of jobs) {
      try {
        await sendNotification(rec.subscription, JSON.stringify(job.payload), { TTL: 60 * 60 });
        sent[job.key] = now;
        sentCount++;
      } catch (err) {
        // 404/410 = 購読が無効(アプリ削除・通知オフなど)→ 削除して終わり
        if (err.statusCode === 404 || err.statusCode === 410) {
          await Promise.all([s.delete(key), s.delete(`sent/${id}`)]);
          return;
        }
        console.error('push failed', err.statusCode, err.body);
      }
    }
    await s.setJSON(`sent/${id}`, pruneSent(rec.tasks, sent));
  }));

  console.log(`checked ${blobs.length} subscriptions, sent ${sentCount}`);
};

export const config = { schedule: '* * * * *' };
