# 02 — Architettura

## 1. Vista d'insieme

```mermaid
flowchart TB
  subgraph Clients
    PWA[PWA / App mobile<br/>React + Vite]
    ALEXA[Alexa Skill it-IT<br/>Lambda o HTTPS endpoint]
    ADMIN[Console HR<br/>opzionale]
  end

  subgraph Backend["Timbra API (Node.js / TypeScript)"]
    HTTP[Fastify HTTP API]
    AUTH[OAuth Link Service<br/>PKCE + token vault]
    PUNCH[Punch Service<br/>regole temporali + note]
    SCHED[Scheduler<br/>worker + job store]
    OHRC[OrangeHRM Adapter<br/>v1 | v2]
    HOOK[Alexa Handler<br/>intents + dialog]
  end

  DB[(PostgreSQL)]
  REDIS[(Redis<br/>opzionale: lock/cache)]
  OHR[(OrangeHRM)]
  KMS[AWS KMS / Vault]

  PWA --> HTTP
  ADMIN --> HTTP
  ALEXA --> HOOK
  HOOK --> PUNCH
  HTTP --> AUTH
  HTTP --> PUNCH
  AUTH --> DB
  AUTH --> KMS
  PUNCH --> DB
  PUNCH --> OHRC
  SCHED --> DB
  SCHED --> OHRC
  OHRC --> OHR
  SCHED --> REDIS
```

### Responsabilità

| Componente | Responsabilità | Non fa |
|---|---|---|
| **PWA** | UI di timbratura, preset, note, stato, storico | Non parla con OrangeHRM, non conserva token OrangeHRM |
| **Timbra API** | Auth, validazione, orchestrazione, audit | Non duplica la logica HR (ferie, turni) |
| **Scheduler** | Esecuzione differita affidabile, retry, jitter | Non decide *se* una timbratura è valida (lo fa il Punch Service) |
| **OrangeHRM Adapter** | Traduzione del modello Timbra ↔ payload OrangeHRM (v1/v2) | Non contiene regole di business |
| **Alexa Handler** | Dialogo, slot, conferme, risposte vocali | Non timbra direttamente |
| **PostgreSQL** | Stato richieste, job, audit, link account | Non conserva password OrangeHRM |

---

## 2. Flussi principali

### 2.1 Timbratura immediata

```mermaid
sequenceDiagram
  participant U as Utente
  participant A as PWA
  participant T as Timbra API
  participant O as OrangeHRM

  U->>A: "Entrata adesso" + nota
  A->>T: POST /v1/punches {action:IN, when:NOW, note}
  T->>T: valida + idempotenza
  T->>O: GET /api/v2/attendance/records/latest
  O-->>T: stato attuale
  T->>O: POST /api/v2/attendance/employees/{emp}/records
  O-->>T: record creato
  T->>T: audit + salva richiesta
  T-->>A: 200 {record, executedAt}
  A-->>U: "Entrata timbrata alle 09:12"
```

### 2.2 Timbratura arretrata

```mermaid
sequenceDiagram
  participant A as PWA
  participant T as Timbra API
  participant O as OrangeHRM

  A->>T: POST /v1/punches {action:IN, when:{type:RELATIVE, minutes:-10}}
  T->>T: targetAt = now − 10 min (nel fuso dipendente)
  T->>O: GET /api/v2/attendance/configs
  alt canUserChangeCurrentTime = false
    T-->>A: 422 BACKDATING_NOT_ALLOWED
  else consentito
    T->>O: GET /api/v2/attendance/punch-in/overlaps?...
    O-->>T: {valid:true}
    T->>O: POST .../records {date, time, timezoneOffset, timezoneName, note}
    O-->>T: record
    T-->>A: 200 {mode:BACKDATED, targetAt, note}
  end
```

### 2.3 Timbratura programmata

```mermaid
sequenceDiagram
  participant A as PWA/Alexa
  participant T as Timbra API
  participant DB as PostgreSQL
  participant W as Worker
  participant O as OrangeHRM

  A->>T: POST /v1/punches {action:OUT, when:{type:AT, time:"15:00"}}
  T->>T: targetAt = oggi 15:00 Europe/Rome
  alt targetAt − now > lead time
    T->>DB: INSERT punch_request(SCHEDULED) + punch_job(runAt = target ±20s)
    T-->>A: 202 {status:SCHEDULED, scheduledFor, jitterSeconds}
    loop ogni secondo
      W->>DB: claim job (FOR UPDATE SKIP LOCKED)
    end
    W->>O: GET latest + overlap
    W->>O: PUT .../records (uscita)
    O-->>W: ok
    W->>DB: job DONE, request SUCCEEDED, audit
  else già passato / troppo vicino
    T->>O: timbratura immediata + nota "ore 15:00"
    T-->>A: 200 {mode:LATE}
  end
```

### 2.4 Alexa

```mermaid
sequenceDiagram
  participant U as Utente
  participant X as Alexa
  participant L as Lambda/Handler
  participant T as Timbra API
  participant O as OrangeHRM

  U->>X: "Alexa, timbra entrata"
  X->>L: IntentRequest PunchIntent(action=entrata)
  L->>L: manca "when" → ElicitSlot
  L-->>X: "A che ora?"
  U->>X: "tra dieci minuti"
  X->>L: IntentRequest + duration=PT10M
  L->>T: POST /v1/punches (token account linking)
  T->>O: (schedulazione o timbratura)
  T-->>L: 202/200
  L-->>X: "Programmato per le 9:15. Confermi?" / "Entrata timbrata alle 9:05."
```

---

## 3. Modello di dominio

```mermaid
classDiagram
  class EmployeeLink {
    +uuid id
    +int empNumber
    +string ohrBaseUrl
    +string timezoneName
    +string displayName
    +datetime linkedAt
  }
  class PunchRequest {
    +uuid id
    +Action action
    +datetime targetAt
    +Mode mode
    +string note
    +Source source
    +Status status
    +string clientRequestId
  }
  class PunchJob {
    +uuid id
    +datetime runAt
    +int jitterSeconds
    +JobStatus status
    +int attempts
  }
  class AttendanceSnapshot {
    +int ohrRecordId
    +State state
    +datetime punchInAt
    +datetime punchOutAt
    +string noteIn
    +string noteOut
  }
  class AuditEvent {
    +bigint id
    +string event
    +json detail
  }

  EmployeeLink "1" --> "*" PunchRequest
  PunchRequest "1" --> "0..1" PunchJob
  PunchRequest "1" --> "0..1" AttendanceSnapshot
  EmployeeLink "1" --> "*" AuditEvent
```

### Enum

```ts
type Action = 'IN' | 'OUT';

type Mode =
  | 'NOW'         // timbratura immediata
  | 'BACKDATED'   // targetAt nel passato, entro i limiti
  | 'SCHEDULED'   // targetAt nel futuro, eseguita da job
  | 'LATE';       // targetAt passato oltre la grazia: timbra ora + nota

type RequestStatus =
  | 'RECEIVED'
  | 'VALIDATED'
  | 'SCHEDULED'
  | 'EXECUTING'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'CANCELED';

type JobStatus = 'PENDING' | 'RUNNING' | 'DONE' | 'FAILED' | 'CANCELED';

type State = 'PUNCHED_IN' | 'PUNCHED_OUT';
```

---

## 4. Stack consigliato

| Livello | Scelta | Motivo |
|---|---|---|
| Backend | **Node.js 22 + TypeScript + Fastify** | Ecosistema, tipizzazione, semplicità Lambda |
| Validazione | **Zod** | Schema condiviso con OpenAPI e test |
| DB | **PostgreSQL 16** | Transazioni, `SKIP LOCKED`, JSONB per audit |
| Scheduler | **Worker dedicato** con polling DB | Sopravvive a restart; nessun timer in memoria |
| Cache/lock | Redis (opzionale) | Solo se serve coordinamento multi-istanza extra |
| App | **React + Vite + PWA** (o React Native/Expo) | Un solo codice per web e mobile; deep link per OAuth |
| Alexa | **AWS Lambda (Node 20) + ASK SDK v2** | Standard, scalabile, nessun server da gestire |
| Segreti | **AWS Secrets Manager + KMS** | Rotazione, cifratura envelope |
| Osservabilità | OpenTelemetry + log strutturati (pino) + metriche | Debug e SLA |
| Deploy | Container (ECS/Fargate, Fly.io, Railway) o server singolo | Il vincolo è l'IP verso OrangeHRM |

> **Alternativa**: NestJS se il team preferisce struttura a moduli; Go se serve un binario unico. L'architettura non cambia.

---

## 5. Integrazione con OrangeHRM: adapter

L'adapter isola le differenze tra le due generazioni di API. Interfaccia minima:

```ts
interface OrangeHrmAdapter {
  getMe(): Promise<{ empNumber: number; employeeId: string; displayName: string }>;
  getConfig(): Promise<{
    canUserChangeCurrentTime: boolean;
    canUserModifyAttendance: boolean;
    canSupervisorModifyAttendance: boolean;
  }>;
  getLatest(empNumber: number): Promise<AttendanceSnapshot | null>;
  listRecords(empNumber: number, from: string, to: string): Promise<AttendanceSnapshot[]>;
  checkOverlap(action: Action, input: LocalDateTimeInput): Promise<boolean>;
  punchIn(empNumber: number, input: LocalDateTimeInput): Promise<AttendanceSnapshot>;
  punchOut(empNumber: number, input: LocalDateTimeInput): Promise<AttendanceSnapshot>;
  updateRecord(empNumber: number, recordId: number, patch: RecordPatch): Promise<AttendanceSnapshot>;
}
```

Due implementazioni:

| Implementazione | Quando | Auth |
|---|---|---|
| `OrangeHrmV2Adapter` | Starter ≥ 5.5, demo/sandbox | OAuth2 Authorization Code + PKCE, token per utente |
| `OrangeHrmV1Adapter` | Enterprise 6.5+/7.x con API `/api/...` | OAuth2 `client_credentials` (client unico di servizio) |

La scelta avviene per configurazione (`OHRM_API_FLAVOR=v2|v1`), non a runtime per singola chiamata.

### 5.1 Token lifecycle (v2)

```mermaid
stateDiagram-v2
  [*] --> Linked: authorization code + PKCE
  Linked --> AccessValid: access_token (30 min)
  AccessValid --> Refreshing: scadenza / 401
  Refreshing --> AccessValid: refresh_token (ruotato)
  Refreshing --> LinkExpired: invalid_grant
  LinkExpired --> [*]: richiedi nuovo linking
```

Regole:

- un solo refresh in volo per utente (lock DB `SELECT ... FOR UPDATE`);
- il refresh token **ruota**: salvare sempre il nuovo, prima di usarlo;
- su `invalid_grant` → revocare il link e chiedere all'utente di ricollegarsi;
- mai refresh "best effort" concorrenti: invaliderebbero il token.

---

## 6. Deployment

### Ambienti

| Ambiente | OrangeHRM | Scopo |
|---|---|---|
| `dev` | sandbox / container locale | sviluppo, mock |
| `staging` | istanza di test aziendale | contract test, UAT |
| `prod` | istanza reale | esercizio |

### Topologia minima (MVP)

- 1 container API (2 répliche)
- 1 container worker (1 réplica, `SKIP LOCKED` per sicurezza)
- PostgreSQL gestito
- Lambda Alexa (separata)
- KMS/Secrets Manager

### Rete

- Se OrangeHRM è on-premise: il backend deve uscire da un IP whitelisted (se `ipBasedRestrictionEnabled`).
- Se OrangeHRM è cloud: valutare latenza regionale.
- Timeout verso OrangeHRM: **connect 3 s, total 10 s**; retry con backoff solo su errori transitori.

---

## 7. Configurazione

| Variabile | Default | Descrizione |
|---|---|---|
| `OHRM_BASE_URL` | — | Es. `https://hr.example.com/web/index.php` |
| `OHRM_API_FLAVOR` | `v2` | `v2` o `v1` |
| `OHRM_CLIENT_ID` | — | OAuth client registrato in OrangeHRM |
| `OHRM_REDIRECT_URI` | — | Deve combaciare esattamente |
| `OHRM_SERVICE_CLIENT_ID/SECRET` | — | Solo per v1 `client_credentials` |
| `TOKEN_ENC_KEY` | — | Chiave AES-256-GCM (KMS/Secrets Manager) |
| `DATABASE_URL` | — | PostgreSQL |
| `APP_BASE_URL` | — | Base URL pubblica Timbra API |
| `APP_DEEP_LINK` | `timbra://link` | Ritorno all'app dopo il linking |
| `DEFAULT_TIMEZONE` | `Europe/Rome` | Fallback se il profilo non ha fuso |
| `JITTER_SECONDS` | `20` | Ampiezza jitter (±) |
| `SCHEDULE_MIN_LEAD_SECONDS` | `90` | Sotto questa soglia si timbra subito |
| `LATE_GRACE_SECONDS` | `60` | Tolleranza per "alle HH:MM" |
| `MAX_BACKDATE_MINUTES` | `1440` | Limite massimo arretrato (policy app) |
| `JOB_POLL_INTERVAL_MS` | `1000` | Polling worker |
| `JOB_MAX_ATTEMPTS` | `3` | Retry massimi |
| `ALEXA_SKILL_ID` | — | Verifica `applicationId` |
| `ALEXA_CLIENT_ID/SECRET` | — | Account linking |

---

## 8. Gestione errori (strategia)

| Classe | Esempio | Comportamento |
|---|---|---|
| **Errore utente** | overlap, uscita senza entrata, nota troppo lunga | 4xx, messaggio azionabile, nessun retry |
| **Errore di configurazione** | backdating disabilitato, IP bloccato | 422/403 con spiegazione e rimedio |
| **Errore transitorio** | 5xx, timeout, 429 | retry con backoff (job) |
| **Errore di credenziali** | 401, `invalid_grant` | refresh; se fallisce → richiedi linking |
| **Errore di programmazione** | bug, payload inatteso | 500, allarme, nessun retry automatico |

Formato uniforme:

```json
{
  "error": {
    "code": "OHRM_OVERLAP",
    "message": "L'orario scelto si sovrappone a un'altra timbratura.",
    "details": { "conflictingRecordId": 123 },
    "requestId": "req_01J..."
  }
}
```

Tabella completa dei codici in [05-api-backend.md](05-api-backend.md#9-codici-di-errore).

---

## 9. Multitenancy (opzionale, non MVP)

Se in futuro più aziende/istanze usano Timbra:

- `tenant_id` su tutte le tabelle;
- `OHRM_BASE_URL` e credenziali per tenant in tabella `tenant_config` cifrata;
- Alexa: `vendorId` + skill per tenant, oppure una skill con account linking verso il tenant corretto;
- attenzione alle **policy di retention** e alla residenza dei dati.

---

## 10. Scelte architetturali (ADR sintetici)

| ID | Decisione | Motivazione | Conseguenza |
|---|---|---|---|
| ADR-01 | Backend proprietario tra client e OrangeHRM | Serve scheduling, note, idempotenza, voce unica | Un componente in più da gestire |
| ADR-02 | OAuth per-utente (v2) invece di service account | Permessi corretti, audit corretto | Linking una tantum per dipendente |
| ADR-03 | Scheduler su PostgreSQL, non `setTimeout` | Sopravvive a restart/deploy | Latenza ~1 s |
| ADR-04 | Jitter sull'esecuzione, non sull'orario registrato | L'orario voluto resta esatto | Possibile backdating di pochi secondi |
| ADR-05 | Idempotenza con `clientRequestId` | Evita doppioni su retry | Il client deve generarlo |
| ADR-06 | Note automatiche con template | Uniformità e audit | Va rispettato il limite 250 |
| ADR-07 | Alexa Lambda separata | Isolamento e scaling | Duplicazione lieve di config |
