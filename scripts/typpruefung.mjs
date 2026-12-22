#!/usr/bin/env node
/* typpruefung.mjs — passt zusammen, was die Programmdateien einander geben?

   Aufruf:  node scripts/typpruefung.mjs browser|server [--wurzel <Ordner>]

   TypeScript laeuft hier NUR als Pruefer (`tsc` mit `noEmit` und `checkJs`):
   Die Typen stehen als Kommentare in den JavaScript-Dateien, gemeinsame Formen
   unter scripts/typen und functions/scripts/typen. Ausgeliefert wird davon
   nichts, umgewandelt auch nichts.

   Geprueft wird JEDE Programmdatei unter public/ bzw. functions/src, auch jede
   neue. Ausgenommen ist nur, was in scripts/typen/ungeprueft.json steht; die
   Liste darf nur kuerzer werden (public/__tests__/typpruefung.test.js).

   Auch ein Fund:
     - `@ts-ignore` und `@ts-nocheck`; `@ts-expect-error` ohne Begruendung
     - `any`, `*` oder `Function` als Typ — damit waere die Stelle ungeprueft
     - eine Datei der Liste, die keine Fehler mehr hat: streichen

   Rueckgabe: 0 in Ordnung, 1 Funde, 2 nicht messbar (Pruefer fehlt oder
   stuerzt ab, eine Datei wurde nicht gelesen). Nicht messbar ist NICHT gruen. */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

/* Je Seite: wo `typescript` installiert ist, welche Einstellungen gelten und
   welche Ordner Programmdateien enthalten. Beide Seiten bringen den Pruefer
   selbst mit, weil die Pipeline je Job nur einen Teil installiert. */
const SEITEN = {
  browser: {
    paket: "node_modules/typescript",
    einstellungen: ["scripts/typen/tsconfig.json", "scripts/typen/hilfsdatei/tsconfig.json"],
    ordner: "public",
    ausgenommen: ["public/lib/", "public/__tests__/"],
  },
  server: {
    paket: "functions/node_modules/typescript",
    einstellungen: ["functions/scripts/typen/tsconfig.json"],
    ordner: "functions/src",
    ausgenommen: ["functions/src/__tests__/"],
  },
};
const TYPORDNER = ["scripts/typen", "functions/scripts/typen"];
const LISTE = "scripts/typen/ungeprueft.json";
/* Fremder Code: wird mitgelesen, wenn eine eigene Datei ihn einbindet. */
const FREMD = /^(public\/lib|(functions\/)?node_modules)\//;
const HOECHSTDAUER_MS = 120_000;

class NichtMessbar extends Error {}

function dateienUnter(wurzel, ordner, endung) {
  if (!existsSync(join(wurzel, ordner))) return [];
  return readdirSync(join(wurzel, ordner), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && endung.test(e.name))
    .map((e) => relative(wurzel, join(e.parentPath, e.name)).split(sep).join("/"))
    .sort();
}

/** Ein Lauf von `tsc`: gelesene Dateien und Funde, Pfade ab der Wurzel. */
function laufe(wurzel, paket, einstellung) {
  const tsc = join(wurzel, paket, "bin", "tsc");
  if (!existsSync(tsc)) throw new NichtMessbar(`${paket} fehlt — erst "npm ci" ausfuehren`);
  const lauf = spawnSync(process.execPath, [tsc, "-p", einstellung, "--pretty", "false", "--listFiles"], {
    cwd: wurzel,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: HOECHSTDAUER_MS,
  });
  if (lauf.error || lauf.signal) throw new NichtMessbar(`tsc brach ab: ${lauf.error?.message ?? lauf.signal}`);
  const gelesen = new Set();
  const funde = [];
  const abWurzel = (pfad) => relative(wurzel, resolve(wurzel, pfad)).split(sep).join("/");
  for (const zeile of lauf.stdout.split("\n")) {
    const fund = /^(\S.*?)\((\d+),\d+\): error (TS\d+): (.*)$/.exec(zeile);
    if (fund) funde.push({ datei: abWurzel(fund[1]), zeile: Number(fund[2]), text: `${fund[3]} ${fund[4]}` });
    else if (/^error TS\d+:/.test(zeile)) throw new NichtMessbar(`${einstellung}: ${zeile}`);
    else if (/^\/|^[A-Z]:[\\/]/.test(zeile)) gelesen.add(abWurzel(zeile.trim()));
  }
  if (lauf.status !== 0 && funde.length === 0)
    throw new NichtMessbar(`tsc endete mit ${lauf.status}, ohne einen Fund zu nennen: ${lauf.stderr.slice(0, 300)}`);
  return { gelesen, funde };
}

const zeileVon = (text, stelle) => text.slice(0, stelle).split("\n").length;

/** Die Klammer `{…}` ab `stelle`, auch mit weiteren Klammern darin. */
function geklammert(text, stelle) {
  let tiefe = 0;
  for (let i = stelle; i < text.length; i++) {
    if (text[i] === "{") tiefe++;
    else if (text[i] === "}" && --tiefe === 0) return text.slice(stelle + 1, i);
  }
  return text.slice(stelle + 1);
}

/** Typangaben, die nichts pruefen. Texte in Anfuehrungszeichen und die Sterne am
    Zeilenanfang eines Kommentars zaehlen nicht. */
function istAusweichtyp(typ) {
  const ohneText = typ.replace(/\n[ \t]*\*(?=\s)/g, "\n").replace(/"[^"]*"|'[^']*'|\/\*[\s\S]*?\*\/|\/\/.*/g, "");
  return (
    /(?<![\w$]|[\w$]\.)(any|Function|function(?!\s*\(|\s+\w))(?![\w$]|\??:)/.test(ohneText) ||
    /^\s*(\.\.\.|[!?])*\s*[*?]\s*=?\s*$|[<|(,:]\s*\*|\*\s*[|>\]]/.test(ohneText)
  );
}

/** `@ts-ignore` und Verwandte gelten in jeder Schreibweise und an jeder Stelle:
    TypeScript liest sie auch gross geschrieben und mitten im Kommentar. */
function abschalter(text) {
  const funde = [];
  for (const t of text.matchAll(/@ts-(ignore|nocheck)\b/gi))
    funde.push({ zeile: zeileVon(text, t.index), text: `${t[0]} schaltet den Pruefer ab — nicht erlaubt` });
  for (const t of text.matchAll(/@ts-expect-error\b([^\n]*)/gi))
    if (t[1].replace(/[^\p{L}]/gu, "").length < 10)
      funde.push({
        zeile: zeileVon(text, t.index),
        text: "@ts-expect-error ohne Begruendung (dahinter, in derselben Zeile)",
      });
  return funde;
}

/** Auswege in einer JavaScript-Datei. Geprueft wird jede Marke mit einer Klammer
    dahinter, dazu die zwei, die TypeScript auch ohne Klammer liest. */
export function auswege(text) {
  const funde = abschalter(text);
  const melde = (stelle, typ) =>
    funde.push({
      zeile: zeileVon(text, stelle),
      text: `Typ {${typ.trim().slice(0, 60)}} prueft nichts — genauer angeben`,
    });
  for (const { 0: block, index } of text.matchAll(/\/\*\*[\s\S]*?\*\//g)) {
    for (const t of block.matchAll(/@\w+\s*(?=\{)/g)) {
      const typ = geklammert(block, t.index + t[0].length);
      if (istAusweichtyp(typ)) melde(index + t.index, typ);
    }
    for (const t of block.matchAll(/@(?:type\s+(?!\{)([^\n]*?)(?=\*\/|\n)|template\s+[^\n[]*(\[[^\n]*\]))/g)) {
      const typ = t[1] ?? t[2];
      if (istAusweichtyp(typ)) melde(index + t.index, typ);
    }
  }
  return funde;
}

/** Dasselbe in einer Typdatei (.d.ts); Kommentare zaehlen dort nicht. */
export function auswegeInTypdatei(text) {
  const ohneKommentar = text
    .replace(/\/\*[\s\S]*?\*\//g, (k) => k.replace(/[^\n]/g, ""))
    .replace(/(^|\s)\/\/[^\n]*/g, "$1");
  const typen = ohneKommentar
    .split("\n")
    .flatMap((zeile, i) => (istAusweichtyp(zeile) ? [{ zeile: i + 1, text: `"${zeile.trim()}" prueft nichts` }] : []));
  return [...abschalter(text), ...typen];
}

/** Die Liste der ungeprueften Dateien. Unlesbar heisst: nicht messbar. */
function liesListe(wurzel) {
  let liste;
  try {
    liste = JSON.parse(readFileSync(join(wurzel, LISTE), "utf8"));
  } catch (err) {
    throw new NichtMessbar(`${LISTE} ist nicht lesbar: ${err.message}`);
  }
  if (!Array.isArray(liste) || liste.some((d) => typeof d !== "string"))
    throw new NichtMessbar(`${LISTE} ist keine Liste von Dateinamen`);
  return liste;
}

/** Prueft eine Seite; wirft NichtMessbar, wenn die Messung selbst scheitert. */
export function pruefeSeite(name, ort) {
  const wurzel = realpathSync(ort);
  const seite = SEITEN[name];
  const programm = dateienUnter(wurzel, seite.ordner, /\.(js|mjs|cjs)$/).filter(
    (d) => !seite.ausgenommen.some((a) => d.startsWith(a))
  );
  if (programm.length === 0) throw new NichtMessbar(`keine Programmdatei unter ${seite.ordner}`);
  const liste = liesListe(wurzel).filter((d) => d.startsWith(`${seite.ordner}/`));

  const laeufe = seite.einstellungen.map((e) => laufe(wurzel, seite.paket, e));
  const ungelesen = programm.filter((d) => !laeufe.some((l) => l.gelesen.has(d)));
  if (ungelesen.length) throw new NichtMessbar(`nicht gelesen: ${ungelesen.join(", ")}`);

  const typfehler = laeufe.flatMap((l) => l.funde).filter((f) => !FREMD.test(f.datei));
  const funde = typfehler.filter((f) => !liste.includes(f.datei));
  for (const datei of liste)
    if (!typfehler.some((f) => f.datei === datei))
      funde.push({ datei: LISTE, zeile: 1, text: `${datei} hat keinen Typfehler (mehr) — aus der Liste streichen` });
  for (const datei of programm.filter((d) => !liste.includes(d)))
    for (const a of auswege(readFileSync(join(wurzel, datei), "utf8"))) funde.push({ datei, ...a });
  for (const datei of TYPORDNER.flatMap((o) => dateienUnter(wurzel, o, /\.d\.ts$/)))
    for (const a of auswegeInTypdatei(readFileSync(join(wurzel, datei), "utf8"))) funde.push({ datei, ...a });
  return { geprueft: programm.length - liste.length, liste, funde };
}

function hauptprogramm(argumente) {
  const [name, schalter, ort] = argumente;
  if (!Object.hasOwn(SEITEN, name ?? "") || (schalter && (schalter !== "--wurzel" || !ort))) {
    console.error("Aufruf: node scripts/typpruefung.mjs browser|server [--wurzel <Ordner>]");
    return 2;
  }
  try {
    const { geprueft, liste, funde } = pruefeSeite(name, ort ?? join(dirname(fileURLToPath(import.meta.url)), ".."));
    for (const f of funde) console.error(`${f.datei}:${f.zeile}  ${f.text}`);
    const offen = liste.length ? `, noch ungeprueft: ${liste.join(", ")}` : "";
    console.log(`Typpruefung ${name}: ${geprueft} Dateien geprueft, ${funde.length} Fund(e)${offen}`);
    return funde.length ? 1 : 0;
  } catch (err) {
    if (!(err instanceof NichtMessbar)) throw err;
    console.error(`Typpruefung ${name} NICHT MESSBAR: ${err.message}`);
    return 2;
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)))
  process.exitCode = hauptprogramm(process.argv.slice(2));
