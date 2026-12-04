create table public.cv_documents (
  id smallint primary key check (id = 1),
  document jsonb not null,
  revision bigint not null default 1 check (revision > 0),
  updated_at timestamptz not null default now()
);

create table public.cv_sessions (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

create index cv_sessions_expires_at_idx on public.cv_sessions (expires_at);

create table public.cv_login_attempts (
  ip_hash text primary key,
  window_started_at timestamptz not null,
  failed_count integer not null default 0 check (failed_count >= 0),
  locked_until timestamptz
);

alter table public.cv_documents enable row level security;
alter table public.cv_sessions enable row level security;
alter table public.cv_login_attempts enable row level security;

revoke all on table public.cv_documents, public.cv_sessions, public.cv_login_attempts
  from PUBLIC, anon, authenticated;
grant all on table public.cv_documents, public.cv_sessions, public.cv_login_attempts
  to service_role;

create or replace function public.record_cv_login_failure(p_ip_hash text)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_window_started_at timestamptz;
  v_failed_count integer;
  v_locked_until timestamptz;
begin
  insert into public.cv_login_attempts (ip_hash, window_started_at, failed_count)
  values (p_ip_hash, pg_catalog.now(), 0)
  on conflict (ip_hash) do nothing;

  select window_started_at, failed_count, locked_until
    into v_window_started_at, v_failed_count, v_locked_until
    from public.cv_login_attempts
   where ip_hash = p_ip_hash
   for update;

  if v_locked_until is not null and v_locked_until > pg_catalog.now() then
    return v_locked_until;
  end if;

  if v_window_started_at < pg_catalog.now() - interval '15 minutes' then
    v_window_started_at := pg_catalog.now();
    v_failed_count := 0;
  end if;

  v_failed_count := v_failed_count + 1;
  if v_failed_count >= 5 then
    v_locked_until := pg_catalog.now() + interval '15 minutes';
  else
    v_locked_until := null;
  end if;

  update public.cv_login_attempts
     set window_started_at = v_window_started_at,
         failed_count = v_failed_count,
         locked_until = v_locked_until
   where ip_hash = p_ip_hash;

  return v_locked_until;
end;
$$;

revoke all on function public.record_cv_login_failure(text) from PUBLIC, anon, authenticated;
grant execute on function public.record_cv_login_failure(text) to service_role;
