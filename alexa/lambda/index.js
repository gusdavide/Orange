/**
 * index.js
 * Entrypoint AWS Lambda / Alexa-Hosted per la skill "Timbra" (it-IT).
 */

const Alexa = require('ask-sdk-core');
const timbraClient = require('./timbra-client');
const {
  formatTimeItalian,
  formatMinutesItalian,
  parseIsoDuration,
  normalizeTime,
} = require('./speech-helpers');

/**
 * Normalizza il testo dello slot action in 'IN' o 'OUT'.
 */
function resolveAction(slotValue) {
  if (!slotValue) return null;
  const val = slotValue.toLowerCase().trim();
  if (['entrata', 'ingresso', 'entrare', 'inizio', 'entra'].some((k) => val.includes(k))) {
    return 'IN';
  }
  if (['uscita', 'uscire', 'fine', 'esci'].some((k) => val.includes(k))) {
    return 'OUT';
  }
  return null;
}

function getActionLabel(action) {
  return action === 'IN' ? 'entrata' : 'uscita';
}

// -----------------------------------------------------------------------------
// LaunchRequestHandler
// -----------------------------------------------------------------------------
const LaunchRequestHandler = {
  canHandle(handlerInput) {
    return Alexa.getRequestType(handlerInput.requestEnvelope) === 'LaunchRequest';
  },
  handle(handlerInput) {
    const speechText =
      'Benvenuto in Timbra. Puoi dire: timbra entrata, timbra uscita, oppure stato.';
    const repromptText =
      'Cosa vuoi fare? Puoi dire timbra entrata, timbra uscita, oppure chiedi lo stato.';

    return handlerInput.responseBuilder
      .speak(speechText)
      .reprompt(repromptText)
      .withSimpleCard('Timbra', 'Pronuncia ad es.: "timbra entrata adesso" o "stato"')
      .getResponse();
  },
};

// -----------------------------------------------------------------------------
// PunchIntentHandler
// -----------------------------------------------------------------------------
const PunchIntentHandler = {
  canHandle(handlerInput) {
    return (
      Alexa.getRequestType(handlerInput.requestEnvelope) === 'IntentRequest' &&
      Alexa.getIntentName(handlerInput.requestEnvelope) === 'PunchIntent'
    );
  },
  async handle(handlerInput) {
    const { requestEnvelope, responseBuilder, attributesManager } = handlerInput;
    const slots = requestEnvelope.request.intent.slots || {};
    const session = attributesManager.getSessionAttributes();

    const action = resolveAction(slots.action?.value) || session.pendingAction;
    const rawTime = slots.time?.value;
    const rawDuration = slots.duration?.value;

    if (!action) {
      session.pendingAction = null;
      attributesManager.setSessionAttributes(session);
      return responseBuilder
        .speak("Vuoi timbrare l'entrata o l'uscita?")
        .reprompt("Dimmi se desideri timbrare l'entrata o l'uscita.")
        .getResponse();
    }

    session.pendingAction = action;

    // Caso 1: Orario specifico già fornito (es. "alle 15:00")
    if (rawTime) {
      const normalized = normalizeTime(rawTime);
      if (normalized) {
        session.pendingWhenType = 'AT';
        session.pendingCustomTime = normalized;
        attributesManager.setSessionAttributes(session);

        const oralTime = formatTimeItalian(normalized);
        const actionLabel = getActionLabel(action);
        const speechText = `Programmo l'${actionLabel} per ${oralTime}. Confermi?`;
        return responseBuilder
          .speak(speechText)
          .reprompt(`Confermi la timbratura per ${oralTime}?`)
          .getResponse();
      }
    }

    // Caso 2: Durata relativa già fornita (es. "tra 10 minuti")
    if (rawDuration) {
      const minutes = parseIsoDuration(rawDuration);
      if (minutes) {
        session.pendingWhenType = 'RELATIVE';
        session.pendingRelativeMinutes = minutes;
        attributesManager.setSessionAttributes(session);

        const durationOral = formatMinutesItalian(minutes);
        const actionLabel = getActionLabel(action);
        const speechText = `Programmo l'${actionLabel} tra ${durationOral}. Confermi?`;
        return responseBuilder
          .speak(speechText)
          .reprompt(`Confermi la timbratura tra ${durationOral}?`)
          .getResponse();
      }
    }

    // Caso 3: Nessun orario specificato nella frase
    attributesManager.setSessionAttributes(session);
    return responseBuilder
      .speak('A che ora? Puoi dire adesso, tra dieci minuti, oppure alle quindici.')
      .reprompt('Dimmi adesso, tra dieci minuti, oppure alle quindici.')
      .getResponse();
  },
};

// -----------------------------------------------------------------------------
// NowIntentHandler ("adesso", "ora", "subito")
// -----------------------------------------------------------------------------
const NowIntentHandler = {
  canHandle(handlerInput) {
    return (
      Alexa.getRequestType(handlerInput.requestEnvelope) === 'IntentRequest' &&
      Alexa.getIntentName(handlerInput.requestEnvelope) === 'NowIntent'
    );
  },
  async handle(handlerInput) {
    const { attributesManager, responseBuilder } = handlerInput;
    const session = attributesManager.getSessionAttributes();
    const action = session.pendingAction;

    if (!action) {
      return responseBuilder
        .speak("Vuoi timbrare l'entrata o l'uscita?")
        .reprompt("Dimmi se desideri timbrare l'entrata o l'uscita.")
        .getResponse();
    }

    try {
      const res = await timbraClient.punch({ action, whenType: 'NOW' });
      const actionLabel = getActionLabel(action);
      const nowStr = new Date().toLocaleTimeString('it-IT', {
        timeZone: 'Europe/Rome',
        hour: '2-digit',
        minute: '2-digit',
      });
      const oralTime = formatTimeItalian(nowStr);

      attributesManager.setSessionAttributes({});
      const speech = `Fatto. ${actionLabel.charAt(0).toUpperCase() + actionLabel.slice(1)} registrata per ${oralTime}.`;

      return responseBuilder
        .speak(speech)
        .withSimpleCard('Timbra Presenze', `${actionLabel.toUpperCase()}: ${nowStr}`)
        .withShouldEndSession(true)
        .getResponse();
    } catch (err) {
      return handleApiError(responseBuilder, err);
    }
  },
};

// -----------------------------------------------------------------------------
// AtTimeIntentHandler ("alle 15", "per le 9")
// -----------------------------------------------------------------------------
const AtTimeIntentHandler = {
  canHandle(handlerInput) {
    return (
      Alexa.getRequestType(handlerInput.requestEnvelope) === 'IntentRequest' &&
      Alexa.getIntentName(handlerInput.requestEnvelope) === 'AtTimeIntent'
    );
  },
  async handle(handlerInput) {
    const { requestEnvelope, attributesManager, responseBuilder } = handlerInput;
    const session = attributesManager.getSessionAttributes();
    const action = session.pendingAction;
    const rawTime = requestEnvelope.request.intent.slots?.time?.value;

    if (!action) {
      return responseBuilder
        .speak("Vuoi timbrare l'entrata o l'uscita?")
        .reprompt("Dimmi se desideri timbrare l'entrata o l'uscita.")
        .getResponse();
    }

    const normalized = normalizeTime(rawTime);
    if (!normalized) {
      return responseBuilder
        .speak('Non ho capito bene l\'orario. Puoi ripetere, ad esempio dicendo alle quindici?')
        .reprompt('Dimmi un orario come alle quindici o alle nove e mezza.')
        .getResponse();
    }

    session.pendingWhenType = 'AT';
    session.pendingCustomTime = normalized;
    attributesManager.setSessionAttributes(session);

    const oralTime = formatTimeItalian(normalized);
    const actionLabel = getActionLabel(action);
    return responseBuilder
      .speak(`Programmo l'${actionLabel} per ${oralTime}. Confermi?`)
      .reprompt(`Confermi la timbratura per ${oralTime}?`)
      .getResponse();
  },
};

// -----------------------------------------------------------------------------
// RelativeTimeIntentHandler ("tra 10 minuti", "fra mezz'ora")
// -----------------------------------------------------------------------------
const RelativeTimeIntentHandler = {
  canHandle(handlerInput) {
    return (
      Alexa.getRequestType(handlerInput.requestEnvelope) === 'IntentRequest' &&
      Alexa.getIntentName(handlerInput.requestEnvelope) === 'RelativeTimeIntent'
    );
  },
  async handle(handlerInput) {
    const { requestEnvelope, attributesManager, responseBuilder } = handlerInput;
    const session = attributesManager.getSessionAttributes();
    const action = session.pendingAction;
    const rawDuration = requestEnvelope.request.intent.slots?.duration?.value;

    if (!action) {
      return responseBuilder
        .speak("Vuoi timbrare l'entrata o l'uscita?")
        .reprompt("Dimmi se desideri timbrare l'entrata o l'uscita.")
        .getResponse();
    }

    const minutes = parseIsoDuration(rawDuration);
    if (!minutes) {
      return responseBuilder
        .speak('Non ho capito l\'intervallo. Puoi ripetere, ad esempio tra dieci minuti?')
        .reprompt('Dimmi ad esempio: tra dieci minuti, o tra mezz\'ora.')
        .getResponse();
    }

    session.pendingWhenType = 'RELATIVE';
    session.pendingRelativeMinutes = minutes;
    attributesManager.setSessionAttributes(session);

    const durationOral = formatMinutesItalian(minutes);
    const actionLabel = getActionLabel(action);
    return responseBuilder
      .speak(`Programmo l'${actionLabel} tra ${durationOral}. Confermi?`)
      .reprompt(`Confermi la timbratura tra ${durationOral}?`)
      .getResponse();
  },
};

// -----------------------------------------------------------------------------
// AMAZON.YesIntentHandler (Conferma di un'operazione pianificata)
// -----------------------------------------------------------------------------
const YesIntentHandler = {
  canHandle(handlerInput) {
    return (
      Alexa.getRequestType(handlerInput.requestEnvelope) === 'IntentRequest' &&
      Alexa.getIntentName(handlerInput.requestEnvelope) === 'AMAZON.YesIntent'
    );
  },
  async handle(handlerInput) {
    const { attributesManager, responseBuilder } = handlerInput;
    const session = attributesManager.getSessionAttributes();

    if (!session.pendingAction) {
      return responseBuilder
        .speak('Non c\'è nessuna operazione in sospeso da confermare. Puoi dire: timbra entrata o timbra uscita.')
        .reprompt('Cosa vuoi fare?')
        .getResponse();
    }

    const action = session.pendingAction;
    const whenType = session.pendingWhenType || 'NOW';
    const customTime = session.pendingCustomTime;
    const relativeMinutes = session.pendingRelativeMinutes;

    try {
      const res = await timbraClient.punch({
        action,
        whenType,
        customTime,
        relativeMinutes,
      });

      attributesManager.setSessionAttributes({});
      const actionLabel = getActionLabel(action);

      let speech = `Fatto. Timbratura ${actionLabel} programmata con successo.`;
      if (res.scheduledFor) {
        speech = `Fatto. ${actionLabel.charAt(0).toUpperCase() + actionLabel.slice(1)} programmata per le ${res.scheduledFor.slice(0, 5)}.`;
      }

      return responseBuilder
        .speak(speech)
        .withSimpleCard('Timbra Presenze', speech)
        .withShouldEndSession(true)
        .getResponse();
    } catch (err) {
      return handleApiError(responseBuilder, err);
    }
  },
};

// -----------------------------------------------------------------------------
// AMAZON.NoIntentHandler (Annullamento della richiesta in corso)
// -----------------------------------------------------------------------------
const NoIntentHandler = {
  canHandle(handlerInput) {
    return (
      Alexa.getRequestType(handlerInput.requestEnvelope) === 'IntentRequest' &&
      Alexa.getIntentName(handlerInput.requestEnvelope) === 'AMAZON.NoIntent'
    );
  },
  handle(handlerInput) {
    handlerInput.attributesManager.setSessionAttributes({});
    return handlerInput.responseBuilder
      .speak("D'accordo, operazione annullata. Nessuna timbratura registrata.")
      .withShouldEndSession(true)
      .getResponse();
  },
};

// -----------------------------------------------------------------------------
// StatusIntentHandler ("stato", "a che punto sono", "quante ore ho lavorato")
// -----------------------------------------------------------------------------
const StatusIntentHandler = {
  canHandle(handlerInput) {
    return (
      Alexa.getRequestType(handlerInput.requestEnvelope) === 'IntentRequest' &&
      Alexa.getIntentName(handlerInput.requestEnvelope) === 'StatusIntent'
    );
  },
  async handle(handlerInput) {
    const { responseBuilder } = handlerInput;

    try {
      const status = await timbraClient.getStatus();
      const current = status.current;
      const todayStats = status.todayStats;
      const scheduledJobs = status.scheduledJobs || [];

      let speech = '';
      if (current && current.state === 'ENTRATO') {
        const timePart = current.punchInLocalTime ? current.punchInLocalTime.split(' ')[1]?.slice(0, 5) : '';
        const oralTime = timePart ? formatTimeItalian(timePart) : '';
        speech = `Risulti al lavoro${oralTime ? ` dalle ${oralTime}` : ''}.`;
      } else {
        speech = 'Al momento non risulti in servizio.';
      }

      if (todayStats && todayStats.totalWorkedMinutesFormatted) {
        const [h, m] = todayStats.totalWorkedMinutesFormatted.split(':').map(Number);
        const totalMin = h * 60 + m;
        speech += ` Oggi hai lavorato in totale per ${formatMinutesItalian(totalMin)}.`;
      }

      if (scheduledJobs.length > 0) {
        const first = scheduledJobs[0];
        const jobAction = first.action === 'IN' ? 'entrata' : 'uscita';
        const jobTime = first.runAt ? first.runAt.slice(0, 5) : '';
        speech += ` Hai una timbratura di ${jobAction} programmata per le ${jobTime}.`;
      }

      return responseBuilder
        .speak(speech)
        .withSimpleCard(
          'Stato Presenze',
          `${current?.state === 'ENTRATO' ? 'AL LAVORO' : 'FUORI'}\nTotale oggi: ${todayStats?.totalWorkedMinutesFormatted || '0:00'}`
        )
        .withShouldEndSession(true)
        .getResponse();
    } catch (err) {
      return handleApiError(responseBuilder, err);
    }
  },
};

// -----------------------------------------------------------------------------
// CancelScheduledIntentHandler ("annulla timbratura programmata")
// -----------------------------------------------------------------------------
const CancelScheduledIntentHandler = {
  canHandle(handlerInput) {
    return (
      Alexa.getRequestType(handlerInput.requestEnvelope) === 'IntentRequest' &&
      Alexa.getIntentName(handlerInput.requestEnvelope) === 'CancelScheduledIntent'
    );
  },
  async handle(handlerInput) {
    const { responseBuilder } = handlerInput;

    try {
      const res = await timbraClient.cancelScheduledJobs();
      const speech =
        res.cancelledCount > 0
          ? 'Timbratura programmata annullata con successo.'
          : 'Non c\'è nessuna timbratura programmata attiva da annullare.';

      return responseBuilder
        .speak(speech)
        .withSimpleCard('Timbra Presenze', speech)
        .withShouldEndSession(true)
        .getResponse();
    } catch (err) {
      return handleApiError(responseBuilder, err);
    }
  },
};

// -----------------------------------------------------------------------------
// AMAZON.HelpIntentHandler
// -----------------------------------------------------------------------------
const HelpIntentHandler = {
  canHandle(handlerInput) {
    return (
      Alexa.getRequestType(handlerInput.requestEnvelope) === 'IntentRequest' &&
      Alexa.getIntentName(handlerInput.requestEnvelope) === 'AMAZON.HelpIntent'
    );
  },
  handle(handlerInput) {
    const speech =
      'Con Timbra puoi registrare le tue presenze su OrangeHRM. Puoi dire ad esempio: timbra entrata adesso, timbra uscita tra dieci minuti, oppure stato per sapere quanto hai lavorato oggi. Cosa vuoi fare?';

    return handlerInput.responseBuilder
      .speak(speech)
      .reprompt('Puoi dire timbra entrata, timbra uscita, oppure stato.')
      .getResponse();
  },
};

// -----------------------------------------------------------------------------
// AMAZON.CancelIntent & AMAZON.StopIntent
// -----------------------------------------------------------------------------
const CancelAndStopIntentHandler = {
  canHandle(handlerInput) {
    return (
      Alexa.getRequestType(handlerInput.requestEnvelope) === 'IntentRequest' &&
      (Alexa.getIntentName(handlerInput.requestEnvelope) === 'AMAZON.CancelIntent' ||
        Alexa.getIntentName(handlerInput.requestEnvelope) === 'AMAZON.StopIntent')
    );
  },
  handle(handlerInput) {
    return handlerInput.responseBuilder
      .speak('A presto!')
      .withShouldEndSession(true)
      .getResponse();
  },
};

// -----------------------------------------------------------------------------
// AMAZON.FallbackIntentHandler
// -----------------------------------------------------------------------------
const FallbackIntentHandler = {
  canHandle(handlerInput) {
    return (
      Alexa.getRequestType(handlerInput.requestEnvelope) === 'IntentRequest' &&
      Alexa.getIntentName(handlerInput.requestEnvelope) === 'AMAZON.FallbackIntent'
    );
  },
  handle(handlerInput) {
    const speech =
      'Non ho capito la richiesta. Puoi dire: timbra entrata, timbra uscita, oppure stato.';
    return handlerInput.responseBuilder
      .speak(speech)
      .reprompt('Dimmi timbra entrata, timbra uscita, oppure stato.')
      .getResponse();
  },
};

// -----------------------------------------------------------------------------
// SessionEndedRequestHandler
// -----------------------------------------------------------------------------
const SessionEndedRequestHandler = {
  canHandle(handlerInput) {
    return Alexa.getRequestType(handlerInput.requestEnvelope) === 'SessionEndedRequest';
  },
  handle(handlerInput) {
    return handlerInput.responseBuilder.getResponse();
  },
};

// -----------------------------------------------------------------------------
// ErrorHandler
// -----------------------------------------------------------------------------
const ErrorHandler = {
  canHandle() {
    return true;
  },
  handle(handlerInput, error) {
    console.error('Errore gestione Alexa request:', error);
    return handlerInput.responseBuilder
      .speak(
        'Si è verificato un errore temporaneo con il servizio Timbra. Riprova tra poco.'
      )
      .withShouldEndSession(true)
      .getResponse();
  },
};

// -----------------------------------------------------------------------------
// Helper gestione errori API
// -----------------------------------------------------------------------------
function handleApiError(responseBuilder, err) {
  console.error('Errore chiamata Timbra API:', err);
  let msg = 'Non è stato possibile completare la timbratura.';

  if (err.code === 'TIMEOUT') {
    msg = 'Il server Timbra ha impiegato troppo tempo a rispondere. Verifica che la VPN sia collegata.';
  } else if (err.status === 502) {
    msg = 'Impossibile raggiungere OrangeHRM. Verifica che la VPN Wireguard sia attiva.';
  } else if (err.message && err.message.includes('Date And Time Invalid')) {
    msg = 'OrangeHRM non accetta la modifica manuale dell\'orario.';
  }

  return responseBuilder
    .speak(msg)
    .withSimpleCard('Errore Timbra', msg)
    .withShouldEndSession(true)
    .getResponse();
}

// -----------------------------------------------------------------------------
// Export del Lambda Handler
// -----------------------------------------------------------------------------
exports.handler = Alexa.SkillBuilders.custom()
  .addRequestHandlers(
    LaunchRequestHandler,
    PunchIntentHandler,
    NowIntentHandler,
    AtTimeIntentHandler,
    RelativeTimeIntentHandler,
    YesIntentHandler,
    NoIntentHandler,
    StatusIntentHandler,
    CancelScheduledIntentHandler,
    HelpIntentHandler,
    CancelAndStopIntentHandler,
    FallbackIntentHandler,
    SessionEndedRequestHandler
  )
  .addErrorHandlers(ErrorHandler)
  .lambda();
