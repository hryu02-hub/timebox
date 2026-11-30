-- 타임박스 플래너 — Supabase 설정
-- Supabase 대시보드 > SQL Editor > New query 에 전체를 붙여넣고 Run 하세요.
-- 여러 번 실행해도 안전해요.

-- 1) 하루치 기록을 저장하는 테이블 (사용자 + 날짜당 한 줄)
create table if not exists public.timebox_days (
  user_id    uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  day        date        not null,
  data       jsonb       not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (user_id, day)
);

-- API 접근 권한: 로그인한 사용자만 (프로젝트에서 '자동 권한 부여'를 꺼둬도 동작하도록 명시)
revoke all on table public.timebox_days from anon, public;
grant select, insert, update, delete on table public.timebox_days to authenticated;

-- 2) 행 단위 보안: 로그인한 본인 기록만 읽고 쓸 수 있어요
alter table public.timebox_days enable row level security;

drop policy if exists "timebox select own" on public.timebox_days;
drop policy if exists "timebox insert own" on public.timebox_days;
drop policy if exists "timebox update own" on public.timebox_days;
drop policy if exists "timebox delete own" on public.timebox_days;

create policy "timebox select own" on public.timebox_days
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "timebox insert own" on public.timebox_days
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "timebox update own" on public.timebox_days
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "timebox delete own" on public.timebox_days
  for delete to authenticated using ((select auth.uid()) = user_id);

-- 3) 저장 함수: 기기에서 마지막으로 수정한 시각(updatedAt)이 더 최신일 때만 덮어써요.
--    오프라인이던 기기가 나중에 접속해도 다른 기기의 최신 내용을 덮어쓰지 않아요.
create or replace function public.timebox_upsert(p_day date, p_data jsonb)
returns void
language sql
security invoker
set search_path = public
as $$
  insert into public.timebox_days as t (user_id, day, data, updated_at)
  values (auth.uid(), p_day, p_data, now())
  on conflict (user_id, day) do update
    set data = excluded.data,
        updated_at = now()
    where coalesce((t.data ->> 'updatedAt')::bigint, 0) <= coalesce((excluded.data ->> 'updatedAt')::bigint, 0);
$$;

revoke all on function public.timebox_upsert(date, jsonb) from public, anon;
grant execute on function public.timebox_upsert(date, jsonb) to authenticated;

-- 4) 기기 간에 공유하는 설정 (시간표 범위, 구글 캘린더 연결 정보) — 사용자당 한 줄
create table if not exists public.timebox_settings (
  user_id    uuid        primary key default auth.uid() references auth.users (id) on delete cascade,
  data       jsonb       not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

revoke all on table public.timebox_settings from anon, public;
grant select, insert, update, delete on table public.timebox_settings to authenticated;
alter table public.timebox_settings enable row level security;

drop policy if exists "timebox settings select own" on public.timebox_settings;
drop policy if exists "timebox settings insert own" on public.timebox_settings;
drop policy if exists "timebox settings update own" on public.timebox_settings;
drop policy if exists "timebox settings delete own" on public.timebox_settings;

create policy "timebox settings select own" on public.timebox_settings
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "timebox settings insert own" on public.timebox_settings
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "timebox settings update own" on public.timebox_settings
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "timebox settings delete own" on public.timebox_settings
  for delete to authenticated using ((select auth.uid()) = user_id);

-- 5) 주간 플래너 (사용자 + 주 시작일(월요일)당 한 줄)
create table if not exists public.timebox_weeks (
  user_id    uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  week_start date        not null,
  data       jsonb       not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (user_id, week_start)
);

revoke all on table public.timebox_weeks from anon, public;
grant select, insert, update, delete on table public.timebox_weeks to authenticated;
alter table public.timebox_weeks enable row level security;

drop policy if exists "timebox weeks select own" on public.timebox_weeks;
drop policy if exists "timebox weeks insert own" on public.timebox_weeks;
drop policy if exists "timebox weeks update own" on public.timebox_weeks;
drop policy if exists "timebox weeks delete own" on public.timebox_weeks;

create policy "timebox weeks select own" on public.timebox_weeks
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "timebox weeks insert own" on public.timebox_weeks
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "timebox weeks update own" on public.timebox_weeks
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "timebox weeks delete own" on public.timebox_weeks
  for delete to authenticated using ((select auth.uid()) = user_id);

create or replace function public.timebox_week_upsert(p_week date, p_data jsonb)
returns void
language sql
security invoker
set search_path = public
as $$
  insert into public.timebox_weeks as t (user_id, week_start, data, updated_at)
  values (auth.uid(), p_week, p_data, now())
  on conflict (user_id, week_start) do update
    set data = excluded.data,
        updated_at = now()
    where coalesce((t.data ->> 'updatedAt')::bigint, 0) <= coalesce((excluded.data ->> 'updatedAt')::bigint, 0);
$$;

revoke all on function public.timebox_week_upsert(date, jsonb) from public, anon;
grant execute on function public.timebox_week_upsert(date, jsonb) to authenticated;

-- 6) AI 연결(MCP)용 개인 토큰 — 토큰 원문은 저장하지 않고 SHA-256 해시만 저장해요.
--    이 테이블은 정책이 없어서 앱(로그인 사용자)도 직접 못 읽고, 아래 함수와 Edge Function(서비스 키)만 다뤄요.
create extension if not exists pgcrypto with schema extensions;

create table if not exists public.timebox_mcp_tokens (
  token_hash text        primary key,
  user_id    uuid        not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.timebox_mcp_tokens enable row level security;
revoke all on table public.timebox_mcp_tokens from anon, authenticated, public;

-- 새 토큰 만들기 (기존 토큰은 모두 폐기) → 토큰 원문은 이때 한 번만 돌려줘요
create or replace function public.timebox_mcp_rotate()
returns text
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  t text;
begin
  if auth.uid() is null then
    raise exception 'not signed in';
  end if;
  delete from public.timebox_mcp_tokens where user_id = auth.uid();
  t := encode(extensions.gen_random_bytes(24), 'hex');
  insert into public.timebox_mcp_tokens (token_hash, user_id)
  values (encode(extensions.digest(t, 'sha256'), 'hex'), auth.uid());
  return t;
end;
$$;

create or replace function public.timebox_mcp_revoke()
returns void
language sql
security definer
set search_path = public
as $$
  delete from public.timebox_mcp_tokens where user_id = auth.uid();
$$;

create or replace function public.timebox_mcp_status()
returns json
language sql
security definer
set search_path = public
as $$
  select json_build_object('active', count(*) > 0, 'created_at', max(created_at))
  from public.timebox_mcp_tokens where user_id = auth.uid();
$$;

revoke all on function public.timebox_mcp_rotate() from public, anon;
revoke all on function public.timebox_mcp_revoke() from public, anon;
revoke all on function public.timebox_mcp_status() from public, anon;
grant execute on function public.timebox_mcp_rotate() to authenticated;
grant execute on function public.timebox_mcp_revoke() to authenticated;
grant execute on function public.timebox_mcp_status() to authenticated;

-- 7) MCP Edge Function(서비스 키)이 쓰는 최소 권한
grant select on table public.timebox_mcp_tokens to service_role;
grant select, insert, update on table public.timebox_days to service_role;
grant select, insert, update on table public.timebox_weeks to service_role;
grant select on table public.timebox_settings to service_role;
