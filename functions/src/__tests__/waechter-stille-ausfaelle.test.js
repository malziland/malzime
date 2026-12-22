"use strict";

/* Der Waechter des Aufraeumdienstes ueber Ausfaelle, die sich nicht selbst
   melden (P5-K01, P5-K03, P5-K04, P5-K06): je Stoerung EINE Fehlerzeile, nach
   24 Stunden die naechste. Dazu die Erinnerung, die ihm zuarbeitet: taeglicher
   Lauf, hoechstens ein Push je Zusage und Kalenderwoche.
   Echte Module gegen eine Datenbank im Arbeitsspeicher. */

jest.mock("../db", () => ({ datenbank: () => require("./hilfen/speicher-datenbank").datenbank }));
jest.mock("../betriebsprofil", () => require("../test-satz").betriebsprofilMock());

const speicher = require("./hilfen/speicher-datenbank");
const { pruefeAlleZusagen } = require("../handle-erinnerung");

const MIN = 60 * 1000;
const STUNDE = 60 * MIN;
const TAG = 24 * STUNDE;
/* Montag, 11.01.2027, 9 Uhr Wien. */
const JETZT = Date.UTC(2027, 0, 11, 8, 0, 0);

let waechter;
let fehler;
beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
  jest.setSystemTime(JETZT);
  speicher.leeren();
  jest.isolateModules(() => {
    waechter = require("../erinnerungs-waechter");
  });
  fehler = jest.spyOn(console, "error").mockImplementation(() => {});
  jest.spyOn(console, "warn").mockImplementation(() => {});
  jest.spyOn(console, "log").mockImplementation(() => {});
  /* Ausgangslage: alles gesund. */
  speicher.lege("config/erinnerung", { letzterErfolg: JETZT });
  speicher.lege("stats/tages-wache", { letzterLauf: JETZT });
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

const zeilen = () => fehler.mock.calls.map(([z]) => JSON.parse(z));
const lauf = () => waechter.pruefeErinnerungsLebenszeichen(5);
/* n Laeufe im Minutentakt, wie der Aufraeumdienst. */
async function minuten(n) {
  for (let i = 0; i < n; i += 1) {
    await lauf();
    jest.setSystemTime(Date.now() + MIN);
  }
}

describe("Wartungsmodus laenger als 60 Minuten an (P5-K06)", () => {
  test.each([
    [59 * MIN, 0],
    [60 * MIN, 0],
    [61 * MIN, 1],
  ])("seit %i ms an: %i Fehlerzeilen", async (dauer, anzahl) => {
    speicher.lege("config/maintenance", { enabled: true, updatedAt: JETZT - dauer });
    await lauf();
    expect(zeilen()).toHaveLength(anzahl);
    if (anzahl)
      expect(zeilen()[0]).toMatchObject({ severity: "ERROR", error: "wartungsmodus-laenger-an", minuten: 61 });
  });

  test("aus: keine Meldung, auch wenn das Dokument alt ist", async () => {
    speicher.lege("config/maintenance", { enabled: false, updatedAt: JETZT - 30 * TAG });
    await lauf();
    expect(zeilen()).toEqual([]);
  });

  test("ohne Zeitpunkt ist die Dauer unbekannt: gemeldet wird trotzdem", async () => {
    speicher.lege("config/maintenance", { enabled: true });
    await lauf();
    expect(zeilen()).toMatchObject([{ error: "wartungsmodus-laenger-an", minuten: null }]);
  });
});

describe("eine Fehlerzeile je Stoerung und Tag (P5-K01)", () => {
  beforeEach(() => speicher.lege("config/maintenance", { enabled: true, updatedAt: JETZT - 2 * STUNDE }));

  test("zehn Laeufe hintereinander: eine Zeile; nach 24 Stunden die naechste", async () => {
    await minuten(10);
    expect(zeilen()).toHaveLength(1);
    jest.setSystemTime(JETZT + TAG - MIN);
    await lauf();
    expect(zeilen()).toHaveLength(1);
    jest.setSystemTime(JETZT + TAG);
    await lauf();
    expect(zeilen()).toHaveLength(2);
  });

  test("eine zweite Instanz sieht den Merker und schweigt", async () => {
    await lauf();
    let andere;
    jest.isolateModules(() => {
      andere = require("../erinnerungs-waechter");
    });
    await andere.pruefeErinnerungsLebenszeichen(5);
    expect(zeilen()).toHaveLength(1);
  });

  test("laesst sich der Merker nicht schreiben, schweigt wenigstens dieselbe Instanz", async () => {
    speicher.vor(({ art, pfad }) => {
      if (art === "set" && pfad === "stats/waechter") throw new Error("weg");
    });
    await minuten(3);
    expect(zeilen()).toHaveLength(1);
  });

  test("eine NEUE Stoerung innerhalb von 24 Stunden meldet wieder", async () => {
    await lauf();
    jest.setSystemTime(JETZT + 5 * STUNDE);
    speicher.lege("config/maintenance", { enabled: true, updatedAt: JETZT + 3 * STUNDE });
    await lauf();
    expect(zeilen()).toHaveLength(2);
  });
});

describe("Lebenszeichen der taeglichen Wache (P5-K03)", () => {
  test.each([
    [2 * TAG, 0],
    [2 * TAG + STUNDE, 0],
    [2 * TAG + STUNDE + MIN, 1],
  ])("letzter Lauf vor %i ms: %i Fehlerzeilen", async (alter, anzahl) => {
    speicher.lege("stats/tages-wache", { letzterLauf: JETZT - alter });
    await lauf();
    expect(zeilen()).toHaveLength(anzahl);
    if (anzahl) expect(zeilen()[0]).toMatchObject({ severity: "ERROR", error: "tageswache-lebenszeichen-veraltet" });
  });

  test("noch nie gelaufen: erst Frist ab dem ersten Blick, dann Fehlerzeile", async () => {
    speicher.leeren();
    speicher.lege("config/erinnerung", { letzterErfolg: JETZT + 3 * TAG });
    await lauf();
    expect(zeilen()).toEqual([]);
    expect(speicher.lies("stats/tages-wache")).toEqual({ beobachtetSeit: JETZT });
    jest.setSystemTime(JETZT + 2 * TAG + 2 * STUNDE);
    await lauf();
    expect(zeilen()).toMatchObject([{ error: "tageswache-lebenszeichen-veraltet", letzterLauf: null }]);
  });

  test("das geschriebene Lebenszeichen beruhigt den Waechter", async () => {
    speicher.lege("stats/tages-wache", { letzterLauf: JETZT - 9 * TAG });
    await waechter.schreibeTageswacheLebenszeichen();
    await lauf();
    expect(zeilen()).toEqual([]);
  });
});

test("eine haengende Datenbank haelt den Waechter hoechstens fuenf Sekunden auf (P5-K09)", async () => {
  speicher.vor(({ art }) => (art === "get" ? new Promise(() => {}) : undefined));
  let fertig = false;
  const p = lauf().then(() => {
    fertig = true;
  });
  await jest.advanceTimersByTimeAsync(5000);
  expect(fertig).toBe(true);
  await p;
});

describe("die Erinnerung laeuft taeglich, erinnert woechentlich", () => {
  const datum = (vorTagen) =>
    new Intl.DateTimeFormat("de-AT", {
      timeZone: "Europe/Vienna",
      day: "numeric",
      month: "long",
      year: "numeric",
    }).format(new Date(JETZT - vorTagen * TAG));
  let pushAntwort;
  let pushs;
  const abruf = async (url, optionen) => {
    if (String(url).endsWith("/datenschutz.html"))
      return {
        ok: true,
        text: async () => `Zero Data Retention … zuletzt am ${datum(178)} überprüft und dokumentiert`,
      };
    if (String(url).endsWith("/barrierefreiheit.html"))
      return { ok: true, text: async () => `zuletzt gepr&uuml;ft am ${datum(5)}, auf Grundlage` };
    pushs.push(JSON.parse(optionen.body));
    return pushAntwort;
  };
  const erinnere = (jetzt) => {
    jest.setSystemTime(jetzt);
    return pruefeAlleZusagen({ ntfyUrl: "https://ntfy.test", ntfyTopic: "t", abruf, jetzt });
  };
  let stummVorher;
  beforeEach(() => {
    pushs = [];
    pushAntwort = { ok: true, status: 200 };
    stummVorher = process.env.NTFY_STUMM;
    delete process.env.NTFY_STUMM;
  });
  afterEach(() => {
    if (stummVorher !== undefined) process.env.NTFY_STUMM = stummVorher;
  });

  test("sieben Tage Montag bis Sonntag: ein Push; am naechsten Montag der zweite", async () => {
    for (let tag = 0; tag < 7; tag += 1) await erinnere(JETZT + tag * TAG);
    expect(pushs).toHaveLength(1);
    await erinnere(JETZT + 7 * TAG);
    expect(pushs).toHaveLength(2);
  });

  test("ein Lauf ohne Push schreibt kein leeres Wochenfeld (es loeschte bei Firestore das alte)", async () => {
    const geschrieben = [];
    speicher.vor(({ art, pfad, daten }) => {
      if (art === "set" && pfad === "config/erinnerung") geschrieben.push(daten);
    });
    await erinnere(JETZT);
    await erinnere(JETZT + TAG);
    expect(geschrieben[1].gesendetWoche).toEqual({ zdr: "2027-01-11" });
  });

  test("Push scheitert: eine Fehlerzeile des Waechters, am naechsten Morgen neuer Versuch, danach Ruhe", async () => {
    pushAntwort = { ok: false, status: 500, text: async () => "" };
    expect((await erinnere(JETZT)).zdr).toMatchObject({ gesendet: false, grund: "ntfy-fehlgeschlagen" });
    /* Die Erinnerung selbst bleibt leise: Ihr Dienst steht in keiner Alarmregel. */
    expect(zeilen()).toEqual([]);
    speicher.lege("stats/tages-wache", { letzterLauf: JETZT + TAG });
    await minuten(5);
    expect(zeilen()).toMatchObject([{ severity: "ERROR", error: "erinnerung-push-nicht-zugestellt" }]);

    pushAntwort = { ok: true, status: 200 };
    expect((await erinnere(JETZT + TAG)).zdr.gesendet).toBe(true);
    await lauf();
    expect(zeilen()).toHaveLength(1);
  });

  test("im Emulator geht nichts hinaus (P5-K14)", async () => {
    process.env.FUNCTIONS_EMULATOR = "true";
    try {
      await erinnere(JETZT);
    } finally {
      delete process.env.FUNCTIONS_EMULATOR;
    }
    expect(pushs).toEqual([]);
  });

  test("abgeschaltete Benachrichtigungen (Platzhalter none) sind kein Fehlschlag", async () => {
    const r = await pruefeAlleZusagen({ ntfyUrl: "none", ntfyTopic: "none", abruf, jetzt: JETZT });
    expect(r.zdr.grund).toBe("keine-ntfy-konfiguration");
    expect(speicher.lies("config/erinnerung").pushGescheitert).toBeNull();
  });
});
