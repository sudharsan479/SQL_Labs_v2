-- Run this SQL once in your Supabase project's SQL Editor (https://supabase.com/dashboard)
-- to enable SQL Labs Cloud Sync with strict per-user Row Level Security.

create table if not exists public.sqllabs_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  active_database_id text not null,
  active_tab_id text not null,
  theme text not null default 'dark' check (theme in ('dark', 'light')),
  updated_at timestamptz not null default now()
);

create table if not exists public.sqllabs_databases (
  id text not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  binary_base64 text not null,
  table_count integer not null default 0,
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);

create table if not exists public.sqllabs_tabs (
  id text not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  database_id text not null,
  title text not null,
  sql text not null default '',
  sort_order integer not null default 0,
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);

alter table public.sqllabs_profiles enable row level security;
alter table public.sqllabs_databases enable row level security;
alter table public.sqllabs_tabs enable row level security;

create policy "Users manage own profile"
  on public.sqllabs_profiles for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create policy "Users manage own databases"
  on public.sqllabs_databases for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create policy "Users manage own tabs"
  on public.sqllabs_tabs for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- Shared team databases across different user emails
create table if not exists public.sqllabs_shared_databases (
  id text primary key,
  share_code text unique not null,
  name text not null,
  owner_id uuid not null references auth.users(id) on delete cascade,
  owner_email text not null,
  binary_base64 text not null,
  table_count integer not null default 0,
  updated_at timestamptz not null default now()
);

create table if not exists public.sqllabs_shared_members (
  shared_id text not null references public.sqllabs_shared_databases(id) on delete cascade,
  member_email text not null,
  role text not null default 'editor' check (role in ('editor', 'viewer')),
  added_at timestamptz not null default now(),
  primary key (shared_id, member_email)
);

alter table public.sqllabs_shared_databases enable row level security;
alter table public.sqllabs_shared_members enable row level security;

create policy "Owners and invited members access shared databases"
  on public.sqllabs_shared_databases for all
  using (
    auth.uid() = owner_id
    or exists (
      select 1 from public.sqllabs_shared_members m
      where m.shared_id = id and lower(m.member_email) = lower(auth.email())
    )
  )
  with check (
    auth.uid() = owner_id
    or exists (
      select 1 from public.sqllabs_shared_members m
      where m.shared_id = id and lower(m.member_email) = lower(auth.email()) and m.role = 'editor'
    )
  );

create policy "Owners and members view membership"
  on public.sqllabs_shared_members for all
  using (
    lower(member_email) = lower(auth.email())
    or exists (
      select 1 from public.sqllabs_shared_databases d
      where d.id = shared_id and d.owner_id = auth.uid()
    )
  )
  with check (
    exists (
      select 1 from public.sqllabs_shared_databases d
      where d.id = shared_id and d.owner_id = auth.uid()
    )
  );
