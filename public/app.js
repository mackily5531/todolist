{
  const KEY = 'deadline-todo-v1';
  const $ = (id) => document.getElementById(id);
  const MIN = 60 * 1000;

  // ---------- 保存と読み込み ----------
  let tasks = load();
  let filter = 'open';
  let lastDeleted = null;
  let toastTimer = null;

  function load() {
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) return JSON.parse(raw);
    } catch (e) { /* 使えない環境では無視 */ }
    const now = Date.now();
    return [
      { id: uid(), title: '企画書の下書きを仕上げる', created: now - 20 * MIN, due: now + 25 * MIN, pre: 5, done: false, sample: true },
      { id: uid(), title: '帰りに牛乳を買う', created: now, due: now + 180 * MIN, pre: 15, done: false, sample: true },
    ];
  }
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(tasks)); } catch (e) { /* 保存できなくても動作は続ける */ }
    scheduleSync();
  }
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

  // ---------- 日時ユーティリティ ----------
  const pad = (n) => String(n).padStart(2, '0');
  function toInputValue(d) {
    // datetime-local はローカル時刻の "YYYY-MM-DDTHH:MM" を受け取る(toISOStringはUTCなので使わない)
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  function fmtLeft(ms) {
    const t = Math.floor(Math.abs(ms) / 1000);
    const d = Math.floor(t / 86400), h = Math.floor(t % 86400 / 3600), m = Math.floor(t % 3600 / 60), s = t % 60;
    if (d > 0) return `${d}日${h}時間`;
    if (h > 0) return `${h}:${pad(m)}:${pad(s)}`;
    return `${pad(m)}:${pad(s)}`;
  }
  const WD = ['日', '月', '火', '水', '木', '金', '土'];
  function fmtDue(ts) {
    const d = new Date(ts);
    return `${d.getMonth() + 1}/${d.getDate()}(${WD[d.getDay()]}) ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ---------- 通知 ----------
  const canNotify = 'Notification' in window;
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isStandalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const canPush = 'serviceWorker' in navigator && 'PushManager' in window;
  let audioCtx = null;
  let swReg = null;
  let pushSub = null;      // サーバー通知の購読情報
  let syncState = 'off';   // off / ok / error
  let syncTimer = null;

  // Service Worker を登録(iOSのホーム画面アプリでは、通知はSW経由でしか出せない)
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js')
      .then(() => navigator.serviceWorker.ready)
      .then(async (reg) => {
        swReg = reg;
        // 以前サーバー通知をオンにしていれば、その購読を使って同期
        pushSub = canPush ? await reg.pushManager.getSubscription() : null;
        if (pushSub) syncNow();
        updateNotifyUI();
      })
      .catch(() => { /* 埋め込み表示などでは登録できない */ });
  }

  function updateNotifyUI() {
    const btn = $('notifyBtn'), note = $('notifyNote');
    if (!canNotify) {
      btn.hidden = true;
      note.textContent = isIOS && !isStandalone
        ? 'iPhoneで通知を使うには、共有ボタン →「ホーム画面に追加」をして、ホーム画面のアイコンから開いてください。'
        : 'このブラウザは通知に対応していません。期限はページ内のアラートと音でお知らせします。';
      return;
    }
    const p = Notification.permission;
    const pushOn = p === 'granted' && pushSub;
    btn.classList.toggle('granted', Boolean(pushOn));
    btn.disabled = p === 'denied' || Boolean(pushOn);
    if (p === 'denied') {
      btn.textContent = '通知ブロック中';
      note.textContent = '通知がブロックされています。ブラウザやiPhoneの設定から許可してください(ページ内アラートと音は動作します)。';
    } else if (p === 'default') {
      btn.textContent = '通知を許可する';
      note.textContent = '通知を許可すると、アプリを閉じていても期限をお知らせします。';
    } else if (!pushOn) {
      btn.textContent = canPush && swReg ? '閉じても通知を受け取る' : '通知オン';
      btn.disabled = !(canPush && swReg);
      note.textContent = '通知オン(このページを開いている間だけ)。';
    } else {
      btn.textContent = '通知オン';
      note.textContent = syncState === 'error'
        ? 'サーバーと同期できませんでした。通信できる状態で開き直すと再送します。'
        : '通知オン。アプリを閉じていても、期限と事前通知が届きます(1分ほど遅れることがあります)。';
    }
  }

  async function onNotifyBtn() {
    unlockAudio();
    if (Notification.permission === 'default') {
      try { await Notification.requestPermission(); } catch (e) { /* 埋め込み表示などで拒否される場合あり */ }
    }
    if (Notification.permission === 'granted') await enablePush();
    updateNotifyUI();
  }

  // ---------- サーバー通知(Web Push) ----------
  // VAPID公開鍵(base64url)を、subscribe() が受け取れる Uint8Array に変換
  function b64ToBytes(b64) {
    const pad = '='.repeat((4 - (b64.length % 4)) % 4);
    const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(raw, (c) => c.charCodeAt(0));
  }

  async function enablePush() {
    if (!canPush || !swReg || pushSub) return;
    try {
      const res = await fetch('/api/vapid-key');
      if (!res.ok) throw new Error('vapid ' + res.status);
      const { publicKey } = await res.json();
      pushSub = await swReg.pushManager.subscribe({
        userVisibleOnly: true, // 届いたら必ず通知を表示する約束(Chrome/Safariで必須)
        applicationServerKey: b64ToBytes(publicKey),
      });
      await syncNow();
    } catch (e) {
      console.error(e);
      syncState = 'error';
    }
  }

  // タスク一覧をサーバーへ送る(端末ごとに丸ごと上書き)
  async function syncNow() {
    if (!pushSub) return;
    try {
      const res = await fetch('/api/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subscription: pushSub.toJSON(),
          tasks: tasks.map(({ id, title, due, pre, done }) => ({ id, title, due, pre, done })),
        }),
      });
      syncState = res.ok ? 'ok' : 'error';
    } catch (e) {
      syncState = 'error';
    }
    updateNotifyUI();
  }
  // 連続で変更されたときは最後の1回だけ送る
  function scheduleSync() {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(syncNow, 800);
  }

  function unlockAudio() {
    // ブラウザはユーザー操作の後でないと音を鳴らせないので、最初のクリックで準備しておく
    if (audioCtx) return;
    try { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { audioCtx = null; }
  }
  function beep() {
    if (!audioCtx) return;
    const t0 = audioCtx.currentTime;
    [0, 0.25, 0.5].forEach((off) => {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.frequency.value = 880;
      g.gain.setValueAtTime(0.0001, t0 + off);
      g.gain.exponentialRampToValueAtTime(0.25, t0 + off + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + off + 0.18);
      o.connect(g).connect(audioCtx.destination);
      o.start(t0 + off); o.stop(t0 + off + 0.2);
    });
  }

  function notify(title, body) {
    // 1) OSの通知
    // サーバー通知が動いているときはサーバーが送るので、二重にならないようここでは出さない
    // iOSは new Notification() に未対応なので、SWがあれば showNotification() を使う
    const serverHandles = pushSub && syncState !== 'error';
    if (canNotify && Notification.permission === 'granted' && !serverHandles) {
      const opts = { body, tag: title + body, icon: 'icons/icon-192.png' };
      if (swReg) swReg.showNotification(title, opts).catch(() => {});
      else {
        try { new Notification(title, opts); } catch (e) { /* 失敗しても続行 */ }
      }
    }
    // 2) ページ内アラートと音(通知が使えない環境の代わり)
    $('alertText').textContent = `${title}:${body}`;
    $('alert').hidden = false;
    beep();
    // 3) 別タブにいる時はタブのタイトルで知らせる
    if (document.hidden) document.title = `⏰ ${body}`;
  }

  // ---------- 描画 ----------
  function visible() {
    const list = tasks.filter((t) => filter === 'all' || (filter === 'done' ? t.done : !t.done));
    return list.sort((a, b) => (a.done - b.done) || (a.due - b.due));
  }

  function render() {
    const list = visible();
    $('list').innerHTML = list.map((t) => `
      <li class="item${t.done ? ' done' : ''}" data-id="${esc(t.id)}">
        <button class="check" type="button" data-act="toggle" aria-label="${t.done ? '未完了に戻す' : '完了にする'}"></button>
        <div>
          <div class="ttl">${esc(t.title)}</div>
          <div class="meta">期限 ${fmtDue(t.due)}${t.pre ? ` ・ ${t.pre}分前に通知` : ''}</div>
        </div>
        <div class="left"><small></small><b></b></div>
        <div class="acts">
          ${t.done ? '' : '<button class="del" type="button" data-act="extend">+10分</button>'}
          <button class="del" type="button" data-act="delete">削除</button>
        </div>
        <div class="track"><div class="fill"></div></div>
      </li>`).join('');
    const open = tasks.filter((t) => !t.done).length;
    $('count').textContent = `未完了 ${open}件 / 全${tasks.length}件`;
    $('empty').hidden = list.length > 0;
    $('sampleNote').hidden = !tasks.some((t) => t.sample);
    tick(false);
  }

  // 毎秒:残り時間の表示だけ更新し、通知の判定をする
  function tick(check = true) {
    const now = Date.now();
    let changed = false;

    if (check) {
      for (const t of tasks) {
        if (t.done) continue;
        if (t.pre && !t.preSent && now >= t.due - t.pre * MIN && now < t.due) {
          t.preSent = true; changed = true;
          notify(`あと${Math.ceil((t.due - now) / MIN)}分`, t.title);
        }
        if (!t.dueSent && now >= t.due) {
          t.dueSent = true; changed = true;
          notify('時間になりました', t.title);
        }
      }
      if (changed) save();
    }

    for (const li of $('list').children) {
      const t = tasks.find((x) => x.id === li.dataset.id);
      if (!t) continue;
      const left = t.due - now;
      const ratio = Math.min(1, Math.max(0, (now - t.created) / Math.max(1, t.due - t.created)));
      li.classList.toggle('over', !t.done && left <= 0);
      li.classList.toggle('soon', !t.done && left > 0 && left <= Math.max(t.pre, 10) * MIN);
      li.querySelector('small').textContent = t.done ? '' : left > 0 ? '残り' : '超過';
      li.querySelector('b').textContent = t.done ? '完了' : fmtLeft(left);
      li.querySelector('.fill').style.width = `${(t.done ? 1 : ratio) * 100}%`;
    }
  }

  // ---------- 操作 ----------
  function resetDue() {
    $('due').value = toInputValue(new Date(Date.now() + 30 * MIN));
  }

  $('addForm').addEventListener('submit', (e) => {
    e.preventDefault();
    unlockAudio();
    const title = $('title').value.trim();
    const due = new Date($('due').value).getTime();
    if (!title || Number.isNaN(due)) return;
    if (due <= Date.now()) {
      $('due').setCustomValidity('今より後の日時を選んでください');
      $('due').reportValidity();
      return;
    }
    tasks.push({ id: uid(), title, created: Date.now(), due, pre: Number($('pre').value), done: false });
    save();
    $('title').value = '';
    resetDue();
    if (filter === 'done') setFilter('open'); else render();
    $('title').focus();
  });
  $('due').addEventListener('input', () => $('due').setCustomValidity(''));

  document.querySelector('.quick').addEventListener('click', (e) => {
    const v = e.target.dataset.min;
    if (!v) return;
    let d;
    if (v === 'eod') { d = new Date(); d.setHours(23, 59, 0, 0); }
    else d = new Date(Date.now() + Number(v) * MIN);
    $('due').value = toInputValue(d);
    $('due').setCustomValidity('');
  });

  $('list').addEventListener('click', (e) => {
    const act = e.target.dataset.act;
    const li = e.target.closest('.item');
    if (!act || !li) return;
    unlockAudio();
    const i = tasks.findIndex((t) => t.id === li.dataset.id);
    const t = tasks[i];
    if (act === 'toggle') t.done = !t.done;
    if (act === 'extend') {
      // 期限を延長:超過していたら「今から10分後」、まだなら「期限+10分」
      t.due = Math.max(t.due, Date.now()) + 10 * MIN;
      t.preSent = false; t.dueSent = false;
    }
    if (act === 'delete') {
      lastDeleted = { task: t, index: i };
      tasks.splice(i, 1);
      showToast(`「${t.title}」を削除しました`);
    }
    save();
    render();
  });

  function showToast(msg) {
    $('toastText').textContent = msg;
    $('toast').hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { $('toast').hidden = true; lastDeleted = null; }, 5000);
  }
  $('undoBtn').addEventListener('click', () => {
    if (!lastDeleted) return;
    tasks.splice(lastDeleted.index, 0, lastDeleted.task);
    lastDeleted = null;
    $('toast').hidden = true;
    save();
    render();
  });

  function setFilter(f) {
    filter = f;
    for (const b of document.querySelectorAll('.tabs button')) b.classList.toggle('on', b.dataset.f === f);
    render();
  }
  document.querySelector('.tabs').addEventListener('click', (e) => {
    if (e.target.dataset.f) setFilter(e.target.dataset.f);
  });

  $('alertClose').addEventListener('click', () => { $('alert').hidden = true; });
  $('notifyBtn').addEventListener('click', onNotifyBtn);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      document.title = '期限つきTodo';
      if (syncState === 'error') syncNow(); // 失敗していたら開き直したときに再送
    }
  });

  // ---------- 開始 ----------
  resetDue();
  updateNotifyUI();
  render();
  setInterval(tick, 1000);
}
