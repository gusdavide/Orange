-- =============================================================================
-- Timbra — schema PostgreSQL 16
-- =============================================================================
-- Convenzioni:
--   * tutti gli istanti sono timestamptz (UTC)
--   * gli ID applicativi sono UUID v7 generati dal backend (prefisso leggibile)
--   * i testi di stato sono CHECK, non ENUM nativi: più facili da estendere
--   * nessun segreto in chiaro: i token sono cifrati a livello applicativo
-- =============================================================================

create extension if not exists pgcrypto;

-- -----------------------------------------------------------------------------
-- Dipendente collegato a OrangeHRM
-- -----------------------------------------------------------------------------
create table employee_link (
  id                     uuid primary key,
  emp_number             integer not null,
  employee_id            text,
  display_name           text,
  timezone_name          text not null default 'Europe/Rome',
  ohr_base_url           text not null,
  ohr_api_flavor         text not null default 'v2'
                           check (ohr_api_flavor in ('v1', 'v2')),
  oauth_client_id        text not null,

  -- token cifrati: v1:<keyId>:<nonce>:<ciphertext>:<tag>
  access_token_enc       text,
  access_token_expires_at timestamptz,
  refresh_token_enc      text,
  refresh_token_rotated_at timestamptz,

  link_status            text not null default 'ACTIVE'
                           check (link_status in ('ACTIVE', 'EXPIRED', 'REVOKED', 'MISSING')),
  linked_at              timestamptz not null default now(),
  revoked_at             timestamptz,
  last_refresh_at        timestamptz,
  last_refresh_error     text,

  -- preferenze
  default_action         text check (default_action in ('IN', 'OUT')),
  notify_push            boolean not null default true,

  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),

  unique (ohr_base_url, emp_number)
);

create index employee_link_status_idx on employee_link (link_status);

comment on column employee_link.access_token_enc is
  'Access token OrangeHRM cifrato (AES-256-GCM). Mai loggato.';
comment on column employee_link.refresh_token_enc is
  'Refresh token OrangeHRM cifrato e ruotato a ogni refresh.';

-- -----------------------------------------------------------------------------
-- Stato OAuth temporaneo (PKCE)
-- -----------------------------------------------------------------------------
create table oauth_link_state (
  state            text primary key,
  code_verifier_enc text not null,
  employee_link_id uuid references employee_link(id) on delete cascade,
  redirect_uri     text not null,
  created_at       timestamptz not null default now(),
  expires_at       timestamptz not null,
  consumed_at      timestamptz
);

create index oauth_link_state_expires_idx on oauth_link_state (expires_at)
  where consumed_at is null;

-- -----------------------------------------------------------------------------
-- Richiesta di timbratura (una per azione utente)
-- -----------------------------------------------------------------------------
create table punch_request (
  id                uuid primary key,
  employee_link_id  uuid not null references employee_link(id) on delete cascade,
  client_request_id uuid not null,

  action            text not null check (action in ('IN', 'OUT')),
  mode              text not null check (mode in ('NOW', 'BACKDATED', 'SCHEDULED', 'LATE')),
  status            text not null default 'RECEIVED'
                      check (status in ('RECEIVED', 'VALIDATED', 'SCHEDULED', 'EXECUTING',
                                        'SUCCEEDED', 'FAILED', 'CANCELED')),
  source            text not null default 'APP'
                      check (source in ('APP', 'ALEXA', 'AUTO')),

  -- input originale (per audit e replay)
  when_type         text not null check (when_type in ('NOW', 'RELATIVE', 'AT')),
  when_minutes      integer,
  when_time         time,
  when_date         date,

  -- tempi risolti
  target_at         timestamptz not null,
  requested_for     timestamptz,
  executed_at       timestamptz,

  -- note
  user_note         text,
  auto_note         text,
  final_note        text,

  -- esito OrangeHRM
  ohr_record_id     integer,
  ohr_state         text check (ohr_state in ('PUNCHED_IN', 'PUNCHED_OUT')),
  error_code        text,
  error_detail      jsonb,

  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),

  constraint punch_request_idempotency unique (employee_link_id, client_request_id),
  constraint punch_request_note_len check (final_note is null or char_length(final_note) <= 250),
  constraint punch_request_minutes_range check (when_minutes is null or when_minutes between -10080 and 10080)
);

create index punch_request_employee_created_idx
  on punch_request (employee_link_id, created_at desc);
create index punch_request_status_idx
  on punch_request (status)
  where status in ('SCHEDULED', 'EXECUTING');
create index punch_request_target_idx
  on punch_request (target_at);

comment on column punch_request.client_request_id is
  'Idempotenza: stessa chiave = stessa risposta, nessuna seconda timbratura.';

-- -----------------------------------------------------------------------------
-- Job dello scheduler
-- -----------------------------------------------------------------------------
create table punch_job (
  id                 uuid primary key,
  punch_request_id   uuid not null unique references punch_request(id) on delete cascade,
  employee_link_id   uuid not null references employee_link(id) on delete cascade,

  run_at             timestamptz not null,
  run_bucket         bigint not null,   -- floor(epoch(run_at) / 60), calcolato dall'app
  target_at          timestamptz not null,
  jitter_seconds     integer not null default 0
                       check (jitter_seconds between -300 and 300),

  status             text not null default 'PENDING'
                       check (status in ('PENDING', 'RUNNING', 'DONE', 'FAILED', 'CANCELED')),
  attempts           integer not null default 0,
  max_attempts       integer not null default 3,

  last_error_code    text,
  last_error_at      timestamptz,

  locked_by          text,
  locked_at          timestamptz,
  lease_expires_at   timestamptz,

  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),

  constraint punch_job_attempts_range check (attempts >= 0 and attempts <= 10)
);

-- coda: solo i job pendenti, ordinati per scadenza
create index punch_job_due_idx
  on punch_job (run_at)
  where status = 'PENDING';

create index punch_job_employee_idx
  on punch_job (employee_link_id, status);

-- lease scaduti da riconciliare
create index punch_job_lease_idx
  on punch_job (lease_expires_at)
  where status = 'RUNNING';

-- un solo job attivo per utente nello stesso minuto
create unique index punch_job_one_per_minute_idx
  on punch_job (employee_link_id, run_bucket)
  where status in ('PENDING', 'RUNNING');

comment on column punch_job.run_bucket is
  'Minuto di esecuzione (epoch/60) calcolato dall''app: serve all''indice unico parziale.';
comment on index punch_job_one_per_minute_idx is
  'Evita due timbrature programmate nello stesso minuto per lo stesso dipendente.';

-- -----------------------------------------------------------------------------
-- Cache dell'ultimo record OrangeHRM (facoltativa, per status veloce)
-- -----------------------------------------------------------------------------
create table attendance_snapshot (
  employee_link_id uuid primary key references employee_link(id) on delete cascade,
  ohr_record_id    integer,
  state            text check (state in ('PUNCHED_IN', 'PUNCHED_OUT')),
  punch_in_at      timestamptz,
  punch_out_at     timestamptz,
  punch_in_note    text,
  punch_out_note   text,
  raw              jsonb,
  fetched_at       timestamptz not null default now()
);

-- -----------------------------------------------------------------------------
-- Outbox notifiche (push, email, Alexa)
-- -----------------------------------------------------------------------------
create table notification_outbox (
  id                uuid primary key,
  employee_link_id  uuid not null references employee_link(id) on delete cascade,
  punch_request_id  uuid references punch_request(id) on delete set null,
  channel           text not null check (channel in ('PUSH', 'EMAIL', 'ALEXA')),
  template          text not null,
  payload           jsonb not null default '{}'::jsonb,
  status            text not null default 'PENDING'
                      check (status in ('PENDING', 'SENT', 'FAILED')),
  attempts          integer not null default 0,
  scheduled_at      timestamptz not null default now(),
  sent_at           timestamptz,
  last_error        text,
  created_at        timestamptz not null default now()
);

create index notification_outbox_due_idx
  on notification_outbox (scheduled_at)
  where status = 'PENDING';

-- -----------------------------------------------------------------------------
-- Audit append-only con hash chain
-- -----------------------------------------------------------------------------
create table audit_event (
  id           bigint generated always as identity primary key,
  occurred_at  timestamptz not null default now(),
  actor_type   text not null check (actor_type in ('EMPLOYEE', 'SYSTEM', 'ADMIN')),
  actor_id     uuid,
  event        text not null,
  target_type  text,
  target_id    uuid,
  detail       jsonb not null default '{}'::jsonb,
  ip           inet,
  user_agent   text,
  prev_hash    text,
  hash         text not null
);

create index audit_event_occurred_idx on audit_event (occurred_at desc);
create index audit_event_actor_idx on audit_event (actor_id, occurred_at desc);

create or replace function audit_event_compute_hash() returns trigger
language plpgsql as $$
declare
  previous text;
begin
  select hash into previous
  from audit_event
  order by id desc
  limit 1;

  new.prev_hash := previous;
  new.hash := encode(
    digest(
      coalesce(previous, '') ||
      new.occurred_at::text ||
      new.actor_type ||
      coalesce(new.actor_id::text, '') ||
      new.event ||
      new.detail::text,
      'sha256'
    ),
    'hex'
  );
  return new;
end;
$$;

create trigger audit_event_hash
before insert on audit_event
for each row execute function audit_event_compute_hash();

create or replace function audit_event_immutable() returns trigger
language plpgsql as $$
begin
  raise exception 'audit_event è append-only: % non consentito', tg_op;
end;
$$;

create trigger audit_event_no_update
before update or delete on audit_event
for each row execute function audit_event_immutable();

-- -----------------------------------------------------------------------------
-- Idempotenza esplicita (opzionale, per endpoint non-punch)
-- -----------------------------------------------------------------------------
create table idempotency_key (
  employee_link_id uuid not null references employee_link(id) on delete cascade,
  key              text not null,
  request_hash     text not null,
  response_status  integer not null,
  response_body    jsonb not null,
  created_at       timestamptz not null default now(),
  expires_at       timestamptz not null default now() + interval '24 hours',
  primary key (employee_link_id, key)
);

create index idempotency_key_expires_idx on idempotency_key (expires_at);

-- -----------------------------------------------------------------------------
-- Rate limiting (fallback su DB; Redis preferibile se disponibile)
-- -----------------------------------------------------------------------------
create table rate_limit_counter (
  bucket       text not null,
  window_start timestamptz not null,
  counter      integer not null default 0,
  primary key (bucket, window_start)
);

-- -----------------------------------------------------------------------------
-- Trigger updated_at
-- -----------------------------------------------------------------------------
create or replace function set_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create trigger employee_link_updated
before update on employee_link
for each row execute function set_updated_at();

create trigger punch_request_updated
before update on punch_request
for each row execute function set_updated_at();

create trigger punch_job_updated
before update on punch_job
for each row execute function set_updated_at();

-- -----------------------------------------------------------------------------
-- Vista di comodo per la console HR: timbrature arretrate e programmate
-- -----------------------------------------------------------------------------
create view v_punch_audit as
select
  pr.id,
  el.emp_number,
  el.display_name,
  pr.action,
  pr.mode,
  pr.status,
  pr.source,
  pr.target_at,
  pr.executed_at,
  pr.user_note,
  pr.auto_note,
  pr.final_note,
  pr.error_code,
  pr.created_at
from punch_request pr
join employee_link el on el.id = pr.employee_link_id
where pr.mode in ('BACKDATED', 'SCHEDULED', 'LATE');

comment on view v_punch_audit is
  'Timbrature che meritano una verifica HR: arretrate, programmate, tardive.';

-- -----------------------------------------------------------------------------
-- Query di riferimento (documentazione)
-- -----------------------------------------------------------------------------
-- Claim dei job dovuti:
--   with due as (
--     select id from punch_job
--     where status = 'PENDING' and run_at <= now()
--     order by run_at
--     for update skip locked
--     limit 10
--   )
--   update punch_job j
--   set status = 'RUNNING', attempts = attempts + 1,
--       locked_by = $1, locked_at = now(),
--       lease_expires_at = now() + interval '60 seconds'
--   from due where j.id = due.id
--   returning j.*;
--
-- Riconciliazione lease scaduti:
--   update punch_job
--   set status = 'PENDING', locked_by = null, locked_at = null, lease_expires_at = null
--   where status = 'RUNNING' and lease_expires_at < now();
