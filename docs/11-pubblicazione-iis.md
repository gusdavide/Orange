# 11 — Guida alla Pubblicazione e Configurazione su IIS (Windows Server 2022)

Questa guida documenta la procedura completa per pubblicare l'applicazione **Timbra** su **Internet Information Services (IIS 10 su Windows Server 2022 / 21H2)**, configurando IIS sia come web server per il frontend statico PWA, sia come **Reverse Proxy** per il backend Node.js.

---

## 1. Architettura di Hosting su IIS

Su Windows Server 2022 il frontend e il backend sono ospitati sulla stessa macchina, coordinati da IIS:

```mermaid
flowchart TD
  Client["Client (Browser PWA / App Mobile / Alexa)"] -->|HTTPS port 443<br/>arrivatest.gussrl.it| IIS["IIS 10 (Sito arrivatest.gussrl.it)"]
  
  subgraph IIS_Host["Host IIS & File System"]
    IIS -->|Static file request /| WWW["C:\inetpub\wwwroot\it.gussrl.timbra\wwwroot<br/>(index.html, assets, web.config)"]
    IIS -->|URL Rewrite + ARR<br/>Proxy /v1/*| Node["Backend Node.js Fastify<br/>http://127.0.0.1:3000"]
  end

  subgraph Local_Service["Servizio Locale"]
    Node -->|LAN / Wireguard VPN| OHR["OrangeHRM API v2<br/>(192.168.1.26 / hr.gussrl.it)"]
  end
```

* **Frontend PWA**: file statici compilati (`index.html`, JavaScript, CSS) serviti ad altissima velocità nativamente da IIS con compressione gzip.
* **Backend API**: processo Node.js locale in ascolto su `http://127.0.0.1:3000` (gestito da PM2 o come servizio Windows).
* **IIS Reverse Proxy**: intercetta tutte le rotte `/v1/*` tramite il modulo **URL Rewrite** e le inoltra via **Application Request Routing (ARR)** al backend Node locale.

---

## 2. Prerequisiti e Moduli Software sul Server

Assicurarsi che sul server Windows Server 2022 siano installati i seguenti componenti:

| Componente | Versione consigliata | Download / Note |
|---|---|---|
| **Node.js** | v20 LTS, v22 LTS o v26 | [nodejs.org](https://nodejs.org/) (necessario per eseguire il backend) |
| **IIS (Web-Server)** | 10.0 (Server 2022) | Ruolo di Windows abilitato con *Documenti predefiniti*, *Contenuto statico*, *Compressione* |
| **URL Rewrite Module** | 2.1 (x64) | [Microsoft URL Rewrite 2.1](https://www.iis.net/downloads/microsoft/url-rewrite) |
| **Application Request Routing (ARR)** | 3.0 (x64) | [Microsoft Application Request Routing 3.0](https://www.iis.net/downloads/microsoft/application-request-routing) |
| **PM2** (opzionale) | Ultima | `npm install -g pm2 pm2-windows-service` (mantiene il backend sempre attivo) |
| **win-acme (WACS)** | Ultima | [win-acme.com](https://www.win-acme.com/) per certificati SSL gratuiti Let's Encrypt |

---

## 3. Configurazione Cruciale: Abilitare il Proxy in ARR

> [!IMPORTANT]
> Di default, dopo l'installazione di ARR in IIS, la funzionalità di **Proxy è DISABILITATA**.
> Se non viene abilitata, IIS non inoltrerà le chiamate a `http://127.0.0.1:3000` e restituirà un errore **404 Not Found** sulle chiamate API `/v1/...`.

### Procedura:
1. Apri **Gestione IIS (IIS Manager)**.
2. Clicca sulla **radice del server** (il nome del computer/server in alto a sinistra nell'albero delle connessioni, **non** il singolo sito web).
3. Nel riquadro centrale, fai doppio clic su **Application Request Routing Cache**.
4. Nella colonna delle **Azioni** a destra, clicca su **Server Proxy Settings...**.
5. Spunta la casella **Enable proxy**.
6. Lascia le altre impostazioni predefinite e clicca su **Apply** (Applica) in alto a destra.

---

## 4. Struttura delle Cartelle sul Server

Organizzazione consigliata in `C:\inetpub\wwwroot\it.gussrl.timbra\`:

```text
C:\inetpub\wwwroot\it.gussrl.timbra\
│
├── wwwroot\                               <-- [PERCORSO FISICO DEL SITO IN IIS]
│   ├── index.html                         (build del frontend PWA)
│   ├── web.config                         (regole di Rewrite e proxy per IIS)
│   ├── manifest.webmanifest               (manifest PWA)
│   └── assets\                            (bundle JS e CSS generati da Vite)
│       ├── index-*.js
│       └── index-*.css
│
└── backend\                               <-- [DIRECTORY DI LAVORO DEL BACKEND NODE]
    ├── dist\                              (file JavaScript compilati da TypeScript)
    │   ├── server.js
    │   ├── routes\
    │   └── ...
    ├── node_modules\                      (librerie di produzione)
    ├── package.json
    └── .env                               (credenziali OrangeHRM)
```

> [!WARNING]
> In IIS, il **Percorso fisico (Physical Path)** del sito deve puntare tassativamente a:
> `C:\inetpub\wwwroot\it.gussrl.timbra\wwwroot`
> Se viene impostato sul percorso padre `it.gussrl.timbra`, IIS non troverà `index.html` e risponderà con un errore **403.14 (Accesso negato / Directory Listing Denied)**.

---

## 5. Permessi NTFS Cartelle

Affinché l'utente anonimo di IIS possa leggere e servire i file del frontend:

1. In Esplora Risorse, fai tasto destro sulla cartella `C:\inetpub\wwwroot\it.gussrl.timbra\wwwroot` → **Proprietà** → scheda **Sicurezza**.
2. Clicca su **Modifica...** → **Aggiungi...**.
3. Aggiungi i seguenti due account di sistema con autorizzazione di **Lettura ed esecuzione**:
   - `IUSR`
   - `IIS_IUSRS`
4. Clicca su **Applica** e **OK**.

---

## 6. Configurazione `web.config` per IIS

Posiziona il seguente file in `C:\inetpub\wwwroot\it.gussrl.timbra\wwwroot\web.config`:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<configuration>
  <system.webServer>
    <!-- Documento predefinito -->
    <defaultDocument>
      <files>
        <clear />
        <add value="index.html" />
      </files>
    </defaultDocument>

    <rewrite>
      <rules>
        <!-- REGOLA 1: Reverse Proxy per tutte le API verso Node.js sulla porta 3000 -->
        <rule name="ReverseProxyToBackend" stopProcessing="true">
          <match url="^v1/(.*)" />
          <action type="Rewrite" url="http://127.0.0.1:3000/v1/{R:1}" appendQueryString="true" />
        </rule>

        <!-- REGOLA 2: Supporto SPA React (tutte le altre rotte caricano index.html) -->
        <rule name="ReactRoutes" stopProcessing="true">
          <match url=".*" />
          <conditions logicalGrouping="MatchAll">
            <add input="{REQUEST_FILENAME}" matchType="IsFile" negate="true" />
            <add input="{REQUEST_FILENAME}" matchType="IsDirectory" negate="true" />
          </conditions>
          <action type="Rewrite" url="/index.html" />
        </rule>
      </rules>
    </rewrite>

    <!-- Supporto MIME Types per file PWA -->
    <staticContent>
      <remove fileExtension=".json" />
      <mimeMap fileExtension=".json" mimeType="application/json" />
      <remove fileExtension=".webmanifest" />
      <mimeMap fileExtension=".webmanifest" mimeType="application/manifest+json" />
    </staticContent>
  </system.webServer>
</configuration>
```

---

## 7. Configurazione del Backend (`.env`)

Dentro `C:\inetpub\wwwroot\it.gussrl.timbra\backend\.env`:

```env
# URL dell'istanza OrangeHRM
URL=https://hr.gussrl.it
OHRM_BASE_URL=https://hr.gussrl.it

# Credenziali utente per la sessione presenze
USER=davide.giusto
PASS=la_tua_password

# Porta locale su cui ascolta Node.js
PORT=3000
NODE_ENV=production

# Sicurezza e Autenticazione (PWA + Alexa)
APP_PIN=1234
ALEXA_API_KEY=timbra-alexa-secret-key-2026
JWT_SECRET=super-secret-jwt-key-for-timbra-production-32-chars-min
```

---

## 8. Avvio del Servizio Backend

### Test Immediato da riga di comando:
```cmd
cd C:\inetpub\wwwroot\it.gussrl.timbra\backend
node dist/server.js
```
Output atteso:
```text
[server] In ascolto su http://0.0.0.0:3000
Server listening at http://127.0.0.1:3000
```

### Configurazione Permanente con PM2 (Consigliata in Produzione):
Per fare in modo che il backend rimanga sempre attivo in background e riparta automaticamente anche dopo un riavvio del server Windows:

```cmd
# 1. Installa PM2 e il servizio Windows a livello globale
npm install -g pm2 pm2-windows-service

# 2. Posizionati nella cartella del backend
cd C:\inetpub\wwwroot\it.gussrl.timbra\backend

# 3. Avvia il backend con nome identificativo
pm2 start dist/server.js --name "timbra-api"

# 4. Salva la configurazione di PM2 per il riavvio automatico
pm2 save

# 5. Configura il demone di avvio come servizio Windows (eseguire una volta sola)
pm2-service-install
```

Comandi utili di gestione:
* Controllare lo stato: `pm2 status`
* Visualizzare i log live: `pm2 logs timbra-api`
* Riavviare il backend: `pm2 restart timbra-api`

---

## 9. Risoluzione Problemi Frequenti (Troubleshooting)

| Sintomo | Causa probabile | Soluzione |
|---|---|---|
| **403.14 Forbidden** all'apertura del sito | Il percorso fisico del sito in IIS punta a `it.gussrl.timbra` anziché alla sottocartella `wwwroot`. | Modificare le *Impostazioni di base* del sito in IIS impostando `...\wwwroot`. |
| **403 Forbidden** generico | Mancano i permessi di lettura per l'utente anonimo. | Aggiungere `IUSR` e `IIS_IUSRS` con permessi di *Lettura ed esecuzione* su `wwwroot`. |
| **404 Not Found** su `/v1/attendance/status` (l'app mostra *"Impossibile sincronizzare lo stato"* e nessun log su Node) | ARR Proxy non abilitato in IIS. | Gestione IIS → Clicca sul Server → *Application Request Routing Cache* → *Server Proxy Settings* → spunta **Enable proxy** → *Apply*. |
| **502 Bad Gateway** sulle chiamate API | Il backend Node.js non è attivo sulla porta 3000. | Verificare che `node dist/server.js` o `pm2` sia in esecuzione sulla porta 3000. |
| **502 / Timeout su OrangeHRM** | Il server Windows non riesce a raggiungere `https://hr.gussrl.it` (`192.168.1.26`). | Verificare che il tunnel Wireguard sia attivo e che `curl https://hr.gussrl.it` risponda. |
| `ENOENT: r:\dg\Orange\.env` all'avvio | Vecchia versione compilata con percorso locale hardcoded. | Usare l'ultimo `dist/` aggiornato con caricamento del `.env` relativo alla cartella di lavoro corrente. |
