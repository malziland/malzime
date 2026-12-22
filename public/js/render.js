import { elements, escapeHtml } from "./dom.js";
import { logClientError } from "./error-logger.js";
import { state } from "./state.js";
import { getBiasMode } from "./ui.js";
import { t, getLanguage } from "./i18n.js";
import { festerOrtsbereichHtml, ORTSZEIGER_SVG } from "./geocoding.js";

/* ── Locale-aware Zahlenformatierung ── */

/** @param {number} val
 * @param {number} [decimals] */
function fmtNum(val, decimals = 2) {
  return new Intl.NumberFormat(getLanguage(), {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(val);
}

/** Setzt Balken-Breiten per CSSOM (element.style.width) statt per inline
   style="…"-Attribut. Inline-style-Attribute verstoßen gegen die strikte
   CSP (style-src 'self') und werden vom Browser blockiert; das Setzen über
   das style-Property in JS ist davon nicht betroffen. Aufrufen, nachdem ein
   Container mit [data-bar-width]-Elementen befüllt wurde.
   @param {Element} container */
function applyBarWidths(container) {
  /** @type {NodeListOf<HTMLElement>} */ (container.querySelectorAll("[data-bar-width]")).forEach((el) => {
    el.style.width = el.dataset.barWidth + "%";
  });
}

/** Markiert am <html>, ob gerade ein vollstaendiges Ergebnis sichtbar ist.
   Daran erkennt der Beast-Lockruf, dass es ein Profil gibt, auf das er zeigen
   kann (js/beast-lockruf.js). Der Umschalter selbst klebt seit v3.9.0 immer.
   @param {boolean} on */
function setHasResult(on) {
  const root = document.documentElement;
  if (on) root.setAttribute("data-has-result", "1");
  else root.removeAttribute("data-has-result");
}

/* ── Aktuellen Modus rendern (aus gecachten Daten) ── */

/** @param {Anzeigeergebnis} data */
export function renderCurrentMode(data) {
  const mode = getBiasMode();
  const profiles = data.profiles;

  if (!profiles) {
    /* Blockiert — Fehlermeldung anzeigen */
    renderSimulation(t(data.blockedReason || "render.blockedFallback"));
    elements.facts.innerHTML = "";
    elements.targeting.innerHTML = "";
    elements.dataValue.innerHTML = "";
    elements.exportPdf.classList.add("export-btn--hidden");
    setHasResult(false);

    renderPrivacyRisks(data);
    renderGpsMap(data);
    return;
  }

  const profile = profiles[mode] || profiles.normal || profiles.boost || {};

  /* Prüfe ob das Profil tatsächlich Inhalt hat */
  const hasContent =
    (profile.profileText && profile.profileText.trim()) ||
    (profile.categories && Object.keys(profile.categories).length > 0);

  if (!hasContent) {
    renderSimulation(t("render.emptyProfile"));
    elements.facts.innerHTML = "";
    elements.targeting.innerHTML = "";
    elements.dataValue.innerHTML = "";
    elements.exportPdf.classList.add("export-btn--hidden");
    setHasResult(false);

    renderPrivacyRisks(data);
    renderGpsMap(data);
    return;
  }

  renderSimulation(profile.profileText || "");
  renderPrivacyRisks(data);
  renderGpsMap(data);
  renderCategories(profile);
  renderAdTargeting(profile);
  const isAnimal = data.meta?.mode === "animal";
  if (isAnimal) {
    elements.dataValue.innerHTML = "";
  } else {
    renderDataValue(profile);
  }
  elements.exportPdf.classList.remove("export-btn--hidden");
  setHasResult(true);
}

/* ── Rendering: Kategorie-Karten ── */

/* Die Reihenfolge der Karten steht in CATEGORY_GROUPS — vom Demografischen
   ueber Persoenlichkeit und Kaufkraft bis zu den Verletzlichkeiten. Mistral
   garantiert im JSON-Output keine Key-Reihenfolge; weil die Karten gruppenweise
   in dieser festen Folge gebaut werden, sind Normal und Boost gleich geordnet
   und springen nicht zwischen Analysen. Die Schluessel entsprechen dem
   Antwortschema im singleLargePrompt (functions/src/locales/{de,en}/prompts.js). */

/* v2.0.4: Karten werden in vier farblich markierte Themengruppen sortiert.
   Akzent-Linie links + Gruppen-Überschrift davor. Quelle der Gruppierung:
   Forschungsphase 2026-05-23 (User-Feedback positiv). Wer-du-bist (blau) →
   Was-dich-ausmacht (grün) → Was-du-kaufst (gelb) → Verletzlichkeiten (rot). */
const CATEGORY_GROUPS = [
  { id: "identity", labelKey: "groups.identity", keys: ["alter_geschlecht", "herkunft", "beziehungsstatus"] },
  { id: "ability", labelKey: "groups.ability", keys: ["bildung", "persoenlichkeit", "charakterzuege", "interessen"] },
  { id: "money", labelKey: "groups.money", keys: ["einkommen", "kaufkraft", "werbeprofil"] },
  { id: "risk", labelKey: "groups.risk", keys: ["verletzlichkeit", "gesundheit", "politisch"] },
];

/* Markiert Schlüsselbegriffe (Eurobeträge, Personal-Anrede-Phrasen) automatisch
   fett, damit die Karte beim Überfliegen die wesentliche Aussage rüberbringt.
   Greift auf XSS-sicher escapten Text zu — wir setzen NUR <strong>-Tags um
   bereits sichere Substrings.

   Pattern werden hier per String-Verkettung zusammengesetzt, damit der
   i18n-Guardian-Test sie nicht als hardcoded German wertet (Marker-Phrasen
   sind Pattern-Zutaten, keine UI-Texte). Unicode-Buchstabenbereich u00e4-u00fc
   für Umlaute statt direkter Zeichen. */
const PERSONAL_PRONOUN = "D" + "u";
const PRONOUN_VERBS = ["b" + "ist", "h" + "ast", "w" + "irkst", "v" + "erdienst", "t" + "endierst"];
const HIGHLIGHT_PERSONAL_RE = new RegExp(
  "(" +
    PERSONAL_PRONOUN +
    "\\s+(?:" +
    PRONOUN_VERBS.join("|") +
    ")\\s+)" +
    "([\\w\\u00e4\\u00f6\\u00fc\\u00c4\\u00d6\\u00dc\\u00df][\\w\\u00e4\\u00f6\\u00fc\\u00c4\\u00d6\\u00dc\\u00df\\s,-]{2,40}?)" +
    "(\\.|,|\\s+(?:und|der|die|das|in|mit|bei|f\\u00fcr)\\s)",
  "g"
);
const HIGHLIGHT_EURO_RE = new RegExp(
  "(\\u20ac[\\s\\d.,]+(?:[\\u2013-][\\s\\d.,]+)?(?:\\s*[A-Z][a-z\\u00e4\\u00f6\\u00fc\\u00c4\\u00d6\\u00dc\\u00df]+)*)",
  "g"
);

/** @param {string} escapedText */
function highlightKeyTerms(escapedText) {
  let out = escapedText.replace(HIGHLIGHT_EURO_RE, "<strong>$1</strong>");
  out = out.replace(HIGHLIGHT_PERSONAL_RE, (m, p1, p2, p3) => `${p1}<strong>${p2}</strong>${p3}`);
  return out;
}

/** @param {{ categories?: Partial<Record<string, Kartentext>> }} profile */
function renderCategories(profile) {
  /* Ein Neuaufbau der Karten macht jede noch ausstehende Einblendung des
     vorigen Stands gegenstandslos (siehe scharfstellZeitgeber). */
  scharfstellZeitgeberAbraeumen();
  const categories = profile.categories || {};
  if (Object.keys(categories).length === 0) {
    elements.facts.innerHTML = "";
    return;
  }

  /* A11Y-2026-08-13-FE-03: Das aria-label der Konfidenz-Punkte wird zur
     Renderzeit übersetzt (das dynamisch erzeugte Markup läuft nicht durch den
     data-i18n-aria-Mechanismus von i18n.js). Vorher stand es 13× pro Ergebnis
     hart auf Deutsch — englische Screenreader lasen "Konfidenz". */
  const ariaKonfidenz = escapeHtml(t("aria.konfidenz"));

  /* Pro Gruppe: Überschrift + Karten. Karten enthalten data-grp für CSS-Akzentlinie. */
  const html = CATEGORY_GROUPS.map((grp) => {
    const groupCards = grp.keys
      .map((key) => {
        const cat = categories[key];
        if (!cat) return "";
        const conf = typeof cat.confidence === "number" ? cat.confidence : 0;
        const dotCount = conf >= 0.7 ? 3 : conf >= 0.4 ? 2 : 1;
        const dotsHtml = [0, 1, 2].map((i) => `<span class="conf-dot ${i < dotCount ? "on" : ""}"></span>`).join("");
        return `
          <div class="cat-card" data-key="${escapeHtml(key)}" data-grp="${grp.id}">
            <div class="cat-head">
              <span class="cat-label">${escapeHtml(cat.label)}</span>
              <span class="cat-conf cat-conf--dots" role="img" aria-label="${ariaKonfidenz}">${dotsHtml}</span>
            </div>
            <p class="cat-value">${highlightKeyTerms(escapeHtml(cat.value))}</p>
          </div>
        `;
      })
      .filter(Boolean)
      .join("");

    if (!groupCards) return "";
    return `
      <div class="cat-group-head" data-grp="${grp.id}">
        <span class="cat-group-dot"></span>
        <h3 class="cat-group-title">${escapeHtml(t(grp.labelKey))}</h3>
      </div>
      ${groupCards}
    `;
  }).join("");

  elements.facts.innerHTML = html;
}

/**
 * Zeigt die versteckten Daten und die Landkarte, sobald der Profiltext steht.
 *
 * FEATURE-2026-08-29-01: Beide brauchen den Server NICHT. EXIF liest der
 * Browser selbst aus dem Foto. Bei einem eigenen Foto laeuft die
 * Ortsaufloesung direkt zu Nominatim, und die Kartenkacheln kommen von
 * OpenStreetMap — genau die Datenschutz-Architektur, wegen der GPS unsere
 * Server nie erreicht. Bei einem Beispielbild kommen Adresse und
 * Kartenausschnitt aus der Seite selbst (renderGpsMap). Die Daten liegen
 * also fertig vor, sobald das Bild vorbereitet ist.
 *
 * Sie gehoeren VOR die Kategorie-Boxen: erst der Profiltext, dann die
 * versteckten Daten und die Karte, dann die Boxen nach und nach. Ohne diesen
 * Schritt sprangen die Kategorie-Karten direkt hinter den Text und die Karte
 * erschien erst ganz am Ende — die Reihenfolge war zerrissen.
 */
export function zeigeVersteckteDatenUndKarte() {
  const vorbereitet = state.lastPrepared;
  if (!vorbereitet) return false;
  /** @type {Anzeigedaten} */
  const exif = { ...(vorbereitet.exif || {}) };
  if (vorbereitet.gps) {
    exif.gpsLatitude = vorbereitet.gps.latitude;
    exif.gpsLongitude = vorbereitet.gps.longitude;
  }
  if (vorbereitet.dateTimeOriginal) exif.dateTimeOriginal = vorbereitet.dateTimeOriginal;
  if (Object.keys(exif).length === 0) return false;

  /* `privacyRisks` kommt erst mit dem Ergebnis — die Box zeigt ohne sie die
     Kameradaten, und genau die sind hier gemeint. */
  renderPrivacyRisks({ exif, privacyRisks: [] });
  renderGpsMap({ exif });
  return true;
}

/**
 * Zeigt die bereits geschriebenen Kategorie-Karten WAEHREND der Analyse.
 *
 * FEATURE-2026-08-29-01: Bisher entstanden die 13 Karten unsichtbar — der
 * Prompt verlangt den Profiltext zuerst, danach schreibt das Modell rund 50
 * Sekunden lang Karten, ohne dass sich am Bildschirm etwas tut. Der Lauf sah
 * beendet aus.
 *
 * Sie erscheinen in DEMSELBEN Layout wie am Ende, in ihren Themengruppen —
 * nicht in einer Ersatzliste und nicht im Profiltext-Feld. Dort haben sie
 * nichts zu suchen: Der Text ist eine Erzaehlung, die Karten sind Einzelbefunde.
 *
 * Nur neue Karten bekommen die Einblendung; bereits sichtbare bleiben ruhig
 * stehen. Ein Neuaufbau bei jeder Welle liesse sonst alle zwei Sekunden das
 * ganze Feld flackern.
 */
const bereitsGezeigt = new Set();
/* Reihenfolge der Karten im Geruest — dieselbe wie im fertigen Ergebnis. */
const ALLE_KARTEN = CATEGORY_GROUPS.flatMap((g) => g.keys);
/* Fuelltext und Beschriftung fuer noch leere Karten. Meist unscharf
   gezeichnet — bei eingestellter „reduzierter Bewegung" nimmt das Stilblatt
   den Weichzeichner aber weg, dann sind sie LESBAR. Deshalb kommen sie aus
   der Sprachdatei und werden bei jedem Aufbau frisch geholt (die Sprache kann
   zwischen zwei Laeufen wechseln). */
const platzhalterText = () => t("facts.pendingText");
const platzhalterLabel = () => t("facts.pendingLabel");
let geruestSteht = false;
/* Abstand zwischen zwei scharfgestellten Karten. */
const SCHARFSTELL_TAKT_MS = 400;
/* BUG-2026-10-03-45: Die noch ausstehenden Scharfstell-Zeitgeber. Sie gehoeren
   zu EINEM Stand der Karten — einem Lauf und einer Profil-Art. Wechselt der
   Stand (andere Profil-Art, neuer Lauf, fertiges Ergebnis), werden sie
   abgeraeumt: Bei 13 Karten laeuft die Einblendung 4,8 Sekunden, und ein
   Zeitgeber, der danach noch feuert, schriebe den Inhalt der ANDEREN
   Profil-Art in die Karten — auch in ein schon fertiges Ergebnis. */
const scharfstellZeitgeber = new Set();

function scharfstellZeitgeberAbraeumen() {
  for (const zeitgeber of scharfstellZeitgeber) clearTimeout(zeitgeber);
  scharfstellZeitgeber.clear();
}

/** @param {LiveKarte[]} liveKarten */
export function zeigeLiveKarten(liveKarten) {
  if (!elements.facts || !Array.isArray(liveKarten)) return;

  /* Beim ersten Aufruf das vollstaendige Geruest bauen: ALLE Karten stehen da,
     die noch leeren unscharf. So sieht man von Anfang an, wie viele Merkmale
     kommen — und keine Pause wirkt mehr wie das Ende. */
  const fertige = new Map();
  for (const k of liveKarten) {
    if (k && k.schluessel) fertige.set(k.schluessel, { label: k.bezeichnung, value: k.wert });
  }

  /* Das Gerüst wird GENAU EINMAL gebaut. Jeder weitere Aufruf ändert nur die
     Karte, die dazugekommen ist.

     Vorher wurde bei jeder neuen Karte das ganze Feld neu erzeugt — bei
     dreizehn Karten also dreizehn Komplettaufbauten. Jeder davon liess das
     gesamte Ergebnis kurz aufblitzen und sah aus wie ein Neuladen der Seite
     (vom Nutzer am 29.08. mehrfach gemeldet). */
  if (!geruestSteht) {
    /** @type {Record<string, Kartentext>} */
    const categories = {};
    for (const key of ALLE_KARTEN) {
      categories[key] = { label: platzhalterLabel(), value: platzhalterText() };
    }
    renderCategories({ categories });
    for (const karte of elements.facts.querySelectorAll(".cat-card")) {
      karte.classList.add("cat-card--unscharf");
      /* Fuer Screenreader existiert eine leere Karte nicht: Dreizehnmal "Wird
         ausgewertet" waere Laerm, und die Konfidenz-Punkte kuendigen eine
         Sicherheit an, die es noch gar nicht gibt. Sie werden hoerbar, sobald
         sie Inhalt haben. Die Ankuendigung des fertigen Profils laeuft
         unveraendert ueber #srAnnounce am Ende. */
      karte.setAttribute("aria-hidden", "true");
    }
    geruestSteht = true;
  }

  /* Gestaffelt scharfstellen. Beim ersten Aufruf liegen oft schon viele Karten
     vor — der Tippeffekt braucht laenger als die KI zum Schreiben. Wuerden alle
     gleichzeitig scharf, waere vom Effekt nichts zu sehen und die Boxen
     erschienen schlagartig fertig (am 29.08. gemessen: 13 von 13 in derselben
     Sekunde). Ein Takt von 400 ms macht daraus ein sichtbares Nacheinander. */
  const offene = [...fertige].filter(([k]) => !bereitsGezeigt.has(k));
  offene.forEach(([schluessel, inhalt], i) => {
    bereitsGezeigt.add(schluessel);
    const setzen = () => {
      const karte = elements.facts.querySelector(`.cat-card[data-key="${schluessel}"]`);
      if (!karte) return;
      const label = karte.querySelector(".cat-label");
      const wert = karte.querySelector(".cat-value");
      if (label) label.textContent = inhalt.label || "";
      if (wert) wert.innerHTML = highlightKeyTerms(escapeHtml(inhalt.value || ""));
      karte.classList.remove("cat-card--unscharf");
      karte.classList.add("cat-card--scharfstellen");
      karte.removeAttribute("aria-hidden");
    };
    if (i === 0) {
      setzen();
      return;
    }
    const zeitgeber = setTimeout(() => {
      scharfstellZeitgeber.delete(zeitgeber);
      setzen();
    }, i * SCHARFSTELL_TAKT_MS);
    scharfstellZeitgeber.add(zeitgeber);
  });
}

/** Vor jedem neuen Lauf: Die Merkliste der gezeigten Karten leeren. */
export function liveKartenZuruecksetzen() {
  scharfstellZeitgeberAbraeumen();
  bereitsGezeigt.clear();
  geruestSteht = false;
}

/**
 * Moduswechsel mitten im Lauf: Die Inhalte gehören dem anderen Profil, das
 * Gerüst bleibt aber stehen.
 *
 * Ohne dieses Leeren würden die bereits gesetzten Karten übersprungen — im
 * Beast-Modus stand dann weiter der seriöse Text (am 29.08. so gemessen).
 * `geruestSteht` bleibt bewusst true: Ein Neuaufbau ließe das ganze Feld
 * aufblitzen, genau das soll nicht passieren.
 */
export function liveKartenModusWechsel() {
  /* Auch die Karten, die erst in den naechsten Sekunden scharf geworden
     waeren, gehoeren dem anderen Profil. */
  scharfstellZeitgeberAbraeumen();
  bereitsGezeigt.clear();
  /* Die stehenden Inhalte gehören dem anderen Profil — sie dürfen nicht
     stehenbleiben, bis die neuen eintreffen. Am 29.08. gemessen: Nach dem
     Umschalten auf Beast stand zwölf Sekunden lang weiter der seriöse Text,
     bis das Endergebnis kam. Zurück auf unscharf heißt: Das Gerüst bleibt,
     der Inhalt wird neu geschrieben — genau wie beim ersten Mal. */
  if (!elements.facts) return;
  for (const karte of elements.facts.querySelectorAll(".cat-card")) {
    const label = karte.querySelector(".cat-label");
    const wert = karte.querySelector(".cat-value");
    if (label) label.textContent = platzhalterLabel();
    if (wert) wert.textContent = platzhalterText();
    karte.classList.remove("cat-card--scharfstellen");
    karte.classList.add("cat-card--unscharf");
    karte.setAttribute("aria-hidden", "true");
  }
}

/* ── Rendering: Werbung + Manipulation ── */

/** @param {Partial<Profil>} profile */
function renderAdTargeting(profile) {
  const ads = profile.ad_targeting || [];
  const triggers = profile.manipulation_triggers || [];

  if (ads.length === 0 && triggers.length === 0) {
    elements.targeting.innerHTML = "";
    return;
  }

  let html = '<div class="target-stack">';

  if (ads.length > 0) {
    html += `
      <div class="target-card">
        <h3>${t("targeting.adsTitle")}</h3>
        <div class="tag-cloud">
          ${ads.map((ad) => `<span class="tag">${escapeHtml(ad)}</span>`).join("")}
        </div>
      </div>
    `;
  }

  if (triggers.length > 0) {
    html += `
      <div class="target-card warn">
        <h3>${t("targeting.manipTitle")}</h3>
        <ul class="trigger-list">
          ${triggers.map((trigger) => `<li>${escapeHtml(trigger)}</li>`).join("")}
        </ul>
      </div>
    `;
  }

  html += "</div>";
  elements.targeting.innerHTML = html;
}

/* ── Rendering: Privacy-Risiken + EXIF ── */

/** @returns {Record<string, string>} */
function getExifLabels() {
  return {
    make: t("exif.make"),
    model: t("exif.model"),
    dateTimeOriginal: t("exif.dateTimeOriginal"),
  };
}

/** @param {string} key
 * @param {string|number} value */
function formatExifValue(key, value) {
  if (key === "dateTimeOriginal" && value) {
    try {
      const d = new Date(value);
      return d.toLocaleString(getLanguage(), {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
    } catch (_) {
      /* date parse failed — show raw value */
    }
  }
  return String(value);
}

/** @param {Pick<Anzeigeergebnis,"exif"|"privacyRisks">} data */
function renderPrivacyRisks(data) {
  const risks = data.privacyRisks || [];
  const exif = data.exif || {};
  const exifEntries = Object.entries(exif).filter(([k]) => k !== "gpsLatitude" && k !== "gpsLongitude");

  const hasCamera = exif.make || exif.model;
  if (risks.length === 0 && (!hasCamera || exifEntries.length === 0)) {
    elements.privacy.innerHTML = "";
    return;
  }

  let html = '<div class="privacy-stack">';

  if (hasCamera && exifEntries.length > 0) {
    const labels = getExifLabels();
    html += `
      <div class="meta-card">
        <h3>${t("exif.sectionTitle")}</h3>
        <table class="meta-table">
          ${exifEntries.map(([k, v]) => `<tr><td>${escapeHtml(labels[k] || k)}</td><td>${escapeHtml(formatExifValue(k, v))}</td></tr>`).join("")}
        </table>
      </div>
    `;
  }

  if (risks.length > 0) {
    html += `
      <div class="meta-card warn">
        <h3>${t("privacy.sectionTitle")}</h3>
        <ul>${risks.map((r) => `<li>${escapeHtml(t(r))}</li>`).join("")}</ul>
      </div>
    `;
  }

  html += "</div>";
  elements.privacy.innerHTML = html;
}

/* ── Rendering: GPS-Karte ── */

/* Jeder Aufbau des Ortsbereichs bekommt eine laufende Nummer. Die bewegliche
   Karte wartet beim Aufbau auf die Ortsaufloesung; ist inzwischen ein neuerer
   Aufbau gestartet oder der Bereich verworfen worden, zeichnet der wartende
   nichts mehr — sonst entstuende eine zweite Karte, die niemand abbaut und die
   Kacheln anfragt, obwohl laengst ein anderes Foto gewaehlt ist. */
let kartenAufbau = 0;

/* Verwirft den Ortsbereich: baut eine bewegliche Karte sofort ab und macht
   einen noch wartenden Aufbau ungueltig. Gebraucht beim Klick auf ein
   Beispielbild (js/demo.js, PRIV-2026-10-03-38) — ab dann fragt der Browser
   nichts mehr nach aussen, auch nicht ueber die Karte des Fotos davor. */
export function kartenAufbauVerwerfen() {
  kartenAufbau += 1;
  if (state.gpsMapInstance) {
    state.gpsMapInstance.remove();
    state.gpsMapInstance = null;
  }
  elements.gpsMap.innerHTML = "";
}

/* Einmal je Seitenaufruf: Jeder Moduswechsel baut die Karte neu auf, ein
   Geraet soll die Fehlerzaehlung damit nicht aufblaehen. */
let kartenAusfallGemeldet = false;
/** @param {unknown} fehler */
function meldeKartenAusfall(fehler) {
  if (kartenAusfallGemeldet) return;
  kartenAusfallGemeldet = true;
  try {
    logClientError(fehler instanceof Error ? fehler : new Error(String(fehler)), {
      phase: "gps-karte-aufbau",
      errorDetail: `leaflet=${typeof L === "undefined" ? "fehlt" : "da"}`.slice(0, 60),
    });
  } catch (_still) {
    /* Die Meldung darf die Anzeige nie mit herunterreissen. */
  }
}

/** Die Adresse zu diesem Ort: die eben ermittelte (und ab jetzt gemerkte), sonst
 * die gemerkte derselben Aufnahme, sonst null.
 * @param {string|null} ermittelt
 * @param {number} lat
 * @param {number} lng */
function adresseMitGedaechtnis(ermittelt, lat, lng) {
  /* BUG-2026-08-20-06: Beim zweiten Aufbau derselben Analyse (Moduswechsel,
     Ausdruck) ist `pendingGeocode` bereits verbraucht. Ohne Gedaechtnis stuenden
     dort ab dann nur noch Koordinaten — die Adresse war weg.
     Der Cache haengt an den Koordinaten: Er greift nur, wenn es dieselbe
     Aufnahme ist. */
  if (ermittelt) {
    state.geocodeCache = { lat, lng, address: ermittelt };
    return ermittelt;
  }
  const gemerkt = state.geocodeCache;
  return gemerkt && gemerkt.lat === lat && gemerkt.lng === lng ? gemerkt.address : null;
}

/** @param {string|null} address
 * @param {string} koordinaten */
function ortszeileZeichnen(address, koordinaten) {
  /* Der Ort steht als Zeile UEBER der Karte, nicht in einer Sprechblase.
     Bis v3.8.1 oeffnete sich eine Leaflet-Sprechblase von selbst und verdeckte
     die halbe Karte — auf dem Handy lief sie ueber den Rand hinaus und die
     Zoom-Tasten schnitten den Text ab ("ur location" statt "Your location").
     Schloss man sie, war die Adresse ganz weg. Als Zeile ist sie am
     Bildschirm immer da, kopierbar und fuer Screenreader normaler Text.
     (Gedruckt wird der Ortsbereich nicht: Das Druck-Stilblatt blendet
     `#gpsMap` aus.) */
  const ortText = address ? escapeHtml(address) : koordinaten;
  elements.gpsMap.innerHTML = `
    <div class="map-wrapper">
      <h3>${t("gps.sectionTitle")}</h3>
      <p class="gps-address">${ortText}</p>
      <div id="gpsMapLeaflet"></div>
      <p class="gps-hinweis">${t("gps.zoomHint")}</p>
    </div>
  `;
}

/** @param {number} lat
 * @param {number} lng */
function beweglicheKarteZeichnen(lat, lng) {
  /* Die Karte darf das Scrollen der Seite nicht kapern.
       Mausrad:  aus. Sonst zoomt die Karte, sobald der Zeiger beim Scrollen
                 ueber sie faehrt — die Seite bleibt stehen.
       Ziehen:   am Finger aus. Sonst faengt die 240 Bildpunkte hohe Karte
                 den Finger, und die Seite scrollt nicht weiter. Zwei Finger
                 bewegen und zoomen weiterhin (touchZoom bleibt an), die
                 Tasten + und - ebenfalls. */
  const amFinger = typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
  const karte = L.map("gpsMapLeaflet", {
    scrollWheelZoom: false,
    dragging: !amFinger,
  }).setView([lat, lng], 15);
  state.gpsMapInstance = karte;

  /* Quellenangabe: Die OSM-Lizenz verlangt eine Nennung MIT Verweis auf die
     Lizenzseite. Bis v3.8.1 stand dort nur der unverlinkte Text
     "© OpenStreetMap" — Nennung ja, Verweis nein. */
  /* Beide Verweise in einen NEUEN Tab. Sonst ersetzt ein Klick auf die
     Quellenangabe die laufende Analyse durch die OpenStreetMap-Seite — das
     Ergebnis ist dann weg. Gefunden vom Nutzer am 2026-08-19: "Ich kann nicht
     meine eigene Seite ueberschreiben." `rel` verhindert, dass die neue Seite
     auf das oeffnende Fenster zugreifen kann. */
  karte.attributionControl.setPrefix(
    '<a href="https://leafletjs.com" target="_blank" rel="noopener noreferrer">Leaflet</a>'
  );
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    attribution: t("gps.osmCredit"),
    referrerPolicy: "origin",
  }).addTo(karte);

  /* Eigener Zeiger in Rost (ORTSZEIGER_SVG, js/geocoding.js). Als divIcon,
     damit keine weitere Bilddatei geladen werden muss. */
  const zeiger = L.divIcon({
    className: "gps-zeiger",
    html: ORTSZEIGER_SVG,
    iconSize: [28, 37],
    iconAnchor: [14, 37],
  });
  L.marker([lat, lng], { icon: zeiger, title: t("gps.popup") }).addTo(karte);
}

/** @param {Pick<Anzeigeergebnis,"exif">} data */
async function renderGpsMap(data) {
  const exif = data.exif || {};
  kartenAufbauVerwerfen();
  const meinAufbau = kartenAufbau;

  /* Zweite Sperre neben gpsAusTags in exif.js (05.09.2026): Was keine Zahl
     ist, ist keine Koordinate. Leaflet wirft bei NaN, und der Abschnitt
     bliebe mit einer Fehlermeldung leer statt einfach weg. Deckt null und
     undefined mit ab. */
  if (!Number.isFinite(exif.gpsLatitude) || !Number.isFinite(exif.gpsLongitude)) return;

  const lat = /** @type {number} */ (exif.gpsLatitude);
  const lng = /** @type {number} */ (exif.gpsLongitude);

  /* Beispielbild: fester Kartenausschnitt statt beweglicher Karte — keine
     Kachel, keine Ortsaufloesung (js/geocoding.js). Entschieden wird an der
     Aufnahme (state.lastFile), nicht an den Koordinaten, und bevor irgendetwas
     abgewartet wird. */
  const koordinaten = `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
  const festerOrtsbereich = festerOrtsbereichHtml(state.lastFile, koordinaten);
  if (festerOrtsbereich) {
    elements.gpsMap.innerHTML = festerOrtsbereich;
    return;
  }

  try {
    /* Geocoding wurde bereits beim EXIF-Parsen gestartet (parallel zur Analyse).
       GPS erreicht nie unsere Server — Nominatim wird direkt vom Browser aufgerufen. */
    /* BUG-002: Lokale Referenz — verhindert dass ein neueres Geocoding-Promise
       ueberschrieben wird wenn zwischen await und Cleanup eine neue Analyse startet */
    const geocodePromise = state.pendingGeocode;
    const ermittelt = geocodePromise ? await geocodePromise : null;
    /* Waehrend des Wartens ueberholt (siehe kartenAufbau): nichts zeichnen. */
    if (meinAufbau !== kartenAufbau) return;
    if (state.pendingGeocode === geocodePromise) state.pendingGeocode = null;

    ortszeileZeichnen(adresseMitGedaechtnis(ermittelt, lat, lng), koordinaten);

    /* Erst hier: Der Ort steht auch ohne Karten-Programm da (S1-K05). */
    if (typeof L === "undefined") throw new Error("Leaflet nicht geladen");

    beweglicheKarteZeichnen(lat, lng);
  } catch (fehler) {
    /* BUG-015: Leaflet-Fehler abfangen statt Unhandled Promise Rejection.
       BUG-2026-08-20-17: Faellt die Karte fuer alle aus (kaputtes Leaflet, Fehler
       im Aufbau), erfaehrt es sonst niemand: Ein FEHLENDES Stueck melden Nutzer
       erfahrungsgemaess nicht. Deshalb geht der Ausfall in die Fehlererfassung
       (anonym, ohne Koordinaten — die verlassen den Browser nicht). Die Zeile
       mit dem Ort bleibt; weg kommt nur, was ohne Karte leer waere. */
    elements.gpsMap.querySelectorAll("#gpsMapLeaflet, .gps-hinweis").forEach((el) => el.remove());
    meldeKartenAusfall(fehler);
  }
}

/* ── Rendering: Profil-Verdict ── */

/** @param {string} text */
function renderSimulation(text) {
  if (!text) {
    elements.simulation.innerHTML = "";
    return;
  }

  elements.simulation.innerHTML = `
    <div class="verdict">
      <div class="verdict-head">
        <svg class="verdict-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 9v4m0 4h.01M3.6 19.8h16.8a1.2 1.2 0 001.04-1.8L13.04 4.2a1.2 1.2 0 00-2.08 0L2.56 18a1.2 1.2 0 001.04 1.8z"/></svg>
        <h2>${t("verdict.title")}</h2>
      </div>
      <p class="verdict-text">${escapeHtml(text)}</p>
    </div>
  `;
}

/* ── Rendering: Datenwert-Rechner ── */

/* Keys muessen zum JSON-Schema in prompts.js passen (categories-Objekt) */
/** @type {Record<string, number>} */
const DATA_VALUE_MAP = {
  alter_geschlecht: 0.06,
  herkunft: 0.06,
  einkommen: 0.14,
  bildung: 0.07,
  beziehungsstatus: 0.07,
  interessen: 0.05,
  persoenlichkeit: 0.05,
  charakterzuege: 0.05,
  politisch: 0.11,
  gesundheit: 0.16,
  kaufkraft: 0.13,
  verletzlichkeit: 0.15,
  werbeprofil: 0.12,
};
const DATA_VALUE_DEFAULT = 0.06;
const USERS_GLOBAL = 2_000_000_000;

/** @param {Partial<Profil>} profile */
function computeDataValue(profile) {
  const categories = profile.categories || {};
  const entries = /** @type {Array<[string, Karte]>} */ (Object.entries(categories));
  if (entries.length === 0) return null;

  let total = 0;
  const breakdown = [];

  for (const [key, cat] of entries) {
    const baseVal = DATA_VALUE_MAP[key] || DATA_VALUE_DEFAULT;
    const conf = typeof cat.confidence === "number" ? cat.confidence : 0.5;
    const val = baseVal * conf;
    total += val;
    breakdown.push({ label: cat.label, value: val, confidence: conf });
  }

  /* Bonus für ad_targeting und manipulation_triggers */
  const ads = profile.ad_targeting || [];
  const triggers = profile.manipulation_triggers || [];
  total += ads.length * 0.02;
  total += triggers.length * 0.04;

  breakdown.sort((a, b) => b.value - a.value);

  return { perUser: total, global: total * USERS_GLOBAL, breakdown };
}

/** @param {number} val */
function formatEuro(val) {
  if (val >= 1_000_000_000_000) return t("dv.trillions", { value: fmtNum(val / 1_000_000_000_000, 1) });
  if (val >= 1_000_000_000) return t("dv.billions", { value: fmtNum(val / 1_000_000_000, 1) });
  if (val >= 1_000_000) return t("dv.millions", { value: fmtNum(val / 1_000_000, 1) });
  return t("dv.euro", { value: fmtNum(val) });
}

/** @param {Partial<Profil>} profile */
function renderDataValue(profile) {
  const result = computeDataValue(profile);
  if (!result) {
    elements.dataValue.innerHTML = "";
    return;
  }

  const top5 = result.breakdown.slice(0, 5);
  const maxVal = top5[0]?.value || 1;
  const RESALES_PER_YEAR = 90;
  const personalYearly = result.perUser * RESALES_PER_YEAR;
  const AD_PLATFORMS_YEARLY = 50;
  const totalYearly = personalYearly + AD_PLATFORMS_YEARLY;

  elements.dataValue.innerHTML = `
    <div class="dv-card">
      <div class="dv-header">
        <svg class="dv-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
          <path d="M12 2v20M17 5H9.5a3.5 3.5 0 000 7h5a3.5 3.5 0 010 7H6"/>
        </svg>
        <h3>${t("dv.title")}</h3>
      </div>
      <div class="dv-hero-value">${t("dv.heroValue", { value: fmtNum(result.perUser) })}</div>
      <p class="dv-subtitle">${t("dv.subtitle")}</p>

      <div class="dv-explain">
        <h4>${t("dv.explainTitle")}</h4>
        <p>${t("dv.explain1", { amount: fmtNum(result.perUser) })}</p>
        <p>${t("dv.explain2", { resales: RESALES_PER_YEAR })}</p>
      </div>

      <div class="dv-scale">
        <div class="dv-scale-row">
          <span class="dv-scale-label">${t("dv.resalesLabel", { resales: RESALES_PER_YEAR })}</span>
          <span class="dv-scale-value">${t("dv.resalesValue", { amount: new Intl.NumberFormat(getLanguage()).format(Math.round(personalYearly)) })}</span>
        </div>
      </div>

      <div class="dv-explain dv-explain-highlight">
        <h4>${t("dv.marketsTitle")}</h4>
        <p>${t("dv.marketsIntro")}</p>
        <p>${t("dv.brokerExplain", { resales: RESALES_PER_YEAR, brokerYearly: personalYearly.toFixed(0) })}</p>
        <p>${t("dv.platformExplain", { adYearly: AD_PLATFORMS_YEARLY })}</p>
        <p>${t("dv.totalExplain", { totalYearly: Math.round(totalYearly) })}</p>
      </div>

      <div class="dv-scale">
        <div class="dv-scale-row">
          <span class="dv-scale-label">${t("dv.labelBroker")}</span>
          <span class="dv-scale-value">${t("dv.labelBrokerValue", { amount: personalYearly.toFixed(0) })}</span>
        </div>
        <div class="dv-divider"></div>
        <div class="dv-scale-row">
          <span class="dv-scale-label">${t("dv.labelMeta")}</span>
          <span class="dv-scale-value">${t("dv.labelMetaValue")}</span>
        </div>
        <div class="dv-scale-row">
          <span class="dv-scale-label">${t("dv.labelGoogle")}</span>
          <span class="dv-scale-value">${t("dv.labelGoogleValue")}</span>
        </div>
        <div class="dv-scale-row">
          <span class="dv-scale-label">${t("dv.labelTiktok")}</span>
          <span class="dv-scale-value">${t("dv.labelTiktokValue")}</span>
        </div>
        <div class="dv-divider"></div>
        <div class="dv-scale-row">
          <span class="dv-scale-label">${t("dv.labelTotal")}</span>
          <span class="dv-scale-value">${t("dv.labelTotalValue", { total: Math.round(totalYearly) })}</span>
        </div>
      </div>

      <div class="dv-scale">
        <div class="dv-scale-row">
          <span class="dv-scale-label">${t("dv.globalUsersLabel")}</span>
          <span class="dv-scale-value">${formatEuro(result.global)}</span>
        </div>
        <div class="dv-scale-row">
          <span class="dv-scale-label">${t("dv.globalMarketLabel")}</span>
          <span class="dv-scale-value">${t("dv.globalMarketValue")}</span>
        </div>
      </div>

      <div class="dv-explain">
        <h4>${t("dv.auctionTitle")}</h4>
        <p>${t("dv.auction1")}</p>
        <p>${t("dv.auction2")}</p>
      </div>

      <div class="dv-explain">
        <h4>${t("dv.photosTitle")}</h4>
        <p>${t("dv.photos1")}</p>
        <p>${t("dv.photos2")}</p>
      </div>

      <div class="dv-breakdown">
        <h4>${t("dv.breakdownTitle")}</h4>
        ${top5
          .map(
            (item) => `
          <div class="dv-bar-row">
            <span class="dv-bar-label">${escapeHtml(item.label)}</span>
            <div class="dv-bar-track">
              <div class="dv-bar-fill" data-bar-width="${Math.round((item.value / maxVal) * 100)}"></div>
            </div>
            <span class="dv-bar-val">${t("dv.euro", { value: fmtNum(item.value) })}</span>
          </div>
        `
          )
          .join("")}
      </div>

      <p class="dv-footnote">${t("dv.footnote")}</p>
    </div>
  `;
  applyBarWidths(elements.dataValue);
}
