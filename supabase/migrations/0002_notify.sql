-- ② プッシュ通知と、精算日の自動メール

-- 通知を受け取る端末（1人が複数の端末を登録できる）
create table public.kaji_push_subs (
  endpoint   text primary key,
  user_id    uuid not null default auth.uid() references public.kaji_members on delete cascade,
  p256dh     text not null,
  auth       text not null,
  created_at timestamptz not null default now()
);
alter table public.kaji_push_subs enable row level security;
create policy "own subs" on public.kaji_push_subs for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid() and public.kaji_is_member());
grant select, insert, update, delete on public.kaji_push_subs to authenticated;

-- 送ったメールの記録（同じお知らせを二重に送らないため）
create table public.kaji_mail_log (
  period_id bigint not null references public.kaji_periods on delete cascade,
  kind      text not null check (kind in ('due', 'remind', 'closed')),
  sent_at   timestamptz not null default now(),
  primary key (period_id, kind)
);
alter table public.kaji_mail_log enable row level security; -- ポリシーなし＝画面からは触れない

-- Edge Function（管理者の鍵）に必要な分だけ許可する
grant usage on schema public to service_role;
grant select on public.kaji_members, public.kaji_periods, public.kaji_records to service_role;
grant select, delete on public.kaji_push_subs to service_role;
grant select, insert on public.kaji_mail_log to service_role;

-- 毎朝8時（日本時間）に精算日のお知らせを確認する
select cron.schedule('kaji-daily', '0 23 * * *', $$
  select net.http_post(
    url := 'https://xhlaqedydttpnhnydlrx.supabase.co/functions/v1/kaji',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')),
    body := jsonb_build_object('action', 'daily'),
    timeout_milliseconds := 10000)
$$);
