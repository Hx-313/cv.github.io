-- Agent credentials and proposals are server-only. Public reads go through the
-- cv-public Edge Function; browser roles never receive direct table grants.
create table public.cv_agent_keys (
  id uuid primary key default gen_random_uuid(),
  label text not null check (char_length(label) between 1 and 60),
  token_hash text not null unique,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);

create table public.cv_edit_proposals (
  id uuid primary key default gen_random_uuid(),
  agent_key_id uuid references public.cv_agent_keys(id) on delete set null,
  agent_label text not null,
  base_revision bigint not null check (base_revision >= 0),
  rationale text not null check (char_length(rationale) between 1 and 2000),
  sources jsonb not null check (jsonb_typeof(sources) = 'array'),
  changes jsonb not null check (jsonb_typeof(changes) = 'array'),
  proposed_document jsonb not null check (jsonb_typeof(proposed_document) = 'object'),
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected', 'stale')),
  created_at timestamptz not null default now(),
  reviewed_at timestamptz,
  resulting_revision bigint
);

create index cv_agent_keys_active_idx on public.cv_agent_keys (created_at desc)
  where revoked_at is null;
create index cv_edit_proposals_review_idx on public.cv_edit_proposals (status, created_at desc);

alter table public.cv_agent_keys enable row level security;
alter table public.cv_edit_proposals enable row level security;
revoke all on table public.cv_agent_keys, public.cv_edit_proposals from PUBLIC, anon, authenticated;
grant all on table public.cv_agent_keys, public.cv_edit_proposals to service_role;

comment on table public.cv_agent_keys is 'SHA-256 token hashes; service-role-only access.';
comment on table public.cv_edit_proposals is 'Agent edits require owner approval through cv-gateway.';

create or replace function public.approve_cv_edit_proposal(p_proposal_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_proposal public.cv_edit_proposals%rowtype;
  v_document public.cv_documents%rowtype;
  v_next_revision bigint;
begin
  perform pg_catalog.pg_advisory_xact_lock(741902110);

  select * into v_proposal from public.cv_edit_proposals
   where id = p_proposal_id for update;
  if not found or v_proposal.status <> 'pending' then
    return pg_catalog.jsonb_build_object('status', 'not_pending');
  end if;

  select * into v_document from public.cv_documents where id = 1 for update;
  if found then
    if v_document.revision <> v_proposal.base_revision then
      update public.cv_edit_proposals set status = 'stale', reviewed_at = pg_catalog.now()
       where id = p_proposal_id;
      return pg_catalog.jsonb_build_object('status', 'stale', 'currentRevision', v_document.revision,
        'updatedAt', v_document.updated_at);
    end if;
    v_next_revision := v_document.revision + 1;
    update public.cv_documents set document = v_proposal.proposed_document,
      revision = v_next_revision, updated_at = pg_catalog.now() where id = 1;
  else
    if v_proposal.base_revision <> 0 then
      update public.cv_edit_proposals set status = 'stale', reviewed_at = pg_catalog.now()
       where id = p_proposal_id;
      return pg_catalog.jsonb_build_object('status', 'stale', 'currentRevision', 0);
    end if;
    v_next_revision := 1;
    insert into public.cv_documents (id, document, revision, updated_at)
    values (1, v_proposal.proposed_document, v_next_revision, pg_catalog.now());
  end if;

  update public.cv_edit_proposals set status = 'approved', reviewed_at = pg_catalog.now(),
    resulting_revision = v_next_revision where id = p_proposal_id;
  return pg_catalog.jsonb_build_object('status', 'approved', 'revision', v_next_revision);
end;
$$;

revoke all on function public.approve_cv_edit_proposal(uuid) from PUBLIC, anon, authenticated;
grant execute on function public.approve_cv_edit_proposal(uuid) to service_role;
