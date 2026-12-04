// サーバー側の共通処理:保存先、VAPID鍵、入力チェック、「今送るべき通知」の判定
import { getStore } from '@netlify/blobs';
import { generateVAPIDKeys, setVapidDetails } from 'web-push';
import { createHash } from 'node:crypto';

const MIN = 60 * 1000;
const PRE_OPTIONS = [0, 5, 15, 60];
const MAX_TASKS = 200;

// 購読情報・送信済み記録・設定を保存するストア
// strong: 書き込み直後の読み込みでも最新が返る(既定は反映に最大60秒かかる)
export const store = () => getStore({ name: 'todo-push', consistency: 'strong' });

// エンドポイントURLから保存用のキーを作る(URLそのものをキーにしない)
export const keyFor = (endpoint) => createHash('sha256').update(endpoint).digest('hex').slice(0, 32);

// ---------- VAPID鍵 ----------
// 初回アクセス時に自動で作ってBlobsに保存する。環境変数を設定すればそちらを優先。
export async function getVapidKeys() {
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    return { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY };
  }
  const s = store();
  const saved = await s.get('config/vapid', { type: 'json' });
  if (saved) return saved;
  const keys = generateVAPIDKeys();
  // 同時アクセスで2つ作られても、先に保存された方だけを使う
  await s.setJSON('config/vapid', keys, { onlyIfNew: true });
  return s.get('config/vapid', { type: 'json' });
}

export async function setupWebPush() {
  const keys = await getVapidKeys();
  // Appleはsubjectに有効な https: か mailto: を求める。Netlifyは公開URLを process.env.URL に入れてくれる
  const subject = process.env.VAPID_SUBJECT || process.env.URL || 'mailto:todo@example.com';
  setVapidDetails(subject, keys.publicKey, keys.privateKey);
}

// ---------- 入力チェック ----------
// 主要なプッシュサービス以外への送信を拒否(このサーバーを踏み台にされないように)
const PUSH_HOSTS = [
  'fcm.googleapis.com',
  'web.push.apple.com',
  'updates.push.services.mozilla.com',
  'push.services.mozilla.com',
  'notify.windows.com',
];
export function isValidSubscription(sub) {
  if (!sub || typeof sub.endpoint !== 'string' || sub.endpoint.length > 1000) return false;
  let url;
  try { url = new URL(sub.endpoint); } catch { return false; }
  if (url.protocol !== 'https:') return false;
  if (!PUSH_HOSTS.some((h) => url.hostname === h || url.hostname.endsWith('.' + h))) return false;
  return typeof sub.keys?.p256dh === 'string' && typeof sub.keys?.auth === 'string';
}

export function cleanTasks(list) {
  if (!Array.isArray(list)) return null;
  return list.slice(0, MAX_TASKS).flatMap((t) => {
    const due = Number(t?.due);
    const id = String(t?.id ?? '').slice(0, 40);
    const title = String(t?.title ?? '').trim().slice(0, 80);
    if (!id || !title || !Number.isFinite(due)) return [];
    const pre = PRE_OPTIONS.includes(Number(t.pre)) ? Number(t.pre) : 0;
    return [{ id, title, due, pre, done: Boolean(t.done) }];
  });
}

// ---------- 送信判定(純粋関数なのでテストしやすい) ----------
// tasks と送信済み記録 sent から、今送るべき通知の一覧を返す
// sent のキーは `${id}:${due}:pre|due`。期限を延長すると due が変わるので、また通知される
export function pickDue(tasks, sent, now) {
  const out = [];
  for (const t of tasks) {
    if (t.done) continue;
    const dueKey = `${t.id}:${t.due}:due`;
    const preKey = `${t.id}:${t.due}:pre`;
    if (now >= t.due) {
      // 期限を過ぎてから24時間以上たったものは送らない(長期間オフだった場合の大量通知を防ぐ)
      if (!sent[dueKey] && now - t.due < 24 * 60 * MIN) {
        out.push({ key: dueKey, payload: { title: '時間になりました', body: t.title, tag: t.id } });
      }
    } else if (t.pre && now >= t.due - t.pre * MIN && !sent[preKey]) {
      const left = Math.ceil((t.due - now) / MIN);
      out.push({ key: preKey, payload: { title: `あと${left}分`, body: t.title, tag: t.id } });
    }
  }
  return out;
}

// 今のタスクに対応しない送信済み記録を捨てる
export function pruneSent(tasks, sent) {
  const live = new Set(tasks.flatMap((t) => [`${t.id}:${t.due}:due`, `${t.id}:${t.due}:pre`]));
  return Object.fromEntries(Object.entries(sent).filter(([k]) => live.has(k)));
}
