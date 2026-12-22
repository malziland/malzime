#!/usr/bin/env node
/**
 * pruefe-erreichbarkeit.mjs — ist die Website von aussen erreichbar?
 *
 * WARUM (P5-K06, 21.12.2026): Alle Alarmregeln hoeren auf Protokollzeilen des
 * Servers. Fehlt der DNS-Eintrag, ist das Zertifikat abgelaufen, liefert das
 * Hosting eine leere Seite oder blieb der Wartungsmodus an, kommt beim Server
 * keine Anfrage an — und niemand erfaehrt es (Vorfall 10.08.2026,
 * docs/RUNBOOK.md). Der Nachtlauf fragt deshalb einmal am Tag nach.
 *
 * WAS GEPRUEFT WIRD (nur lesend, ohne Zugangsdaten):
 *   1. Startseite antwortet mit 200 und ist unsere Seite (MERKMALE),
 *   2. das Zertifikat gilt noch mindestens ZERTIFIKAT_MIN_TAGE Tage — genau so
 *      viele genuegen, einer weniger ist rot,
 *   3. /api/stats antwortet und meldet den Wartungsmodus als aus. Gefragt wird
 *      die Adresse, die auch der Browser der Besucher nimmt.
 *
 * VERSUCHE: hoechstens drei. Die Pause dazwischen ist laenger als eine halbe
 * Auslieferung, damit deren Wartungsmodus keinen Alarm ausloest; ist alles in
 * Ordnung, wird nicht gewartet.
 *
 * Adresse: SITE_URL aus functions/src/domains.js — ein Fork prueft damit seine
 * eigene Seite, nicht malzi.me.
 *
 * Rueckgabewerte: 0 alles in Ordnung, 1 nach drei Versuchen nicht in Ordnung,
 * 2 Pruefung nicht durchfuehrbar.
 *
 * Einspeisepunkte fuer Tests (im Nachtlauf verbietet sie der Pipeline-Vertrag):
 *   FETCH_ATTRAPPE              JSON { "<url>": Antwort | [Antwort je Versuch] },
 *                               Antwort = { "status", "body" }; fehlt sie: Netzfehler
 *   ERREICHBARKEIT_ZERTIFIKAT   Ablaufdatum statt der TLS-Abfrage; "fehler" = scheitert
 *   ERREICHBARKEIT_PAUSE_MS     Pause zwischen den Versuchen
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { connect } from "node:tls";
import { apiUrl } from "../public/js/api-basis.js";

const { SITE_URL } = createRequire(import.meta.url)("../functions/src/domains.js");

const VERSUCHE = 3;
const PAUSE_MS = Number(process.env.ERREICHBARKEIT_PAUSE_MS || 8 * 60_000);
const GEDULD_MS = 20_000;
export const ZERTIFIKAT_MIN_TAGE = 14;
/* Woran unsere Startseite zu erkennen ist: das eigene Programm und die
   Foto-Auswahl. Der Test haelt beide gegen public/index.html. */
export const MERKMALE = [/<script[^>]+src="[^"]*app\.js/, /<input[^>]+type="file"/];

if (process.env.FETCH_ATTRAPPE) {
  const karte = JSON.parse(readFileSync(process.env.FETCH_ATTRAPPE, "utf8"));
  const zaehler = {};
  globalThis.fetch = async (url) => {
    const n = (zaehler[url] = (zaehler[url] || 0) + 1);
    const wert = Array.isArray(karte[url]) ? karte[url][n - 1] : karte[url];
    if (!wert) throw new Error(`Attrappe: ${url} nicht erreichbar`);
    const text = typeof wert.body === "string" ? wert.body : JSON.stringify(wert.body);
    return { status: wert.status || 200, text: async () => text };
  };
}

/** Holt eine Adresse; Weiterleitungen zaehlen nicht als Antwort. */
async function hole(url) {
  const antwort = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(GEDULD_MS) });
  if (antwort.status !== 200) throw new Error(`antwortet mit ${antwort.status} statt 200`);
  return antwort.text();
}

/** Der Verbindungsfehler, bei einem abgelaufenen Zertifikat in Klartext. */
export const zertifikatFehler = (err) =>
  err.code === "CERT_HAS_EXPIRED" ? new Error("Zertifikat ist abgelaufen") : err;

/** Ablaufdatum des ausgelieferten Zertifikats. Ein abgelaufenes oder fremdes
 *  Zertifikat bricht die Verbindung ab; der Grund steht dann in der Meldung. */
export function zertifikatAblauf(host, port = 443) {
  if (process.env.ERREICHBARKEIT_ZERTIFIKAT) {
    const wert = process.env.ERREICHBARKEIT_ZERTIFIKAT;
    return wert === "fehler"
      ? Promise.reject(new Error("Attrappe: keine Verbindung"))
      : Promise.resolve(new Date(wert));
  }
  return new Promise((fertig, scheitert) => {
    const leitung = connect({ host, port, servername: host }, () => {
      const ablauf = new Date(leitung.getPeerCertificate().valid_to);
      leitung.end();
      fertig(ablauf);
    });
    leitung.setTimeout(GEDULD_MS, () => leitung.destroy(new Error("keine Antwort")));
    leitung.on("error", (err) => scheitert(zertifikatFehler(err)));
  });
}

async function pruefeSeite() {
  const seite = await hole(`${SITE_URL}/`);
  if (!MERKMALE.every((m) => m.test(seite))) throw new Error("antwortet, aber nicht mit unserer Seite");
  return "antwortet mit 200 und dem erwarteten Inhalt";
}

async function pruefeZertifikat() {
  const ablauf = await zertifikatAblauf(new URL(SITE_URL).hostname);
  const tage = (ablauf.getTime() - Date.now()) / 86_400_000;
  if (Number.isNaN(tage)) throw new Error("Ablaufdatum nicht lesbar");
  const text = `gilt noch ${tage.toFixed(1)} Tage (verlangt: mindestens ${ZERTIFIKAT_MIN_TAGE})`;
  if (tage < ZERTIFIKAT_MIN_TAGE) throw new Error(text);
  return text;
}

async function pruefeWartungsmodus() {
  const hostname = new URL(SITE_URL).hostname;
  const daten = JSON.parse(await hole(new URL(apiUrl("/api/stats", hostname), SITE_URL).href));
  if (daten.maintenance?.enabled === true) throw new Error("ist AN — Besucher koennen nichts hochladen");
  if (daten.maintenance?.enabled !== false) throw new Error("nicht ablesbar (Feld maintenance fehlt)");
  return "aus, die Statistik-Schnittstelle antwortet";
}

async function versuch() {
  let mangel = 0;
  for (const [name, pruefung] of [
    ["Startseite", pruefeSeite],
    ["Zertifikat", pruefeZertifikat],
    ["Wartungsmodus", pruefeWartungsmodus],
  ]) {
    try {
      console.log(`  OK     ${name}: ${await pruefung()}`);
    } catch (fehler) {
      mangel++;
      const grund = fehler.cause?.code ? ` (${fehler.cause.code})` : "";
      console.log(`  FEHLT  ${name}: ${fehler.message}${grund}`);
    }
  }
  return mangel === 0;
}

async function haupt() {
  console.log(`Erreichbarkeit von ${SITE_URL}`);
  for (let n = 1; n <= VERSUCHE; n++) {
    console.log(`Versuch ${n} von ${VERSUCHE}`);
    if (await versuch()) {
      console.log("ERGEBNIS: Website erreichbar, Zertifikat gueltig, Wartungsmodus aus.");
      return 0;
    }
    if (n < VERSUCHE) await new Promise((weiter) => setTimeout(weiter, PAUSE_MS));
  }
  console.log(
    `::error::${SITE_URL} ist nach ${VERSUCHE} Versuchen nicht in Ordnung. Was tun: docs/RUNBOOK.md, Nachtlauf rot.`
  );
  return 1;
}

if (process.argv[1]?.endsWith("pruefe-erreichbarkeit.mjs")) {
  haupt().then(
    (wert) => (process.exitCode = wert),
    (fehler) => {
      console.error(`Pruefung nicht durchfuehrbar: ${fehler.stack}`);
      process.exitCode = 2;
    }
  );
}
