-- Role CVs: full copies of the base CV (cv_documents row 1) that are edited independently.
create table public.cv_variants (
  id uuid primary key default gen_random_uuid(),
  name text not null unique check (char_length(name) between 1 and 60),
  document jsonb not null check (jsonb_typeof(document) = 'object'),
  revision bigint not null default 1 check (revision > 0),
  base_revision bigint not null check (base_revision >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- The base CV as it was before each migration or restore, so the change can be undone.
create table public.cv_base_snapshots (
  id uuid primary key default gen_random_uuid(),
  document jsonb not null check (jsonb_typeof(document) = 'object'),
  revision bigint not null check (revision > 0),
  reason text not null check (reason in ('migrate', 'restore')),
  source_name text check (source_name is null or char_length(source_name) between 1 and 60),
  created_at timestamptz not null default now()
);

create index cv_base_snapshots_recent_idx on public.cv_base_snapshots (created_at desc);

alter table public.cv_variants enable row level security;
alter table public.cv_base_snapshots enable row level security;
revoke all on table public.cv_variants, public.cv_base_snapshots from PUBLIC, anon, authenticated;
grant all on table public.cv_variants, public.cv_base_snapshots to service_role;

comment on table public.cv_variants is 'Private role CVs; service-role-only access through cv-gateway.';
comment on table public.cv_base_snapshots is 'Base CV history kept before migrations and restores; newest 20 kept.';

-- Snapshot the current base and replace it in one transaction, only if nobody saved it meanwhile.
create or replace function public.replace_cv_base(
  p_document jsonb,
  p_expected_revision bigint,
  p_reason text,
  p_source_name text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_document public.cv_documents%rowtype;
  v_next_revision bigint;
begin
  perform pg_catalog.pg_advisory_xact_lock(741902110);

  select * into v_document from public.cv_documents where id = 1 for update;
  if not found or v_document.revision <> p_expected_revision then
    return pg_catalog.jsonb_build_object('status', 'stale',
      'currentRevision', coalesce(v_document.revision, 0));
  end if;

  insert into public.cv_base_snapshots (document, revision, reason, source_name)
  values (v_document.document, v_document.revision, p_reason, p_source_name);

  v_next_revision := v_document.revision + 1;
  update public.cv_documents set document = p_document, revision = v_next_revision,
    updated_at = pg_catalog.now() where id = 1;

  delete from public.cv_base_snapshots where id in (
    select id from public.cv_base_snapshots order by created_at desc offset 20
  );

  return pg_catalog.jsonb_build_object('status', 'replaced', 'revision', v_next_revision);
end;
$$;

revoke all on function public.replace_cv_base(jsonb, bigint, text, text) from PUBLIC, anon, authenticated;
grant execute on function public.replace_cv_base(jsonb, bigint, text, text) to service_role;
