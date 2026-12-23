import { initI18n, applyTranslations, SPRACHDATEI_SPAET } from "./js/i18n.js";
import { elements } from "./js/dom.js";
import { state } from "./js/state.js";
import {
  analyzeImage,
  acquireWakeLock,
  resumeQueueJob,
  initHintergrundWiederaufnahme,
  clearStoredJobId,
} from "./js/api.js";
import { meldeOffenenAuftragAb } from "./js/auftrag-abmelden.js";
import { renderCurrentMode } from "./js/render.js";
import { insertPrintNotes, removePrintNotes, showLimitBanner, showMaintenanceModal } from "./js/ui.js";
import { showPhotoDeletedNotice } from "./js/foto-vorschau.js";
import { initDemo } from "./js/demo.js";
import { initStickyToggle, renderKeepingScrollAnchor } from "./js/sticky-toggle.js";
import { klangAktivieren } from "./js/klang.js";
import { enthuellungAbkuerzen, modusWechsel } from "./js/live-anzeige.js";
import * as realitaetsCheck from "./js/realitaets-check.js";
import { merkeModus, gemerkterModus } from "./js/modus-speicher.js";
import { initAbsturzWache, merkePhase } from "./js/absturz-wache.js";
import { initFehlerNachsendung, logClientError } from "./js/error-logger.js";
import { initSprachumschalter } from "./js/sprachumschalter.js";
import { initBeastLockruf } from "./js/beast-lockruf.js";
import { pruefeSeiteNachDruck } from "./js/druck-wache.js";
import { apiUrl } from "./js/api-basis.js";
import { starteFotoHelfer } from "./js/foto-helfer.js";
import { lesenUndVorschau, fotoAusAblage } from "./js/foto-auswahl.js";
import { merkeAuswahlGeoeffnet, auswahlOffenMs, meldeLeereAuswahl } from "./js/foto-fehler.js";

/* ── Absturz-Wache: als ALLERERSTES, vor jedem await ──
   Startet die Seite mehrfach binnen einer Minute, meldet sie das einmalig und
   verwirft den gemerkten Auftrag — sonst wiederholt sich ein Absturz, der an
   genau diesem Auftrag haengt, bei jedem Start endlos. Details und die Liste
   der bereits ausgeschlossenen Ursachen: js/absturz-wache.js */
initAbsturzWache({ verwirfAuftrag: clearStoredJobId });
merkePhase("start");

/* ── i18n initialisieren (vor allem anderen) ──
   Die Demo-Knoepfe werden VOR dem Warten verdrahtet und bekommen das
   Versprechen mit: Ein Klick, der frueher kommt als die Uebersetzung, wartet
   auf sie statt zu verpuffen (07.09.2026, Hergang in js/demo.js). */
const uebersetzungBereit = initI18n();
initDemo(uebersetzungBereit);
/* Ausweichweg fuer unlesbare Fotos bereitstellen — so frueh wie moeglich,
   damit er vor dem ersten Tippen auf "Foto waehlen" bereitsteht (js/foto-helfer.js). */
starteFotoHelfer();

/* Datei-Auswahl und Ablegen SOFORT verdrahten — dasselbe Muster wie bei den
   Demo-Fotos (09.09.2026, Pipeline-Lauf 34379594749): Beide Handler standen
   hinter dem Warten auf die Uebersetzung. Auf der Pipeline setzte der Test
   die Datei davor, im Schul-WLAN waehlt ein Kind ein Foto, waehrend die
   Sprachdatei noch laedt — die Wahl verpuffte, das Statusfeld blieb leer.
   Jetzt wartet eine fruehe Wahl auf die Uebersetzung und laeuft dann durch;
   ist sie laengst da (Normalfall), kostet das Warten nichts. Der Zeitstempel
   der Auswahl (Lesefehler-Diagnose) entsteht erst in handleNewFile, also nach
   dem Warten — nur im Sonderfall der noch ladenden Sprachdatei um diese
   Wartezeit versetzt. */
/* Das Tippen auf die Fotoauswahl oeffnet sie (auch ueber das Etikett und per
   Tastatur kommt hier ein Klick an) — ab hier misst die Dauer, falls die
   Auswahl leer zurueckkommt (js/foto-fehler.js).
   P1-K02: Dabei wird die vorige Wahl geleert, sonst meldet der Browser
   dieselbe Datei nicht als neue Wahl, und der zweite Versuch nach einer
   Fehlermeldung bleibt wirkungslos. Hier und nicht gleich nach der Auswahl:
   Dann ist die Datei laengst gelesen, der Zugriff auf sie wird nicht beruehrt.
   Das Leeren loest selbst kein `change` aus, also auch keine Meldung. */
elements.fileInput.addEventListener("click", () => (elements.fileInput.value = ""));
elements.fileInput.addEventListener("click", () => merkeAuswahlGeoeffnet());
elements.fileInput.addEventListener("change", () => {
  const file = /** @type {FileList} */ (elements.fileInput.files)[0];
  if (!file) {
    /* Leere Auswahl: Meldung samt Phase und Dauer (js/foto-fehler.js). */
    meldeLeereAuswahl(Boolean(state.lastFile));
    return;
  }
  /* Ein Foto kam an: Der gemerkte Start ist damit verbraucht. */
  auswahlOffenMs();
  uebersetzungBereit.then(() => handleNewFile(file));
});
/** @type {HTMLElement} */ (document.querySelector(".file-drop")).addEventListener("drop", (e) => {
  const file = fotoAusAblage(/** @type {DragEvent} */ (e).dataTransfer, uebersetzungBereit);
  if (file) uebersetzungBereit.then(() => handleNewFile(file));
});

await uebersetzungBereit;
merkePhase("i18n");
applyTranslations();
merkePhase("demo");

/* ── Queue-Modus: offenes Ergebnis nach einem Reload weiter abholen ──
   No-Op, wenn keine jobId aus einem früheren Seitenbesuch vorliegt. */
merkePhase("resume");
resumeQueueJob();

/* Holt das Ergebnis auch dann nach, wenn das Handy zwischendurch gesperrt war
   und die Abfrage-Schleife dabei steckengeblieben ist. */
initHintergrundWiederaufnahme();

/* v3.3.1: Fehlermeldungen, die wegen einer abgerissenen Verbindung nicht
   rausgingen, werden nachgeschickt, sobald die Verbindung zurueck ist (und ein
   letztes Mal beim Verlassen der Seite). Ohne das bleibt ausgerechnet der
   haeufigste Fehler unsichtbar — die Meldung darueber braucht ja dieselbe
   Verbindung. Die Warteschlange liegt nur im Arbeitsspeicher; im Browser wird
   dafuer nichts abgelegt. */
initFehlerNachsendung();

/* ── Wartungsmodus und Stundenlimit beim Seitenstart ──
   In state.statsReady abgelegt: analyzeImage wartet kurz darauf, weil in
   dieser Antwort Wartungsmodus und Stundenlimit stehen (js/api.js). Mit
   hartem Timeout — antwortet /api/stats nicht, löst das Versprechen nach
   spätestens 20 Sekunden trotzdem auf, und die Seite bleibt bedienbar. */
const statsAbort = new AbortController();
const statsTimer = setTimeout(() => statsAbort.abort(), 20000);
/* OPS-2026-09-10-11: Ueber apiUrl — im Betrieb direkt an den EU-Dienst, nicht
   relativ ueber das Auslieferungsnetz. Dieser Aufruf war der letzte relative:
   Der Waechter in api-basis.test.js las nur public/js/, nicht diese Datei. */
state.statsReady = fetch(apiUrl("/api/stats"), { signal: statsAbort.signal })
  .then((r) => (r.ok ? r.json() : null))
  .then((data) => {
    /* Antwort für den Realitäts-Check aufheben (anonymer Gesamtzähler für
       den Vergleichsbalken — erscheint erst ab 100 Eingaben). */
    state.statsDaten = data || null;
    if (data?.maintenance?.enabled) {
      showMaintenanceModal(data.maintenance.message);
      return;
    }
    if (data?.current?.limitActive) {
      showLimitBanner(data.current.retryAfterSeconds || 600);
    }
  })
  .catch(() => {})
  .finally(() => clearTimeout(statsTimer));

/* Sprachumschalter anmelden. Er entsteht sofort und hängt an keiner Antwort
   von /api/stats: Bis zum 10.09.2026 entschied dort ein Merkmal über ihn, und
   fiel die Schnittstelle oder die Datenbank kurz aus, fehlte er still.
   Begründung am Kopf von js/sprachumschalter.js. */
initSprachumschalter({
  analysiere: handleNewFile,
  /* Nach einem Neuladen liegt zwar ein Ergebnis vor, die Bilddatei aber nicht
     mehr. Wer dann die Sprache wechselt, soll nicht ein Profil in der alten
     Sprache behalten — er landet auf einer sauberen Startseite. Den gemerkten
     Auftrag vorher verwerfen, sonst holt ihn der nächste Seitenaufruf zurück. */
  zuruecksetze: () => {
    meldeOffenenAuftragAb();
    clearStoredJobId();
    window.location.reload();
  },
});

/* Kommen die Texte erst nach dem Seitenstart (js/i18n.js), stehen in einem schon
   gezeigten Profil technische Schluessel: dann neu zeichnen. */
document.addEventListener(SPRACHDATEI_SPAET, () => {
  if (elements.imagePreview.querySelector(".photo-deleted-note")) showPhotoDeletedNotice();
  if (state.lastData) profilNeuZeichnen(state.lastData);
  realitaetsCheck.ergebnisBeschriften();
});

/* Maintenance-Modal: Seite neu laden */
elements.maintenanceReload.addEventListener("click", () => location.reload());

/* Leaflet Marker-Icons: Auto-Detection deaktivieren und Pfade für self-hosted Build setzen */
if (typeof L !== "undefined" && L.Icon && L.Icon.Default) {
  delete (/** @type {{ _getIconUrl?: unknown }} */ (/** @type {unknown} */ (L.Icon.Default.prototype))._getIconUrl);
  L.Icon.Default.mergeOptions({
    iconRetinaUrl: "/lib/leaflet/images/marker-icon-2x.png",
    iconUrl: "/lib/leaflet/images/marker-icon.png",
    shadowUrl: "/lib/leaflet/images/marker-shadow.png",
  });
}

/* ── Foto-Vorschau + Auto-Start ── */

/** @param {File} file */
function handleNewFile(file) {
  /* v1.10.8: Wake-Lock SOFORT anfordern — synchron im User-Gesture-Kontext
     (handleNewFile wird direkt aus dem change/drop-Event aufgerufen). iOS
     Safari erlaubt navigator.wakeLock.request nur, solange die transiente
     User-Aktivierung noch lebt — also vor jedem `await`. Frueher lief die
     Anfrage erst tief in der asynchronen analyzeImage-Pipeline und wurde von
     iOS mit NotAllowedError abgelehnt. */
  acquireWakeLock();

  /* v3.0: Den AudioContext fürs Live-Erlebnis JETZT erzeugen — die Dateiwahl
     ist die Nutzer-Geste, ohne die Browser keinen Ton erlauben. Reiner
     Best-Effort: ohne Web Audio läuft alles stumm weiter. */
  klangAktivieren();

  /* Diese Auswahl ist ab jetzt die juengste: Ein Beispielbild, das noch
     laedt, darf danach weder Vorschau noch Analyse uebernehmen (state.js). */
  state.auswahlNr += 1;

  /* Laufende Analyse abbrechen */
  if (state.currentAbortController) {
    state.currentAbortController.abort();
    state.currentAbortController = null;
  }
  state.isAnalyzing = false;

  /* Laufendes Geocoding abbrechen (BUG-005) */
  if (state.geocodeAbortController) {
    state.geocodeAbortController.abort();
    state.geocodeAbortController = null;
  }
  state.pendingGeocode = null;
  state.geocodeCache = null; /* BUG-2026-08-20-06: neue Analyse, neue Aufnahme */

  const prev = elements.imagePreview.querySelector("img");
  if (prev) URL.revokeObjectURL(prev.src);
  elements.imagePreview.innerHTML = "";

  state.lastFile = file;
  state.lastPrepared = null;
  state.lastData = null;

  /* ZUERST LESEN (09.11.2026): vor jedem anderen Zugriff auf die Datei —
     Begruendung bei lesenUndVorschau (js/foto-auswahl.js). */
  lesenUndVorschau(file);
  analyzeImage();
}

/* ── Drag & Drop (auch für macOS Fotos-App) ── */

const dropTarget = /** @type {HTMLElement} */ (document.querySelector(".file-drop"));

["dragenter", "dragover"].forEach((evt) => {
  dropTarget.addEventListener(evt, (e) => {
    e.preventDefault();
    e.stopPropagation();
    dropTarget.classList.add("drag-over");
  });
});

["dragleave", "drop"].forEach((evt) => {
  dropTarget.addEventListener(evt, (e) => {
    e.preventDefault();
    e.stopPropagation();
    dropTarget.classList.remove("drag-over");
  });
});

/* Globaler dragover-Schutz: verhindert Navigation bei Drop außerhalb der Zone */
document.addEventListener("dragover", (e) => e.preventDefault());
document.addEventListener("drop", (e) => e.preventDefault());

/* ── Toggle-Wechsel: Sofort umschalten ohne neuen API-Call ── */

/* Modus-Theme-Kopplung (malziland Design System): Seriöse Analyse = heller
   Papier-Look, Beast Mode = dunkles Theme. Das Theme hängt am Modus — es
   gibt bewusst keinen separaten Hell/Dunkel-Schalter.

   Zur Speicherung: Beast startet weiterhin immer ausgeschaltet — aber ein
   Reload ist kein Start. Die Wahl liegt deshalb im sessionStorage: Sie
   überlebt Neuladen und Tab-Wechsel, endet aber mit dem Tab. Im Workshop
   startet damit jede neue Person und jedes weitergereichte Gerät wieder
   seriös und erlebt den Kontrast selbst (siehe js/modus-speicher.js). */
/** Das Tab-Zeichen dem Modus folgen lassen.
 *
 * WARUM ALLE VERWEISE UND NICHT NUR DER SVG-VERWEIS (Befund 2026-08-19):
 * Die Seite nennt DREI Zeichen — favicon.ico (Rueckfall fuer alte Browser),
 * favicon.svg (skalierbar) und favicon-192x192.png (fuer Suchmaschinen). Der
 * Browser sucht sich EINES davon aus, und viele bevorzugen das .ico oder das
 * grosse PNG. Wer nur den SVG-Verweis tauscht, tauscht dann etwas, das gar
 * nicht angezeigt wird — beim Nutzer blieb der Tab unveraendert, in Safari wie
 * in Brave.
 *
 * Im Beast-Modus bleibt deshalb GENAU EIN Verweis uebrig, damit es nichts
 * auszuwaehlen gibt. Beim Zurueckschalten wird der urspruengliche Satz
 * wiederhergestellt — er wird beim ersten Aufruf gemerkt, nicht nachgebaut.
 *
 * WAS SICH NICHT PRUEFEN LAESST: Ob der Browser das Zeichen daraufhin neu
 * zeichnet. Die Tab-Leiste ist Browser-Oberflaeche; Playwright fotografiert sie
 * nicht, und headless-Browser fordern Favicons gar nicht erst an. Automatisch
 * belegbar ist allein, WELCHE Verweise im Dokument stehen.
 *
 * SAFARI KANN DAS NICHT, und das ist keine Nachlaessigkeit, sondern eine Grenze
 * des Browsers: Safari merkt sich das Zeichen pro Adresse und sieht die
 * Verweise nach dem Laden kein zweites Mal an. Weder das Austauschen des
 * Verweises noch eine Kennung am Ende der Adresse bewegt ihn dazu — beides ist
 * hier gebaut, beides wirkt nur in Chromium und Firefox. Am 2026-08-19 vom
 * Nutzer in Safari, Chrome und Brave gegengeprueft: Chrome und Brave tauschen,
 * Safari nicht. NICHT erneut als Fehler aufnehmen.
 * @type {string[]|null} */
let zeichenUrsprung = null;

/** @param {boolean} boost */
function tabZeichenSetzen(boost) {
  const kopf = document.head;
  if (!kopf) return;

  if (zeichenUrsprung === null) {
    zeichenUrsprung = Array.from(kopf.querySelectorAll('link[rel="icon"]')).map((el) => el.outerHTML);
  }
  /* Ohne gemerkten Satz gibt es nichts zu tauschen — dann lieber nichts tun,
     als einen erfundenen Satz zu schreiben. */
  if (!zeichenUrsprung.length) return;

  const vorhanden = /** @type {HTMLLinkElement[]} */ (Array.from(kopf.querySelectorAll('link[rel="icon"]')));
  const kennung = vorhanden.length ? new URL(vorhanden[0].href, location.href).search : "";
  const istBeast = vorhanden.length === 1 && vorhanden[0].getAttribute("href")?.includes("favicon-beast");
  if (boost === istBeast) return;

  vorhanden.forEach((el) => el.remove());

  if (boost) {
    const neu = document.createElement("link");
    neu.rel = "icon";
    neu.type = "image/svg+xml";
    neu.href = "/favicon-beast.svg" + kennung;
    kopf.appendChild(neu);
  } else {
    for (const html of zeichenUrsprung) {
      kopf.insertAdjacentHTML("beforeend", html);
    }
  }
}

function applyModeTheme() {
  const boost = elements.biasSwitch.checked;
  document.documentElement.setAttribute("data-mode", boost ? "boost" : "normal");
  document.documentElement.setAttribute("data-theme", boost ? "dark" : "light");
  /* Browser-Farbleiste (mobile Adressleiste) folgt dem Modus */
  const themeMeta = document.querySelector('meta[name="theme-color"]');
  if (themeMeta) themeMeta.setAttribute("content", boost ? "#171d1f" : "#f9f7f4");

  /* Und das Tab-Zeichen. Die Vorlage (Claude Design, "malziME Wortmarke")
     trennt hier zwei Dinge, die leicht verwechselt werden:

       favicon.svg        folgt dem SYSTEMTHEMA, ganz ohne unser Zutun — beide
                          Farbfassungen liegen in der Datei, eine Medienabfrage
                          schaltet. Das gilt auf allen Seiten.
       favicon-beast.svg  folgt dem MODUS DIESER SEITE. Davon weiss der Browser
                          nichts; die Adresse muss getauscht werden.

     Die Vorlage nennt das einen starken Effekt und empfiehlt, ihn bewusst zu
     entscheiden statt mitzunehmen. Der Nutzer hat ihn am 2026-08-19 ausdruecklich
     gewuenscht: Der Beast-Modus soll sichtbar sein, und der Tab ist das
     staerkste Signal, das eine Website dafuer hat.

     Es entsteht dabei KEIN neuer Tab und kein Neuladen — getauscht wird nur
     das `href` des vorhandenen Elements. */
  tabZeichenSetzen(boost);
}
/* Gemerkte Wahl wiederherstellen, BEVOR das Theme angewendet wird — sonst
   blitzt kurz der falsche Look auf. `null` heisst „nie gewählt": dann bleibt
   der Zustand, den der Browser selbst wiederhergestellt hat, unangetastet. */
const gemerkt = gemerkterModus();
if (gemerkt !== null) elements.biasSwitch.checked = gemerkt;

/* Beim Start anwenden — Browser können den Checkbox-Zustand nach einem
   Reload wiederherstellen, dann muss das Theme mitziehen. */
applyModeTheme();

/* Sticky-Umschalter aktivieren (Logik in js/sticky-toggle.js) */
initStickyToggle();

/* Beast-Lockruf anmelden — NACH dem Wiederherstellen der gemerkten Wahl,
   sonst liest er einen Schalterzustand, den die Seite gleich noch aendert
   (js/beast-lockruf.js). */
initBeastLockruf();

/* Realitäts-Check verdrahten (v3.1, js/realitaets-check.js) */
realitaetsCheck.initRealitaetsCheck();

elements.biasSwitch.addEventListener("change", () => {
  merkeModus(elements.biasSwitch.checked);
  applyModeTheme();
  /* v3.0 Phase 3: Läuft gerade das Live-Tippen, folgt es sofort dem neuen
     Modus (eigene Puffer je Modus, live-anzeige.js). Nach Beginn der
     Enthüllung — und damit für die „keine erneute Enthüllung"-Logik hier
     drunter — ist der Aufruf ein No-Op. */
  modusWechsel();
  if (state.lastData) profilNeuZeichnen(state.lastData);
});

/** @param {Anzeigeergebnis} data */
function profilNeuZeichnen(data) {
  /* v3.0: Läuft gerade noch die gestaffelte Enthüllung, wird sie sofort
     abgekürzt — hier wird komplett neu gezeichnet, und dabei darf nichts
     halb verdeckt zurückbleiben. KEINE erneute Enthüllung. */
  enthuellungAbkuerzen();
  renderKeepingScrollAnchor(() => renderCurrentMode(data));
  /* v3.1: Vor dem Absenden folgen die Realitäts-Check-Zitate dem
     aktiven Modus (Antworten bleiben stehen); nach dem Absenden ist die
     Karte eingefroren und der Aufruf ein No-Op. */
  realitaetsCheck.modusGewechselt(data);
}

/* Text-Labels klickbar — schalten direkt um (aber nicht wenn Info-Icon geklickt) */
document.querySelectorAll(".bias-opt").forEach((opt) => {
  opt.classList.add("bias-opt--clickable");
  opt.addEventListener("click", (e) => {
    if (/** @type {Element} */ (e.target).closest(".info-icon")) return;
    const wantBoost = /** @type {HTMLElement} */ (opt).dataset.mode === "boost";
    if (elements.biasSwitch.checked !== wantBoost) {
      elements.biasSwitch.checked = wantBoost;
      elements.biasSwitch.dispatchEvent(new Event("change"));
    }
  });
});

/** Setzt die Box eines Info-Icons direkt an den Punkt: darueber, bei zu wenig
 * Platz darunter, seitlich immer ganz im Fenster. Der Pfeil zeigt auf den Punkt.
 * @param {Element} icon */
function tooltipAnlegen(icon) {
  const tip = /** @type {HTMLElement|null} */ (icon.querySelector(".tooltip"));
  /* Hoehe 0: gerade nicht sichtbar, dann gibt es nichts auszurichten. */
  if (!tip || !tip.offsetHeight) return;
  const ABSTAND = 8;
  const RAND = 16;
  const punkt = icon.getBoundingClientRect();
  const mitte = punkt.left + punkt.width / 2;
  const halb = tip.offsetWidth / 2;
  const x = Math.max(RAND + halb, Math.min(mitte, document.documentElement.clientWidth - RAND - halb));
  const oben = punkt.top - tip.offsetHeight - ABSTAND;
  const below = oben < ABSTAND;
  tip.style.left = x + "px";
  tip.style.top = (below ? punkt.bottom + ABSTAND : oben) + "px";
  tip.style.setProperty("--pfeil", mitte - x + halb + "px");
  tip.classList.toggle("below", below);
}

/** Info-Icon Tooltip: Nur einer gleichzeitig, Position am Viewport ausrichten
 * @param {Element} icon
 * @param {Event} e */
function toggleTooltip(icon, e) {
  e.stopPropagation();
  const wasOpen = icon.classList.contains("tooltip-open");
  /* Alle schließen */
  document.querySelectorAll(".info-icon.tooltip-open").forEach((el) => el.classList.remove("tooltip-open"));
  if (!wasOpen) {
    icon.classList.add("tooltip-open");
    tooltipAnlegen(icon);
  }
  /* Desktop: Hover auf dem anderen Icon unterdrücken solange einer offen ist */
  document.querySelectorAll(".info-icon").forEach((el) => {
    el.classList.toggle("tooltip-suppress", el !== icon && !wasOpen);
  });
}
/* Die Box steht fest im Fenster, der Punkt wandert beim Scrollen mit. */
for (const art of ["scroll", "resize"]) {
  window.addEventListener(art, () => document.querySelectorAll(".info-icon").forEach(tooltipAnlegen), {
    passive: true,
  });
}
document.querySelectorAll(".info-icon").forEach((icon) => {
  icon.addEventListener("click", (e) => toggleTooltip(icon, e));
  icon.addEventListener("mouseenter", () => tooltipAnlegen(icon));
  icon.addEventListener("keydown", (e) => {
    if (/** @type {KeyboardEvent} */ (e).key === "Enter" || /** @type {KeyboardEvent} */ (e).key === " ") {
      e.preventDefault();
      toggleTooltip(icon, e);
    }
  });
});
document.addEventListener("click", () => {
  document.querySelectorAll(".info-icon.tooltip-open").forEach((el) => el.classList.remove("tooltip-open"));
  document.querySelectorAll(".info-icon.tooltip-suppress").forEach((el) => el.classList.remove("tooltip-suppress"));
});

/* ── PDF-Export ── */

elements.exportPdf.addEventListener("click", () => {
  insertPrintNotes();
  window.print();
  setTimeout(removePrintNotes, 1000);
});

window.addEventListener("afterprint", () => {
  removePrintNotes();

  /* Bleibt der Ergebnisbereich nach dem Druckdialog unsichtbar (Nutzer-Fund
     2026-08-18), meldet die Druck-Wache das mit allen Messwerten. Die Logik
     liegt in js/druck-wache.js, weil sie dort pruefbar ist — die erste Fassung
     stand hier und verlor jede Angabe unbemerkt (BUG-2026-08-20-02).
     Zwei Bildschirmrahmen Abstand, damit der Browser fertig gezeichnet hat. */
  requestAnimationFrame(() => requestAnimationFrame(() => pruefeSeiteNachDruck(logClientError)));
});
