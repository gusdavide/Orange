# 06 — Scheduler, job e affidabilità

Lo scheduler è il componente che rende reale la frase *"timbra alle 15:00"*. Se sbaglia, l'utente perde una timbratura e il reparto HR riceve un dato falso: per questo è progettato per **non perdere** e **non duplicare**.

---

## 1. Requisiti

| ID | Requisito |
|---|---|
| S-01 | Eseguire ogni job `PENDING` una e una sola volta |
| S-02 | Precisione `runAt` ±2 s (oltre al jitter voluto) |
| S-03 | Sopravvivere a restart/deploy senza perdere job |
| S-04 | Nessun job in memoria: tutto persistito |
| S-05 | Retry automatico solo su errori transitori |
| S-06 | Annullamento fino a 30 s prima dell'esecuzione |
| S-07 | Audit immutabile di ogni tentativo |
| S-08 | Possibilità di intervento manuale (runbook) |
| S-09 | Più replica solo con idempotenza garantita |
| S-10 | Nessun timer `setTimeout` come meccanismo di verità |

---

## 2. Perché non usare un timer in memoria

`setTimeout` (o `node-cron`) sembra sufficiente:

```ts
setTimeout(() => punch(), delay);
```

In produzione:

| Evento | `setTimeout` |
|---|---|
| Deploy / restart | il timer sparisce, il job è perso |
| Autoscaling | due istanze eseguono lo stesso timer |
| Event loop bloccato | il timer scatta in ritardo senza accorgersene |
| Processo va in crash | nessuna traccia |
| DST | il delay calcolato "a mano" sbaglia |

Lo scheduler usa **il database come coda** e il worker come processo stateless.

---

## 3. Modello dei job

### 3.1 Tabelle

```sql
create table punch_job (
  id                uuid primary key,              -- job_...
  punch_request_id  uuid not null unique references punch_request(id),
  employee_link_id  uuid not null references employee_link(id),
  run_at            timestamptz not null,
  run_bucket        bigint not null,               -- epoch(run_at)/60, per l'indice unico
  target_at         timestamptz not null,
  jitter_seconds    integer not null,
  status            text not null,                 -- PENDING|RUNNING|DONE|FAILED|CANCELED
  attempts          integer not null default 0,
  max_attempts      integer not null default 3,
  last_error_code   text,
  last_error_at     timestamptz,
  locked_by         text,
  locked_at         timestamptz,
  lease_expires_at  timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

create index punch_job_due_idx
  on punch_job (run_at)
  where status = 'PENDING';
```

Lo schema completo è in [db/schema.sql](../db/schema.sql).

### 3.2 Stati

```mermaid
stateDiagram-v2
  [*] --> PENDING: creazione
  PENDING --> RUNNING: claim del worker
  RUNNING --> DONE: esito OK
  RUNNING --> PENDING: errore transitorio (attempts < max)
  RUNNING --> FAILED: errore permanente o attempts = max
  PENDING --> CANCELED: richiesta utente
  RUNNING --> CANCELED: only if lease expired / nessuna chiamata effettuata
```

Regole:

- `RUNNING` è sempre associato a `lease_expires_at = now() + 60 s`.
- Un job `RUNNING` con lease scaduto torna eleggibile (`lease_expires_at < now()`).
- `DONE`, `FAILED`, `CANCELED` sono **terminali** (nessuna transizione).

---

## 4. Claim atomico

Il worker usa `FOR UPDATE SKIP LOCKED`: ogni job va a un solo consumatore, senza lock globale.

```sql
with due as (
  select id
  from punch_job
  where status = 'PENDING'
    and run_at <= now()
  order by run_at
  for update skip locked
  limit 10
)
update punch_job j
set status = 'RUNNING',
    attempts = j.attempts + 1,
    locked_by = $1,
    locked_at = now(),
    lease_expires_at = now() + interval '60 seconds',
    updated_at = now()
from due
where j.id = due.id
returning j.*;
```

Punti chiave:

- `order by run_at` → i job in ritardo non muoiono di fame.
- `limit 10` → fairness e latenza controllata.
- `SKIP LOCKED` → nessuna attesa fra worker.
- L'`UPDATE` restituisce i job **già reclamati**: nessuna finestra fra select e update.

### 4.1 Lease e recupero

```sql
-- ogni 30 s
update punch_job
set status = 'PENDING', locked_by = null, locked_at = null, lease_expires_at = null
where status = 'RUNNING' and lease_expires_at < now();
```

Prima di rimettere in coda, il worker verifica su OrangeHRM se la timbratura è già avvenuta (vedi §6).

---

## 5. Esecuzione di un job

```ts
async function runJob(job: ClaimedJob) {
  const request = await repo.getRequest(job.punchRequestId);

  if (request.status === 'CANCELED') {
    return finish(job, 'CANCELED');
  }
  if (now() > job.targetAt.add({ seconds: EXECUTION_TOLERANCE_SECONDS })) {
    // troppo tardi: si timbra ora, ma l'intenzione resta nella nota
    return executeAsLate(request, job);
  }
  return executeWithIdempotency(request, job);
}
```

### 5.1 Algoritmo completo

```text
1. carica richiesta + link
2. se richiesta CANCELED → job CANCELED
3. assicura token valido (refresh con lock per utente)
4. GET latest record
5. se la timbratura risulta già applicata → DONE (no chiamata)
6. valida lo stato (entrata con record aperto / uscita senza record)
7. pre-check overlap
8. POST (IN) o PUT (OUT) con date/time/offset/fuso/nota voluti
9. rileggi il record per salvare l'orario effettivo (pay policy)
10. aggiorna richiesta SUCCEEDED + audit + notifica
```

Il passo 5 è la ragione per cui un crash dopo la chiamata a OrangeHRM non produce un doppione.

### 5.2 Ritardo oltre tolleranza

Se `now > targetAt + 120 s` (worker fermo, coda intasata, DB lento):

- payload con **ora corrente** (non `targetAt`);
- nota: `{autoNote} (eseguita {HH:MM})`;
- `mode` resta quello della richiesta, ma `audit` registra `late_execution: true`;
- se `canUserChangeCurrentTime = false`, questa è l'**unica** strada per non fallire.

---

## 6. Idempotenza dell'esecuzione

Tre livelli indipendenti:

| Livello | Meccanismo | Protegge da |
|---|---|---|
| Richiesta | `(employee_link_id, client_request_id)` unique | doppio tap, retry HTTP |
| Job | `punch_request_id` unique + stato terminale | doppio claim |
| Effetto | verifica `GET latest` prima della scrittura | crash dopo la scrittura |

La verifica dell'effetto confronta **al minuto** (`HH:MM`), perché OrangeHRM non memorizza i secondi:

```ts
const sameMinute = (a: Instant, b: Instant) =>
  Math.abs(a.epochSeconds - b.epochSeconds) <= 60;
```

| `action` | Stato già applicato se… |
|---|---|
| `IN` | ultimo record `PUNCHED_IN` con `punchIn` ≈ `targetAt` |
| `OUT` | ultimo record `PUNCHED_OUT` con `punchOut` ≈ `targetAt` |

> Limite noto: due richieste legittime nello stesso minuto con lo stesso `action` sono indistinguibili a livello di effetto. Vengono bloccate prima dal vincolo "1 job concorrente per utente" e dal rate limit.

---

## 7. Retry e backoff

### 7.1 Classificazione

| Classe | Esempi | Retry |
|---|---|---|
| **Transitoria** | 5xx, timeout, `ECONNRESET`, 429 | sì, backoff |
| **Credenziali** | 401 | refresh **una volta**, poi `LINK_EXPIRED` |
| **Utente** | overlap, record aperto, backdating vietato | no |
| **Configurazione** | IP bloccato, workflow mancante | no |
| **Bug** | 500 interno, payload inatteso | no (allarme) |

### 7.2 Piano di retry

| Tentativo | Attesa prima del retry | Note |
|---|---|---|
| 1 | 30 s | il job torna `PENDING` con `run_at = now + 30s` |
| 2 | 2 min | |
| 3 | 10 min | oltre la tolleranza → esecuzione "late" |
| esaurito | — | `FAILED` + notifica all'utente |

- Backoff con **jitter** (`±20%`) per evitare ondate sincrone.
- `Retry-After` di OrangeHRM ha precedenza se presente.
- Un `FAILED` per errore utente **non** produce notifica di sistema: produce un messaggio all'utente.

### 7.3 Cosa non si ritenta mai

- `OHRM_OVERLAP_*`, `OHRM_DUPLICATE`, `OHRM_NO_OPEN_PUNCH`, `BACKDATING_NOT_ALLOWED`, `403`.
- Ritentare produrrebbe lo stesso errore o, peggio, un doppione.

---

## 8. Precisione

Il worker fa polling ogni **1 s** (`JOB_POLL_INTERVAL_MS`). Il costo è una query su indice parziale: trascurabile.

| Fonte di errore | Mitigazione |
|---|---|
| Polling 1 s | `runAt` include jitter, la finestra è ±20 s |
| Clock del worker | NTP obbligatorio; check all'avvio (`chrony`/`systemd-timesyncd`) |
| Latenza DB | query unica, indice `(run_at) where status='PENDING'` |
| Latenza OrangeHRM | misurata e registrata; non incide sull'orario inviato (è `targetAt`) |
| Event loop bloccato | worker dedicato, nessun lavoro CPU-bound |

**Nota**: il jitter (±20 s) **assorbe** l'imprecisione di scheduling: nessuno deve accorgersi che il job è partito a +1,3 s.

---

## 9. Annullamento

```text
cancelableUntil = runAt − 30 s
```

- Se `now < cancelableUntil` → `CANCELED` (job e richiesta).
- Se il job è già `RUNNING` → `409 ALREADY_EXECUTED`.
- Se il job è `DONE` → `409 ALREADY_EXECUTED` con il record da correggere.

La corsa critica è gestita così:

```sql
update punch_job
set status = 'CANCELED', updated_at = now()
where id = $1 and status = 'PENDING' and run_at > now() + interval '30 seconds'
returning id;
```

Se `0 righe` → `409`. Il worker, dal canto suo, ricontrolla lo stato della richiesta **dopo** il claim: un job annullato fra claim e chiamata non viene eseguito.

---

## 10. Notifiche

| Evento | Canale | Contenuto |
|---|---|---|
| Programmazione creata | push app | "Uscita programmata per le 15:00" |
| Esecuzione riuscita | push silenziosa + badge | "Uscita timbrata alle 15:00" |
| Esecuzione tardiva | push | "Timbratura eseguita alle 15:07, annotato 15:00" |
| Fallimento | push + banner | motivo e azione |
| Link scaduto | push + email | "Ricollega OrangeHRM" |
| Annullamento | push | conferma |

Per Alexa: se la skill è collegata e l'utente ha dato consenso, si può usare **Alexa Notifications API** per il messaggio proattivo. In MVP è opzionale (richiede certificazione e consenso esplicito).

---

## 11. Osservabilità

### 11.1 Metriche

| Metrica | Tipo | Soglia di allarme |
|---|---|---|
| `job_pending_age_seconds` | gauge | > 60 s |
| `job_execution_delay_seconds` | histogram | p95 > 5 s |
| `job_failures_total` | counter | > 5 in 10 min |
| `job_retries_total` | counter | crescita continua |
| `punch_success_total` / `punch_error_total` | counter | error rate > 2% |
| `ohrm_request_duration_seconds` | histogram | p95 > 3 s |
| `ohrm_5xx_total` | counter | > 10 in 5 min |
| `token_refresh_failures_total` | counter | > 0 |
| `clock_skew_seconds` | gauge | > 60 s |

### 11.2 Log strutturati

```json
{
  "level": "info",
  "msg": "job.executed",
  "jobId": "job_01JB8Z...",
  "requestId": "req_01JB...",
  "employeeLinkId": "lnk_...",
  "action": "OUT",
  "mode": "SCHEDULED",
  "targetAt": "2026-11-03T14:00:00Z",
  "executedAt": "2026-11-03T14:00:11Z",
  "delayMs": 11230,
  "attempt": 1,
  "ohrmRecordId": 126
}
```

Mai loggare: token, refresh token, note complete se contengono dati sensibili, `Authorization` header.

### 11.3 Trace

Uno span per job, con figli:
`job.claim` → `token.ensure` → `ohrm.getLatest` → `ohrm.punch` → `db.persist` → `notify.send`.

### 11.4 Dashboard minima

1. Job in coda per età (istogramma).
2. Success rate per ora.
3. Ritardo di esecuzione p50/p95.
4. Errori per codice.
5. Latenza OrangeHRM.

---

## 12. Runbook

### 12.1 "I job non partono"

1. `SELECT count(*), min(run_at) FROM punch_job WHERE status='PENDING';`
2. Se `min(run_at)` è nel passato → il worker non sta girando: verificare processo, log, connessione DB.
3. Se il worker gira ma non claima → verificare `lease_expires_at` e la query (indice presente?).
4. Riavviare il worker è sicuro: nessun job viene perso o duplicato.

### 12.2 "Job bloccati in RUNNING"

```sql
select id, run_at, locked_by, lease_expires_at
from punch_job
where status = 'RUNNING' and lease_expires_at < now();
```

Il reconciler li rimette `PENDING`. Se il problema persiste, il worker muore a metà esecuzione: controllare i log per `job.executed` senza `job.done`.

### 12.3 "Timbratura eseguita ma job FAILED"

1. `GET /v1/records/latest` per l'utente.
2. Se il record esiste con l'orario voluto → marcare il job `DONE` manualmente (script `job:reconcile`).
3. Se non esiste → rimettere `PENDING` con `run_at = now()`.

### 12.4 "Ondata di `OHRM_UNAVAILABLE`"

1. Verificare OrangeHRM (health, certificato TLS, IP whitelist).
2. I job in retry si accumulano: la finestra di tolleranza (120 s) li convertirà in esecuzione "late". Valutare se allungare `EXECUTION_TOLERANCE_SECONDS` o annullare i job non più sensati.
3. Comunicare agli utenti che le timbrature programmate slitteranno.

### 12.5 "Doppia timbratura segnalata"

1. Recuperare `audit_event` per l'utente e la finestra temporale.
2. Confrontare `target_at` e `punch_in`/`punch_out` reali.
3. Se è un doppione reale: correggere su OrangeHRM (HR) e aggiungere nota.
4. Aprire un post-mortem: il doppione è un **bug**, non un caso limite accettabile.

### 12.6 Cambio ora legale

- I job sono in UTC: nessuna azione.
- Verificare che i job creati **prima** del cambio e con target **dopo** abbiano il `timezoneOffset` ricalcolato al momento dell'esecuzione (non salvato al momento della creazione).
- Test dedicato in [09-test-e-collaudo.md](09-test-e-collaudo.md).

---

## 13. Capacità e scaling

| Dimensione | Stima |
|---|---|
| Timbrature/giorno per 1.000 dipendenti | ~2.000 |
| Picco (9:00, 18:00) | ~200/min |
| Job concorrenti | decine |
| Query di polling | 1/s per worker |

Il carico è trascurabile: **un** worker basta. Lo scaling serve per ridondanza, non per throughput. Con 2 worker, `SKIP LOCKED` garantisce la correttezza.

Limite pratico: la latenza di OrangeHRM. Se OrangeHRM regge 5 richieste/s, Timbra deve restare sotto, indipendentemente dal numero di worker. Va imposto un **limiter globale** verso OrangeHRM (token bucket), non solo per utente.

---

## 14. Test dello scheduler

| ID | Scenario | Atteso |
|---|---|---|
| S-T01 | Job `run_at = now` | eseguito entro 2 s |
| S-T02 | Restart worker con 50 job pendenti | tutti eseguiti una volta |
| S-T03 | Crash dopo `POST` OrangeHRM, prima del commit | al retry nessun doppione |
| S-T04 | Due worker sullo stesso job | un solo claim |
| S-T05 | Annullamento a 31 s | `CANCELED` |
| S-T06 | Annullamento a 10 s | `409 TOO_LATE_TO_CANCEL` |
| S-T07 | OrangeHRM 503 per 3 tentativi | job `FAILED`, notifica |
| S-T08 | OrangeHRM 400 overlap | `FAILED` senza retry |
| S-T09 | Job in ritardo di 10 min | esecuzione "late" con nota |
| S-T10 | Cambio DST fra creazione ed esecuzione | orario e offset corretti |
| S-T11 | 1.000 job sullo stesso minuto | tutti eseguiti, nessun duplicato |
| S-T12 | Lease scaduto durante esecuzione | reconciler + verifica idempotenza |
