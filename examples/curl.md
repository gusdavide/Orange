# Esempi `curl`

Raccolta pronta da copiare. Tre blocchi:

1. **OrangeHRM v2** — per verificare l'integrazione.
2. **Timbra API** — il contratto usato da app e Alexa.
3. **Smoke test** — sequenza minima di collaudo.

> Sostituire i segnaposto. Non incollare token reali in chat, issue o commit.

```bash
export OHRM="https://orangehrm-test.example.com/web/index.php"
export TIMBRA="http://localhost:3000"
export EMP=30
```

---

## 1. OrangeHRM v2

### 1.1 Autorizzazione (browser)

Aprire nel browser (i parametri vanno URL-encoded):

```text
$OHRM/oauth2/authorize
  ?response_type=code
  &client_id=$CLIENT_ID
  &redirect_uri=$REDIRECT_URI
  &state=$STATE
  &code_challenge_method=S256
  &code_challenge=$CODE_CHALLENGE
```

Dopo il consenso, OrangeHRM reindirizza a `$REDIRECT_URI?code=...&state=...`.

### 1.2 Scambio del codice

```bash
curl -s -X POST "$OHRM/oauth2/token" \
  -H 'Content-Type: application/x-www-form-urlencoded' \
  --data-urlencode "grant_type=authorization_code" \
  --data-urlencode "code=$CODE" \
  --data-urlencode "client_id=$CLIENT_ID" \
  --data-urlencode "redirect_uri=$REDIRECT_URI" \
  --data-urlencode "code_verifier=$CODE_VERIFIER" \
  | tee token.json

export ACCESS=$(python -c "import json;print(json.load(open('token.json'))['access_token'])")
export REFRESH=$(python -c "import json;print(json.load(open('token.json'))['refresh_token'])")
```

### 1.3 Refresh

```bash
curl -s -X POST "$OHRM/oauth2/token" \
  -H 'Content-Type: application/x-www-form-urlencoded' \
  --data-urlencode "grant_type=refresh_token" \
  --data-urlencode "refresh_token=$REFRESH" \
  --data-urlencode "client_id=$CLIENT_ID"
```

> Il refresh token ruota: salvare sempre il nuovo valore, il precedente non è più valido.

### 1.4 Chi sono

```bash
curl -s "$OHRM/api/v2/pim/myself" \
  -H "Authorization: Bearer $ACCESS" \
  -H 'Accept: application/json'
```

```json
{
  "data": {
    "empNumber": 30,
    "employeeId": "EMP-030",
    "firstName": "Mario",
    "lastName": "Rossi"
  },
  "meta": {}
}
```

### 1.5 Configurazione presenza

```bash
curl -s "$OHRM/api/v2/attendance/configs" \
  -H "Authorization: Bearer $ACCESS"
```

Verificare `canUserChangeCurrentTime`: se `false`, l'arretrato oltre ±180 s non è consentito.

### 1.6 Ultimo record

```bash
curl -s "$OHRM/api/v2/attendance/records/latest?empNumber=$EMP" \
  -H "Authorization: Bearer $ACCESS"
```

`404` significa "nessuna timbratura".

### 1.7 Pre-check overlap entrata

```bash
curl -s "$OHRM/api/v2/attendance/punch-in/overlaps?empNumber=$EMP&timezoneOffset=1.0&date=2026-11-03&time=09:12" \
  -H "Authorization: Bearer $ACCESS"
```

```json
{ "data": { "valid": true }, "meta": {} }
```

### 1.8 Entrata

```bash
curl -s -X POST "$OHRM/api/v2/attendance/employees/$EMP/records" \
  -H "Authorization: Bearer $ACCESS" \
  -H 'Content-Type: application/json' \
  -d '{
    "date": "2026-11-03",
    "time": "09:12",
    "timezoneOffset": "1.0",
    "timezoneName": "Europe/Rome",
    "note": "In sede"
  }'
```

### 1.9 Entrata arretrata (10 minuti fa)

```bash
curl -s -X POST "$OHRM/api/v2/attendance/employees/$EMP/records" \
  -H "Authorization: Bearer $ACCESS" \
  -H 'Content-Type: application/json' \
  -d '{
    "date": "2026-11-03",
    "time": "09:02",
    "timezoneOffset": "1.0",
    "timezoneName": "Europe/Rome",
    "note": "Timbratura arretrata: 09:02 (09:12 - 10 min)"
  }'
```

### 1.10 Uscita

```bash
curl -s -X PUT "$OHRM/api/v2/attendance/employees/$EMP/records" \
  -H "Authorization: Bearer $ACCESS" \
  -H 'Content-Type: application/json' \
  -d '{
    "date": "2026-11-03",
    "time": "18:00",
    "timezoneOffset": "1.0",
    "timezoneName": "Europe/Rome",
    "note": "Timbratura programmata per le 18:00"
  }'
```

### 1.11 Correzione di un record (solo nota uscita)

```bash
curl -s -X PUT "$OHRM/api/v2/attendance/records/124" \
  -H "Authorization: Bearer $ACCESS" \
  -H 'Content-Type: application/json' \
  -d '{
    "punchInDate": "2026-11-03",
    "punchInTime": "09:12",
    "punchInOffset": 1.0,
    "punchInTimezoneName": "Europe/Rome",
    "punchOutDate": "2026-11-03",
    "punchOutTime": "18:01",
    "punchOutOffset": 1.0,
    "punchOutTimezoneName": "Europe/Rome",
    "punchOutNote": "Uscita corretta"
  }'
```

### 1.12 Elenco e cancellazione

```bash
curl -s "$OHRM/api/v2/attendance/employees/$EMP/records?fromDate=2026-11-01&toDate=2026-11-30&limit=50" \
  -H "Authorization: Bearer $ACCESS"

curl -s -X DELETE "$OHRM/api/v2/attendance/employees/$EMP/records" \
  -H "Authorization: Bearer $ACCESS" \
  -H 'Content-Type: application/json' \
  -d '{ "ids": [124, 125] }'
```

### 1.13 API v1 legacy (solo se v2 non è disponibile)

```bash
curl -s -X POST "$OHRM/oauth/issueToken" \
  -H 'Content-Type: application/x-www-form-urlencoded' \
  --data-urlencode "grant_type=client_credentials" \
  --data-urlencode "client_id=$CLIENT_ID" \
  --data-urlencode "client_secret=$CLIENT_SECRET"

curl -s -X POST "$OHRM/api/attendanceRecords" \
  -H "Authorization: Bearer $V1_ACCESS" \
  -H 'Content-Type: application/json' \
  -d '{
    "empNumber": "30",
    "punchInDate": "2026-11-03",
    "punchInTime": "09:02",
    "punchInTimezoneOffset": "1.0",
    "punchInNote": "Timbratura arretrata"
  }'
```

---

## 2. Timbra API

### 2.1 Health

```bash
curl -s "$TIMBRA/v1/health"
```

### 2.2 Profilo e capacità

```bash
export TOKEN="eyJhbGciOi..."

curl -s "$TIMBRA/v1/me" -H "Authorization: Bearer $TOKEN"
```

### 2.3 Stato (per Alexa e app)

```bash
curl -s "$TIMBRA/v1/status" -H "Authorization: Bearer $TOKEN"
```

### 2.4 Entrata adesso

```bash
curl -s -X POST "$TIMBRA/v1/punches" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: 0193f2c4-8f3a-7c31-9b1e-2a4d5c6b7e80' \
  -d '{
    "action": "IN",
    "when": { "type": "NOW" },
    "note": "In sede",
    "source": "APP",
    "clientRequestId": "0193f2c4-8f3a-7c31-9b1e-2a4d5c6b7e80"
  }'
```

### 2.5 Entrata 10 minuti fa

```bash
curl -s -X POST "$TIMBRA/v1/punches" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "action": "IN",
    "when": { "type": "RELATIVE", "minutes": -10 },
    "note": "Traffico",
    "clientRequestId": "0193f2c4-8f3a-7c31-9b1e-2a4d5c6b7e81"
  }'
```

Risposta attesa: `mode = BACKDATED`, nota con l'orario calcolato.

### 2.6 Uscita alle 15:00

```bash
curl -s -X POST "$TIMBRA/v1/punches" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "action": "OUT",
    "when": { "type": "AT", "time": "15:00" },
    "clientRequestId": "0193f2c4-8f3a-7c31-9b1e-2a4d5c6b7e82"
  }'
```

Prima delle 15 → `202` con `scheduledFor` e `jitterSeconds`.
Dopo le 15 → `200` con `mode = LATE` e nota `ore 15:00`.

### 2.7 Uscita tra 10 minuti

```bash
curl -s -X POST "$TIMBRA/v1/punches" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "action": "OUT",
    "when": { "type": "RELATIVE", "minutes": 10 },
    "clientRequestId": "0193f2c4-8f3a-7c31-9b1e-2a4d5c6b7e83"
  }'
```

### 2.8 Annullamento

```bash
curl -s -X POST "$TIMBRA/v1/punches/pun_01JB8Z3K4M5N6P7Q8R9S0T/cancel" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{ "reason": "Ho timbrato dal badge" }'
```

### 2.9 Storico e audit

```bash
curl -s "$TIMBRA/v1/punches?from=2026-11-01&to=2026-11-30&limit=20" \
  -H "Authorization: Bearer $TOKEN"

curl -s "$TIMBRA/v1/records?from=2026-11-01&to=2026-11-30" \
  -H "Authorization: Bearer $TOKEN"

curl -s "$TIMBRA/v1/audit?limit=50" \
  -H "Authorization: Bearer $TOKEN"
```

### 2.10 Riproduzione di un errore

```bash
# stessa chiave, body diverso → 409 IDEMPOTENCY_CONFLICT
curl -s -X POST "$TIMBRA/v1/punches" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "action": "OUT",
    "when": { "type": "NOW" },
    "clientRequestId": "0193f2c4-8f3a-7c31-9b1e-2a4d5c6b7e80"
  }'
```

---

## 3. Smoke test

Sequenza minima da eseguire su staging prima di ogni rilascio.

```bash
set -euo pipefail

echo "1) health"
curl -fsS "$TIMBRA/v1/health" | jq -e '.status == "ok"'

echo "2) profilo"
curl -fsS "$TIMBRA/v1/me" -H "Authorization: Bearer $TOKEN" | jq -e '.data.capabilities.canPunchNow == true'

echo "3) stato"
curl -fsS "$TIMBRA/v1/status" -H "Authorization: Bearer $TOKEN" | jq -e '.data.state'

echo "4) entrata adesso"
KEY=$(uuidgen)
curl -fsS -X POST "$TIMBRA/v1/punches" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{\"action\":\"IN\",\"when\":{\"type\":\"NOW\"},\"clientRequestId\":\"$KEY\"}" \
  | jq -e '.data.status == "SUCCEEDED"'

echo "5) replay idempotente"
curl -fsS -X POST "$TIMBRA/v1/punches" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{\"action\":\"IN\",\"when\":{\"type\":\"NOW\"},\"clientRequestId\":\"$KEY\"}" \
  | jq -e '.data.status == "SUCCEEDED"'

echo "6) uscita programmata a +2 minuti"
KEY2=$(uuidgen)
curl -fsS -X POST "$TIMBRA/v1/punches" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{\"action\":\"OUT\",\"when\":{\"type\":\"RELATIVE\",\"minutes\":2},\"clientRequestId\":\"$KEY2\"}" \
  | jq -e '.data.status == "SCHEDULED"'

echo "7) attesa esecuzione (polling)"
for i in $(seq 1 40); do
  STATE=$(curl -fsS "$TIMBRA/v1/status" -H "Authorization: Bearer $TOKEN" | jq -r '.data.state')
  [ "$STATE" = "PUNCHED_OUT" ] && break
  sleep 3
done
[ "$STATE" = "PUNCHED_OUT" ]

echo "8) verifica su OrangeHRM"
curl -fsS "$OHRM/api/v2/attendance/records/latest?empNumber=$EMP" \
  -H "Authorization: Bearer $ACCESS" | jq -e '.data.state.id == "PUNCHED_OUT"'

echo "OK"
```

### 3.1 Pulizia

```bash
curl -s -X DELETE "$OHRM/api/v2/attendance/employees/$EMP/records" \
  -H "Authorization: Bearer $ACCESS" \
  -H 'Content-Type: application/json' \
  -d "{\"ids\": [$RECORD_ID_1, $RECORD_ID_2]}"
```

> Eseguire la pulizia **solo** su istanze di test. Mai su produzione.

---

## 4. Note pratiche

| Problema | Causa probabile | Rimedio |
|---|---|---|
| `422 timezoneName` | manca il nome IANA | inviare `Europe/Rome` |
| `400 Punch-In Overlap Found` | orario già occupato | usare `punch-in/overlaps` prima |
| `400 Punch Out Already Exist` | nessun record aperto | timbrare prima l'entrata |
| `401` dopo 30 min | access token scaduto | refresh |
| `invalid_grant` al refresh | token già ruotato o revocato | nuovo linking |
| `403` | workflow/permesso mancante | verificare il ruolo ESS |
| `202` ma nessuna timbratura | worker fermo | controllare i job (`06-scheduler.md`) |
