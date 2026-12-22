/* Was die Seite beim Start und beim Wechsel zum Beispielbild verdrahtet
   (Schluss-Audit 22.12.2026): Jede dieser Zeilen liess sich loeschen, ohne dass
   ein Modultest rot wurde. */
import { describe, it, expect, vi, afterEach } from "vitest";
import { ladeSeite, foto, antwort, ergebnis, TEXTE, exifMitDurchgereichtenBytes } from "./ganze-seite.js";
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

describe("die Antwort beim Seitenstart", () => {
  const mitStats = (stats) => ladeSeite((u) => (u.includes("/api/stats") ? antwort(stats) : undefined));

  it("Wartung an: Das Fenster zeigt die Nachricht", async () => {
    seite = await mitStats({ maintenance: { enabled: true, message: "Kurze Pause bis 10 Uhr" } });
    await vi.waitFor(() => expect(seite.$("maintenanceModal").classList.contains("active")).toBe(true));
    expect(seite.$("maintenanceMessage").textContent).toBe("Kurze Pause bis 10 Uhr");
    expect(seite.$("limitBanner").classList.contains("active")).toBe(false);
  });

  it("Stundenlimit erreicht: Der Hinweis zaehlt, und die Zahlen bleiben fuer den Vergleich da", async () => {
    const stats = { current: { limitActive: true, retryAfterSeconds: 90 } };
    seite = await mitStats(stats);
    await vi.waitFor(() => expect(seite.$("limitBanner").classList.contains("active")).toBe(true));
    expect(seite.$("limitCountdown").textContent).toContain("1:");
    expect(seite.state.statsDaten).toEqual(stats);
  });
});

it("die Fotowahl haelt den Bildschirm wach und schaltet den Ton frei, beides noch in der Geste", async () => {
  let auswahlDabei = null;
  const request = vi.fn(async () => {
    auswahlDabei ??= seite.state.auswahlNr;
    return { addEventListener() {}, release: async () => {} };
  });
  Object.defineProperty(navigator, "wakeLock", { configurable: true, value: { request } });
  const ton = vi.fn();
  vi.stubGlobal("AudioContext", ton);
  try {
    seite = await ladeSeite();
    seite.waehle(foto("x"));
    await vi.waitFor(() => expect(request).toHaveBeenCalledWith("screen"));
    expect(ton).toHaveBeenCalled();
    /* Als Allererstes, noch bevor die Auswahl zaehlt: Spaeter erlaubt iOS es nicht mehr. */
    expect(auswahlDabei).toBe(0);
  } finally {
    delete navigator.wakeLock;
    vi.unstubAllGlobals();
  }
});

it("nach dem Neuladen ohne Foto: Der Sprachwechsel sagt es und vergisst den alten Auftrag", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {}); /* jsdom kann nicht neu laden */
  seite = await ladeSeite((u) => {
    if (u.includes("manifest.json")) {
      sessionStorage.setItem("malzime.queueJobId", "ALT");
      sessionStorage.setItem("malzime.queueResultToken", "ticket");
    }
    return u.includes("/api/job-status") ? antwort({ status: "done", result: ergebnis("PROFIL") }) : undefined;
  });
  await vi.waitFor(() => expect(document.querySelector(".verdict-text")).not.toBeNull());
  document.querySelector('.sprach-knopf[data-lang="de"]').click();
  const fenster = document.querySelector(".sw-modal--fertig");
  expect(fenster.querySelector("p").dataset.swKeyHtml).toBe("sprache.fertig.textOhneBild");
  sessionStorage.setItem("malzime.queueJobId", "ALT");
  fenster.querySelector(".sw-knopf--wechseln").click();
  await vi.waitFor(() => expect(sessionStorage.getItem("malzime.queueJobId")).toBeNull());
  expect(seite.uploads()).toHaveLength(0);
});

it("eine Fehlermeldung ohne Netz geht raus, sobald es wieder da ist", async () => {
  let netz = false;
  seite = await ladeSeite((u) =>
    u.includes("/api/errors") && !netz ? Promise.reject(new TypeError("Failed to fetch")) : undefined
  );
  const { logClientError } = await import("../js/error-logger.js");
  await logClientError(new Error("x"), { phase: "sprachdatei" });
  await new Promise((fertig) => setTimeout(fertig, 50));
  const vorher = seite.meldungen().length;
  netz = true;
  window.dispatchEvent(new Event("online"));
  await vi.waitFor(() => expect(seite.meldungen().length).toBeGreaterThan(vorher));
});

it("nach einem Neuladen holt die Seite das offene Ergebnis von selbst ab", async () => {
  seite = await ladeSeite((u) => {
    /* Der gemerkte Auftrag liegt schon da, bevor die Seite ihn sucht. */
    if (u.includes("manifest.json")) {
      sessionStorage.setItem("malzime.queueJobId", "ALT");
      sessionStorage.setItem("malzime.queueResultToken", "ticket");
    }
    return undefined;
  });
  await vi.waitFor(() =>
    expect(seite.aufrufe.some((a) => a.u.includes("job-status") && a.u.includes("ALT"))).toBe(true)
  );
});

it("zwei Beispielbilder kurz hintereinander: Nur das zweite wird gezeigt und analysiert", async () => {
  let erstesDa;
  seite = await ladeSeite((u) => {
    if (!u.includes("/img/demo/") || erstesDa) return undefined;
    return new Promise((fertig) => {
      erstesDa = () => fertig(antwort(new Blob(["ERSTES"], { type: "image/jpeg" })));
    });
  });
  const [eins, zwei] = document.querySelectorAll(".demo-thumb[data-demo]");
  eins.click();
  await vi.waitFor(() => expect(erstesDa).toBeTypeOf("function"));
  zwei.click();
  await vi.waitFor(() => expect(seite.uploads()).toHaveLength(1), { timeout: 5000 });
  const datei = seite.state.lastFile;
  const bild = seite.$("imagePreview").querySelector("img");
  expect(bild.getAttribute("src")).toBe("blob:test");
  expect(bild.alt).toBe(TEXTE.en["preview.alt"]);
  erstesDa();
  await new Promise((fertig) => setTimeout(fertig, 100));
  expect(seite.state.lastFile).toBe(datei);
  expect(seite.uploads()).toHaveLength(1);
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
    const knoepfe = [...wahl.querySelectorAll("button")];
    expect(knoepfe.map((b) => b.type)).toEqual(["button", "button"]);
    expect(knoepfe.map((b) => b.textContent)).toEqual(["DE", "EN"]);
    /* Safari erreicht Knoepfe nur mit ausdruecklichem tabindex (BUG-2026-08-17-08). */
    expect(knoepfe.map((b) => b.getAttribute("tabindex"))).toEqual(["0", "0"]);
    expect(wahl.querySelector(".sprach-schieber").getAttribute("aria-hidden")).toBe("true");
  });

  it("die Rueckfragen sind mit Tastatur und Vorleseprogramm bedienbar", async () => {
    await baue('<header class="hero"><h1>x</h1></header>');
    const fenster = [...document.querySelectorAll(".sw-modal")];
    expect(fenster.length).toBeGreaterThan(1);
    expect(new Set(fenster.map((f) => f.id)).size).toBe(fenster.length);
    for (const f of fenster) {
      expect(f.closest(".sw-grund").hidden).toBe(true);
      expect(f.getAttribute("role")).toBe("dialog");
      expect(f.getAttribute("aria-modal")).toBe("true");
      expect(f.querySelector(`#${f.getAttribute("aria-labelledby")}`).tagName).toBe("H2");
      const knoepfe = [...f.querySelectorAll("button")];
      expect(knoepfe).toHaveLength(3);
      for (const k of knoepfe) expect([k.type, k.getAttribute("tabindex")]).toEqual(["button", "0"]);
      expect(f.querySelector(".sw-schliessen span").getAttribute("aria-hidden")).toBe("true");
    }
  });
});
