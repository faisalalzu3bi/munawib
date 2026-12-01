-- Munawib (مُناوب) database schema for Supabase.
-- Run once in Supabase: SQL Editor > New query > paste > Run.
-- Row Level Security is ON for every table from the start (guide part 3).
-- Personal data kept to the minimum: a display name and a unit. The email lives only in Supabase Auth.

create extension if not exists pgcrypto;

-- ---------- units (reference list) ----------
create table if not exists public.units (
  code    text primary key,
  name_en text not null,
  name_ar text not null
);
insert into public.units (code, name_en, name_ar) values
  ('PU1', 'Process Unit 1',   'وحدة المعالجة 1'),
  ('PU2', 'Process Unit 2',   'وحدة المعالجة 2'),
  ('CMP', 'Compression Unit', 'وحدة الضغط'),
  ('UTL', 'Utilities',        'المرافق')
on conflict (code) do nothing;

-- ---------- profiles (one per account) ----------
create table if not exists public.profiles (
  id           uuid primary key references auth.users (id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 60),
  unit_code    text not null default 'PU2' references public.units (code),
  created_at   timestamptz not null default now()
);

-- create the profile automatically when someone signs up
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
declare u text := coalesce(new.raw_user_meta_data ->> 'unit_code', 'PU2');
begin
  if not exists (select 1 from public.units where code = u) then u := 'PU2'; end if;
  insert into public.profiles (id, display_name, unit_code)
  values (new.id, left(coalesce(nullif(trim(new.raw_user_meta_data ->> 'display_name'), ''), 'Operator'), 60), u)
  on conflict (id) do nothing;
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- the signed-in user's unit (used by the policies below)
create or replace function public.my_unit()
returns text language sql stable security definer set search_path = public as $$
  select unit_code from public.profiles where id = auth.uid()
$$;

-- ---------- shifts ----------
create table if not exists public.shifts (
  id            text primary key default gen_random_uuid()::text,
  owner         uuid not null default auth.uid() references auth.users (id) on delete cascade,
  unit_code     text not null references public.units (code),
  unit_label    text,
  name          text not null check (char_length(name) <= 40),
  hours         text check (char_length(hours) <= 40),
  operator      text not null check (char_length(operator) <= 60),
  started_at    timestamptz not null default now(),
  open_tx       jsonb not null default '[]'::jsonb,   -- radio messages of the task in progress
  report        jsonb,                                -- end-of-shift handover report
  ended_at      timestamptz,
  printed_at    timestamptz,                          -- printed and archived
  closed        boolean not null default false,       -- owner has moved on to a new shift
  is_example    boolean not null default false,
  lang          text check (lang in ('en','ar')),
  received_name text check (char_length(received_name) <= 60),
  received_by   uuid references auth.users (id),      -- set only by acknowledge_shift()
  received_at   timestamptz,
  updated_at    timestamptz not null default now()
);
create index if not exists shifts_owner_idx on public.shifts (owner, started_at desc);
create index if not exists shifts_unit_idx  on public.shifts (unit_code, ended_at desc);
-- one active shift per operator
create unique index if not exists one_active_shift_per_owner on public.shifts (owner) where not closed;

-- keep the acknowledgment stamp even if the outgoing device saves the report again later
create or replace function public.shifts_keep_ack()
returns trigger language plpgsql set search_path = public as $$
begin
  new.updated_at := now();
  if old.received_by is not null then
    new.received_name := old.received_name;
    new.report := coalesce(new.report, old.report) || jsonb_build_object('receivedBy', old.report -> 'receivedBy', 'receivedAt', old.report -> 'receivedAt');
  end if;
  return new;
end $$;
drop trigger if exists shifts_keep_ack on public.shifts;
create trigger shifts_keep_ack before update on public.shifts
  for each row execute function public.shifts_keep_ack();

-- ---------- tasks (summarized radio tasks) ----------
create table if not exists public.tasks (
  id        text primary key default gen_random_uuid()::text,
  shift_id  text not null references public.shifts (id) on delete cascade,
  owner     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  position  int  not null default 0,
  category  text not null default 'other',
  severity  text not null default 'low' check (severity in ('high','medium','low','done')),
  status    text not null default 'pending' check (status in ('pending','done')),
  title     text not null check (char_length(title) <= 120),
  summary   text not null check (char_length(summary) <= 600),
  followup  jsonb,
  tx        jsonb not null default '[]'::jsonb,
  from_at   timestamptz,
  to_at     timestamptz,
  ai        boolean not null default false
);
create index if not exists tasks_shift_idx on public.tasks (shift_id, position);

-- ---------- follow-ups (the Tasks tab) ----------
create table if not exists public.followups (
  id         text primary key default gen_random_uuid()::text,
  owner      uuid not null default auth.uid() references auth.users (id) on delete cascade,
  shift_id   text references public.shifts (id) on delete set null,
  src_task   text,
  action     text not null check (char_length(action) <= 200),
  owner_role text check (char_length(owner_role) <= 60),
  due        text check (char_length(due) <= 60),
  done       boolean not null default false,
  carried    boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists followups_owner_idx on public.followups (owner, shift_id);

-- ---------- AI call log (rate limit for the Edge Function) ----------
create table if not exists public.ai_calls (
  id      bigserial primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  at      timestamptz not null default now()
);
create index if not exists ai_calls_user_idx on public.ai_calls (user_id, at desc);

-- ================= Row Level Security =================
alter table public.units     enable row level security;
alter table public.profiles  enable row level security;
alter table public.shifts    enable row level security;
alter table public.tasks     enable row level security;
alter table public.followups enable row level security;
alter table public.ai_calls  enable row level security;

drop policy if exists units_read on public.units;
create policy units_read on public.units for select to anon, authenticated using (true);  -- unit list is not personal; the sign-up form needs it
grant select on public.units to anon, authenticated;

drop policy if exists profiles_own_select on public.profiles;
drop policy if exists profiles_own_insert on public.profiles;
drop policy if exists profiles_own_update on public.profiles;
create policy profiles_own_select on public.profiles for select to authenticated using (id = auth.uid());
create policy profiles_own_insert on public.profiles for insert to authenticated with check (id = auth.uid());
create policy profiles_own_update on public.profiles for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

-- shifts: you see your own shifts, plus finished handover reports from your own unit
drop policy if exists shifts_select on public.shifts;
drop policy if exists shifts_insert on public.shifts;
drop policy if exists shifts_update on public.shifts;
drop policy if exists shifts_delete on public.shifts;
create policy shifts_select on public.shifts for select to authenticated
  using (owner = auth.uid() or received_by = auth.uid()
         or (unit_code = public.my_unit() and report is not null and ended_at is not null));
create policy shifts_insert on public.shifts for insert to authenticated
  with check (owner = auth.uid() and unit_code = public.my_unit());
create policy shifts_update on public.shifts for update to authenticated
  using (owner = auth.uid()) with check (owner = auth.uid() and unit_code = public.my_unit());
create policy shifts_delete on public.shifts for delete to authenticated using (owner = auth.uid());

-- nobody can write received_by / received_at directly; only acknowledge_shift() sets them
revoke insert, update on public.shifts from anon, authenticated;
grant insert (id, unit_code, unit_label, name, hours, operator, started_at, open_tx, report, ended_at, printed_at, closed, is_example, lang, received_name, updated_at)
  on public.shifts to authenticated;
grant update (id, unit_code, unit_label, name, hours, operator, started_at, open_tx, report, ended_at, printed_at, closed, is_example, lang, received_name, updated_at)
  on public.shifts to authenticated;

-- tasks: readable wherever the shift is readable; writable only by the shift's owner
drop policy if exists tasks_select on public.tasks;
drop policy if exists tasks_write on public.tasks;
create policy tasks_select on public.tasks for select to authenticated
  using (owner = auth.uid() or exists (select 1 from public.shifts s where s.id = shift_id));
create policy tasks_write on public.tasks for all to authenticated
  using (owner = auth.uid())
  with check (owner = auth.uid() and exists (select 1 from public.shifts s where s.id = shift_id and s.owner = auth.uid()));

drop policy if exists followups_own on public.followups;
create policy followups_own on public.followups for all to authenticated
  using (owner = auth.uid())
  with check (owner = auth.uid() and (shift_id is null or exists (select 1 from public.shifts s where s.id = shift_id and s.owner = auth.uid())));

drop policy if exists ai_calls_own_select on public.ai_calls;
drop policy if exists ai_calls_own_insert on public.ai_calls;
create policy ai_calls_own_select on public.ai_calls for select to authenticated using (user_id = auth.uid());
create policy ai_calls_own_insert on public.ai_calls for insert to authenticated with check (user_id = auth.uid());

-- anonymous visitors get nothing
revoke insert, update, delete on public.units from anon, authenticated;
revoke all on public.profiles, public.shifts, public.tasks, public.followups, public.ai_calls from anon;

-- ================= handover acknowledgment =================
-- The incoming operator (same unit, different account) acknowledges a finished handover.
-- Their name is stamped on the report and the open follow-ups are carried over to them.
create or replace function public.acknowledge_shift(p_shift text)
returns int language plpgsql security definer set search_path = public as $$
declare
  s public.shifts;
  me public.profiles;
  my_active text;
  n int;
begin
  if auth.uid() is null then raise exception 'not signed in' using errcode = '28000'; end if;
  select * into me from public.profiles where id = auth.uid();
  select * into s from public.shifts where id = p_shift for update;
  if s.id is null or s.unit_code <> me.unit_code or s.report is null or s.ended_at is null then
    raise exception 'handover not found' using errcode = 'P0002';
  end if;
  if s.owner = auth.uid() then raise exception 'cannot acknowledge your own handover' using errcode = '42501'; end if;
  if s.received_by is not null then raise exception 'already acknowledged' using errcode = '23505'; end if;

  update public.shifts set
    received_by = auth.uid(), received_name = me.display_name, received_at = now(), updated_at = now(),
    report = report || jsonb_build_object('receivedBy', me.display_name, 'receivedAt', (extract(epoch from now()) * 1000)::bigint)
  where id = p_shift;

  select id into my_active from public.shifts where owner = auth.uid() and not closed limit 1;
  insert into public.followups (owner, shift_id, src_task, action, owner_role, due, done, carried)
  select auth.uid(), my_active, f.src_task, f.action, f.owner_role, f.due, false, true
  from public.followups f where f.owner = s.owner and f.shift_id = p_shift and not f.done;
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.acknowledge_shift(text) from public, anon;
grant execute on function public.acknowledge_shift(text) to authenticated;
revoke all on function public.my_unit() from public, anon;
grant execute on function public.my_unit() to authenticated;
