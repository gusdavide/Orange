# 01 — Requisiti

## 1. Obiettivo e perimetro

Timbra consente a un dipendente di **registrare entrata e uscita** su OrangeHRM, aggiungendo una **nota** che spieghi eventuali scostamenti dall'orario reale.

Il sistema deve coprire tre modalità:

1. **Ora** — timbratura immediata.
2. **Arretrata** — timbratura con orario nel passato (`now − N minuti`).
3. **Programmata** — timbratura eseguita a un orario futuro, con jitter casuale di **±20 secondi**.

La stessa logica è esposta da una **skill Alexa it-IT** con dialogo guidato.

### Dentro il perimetro (MVP)

- Timbratura entrata/uscita con nota (max 250 caratteri lato OrangeHRM).
- Preset "10 minuti fa" e "alle HH:MM".
- Scheduling con jitter, retry e idempotenza.
- Stato corrente (dentro/fuori, eventuale record aperto).
- Skill Alexa: `timbra entrata/uscita`, `adesso`, `tra X minuti`, `alle HH`.
- Correzione guidata degli errori più comuni (uscita senza entrata, record aperto di un altro giorno, overlap).
- Audit di ogni operazione.

### Fuori dal perimetro (MVP)

- Gestione ferie, permessi, timesheet, progetti.
- Modifica massiva delle timbrature.
- Turni, straordinari e policy retributive (OrangeHRM resta la fonte di verità).
- Riconoscimento vocale di nomi di colleghi o timbratura per conto terzi.
- App native iOS/Android distribuite sugli store (si parte da PWA; vedi roadmap).

---

## 2. Personas

| Persona | Bisogno |
|---|---|
| **Dipendente (ESS)** | Timbrare in 2 tap, anche "in ritardo" o "in anticipo", senza chiamare l'HR. |
| **Dipendente smart-working** | Timbrare da casa, con nota che motivi l'orario. |
| **Supervisore** | Verificare che le timbrature del team siano coerenti; correggere errori. |
| **HR / Amministratore** | Avere note chiare, tracciabilità e nessuna timbratura duplicata. |
| **Utente Alexa** | Timbrare a voce mentre si prepara a uscire o appena arrivato. |

---

## 3. Requisiti funzionali

| ID | Requisito | Priorità |
|---|---|---|
| RF-01 | Timbrare entrata con l'orario corrente | Must |
| RF-02 | Timbrare uscita con l'orario corrente | Must |
| RF-03 | Aggiungere/modificare una nota alla timbratura | Must |
| RF-04 | Timbrare con orario arretrato (`now − N minuti`) e nota automatica | Must |
| RF-05 | Programmare una timbratura a un orario futuro (stesso giorno) con jitter ±20 s | Must |
| RF-06 | Se l'orario richiesto è già passato (oltre la tolleranza), timbrare subito con nota `ore HH:MM` | Must |
| RF-07 | Mostrare lo stato corrente (ultima timbratura, record aperto) | Must |
| RF-08 | Annullare una timbratura programmata non ancora eseguita | Must |
| RF-09 | Impedire doppie timbrature per lo stesso comando (idempotenza) | Must |
| RF-10 | Rilevare e gestire overlap / record aperto / uscita senza entrata | Must |
| RF-11 | Skill Alexa con dialogo `entrata/uscita` + `quando` | Must |
| RF-12 | Account linking Alexa ↔ Timbra ↔ OrangeHRM | Must |
| RF-13 | Notifica esito timbratura programmata (push o Alexa) | Should |
| RF-14 | Storico timbrature con note | Should |
| RF-15 | Preferenze: azione predefinita, fuso orario, template note | Could |

---

## 4. Casi d'uso e criteri di accettazione

Formato: **Dato** (contesto) / **Quando** (azione) / **Allora** (esito atteso).

### CU-01 — Timbra entrata adesso

- **Dato** un dipendente collegato, senza record aperti, con `canUserChangeCurrentTime` indifferente
- **Quando** invia `Timbra entrata adesso`
- **Allora**
  - viene creata una timbratura di entrata con data/ora locale correnti;
  - la nota utente (se presente) è salvata;
  - la risposta contiene l'orario registrato e lo stato `IN`;
  - nessun job viene creato.

### CU-02 — Timbra uscita adesso

- **Dato** un dipendente con un record aperto (`PUNCHED_IN`)
- **Quando** invia `Timbra uscita adesso`
- **Allora** il record aperto viene chiuso con l'orario corrente; stato `OUT`.
- **Errore** se non esiste un record aperto → `409 NO_OPEN_PUNCH` con messaggio azionabile ("Prima timbra l'entrata").

### CU-03 — Timbra 10 minuti fa

- **Dato** un dipendente con `canUserChangeCurrentTime = true`, ora locale `09:00`
- **Quando** invia `Timbra entrata 10 minuti fa`
- **Allora**
  - la timbratura viene registrata alle `08:50` (data locale corretta, anche a cavallo di mezzanotte);
  - la nota contiene l'orario calcolato, es. `Timbratura arretrata: 08:50 (09:00 − 10 min)`;
  - la risposta espone `mode = BACKDATED` e `targetAt = 08:50`.
- **Errore** se `canUserChangeCurrentTime = false` → `422 BACKDATING_NOT_ALLOWED`, con spiegazione e alternativa (chiedere al supervisore).

### CU-04 — Timbra alle 15:00 (adesso sono le 14:20)

- **Dato** ora locale `14:20`, fuso `Europe/Rome`
- **Quando** invia `Timbra uscita alle 15:00`
- **Allora**
  - viene creato un job `SCHEDULED` con `targetAt = 15:00:00`;
  - `runAt = 15:00:00 + U(−20, +20) s`;
  - la risposta è `202` con `scheduledFor` e `jitterSeconds`;
  - alla scadenza viene eseguita **una sola** chiamata a OrangeHRM;
  - la nota contiene `Timbratura programmata per le 15:00`.

### CU-05 — Timbra alle 15:00 (adesso sono le 15:10)

- **Dato** ora locale `15:10`
- **Quando** invia `Timbra uscita alle 15:00`
- **Allora**
  - la timbratura viene eseguita **subito** (non schedulata);
  - la nota contiene esattamente `ore 15:00` (più eventuale nota utente);
  - la risposta espone `mode = LATE` e `requestedFor = 15:00`, `executedAt = 15:10`.

### CU-06 — Timbra alle 15:00 (adesso sono le 14:59:30)

- **Dato** ora locale `14:59:30`, target fra 30 secondi
- **Quando** invia `Timbra uscita alle 15:00`
- **Allora** la timbratura è immediata (lead time minimo non raggiunto), con nota `ore 15:00`; nessun job creato.
  *(Motivazione: non ha senso creare un job per 30 secondi; si evita il rischio di esecuzione fuori finestra.)*

### CU-07 — "Tra 10 minuti" (Alexa o app)

- **Dato** ora `09:05`
- **Quando** `Timbra entrata tra 10 minuti`
- **Allora** job con `targetAt = 09:15`, jitter ±20 s, nota `Timbratura programmata per le 09:15`.

### CU-08 — Alexa chiede "quando?"

- **Dato** skill collegata
- **Quando** l'utente dice `Alexa, timbra entrata`
- **Allora**
  - Alexa risponde `A che ora? Puoi dire adesso, tra dieci minuti oppure alle quindici.`;
  - `Adesso` → CU-01; `tra X minuti` → CU-07; `alle HH` → CU-04/CU-05;
  - prima dell'esecuzione chiede conferma per orari futuri e per l'azione dedotta.

### CU-09 — Annulla timbratura programmata

- **Dato** un job `PENDING` con `runAt` fra > 30 s
- **Quando** l'utente invia `Annulla la timbratura`
- **Allora** il job passa a `CANCELED`, la richiesta a `CANCELED`; nessuna chiamata a OrangeHRM.
- **Errore** se il job è `RUNNING` o già eseguito → `409 ALREADY_EXECUTED`.

### CU-10 — Record aperto di un giorno precedente

- **Dato** ultimo record `PUNCHED_IN` di ieri (uscita mai timbrata)
- **Quando** l'utente timbra l'entrata oggi
- **Allora** il sistema **non** invia la timbratura: risponde `409 OPEN_RECORD_PREVIOUS_DAY` e propone:
  1. chiudere il record di ieri alle `HH:MM` indicate;
  2. annullare il record (se consentito);
  3. (solo ruoli abilitati) forzare la nuova entrata.

> Nota: l'API v2 chiude sempre **l'ultimo record aperto**; senza questo controllo la timbratura di oggi finirebbe su ieri.

### CU-11 — Doppio tap / comando ripetuto

- **Dato** una richiesta già inviata con lo stesso `clientRequestId`
- **Quando** il client ritenta (timeout, rete instabile, doppio tap)
- **Allora** il backend restituisce la **stessa** risposta, senza creare una seconda timbratura.

### CU-12 — Timbratura con nota vuota

- **Dato** una timbratura immediata
- **Quando** l'utente non inserisce nota
- **Allora** la timbratura è valida; per le modalità arretrata/programmata/tardiva la nota automatica è **sempre** aggiunta.

---

## 5. Requisiti non funzionali

| ID | Requisito | Target |
|---|---|---|
| RNF-01 | Latenza `POST /punches` immediato (p95) | < 1,5 s |
| RNF-02 | Precisione esecuzione job | `runAt` ±2 s (oltre al jitter voluto) |
| RNF-03 | Disponibilità scheduler | 99,5% mensile |
| RNF-04 | Nessuna timbratura duplicata | 0 duplicati su 10.000 esecuzioni di test |
| RNF-05 | Recupero dopo restart worker | job ripresi entro 60 s |
| RNF-06 | Risposta Alexa | < 8 s (limite Alexa), idealmente < 3 s |
| RNF-07 | Lingua | Italiano (formale/confidenziale configurabile) |
| RNF-08 | Accessibilità app | WCAG 2.1 AA |
| RNF-09 | Conservazione audit | 24 mesi (configurabile) |
| RNF-10 | Segreti | mai in chiaro nel DB o nei log |

---

## 6. Vincoli imposti da OrangeHRM

Questi vincoli **determinano il design** (dettagli in [03-orangehrm-api.md](03-orangehrm-api.md)):

1. **La timbratura appartiene a un `empNumber`**, non a un username.
2. **`POST` crea sempre un'entrata**; **`PUT` chiude l'ultimo record aperto** (è l'uscita). Non esiste un endpoint "toggle".
3. **`date`/`time` sono locali** all'utente; l'offset è un float (`+2`, `+5.5`) e va inviato insieme al nome IANA del fuso (`Europe/Rome`).
4. **Nota massimo 250 caratteri** (v2; 255 su v1). Va troncata con criterio.
5. **`canUserChangeCurrentTime = false`** → l'API rifiuta orari che differiscono da "adesso" per più di **±180 secondi** (verificato nel codice). Senza questo flag, l'arretrato non è possibile con il token del dipendente.
6. **Una sola uscita per record**, niente overlap: l'API risponde `400` con `Punch-In/Out Overlap Found` o `Duplicate Punch-in Record Found`.
7. **Le note di entrata non sono modificabili via v2** (`PUT /api/v2/attendance/records/{id}` espone solo `punchOutNote`); per correggere una nota di entrata serve la UI OrangeHRM o l'API v1.
8. **Token OAuth2 v2**: access token 30 minuti, refresh token **ruotato** a ogni refresh; ogni refresh invalida il precedente.
9. **IP restriction** e **pay policy** possono alterare o bloccare le operazioni: vanno lette dalla configurazione, non assunte.
10. **Nessun rate limit ufficiale documentato**: il client deve comunque imporre concorrenza e backoff conservativi.

---

## 7. Glossario

| Termine | Significato |
|---|---|
| **Timbratura / punch** | Record di presenza con orario di entrata e/o uscita. |
| **Entrata (IN)** | Apertura di un record. |
| **Uscita (OUT)** | Chiusura del record aperto. |
| **Record aperto** | Timbratura con sola entrata (`PUNCHED_IN`). |
| **Timbratura arretrata** | `targetAt` nel passato, oltre la tolleranza. |
| **Timbratura programmata** | `targetAt` nel futuro, eseguita da un job. |
| **Timbratura tardiva (`LATE`)** | Richiesta di un orario già passato: si timbra ora e si annota l'orario voluto. |
| **Jitter** | Variazione casuale dell'istante di esecuzione (±20 s). |
| **`empNumber`** | ID numerico interno del dipendente in OrangeHRM (≠ `employeeId` tipo `EMP-001`). |
| **`targetAt`** | Istante (UTC) che si vuole far risultare nella timbratura. |
| **`runAt`** | Istante (UTC) in cui il worker esegue il job (`targetAt` + jitter). |

---

## 8. Domande aperte (da chiudere prima dello sviluppo)

1. Edizione e versione esatta di OrangeHRM (Starter 5.x / 6.x / 7.x / enterprise)?
2. `canUserChangeCurrentTime` è abilitato per i dipendenti?
3. Esiste una pay policy che arrotonda gli orari? Di quanto?
4. Le timbrature richiedono selfie o geolocalizzazione (`isSelfieMandatory`, `isGeoLocationMandatory`)?
5. È attiva la restrizione IP? Il backend dovrà uscire da IP whitelist?
6. Chi può correggere le timbrature (solo HR, supervisore, dipendente)?
7. Serve multitenancy (più istanze OrangeHRM / più aziende)?
8. Quale fuso orario aziendale e quali sedi?
9. Esiste già un'infrastruttura AWS per la skill Alexa (account, regione)?
10. Quali dati possono essere conservati nei log (GDPR)?
