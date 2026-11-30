-- ワリカジ（夫婦の家事時間アプリ）
-- RSSリーダーと同じ Supabase プロジェクトに同居する。テーブルは kaji_ で始まる名前にする。
--
-- 使える2人のメールアドレスはこのファイルに書かず、SQL Editor で直接追加する:
--   insert into private.kaji_allowed (email, slot) values ('わたしのアドレス', 'a'), ('夫のアドレス', 'b');
-- slot a は赤、b は青で表示される。

-- ---------- 使える人のリスト（API からは読めない） ----------
create table private.kaji_allowed (
  email text primary key,
  slot  text not null unique check (slot in ('a', 'b'))
);
alter table private.kaji_allowed enable row level security;

-- 新規ユーザー作成時のチェックを、RSSリーダーの許可リスト「または」ワリカジの許可リストに広げる
create or replace function private.check_allowed_email()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from private.allowed_emails where lower(email) = lower(new.email))
     and not exists (select 1 from private.kaji_allowed where lower(email) = lower(new.email)) then
    raise exception 'not_allowed';
  end if;
  return new;
end;
$$;

-- ---------- テーブル ----------
create table public.kaji_members (
  user_id    uuid primary key references auth.users on delete cascade,
  slot       text not null unique check (slot in ('a', 'b')),
  name       text not null check (char_length(name) between 1 and 10),
  icon       text not null default '' check (char_length(icon) <= 60000), -- 絵文字 / 写真(data URL) / 空=頭文字
  created_at timestamptz not null default now()
);

create table public.kaji_periods (
  id         bigint generated always as identity primary key,
  start_date date not null,
  end_date   date not null,
  closed_at  timestamptz,
  closed_by  uuid references auth.users,
  created_at timestamptz not null default now(),
  check (end_date >= start_date)
);
-- 締めていない期間は1つだけ
create unique index kaji_periods_one_open on public.kaji_periods ((true)) where closed_at is null;

create table public.kaji_records (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null default auth.uid() references public.kaji_members on delete cascade,
  start_at   timestamptz not null,
  end_at     timestamptz not null,
  tags       text[] not null check (cardinality(tags) between 1 and 20),
  period_id  bigint references public.kaji_periods, -- 締めたときに入る。null = 今期
  thanks_msg text check (char_length(thanks_msg) <= 40),
  thanks_at  timestamptz,
  created_at timestamptz not null default now(),
  check (end_at > start_at)
);
create index kaji_records_period on public.kaji_records (period_id, start_at desc);

-- 計測中のタイマー（サーバーに置くので、別の端末や Siri から始めても TOP に出る）
create table public.kaji_timers (
  user_id    uuid primary key default auth.uid() references public.kaji_members on delete cascade,
  start_at   timestamptz not null,
  end_at     timestamptz,
  tags       text[] not null default '{}',
  updated_at timestamptz not null default now(),
  check (end_at is null or end_at > start_at)
);

-- ---------- 権限 ----------
create function public.kaji_is_member()
returns boolean language sql stable security definer set search_path = ''
as $$ select exists (select 1 from public.kaji_members where user_id = auth.uid()) $$;

alter table public.kaji_members enable row level security;
alter table public.kaji_periods enable row level security;
alter table public.kaji_records enable row level security;
alter table public.kaji_timers  enable row level security;

create policy "members read"   on public.kaji_members for select to authenticated using (public.kaji_is_member());
create policy "own profile"    on public.kaji_members for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

create policy "periods read"   on public.kaji_periods for select to authenticated using (public.kaji_is_member());
create policy "periods add"    on public.kaji_periods for insert to authenticated with check (public.kaji_is_member() and closed_at is null);
create policy "periods edit"   on public.kaji_periods for update to authenticated using (public.kaji_is_member() and closed_at is null) with check (closed_at is null);

create policy "records read"   on public.kaji_records for select to authenticated using (public.kaji_is_member());
create policy "records add"    on public.kaji_records for insert to authenticated with check (user_id = auth.uid() and public.kaji_is_member());
create policy "records edit"   on public.kaji_records for update to authenticated using (user_id = auth.uid() and period_id is null) with check (user_id = auth.uid());
create policy "records delete" on public.kaji_records for delete to authenticated using (user_id = auth.uid() and period_id is null);

create policy "own timer"      on public.kaji_timers  for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid() and public.kaji_is_member());

grant usage on schema public to authenticated;
grant select on public.kaji_members, public.kaji_periods, public.kaji_records to authenticated;
grant update (name, icon) on public.kaji_members to authenticated;
grant insert (start_date, end_date) , update (start_date, end_date) on public.kaji_periods to authenticated;
grant insert (start_at, end_at, tags), update (start_at, end_at, tags), delete on public.kaji_records to authenticated;
grant select, insert, update, delete on public.kaji_timers to authenticated;

-- ---------- 関数 ----------
-- ログイン後に呼ぶ。許可リストにあればメンバー登録して自分の行を返す
create function public.kaji_join()
returns public.kaji_members
language plpgsql security definer set search_path = ''
as $$
declare
  m public.kaji_members;
  s text;
  em text;
begin
  select * into m from public.kaji_members where user_id = auth.uid();
  if found then return m; end if;
  select email into em from auth.users where id = auth.uid();
  select slot into s from private.kaji_allowed where lower(email) = lower(em);
  if s is null then raise exception 'not_allowed'; end if;
  insert into public.kaji_members (user_id, slot, name)
  values (auth.uid(), s, left(split_part(em, '@', 1), 10))
  returning * into m;
  return m;
end;
$$;

-- 相手の記録にありがとうを送る（一度だけ）
create function public.kaji_thank(rec uuid, msg text)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not public.kaji_is_member() then raise exception 'not_member'; end if;
  update public.kaji_records
     set thanks_msg = left(coalesce(nullif(btrim(msg), ''), 'ありがとう'), 40), thanks_at = now()
   where id = rec and user_id <> auth.uid() and thanks_msg is null;
  if not found then raise exception 'cannot_thank'; end if;
end;
$$;

-- 精算を締める：まだ期間に入っていない記録をすべて今の期間に入れて、期間を閉じる
create function public.kaji_close_period()
returns bigint
language plpgsql security definer set search_path = ''
as $$
declare p bigint;
begin
  if not public.kaji_is_member() then raise exception 'not_member'; end if;
  select id into p from public.kaji_periods where closed_at is null for update;
  if p is null then raise exception 'no_open_period'; end if;
  update public.kaji_records set period_id = p where period_id is null;
  update public.kaji_periods set closed_at = now(), closed_by = auth.uid() where id = p;
  return p;
end;
$$;

revoke execute on function public.kaji_is_member(), public.kaji_join(), public.kaji_thank(uuid, text), public.kaji_close_period() from public, anon;
grant execute on function public.kaji_is_member(), public.kaji_join(), public.kaji_thank(uuid, text), public.kaji_close_period() to authenticated;
