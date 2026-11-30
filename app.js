// ワリカジ 本体
{
const TAGS = ['料理','冷凍調理','洗い物','買い出し','献立・在庫','洗濯','掃除','ゴミ出し','整理整頓','お金管理','手続き・連絡','アプリ作成','その他'];
const ICONS = ['','🌿','🍳','🧺','🧹','🐈','🐕','⛰️','☕','🌙','🍙','⭐'];
const PHR = ['いつもありがとう','助かった！','ごちそうさま！','おつかれさま','気づいてくれてありがとう'];
const H = 3600e3, M = 60e3;

const $ = (id) => document.getElementById(id);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = (n) => String(n).padStart(2, '0');
const ms = (iso) => new Date(iso).getTime();
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => ymd(new Date());
const jd = (s) => { const [y, m, d] = s.split('-'); return `${y}年${+m}月${+d}日`; };
const hm = (t) => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const md = (t) => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()}`; };
const dur = (x) => { const m = Math.round(x / M); return m >= 60 ? `${Math.floor(m / 60)}時間${m % 60 ? (m % 60) + '分' : ''}` : `${m}分`; };
const hrs = (x) => (x / H).toFixed(1) + 'h';
const toLocal = (t) => { const d = new Date(t); return `${ymd(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const fromLocal = (v) => (v ? new Date(v).toISOString() : null);
const addDays = (s, n) => { const d = new Date(s + 'T12:00:00'); d.setDate(d.getDate() + n); return ymd(d); };
const monthEnd = (s, n) => { const d = new Date(s + 'T12:00:00'); return ymd(new Date(d.getFullYear(), d.getMonth() + n, 0)); };
const pct = (a, b) => (a + b ? Math.round((a / (a + b)) * 100) : 0);

let sb;
const S = {
  session: null, me: null, members: [], open: null, closed: [], records: [], timer: null,
  past: {},            // 締めた期間の id → 記録（割合タブで開いたときに読む）
  tab: 'top', view: 'all', sel: 'cur', show: 10,
  localTags: [], timeEdit: false, toast: '', busy: false,
  login: { step: 0, email: '', err: '' },
  editRec: null, confirm: false, settleEdit: false, next: null,
  prof: null, thxFor: null, thxMsg: '', fatal: '',
  push: 'checking', pushMsg: '',
  sc: { date: undefined, key: '', msg: '' },  // ショートカット用キー（key は発行した直後だけ持つ）  // 通知の状態: unsupported / install / off / on / denied
};

const other = () => S.members.find((m) => m.user_id !== S.me.user_id) || { slot: S.me.slot === 'a' ? 'b' : 'a', name: '相手', icon: '' };
const mem = (uid) => S.members.find((m) => m.user_id === uid) || other();
const bySlot = (sl) => S.members.find((m) => m.slot === sl) || { slot: sl, name: sl === 'a' ? 'A' : 'B', icon: '' };
const nm = (m) => esc(m.name);
const av = (m, sz = 28, ic) => {
  const i = ic === undefined ? m.icon : ic;
  const st = `width:${sz}px;height:${sz}px;font-size:${Math.round(sz * 0.5)}px`;
  return i && i.startsWith('data:image/')
    ? `<img class="av ${m.slot}" style="${st}" src="${esc(i)}" alt="">`
    : `<span class="av ${m.slot}" style="${st}">${i ? esc(i) : esc([...m.name][0] || '?')}</span>`;
};

// ---------- 起動 ----------
async function init() {
  const cfg = window.KAJI_CONFIG || {};
  sb = supabase.createClient(cfg.url, cfg.anonKey, { auth: { persistSession: true, detectSessionInUrl: false, storageKey: 'warikaji-auth' } }); // RSSリーダー（同じ github.io）とログイン状態を分ける
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  const { data } = await sb.auth.getSession();
  S.session = data.session;
  if (S.session) await enter(); else render();
  document.addEventListener('visibilitychange', () => { if (!document.hidden && S.me) load().then(render); });
}

async function enter() {
  const { data, error } = await sb.rpc('kaji_join');
  if (error) {
    await sb.auth.signOut();
    S.session = null;
    S.login = { step: 0, email: '', err: 'このアプリは登録された2人だけが使えます' };
    return render();
  }
  S.me = data;
  await load();
  await checkPush();
  render();
}

async function load() {
  const [m, p, r, t] = await Promise.all([
    sb.from('kaji_members').select('*').order('slot'),
    sb.from('kaji_periods').select('*').order('start_date', { ascending: false }),
    sb.from('kaji_records').select('*').is('period_id', null).order('start_at', { ascending: false }),
    sb.from('kaji_timers').select('*').maybeSingle(),
  ]);
  const err = m.error || p.error || r.error || t.error;
  if (err) { S.toast = '読み込みに失敗しました。通信を確認してね'; return; }
  S.members = m.data;
  S.me = S.members.find((x) => x.user_id === S.me.user_id) || S.me;
  S.open = p.data.find((x) => !x.closed_at) || null;
  S.closed = p.data.filter((x) => x.closed_at);
  S.records = r.data;
  S.timer = t.data;
}

const expired = () => !S.open || today() > S.open.end_date;

async function run(fn) {
  if (S.busy) return;
  S.busy = true;
  try { await fn(); } catch (e) { S.toast = '保存に失敗しました：' + (e.message || e); }
  S.busy = false;
  render();
}
const ok = (res) => { if (res.error) throw res.error; return res.data; };

// ---------- 通知 ----------
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent);
const noBanner = () => { try { return localStorage.getItem('kaji-push-banner') === 'hide'; } catch { return false; } };

async function checkPush() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    S.push = isIOS() && !standalone() ? 'install' : 'unsupported'; return;
  }
  if (Notification.permission === 'denied') { S.push = 'denied'; return; }
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    S.push = sub && Notification.permission === 'granted' ? 'on' : 'off';
    if (sub) await saveSub(sub); // 端末の登録を最新にしておく
  } catch { S.push = 'off'; }
}

async function saveSub(sub) {
  const j = sub.toJSON();
  ok(await sb.from('kaji_push_subs').upsert({ endpoint: j.endpoint, user_id: S.me.user_id, p256dh: j.keys.p256dh, auth: j.keys.auth }));
}

function b64u(s) {
  const p = '='.repeat((4 - (s.length % 4)) % 4), b = atob((s + p).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}

async function enablePush() {
  const perm = await Notification.requestPermission(); // ボタンを押した直後に呼ぶ必要がある（iPhone）
  if (perm !== 'granted') { S.push = perm === 'denied' ? 'denied' : 'off'; return; }
  const reg = await navigator.serviceWorker.ready;
  const sub = (await reg.pushManager.getSubscription()) || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64u(window.KAJI_CONFIG.vapidKey) });
  await saveSub(sub);
  S.push = 'on';
  S.pushMsg = '通知をオンにしました。テストを送ってみてね';
}

async function disablePush() {
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  if (sub) { ok(await sb.from('kaji_push_subs').delete().eq('endpoint', sub.endpoint)); await sub.unsubscribe(); }
  S.push = 'off'; S.pushMsg = 'この端末の通知をオフにしました';
}

// 相手への通知・メールを頼む（失敗しても記録そのものには影響しない）
function notify(action, extra) {
  sb.functions.invoke('kaji', { body: { action, ...extra } }).then(({ error }) => { if (error) console.warn('notify', action, error); });
}

const FN_URL = () => window.KAJI_CONFIG.url + '/functions/v1/kaji';

async function loadScDate() {
  const { data } = await sb.rpc('kaji_shortcut_key_date');
  S.sc.date = data || null;
  render();
}

function scSection() {
  const c = S.sc;
  const copyRow = (label, v, id) => `<div style="margin-top:8px"><small style="color:var(--mute)">${label}</small>
    <div style="display:grid;grid-template-columns:minmax(0,1fr) auto;gap:6px;margin-top:2px"><input type="text" id="${id}" readonly value="${esc(v)}" style="margin:0;font-size:14px"><button class="btn ghost" style="width:auto;margin:0;min-height:40px;padding:6px 12px" data-a="copy" data-copy="${id}">コピー</button></div></div>`;
  return `<label style="margin-top:20px">Siri・ショートカット</label>
  <p style="margin:4px 0 0;font-size:15px">${c.date === undefined ? '確認中…' : c.date ? `キーは発行済みです（${new Date(c.date).toLocaleDateString('ja-JP')}）。` : 'iPhoneのショートカットから start / end / 保存するためのキーを発行します。'}</p>
  ${c.key ? copyRow('ショートカット用キー（この画面を閉じると二度と表示されません）', c.key, 'sckey') + copyRow('送り先URL', FN_URL(), 'scurl') : ''}
  ${c.date !== undefined ? `<button class="btn ${c.date ? 'ghost' : ''}" data-a="scKey">${c.date ? 'キーを作り直す（古いキーは使えなくなります）' : 'キーを発行する'}</button>` : ''}
  ${c.msg ? `<p class="hint" style="text-align:left">${esc(c.msg)}</p>` : ''}`;
}

function pushSection() {
  const t = {
    checking: '確認中…',
    install: 'iPhoneでは、Safariの共有ボタン →「ホーム画面に追加」から開くと通知を受け取れます。',
    unsupported: 'このブラウザは通知に対応していません。',
    denied: '通知が拒否されています。iPhoneの「設定 → 通知 → ワリカジ」から許可してね。',
    off: '相手が家事を保存したときや、ありがとうが届いたときに、この端末にお知らせします。',
    on: 'この端末で通知を受け取っています。',
  }[S.push];
  return `<label style="margin-top:14px">通知</label><p style="margin:4px 0 0;font-size:15px">${t}</p>
  ${S.push === 'off' ? '<button class="btn" data-a="pushOn">この端末で通知を受け取る</button>' : ''}
  ${S.push === 'on' ? '<div class="row"><button class="btn ghost" data-a="pushTest">テストを送る</button><button class="btn ghost" data-a="pushOff">オフにする</button></div>' : ''}
  ${S.pushMsg ? `<p class="hint" style="text-align:left">${esc(S.pushMsg)}</p>` : ''}`;
}

// ---------- 画面 ----------
function render() {
  const R = $('root');
  if (!S.session || !S.me) { R.innerHTML = S.session ? '<div class="loading">読み込み中…</div>' : loginView(); return; }
  const p = S.open;
  R.innerHTML = `<div class="app" data-u="${S.me.slot}">
  <header><div class="brand">ワリカジ</div><div class="who"><button class="prof" data-a="profile" aria-label="プロフィールを編集">${av(S.me, 32)}<b>${nm(S.me)}</b></button><button class="editlink" style="margin:0" data-a="logout">ログアウト</button></div></header>
  <div class="period">精算期間 ${p ? `${jd(p.start_date)}〜${jd(p.end_date)}` : '未設定'}</div>
  <main>${S.tab === 'top' ? topView() : S.tab === 'ratio' ? ratioView() : settleView()}</main>
  <nav>${[['top', '記録'], ['ratio', '割合'], ['settle', '精算']].map(([k, l]) => `<button data-tab="${k}" aria-current="${S.tab === k}">${l}</button>`).join('')}</nav>
  ${S.editRec ? editSheet() : ''}${S.prof ? profSheet() : ''}${S.thxFor ? thxSheet() : ''}</div>`;
  tick();
}

function loginView() {
  const L = S.login;
  return `<div class="login">
  <div class="brand" style="font-size:34px;margin-bottom:6px">ワリカジ</div>
  <p style="color:var(--mute);margin:0 0 28px">ふたりの家事時間を記録して、精算期間ごとに割合を見るアプリ</p>
  ${L.step === 0
    ? `<form id="lf"><label for="em">メールアドレス</label><input type="email" id="em" required autocomplete="email" value="${esc(L.email)}"><div class="err">${esc(L.err)}</div><button class="btn" type="submit" ${S.busy ? 'disabled' : ''}>ログインコードを送る</button></form>
       <p class="hint" style="text-align:left">登録された2人のメールアドレスだけがログインできます。</p>`
    : `<form id="cf"><p style="margin:0 0 12px;font-size:15px">${esc(L.email)} にログインコードを送りました。メールに書かれた数字を入れてね。</p>
       <label for="code">ログインコード</label><input type="text" id="code" class="code" inputmode="numeric" autocomplete="one-time-code" maxlength="10" required><div class="err">${esc(L.err)}</div>
       <button class="btn" type="submit" ${S.busy ? 'disabled' : ''}>ログイン</button></form><button class="btn ghost" data-a="back">メールアドレスを変える</button>`}
  </div>`;
}

function topView() {
  const t = S.timer, running = t && !t.end_at, done = t && t.end_at;
  const tags = t ? t.tags : S.localTags;
  const mine = sums(S.records), o = other();
  const pushBanner = (S.push === 'off' || (S.push === 'install' && isIOS())) && !noBanner()
    ? `<div class="banner"><span>${S.push === 'off' ? '通知をオンにすると、相手の家事やありがとうが届きます' : 'ホーム画面に追加すると通知が届きます'}</span><span class="acts">${S.push === 'off' ? '<button data-a="pushOn">オンにする</button>' : ''}<button class="x" data-a="hideBanner" aria-label="閉じる">×</button></span></div>` : '';
  return `${pushBanner}${expired() ? `<div class="banner"><span>${S.open ? '精算期間が終わっています。' : '精算期間が未設定です。'}設定してね！</span><button data-tab="settle">${S.open ? '精算へ' : '設定する'}</button></div>` : ''}
  <div class="face">
   <div class="clock" id="clock">00:00:00</div>
   <div class="state">${running ? '家事中…' : done ? '終了。タグを選んで保存してね' : '始めるときに start'}</div>
   <div class="times">
    <div class="tbox"><small>開始</small>${S.timeEdit && t ? `<input type="datetime-local" id="rs" value="${toLocal(t.start_at)}">` : `<strong>${t ? hm(t.start_at) : '--:--'}</strong>`}</div>
    <div class="tbox"><small>終了</small>${S.timeEdit && done ? `<input type="datetime-local" id="re" value="${toLocal(t.end_at)}">` : `<strong>${done ? hm(t.end_at) : '--:--'}</strong>`}</div>
   </div>
   ${t ? `<button class="editlink" data-a="toggleEdit">${S.timeEdit ? '編集を終える' : '時間を編集する'}</button>` : ''}
   <div class="btns"><button class="big start" data-a="start" ${t ? 'disabled' : ''}>start</button><button class="big end" data-a="end" ${running ? '' : 'disabled'}>end</button></div>
  </div>
  <h2>やった家事（いくつでも）</h2>
  <div class="chips">${TAGS.map((x) => `<button class="chip" data-tag="${x}" aria-pressed="${tags.includes(x)}">${x}</button>`).join('')}</div>
  <button class="save" data-a="save" ${done && tags.length && !S.busy ? '' : 'disabled'}>保存して精算期間に加算</button>
  <p class="hint">${!done ? 'end を押すと保存できます' : tags.length ? `${dur(ms(t.end_at) - ms(t.start_at))}を保存します` : 'タグを1つ以上選んでね'}${t ? ' ・ <button class="editlink" style="margin:0;padding:0" data-a="reset">取り消す</button>' : ''}</p>
  ${S.toast ? `<div class="toast">${esc(S.toast)}</div>` : ''}
  <h2>今期の記録 <span style="font-size:14px;font-weight:500;color:var(--mute)">${nm(bySlot('a'))} ${hrs(mine.a)} ・ ${nm(bySlot('b'))} ${hrs(mine.b)}</span></h2>
  ${S.records.slice(0, S.show).map(recRow).join('') || '<p class="hint">まだ記録がありません</p>'}
  ${S.records.length > S.show ? `<button class="more" data-a="more">もっと見る（残り${S.records.length - S.show}件）</button>` : ''}
  <p class="hint">自分の記録はタップで時間・タグを直せます。${nm(o)}の記録の♡で「ありがとう」を送れます</p>`;
}

function recRow(x) {
  const u = mem(x.user_id), giver = x.user_id === S.me.user_id ? other() : S.me;
  const body = `${av(u)}<span><span class="t">${md(x.start_at)} ${hm(x.start_at)}–${hm(x.end_at)}</span><br><span class="tg">${esc(x.tags.join('・'))}</span>${x.thanks_msg ? `<span class="msg">${nm(giver)}「${esc(x.thanks_msg)}」</span>` : ''}</span>`;
  const d = dur(ms(x.end_at) - ms(x.start_at));
  return x.user_id === S.me.user_id
    ? `<button class="rec" data-rec="${x.id}">${body}<span class="d">${d}${x.thanks_msg ? '<small class="heart" aria-label="ありがとうをもらった">♥</small>' : ''}</span></button>`
    : `<div class="rec other">${body}<span class="d" style="display:flex;gap:8px;align-items:center">${d}<button class="thx" data-thx="${x.id}" aria-label="${x.thanks_msg ? 'ありがとうを送った' : 'ありがとうを送る'}" aria-pressed="${!!x.thanks_msg}" ${x.thanks_msg ? 'disabled' : ''}>${x.thanks_msg ? '♥' : '♡'}</button></span></div>`;
}

function editSheet() {
  const x = S.records.find((r) => r.id === S.editRec.id); if (!x) return '';
  const E = S.editRec;
  return `<div class="sheet" data-a="closeSheet"><div data-stop>
  <h2 style="margin-top:0">${av(S.me)} 記録を編集</h2>
  <label for="es">開始</label><input type="datetime-local" id="es" value="${toLocal(E.start_at)}">
  <label for="ee">終了</label><input type="datetime-local" id="ee" value="${toLocal(E.end_at)}">
  <label>家事タグ</label><div class="chips" style="margin:6px 0 4px">${TAGS.map((t) => `<button class="chip" data-etag="${t}" aria-pressed="${E.tags.includes(t)}">${t}</button>`).join('')}</div>
  <div class="err" id="ser"></div>
  <button class="btn" data-a="saveRec">変更を保存</button>
  <button class="btn ${S.confirm ? 'danger' : 'ghost'}" data-a="delRec">${S.confirm ? '本当に削除する' : 'この記録を削除'}</button>
  <button class="btn ghost" data-a="closeSheet">キャンセル</button></div></div>`;
}

function thxSheet() {
  const x = S.records.find((y) => y.id === S.thxFor); if (!x) return '';
  const u = mem(x.user_id);
  return `<div class="sheet" data-a="closeThx"><div data-stop>
  <h2 style="margin-top:0">${av(u)} ${nm(u)}にありがとう</h2>
  <p class="hint" style="text-align:left;margin:0 0 10px">${md(x.start_at)} ${hm(x.start_at)}–${hm(x.end_at)} ${esc(x.tags.join('・'))}（${dur(ms(x.end_at) - ms(x.start_at))}）</p>
  <label>ひとこと（えらぶか、自由に書く）</label>
  <div class="phr">${PHR.map((t) => `<button class="chip" data-phr="${t}" aria-pressed="${S.thxMsg === t}">${t}</button>`).join('')}</div>
  <input type="text" id="tm" maxlength="40" placeholder="ありがとう" value="${esc(S.thxMsg)}" style="width:100%;font-size:16px;padding:10px;border-radius:10px;border:1px solid var(--line);background:var(--bg)">
  <p class="hint" style="text-align:left">空のままなら「ありがとう」だけ届きます。送ったあとは取り消せません。</p>
  <button class="btn" data-a="sendThx">送る</button><button class="btn ghost" data-a="closeThx">やめる</button></div></div>`;
}

function profSheet() {
  const P = S.prof;
  return `<div class="sheet" data-a="closeProf"><div data-stop>
  <h2 style="margin-top:0">プロフィール</h2>
  <div style="text-align:center;margin-bottom:12px">${av({ ...S.me, name: P.name || S.me.name }, 88, P.icon)}</div>
  <label for="pn">表示名（10文字まで）</label><input type="text" id="pn" maxlength="10" value="${esc(P.name)}">
  <label>アイコン</label>
  <div class="icons">${ICONS.map((i) => `<button data-icon="${i}" aria-pressed="${P.icon === i}" aria-label="${i || '頭文字'}">${av(S.me, 40, i)}</button>`).join('')}</div>
  <label class="upl">写真をえらぶ<input type="file" id="pf" accept="image/*"></label>
  <p class="hint">${nm(other())}の名前とアイコンは、本人だけが変えられます</p>
  <div class="err" id="prer"></div>
  <button class="btn" data-a="saveProf">保存</button>
  ${pushSection()}
  ${scSection()}<button class="btn ghost" data-a="closeProf">キャンセル</button></div></div>`;
}

function sums(recs) {
  const o = { a: 0, b: 0, tag: {} };
  recs.forEach((r) => {
    const sl = mem(r.user_id).slot, d = ms(r.end_at) - ms(r.start_at);
    o[sl] += d;
    r.tags.forEach((t) => { o.tag[t] = o.tag[t] || { a: 0, b: 0 }; o.tag[t][sl] += d / r.tags.length; });
  });
  return o;
}

function donut(a, b, sz, w, center) {
  const r = (sz - w) / 2, c = 2 * Math.PI * r, t = a + b, pa = t ? a / t : 0, h = sz / 2;
  const ring = t
    ? `<circle cx="${h}" cy="${h}" r="${r}" fill="none" stroke="var(--b)" stroke-width="${w}"/><circle cx="${h}" cy="${h}" r="${r}" fill="none" stroke="var(--a)" stroke-width="${w}" stroke-dasharray="${c * pa} ${c}" transform="rotate(-90 ${h} ${h})"/>`
    : `<circle cx="${h}" cy="${h}" r="${r}" fill="none" stroke="var(--line)" stroke-width="${w}"/>`;
  return `<svg width="${sz}" height="${sz}" viewBox="0 0 ${sz} ${sz}" role="img" aria-label="${nm(bySlot('a'))} ${Math.round(pa * 100)}%">${ring}${center || ''}</svg>`;
}

function ratioView() {
  const opts = [];
  if (S.open || S.records.length) opts.push({ k: 'cur', l: S.open ? `今期 ${jd(S.open.start_date)}〜（集計中）` : '今期（集計中）' });
  S.closed.forEach((p) => opts.push({ k: 'p' + p.id, l: `${jd(p.start_date)}〜${jd(p.end_date)}（精算済み）` }));
  if (!opts.length) return '<h1>割合</h1><p class="hint" style="text-align:left">まだ記録がありません。記録タブから家事を始めてね。</p>';
  if (!opts.find((o) => o.k === S.sel)) S.sel = opts[0].k;
  let recs;
  if (S.sel === 'cur') recs = S.records;
  else {
    const id = S.sel.slice(1);
    if (!S.past[id]) { loadPast(id); return '<div class="loading">読み込み中…</div>'; }
    recs = S.past[id];
  }
  const o = sums(recs), pa = pct(o.a, o.b), A = bySlot('a'), B = bySlot('b');
  const tags = Object.entries(o.tag).sort((x, y) => y[1].a + y[1].b - (x[1].a + x[1].b));
  return `<h1>${!recs.length ? 'まだ記録がありません' : pa === 50 ? 'ちょうど半分ずつ' : pa > 50 ? `${nm(A)}が ${pa}% を担当` : `${nm(B)}が ${100 - pa}% を担当`}</h1>
  <label for="sel">精算期間</label><select id="sel">${opts.map((x) => `<option value="${x.k}" ${x.k === S.sel ? 'selected' : ''}>${x.l}</option>`).join('')}</select>
  <div class="seg"><button data-view="all" aria-pressed="${S.view === 'all'}">全体</button><button data-view="tag" aria-pressed="${S.view === 'tag'}">家事ごと</button></div>
  ${S.view === 'all'
    ? `<div class="hero">${donut(o.a, o.b, 240, 44, `<text x="120" y="116" text-anchor="middle" font-size="15" fill="var(--mute)">合計</text><text x="120" y="146" text-anchor="middle" font-size="30" font-weight="900" fill="var(--ink)" font-family="Zen Maru Gothic">${hrs(o.a + o.b)}</text>`)}
      <div class="legend"><div class="lg m"><small>${av(A, 22)} ${nm(A)}</small><b>${pa}%</b><span>${dur(o.a)}</span></div><div class="lg h"><small>${av(B, 22)} ${nm(B)}</small><b>${100 - pa}%</b><span>${dur(o.b)}</span></div></div></div>
      <p class="hint">${recs.length}件の記録から集計</p>`
    : `<div class="tags" style="margin-top:14px">${tags.map(([t, v]) => `<div class="tc">${donut(v.a, v.b, 52, 11)}<div><b>${esc(t)}</b><small><span style="color:var(--a);font-weight:700">${nm(A)} ${pct(v.a, v.b)}%</span> ・ <span style="color:var(--b);font-weight:700">${nm(B)} ${100 - pct(v.a, v.b)}%</span></small></div><span class="h">${hrs(v.a + v.b)}</span></div>`).join('')}</div>
      <p class="hint">複数タグの記録は、タグの数で時間を均等に割っています（1時間で料理・洗い物なら30分ずつ）</p>`}`;
}

async function loadPast(id) {
  const { data, error } = await sb.from('kaji_records').select('*').eq('period_id', id);
  S.past[id] = error ? [] : data;
  render();
}

function settleView() {
  const p = S.open;
  const form = (s, e, lbl) => `<div class="row"><div><label for="ps">開始日</label><input type="date" id="ps" value="${s}"></div><div><label for="pe">終了日（精算日）</label><input type="date" id="pe" value="${e}"></div></div><div class="err" id="per"></div><button class="btn" data-a="setPeriod">${lbl}</button>`;
  const last = S.closed[0];
  const ns = S.next?.s || (last ? addDays(last.end_date, 1) : today());
  return `<h1>精算</h1>
  ${p
    ? `<div class="card"><label>今の精算期間</label><p class="pbig">${jd(p.start_date)}〜<br>${jd(p.end_date)}</p>
      ${S.settleEdit ? form(p.start_date, p.end_date, 'この期間で保存') + '<button class="btn ghost" data-a="cancelEdit">やめる</button>' : '<button class="btn ghost" data-a="editPeriod">期間を編集</button>'}</div>
      <h2>精算を締める</h2>
      <p style="margin:0 0 4px;font-size:15px">期間が過ぎてから記録した家事も、締めるまでは今期に入ります。締めた時点までの家事時間で、ふたりの割合が確定します。確定した結果は割合画面の「精算済み」から見られます。</p>
      <button class="btn ${S.confirm ? 'danger' : ''}" data-a="close" ${S.busy ? 'disabled' : ''}>${S.confirm ? '本当に締める（取り消せません）' : '精算を締める'}</button>
      ${S.confirm ? '<button class="btn ghost" data-a="noClose">やめる</button>' : ''}`
    : `<div class="card"><p class="pbig">${S.closed.length ? '次の' : ''}精算期間を設定してね</p>${S.next ? '<p class="hint" style="text-align:left">精算を締めました。結果は割合画面で見られます。</p>' : ''}${form(ns, S.next?.e || monthEnd(ns, 2), '精算期間を設定')}</div>`}
  <p class="hint" style="text-align:left;margin-top:14px">精算日（終了日）の朝、ふたりにお知らせメールが自動で届きます。</p>`;
}

let timerId = null;
function tick() {
  clearInterval(timerId);
  const c = $('clock'); if (!c) return;
  const t = S.timer;
  const f = () => {
    const x = t ? (t.end_at ? ms(t.end_at) : Date.now()) - ms(t.start_at) : 0;
    const s = Math.max(0, Math.floor(x / 1000));
    c.textContent = `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;
  };
  f();
  if (t && !t.end_at) timerId = setInterval(f, 1000);
}

// ---------- 操作 ----------
function readTimerEdit() {
  const a = $('rs'), b = $('re'), out = {};
  if (a && a.value) out.start_at = fromLocal(a.value);
  if (b && b.value) out.end_at = fromLocal(b.value);
  return out;
}
function readRecEdit() {
  const a = $('es'), b = $('ee');
  if (a && a.value) S.editRec.start_at = fromLocal(a.value);
  if (b && b.value) S.editRec.end_at = fromLocal(b.value);
}

document.addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-a],[data-tab],[data-tag],[data-etag],[data-rec],[data-view],[data-thx],[data-phr],[data-icon]');
  const stop = ev.target.closest('[data-stop]');
  if (!b || b.disabled || (stop && !stop.contains(b))) return; // シートの中を押しても閉じない
  const d = b.dataset, a = d.a;
  if (d.tab) { S.tab = d.tab; S.confirm = false; S.toast = ''; S.settleEdit = false; return render(); }
  if (d.view) { S.view = d.view; return render(); }
  if (d.tag) {
    const t = d.tag, cur = S.timer ? S.timer.tags : S.localTags;
    const next = cur.includes(t) ? cur.filter((x) => x !== t) : [...cur, t];
    if (S.timer) { S.timer.tags = next; render(); sb.from('kaji_timers').update({ tags: next, updated_at: new Date().toISOString() }).eq('user_id', S.me.user_id).then(() => {}); }
    else { S.localTags = next; render(); }
    return;
  }
  if (d.etag) { readRecEdit(); const t = d.etag, E = S.editRec; E.tags = E.tags.includes(t) ? E.tags.filter((x) => x !== t) : [...E.tags, t]; return render(); }
  if (d.rec) { const x = S.records.find((r) => r.id === d.rec); S.editRec = { id: x.id, start_at: x.start_at, end_at: x.end_at, tags: [...x.tags] }; S.confirm = false; return render(); }
  if (d.thx) { S.thxFor = d.thx; S.thxMsg = ''; return render(); }
  if (d.phr) { S.thxMsg = d.phr; return render(); }
  if (d.icon !== undefined) { S.prof.name = $('pn').value; S.prof.icon = d.icon; return render(); }

  if (a === 'start') return run(async () => {
    S.timer = ok(await sb.from('kaji_timers').upsert({ user_id: S.me.user_id, start_at: new Date().toISOString(), end_at: null, tags: S.localTags, updated_at: new Date().toISOString() }).select().single());
    S.toast = ''; S.timeEdit = false;
  });
  if (a === 'end') return run(async () => {
    S.timer = ok(await sb.from('kaji_timers').update({ end_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq('user_id', S.me.user_id).select().single());
  });
  if (a === 'toggleEdit') {
    if (!S.timeEdit) { S.timeEdit = true; return render(); }
    const ch = readTimerEdit();
    const s = ch.start_at || S.timer.start_at, e = ch.end_at || S.timer.end_at;
    if (e && ms(e) <= ms(s)) { S.toast = '終了は開始より後にしてね'; return render(); }
    return run(async () => {
      S.timer = ok(await sb.from('kaji_timers').update({ ...ch, updated_at: new Date().toISOString() }).eq('user_id', S.me.user_id).select().single());
      S.timeEdit = false; S.toast = '';
    });
  }
  if (a === 'reset') return run(async () => {
    ok(await sb.from('kaji_timers').delete().eq('user_id', S.me.user_id));
    S.timer = null; S.localTags = []; S.timeEdit = false;
  });
  if (a === 'save') return run(async () => {
    const t = { ...S.timer, ...(S.timeEdit ? readTimerEdit() : {}) };
    if (ms(t.end_at) <= ms(t.start_at)) { S.toast = '終了が開始より前になっています'; return; }
    const rec = ok(await sb.from('kaji_records').insert({ start_at: t.start_at, end_at: t.end_at, tags: t.tags }).select().single());
    ok(await sb.from('kaji_timers').delete().eq('user_id', S.me.user_id));
    S.records = [rec, ...S.records].sort((x, y) => ms(y.start_at) - ms(x.start_at));
    S.timer = null; S.localTags = []; S.timeEdit = false;
    S.toast = `${dur(ms(t.end_at) - ms(t.start_at))}を保存しました（${t.tags.join('・')}）`;
    notify('saved', { record_id: rec.id });
  });
  if (a === 'more') { S.show += 10; return render(); }
  if (a === 'closeSheet') { S.editRec = null; S.confirm = false; return render(); }
  if (a === 'saveRec') {
    readRecEdit();
    const E = S.editRec;
    if (!E.tags.length) { $('ser').textContent = 'タグを1つ以上選んでね'; return; }
    if (ms(E.end_at) <= ms(E.start_at)) { $('ser').textContent = '終了は開始より後にしてね'; return; }
    return run(async () => {
      const rec = ok(await sb.from('kaji_records').update({ start_at: E.start_at, end_at: E.end_at, tags: E.tags }).eq('id', E.id).select().single());
      S.records = S.records.map((x) => (x.id === rec.id ? rec : x)).sort((x, y) => ms(y.start_at) - ms(x.start_at));
      S.editRec = null;
    });
  }
  if (a === 'delRec') {
    if (!S.confirm) { readRecEdit(); S.confirm = true; return render(); }
    return run(async () => {
      ok(await sb.from('kaji_records').delete().eq('id', S.editRec.id));
      S.records = S.records.filter((x) => x.id !== S.editRec.id);
      S.editRec = null; S.confirm = false;
    });
  }
  if (a === 'closeThx') { S.thxFor = null; return render(); }
  if (a === 'sendThx') {
    const msg = ($('tm').value.trim() || 'ありがとう').slice(0, 40), id = S.thxFor;
    return run(async () => {
      ok(await sb.rpc('kaji_thank', { rec: id, msg }));
      notify('thanks', { record_id: id });
      const x = S.records.find((y) => y.id === id); x.thanks_msg = msg; x.thanks_at = new Date().toISOString();
      S.thxFor = null; S.toast = `${mem(x.user_id).name}に「${msg}」を送りました`;
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  }
  if (a === 'profile') { S.prof = { name: S.me.name, icon: S.me.icon }; S.sc = { date: undefined, key: '', msg: '' }; render(); return loadScDate(); }
  if (a === 'closeProf') { S.prof = null; S.sc.key = ''; return render(); }
  if (a === 'scKey') return run(async () => {
    S.prof.name = $('pn').value;
    S.sc.key = ok(await sb.rpc('kaji_new_shortcut_key'));
    S.sc.date = new Date().toISOString();
    S.sc.msg = 'キーと送り先URLをショートカットに貼り付けてね';
  });
  if (a === 'copy') {
    const el = $(b.dataset.copy);
    if ($('pn')) S.prof.name = $('pn').value;
    navigator.clipboard.writeText(el.value).then(() => { S.sc.msg = 'コピーしました'; render(); }, () => { el.select(); S.sc.msg = '長押しでコピーしてね'; render(); });
    return;
  }
  if (a === 'saveProf') {
    const n = $('pn').value.trim();
    if (!n) { $('prer').textContent = '名前を入れてね'; return; }
    return run(async () => {
      const m = ok(await sb.from('kaji_members').update({ name: n, icon: S.prof.icon }).eq('user_id', S.me.user_id).select().single());
      S.me = m; S.members = S.members.map((x) => (x.user_id === m.user_id ? m : x)); S.prof = null;
    });
  }
  if (a === 'editPeriod') { S.settleEdit = true; return render(); }
  if (a === 'cancelEdit') { S.settleEdit = false; return render(); }
  if (a === 'setPeriod') {
    const s = $('ps').value, e = $('pe').value;
    if (!s || !e || e < s) { $('per').textContent = '終了日は開始日より後にしてね'; return; }
    return run(async () => {
      S.open = S.open
        ? ok(await sb.from('kaji_periods').update({ start_date: s, end_date: e }).eq('id', S.open.id).select().single())
        : ok(await sb.from('kaji_periods').insert({ start_date: s, end_date: e }).select().single());
      S.settleEdit = false; S.next = null;
    });
  }
  if (a === 'close') {
    if (!S.confirm) { S.confirm = true; return render(); }
    return run(async () => {
      const pid = ok(await sb.rpc('kaji_close_period'));
      notify('closed', { period_id: pid });
      const ns = addDays(S.open.end_date, 1);
      S.next = { s: ns, e: monthEnd(ns, 2) };
      S.past[pid] = S.records;
      await load();
      S.sel = 'p' + pid; S.confirm = false;
    });
  }
  if (a === 'pushOn') return run(async () => { S.pushMsg = ''; try { await enablePush(); } catch (e) { S.pushMsg = 'オンにできませんでした：' + (e.message || e); } });
  if (a === 'pushOff') return run(disablePush);
  if (a === 'pushTest') return run(async () => {
    const { data, error } = await sb.functions.invoke('kaji', { body: { action: 'test' } });
    S.pushMsg = error ? 'テストを送れませんでした' : data.sent ? 'テストを送りました。数秒で届くはずです' : '送り先の端末が見つかりませんでした';
  });
  if (a === 'hideBanner') { try { localStorage.setItem('kaji-push-banner', 'hide'); } catch {} return render(); }
  if (a === 'noClose') { S.confirm = false; return render(); }
  if (a === 'logout') return run(async () => { await sb.auth.signOut(); S.session = null; S.me = null; S.login = { step: 0, email: '', err: '' }; });
  if (a === 'back') { S.login = { step: 0, email: S.login.email, err: '' }; return render(); }
});

document.addEventListener('change', (ev) => {
  if (ev.target.id === 'sel') { S.sel = ev.target.value; return render(); }
  if (ev.target.id === 'pf') {
    const f = ev.target.files[0]; if (!f) return;
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas'); c.width = c.height = 160;
      const m = Math.min(img.width, img.height);
      c.getContext('2d').drawImage(img, (img.width - m) / 2, (img.height - m) / 2, m, m, 0, 0, 160, 160);
      S.prof.name = $('pn').value; S.prof.icon = c.toDataURL('image/jpeg', 0.8);
      URL.revokeObjectURL(img.src); render();
    };
    img.src = URL.createObjectURL(f);
  }
});

function loginErr(e) {
  const m = e.message || '';
  if (/not_allowed|Database error/i.test(m)) return 'このアプリは登録された2人だけが使えます';
  const sec = m.match(/after (\d+) seconds?/);
  if (sec) return `続けて送れるのは1分に1回までです。${sec[1]}秒たってからもう一度押してね`;
  if (e.status === 429) return '送る回数が多すぎます。しばらく待ってからもう一度押してね';
  return '送れませんでした：' + m;
}

document.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  if (S.busy) return;
  if (ev.target.id === 'lf') {
    const email = $('em').value.trim().toLowerCase();
    S.busy = true; S.login.email = email; render();
    const { error } = await sb.auth.signInWithOtp({ email, options: { shouldCreateUser: true } });
    S.busy = false;
    S.login = error
      ? { step: 0, email, err: loginErr(error) }
      : { step: 1, email, err: '' };
    return render();
  }
  if (ev.target.id === 'cf') {
    const token = $('code').value.replace(/\D/g, '');
    S.busy = true; render();
    const { data, error } = await sb.auth.verifyOtp({ email: S.login.email, token, type: 'email' });
    S.busy = false;
    if (error) { S.login.err = 'コードが違うか、期限切れです'; return render(); }
    S.session = data.session; render();
    await enter();
  }
});

init();
}
