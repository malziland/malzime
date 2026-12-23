/**
 * Welche Dateien liegen unter public/? Fuer die zwei lokalen Server
 * (vorschau.mjs, e2e-server.mjs).
 *
 * Der Pfad einer Anfrage wird NACHGESCHLAGEN, nie in einen Dateipfad eingesetzt:
 * Was nicht in der Liste steht, gibt es nicht. Damit kann keine Anfrage etwas
 * ausserhalb von public/ erreichen (K-K01, 21.12.2026; CodeQL js/path-injection).
 */
import { existsSync, readdirSync } from "node:fs";
import { join, sep } from "node:path";

/** @param {string} wurzel
 * @returns {(pfad: string) => string|null} Adresse ("/js/app.js") -> Datei */
export function verzeichnis(wurzel) {
  let liste = new Map();
  const lesen = () => {
    liste = new Map(
      readdirSync(wurzel, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => join(e.parentPath, e.name))
        .map((datei) => [datei.slice(wurzel.length).split(sep).join("/"), datei])
    );
  };
  lesen();
  return (pfad) => {
    /* Seit dem Start neu oder geloescht (Zweigwechsel)? Einmal nachlesen. */
    const bekannt = liste.get(pfad);
    if (!bekannt || !existsSync(bekannt)) lesen();
    return liste.get(pfad) ?? null;
  };
}
