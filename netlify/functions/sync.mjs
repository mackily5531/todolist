// POST   /api/sync  { subscription, tasks } → この端末のタスク一覧を保存(丸ごと上書き)
// DELETE /api/sync  { endpoint }            → この端末の購読を解除
import { store, keyFor, isValidSubscription, cleanTasks } from '../lib/push.mjs';

const MAX_BODY = 100 * 1024;

export default async (req) => {
  if (req.method !== 'POST' && req.method !== 'DELETE') {
    return new Response('Method Not Allowed', { status: 405 });
  }
  const text = await req.text();
  if (text.length > MAX_BODY) return new Response('Too Large', { status: 413 });
  let body;
  try { body = JSON.parse(text); } catch { return new Response('Bad JSON', { status: 400 }); }

  const s = store();

  if (req.method === 'DELETE') {
    if (typeof body.endpoint !== 'string') return new Response('Bad Request', { status: 400 });
    const key = keyFor(body.endpoint);
    await Promise.all([s.delete(`subs/${key}`), s.delete(`sent/${key}`)]);
    return new Response(null, { status: 204 });
  }

  const { subscription } = body;
  const tasks = cleanTasks(body.tasks);
  if (!isValidSubscription(subscription) || !tasks) {
    return new Response('Bad Request', { status: 400 });
  }
  await s.setJSON(`subs/${keyFor(subscription.endpoint)}`, {
    subscription: { endpoint: subscription.endpoint, keys: { p256dh: subscription.keys.p256dh, auth: subscription.keys.auth } },
    tasks,
    updatedAt: Date.now(),
  });
  return Response.json({ ok: true, count: tasks.length });
};

export const config = { path: '/api/sync' };
