# 08 — Guida Rapida Installazione Skill Alexa (it-IT)

Questa guida spiega come attivare la Skill Alexa **"Timbra"** sui tuoi dispositivi Echo o sull'app Alexa in pochi minuti, usando **Alexa-Hosted (Node.js)** senza bisogno di un account AWS separato.

---

## 1. Cosa è già pronto nel repository

Tutti i file necessari sono stati generati e testati nel progetto:

1. **Interaction Model** ([alexa/interaction-model.it-IT.json](../alexa/interaction-model.it-IT.json)):
   - Nome di invocazione: `timbra`
   - Intent: `PunchIntent`, `NowIntent`, `AtTimeIntent`, `RelativeTimeIntent`, `StatusIntent`, `CancelScheduledIntent`, più gli intent standard di conferma (`YesIntent`, `NoIntent`, `Help`, `Stop`, `Fallback`).
   - Slot: `action` (entrata/uscita), `time` (AMAZON.TIME), `duration` (AMAZON.DURATION).

2. **Codice Lambda** ([alexa/lambda/](../alexa/lambda/)):
   - `index.js`: gestore completo dei dialoghi, conferme vocali e chiamate all'API Timbra.
   - `timbra-client.js`: client HTTP verso il backend con gestione timeout e credenziali.
   - `speech-helpers.js`: orari parlati in italiano naturale (es. *"le nove e un quarto"*, *"2 ore e 5 minuti"*).
   - `package.json`: dipendenze ASK SDK ufficiali.

3. **Backend API Timbra**:
   - `GET /v1/attendance/status` (stato attuale + totale ore lavorate + ultima pausa)
   - `POST /v1/attendance/punch` (supporto istantaneo, programmato relativo/orario e note)
   - `DELETE /v1/attendance/jobs` (annullamento timbrature programmate)

---

## 2. Di cosa hai bisogno (Prerequisiti)

1. **Account Amazon Developer** (gratuito):
   - Vai su [developer.amazon.com/alexa/console/ask](https://developer.amazon.com/alexa/console/ask) ed esegui l'accesso con lo stesso account Amazon con cui usi i tuoi Echo o l'app Alexa sul telefono.

2. **Endpoint pubblico del backend Timbra (già attivo su IIS)**:
   - Grazie alla pubblicazione su IIS su Windows Server 2022, hai già un endpoint pubblico HTTPS ufficiale:
     👉 **`https://arrivatest.gussrl.it`**
   - Non hai bisogno di tunnel temporanei (ngrok/Cloudflare), perché Alexa può interrogare direttamente:
     * `https://arrivatest.gussrl.it/v1/attendance/status`
     * `https://arrivatest.gussrl.it/v1/attendance/punch`
     * `https://arrivatest.gussrl.it/v1/attendance/jobs`

---

## 3. Procedura Passo-Passo (5 Minuti)

### Passo 1: Crea la Skill nella Console Alexa
1. Vai su [developer.amazon.com/alexa/console/ask](https://developer.amazon.com/alexa/console/ask).
2. Clicca sul pulsante **Create Skill**.
3. Compila i campi:
   - **Skill name**: `Timbra`
   - **Primary locale**: `Italian (IT)`
   - **Choose a model**: `Custom`
   - **Hosting service**: `Alexa-hosted (Node.js)`
4. Clicca su **Next** in alto a destra, seleziona il template predefinito (*Start from Scratch*) e clicca su **Create Skill**. Attendi circa 1 minuto per la creazione dell'ambiente.

### Passo 2: Carica l'Interaction Model
1. Nel menu a sinistra della console, vai su **Interaction Model** → **JSON Editor**.
2. Cancella il contenuto presente e incolla l'intero contenuto del file:
   `r:\dg\Orange\alexa\interaction-model.it-IT.json`
3. Clicca su **Save Model** in alto, poi su **Build Model**.
4. Attendi qualche secondo finché la barra non conferma: *Model build successful*.

### Passo 3: Carica il Codice della Lambda
1. Clicca sulla scheda **Code** nella barra di navigazione in alto.
2. Troverai la struttura file a sinistra:
   - Apri `package.json` ed incolla il contenuto di `r:\dg\Orange\alexa\lambda\package.json`.
   - Apri `index.js` ed incolla il contenuto di `r:\dg\Orange\alexa\lambda\index.js`.
   - Clicca con il tasto destro (o icona `+`) nella cartella `lambda` e crea il file `speech-helpers.js`: incolla il contenuto di `r:\dg\Orange\alexa\lambda\speech-helpers.js`.
   - Crea un altro file chiamato `timbra-client.js`: incolla il contenuto di `r:\dg\Orange\alexa\lambda\timbra-client.js`.
3. Configura l'URL del tuo backend e la chiave segreta:
   - I file di `alexa/lambda/timbra-client.js` sono già preconfigurati con:
     ```javascript
     const BASE_URL = process.env.TIMBRA_API_URL || 'https://arrivatest.gussrl.it';
     const API_TOKEN = process.env.TIMBRA_API_TOKEN || 'timbra-alexa-secret-key-2026';
     ```
   - Se hai personalizzato `ALEXA_API_KEY` nel file `.env` del tuo server IIS, assicurati che `API_TOKEN` abbia lo stesso valore.
4. Clicca su **Save** e poi su **Deploy**. Attendi circa 30-40 secondi per il completamento del deploy.

---

## 4. Test e Utilizzo

### Test dal Simulatore Web della Console
1. Clicca sulla scheda **Test** nella barra in alto.
2. In alto a sinistra imposta **Skill testing is enabled in:** su **Development**.
3. Nella casella di testo (o tenendo premuto il microfono) prova le seguenti frasi:
   - `"apri timbra"` → Risposta: *"Benvenuto in Timbra. Puoi dire: timbra entrata, timbra uscita, oppure stato."*
   - `"timbra entrata adesso"` → Registra l'ingresso e risponde con l'orario reale in italiano.
   - `"stato"` → Ti dice se sei dentro o fuori, quante ore hai lavorato oggi e l'eventuale ultima pausa.
   - `"timbra uscita tra 10 minuti"` → Risponde: *"Programmo l'uscita tra dieci minuti. Confermi?"* → rispondi `"sì"`.
   - `"annulla la timbratura"` → Annulla il job programmato.

### Test su Dispositivi Fisici (Amazon Echo & App Alexa)
Non devi fare nulla di speciale: essendo loggato con lo stesso account Amazon con cui hai creato la skill, la skill in modalità **Development** è già attiva automaticamente su tutti i tuoi dispositivi Echo fisici e nell'app Alexa del tuo smartphone!

Basta dire a voce al tuo Echo:
> *"Alexa, apri Timbra"*
> *"Alexa, chiedi a Timbra di timbrare l'uscita tra dieci minuti"*
> *"Alexa, chiedi a Timbra lo stato"*
