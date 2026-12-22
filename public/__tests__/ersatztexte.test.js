/* Kommt die Sprachdatei nicht, liest das Kind die Ersatztexte aus der Seite,
   nie ein Kuerzel wie „error.networkError“ (Schluss-Audit 22.12.2026, S1-K01). */
import { describe, it, expect, vi, afterEach } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { ladeSeite, foto, antwort, ergebnis, exifMitDurchgereichtenBytes, TEXTE } from "./ganze-seite.js";

vi.mock("../js/exif.js", (original) => exifMitDurchgereichtenBytes(original));
vi.setConfig({ testTimeout: 20000 });
const PUBLIC = join(dirname(fileURLToPath(import.meta.url)), "..");
const KUERZEL = /\b(error|blocked|scan|queue|live|preview)\.[a-zA-Z]+/;
let seite;
afterEach(() => {
  if (seite) seite.ende();
  seite = null;
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const vor = (ms) => vi.advanceTimersByTimeAsync(ms);

function ersatz() {
  const dok = new window.DOMParser().parseFromString(readFileSync(join(PUBLIC, "index.html"), "utf8"), "text/html");
  const alle = [...dok.getElementById("ersatzTexte").content.children];
  return Object.fromEntries(alle.map((el) => [el.dataset.ersatz, el.textContent.trim().replace(/\s+/g, " ")]));
}

describe("die Texte in der Seite", () => {
  it("sind wortgleich mit de.json", () => {
    const texte = ersatz();
    expect(Object.keys(texte).length).toBeGreaterThan(20);
    for (const [schluessel, text] of Object.entries(texte))
      expect([schluessel, text]).toEqual([schluessel, TEXTE.de[schluessel]]);
  });

  it("decken jede Fehlermeldung und jede Sperr-Meldung ab", () => {
    const texte = ersatz();
    const noetig = Object.keys(TEXTE.de).filter((s) => /^(error|blocked)\./.test(s));
    expect(noetig.filter((s) => !(s in texte))).toEqual([]);
  });

  it("decken Warteschlange, Live-Anzeige, Limit und Wartung ab", () => {
    const texte = ersatz();
    const ohne = ["live.warten", "maintenance.title", "maintenance.button"]; /* stehen fest in der Seite */
    const noetig = Object.keys(TEXTE.de).filter((s) =>
      /^(queue|live|groups|maintenance|limit\.countdown|scan\.sr|facts|sprache\.ladefehler)/.test(s)
    );
    expect(noetig.length).toBeGreaterThan(12);
    expect(noetig.filter((s) => !(s in texte) && !ohne.includes(s))).toEqual([]);
  });

  it("decken jeden Text ab, den der Hochlade-Weg setzt", () => {
    const texte = ersatz();
    const module = readdirSync(join(PUBLIC, "js")).filter((n) => /^(api|einreich|einreih|foto-|sichtbare)/.test(n));
    const code = module.map((n) => readFileSync(join(PUBLIC, "js", n), "utf8")).join("\n");
    const benutzt = [...code.matchAll(/\bt\("([a-zA-Z.]+)"/g)].map((m) => m[1]);
    expect(benutzt.length).toBeGreaterThan(10);
    expect(benutzt.filter((s) => !(s in texte))).toEqual([]);
  });
});

it("Netz ganz weg: verstaendliche Meldung auf Deutsch; mit dem Netz kommt sie auf Englisch", async () => {
  let netz = false;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const laden = ladeSeite((u) =>
    !netz && (u.includes("/locales/en") || u.includes("/api/"))
      ? Promise.reject(new TypeError("Failed to fetch"))
      : undefined
  );
  let da = false;
  laden.then(() => (da = true));
  while (!da) await vor(50);
  seite = await laden;
  seite.waehle(foto("x"));
  const gesehen = new Set();
  for (let i = 0; i < 40; i++) {
    await vor(500);
    gesehen.add(seite.$("scanText").textContent);
    gesehen.add(seite.$("status").textContent);
  }
  const alles = [...gesehen].join("\n");
  expect(alles).toContain(TEXTE.de["scan.verbindungWackelt"]);
  expect(alles).toContain(TEXTE.de["error.networkError"]);
  expect(alles).not.toMatch(KUERZEL);

  /* Auch ein Ersatztext ohne eigenen Merker wird uebersetzt, sogar ein in der
     Seite umbrochener. */
  const probe = document.body.appendChild(document.createElement("p"));
  probe.textContent = TEXTE.de["error.readFailed"];

  netz = true;
  window.dispatchEvent(new Event("online"));
  await vor(500);
  expect(seite.$("status").textContent).toContain(TEXTE.en["error.networkError"]);
  expect(probe.textContent).toBe(TEXTE.en["error.readFailed"]);
  expect(document.body.textContent).not.toContain(TEXTE.de["scan.verbindungWackelt"]);
});

/* Nachpruefung 22.12.2026, N2-K01 */
it("Sprachdatei fehlt, der Server antwortet: Vor dem Profil wird sie geholt, kein Kuerzel darin", async () => {
  let da = false;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  let datei = false;
  const laden = ladeSeite((u) => {
    if (u.includes("/locales/en")) return datei ? undefined : antwort({}, 404);
    if (!u.includes("/api/job-status")) return undefined;
    datei = true; /* ab jetzt ist die Sprachdatei wieder erreichbar */
    return antwort({ status: "done", result: ergebnis("Du magst Rad fahren.") });
  });
  laden.then(() => (da = true));
  while (!da) await vor(50);
  seite = await laden;
  seite.waehle(foto("x"));
  for (let i = 0; i < 40 && !document.querySelector(".verdict-text"); i++) await vor(250);
  expect(document.querySelector(".verdict-text")).not.toBeNull();
  expect(seite.$("facts").textContent).toContain(TEXTE.en["groups.identity"]);
  expect(document.querySelector("main").textContent).not.toMatch(/\b(verdict|dv|rc|groups|facts)\.[a-zA-Z]+/);
});

/* Schlusspruefung 22.12.2026, N3-K07 */
it("die Sprachdatei haengt: Das Profil erscheint trotzdem nach wenigen Sekunden", async () => {
  let da = false;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const laden = ladeSeite((u) => {
    if (u.includes("/locales/en")) return new Promise(() => {});
    if (!u.includes("/api/job-status")) return undefined;
    return antwort({ status: "done", result: ergebnis("Du magst Rad fahren.") });
  });
  laden.then(() => (da = true));
  while (!da) await vor(500);
  seite = await laden;
  seite.waehle(foto("x"));
  await vor(8000);
  expect(document.querySelector(".verdict-text")?.textContent).toContain("Rad fahren");
});

it("inzwischen eine andere Sprache gewaehlt: Die nachgeholte Datei gilt nicht mehr", async () => {
  let ausliefern = null;
  let fertig = false;
  let da = false;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const laden = ladeSeite((u) => {
    if (u.includes("/locales/en")) {
      return fertig ? new Promise((f) => (ausliefern = () => f(antwort(TEXTE.en)))) : antwort({}, 404);
    }
    return undefined;
  });
  laden.then(() => (da = true));
  while (!da) await vor(50);
  seite = await laden;
  const { texteAbwarten, setLanguage, t } = await import("../js/i18n.js");
  fertig = true;
  const wartet = texteAbwarten();
  await vor(10);
  expect(await setLanguage("de")).toBe(true);
  ausliefern();
  await wartet;
  expect(document.documentElement.lang).toBe("de");
  expect(t("verdict.title")).toBe(TEXTE.de["verdict.title"]);
  /* Geladene Texte werden nicht noch einmal geholt. */
  const vorher = seite.aufrufe.length;
  await texteAbwarten();
  expect(seite.aufrufe.length).toBe(vorher);
});

it("die Seite schaltet beim Start die Absturz-Wache ein", async () => {
  sessionStorage.clear();
  seite = await ladeSeite();
  expect(Object.keys(sessionStorage).some((k) => /start|absturz|phase/i.test(k))).toBe(true);
});
