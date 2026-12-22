/* Zuerst, vor allem anderen: Steht in der Produktion ein Schalter auf 1, der
   nur fuer lokale Laeufe gedacht ist (Attrappe statt KI, lokale Warteschlange,
   stumme Benachrichtigung), startet diese Fassung nicht. Die Auslieferung
   scheitert dann sichtbar, die bisherige Fassung laeuft weiter. */
require("./lokale-schalter").verweigereLokalSchalterInProduktion();

const { onRequest } = require("firebase-functions/v2/https");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { onDocumentWritten } = require("firebase-functions/v2/firestore");
const { initializeApp } = require("firebase-admin/app");
const { defineSecret } = require("firebase-functions/params");

const { FIRESTORE_DATABASE_ID, MISTRAL_MODEL, wirksameZeitgrenzeMs } = require("./config");
const { handleStats } = require("./handle-stats");
const { handleAdmin } = require("./handle-admin");
const { handleErrors } = require("./handle-errors");
const { handleTelemetry } = require("./handle-telemetry");
const { handleEnqueue } = require("./handle-enqueue");
/* Nur fuer die satzWache: Sie ueberträgt die Dosierung aus dem Einstellungssatz
   in die echte Cloud-Tasks-Queue. */
const { warteschlangeNachziehen } = require("./cloud-tasks");
const { handleProcessJob } = require("./handle-process-job");
const { handleJobStatus } = require("./handle-job-status");
const { reapJobs } = require("./handle-reap");
const { pruefeZusagen } = require("./handle-erinnerung");
const { pruefeLaufzeit } = require("./laufzeit-wache");
const { pruefeKapazitaet } = require("./kapazitaets-wache");
const { geltendeWerte, _cacheLeeren, ZUSAGE_LOESCHFRISTEN } = require("./betriebsprofil");
const { sendeNtfy } = require("./notify");
const { schreibeTageswacheLebenszeichen } = require("./erinnerungs-waechter");
const { pruefeAufraeumdienst, schreibeAufraeumdienstLebenszeichen } = require("./aufraeumdienst-lebenszeichen");
const { ALLOWED_ORIGINS } = require("./domains");

/* Seit 09.09.2026 tragen alle Secrets das Suffix _EU: Sie sind im Secret
   Manager an europe-west1 gebunden statt von Google weltweit repliziert.
   Die Replikation lässt sich nachträglich nicht ändern, deshalb neue Namen.
   Der Deploy-Riegel prüft, dass jedes hier genannte Secret in der EU liegt
   und eine Version hat. */
const adminSecret = defineSecret("ADMIN_SECRET_EU");
const ntfyUrl = defineSecret("NTFY_URL_EU");
const ntfyTopic = defineSecret("NTFY_TOPIC_EU");
/* Mistral AI API-Key — Pflicht seit v1.6.0 (Mistral-only Pipeline).
   Wird via process.env.MISTRAL_API_KEY_EU von mistral-http.js gelesen. Firebase
   injiziert das Secret automatisch als env-Var wenn es in `secrets`
   deklariert ist. Wenn das Secret fehlt, schlagen alle Analyse-Calls
   mit code "no_api_key" fehl. */
const mistralApiKey = defineSecret("MISTRAL_API_KEY_EU");

initializeApp();

/* Was ohne gueltigen Einstellungssatz mit den liegenden Auftraegen geschieht.
   Steht in beiden Nachrichten der Wachen unten, damit der Empfaenger weiss,
   was steht und was weiterlaeuft (PRIV-2026-10-03-26): Der Aufraeumdienst
   raeumt wartende und haengende Auftraege dann nicht ab, loescht aber weiter
   nach den zugesagten Fristen. Die Zahlen kommen aus betriebsprofil.js. */
function hinweisOhneSatz() {
  const stunden = ZUSAGE_LOESCHFRISTEN.jobAufbewahrungMs / (60 * 60 * 1000);
  const minuten = ZUSAGE_LOESCHFRISTEN.zustellfensterMs / (60 * 1000);
  return (
    ` Wartende Auftraege werden solange nicht abgeraeumt; geloescht wird weiter nach den festen ` +
    `Fristen (${stunden} Stunden, ${minuten} Minuten nach der Abholung).`
  );
}

/* Jede oeffentliche Function entsteht HIER und wird dabei umhuellt: Die Huelle
   setzt `Cache-Control: no-store` und weist gepackte Anfragen ab
   (oeffentliche-huelle.js). Eine neue Schnittstelle bekommt beides, sobald sie
   hier eingehaengt wird; kein-zwischenspeicher.test.js und
   gepackte-anfragen.test.js rufen jede Function mit `invoker: "public"` auf.
   processJob ist privat (nur Cloud Tasks) und braucht die Huelle nicht. */
const { ohneZwischenspeicher } = require("./oeffentliche-huelle");

exports.stats = onRequest(
  {
    region: "europe-west1",
    memory: "256MiB",
    cors: ALLOWED_ORIGINS,
    invoker: "public",
    maxInstances: 5,
  },
  ohneZwischenspeicher(handleStats)
);

exports.admin = onRequest(
  {
    region: "europe-west1",
    memory: "256MiB",
    cors: ALLOWED_ORIGINS,
    invoker: "public",
    maxInstances: 2,
    secrets: [adminSecret],
  },
  ohneZwischenspeicher((req, res) => handleAdmin(req, res, { adminSecret }))
);

exports.errors = onRequest(
  {
    region: "europe-west1",
    memory: "256MiB",
    cors: ALLOWED_ORIGINS,
    invoker: "public",
    maxInstances: 3,
    timeoutSeconds: 10,
  },
  ohneZwischenspeicher(handleErrors)
);

exports.telemetry = onRequest(
  {
    region: "europe-west1",
    memory: "256MiB",
    cors: ALLOWED_ORIGINS,
    invoker: "public",
    maxInstances: 3,
    timeoutSeconds: 10,
  },
  ohneZwischenspeicher(handleTelemetry)
);

/* ── Queue-Architektur ──
   Der einzige Weg: Jeder Upload laeuft ueber diese Functions. Der frueher
   frueher vorhandene synchrone Rueckfall ist mit v2.10 ersatzlos abgebaut;
   als Betriebshebel dient jetzt der Wartungsmodus (docs/RUNBOOK.md, Hebel 1).
   Siehe docs/ARCHITECTURE.md. */

/* enqueue — public Annahme-Endpoint: validiert, speichert das Bild,
   legt den Job an und reiht ihn in Cloud Tasks ein. */
exports.enqueue = onRequest(
  {
    region: "europe-west1",
    memory: "512MiB",
    cors: ALLOWED_ORIGINS,
    invoker: "public",
    maxInstances: 10,
    timeoutSeconds: 60,
    secrets: [ntfyUrl, ntfyTopic, adminSecret],
  },
  ohneZwischenspeicher((req, res) => handleEnqueue(req, res, { ntfyUrl, ntfyTopic, adminSecret }))
);

/* processJob — Worker, NICHT public. Nur Cloud Tasks ruft ihn auf:
   invoker "private" → Cloud Run verlangt Authentifizierung. Das Konto der
   Warteschlange (cloud-tasks.js) braucht dafuer ein Aufrufrecht; der Deploy
   vergibt es NICHT (docs/SELF-HOSTING.md, Schritt 5 der Queue). concurrency
   1 = ein Job pro Instanz, die Dosierung uebernimmt die Cloud-Tasks-Queue.
   MISTRAL_API_KEY wird als Secret injiziert (mistral.js liest die env-Var). */
exports.processJob = onRequest(
  {
    region: "europe-west1",
    memory: "512MiB",
    invoker: "private",
    concurrency: 1,
    maxInstances: 15 /* gleich parallelitaet im Einstellungssatz (produktiv-satz.js) */,
    timeoutSeconds: 540,
    secrets: [mistralApiKey],
  },
  handleProcessJob
);

/* jobStatus — public, leichtgewichtiger Polling-Endpoint fuer den Client.
   Jeder Poll ist zugleich der Liveness-Herzschlag des wartenden Jobs.
   memory 256MiB: 128MiB hatte keinen Puffer ueber dem firebase-admin-
   Grundbedarf — beim Workshop 2026-05-21 ein OOM unter Poll-Last. */
exports.jobStatus = onRequest(
  {
    region: "europe-west1",
    memory: "256MiB",
    cors: ALLOWED_ORIGINS,
    invoker: "public",
    maxInstances: 10,
    timeoutSeconds: 10,
  },
  ohneZwischenspeicher(handleJobStatus)
);

/* Die Wachen des Aufraeumdienstes versuchen einen gescheiterten Push selbst
   wieder; notify.js meldet ihn deshalb erst nach mehreren Versuchen (P5-K04). */
/** @type {(titel: string) => Melder} */
const pushMitTitel = (titel) => (text) =>
  sendeNtfy({ ntfyUrl: ntfyUrl.value(), ntfyTopic: ntfyTopic.value(), text, titel, beiFehlschlag: "wiederholt" });
/** @param {string} text */
const push = (text) => sendeNtfy({ ntfyUrl: ntfyUrl.value(), ntfyTopic: ntfyTopic.value(), text });

/* Liest den Einstellungssatz fuer die zwei Wachen unten, bei einem Lesefehler
   bis zu dreimal (P5-K10): Ein traeger Datenbankzugriff ist kein ungueltiger
   Satz. `nichtLesbar` heisst, dass ueber den Satz nichts bekannt ist. */
async function satzGeduldigLesen() {
  for (let versuch = 1; ; versuch += 1) {
    const satz = await geltendeWerte();
    const nichtLesbar = !satz.werte && String(satz.grund).startsWith("nicht lesbar");
    if (!nichtLesbar || versuch === 3) return { ...satz, nichtLesbar };
    _cacheLeeren();
  }
}

/* reapJobs — geplanter Lauf (jede Minute): markiert wartende Jobs, deren
   Client nicht mehr pollt, als `abandoned`, gibt ihren Warteschlangen-Platz
   frei und loescht ihr Bild. Siehe handle-reap.js. */
exports.reapJobs = onSchedule(
  {
    region: "europe-west1",
    schedule: "every 1 minutes",
    memory: "256MiB",
    timeoutSeconds: 120,
    /* Seit 16.10.2026 fuer die Wartezeit-Wache (wartezeit-wache.js), seit
       21.10.2026 auch fuer die Werbe-Wache, seit 19.12.2026 fuer die Guthaben-Wache. */
    secrets: [ntfyUrl, ntfyTopic],
  },
  /** @type {() => Promise<void>} */ (
    /** @type {unknown} */ (
      () =>
        reapJobs({
          melder: pushMitTitel("malziME: lange Wartezeit"),
          werbeMelder: pushMitTitel("malziME: Beast-Werbung faellt aus"),
          guthabenMelder: pushMitTitel("malziME: Mistral-Guthaben pruefen"),
          lebenszeichen: schreibeAufraeumdienstLebenszeichen,
        })
    )
  )
);

/* erinnerung — geplanter Lauf (taeglich 9 Uhr Wien): schickt einen ntfy-Push,
   wenn die halbjaehrliche ZDR-Nachpruefung binnen einer Woche faellig wird,
   hoechstens einen je Woche. Taeglich, damit ein Aussetzer am naechsten Morgen
   heilt (P5-K01).
   Freundliche Vorwarnung VOR der harten CI-Bremse (scripts/pruefe-zusagen-frist.mjs).
   Siehe handle-erinnerung.js. */
exports.erinnerung = onSchedule(
  {
    region: "europe-west1",
    schedule: "every day 09:00",
    timeZone: "Europe/Vienna",
    memory: "256MiB",
    timeoutSeconds: 60,
    secrets: [ntfyUrl, ntfyTopic],
  },
  /** @type {() => Promise<void>} */ (
    /** @type {unknown} */ (() => pruefeZusagen({ ntfyUrl: ntfyUrl.value(), ntfyTopic: ntfyTopic.value() }))
  )
);

/* FEATURE-2026-08-29-03: Laufzeit-Wache.

   BEWUSST EIGENER ZEITPLAN, nicht an `erinnerung` angehaengt: Die lief bei der
   Einfuehrung nur montags. Eine Verlangsamung, die am Dienstag beginnt, waere
   sechs Tage lang unsichtbar — genau der Fehler, den diese Wache verhindern
   soll. Der Einbruch vom 26.08. wurde zwei Tage lang nicht bemerkt und traf
   dann eine laufende Presse-Aussendung.

   07:20, damit ein Befund vor dem Schulvormittag auf dem Telefon liegt. Nicht
   zur vollen oder halben Stunde — dort draengen sich alle Zeitplaene. */
exports.laufzeitWache = onSchedule(
  {
    region: "europe-west1",
    schedule: "every day 07:20",
    timeZone: "Europe/Vienna",
    memory: "256MiB",
    timeoutSeconds: 60,
    secrets: [ntfyUrl, ntfyTopic],
  },
  async () => {
    /* Der erste Zugriff einer frischen Instanz ist der traegste: Gelingt er
       hier, haben alle drei Pruefungen den Satz. */
    await satzGeduldigLesen().catch(() => {});
    try {
      const ergebnis = await pruefeLaufzeit({ melder: push });
      /* Auch der unauffaellige Lauf wird protokolliert — sonst laesst sich nicht
         unterscheiden, ob die Wache "in Ordnung" meldet oder gar nicht lief
         (KERN 4: ein stiller Ausfall darf nie wie ein Bestehen aussehen). */
      console.log(JSON.stringify({ step: "laufzeit-wache", ...ergebnis }));
    } catch (fehler) {
      console.error(
        JSON.stringify({
          step: "laufzeit-wache",
          status: "fehler",
          grund: String(/** @type {Fehler} */ (fehler).message),
        })
      );
    }

    /* Zweite Pruefung im selben taeglichen Lauf: Stimmen Code und echte
       Warteschlange noch ueberein?

       BEWUSST KEINE EIGENE FUNCTION. Am 29.08. hat der Infrastruktur-Waechter
       eine Auslieferung gestoppt, weil die neu angelegte `laufzeitWache` nicht
       im Filter der Fehler-Alarmierung stand — jede neue Function zieht diese
       Nacharbeit nach sich. Zwei fachlich verwandte Tagespruefungen in einer
       Function ersparen sie, und der Zeitpunkt ist ohnehin derselbe.

       Ein Fehler hier darf die Laufzeit-Pruefung nicht nachtraeglich
       entwerten — sie ist oben bereits gelaufen und protokolliert. */
    /* Zuerst der Einstellungssatz: Ohne ihn laeuft keine einzige Analyse.
       Die Alarmierung ueber den Analyse-Pfad greift erst, WENN jemand es
       versucht — liegt der Fehler nachts vor, erfaehrt es niemand bis zum
       ersten Nutzer am Morgen. Diese Pruefung um 7:20 findet ihn vorher. */
    try {
      const { werte, quelle, profil, grund, nichtLesbar } = await satzGeduldigLesen();
      if (nichtLesbar) {
        /* Fehlerzeile genuegt (sie kommt per E-Mail und Push): "KEINE Analyse"
           waere eine Behauptung — die anderen Instanzen haben den Satz noch. */
        console.error(JSON.stringify({ step: "betriebsprofil-wache", status: "nicht-lesbar", grund }));
      } else if (!werte) {
        const text =
          `KEIN gueltiger Einstellungssatz — es laeuft derzeit KEINE Analyse. ` +
          `Grund: ${grund || "unbekannt"}. Firestore-Dokument config/betriebsprofil pruefen.` +
          hinweisOhneSatz();
        await push(text);
        console.error(JSON.stringify({ step: "betriebsprofil-wache", status: "kein-satz", grund }));
      } else {
        console.log(JSON.stringify({ step: "betriebsprofil-wache", status: "ok", quelle, profil }));
      }
    } catch (fehler) {
      console.error(
        JSON.stringify({
          step: "betriebsprofil-wache",
          status: "fehler",
          grund: String(/** @type {Fehler} */ (fehler).message),
        })
      );
    }

    try {
      const kapazitaet = await pruefeKapazitaet();
      if (kapazitaet.auffaellig && kapazitaet.meldung) {
        await push(kapazitaet.meldung);
      }
      console.log(JSON.stringify({ step: "kapazitaets-wache", ...kapazitaet }));
    } catch (fehler) {
      console.error(
        JSON.stringify({
          step: "kapazitaets-wache",
          status: "fehler",
          grund: String(/** @type {Fehler} */ (fehler).message),
        })
      );
    }

    /* S4-K01: Laeuft der Aufraeumdienst, der alle uebrigen Wachen traegt? */
    try {
      console.log(JSON.stringify({ step: "aufraeumdienst-wache", ...(await pruefeAufraeumdienst({ melder: push })) }));
    } catch (fehler) {
      console.error(
        JSON.stringify({
          step: "aufraeumdienst-wache",
          status: "fehler",
          grund: String(/** @type {Fehler} */ (fehler).message),
        })
      );
    }

    /* P5-K03: Bleibt dieser Lauf aus, meldet es der Aufraeumdienst. */
    await schreibeTageswacheLebenszeichen();
  }
);

/* ── Wache am Einstellungssatz ────────────────────────────────────────────
   ANLASS (Nutzer, 30.08.2026): „Die Meldung soll kommen, wenn der Fehler
   passiert, oder nicht irgendwann danach."

   Die Alarmierung ueber den Analyse-Pfad greift erst, WENN jemand eine Analyse
   versucht. Wird der Satz nachts kaputt gemacht, erfaehrt es niemand bis zum
   ersten Nutzer am Morgen — der dann eine Fehlermeldung sieht, die wir haetten
   verhindern koennen.

   Dieser Ausloeser haengt am Dokument selbst und feuert in dem Moment, in dem
   es geschrieben wird. Er prueft den neuen Stand mit derselben Rechnung wie der
   Analyse-Pfad und meldet sofort, wenn daraus keine Analyse mehr laufen wuerde.

   BEWUSST AUCH BEI ERFOLG EINE MELDUNG: Wer eine Einstellung aendert, will
   wissen, ob sie angekommen ist. Eine Umstellung, die stillschweigend abgelehnt
   wird, ist die gefaehrlichste Form des Fehlschlags. */
exports.satzWache = onDocumentWritten(
  {
    document: "config/betriebsprofil",
    /* WELCHE Datenbank — ohne diese Angabe nimmt Firebase die Standard-
       Datenbank "(default)". Die gibt es hier nicht: Seit dem Umzug nach
       Europa (PRIV-001) heisst sie "malzime-eu".

       BEFUND 30.08.2026: Genau daran ist der v4.4-Deploy DREIMAL gescheitert,
       mit einer Meldung, die den Trigger nicht erwaehnt:
         Error: Request to .../databases/(default) had HTTP Error: 404
       Ich habe den Fehler zuerst beim Deploy-Ziel gesucht (firestore:rules)
       und dort auch etwas gefunden — aber die Ursache lag hier. Erst als der
       Deploy OHNE jedes Firestore-Ziel denselben Fehler warf, war klar, dass
       es an einer Function liegen muss. Und die einzige neue mit
       Firestore-Bezug ist diese. */
    database: FIRESTORE_DATABASE_ID,
    region: "europe-west1",
    memory: "256MiB",
    timeoutSeconds: 60,
    secrets: [ntfyUrl, ntfyTopic],
  },
  async () => {
    /* Der Zwischenspeicher haelt den alten Stand bis zu 30 Sekunden — hier
       interessiert der NEUE, also frisch lesen. */
    _cacheLeeren();
    const { werte, quelle, profil, grund, modell, nichtLesbar } = await satzGeduldigLesen();

    if (nichtLesbar) {
      await push(
        `Der Einstellungssatz wurde geaendert, liess sich aber in drei Versuchen nicht lesen (${grund}). ` +
          `Ob er gueltig ist, ist offen; die Warteschlange wurde NICHT nachgezogen. ` +
          `Pruefen und nachziehen: ./scripts/warteschlange-pruefen.sh --setzen`
      );
      console.error(JSON.stringify({ step: "satz-wache", status: "nicht-lesbar", grund }));
      return;
    }

    if (!werte) {
      const text =
        `ACHTUNG: Der Einstellungssatz wurde geaendert und ist UNGUELTIG — ` +
        `es laeuft ab sofort KEINE Analyse. Grund: ${grund || "unbekannt"}. ` +
        `Rueckweg: das Feld "aktiv" auf einen gueltigen Satz stellen; steht "modell" falsch, mit scripts/modell-umschalten.js korrigieren.` +
        hinweisOhneSatz();
      await push(text);
      console.error(JSON.stringify({ step: "satz-wache", status: "ungueltig", grund }));
      return;
    }

    /* Die Warteschlange bei Google nachziehen. Sie ist die GLOBALE Bremse gegen
       das Mistral-Limit; ohne diesen Schritt beschriebe der Einstellungssatz
       nur, was gelten soll, und die echte Drossel bliebe stehen.

       Absichtlich NACH der Gueltigkeitspruefung: Ein ungueltiger Satz darf die
       laufende Queue nicht anfassen. */
    const queue = await warteschlangeNachziehen({
      parallelitaet: werte.parallelitaet,
      queueRatePerSekunde: werte.queueRatePerSekunde,
    });

    let queueSatz;
    if (!queue.ok) {
      /* Der gefaehrliche Fall: Der Satz sagt etwas anderes als die Queue tut.
         Deshalb ausdruecklich als ACHTUNG und als console.error — nicht
         stillschweigend. */
      queueSatz =
        ` ACHTUNG: Die Warteschlange konnte NICHT nachgezogen werden ` +
        `(${queue.grund}) — sie laeuft mit dem alten Tempo weiter.`;
      console.error(JSON.stringify({ step: "satz-wache", status: "queue-nicht-gesetzt", grund: queue.grund }));
    } else if (queue.geaendert) {
      queueSatz =
        ` Warteschlange nachgezogen: ${queue.parallel} gleichzeitig, ` +
        `${queue.rate}/s (vorher ${queue.vorherParallel} / ${queue.vorherRate}/s).`;
    } else {
      queueSatz = ` Warteschlange stand bereits richtig (${queue.parallel} / ${queue.rate}/s).`;
    }

    const text =
      `Einstellungssatz geaendert und uebernommen: "${profil}", Modell ${modell || MISTRAL_MODEL}. ` +
      `Zeitgrenze ${Math.round(wirksameZeitgrenzeMs(werte.singleLargeTimeoutMs, modell || MISTRAL_MODEL) / 1000)} s, ` +
      `${werte.singleLargeMaxTokens} Token, ${werte.parallelitaet} parallel, ` +
      `${werte.stundenlimit} pro Stunde.` +
      queueSatz;
    await push(text);
    console.log(JSON.stringify({ step: "satz-wache", status: "uebernommen", quelle, profil, queue }));
  }
);
