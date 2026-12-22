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

/* Vergröbert den User-Agent auf Browser-Familie + Hauptversion + OS-Familie
   (z. B. "Safari 17 / iOS"). Der volle UA-String ist ein stabiler Fingerprint-
   Vektor und geht deshalb nie über die Diagnose-Endpunkte hinaus — die grobe
   Form reicht für jede bisherige Fehlersuche (Browser-/OS-Klasse). */
export function coarseUserAgent() {
  try {
    const ua = (typeof navigator !== "undefined" && navigator.userAgent) || "";
    let os = "other";
    if (/iPhone|iPad|iPod/i.test(ua)) os = "iOS";
    else if (/Android/i.test(ua)) os = "Android";
    else if (/Windows/i.test(ua)) os = "Windows";
    else if (/Mac OS X|Macintosh/.test(ua)) os = "macOS";
    else if (/Linux/i.test(ua)) os = "Linux";
    let browser = "other";
    let major = "";
    let m;
    if ((m = ua.match(/Edg\/(\d+)/))) [browser, major] = ["Edge", m[1]];
    else if ((m = ua.match(/OPR\/(\d+)/))) [browser, major] = ["Opera", m[1]];
    else if ((m = ua.match(/SamsungBrowser\/(\d+)/))) [browser, major] = ["SamsungBrowser", m[1]];
    else if ((m = ua.match(/Firefox\/(\d+)/))) [browser, major] = ["Firefox", m[1]];
    else if ((m = ua.match(/Chrome\/(\d+)/))) [browser, major] = ["Chrome", m[1]];
    else if ((m = ua.match(/Version\/(\d+).*Safari/))) [browser, major] = ["Safari", m[1]];
    else if (/Safari/.test(ua)) browser = "Safari";
    return `${browser}${major ? " " + major : ""} / ${os}`;
  } catch (_) {
    return "unknown";
  }
}

/** @returns {Geraeteangaben} */
export function collectClientContext() {
  /** @type {Geraeteangaben} */
  const ctx = {};
  try {
    if (typeof navigator !== "undefined") {
      const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
      if (conn) {
        if (typeof conn.effectiveType === "string") ctx.effectiveType = conn.effectiveType;
        if (typeof conn.downlink === "number") ctx.downlinkMbps = Math.round(conn.downlink * 10) / 10;
        if (typeof conn.rtt === "number") ctx.rttMs = conn.rtt;
        if (typeof conn.saveData === "boolean") ctx.saveData = conn.saveData;
      }
      if (typeof navigator.language === "string") ctx.language = navigator.language.slice(0, 10);
      /* Weist der Browser sich selbst als automatisiert aus? Jeder
         Test-Browser (Playwright, Puppeteer, Selenium) setzt das Merkmal.
         NACHUNTERSUCHUNG 07.09.2026: Zehn "demo-image-load"-Meldungen in 30
         Tagen kamen von genau solchen Browsern — erkennbar erst nach einer
         Stunde Messen, weil dieses Feld fehlte. Ja/Nein, kein Personenbezug.
         Kennt der Browser das Merkmal nicht, bleibt das Feld weg. */
      if (typeof navigator.webdriver === "boolean") ctx.automatisiert = navigator.webdriver;
    }
    if (typeof screen !== "undefined") {
      if (typeof screen.width === "number" && typeof screen.height === "number") {
        /* Größenklasse statt exakter Auflösung: die exakten Pixel sind ein
           stabiles Fingerprint-Merkmal, für die Diagnose zählt nur die Klasse. */
        const maxDim = Math.max(screen.width, screen.height);
        ctx.screen = maxDim < 1000 ? "small" : maxDim < 1800 ? "medium" : "large";
      }
    }
  } catch (_) {
    /* niemals werfen */
  }
  return ctx;
}
