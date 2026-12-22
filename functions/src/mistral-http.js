"use strict";

/**
 * mistral-http.js — mit Mistral reden.
 *
 * DRITTER SCHNITT aus mistral.js, 31.08.2026. Hier steht alles, was den
 * Netzzugriff betrifft und sonst nichts: Zugangsschluessel holen, Anfrage
 * stellen, Antwort lesen (den Datenstrom liest mistral-strom.js), Zeitgrenzen
 * einhalten, eine Ueberlastmeldung erkennen.
 *
 * WARUM DAS EINE EIGENE DATEI IST: Die Aufrufer weiter oben — der
 * Analyse-Aufruf und die Beast-Werbung — teilen sich genau diese Schicht. Sie
 * stand mitten zwischen ihnen; wer eine Zeitgrenze aendern wollte, musste an
 * mehreren Stellen suchen, ob sie noch woanders gilt.
 *
 * DIE RICHTUNG STIMMT: Diese Datei ruft NICHTS von oben auf. Sie liest die
 * Betriebswerte aus dem Einstellungssatz und gibt Ergebnisse zurueck — mehr
 * nicht. Das Auseinandernehmen der Antworten liegt in mistral-antwort.js.
 */

const { httpFehler, leseFehler, pruefeFehlermeldung, zeitFehler } = require("./mistral-fehler");
const { leseStreamAntwort, _setLiveIntervalMsForTest } = require("./mistral-strom");

const { MISTRAL_ENDPOINT, MISTRAL_MODEL, modellEinstellungen } = require("./config");
const { geltendeWerte } = require("./betriebsprofil");
const { withMistralSlot } = require("./throttle");
/* Workshop 01.10.2026: Ein Verbindungsabriss ("terminated", "fetch failed")
   wird markiert und traegt den schon gelesenen Text mit — mistral.js rettet
   ihn oder fragt einmal neu (verbindungsfehler.js). */
const { markiereAbbruch } = require("./verbindungsfehler");

/* Env-Variable, NICHT hartcodiert. Produktion seit 09.09.2026: MISTRAL_API_KEY_EU
   (an europe-west1 gebunden); lokal bleibt MISTRAL_API_KEY als zweiter Name. */
function getApiKey() {
  const key = process.env.MISTRAL_API_KEY_EU || process.env.MISTRAL_API_KEY;
  if (!key) {
    /** @type {Fehler} */
    const e = new Error("MISTRAL_API_KEY_EU environment variable not set");
    e.code = "no_api_key";
    throw e;
  }
  return key;
}

/** @type {typeof fetch} */
let fetchImpl = (...args) => fetch(...args);

/** @param {typeof fetch|null} impl */
function setFetchForTest(impl) {
  fetchImpl = impl || ((...args) => fetch(...args));
}

/* Ueberlast und Aussetzer (429, 502, 503, 504): Wartezeiten, Retry-After und
   Logzeile je Wiederholung liegen in ueberlast.js (08.09.2026). */
const { WIEDERHOLBARE_STATUS, istUeberlast, ueberlastWartezeiten, planeWiederholung } = require("./ueberlast");

/** v2.5: Wie viele Eingabe-Tokens kamen aus dem Prompt-Cache (10% Preis statt
   100%)? Das ist die einzige belastbare Erfolgskontrolle fuers Caching — ohne
   diese Zahl waere die Ersparnis Behauptung statt Messung.
   Defensiv gegen mehrere Feldnamen: Mistral folgt weitgehend der
   OpenAI-Konvention (`prompt_tokens_details.cached_tokens`), garantiert das
   aber nicht vertraglich. Unbekanntes Feld => 0, nie ein Fehler.
   @param {KiVerbrauch|undefined} usage */
function readCachedTokens(usage) {
  const candidates = [
    usage?.prompt_tokens_details?.cached_tokens,
    usage?.cached_tokens,
    usage?.prompt_cache_hit_tokens,
  ];
  const hit = candidates.find((v) => typeof v === "number");
  return hit || 0;
}

/** REL-01: Jeder Mistral-HTTP-Call läuft durch die Per-Instance-Semaphore aus
   throttle.js. Damit kann eine einzelne Cloud-Function-Instanz bei einem
   Workshop-Burst (viele gleichzeitige Uploads, je 2 Mistral-Calls) nicht mehr
   beliebig viele Requests gleichzeitig gegen Mistrals RPS-Limit feuern —
   überzählige Calls warten geordnet auf einen freien Slot, statt sofort 429 zu
   kassieren. Der Slot wird über die kompletten 429-Retry-Backoffs gehalten,
   was den Burst zusätzlich entzerrt.

   Seit 10.09.2026 gibt es dort nur noch EINEN Takt fuer alle Aufrufe
   (throttle.js): Mistral zaehlt Anfragen, nicht deren Groesse, und es gibt
   nur noch ein Modell.
   @param {KiAufruf} options
   @returns {Promise<KiAufrufErgebnis>} */
async function callMistralRaw(options) {
  /* waitMs misst, wie lange der Call auf einen freien Semaphore-Slot UND einen
     Token-Bucket-Tick gewartet hat — der reine Drossel-Anteil an der Wartezeit.
     httpMs (in callMistralRawUnthrottled gemessen) ist davon getrennt der reine
     Mistral-Roundtrip. Beide zusammen erlauben nach einem Workshop die Frage zu
     beantworten: bremst Mistral oder bremsen wir? */
  const t0 = Date.now();
  let waitMs = 0;
  /* Die Drosselwerte kommen aus dem Einstellungssatz und werden hier
     durchgereicht — an EINER Stelle, statt in jedem einzelnen Aufrufer. Der
     Satz liegt im Zwischenspeicher, der Aufruf kostet nichts. */
  const { werte } = await betriebswerteOderAbbruch();
  /* Die Zeitgrenze des Einzelaufrufs kommt aus dem Einstellungssatz. Ein
     Aufrufer darf sie ueberschreiben — der Single-Large-Pfad tut das, weil er
     eine eigene, laengere Grenze hat (singleLargeTimeoutMs). Wer nichts sagt,
     bekommt mistralTimeoutMs. Das ist KEIN Rueckfall auf einen Code-Wert:
     Beide Zahlen stehen im selben Satz, es gibt sie nur einmal. */
  const mitGrenze = options.timeoutCapMs == null ? { ...options, timeoutCapMs: werte.mistralTimeoutMs } : options;
  /* Die Wartezeiten bei Ueberlast kommen ebenfalls aus dem Satz. */
  if (mitGrenze.ueberlastWartezeitenMs == null) {
    mitGrenze.ueberlastWartezeitenMs = ueberlastWartezeiten(werte);
  }
  const result = await withMistralSlot(() => {
    waitMs = Date.now() - t0;
    return callMistralRawUnthrottled(mitGrenze);
  }, werte);
  return { ...result, waitMs };
}

/** Der Rumpf der Anfrage. v3.0 Phase 1: Ohne Live-Text ist er bitgenau der
   fruehere — das ist die Rueckfall-Garantie des Flags (kein `stream: true`).
   @param {KiAufruf} aufruf
   @param {boolean} streamen */
function baueAnfrage({ model, messages, maxTokens, temperature, forceJSON, antwortSchema, cacheKey }, streamen) {
  const { aufrufZusatz, ohneTemperatur } = modellEinstellungen(model);
  /** @type {Record<string, unknown>} */
  const body = {
    model,
    messages,
    max_tokens: maxTokens,
    ...(ohneTemperatur ? {} : { temperature }),
    ...aufrufZusatz,
  };
  if (streamen) body.stream = true;
  if (forceJSON) body.response_format = { type: "json_object" };
  /* Festes Schema nur fuer Modelle mit Kurzauftrag (kurzauftrag.js). */
  if (antwortSchema) body.response_format = { type: "json_schema", json_schema: antwortSchema };
  /* v2.5: Prompt-Caching. `prompt_cache_key` erhoeht die Chance, dass Mistral
     den immer gleichen Prompt-ANFANG (unser statischer Anweisungstext, ~9.500
     der 10.821 Eingabe-Tokens) wiederverwendet statt neu zu berechnen —
     gecachte Tokens kosten 10% des normalen Eingabepreises.
     WICHTIG, drei Punkte:
       1. Gecacht wird nur VORARBEIT am statischen Text, nie die Antwort. Jedes
          Foto wird weiterhin komplett neu analysiert — Qualitaet unveraendert.
       2. Das Bild steht im messages-Array HINTER dem Text und ist pro Anfrage
          verschieden. Es liegt damit ausserhalb des cachebaren Praefix und
          landet nie im Cache (Datenschutz).
       3. Der Key ist ein KONSTANTER Text pro Prompt-Variante — niemals Job-ID
          oder etwas Nutzerbezogenes, sonst waeren Anfragen verknuepfbar.
     Ohne Key (Flag aus) verhaelt sich der Call exakt wie vor v2.5. */
  if (cacheKey) body.prompt_cache_key = cacheKey;
  return body;
}

/** Beide Pflichtwerte kommen aus dem Einstellungssatz; ohne sie wird nicht
   geraten, sondern abgebrochen.
   @param {number|undefined} timeoutCapMs
   @param {number[]|undefined} ueberlastWartezeitenMs */
function pruefePflichtwerte(timeoutCapMs, ueberlastWartezeitenMs) {
  if (typeof timeoutCapMs !== "number" || !(timeoutCapMs > 0)) {
    throw new Error("callMistral: timeoutCapMs fehlt (mistralTimeoutMs aus dem Einstellungssatz)");
  }
  if (!Array.isArray(ueberlastWartezeitenMs)) {
    throw new Error(
      "callMistral: ueberlastWartezeitenMs fehlt (ueberlastWarteMs/ueberlastVersuche aus dem Einstellungssatz)"
    );
  }
}

/** Wie lange der naechste Versuch laufen darf; wirft, wenn nichts mehr uebrig ist.

   v1.10.6 Fix: `timeoutCapMs` deckelt den Einzelaufruf. Verhindert, dass ein
   grosses Gesamtbudget den Timeout fuer Einzel-Calls mit hochzieht: Das
   Outer-Budget gilt fuer die GESAMTE Pipeline, nicht fuer Einzelaufrufe. Ein
   einzelner haengender Mistral-Call soll an seiner Grenze abbrechen, statt
   8 Minuten Spinner zu zeigen.
   BUG-2026-08-17-01: Die Obergrenze ist pro Aufruf setzbar. Die allgemeine
   passt zu den kurzen Aufrufen; der Single-Large-Call schreibt zwei
   vollstaendige Profile in EINEM Zug und bekommt deshalb sein eigenes,
   gemessenes Budget mit.

   Die Wiederholung bekommt nur das RESTbudget: Was der erste Versuch und
   die Pause davor verbraucht haben, ist weg. ABNAHME-FUND 07.09.2026:
   Vorher nahm jeder Durchlauf das volle Budget. Bei einem 429 war das
   folgenlos (kommt in Millisekunden); ein spaeter 504 haette dem zweiten
   Versuch aber noch einmal die volle Zeit gegeben und die Zeitgrenze der
   Function reissen koennen — der Auftrag haengt dann in `processing`, bis
   der Aufraeumer ihn kippt. Ohne uebergebenes Budget gilt weiter die
   Obergrenze je Versuch.

   BUG-2026-08-13-37: Nur `null`/`undefined` heisst "kein Budget genannt". Ein
   erschoepftes Budget (exakt 0) bekam frueher den vollen Timeout und konnte
   das Function-Timeout reissen; ein Budget ≤ 0 bricht jetzt sofort ab.
   @param {{ timeoutMs?: number, timeoutCapMs: number }} grenzen
   @param {number} aufrufStart */
function zeitgrenzeDesVersuchs({ timeoutMs, timeoutCapMs }, aufrufStart) {
  const verbraucht = Date.now() - aufrufStart;
  const budget = timeoutMs == null ? timeoutCapMs : timeoutMs - verbraucht;
  if (budget <= 0) {
    /** @type {Fehler} */
    const err = new Error("Mistral-Budget erschoepft");
    err.code = "timeout";
    throw err;
  }
  return Math.min(budget, timeoutCapMs);
}

/** Die Uhr eines Versuchs. Sie bleibt SCHARF, bis die Antwort zu Ende gelesen
   ist — mit und ohne Stream (BUG-2026-10-03-27): `fetch` liefert schon bei den
   Headern zurueck, der Rumpf kommt danach. Ohne den aktiven Waechter koennte
   ein ausbleibender Rumpf den Worker endlos festhalten.
   @param {number} ms */
function starteUhr(ms) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), ms);
  return { ms, signal: controller.signal, stoppe: () => clearTimeout(timeoutId) };
}

/** @param {Fehler} err */
const istEigenerAbbruch = (err) => Boolean(err && err.name === "AbortError");

/** Schickt die Anfrage ab; kommt keine Antwort zustande, ist die Uhr aus.
 * @param {string} apiKey
 * @param {object} body
 * @param {Versuchsuhr} uhr */
async function sende(apiKey, body, uhr) {
  try {
    return await fetchImpl(MISTRAL_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: uhr.signal,
    });
  } catch (err) {
    uhr.stoppe();
    if (istEigenerAbbruch(/** @type {Fehler} */ (err))) throw zeitFehler(uhr.ms);
    throw markiereAbbruch(/** @type {Fehler} */ (err), "");
  }
}

/** KA-09 (Kurzaudit 2026-08-12): Den nie gelesenen Antwortrumpf aktiv
   verwerfen, sonst bleibt die Verbindung bis zum Speicherbereiniger
   offen — bei Workshop-Bursts mit vielen 429ern unnötiger Ballast.
   @param {Response} res */
async function verwirfRumpf(res) {
  try {
    if (res.body && typeof res.body.cancel === "function") await res.body.cancel();
  } catch (_) {
    /* Verwerfen ist best effort — ein Fehler hier ändert nichts am Retry. */
  }
}

/** @param {number} status */
function aussetzerFehler(status) {
  const meldung =
    status === 429 ? "Mistral 429 rate limited" : `Mistral HTTP ${status}: voruebergehend nicht erreichbar`;
  return Object.assign(new Error(meldung), { status });
}

/** Der Fehler zu einer Antwort mit Fehlerstatus.
 * @param {Response} res
 * @param {Versuchsuhr} uhr */
async function fehlerAusAntwort(res, uhr) {
  let bodyText = "";
  try {
    bodyText = await res.text();
  } catch (_) {
    /* ignore */
  }
  uhr.stoppe();
  return httpFehler(res.status, bodyText);
}

/** Stream-Fehler sind normale Aufruf-Fehler: Ein Abbruch durch unseren
   Timeout wirft im Reader einen AbortError (Phase-0-Messung) und wird
   hier — wie beim Nicht-Stream-fetch — zum `timeout`-Fehler; alles
   andere propagiert unveraendert in die bestehende Fehlerbehandlung.
   BUG-2026-08-28-02: Was bis zum Abbruch ankam, faehrt mit.
   @param {Response} res
   @param {LiveEmpfaenger} onLiveText
   @param {Versuchsuhr} uhr
   @returns {Promise<KiRohantwort>} */
async function leseStrom(res, onLiveText, uhr) {
  /** @type {{ text?: string }} */
  const spur = {};
  try {
    return await leseStreamAntwort(res, onLiveText, spur);
  } catch (err) {
    if (istEigenerAbbruch(/** @type {Fehler} */ (err)))
      throw Object.assign(zeitFehler(uhr.ms), { teiltext: spur.text || "" });
    throw markiereAbbruch(/** @type {Fehler} */ (err), spur.text);
  } finally {
    uhr.stoppe();
  }
}

/** @param {unknown} inhalt
 * @returns {string} */
function textAusInhalt(inhalt) {
  if (typeof inhalt === "string") return inhalt;
  if (!Array.isArray(inhalt)) return "";
  return inhalt
    .filter((c) => c && c.type === "text")
    .map((c) => c.text)
    .join("");
}

/** Die Antwort in einem Stueck; dieselbe Form wie leseStrom.
 * @param {Response} res
 * @param {Versuchsuhr} uhr
 * @returns {Promise<KiRohantwort>} */
async function leseRumpf(res, uhr) {
  /** @type {KiStueck} */
  let json;
  try {
    json = /** @type {KiStueck} */ (await res.json());
  } catch (err) {
    throw istEigenerAbbruch(/** @type {Fehler} */ (err)) ? zeitFehler(uhr.ms) : leseFehler(/** @type {Fehler} */ (err));
  } finally {
    uhr.stoppe();
  }
  pruefeFehlermeldung(json);
  const choice = json?.choices?.[0]; /* ein Rumpf `null` ist gueltiges JSON */
  return {
    text: textAusInhalt(choice?.message?.content),
    finishReason: choice?.finish_reason || "unknown",
    usage: json?.usage || {},
  };
}

/** Die eine Ergebnisform, mit und ohne Strom — inklusive `trim()`, damit der
   Gesamtstring in beiden Faellen byte-identisch ist.
   @param {KiRohantwort} antwort
   @param {number} httpStart
   @param {number} wiederholungen
   @returns {KiAufrufErgebnis} */
function alsErgebnis({ text, finishReason, usage }, httpStart, wiederholungen) {
  return {
    text: text.trim(),
    finishReason,
    promptTokens: usage.prompt_tokens || 0,
    outputTokens: usage.completion_tokens || 0,
    cachedTokens: readCachedTokens(usage),
    httpMs: Date.now() - httpStart,
    wiederholungen,
  };
}

/** @param {KiAufruf} options
 * @returns {Promise<KiAufrufErgebnis>} */
async function callMistralRawUnthrottled(options) {
  const {
    timeoutMs,
    timeoutCapMs,
    onLiveText,
    ueberlastWartezeitenMs: backoffs,
  } = /** @type {KiAufruf & Pflichtwerte} */ (options);
  const apiKey = getApiKey();
  const streamen = typeof onLiveText === "function";
  const body = baueAnfrage(options, streamen);
  /* Beginn des GANZEN Aufrufs, nicht des einzelnen Versuchs — davon zehrt das
     Budget (zeitgrenzeDesVersuchs). */
  const aufrufStart = Date.now();
  pruefePflichtwerte(timeoutCapMs, backoffs);

  for (let attempt = 0; ; attempt++) {
    const uhr = starteUhr(zeitgrenzeDesVersuchs({ timeoutMs, timeoutCapMs }, aufrufStart));
    const httpStart = Date.now();
    const res = await sende(apiKey, body, uhr);

    /* Ueberlast (429) oder Aussetzer (502/503/504): warten und wiederholen,
       solange der Satz Wartezeiten nennt (Hintergrund in ueberlast.js). */
    if (WIEDERHOLBARE_STATUS.has(res.status) && attempt < backoffs.length) {
      uhr.stoppe();
      await verwirfRumpf(res);
      const { wartezeitMs, aufgeben } = planeWiederholung({ res, attempt, backoffs, aufrufStart, timeoutMs });
      if (aufgeben) throw Object.assign(aussetzerFehler(res.status), { wiederholungen: attempt });
      await new Promise((r) => setTimeout(r, wartezeitMs));
      continue;
    }

    if (!res.ok) throw Object.assign(await fehlerAusAntwort(res, uhr), { wiederholungen: attempt });
    const antwort = streamen ? await leseStrom(res, onLiveText, uhr) : await leseRumpf(res, uhr);
    return alsErgebnis(antwort, httpStart, attempt);
  }
}

/**
 * Die geltenden Betriebswerte, oder ein klarer Abbruch.
 *
 * Seit 30.08.2026 stehen sie ausschliesslich in der Datenbank. Fehlen sie,
 * kann keine Analyse laufen — ohne Zeitgrenze und Textmenge weiss niemand,
 * wie lange und wie viel erlaubt ist. Das scheitert LAUT und mit Grund, statt
 * still mit irgendwelchen Zahlen weiterzumachen.
 */
async function betriebswerteOderAbbruch() {
  const { werte, profil, grund, modell } = await geltendeWerte();
  if (!werte) {
    /** @type {Fehler} */
    const fehler = new Error(`Betriebswerte fehlen: ${grund || "unbekannt"}`);
    fehler.code = "config_missing";
    throw fehler;
  }
  /* Das Modell aus dem Einstellungssatz (betriebsprofil.js); ohne Angabe das
     aus config.js — so auch in Tests, deren Satz kein Modell nennt. */
  return { werte, profil: profil || null, modell: modell || MISTRAL_MODEL };
}

module.exports = {
  /* Auch die Aufrufer weiter oben holen ihre Betriebswerte hierueber — sie
     brauchen dieselbe Pruefung "Satz da oder Abbruch". */
  betriebswerteOderAbbruch,
  callMistralRaw,
  callMistralRawUnthrottled,
  /* Die Entscheidung selbst liegt in ueberlast.js — hier nur der Name, unter
     dem mistral.js und die Attrappe sie fuehren. */
  isRateLimitError: istUeberlast,
  setFetchForTest,
  _setLiveIntervalMsForTest,
  _ueberlastWartezeiten: ueberlastWartezeiten,
};
