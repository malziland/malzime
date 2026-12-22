"use strict";

/* tageswachen-wege.test.js — was Kapazitaets- und Laufzeit-Wache an jedem
   Ausgang tun, und in welcher Reihenfolge (22.12.2026, vor dem Zerlegen von
   `pruefeKapazitaet` und `pruefeLaufzeit` geschrieben).

   Messung, Einstellungssatz, Zustandsdokument, Nachricht und Protokollzeilen
   stehen in EINEM Ablauf. */

let mockSatz;
const mockNotiz = { notiere: () => {} };
jest.mock("../betriebsprofil", () => ({
  geltendeWerte: async () => {
    mockNotiz.notiere("satz");
    return mockSatz;
  },
}));
jest.mock("../db", () => ({ datenbank: () => require("./hilfen/speicher-datenbank").datenbank }));

const speicher = require("./hilfen/speicher-datenbank");
const { mitschreiben } = require("./hilfen/ablauf");
const { SATZ } = require("../test-satz");
const { MISTRAL_MODEL, wirksameZeitgrenzeMs } = require("../config");
const kapazitaet = require("../kapazitaets-wache");
const laufzeit = require("../laufzeit-wache");

const UMGEBUNG = { ...process.env };
let ablauf;
let notiere;
beforeEach(() => {
  speicher.leeren();
  ({ ablauf, notiere } = mitschreiben(speicher));
  mockNotiz.notiere = notiere;
  mockSatz = { werte: { ...SATZ } };
});
afterEach(() => {
  process.env = { ...UMGEBUNG };
  kapazitaet.setClientForTest(null);
  jest.useRealTimers();
  jest.restoreAllMocks();
});
/* Jeder Zugriff dieser Art auf `pfad` scheitert, ab dem `ab`-ten. */
const stoere = (art, pfad, ab = 1) => {
  let gesehen = 0;
  speicher.vor((z) => {
    if (z.art === art && z.pfad === pfad && (gesehen += 1) >= ab) throw new Error(`${art} geht nicht`);
  });
};

describe("Kapazitaets-Wache", () => {
  const DOK = "stats/kapazitaets-wache";
  const JETZT = Date.parse("2026-08-28T06:00:00Z");
  const HEUTE = "2026-08-28";
  let grenzen; /* was die Warteschlange antwortet; ein Fehler wirft */
  const lauf = () => kapazitaet.pruefeKapazitaet();
  beforeEach(() => {
    jest.useFakeTimers({ now: JETZT });
    process.env.GCLOUD_PROJECT = "malzime-test";
    grenzen = { maxConcurrentDispatches: SATZ.parallelitaet, maxDispatchesPerSecond: SATZ.queueRatePerSekunde };
    kapazitaet.setClientForTest({
      queuePath: () => "schlange",
      getQueue: async () => {
        notiere("schlange lesen");
        if (grenzen instanceof Error) throw grenzen;
        return [{ rateLimits: grenzen }];
      },
    });
  });
  const MESSEN = ["schlange lesen", "schlange lesen", "satz"];
  const ENTBLINDET = `set ${DOK} {"blindSeit":null}`;
  const passt = (wert) => ({ auffaellig: false, grund: "stimmt-ueberein", zahlen: { imCode: wert, inDerQueue: wert } });
  const blind = (wert) => ({ auffaellig: false, grund: "nicht-messbar", zahlen: { imCode: wert, inDerQueue: null } });
  const P = SATZ.parallelitaet;
  const R = SATZ.queueRatePerSekunde;
  const weicht = (imCode, inDerQueue) => ({
    auffaellig: true,
    grund: imCode > inDerQueue ? "code-verspricht-zu-viel" : "queue-laeuft-zu-schnell",
    zahlen: { imCode, inDerQueue },
  });
  const text = kapazitaet._baueMeldung;

  test("alles passt: messen, Satz, Zustand zuruecksetzen", async () => {
    expect(await lauf()).toEqual({ ...passt(P), rate: passt(R), meldung: null });
    expect(ablauf).toEqual([...MESSEN, ENTBLINDET]);
  });

  test("ohne Einstellungssatz: eine Fehlerzeile, kein Schreibvorgang", async () => {
    mockSatz = { werte: null };
    expect(await lauf()).toEqual({ gemeldet: false, grund: "kein-einstellungssatz" });
    expect(ablauf).toEqual([
      ...MESSEN,
      `error: ${JSON.stringify({ step: "kapazitaets-wache", grund: "kein Einstellungssatz — kein Abgleich moeglich" })}`,
    ]);
  });

  test("nur die Parallelitaet weicht ab", async () => {
    grenzen.maxConcurrentDispatches = P - 1;
    const b = weicht(P, P - 1);
    expect(await lauf()).toEqual({ ...b, rate: passt(R), parallelitaet: b, meldung: `PARALLELITAET: ${text(b)}` });
    expect(ablauf).toEqual([...MESSEN, ENTBLINDET]);
  });

  test("nur die Rate weicht ab", async () => {
    grenzen.maxDispatchesPerSecond = R * 4;
    const b = weicht(R, R * 4);
    expect(await lauf()).toEqual({ ...b, rate: b, parallelitaet: passt(P), meldung: `RATE: ${text(b)}` });
  });

  test("beide weichen ab: die zu schnelle Warteschlange fuehrt, beide Texte stehen in der Nachricht", async () => {
    grenzen = { maxConcurrentDispatches: P - 1, maxDispatchesPerSecond: R * 4 };
    const p = weicht(P, P - 1);
    const r = weicht(R, R * 4);
    expect(await lauf()).toEqual({
      ...r,
      rate: r,
      parallelitaet: p,
      meldung: `PARALLELITAET: ${text(p)}\n\nRATE: ${text(r)}`,
    });
  });

  test("beide zu langsam: die Parallelitaet fuehrt", async () => {
    grenzen = { maxConcurrentDispatches: P - 1, maxDispatchesPerSecond: R / 2 };
    expect(await lauf()).toMatchObject(weicht(P, P - 1));
  });

  test("laesst sich der Zustand nicht zuruecksetzen, bleibt das still", async () => {
    stoere("set", DOK);
    expect((await lauf()).grund).toBe("stimmt-ueberein");
    expect(ablauf).toEqual([...MESSEN, ENTBLINDET]);
  });

  test("eine Groesse nicht messbar, die andere weicht ab: gemeldet, ohne Zustand", async () => {
    grenzen = { maxDispatchesPerSecond: R * 4 };
    const r = weicht(R, R * 4);
    expect(await lauf()).toEqual({ ...r, rate: r, parallelitaet: blind(P), meldung: `RATE: ${text(r)}` });
    expect(ablauf).toEqual(MESSEN);
  });

  describe("nicht messbar", () => {
    const zeile = (kanal, felder, hinweis) =>
      `${kanal}: ${JSON.stringify({
        step: "kapazitaets-wache",
        status: "nicht-messbar",
        betroffen: ["parallelitaet", "rate"],
        lesefehler: "PERMISSION_DENIED",
        ...felder,
        ...(kanal === "error" ? { severity: "ERROR" } : {}),
        hinweis,
      })}`;
    const EINMALIG = "Einmalig nicht messbar. Haelt es an, folgt eine ERROR-Zeile.";
    const seit = (tag) => `set ${DOK} {"blindSeit":"${tag}"}`;
    beforeEach(() => (grenzen = new Error("PERMISSION_DENIED")));

    test("zum ersten Mal: Zustand lesen, Hinweiszeile, Zustand schreiben", async () => {
      expect(await lauf()).toEqual({ ...blind(P), rate: blind(R), meldung: null });
      expect(ablauf).toEqual([
        ...MESSEN,
        `get ${DOK}`,
        zeile("log", { blindSeit: HEUTE, tage: 1 }, EINMALIG),
        seit(HEUTE),
      ]);
    });

    test("am zweiten Tag: ERROR, der Beginn bleibt stehen", async () => {
      speicher.lege(DOK, { blindSeit: "2026-08-27" });
      await lauf();
      expect(ablauf.slice(3)).toEqual([
        `get ${DOK}`,
        zeile(
          "error",
          { blindSeit: "2026-08-27", tage: 2 },
          "Die Wache kann seit 2 Tagen nicht messen. Sie ist blind — von Hand nachsehen."
        ),
        seit("2026-08-27"),
      ]);
    });

    test("ein zurueckgesetzter Zustand zaehlt ab heute", async () => {
      speicher.lege(DOK, { blindSeit: null });
      await lauf();
      expect(ablauf[4]).toBe(zeile("log", { blindSeit: HEUTE, tage: 1 }, EINMALIG));
    });

    test("Zustand unlesbar: sofort ERROR; ein scheiternder Schreibvorgang bleibt still", async () => {
      stoere("get", DOK);
      stoere("set", DOK);
      expect((await lauf()).grund).toBe("nicht-messbar");
      expect(ablauf.slice(3)).toEqual([
        `get ${DOK}`,
        zeile(
          "error",
          { blindSeit: HEUTE, tage: 1 },
          "Die Wache kann nicht messen UND ihren eigenen Zustand nicht lesen."
        ),
        seit(HEUTE),
      ]);
    });

    test.each([
      ["parallelitaet", { maxDispatchesPerSecond: R }],
      ["rate", { maxConcurrentDispatches: P }],
    ])("nur %s nicht messbar: die Zeile nennt sie, und ein alter Lesefehler steht nicht mehr darin", async (was, g) => {
      await lauf();
      ablauf.length = 0;
      grenzen = g;
      await lauf();
      expect(ablauf).toHaveLength(6);
      expect(JSON.parse(ablauf[4].slice("log: ".length))).toMatchObject({ betroffen: [was], lesefehler: null });
    });
  });
});

describe("Laufzeit-Wache", () => {
  const DOK = "stats/laufzeit-wache";
  const TAGE = "stats/laufzeit-tage";
  const JETZT = Date.parse("2026-08-28T06:00:00Z");
  const HEUTE = "2026-08-28";
  let antwort;
  const melder = async (text) => {
    notiere("push", text);
    if (antwort instanceof Error) throw antwort;
    return antwort;
  };
  const lauf = (m = melder) => laufzeit.pruefeLaufzeit({ melder: m, jetzt: JETZT });
  const tag = (d, s, n = 6) => ({ d, w: Array.from({ length: n }, () => s) });
  const RUHIG = Array.from({ length: 14 }, (_, i) => tag(`2026-08-${11 + i}`, 65));
  const historie = (...letzte) => speicher.lege(TAGE, { tage: [...RUHIG, ...letzte] });
  const langsam = () => historie(tag("2026-08-26", 110), tag("2026-08-27", 95), tag("2026-08-28", 150));
  const ZAHLEN = { jetztSekunden: 110, frueherSekunden: 65, faktor: 1.7 };
  const TEXT = laufzeit._baueMeldung({ grund: "verlangsamung", zahlen: ZAHLEN });
  const LESEN = [`get ${TAGE}`, "satz", `get ${DOK}`];
  const setze = (daten) => `set ${DOK} ${JSON.stringify(daten)}`;
  const SCHREIBFEHLER = `error: ${JSON.stringify({
    severity: "WARNING",
    step: "laufzeit-wache",
    grund: "zustand-nicht-schreibbar",
    dokument: DOK,
    fehler: "set geht nicht",
  })}`;
  const UNLESBAR = `error: ${JSON.stringify({
    severity: "ERROR",
    step: "laufzeit-wache",
    grund: "zustand-unlesbar",
    dokument: DOK,
    fehler: "get geht nicht",
    hinweis:
      "Ohne Zustand weiss die Wache nicht, ob sie einen Einbruch schon gemeldet hat — sie meldet ihn dann taeglich.",
  })}`;
  beforeEach(() => {
    antwort = true;
    langsam();
  });

  test("Historie unlesbar: Fehlerzeile, sonst nichts", async () => {
    stoere("get", TAGE);
    expect(await lauf()).toEqual({ gemeldet: false, grund: "historie-unlesbar" });
    expect(ablauf).toEqual([
      `get ${TAGE}`,
      `error: ${JSON.stringify({
        severity: "ERROR",
        step: "laufzeit-wache",
        grund: "historie-unlesbar",
        fehler: "get geht nicht",
        hinweis: "Ohne die Tageshistorie (stats/laufzeit-tage) sieht die Wache keine Verlangsamung.",
      })}`,
    ]);
  });

  test("haengt die Historie, ist nach fuenf Sekunden Schluss", async () => {
    jest.useFakeTimers({ now: JETZT });
    speicher.vor(({ pfad }) => (pfad === TAGE ? new Promise(() => {}) : undefined));
    const fertig = lauf();
    await jest.advanceTimersByTimeAsync(4999);
    expect(ablauf).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(1);
    expect((await fertig).grund).toBe("historie-unlesbar");
  });

  test("ohne Angaben: jetzige Uhrzeit, kein Versandweg", async () => {
    jest.useFakeTimers({ now: JETZT });
    expect((await laufzeit.pruefeLaufzeit()).grund).toBe("nicht-zugestellt");
  });

  test("ohne Einstellungssatz: Fehlerzeile, Zustand nicht angefasst", async () => {
    mockSatz = { werte: null };
    expect(await lauf()).toEqual({ gemeldet: false, grund: "kein-einstellungssatz" });
    expect(ablauf).toEqual([
      `get ${TAGE}`,
      "satz",
      `error: ${JSON.stringify({ step: "laufzeit-wache", grund: "kein Einstellungssatz — nicht bewertbar" })}`,
    ]);
  });

  test("gemeldet: Einbruch festhalten, senden, dann als gemeldet vermerken", async () => {
    expect(await lauf()).toEqual({ gemeldet: true, grund: "verlangsamung", text: TEXT, zahlen: ZAHLEN });
    expect(ablauf).toEqual([
      ...LESEN,
      setze({ auffaelligSeit: HEUTE }),
      `push ${TEXT}`,
      setze({ auffaelligSeit: HEUTE, gemeldetAm: HEUTE }),
    ]);
  });

  test.each([
    ["ohne Modell im Satz gilt das Standardmodell", undefined, MISTRAL_MODEL],
    ["mit Modell im Satz gilt dessen Grenze", "mistral-large-4", "mistral-large-4"],
  ])("%s", async (_name, modell, erwartet) => {
    mockSatz.modell = modell;
    const nah = (wirksameZeitgrenzeMs(SATZ.singleLargeTimeoutMs, erwartet) * 0.8) / 1000;
    historie(tag("2026-08-26", nah), tag("2026-08-27", nah), tag("2026-08-28", nah));
    expect(await lauf()).toMatchObject({ grund: "nah-an-der-zeitgrenze", zahlen: { grenzeSekunden: Math.round(nah) } });
    ablauf.length = 0;
    speicher.lege(DOK, {});
    historie(tag("2026-08-26", nah - 1), tag("2026-08-27", nah - 1), tag("2026-08-28", nah - 1));
    expect((await lauf()).grund).toBe("verlangsamung");
  });

  test("der Beginn eines bekannten Einbruchs bleibt stehen; nach einer Woche wird wieder gemeldet", async () => {
    speicher.lege(DOK, { auffaelligSeit: "2026-08-20", gemeldetAm: "2026-08-21" });
    expect((await lauf()).gemeldet).toBe(true);
    expect(ablauf.slice(3)).toEqual([
      setze({ auffaelligSeit: "2026-08-20" }),
      `push ${TEXT}`,
      setze({ auffaelligSeit: "2026-08-20", gemeldetAm: HEUTE }),
    ]);
  });

  test("vor weniger als einer Woche gemeldet: still", async () => {
    speicher.lege(DOK, { auffaelligSeit: "2026-08-20", gemeldetAm: "2026-08-22" });
    expect(await lauf()).toEqual({ gemeldet: false, grund: "schon-gemeldet", zahlen: ZAHLEN });
    expect(ablauf).toEqual(LESEN);
  });

  test("erst ein langsamer Messtag: noch nicht anhaltend, nichts geschrieben", async () => {
    historie(tag("2026-08-26", 65, 3), tag("2026-08-27", 65, 3), tag("2026-08-28", 150, 9));
    expect(await lauf()).toMatchObject({ gemeldet: false, grund: "noch-nicht-anhaltend", langsameTage: 1 });
    expect(ablauf).toEqual(LESEN);
  });

  describe("unauffaellig", () => {
    const IM_RAHMEN = { gemeldet: false, grund: "im-rahmen", zahlen: { jetztSekunden: 65, frueherSekunden: 65 } };
    const ruhig = () => historie(tag("2026-08-26", 65), tag("2026-08-27", 65), tag("2026-08-28", 65));

    test("ohne laufenden Einbruch: nichts geschrieben", async () => {
      ruhig();
      expect(await lauf()).toEqual(IM_RAHMEN);
      expect(ablauf).toEqual(LESEN);
    });

    test("Erholung: der Zustand wird zurueckgesetzt", async () => {
      ruhig();
      speicher.lege(DOK, { auffaelligSeit: "2026-08-20", gemeldetAm: "2026-08-21" });
      expect(await lauf()).toEqual(IM_RAHMEN);
      expect(ablauf).toEqual([...LESEN, setze({ auffaelligSeit: null, gemeldetAm: null })]);
    });

    test("zu wenige Analysen sind keine Erholung", async () => {
      speicher.lege(TAGE, { tage: RUHIG.slice(0, 11) }); /* die letzte Messung liegt acht Tage zurueck */
      speicher.lege(DOK, { auffaelligSeit: "2026-08-20" });
      expect((await lauf()).grund).toBe("zu-wenige-analysen");
      expect(ablauf).toEqual(LESEN);
    });

    test("Zustand unlesbar: die Fehlerzeile kommt trotzdem", async () => {
      ruhig();
      stoere("get", DOK);
      expect(await lauf()).toEqual(IM_RAHMEN);
      expect(ablauf).toEqual([...LESEN, UNLESBAR]);
    });
  });

  test.each([
    ["Versandweg meldet false", () => (antwort = false), melder],
    ["Versandweg wirft", () => (antwort = new Error("ntfy weg")), melder],
    ["kein Versandweg", () => {}, null],
  ])("nicht zugestellt (%s): nicht als gemeldet vermerkt", async (_name, vorbereiten, weg) => {
    vorbereiten();
    expect(await lauf(weg)).toEqual({ gemeldet: false, grund: "nicht-zugestellt", zahlen: ZAHLEN });
    expect(ablauf).toEqual([...LESEN, setze({ auffaelligSeit: HEUTE }), ...(weg ? [`push ${TEXT}`] : [])]);
  });

  test("ein Versandweg ohne Rueckmeldung gilt als zugestellt", async () => {
    antwort = undefined;
    expect((await lauf()).gemeldet).toBe(true);
  });

  test("Zustand unlesbar: gemeldet, der Grund nennt den Ausfall, nicht als gemeldet vermerkt", async () => {
    stoere("get", DOK);
    expect(await lauf()).toEqual({ gemeldet: true, grund: "zustand-unlesbar", text: TEXT, zahlen: ZAHLEN });
    expect(ablauf).toEqual([...LESEN, UNLESBAR, setze({ auffaelligSeit: HEUTE }), `push ${TEXT}`]);
  });

  test("laesst sich der Einbruch nicht festhalten, gilt dasselbe", async () => {
    stoere("set", DOK);
    expect(await lauf()).toEqual({ gemeldet: true, grund: "zustand-unlesbar", text: TEXT, zahlen: ZAHLEN });
    expect(ablauf).toEqual([...LESEN, setze({ auffaelligSeit: HEUTE }), SCHREIBFEHLER, `push ${TEXT}`]);
  });

  test("scheitert erst der Vermerk nach dem Versand, bleibt es bei gemeldet", async () => {
    stoere("set", DOK, 2);
    expect(await lauf()).toEqual({ gemeldet: true, grund: "verlangsamung", text: TEXT, zahlen: ZAHLEN });
    expect(ablauf.at(-1)).toBe(SCHREIBFEHLER);
  });

  test("Zustand unlesbar UND nicht zugestellt: nicht gemeldet", async () => {
    stoere("get", DOK);
    antwort = false;
    expect(await lauf()).toEqual({ gemeldet: false, grund: "nicht-zugestellt", zahlen: ZAHLEN });
  });
});
