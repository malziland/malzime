/* Rueckfrage beim Sprachwechsel, Ablegen, zweites Foto — auf der ganzen Seite.
   Die Browser-Tests decken das ab; hier faellt ein Ausbau schon in Sekunden auf
   (Schluss-Audit 22.12.2026). */
import { describe, it, expect, vi, afterEach } from "vitest";
import { ladeSeite, foto, antwort, ergebnis, TEXTE, exifMitDurchgereichtenBytes } from "./ganze-seite.js";
vi.mock("../js/exif.js", (original) => exifMitDurchgereichtenBytes(original));

let seite;
afterEach(() => {
  if (seite) seite.ende();
  seite = null;
  vi.restoreAllMocks();
});
const bald = (pruefung) => vi.waitFor(pruefung, { timeout: 5000 });
const sprache = (s) => document.querySelector(`.sprach-knopf[data-lang="${s}"]`);
const taste = (key, extra = {}) => {
  const e = new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...extra });
  document.dispatchEvent(e);
  return e;
};

describe("Rueckfrage beim Sprachwechsel", () => {
  const mitProfil = async () => {
    seite = await ladeSeite((u) =>
      u.includes("/api/job-status") ? antwort({ status: "done", result: ergebnis("PROFIL") }) : undefined
    );
    seite.waehle(foto("x"));
    await bald(() => expect(document.querySelector(".verdict-text")).not.toBeNull());
    await bald(() => expect(seite.state.isAnalyzing).toBe(false));
  };
  const fenster = () => document.querySelector(".sw-modal--fertig").closest(".sw-grund");
  const oeffne = async () => {
    sprache("de").click();
    await bald(() => expect(fenster().classList.contains("sichtbar")).toBe(true));
    expect(fenster().hidden).toBe(false);
    return fenster();
  };
  const zu = async () => {
    expect(fenster().classList.contains("sichtbar")).toBe(false);
    await bald(() => expect(fenster().hidden).toBe(true));
    await bald(() => expect(document.activeElement).toBe(sprache("de")));
    expect(document.querySelector("main").hasAttribute("inert")).toBe(false);
    expect(document.documentElement.lang).toBe("en");
  };

  it("Escape, das Kreuz, „bleiben“ und ein Klick daneben schliessen sie; nichts wechselt", async () => {
    await mitProfil();
    const wege = [
      () => taste("Escape"),
      (g) => g.querySelector(".sw-schliessen").click(),
      (g) => g.querySelector(".sw-knopf--bleiben").click(),
      (g) => g.click(),
    ];
    for (const weg of wege) {
      const g = await oeffne();
      expect(document.querySelector("main").hasAttribute("inert")).toBe(true);
      expect(g.hasAttribute("inert")).toBe(false);
      expect(g.querySelector(".sw-schliessen").getAttribute("aria-label")).toBe(TEXTE.en["sprache.schliessen"]);
      expect(g.querySelector("h2").textContent).toBe(TEXTE.en["sprache.fertig.titel"]);
      const probe = document.createElement("p");
      probe.innerHTML = TEXTE.en["sprache.fertig.text"];
      expect(g.querySelector("p").innerHTML).toBe(probe.innerHTML);
      weg(g);
      await zu();
    }
    expect(seite.uploads()).toHaveLength(1);
  });

  it("die Tabulatortaste bleibt im Fenster, in beide Richtungen", async () => {
    await mitProfil();
    const knoepfe = [...(await oeffne()).querySelectorAll("button")];
    expect(document.activeElement).toBe(knoepfe[1]); /* „bleiben“ */
    expect(taste("Tab").defaultPrevented).toBe(false); /* mittendrin macht es der Browser */
    knoepfe[2].focus();
    expect(taste("Tab").defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(knoepfe[0]);
    expect(taste("Tab", { shiftKey: true }).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(knoepfe[2]);
    expect(taste("a").defaultPrevented).toBe(false);
  });

  it("verliert das Fenster den Fokus, holt es ihn zurueck", async () => {
    await mitProfil();
    const g = await oeffne();
    document.activeElement.blur();
    await bald(() => expect(g.contains(document.activeElement)).toBe(true));
  });

  it("geschlossen und sofort wieder geoeffnet: Es bleibt offen", async () => {
    await mitProfil();
    await oeffne();
    taste("Escape");
    await oeffne();
    await new Promise((fertig) => setTimeout(fertig, 300));
    expect(fenster().hidden).toBe(false);
  });

  it("„wechseln“ analysiert dasselbe Foto neu, und die Seite steht auf Deutsch", async () => {
    await mitProfil();
    (await oeffne()).querySelector(".sw-knopf--wechseln").click();
    await bald(() => expect(seite.uploads()).toHaveLength(2));
    expect(JSON.parse(seite.uploads()[1].optionen.body).lang).toBe("de");
    expect(document.documentElement.lang).toBe("de");
    expect(sprache("de").getAttribute("aria-pressed")).toBe("true");
    expect(sprache("en").getAttribute("aria-pressed")).toBe("false");
    expect(document.querySelector(".sprach-pille").classList.contains("rechts")).toBe(false);
    expect(sessionStorage.getItem("malzime-sprache")).toBe("de");
  });
});

it("Leere Seite: Der Wechsel kommt sofort und wird angesagt, auch die Fehlermeldung wechselt mit", async () => {
  seite = await ladeSeite();
  expect(document.querySelector(".sprach-pille").classList.contains("rechts")).toBe(true);
  const { setStatus } = await import("../js/ui.js");
  setStatus(TEXTE.en["error.readFailed"], undefined, "error.readFailed");
  sprache("de").click();
  await bald(() => expect(seite.$("status").textContent).toContain(TEXTE.de["error.readFailed"]));
  await bald(() =>
    expect([...document.querySelectorAll(".sr-only[aria-live]")].map((e) => e.textContent)).toContain(
      TEXTE.de["sprache.gewechselt"]
    )
  );
  expect(seite.uploads()).toHaveLength(0);
});

describe("Ablegen und zweites Foto", () => {
  const ziehe = (ziel, art) => {
    const e = new Event(art, { bubbles: true, cancelable: true });
    ziel.dispatchEvent(e);
    return e;
  };

  it("die Ablageflaeche leuchtet beim Darueberziehen und nur dann", async () => {
    seite = await ladeSeite();
    const feld = document.querySelector(".file-drop");
    for (const [an, aus] of [
      ["dragenter", "dragleave"],
      ["dragover", "drop"],
    ]) {
      expect(ziehe(feld, an).defaultPrevented).toBe(true);
      expect(feld.classList.contains("drag-over")).toBe(true);
      expect(ziehe(feld, aus).defaultPrevented).toBe(true);
      expect(feld.classList.contains("drag-over")).toBe(false);
    }
  });

  it("neben der Flaeche abgelegt: Der Browser oeffnet die Datei nicht", async () => {
    seite = await ladeSeite();
    expect(ziehe(document.body, "dragover").defaultPrevented).toBe(true);
    expect(ziehe(document.body, "drop").defaultPrevented).toBe(true);
  });

  it("ein neues Foto bricht Analyse und Ortsabfrage des vorigen ab und raeumt dessen Bild weg", async () => {
    seite = await ladeSeite();
    seite.waehle(foto("eins"));
    await bald(() => expect(seite.uploads()).toHaveLength(1));
    const analyse = new AbortController();
    const ort = new AbortController();
    Object.assign(seite.state, {
      currentAbortController: analyse,
      geocodeAbortController: ort,
      pendingGeocode: Promise.resolve("alt"),
      lastData: { alt: true },
    });
    const bild = seite.$("imagePreview").querySelector("img");
    seite.waehle(foto("zwei"));
    await bald(() => expect(ort.signal.aborted).toBe(true));
    expect(analyse.signal.aborted).toBe(true);
    expect(seite.state.pendingGeocode).toBeNull();
    expect(seite.state.lastData).toBeNull();
    expect(bild.isConnected).toBe(false);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:test");
    await bald(() => expect(seite.$("imagePreview").querySelectorAll("img")).toHaveLength(1));
    expect(seite.$("imagePreview").querySelector("img").alt).toBe(TEXTE.en["preview.alt"]);
  });

  it("ein Beispielbild vergisst die Bytes und das Profil des Fotos davor", async () => {
    seite = await ladeSeite();
    seite.waehle(foto("eins"));
    await bald(() => expect(seite.state.fotoLesen).not.toBeNull());
    await bald(() => expect(seite.uploads()).toHaveLength(1));
    seite.state.lastData = { alt: true };
    document.querySelector(".demo-thumb[data-demo]").click();
    await bald(() => expect(seite.uploads()).toHaveLength(2));
    expect(seite.state.fotoLesen).toBeNull();
    expect(seite.state.lastData).toBeNull();
  });
});

it("waehrend der Analyse: eigene Rueckfrage mit Text und Kreuz", async () => {
  seite = await ladeSeite();
  seite.waehle(foto("x"));
  await bald(() => expect(seite.uploads()).toHaveLength(1));
  sprache("de").click();
  const fenster = document.querySelector(".sw-modal--laeuft");
  await bald(() => expect(fenster.closest(".sw-grund").classList.contains("sichtbar")).toBe(true));
  const probe = document.createElement("p");
  probe.innerHTML = TEXTE.en["sprache.laeuft.text"];
  expect(fenster.querySelector("p").innerHTML).toBe(probe.innerHTML);
  expect(fenster.querySelector(".sw-schliessen").textContent.trim()).not.toBe("");
});

describe("Messfelder zum Lesefehler (Samsung)", () => {
  it.each([true, false])("Auswahlzeit und Vergleich mit der vorigen Wahl, lesbar: %s", async (lesbar) => {
    if (!lesbar) {
      vi.spyOn(window.FileReader.prototype, "readAsArrayBuffer").mockImplementation(function () {
        setTimeout(() => this.dispatchEvent(new Event("error")), 0);
      });
    }
    seite = await ladeSeite();
    const vorher = Date.now();
    const wahl = (name, zeit) => {
      const f = new File(["x"], name, { type: "image/jpeg", lastModified: zeit });
      if (!lesbar) f.arrayBuffer = () => Promise.reject(new DOMException("weg", "NotReadableError"));
      return f;
    };
    seite.waehle(wahl("a.jpg", 1000));
    await bald(() => expect(seite.state.vorigeAuswahl).toEqual({ name: "a.jpg", size: 1, lastModified: 1000 }));
    expect(seite.state.auswahlZeit).toBeGreaterThanOrEqual(vorher);
    seite.waehle(wahl("a.jpg", 9000));
    await bald(() => expect(seite.state.vorigeAuswahl.lastModified).toBe(9000));
    expect(seite.state.zeitsprung).toBe("anders");
  });
});

describe("Warten auf den naechsten Takt", () => {
  it("raeumt hinter sich auf: ein Wecker, danach keine Lauscher mehr", async () => {
    vi.resetModules();
    const { waitForNextPoll } = await import("../js/netz-hilfen.js");
    const weg = vi.spyOn(window, "removeEventListener");
    const wegSicht = vi.spyOn(document, "removeEventListener");
    const uhr = vi.spyOn(globalThis, "clearTimeout");
    const wartet = waitForNextPoll(60000);
    window.dispatchEvent(new Event("online"));
    await wartet;
    expect(weg.mock.calls.map(([art]) => art)).toContain("online");
    expect(wegSicht.mock.calls.map(([art]) => art)).toContain("visibilitychange");
    expect(uhr).toHaveBeenCalled();
  });

  it("nach der Antwort bleibt keine Zeitgrenze stehen", async () => {
    vi.resetModules();
    const { fetchWithTimeout } = await import("../js/netz-hilfen.js");
    vi.useFakeTimers();
    try {
      for (const holen of [
        () => Promise.resolve(antwort({}, 500)),
        () => Promise.reject(new TypeError("Failed to fetch")),
      ]) {
        vi.spyOn(globalThis, "fetch").mockImplementation(holen);
        await fetchWithTimeout("/x", {}, 60000).catch(() => {});
        expect(vi.getTimerCount()).toBe(0);
      }
    } finally {
      vi.useRealTimers();
    }
  });
});
