# 09 — Test e collaudo

Obiettivo: dimostrare che **una timbratura richiesta è quella registrata**, che non ci sono doppioni, e che gli errori sono comprensibili. Le regole temporali sono la parte più delicata: hanno una matrice di test dedicata.

---

## 1. Piramide dei test

```text
        ┌─────────────────┐
        │   E2E / UAT     │  pochi, su istanza OrangeHRM di test
        ├─────────────────┤
        │ Contract test   │  payload reali congelati
        ├─────────────────┤
        │  Integration    │  API + PostgreSQL + OrangeHRM mock
        ├─────────────────┤
        │   Unit          │  resolvePunch, note, jitter, DST
        └─────────────────┘
```

| Livello | Quantità target | Tempo |
|---|---|---|
| Unit | ~150 | < 10 s |
| Integration | ~40 | < 2 min |
| Contract | ~15 | < 1 min |
| E2E / UAT | ~25 scenari | manuale + notturno |

---

## 2. Test unitari

### 2.1 `resolvePunch`

Tabella di verità (vedi anche [04-regole-temporali.md](04-regole-temporali.md#12-test-di-riferimento-unit)).

| ID | Input | `now` (Europe/Rome) | Atteso |
|---|---|---|---|
| U-01 | `NOW` | 2026-11-03 09:12 | `mode=NOW`, `target=now` |
| U-02 | `RELATIVE -10` | 2026-11-03 09:00 | `BACKDATED`, target 08:50, nota con 08:50 |
| U-03 | `RELATIVE -10` | 2026-11-03 00:05 | target 2026-11-02 23:55 |
| U-04 | `RELATIVE +10` | 2026-11-03 09:05 | `SCHEDULED`, target 09:15, `runAt ∈ [08:59:40, 09:15:20]` |
| U-05 | `RELATIVE +1` | 2026-11-03 09:05 | `NOW` (lead time) |
| U-06 | `AT 15:00` | 2026-11-03 14:20 | `SCHEDULED` |
| U-07 | `AT 15:00` | 2026-11-03 15:10 | `LATE`, nota `ore 15:00` |
| U-08 | `AT 15:00` | 2026-11-03 14:59:30 | `NOW`, nota `ore 15:00` |
| U-09 | `AT 15:00` | 2026-11-03 14:58:30 | `SCHEDULED` (90 s esatti) |
| U-10 | `AT 00:30` | 2026-11-03 23:50 | `SCHEDULED`, data 2026-11-04 |

### 2.2 Jitter

| ID | Verifica |
|---|---|
| J-01 | 10.000 campioni: tutti in `[-20, +20]` |
| J-02 | media ≈ 0 (|media| < 1) |
| J-03 | `runAt ≥ now + 2s` sempre |
| J-04 | `targetAt` **non** cambia per effetto del jitter |
| J-05 | con `JITTER_SECONDS=0` il comportamento resta corretto |

### 2.3 Note

| ID | Input | Atteso |
|---|---|---|
| N-01 | utente vuoto, auto vuoto | `null` |
| N-02 | utente 300 char, auto 40 | ≤ 240, auto integra, utente troncata con `…` |
| N-03 | utente con `\n` multipli | normalizzati a spazio singolo |
| N-04 | emoji nell'utente | conteggio per code point |
| N-05 | auto con orario | formato `HH:MM` esatto, senza secondi |
| N-06 | `LATE` | nota **esattamente** `ore 15:00` |

### 2.4 Fusi e DST

| ID | Caso | Atteso |
|---|---|---|
| TZ-01 | `Europe/Rome` estate | offset `2` |
| TZ-02 | `Europe/Rome` inverno | offset `1` |
| TZ-03 | `Asia/Kolkata` | offset `5.5` |
| TZ-04 | gap 2026-03-29 02:30 | 03:30 + nota `(ora legale)` |
| TZ-05 | overlap 2026-10-25 02:30 | prima occorrenza (offset +2) |
| TZ-06 | `America/New_York` | offset negativo |
| TZ-07 | fuso senza DST | offset costante |

### 2.5 Idempotenza

| ID | Caso | Atteso |
|---|---|---|
| I-01 | stesso `clientRequestId`, stesso body | stessa risposta, `Idempotent-Replay: true` |
| I-02 | stesso `clientRequestId`, body diverso | `409 IDEMPOTENCY_CONFLICT` |
| I-03 | due richieste concorrenti stessa chiave | una sola riga, una sola chiamata |
| I-04 | chiave scaduta (24 h) riusata | nuova richiesta |

---

## 3. Test di integrazione

API Fastify + PostgreSQL reale (Testcontainers) + **OrangeHRM fake** (MSW/`nock`) che riproduce i comportamenti verificati nel codice sorgente.

### 3.1 Harness

```ts
// orangehrm-fake.ts
export const fake = {
  latest: null as OhrRecord | null,
  calls: [] as Call[],

  handle(req: Request) {
    fake.calls.push(req);

    if (req.path.endsWith('/api/v2/pim/myself')) return me;
    if (req.path.endsWith('/api/v2/attendance/configs')) return config;
    if (req.path.endsWith('/records/latest')) return fake.latest ?? notFound();
    if (req.method === 'POST' && req.path.includes('/records')) {
      fake.latest = makeOpen(req.body);
      return fake.latest;
    }
    if (req.method === 'PUT' && req.path.includes('/records')) {
      if (!fake.latest || fake.latest.state.id !== 'PUNCHED_IN') return badRequest('Punch Out Already Exist');
      fake.latest = closeRecord(fake.latest, req.body);
      return fake.latest;
    }
    ...
  },
};
```

### 3.2 Scenari

| ID | Scenario | Atteso |
|---|---|---|
| G-01 | Entrata adesso | 1 POST, record `PUNCHED_IN` |
| G-02 | Uscita adesso con record aperto | 1 PUT, record chiuso |
| G-03 | Uscita senza record aperto | `409 NO_OPEN_PUNCH`, 0 PUT |
| G-04 | Entrata con record aperto | `409 ALREADY_PUNCHED_IN`, 0 POST |
| G-05 | Entrata arretrata consentita | POST con `time` = now−10 |
| G-06 | Entrata arretrata vietata | `422 BACKDATING_NOT_ALLOWED`, 0 POST |
| G-07 | Programmata 15:00 | 202, 0 chiamate, job creato |
| G-08 | LATE 15:00 alle 15:10 | 0 job, 1 chiamata, nota `ore 15:00` |
| G-09 | `timezoneOffset` inviato come numero/stringa accettata | payload conforme a OrangeHRM |
| G-10 | Nota 300 char | troncata a ≤ 240 nel payload |
| G-11 | 401 al primo tentativo | refresh + retry, 1 timbratura |
| G-12 | `invalid_grant` al refresh | `401 LINK_EXPIRED`, 0 timbrature |
| G-13 | 503 OrangeHRM | retry fino a 3, poi FAILED |
| G-14 | Overlap 400 | `422 OHRM_OVERLAP_IN`, nessun retry |
| G-15 | Record aperto di ieri | `409 OPEN_RECORD_PREVIOUS_DAY` |
| G-16 | Pay policy arrotonda | record riletto, orario effettivo salvato |
| G-17 | Doppio tap simultaneo | 1 timbratura, 2 risposte identiche |
| G-18 | Annullamento a 31 s | `CANCELED` |
| G-19 | Annullamento a 10 s | `409 TOO_LATE_TO_CANCEL` |
| G-20 | Utente A accede alla richiesta di B | `404` |

---

## 4. Contract test

Origine: risposte **reali** catturate dall'istanza demo/aziendale e salvate come fixture.

```text
test/contract/fixtures/
  pim-myself.json
  attendance-configs.json
  records-latest-open.json
  records-latest-closed.json
  records-latest-404.json
  record-created.json
  record-updated.json
  overlap-invalid.json
  token-refresh.json
  token-invalid-grant.json
```

Regole:

1. Le fixture sono **immutabili**: se OrangeHRM cambia, si aggiorna la fixture con un commit dedicato e si guarda il diff.
2. Il test verifica che l'adapter sappia leggere **tutte** le fixture.
3. Un campo nuovo in OrangeHRM non deve rompere il parsing (tolleranza ai campi extra).

> Le fixture di OrangeHRM sono la difesa contro i cambi silenziosi dell'API: senza, il primo a scoprirli sarebbe l'utente.

---

## 5. Test dello scheduler

Vedi [06-scheduler.md](06-scheduler.md#14-test-dello-scheduler) per la tabella completa. I più importanti da automatizzare in CI:

| ID | Automazione |
|---|---|
| S-T01 latenza | job con `run_at = now`, misura `executed_at − run_at` |
| S-T03 crash dopo POST | uccidere il worker con `SIGKILL` dopo la chiamata, verificare 1 solo record |
| S-T04 doppio worker | 2 processi, 100 job, contare le chiamate |
| S-T11 1.000 job | carico, nessun duplicato, nessun job perso |
| S-T12 lease scaduto | simulare lease scaduto durante l'esecuzione |

Per il test di crash si usa `punch_job` con un hook di test (`TEST_CRASH_AFTER=ohrm.punch`) attivo solo in `NODE_ENV=test`.

---

## 6. Test della skill Alexa

### 6.1 Fixture di richiesta

```json
{
  "version": "1.0",
  "session": {
    "new": true,
    "sessionId": "amzn1.echo-api.session.test",
    "application": { "applicationId": "amzn1.ask.skill.test" },
    "user": { "userId": "amzn1.ask.account.test", "accessToken": "test-token" }
  },
  "context": {},
  "request": {
    "type": "IntentRequest",
    "requestId": "amzn1.echo-api.request.test",
    "intent": {
      "name": "PunchIntent",
      "slots": {
        "action": { "name": "action", "value": "entrata" },
        "time": { "name": "time" },
        "duration": { "name": "duration" }
      }
    }
  }
}
```

### 6.2 Matrice

| ID | Sequenza | Atteso |
|---|---|---|
| A-01 | `PunchIntent(entrata)` → `NowIntent` | POST NOW, speech "Entrata timbrata alle …" |
| A-02 | `PunchIntent(entrata, time=15:00)` | conferma + `SCHEDULED` |
| A-03 | `PunchIntent(uscita, duration=PT10M)` | conferma + job |
| A-04 | `PunchIntent(uscita)` → `AtTimeIntent(15:00)` | conferma |
| A-05 | `YesIntent` dopo conferma | esecuzione, `clientRequestId` invariato |
| A-06 | `NoIntent` dopo conferma | nessuna chiamata |
| A-07 | due `YesIntent` | una sola timbratura |
| A-08 | `PunchIntent` senza `accessToken` | `LinkAccountCard` |
| A-09 | `FallbackIntent` × 2 | chiusura con rimando all'app |
| A-10 | `StatusIntent` | speech con stato e programmazioni |
| A-11 | `CancelScheduledIntent` + `Yes` | annullamento |
| A-12 | errore `LINK_EXPIRED` | messaggio + card |

L'harness esegue la Lambda con `ask-sdk-test` o direttamente `handler(event, context)` e verifica `response.outputSpeech.ssml` e le chiamate HTTP (con `nock`).

### 6.3 Test su dispositivo

Prima della certificazione:

- Echo Dot reale, rete domestica;
- rumore di fondo (TV, cucina) per verificare il riconoscimento;
- parlanti con accento regionale;
- verifica della pronuncia dell'invocation name ("timbra", non "timbro");
- verifica dei numeri (09:12 → "nove e dodici");
- interruzione con "Alexa, stop" a metà dialogo.

---

## 7. Test end-to-end su OrangeHRM

Ambiente: **istanza di test**, mai produzione.

### 7.1 Preparazione

```bash
# utente demo con ruolo ESS
OHRM=https://orangehrm-test.example.com/web/index.php
EMP=30
```

1. Registrare il client OAuth `Timbra Test` con redirect di staging.
2. Collegare un dipendente di test.
3. Annotare `canUserChangeCurrentTime`, pay policy, IP restriction.
4. Predisporre un record "sporco" (entrata di ieri senza uscita) per i test di errore.

### 7.2 Matrice E2E

| ID | Scenario | Verifica |
|---|---|---|
| E-01 | Entrata adesso | record su OrangeHRM con orario atteso (minuto) |
| E-02 | Uscita adesso | record chiuso, durata corretta |
| E-03 | Entrata 10 min fa | orario = now−10, nota presente |
| E-04 | Uscita programmata 2 min | eseguita entro ±25 s, orario = target |
| E-05 | Uscita programmata + annullamento | nessun record |
| E-06 | Uscita a orario passato | record = now, nota `ore HH:MM` |
| E-07 | Doppio invio | un solo record |
| E-08 | Uscita senza entrata | errore, nessun record |
| E-09 | Record aperto di ieri | errore, poi fix e nuova entrata |
| E-10 | Nota 240 char | visualizzata correttamente su OrangeHRM |
| E-11 | Cambio DST (data simulata) | orario e offset corretti |
| E-12 | Token revocato | richiesta di nuovo linking |
| E-13 | Alexa → esecuzione | record visibile su OrangeHRM in < 5 s |
| E-14 | 3 utenti in parallelo | nessuna interferenza |
| E-15 | Sessione scaduta durante il dialogo | messaggio corretto, nessuna timbratura parziale |

### 7.3 Pulizia

```sql
-- non sul DB di OrangeHRM: usare l'API
DELETE /api/v2/attendance/employees/{empNumber}/records
{ "ids": [124, 125] }
```

Se l'API non consente la cancellazione (permessi), usare un'istanza effimera (container) ricreata a ogni run.

---

## 8. Test non funzionali

| Categoria | Test | Target |
|---|---|---|
| Prestazioni | 200 richieste/s su `/v1/status` | p95 < 150 ms |
| Prestazioni | 50 `POST /v1/punches`/s | p95 < 1,5 s |
| Carico scheduler | 1.000 job stesso minuto | tutti eseguiti, 0 duplicati |
| Resilienza | kill worker durante esecuzione | ripresa entro 60 s |
| Resilienza | DB failover | < 30 s di errore, nessuna perdita |
| Sicurezza | OWASP ZAP baseline | nessun high |
| Sicurezza | token nei log | 0 occorrenze |
| Accessibilità | axe-core sulla PWA | 0 violazioni serious/critical |
| Compatibilità | iOS Safari, Android Chrome | flusso completo |
| Localizzazione | tutti i testi in italiano | 0 stringhe inglesi |

---

## 9. Casi limite da non dimenticare

| # | Caso | Perché è insidioso |
|---|---|---|
| 1 | 00:05 e "10 minuti fa" | cambia la data, non solo l'ora |
| 2 | 23:55 e "tra 10 minuti" | cambia la data, il job è domani |
| 3 | 14:59:30 e "alle 15:00" | lead time: niente job |
| 4 | 15:00:30 e "alle 15:00" | è `LATE` o `NOW`? (grace 60 s → `NOW`) |
| 5 | Cambio DST durante l'attesa | offset da ricalcolare all'esecuzione |
| 6 | Record aperto da 3 giorni | l'uscita andrebbe sul record sbagliato |
| 7 | Due dispositivi, doppio tap | idempotenza + rate limit |
| 8 | Rete cade dopo il POST | crash test, idempotenza dell'effetto |
| 9 | Utente in ferie che timbra | OrangeHRM può rifiutare (workflow) |
| 10 | Pay policy che arrotonda a 15 min | l'orario mostrato ≠ inviato |
| 11 | Nota con emoji | conteggio code point |
| 12 | Fuso del device diverso dal profilo | usare il profilo, avvisare |
| 13 | Ora legale "inesistente" | gap DST |
| 14 | Ora legale "doppia" | ambiguità DST |
| 15 | Annullamento mentre il worker esegue | corsa critica sul job |
| 16 | Refresh token usato due volte | link rotto, richiede nuovo consenso |
| 17 | Alexa con omonimia "entrata/uscita" | conferma prima di eseguire |
| 18 | Utente che dice "alle tre" alle 15:30 | ambiguità mattino/pomeriggio |

---

## 10. UAT (collaudo con utenti)

### 10.1 Partecipanti

- 3 dipendenti (uno smart-worker, uno in sede, uno con orario flessibile);
- 1 supervisore;
- 1 HR.

### 10.2 Compiti

| # | Compito | Metrica |
|---|---|---|
| 1 | Timbra entrata appena arrivato | tempo < 15 s, 0 errori |
| 2 | Timbra entrata "10 minuti fa" con nota | riuscito al primo tentativo |
| 3 | Programma uscita alle 18:00 | il record appare alle 18:00 ±20 s |
| 4 | Scopri se sei dentro o fuori | risposta corretta |
| 5 | Usa la skill vocale per timbrare | riuscito al primo tentativo |
| 6 | Recupera da "uscita senza entrata" | capisce cosa fare |
| 7 | Annulla una timbratura programmata | riuscito prima dell'esecuzione |

### 10.3 Domande post-test

1. Ti è chiaro **quando** è stata registrata la timbratura?
2. La nota automatica ti sembra corretta?
3. Ti fideresti a usarlo ogni giorno?
4. Cosa faresti se non funzionasse?
5. La voce di Alexa è comprensibile?

### 10.4 Criterio di uscita

- 100% dei compiti critici (1, 2, 3) completati senza assistenza.
- SUS score ≥ 75.
- 0 bug bloccanti aperti.
- 0 discrepanze fra orario richiesto e orario registrato nei test E2E.

---

## 11. CI/CD

```yaml
# .github/workflows/ci.yml (estratto)
jobs:
  test:
    steps:
      - run: npm ci
      - run: npm run lint
      - run: npm run typecheck
      - run: npm run test:unit -- --coverage
      - run: npm run test:integration
      - run: npm run test:contract
      - run: npx spectral lint openapi/timbra-api.yaml
      - run: npm run test:alexa
      - run: npx gitleaks detect
      - run: npm audit --audit-level=high
```

Soglie di copertura:

| Area | Minimo |
|---|---|
| `resolvePunch` / note / jitter | 100% |
| Adapter OrangeHRM | 90% |
| API handler | 85% |
| Globale | 80% |

Il 100% sulle regole temporali non è un vezzo: è l'unico modo per dormire la notte quando un job parte alle 3 di notte.

---

## 12. Registro dei difetti noti (da mantenere)

| ID | Descrizione | Stato |
|---|---|---|
| K-01 | La nota di entrata non è modificabile via API v2 | accettato, workaround documentato |
| K-02 | Overlap al minuto su richieste legittime ravvicinate | mitigato da rate limit |
| K-03 | Alexa non supporta PKCE nell'account linking | uso di `client_secret` + `state` |
| K-04 | Pay policy può alterare l'orario | rilettura post-scrittura |

> Questo registro è parte del prodotto: un limite noto e documentato è meglio di un comportamento sorprendente.
