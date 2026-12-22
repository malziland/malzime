/**
 * foto-laden-wege.test.js — was beim Laden des Fotos aus dem Zwischenspeicher
 * je Versuch geschieht, und in welcher Reihenfolge (22.12.2026, vor dem
 * Zerlegen von ladeVomSpeicher geschrieben).
 *
 * queue-storage-laden.test.js faehrt die echte Bibliothek gegen einen lokalen
 * Schein-Speicher. Hier steht jeder Schritt in EINEM Ablauf: Pause, Zugang,
 * Abruf, Verwerfen der Antwort, Protokollzeile, Ergebnis.
 */
const { setBucketForTest, loadImage, _setWartenForTest, _setVersuchZeitlimitForTest } = require("../queue-storage");
const { zeileAlsText } = require("./hilfen/als-text");

const PFAD = "queue-uploads/a b.png";
const ADRESSE = "https://storage.googleapis.com/storage/v1/b/fach/o/queue-uploads%2Fa%20b.png?alt=media";
const BILD = Buffer.from("bild");

let ablauf;
let dienst;
let antworten;
const echterAbruf = global.fetch;

beforeEach(() => {
  ablauf = [];
  dienst = {
    authClient: {
      getAccessToken: async () => {
        ablauf.push("zugang");
        return "z";
      },
    },
    /* Pruefsumme der Attrappe: die Laenge. */
    crc32cGenerator: () => {
      let laenge = 0;
      return { update: (b) => (laenge = b.length), toString: () => String(laenge) };
    },
  };
  setBucketForTest({ name: "fach", storage: dienst });
  _setWartenForTest(async (ms) => ablauf.push(`pause ${ms}`));
  jest.spyOn(Math, "random").mockReturnValue(0.25);
  global.fetch = async (url, { headers, signal, ...rest }) => {
    ablauf.push(`abruf ${url} ${headers.Authorization}`);
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(Object.keys(headers)).toEqual(["Authorization"]);
    expect(rest).toEqual({});
    const naechste = antworten.length > 1 ? antworten.shift() : antworten[0];
    if (naechste instanceof Error) throw naechste;
    return naechste;
  };
  for (const art of ["log", "warn", "error"])
    jest.spyOn(console, art).mockImplementation((...a) => ablauf.push(`${art}: ${zeileAlsText(...a)}`));
});
afterEach(() => {
  global.fetch = echterAbruf;
  setBucketForTest(null);
  _setWartenForTest(null);
  _setVersuchZeitlimitForTest(null);
  jest.restoreAllMocks();
});

const kopf = (felder) => ({ get: (name) => felder[name] ?? null });
const gut = (felder = { "content-type": "image/png; charset=x", "x-goog-hash": "crc32c=4,md5=y" }) => ({
  ok: true,
  status: 200,
  headers: kopf(felder),
  arrayBuffer: async () => BILD,
});
const status = (code, body = { cancel: async () => ablauf.push("verworfen") }) => ({
  ok: false,
  status: code,
  headers: kopf({}),
  body,
});
const fehler = (name, felder = {}) => Object.assign(new Error("geheim queue-uploads/a b.png"), { name }, felder);
const abriss = () => Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } });

async function lade(...folge) {
  antworten = folge;
  try {
    const { buffer, mimeType, ...rest } = await loadImage(PFAD);
    expect(rest).toEqual({});
    ablauf.push(`bild ${buffer} ${mimeType}`);
  } catch (err) {
    ablauf.push(`wirft ${err.code ?? err.name}: ${err.message}`);
  }
  return ablauf;
}

const VERSUCH = ["zugang", `abruf ${ADRESSE} Bearer z`];
const PAUSE = (n) => `pause ${2 ** n * 1000 + 250}`;
const WARNUNG = (art, ursache = null) =>
  `warn: ${JSON.stringify({ severity: "WARNING", step: "bild-laden", status: "error", fehler: art, ursache })}`;
const FERTIG = "bild bild image/png";

test("jeder Versuch hat hoechstens 30 Sekunden", async () => {
  const frist = jest.spyOn(AbortSignal, "timeout");
  await lade(status(503), gut());
  expect(frist.mock.calls).toEqual([[30_000], [30_000]]);
});

test("auf Anhieb: ein Zugang, ein Abruf, keine Zeile; der Typ ohne Zusatz", async () => {
  expect(await lade(gut())).toEqual([...VERSUCH, FERTIG]);
});

test.each([
  ["kein Typ, keine Pruefsumme genannt", {}, "bild bild image/jpeg"],
  ["nur md5 genannt", { "x-goog-hash": "md5=y", "content-type": "image/png" }, FERTIG],
  ["Pruefsumme an zweiter Stelle", { "x-goog-hash": "md5=y, crc32c=4", "content-type": "image/png" }, FERTIG],
])("%s: angenommen", async (_name, felder, ende) => {
  expect(await lade(gut(felder))).toEqual([...VERSUCH, ende]);
});

test("ohne Pruefsummen-Erzeuger wird nicht geprueft", async () => {
  delete dienst.crc32cGenerator;
  expect((await lade(gut({ "x-goog-hash": "crc32c=9" }))).at(-1)).toBe("bild bild image/jpeg");
});

test("falsche Pruefsumme: neu mit Pause und neuem Zugang", async () => {
  expect(await lade(gut({ "x-goog-hash": "crc32c=9" }), gut())).toEqual([...VERSUCH, PAUSE(1), ...VERSUCH, FERTIG]);
});

test("bleibt sie falsch: vier Versuche, dann Warnung und Fehler", async () => {
  expect(await lade(gut({ "x-goog-hash": "crc32c=9" }))).toEqual([
    ...VERSUCH,
    PAUSE(1),
    ...VERSUCH,
    PAUSE(2),
    ...VERSUCH,
    PAUSE(3),
    ...VERSUCH,
    WARNUNG("CONTENT_DOWNLOAD_MISMATCH"),
    "wirft CONTENT_DOWNLOAD_MISMATCH: Bildspeicher: Pruefsumme stimmt nicht",
  ]);
});

test.each([408, 429, 500, 502, 503, 504])("%i: Antwort verwerfen, dann neu", async (code) => {
  expect(await lade(status(code), gut())).toEqual([...VERSUCH, "verworfen", PAUSE(1), ...VERSUCH, FERTIG]);
});

test.each([400, 401, 403, 404, 501])("%i: Antwort verwerfen, sofort Fehler, kein zweiter Versuch", async (code) => {
  expect(await lade(status(code), gut())).toEqual([
    ...VERSUCH,
    "verworfen",
    WARNUNG(String(code)),
    `wirft ${code}: Bildspeicher HTTP ${code}`,
  ]);
});

test.each([
  ["kein Rumpf", null],
  ["Verwerfen nicht moeglich", {}],
  ["Verwerfen scheitert", { cancel: async () => { throw new Error("x"); } }], // prettier-ignore
])("%s: der Status zaehlt trotzdem", async (_name, body) => {
  expect(await lade(status(503, body), gut())).toEqual([...VERSUCH, PAUSE(1), ...VERSUCH, FERTIG]);
});

test("Abriss und Zeitueberschreitung: neu", async () => {
  expect(await lade(abriss(), fehler("TimeoutError", { code: 23 }), gut())).toEqual([
    ...VERSUCH,
    PAUSE(1),
    ...VERSUCH,
    PAUSE(2),
    ...VERSUCH,
    FERTIG,
  ]);
});

test("Abriss mitten im Bild: neu", async () => {
  const mitten = { ...gut(), arrayBuffer: async () => { throw abriss(); } }; // prettier-ignore
  expect(await lade(mitten, gut())).toEqual([...VERSUCH, PAUSE(1), ...VERSUCH, FERTIG]);
});

test("geworfen wird der LETZTE Fehler, mit seiner Ursache in der Warnung", async () => {
  dienst.retryOptions = { maxRetries: 1 };
  expect(await lade(status(503), abriss())).toEqual([
    ...VERSUCH,
    "verworfen",
    PAUSE(1),
    ...VERSUCH,
    WARNUNG("TypeError", { code: "ECONNRESET", text: null }),
    "wirft TypeError: fetch failed",
  ]);
});

test("ein anderer Fehler beim Abruf: sofort, ohne seinen Text im Protokoll", async () => {
  expect(await lade(fehler("SyntaxError"), gut())).toEqual([
    ...VERSUCH,
    WARNUNG("unbekannt"),
    "wirft SyntaxError: geheim queue-uploads/a b.png",
  ]);
});

test("kein Zugang: sofort Fehler, auch bei einem Verbindungsabriss; kein Abruf", async () => {
  dienst.authClient.getAccessToken = async () => {
    ablauf.push("zugang");
    throw abriss();
  };
  expect(await lade(gut())).toEqual([
    "zugang",
    WARNUNG("TypeError", { code: "ECONNRESET", text: null }),
    "wirft TypeError: fetch failed",
  ]);
});

test("Zugang als Objekt eines anderen Anmeldewegs", async () => {
  dienst.authClient.getAccessToken = async () => ({ token: "obj" });
  expect(await lade(gut())).toEqual([`abruf ${ADRESSE} Bearer obj`, FERTIG]);
});

describe("Regeln der Bibliothek", () => {
  const abrufe = (folge) => folge.filter((z) => z.startsWith("abruf")).length;

  test.each([
    ["Wiederholen abgeschaltet", { autoRetry: false, maxRetries: 5 }, 1],
    ["Wiederholen ohne Angabe", { autoRetry: undefined, maxRetries: 1 }, 2],
    ["eigene Anzahl", { maxRetries: 2 }, 3],
    ["null Wiederholungen", { maxRetries: 0 }, 1],
    ["keine brauchbare Anzahl", { maxRetries: "5" }, 4],
  ])("%s", async (_name, regeln, anzahl) => {
    dienst.retryOptions = regeln;
    expect(abrufe(await lade(status(503)))).toBe(anzahl);
  });

  test("Faktor und Deckel der Pause", async () => {
    dienst.retryOptions = { retryDelayMultiplier: 3, maxRetryDelay: 5, maxRetries: 2 };
    expect((await lade(status(503))).filter((z) => z.startsWith("pause"))).toEqual(["pause 3250", "pause 5000"]);
  });

  test("eigene Adresse ohne doppelten Schraegstrich", async () => {
    dienst.apiEndpoint = "http://127.0.0.1:9//";
    expect((await lade(gut()))[1]).toMatch(/^abruf http:\/\/127\.0\.0\.1:9\/storage\/v1\/b\/fach\/o\//);
  });
});
