"use strict"; /* nur so wirft JavaScript beim Schreiben auf einen Text */

/**
 * Kein Text der KI im Protokoll, auch nicht ueber eine Fehlermeldung.
 *
 * ANLASS (Abnahme 22.12.2026): Schickt die KI ein Profil als blossen Text statt
 * als Objekt, scheiterte das Nachtragen fehlender Karten, und JavaScript
 * zitierte den Text in der Meldung: "Cannot create property 'categories' on
 * string 'Du bist ...'". Die Datenschutzerklaerung sagt, dass das
 * Betriebsprotokoll keine Inhalte traegt.
 */
jest.mock("../betriebsprofil", () => require("../test-satz").betriebsprofilMock());

const fs = require("fs");
const path = require("path");
const { runSingleLargeCall, setFetchForTest } = require("../mistral");
const { REQUIRED_CARDS } = require("../mistral-antwort");
const { meldungOhneInhalt } = require("../protokoll-ohne-inhalt");
const { loggeMinorSafety } = require("../job-helfer");
const { _setRateIntervalMs, _resetRateBucket } = require("../throttle");

const GEHEIM = "Du bist zwoelf und heisst Mia";
const SCHLUESSEL_VORHER = process.env.MISTRAL_API_KEY;
let protokoll;

beforeEach(() => {
  process.env.MISTRAL_API_KEY = "test-key-not-real";
  _setRateIntervalMs(0);
  _resetRateBucket();
  protokoll = [];
  for (const art of ["log", "warn", "error"]) {
    jest.spyOn(console, art).mockImplementation((...teile) => protokoll.push(teile.join(" ")));
  }
});
afterEach(() => {
  if (SCHLUESSEL_VORHER === undefined) delete process.env.MISTRAL_API_KEY;
  else process.env.MISTRAL_API_KEY = SCHLUESSEL_VORHER;
  setFetchForTest(null);
  jest.restoreAllMocks();
  _setRateIntervalMs(1000);
  _resetRateBucket();
});

const modus = (text) => ({
  profileText: text,
  categories: Object.fromEntries(REQUIRED_CARDS.map((k) => [k, { label: k, value: text, confidence: 0.8 }])),
});
const antwort = () => ({ hard_facts: {}, standard: modus("sachlich"), beast: modus("zynisch") });

function kiAntwortet(...inhalte) {
  let aufrufe = 0;
  setFetchForTest(async () => {
    const inhalt = inhalte[Math.min(aufrufe++, inhalte.length - 1)];
    return {
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: JSON.stringify(inhalt) }, finish_reason: "stop" }] }),
    };
  });
  return () => aufrufe;
}
const analysiere = () => runSingleLargeCall(Buffer.from("x"), "image/jpeg", () => 60000, "de");

describe.each([
  ["Text", GEHEIM],
  ["Liste", [GEHEIM]],
  ["Zahl", 7],
  ["null", null],
])("ein Profil kommt als %s statt als Objekt", (_art, falsch) => {
  test.each([
    ["standard", "normal", "sachlich"],
    ["beast", "boost", "zynisch"],
  ])("%s: Es zaehlt als fehlend und kommt aus der Nachfrage", async (feld, ziel, text) => {
    const aufrufe = kiAntwortet({ ...antwort(), [feld]: falsch }, antwort());
    const ergebnis = await analysiere();
    expect(aufrufe()).toBe(2);
    expect(ergebnis[ziel].profileText).toBe(text);
    expect(protokoll.join("\n")).not.toContain("incomplete-retry-failed");
    expect(protokoll.join("\n")).not.toContain(GEHEIM);
  });

  test("auch die Nachfrage bringt es nicht: Das andere Profil bleibt, kein Text im Protokoll", async () => {
    kiAntwortet({ ...antwort(), beast: falsch });
    const ergebnis = await analysiere();
    expect(ergebnis.normal.profileText).toBe("sachlich");
    expect(ergebnis.boost).toBeNull();
    expect(protokoll.join("\n")).not.toContain(GEHEIM);
  });
});

/* Echte Fehler von JavaScript, nicht nachgeschriebene Meldungen. */
const wurf = (tun) => {
  try {
    tun();
  } catch (err) {
    return err;
  }
  throw new Error("haette werfen muessen");
};

describe("meldungOhneInhalt", () => {
  test.each([
    ["Feld auf einem Text", () => (GEHEIM.categories = {}), "TypeError"],
    ["in auf einem Text", () => "a" in GEHEIM, "TypeError"],
    ["JSON", () => JSON.parse(GEHEIM), "SyntaxError"],
    ["Bereich", () => "a".repeat(-1), "RangeError"],
  ])("%s: nur die Art des Fehlers", (_name, tun, art) => {
    expect(meldungOhneInhalt(wurf(tun))).toBe(`${art} (Meldung nicht protokolliert)`);
  });
  test("die Gegenprobe: JavaScript zitiert den Text wirklich", () => {
    expect(wurf(() => (GEHEIM.categories = {})).message).toContain(GEHEIM);
  });
  test.each([
    ["Feld von undefined", () => undefined.karten],
    ["Feld setzen auf null", () => (null.karten = 1)],
    ["kein Aufruf", (profil = {}) => profil.karten()],
  ])("%s: Die Meldung nennt nur Namen aus dem Code und bleibt", (_name, tun) => {
    const err = wurf(() => tun());
    expect(err.message).toContain("karten");
    expect(meldungOhneInhalt(err)).toBe(err.message);
  });
  test("eigene Fehler, Verbindungsabriss und gar kein Fehler", () => {
    expect(meldungOhneInhalt(new Error("Mistral 503"))).toBe("Mistral 503");
    expect(meldungOhneInhalt(new TypeError("terminated"))).toBe("terminated");
    expect(meldungOhneInhalt(new TypeError(`terminated ${GEHEIM}`))).not.toContain(GEHEIM);
    expect(meldungOhneInhalt(null)).toBe("");
  });
});

test("der Alarm nennt nur bekannte Karten beim Namen, den Namen waehlt sonst die KI", () => {
  const feld = (f) => ({ modus: "normal", feld: f, grund: "immer" });
  loggeMinorSafety(
    {
      entfernt: [],
      durchgerutscht: ["profileText", "categories.interessen", "categories.Mia12.label", "categories.Mia12"].map(feld),
    },
    "de"
  );
  const alarm = JSON.parse(protokoll.find((z) => z.includes("minor-safety-durchbruch")));
  expect(alarm.felder).toEqual([
    "normal.profileText",
    "normal.categories.interessen",
    "normal.categories.unbekannt.label",
    "normal.categories.unbekannt",
  ]);
  expect(protokoll.join("")).not.toContain("Mia");
});

test.each(["mistral.js", "job-pipelines.js", "handle-process-job.js", "verbindungsfehler.js"])(
  "%s schreibt keine rohe Fehlermeldung ins Protokoll",
  (datei) => {
    const quelle = fs.readFileSync(path.join(__dirname, "..", datei), "utf8");
    const roh = quelle.split("\n").filter((z) => /\berror:.*\.message\b/.test(z));
    /* Der eine erlaubte Fall: der Zaehler, der nie Text der KI in der Hand hat. */
    expect(roh.filter((z) => !z.includes("incrementTotals-error"))).toEqual([]);
  }
);
