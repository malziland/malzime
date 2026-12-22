/**
 * client-context.js — grobe Geräte- und Netzangaben für die Fehlermeldungen
 * des Browsers.
 *
 * Gesammelt wird nur, was die Datenschutzerklärung für die Fehlermeldungen
 * nennt: Browsertyp (vergröbert), Größenklasse des Bildschirms, Sprache, Netz
 * — dazu das Ja/Nein, ob ein Test-Browser die Seite aufruft. KEINE IP, kein
 * Cookie, keine dauerhafte Speicherung im Browser. Arbeitsspeicher, Zahl der
 * Prozessorkerne und Pixeldichte werden nicht gesammelt (PRIV-2026-10-03-39:
 * Der Text nennt sie nicht, und der Text ist die Vorgabe). Wer hier ein Feld
 * ergänzt, ergänzt es zuerst im Text der Datenschutzerklärung
 * (geraeteangaben-deckung.test.js).
 *
 * Trace-ID: kurze zufaellige ID pro Analyse-Lauf, damit Frontend-Errors
 * mit dem Backend-Request korreliert werden koennen.
 */

export function generateTraceId() {
  /* 16 Zeichen aus base36 → ~83 Bit Entropie, kollisionsarm fuer unsere Skala. */
  const rand = Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 10);
  return rand.slice(0, 16);
}

/** Erster Treffer gilt: Android-Kennungen nennen auch Linux, iPhones auch Mac OS X.
 * @type {Array<[RegExp, string]>} */
const SYSTEME = [
  [/iPhone|iPad|iPod/i, "iOS"],
  [/Android/i, "Android"],
  [/Windows/i, "Windows"],
  [/Mac OS X|Macintosh/, "macOS"],
  [/Linux/i, "Linux"],
];

/** Erster Treffer gilt: Edge, Opera und Samsung nennen sich auch Chrome, Chrome
 * nennt sich auch Safari. EdgA/EdgiOS, CriOS und FxiOS sind dieselben Browser auf
 * Android und iPhone. Die Klammer im Muster ist die Hauptversion.
 * @type {Array<[RegExp, string]>} */
const BROWSER = [
  [/(?:Edg|EdgA|EdgiOS)\/(\d+)/, "Edge"],
  [/OPR\/(\d+)/, "Opera"],
  [/SamsungBrowser\/(\d+)/, "SamsungBrowser"],
  [/(?:Firefox|FxiOS)\/(\d+)/, "Firefox"],
  [/(?:Chrome|CriOS)\/(\d+)/, "Chrome"],
  [/Version\/(\d+).*Safari/, "Safari"],
  [/Safari/, "Safari"],
];

/** @param {string} ua */
function browserMitHauptversion(ua) {
  for (const [muster, name] of BROWSER) {
    const treffer = ua.match(muster);
    if (treffer) return treffer[1] ? `${name} ${treffer[1]}` : name;
  }
  return "other";
}

/* Vergröbert den User-Agent auf Browser-Familie + Hauptversion + OS-Familie
   (z. B. "Safari 17 / iOS"). Der volle UA-String ist ein stabiler Fingerprint-
   Vektor und geht deshalb nie über die Diagnose-Endpunkte hinaus — die grobe
   Form reicht für jede bisherige Fehlersuche (Browser-/OS-Klasse). */
export function coarseUserAgent() {
  try {
    const ua = (typeof navigator !== "undefined" && navigator.userAgent) || "";
    const system = SYSTEME.find(([muster]) => muster.test(ua));
    return `${browserMitHauptversion(ua)} / ${system ? system[1] : "other"}`;
  } catch (_) {
    return "unknown";
  }
}

/** @param {Geraeteangaben} ctx */
function netzErgaenzen(ctx) {
  const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
  if (!conn) return;
  if (typeof conn.effectiveType === "string") ctx.effectiveType = conn.effectiveType;
  if (typeof conn.downlink === "number") ctx.downlinkMbps = Math.round(conn.downlink * 10) / 10;
  if (typeof conn.rtt === "number") ctx.rttMs = conn.rtt;
  if (typeof conn.saveData === "boolean") ctx.saveData = conn.saveData;
}

/** @param {Geraeteangaben} ctx */
function bildschirmErgaenzen(ctx) {
  if (typeof screen.width !== "number" || typeof screen.height !== "number") return;
  /* Größenklasse statt exakter Auflösung: die exakten Pixel sind ein
     stabiles Fingerprint-Merkmal, für die Diagnose zählt nur die Klasse. */
  const maxDim = Math.max(screen.width, screen.height);
  ctx.screen = maxDim < 1000 ? "small" : maxDim < 1800 ? "medium" : "large";
}

/** @returns {Geraeteangaben} */
export function collectClientContext() {
  /** @type {Geraeteangaben} */
  const ctx = {};
  try {
    if (typeof navigator !== "undefined") {
      netzErgaenzen(ctx);
      if (typeof navigator.language === "string") ctx.language = navigator.language.slice(0, 10);
      /* Weist der Browser sich selbst als automatisiert aus? Jeder
         Test-Browser (Playwright, Puppeteer, Selenium) setzt das Merkmal.
         NACHUNTERSUCHUNG 07.09.2026: Zehn "demo-image-load"-Meldungen in 30
         Tagen kamen von genau solchen Browsern — erkennbar erst nach einer
         Stunde Messen, weil dieses Feld fehlte. Ja/Nein, kein Personenbezug.
         Kennt der Browser das Merkmal nicht, bleibt das Feld weg. */
      if (typeof navigator.webdriver === "boolean") ctx.automatisiert = navigator.webdriver;
    }
    if (typeof screen !== "undefined") bildschirmErgaenzen(ctx);
  } catch (_) {
    /* niemals werfen */
  }
  return ctx;
}
