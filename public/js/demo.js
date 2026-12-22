import { elements } from "./dom.js";
import { state } from "./state.js";
import { analyzeImage } from "./api.js";
import { merkeBeispielbild, BEISPIEL_SCHLUESSEL } from "./geocoding.js";
import { kartenAufbauVerwerfen } from "./render.js";
import { klangAktivieren } from "./klang.js";
import { t } from "./i18n.js";
import { setStatus, startScanAnim, stopScanAnim, textSetzen } from "./ui.js";
import { mitFrist } from "./netz-hilfen.js";
import { logClientError } from "./error-logger.js";

/* Cache-Buster der Demo-Bilder. Steht bewusst als eigene Konstante, damit
   scripts/deploy.sh ihn beim Hosting-Deploy mit derselben Ersetzung hochzählt
   wie in den HTML-Seiten.

   2026-08-13 (OPS-2026-08-13-01): Hier stand der Verweis auf das Suchmuster
   ausgeschrieben — und wurde vom Deploy prompt selbst überschrieben, weil das
   Muster null Ziffern erlaubte. Beides ist behoben; der Satz nennt das Muster
   trotzdem nicht mehr wörtlich. */
const DEMO_BUSTER = "?v=2026122206";

/** 2026-08-13: Die KI-Kennzeichnung ist in die Pixel gebrannt (Pflicht seit
   08/2026 — ein CSS-Etikett verschwindet, sobald jemand das Bild speichert).
   Ein gebranntes Zeichen kann nicht mitübersetzen: Bei englischer Oberfläche
   stand trotzdem „KI ERSTELLT" im Bild. Deshalb zwei Dateisätze, die Pfade
   liegen als Übersetzungsschlüssel (`demo.full.*`) in den Locale-Dateien.
   @param {string} key */
function demoBildPfad(key) {
  const pfad = t(`demo.full.${key}`);
  /* Fällt der Schlüssel aus (Locale unvollständig), lieber die deutsche Fassung
     als gar kein Bild — die Kennzeichnung ist in beiden Sätzen vorhanden. */
  const sicher = pfad === `demo.full.${key}` ? `./img/demo/demo-${key}.jpg` : pfad;
  return `${sicher}${DEMO_BUSTER}`;
}

/* Welche Beispielbilder es gibt, steht an EINER Stelle (js/geocoding.js) —
   dort hängt auch, dass für ein Beispielbild nichts nach außen gefragt wird. */
const DEMO_KEYS = BEISPIEL_SCHLUESSEL;

/* `bereit`: ein Versprechen, das erfuellt ist, sobald die Uebersetzung
   geladen ist. BELEG (Pipeline-Lauf 34149354681, 07.09.2026): Die Knoepfe
   wurden erst NACH `await initI18n()` verdrahtet; ein Klick 0,68 s davor tat
   nichts, und 15 Sekunden lang blieb die Seite leer. Auf einer langsamen
   Maschine ist das die Pruefkette, im Schul-WLAN ein Kind, das auf ein Foto
   tippt. Jetzt wird sofort verdrahtet, und ein frueher Klick wartet auf die
   Uebersetzung statt zu verpuffen. Ohne Argument: sofort, wie vorher. */
export function initDemo(bereit = Promise.resolve()) {
  document.querySelectorAll(".demo-thumb[data-demo]").forEach((btn) => {
    btn.addEventListener("click", () => {
      /* v3.0: Klang-Aktivierung direkt in der Klick-Geste — nach dem ersten
         `await` wäre die Nutzer-Aktivierung für den AudioContext verfallen. */
      klangAktivieren();
      const key = /** @type {HTMLElement} */ (btn).dataset.demo;
      if (!key || !DEMO_KEYS.includes(key)) return;
      /* Pfad ERST nach dem Warten auflösen — er haengt an der Sprache, und die
         steht erst fest, wenn die Uebersetzung da ist. */
      bereit.then(() => loadDemoImage(demoBildPfad(key), key));
    });
  });
}

/** P1-K05: Nur ein wirklich geliefertes Bild zaehlt. Eine Fehlerseite (404, 503)
   oder die Anmeldeseite eines Schul-WLANs kommt ebenfalls als Antwort an —
   sie wurde bis dahin als Foto weitergereicht, und das Kind las „Bild konnte
   nicht geoeffnet werden“ statt „Verbindung pruefen“.
   @param {string} url */
async function holeBild(url) {
  const antwort = await fetch(url);
  if (!antwort.ok) throw new Error(`HTTP ${antwort.status}`);
  const blob = await antwort.blob();
  if (!blob.type.startsWith("image/")) throw new Error("kein_bild");
  return blob;
}

/* P1-K03: Haengt das Laden, gibt es nach dieser Zeit die Verbindungsmeldung. */
const LADE_FRIST_MS = 60000;

/** @param {string} url
 * @param {string} name */
async function loadDemoImage(url, name) {
  /* BUG-2026-10-03-45: Das Bild wird erst geladen, dann analysiert — im
     Schul-WLAN dauert das. Kommt in dieser Zeit eine neuere Auswahl (ein
     zweites Beispielbild, ein hochgeladenes Foto), gilt nur noch die: Dieser
     Ablauf fasst dann weder Vorschau noch Zustand an. Sonst stuende das eine
     Bild in der Vorschau und das Profil des anderen darunter. */
  const meineAuswahl = ++state.auswahlNr;
  const ueberholt = () => state.auswahlNr !== meineAuswahl;

  if (state.currentAbortController) {
    state.currentAbortController.abort();
    state.currentAbortController = null;
  }

  if (state.geocodeAbortController) {
    state.geocodeAbortController.abort();
    state.geocodeAbortController = null;
  }
  state.pendingGeocode = null;
  state.geocodeCache = null; /* BUG-2026-08-20-06: neue Analyse, neue Aufnahme */
  /* PRIV-2026-10-03-38: Ab der Wahl eines Beispielbilds fragt der Browser
     nichts mehr nach außen. Die bewegliche Karte des Fotos davor wird deshalb
     sofort abgebaut, und ein Kartenaufbau, der noch auf die eben abgebrochene
     Ortsauflösung wartet, zeichnet nichts mehr. */
  kartenAufbauVerwerfen();

  const prev = elements.imagePreview.querySelector("img");
  if (prev) URL.revokeObjectURL(prev.src);

  /* P1-K03: Sofort zeigen, dass das Tippen ankam. Laeuft noch eine Analyse oder
     wartet eine auf die Verbindung, bleibt deren Anzeige stehen, bis das
     Beispielbild da ist (scheitert es, laeuft sie weiter). */
  if (!state.isAnalyzing && !state.wartetAufVerbindung) {
    setStatus("");
    startScanAnim(false, true);
    textSetzen(elements.scanText, t("scan.upload"));
  }

  try {
    const blob = await mitFrist(holeBild(url), LADE_FRIST_MS);
    if (ueberholt()) return;
    const file = new File([blob], `demo-${name}.jpg`, { type: "image/jpeg" });
    /* PRIV-2026-10-03-38: Diese Datei ist ein Beispielbild. Für ihre erfundenen
       Ortsdaten fragt der Browser nichts nach außen — Adresse und
       Kartenausschnitt liefert die Seite mit (js/geocoding.js). Das Merkmal
       hängt an genau dieser Datei, nicht an einem Schalter: Ein eigenes Foto
       ist immer eine andere Datei. */
    merkeBeispielbild(file, name);

    const previewUrl = URL.createObjectURL(file);
    const img = document.createElement("img");
    img.src = previewUrl;
    img.alt = t("preview.alt");
    elements.imagePreview.innerHTML = "";
    elements.imagePreview.appendChild(img);

    state.lastFile = file;
    state.auswahlZeit = Date.now();
    /* Die Bytes des Fotos davor gehoeren nicht zu diesem Bild (P1-K01) — und
       bleiben nicht laenger als noetig im Speicher. */
    state.fotoLesen = null;
    state.lastPrepared = null;
    state.lastData = null;
    /* Erst hier gilt eine noch laufende Analyse als abgeloest — unmittelbar
       vor dem Start der neuen. Frueher stand das am Anfang, also vor dem
       Laden: In der Ladezeit hiess es dann „es laeuft nichts", obwohl noch
       nichts abgeloest war. */
    state.isAnalyzing = false;
    analyzeImage();
  } catch (err) {
    if (ueberholt()) return;
    /* UX-2026-08-13-FE-06: Vorher völlig lautlos — der Bildschirm blieb einfach
       stehen, wenn der Abruf scheiterte (Schul-WLAN, Offline-Moment). Die
       Demo-Fotos sind ausgerechnet der Rückfallweg für Workshops. Jetzt Meldung,
       Animation stoppen, Fehler protokollieren. */
    /* Laeuft oder wartet noch eine Analyse, gehoeren Wartefigur und Zusage ihr. */
    if (!state.isAnalyzing && !state.wartetAufVerbindung) stopScanAnim(true);
    if (!state.wartetAufVerbindung) setStatus(t("error.networkError"), undefined, "error.networkError");
    /* BUG-2026-08-20-02 (Nachlauf): `demo` steht nicht auf der Feldliste des
       Loggers und waere stillschweigend verlorengegangen — welches Beispielbild
       es traf, gehoert aber genau zur Diagnose. Darum in `errorDetail`. */
    logClientError(/** @type {Error} */ (err), { phase: "demo-image-load", errorDetail: `demo=${name}`.slice(0, 60) });
  }
}
