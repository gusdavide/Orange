# 04 — Regole temporali, note e idempotenza

Questa è la specifica **normativa** del comportamento: se codice e questo documento divergono, vince il documento (e va aggiornato il test).

---

## 1. Modello del tempo

| Concetto | Definizione | Dove vive |
|---|---|---|
| **`now`** | Istante corrente **del server Timbra** (NTP), non del telefono | backend |
| **`targetAt`** | Istante (UTC) che deve *risultare* nella timbratura | backend |
| **`runAt`** | Istante (UTC) in cui il worker esegue la chiamata | job |
| **`tz`** | Fuso IANA del dipendente (`Europe/Rome`) | profilo |
| **`userDate`/`userTime`** | Data/ora locali derivate da `targetAt` in `tz` | payload OrangeHRM |
| **`offset`** | Offset del fuso **a `targetAt`** (1 o 2 per Roma) | payload OrangeHRM |

Regole:

- `now` è sempre del server. Il client può proporre un orario, mai imporre "adesso".
- La conversione UTC → locale usa un database di fusi (Temporal, Luxon, `Intl`), **mai** un offset fisso.
- `targetAt` ha precisione al **minuto** per OrangeHRM (`time` = `HH:MM`); i secondi del jitter non finiscono nel record.
- Tutti gli istanti sono salvati in UTC (`timestamptz`); la UI li formatta nel fuso del dipendente.

---

## 2. Input accettati

```ts
type When =
  | { type: 'NOW' }
  | { type: 'RELATIVE'; minutes: number }        // -10 = 10 minuti fa, +15 = tra 15 minuti
  | { type: 'AT'; date?: string; time: string }; // "15:00", "2026-11-04T09:00"
```

Esempi di come i client traducono il linguaggio naturale:

| Frase | `When` |
|---|---|
| "adesso", "ora", "subito" | `{ type: 'NOW' }` |
| "10 minuti fa", "dieci minuti fa" | `{ type: 'RELATIVE', minutes: -10 }` |
| "tra 10 minuti", "fra un quarto d'ora" | `{ type: 'RELATIVE', minutes: 10 }` |
| "alle 15", "alle 15:00", "per le tre" | `{ type: 'AT', time: '15:00' }` |
| "domani alle 9" (opzionale) | `{ type: 'AT', date: '2026-11-04', time: '09:00' }` |

La risoluzione dell'ora ambigua ("alle 3") è responsabilità del client/NLU: in italiano "alle 3" = 03:00 o 15:00? Per Timbra si assume **24h** esplicito; Alexa usa `AMAZON.TIME` che restituisce un valore interpretato (documentare la conferma vocale).

---

## 3. Parametri di policy

| Parametro | Default | Significato |
|---|---|---|
| `JITTER_SECONDS` | `20` | Ampiezza jitter: `U(−J, +J)` |
| `SCHEDULE_MIN_LEAD_SECONDS` | `90` | Sotto questa distanza dal target non si schedula: si esegue subito |
| `LATE_GRACE_SECONDS` | `60` | Quanto un target passato è ancora "accettabile" come immediato |
| `MAX_BACKDATE_MINUTES` | `1440` | Arretrato massimo consentito (24 h) |
| `MAX_SCHEDULE_DAYS` | `7` | Orizzonte massimo di schedulazione |
| `EXECUTION_TOLERANCE_SECONDS` | `120` | Oltre questo ritardo, un job in retry viene rieseguito con l'ora corrente + nota |
| `PUNCH_MIN_INTERVAL_SECONDS` | `3` | Anti-doppio-tap sulla **stessa azione** (l'idempotenza copre i retry) |

Tutti configurabili per tenant (quando esisterà il multitenancy).

---

## 4. Algoritmo di risoluzione

```ts
function resolvePunch(input: {
  action: 'IN' | 'OUT';
  when: When;
  now: Temporal.Instant;
  tz: string;
  canChangeTime: boolean;
}): ResolvedPunch {
  const { when, now, tz } = input;
  const nowZdt = now.toZonedDateTimeISO(tz);

  if (when.type === 'NOW') {
    return { mode: 'NOW', targetAt: now, executeAt: now, autoNote: null };
  }

  if (when.type === 'RELATIVE') {
    const target = now.add({ minutes: when.minutes });
    if (when.minutes < 0) {
      assertWithinBackdateLimit(target, now);
      return {
        mode: 'BACKDATED',
        targetAt: target,
        executeAt: now,
        autoNote: `Timbratura arretrata: ${fmt(target, tz)} (${fmt(now, tz)} − ${Math.abs(when.minutes)} min)`,
      };
    }
    if (when.minutes * 60 <= SCHEDULE_MIN_LEAD_SECONDS) {
      return { mode: 'NOW', targetAt: target, executeAt: now, autoNote: `ore ${fmt(target, tz)}` };
    }
    return schedule(target, now, tz, `Timbratura programmata per le ${fmt(target, tz)}`);
  }

  // when.type === 'AT'
  const target = zonedDateTime(when.date ?? nowZdt.toPlainDate(), when.time, tz).toInstant();
  const deltaSec = target.epochSeconds - now.epochSeconds;

  if (deltaSec < -LATE_GRACE_SECONDS) {
    // richiesta già passata: timbra subito, annota l'orario voluto
    return { mode: 'LATE', targetAt: now, executeAt: now, autoNote: `ore ${fmt(target, tz)}` };
  }
  if (deltaSec <= SCHEDULE_MIN_LEAD_SECONDS) {
    // troppo vicino (o leggermente passato): immediato
    return { mode: 'NOW', targetAt: now, executeAt: now, autoNote: `ore ${fmt(target, tz)}` };
  }
  return schedule(target, now, tz, `Timbratura programmata per le ${fmt(target, tz)}`);
}
```

### 4.1 Tabella decisionale

| Tipo input | `targetAt − now` | `mode` | Esecuzione | `targetAt` registrato | Nota automatica |
|---|---|---|---|---|---|
| `NOW` | ~0 | `NOW` | subito | `now` | — |
| `RELATIVE −N` | negativo | `BACKDATED` | subito | `now − N` | `Timbratura arretrata: HH:MM (HH:MM − N min)` |
| `RELATIVE +N` | `0 < Δ ≤ 90 s` | `NOW` | subito | `now` | `ore HH:MM` |
| `RELATIVE +N` | `Δ > 90 s` | `SCHEDULED` | job | target | `Timbratura programmata per le HH:MM` |
| `AT` | `Δ < −60 s` | `LATE` | subito | `now` | `ore HH:MM` |
| `AT` | `−60 s ≤ Δ ≤ 90 s` | `NOW` | subito | `now` | `ore HH:MM` |
| `AT` | `Δ > 90 s` | `SCHEDULED` | job | target | `Timbratura programmata per le HH:MM` |

> `mode` è un valore **nostro**, non di OrangeHRM: serve per UI, note e audit.

---

## 5. Jitter: cosa varia e cosa no

**Requisito**: "timbra tra tot minuti … con operazione schedulata (±20 sec random)".

Distinzione fondamentale:

| | Cosa è affetto dal jitter |
|---|---|
| `runAt` (quando parte la chiamata) | **Sì**: `targetAt + U(−20, +20) s` |
| `targetAt` (orario registrato) | **No**: resta `HH:MM` esatto |

```ts
const jitterSeconds = uniformInt(-JITTER_SECONDS, +JITTER_SECONDS);
const runAt = targetAt.add({ seconds: jitterSeconds });
```

Esempio: target `15:00:00`, jitter `−11 s` → la chiamata parte alle `14:59:49`, ma il payload invia `time: "15:00"` e `date` corretta. Il record risulta **15:00**, come richiesto.

### 5.1 Perché il jitter non deve spostare l'orario

- L'utente ha chiesto "alle 15:00": un record alle 14:59 non è ciò che ha chiesto.
- Il jitter serve solo a evitare il picco di richieste allo stesso secondo (es. fine turno).
- Se il fuso/API arrotonda al minuto, il jitter sui secondi è invisibile nel record.

### 5.2 Vincolo `canUserChangeCurrentTime = false`

OrangeHRM accetta solo orari entro **±180 s** (verificato in `MyAttendanceRecordAPI`). Con jitter ±20 s siamo dentro, **ma** un retry tardivo può uscire dalla finestra:

| Situazione | Payload |
|---|---|
| `canChangeTime = true` | sempre `targetAt` (esatto) |
| `canChangeTime = false` | `targetAt` finché `|now_exec − targetAt| ≤ 120 s` (margine prudenziale sui 180 s consentiti); oltre, si invia **l'ora corrente** e si aggiunge `ore HH:MM` alla nota |

Questo garantisce che un job in ritardo non fallisca e che l'intenzione resti tracciata.

### 5.3 Clamp

- `runAt` non può essere nel passato: `runAt = max(runAt, now + 2s)`.
- Se `runAt − now < 2 s` → esecuzione immediata (evita job inutili).
- Jitter mai superiore a metà del lead time.

---

## 6. Note

### 6.1 Limite

- v2: **250 caratteri** (codice: `PARAMETER_RULE_NOTE_MAX_LENGTH = 250`).
- v1: 255.
- Timbra usa un **budget di 240 caratteri** per lasciare margine e evitare errori di encoding.

### 6.2 Composizione

```ts
function buildNote(userNote: string | null, autoNote: string | null): string | null {
  const clean = (userNote ?? '').replace(/\s+/g, ' ').trim();
  const auto = autoNote?.trim() ?? '';

  if (!clean && !auto) return null;
  if (!clean) return clamp(auto, 240);
  if (!auto) return clamp(clean, 240);

  const sep = ' | ';
  const availableForUser = 240 - auto.length - sep.length;
  return `${clamp(clean, Math.max(0, availableForUser))}${sep}${auto}`;
}
```

- L'**auto-nota non viene mai troncata**: si tronca prima la nota utente (con `…`).
- Caratteri speciali/emoji: contare i **code point** (`[...str].length`), non i byte.
- La nota viene inviata **una sola volta** in creazione; per l'uscita è `punchOutNote`.

### 6.3 Template ufficiali

| Caso | `autoNote` | Esempio |
|---|---|---|
| Arretrata | `Timbratura arretrata: {target HH:MM} ({now HH:MM} − {N} min)` | `Timbratura arretrata: 08:50 (09:00 − 10 min)` |
| Programmata | `Timbratura programmata per le {target HH:MM}` | `Timbratura programmata per le 15:00` |
| Tardiva (`LATE`) | `ore {HH:MM}` | `ore 15:00` |
| Immediata vicina al target | `ore {HH:MM}` | `ore 15:00` |
| Ritardo di esecuzione | `{autoNote} (eseguita {HH:MM})` | `Timbratura programmata per le 15:00 (eseguita 15:07)` |
| Nota utente | `{userNote} \| {autoNote}` | `Riunione client \| ore 15:00` |

> Il caso `LATE` usa **esattamente** `ore 15:00`, come richiesto. La nota utente, se presente, precede.

### 6.4 Esempi completi

| Richiesta | Ora | Nota risultante |
|---|---|---|
| `Entrata 10 minuti fa`, nota "Traffico" | 09:00 | `Traffico \| Timbratura arretrata: 08:50 (09:00 − 10 min)` |
| `Uscita alle 15:00` (14:20) | 14:20 | `Timbratura programmata per le 15:00` |
| `Uscita alle 15:00` (15:10) | 15:10 | `ore 15:00` |
| `Entrata alle 09:00` (08:59:30) | 08:59:30 | `ore 09:00` |
| `Entrata adesso` senza nota | 09:12 | *(nessuna nota)* |
| `Uscita tra 10 minuti`, nota "Palestra" | 17:00 | `Palestra \| Timbratura programmata per le 17:10` |

---

## 7. Mapping verso OrangeHRM

```ts
function toOhrPayload(r: ResolvedPunch, tz: string, note: string | null) {
  const zdt = r.targetAt.toZonedDateTimeISO(tz); // gestisce DST
  return {
    date: zdt.toPlainDate().toString(),
    time: `${pad(zdt.hour)}:${pad(zdt.minute)}`,
    timezoneOffset: offsetHours(zdt), // numero: 1, 2, -5, 5.5
    timezoneName: tz,
    note,
  };
}
```

- L'orario viene **troncato al minuto** (non arrotondato): `15:00:59` → `15:00`.
- Se l'utente chiede "10 minuti fa" alle `00:05`, `targetAt` è del giorno prima: `date` cambia automaticamente.
- Se la pay policy arrotonda, l'orario visualizzato può differire: dopo la scrittura, rileggere `GET latest` e salvare l'orario effettivo in audit.

---

## 8. Fusi orari e ora legale

### 8.1 Regole

1. Il fuso è quello del **profilo dipendente**, non del dispositivo.
2. L'offset è calcolato **all'istante target**.
3. Un cambio di fuso (trasferta) va registrato come eccezione esplicita, non dedotto dal GPS.

### 8.2 Ora legale

| Caso | Esempio (`Europe/Rome`) | Policy |
|---|---|---|
| **Gap** (ora inesistente) | 2026-03-29 02:30 | spostare a `03:30`, aggiungere `(ora legale)` alla nota, avvisare l'utente |
| **Ambiguità** (ora doppia) | 2026-10-25 02:30 | scegliere la **prima** occorrenza (CEST, offset +2), nota `(prima occorrenza)` |
| Normale | — | nessuna azione |

Implementazione: `Temporal.ZonedDateTime.from({ ... }, { disambiguation: 'compatible' })` per il gap; per l'ambiguità usare `offset: 'earlier'` esplicito.

### 8.3 Turni notturni

- Un'uscita alle `00:30` del giorno dopo ha `date` = giorno dopo.
- OrangeHRM calcola la durata incrociando i timestamp UTC: nessun campo "giorno di competenza" da inviare in v2.
- La UI deve mostrare "turno del 3 → uscita 4 alle 00:30" per evitare confusione.

---

## 9. Clock skew

| Fonte | Uso |
|---|---|
| Orologio server Timbra (NTP) | fonte primaria per `now` |
| `GET /api/v2/attendance/current-datetime` | cross-check |
| Orologio dispositivo | **mai** usato per decisioni |

Policy:

- Se `|skew| > 60 s` rispetto a OrangeHRM → log `WARN`, usa comunque il server Timbra (NTP) e mostra un avviso in console.
- Se `|skew| > 300 s` → blocca le timbrature immediate con `503 CLOCK_SKEW` e allerta.
- Il `requestedAt` del client viene salvato solo per audit, non usato per calcolare l'orario.

---

## 10. Idempotenza

### 10.1 Chiavi

- `clientRequestId` (UUID v7) generato dal client per ogni **azione utente** (non per ogni retry).
- Unique constraint `(employee_link_id, client_request_id)`.
- In alternativa/aggiunta: header `Idempotency-Key`.

### 10.2 Comportamento

| Scenario | Esito |
|---|---|
| Stessa richiesta, stesso body | `200/202` con la **stessa** risposta |
| Stessa chiave, body diverso | `409 IDEMPOTENCY_CONFLICT` |
| Retry dopo timeout, timbratura già avvenuta | il worker confronta lo stato OrangeHRM e chiude il job come `DONE` senza seconda chiamata |
| Doppio tap a 2 s di distanza con chiavi diverse | `429 TOO_MANY_REQUESTS` (anti-abuse) |

### 10.3 Verifica pre-esecuzione (job)

```ts
async function executeIdempotently(req: PunchRequest) {
  const latest = await ohr.getLatest(req.empNumber);

  if (req.action === 'IN') {
    if (latest?.state === 'PUNCHED_IN' && sameMinute(latest.punchIn, req.targetAt)) {
      return alreadyApplied(latest); // nessuna nuova chiamata
    }
    if (latest?.state === 'PUNCHED_OUT' && isSameRequest(latest, req)) {
      return alreadyApplied(latest);
    }
  }

  if (req.action === 'OUT') {
    if (latest?.state === 'PUNCHED_OUT' && latest.punchOut && sameMinute(latest.punchOut, req.targetAt)) {
      return alreadyApplied(latest);
    }
  }

  return ohr.apply(req);
}
```

> La finestra di confronto è al minuto (±60 s), perché OrangeHRM non memorizza i secondi.

---

## 11. Catalogo dei casi limite

| # | Caso | Comportamento atteso |
|---|---|---|
| 1 | "10 minuti fa" a `00:05` | `date` = giorno precedente, `time` = `23:55`. |
| 2 | "tra 10 minuti" a `23:55` | `date` = giorno successivo, `00:05`. |
| 3 | Target nel gap DST | spostato avanti di 1 h + nota. |
| 4 | Target ambiguo DST | prima occorrenza + nota. |
| 5 | `canUserChangeCurrentTime=false` + arretrato | `422 BACKDATING_NOT_ALLOWED`, nessuna chiamata. |
| 6 | `canUserChangeCurrentTime=false` + job in ritardo > 120 s | invia ora corrente, nota `… (eseguita HH:MM)`. |
| 7 | Record aperto di ieri | `409 OPEN_RECORD_PREVIOUS_DAY` con azioni proposte. |
| 8 | Uscita senza entrata | `409 NO_OPEN_PUNCH`. |
| 9 | Doppia uscita | `409 ALREADY_PUNCHED_OUT`. |
| 10 | Entrata mentre si è già dentro | `409 ALREADY_PUNCHED_IN` (o `OHRM_OVERLAP_IN`). |
| 11 | Overlap su orario arretrato | `422 OHRM_OVERLAP_IN/OUT` con record in conflitto. |
| 12 | Nota > 240 caratteri | troncata con `…`, auto-nota integra. |
| 13 | Job eseguito due volte (crash) | seconda esecuzione riconosce lo stato e non timbra. |
| 14 | Job scaduto e annullato dall'utente | `CANCELED`, nessuna chiamata. |
| 15 | Timbra + annulla a 5 s dall'esecuzione | rifiutato (`409 TOO_LATE_TO_CANCEL`), con suggerimento di correggere dopo. |
| 16 | Due job sullo stesso minuto | il secondo viene rifiutato (`409 SCHEDULE_CONFLICT`) o accorpato. |
| 17 | Utente in trasferta con fuso diverso | usa il fuso profilo; se diverso da quello del device, avvisa. |
| 18 | Telefono offline | la richiesta resta in coda locale; al ritorno, se il target è passato oltre la grazia → `LATE` con nota. |
| 19 | Ora del telefono errata | irrilevante per `NOW`; per `AT` viene interpretata nel fuso del server. |
| 20 | Cambio password/revoca OAuth | `401 LINK_EXPIRED`, richiedere linking. |
| 21 | IP non in whitelist | `403 IP_NOT_ALLOWED` (da OrangeHRM o da reverse proxy). |
| 22 | Pay policy arrotonda | il record può differire: leggere il risultato e mostrarlo. |

---

## 12. Test di riferimento (unit)

| ID | Input | Atteso |
|---|---|---|
| T-01 | `AT 15:00`, now `14:20` | `SCHEDULED`, target `15:00`, `runAt` in `[14:59:40, 15:00:20]` |
| T-02 | `AT 15:00`, now `15:10` | `LATE`, target `15:10`, note `ore 15:00` |
| T-03 | `AT 15:00`, now `14:59:30` | `NOW`, note `ore 15:00` |
| T-04 | `RELATIVE -10`, now `09:00` | `BACKDATED`, target `08:50`, note con `08:50` |
| T-05 | `RELATIVE -10`, now `00:05` | target del giorno prima |
| T-06 | `RELATIVE +10`, now `09:05` | `SCHEDULED`, target `09:15` |
| T-07 | `RELATIVE +1`, now `09:05` | `NOW` (lead time) |
| T-08 | nota utente 200 char + auto 60 | risultato ≤ 240, auto integra |
| T-09 | DST gap | target spostato, nota `(ora legale)` |
| T-10 | DST overlap | prima occorrenza |
| T-11 | doppio job stesso `clientRequestId` | una sola timbratura |
| T-12 | jitter | sempre in `[-20, +20]`, `runAt ≥ now+2s` |
