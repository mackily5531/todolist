// GET /api/vapid-key → ブラウザが購読するときに使う公開鍵を返す
import { getVapidKeys } from '../lib/push.mjs';

export default async (req) => {
  if (req.method !== 'GET') return new Response('Method Not Allowed', { status: 405 });
  const { publicKey } = await getVapidKeys();
  return Response.json({ publicKey });
};

export const config = { path: '/api/vapid-key' };
