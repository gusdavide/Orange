# 08 — Sicurezza e privacy

Una timbratura dice **dove sei stato e quando**: è un dato personale, in alcuni contesti anche un dato che riguarda il rapporto di lavoro. Il sistema va progettato assumendo che il token sia la cosa più preziosa che conserviamo.

---

## 1. Superficie di rischio

```mermaid
flowchart TB
  subgraph Esterno
    APP[App / PWA]
    ALX[Alexa]
  end
  subgraph Timbra
    API[Timbra API]
    DB[(PostgreSQL)]
    KMS[KMS / Secrets Manager]
    LOG[Log & metriche]
  end
  OHR[OrangeHRM]
  ATT[Attaccante]
  ATT -.->|token rubato| API
  ATT -.->|SQL injection| DB
  ATT -.->|log esposti| LOG
  ATT -.->|phishing linking| APP
  API --> DB
  API --> KMS
  API --> OHR
```

| Asset | Impatto se compromesso |
|---|---|
| Refresh token OrangeHRM | timbrature a nome del dipendente, accesso ad altri dati HR |
| Token Timbra (app/Alexa) | timbrature non autorizzate |
| `client_secret` OAuth | linking malevolo, impersonificazione |
| Chiave di cifratura (`TOKEN_ENC_KEY`) | decifratura di tutti i token |
| DB | storico presenze di tutti i dipendenti |
| Log | correlazione orari/persone, dati personali |
| Note libere | possono contenere dati sanitari o sindacali (categorie particolari) |

---

## 2. Autenticazione e autorizzazione

### 2.1 Token Timbra (JWT)

```
alg: EdDSA (Ed25519) o ES256
iss: https://api.timbra.example
sub: lnk_...            (employee_link_id)
aud: timbra-api
exp: 15 min
iat, jti
scope: ["punch:write", "status:read"]
tz: Europe/Rome
```

| Regola | Motivo |
|---|---|
| Durata 15 min | riduce la finestra di abuso |
| Refresh token opaco, 30 giorni, **rotante** | revoca puntuale |
| `jti` salvato per revoca immediata | logout, incidente |
| Chiavi asimmetriche, `kid` in header | rotazione senza downtime |
| Nessun dato sensibile nel payload | il JWT è leggibile dal client |
| Verifica `aud`, `iss`, `exp`, `nbf` | evita replay cross-service |

Non si usa `localStorage` per il refresh token nella PWA: si usa **cookie `HttpOnly; Secure; SameSite=Lax`** con path dedicato `/v1/auth/token`.

### 2.2 Scope

| Scope | Consente |
|---|---|
| `punch:write` | `POST /v1/punches`, `POST /v1/punches/{id}/cancel` |
| `status:read` | `GET /v1/status`, `GET /v1/records` |
| `profile:read` | `GET /v1/me` |
| `admin:read` / `admin:write` | console HR (fuori MVP) |

La skill Alexa riceve **solo** `punch:write status:read`. Se un giorno la skill viene compromessa, non può leggere lo storico completo né modificare il profilo.

### 2.3 Autorizzazione per risorsa

Regola unica: **ogni query parte da `employee_link_id` preso dal token**, mai da un id nel body o nel path.

```sql
select * from punch_request
where id = $1 and employee_link_id = $2;
```

Un `404` (non `403`) quando la risorsa esiste ma non è dell'utente: non si rivela l'esistenza.

### 2.4 Alexa

- `applicationId` verificato a ogni richiesta (la Lambda rifiuta skill diverse).
- `accessToken` obbligatorio; nessun fallback su "utente demo".
- `userId` Alexa salvato **hash** per correlare le sessioni, non per identificare la persona.
- Account linking: PKCE non disponibile nel flusso Alexa → si usa `client_secret` + `state` firmato, con redirect URI esatto.

---

## 3. Cifratura

### 3.1 Dati a riposo

| Dato | Trattamento |
|---|---|
| `refresh_token` OrangeHRM | AES-256-GCM, chiave in KMS/Secrets Manager, envelope |
| `client_secret` OAuth | solo in Secrets Manager, mai nel DB |
| Note delle timbrature | cifratura a livello di colonna (AES-256-GCM) se richiesta dal DPO |
| Email / identificativi | cifratura del volume del DB |
| Backup | cifrati, stessa chiave o chiave dedicata |

Formato del ciphertext:

```
v1:<keyId>:<base64(nonce)>:<base64(ciphertext)>:<base64(tag)>
```

Il prefisso `v1` e il `keyId` permettono la rotazione senza migrazione distruttiva: si decifra con la chiave vecchia e si ricifra con la nuova in background.

### 3.2 Dati in transito

- TLS 1.2+ ovunque, HSTS con `max-age=31536000; includeSubDomains`.
- TLS pinning verso OrangeHRM? Sconsigliato (rompe la rotazione dei certificati). Si usa verifica standard + monitoraggio della catena.
- Nessun dato sensibile in query string (finisce nei log dei proxy).

### 3.3 Rotazione delle chiavi

| Chiave | Frequenza | Procedura |
|---|---|---|
| `TOKEN_ENC_KEY` | 12 mesi o su incidente | nuova versione in KMS, ricifratura lazy |
| JWT signing key | 6 mesi | doppio `kid` durante la transizione |
| `client_secret` OAuth | 12 mesi | doppia registrazione client, switch, revoca |
| Credenziali DB | 90 giorni | gestite dal provider |

---

## 4. Sicurezza dell'integrazione OrangeHRM

1. **Mai credenziali dell'utente**: solo OAuth2 con consenso.
2. **Refresh serializzato**: due refresh concorrenti invalidano il token (rotazione). Lock per `employee_link_id`.
3. **Scope minimo**: il client OAuth OrangeHRM deve poter fare solo ciò che serve (presence, PIM self).
4. **Revoca**: se l'utente cambia password o revoca il consenso, Timbra riceve `invalid_grant` → link `EXPIRED`, notifica.
5. **IP whitelist**: se OrangeHRM la richiede, Timbra esce da IP statici (NAT gateway) e li documenta.
6. **Nessuna chiamata "admin"**: Timbra non usa un account amministratore per timbrare per conto di altri.

---

## 5. Minacce e contromisure (STRIDE)

| Minaccia | Scenario | Contromisura |
|---|---|---|
| **Spoofing** | token Timbra rubato | durata breve, binding al dispositivo, revoca `jti`, anomaly detection |
| **Tampering** | body modificato in transito | TLS, firma JWT, validazione Zod |
| **Repudiation** | "non ho timbrato io" | audit immutabile con IP, user agent, source, request id |
| **Information disclosure** | errore che rivela dati altrui | 404 uniforme, messaggi generici, log senza PII |
| **DoS** | flood su `/v1/punches` | rate limit per utente/IP, quota OrangeHRM, circuit breaker |
| **Elevation of privilege** | `employee_link_id` nel body | mai accettato dal client; sempre dal token |
| **Replay** | richiesta ripetuta | `clientRequestId` + `jti` + finestra temporale |
| **SSRF** | URL OrangeHRM controllato dall'utente | base URL solo da configurazione server |
| **Injection** | nota con payload | query parametrizzate, escaping in output, limite lunghezza |
| **Supply chain** | dipendenza compromessa | lockfile, `npm audit` in CI, SBOM, no postinstall arbitrari |

### 5.1 Attacco specifico: "timbra per me"

Scenario: un collega ottiene il telefono sbloccato e timbra l'uscita.

Contromisure:

- biometria/`passkey` per le operazioni di timbratura (opt-in);
- notifica push a ogni timbratura ("Uscita registrata alle 17:05 — non sei tu?");
- possibilità di annullare entro 5 minuti (con nota);
- audit con `source` e device id.

### 5.2 Attacco specifico: abuso dell'arretrato

Scenario: timbrare 8 ore "dieci minuti fa" per gonfiare le ore.

Contromisure:

- `MAX_BACKDATE_MINUTES` basso (default 1440, ma configurabile a 60);
- nota **obbligatoria** e visibile all'HR;
- report periodico delle timbrature arretrate per dipendente;
- limite giornaliero di timbrature arretrate.

### 5.3 Attacco specifico: scheduling come arma

Scenario: creare 10.000 job per bloccare lo scheduler.

Contromisure:

- max 5 job `PENDING` per utente;
- `MAX_SCHEDULE_DAYS = 7`;
- rate limit su `POST /v1/punches`;
- quota globale e allarme su crescita anomala.

---

## 6. Audit

### 6.1 Cosa si registra

| Evento | Dati |
|---|---|
| `link.created` / `link.revoked` | utente, timestamp, IP |
| `token.refreshed` / `token.refresh_failed` | utente, esito, motivo |
| `punch.requested` | azione, `when`, note (hash se cifrate), source |
| `punch.scheduled` | `targetAt`, `runAt`, jitter |
| `punch.executed` | record id, orario effettivo, durata, tentativo |
| `punch.failed` | codice, dettaglio, retry |
| `punch.canceled` | motivo |
| `record.fixed` | prima/dopo |
| `admin.action` | chi, cosa, perché |

### 6.2 Proprietà

- **Append-only**: tabella `audit_event` senza `UPDATE`/`DELETE` (revocati all'app).
- **Hash chain**: ogni evento contiene `prev_hash` e `hash`, così una manomissione è rilevabile.
- **Retention**: 24 mesi (configurabile); oltre, archiviazione su storage immutabile (object lock).
- **Accesso**: solo HR/admin, con log dell'accesso stesso.

```sql
create table audit_event (
  id           bigint generated always as identity primary key,
  occurred_at  timestamptz not null default now(),
  actor_type   text not null,          -- EMPLOYEE | SYSTEM | ADMIN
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
```

> `detail` non deve contenere token. Le note possono contenere categorie particolari: valutare cifratura o esclusione.

---

## 7. Privacy (GDPR)

### 7.1 Ruoli

| Soggetto | Ruolo |
|---|---|
| Azienda (titolare) | decide finalità e mezzi |
| Fornitore Timbra | responsabile del trattamento (art. 28) |
| OrangeHRM | sistema del titolare (o fornitore) |
| Amazon (Alexa) | responsabile per la parte vocale |

Serve un **DPA** con il fornitore e una valutazione d'impatto (DPIA) se il trattamento è sistematico e su larga scala — la timbratura lo è.

### 7.2 Base giuridica

- Esecuzione del contratto di lavoro / obblighi del datore (art. 6.1.b/c).
- **Non** consenso, salvo per funzioni opzionali (es. geolocalizzazione, selfie).
- Le note libere possono contenere dati particolari (art. 9): vanno trattate con cautela e con informativa specifica.

### 7.3 Minimizzazione

| Dato | Necessario? | Nota |
|---|---|---|
| `empNumber` | sì | chiave tecnica |
| Orari | sì | oggetto del servizio |
| Note | sì (requisito) | limite 240 char, nessun campo libero illimitato |
| Geolocalizzazione | **no** in MVP | non richiesta, non raccolta |
| Selfie | **no** in MVP | non richiesta |
| Contatti | solo email per notifiche | opt-in |
| Voce | gestita da Alexa, non registrata da Timbra | dichiarare nell'informativa |

### 7.4 Diritti dell'interessato

| Diritto | Come si esercita |
|---|---|
| Accesso | `GET /v1/records` + export JSON/CSV |
| Rettifica | correzione su OrangeHRM (fonte di verità) |
| Cancellazione | richiesta all'HR; Timbra cancella log e cache, OrangeHRM applica la sua policy |
| Portabilità | export strutturato |
| Opposizione | disattivazione della skill/app |
| Limitazione | sospensione del link |

### 7.5 Retention

| Dato | Retention |
|---|---|
| Timbrature | secondo policy HR (OrangeHRM) |
| `punch_request` / `punch_job` | 24 mesi |
| `audit_event` | 24 mesi |
| Log applicativi | 90 giorni (senza PII) |
| Token | fino a revoca o scadenza |
| Backup | 30 giorni |

### 7.6 Trasferimenti extra-UE

- Hosting UE (es. `eu-west-1`, `eu-south-1`).
- Alexa: Amazon può trattare dati negli USA → clausole contrattuali standard, informativa.
- OrangeHRM: se cloud, verificare la regione.

### 7.7 Informativa (estratto da adattare)

> Il servizio Timbra registra entrata e uscita sul sistema di presenza aziendale (OrangeHRM) e conserva le note che scegli di inserire. I dati sono trattati per adempiere agli obblighi del rapporto di lavoro, conservati per il periodo previsto dalla policy aziendale e accessibili al personale HR autorizzato. Puoi esercitare i tuoi diritti scrivendo a `privacy@example.com`. Se usi la skill Alexa, la tua richiesta vocale è gestita da Amazon secondo la sua informativa; Timbra riceve solo l'azione e l'orario.

---

## 8. Sicurezza applicativa

### 8.1 Validazione

- Ogni input validato con **Zod** prima di toccare il DB.
- Limiti espliciti: `note ≤ 240`, `minutes` in `[-1440, 10080]`, `time` con regex `^([01]\d|2[0-3]):[0-5]\d$`.
- Nessun `any` nel percorso di input.
- Rifiuto di campi sconosciuti (`.strict()`) per evitare mass assignment.

### 8.2 SQL

- Query parametrizzate o query builder tipizzato (Drizzle/Kysely).
- Nessuna concatenazione di stringhe.
- Utente DB applicativo con permessi minimi (no `DROP`, no `SUPERUSER`).

### 8.3 Output

- Errori **mai** con stack trace in produzione.
- `X-Content-Type-Options: nosniff`, `Content-Security-Policy` restrittiva per la PWA.
- CORS: solo origini note, nessun `*` con credenziali.

### 8.4 Dipendenze

- Lockfile committato, `npm ci` in CI.
- `npm audit` + Dependabot/Renovate.
- SBOM (CycloneDX) a ogni release.
- Nessuna dipendenza con `postinstall` non ispezionato.

### 8.5 Segreti

| Regola | |
|---|---|
| Mai in git | `.env` in `.gitignore`, secret scanning attivo |
| Mai nei log | redazione di `authorization`, `refresh_token`, `code` |
| Mai nel client | nessun segreto nella PWA |
| Rotazione | come §3.3 |
| Accesso | least privilege, audit degli accessi |

---

## 9. Sicurezza operativa

| Controllo | Implementazione |
|---|---|
| Hardening container | immagine distroless, utente non root, filesystem read-only |
| Network policy | worker senza ingress; API solo da LB |
| WAF | rate limit, geolocalizzazione opzionale |
| Backup | giornaliero, restore testato trimestrale |
| Incident response | runbook, contatti, tempi di notifica (72 h GDPR) |
| Monitoraggio | alert su 401/403/429 anomali, picchi di job, errori di decifratura |
| Accesso produzione | SSO + MFA, nessun accesso diretto al DB se non break-glass |

---

## 10. Checklist di rilascio

- [ ] Nessun segreto nel repository (`gitleaks` in CI)
- [ ] TLS valido e HSTS attivo
- [ ] Token cifrati e chiave in KMS
- [ ] Refresh serializzato (test di concorrenza)
- [ ] `clientRequestId` unique constraint attivo
- [ ] Rate limit verificato
- [ ] Penetration test di base (OWASP Top 10)
- [ ] Log senza PII (revisione manuale di un campione)
- [ ] Informativa privacy pubblicata e linkata da app e skill
- [ ] DPA firmato con il fornitore
- [ ] Procedura di revoca testata (link, token, skill)
- [ ] Runbook incidenti aggiornato
- [ ] Backup e restore provati
