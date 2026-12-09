# 07 — Skill Alexa (it-IT)

Obiettivo: dire **"Alexa, timbra entrata"** e ottenere la timbratura giusta, anche quando "adesso" non è l'orario corretto.

---

## 1. Esperienza desiderata

```text
Utente:  Alexa, apri Timbra.
Alexa:   Benvenuto in Timbra. Puoi dire: timbra entrata, timbra uscita, oppure stato.

Utente:  Alexa, timbra entrata.
Alexa:   A che ora? Puoi dire adesso, tra dieci minuti, oppure alle quindici.

Utente:  Tra dieci minuti.
Alexa:   Programmo l'entrata per le nove e quindici. Confermi?

Utente:  Sì.
Alexa:   Fatto. Entrata programmata per le nove e quindici.
```

```text
Utente:  Alexa, timbra uscita alle quindici.
Alexa:   Sono le quattordici e venti: programmo l'uscita per le quindici. Confermi?
Utente:  Sì.
Alexa:   Fatto. Uscita programmata per le quindici.
```

```text
Utente:  Alexa, timbra uscita.
Alexa:   A che ora?
Utente:  Adesso.
Alexa:   Uscita timbrata alle diciassette e cinque. Buona serata.
```

Regole di conversazione:

1. **Una domanda per volta.** Mai "a che ora e quale nota?".
2. **Conferma solo quando l'azione è dedotta o differita.** "Adesso" esplicito non richiede conferma.
3. **Ripeti l'orario interpretato** ("le nove e quindici"): se l'utente ha detto "alle nove" e sono le 18, deve capire che è domani.
4. **Mai numeri ambigui**: "alle tre" → chiedi "tre del mattino o tre del pomeriggio?".
5. **Le note vocali sono opzionali**: la skill non le chiede, ma se l'utente dice "con nota traffico" vengono acquisite.
6. **Chiusura pulita**: `shouldEndSession: true` dopo un esito definitivo.

---

## 2. Architettura della skill

```mermaid
flowchart LR
  U[Utente] --> E[Echo / App Alexa]
  E --> A[Alexa Service]
  A --> L[Lambda timbra-alexa<br/>Node 20 + ASK SDK v2]
  L -->|HTTPS Bearer<br/>account linking| T[Timbra API]
  T --> O[OrangeHRM]
  T --> D[(PostgreSQL)]
```

| Componente | Responsabilità |
|---|---|
| Interaction model | Riconoscere intent e slot |
| Lambda | Dialogo, sessione, chiamate a Timbra API, risposte vocali |
| Timbra API | Tutte le regole di business (orari, note, jitter, errori) |

La Lambda **non** contiene regole temporali: sarebbe una seconda implementazione da tenere allineata. Riceve da Timbra `data` + `alexa.speech` già pronti (vedi [05-api-backend.md](05-api-backend.md#10-risposte-per-alexa)).

---

## 3. Interaction model

File pronto: [alexa/interaction-model.it-IT.json](../alexa/interaction-model.it-IT.json).

### 3.1 Invocation name

`timbra`

Verifiche per la certificazione:

- una parola, pronunciabile in italiano;
- non deve contenere "Alexa";
- non deve essere un marchio di terzi;
- deve essere detto dall'utente **una volta** nelle istruzioni ("Alexa, apri Timbra").

### 3.2 Intent

| Intent | Esempio | Slot |
|---|---|---|
| `PunchIntent` | "timbra entrata", "timbra l'uscita", "timbra entrata alle 15" | `action`, `time`, `duration` |
| `NowIntent` | "adesso", "ora", "subito" | — |
| `AtTimeIntent` | "alle quindici", "per le nove" | `time` |
| `RelativeTimeIntent` | "tra dieci minuti", "fra mezz'ora" | `duration` |
| `StatusIntent` | "stato", "sono dentro?", "a che punto sono" | — |
| `CancelScheduledIntent` | "annulla la timbratura", "cancella l'uscita programmata" | — |
| `AMAZON.YesIntent` / `AMAZON.NoIntent` | "sì", "no", "confermo" | — |
| `AMAZON.HelpIntent` | "aiuto", "cosa puoi fare" | — |
| `AMAZON.CancelIntent` / `AMAZON.StopIntent` | "annulla", "stop", "basta" | — |
| `AMAZON.FallbackIntent` | frasi non riconosciute | — |

Perché `PunchIntent` unico con slot `action` e non due intent separati: meno duplicazione nell'interaction model, una sola logica di elicitazione, e la possibilità di correggere l'azione ("no, uscita") senza ricominciare.

### 3.3 Slot

| Slot | Tipo | Valori | Note |
|---|---|---|---|
| `action` | `ACTION_TYPE` (custom) | `entrata`, `uscita` + sinonimi (`ingresso`, `entrare`, `timbrare entrata`, `uscita`, `uscire`) | obbligatorio per timbrare |
| `time` | `AMAZON.TIME` | — | "alle quindici" → `15:00` |
| `duration` | `AMAZON.DURATION` | — | "tra dieci minuti" → `PT10M` |

> `AMAZON.TIME` in italiano restituisce un orario senza data: la data va decisa **nel backend** (oggi, o domani con conferma). La Lambda non deve mai calcolare "domani" da sola.

### 3.4 Utterance di esempio

**PunchIntent**

```text
timbra {action}
timbra l'azione {action}
registra {action}
segna {action}
voglio timbrare {action}
timbra {action} adesso
timbra {action} ora
timbra {action} subito
timbra {action} alle {time}
timbra {action} per le {time}
timbra {action} tra {duration}
timbra {action} fra {duration}
```

**AtTimeIntent**

```text
alle {time}
per le {time}
verso le {time}
intorno alle {time}
```

**RelativeTimeIntent**

```text
tra {duration}
fra {duration}
tra {duration} esatti
```

**NowIntent**

```text
adesso
ora
subito
in questo momento
proprio ora
```

**StatusIntent**

```text
stato
come sono messo
sono dentro
ho timbrato
a che punto sono
qual è l'ultima timbratura
```

**CancelScheduledIntent**

```text
annulla la timbratura
cancella la timbratura programmata
annulla l'uscita programmata
non timbrare più
```

> Le utterance non devono contenere numeri fissi ("alle quindici" è un esempio, non un valore): il riconoscimento è dello slot.

---

## 4. Dialogo

### 4.1 Perché un dialogo "manuale" e non solo slot-filling

Il dialog model di Alexa è ottimo per slot chiusi (aeroporti, città). Qui l'utente può dire **"adesso"**, **"tra dieci minuti"**, **"alle tre e mezza"**, **"dopo pranzo"** (non supportato, ma va gestito con grazia). Un unico slot `quando` richiederebbe un tipo custom con valori fissi: fragile.

Strategia: **slot-filling gestito dalla Lambda**, con tre intent dedicati per la risposta "quando?" (`NowIntent`, `RelativeTimeIntent`, `AtTimeIntent`). Anche azione e conferma sono gestite con prompt espliciti e session attributes: una sola macchina a stati, testabile con fixture JSON.

```mermaid
stateDiagram-v2
  [*] --> Idle
  Idle --> AwaitingWhen: PunchIntent senza time/duration
  AwaitingWhen --> ConfirmingSchedule: tra X / alle HH
  AwaitingWhen --> ExecutingNow: adesso
  AwaitingWhen --> AwaitingWhen: non capito (1° tentativo)
  AwaitingWhen --> [*]: non capito (2° tentativo) + help
  ConfirmingSchedule --> ExecutingSchedule: Yes
  ConfirmingSchedule --> [*]: No
  ExecutingNow --> [*]: risposta
  ExecutingSchedule --> [*]: risposta
```

### 4.2 Stato di sessione

```json
{
  "pendingAction": "IN",
  "pendingWhen": { "type": "AT", "time": "15:00" },
  "pendingMode": "SCHEDULED",
  "pendingRequestId": "0193f2c4-8f3a-7c31-9b1e-2a4d5c6b7e80",
  "attempts": 1
}
```

`pendingRequestId` viene generato **alla prima richiesta** e riusato su conferma: se l'utente dice "sì" due volte, l'idempotenza evita il doppione.

### 4.3 Prompt di elicitazione

| Situazione | Frase |
|---|---|
| Primo "quando?" | "A che ora? Puoi dire adesso, tra dieci minuti, oppure alle quindici." |
| Non capito | "Non ho capito. Dimmi adesso, tra dieci minuti, oppure alle quindici." |
| Secondo fallimento | "Mi dispiace, non riesco a capire l'orario. Puoi timbrare dall'app di Timbra." (chiude) |
| Ora ambigua | "Intendi le tre del mattino o le tre del pomeriggio?" |
| Conferma programmazione | "Programmo l'uscita per le quindici. Confermi?" |
| Conferma azione dedotta | "Non ho capito se entrata o uscita. Vuoi timbrare l'entrata?" |

### 4.4 Quando chiedere conferma

| Azione | Conferma |
|---|---|
| "Adesso" esplicito | ❌ no |
| "Tra X minuti" | ✅ sì (è differita e modificabile) |
| "Alle HH" futura | ✅ sì |
| "Alle HH" passata (modalità `LATE`) | ✅ sì, con spiegazione: "Sono già le quindici e dieci: timbro adesso annotando le quindici. Confermi?" |
| Azione dedotta dal contesto | ✅ sì |
| Annullamento | ✅ sì |

La conferma per "adesso" sarebbe attrito inutile: l'utente ha già detto tutto.

---

## 5. Account linking

Alexa deve sapere **quale dipendente** sta timbrando. Si usa l'account linking OAuth 2.0 con Timbra come provider.

### 5.1 Configurazione nella console Alexa

| Campo | Valore |
|---|---|
| Account Linking | **Yes** |
| Linking type | `Auth Code Grant` |
| Authorization URI | `https://api.timbra.example/v1/oauth/authorize` |
| Access Token URI | `https://api.timbra.example/v1/oauth/token` |
| Client ID | `alexa-skill` |
| Client Secret | *(segreto, ruotabile)* |
| Client Authentication Scheme | `HTTP Basic` (consigliato) |
| Scope | `punch:write status:read` |
| Domains | `api.timbra.example` |
| Redirect URL (Alexa) | `https://layla.amazon.com/api/skill/link/{skillId}` (mostrato dalla console) |

### 5.2 Flusso

```mermaid
sequenceDiagram
  participant U as Utente
  participant A as Alexa
  participant T as Timbra API
  participant O as OrangeHRM

  U->>A: Abilita skill
  A->>T: /v1/oauth/authorize (client=alexa-skill)
  T->>U: Login Timbra (email + password o SSO)
  U->>T: credenziali
  T->>O: linking OrangeHRM (se non già fatto)
  O-->>T: token
  T-->>A: redirect con code
  A->>T: /v1/oauth/token (code + basic auth)
  T-->>A: access_token (30 gg) + refresh_token
  A->>T: /v1/punches (Bearer)
```

Note:

- L'access token della skill è **separato** dal token dell'app: revocare la skill non revoca l'app.
- Se l'utente non ha ancora collegato OrangeHRM, il flusso di Timbra lo porta a farlo (o risponde `LINK_REQUIRED` con un link nella card).
- Durata consigliata: 30 giorni, con refresh silenzioso. Un token troppo corto costringe a rifare il linking spesso (brutta esperienza vocale).
- Scopes: minimo indispensabile. `punch:write` e `status:read` bastano.

### 5.3 Revoca

- L'utente disabilita la skill → Alexa non chiama più Timbra. Timbra deve comunque scadere il token (30 gg) e supportare `POST /v1/auth/logout`.
- L'utente revoca OrangeHRM → Timbra risponde `LINK_EXPIRED`; la skill dice "Devi ricollegare OrangeHRM dall'app di Timbra." e mette il link nella card.

---

## 6. Lambda

### 6.1 Struttura

```text
alexa/
  interaction-model.it-IT.json
  lambda/
    index.ts
    handlers/
      launch.ts
      punch.ts
      when.ts
      status.ts
      cancel.ts
      confirm.ts
      errors.ts
    lib/
      timbra-client.ts
      speech.ts
      session.ts
    package.json
    tsconfig.json
```

### 6.2 Handler principale

```ts
import { SkillBuilders, HandlerInput, getRequestType, getIntentName } from 'ask-sdk-core';

export const handler = SkillBuilders.custom()
  .addRequestHandlers(
    LaunchHandler,
    PunchHandler,
    NowHandler,
    AtTimeHandler,
    RelativeTimeHandler,
    StatusHandler,
    CancelScheduledHandler,
    YesHandler,
    NoHandler,
    HelpHandler,
    FallbackHandler,
  )
  .addErrorHandlers(ErrorHandler)
  .withApiClient(new DefaultApiClient())
  .lambda();
```

### 6.3 `PunchHandler`

```ts
const PunchHandler = {
  canHandle(input: HandlerInput) {
    return getRequestType(input.requestEnvelope) === 'IntentRequest'
        && getIntentName(input.requestEnvelope) === 'PunchIntent';
  },

  async handle(input: HandlerInput) {
    const slots = input.requestEnvelope.request.intent.slots ?? {};
    const action = normalizeAction(slots.action?.value); // IN | OUT | null
    const time   = normalizeTime(slots.time?.value);      // "15:00" | null
    const duration = normalizeDuration(slots.duration?.value); // minutes | null

    const session = getSession(input);

    if (!action) {
      session.pendingAction = null;
      return ask(input, 'Vuoi timbrare l\'entrata o l\'uscita?');
    }
    session.pendingAction = action;

    // caso 1: orario già detto nella stessa frase
    if (time || duration !== null || saysNow(input)) {
      return execute(input, session, { time, duration });
    }

    // caso 2: manca l'orario → chiedi
    session.attempts = 0;
    session.pendingRequestId ??= newRequestId();
    return ask(input,
      'A che ora? Puoi dire adesso, tra dieci minuti, oppure alle quindici.',
      'Dimmi adesso, tra dieci minuti, oppure alle quindici.');
  },
};
```

### 6.4 `NowHandler`

```ts
const NowHandler = {
  canHandle(input: HandlerInput) {
    return isIntent(input, 'NowIntent') && getSession(input).pendingAction != null;
  },
  async handle(input: HandlerInput) {
    return execute(input, getSession(input), { now: true });
  },
};
```

### 6.5 `execute()`

```ts
async function execute(input: HandlerInput, session: Session, when: WhenInput) {
  const userId = input.requestEnvelope.context.System.user.userId;
  const accessToken = input.requestEnvelope.context.System.user.accessToken;

  if (!accessToken) {
    return input.responseBuilder
      .speak('Per usare Timbra devi collegare il tuo account. Apri l\'app Alexa e abilita il collegamento.')
      .withLinkAccountCard()
      .withShouldEndSession(true)
      .getResponse();
  }

  try {
    const res = await timbra.postPunch(accessToken, {
      action: session.pendingAction,
      when,
      source: 'ALEXA',
      clientRequestId: session.pendingRequestId ?? newRequestId(),
    }, userId);

    clearSession(session);
    return input.responseBuilder
      .speak(res.alexa.speech)
      .reprompt(res.alexa.reprompt ?? '')
      .withShouldEndSession(res.alexa.shouldEndSession)
      .withSimpleCard(res.alexa.card.title, res.alexa.card.content)
      .getResponse();
  } catch (err) {
    return handleApiError(input, err);
  }
}
```

> `clientRequestId` è **lo stesso** fra la prima chiamata e una conferma/retry: è il cuore dell'idempotenza vocale.

### 6.6 Normalizzazione dell'orario

```ts
function normalizeTime(value?: string): string | null {
  if (!value) return null;
  // AMAZON.TIME può restituire "15:00", "15:00:00", "2026-11-03T15:00"
  const m = /(\d{1,2}):(\d{2})/.exec(value);
  return m ? `${m[1].padStart(2, '0')}:${m[2]}` : null;
}

function normalizeDuration(value?: string): number | null {
  if (!value) return null;
  // ISO 8601: PT10M, PT1H30M
  const m = /^PT(?:(\d+)H)?(?:(\d+)M)?$/.exec(value);
  if (!m) return null;
  return Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0);
}
```

### 6.7 Gestione errori verso l'utente

| Errore Timbra | Frase Alexa |
|---|---|
| `ALREADY_PUNCHED_IN` | "Risulti già dentro dalle nove e dodici. Vuoi timbrare l'uscita?" |
| `NO_OPEN_PUNCH` | "Non c'è un'entrata aperta. Vuoi timbrare l'entrata?" |
| `OPEN_RECORD_PREVIOUS_DAY` | "Hai una timbratura aperta di ieri. Chiudila dall'app di Timbra, poi riprova." |
| `BACKDATING_NOT_ALLOWED` | "Il tuo profilo non permette timbrature arretrate. Contatta le risorse umane." |
| `LINK_EXPIRED` | "Il collegamento con OrangeHRM è scaduto. Ricollegalo dall'app di Timbra." |
| `TOO_MANY_REQUESTS` | "Hai fatto troppe richieste. Riprova fra un minuto." |
| `OHRM_UNAVAILABLE` | "Il sistema di presenza non risponde. Riprova fra poco." |

Regola: mai leggere un codice errore. Mai dire "errore 409". Mai colpevolizzare l'utente.

---

## 7. Risposte vocali (speech design)

### 7.1 Formattazione

Alexa legge bene i numeri se scritti a parole nei casi ambigui, ma SSML `<say-as interpret-as="time">` non è supportato in italiano. Approccio: **il backend produce la frase già orale**.

```ts
// backend
speechFor("PUNCHED_IN", "09:12") === "Entrata timbrata alle nove e dodici."
```

| Input | Forma orale |
|---|---|
| `09:00` | "alle nove in punto" |
| `09:05` | "alle nove e cinque" |
| `09:15` | "alle nove e un quarto" |
| `09:30` | "alle nove e mezza" |
| `09:45` | "alle nove e quarantacinque" |
| `15:00` | "alle quindici" |

> Evitare "09:12" letto come "zeronove dodici".

### 7.2 SSML

Uso limitato: `<break time="300ms"/>` fra frase e dettaglio, `<emphasis>` raramente. Gli audio personalizzati richiedono hosting e certificazione: non in MVP.

### 7.3 Lunghezza

| Tipo | Limite pratico |
|---|---|
| Risposta di conferma | ≤ 2 frasi, ≤ 15 parole |
| Prompt di elicitazione | ≤ 2 frasi, con 3 opzioni massimo |
| Errore | 1 frase + 1 azione |

### 7.4 Card

Ogni risposta definitiva ha una `SimpleCard`:

| Titolo | Contenuto |
|---|---|
| Entrata timbrata | `Entrata: 09:12` |
| Uscita programmata | `Uscita programmata per le 15:00` |
| Timbratura arretrata | `Entrata: 08:50 (nota: traffico)` |
| Errore | `Non è stato possibile timbrare` + rimedio |

La card è utile su Echo Show e nell'app Alexa: l'utente può rileggere l'orario.

---

## 8. Conversazioni di riferimento

### 8.1 Entrata immediata

```text
U: Alexa, apri Timbra.
A: Benvenuto in Timbra. Puoi dire timbra entrata, timbra uscita, oppure stato.
U: timbra entrata adesso.
A: Entrata timbrata alle nove e dodici.
```

### 8.2 Entrata senza orario

```text
U: Alexa, chiedi a Timbra di timbrare l'entrata.
A: A che ora? Puoi dire adesso, tra dieci minuti, oppure alle quindici.
U: alle nove e un quarto.
A: Sono le nove e venti: le nove e un quarto sono già passate. Timbro adesso annotando le nove e un quarto. Confermi?
U: sì.
A: Fatto. Entrata timbrata adesso, con nota ore nove e un quarto.
```

### 8.3 Programmazione

```text
U: Alexa, timbra uscita tra venti minuti.
A: Programmo l'uscita per le diciassette e venticinque. Confermi?
U: sì.
A: Fatto. Uscita programmata per le diciassette e venticinque.
```

### 8.4 Stato

```text
U: Alexa, stato.
A: Sei dentro dalle nove e dodici. Hai un'uscita programmata per le diciassette e venticinque.
```

### 8.5 Errore recuperabile

```text
U: Alexa, timbra uscita.
A: A che ora?
U: adesso.
A: Risulti già fuori dalle diciassette e cinque. Vuoi timbrare l'entrata?
U: no.
A: Va bene. Nessuna timbratura registrata.
```

### 8.6 Annullamento

```text
U: Alexa, annulla la timbratura programmata.
A: Annullo l'uscita programmata per le diciassette e venticinque. Confermi?
U: sì.
A: Annullata.
```

### 8.7 Non capito

```text
U: Alexa, timbra entrata.
A: A che ora? Puoi dire adesso, tra dieci minuti, oppure alle quindici.
U: quando finisce la riunione.
A: Non ho capito. Dimmi adesso, tra dieci minuti, oppure alle quindici.
U: boh.
A: Mi dispiace, non riesco a capire l'orario. Puoi timbrare dall'app di Timbra. A presto.
```

---

## 9. Certificazione Alexa

### 9.1 Requisiti che impattano il design

| Requisito | Come lo rispettiamo |
|---|---|
| Invocation name pronunciabile e non ingannevole | `timbra`, una parola |
| Descrizione chiara nella scheda dello store | "Timbra entrata e uscita su OrangeHRM, anche con orari arretrati o programmati." |
| Istruzioni di test per i reviewer | account demo + passi numerati + nota su OrangeHRM sandbox |
| Privacy policy URL | obbligatoria (dati di presenza = dati personali) |
| Account linking funzionante | ambiente di test stabile durante la review |
| Nessuna richiesta di dati non necessari | solo `punch:write`, `status:read` |
| Gestione errori | ogni errore ha una frase e un'alternativa |
| Lingua | italiano (IT), coerente in tutto il modello |
| Nessun contenuto sensibile | nessun dato di altri dipendenti |

### 9.2 Procedura

1. **Build** del modello: `ask deploy` (o console) su skill di sviluppo.
2. **Test manuale** su dispositivo reale (Echo o app Alexa), non solo simulator.
3. **Test utterance** con la tab "Utterance Profiler".
4. **Validazione** dell'interaction model (errori di sintassi bloccano la submission).
5. **Submission** con:
   - nome e descrizione;
   - icona 108×108 e 512×512;
   - esempi di conversazione;
   - privacy policy e termini;
   - istruzioni di test con credenziali demo;
   - dichiarazione di export/compliance.
6. **Review** (tipicamente giorni): rispondere a eventuali richieste di chiarimento.
7. **Certification** → **Live**.

### 9.3 Errori di certificazione frequenti

| Errore | Prevenzione |
|---|---|
| Risposta senza `reprompt` quando la sessione resta aperta | sempre `reprompt` se `shouldEndSession:false` |
| Skill che termina senza risposta | handler di fallback sempre presente |
| Account linking non testabile | account demo funzionante per tutta la review |
| Descrizione che promette funzioni non presenti | descrivere solo l'MVP |
| Invocazione ambigua con altre skill | `timbra` è distintivo |
| Uso di marchi altrui | "OrangeHRM" solo come integrazione descritta, non nel nome |

---

## 10. Test della skill

| ID | Scenario | Atteso |
|---|---|---|
| A-T01 | "timbra entrata adesso" | timbratura immediata, risposta con orario |
| A-T02 | "timbra entrata" → "adesso" | idem, con una domanda in più |
| A-T03 | "timbra uscita tra dieci minuti" | conferma + job |
| A-T04 | "timbra uscita alle 15" alle 14:20 | conferma + job |
| A-T05 | "timbra uscita alle 15" alle 15:10 | conferma LATE, nota "ore 15:00" |
| A-T06 | "timbra entrata" → "alle tre" | disambiguazione mattino/pomeriggio |
| A-T07 | "timbra entrata" → frase incomprensibile ×2 | chiusura con rimando all'app |
| A-T08 | "sì" ripetuto due volte | una sola timbratura |
| A-T09 | utente senza account linking | card di linking |
| A-T10 | link OrangeHRM scaduto | messaggio + card |
| A-T11 | OrangeHRM timeout | messaggio di riprova, nessun doppione |
| A-T12 | "annulla la timbratura" senza job | "Non c'è nessuna timbratura programmata." |
| A-T13 | "stato" con record aperto di ieri | avviso e rimando all'app |
| A-T14 | interruzione con "Alexa, stop" | sessione chiusa senza effetti |

Automazione: `ask dialog` / test harness con fixture di richieste JSON (`alexa/test/fixtures/*.json`), più contract test contro Timbra API con `nock`.

---

## 11. Costi e limiti

| Voce | Nota |
|---|---|
| Lambda | free tier ampiamente sufficiente (poche migliaia di invocazioni/giorno) |
| Alexa Hosted | alternativa senza account AWS, meno controllo |
| Timeout | 8 s per risposta: Timbra deve rispondere < 3 s o rispondere "sto timbrando" e completare in background |
| Regione | Lambda in `eu-west-1` per latenza italiana |
| Cold start | Node 20 + dipendenze minime; `esbuild` bundle singolo |

### 11.1 Timeout: strategia

Se Timbra impiega > 6 s (OrangeHRM lento):

1. La Lambda risponde subito: "Sto timbrando, ti confermo fra poco." e chiude la sessione.
2. Timbra completa l'operazione e invia una notifica (Alexa Notifications o card).
3. In alternativa: la Lambda fa `POST` con `Prefer: respond-async` e Timbra risponde `202` immediatamente.

In MVP: timeout Timbra 5 s; oltre, risposta "ci sto lavorando" + card con esito recuperabile.

---

## 12. Estensioni future

| Idea | Nota |
|---|---|
| "Alexa, a che ora devo uscire?" | richiede turni da OrangeHRM (fuori MVP) |
| Nota vocale | "timbra uscita con nota riunione client" (slot `note` AMAZON.SearchQuery) |
| Routine Alexa | timbra entrata alle 9 nei giorni lavorativi |
| Multi-utente su un Echo | richiede profilo vocale (Alexa Voice Profile) |
| Widget Echo Show | stato e prossima timbratura |
| Notifiche proattive | Alexa Notifications API, richiede consenso |
