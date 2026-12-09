# Timbra

App per timbrare **entrata/uscita su OrangeHRM** con **nota**, timbrature **arretrate** e **programmate**, più una **skill Alexa in italiano**.

> Questo repository contiene l'applicazione completa:
> - **Backend Fastify & TypeScript** (`backend/`): API di rilevazione presenze, sessione diretta OrangeHRM con curl/Wireguard, scheduler attivo con jitter e statistiche giornaliere.
> - **Frontend PWA React 18 & Vite** (`frontend/`): UI reattiva con preset rapidi, cruscotto con ore totali odierne, timer turno e calcolo pause.
> - **Skill Alexa it-IT** (`alexa/`): Interaction Model, package AWS Lambda / Alexa-Hosted Node.js (`alexa/lambda/`) e [guida rapida di installazione](docs/08-guida-installazione-alexa.md).

---

## 1. Obiettivo

Fornire un modo rapido e verificabile per timbrare, anche quando la timbratura non avviene "adesso":

| Comando / azione | Ora attuale | Comportamento |
|---|---|---|
| `Timbra entrata adesso` | qualsiasi | Timbra **ora** (data/ora correnti). |
| `Timbra entrata 10 minuti fa` | qualsiasi | Timbra con orario **now − 10 min** e aggiunge una nota che riporta l'orario calcolato. |
| `Timbra uscita alle 15:00` | prima delle 15:00 | **Schedula** il job alle 15:00 con jitter casuale **±20 s**. |
| `Timbra uscita alle 15:00` | dopo le 15:00 | Timbra **subito** e aggiunge la nota `ore 15:00`. |
| `Alexa, timbra entrata adesso` | qualsiasi | Timbra subito, risposta vocale di conferma. |
| `Alexa, timbra entrata` | qualsiasi | Chiede **“A che ora?”** → `Adesso`, `tra X minuti`, `alle HH`. |

La nota è parte del requisito, non un extra: serve a **giustificare** una timbratura arretrata, programmata o tardiva, sia verso il reparto HR sia in fase di audit.

---

## 2. Perché serve un backend (e non solo l'app)

OrangeHRM espone le API di presenza, ma **non** offre:

- scheduling con jitter e retry;
- note automatiche con l'orario "voluto";
- una voce unica per app + Alexa;
- idempotenza (evitare doppie timbrature se l'utente ripete il comando);
- correzione assistita degli errori (timbratura aperta dal giorno prima, overlap, ecc.).

Il backend **Timbra API** fa da orchestratore tra i client (app, Alexa) e OrangeHRM.

```mermaid
flowchart LR
  subgraph Client
    APP[App / PWA]
    ALX[Alexa Skill it-IT]
  end
  subgraph Timbra
    API[Timbra API]
    SCH[Scheduler / Worker]
    DB[(PostgreSQL)]
  end
  OHR[OrangeHRM<br/>REST API v2]
  APP -->|HTTPS + JWT| API
  ALX -->|HTTPS + Account Linking| API
  API --> DB
  API -->|OAuth2 Bearer| OHR
  SCH --> DB
  SCH -->|OAuth2 Bearer| OHR
```

---

## 3. Struttura della documentazione

| File | Contenuto |
|---|---|
| [docs/01-requisiti.md](docs/01-requisiti.md) | Obiettivi, casi d'uso, criteri di accettazione, glossario |
| [docs/02-architettura.md](docs/02-architettura.md) | Componenti, flussi, stack consigliato, configurazione |
| [docs/03-orangehrm-api.md](docs/03-orangehrm-api.md) | Autenticazione, endpoint, payload, errori, limiti, differenze v1/v2 |
| [docs/04-regole-temporali.md](docs/04-regole-temporali.md) | Come si calcola l'orario, jitter, note, casi limite, DST |
| [docs/05-api-backend.md](docs/05-api-backend.md) | Contratto REST di Timbra API (app + Alexa) |
| [docs/06-scheduler.md](docs/06-scheduler.md) | Job, idempotenza, retry, osservabilità, runbook |
| [docs/07-alexa-skill.md](docs/07-alexa-skill.md) | Interaction model, dialog, account linking, Lambda |
| [docs/08-guida-installazione-alexa.md](docs/08-guida-installazione-alexa.md) | Guida rapida installazione e attivazione Skill Alexa su Echo |
| [docs/08-sicurezza-privacy.md](docs/08-sicurezza-privacy.md) | Token, cifratura, audit, GDPR, minacce |
| [docs/09-test-e-collaudo.md](docs/09-test-e-collaudo.md) | Strategia di test, matrice casi, UAT |
| [docs/10-roadmap.md](docs/10-roadmap.md) | Fasi, stime, rischi, domande aperte |
| [docs/11-pubblicazione-iis.md](docs/11-pubblicazione-iis.md) | Guida alla pubblicazione e configurazione su IIS (Windows Server 2022) |
| [openapi/timbra-api.yaml](openapi/timbra-api.yaml) | Specifica OpenAPI 3.0.3 del backend |
| [alexa/interaction-model.it-IT.json](alexa/interaction-model.it-IT.json) | Interaction model pronto da importare |
| [db/schema.sql](db/schema.sql) | Schema PostgreSQL |
| [examples/curl.md](examples/curl.md) | Esempi `curl` verso OrangeHRM e Timbra API |

---

## 4. Fonti OrangeHRM

- Documentazione ufficiale (la pagina indicata): <https://help.orangehrm.com/hc/en-us/categories/900000147946-API-Documentation>
  → rimanda a <https://api.orangehrm.com/> (API legacy v1, client credentials).
- Documentazione **OrangeHRM Starter REST API v2**: <https://api-starter-orangehrm.readme.io/>
  → base URL `https://{host}/web/index.php`, endpoint `/api/v2/...`, OAuth2 Authorization Code + PKCE.
- Codice sorgente (comportamento effettivo): <https://github.com/orangehrm/orangehrm/tree/main/src/plugins/orangehrmAttendancePlugin/Api>

> ⚠️ Le due generazioni di API convivono. Prima di implementare va verificata **edizione e versione** dell'istanza OrangeHRM: vedi [matrice di compatibilità](docs/03-orangehrm-api.md#1-quale-api-usare).

---

## 5. Stato del progetto

- [x] Analisi API OrangeHRM (v1 e v2)
- [x] Requisiti e regole temporali
- [x] Architettura e contratto API
- [x] Interaction model Alexa (`alexa/interaction-model.it-IT.json`)
- [x] Schema database e piano di test (`db/schema.sql`)
- [x] Backend Fastify + TypeScript (`backend/`)
  - Fastify 5 + Zod + Vitest (22 test unitari superati)
  - Adapter OrangeHRM v2 con gestione sessione web / CSRF e OAuth
  - Motore di scheduling in-memory attivo (jitter ±20s)
  - Endpoint `/v1/attendance/status`, `/v1/attendance/punch`, `/v1/attendance/jobs/:id`
- [x] App Web Mobile / PWA (`frontend/`)
  - React 18 + Vite + TailwindCSS + Lucide Icons
  - Badge stato turno in tempo reale da OrangeHRM
  - Preset rapidi: Adesso, 10 min fa, Tra 10 min, Alle HH:MM
  - Note esplicite: suggerite dai preset, modificabili o cancellabili con tasto helper rapido (scopetta / X)
  - Gestione timbrature schedulate con annullamento
- [x] Collaudo live su istanza reale OrangeHRM 5.x (`hr.gussrl.it`)
  - Timbratura entrata immediata: testata con successo ✅
  - Timbratura uscita (`PUT /api/v2/attendance/records`): testata con successo ✅
  - Timbratura programmata nel futuro (con variazione jitter): testata con successo ✅
- [ ] Deploy containerizzato / cloud (Docker Compose)
- [ ] Skill Alexa (Lambda ASK SDK v2) collegata al backend
