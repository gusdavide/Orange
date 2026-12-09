# 03 — Integrazione OrangeHRM

> Fonti: <https://api.orangehrm.com/> (API legacy v1), <https://api-starter-orangehrm.readme.io/> (Starter REST API v2), codice sorgente `orangehrm/orangehrm` (`orangehrmAttendancePlugin/Api`).
> Le informazioni sul comportamento (non solo sulla forma) sono state verificate nel codice: vedi note puntuali.

---

## 1. Quale API usare

OrangeHRM ha **due generazioni** di API REST, non intercambiabili.

| | **REST API v2** (Starter) | **REST API v1** (legacy / enterprise) |
|---|---|---|
| Disponibile da | Starter **5.5+** | 4.x → 7.x |
| Base URL | `https://{host}/web/index.php` | `https://{host}` (tipicamente `/web/index.php`) |
| Endpoint | `/api/v2/...` | `/api/...` (es. `/api/attendanceRecords`) |
| Autenticazione | OAuth 2.0 **Authorization Code + PKCE** | OAuth 2.0 **client_credentials** |
| Token endpoint | `/oauth2/token` | `/oauth/issueToken` |
| Scadenza access token | 30 min (1800 s) | 60 min (3600 s) |
| Refresh token | Sì, **ruotato** | No |
| Token legato all'utente | Sì (consenso) | No (client di servizio) |
| Nota max | **250** | 255 |
| Documentazione | readme.io (OpenAPI 3.1) | api.orangehrm.com (apiDoc) |

**Regola decisionale**

```text
Se l'istanza è Starter >= 5.5  → v2 (raccomandata)
Se l'istanza è enterprise 6.5+/7.x con /api/... → v1
In dubbio: prova GET /web/index.php/api/v2/pim/myself
  - 200 → v2
  - 404 → verifica GET /web/index.php/api/attendanceRecords (v1)
```

> ⚠️ La pagina linkata dall'utente (`help.orangehrm.com → api.orangehrm.com`) documenta la **v1**. La documentazione attuale per lo Starter è su `api-starter-orangehrm.readme.io`. Il backend deve supportare **entrambe** tramite adapter.

---

## 2. Concetti chiave

| Concetto | Note |
|---|---|
| **`empNumber`** | ID numerico interno. **Non** è `employeeId` (es. `EMP-001`). Si ottiene da `/api/v2/pim/myself` (v2) o dal profilo utente. |
| **`date` / `time`** | Sono **locali all'utente**, non UTC. `date` = `YYYY-MM-DD`, `time` = `HH:MM`. |
| **`timezoneOffset`** | Float, ore rispetto a UTC, **all'istante della timbratura** (es. `2` d'estate a Roma, `1` d'inverno). |
| **`timezoneName`** | Nome IANA (es. `Europe/Rome`), **obbligatorio in v2**. |
| **Stato** | `PUNCHED_IN` (record aperto) / `PUNCHED_OUT` (chiuso). |
| **Semantica POST/PUT (v2)** | `POST` = **entrata**; `PUT` sullo stesso endpoint = **uscita** sull'ultimo record aperto. Non esiste un toggle. |
| **Nota** | Testo libero, max 250 caratteri (v2). Le note automatiche vanno concatenate/truncate. |
| **Fuso orario** | Non si invia un `Date` ISO: si inviano data, ora, offset e nome del fuso separatamente. |

---

## 3. Autenticazione v2 (OAuth 2.0 + PKCE)

### 3.1 Registrare il client

In OrangeHRM: **Admin → Configuration → Register OAuth Client**

| Campo | Valore |
|---|---|
| Name | `Timbra` |
| Redirect URI | `https://api.example.com/v1/auth/link/callback` |

Il redirect deve combaciare **esattamente** (schema, host, path, trailing slash). OrangeHRM restituisce il **Client ID**; non c'è un client secret per il flusso PKCE pubblico.

> Il flusso v2 documentato supporta **solo Authorization Code**. Non è documentato `client_credentials` né `password`: per questo il linking per-utente è obbligatorio.

### 3.2 Authorization request

```http
GET https://{host}/web/index.php/oauth2/authorize
  ?response_type=code
  &client_id={client_id}
  &redirect_uri=https%3A%2F%2Fapi.example.com%2Fv1%2Fauth%2Flink%2Fcallback
  &state={state_casuale}
  &code_challenge_method=S256
  &code_challenge={BASE64URL(SHA256(verifier))}
```

- `state`: casuale, monouso, salvato server-side (10 min).
- `code_verifier`: casuale 43–128 caratteri, salvato server-side insieme allo `state`.
- L'utente vede la schermata di consenso e clicca **Allow Access**.

### 3.3 Callback e scambio codice

```http
GET /v1/auth/link/callback?code={code}&state={state}
```

Il backend:

1. verifica `state` (monouso, non scaduto);
2. chiama il token endpoint:

```http
POST https://{host}/web/index.php/oauth2/token
Content-Type: application/x-www-form-urlencoded

grant_type=authorization_code
&code={code}
&client_id={client_id}
&redirect_uri={redirect_uri}
&code_verifier={verifier}
```

```json
{
  "token_type": "Bearer",
  "expires_in": 1800,
  "access_token": "…",
  "refresh_token": "…"
}
```

3. con l'access token chiama `GET /api/v2/pim/myself` per ottenere `empNumber`;
4. chiama `GET /api/v2/attendance/configs` per conoscere i limiti;
5. salva **refresh token cifrato** e `empNumber` in `employee_link`;
6. redirige l'app al deep link con un ticket monouso (non con il token OrangeHRM).

### 3.4 Refresh

```http
POST https://{host}/web/index.php/oauth2/token
Content-Type: application/x-www-form-urlencoded

grant_type=refresh_token
&refresh_token={refresh_token}
&client_id={client_id}
```

Risposta: nuovo `access_token` **e nuovo `refresh_token`**. Il vecchio refresh token viene revocato.

Regole implementative:

- serializzare i refresh per utente (lock);
- salvare il nuovo refresh token **prima** di usare il nuovo access token;
- su `invalid_grant` → link scaduto, chiedere nuovo consenso;
- margine di refresh: 60 s prima della scadenza.

### 3.5 Errori di autenticazione

| HTTP / errore | Causa | Azione |
|---|---|---|
| `400 invalid_request` | parametri mancanti | bug client |
| `400 invalid_grant` | code/refresh scaduto o riusato | nuovo linking |
| `401` | token scaduto/revocato | refresh, poi 401 all'app |
| `403` | permesso mancante | mostrare messaggio, non ritentare |

---

## 4. Autenticazione v1 (client_credentials)

Solo se l'istanza non supporta v2.

```http
POST https://{host}/web/index.php/oauth/issueToken
Content-Type: application/x-www-form-urlencoded

grant_type=client_credentials
&client_id={client_id}
&client_secret={client_secret}
```

```json
{
  "access_token": "…",
  "expires_in": 3600,
  "token_type": "Bearer",
  "scope": "public"
}
```

- Il token rappresenta il **client**, non l'utente: l'audit OrangeHRM non distinguerà i dipendenti.
- Va conservato in memoria/Redis, mai nel DB in chiaro.
- Le chiamate usano `Authorization: Bearer {token}` e `empNumber` nel payload.
- In v1 l'endpoint di timbratura è `/api/attendanceRecords` (base tipicamente `https://{host}/web/index.php`).

---

## 5. Configurazione presenza

### v2 — `GET /api/v2/attendance/configs`

```json
{
  "data": {
    "canUserChangeCurrentTime": true,
    "canUserModifyAttendance": false,
    "canSupervisorModifyAttendance": true
  },
  "meta": {}
}
```

| Campo | Impatto su Timbra |
|---|---|
| `canUserChangeCurrentTime` | **Se `false`, l'arretrato > 180 s è rifiutato** dal token del dipendente (verificato in `MyAttendanceRecordAPI::isCurrantDateTimeValid`). Disabilitare il preset "10 minuti fa". |
| `canUserModifyAttendance` | Se `false`, il dipendente non può correggere/eliminare proprie timbrature. |
| `canSupervisorModifyAttendance` | Utile per la console HR. |

### v1 — `GET /api/attendance/config`

Campi equivalenti: `employeeCanChangeCurrentPunchTime`, `employeeCanEditDeleteOwnRecords`, `supervisorHodCanAddEditDeleteEmployeeRecords`, `ipBasedRestrictionEnabled`, `payPoliciesEnabled`, `isSelfieMandatory`, `isGeoLocationMandatory`, `autoPunchOutMissingPunchOutRecordsAtShiftEnd/DayEnd`, `allowedIpRanges`.

### Altri flag rilevanti

- **`isSelfieMandatory` / `isGeoLocationMandatory`** (v1): se attivi, la timbratura da app potrebbe richiedere foto/posizione. In v2 la configurazione esposta è ridotta: verificare con l'HR.
- **Pay policy**: può arrotondare gli orari o bloccare modifiche fuori turno. Va verificata manualmente; Timbra non deve assumere che l'orario inviato sia quello visualizzato.
- **IP restriction**: se attiva, le chiamate devono provenire da IP in whitelist.

---

## 6. Endpoint v2

Base: `https://{host}/web/index.php`

| Metodo | Path | Scopo |
|---|---|---|
| `GET` | `/api/v2/pim/myself` | `empNumber`, nome, `employeeId` |
| `GET` | `/api/v2/attendance/configs` | configurazione presenza |
| `GET` | `/api/v2/attendance/current-datetime` | ora UTC del server OrangeHRM |
| `GET` | `/api/v2/attendance/records/latest?empNumber=…` | ultimo record (stato, entrata, uscita, note) |
| `GET` | `/api/v2/attendance/employees/{empNumber}/records?date=…` | lista record del giorno / range |
| `GET` | `/api/v2/attendance/punch-in/overlaps?empNumber&timezoneOffset&date&time` | pre-check entrata |
| `GET` | `/api/v2/attendance/punch-out/overlaps?empNumber&timezoneOffset&date&time` | pre-check uscita |
| `POST` | `/api/v2/attendance/employees/{empNumber}/records` | **entrata** |
| `PUT` | `/api/v2/attendance/employees/{empNumber}/records` | **uscita** (chiude l'ultimo record aperto) |
| `PUT` | `/api/v2/attendance/records/{id}` | correzione di un record |
| `DELETE` | `/api/v2/attendance/employees/{empNumber}/records` | eliminazione (body `{ "ids": [1,2] }`) |
| `GET` | `/api/v2/attendance/timezones?timezoneName=Europe/Rome` | elenco fusi e offset |

### 6.1 `GET /api/v2/pim/myself`

```json
{
  "data": {
    "empNumber": 30,
    "lastName": "Rossi",
    "firstName": "Mario",
    "middleName": "",
    "employeeId": "EMP-030",
    "terminationId": null
  },
  "meta": {}
}
```

### 6.2 `GET /api/v2/attendance/records/latest?empNumber=30`

```json
{
  "data": {
    "id": 123,
    "punchIn": {
      "utcDate": "2026-11-03",
      "utcTime": "08:12:00",
      "userDate": "2026-11-03",
      "userTime": "09:12:00",
      "offset": "1.0",
      "note": "In sede"
    },
    "punchOut": null,
    "state": { "id": "PUNCHED_IN", "name": "Punched In" },
    "employee": { "empNumber": 30, "employeeId": "EMP-030", "firstName": "Mario", "lastName": "Rossi", "middleName": "" }
  },
  "meta": {}
}
```

- `404` se non esiste alcun record.
- È la chiamata da fare **prima** di ogni timbratura per capire lo stato.

### 6.3 Entrata — `POST /api/v2/attendance/employees/{empNumber}/records`

```http
POST /api/v2/attendance/employees/30/records
Authorization: Bearer {access_token}
Content-Type: application/json

{
  "date": "2026-11-03",
  "time": "09:12",
  "timezoneOffset": "1.0",
  "timezoneName": "Europe/Rome",
  "note": "Timbratura arretrata: 09:02 (09:12 − 10 min)"
}
```

Comportamento verificato nel codice:

1. valida `date` (`Y-m-d`), `time` (`H:i`), offset e nome fuso;
2. verifica il workflow `ProxyPunchIn` (permesso);
3. controlla overlap sulle entrate;
4. crea un record con stato `PUNCHED_IN`.

Risposta `200`:

```json
{
  "data": {
    "id": 124,
    "punchIn": {
      "utcDate": "2026-11-03",
      "utcTime": "08:12:00",
      "userDate": "2026-11-03",
      "userTime": "09:12:00",
      "timezoneOffset": "1.0",
      "note": "Timbratura arretrata: 09:02 (09:12 − 10 min)"
    },
    "punchOut": null,
    "state": { "id": "PUNCHED_IN", "name": "Punched In" },
    "employee": { "empNumber": 30, "employeeId": "EMP-030", "firstName": "Mario", "lastName": "Rossi", "middleName": "" },
    "duration": 0
  },
  "meta": {}
}
```

Errori:

| HTTP | Messaggio | Significato |
|---|---|---|
| `400` | `Punch-In Overlap Found` | l'orario si sovrappone a un'altra entrata |
| `400` | `Duplicate Punch-in Record Found` | esiste già una timbratura per quel giorno/ora |
| `403` | `Forbidden` | permesso `ProxyPunchIn` assente |
| `422` | parametri non validi | data/ora/offset/fuso errati |

> Non esiste `forcePunchIn` in v2. Se esiste un record aperto di un giorno precedente, **va chiuso prima** (vedi §11).

### 6.4 Uscita — `PUT /api/v2/attendance/employees/{empNumber}/records`

Stesso body dell'entrata:

```json
{
  "date": "2026-11-03",
  "time": "18:05",
  "timezoneOffset": "1.0",
  "timezoneName": "Europe/Rome",
  "note": "Timbratura programmata per le 18:00"
}
```

Comportamento:

1. cerca **l'ultimo record `PUNCHED_IN`** del dipendente;
2. se non esiste → `400 Punch Out Already Exist`;
3. verifica overlap sulle uscite;
4. imposta `punchOut*` e stato `PUNCHED_OUT`.

> ⚠️ La chiusura avviene **sull'ultimo record aperto**, non necessariamente su quello di oggi. Da qui il controllo `OPEN_RECORD_PREVIOUS_DAY` lato Timbra.

### 6.5 Pre-check overlap

```http
GET /api/v2/attendance/punch-in/overlaps?empNumber=30&timezoneOffset=1.0&date=2026-11-03&time=09:12
```

```json
{ "data": { "valid": true }, "meta": {} }
```

`valid=false` → non chiamare `POST`/`PUT`: restituire subito un errore azionabile.

### 6.6 Correzione record — `PUT /api/v2/attendance/records/{id}`

```json
{
  "punchInDate": "2026-11-03",
  "punchInTime": "09:02",
  "punchInOffset": 1.0,
  "punchInTimezoneName": "Europe/Rome",
  "punchOutDate": "2026-11-03",
  "punchOutTime": "18:01",
  "punchOutOffset": 1.0,
  "punchOutTimezoneName": "Europe/Rome",
  "punchOutNote": "Uscita corretta"
}
```

Limite documentato: lo schema v2 espone **solo `punchOutNote`**, non `punchInNote`.
Per correggere la nota di entrata:

- usare la UI OrangeHRM, oppure
- usare l'API v1 `PATCH /api/attendanceRecord/{id}` con `mode=editPunchInOutRecords`, oppure
- (sconsigliato) eliminare e ricreare il record.

### 6.7 Altri endpoint utili

```http
GET /api/v2/attendance/current-datetime
→ { "data": { "utcDate": "2026-11-03", "utcTime": "08:15:00" } }

GET /api/v2/attendance/timezones?timezoneName=Europe/Rome
→ { "data": [{ "name": "Europe/Rome", "label": "…", "offset": "1.0" }], "meta": { "total": 1 } }

GET /api/v2/attendance/employees/30/records?fromDate=2026-11-01&toDate=2026-11-03&limit=50
→ { "data": [...], "meta": { "total": 4, "sum": { "hours": 32, "minutes": 15, "label": "32.25" } } }
```

---

## 7. Mappatura Timbra → OrangeHRM

| Campo Timbra | Campo OrangeHRM v2 | Note |
|---|---|---|
| `action=IN` | `POST .../records` | crea entrata |
| `action=OUT` | `PUT .../records` | chiude ultimo aperto |
| `employee.empNumber` | path `{empNumber}` | obbligatorio |
| `targetAt` (UTC) → data/ora locali | `date`, `time` | convertire nel fuso del dipendente |
| offset all'istante target | `timezoneOffset` | float, **non** stringa fissa |
| fuso dipendente | `timezoneName` | IANA, obbligatorio |
| `note` | `note` | max 250; troncare |
| `clientRequestId` | — | solo Timbra (idempotenza) |
| `source` | — | solo audit Timbra |

### Conversione dell'orario (pseudo-codice)

```ts
import { Temporal } from '@js-temporal/polyfill';

function toOrangeHrmPayload(target: Temporal.Instant, tz: string, note?: string) {
  const zdt = target.toZonedDateTimeISO(tz);          // gestisce DST
  return {
    date: zdt.toPlainDate().toString(),               // YYYY-MM-DD
    time: zdt.toPlainTime().toString({ smallestUnit: 'minute' }), // HH:MM
    timezoneOffset: String(zdt.offsetNanoseconds / 3_600_000_000_000), // es. "1" / "2" / "5.5"
    timezoneName: tz,                                  // "Europe/Rome"
    note: note?.slice(0, 250),
  };
}
```

> Non usare `new Date().getTimezoneOffset()` del browser: dipende dal dispositivo e non gestisce il fuso del **dipendente** se diverso.

---

## 8. Modello dati restituito

```ts
type OhrRecord = {
  id: number;
  punchIn: {
    utcDate: string; utcTime: string;
    userDate: string; userTime: string;
    offset: string; note: string | null;
  };
  punchOut: null | {
    utcDate: string; utcTime: string;
    userDate: string; userTime: string;
    offset: string; note: string | null;
  };
  state: { id: 'PUNCHED_IN' | 'PUNCHED_OUT'; name: string };
  employee: { empNumber: number; employeeId: string; firstName: string; lastName: string; middleName: string };
  duration?: number; // secondi
};
```

---

## 9. Catalogo errori OrangeHRM → Timbra

| OrangeHRM | Interpretazione | Codice Timbra | Retry |
|---|---|---|---|
| `400 Punch-In Overlap Found` | sovrapposizione entrata | `OHRM_OVERLAP_IN` | No |
| `400 Punch-Out Overlap Found` | sovrapposizione uscita | `OHRM_OVERLAP_OUT` | No |
| `400 Duplicate Punch-in Record Found` | doppione | `OHRM_DUPLICATE` | No |
| `400 Punch Out Already Exist` | uscita senza entrata | `OHRM_NO_OPEN_PUNCH` | No |
| `400 Invalid date/time` (messaggio variabile) | arretrato non consentito o orario non valido | `OHRM_INVALID_TIME` | No |
| `401` | token scaduto | `OHRM_UNAUTHORIZED` | Sì (refresh) |
| `403` | permesso/workflow | `OHRM_FORBIDDEN` | No |
| `404 Record Not Found` | nessun record | `OHRM_NOT_FOUND` | No |
| `422` | validazione | `OHRM_VALIDATION` | No |
| `429` | rate limit | `OHRM_RATE_LIMITED` | Sì (backoff) |
| `5xx` / timeout | transitorio | `OHRM_UNAVAILABLE` | Sì (backoff) |

---

## 10. API v1 (solo se necessario)

Base tipica: `https://{host}/web/index.php` (verificare sull'istanza).

| Metodo | Path | Scopo |
|---|---|---|
| `POST` | `/api/attendanceRecords` | entrata (`punchIn*`) |
| `PATCH` | `/api/attendanceRecord/{id}` | uscita / modifica |
| `GET` | `/api/attendanceRecords?filter[onlyLastPunchRecord]=true` | ultimo record |
| `GET` | `/api/attendanceRecords?filter[fromDate]=…&filter[toDate]=…` | lista |
| `DELETE` | `/api/attendanceRecords` | eliminazione (`{ids:[…]}`) |
| `GET` | `/api/attendance/config` | configurazione |
| `POST` | `/oauth/issueToken` | token client_credentials |

### Entrata (v1, dalla 7.7.1)

```json
{
  "empNumber": "30",
  "punchInDate": "2026-11-03",
  "punchInTime": "09:02",
  "punchInTimezoneOffset": "1.0",
  "punchInNote": "Timbratura arretrata: 09:02 (09:12 − 10 min)"
}
```

### Uscita (v1)

```json
{
  "empNumber": "30",
  "date": "2026-11-03",
  "time": "18:00",
  "timezoneOffset": "1.0",
  "note": "Timbratura programmata per le 18:00"
}
```

### Modalità speciali v1

| `mode` | Uso |
|---|---|
| `checkPunchInOverlappingRecords` | pre-check entrata (risposta `1` = ok, `0` = overlap) |
| `checkPunchOutOverlappingRecords` | pre-check uscita |
| `checkWithinFrozenDuration` | verifica se il periodo è congelato |
| `getRoundedOffTime` | orario arrotondato dalla pay policy |
| `checkEditRestriction` | verifica limiti di modifica turno |
| `editPunchInOutRecords` | modifica multipla (note entrata **e** uscita) |
| `biometricSync` | integrazione biometrica, `action: "in" \| "out"` |

Vantaggi v1: `forcePunchIn`, note di entrata modificabili, `getRoundedOffTime`.
Svantaggi: token di servizio (audit non per-utente), documentazione meno allineata, nessun refresh.

---

## 11. Limiti e insidie (verificati)

1. **Backdating bloccato**: con `canUserChangeCurrentTime=false`, `MyAttendanceRecordAPI` accetta solo orari entro **±180 s** da "adesso". Un `POST` "10 minuti fa" restituisce errore.
2. **`PUT` chiude l'ultimo record aperto**, anche se è di ieri. Serve un controllo esplicito.
3. **Nessun `forcePunchIn` in v2**: con un record aperto precedente, la nuova entrata può andare in overlap. Chiudere prima.
4. **Nota entrata non modificabile via v2**: solo `punchOutNote` nello schema di update.
5. **`timezoneOffset` è un numero**, non una stringa con segno: `1`, `2`, `5.5`, `-5`. Attenzione a `-0` e alle mezze ore.
6. **`timezoneName` è obbligatorio** in v2: senza, `422`.
7. **DST**: l'offset cambia nell'istante target, non a mezzanotte. Usare un database tz (Temporal/Luxon), non un offset fisso.
8. **Round della pay policy**: l'orario salvato può differire da quello inviato. Se `payPoliciesEnabled`, verificare il risultato con `GET latest`.
9. **Refresh token monouso**: due refresh concorrenti = link rotto.
10. **Nessun rate limit documentato**: non significa illimitato. Imporre max 1 richiesta/s per utente e backoff.
11. **`employeeId` ≠ `empNumber`**: usare sempre `empNumber` nei path.
12. **Selfie/geolocalizzazione**: se obbligatori, l'integrazione API potrebbe non bastare; verificare con l'HR.

---

## 12. Esempi `curl`

Vedi [examples/curl.md](../examples/curl.md) per la raccolta completa.

```bash
# 1) Token (v2, dopo aver ottenuto il code via browser)
curl -s -X POST "$OHRM/web/index.php/oauth2/token" \
  -H 'Content-Type: application/x-www-form-urlencoded' \
  --data-urlencode "grant_type=authorization_code" \
  --data-urlencode "code=$CODE" \
  --data-urlencode "client_id=$CLIENT_ID" \
  --data-urlencode "redirect_uri=$REDIRECT_URI" \
  --data-urlencode "code_verifier=$VERIFIER"

# 2) Chi sono
curl -s "$OHRM/web/index.php/api/v2/pim/myself" \
  -H "Authorization: Bearer $ACCESS"

# 3) Entrata
curl -s -X POST "$OHRM/web/index.php/api/v2/attendance/employees/30/records" \
  -H "Authorization: Bearer $ACCESS" \
  -H 'Content-Type: application/json' \
  -d '{"date":"2026-11-03","time":"09:02","timezoneOffset":"1.0","timezoneName":"Europe/Rome","note":"Timbratura arretrata: 09:02 (09:12 − 10 min)"}'

# 4) Uscita
curl -s -X PUT "$OHRM/web/index.php/api/v2/attendance/employees/30/records" \
  -H "Authorization: Bearer $ACCESS" \
  -H 'Content-Type: application/json' \
  -d '{"date":"2026-11-03","time":"18:00","timezoneOffset":"1.0","timezoneName":"Europe/Rome","note":"Timbratura programmata per le 18:00"}'
```

---

## 13. Collaudo dell'integrazione

1. **Sandbox**: usare l'istanza demo (`opensource-demo.orangehrmlive.com`) o un container OrangeHRM di test. Mai testare su produzione.
2. **Utente di test** con ruolo ESS e `canUserChangeCurrentTime` noto.
3. **Matrice minima**:
   - entrata/uscita adesso;
   - entrata arretrata di 10 min (config on/off);
   - uscita programmata;
   - uscita senza entrata;
   - doppia entrata;
   - record aperto di ieri;
   - cambio DST.
4. **Pulizia**: eliminare i record creati (`DELETE .../records` con `ids`) a fine test.
5. **Contract test**: congelare esempi reali di request/response in fixture, così i cambi di OrangeHRM si vedono subito.
