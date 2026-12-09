# 05 — Contratto API Timbra

> Specifica di riferimento: [openapi/timbra-api.yaml](../openapi/timbra-api.yaml).
> Questo documento spiega **come si usa** l'API e **perché** è fatta così; la specifica OpenAPI è la fonte per la generazione di client e mock.

---

## 1. Convenzioni

| Aspetto | Regola |
|---|---|
| Base path | `/v1` |
| Formato | JSON UTF-8 |
| Nomi campi | `camelCase` |
| Istanti | ISO 8601 UTC con `Z` (es. `2026-11-03T08:12:00Z`) |
| Ore locali | `HH:MM` a 24 h |
| Date | `YYYY-MM-DD` |
| ID | UUID v7 con prefisso leggibile (`pun_`, `job_`, `req_`) |
| Autenticazione app | `Authorization: Bearer <access token Timbra>` |
| Autenticazione Alexa | Bearer emesso dall'**account linking** (stesso formato) |
| Idempotenza | header `Idempotency-Key` **obbligatorio** su `POST /v1/punches` |
| Tracciamento | ogni risposta ha header `X-Request-Id` |
| Paginazione | `limit` (default 20, max 100), `cursor` opaco |
| Versionamento | path-based; deprecazione annunciata con header `Sunset` |

### 1.1 Token Timbra vs token OrangeHRM

Sono due cose distinte:

- **token Timbra**: emesso da Timbra (JWT firmato, durata 15 min, refresh 30 giorni). Lo usano app e Alexa.
- **token OrangeHRM**: conservato cifrato nel backend, mai esposto ai client.

Il refresh token Timbra viaggia nel body per app mobili e Alexa, in cookie `HttpOnly; Secure; SameSite=Lax` per la PWA (path `/v1/auth/token`). Vedi [08-sicurezza-privacy.md](08-sicurezza-privacy.md#2-autenticazione-e-autorizzazione).

---

## 2. Endpoint

| Metodo | Path | Scopo | Auth |
|---|---|---|---|
| `GET` | `/v1/health` | liveness/readiness | pubblica |
| `GET` | `/v1/me` | profilo, stato link, configurazione | utente |
| `POST` | `/v1/auth/link/start` | avvia linking OrangeHRM | utente |
| `GET` | `/v1/auth/link/callback` | callback OAuth | pubblica (state) |
| `POST` | `/v1/auth/link/unlink` | revoca link | utente |
| `POST` | `/v1/auth/token` | refresh token Timbra | refresh |
| `POST` | `/v1/auth/logout` | revoca refresh | utente |
| `GET` | `/v1/status` | stato presenza corrente | utente |
| `POST` | `/v1/punches` | crea timbratura (immediata/arretrata/programmata) | utente |
| `GET` | `/v1/punches` | storico richieste | utente |
| `GET` | `/v1/punches/{id}` | dettaglio richiesta | utente |
| `POST` | `/v1/punches/{id}/cancel` | annulla una programmata | utente |
| `GET` | `/v1/records` | timbrature OrangeHRM normalizzate | utente |
| `GET` | `/v1/records/latest` | ultimo record | utente |
| `POST` | `/v1/records/{id}/fix-open` | chiude un record rimasto aperto | utente |
| `GET` | `/v1/audit` | eventi audit dell'utente | utente |

> Console HR (fuori MVP): `/v1/admin/*` con ruolo `HR_ADMIN`.

---

## 3. `GET /v1/me`

Restituisce il profilo e — soprattutto — **cosa è abilitato** per quell'utente, così l'app non mostra comandi destinati a fallire.

```json
{
  "data": {
    "employee": {
      "empNumber": 30,
      "employeeId": "EMP-030",
      "displayName": "Mario Rossi",
      "timezoneName": "Europe/Rome"
    },
    "link": {
      "status": "ACTIVE",
      "linkedAt": "2026-10-01T07:30:00Z",
      "expiresAt": null,
      "lastRefreshAt": "2026-11-03T08:00:00Z"
    },
    "capabilities": {
      "canPunchNow": true,
      "canBackdate": true,
      "canBackdateMinutes": 1440,
      "canSchedule": true,
      "canModifyOwnRecords": false,
      "maxNoteLength": 240
    },
    "policy": {
      "jitterSeconds": 20,
      "scheduleMinLeadSeconds": 90,
      "lateGraceSeconds": 60
    }
  },
  "meta": { "requestId": "req_01JB..." }
}
```

`link.status`: `ACTIVE | EXPIRED | REVOKED | MISSING`.

---

## 4. `POST /v1/punches` — il cuore dell'API

Un solo endpoint per tutte le modalità: il backend decide `mode` e se eseguire o schedulare.

### 4.1 Request

```json
{
  "action": "IN",
  "when": { "type": "NOW" },
  "note": "In sede",
  "source": "APP",
  "clientRequestId": "0193f2c4-8f3a-7c31-9b1e-2a4d5c6b7e80"
}
```

| Campo | Tipo | Obbl. | Note |
|---|---|---|---|
| `action` | `IN` \| `OUT` | sì | entrata / uscita |
| `when` | oggetto | sì | vedi sotto |
| `note` | string ≤ 240 | no | nota utente; l'auto-nota è aggiunta dal backend |
| `source` | `APP` \| `ALEXA` \| `AUTO` | no | default `APP`; usato per audit e risposta vocale |
| `clientRequestId` | UUID | sì | idempotenza (equivale a `Idempotency-Key`) |
| `confirm` | boolean | no | per modalità che richiedono conferma esplicita |

#### `when`

```json
{ "type": "NOW" }
{ "type": "RELATIVE", "minutes": -10 }
{ "type": "AT", "time": "15:00" }
{ "type": "AT", "date": "2026-11-04", "time": "09:00" }
```

| Tipo | Semantica |
|---|---|
| `NOW` | adesso, secondo l'orologio del server |
| `RELATIVE` | `minutes` negativi = passato, positivi = futuro |
| `AT` | ora locale del dipendente; se `date` assente = **oggi**. Se l'ora è già passata oltre la tolleranza si applica la modalità `LATE` (timbra ora, nota `ore HH:MM`). Per un orario di domani va inviata una `date` esplicita. |

> "Domani" non viene **mai** dedotto dal backend: un'ora già passata è `LATE`, come da requisito. Se il client vuole proporre domani, lo chiede prima all'utente e poi invia `date`.

### 4.2 Risposte

**Immediata (200)**

```json
{
  "data": {
    "id": "pun_01JB8Z...",
    "status": "SUCCEEDED",
    "mode": "NOW",
    "action": "IN",
    "targetAt": "2026-11-03T08:12:00Z",
    "executedAt": "2026-11-03T08:12:03Z",
    "jitterSeconds": null,
    "note": "In sede",
    "record": {
      "id": 124,
      "state": "PUNCHED_IN",
      "punchInAt": "2026-11-03T08:12:00Z",
      "punchOutAt": null,
      "punchInNote": "In sede",
      "punchOutNote": null
    },
    "warnings": []
  },
  "meta": { "requestId": "req_01JB..." }
}
```

**Programmata (202)**

```json
{
  "data": {
    "id": "pun_01JB8Z...",
    "status": "SCHEDULED",
    "mode": "SCHEDULED",
    "action": "OUT",
    "targetAt": "2026-11-03T14:00:00Z",
    "scheduledFor": "2026-11-03T14:00:11Z",
    "jitterSeconds": 11,
    "note": "Timbratura programmata per le 15:00",
    "cancelableUntil": "2026-11-03T13:59:41Z",
    "jobId": "job_01JB8Z..."
  },
  "meta": { "requestId": "req_01JB..." }
}
```

**Arretrata (200, `mode=BACKDATED`)**

```json
{
  "data": {
    "id": "pun_01JB9A...",
    "status": "SUCCEEDED",
    "mode": "BACKDATED",
    "action": "IN",
    "targetAt": "2026-11-03T07:50:00Z",
    "executedAt": "2026-11-03T08:00:04Z",
    "note": "Traffico | Timbratura arretrata: 08:50 (09:00 − 10 min)",
    "record": { "id": 125, "state": "PUNCHED_IN", "punchInAt": "2026-11-03T07:50:00Z" }
  },
  "meta": { "requestId": "req_01JB..." }
}
```

**Tardiva (200, `mode=LATE`)**

```json
{
  "data": {
    "id": "pun_01JB9B...",
    "status": "SUCCEEDED",
    "mode": "LATE",
    "action": "OUT",
    "requestedFor": "2026-11-03T14:00:00Z",
    "targetAt": "2026-11-03T14:10:00Z",
    "executedAt": "2026-11-03T14:10:02Z",
    "note": "ore 15:00",
    "record": { "id": 126, "state": "PUNCHED_OUT", "punchOutAt": "2026-11-03T14:10:00Z" }
  },
  "meta": { "requestId": "req_01JB..." }
}
```

### 4.3 Idempotenza

- Chiave: `clientRequestId` (obbligatorio, UUID v7).
- Stessa chiave + stesso body → **stessa risposta** (status originale, header `Idempotent-Replay: true`).
- Stessa chiave + body diverso → `409 IDEMPOTENCY_CONFLICT`.
- La chiave è unica per utente; scade dopo 24 h (poi è riutilizzabile, ma il client non deve farlo).

### 4.4 Header `Idempotency-Key`

Accettato in alternativa a `clientRequestId`; se presenti entrambi devono coincidere, altrimenti `400 IDEMPOTENCY_KEY_MISMATCH`.

---

## 5. `GET /v1/status`

Stato unico per app e Alexa: evita che l'utente debba sapere "sono dentro o fuori?".

```json
{
  "data": {
    "state": "PUNCHED_IN",
    "since": "2026-11-03T08:12:00Z",
    "openRecord": {
      "id": 124,
      "punchInAt": "2026-11-03T08:12:00Z",
      "note": "In sede",
      "isPreviousDay": false
    },
    "lastRecord": {
      "id": 124,
      "state": "PUNCHED_IN",
      "punchInAt": "2026-11-03T08:12:00Z",
      "punchOutAt": null
    },
    "scheduled": [
      {
        "id": "pun_01JB8Z...",
        "action": "OUT",
        "scheduledFor": "2026-11-03T14:00:11Z",
        "cancelableUntil": "2026-11-03T13:59:41Z"
      }
    ],
    "suggestion": {
      "action": "OUT",
      "reason": "Hai una timbratura aperta dalle 09:12."
    },
    "serverTime": "2026-11-03T09:30:00Z",
    "clockSkewSeconds": 2
  },
  "meta": { "requestId": "req_01JB..." }
}
```

| `state` | Significato |
|---|---|
| `PUNCHED_IN` | c'è un record aperto |
| `PUNCHED_OUT` | ultimo record chiuso |
| `NO_RECORDS` | nessuna timbratura |
| `UNKNOWN` | OrangeHRM non raggiungibile (dati in cache) |

> `suggestion` è ciò che Alexa usa per rispondere a "devo timbrare?" senza chiedere all'utente.

---

## 6. `GET /v1/records`

```http
GET /v1/records?from=2026-11-01&to=2026-11-30&limit=50
```

```json
{
  "data": [
    {
      "id": 124,
      "date": "2026-11-03",
      "state": "PUNCHED_OUT",
      "punchInAt": "2026-11-03T08:12:00Z",
      "punchOutAt": "2026-11-03T17:05:00Z",
      "durationMinutes": 533,
      "punchInNote": "In sede",
      "punchOutNote": "Timbratura programmata per le 18:00",
      "source": "APP",
      "flags": []
    }
  ],
  "meta": {
    "requestId": "req_01JB...",
    "total": 18,
    "nextCursor": "eyJpZCI6MTI0fQ"
  }
}
```

`flags` segnala anomalie: `OPEN_PREVIOUS_DAY`, `NO_PUNCH_OUT`, `ROUNDED_BY_POLICY`, `OUTSIDE_SHIFT`.

---

## 7. `POST /v1/records/{id}/fix-open`

Chiude un record rimasto aperto, con nota obbligatoria (è una correzione, va motivata).

```json
{
  "punchOutAt": "2026-11-02T17:30:00Z",
  "note": "Dimenticata timbratura di uscita",
  "clientRequestId": "0193f2c4-0000-7c31-9b1e-000000000001"
}
```

Risposta `200` con il record aggiornato. Se `canModifyOwnRecords = false` → `403 RECORD_FIX_NOT_ALLOWED`.

> In v2 la correzione dell'uscita passa da `PUT /api/v2/attendance/records/{id}` (solo `punchOutNote`): la nota di entrata **non** è correggibile e va gestita con un messaggio all'utente.

---

## 8. `POST /v1/punches/{id}/cancel`

```json
{ "reason": "Ho timbrato prima dal badge" }
```

| Esito | Quando |
|---|---|
| `200` con `status: CANCELED` | job non ancora in esecuzione e `now < cancelableUntil` |
| `409 TOO_LATE_TO_CANCEL` | mancano < 30 s a `runAt` |
| `409 ALREADY_EXECUTED` | job `RUNNING` o `DONE` |

`cancelableUntil = runAt − 30 s`: margine per evitare la corsa critica con il worker.

---

## 9. Codici di errore

Formato unico:

```json
{
  "error": {
    "code": "OHRM_OVERLAP_IN",
    "message": "L'orario scelto si sovrappone a un'altra timbratura.",
    "hint": "Scegli un orario diverso o correggi la timbratura esistente.",
    "details": { "conflictingRecordId": 122, "conflictingTime": "09:05" },
    "retryable": false,
    "requestId": "req_01JB..."
  }
}
```

### 9.1 Catalogo

| HTTP | `code` | Significato | Retry | Azione suggerita |
|---|---|---|---|---|
| 400 | `BAD_REQUEST` | body malformato | no | correggere |
| 400 | `IDEMPOTENCY_KEY_MISMATCH` | chiavi diverse | no | usarne una |
| 401 | `UNAUTHENTICATED` | token Timbra mancante/scaduto | sì (refresh) | refresh token |
| 401 | `LINK_EXPIRED` | refresh OrangeHRM invalido | no | rifare linking |
| 403 | `RECORD_FIX_NOT_ALLOWED` | permesso OrangeHRM assente | no | chiedere all'HR |
| 403 | `IP_NOT_ALLOWED` | IP non in whitelist | no | contattare IT |
| 404 | `PUNCH_NOT_FOUND` | id inesistente | no | — |
| 409 | `ALREADY_PUNCHED_IN` | entrata con record aperto | no | usare `OUT` |
| 409 | `NO_OPEN_PUNCH` | uscita senza entrata | no | timbrare entrata |
| 409 | `ALREADY_PUNCHED_OUT` | uscita già registrata | no | — |
| 409 | `OPEN_RECORD_PREVIOUS_DAY` | record aperto di un altro giorno | no | chiudere prima (fix-open) |
| 409 | `IDEMPOTENCY_CONFLICT` | stessa chiave, body diverso | no | nuova chiave |
| 409 | `SCHEDULE_CONFLICT` | job sovrapposto nello stesso minuto | no | annullare o attendere |
| 409 | `ALREADY_EXECUTED` | annullamento impossibile | no | correggere dopo |
| 409 | `TOO_LATE_TO_CANCEL` | < 30 s all'esecuzione | no | correggere dopo |
| 422 | `BACKDATING_NOT_ALLOWED` | `canUserChangeCurrentTime=false` | no | chiedere al supervisore |
| 422 | `BACKDATE_TOO_FAR` | oltre `MAX_BACKDATE_MINUTES` | no | ridurre lo scostamento |
| 422 | `SCHEDULE_TOO_FAR` | oltre `MAX_SCHEDULE_DAYS` | no | avvicinare l'orario |
| 422 | `NOTE_TOO_LONG` | nota > 240 | no | accorciare |
| 422 | `OHRM_VALIDATION` | payload rifiutato | no | verificare i dati |
| 422 | `OHRM_OVERLAP_IN` | overlap entrata | no | cambiare orario |
| 422 | `OHRM_OVERLAP_OUT` | overlap uscita | no | cambiare orario |
| 422 | `OHRM_DUPLICATE` | doppione | no | — |
| 422 | `OHRM_INVALID_TIME` | orario non accettato | no | — |
| 423 | `SHIFT_LOCKED` | periodo congelato/turno chiuso | no | chiedere all'HR |
| 429 | `TOO_MANY_REQUESTS` | anti-abuse | sì (attesa) | rispettare `Retry-After` |
| 503 | `OHRM_UNAVAILABLE` | OrangeHRM giù/timeout | sì (job) | — |
| 503 | `CLOCK_SKEW` | skew > 300 s | sì | allertare |
| 500 | `INTERNAL` | bug | no | supporto |

### 9.2 Regola d'oro

Un errore deve sempre dire **cosa fare**. Se non c'è un rimedio per l'utente, è un bug di prodotto, non un errore legittimo.

---

## 10. Risposte per Alexa

Alexa non legge errori tecnici. Il backend espone `speech` calcolato, così la Lambda non deve reimplementare le regole:

```json
{
  "data": { "status": "SCHEDULED", "...": "..." },
  "alexa": {
    "speech": "Ho programmato l'uscita per le quindici. Confermi?",
    "reprompt": "Vuoi che timbri l'uscita alle quindici?",
    "card": {
      "title": "Uscita programmata",
      "content": "Uscita programmata per le 15:00 (esecuzione 15:00:11)."
    },
    "shouldEndSession": false,
    "confirmIntent": "AMAZON.YesIntent",
    "directives": []
  }
}
```

| `data.status` | `alexa.speech` (esempio) |
|---|---|
| `SUCCEEDED`, `mode=NOW` | "Entrata timbrata alle nove e dodici." |
| `SUCCEEDED`, `mode=BACKDATED` | "Ho timbrato l'entrata alle otto e cinquanta, con nota." |
| `SUCCEEDED`, `mode=LATE` | "Erano già le quindici e dieci: ho timbrato adesso, annotando le quindici." |
| `SCHEDULED` | "Ho programmato l'uscita per le quindici. Confermi?" |
| `CANCELED` | "Ho annullato la timbratura programmata." |

> Le stringhe sono italiane, in forma **orale** (numeri a parole dove serve), non formattate per schermo.

---

## 11. Rate limiting e concorrenza

| Ambito | Limite | Finestra |
|---|---|---|
| `POST /v1/punches` per utente | 5 | 60 s |
| `GET /v1/status` per utente | 30 | 60 s |
| Richieste totali per IP | 300 | 60 s |
| Job concorrenti per utente | 1 | — |

Risposta `429` con `Retry-After` e `RateLimit-*` header (`RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset`).

La regola **1 job concorrente per utente** evita la corsa "entrata e uscita nello stesso minuto" e i doppi tap su dispositivi diversi.

---

## 12. Esempi completi

### 12.1 Entrata adesso da app

```bash
curl -s -X POST "$TIMBRA/v1/punches" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: 0193f2c4-8f3a-7c31-9b1e-2a4d5c6b7e80" \
  -d '{
    "action": "IN",
    "when": { "type": "NOW" },
    "note": "In sede",
    "source": "APP",
    "clientRequestId": "0193f2c4-8f3a-7c31-9b1e-2a4d5c6b7e80"
  }'
```

### 12.2 "10 minuti fa"

```bash
curl -s -X POST "$TIMBRA/v1/punches" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "action": "IN",
    "when": { "type": "RELATIVE", "minutes": -10 },
    "note": "Traffico",
    "clientRequestId": "0193f2c4-8f3a-7c31-9b1e-2a4d5c6b7e81"
  }'
```

### 12.3 "Alle 15:00"

```bash
curl -s -X POST "$TIMBRA/v1/punches" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "action": "OUT",
    "when": { "type": "AT", "time": "15:00" },
    "clientRequestId": "0193f2c4-8f3a-7c31-9b1e-2a4d5c6b7e82"
  }'
```

### 12.4 Stato (per Alexa)

```bash
curl -s "$TIMBRA/v1/status" -H "Authorization: Bearer $TOKEN"
```

---

## 13. Compatibilità e versionamento

- Campi nuovi **solo additivi**; i client devono ignorare ciò che non conoscono.
- Rimozione di un campo: preavviso 90 giorni, header `Sunset` e guida di migrazione.
- `mode` e `status` sono enum: valori nuovi possibili → il client deve avere un default sicuro (`UNKNOWN`), mai crashare.
- La specifica OpenAPI è versionata in `openapi/timbra-api.yaml`; il contratto è verificato in CI con `spectral` + test di risposta.
