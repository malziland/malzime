import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";
import { setupDOM } from "./setup.js";

/* v3.0 Phase 2: Verdrahtung des Live-Texts in api.js — Mock-Aufbau wie in
   queue.test.js, zusätzlich wird die Live-Anzeige selbst gemockt (ihre
   Innereien prüft live-anzeige.test.js). */

vi.mock("../js/i18n.js", () => ({
  t: (key) => key,
  getLanguage: () => "de",
  initI18n: () => Promise.resolve(),
  texteAbwarten: () => Promise.resolve(),
  applyTranslations: () => {},
}));

vi.mock("../js/exif.js", () => ({
  /* Seit 09.11.2026 liest app.js/api.js das Foto vor der Aufbereitung (leseFoto). */
  leseFoto: vi.fn(async (datei) => ({ byteLength: (datei && datei.size) || 3 })),
  prepareImage: vi.fn().mockResolvedValue({
    imageBase64: "QUFB",
    exif: { make: "Apple", model: "iPhone" },
    gps: null,
    dateTimeOriginal: null,
  }),
}));

vi.mock("../js/geocoding.js", () => ({
  startGeocoding: vi.fn(),
}));

vi.mock("../js/render.js", () => ({
  renderCurrentMode: vi.fn(),
  kartenAufbauVerwerfen: vi.fn(() => (document.getElementById("gpsMap").innerHTML = "")),
  /* FEATURE-2026-08-29-01: Karten waehrend der Analyse. */
  zeigeLiveKarten: vi.fn(),
  liveKartenZuruecksetzen: vi.fn(),
  liveKartenModusWechsel: vi.fn(),
  zeigeVersteckteDatenUndKarte: vi.fn(),
}));

vi.mock("../js/live-anzeige.js", () => ({
  welle: vi.fn(),
  modusWechsel: vi.fn(),
  hatLiveGelaufen: vi.fn(() => false),
  schnellVorlauf: vi.fn(() => Promise.resolve()),
  schlusstext: vi.fn(),
  starteEnthuellung: vi.fn(),
  enthuellungAbkuerzen: vi.fn(),
  abbrechen: vi.fn(),
  zuruecksetzen: vi.fn(),
  /* v3.3.1: Pause statt Wegräumen beim Verbindungsabbruch. */
  pausieren: vi.fn(() => true),
  fortsetzen: vi.fn(() => true),
  istPausiert: vi.fn(() => false),
  /* v3.0.3 Blick-Führung: api.js ruft beides beim Analyse-Beginn. */
  fuehrungStarten: vi.fn(),
  augeInsBild: vi.fn(),
  versuchAbgleichen: vi.fn(),
}));

const DONE_RESULT = {
  profiles: { normal: { categories: { a: {} }, ad_targeting: [], manipulation_triggers: [], profileText: "T" } },
  privacyRisks: [],
  exif: {},
  meta: { mode: "multimodal", subject: "HUMAN" },
};

function jsonResponse(body, ok = true, status = 200) {
  return {
    ok,
    status,
    clone() {
      return this;
    },
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(JSON.stringify(body)),
  };
}

describe("Queue-Verdrahtung des Live-Texts (v3.0)", () => {
  let analyzeImage, resumeQueueJob, state, elements, renderCurrentMode, liveAnzeige;

  beforeEach(async () => {
    setupDOM();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(Date.now() + 10000);
    sessionStorage.clear();

    const apiMod = await import("../js/api.js");
    const stateMod = await import("../js/state.js");
    const domMod = await import("../js/dom.js");
    const renderMod = await import("../js/render.js");
    liveAnzeige = await import("../js/live-anzeige.js");

    analyzeImage = apiMod.analyzeImage;
    resumeQueueJob = apiMod.resumeQueueJob;
    state = stateMod.state;
    elements = domMod.elements;
    renderCurrentMode = renderMod.renderCurrentMode;

    state.isAnalyzing = false;
    state.requestId = 0;
    state.lastPrepared = null;
    state.lastData = null;
    state.lastFile = new File(["test"], "test.jpg", { type: "image/jpeg" });
    liveAnzeige.hatLiveGelaufen.mockReturnValue(false);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    sessionStorage.clear();
  });

  /* Fetch-Mock: enqueue → jobId, danach die übergebene Folge von
     job-status-Antworten (die letzte wiederholt sich). */
  function mockeStatusFolge(statuses) {
    let poll = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      if (String(url).includes("/api/enqueue")) return jsonResponse({ jobId: "job-live", resultToken: "tok-1" });
      if (!String(url).includes("job-status")) return jsonResponse({ ok: true });
      return jsonResponse(statuses[Math.min(poll++, statuses.length - 1)]);
    });
  }

  it("processing-Antwort mit liveText → die Welle erreicht die Live-Anzeige (beast null vor dessen Beginn)", async () => {
    mockeStatusFolge([
      { status: "processing", liveText: "Erste Welle" },
      { status: "processing", liveText: "Erste Welle, zweite Welle" },
      { status: "done", result: DONE_RESULT },
    ]);
    const p = analyzeImage();
    await vi.advanceTimersByTimeAsync(12000);
    await p;
    expect(liveAnzeige.welle).toHaveBeenNthCalledWith(1, {
      standard: "Erste Welle",
      beast: null,
      kartenStandard: null,
      kartenBeast: null,
    });
    expect(liveAnzeige.welle).toHaveBeenNthCalledWith(2, {
      standard: "Erste Welle, zweite Welle",
      beast: null,
      kartenStandard: null,
      kartenBeast: null,
    });
  });

  it("processing-Antwort mit liveText UND liveTextBeast → beide Felder gehen als eine Welle ans Modul", async () => {
    mockeStatusFolge([
      { status: "processing", liveText: "Standard-Text.", liveTextBeast: "Du bist ein" },
      { status: "done", result: DONE_RESULT },
    ]);
    const p = analyzeImage();
    await vi.advanceTimersByTimeAsync(12000);
    await p;
    expect(liveAnzeige.welle).toHaveBeenCalledWith({
      standard: "Standard-Text.",
      beast: "Du bist ein",
      kartenStandard: null,
      kartenBeast: null,
    });
  });

  /* Neuversuch nach Verbindungsabriss (01.10.2026): Die Nummer des Versuchs
     geht mit der Welle ans Modul — dort faengt die Anzeige von vorn an. */
  it("liveTextVersuch geht als `versuch` mit der Welle ans Modul", async () => {
    mockeStatusFolge([
      { status: "processing", liveText: "", liveTextVersuch: 2 },
      { status: "done", result: DONE_RESULT },
    ]);
    const p = analyzeImage();
    await vi.advanceTimersByTimeAsync(12000);
    await p;
    expect(liveAnzeige.welle).toHaveBeenCalledWith(expect.objectContaining({ standard: "", versuch: 2 }));
  });

  /* 19.11.2026: Der Server schickt den Tipp-Anlauf des gewaehlten Modells mit. */
  it("tippAnlaufMs geht mit der Welle ans Modul", async () => {
    mockeStatusFolge([
      { status: "processing", liveText: "Text", tippAnlaufMs: 25000 },
      { status: "done", result: DONE_RESULT },
    ]);
    const p = analyzeImage();
    await vi.advanceTimersByTimeAsync(12000);
    await p;
    expect(liveAnzeige.welle).toHaveBeenCalledWith(expect.objectContaining({ standard: "Text", tippAnlaufMs: 25000 }));
  });

  it("done mit liveTextVersuch → die Live-Anzeige gleicht den Versuch ab, bevor gerendert wird", async () => {
    mockeStatusFolge([
      { status: "processing", liveText: "Erste Welle" },
      { status: "done", result: DONE_RESULT, liveTextVersuch: 2 },
    ]);
    const p = analyzeImage();
    await vi.advanceTimersByTimeAsync(12000);
    await p;
    expect(liveAnzeige.versuchAbgleichen).toHaveBeenCalledWith(2);
    expect(liveAnzeige.versuchAbgleichen.mock.invocationCallOrder[0]).toBeLessThan(
      liveAnzeige.schnellVorlauf.mock.invocationCallOrder[0]
    );
  });

  /* Fund der Pruefrunde 01.10.2026: Scheitert die Analyse, nachdem schon
     Kategorie-Karten im Ergebnis-Bereich standen, muessen auch die weg —
     neben der Fehlermeldung saehen sie aus wie ein halbes Profil. */
  it("Fehlerweg (failed): auch die schon gezeigten Kategorie-Karten verschwinden", async () => {
    mockeStatusFolge([
      { status: "processing", liveText: "Erste Welle" },
      { status: "processing", liveText: "Erste Welle, zweite" },
      { status: "failed", errorReason: "processing_timeout" },
    ]);
    const p = analyzeImage();
    await vi.advanceTimersByTimeAsync(2500);
    elements.facts.innerHTML = '<div class="cat-card">ALTERWERT-LIVE</div>';
    await vi.advanceTimersByTimeAsync(10000);
    await p;
    expect(liveAnzeige.abbrechen).toHaveBeenCalled();
    expect(elements.facts.innerHTML).toBe("");
  });

  /* Dasselbe auf den übrigen Fehlerwegen: Jeder von ihnen räumt die Karten an
     einer eigenen Stelle ab. (Den Zweig „Ergebnis leer“ in renderQueueResult
     erreicht kein Weg — pollJob meldet ein leeres Ergebnis schon als Fehler,
     das ist der Fall „failed“ oben.) */
  it("Fehlerweg (Auftrag verworfen): auch die schon gezeigten Kategorie-Karten verschwinden", async () => {
    mockeStatusFolge([
      { status: "processing", liveText: "Erste Welle" },
      { status: "processing", liveText: "Erste Welle, zweite" },
      { status: "abandoned" },
    ]);
    const p = analyzeImage();
    await vi.advanceTimersByTimeAsync(2500);
    elements.facts.innerHTML = '<div class="cat-card">ALTERWERT-LIVE</div>';
    await vi.advanceTimersByTimeAsync(10000);
    await p;
    expect(liveAnzeige.abbrechen).toHaveBeenCalled();
    expect(elements.facts.innerHTML).toBe("");
  });

  it("Fehlerweg (fertig gemeldet, aber ohne Ergebnis): die Karten verschwinden, angezeigt wird nichts", async () => {
    mockeStatusFolge([
      { status: "processing", liveText: "Erste Welle" },
      { status: "processing", liveText: "Erste Welle, zweite" },
      { status: "done", result: null },
    ]);
    const p = analyzeImage();
    await vi.advanceTimersByTimeAsync(2500);
    elements.facts.innerHTML = '<div class="cat-card">ALTERWERT-LIVE</div>';
    await vi.advanceTimersByTimeAsync(10000);
    await p;
    expect(liveAnzeige.abbrechen).toHaveBeenCalled();
    expect(elements.facts.innerHTML).toBe("");
    expect(renderCurrentMode).not.toHaveBeenCalled();
  });

  it("Fehlerweg (harter Fehler beim Anzeigen des Ergebnisses): die Karten verschwinden", async () => {
    /* Nur für diesen einen Aufruf: Die Attrappe gehört allen Tests der Datei,
       eine dauerhaft gesetzte Antwort bliebe für die folgenden stehen. */
    renderCurrentMode.mockImplementationOnce(() => {
      elements.facts.innerHTML = '<div class="cat-card">HALB-GERENDERT</div>';
      throw new Error("Anzeige kaputt");
    });
    mockeStatusFolge([
      { status: "processing", liveText: "Erste Welle" },
      { status: "done", result: DONE_RESULT },
    ]);
    const p = analyzeImage();
    await vi.advanceTimersByTimeAsync(12000);
    await p;
    /* Positivkontrolle: Der Fehler ist wirklich beim Anzeigen entstanden. */
    expect(renderCurrentMode).toHaveBeenCalledTimes(1);
    expect(liveAnzeige.abbrechen).toHaveBeenCalled();
    expect(elements.facts.innerHTML).toBe("");
  });

  it.each([["failed"], ["abandoned"]])(
    "Fehlerweg (Wiederaufnahme, Auftrag %s): stehende Karten verschwinden, ohne Fehlermeldung",
    async (status) => {
      sessionStorage.setItem("malzime.queueJobId", "job-resumed");
      sessionStorage.setItem("malzime.queueResultToken", "tok-1");
      vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
        if (!String(url).includes("job-status")) return jsonResponse({ ok: true });
        return jsonResponse({ status });
      });
      elements.facts.innerHTML = '<div class="cat-card">ALTERWERT-LIVE</div>';
      const p = resumeQueueJob();
      await vi.advanceTimersByTimeAsync(8000);
      await p;
      expect(liveAnzeige.abbrechen).toHaveBeenCalled();
      expect(elements.facts.innerHTML).toBe("");
      expect(renderCurrentMode).not.toHaveBeenCalled();
    }
  );

  it("Erfolg: der Ergebnis-Bereich wird NICHT geleert (Gegenprobe)", async () => {
    mockeStatusFolge([
      { status: "processing", liveText: "Erste Welle" },
      { status: "processing", liveText: "Erste Welle, zweite" },
      { status: "done", result: DONE_RESULT },
    ]);
    const p = analyzeImage();
    await vi.advanceTimersByTimeAsync(2500);
    elements.facts.innerHTML = '<div class="cat-card">ERGEBNIS</div>';
    await vi.advanceTimersByTimeAsync(10000);
    await p;
    expect(elements.facts.textContent).toContain("ERGEBNIS");
  });

  it("processing OHNE liveText (noch nichts geschrieben) → keine einzige Welle, heutiger Pfad", async () => {
    mockeStatusFolge([{ status: "processing" }, { status: "done", result: DONE_RESULT }]);
    const p = analyzeImage();
    await vi.advanceTimersByTimeAsync(10000);
    await p;
    expect(liveAnzeige.welle).not.toHaveBeenCalled();
  });

  it("done nach Live-Lauf → NACH dem normalen Rendern startet die gestaffelte Enthüllung", async () => {
    liveAnzeige.hatLiveGelaufen.mockReturnValue(true);
    mockeStatusFolge([
      { status: "processing", liveText: "A".repeat(240) },
      { status: "done", result: DONE_RESULT },
    ]);
    const p = analyzeImage();
    await vi.advanceTimersByTimeAsync(10000);
    await p;

    expect(renderCurrentMode).toHaveBeenCalled();
    expect(liveAnzeige.starteEnthuellung).toHaveBeenCalledTimes(1);
    /* Reihenfolge: erst rendern, dann verdecken+enthüllen (gleicher Frame). */
    expect(liveAnzeige.starteEnthuellung.mock.invocationCallOrder[0]).toBeGreaterThan(
      renderCurrentMode.mock.invocationCallOrder[0]
    );
  });

  it("v3.0.0: bei done wird ERST der Rest-Puffer schnell ausgetippt, DANN gerendert", async () => {
    /* Der Schnellvorlauf muss VOR dem Rendern abgewartet werden — sonst
       stünde das fertige Ergebnis schon unverdeckt auf der Seite, während
       die Karte noch tippt (harter Sprung statt sauberem Abschluss). */
    liveAnzeige.hatLiveGelaufen.mockReturnValue(true);
    let vorlaufFertig = false;
    liveAnzeige.schnellVorlauf.mockImplementationOnce(
      () =>
        new Promise((aufloesen) => {
          setTimeout(() => {
            vorlaufFertig = true;
            aufloesen();
          }, 500);
        })
    );
    let renderNachVorlauf = null;
    renderCurrentMode.mockImplementationOnce(() => {
      renderNachVorlauf = vorlaufFertig;
    });

    mockeStatusFolge([
      { status: "processing", liveText: "A".repeat(240) },
      { status: "done", result: DONE_RESULT },
    ]);
    const p = analyzeImage();
    await vi.advanceTimersByTimeAsync(10000);
    await p;

    expect(liveAnzeige.schnellVorlauf).toHaveBeenCalled();
    expect(renderNachVorlauf).toBe(true);
  });

  it("done OHNE Live-Lauf → EXAKT der heutige Pfad, die Enthüllung läuft NICHT", async () => {
    liveAnzeige.hatLiveGelaufen.mockReturnValue(false);
    mockeStatusFolge([{ status: "processing" }, { status: "done", result: DONE_RESULT }]);
    const p = analyzeImage();
    await vi.advanceTimersByTimeAsync(10000);
    await p;

    expect(renderCurrentMode).toHaveBeenCalled();
    expect(liveAnzeige.starteEnthuellung).not.toHaveBeenCalled();
  });

  it("Tier-Profil: auch nach Live-Lauf keine Enthüllung (heutiges Verhalten)", async () => {
    liveAnzeige.hatLiveGelaufen.mockReturnValue(true);
    const tierResult = { ...DONE_RESULT, meta: { mode: "animal", subject: "ANIMAL" } };
    mockeStatusFolge([
      { status: "processing", liveText: "A".repeat(240) },
      { status: "done", result: tierResult },
    ]);
    const p = analyzeImage();
    await vi.advanceTimersByTimeAsync(10000);
    await p;

    expect(renderCurrentMode).toHaveBeenCalled();
    expect(liveAnzeige.starteEnthuellung).not.toHaveBeenCalled();
    /* Eine eventuell stehende Live-Karte wird stattdessen abgeräumt. */
    expect(liveAnzeige.abbrechen).toHaveBeenCalled();
  });

  it("Resume nach Reload: Live-Wellen werden bewusst NICHT durchgereicht", async () => {
    sessionStorage.setItem("malzime.queueJobId", "job-resumed");
    sessionStorage.setItem("malzime.queueResultToken", "tok-1");
    const statuses = [
      { status: "processing", liveText: "Nach dem Reload angekommener Text" },
      { status: "done", result: DONE_RESULT },
    ];
    let poll = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      if (!String(url).includes("job-status")) return jsonResponse({ ok: true });
      return jsonResponse(statuses[Math.min(poll++, statuses.length - 1)]);
    });

    const p = resumeQueueJob();
    await vi.advanceTimersByTimeAsync(8000);
    await p;

    expect(liveAnzeige.welle).not.toHaveBeenCalled();
    expect(liveAnzeige.starteEnthuellung).not.toHaveBeenCalled();
    /* Ein eingefrorener Live-Lauf aus der Zeit vor dem Einfrieren wird beim
       Wiederaufsetzen restlos weggeräumt. */
    expect(liveAnzeige.zuruecksetzen).toHaveBeenCalled();
    expect(renderCurrentMode).toHaveBeenCalled();
  });

  it("Fehler mitten im Live-Text: Live-Karte samt Text wird entfernt, normale Fehlerbehandlung", async () => {
    mockeStatusFolge([
      { status: "processing", liveText: "A".repeat(240) },
      { status: "failed", errorReason: "processing_timeout" },
    ]);
    const p = analyzeImage();
    await vi.advanceTimersByTimeAsync(10000);
    await p;

    expect(liveAnzeige.welle).toHaveBeenCalled();
    expect(liveAnzeige.abbrechen).toHaveBeenCalled();
    expect(liveAnzeige.starteEnthuellung).not.toHaveBeenCalled();
    expect(elements.status.textContent).toContain("error.queueFailed");
  });

  it("Abbruch (abandoned) mitten im Live-Text: dito — Karte weg, Abbruch-Meldung", async () => {
    mockeStatusFolge([{ status: "processing", liveText: "A".repeat(240) }, { status: "abandoned" }]);
    const p = analyzeImage();
    await vi.advanceTimersByTimeAsync(10000);
    await p;

    expect(liveAnzeige.abbrechen).toHaveBeenCalled();
    expect(elements.status.textContent).toContain("error.queueAbandoned");
  });

  it("jeder neue Durchgang beginnt mit zurückgesetzter Live-Anzeige", async () => {
    mockeStatusFolge([{ status: "done", result: DONE_RESULT }]);
    const p = analyzeImage();
    await vi.advanceTimersByTimeAsync(8000);
    await p;
    expect(liveAnzeige.zuruecksetzen).toHaveBeenCalled();
  });

  it("v3.0.3 Blick-Führung: der Analyse-Beginn startet die Führung und holt das Auge ins Bild", async () => {
    mockeStatusFolge([{ status: "done", result: DONE_RESULT }]);
    const p = analyzeImage();
    await vi.advanceTimersByTimeAsync(8000);
    await p;
    /* (Rückbauprobe: Wird der Führungs-Start beim Analyse-Beginn entfernt —
       die Verallgemeinerung der Übernahme-Wache auf den ganzen Lauf —,
       werden diese Erwartungen ROT.) */
    expect(liveAnzeige.fuehrungStarten).toHaveBeenCalledTimes(1);
    expect(liveAnzeige.augeInsBild).toHaveBeenCalledTimes(1);
    /* Erst die Wache, dann das Anfahren — ohne Wache darf nie gescrollt werden. */
    expect(liveAnzeige.fuehrungStarten.mock.invocationCallOrder[0]).toBeLessThan(
      liveAnzeige.augeInsBild.mock.invocationCallOrder[0]
    );
  });

  it("v3.0.3: die Wiederaufnahme nach einem Reload startet KEINE Blick-Führung", async () => {
    /* Der Seitenstart ist keine Foto-Wahl — hier darf nichts von selbst
       scrollen (die Wiederaufnahme bleibt beim heutigen, stillen Bild). */
    sessionStorage.setItem("malzime.queueJobId", "job-resumed");
    sessionStorage.setItem("malzime.queueResultToken", "tok-1");
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      if (!String(url).includes("job-status")) return jsonResponse({ ok: true });
      return jsonResponse({ status: "done", result: DONE_RESULT });
    });
    const p = resumeQueueJob();
    await vi.advanceTimersByTimeAsync(8000);
    await p;
    expect(liveAnzeige.fuehrungStarten).not.toHaveBeenCalled();
    expect(liveAnzeige.augeInsBild).not.toHaveBeenCalled();
  });
});
