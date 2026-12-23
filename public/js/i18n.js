/* ── i18n Micro-Modul ── */

import { mitFrist, sleep, waitForNextPoll } from "./netz-hilfen.js";
import { logClientError } from "./error-logger.js";

/* P1-K03: Alles auf der Seite wartet auf die Sprachdatei, auch ein gewaehltes
   Foto. Kommt sie nicht, geht es mit den Texten im HTML weiter. */
const SPRACHDATEI_FRIST_MS = 15000;
/** @param {string} adresse */
const hole = (adresse) =>
  fetch(adresse).then((antwort) => {
    if (antwort.ok === false) throw new Error(`HTTP ${antwort.status}`);
    return antwort.json();
  });
/** @param {string} adresse */
const holeJson = (adresse) => mitFrist(hole(adresse), SPRACHDATEI_FRIST_MS);
/* S1-K01 (22.12.2026): Beim Seitenstart zaehlt der erste Fehlschlag nicht —
   nach einer Sekunde kommt der zweite Versuch. Danach startet die Seite, und
   die Texte werden in diesen Abstaenden weiter geholt; „wieder online“ und
   Sichtbarwerden wecken vorher (waitForNextPoll). Vorher zeigte die Seite bis
   zum Neuladen technische Schluessel statt Texten. */
const ZWEITER_VERSUCH_NACH_MS = 1000;
const ERGEBNIS_WARTET_MS = 5000;
const WEITERE_VERSUCHE_NACH_MS = [3000, 5000, 10000, 20000, 30000, 60000, 60000, 60000];
/** @param {string} adresse */
const holeMitZweitemVersuch = (adresse) =>
  hole(adresse).catch(() => sleep(ZWEITER_VERSUCH_NACH_MS).then(() => hole(adresse)));
/* Dieses Ereignis meldet Texte, die erst nach dem Seitenstart kamen (initI18n). */
export const SPRACHDATEI_SPAET = "malzime-sprachdatei-spaet";

/** @type {Record<string, string|string[]>} */
let strings = {};
let lang = "de";
let texteDa = false; /* eine Sprachdatei ist geladen */
/* Solange keine da ist: die deutschen Texte bis zum Profil aus der Seite
   (index.html, #ersatzTexte). Ohne sie stand im Netzausfall ein Kuerzel wie
   „error.networkError“ da (Schluss-Audit 22.12.2026, S1-K01). */
/** Lange Saetze sind in der Seite umbrochen; gezeigt werden sie in einer Zeile.
 * @param {HTMLElement} el */
const einzeilig = (el) => (el.textContent ?? "").trim().replace(/\s+/g, " ");
const ersatztexte = () => {
  const vorlage = /** @type {HTMLTemplateElement|null} */ (document.getElementById("ersatzTexte"));
  return /** @type {HTMLElement[]} */ (vorlage ? [...vorlage.content.children] : []);
};
/** @param {string} key */
const ersatzText = (key) => {
  const el = ersatztexte().find((e) => e.dataset.ersatz === key);
  return el && einzeilig(el);
};
/** Zu welchem Schluessel gehoert dieser Ersatztext? Damit er uebersetzt wird,
 * sobald die Sprachdatei da ist (sprachumschalter.js).
 * @param {string} text */
export const schluesselZuErsatztext = (text) => ersatztexte().find((el) => einzeilig(el) === text)?.dataset.ersatz;
let wahlNr = 0; /* zaehlt jede Sprachwahl, siehe setLanguage */
/** Beendet das Warten einer ueberholten Wahl sofort. */
let wahlBeenden = () => {};

/**
 * Initialisiert das i18n-System.
 * Lädt manifest.json, erkennt die Browser-Sprache, lädt die passende Locale-Datei.
 * Muss als erstes in app.js aufgerufen werden (await initI18n()).
 */
export async function initI18n() {
  /** @type {Promise<Record<string, string|string[]>>|null} */
  let laden = null;
  try {
    const manifest = await mitFrist(holeMitZweitemVersuch("/locales/manifest.json"), SPRACHDATEI_FRIST_MS);

    const urlLang = new URLSearchParams(window.location.search).get("lang");
    /* v3.3: Eine im Tab getroffene Wahl überlebt das Neuladen — aber nicht den
       Tab. Genau wie beim Beast-Modus (js/modus-speicher.js): Im Workshop
       startet jedes weitergereichte Gerät wieder in der Gerätesprache. Eine
       ausdrückliche Angabe in der Adresse schlägt die gemerkte Wahl. */
    let gemerkt = null;
    try {
      gemerkt = sessionStorage.getItem("malzime-sprache");
    } catch (_err) {
      /* Privater Modus — dann gilt eben die Gerätesprache. */
    }
    const browserLang = (navigator.language || "de").split("-")[0].toLowerCase();
    const requested = urlLang || gemerkt || browserLang;
    lang = manifest.languages.includes(requested) ? requested : manifest.default;

    laden = holeMitZweitemVersuch(`/locales/${lang}.json`);
    strings = await mitFrist(laden, SPRACHDATEI_FRIST_MS);
    texteDa = true;
  } catch (err) {
    /* Manifest oder Locale nicht ladbar — App läuft mit HTML-Fallback-Texten weiter */
    console.warn("[i18n] Failed to load locale, using HTML fallback");
    strings = {};
    document.documentElement.lang = "de";
    logClientError(/** @type {Error} */ (err), { phase: "sprachdatei" });
    /* Die Sprache bleibt gewaehlt, damit ein Foto schon in ihr analysiert wird,
       und die Texte kommen nach. Fehlt sogar das Manifest, ist die Sprache
       unbekannt; dann sind es die deutschen. */
    if (!laden) lang = "de";
    reicheTexteNach(laden || hole("/locales/de.json"), lang);
    return;
  }

  document.documentElement.lang = lang;
}

/** @param {Promise<Record<string, string|string[]>>} laden der noch offene oder gescheiterte erste Abruf
 * @param {string} fuer */
async function reicheTexteNach(laden, fuer) {
  /* Haengt der erste Abruf nur, laufen die weiteren trotzdem; kommt er doch
     noch, gilt er sofort. Scheitert er, entscheidet er nichts. */
  const erster = laden.catch(() => new Promise(() => {}));
  const url = `/locales/${fuer}.json`;
  let geladen = null;
  for (let nr = 0; nr < WEITERE_VERSUCHE_NACH_MS.length && !geladen && !texteDa && lang === fuer;) {
    const pause = WEITERE_VERSUCHE_NACH_MS[nr];
    const beginn = Date.now();
    geladen = await Promise.race([erster, waitForNextPoll(pause).then(() => null)]);
    /* Vorzeitig geweckt (App-Wechsel, wieder online): zaehlt nicht als Versuch. */
    if (Date.now() - beginn >= pause - 50) nr++;
    geladen = geladen || (await Promise.race([erster, holeJson(url).catch(() => null)]));
  }
  if (texteDa || lang !== fuer) return; /* inzwischen umgeschaltet, auch hin und zurueck */
  if (!geladen) {
    /* Kommt vorerst nicht: Die Seite steht auf Deutsch und bleibt es, denn ein
       Foto kann inzwischen auf Deutsch hinausgegangen sein. */
    lang = "de";
    const nochEinmal = () => {
      if (!texteDa) reicheTexteNach(hole("/locales/de.json"), "de");
    };
    window.addEventListener("online", nochEinmal, { once: true });
    return;
  }
  spaetUebernehmen(geladen);
}

/** @param {Record<string, string|string[]>} geladen */
function spaetUebernehmen(geladen) {
  strings = geladen;
  texteDa = true;
  document.documentElement.lang = lang;
  applyTranslations();
  document.dispatchEvent(new Event(SPRACHDATEI_SPAET));
}

/** Vor dem fertigen Profil: Fehlt die Sprachdatei noch, wird sie jetzt geholt,
 * denn das Netz ist gerade da. Sonst staenden dort Dutzende Kuerzel (N2-K01).
 * Wartet hoechstens ERGEBNIS_WARTET_MS; wirft nie. */
export async function texteAbwarten() {
  if (texteDa) return;
  const fuer = lang;
  const geladen = await mitFrist(holeMitZweitemVersuch(`/locales/${fuer}.json`), ERGEBNIS_WARTET_MS).catch(() => null);
  if (geladen && !texteDa && lang === fuer) spaetUebernehmen(geladen);
}

/**
 * Wechselt die Sprache zur Laufzeit: lädt die zweite Locale-Datei nach und
 * zeichnet alle beschrifteten Elemente neu.
 *
 * Beim Start lädt die Seite bewusst nur EINE Sprachdatei (~14 kB) — die zweite
 * holt erst dieser Aufruf, also nur, wenn wirklich jemand umschaltet. Schlägt
 * das Laden fehl, bleibt die bisherige Sprache unverändert stehen; ein halb
 * übersetzter Bildschirm wäre schlimmer als gar kein Wechsel.
 *
 * @param {string} neu Sprachcode aus dem Manifest ("de" | "en")
 * @returns {Promise<boolean|null>} true, wenn wirklich gewechselt wurde; null,
 *   wenn inzwischen eine neuere Wahl gilt (P1-K09) — das ist kein Fehlschlag.
 */
export async function setLanguage(neu) {
  /* Es gilt die zuletzt GEKLICKTE Sprache, nicht die zuletzt geladene. Auch die
     Wahl der stehenden Sprache zaehlt: Sie beendet einen offenen Wechsel. */
  const meineWahl = ++wahlNr;
  wahlBeenden();
  if (!neu || neu === lang) return false;
  let geladen;
  try {
    /** @type {Promise<null>} */
    const ueberholt = new Promise((fertig) => (wahlBeenden = () => fertig(null)));
    geladen = await Promise.race([holeJson(`/locales/${neu}.json`), ueberholt]);
  } catch (_err) {
    if (meineWahl !== wahlNr) return null;
    console.warn("[i18n] Sprachdatei nicht ladbar, bleibe bei", lang);
    return false;
  }
  if (meineWahl !== wahlNr || !geladen) return null;
  strings = geladen;
  texteDa = true;
  lang = neu;
  document.documentElement.lang = lang;
  applyTranslations();
  return true;
}

/**
 * Übersetzt einen Key.
 *
 * t("hero.badge")                    → "SYSTEM AKTIV"
 * t("footer.copy", { year: 2026 })   → "© 2026 malziME • powered by malziland"
 * t("scan.messages")                 → ["Gesicht erkannt…", ...]
 * t("nicht.vorhanden")               → "nicht.vorhanden" (Key als Fallback)
 * Ohne Sprachdatei: der deutsche Ersatztext aus der Seite, wenn es ihn gibt.
 *
 * Zwei Schluessel sind Listen, alle anderen ein Text.
 *
 * @overload
 * @param {"scan.messages"|"live.warten"} key
 * @returns {string|string[]}
 */
/**
 * @overload
 * @param {string} key
 * @param {Record<string, string|number>} [params]
 * @returns {string}
 */
/**
 * @param {string} key
 * @param {Record<string, string|number>} [params]
 * @returns {string|string[]}
 */
export function t(key, params) {
  const value = strings[key] ?? (texteDa ? undefined : ersatzText(key));
  if (value === undefined) return key;
  if (Array.isArray(value)) return value;

  let result = value;
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      result = result.replaceAll(`{{${k}}}`, /** @type {string} */ (v));
    }
  }
  return result;
}

/** Gibt den aktuellen Sprachcode zurück ("de", "en", ...). */
export function getLanguage() {
  return lang;
}

/**
 * Befüllt alle HTML-Elemente die data-i18n-Attribute haben.
 *
 * data-i18n="hero.title"       → element.textContent = t("hero.title")
 * data-i18n-alt="preview.alt"  → element.alt = t("preview.alt")
 *
 * Nur wenn t() einen Wert liefert der nicht dem Key entspricht (= Key existiert in JSON).
 * Bei fehlenden Keys bleibt der HTML-Fallback-Text stehen.
 */
export function applyTranslations() {
  /* UX-2026-10-03-48: Der Sprunglink steht auf den zwei zweisprachigen Seiten
     (Startseite, Zahlen-Seite) ohne Uebersetzungs-Merkmal im HTML und blieb
     auf der englischen Seite deutsch — ein englischer Screenreader las ihn
     mit englischer Aussprache vor. Er bekommt das Merkmal hier; traegt er es
     im HTML bereits, bleibt es unberuehrt. */
  document.querySelectorAll("a.skip-link:not([data-i18n])").forEach((el) => {
    el.setAttribute("data-i18n", "skip.link");
  });

  document.querySelectorAll("[data-i18n]").forEach((el) => {
    const key = /** @type {string} */ (el.getAttribute("data-i18n"));
    const text = t(key);
    if (text !== key) el.textContent = text;
  });

  document.querySelectorAll("[data-i18n-alt]").forEach((el) => {
    const key = /** @type {string} */ (el.getAttribute("data-i18n-alt"));
    const text = t(key);
    if (text !== key) /** @type {HTMLImageElement} */ (el).alt = text;
  });

  /* 2026-08-13: Sprachabhängige Bildquelle. Die KI-Kennzeichnung ist in die
     Pixel der Demo-Fotos gebrannt (Pflicht seit 08/2026 — ein CSS-Etikett
     verschwindet, sobald jemand das Bild speichert). Ein gebranntes Zeichen kann
     nicht mitübersetzen, deshalb gibt es zwei Dateisätze: „KI ERSTELLT" und
     „AI GENERATED". Der Cache-Buster steht im HTML und bleibt erhalten — nur
     der Dateiname wird getauscht. */
  document.querySelectorAll("[data-i18n-src]").forEach((el) => {
    const key = /** @type {string} */ (el.getAttribute("data-i18n-src"));
    const pfad = t(key);
    if (pfad !== key) {
      /* Die Cache-Kennung ist eine Zahl; nur als solche geht sie weiter. */
      const buster = Number((el.getAttribute("src") || "").split("?v=")[1]);
      el.setAttribute("src", buster ? `${pfad}?v=${buster}` : /** @type {string} */ (pfad));
    }
  });

  /* A11Y-001 (Audit 2026-08-10): aria-label war nicht uebersetzbar. Der
     Hauptumschalter wurde englischsprachigen Screenreader-Nutzern als
     „Beast Mode aktivieren" vorgelesen, die Konfidenz-Punkte 13x als
     „Konfidenz". axe kann das nicht sehen — es prueft nur, DASS eine
     Beschriftung existiert, nicht in welcher Sprache. */
  document.querySelectorAll("[data-i18n-aria]").forEach((el) => {
    const key = /** @type {string} */ (el.getAttribute("data-i18n-aria"));
    const text = t(key);
    if (text !== key) el.setAttribute("aria-label", text);
  });

  document.querySelectorAll("[data-i18n-title]").forEach((el) => {
    const key = /** @type {string} */ (el.getAttribute("data-i18n-title"));
    const text = t(key);
    if (text !== key) /** @type {HTMLElement} */ (el).title = text;
  });

  document.querySelectorAll("[data-i18n-placeholder]").forEach((el) => {
    const key = /** @type {string} */ (el.getAttribute("data-i18n-placeholder"));
    const text = t(key);
    if (text !== key) /** @type {HTMLInputElement} */ (el).placeholder = text;
  });

  /* innerHTML for elements with embedded HTML (e.g. <strong> tags).
     Safe because strings come from our own locale files, not user input. */
  document.querySelectorAll("[data-i18n-html]").forEach((el) => {
    const key = /** @type {string} */ (el.getAttribute("data-i18n-html"));
    /* Direkt aus der Sprachdatei, nie der Schluessel aus der Seite. */
    const text = strings[key];
    if (typeof text === "string") el.innerHTML = text;
  });

  /* ZULETZT — die Reihenfolge ist wesentlich. Der Block darüber ersetzt ganze
     innerHTML-Bereiche, und in einem davon steckt ein Link (der Verweis auf die
     Datenschutzerklärung im Hochlade-Hinweis). Vor diesen beiden Zeilen
     gesetzt, wären Ziel und Sprache dort sofort wieder überschrieben.

     Erst das Ziel, dann das Anhängsel. Der Tausch erhält den Suchteil, beide
     Reihenfolgen kämen also auf dasselbe heraus; so gelesen entsteht die
     Adresse aber in derselben Folge, in der sie am Ende dasteht. */
  rechtsseitenAufSpracheStellen();
  spracheAnLinksHaengen();
}

/* ── Die vier Rechtsseiten und ihre englischen Zwillinge ──────────────────
 *
 * Seit 2026-08-18 gibt es jede Rechtsseite zweimal. Die Fußzeile übersetzte
 * bis dahin nur ihre BESCHRIFTUNG: Auf Englisch stand dort „Privacy Policy",
 * der Klick landete trotzdem auf der deutschen Seite. Eine übersetzte
 * Beschriftung mit unübersetztem Ziel ist schlimmer als eine unübersetzte —
 * sie verspricht etwas, das der Klick nicht hält.
 *
 * Diese Tabelle ist die EINZIGE Zuordnung im Frontend, und sie ist
 * ausdrücklich nach außen gegeben (`export`), damit die Wächter sie LESEN
 * statt sie abzuschreiben: i18n-guardian.test.js hält sie gegen die kanonische Paarliste
 * RECHTS_PAARE, gegen die Dateien unter public/en/ und gegen die Rewrites in
 * firebase.json. Eine stumme zweite Liste driftet, eine geprüfte nicht.
 *
 * Der Rückweg wird abgeleitet und nicht ein zweites Mal geschrieben — sonst
 * säße genau hier die nächste Drift.
 *
 * /stats fehlt bewusst: Die Zahlen-Seite ist DIESELBE Datei in beiden Sprachen
 * (`?lang=`). Sie hat kein Gegenstück und braucht keins.
 */
export const RECHTSSEITEN = Object.freeze({
  "/impressum": "/en/legal-notice",
  "/datenschutz": "/en/privacy",
  "/nutzungsbedingungen": "/en/terms",
  "/barrierefreiheit": "/en/accessibility",
  "/kurzvorstellung": "/en/introduction",
});

const ZURUECK_AUF_DEUTSCH = Object.freeze(Object.fromEntries(Object.entries(RECHTSSEITEN).map(([de, en]) => [en, de])));

/**
 * Stellt die Ziele der Rechts-Links auf die eingestellte Sprache um.
 *
 * Anders als beim Sprach-Anhängsel darunter zählt hier NICHT nur
 * `target="_blank"`: Die Zahlen-Seite verlinkt die Rechtsseiten im selben Tab.
 * Gesucht wird deshalb über jeden internen Link.
 *
 * Getauscht wird nur der Pfad. Ein vorhandener Suchteil bleibt stehen, damit
 * das Sprach-Anhängsel und alles andere in der Adresse den Tausch überlebt.
 *
 * Deutsch ist die Rückfallsprache: Ist etwas anderes als Englisch
 * eingestellt — heute unmöglich, morgen vielleicht nicht —, führen die Links
 * auf die deutschen Seiten. Das ist der einzige vollständige Satz; ein Verweis auf
 * eine Seite, die es nicht gibt, wäre die schlechtere Antwort.
 */
function rechtsseitenAufSpracheStellen() {
  const tabelle = lang === "en" ? RECHTSSEITEN : ZURUECK_AUF_DEUTSCH;
  document.querySelectorAll('a[href^="/"]').forEach((a) => {
    const roh = a.getAttribute("href");
    if (!roh) return;
    try {
      const ziel = new URL(roh, window.location.origin);
      const neu = /** @type {Record<string, string>} */ (tabelle)[ziel.pathname];
      if (!neu) return;
      ziel.pathname = neu;
      a.setAttribute("href", ziel.pathname + ziel.search + ziel.hash);
    } catch (_err) {
      /* Kaputte Adresse im HTML — dann bleibt der Link, wie er ist. */
    }
  });
}

/**
 * Hängt die aktuelle Sprache an alle internen Links, die einen NEUEN TAB
 * öffnen (v3.3.1).
 *
 * WARUM: Die Sprachwahl liegt im `sessionStorage` — bewusst pro Tab, damit ein
 * weitergereichtes Workshop-Gerät wieder in der Gerätesprache startet. Ein mit
 * `target="_blank"` geöffneter Tab bekommt aber einen LEEREN sessionStorage.
 * Wer also auf der englischen Startseite die Zahlen-Seite anklickte, landete
 * dort auf Deutsch — die Wahl blieb im alten Tab zurück.
 *
 * Betroffen sind genau die sechs Links der Startseite; die Unterseiten
 * verlinken untereinander im selben Tab und brauchen nichts. Gestempelt wird
 * trotzdem nach Merkmal statt nach Seite: Käme irgendwo ein siebenter Link mit
 * `target="_blank"` dazu, wäre er von selbst richtig.
 *
 * Immer BEIDE Sprachen stempeln, nie nur Englisch: Steht das Gerät auf
 * Englisch und jemand hat die Seite auf Deutsch gestellt, wäre ein fehlender
 * Wert genauso falsch herum.
 *
 * Kein Speicher, keine Schnittstelle — die Sprache reist sichtbar in der
 * Adresse mit. `searchParams.set` ist dabei idempotent: Mehrfaches Anwenden
 * hängt nichts an, es überschreibt.
 */
function spracheAnLinksHaengen() {
  document.querySelectorAll('a[target="_blank"][href^="/"]').forEach((a) => {
    const roh = a.getAttribute("href");
    if (!roh) return;
    try {
      const ziel = new URL(roh, window.location.origin);
      ziel.searchParams.set("lang", lang);
      a.setAttribute("href", ziel.pathname + ziel.search + ziel.hash);
    } catch (_err) {
      /* Kaputte Adresse im HTML — dann bleibt der Link, wie er ist. */
    }
  });
}
