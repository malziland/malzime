/* Was die Seite beim Start und beim Wechsel zum Beispielbild verdrahtet
   (Schluss-Audit 22.12.2026): Jede dieser Zeilen liess sich loeschen, ohne dass
   ein Modultest rot wurde. */
import { describe, it, expect, vi, afterEach } from "vitest";
import { ladeSeite, foto, exifMitDurchgereichtenBytes } from "./ganze-seite.js";
vi.mock("../js/exif.js", (original) => exifMitDurchgereichtenBytes(original));

let seite;
afterEach(() => {
  if (seite) seite.ende();
  seite = null;
  delete navigator.serviceWorker;
  vi.restoreAllMocks();
});

describe("Seitenstart", () => {
  it("die Absturz-Wache laeuft und kennt die letzte Phase", async () => {
    seite = await ladeSeite();
    expect(sessionStorage.getItem("malzime.sauberBeendet")).toBe("0");
    expect(sessionStorage.getItem("malzime.letztePhase")).toBeTruthy();
  });

  it("der Ausweichweg fuer unlesbare Fotos wird angemeldet", async () => {
    const register = vi.fn(() => new Promise(() => {}));
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: { register, addEventListener() {}, removeEventListener() {}, getRegistrations: async () => [] },
    });
    seite = await ladeSeite();
    await vi.waitFor(() => expect(register).toHaveBeenCalled());
    expect(String(register.mock.calls[0][0])).toContain("foto-helfer-sw.js");
  });

  it("das Tippen auf die Fotoauswahl leert die vorige Wahl", async () => {
    seite = await ladeSeite();
    const feld = seite.$("fileInput");
    const gesetzt = [];
    Object.defineProperty(feld, "value", {
      configurable: true,
      get: () => "x",
      set(w) {
        gesetzt.push(w);
      },
    });
    feld.addEventListener("click", (e) => e.preventDefault());
    feld.click();
    expect(gesetzt).toEqual([""]);
  });
});

it("Beispielbild gewaehlt: Die Ortsabfrage des vorigen Fotos bricht ab", async () => {
  seite = await ladeSeite();
  seite.waehle(foto("x"));
  await vi.waitFor(() => expect(seite.uploads()).toHaveLength(1), { timeout: 5000 });
  const ortsabfrage = new AbortController();
  seite.state.geocodeAbortController = ortsabfrage;
  seite.state.pendingGeocode = Promise.resolve("Adresse des vorigen Fotos");
  document.querySelector("[data-demo]").click();
  await vi.waitFor(() => expect(ortsabfrage.signal.aborted).toBe(true));
  expect(seite.state.geocodeAbortController).toBeNull();
  expect(seite.state.pendingGeocode).toBeNull();
});

describe("wo der Sprachumschalter sitzt", () => {
  const baue = async (html) => {
    vi.resetModules();
    document.body.innerHTML = `<main id="main">${html}</main>`;
    (await import("../js/sprachumschalter.js")).initSprachumschalter({});
    return document.querySelector(".sprachwahl");
  };

  it("Kopfzeile mit Wortmarke steht schon da: hinein, keine zweite Zeile", async () => {
    const wahl = await baue('<div class="seiten-kopfzeile"><a class="wortmarke">malziME</a></div>');
    expect(wahl.parentNode.className).toBe("seiten-kopfzeile");
    expect(document.querySelectorAll(".seiten-kopfzeile")).toHaveLength(1);
  });

  it.each([
    ["Wortmarke", '<a class="wortmarke">malziME</a><h1>x</h1>', ".wortmarke"],
    ["Rubrik", '<p class="page-eyebrow">Statistik</p><h1>x</h1>', ".page-eyebrow"],
  ])("%s ohne Kopfzeile: beide in eine neue, vor der Ueberschrift", async (_name, html, neben) => {
    const wahl = await baue(html);
    const zeile = document.querySelector("#main > .seiten-kopfzeile");
    expect([...zeile.children]).toEqual([document.querySelector(neben), wahl]);
    expect(document.querySelector("#main").firstElementChild).toBe(zeile);
  });

  it("Startseite: ganz vorn im Kopfbereich, als Knoepfe ohne Absenden", async () => {
    const wahl = await baue('<header class="hero"><h1>x</h1></header>');
    expect(document.querySelector(".hero").firstChild).toBe(wahl);
    expect([...wahl.querySelectorAll("button")].map((b) => b.type)).toEqual(["button", "button"]);
  });
});
