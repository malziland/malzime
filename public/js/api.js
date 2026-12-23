import { elements } from "./dom.js";
import { state } from "./state.js";
import { prepareImage } from "./exif.js";
import { gelesenesFoto } from "./foto-auswahl.js";
import { startGeocoding } from "./geocoding.js";
import { setStatus, textSetzen, startScanAnim, stopScanAnim, resetQueueWaiting } from "./ui.js";
import * as liveAnzeige from "./live-anzeige.js";
import { t, getLanguage } from "./i18n.js";
import { logClientError } from "./error-logger.js";
import { generateTraceId } from "./client-context.js";
import { apiUrl } from "./api-basis.js";
import { sleep, fetchWithTimeout, mitFrist, KURZER_RUMPF_MS } from "./netz-hilfen.js";
import { reiheEin } from "./einreichen.js";
import { pollJob, JOB_STATUS_URL, MAX_POLL_DURATION_MS } from "./auftrag-abfrage.js";
import { vorschauAusErgebnisFallsNoetig, showPhotoDeletedNotice } from "./foto-vorschau.js";
import { meldeFotoFehler } from "./foto-fehler.js";
import { meldeSichtbarenFehler, liveAbbrechenWegenFehler, profilWegraeumen } from "./sichtbare-fehler.js";
import { zeigeAblehnung } from "./einreih-ablehnung.js";
import { renderQueueResult } from "./ergebnis-zeigen.js";
import { acquireWakeLock, releaseWakeLock, wakeLockStatus } from "./wake-lock.js";
import {
  storeJobId,
  ergebnisFristAbgelaufen,
  clearStoredJobId,
  getStoredJobId,
  getStoredResultToken,
} from "./auftrag-speicher.js";
import { meldeAuftragAb, meldeOffenenAuftragAb, alsAuftragDesTabs, holeAbmeldungenNach } from "./auftrag-abmelden.js";

/* Wake-Lock und Auftragsgedächtnis liegen seit 10.09.2026 in eigenen Modulen
   (js/wake-lock.js, js/auftrag-speicher.js). app.js und die Tests holen diese
   drei weiter hier. Seit 07.10.2026 ebenso herausgelöst: die Statusabfrage
   (js/auftrag-abfrage.js), die Netz-Hilfen (js/netz-hilfen.js) und die zwei
   Handgriffe an der Foto-Vorschau (js/foto-vorschau.js) — unverändert, nur an
   eigenem Ort. Seit 22.12.2026 auch, was am Rand des Ablaufs steht: die Anzeige
   einer Ablehnung (js/einreih-ablehnung.js), das Zeigen des Ergebnisses
   (js/ergebnis-zeigen.js) und die Handgriffe jedes Fehlerwegs
   (js/sichtbare-fehler.js). Hier bleibt der Ablauf: einreihen, abholen,
   wiederaufnehmen. */
export { acquireWakeLock, clearStoredJobId, getStoredJobId };

const PAGE_LOADED_AT = Date.now();
const MIN_INTERACTION_MS = 2000;

/* EINE NEUE AUSWAHL GILT AB SOFORT (P1-K08): Der Bildschirm gehoert ihr, noch
   bevor die Seite auf /api/stats wartet. Bis dahin geschah das erst nach dem
   Warten — in dieser Zeit holte die Wiederaufnahme nach einem Neuladen das
   Profil des vorigen Fotos ab und zeigte es neben dem neuen. */
function vorigenDurchgangAbloesen() {
  state.requestId += 1; /* wer noch laeuft, ist ab hier ueberholt */
  /* Ein Upload, der erst waehrend des Ladens eines Beispielbilds begann. */
  if (state.currentAbortController) state.currentAbortController.abort();
  state.currentAbortController = null;
  /* v3.3.1: Ein neuer Anlauf loescht den Verbindungs-Anker. Scheitert er
     erneut an der Verbindung, setzt ihn der Fehlerpfad wieder — so bleibt
     der Anker immer die Lage von JETZT und nicht die von vorhin. */
  state.wartetAufVerbindung = false;
  /* Neues Foto, neuer Auftrag: Das Nachpruefen fuer den vorigen endet, und
     seine Obergrenze beginnt fuer den neuen von vorn. */
  verbindungsPruefungStoppen();
  wartetAufVerbindungSeit = 0;
  /* UX-001 (Audit 2026-08-10): Die Job-Nummer des vorigen Durchgangs bleibt
     nach einem Erfolg bewusst stehen (ein Neuladen wiederholt das Ergebnis).
     Ab jetzt holt sie niemand mehr ab, sonst zeigte ein Tab-Wechsel waehrend
     des Hochladens das ALTE Ergebnis neben dem NEUEN Foto. Also abmelden,
     gleich welcher Durchgang den Auftrag zuletzt fuehrte, und vergessen. */
  meldeOffenenAuftragAb();
  clearStoredJobId();
  state.uploadLaeuft = true;
  setStatus("");
  /* v3.0: Reste eines vorigen Live-Erlebnisses (Karte, Verdeckungen) räumen —
     dieser Durchgang beginnt sauber, gelaufen ist für ihn noch nichts. */
  liveAnzeige.zuruecksetzen();
  profilWegraeumen();
}

/* v3.0.0: Das frühere Hinweis-Pop-up vor der Analyse ist ersatzlos entfernt
   (bewusste Entscheidung: „dieses Pop-Up liest sowieso keiner durch") —
   die Analyse startet direkt bei der Foto-/Demo-Wahl. Die Einordnung „nichts
   davon ist wahr" trägt weiterhin die Disclaimer-Box auf der Seite, im
   Ergebnis und im PDF. */
let analyseStart = 0;
export async function analyzeImage() {
  if (state.isAnalyzing) return;
  /* Wartet unten schon ein aelterer Start, gilt nur der juengste — sonst ginge
     dasselbe Foto zweimal hinaus. */
  const meinStart = ++analyseStart;
  /* Voriges Ergebnis ist ab jetzt ungueltig. Das Kleben des Umschalters haengt
     seit v3.9.0 NICHT mehr daran — er klebt immer. Das Merkmal sagt jetzt nur
     noch, ob ein fertiges Profil dasteht: Daran haengt der Beast-Lockruf
     (js/beast-lockruf.js), der nach einem Fehler nicht auf ein Ergebnis zeigen
     darf, das es nicht gibt. */
  document.documentElement.removeAttribute("data-has-result");
  vorigenDurchgangAbloesen();
  /* Sofort sichtbares Feedback, bevor irgendetwas ueber die Leitung geht.
     FIX 1 (v3.0.1): mit Text — Auge+Balken standen sonst bis zur ersten
     Warteschlangen-Antwort mehrere Sekunden stumm da (der Upload dauert). */
  startScanAnim(false);
  textSetzen(elements.scanText, t("scan.upload"));
  /* Kurz auf /api/stats warten: Dort stehen Wartungsmodus und Stundenlimit.
     Loest dank Timeout in app.js immer zeitnah auf. */
  if (state.statsReady) await state.statsReady;
  /* Laedt gerade die andere Sprache, erst sie abwarten: Sonst kaeme das Profil
     in der alten Sprache auf eine Seite in der neuen (S1-K04). */
  /* Beginnt waehrend des Wartens ein weiterer Wechsel, auch auf den. */
  let erwartet = null;
  while (state.sprachwechsel && state.sprachwechsel !== erwartet) {
    erwartet = state.sprachwechsel;
    await erwartet;
  }
  if (state.isAnalyzing || meinStart !== analyseStart) return;
  return analyzeImageQueued();
}

/* ── Warteschlange — der einzige Weg (seit v2.10) ────────────────────
   Bild an /api/enqueue, danach /api/job-status alle 2 s abfragen. Jede
   Abfrage ist zugleich der Lebenszeichen-Herzschlag (siehe Backend).

   Der frühere synchrone Weg — eine 30-60 s offene Verbindung — ist mit v2.10
   entfernt. Er war seit Mai 2026 nur noch Rückfall über ein Feature-Flag und
   hätte bei Stoßlast genau das Problem zurückgebracht, wegen dem die
   Warteschlange gebaut wurde: lange offene Verbindungen brechen weg, und der
   Bildschirm-Wachhalter greift auf iPhones nicht. */

/* Adresse aus api-basis.js: im Betrieb direkt Cloud Run (EU), sonst relativ.
   Die Adresse der Statusabfrage und ihre Grenzen stehen bei der Abfrage
   selbst (js/auftrag-abfrage.js). */
const ENQUEUE_URL = apiUrl("/api/enqueue");
/* Zeitgrenze fuers Einreihen: Der Client darf nie vor dem Server aufgeben
   (enqueue-Function 60 s), aber ein Aufruf, der nie endet (Netz-Blackhole auf
   Mobilgeraeten), darf den Ablauf nicht einfrieren. */
const ENQUEUE_TIMEOUT_MS = 90000;

/* Das Abmelden eines Auftrags, den der Tab nicht mehr abholt
   (PRIV-2026-10-03-57), steht in js/auftrag-abmelden.js. */

/* ── Warten auf die Verbindung (BUG-2026-10-03-46) ──────────────────────
   Nach MAX_POLL_FAILURES gescheiterten Abfragen sagt die Seite zu, die
   Analyse erscheine automatisch. Eingeloest wurde das nur, wenn der Browser
   „wieder online" meldete oder der Tab sichtbar wurde. In einem wackeligen
   Schul-WLAN meldet sich der Browser aber oft gar nicht als getrennt (WLAN
   verbunden, Internet weg) — dann kam nie ein Ereignis, und die Seite stand.

   Deshalb prueft die Seite, solange sie wartet, von selbst nach: alle zwoelf
   Sekunden EINE stille Statusabfrage. Erst wenn die gelingt, startet die
   gewohnte Wiederaufnahme — bis dahin aendert sich auf dem Bildschirm nichts,
   und die Fehlererfassung bekommt fuer das Weiterwarten keine Meldungen.

   Die stille Abfrage geht OHNE Abhol-Ticket hinaus: Der Server nennt dann nur
   den Stand und stellt kein Ergebnis zu (das Einmal-Ticket fuer den
   Realitaets-Check und die Zustellfrist bleiben unberuehrt). Abgeholt wird
   danach auf dem gewohnten Weg, mit Ticket.

   Obergrenze wie beim Abfragen (MAX_POLL_DURATION_MS ab dem ersten Abriss):
   Kein Tab fragt stundenlang. Danach bleiben „wieder online", der Tab-Wechsel
   und das Neuladen als Wege zum Ergebnis. */
const VERBINDUNG_PRUEF_ABSTAND_MS = 12000;
const VERBINDUNG_PRUEF_TIMEOUT_MS = 10000;
/** @type {Zeitgeber|null} */
let verbindungsPruefer = null;
let wartetAufVerbindungSeit = 0;

function verbindungsPruefungStoppen() {
  clearTimeout(verbindungsPruefer);
  verbindungsPruefer = null;
}

/* Wird gerufen, sobald ein Durchgang an der Verbindung haengen bleibt. */
function verbindungsPruefungStarten() {
  if (!wartetAufVerbindungSeit) wartetAufVerbindungSeit = Date.now();
  verbindungsPruefungStoppen();
  verbindungsPruefer = setTimeout(pruefeVerbindung, VERBINDUNG_PRUEF_ABSTAND_MS);
}

async function pruefeVerbindung() {
  verbindungsPruefer = null;
  const jobId = getStoredJobId();
  if (!state.wartetAufVerbindung || state.uploadLaeuft || !jobId) return;
  if (Date.now() - wartetAufVerbindungSeit > MAX_POLL_DURATION_MS) return;
  const stand = state.requestId;
  let erreichbar = false;
  try {
    const resp = await fetchWithTimeout(
      `${JOB_STATUS_URL}?jobId=${encodeURIComponent(jobId)}`,
      { cache: "no-store" },
      VERBINDUNG_PRUEF_TIMEOUT_MS
    );
    if (resp.status === 404) {
      /* Der Server antwortet, der Auftrag ist weg — die Wiederaufnahme raeumt auf. */
      erreichbar = true;
    } else if (resp.ok) {
      /* Nur eine echte Antwort des eigenen Servers zaehlt. Die Anmeldeseite
         eines Schul-WLANs antwortet auch mit „200", aber nicht mit einem Stand. */
      const daten = /** @type {Statusantwort|null} */ (await resp.jsonMitTimeout());
      erreichbar = Boolean(daten && typeof daten.status === "string");
    }
  } catch (_) {
    /* Weiter keine Verbindung — gleich noch einmal pruefen. */
  }
  /* Waehrend der Abfrage kann ein neues Foto, „wieder online" oder ein
     Tab-Wechsel uebernommen haben. Dann ist hier nichts mehr zu tun. */
  if (!state.wartetAufVerbindung || state.requestId !== stand || getStoredJobId() !== jobId) return;
  if (erreichbar) resumeQueueJob({ force: true });
  else verbindungsPruefungStarten();
}

/* Wie lange ohne erfolgreiche Statusabfrage, bis der Durchgang als
   steckengeblieben gilt. Zwei normale Abfrage-Intervalle plus Puffer — kurz
   genug, dass niemand lange vor einer toten Seite sitzt, lang genug, dass ein
   kurzer Tab-Wechsel keinen Neustart ausloest. */
const STECKENGEBLIEBEN_MS = 8000;
/* Zeitgrenze einer Abfrage (30 s, auftrag-abfrage.js) plus Puffer. */
const EINGEFROREN_MS = 35000;

/**
 * Holt das Ergebnis nach, wenn die Seite aus dem Hintergrund zurueckkommt.
 *
 * WARUM DAS NOETIG IST: Sperrt man das Handy, friert der Browser die Seite
 * ein — nicht nur die laufende Netzwerkanfrage, sondern die JavaScript-
 * Ausfuehrung insgesamt. Beim Zurueckkommen kann die Abfrage-Schleife in einem
 * fetch feststecken, der nie zurueckkommt: kein Fehler, kein Ergebnis, kein
 * Spinner. Ein erster Anlauf hat nur die Fehlerzaehlung angefasst und genau
 * diesen stillen toten Zustand erzeugt.
 *
 * Deshalb wird hier nicht repariert, sondern neu aufgesetzt: Ist seit der
 * letzten erfolgreichen Statusabfrage zu viel Zeit vergangen, startet der
 * Durchgang neu. Der Job laeuft serverseitig ohnehin unabhaengig vom Browser
 * weiter und das Ergebnis liegt rund zwei Stunden bereit — genau dafuer wurde
 * die Warteschlange gebaut.
 */
/* PRIV-004 (Audit 2026-08-10): Obergrenze, wie lange ein fertiges Ergebnis im
   Tab abrufbar bleibt.

   Nach einer erfolgreichen Analyse bleiben Job-Nummer und Abhol-Ticket bewusst
   stehen, damit ein Neuladen das Profil wiederholt. Im Klassenzimmer wird ein
   Tablet aber weitergereicht, ohne den Tab zu schliessen — und dann sieht das
   naechste Kind das Profil des vorigen, inklusive Altersschaetzung und
   Manipulations-Triggern — ein fremdes Profil hat auf einem weitergereichten
   Geraet nichts verloren.

   Das Sicherheitsmodell fuehrte diesen Fall als abgedeckt ("Ticket lebt im Tab
   und stirbt mit ihm") — aber der Dritte im Klassenzimmer ist derselbe Tab.

   Kompromiss: Ein kurzer App-Wechsel aendert nichts (Reload-Wiederholung bleibt
   erhalten), eine laengere Pause laesst das Ticket fallen. Ein weitergereichtes
   Geraet liegt praktisch immer laenger als das hier still. */
const UEBERGABE_PAUSE_MS = 3 * 60 * 1000;
let seitWannVerborgen = 0;

/** Die Seite wartete auf die Verbindung, und abgeholt wird nichts mehr:
   Zusage weg. Was zu tun ist, sagt die Meldung des Aufrufers. */
function wartenAufgeben() {
  state.wartetAufVerbindung = false;
  verbindungsPruefungStoppen();
  liveAbbrechenWegenFehler();
  stopScanAnim(true);
  textSetzen(elements.scanText, "");
}

export function initHintergrundWiederaufnahme() {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") {
      seitWannVerborgen = Date.now();
      return;
    }

    /* War die Seite lange genug weg, gilt das Geraet als weitergereicht. */
    if (seitWannVerborgen && Date.now() - seitWannVerborgen > UEBERGABE_PAUSE_MS) {
      seitWannVerborgen = 0;
      /* Wartete die Seite auf die Verbindung, gibt sie den Auftrag jetzt auf
         (unten) — dann soll der Server ihn gleich verwerfen statt erst nach
         seiner Karenz. Laeuft dagegen noch ein Durchgang, fragt er mit seiner
         eigenen Nummer weiter und bekommt sein Ergebnis: Ihn abzumelden hiesse,
         einem Kind in einer langen Schlange den Platz zu nehmen. Er bleibt
         „in Arbeit" (auftrag-abmelden.js), auch wenn die Nummer hier faellt. */
      if (state.wartetAufVerbindung) meldeOffenenAuftragAb();
      clearStoredJobId();
      /* BUG-2026-10-03-46: Wartete die Seite gerade auf die Verbindung, ist
         mit der Auftragsnummer auch die Zusage „erscheint automatisch"
         hinfaellig — abgeholt wird ab jetzt nichts mehr (das Geraet gilt als
         weitergereicht, der Naechste soll das Profil nicht sehen). Die Zusage
         darf dann nicht stehen bleiben: Die Meldung sagt, was zu tun ist. */
      if (state.wartetAufVerbindung) {
        wartenAufgeben();
        setStatus(t("error.queueAbandoned"), undefined, "error.queueAbandoned");
        meldeSichtbarenFehler("error.queueAbandoned", "uebergabe-pause");
      }
      return;
    }
    seitWannVerborgen = 0;

    /* UX-001: Ist gerade ein Upload unterwegs, der noch keine Job-Nummer hat,
       niemals dazwischenfunken. Sonst verdraengt die Wiederaufnahme den
       laufenden Durchgang (ueber state.requestId) und rendert das VORIGE
       Ergebnis neben dem NEUEN Foto — waehrend das neue Foto nie hochgeladen
       wird. Die Sperre gilt ab der Auswahl, also auch waehrend des Wartens auf
       /api/stats (vorigenDurchgangAbloesen). */
    if (state.uploadLaeuft) return;

    if (!getStoredJobId()) return;

    /* Laeuft die Schleife normal weiter, nichts tun — der visibilitychange-
       Wecker in waitForNextPoll holt das Ergebnis von selbst.
       UX-002: Auch nach einer FERTIGEN Analyse nichts tun. Die Job-Nummer
       bleibt dann bewusst stehen (Reload soll das Ergebnis wiederholen), aber
       `isAnalyzing` ist false — ohne diese Bedingung loeste jeder Tab-Wechsel
       eine volle Wiederaufnahme samt Sprung an den Seitenanfang aus.
       v3.3.1: Ein wegen Verbindungsabbruch pausierter Durchgang zaehlt hier
       mit — dort ist `isAnalyzing` bereits false, das Ergebnis aber offen. */
    if (!state.isAnalyzing && !state.wartetAufVerbindung) return;

    const stillSeit = Date.now() - (state.lastPollOk || 0);
    if (stillSeit < STECKENGEBLIEBEN_MS) return;

    resumeQueueJob({ force: true });
  });

  /* ── „Wieder online" (v3.3.1) ──────────────────────────────────────────
     BUG-2026-08-17-02. Bei Verbindungsabbruch sagt die Meldung zu, die
     Analyse erscheine automatisch, sobald man wieder online ist. Diese Zusage
     war bis v3.3.0 ungedeckt: Die Wiederaufnahme hing allein am Tab-Wechsel
     und am Neuladen. Wer einfach sitzen blieb, bis das Netz zurueckkam,
     wartete vergeblich — die Seite tat nichts.

     Kein STECKENGEBLIEBEN_MS-Vorlauf wie oben: Dort ist offen, ob die
     Schleife noch lebt; hier ist der Ausloeser eindeutig, und jede Sekunde
     Zoegern ist eine Sekunde vor einer toten Seite. */
  window.addEventListener("online", () => {
    /* Eine Abmeldung, die ohne Netz hinausging, wird jetzt nachgeholt. */
    holeAbmeldungenNach();
    if (state.uploadLaeuft) return;
    if (!getStoredJobId()) return;
    /* Wiederaufgenommen wird, wer auf die Verbindung WARTET (state.js). Ein
       laufender Durchgang fragt selbst weiter und wird vom selben Ereignis
       geweckt (waitForNextPoll); ihn abzuloesen raeumte den Text weg, den die
       Klasse gerade liest (P1-K07). Ausnahme: Er war eingefroren (Handy
       gesperrt) und hat laenger nichts gehoert, als eine Abfrage dauern darf. */
    const eingefroren = state.isAnalyzing && Date.now() - (state.lastPollOk || 0) > EINGEFROREN_MS;
    if (!state.wartetAufVerbindung && !eingefroren) return;
    resumeQueueJob({ force: true });
  });
}

/** STRUCT-2026-10-03-54: Der EINE Ort, an dem ein Durchgang seine Flaggen
   zuruecksetzt. `analyzeImageQueued` und `resumeQueueJob` rufen ihn aus jedem
   Ausgang — die fruehen direkt vor ihrem `return`, alle uebrigen ueber den
   `finally`-Block. Bleibt an einem Ausgang eine Flagge stehen, nimmt die
   Seite kein Foto mehr an oder holt kein Ergebnis mehr ab, ohne Meldung;
   public/__tests__/analyse-ausgaenge.test.js haelt deshalb fest, dass hier
   und nur hier zurueckgesetzt wird.

   Nur der JUENGSTE Durchgang setzt zurueck: Ist er abgeloest, gehoeren die
   Flaggen schon dem Nachfolger.

   `wartetAufVerbindung` gehoert bewusst NICHT dazu: Der Anker muss das Ende
   des Durchgangs ueberleben (state.js); gesetzt und geloescht wird er dort,
   wo sich die Lage der Verbindung zeigt.
   @param {number} myId */
function beendeAnalyse(myId) {
  if (state.requestId !== myId) return;
  state.isAnalyzing = false;
  state.uploadLaeuft = false;
  /* Der Bildschirm-Wachhalter gehoert dem juengsten Durchgang: Ein abgeloester
     gibt ihn nicht frei, sonst koennte das Geraet waehrend der Analyse des
     naechsten Fotos einschlafen. Frei gibt, wer als Letzter fertig wird — auf
     JEDEM Ausgang, auch den fruehen (Datei fehlt, Datei zu gross): Dort gab
     ihn sonst niemand frei, wenn der Durchgang davor abgeloest war. Ohne
     Wachhalter ist der Aufruf wirkungslos. */
  releaseWakeLock();
}

/**
 * Ein Durchgang fuer ein neu gewaehltes Foto: Rahmen mit Anfang, fruehen
 * Ausgaengen, Fehlerweg und Aufraeumen. Was dazwischen geschieht, steht in
 * `vomFotoZumErgebnis`.
 *
 * `lauf` traegt, was zu genau diesem Durchgang gehoert, durch seine Schritte:
 * Nummer, Vorgangskennung, Beginn, Messwerte und Abbruch-Schalter. Er lebt nur
 * so lange wie der Durchgang und liegt nirgends ab.
 */
async function analyzeImageQueued() {
  state.isAnalyzing = true;
  state.lastPollOk = Date.now();

  const myId = ++state.requestId;
  /** @type {Uploadlauf} */
  const lauf = {
    myId,
    traceId: generateTraceId(),
    beginn: Date.now(),
    timings: {},
    /* PRIV-2026-10-03-57: Der Abbruch-Schalter dieses Durchgangs. Solange der
       Upload laeuft, steht er in `state.currentAbortController`; die Wahl eines
       anderen Fotos (app.js, demo.js) loest ihn aus und beendet den Upload. */
    abbruch: new AbortController(),
  };
  state.lastTraceId = lauf.traceId;
  wartefigurStarten();

  const file = state.lastFile || /** @type {FileList} */ (elements.fileInput.files)[0];
  if (!file) {
    zeigeDateiFehlt(lauf);
    beendeAnalyse(myId);
    return;
  }
  if (honigtopfGefuellt()) {
    zeigeHonigtopf(lauf);
    beendeAnalyse(myId);
    return;
  }
  /* Mindest-Interaktionszeit — kein Mensch lädt in < 2s hoch */
  if (Date.now() - PAGE_LOADED_AT < MIN_INTERACTION_MS) {
    await sleep(MIN_INTERACTION_MS - (Date.now() - PAGE_LOADED_AT));
  }

  try {
    await acquireWakeLock();
    await vomFotoZumErgebnis(file, lauf);
  } catch (err) {
    if (state.requestId !== myId) return;
    /* PRIV-2026-10-03-57: Der Upload wurde beendet, weil ein anderes Foto
       gewaehlt wurde. Das ist kein Fehler — keine Meldung, kein Eintrag in
       der Fehlererfassung; der Bildschirm gehoert schon der neuen Auswahl. */
    if (lauf.abbruch.signal.aborted) return;
    zeigeFehlgeschlagen(/** @type {Fotofehler} */ (err), lauf);
  } finally {
    /* Der Schalter gilt nur, solange dieser Durchgang hochlaedt. */
    if (state.currentAbortController === lauf.abbruch) state.currentAbortController = null;
    beendeAnalyse(myId);
  }
}

/** Die Schritte eines Durchgangs in ihrer Reihenfolge. Nach JEDEM Warten steht
   hier die Frage, ob der Durchgang noch der juengste ist — ein abgeloester
   fasst weder Bildschirm noch gemeinsamen Zustand mehr an. Wer einen Schritt
   mit `await` ergaenzt, ergaenzt auch die Frage.
   @param {File} file
   @param {Uploadlauf} lauf */
async function vomFotoZumErgebnis(file, lauf) {
  const { myId, timings } = lauf;

  const prepareStart = Date.now();
  const prepared = await holeAufbereitung(file, lauf);
  if (!prepared) return; /* abgeloest oder zu gross (dort schon gemeldet) */
  timings.prepareImageMs = Date.now() - prepareStart;
  if (state.requestId !== myId) return;
  uebernehmeAufbereitung(prepared);

  const { antwort, daten } = await sendeFoto(prepared, lauf);
  if (state.requestId !== myId) {
    /* Abgeloest, aber der Server hat das Foto schon angenommen: Den Auftrag
       holt niemand mehr ab — abmelden statt ihn analysieren zu lassen. */
    if (daten) meldeAuftragAb(daten.jobId, daten.resultToken);
    return;
  }
  if (!antwort.ok) {
    await behandleAblehnung(antwort, lauf);
    return;
  }
  const auftrag = merkeAuftrag(antwort, daten, lauf);
  if (!auftrag) return;

  /* ── Auf das Ergebnis pollen (jeder Poll = Liveness-Herzschlag) ──
     liveErlaubt: nur hier, beim frischen Upload, darf die Live-Anzeige
     mittippen (v3.0) — die Wiederaufnahme unten bleibt beim heutigen Bild. */
  const { jobId, resultToken } = auftrag;
  const abfrage = () => pollJob(jobId, myId, resultToken, false, true);
  const outcome = await alsAuftragDesTabs(jobId, resultToken, abfrage);
  /* Abgeloest waehrend des Wartens: Der Nachfolger fuehrt Buch (auftrag-abmelden.js). */
  if (state.requestId !== myId) return;
  await behandleAusgang(outcome, prepared, lauf);
}

/* Warte-Animation starten — Phase wird in showQueueWaiting weitergeschaltet:
   queued zeigt die Position, processing die gewohnten Analyse-Meldungen.
   FIX 1 (v3.0.1): Bis zur ersten Warteschlangen-Antwort steht der Upload-
   Hinweis statt eines leeren Texts — es darf ab der ersten Sekunde nie leer
   sein (der Foto-Upload dauert mehrere Sekunden). */
function wartefigurStarten() {
  resetQueueWaiting();
  startScanAnim(false);
  textSetzen(elements.scanText, t("scan.upload"));
  /* v3.0.3 Blick-Führung: Ab jetzt gehört der Blick diesem Lauf — die
     Übernahme-Wache startet EINMAL pro Analyse (ein eigener Scroll des
     Nutzers stoppt alle automatischen Bewegungen dauerhaft), und das Auge
     wird ins Bild geholt, falls es unter der Sichtkante liegt (am Handy
     sieht man sonst nur das Foto, aber nicht, dass etwas passiert). Die
     Wiederaufnahme nach einem Neuladen bleibt bewusst ohne Führung. */
  liveAnzeige.fuehrungStarten();
  liveAnzeige.augeInsBild();
}

/** UX-2026-10-03-49: „Analyse abgeschlossen" wird nur angesagt, wenn ein
   Ergebnis da ist. Auf jedem Fehlerweg stoppt die Wartefigur leise — die
   Fehlermeldung traegt ihre Ansage selbst (`role="alert"`); davor
   „abgeschlossen" zu hoeren, waere falsch.
   @param {Ausgang|null} outcome */
function wartefigurBeenden(outcome) {
  stopScanAnim(!(outcome && outcome.result));
  textSetzen(elements.scanText, "");
}

/** @param {Durchgang} lauf */
function zeigeDateiFehlt({ myId, traceId }) {
  stopScanAnim(true);
  setStatus(t("error.noFile"), undefined, "error.noFile");
  meldeSichtbarenFehler("error.noFile", "datei-fehlt", { requestId: String(myId), traceId });
}

/* Honeypot — Bots füllen unsichtbare Felder aus, Autofill-Werkzeuge auch
   (P1-K12): Meldung statt Stille, und der nächste Versuch geht durch. */
function honigtopfGefuellt() {
  const hp = /** @type {HTMLInputElement|null} */ (document.getElementById("website"));
  if (!hp || !hp.value) return false;
  hp.value = "";
  return true;
}

/** @param {Durchgang} lauf */
function zeigeHonigtopf({ traceId }) {
  stopScanAnim(true);
  setStatus(t("error.queueFailed"), traceId, "error.queueFailed");
  meldeSichtbarenFehler("error.queueFailed", "analyse-blockiert", { traceId, errorDetail: "honigtopf" });
}

/** Bild komprimieren + EXIF extrahieren (client-seitig), wenn es nicht schon
   aufbereitet ist. Antwort: die Aufbereitung — oder null, wenn der Durchgang
   hier endet (abgeloest, oder zu gross und schon gemeldet).
   BUG-2026-10-03-45: Hier wird nur aufbereitet, nichts uebernommen. Die
   Aufbereitung eines grossen Fotos dauert; waehlt jemand in der Zeit ein
   anderes, darf das ueberholte weder den gemeinsamen Zustand noch die Vorschau
   anfassen — sonst stuenden Ort und Aufnahmedatum des ersten Fotos im Ergebnis
   des zweiten.
   @param {File} file
   @param {Durchgang} lauf
   @returns {Promise<Aufbereitung|null>} */
async function holeAufbereitung(file, { myId, traceId }) {
  if (state.lastPrepared) return state.lastPrepared;
  /* Die Bytes liest app.js gleich bei der Auswahl (state.fotoLesen) — erst
     danach darf die Seite Groesse oder Zeit der Datei anfassen (Begruendung
     dort). Ohne gemerktes Lesen zu dieser Datei (Beispielbild) wird hier
     gelesen. */
  const bytes = await gelesenesFoto(file);
  if (state.requestId !== myId) return null; /* P1-K04: ueberholt, also auch keine Meldung */
  if (bytes.byteLength > 25 * 1024 * 1024) {
    stopScanAnim(true);
    setStatus(t("error.fileTooLarge"), undefined, "error.fileTooLarge");
    meldeSichtbarenFehler("error.fileTooLarge", "datei-zu-gross", {
      requestId: String(myId),
      traceId,
      fileSizeKb: Math.round(bytes.byteLength / 1024),
    });
    return null;
  }
  return prepareImage(file, { auswahlZeit: state.auswahlZeit, bytes });
}

/** Die Aufbereitung gilt: in den gemeinsamen Zustand, in die Vorschau, und das
   Geocoding parallel starten, wenn GPS vorhanden ist.
   @param {Aufbereitung} prepared */
function uebernehmeAufbereitung(prepared) {
  state.lastPrepared = prepared;
  vorschauAusErgebnisFallsNoetig(prepared);
  if (prepared.gps) {
    startGeocoding(prepared.gps.latitude, prepared.gps.longitude);
  }
}

/** ── Job einreihen ── (Abriss: still neu versuchen, nie doppelt — js/einreichen.js)
   Haelt den Abbruch-Schalter genau so lange bereit, wie hochgeladen wird.
   @param {Aufbereitung} prepared
   @param {Uploadlauf} lauf */
async function sendeFoto(prepared, { myId, traceId, timings, abbruch }) {
  const enqueueStart = Date.now();
  state.currentAbortController = abbruch;
  const { antwort, daten, versuche } = await reiheEin({
    url: ENQUEUE_URL,
    zeitgrenzeMs: ENQUEUE_TIMEOUT_MS,
    abbruch,
    beiWiederholung: () => state.requestId === myId && textSetzen(elements.scanText, t("scan.verbindungWackelt")),
    rumpf: {
      imageBase64: prepared.imageBase64,
      exif: prepared.exif,
      /* BUG-2026-08-19-01: Hier standen feste Werte. Der Canvas liefert
         nicht immer JPEG (siehe public/js/exif.js) — gemeldet wird, was
         tatsaechlich herauskam (am 19.08. zwei Uploads mit HTTP 400). */
      mimeType: prepared.mimeType || "image/jpeg",
      filename: prepared.dateiname || "upload.jpg",
      lang: getLanguage(),
      traceId,
    },
  });
  Object.assign(timings, { enqueueMs: Date.now() - enqueueStart, versuche }); /* versuche: 1 bis 3 */
  /* Der Upload ist durch — ab hier gibt es nichts mehr abzubrechen. */
  if (state.currentAbortController === abbruch) state.currentAbortController = null;
  return { antwort, daten };
}

/** @param {Netzantwort} antwort
 * @param {Uploadlauf} lauf */
async function behandleAblehnung(antwort, lauf) {
  /* P1-K03: Erst den Rumpf lesen, mit Frist, dann die Wartefigur stoppen —
     sonst steht nichts da, solange er haengt. Kein JSON: null. */
  const rumpf = await mitFrist(antwort.jsonMitTimeout(), KURZER_RUMPF_MS).catch(() => null);
  if (state.requestId !== lauf.myId) return;
  stopScanAnim(true);
  zeigeAblehnung(antwort.status, /** @type {Ablehnungsrumpf|null} */ (rumpf), lauf);
}

/** Merkt den zugesagten Auftrag im Tab. Antwort: seine Nummer samt Abhol-Ticket
   — oder null, wenn die Zusage keine Nummer trug (dann steht die Meldung da).
   @param {Netzantwort} antwort
   @param {Partial<Auftragsmarke>|null} daten
   @param {Durchgang} lauf
   @returns {Auftragsmarke|null} */
function merkeAuftrag(antwort, daten, { myId, traceId, beginn, timings }) {
  const jobId = daten && daten.jobId;
  if (!jobId) {
    stopScanAnim(true);
    setStatus(t("error.queueFailed"), traceId, "error.queueFailed");
    meldeSichtbarenFehler("error.queueFailed", "einreihen-ohne-auftrag", {
      requestId: String(myId),
      traceId,
      httpStatus: antwort.status,
      versuche: timings.versuche,
      durationMs: Date.now() - beginn,
    });
    return null;
  }
  /* PRIV-003: Abhol-Ticket vom Server merken + bei jedem Poll mitschicken. */
  const resultToken = daten.resultToken || null;
  storeJobId(jobId, resultToken);
  /* Ab hier darf die Hintergrund-Wiederaufnahme wieder: Die Nummer passt zum Foto. */
  state.uploadLaeuft = false;
  state.lastPollOk = Date.now(); /* nicht „eingefroren“, nur lange hochgeladen (P1-K07) */
  return { jobId, resultToken };
}

/** Womit die Abfrage endete: Ergebnis zeigen oder sagen, warum keines kommt.
 * @param {Ausgang|null} outcome
 * @param {Aufbereitung} prepared
 * @param {Durchgang} lauf */
async function behandleAusgang(outcome, prepared, lauf) {
  wartefigurBeenden(outcome);
  if (!outcome) return;
  if (outcome.abandoned) {
    zeigeVerworfen(lauf);
    return;
  }
  if (outcome.error) {
    zeigeGescheitert(outcome, lauf);
    return;
  }
  /* Erfolg: jobId + Abhol-Ticket bewusst NICHT löschen. So holt ein Reload
     der Seite das Ergebnis erneut ab — es liegt serverseitig noch bis zu 2 h
     (PRIV-004) und ist durch das Ticket geschützt. Das ist der häufigste
     „Mein Profil ist nach dem Neuladen weg"-Fall. Überschrieben wird der
     Eintrag vom nächsten Upload; ist der Job serverseitig schon weg, räumt
     resumeQueueJob beim nächsten Seitenstart still auf. */
  lauf.timings.totalMs = Date.now() - lauf.beginn;
  /* Das Ergebnis rendert direkt in die Dramaturgie hinein — nach dem
     Schnellvorlauf des restlichen Live-Texts (v3.0.0, daher await). */
  await renderQueueResult(outcome.result, lauf, prepared, true);
}

/** @param {Durchgang} lauf */
function zeigeVerworfen({ myId, traceId, beginn }) {
  /* v3.0: nie halben Live-Text stehen lassen — Karte samt Text weg. */
  liveAbbrechenWegenFehler();
  clearStoredJobId();
  setStatus(t("error.queueAbandoned"), traceId, "error.queueAbandoned");
  meldeSichtbarenFehler("error.queueAbandoned", "auftrag-verworfen", {
    requestId: String(myId),
    traceId,
    durationMs: Date.now() - beginn,
  });
}

/** Die Abfrage meldet einen Fehler. `outcome.transient` trennt zwei Lagen:
   Nur die Verbindung ist weg (der Auftrag lebt), oder der Auftrag selbst ist
   weg (404, gescheitert, abgelaufen).
   @param {Ausgang} outcome
   @param {Durchgang} lauf */
function zeigeGescheitert(outcome, { myId, traceId, beginn }) {
  if (outcome.transient) {
    /* v3.3.1: Beim VERBINDUNGSABBRUCH bleibt der bereits geschriebene Text
       stehen (pausieren statt abbrechen). Er ist echt, er stammt vom Modell,
       und der Job läuft serverseitig weiter — ihn wegzuräumen sah nach
       Datenverlust aus, obwohl nichts verloren war.
       Auch die Nummer bleibt stehen: Sie ist der einzige Weg zurück zum
       fertigen Ergebnis — über die automatische Wiederaufnahme oder ein
       Neuladen der Seite. */
    liveAnzeige.pausieren();
    /* Anker fuer die Wiederaufnahme — siehe state.js. */
    state.wartetAufVerbindung = true;
    verbindungsPruefungStarten();
  } else {
    /* Der Job ist WIRKLICH weg: Der Text ist gegenstandslos und wird restlos
       abgeräumt, die Nummer auch. */
    liveAbbrechenWegenFehler();
    state.wartetAufVerbindung = false;
    clearStoredJobId();
  }
  setStatus(t(/** @type {string} */ (outcome.error)), traceId, outcome.error);
  logClientError(new Error(outcome.reason || "queue_failed"), {
    phase: "queue-poll",
    durationMs: Date.now() - beginn,
    requestId: String(myId),
    traceId,
    wakeLock: wakeLockStatus(),
  });
}

/** Ein Schritt ist gescheitert (geworfen): aufraeumen, sagen, was los ist, und
   mit den Diagnosefeldern des Fotos melden.
   @param {Fotofehler} err
   @param {Durchgang} lauf */
function zeigeFehlgeschlagen(err, { myId, traceId, beginn, timings }) {
  /* v3.0: auch beim harten Fehler keinen halben Live-Text stehen lassen. */
  liveAbbrechenWegenFehler();
  stopScanAnim(true);
  textSetzen(elements.scanText, "");

  let phase;
  if (err.message === "read_failed") {
    phase = "image-read";
    setStatus(t("error.readFailed"), traceId, "error.readFailed");
  } else if (err.message === "image_decode_failed") {
    phase = "image-decode";
    setStatus(t("error.decodeFailed"), traceId, "error.decodeFailed");
  } else if (!navigator.onLine) {
    phase = "offline";
    setStatus(t("error.offline"), traceId, "error.offline");
  } else {
    phase = "queue-network";
    setStatus(t("error.networkError"), traceId, "error.networkError");
  }
  meldeFotoFehler(err, {
    phase,
    versuche: timings.versuche /* Abbruch nach dem Hochladen: die Zahl von dort */,
    durationMs: Date.now() - beginn,
    requestId: String(myId),
    traceId,
    wakeLock: wakeLockStatus(),
  });
}

/**
 * Holt nach einem Seiten-Neuladen ein noch offenes Queue-Ergebnis ab: Liegt
 * eine jobId aus einem früheren Seitenbesuch in sessionStorage, wird das
 * Polling fortgesetzt und das Ergebnis angezeigt. Das eliminiert die
 * „Geister-Durchläufe" — der User bekommt sein Profil auch dann, wenn er die
 * Seite versehentlich neu geladen oder kurz verlassen hat. Wird beim
 * Seitenstart aufgerufen; ohne offene jobId ein No-Op.
 */
export async function resumeQueueJob({ force = false } = {}) {
  const jobId = getStoredJobId();
  if (!jobId) return;
  /* PRIV-107: Ein bereits zugestelltes Ergebnis ist nur 15 Minuten lang per
     Reload wiederholbar. Danach still aufräumen — das Gerät gilt als
     weitergereicht, die nächste Person startet sauber. */
  if (ergebnisFristAbgelaufen()) {
    clearStoredJobId();
    /* Lief die Frist ab, waehrend die Seite auf die Verbindung wartete, gilt
       auch die Zusage „erscheint automatisch“ nicht mehr (Schluss-Audit
       22.12.2026, S1-K03). */
    if (state.wartetAufVerbindung) {
      wartenAufgeben();
      setStatus(t("error.queueAbandoned"), undefined, "error.queueAbandoned");
      meldeSichtbarenFehler("error.queueAbandoned", "zustellfrist");
    }
    return;
  }
  /* Normalerweise nicht dazwischenfunken, wenn gerade eine Analyse laeuft.
     force=true kommt von der Hintergrund-Wiederaufnahme: Dort ist der laufende
     Durchgang nachweislich stehengeblieben, und ein neuer Anlauf ist der Sinn
     der Sache. Das ++state.requestId unten beendet den alten sauber. */
  if (state.isAnalyzing && !force) return;
  /* PRIV-003: das gespeicherte Abhol-Ticket mitnehmen (überlebt den Reload). */
  const resultToken = getStoredResultToken();

  state.isAnalyzing = true;
  acquireWakeLock(); /* auch beim Abholen nach einem Neuladen wach bleiben (P1-K10) */
  /* Stand bis eben die Zusage „erscheint automatisch" auf dem Bildschirm? */
  const nachAbriss = state.wartetAufVerbindung;
  /* v3.3.1: Ein neuer Anlauf loescht den Verbindungs-Anker. Scheitert er
     erneut an der Verbindung, setzt ihn der Fehlerpfad wieder — so bleibt
     der Anker immer die Lage von JETZT und nicht die von vorhin. */
  state.wartetAufVerbindung = false;
  /* Solange dieser Anlauf laeuft, fragt er selbst — das Nachpruefen ruht. */
  verbindungsPruefungStoppen();
  const myId = ++state.requestId;
  const traceId = generateTraceId();
  /** @type {Durchgang} */
  const lauf = { myId, traceId, beginn: Date.now(), timings: {} };
  /* Der getippte Text gehoert weiter auf den Bildschirm, auch wenn der alte
     Durchgang nach einem App-Wechsel abgeloest wird: erst anhalten, dann
     weitertippen (S1-K02). Ohne laufenden Text tut das nichts. */
  if (force && !liveAnzeige.istPausiert()) liveAnzeige.pausieren();
  const setztLiveTextFort = anzeigeWiederAufnehmen();

  try {
    /* pollImmediately=true: das fertige Ergebnis sofort holen, ohne 2s-Vorlauf.
       liveErlaubt nur, wenn ein angehaltener Text weiterlaeuft: Nur dort gibt
       es einen Puffer, an den die naechste Welle anschliessen kann. */
    const abfrage = () => pollJob(jobId, myId, resultToken, true, setztLiveTextFort);
    const outcome = await alsAuftragDesTabs(jobId, resultToken, abfrage);
    if (state.requestId !== myId) return;
    await behandleAusgangDerWiederaufnahme(outcome, lauf, { nachAbriss, force, setztLiveTextFort });
  } catch (err) {
    if (state.requestId !== myId) return;
    clearStoredJobId();
    liveAbbrechenWegenFehler();
    stopScanAnim(true);
    textSetzen(elements.scanText, "");
    /* Beim Seitenstart still, kein Banner. Hat das Kind eben noch gewartet
       (Verbindung abgerissen oder App gewechselt), bekommt es eine Antwort. */
    if (nachAbriss || force) setStatus(t("error.queueFailed"), traceId, "error.queueFailed");
    else setStatus("");
    logClientError(/** @type {Error} */ (err), { phase: "queue-resume", requestId: String(myId), traceId });
  } finally {
    /* Gibt auch den Bildschirm-Wachhalter frei, wenn diese Wiederaufnahme der
       juengste Durchgang ist (beendeAnalyse). */
    beendeAnalyse(myId);
  }
}

/* state.lastPrepared ist nach einem Reload leer — GPS kann nicht mehr
   injiziert werden (verlässt den Browser ohnehin nie). Das Profil selbst
   liegt vollständig serverseitig. */
/* v3.3.1: ZWEI Wiederaufnahmen, die sich grundlegend unterscheiden.

   (a) Ein pausierter Live-Lauf steht noch im Fenster — der Verbindungs-
       abbruch hat ihn angehalten, nicht zerstoert. Puffer und Tipp-Stand
       sind unberuehrt. Hier wird NICHTS zurueckgesetzt: Der Text bleibt
       genau stehen, wie der Nutzer ihn zuletzt gesehen hat, und die Schleife
       tippt an derselben Stelle weiter. Genau das ist die Zusage hinter
       „erscheint automatisch, sobald du wieder online bist" — sie war bis
       v3.3.0 nicht gedeckt, weil hier zurueckgesetzt und ohne Live-Text
       weitergefragt wurde.

   (b) Nach einem Neuladen ist der Lauf weg (der Speicher ist leer). Dann
       bleibt es beim bisherigen Verhalten: Scan-Animation bis zum fertigen
       Ergebnis. Halben Text aus dem Nichts nachzubauen waere Theater.

   Antwort: ob ein angehaltener Live-Text weiterlaeuft, also Fall (a). */
function anzeigeWiederAufnehmen() {
  if (liveAnzeige.istPausiert()) {
    liveTextFortsetzen();
    return true;
  }
  wartefigurFuersAbholen();
  return false;
}

function liveTextFortsetzen() {
  liveAnzeige.fortsetzen();
  setStatus("");
  /* UX-2026-10-03-49: Riss die Verbindung ab, bevor das erste Zeichen
     getippt war (der Anlauf dauert, oder fuer die gewaehlte Profil-Art
     liegt noch kein Text vor), steht nach dem Fortsetzen nichts auf dem
     Bildschirm: keine Live-Karte, keine Wartefigur, keine Meldung — obwohl
     die Analyse laeuft. Dann zeigt die Wartefigur, dass etwas geschieht;
     das erste getippte Zeichen blendet sie wie gewohnt aus. Leise: Das ist
     kein neuer Analyse-Start. */
  if (!elements.liveKarte || !elements.liveKarte.classList.contains("active")) {
    startScanAnim(false, true);
    textSetzen(elements.scanText, t("scan.resume"));
  }
}

function wartefigurFuersAbholen() {
  liveAnzeige.zuruecksetzen();
  /* BUG-2026-10-03-45: Ohne pausierten Lauf fragt die Wiederaufnahme ohne
     Live-Text weiter — die Merkmal-Karten fuellen sich bis zum Ergebnis
     nicht mehr. Halb gefuellte Karten neben der Wartefigur saehen aus wie
     ein haengender Lauf; das fertige Ergebnis baut sie vollstaendig neu. */
  if (elements.facts) elements.facts.innerHTML = "";
  /* BUG-2026-10-03-46: Auch hier die Statuszeile leeren — sonst steht
     „Verbindung unterbrochen" neben der Wartefigur, die gerade abholt. */
  setStatus("");
  resetQueueWaiting();
  startScanAnim(false);
  /* FIX 1 (v3.0.1): Auch die Wiederaufnahme startet nie mit leerem Text. */
  textSetzen(elements.scanText, t("scan.resume"));
}

/** Womit die Abfrage einer Wiederaufnahme endete. Anders als beim frischen
   Upload (behandleAusgang) endet sie beim Seitenstart im Zweifel still.
   `anlass`: woher sie kam — { nachAbriss, force } — und ob ein angehaltener
   Live-Text weiterlief: Dann tippt er wie sonst zu Ende.
   @param {Ausgang|null} outcome
   @param {Durchgang} lauf
   @param {{ nachAbriss: boolean, force: boolean, setztLiveTextFort: boolean }} anlass */
async function behandleAusgangDerWiederaufnahme(outcome, lauf, anlass) {
  wartefigurBeenden(outcome);
  if (outcome && outcome.error && outcome.transient) {
    wartetWeiterAufVerbindung(outcome, lauf);
    return;
  }
  if (!outcome || outcome.abandoned || outcome.error) {
    beendeOhneErgebnis(outcome, lauf, anlass);
    return;
  }
  /* Erfolg: Ticket behalten, damit auch ein weiterer Reload das Ergebnis
     wieder zeigt (bis zum nächsten Upload oder bis der Job serverseitig
     abläuft). */
  /* Foto ist nach einem Reload weg (Datenschutz, s. showPhotoDeletedNotice) →
     an seine Stelle den positiven Datenschutz-Hinweis setzen.

     ABER NUR DANN. Bei der Wiederaufnahme aus dem Hintergrund lief die Seite
     durchgehend, das Foto steht also noch im Fenster — es hier zu entfernen
     wäre ein unnötiger Verlust: Der Nutzer hat sein Bild gerade eben selbst
     ausgewählt und will es neben dem Ergebnis sehen. Datenschutzrechtlich
     ändert das nichts, denn gespeichert wird nach wie vor nirgends etwas;
     es wird nur nicht weggeworfen, was ohnehin schon angezeigt wird. */
  if (!elements.imagePreview?.querySelector("img")) showPhotoDeletedNotice();
  lauf.timings.totalMs = Date.now() - lauf.beginn;
  /* Die Wiederaufnahme hat keine eigene Aufbereitung. Lief die Seite durch,
     steht die des Fotos noch im Zustand; nach einem Neuladen ist er leer. */
  await renderQueueResult(outcome.result, lauf, state.lastPrepared, anlass.setztLiveTextFort);
}

/** BUG-2026-08-17-03: Ein ABGERISSENER Versuch darf die Job-Nummer nicht
   wegwerfen. Sie ist der einzige Weg zurueck zu einem Ergebnis, das
   serverseitig rund zwei Stunden bereitliegt. Bis v3.3.0 raeumte die
   Wiederaufnahme bei JEDEM Fehler auf — solange sie nur beim Seitenstart
   lief, blieb das folgenlos. Seit sie auch bei „wieder online" mitten im
   Lauf greift, wuerde ein zweiter Abbruch das fertige Profil endgueltig
   unerreichbar machen. Also: erneut pausieren, Nummer behalten.
   @param {Ausgang} outcome
   @param {Durchgang} lauf */
function wartetWeiterAufVerbindung(outcome, { myId, traceId }) {
  if (!liveAnzeige.pausieren()) startScanAnim(false);
  state.wartetAufVerbindung = true;
  verbindungsPruefungStarten();
  setStatus(t(/** @type {string} */ (outcome.error)), traceId, outcome.error);
  meldeSichtbarenFehler("error.connectionLost", "resume-verbindung", { requestId: String(myId), traceId });
}

/** Resume ist eine stille Hintergrund-Wiederherstellung beim Seitenstart.
   Ist der Job weg oder fehlgeschlagen (abgelaufen / abgebrochen / nach 2 h
   serverseitig gelöscht → 404), den User NICHT mit einer Fehlermeldung
   erschrecken: still aufräumen und die normale Startseite zeigen.
   @param {Ausgang|null} outcome
   @param {Durchgang} lauf
   @param {{ nachAbriss: boolean, force: boolean }} anlass */
function beendeOhneErgebnis(outcome, { myId, traceId }, anlass) {
  liveAbbrechenWegenFehler();
  clearStoredJobId();
  const phase = meldePhase(outcome, anlass);
  if (!phase) {
    setStatus("");
    return;
  }
  const schluessel =
    outcome && outcome.abandoned ? "error.queueAbandoned" : (outcome && outcome.error) || "error.queueFailed";
  setStatus(t(schluessel), traceId, schluessel);
  meldeSichtbarenFehler(schluessel, phase, { requestId: String(myId), traceId });
}

/** Bekommt das Kind eine Antwort, und unter welcher Phase wird sie gemeldet?
   null: still bleiben.
   ANDERS mitten im Lauf — nach einem Verbindungsabriss stand eben noch
   „deine Analyse laeuft weiter — sie erscheint automatisch", nach der
   Rueckkehr aus dem Hintergrund lief die Wartefigur. Ist der Auftrag
   inzwischen gescheitert oder verworfen, bekommt das Kind eine Antwort
   statt einer leeren Zeile, und die Fehlererfassung auch. Nur `force` und die
   Zusage kommen von einem Kind, das eben noch gewartet hat.
   @param {Ausgang|null} outcome
   @param {{ nachAbriss: boolean, force: boolean }} anlass */
function meldePhase(outcome, { nachAbriss, force }) {
  if (nachAbriss) return "resume-nach-abriss";
  if (force) return "resume-aus-hintergrund";
  /* Auch der stille Seitenstart meldet sich, wenn die SEITE den Auftrag
     aufgibt (`aufgegeben`, auftrag-abmelden.js): Dann hat das Kind vor der
     Wartefigur gesessen, und sie verschwaende sonst wortlos. */
  return outcome && outcome.aufgegeben ? "resume-aufgegeben" : null;
}
