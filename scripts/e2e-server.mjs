/**
 * Testserver fuer die Browser-Tests (playwright.config.js, webServer).
 *
 * Liefert public/ aus — MIT den Kopfzeilen, die Firebase Hosting in der
 * Produktion fuer alle Seiten setzt (firebase.json, Eintrag "source": "**"),
 * allen voran der Sicherheitsrichtlinie (Content-Security-Policy).
 *
 * WARUM MIT KOPFZEILEN (Befund G-19, 30.09.2026): Vorher lief der Testserver
 * ohne jede Kopfzeile. Eine Aenderung, die an der Richtlinie scheitert — etwa
 * ein neuer HEIC-Dekoder, der eval braucht, oder ein Inline-Stil —, waere in
 * allen Browser-Tests gruen gewesen und erst auf der echten Seite aufgefallen.
 * Die Kopfzeilen werden aus firebase.json GELESEN, nicht abgeschrieben: Eine
 * Kopie hier wuerde still auseinanderlaufen.
 *
 * WARUM NODE (19.12.2026): Bis dahin war das ein Python-Skript. Das
 * Playwright-Abbild der Pipeline enthaelt seit Fassung 1.66 kein python3 mehr
 * ("python3: not found", Lauf 50522615322). Node ist ueberall da, wo die Tests
 * laufen. Warteschlange 128 wie zuvor (OPS-2026-08-21-04, 16.09.2026 —
 * Begruendung in playwright.config.js).
 */
import { createReadStream, readFileSync, statSync } from "node:fs";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { lokalLauschen } from "./lokal-lauschen.mjs";

const WURZEL = fileURLToPath(new URL("..", import.meta.url));
const PUBLIC = join(WURZEL, "public");
const PORT = Number(process.argv[2]) || 8081;
const WARTESCHLANGE = 128;

const ARTEN = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".xml": "application/xml",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
  ".pdf": "application/pdf",
};

function kopfzeilenLesen() {
  let eintraege;
  try {
    eintraege = JSON.parse(readFileSync(join(WURZEL, "firebase.json"), "utf8")).hosting.headers;
  } catch (fehler) {
    console.error(`FEHLER: firebase.json nicht lesbar (${fehler.message}) — ohne Kopfzeilen kein Testserver.`);
    process.exit(2);
  }
  const liste = eintraege?.find((e) => e.source === "**")?.headers;
  if (!liste?.some((k) => k.key === "Content-Security-Policy")) {
    console.error('FEHLER: firebase.json hat fuer "**" keine Content-Security-Policy.');
    process.exit(2);
  }
  return liste;
}

/* Datei zum Pfad der Anfrage, oder null. Nie ausserhalb von public/. */
function dateiZu(pfad) {
  let datei;
  try {
    datei = normalize(join(PUBLIC, decodeURIComponent(pfad)));
  } catch {
    return null;
  }
  if (datei.includes("\0") || (datei !== PUBLIC && !datei.startsWith(PUBLIC + sep))) return null;
  let info = statSync(datei, { throwIfNoEntry: false });
  if (info?.isDirectory()) {
    datei = join(datei, "index.html");
    info = statSync(datei, { throwIfNoEntry: false });
  }
  return info?.isFile() ? { datei, info } : null;
}

const KOPFZEILEN = kopfzeilenLesen();

function antworte(anfrage, antwort) {
  for (const { key, value } of KOPFZEILEN) antwort.setHeader(key, value);
  if (anfrage.method !== "GET" && anfrage.method !== "HEAD") {
    antwort.writeHead(501).end();
    return;
  }
  const treffer = dateiZu(anfrage.url.split(/[?#]/)[0]);
  if (!treffer) {
    antwort.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("Nicht gefunden\n");
    return;
  }
  const { datei, info } = treffer;
  const stand = new Date(Math.floor(info.mtimeMs / 1000) * 1000);
  antwort.setHeader("Last-Modified", stand.toUTCString());
  if (Date.parse(anfrage.headers["if-modified-since"] ?? "") >= stand.getTime()) {
    antwort.writeHead(304).end();
    return;
  }
  antwort.writeHead(200, {
    "Content-Type": ARTEN[extname(datei).toLowerCase()] ?? "application/octet-stream",
    "Content-Length": info.size,
  });
  if (anfrage.method === "HEAD") antwort.end();
  else
    createReadStream(datei)
      .on("error", () => antwort.destroy())
      .pipe(antwort);
}

/* Nur auf diesem Rechner (K-K01, 21.12.2026). */
await lokalLauschen(antworte, PORT, WARTESCHLANGE);
