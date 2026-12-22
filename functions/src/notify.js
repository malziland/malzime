const { createAdminToken } = require("./auth");
const { geltendeWerte } = require("./betriebsprofil");
const { SITE_URL } = require("./domains");
const { lokalSchalterAn } = require("./lokale-schalter");

/**
 * Sendet eine Push-Benachrichtigung über ntfy wenn das Stundenlimit erreicht wird.
 * Wie oft, entscheidet der Einlass. Rückgabe: true nur, wenn der Server die
 * Nachricht angenommen hat; bei false versucht es der Einlass später wieder.
 */

/* ══════════════════════════════════════════════════════════════════════
   KEIN VERSAND AUS DEM TESTBETRIEB (30.08.2026)
   ══════════════════════════════════════════════════════════════════════
   VORFALL: Ein Simulator-Lauf reihte 200 Analysen ein, riss damit das
   Stundenlimit — und schickte eine echte Push-Nachricht aufs Handy. Der
   Emulator holt sich bei angemeldetem Konto die ECHTEN
   Zugangsdaten aus dem Secret Manager; lokale Testwerte gibt es nicht.

   Ein Testlauf darf nicht nach aussen wirken. Zwei Erkennungswege, damit es
   nicht an einer vergessenen Variablen haengt:
     · FIRESTORE_EMULATOR_HOST ist gesetzt  -> Emulator, immer
     · NTFY_STUMM=1                          -> ausdruecklich abgeschaltet
                                                (nur ausserhalb der Produktion)
   ══════════════════════════════════════════════════════════════════════ */
/** Eine ausdruecklich hinterlegte Attrappe. Solange sie fehlt, sperrt der
   Test-Riegel unten.
   @type {typeof fetch|null} */
let fetchFuerTest = null;

/** Nur fuer Tests: hinterlegt die fetch-Attrappe, die den Versand annimmt.
 * @param {typeof fetch|null} impl */
function setFetchForTest(impl) {
  fetchFuerTest = impl || null;
}

/** Sind Benachrichtigungen eingerichtet? Leere Zugangsdaten (docs/SETUP.md) und
 *  ein Platzhalter wie "none" (docs/SELF-HOSTING.md) heissen: abgeschaltet.
 * @param {string|undefined} ntfyUrl
 * @param {string|undefined} ntfyTopic */
function ntfyEingerichtet(ntfyUrl, ntfyTopic) {
  return Boolean(ntfyTopic) && /^https?:\/\//i.test(String(ntfyUrl || ""));
}

/** Der Versandweg — Attrappe, falls hinterlegt, sonst das echte fetch.
 * @param {Parameters<typeof fetch>} args */
function versand(...args) {
  return (fetchFuerTest || fetch)(...args);
}

/** @param {typeof fetch|null} [eigenerAbruf] */
function versandUnterdrueckt(eigenerAbruf = null) {
  /* In der Produktion wirkt NTFY_STUMM nie (lokale-schalter.js): Eine
     stummgeschaltete Benachrichtigung waere dort ein Ausfall ohne Signal. */
  if (lokalSchalterAn("NTFY_STUMM")) return "NTFY_STUMM=1";
  /* BEFUND 01.09.2026 (Pruefrunde 8, N-P2-3): Hier stand nur
     FIRESTORE_EMULATOR_HOST. `npm run serve` startet aber
     `emulators:start --only functions` — dabei ist FUNCTIONS_EMULATOR gesetzt
     und FIRESTORE_EMULATOR_HOST NICHT. Gemessen: Die Push-Nachricht ging
     hinaus. cloud-tasks.js, queue-storage.js und kapazitaets-wache.js pruefen
     alle drei Variablen; dieses Modul war das einzige mit nur einer. Genau so
     ist der Vorfall vom 30.08. entstanden — ein Emulator-Lauf mit echten
     Zugangsdaten. */
  if (process.env.FIRESTORE_EMULATOR_HOST) return "Emulator-Betrieb";
  if (process.env.FUNCTIONS_EMULATOR) return "Emulator-Betrieb (FUNCTIONS_EMULATOR)";
  if (process.env.CLOUD_TASKS_EMULATOR_HOST) return "Emulator-Betrieb (CLOUD_TASKS_EMULATOR_HOST)";
  /* BEFUND 31.08.2026 (Runde 4, E-3), behoben 01.09.2026: Beide Wege oben
     setzen voraus, dass jemand etwas gesetzt hat — eine Umgebungsvariable
     oder den Emulator. Ein gewoehnlicher Unit-Lauf setzt keines von beidem.
     Damit war dieses Modul das einzige mit Aussenwirkung ohne den Riegel, den
     cloud-tasks.js, kapazitaets-wache.js und queue-storage.js haben: Jest
     setzt JEST_WORKER_ID in JEDEM Arbeitsprozess, ohne Zutun.

     MIT AUSWEG, und das ist der Punkt: Ein erster Entwurf sperrte unter Jest
     ausnahmslos — und machte damit `rueckfall-riegel.test.js` unmoeglich, den
     Test "OHNE die Kennzeichen wird gesendet — der Riegel ist nicht dauerhaft
     zu". Der hat recht: Ein Riegel, der immer schliesst, ist so schlimm wie
     keiner, weil dann nichts mehr belegt, dass die Alarmierung im Betrieb
     ueberhaupt hinausgeht. Wer den Versandweg pruefen will, hinterlegt darum
     ausdruecklich eine Attrappe (setFetchForTest) — dasselbe Muster wie in
     mistral-http.js. Ohne diese Hinterlegung geht aus einem Testlauf nichts
     hinaus, auch nicht versehentlich. */
  if (process.env.JEST_WORKER_ID !== undefined && !fetchFuerTest && !eigenerAbruf) {
    return "Testlauf ohne hinterlegte Attrappe (setFetchForTest)";
  }
  return null;
}

/* ══════════════════════════════════════════════════════════════════════
   EIN GESCHEITERTER PUSH BLEIBT NICHT STILL (P5-K04)
   ══════════════════════════════════════════════════════════════════════
   Fuer die Nachrichten der Wachen gibt es keine E-Mail. Fiel ntfy aus, war das
   nur eine Zeile ohne Schweregrad, und niemand erfuhr davon. Jetzt schreibt
   jeder endgueltig gescheiterte Push eine Fehlerzeile. Sie faellt in die
   Alarmregel "malziME Function Errors" (docs/ERROR-ALERTING.md: ERROR-Zeilen
   der Dienste enqueue, reapjobs, laufzeitwache, satzwache), und die schickt
   auch eine E-Mail. Der Dienst `erinnerung` steht in keiner Regel; fuer ihn
   meldet der Waechter im Aufraeumdienst (erinnerungs-waechter.js). */

/* BLEIBT IM CODE — Schwelle der Alarmierung: Wer es von selbst wieder versucht
   (die drei Wachen des Aufraeumdienstes), meldet erst nach so vielen
   gescheiterten Versuchen hintereinander. */
const VERSUCHE_BIS_ALARM = 3;
/* BLEIBT IM CODE — haelt die Stoerung an, erinnert die Fehlerzeile taeglich. */
const ERINNERN_NACH_MS = 24 * 60 * 60 * 1000;

/* Je Titel: gescheiterte Versuche in Folge und wann zuletzt gemeldet wurde.
   Lebt in der Instanz, wie die Zaehler der Wachen. */
const gescheitert = new Map();

/** `abVersuch`: Der Absender versucht es selbst wieder — Fehlerzeile erst ab dem
   so vielten Fehlschlag in Folge, dann einmal am Tag. Ohne: jedes Mal.
   @param {{ titel: string, text?: string, grund: string, abVersuch?: number|null }} angaben */
function meldeGescheitert({ titel, text, grund, abVersuch = null }) {
  if (abVersuch !== null) {
    const stand = gescheitert.get(titel) || { versuche: 0, gemeldetUm: null };
    stand.versuche += 1;
    gescheitert.set(titel, stand);
    if (stand.versuche < abVersuch) return;
    if (stand.gemeldetUm !== null && Date.now() - stand.gemeldetUm < ERINNERN_NACH_MS) return;
    stand.gemeldetUm = Date.now();
  }
  console.error(
    JSON.stringify({
      severity: "ERROR",
      step: "ntfy",
      error: "push-nicht-zugestellt",
      titel,
      grund,
      ...(text ? { nachricht: text } : {}),
      hinweis: "Diese Nachricht kam NICHT aufs Handy. ntfy-Dienst und Zugangsdaten pruefen (RUNBOOK).",
    })
  );
}

/** Schickt den Rumpf an ntfy, hoechstens fuenf Sekunden lang (BUG-003: ein
   haengender Server darf keine Function blockieren). Wirft nie; Rueckgabe: null,
   wenn der Server die Nachricht angenommen hat, sonst der Grund.
   @param {string|undefined} ntfyUrl
   @param {object} rumpf
   @param {typeof fetch|null} [abruf] */
async function zustellen(ntfyUrl, rumpf, abruf = null) {
  const controller = new AbortController();
  const fetchTimeout = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await (abruf || versand)(/** @type {string} */ (ntfyUrl), {
      signal: controller.signal,
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify(rumpf),
    });
    if (res.ok) return null;
    const body = res.text ? await res.text().catch(() => "") : "";
    console.log(JSON.stringify({ warning: "ntfy-failed", status: res.status, body }));
    return `Status ${res.status}`;
  } catch (err) {
    console.log(JSON.stringify({ warning: "ntfy-error", error: /** @type {Fehler} */ (err).message }));
    return /** @type {Fehler} */ (err).message;
  } finally {
    clearTimeout(fetchTimeout);
  }
}

/** @param {{ ntfyUrl: string, ntfyTopic: string, adminSecret: string, count: number, limit: number|null }} angaben */
async function notifyLimitReached({ ntfyUrl, ntfyTopic, adminSecret, count, limit }) {
  if (!ntfyEingerichtet(ntfyUrl, ntfyTopic)) return false;
  const stumm = versandUnterdrueckt();
  if (stumm) {
    console.log(JSON.stringify({ step: "notify", status: "unterdrueckt", grund: stumm, count, limit }));
    return false;
  }

  const baseUrl = SITE_URL;
  const titel = "malziME: Stundenlimit erreicht";

  try {
    /* Wie lange die Knoepfe in dieser Mitteilung gueltig sind — aus dem
       Einstellungssatz, damit die Dauer nur an einer Stelle steht. */
    const { werte } = await geltendeWerte();
    if (!werte) {
      console.error(JSON.stringify({ step: "notify", grund: "kein Einstellungssatz — keine Aktions-Knoepfe" }));
      return false;
    }
    const boostToken = createAdminToken("boost", adminSecret, werte.ticketGueltigkeitMs);
    const resetToken = createAdminToken("reset", adminSecret, werte.ticketGueltigkeitMs);

    const grund = await zustellen(ntfyUrl, {
      topic: ntfyTopic,
      title: titel,
      message: `${count}/${limit} Analysen in dieser Stunde. Analyse deaktiviert.`,
      priority: 4,
      tags: ["warning"],
      actions: [
        {
          action: "view",
          label: "+100 Analysen",
          url: `${baseUrl}/api/admin/boost?hmac=${encodeURIComponent(boostToken)}`,
        },
        {
          action: "view",
          label: "Reset",
          url: `${baseUrl}/api/admin/reset?hmac=${encodeURIComponent(resetToken)}`,
        },
        {
          action: "view",
          label: "Stats",
          url: `${baseUrl}/stats`,
        },
      ],
    });
    if (grund === null) {
      gescheitert.delete(titel);
      return true;
    }
    /* Der naechste Upload versucht es wieder: sofort melden, aber einmal am Tag. */
    meldeGescheitert({ titel, grund, abVersuch: 1 });
    return false;
  } catch (err) {
    console.log(JSON.stringify({ warning: "ntfy-error", error: /** @type {Fehler} */ (err).message }));
    meldeGescheitert({ titel, grund: /** @type {Fehler} */ (err).message, abVersuch: 1 });
    return false;
  }
}

/**
 * Sendet eine Meldung über ntfy — ohne Token. Gebraucht von allen Wachen und
 * der Erinnerung; getrennt von `notifyLimitReached`, das signierte Token trägt.
 * Wirft nie. Rückgabe: true nur, wenn der Server die Nachricht angenommen hat.
 *
 * `beiFehlschlag`: "sofort" (Vorgabe) schreibt je Fehlschlag eine Fehlerzeile;
 * "wiederholt" ist für Absender, die es selbst wieder versuchen
 * (VERSUCHE_BIS_ALARM); "absender" heißt, der Absender meldet es selbst.
 * `abruf` ersetzt den Netzaufruf (Tests). Abgeschaltete
 * Benachrichtigungen (ntfyEingerichtet) sind kein Fehlschlag.
 * @param {{ ntfyUrl: string|undefined, ntfyTopic: string|undefined, text: string, titel?: string, prioritaet?: number, tags?: string[], actions?: object[], abruf?: typeof fetch|null, beiFehlschlag?: "sofort"|"wiederholt"|"absender" }} angaben
 * @returns {Promise<boolean>}
 */
async function sendeNtfy({
  ntfyUrl,
  ntfyTopic,
  text,
  titel = "malziME",
  prioritaet = 4,
  tags = ["hourglass"],
  actions,
  abruf = null,
  beiFehlschlag = "sofort",
}) {
  if (!text || !ntfyEingerichtet(ntfyUrl, ntfyTopic)) return false;
  const stumm = versandUnterdrueckt(abruf);
  if (stumm) {
    console.log(JSON.stringify({ step: "ntfy", status: "unterdrueckt", grund: stumm, titel }));
    return false;
  }
  const rumpf = { topic: ntfyTopic, title: titel, message: text, priority: prioritaet, tags };
  const grund = await zustellen(ntfyUrl, actions ? { ...rumpf, actions } : rumpf, abruf);
  if (grund === null) {
    gescheitert.delete(titel);
    return true;
  }
  if (beiFehlschlag !== "absender") {
    meldeGescheitert({ titel, text, grund, abVersuch: beiFehlschlag === "wiederholt" ? VERSUCHE_BIS_ALARM : null });
  }
  return false;
}

module.exports = { notifyLimitReached, sendeNtfy, ntfyEingerichtet, setFetchForTest };
