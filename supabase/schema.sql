-- Glass Flow — Supabase Cloud Sync Schema
-- Run this once in your Supabase project's SQL Editor.

create table if not exists public.user_library (
  user_id uuid primary key references auth.users (id) on delete cascade,
  state jsonb not null default '{}'::jsonb,
  updated_at_ms bigint not null default 0,
  updated_at timestamptz not null default now()
);

alter table public.user_library enable row level security;

drop policy if exists "Users can read own library" on public.user_library;
create policy "Users can read own library"
  on public.user_library
  for select
  using (auth.uid() = user_id);

drop policy if exists "Users can insert own library" on public.user_library;
create policy "Users can insert own library"
  on public.user_library
  for insert
  with check (auth.uid() = user_id);

drop policy if exists "Users can update own library" on public.user_library;
create policy "Users can update own library"
  on public.user_library
  for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users can delete own library" on public.user_library;
create policy "Users can delete own library"
  on public.user_library
  for delete
  using (auth.uid() = user_id);

-- Glass Connect WAN Relay (cross-internet discovery, control & handoff)

create table if not exists public.connect_devices (
  user_id uuid not null references auth.users (id) on delete cascade,
  device_id text not null,
  name text not null default '',
  device_type text not null default 'unknown',
  is_playing boolean not null default false,
  now_playing_title text not null default '',
  now_playing_artist text not null default '',
  state jsonb not null default '{}'::jsonb,
  updated_at_ms bigint not null default 0,
  updated_at timestamptz not null default now(),
  primary key (user_id, device_id)
);

create index if not exists connect_devices_user_updated_idx
  on public.connect_devices (user_id, updated_at_ms desc);

alter table public.connect_devices enable row level security;

drop policy if exists "Users can read own connect devices" on public.connect_devices;
create policy "Users can read own connect devices"
  on public.connect_devices
  for select
  using (auth.uid() = user_id);

drop policy if exists "Users can insert own connect devices" on public.connect_devices;
create policy "Users can insert own connect devices"
  on public.connect_devices
  for insert
  with check (auth.uid() = user_id);

drop policy if exists "Users can update own connect devices" on public.connect_devices;
create policy "Users can update own connect devices"
  on public.connect_devices
  for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users can delete own connect devices" on public.connect_devices;
create policy "Users can delete own connect devices"
  on public.connect_devices
  for delete
  using (auth.uid() = user_id);

create table if not exists public.connect_commands (
  id bigserial primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  target_device_id text not null,
  sender_device_id text not null default '',
  command jsonb not null default '{}'::jsonb,
  created_at_ms bigint not null default 0,
  created_at timestamptz not null default now()
);

create index if not exists connect_commands_target_idx
  on public.connect_commands (user_id, target_device_id, id asc);

alter table public.connect_commands enable row level security;

drop policy if exists "Users can read own connect commands" on public.connect_commands;
create policy "Users can read own connect commands"
  on public.connect_commands
  for select
  using (auth.uid() = user_id);

drop policy if exists "Users can insert own connect commands" on public.connect_commands;
create policy "Users can insert own connect commands"
  on public.connect_commands
  for insert
  with check (auth.uid() = user_id);

drop policy if exists "Users can delete own connect commands" on public.connect_commands;
create policy "Users can delete own connect commands"
  on public.connect_commands
  for delete
  using (auth.uid() = user_id);

-- Explicit grants for the authenticated role (required on newer Supabase projects; RLS still enforces auth.uid() = user_id)
grant select, insert, update, delete on public.user_library to authenticated;
grant select, insert, update, delete on public.connect_devices to authenticated;
grant select, insert, delete on public.connect_commands to authenticated;
grant usage, select on sequence public.connect_commands_id_seq to authenticated;
