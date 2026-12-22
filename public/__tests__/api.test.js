import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";
import { setupDOM } from "./setup.js";

/* Mock-Module die api.js importiert */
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

describe("analyzeImage", () => {
  let analyzeImage, state, elements, _setStatus;
  let prepareImage, startGeocoding, renderCurrentMode;

  beforeEach(async () => {
    setupDOM();
    vi.useFakeTimers({ shouldAdvanceTime: true });

    /* Date.now() weit genug in der Zukunft für MIN_INTERACTION_MS */
    vi.setSystemTime(Date.now() + 10000);

    const apiMod = await import("../js/api.js");
    const stateMod = await import("../js/state.js");
    const domMod = await import("../js/dom.js");
    const uiMod = await import("../js/ui.js");
    const exifMod = await import("../js/exif.js");
    const geoMod = await import("../js/geocoding.js");
    const renderMod = await import("../js/render.js");

    analyzeImage = apiMod.analyzeImage;
    state = stateMod.state;
    elements = domMod.elements;
    _setStatus = uiMod.setStatus;
    prepareImage = exifMod.prepareImage;
    startGeocoding = geoMod.startGeocoding;
    renderCurrentMode = renderMod.renderCurrentMode;

    /* State zurücksetzen */
    state.isAnalyzing = false;
    state.requestId = 0;
    state.currentAbortController = null;
    state.lastPrepared = null;
    state.lastFile = null;
    state.lastData = null;
    state.pendingGeocode = null;

    /* Mock-File bereitstellen */
    state.lastFile = new File(["test"], "test.jpg", { type: "image/jpeg" });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("sets isAnalyzing during execution", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          profiles: { normal: { categories: {}, ad_targeting: [], manipulation_triggers: [], profileText: "T" } },
          privacyRisks: [],
          exif: {},
          meta: { requestId: "t", mode: "multimodal" },
        }),
    });
    const promise = analyzeImage();
    expect(state.isAnalyzing).toBe(true);
    await promise;
  });

  it("prevents double invocation", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          profiles: { normal: { categories: {}, ad_targeting: [], manipulation_triggers: [], profileText: "T" } },
          privacyRisks: [],
          exif: {},
          meta: {},
        }),
    });
    const p1 = analyzeImage();
    const p2 = analyzeImage();
    await p1;
    await p2;
    /* Eingereiht wird genau einmal. Gezaehlt werden nur die Einreih-Aufrufe:
       Seit 16.09.2026 meldet der Lauf den Fall "Einreihen ohne Auftragsnummer"
       (diese Attrappe liefert keine) ueber denselben fetch an die
       Fehlererfassung — das ist ein zweiter Aufruf, aber keine zweite Analyse. */
    const einreihungen = globalThis.fetch.mock.calls.filter(([url]) => String(url).includes("/api/enqueue"));
    expect(einreihungen).toHaveLength(1);
  });

  it("shows error when no file selected", async () => {
    state.lastFile = null;
    /* fileInput.files muss leer sein */
    Object.defineProperty(elements.fileInput, "files", { value: [], configurable: true });
    await analyzeImage();
    expect(elements.status.textContent).toBe("error.noFile");
  });

  it("shows error for oversized file", async () => {
    state.lastFile = new File([new ArrayBuffer(30 * 1024 * 1024)], "big.jpg", { type: "image/jpeg" });
    await analyzeImage();
    expect(elements.status.textContent).toBe("error.fileTooLarge");
  });

  /* P1-K12: bis 21.12.2026 stumm — ein Mensch mit Autofill sah dann nichts. */
  it("honeypot trigger: nothing is uploaded, a message is shown", async () => {
    const netz = vi.spyOn(globalThis, "fetch");
    /* Honeypot-Feld erstellen und befüllen */
    const hp = document.createElement("input");
    hp.id = "website";
    hp.value = "spam";
    document.body.appendChild(hp);
    await analyzeImage();
    expect(elements.status.textContent).toContain("error.queueFailed");
    expect(netz.mock.calls.some(([u]) => String(u).includes("/api/enqueue"))).toBe(false);
    expect(state.isAnalyzing).toBe(false);
  });

  it("shows hard-limit message on 429 with blocked:limit body", async () => {
    /* v1.10.6: 429 mit blocked:"limit" → harter Stundenlimit-Treffer, kein Auto-Retry.
       Setup mit response.clone() damit der Code den Body lesen kann. */
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: false,
      status: 429,
      clone: function () {
        return this;
      },
      json: () => Promise.resolve({ blocked: "limit", retryAfterSeconds: 600 }),
      text: () => Promise.resolve('{"blocked":"limit","retryAfterSeconds":600}'),
    });
    await analyzeImage();
    /* UX-2026-10-03-47: Der Limit-Hinweis sagt alles — keine zweite Zeile
       daneben (bis dahin stand hier „Zu viele Anfragen aus eurem Netzwerk"). */
    expect(elements.limitBanner.classList.contains("active")).toBe(true);
    expect(elements.status.textContent).toBe("");
  });

  it("429 ohne Merkmal (Sperre je Netzwerk-Adresse) zeigt den Netzwerk-Text, nicht „KI überlastet“", async () => {
    /* Unabhängig von der Reihenfolge: Der Limit-Hinweis ist zu Beginn aus. */
    elements.limitBanner.classList.remove("active");
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: false,
      status: 429,
      clone: function () {
        return this;
      },
      json: () => Promise.resolve({ error: "Rate limit exceeded" }),
      text: () => Promise.resolve('{"error":"Rate limit exceeded"}'),
    });
    await analyzeImage();
    expect(elements.status.textContent).toContain("error.rateLimit");
    expect(elements.status.textContent).not.toContain("error.serverBusy");
    expect(elements.limitBanner.classList.contains("active")).toBe(false);
  });

  it("shows user-friendly message on 413", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: false,
      status: 413,
      text: () => Promise.resolve("{}"),
    });
    await analyzeImage();
    expect(elements.status.textContent).toContain("error.imageTooLarge");
  });

  it("shows user-friendly message on 400", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: false,
      status: 400,
      text: () => Promise.resolve("{}"),
    });
    await analyzeImage();
    expect(elements.status.textContent).toContain("error.invalidFormat");
  });

  /* Seit 17.12.2026: erst nach zwei stillen Wiederholungen (js/einreichen.js). */
  it("handles network error", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network"));
    const lauf = analyzeImage();
    await vi.advanceTimersByTimeAsync(2000 + 5000 + 100);
    await lauf;
    const einreihungen = globalThis.fetch.mock.calls.filter(([url]) => String(url).includes("/api/enqueue"));
    expect(einreihungen).toHaveLength(3);
    expect(elements.status.textContent).toContain("error.networkError");
    /* Die Fehlermeldung nennt die Zahl der Versuche — nie die Einreichung. */
    const meldungen = globalThis.fetch.mock.calls
      .filter(([url]) => String(url).includes("/api/errors"))
      .map(([, opt]) => JSON.parse(opt.body));
    const netz = meldungen.find((m) => m.phase === "queue-network");
    expect(netz.versuche).toBe(3);
    const einreichung = JSON.parse(einreihungen[0][1].body).einreichung;
    expect(JSON.stringify(meldungen)).not.toContain(einreichung);
  });

  it("abgerissene Verbindung: still neu versucht, dieselbe Einreichung, kein Fehler, wenn der zweite Versuch durchgeht", async () => {
    let einreihungen = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      if (!String(url).includes("/api/enqueue")) {
        return { ok: true, status: 200, json: async () => ({ status: "done", result: null }) };
      }
      einreihungen += 1;
      if (einreihungen === 1) throw new TypeError("Load failed");
      return { ok: true, status: 200, json: async () => ({ jobId: "j1", resultToken: "r1" }) };
    });
    const lauf = analyzeImage();
    await vi.waitFor(() => expect(einreihungen).toBe(1));
    await vi.advanceTimersByTimeAsync(100);
    expect(elements.scanText.textContent).toBe("scan.verbindungWackelt");
    expect(elements.status.textContent).not.toContain("error.networkError");
    await vi.advanceTimersByTimeAsync(2000);
    await vi.waitFor(() => expect(einreihungen).toBe(2));
    const rumpfe = globalThis.fetch.mock.calls
      .filter(([url]) => String(url).includes("/api/enqueue"))
      .map(([, opt]) => JSON.parse(opt.body));
    expect(rumpfe[0].einreichung).toMatch(/^[A-Za-z0-9-]{16,64}$/);
    expect(rumpfe[1].einreichung).toBe(rumpfe[0].einreichung);
    state.requestId += 1; /* Lauf beenden, das Abholen ist hier nicht Gegenstand */
    await vi.advanceTimersByTimeAsync(5000);
    await lauf;
    expect(elements.status.textContent).not.toContain("error.networkError");
  });

  it("Antwort ohne Auftrag nach einer Wiederholung: die Meldung nennt die Versuche (Fund d)", async () => {
    let einreihungen = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      if (!String(url).includes("/api/enqueue")) return { ok: true, status: 204, json: async () => ({}) };
      einreihungen += 1;
      if (einreihungen === 1) throw new TypeError("Load failed");
      return { ok: true, status: 200, json: async () => ({}) };
    });
    const lauf = analyzeImage();
    await vi.advanceTimersByTimeAsync(2000 + 100);
    await lauf;
    const meldung = globalThis.fetch.mock.calls
      .filter(([url]) => String(url).includes("/api/errors"))
      .map(([, opt]) => JSON.parse(opt.body))
      .find((m) => m.phase === "einreihen-ohne-auftrag");
    expect(meldung.versuche).toBe(2);
  });

  /* Datenschutzerklaerung, Abschnitt „Das kleine Foto geht an unseren Server“:
     mit dabei NUR Kamera, Sprache, die Zufallsnummer des Durchgangs und (seit
     17.12.2026) die zweite Zufallsnummer gegen doppeltes Ankommen. Ein neues
     Feld im Upload macht diesen Test rot — und braucht zuerst den Text. */
  it("der Upload schickt genau die Felder, die die Datenschutzerklaerung nennt", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: false, status: 400, json: async () => ({}) });
    await analyzeImage();
    const [, opt] = globalThis.fetch.mock.calls.find(([url]) => String(url).includes("/api/enqueue"));
    expect(Object.keys(JSON.parse(opt.body)).sort()).toEqual(
      ["einreichung", "exif", "filename", "imageBase64", "lang", "mimeType", "traceId"].sort()
    );
  });

  it("jedes Foto bekommt eine eigene Einreichung", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: false, status: 400, json: async () => ({}) });
    await analyzeImage();
    state.lastPrepared = null;
    await analyzeImage();
    const rumpfe = globalThis.fetch.mock.calls
      .filter(([url]) => String(url).includes("/api/enqueue"))
      .map(([, opt]) => JSON.parse(opt.body));
    expect(rumpfe).toHaveLength(2);
    expect(rumpfe[0].einreichung).not.toBe(rumpfe[1].einreichung);
  });

  it("injects GPS data client-side", async () => {
    prepareImage.mockResolvedValue({
      imageBase64: "QUFB",
      exif: { make: "Apple" },
      gps: { latitude: 48.2, longitude: 16.3 },
      dateTimeOriginal: "2025-01-01T12:00:00Z",
    });
    state.lastPrepared = null;

    /* Seit v2.10 laeuft jede Analyse ueber die Warteschlange — der GPS-Teil
       selbst ist unveraendert: Die Koordinaten verlassen den Browser nie und
       werden erst beim Rendern ins Ergebnis gelegt. */
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      const u = String(url);
      if (u.includes("/api/enqueue")) return { ok: true, status: 200, json: async () => ({ jobId: "job-gps" }) };
      if (u.includes("job-status")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            status: "done",
            result: {
              profiles: {
                normal: { categories: {}, ad_targeting: [], manipulation_triggers: [], profileText: "T" },
              },
              privacyRisks: [],
              exif: {},
              meta: {},
            },
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    });

    const lauf = analyzeImage();
    await vi.advanceTimersByTimeAsync(8000);
    await lauf;

    expect(renderCurrentMode).toHaveBeenCalled();
    const data = renderCurrentMode.mock.calls[0][0];
    expect(data.exif.gpsLatitude).toBe(48.2);
    expect(data.exif.gpsLongitude).toBe(16.3);
    expect(data.exif.dateTimeOriginal).toBe("2025-01-01T12:00:00Z");
  });

  it("starts geocoding when GPS is present", async () => {
    prepareImage.mockResolvedValue({
      imageBase64: "QUFB",
      exif: {},
      gps: { latitude: 48.0, longitude: 16.0 },
      dateTimeOriginal: null,
    });
    state.lastPrepared = null;

    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          profiles: { normal: { categories: {}, ad_targeting: [], manipulation_triggers: [], profileText: "T" } },
          privacyRisks: [],
          exif: {},
          meta: {},
        }),
    });

    await analyzeImage();
    expect(startGeocoding).toHaveBeenCalledWith(48.0, 16.0);
  });

  it("resets isAnalyzing after completion", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          profiles: { normal: { categories: {}, ad_targeting: [], manipulation_triggers: [], profileText: "T" } },
          privacyRisks: [],
          exif: {},
          meta: {},
        }),
    });
    await analyzeImage();
    /* FIX 3: kein End-Modal mehr — der Durchgang ist direkt abgeschlossen. */
    expect(state.isAnalyzing).toBe(false);
  });
});
