/* Randwege aus dem Schluss-Audit (22.12.2026, S1): Jeder endet in einem
   verstaendlichen Zustand. Echte Seite, gestelltes Netz. */
import { describe, it, test, expect, vi, afterEach } from "vitest";
import { ladeSeite, foto, antwort, ergebnis, exifMitDurchgereichtenBytes, TEXTE } from "./ganze-seite.js";

vi.mock("../js/exif.js", (original) => exifMitDurchgereichtenBytes(original));
vi.setConfig({ testTimeout: 20000 });
const FRIST = { timeout: 9000 };
const SCHLUESSEL = /^[a-z]+(\.[a-zA-Z]+)+$/;
let seite;
afterEach(() => {
  if (seite) seite.ende();
  delete globalThis.L;
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const uhrStellen = () => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
const vor = (ms) => vi.advanceTimersByTimeAsync(ms);
const sichtbar = (zustand) => {
  Object.defineProperty(document, "visibilityState", { configurable: true, value: zustand });
  document.dispatchEvent(new Event("visibilitychange"));
};

describe("Die Sprachdatei laedt beim Start nicht (S1-K01)", () => {
  const start = async (scheitertBis, art) => {
    uhrStellen();
    let nr = 0;
    const laden = ladeSeite((u) => (u.includes("/locales/en") && ++nr <= scheitertBis ? art() : undefined));
    /* Schrittweise: Wann die Seite ihre Zeitgeber stellt, haengt von der echten
       Ladezeit der Module ab. */
    let da = false;
    laden.then(() => (da = true));
    while (!da) await vor(50);
    seite = await laden;
  };
  const arten = [
    ["404", () => antwort({}, 404)],
    ["Abriss", () => Promise.reject(new TypeError("Failed to fetch"))],
  ];

  test.each(arten)("%s, der zweite Versuch gelingt: alles auf Englisch, keine Meldung", async (_name, art) => {
    await start(1, art);
    expect(document.documentElement.lang).toBe("en");
    seite.waehle(foto("x"));
    await vor(100);
    expect(seite.$("scanText").textContent).toBe(TEXTE.en["scan.upload"]);
    expect(seite.meldungen()).toEqual([]);
  });

  test.each(arten)("%s, auch der zweite scheitert: gemeldet, Texte kommen nach", async (_name, art) => {
    await start(2, art);
    expect(seite.meldungen().filter((m) => m.includes('"sprachdatei"'))).toHaveLength(1);
    seite.waehle(foto("x"));
    await vor(4000);
    expect(document.documentElement.lang).toBe("en");
    expect(seite.$("scanText").textContent).not.toMatch(SCHLUESSEL);
    expect(JSON.parse(seite.uploads()[0].optionen.body).lang).toBe("en");
  });

  it("„wieder online“ holt sie sofort", async () => {
    await start(3, arten[1][1]);
    await vor(3100); /* dritter Versuch vorbei, der naechste erst in fuenf Sekunden */
    window.dispatchEvent(new Event("online"));
    await vor(50);
    expect(document.documentElement.lang).toBe("en");
  });
});

describe("Die Texte kommen erst nach dem Profil", () => {
  const kuerzel = () => {
    const gang = document.createTreeWalker(document.body, 4);
    const funde = [];
    while (gang.nextNode()) if (SCHLUESSEL.test(gang.currentNode.data.trim())) funde.push(gang.currentNode.data.trim());
    return funde.filter((s) => s in TEXTE.en);
  };

  it("Neuladen mit fertigem Profil: Danach steht nirgends mehr ein Kuerzel", async () => {
    let lage = "weg";
    uhrStellen();
    const laden = ladeSeite((u) => {
      if (u.includes("/locales/en")) return lage === "weg" ? antwort({}, 404) : undefined;
      if (u.includes("/api/job-status")) return antwort({ status: "done", result: ergebnis("PROFIL") });
      return undefined;
    });
    let da = false;
    laden.then(() => (da = true));
    while (!da) await vor(50);
    seite = await laden;
    (await import("../js/auftrag-speicher.js")).storeJobId("ALT", "ticket");
    (await import("../js/api.js")).resumeQueueJob();
    await vor(2000); /* vorher holt die Seite die Texte noch zweimal */
    expect(document.querySelector(".verdict-text").textContent).toContain("PROFIL");
    expect(kuerzel()).toContain("verdict.title");
    lage = "da";
    await vor(20000);
    expect(document.querySelector(".verdict-text").textContent).toContain("PROFIL");
    expect(kuerzel()).toEqual([]);
  });

  it("hin- und zurueckgeschaltet, danach Netz weg: Seite und Auftrag bleiben englisch", async () => {
    let nr = 0;
    let netz = true;
    uhrStellen();
    const laden = ladeSeite((u) =>
      (u.includes("/locales/en") && ++nr <= 2) || (u.includes("/locales/") && !netz) ? antwort({}, 404) : undefined
    );
    let da = false;
    laden.then(() => (da = true));
    while (!da) await vor(50);
    seite = await laden;
    for (const s of ["de", "en"]) {
      document.querySelector(`.sprach-knopf[data-lang="${s}"]`).click();
      await vor(50);
    }
    expect(document.documentElement.lang).toBe("en");
    netz = false;
    await vor(300000);
    seite.waehle(foto("x"));
    await vor(500);
    expect(JSON.parse(seite.uploads()[0].optionen.body).lang).toBe("en");
  });
});

describe("App-Wechsel waehrend der Text getippt wird (S1-K02)", () => {
  const WELLE = { status: "processing", liveText: "Hallo du, das ist der lange Text der KI. ", tippAnlaufMs: 0 };
  const getippt = () => document.getElementById("liveTextFest").textContent;

  it("nach 20 Sekunden steht der Text noch da und waechst weiter", async () => {
    let text = WELLE.liveText;
    seite = await ladeSeite((u) => (u.includes("/api/job-status") ? antwort({ ...WELLE, liveText: text }) : undefined));
    seite.waehle(foto("x"));
    await vi.waitFor(() => expect(getippt().length).toBeGreaterThan(10), FRIST);
    const vorher = getippt();
    const durchgang = seite.state.requestId;
    sichtbar("hidden");
    seite.state.lastPollOk = Date.now() - 20000;
    text += "Und hier geht er weiter, Satz fuer Satz.";
    sichtbar("visible");
    expect(seite.state.requestId).toBe(durchgang + 1); /* wirklich neu aufgesetzt */
    expect(getippt().startsWith(vorher)).toBe(true);
    await vi.waitFor(() => expect(getippt()).toContain("geht er weiter"), FRIST);
  });
});

describe("Lesetempo nach App-Wechseln", () => {
  it("bleibt gleich: Es laeuft immer nur eine Tipp-Schleife", async () => {
    const text = "Das ist ein langer Satz der KI. ".repeat(60);
    const tempo = async (wechsel) => {
      seite = await ladeSeite((u) =>
        u.includes("/api/job-status") ? antwort({ status: "processing", liveText: text, tippAnlaufMs: 0 }) : undefined
      );
      window.matchMedia = () => ({ matches: false, addEventListener() {} }); /* mit Bewegung: es wird getippt */
      const fest = () => document.getElementById("liveTextFest").textContent.length;
      seite.waehle(foto("x"));
      await vi.waitFor(() => expect(fest()).toBeGreaterThan(5), FRIST);
      for (let i = 0; i < wechsel; i++) {
        sichtbar("hidden");
        seite.state.lastPollOk = Date.now() - 20000;
        sichtbar("visible");
        await new Promise((r) => setTimeout(r, 60));
      }
      const anfang = fest();
      await new Promise((r) => setTimeout(r, 1500));
      const getippte = fest() - anfang;
      seite.ende();
      (await import("../js/live-anzeige.js")).abbrechen();
      return getippte;
    };
    const ohne = await tempo(0);
    expect(ohne).toBeGreaterThan(5);
    expect(await tempo(4)).toBeLessThan(ohne * 1.6);
  });
});

describe("Abgelegte Datei ohne Bildtyp (S1-K03)", () => {
  const ablegen = (datei) => {
    const ereignis = new Event("drop", { bubbles: true, cancelable: true });
    ereignis.dataTransfer = { files: datei ? [datei] : [] };
    document.querySelector(".file-drop").dispatchEvent(ereignis);
  };

  it("wird angenommen und geprueft wie eine gewaehlte", async () => {
    seite = await ladeSeite();
    ablegen(new File(["heic"], "IMG_1.HEIC", { type: "" }));
    await vi.waitFor(() => expect(seite.uploads()).toHaveLength(1), FRIST);
  });

  const eintrag = (typ, ordner = false) => {
    const datei = new File(["x"], "Ablage", { type: typ });
    const ereignis = new Event("drop", { bubbles: true, cancelable: true });
    ereignis.dataTransfer = { files: [datei], items: [{ webkitGetAsEntry: () => ({ isDirectory: ordner }) }] };
    document.querySelector(".file-drop").dispatchEvent(ereignis);
  };
  test.each([
    ["ein Ordner", "", true],
    ["ein PDF", "application/pdf", false],
  ])("%s: eine Meldung, kein Hochladen", async (_name, typ, ordner) => {
    seite = await ladeSeite();
    eintrag(typ, ordner);
    await vi.waitFor(() => expect(seite.$("status").textContent).toContain(TEXTE.en["error.invalidFormat"]), FRIST);
    expect(seite.uploads()).toHaveLength(0);
    expect(seite.meldungen().join()).toContain("ablage-kein-foto");
  });

  it("ein Ordner waehrend einer Analyse: Sie laeuft ungestoert weiter", async () => {
    seite = await ladeSeite();
    seite.waehle(foto("x"));
    await vi.waitFor(() => expect(seite.uploads()).toHaveLength(1), FRIST);
    const durchgang = seite.state.requestId;
    eintrag("", true);
    await new Promise((r) => setTimeout(r, 50));
    expect([seite.state.requestId, seite.$("status").textContent]).toEqual([durchgang, ""]);
  });

  it("Ablegen ohne Datei (markierter Text) tut nichts", async () => {
    seite = await ladeSeite();
    ablegen(null);
    await new Promise((r) => setTimeout(r, 50));
    expect([seite.uploads().length, seite.$("status").textContent]).toEqual([0, ""]);
  });
});

describe("Sprache umgeschaltet und sofort ein Foto gewaehlt (S1-K04)", () => {
  test.each([
    ["die Datei kommt", () => antwort(TEXTE.de), "de"],
    ["die Datei kommt nicht", () => antwort({}, 404), "en"],
  ])("%s: Seite und Auftrag haben dieselbe Sprache", async (_name, datei, sprache) => {
    let liefere;
    seite = await ladeSeite((u) =>
      u.includes("/locales/de") ? new Promise((r) => (liefere = () => r(datei()))) : undefined
    );
    document.querySelector('.sprach-knopf[data-lang="de"]').click();
    seite.waehle(foto("x"));
    await new Promise((r) => setTimeout(r, 300));
    expect(seite.uploads()).toHaveLength(0);
    liefere();
    await vi.waitFor(() => expect(seite.uploads()).toHaveLength(1), FRIST);
    expect(JSON.parse(seite.uploads()[0].optionen.body).lang).toBe(sprache);
    expect(document.documentElement.lang).toBe(sprache);
  });
});

describe("Warten auf einen Sprachwechsel", () => {
  const nie = () => new Promise(() => {});

  it("abgebrochener Wechsel: Das Foto wartet nicht auf ihn", async () => {
    seite = await ladeSeite((u) => (u.includes("/locales/de") ? nie() : undefined));
    document.querySelector('.sprach-knopf[data-lang="de"]').click();
    document.querySelector('.sprach-knopf[data-lang="en"]').click();
    seite.waehle(foto("x"));
    await vi.waitFor(() => expect(seite.uploads()).toHaveLength(1), { timeout: 4000 });
  });

  it("zwei wartende Starts desselben Fotos: ein Hochladen", async () => {
    seite = await ladeSeite();
    const api = await import("../js/api.js");
    let frei;
    seite.state.sprachwechsel = new Promise((r) => (frei = r));
    seite.waehle(foto("x"));
    await new Promise((r) => setTimeout(r, 50));
    seite.state.sprachwechsel = null;
    api.analyzeImage();
    await vi.waitFor(() => expect(seite.uploads()).toHaveLength(1), FRIST);
    seite.ende();
    seite.state.isAnalyzing = false; /* der juengere Durchgang ist schon zu Ende */
    frei();
    await new Promise((r) => setTimeout(r, 300));
    expect(seite.uploads()).toHaveLength(1);
  });
});

describe("Das Karten-Programm fehlt oder faellt aus (S1-K05)", () => {
  test.each([
    ["fehlt", undefined, "leaflet=fehlt"],
    ["wirft", { map: () => { throw new Error("kaputt"); } }, "leaflet=da"], // prettier-ignore
  ])("%s: Der Ort bleibt stehen, der Ausfall wird gemeldet", async (_name, leaflet, meldung) => {
    seite = await ladeSeite();
    if (leaflet) globalThis.L = leaflet;
    const { renderCurrentMode } = await import("../js/render.js");
    const daten = { ...ergebnis("PROFIL"), exif: { gpsLatitude: 48.2, gpsLongitude: 16.37 } };
    seite.state.pendingGeocode = Promise.resolve("Teststrasse 1, Wien");
    renderCurrentMode(daten);
    await vi.waitFor(() => expect(seite.$("gpsMap").textContent).toContain("Teststrasse 1, Wien"), FRIST);
    expect(seite.$("gpsMapLeaflet")).toBe(null);
    expect(seite.$("gpsMap").querySelector(".gps-hinweis")).toBe(null);
    await vi.waitFor(() => expect(seite.meldungen().join()).toContain(meldung), FRIST);
    renderCurrentMode(daten);
    await new Promise((r) => setTimeout(r, 50));
    expect(seite.meldungen().filter((m) => m.includes(meldung))).toHaveLength(1); /* einmal je Seitenaufruf */
  });
});

describe("Stilles Nachpruefen der Verbindung (S1-K06)", () => {
  it("Auftrag gibt es nicht mehr (404): Die Zusage endet, das Fragen auch", async () => {
    let lage = "weg";
    seite = await ladeSeite((u) => {
      if (!u.includes("/api/job-status")) return undefined;
      return lage === "weg" ? Promise.reject(new TypeError("Failed to fetch")) : antwort({ error: "x" }, 404);
    });
    uhrStellen();
    seite.waehle(foto("x"));
    for (let i = 0; i < 60 && !seite.state.wartetAufVerbindung; i++) await vor(2000);
    expect(seite.state.wartetAufVerbindung).toBe(true);
    lage = "404";
    await vor(20000);
    expect(seite.state.wartetAufVerbindung).toBe(false);
    expect(seite.$("status").textContent).not.toContain(TEXTE.en["error.connectionLost"]);
    const stand = seite.aufrufe.filter((a) => a.u.includes("/api/job-status")).length;
    await vor(60000);
    expect(seite.aufrufe.filter((a) => a.u.includes("/api/job-status"))).toHaveLength(stand);
  });

  it("„wieder online“ waehrend eines Uploads greift nicht ein", async () => {
    seite = await ladeSeite((u) => (u.includes("/api/enqueue") ? new Promise(() => {}) : undefined));
    seite.waehle(foto("x"));
    await vi.waitFor(() => expect(seite.uploads()).toHaveLength(1), FRIST);
    sessionStorage.setItem("malzime.queueJobId", "ALT");
    seite.state.wartetAufVerbindung = true;
    const durchgang = seite.state.requestId;
    window.dispatchEvent(new Event("online"));
    expect(seite.state.requestId).toBe(durchgang);
  });
});

/* Nachpruefung der 5.10.1 (22.12.2026) */
describe("Nachpruefung: Sprachdatei", () => {
  const starte = async (sprachdatei) => {
    uhrStellen();
    const laden = ladeSeite((u) => (u.includes("/locales/en") ? sprachdatei() : undefined));
    let da = false;
    laden.then(() => (da = true));
    while (!da) await vor(200);
    seite = await laden;
  };

  it("der erste Abruf haengt fuer immer: ein weiterer bringt die Texte", async () => {
    let nr = 0;
    await starte(() => (++nr === 1 ? new Promise(() => {}) : undefined));
    await vor(70000);
    expect(document.documentElement.lang).toBe("en");
  });

  it("der erste Abruf kommt verspaetet doch noch: Er gilt sofort", async () => {
    let nr = 0;
    let liefere;
    await starte(() => (++nr === 1 ? new Promise((r) => (liefere = r)) : antwort({}, 404)));
    liefere(antwort(TEXTE.en));
    await vor(20);
    expect(document.documentElement.lang).toBe("en");
  });

  it("viele App-Wechsel ohne Netz verbrauchen die Versuche nicht", async () => {
    let netz = false;
    await starte(() => (netz ? undefined : antwort({}, 404)));
    for (let i = 0; i < 12; i++) {
      sichtbar("visible");
      await vor(100);
    }
    netz = true;
    await vor(70000);
    expect(document.documentElement.lang).toBe("en");
  });

  it("alle Versuche verbraucht: „wieder online“ holt die Texte trotzdem", async () => {
    let netz = false;
    let abrufe = 0;
    await starte(() => (abrufe++, netz ? undefined : antwort({}, 404)));
    await vor(600000);
    const vorher = abrufe;
    await vor(600000);
    expect(abrufe).toBe(vorher); /* endet von selbst */
    /* Die Seite steht auf Deutsch und bleibt es, auch wenn Englisch wieder ginge. */
    document.querySelector('.sprach-knopf[data-lang="de"]').click(); /* die stehende Sprache: aendert nichts */
    netz = true;
    seite.waehle(foto("x"));
    await vor(500);
    const geholt = vi.spyOn(globalThis, "fetch");
    window.dispatchEvent(new Event("online"));
    await vor(70000);
    expect(geholt.mock.calls.map(([u]) => String(u)).filter((u) => u.includes("/locales/de.json"))).toHaveLength(1);
    expect(JSON.parse(seite.uploads()[0].optionen.body).lang).toBe("de");
    expect(document.documentElement.lang).toBe("de");
    expect(seite.$("scanText").textContent).not.toMatch(SCHLUESSEL);
  });

  it("Texte kommen waehrend des Live-Texts: kein Kuerzel bleibt stehen", async () => {
    await starte(() => antwort({}, 404));
    seite.$("liveWarten").textContent = "live.nochNichtFertig";
    seite.$("facts").innerHTML = "<h3>groups.identity</h3><p>facts.pendingText</p><p>Du bist z.B. gern draussen.</p>";
    window.dispatchEvent(new Event("online"));
    globalThis.fetch = vi.fn(async () => antwort(TEXTE.en));
    await vor(70000);
    expect(seite.$("liveWarten").textContent).toBe(TEXTE.en["live.nochNichtFertig"]);
    expect(seite.$("facts").textContent).toBe(
      TEXTE.en["groups.identity"] + TEXTE.en["facts.pendingText"] + "Du bist z.B. gern draussen."
    );
  });
});

/* Schluss-Audit 22.12.2026, S1-K05: Der Schutz wirkte, aber kein Test hielt ihn fest. */
it("weitergereichtes Geraet: Der halbe Text und die Karten des vorigen Kindes sind weg", async () => {
  let netz = true;
  const stand = {
    status: "processing",
    liveText: "Hallo du, privater Text des ersten Kindes.",
    tippAnlaufMs: 0,
    liveKartenStandard: [{ schluessel: "interessen", bezeichnung: "Interessen", wert: "Geheimes Hobby" }],
  };
  seite = await ladeSeite((u) => {
    if (!u.includes("/api/job-status")) return undefined;
    return netz ? antwort(stand) : Promise.reject(new TypeError("Failed to fetch"));
  });
  window.matchMedia = () => ({ matches: false, addEventListener() {} });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  seite.waehle(foto("x"));
  await vi.advanceTimersByTimeAsync(9000);
  netz = false;
  for (let i = 0; i < 60 && !seite.state.wartetAufVerbindung; i++) await vi.advanceTimersByTimeAsync(2000);
  expect(seite.$("liveTextFest").textContent).toContain("privater Text"); /* Kontrolle */
  expect(seite.$("facts").textContent).toContain("Geheimes Hobby");

  let sicht = "hidden";
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => sicht });
  try {
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(4 * 60 * 1000);
    sicht = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(20000);
  } finally {
    delete document.visibilityState;
  }
  expect(document.body.textContent).not.toContain("privater Text");
  expect(document.body.textContent).not.toContain("Geheimes Hobby");
});

describe("Nachpruefung: Ablegen", () => {
  const lege = (name, typ) => {
    const ereignis = new Event("drop", { bubbles: true, cancelable: true });
    ereignis.dataTransfer = { files: [new File(["x"], name, { type: typ })] };
    document.querySelector(".file-drop").dispatchEvent(ereignis);
  };
  const warte = () => new Promise((r) => setTimeout(r, 80));

  test.each([
    ["notiz.pages", ""],
    ["daten.bin", "application/octet-stream"],
  ])("%s waehrend einer Analyse: Sie laeuft ungestoert weiter", async (name, typ) => {
    seite = await ladeSeite();
    seite.waehle(foto("x"));
    await vi.waitFor(() => expect(seite.uploads()).toHaveLength(1), FRIST);
    const durchgang = seite.state.requestId;
    lege(name, typ);
    await warte();
    expect([seite.state.requestId, seite.$("status").textContent]).toEqual([durchgang, ""]);
  });

  test.each([
    ["IMG_2.HEIC", ""],
    ["IMG_2.jpg", "application/octet-stream"],
  ])("%s ohne genauen Typ loest die laufende Analyse ab", async (name, typ) => {
    seite = await ladeSeite();
    seite.waehle(foto("x"));
    await vi.waitFor(() => expect(seite.uploads()).toHaveLength(1), FRIST);
    lege(name, typ);
    await vi.waitFor(() => expect(seite.uploads()).toHaveLength(2), FRIST);
  });

  test.each(["uploadLaeuft", "wartetAufVerbindung"])("PDF bei %s: Die Meldung ueberschreibt nichts", async (lage) => {
    seite = await ladeSeite();
    seite.state[lage] = true;
    seite.$("status").textContent = "erscheint automatisch";
    lege("a.pdf", "application/pdf");
    await warte();
    expect(seite.$("status").textContent).toBe("erscheint automatisch");
  });

  it("PDF vor der Sprachdatei: Die Meldung kommt mit Text, nie als Kuerzel", async () => {
    seite = await ladeSeite();
    const mod = await import("../js/foto-auswahl.js");
    let bereit;
    const datei = new File(["x"], "a.pdf", { type: "application/pdf" });
    mod.fotoAusAblage({ files: [datei] }, new Promise((r) => (bereit = r)));
    await warte();
    expect(seite.$("status").textContent).toBe("");
    bereit();
    await warte();
    expect(seite.$("status").textContent).toContain(TEXTE.en["error.invalidFormat"]);
  });
});

describe("Nachpruefung: Sprachwechsel und wartendes Foto", () => {
  const knopf = (s) => document.querySelector(`.sprach-knopf[data-lang="${s}"]`);

  it("Wechsel nach der Fotowahl abgebrochen: Das Foto geht gleich hinaus", async () => {
    seite = await ladeSeite((u) => (u.includes("/locales/de") ? new Promise(() => {}) : undefined));
    knopf("de").click();
    seite.waehle(foto("x"));
    await new Promise((r) => setTimeout(r, 200));
    expect(seite.uploads()).toHaveLength(0);
    knopf("en").click();
    await vi.waitFor(() => expect(seite.uploads()).toHaveLength(1), { timeout: 3000 });
    expect(JSON.parse(seite.uploads()[0].optionen.body).lang).toBe("en");
  });

  it("ein zweiter Wechsel waehrend des Wartens: Das Foto wartet auch auf ihn", async () => {
    seite = await ladeSeite();
    let ersterFertig, zweiterFertig;
    seite.state.sprachwechsel = new Promise((r) => (ersterFertig = r));
    seite.waehle(foto("x"));
    await new Promise((r) => setTimeout(r, 200));
    seite.state.sprachwechsel = new Promise((r) => (zweiterFertig = r));
    ersterFertig();
    await new Promise((r) => setTimeout(r, 300));
    expect(seite.uploads()).toHaveLength(0);
    zweiterFertig();
    await vi.waitFor(() => expect(seite.uploads()).toHaveLength(1), FRIST);
  });
});

it("Nachpruefung: fertig waehrend des App-Wechsels, der Live-Text tippt zu Ende", async () => {
  const anfang = "Hallo du, das ist der lange Text der KI. ";
  let fertig = false;
  seite = await ladeSeite((u) => {
    if (!u.includes("/api/job-status")) return undefined;
    if (fertig) return antwort({ status: "done", result: ergebnis(anfang + "Und das ist der Schluss.") });
    return antwort({ status: "processing", liveText: anfang, tippAnlaufMs: 0 });
  });
  const live = () => document.getElementById("liveTextFest").textContent;
  seite.waehle(foto("x"));
  await vi.waitFor(() => expect(live().length).toBeGreaterThan(10), FRIST);
  const gesehen = [];
  const beobachter = new MutationObserver(() => gesehen.push(live()));
  beobachter.observe(document.body, { subtree: true, childList: true, characterData: true });
  sichtbar("hidden");
  seite.state.lastPollOk = Date.now() - 20000;
  fertig = true;
  sichtbar("visible");
  await vi.waitFor(() => expect(gesehen.some((s) => s.includes("der Schluss"))).toBe(true), FRIST);
  beobachter.disconnect();
});

describe("Abnahme des Umbaus (22.12.2026)", () => {
  it("Realitaets-Check vor der Sprachdatei abgeschickt: Danach stehen dort echte Texte", async () => {
    let da = false;
    uhrStellen();
    const laden = ladeSeite((u) => {
      if (u.includes("/locales/en") && !da) return antwort({}, 404);
      if (u.includes("/api/stats")) return antwort({ realitaetsCheck: { eingaben: 5000, mittelProzent: 61 } });
      if (u.includes("/api/job-status")) return antwort({ status: "done", result: ergebnis("PROFIL") });
      return undefined;
    });
    let bereit = false;
    laden.then(() => (bereit = true));
    while (!bereit) await vor(50);
    seite = await laden;
    (await import("../js/auftrag-speicher.js")).storeJobId("ALT", "ticket");
    (await import("../js/api.js")).resumeQueueJob();
    await vor(2000); /* vorher holt die Seite die Texte noch zweimal */
    document
      .querySelectorAll("#rcZeilen .rc-optionen, #rcZeilen .rc-zeile")
      .forEach((z) => z.querySelector("button")?.click());
    seite.$("rcAbsenden").click();
    expect(seite.$("rcAntwort").textContent).toContain("rc.antwort.perfekt");
    da = true;
    await vor(70000);
    expect(seite.$("rcAntwort").innerHTML).toBe(TEXTE.en["rc.antwort.perfekt"]);
    expect(document.getElementById("realCheck").textContent).not.toMatch(/\{\{|<strong|rc\.[a-z]/);
  });

  it("die Vorschau bekommt ihren Alternativtext nach", async () => {
    let da = false;
    uhrStellen();
    const laden = ladeSeite((u) => (u.includes("/locales/en") && !da ? antwort({}, 404) : undefined));
    let bereit = false;
    laden.then(() => (bereit = true));
    while (!bereit) await vor(50);
    seite = await laden;
    const bild = document.createElement("img");
    bild.alt = "preview.alt";
    seite.$("imagePreview").append(bild);
    seite.$("facts").innerHTML = "<p>rc.duWert</p>"; /* Text mit Platzhalter: nie roh zeigen */
    da = true;
    await vor(70000);
    expect(bild.alt).toBe(TEXTE.en["preview.alt"]);
    expect(seite.$("facts").textContent).not.toContain("{{");
  });

  it("ohne Sprachdatei bleibt der deutsche Text mit Auszeichnung im HTML stehen", async () => {
    document.body.innerHTML = '<p data-i18n-html="gibt.es.nicht">Text aus dem <strong>HTML</strong></p>';
    (await import("../js/i18n.js")).applyTranslations();
    expect(document.querySelector("p").textContent).toBe("Text aus dem HTML");
  });

  it("das Demo-Bild behaelt beim Sprachwechsel seine Cache-Kennung", async () => {
    seite = await ladeSeite();
    const bild = document.querySelector("[data-i18n-src]");
    const kennung = bild.getAttribute("src").split("?")[1];
    expect(kennung).toMatch(/^v=\d{10}$/);
    document.querySelector('.sprach-knopf[data-lang="de"]').click();
    await vi.waitFor(() => expect(document.documentElement.lang).toBe("de"), FRIST);
    expect(bild.getAttribute("src")).toBe(`${TEXTE.de[bild.dataset.i18nSrc]}?${kennung}`);
  });

  it("scheitert das Zeichnen spaet, bleibt kein halbes Profil neben der Meldung", async () => {
    const kaputt = ergebnis("PROFIL");
    for (const p of Object.values(kaputt.profiles)) p.manipulation_triggers = [{ toString: null, valueOf: null }];
    seite = await ladeSeite((u) =>
      u.includes("/api/job-status") ? antwort({ status: "done", result: kaputt }) : undefined
    );
    seite.waehle(foto("x"));
    await vi.waitFor(() => expect(seite.$("status").textContent.length).toBeGreaterThan(5), FRIST);
    for (const id of ["facts", "privacy", "gpsMap", "targeting", "dataValue", "simulation"]) {
      expect([id, seite.$(id)?.innerHTML]).toEqual([id, ""]);
    }
    expect(seite.state.lastData).toBeNull();
  });
});

/* Schluss-Audit 22.12.2026, S1-K02 bis S1-K04. */
describe("Wartendes wird mit seinem Anlass verworfen", () => {
  const weg = () => Promise.reject(new TypeError("Failed to fetch"));
  const bisGewartetWird = async () => {
    for (let i = 0; i < 40 && !seite.state.wartetAufVerbindung; i++) await vor(2000);
    expect(seite.state.wartetAufVerbindung).toBe(true);
  };

  it("neues Foto waehrend der Ortsabfrage: der Ort des vorigen erscheint nie", async () => {
    let gezeichnet = 0;
    const karte = { remove() {}, setView: () => karte, attributionControl: { setPrefix() {} } };
    seite = await ladeSeite((u, o) => {
      if (u.includes("nominatim"))
        return new Promise((_f, nein) => {
          o.signal?.addEventListener("abort", () => nein(new DOMException("x", "AbortError")));
        });
      if (u.includes("/api/job-status") && u.includes("AUFTRAG-1"))
        return antwort({ status: "done", result: ergebnis("ERSTES") });
    });
    globalThis.L = {
      map: () => karte,
      tileLayer: () => ({ addTo: () => (gezeichnet += 1) }),
      divIcon: () => 1,
      marker: () => ({ addTo() {} }),
    };
    const exif = await import("../js/exif.js");
    const gps = { latitude: 48.2, longitude: 16.37 };
    exif.prepareImage.mockImplementationOnce(async () => ({
      imageBase64: "QQ==",
      exif: {},
      gps,
      mimeType: "image/jpeg",
    }));
    seite.waehle(foto("a"));
    await vi.waitFor(() => expect(document.querySelector(".verdict-text")).toBeTruthy(), FRIST);
    seite.waehle(foto("b"));
    await new Promise((f) => setTimeout(f, 400));
    expect([gezeichnet, seite.$("gpsMap").textContent.trim()]).toEqual([0, ""]);
  });

  it("die Zustellfrist laeuft ab, waehrend die Seite auf die Verbindung wartet: Meldung statt Zusage", async () => {
    let netz = false;
    seite = await ladeSeite((u) => {
      if (u.includes("/api/job-status")) return netz ? antwort({ status: "done", result: ergebnis("ALT") }) : weg();
    });
    const speicher = await import("../js/auftrag-speicher.js");
    const { resumeQueueJob } = await import("../js/api.js");
    uhrStellen();
    speicher.storeJobId("ALT", "ticket");
    speicher.markiereErgebnisZustellung();
    await vor(14 * 60000);
    resumeQueueJob();
    await bisGewartetWird();
    await vor(3 * 60000);
    netz = true;
    await vor(30000);
    expect(seite.state.wartetAufVerbindung).toBe(false);
    expect(seite.$("scanAnim").classList.contains("active")).toBe(false);
    expect(seite.$("status").textContent).toContain(TEXTE.en["error.queueAbandoned"]);
    expect(document.querySelector(".verdict-text")).toBeNull();
    expect(seite.meldungen().filter((m) => m.includes("zustellfrist"))).toHaveLength(1);
  });

  it.each([[false], [true]])(
    "Beast-Umschalter in der Verbindungspause (%s): kein Auge, danach wechselnde Zeilen",
    async (um) => {
      let netz = true;
      seite = await ladeSeite((u) => {
        if (!u.includes("/api/job-status")) return undefined;
        return netz ? antwort({ status: "processing", liveText: "Hallo du, kurzer Text.", tippAnlaufMs: 0 }) : weg();
      });
      window.matchMedia = () => ({ matches: false, addEventListener() {} });
      uhrStellen();
      seite.waehle(foto("x"));
      await vor(6000);
      netz = false;
      await bisGewartetWird();
      const schalter = seite.$("biasSwitch");
      for (const an of um ? [true, false] : []) {
        schalter.checked = an;
        schalter.dispatchEvent(new Event("change"));
        await vor(3000);
        expect(seite.$("scanAnim").classList.contains("active")).toBe(false);
      }
      netz = true;
      await vor(14000);
      const zeilen = new Set();
      for (let i = 0; i < 8; i++) {
        await vor(2600);
        zeilen.add(seite.$("scanText").textContent);
      }
      expect(zeilen.size).toBeGreaterThan(2);
    }
  );
});
