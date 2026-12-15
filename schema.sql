-- ===========================================================================
--  오늘의 큐티 (부부 전용) — Supabase 스키마
--  ---------------------------------------------------------------------------
--  Supabase 대시보드 → SQL Editor 에 이 파일 전체를 붙여 넣고 한 번 Run 하면
--    1) 부부만 쓰는 표 세 개가 생기고
--        couple_qt_notes     날짜 × 사람 : 한 줄 묵상 메모 · 적용 체크 · 퀴즈 답
--        couple_prayers      함께 품는 기도제목 (응답됨 · 기도한 날짜 포함)
--        couple_journals     감사 · 고백 · 한 줄 기도
--  · 여러 번 실행해도 안전합니다 (if not exists / drop policy if exists).
--  · 기존 기록(묵상 메모·기도제목·감사·고백) 옮기기는 개인 기록이라 이 파일에 넣지
--    않았습니다 — 따로 받은 migrate_couple_records.sql 로 한 번 실행합니다.
--  · 접근은 우리 구역과 같은 번호(x-cell-code: 1004)를 실은 요청만 통과합니다.
--    (부부 앱은 모든 Supabase 요청에 이 헤더를 싣습니다)
--
--  ▶ 되돌리려면 (부부 표만 지우고 싶을 때)
--    drop table if exists public.couple_qt_notes, public.couple_prayers, public.couple_journals;
-- ===========================================================================

grant usage on schema public to anon, authenticated;
alter default privileges in schema public grant all on tables to anon, authenticated;

create extension if not exists pgcrypto;

-- --------------------------------------------------------------------------
--  표 세 개
-- --------------------------------------------------------------------------
create table if not exists public.couple_qt_notes (
  day           date not null,
  who           text not null check (who in ('eunho', 'soi')),   -- eunho = 은호, soi = 소이
  memo          text not null default '',                        -- 한 줄 묵상 메모
  apply_checks  jsonb not null default '{}'::jsonb,              -- {"0": true, "1": false}
  quiz_answers  jsonb not null default '{}'::jsonb,              -- {"0": "1", "1": "3"}
  updated_at    timestamptz not null default now(),
  primary key (day, who)
);

create table if not exists public.couple_prayers (
  id            text primary key,                                -- 앱이 만든 번호(밀리초)
  author        text not null default '은호',
  category      text not null default '',
  title         text not null check (char_length(btrim(title)) between 1 and 120),
  note          text not null default '',
  verse         jsonb,                                           -- {"ref": "로마서 8:28", "text": "..."}
  prayer_dates  jsonb not null default '[]'::jsonb,              -- ["2026-12-08", ...]
  answered      boolean not null default false,
  answered_at   text not null default '',
  answer_note   text not null default '',
  created_at    timestamptz not null default now()
);

create table if not exists public.couple_journals (
  id            text primary key,
  author        text not null default '은호',
  kind          text not null default 'thanks' check (kind in ('thanks', 'confess', 'prayer')),
  day           date not null default ((now() at time zone 'Asia/Seoul')::date),
  body          text not null check (char_length(btrim(body)) between 1 and 4000),
  created_at    timestamptz not null default now()
);

create index if not exists couple_qt_notes_day_idx   on public.couple_qt_notes (day desc);
create index if not exists couple_prayers_created_idx on public.couple_prayers (created_at desc);
create index if not exists couple_journals_day_idx   on public.couple_journals (day desc);

-- --------------------------------------------------------------------------
--  번호 확인 함수 (우리 구역과 같은 1004 — 이름만 따로 둡니다)
-- --------------------------------------------------------------------------
create or replace function public.couple_code_ok()
returns boolean
language sql
stable
as $$
  select coalesce(
           nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-cell-code',
           ''
         ) = '1004'
$$;
grant execute on function public.couple_code_ok() to anon, authenticated;

-- --------------------------------------------------------------------------
--  RLS · 정책 — 번호(1004)를 실은 요청만 읽고 쓰기
-- --------------------------------------------------------------------------
alter table public.couple_qt_notes enable row level security;
alter table public.couple_prayers enable row level security;
alter table public.couple_journals enable row level security;

drop policy if exists couple_notes_all    on public.couple_qt_notes;
drop policy if exists couple_prayers_all  on public.couple_prayers;
drop policy if exists couple_journals_all on public.couple_journals;

create policy couple_notes_all on public.couple_qt_notes
  for all to anon, authenticated
  using (public.couple_code_ok()) with check (public.couple_code_ok());

create policy couple_prayers_all on public.couple_prayers
  for all to anon, authenticated
  using (public.couple_code_ok()) with check (public.couple_code_ok());

create policy couple_journals_all on public.couple_journals
  for all to anon, authenticated
  using (public.couple_code_ok()) with check (public.couple_code_ok());

grant select, insert, update, delete on public.couple_qt_notes  to anon, authenticated;
grant select, insert, update, delete on public.couple_prayers   to anon, authenticated;
grant select, insert, update, delete on public.couple_journals  to anon, authenticated;

-- ===========================================================================
--  확인
-- ===========================================================================
select 'couple_qt_notes' as 표, count(*) as 줄 from public.couple_qt_notes
union all select 'couple_prayers', count(*) from public.couple_prayers
union all select 'couple_journals', count(*) from public.couple_journals;
