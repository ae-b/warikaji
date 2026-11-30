// Edge Function: ワリカジの通知
// - 画面から: saved（家事を保存した → 相手にプッシュ）/ thanks（ありがとう → 記録した人にプッシュ）/ closed（締めた → 2人に結果メール）/ test
// - 毎朝8時の自動実行から: daily（精算日のお知らせメール、3日後のリマインド）
// メールアドレスはデータベース（auth.users）からだけ読む。コードには書かない
import { createClient, type SupabaseClient } from "jsr:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";
import { SMTPClient } from "https://deno.land/x/denomailer@1.6.0/mod.ts";

const APP_URL = "https://ae-b.github.io/warikaji/";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

type Member = { user_id: string; slot: string; name: string };
type Rec = { user_id: string; start_at: string; end_at: string; tags: string[]; thanks_msg: string | null };

webpush.setVapidDetails(APP_URL, Deno.env.get("VAPID_PUBLIC_KEY")!, Deno.env.get("VAPID_PRIVATE_KEY")!);

const jstToday = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const addDays = (s: string, n: number) => new Date(Date.parse(s + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
const jd = (s: string) => { const [y, m, d] = s.split("-"); return `${y}年${+m}月${+d}日`; };
const dur = (ms: number) => { const m = Math.round(ms / 6e4); return m >= 60 ? `${Math.floor(m / 60)}時間${m % 60 ? (m % 60) + "分" : ""}` : `${m}分`; };

async function members(db: SupabaseClient): Promise<Member[]> {
  const { data, error } = await db.from("kaji_members").select("user_id, slot, name").order("slot");
  if (error) throw error;
  return data;
}

async function push(db: SupabaseClient, userId: string, body: string, tag: string) {
  const { data: subs } = await db.from("kaji_push_subs").select("*").eq("user_id", userId);
  let sent = 0;
  for (const s of subs ?? []) {
    try {
      await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        JSON.stringify({ title: "ワリカジ", body, tag, url: APP_URL }),
        { TTL: 86400 },
      );
      sent++;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      console.log("push failed", code);
      if (code === 404 || code === 410) await db.from("kaji_push_subs").delete().eq("endpoint", s.endpoint); // 使われなくなった端末
    }
  }
  return sent;
}

async function mail(db: SupabaseClient, ms: Member[], subject: string, text: string) {
  const user = Deno.env.get("SMTP_USER")?.trim(), pass = Deno.env.get("SMTP_PASS")?.replace(/\s/g, "");
  if (!user || !pass) throw new Error("SMTP_USER / SMTP_PASS が未設定");
  const to: string[] = [];
  for (const m of ms) {
    const { data } = await db.auth.admin.getUserById(m.user_id);
    if (data.user?.email) to.push(data.user.email);
  }
  const client = new SMTPClient({ connection: { hostname: "smtp.gmail.com", port: 465, tls: true, auth: { username: user, password: pass } } });
  try {
    await client.send({ from: `ワリカジ <${user}>`, to, subject, content: text });
  } finally {
    await client.close();
  }
}

// 2人の割合の文（例：「A 56%（12時間30分）・ B 44%（9時間50分）」）
function ratioLine(ms: Member[], recs: Rec[]) {
  const t: Record<string, number> = {};
  for (const r of recs) t[r.user_id] = (t[r.user_id] ?? 0) + Date.parse(r.end_at) - Date.parse(r.start_at);
  const all = ms.reduce((a, m) => a + (t[m.user_id] ?? 0), 0);
  return ms.map((m) => `${m.name} ${all ? Math.round(((t[m.user_id] ?? 0) / all) * 100) : 0}%（${dur(t[m.user_id] ?? 0)}）`).join(" ・ ");
}

async function once(db: SupabaseClient, periodId: number, kind: string) {
  const { error } = await db.from("kaji_mail_log").insert({ period_id: periodId, kind });
  return !error; // すでに送っていれば主キーが重なって失敗する
}

async function daily(db: SupabaseClient) {
  const { data: p } = await db.from("kaji_periods").select("*").is("closed_at", null).maybeSingle();
  if (!p) return { skipped: "no open period" };
  const today = jstToday(), ms = await members(db);
  const { data: recs } = await db.from("kaji_records").select("*").is("period_id", null);
  const range = `${jd(p.start_date)}〜${jd(p.end_date)}`;
  if (today >= p.end_date && await once(db, p.id, "due")) {
    await mail(db, ms, "【ワリカジ】今日は精算日です",
      `今期（${range}）は今日で終わりです。\n今夜までの家事を記録したら、アプリで精算を締めてください。\n\nいまの割合：${ratioLine(ms, recs ?? [])}\n\n${APP_URL}\n`);
    for (const m of ms) await push(db, m.user_id, "今日は精算日です。記録を入れたら締めてね", "due");
    return { sent: "due" };
  }
  if (today >= addDays(p.end_date, 3) && await once(db, p.id, "remind")) {
    await mail(db, ms, "【ワリカジ】精算がまだ締められていません",
      `今期（${range}）の精算日から3日たちました。アプリで精算を締めてください。\n\nいまの割合：${ratioLine(ms, recs ?? [])}\n\n${APP_URL}\n`);
    return { sent: "remind" };
  }
  return { sent: null };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  let body: { action?: string; record_id?: string; period_id?: number };
  try { body = await req.json(); } catch { return json({ error: "bad json" }, 400); }

  try {
    if (body.action === "daily") {
      const secret = Deno.env.get("CRON_SECRET")?.trim();
      if (!secret || req.headers.get("x-cron-secret")?.trim() !== secret) return json({ error: "forbidden" }, 403);
      if ((body as { test?: string }).test === "mail") { // 動作確認用：slot a の人にだけテストメールを送る
        const a = (await members(db)).filter((m) => m.slot === "a");
        await mail(db, a, "【ワリカジ】メールのテスト", `ワリカジからのテストメールです。これが届いていれば、精算日のお知らせも届きます。\n\n${APP_URL}\n`);
        return json({ sent: "test" });
      }
      const r = await daily(db);
      console.log("daily", JSON.stringify(r));
      return json(r);
    }

    // ここから先はログインした2人だけ
    const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer /, "");
    const { data: { user } } = await db.auth.getUser(token);
    if (!user) return json({ error: "unauthorized" }, 401);
    const ms = await members(db);
    const me = ms.find((m) => m.user_id === user.id);
    if (!me) return json({ error: "forbidden" }, 403);
    const partner = ms.find((m) => m.user_id !== user.id);

    if (body.action === "test") return json({ sent: await push(db, me.user_id, "通知のテストです。これが見えたら設定完了！", "test") });

    if (body.action === "saved" || body.action === "thanks") {
      const { data: r } = await db.from("kaji_records").select("*").eq("id", body.record_id ?? "").maybeSingle();
      if (!r) return json({ error: "not found" }, 404);
      if (body.action === "saved") {
        if (r.user_id !== me.user_id || !partner) return json({ sent: 0 });
        const text = `${me.name}が${r.tags.join("・")}を${dur(Date.parse(r.end_at) - Date.parse(r.start_at))}しました`;
        return json({ sent: await push(db, partner.user_id, text, "rec-" + r.id) });
      }
      if (r.user_id === me.user_id || !r.thanks_msg) return json({ sent: 0 });
      return json({ sent: await push(db, r.user_id, `${me.name}からありがとう：「${r.thanks_msg}」`, "thx-" + r.id) });
    }

    if (body.action === "closed") {
      const { data: p } = await db.from("kaji_periods").select("*").eq("id", body.period_id ?? 0).maybeSingle();
      if (!p?.closed_at || !(await once(db, p.id, "closed"))) return json({ sent: 0 });
      const { data: recs } = await db.from("kaji_records").select("*").eq("period_id", p.id);
      await mail(db, ms, "【ワリカジ】精算を締めました",
        `${me.name}が今期（${jd(p.start_date)}〜${jd(p.end_date)}）の精算を締めました。\n\n結果：${ratioLine(ms, recs ?? [])}\n\nくわしくはアプリの割合画面で見られます。\n${APP_URL}\n`);
      if (partner) await push(db, partner.user_id, `${me.name}が精算を締めました。割合画面で結果を見てね`, "closed");
      return json({ sent: 1 });
    }
    return json({ error: "unknown action" }, 400);
  } catch (e) {
    console.log("kaji failed", body.action, String(e));
    return json({ error: String((e as Error).message ?? e) }, 500);
  }
});
