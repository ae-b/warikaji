-- ③ Siri / ショートカットから start・end・保存するための「ショートカット用キー」
-- キーそのものは保存せず、SHA-256 のハッシュだけを持つ（発行した画面で一度だけ表示する）

create table public.kaji_shortcut_keys (
  user_id    uuid primary key references public.kaji_members on delete cascade,
  key_hash   text not null unique,
  created_at timestamptz not null default now()
);
alter table public.kaji_shortcut_keys enable row level security; -- ポリシーなし＝画面からは直接読めない

-- 自分のキーを発行（作り直すと古いキーは使えなくなる）
create function public.kaji_new_shortcut_key()
returns text
language plpgsql security definer set search_path = ''
as $$
declare k text;
begin
  if not public.kaji_is_member() then raise exception 'not_member'; end if;
  k := translate(encode(extensions.gen_random_bytes(24), 'base64'), '+/=', '-_');
  insert into public.kaji_shortcut_keys (user_id, key_hash)
  values (auth.uid(), encode(extensions.digest(k, 'sha256'), 'hex'))
  on conflict (user_id) do update set key_hash = excluded.key_hash, created_at = now();
  return k;
end;
$$;

-- キーを発行済みかどうか（いつ発行したか）
create function public.kaji_shortcut_key_date()
returns timestamptz
language sql stable security definer set search_path = ''
as $$ select created_at from public.kaji_shortcut_keys where user_id = auth.uid() $$;

revoke execute on function public.kaji_new_shortcut_key(), public.kaji_shortcut_key_date() from public, anon;
grant execute on function public.kaji_new_shortcut_key(), public.kaji_shortcut_key_date() to authenticated;

-- Edge Function（管理者の鍵）がショートカットの代わりにタイマーと記録を書く
grant select on public.kaji_shortcut_keys to service_role;
grant select, insert, update, delete on public.kaji_timers to service_role;
grant insert on public.kaji_records to service_role;
