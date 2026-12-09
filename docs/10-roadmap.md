# 10 — Roadmap, rischi e decisioni

---

## 1. Principio guida

Meglio **una timbratura giusta** che dieci funzioni. L'MVP deve coprire entrata, uscita, nota, arretrato e programmato — con audit e idempotenza — prima di qualsiasi estetica.

---

## 2. Fasi

### Fase 0 — Verifica dell'ambiente (1–2 giorni)

| Attività | Output |
|---|---|
| Identificare edizione/versione OrangeHRM | scheda ambiente compilata |
| Verificare disponibilità API v2 (`GET /api/v2/pim/myself`) | esito sì/no |
| Leggere `attendance/configs` | `canUserChangeCurrentTime`, pay policy |
| Verificare IP restriction | requisito di rete |
| Ottenere accesso a istanza di test | credenziali, client OAuth |
| Decidere hosting (UE) e dominio | scelta infrastruttura |

**Blocco**: senza questa fase il resto è congettura. In particolare, se `canUserChangeCurrentTime = false`, il preset "10 minuti fa" richiede una decisione (supervisore/API v1).

### Fase 1 — Fondamenta backend (1 settimana)

- Repo, CI, lint, TypeScript strict.
- PostgreSQL + migrazioni (schema di [db/schema.sql](../db/schema.sql)).
- Fastify + Zod + gestione errori uniforme.
- `/health`, `/me`, logging strutturato, OpenTelemetry.
- Docker compose per lo sviluppo locale.

**Definition of done**: `docker compose up` avvia API + DB, `/health` risponde, i test unitari girano in CI.

### Fase 2 — Integrazione OrangeHRM (1,5 settimane)

- OAuth2 Authorization Code + PKCE, callback, token vault cifrato.
- Refresh serializzato e rotazione.
- Adapter v2: `getMe`, `getConfig`, `getLatest`, `checkOverlap`, `punchIn`, `punchOut`.
- Fixture di contract test dalle risposte reali.
- Adapter v1 (solo se necessario in Fase 0).

**DoD**: linking completo con un utente di test, timbratura reale su istanza di test, token cifrato nel DB.

### Fase 3 — Regole temporali e note (1 settimana)

- `resolvePunch` con tutti i casi di [04-regole-temporali.md](04-regole-temporali.md).
- Composizione note, limite 240, template.
- Idempotenza (`clientRequestId`).
- Test unitari al 100% su queste funzioni.
- Errori azionabili (`OPEN_RECORD_PREVIOUS_DAY`, `NO_OPEN_PUNCH`, …).

**DoD**: la tabella di verità U-01…U-10 è verde; nessuna regressione possibile senza test rosso.

### Fase 4 — Scheduler (1 settimana)

- Worker con claim `FOR UPDATE SKIP LOCKED`.
- Lease, reconciler, retry con backoff.
- Annullamento, esecuzione "late".
- Metriche e runbook.
- Test di crash e di doppio worker.

**DoD**: 1.000 job eseguiti una sola volta, ripresa dopo `SIGKILL` entro 60 s.

### Fase 5 — API completa (1 settimana)

- Tutti gli endpoint di [05-api-backend.md](05-api-backend.md).
- Rate limiting, paginazione, versionamento.
- OpenAPI allineata e validata in CI.
- Test di integrazione G-01…G-20.

**DoD**: la collection `examples/curl.md` funziona end-to-end.

### Fase 6 — PWA (2 settimane)

- Schermata principale: stato + due azioni grandi.
- Preset: "Adesso", "10 minuti fa", "Alle HH:MM".
- Campo nota con contatore caratteri.
- Conferma per le azioni differite.
- Storico semplice, stato dei job, annullamento.
- Deep link per il linking, gestione offline (coda locale).
- Accessibilità WCAG 2.1 AA.

**DoD**: i compiti UAT 1, 2, 3, 7 completati senza assistenza.

### Fase 7 — Skill Alexa (1,5 settimane)

- Interaction model e Lambda.
- Account linking (Timbra come provider OAuth).
- Dialogo "quando?", conferme, gestione errori.
- Card e speech design.
- Test harness + test su dispositivo reale.

**DoD**: le conversazioni di §8 di [07-alexa-skill.md](07-alexa-skill.md) funzionano su Echo reale.

### Fase 8 — Hardening e certificazione (1 settimana)

- Penetration test di base, fix.
- Privacy policy, DPA, informativa.
- Runbook incidenti, backup/restore.
- Submission Alexa e risposta alla review.

**DoD**: skill in stato "Live" o "In review", checklist di [08-sicurezza-privacy.md](08-sicurezza-privacy.md#10-checklist-di-rilascio) completa.

### Fase 9 — Pilota (2 settimane)

- 10–20 dipendenti volontari.
- Metriche: success rate, tempo medio, errori.
- Raccolta feedback, fix rapidi.
- Decisione go/no-go per l'estensione.

**DoD**: 0 discrepanze orario richiesto/registrato, 0 doppioni, SUS ≥ 75.

### Fase 10 — Estensione (continuativa)

- Console HR (correzioni, report arretrati).
- Notifiche proattive Alexa.
- Nota vocale.
- Multitenancy, se serve.
- App nativa, se la PWA non basta.

---

## 3. Cronoprogramma indicativo

```mermaid
gantt
  title Timbra — piano indicativo
  dateFormat  YYYY-MM-DD
  axisFormat  %d/%m
  section Fondamenta
  Fase 0 Ambiente        :f0, 2026-11-10, 2d
  Fase 1 Backend base    :f1, after f0, 7d
  section Integrazione
  Fase 2 OrangeHRM       :f2, after f1, 10d
  Fase 3 Regole tempo    :f3, after f2, 7d
  Fase 4 Scheduler       :f4, after f3, 7d
  Fase 5 API completa    :f5, after f4, 7d
  section Client
  Fase 6 PWA             :f6, after f5, 14d
  Fase 7 Alexa           :f7, after f5, 11d
  section Rilascio
  Fase 8 Hardening       :f8, after f6, 7d
  Fase 9 Pilota          :f9, after f8, 14d
  Fase 10 Estensione     :f10, after f9, 30d
```

Totale indicativo: **~10 settimane** per MVP + pilota, con 1 sviluppatore full-stack e supporto HR part-time. Le fasi 6 e 7 possono procedere in parallelo.

---

## 4. Stime per attività

| Attività | Giorni/uomo | Rischio |
|---|---|---|
| Verifica ambiente | 1–2 | alto (blocca tutto) |
| Backend base | 5 | basso |
| OAuth linking + vault | 4 | medio |
| Adapter v2 | 5 | medio |
| Adapter v1 | 4 | alto (se necessario) |
| Regole temporali | 5 | basso (ma zero margine) |
| Scheduler | 5 | medio |
| API completa | 5 | basso |
| PWA | 10 | medio |
| Alexa | 8 | medio-alto (certificazione) |
| Hardening | 5 | medio |
| Pilota | 10 (calendar) | — |

---

## 5. Rischi

| ID | Rischio | Prob. | Impatto | Mitigazione |
|---|---|---|---|---|
| R-01 | `canUserChangeCurrentTime = false` | media | alto | Fase 0; fallback su v1 o approvazione HR |
| R-02 | Istanza OrangeHRM senza API v2 | media | alto | adapter v1; verificare prima |
| R-03 | IP restriction non nota | media | medio | NAT gateway con IP statici |
| R-04 | Pay policy altera gli orari | media | alto | rilettura post-scrittura, test E2E |
| R-05 | Refresh token invalidato da refresh concorrenti | bassa | alto | lock per utente, test di concorrenza |
| R-06 | Doppia timbratura in produzione | bassa | **molto alto** | idempotenza a 3 livelli, crash test |
| R-07 | Certificazione Alexa respinta | media | medio | seguire checklist, test su device |
| R-08 | Timeout Alexa su OrangeHRM lento | media | medio | risposta asincrona + card |
| R-09 | GDPR: note con dati sensibili | media | alto | limite caratteri, informativa, cifratura |
| R-10 | Dipendenti non adottano l'app | media | medio | UX 2 tap, pilota, feedback |
| R-11 | Cambio API OrangeHRM | bassa | medio | contract test con fixture |
| R-12 | Scheduler fermo in silenzio | bassa | alto | allarme su `job_pending_age` |

### 5.1 Rischio R-06 in dettaglio

È l'unico rischio che può causare un danno **legale/lavoristico** (contestazione delle ore). Per questo:

- il vincolo `(employee_link_id, client_request_id)` è nel DB, non nel codice;
- l'effetto viene verificato prima della scrittura;
- il test di crash è in CI, non manuale;
- un doppione è trattato come **incidente**, con post-mortem.

---

## 6. Decisioni da prendere (con raccomandazione)

| # | Decisione | Opzioni | Raccomandazione |
|---|---|---|---|
| D-01 | Edizione OrangeHRM | Starter / Enterprise | verificare in Fase 0 |
| D-02 | API | v2 / v1 | v2 se disponibile |
| D-03 | Hosting | Cloud UE / on-prem | cloud UE, IP statici |
| D-04 | App | PWA / React Native | PWA per MVP |
| D-05 | Scheduler | DB polling / Redis / SQS | DB polling |
| D-06 | Note arretrate | obbligatorie / opzionali | obbligatorie |
| D-07 | Limite arretrato | 60 min / 24 h | 24 h configurabile, default 24 h |
| D-08 | Conferma Alexa | sempre / solo differite | solo differite |
| D-09 | Notifiche proattive | sì / no | no in MVP |
| D-10 | Multitenancy | sì / no | no in MVP, schema predisposto |
| D-11 | Correzione note entrata | UI HR / v1 / no | UI HR in MVP |
| D-12 | Lingua | solo IT / IT+EN | solo IT in MVP |

---

## 7. Domande aperte (da girare a HR/IT)

1. Quale versione esatta di OrangeHRM è in uso e chi la amministra?
2. `canUserChangeCurrentTime` è attivo? Per tutti o per reparto?
3. Esiste una pay policy di arrotondamento? Di quanto?
4. Le timbrature richiedono selfie o geolocalizzazione?
5. È attiva la restrizione IP? Quali IP sono ammessi?
6. Chi può correggere le timbrature e con quale procedura?
7. Quante ore di arretrato sono ammesse dalla policy interna?
8. Le note sono lette dall'HR? Con quale frequenza?
9. Esiste già un'infrastruttura AWS o si parte da zero?
10. Qual è il periodo di conservazione delle presenze?
11. Servono integrazioni con la payroll?
12. Chi approva la pubblicazione della skill Alexa (marchio, privacy)?

---

## 8. Metriche di successo

| Metrica | Target MVP | Target a 3 mesi |
|---|---|---|
| Timbrature tramite Timbra / totali | ≥ 30% | ≥ 80% |
| Success rate `POST /v1/punches` | ≥ 99% | ≥ 99,5% |
| Doppioni | 0 | 0 |
| Discrepanze orario richiesto/registrato | 0 | 0 |
| Tempo medio timbratura in app | < 15 s | < 8 s |
| Utilizzo Alexa fra gli utenti skill | — | ≥ 40% |
| Ticket HR per timbrature mancanti | −30% | −60% |
| SUS score | ≥ 75 | ≥ 80 |

---

## 9. Definition of Done (MVP)

- [x] Entrata e uscita funzionano da app verso OrangeHRM
- [x] Statistiche della giornata nel cruscotto (ore totali oggi, tempo trascorso sul turno, durata e orari dell'ultima pausa)
- [x] Nota registrata solo se esplicitamente presente (nessun testo automatico forzato; tasto helper per pulizia)
- [x] "10 minuti fa" propone la nota orario calcolata
- [x] "Alle HH:MM" schedula con jitter ed esegue alla scadenza
- [x] Annullamento timbratura programmata funzionante
- [x] Errori azionabili e dettagliati in italiano
- [x] Collaudo live su istanza reale OrangeHRM v2 eseguito con successo
- [x] Skill Alexa (it-IT) completa di Interaction Model, Lambda Handler (Alexa-hosted Node.js) e guida di attivazione
- [x] Pubblicazione su Windows Server 2022 (IIS 10) con Reverse Proxy ARR + URL Rewrite completata e verificata con successo
- [ ] Test finale integrazione Alexa su endpoint pubblico HTTPS (`https://arrivatest.gussrl.it`)
- [ ] Pilota esteso con gli altri utenti aziendali

---

## 10. Prossimo passo concreto

Il repository contiene la documentazione completa. Il passo successivo è lo **scaffold del backend**:

```text
backend/
  src/
    server.ts
    config.ts
    db/
      client.ts
      migrations/
    domain/
      time/resolve-punch.ts        ← Fase 3, con test
      note/build-note.ts           ← Fase 3, con test
      punch/punch-service.ts
    ohr/
      adapter.ts
      v2-adapter.ts
      token-store.ts
    routes/
      punches.ts
      status.ts
      me.ts
    worker/
      scheduler.ts
      job-runner.ts
  test/
    unit/
    integration/
    contract/fixtures/
```

Ordine consigliato: `resolve-punch.ts` + test → adapter v2 con fixture → API → worker → PWA → Alexa. Le regole temporali vengono prima perché tutto il resto le consuma.
