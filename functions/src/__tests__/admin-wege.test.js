/**
 * admin-wege.test.js — was die Verwaltung an jedem Ausgang tut, und in welcher
 * Reihenfolge (22.12.2026, vor dem Zerlegen von `handleAdmin` geschrieben).
 *
 * Aenderungen, Protokollzeilen und Antwort stehen in EINEM Ablauf und werden
 * als Ganzes verglichen. Token- und Nonce-Pruefung sind echt; nur das Einloesen
 * in der Datenbank ist nachgestellt.
 */
jest.mock("../counter", () => ({
  getStats: jest.fn(),
  boostLimit: jest.fn(),
  resetCounter: jest.fn(),
  setMaintenanceMode: jest.fn(),
  getMaintenanceStatus: jest.fn(),
}));
jest.mock("../auth", () => ({
  ...jest.requireActual("../auth"),
  consumeNonce: jest.fn(),
  cleanupNonces: jest.fn(),
}));

const counter = require("../counter");
const auth = require("../auth");
const { createAdminToken, createNonce } = auth;
const { zeileAlsText } = require("./hilfen/als-text");
const { handleAdmin } = require("../handle-admin");

const GEHEIM = "geheimes-verwaltungswort";
const JETZT = 1_800_000_000_000;
const STATISTIK = { current: { limit: 500 } };

let ablauf;
let welt;
let geheimnisGelesen;
const tut = (name, vorgabe) =>
  function (...args) {
    ablauf.push(args.length ? `${name} ${JSON.stringify(args)}` : name);
    const w = name in welt ? welt[name] : vorgabe;
    if (w instanceof Error) return Promise.reject(w);
    return Promise.resolve(w);
  };

/* Eine Seite, auf das reduziert, was sie sagt und wohin sie fuehrt. */
function seiteAlsText(html) {
  const teil = (muster) => (html.match(muster) || [])[1];
  const nonce = teil(/name="nonce" value="([^"]*)"/);
  return [
    teil(/<title>([^<]*)/),
    teil(/class="icon (icon--\w+)"/),
    teil(/<p class="msg">([^<]*)/),
    teil(/<form method="POST" action="([^"]*)"/),
    nonce && (auth.verifyNonce(nonce, teil(/action="\/api\/admin\/(\w+)"/), GEHEIM) ? "nonce gueltig" : "nonce?"),
    teil(/(http-equiv="refresh" content="[^"]*")/),
  ]
    .filter((t) => t !== undefined)
    .join(" | ");
}

beforeEach(() => {
  ablauf = [];
  welt = {};
  geheimnisGelesen = 0;
  jest.spyOn(Date, "now").mockReturnValue(JETZT);
  counter.getStats.mockImplementation(tut("statistik", STATISTIK));
  counter.boostLimit.mockImplementation(tut("boost", { limit: 600, abgelehnt: false }));
  counter.resetCounter.mockImplementation(tut("reset"));
  counter.setMaintenanceMode.mockImplementation(tut("wartung"));
  counter.getMaintenanceStatus.mockImplementation(tut("wartung-lesen", { enabled: true, message: "x" }));
  auth.consumeNonce.mockImplementation((n) => tut("einloesen", true)(n ? "nonce" : n));
  auth.cleanupNonces.mockImplementation(tut("alte-nonces"));
  for (const art of ["log", "warn", "error"])
    jest.spyOn(console, art).mockImplementation((...a) => ablauf.push(`${art}: ${zeileAlsText(...a)}`));
});
afterEach(() => {
  /* Kein Weg nennt das Geheimnis, weder im Protokoll noch in der Antwort. */
  expect(ablauf.join("\n")).not.toContain(GEHEIM);
  jest.restoreAllMocks();
});

async function rufe(anfrage) {
  const res = {
    code: 200,
    art: "",
    status(code) {
      res.code = code;
      return res;
    },
    type(art) {
      res.art = art;
      return res;
    },
    json: (rumpf) => ablauf.push(`antwort ${res.code} ${JSON.stringify(rumpf)}`),
    send: (html) => ablauf.push(`seite ${res.code} ${res.art}: ${seiteAlsText(html)}`),
  };
  const adminSecret = {
    value: () => {
      geheimnisGelesen += 1;
      return GEHEIM;
    },
  };
  await handleAdmin({ method: "GET", headers: {}, query: {}, ...anfrage }, res, { adminSecret });
  await new Promise((weiter) => setTimeout(weiter, 0)); /* das nicht abgewartete Aufraeumen */
  return ablauf;
}

const PER_BEARER = { headers: { authorization: `Bearer ${GEHEIM}` } };
const mitBearer = (path, body, method = "POST") => rufe({ path, method, body, ...PER_BEARER });
const mitKnopf = (path, aktion = path.split("/").pop(), body = {}) =>
  rufe({ path, method: "POST", body: { nonce: createNonce(aktion, GEHEIM), ...body } });
const mitLink = (path, aktion = path.split("/").pop(), anfrage = {}) =>
  rufe({ path, query: { hmac: createAdminToken(aktion, GEHEIM, 60000) }, ...anfrage });
const VERBOTEN = ['antwort 403 {"error":"Forbidden"}'];
const UNBEKANNT = 'antwort 404 {"error":"Unknown action"}';
const EINGELOEST = ['einloesen ["nonce"]', "alte-nonces"];

describe("Anmeldung", () => {
  test("ohne alles: 403, und das Geheimnis wird nicht einmal gelesen", async () => {
    expect(await rufe({ path: "/boost" })).toEqual(VERBOTEN);
    expect(geheimnisGelesen).toBe(0);
  });
  test("ohne Pfad und ohne Rumpf: 403 statt Absturz", async () => {
    expect(await rufe({})).toEqual(VERBOTEN);
    expect(await rufe({ method: "POST", body: null, path: "/boost" })).toEqual([...VERBOTEN, ...VERBOTEN]);
  });
  test.each([
    ["falsches Bearer", { headers: { authorization: "Bearer falsch" } }],
    ["Bearer kleingeschrieben", { headers: { authorization: `bearer ${GEHEIM}` } }],
    ["nur das Geheimnis", { headers: { authorization: GEHEIM } }],
    ["leeres Bearer", { headers: { authorization: "Bearer " } }],
    ["richtiges Bearer, aber GET", { method: "GET", ...PER_BEARER }],
    ["richtiges Bearer, aber PUT", { method: "PUT", ...PER_BEARER }],
    ["erfundener Link", { method: "GET", query: { hmac: "1.abc" } }],
    ["erfundene Nonce", { body: { nonce: "1.abc" } }],
  ])("%s: 403, nichts geschieht", async (_n, anfrage) => {
    expect(await rufe({ path: "/boost", method: "POST", ...anfrage })).toEqual(VERBOTEN);
  });
  test("Link fuer eine andere Aktion, abgesendet statt geoeffnet, fuer die Wartung, ohne Aktion: 403", async () => {
    await mitLink("/boost", "reset");
    await mitLink("/boost", "boost", { method: "POST" });
    await mitLink("/maintenance");
    await mitLink("/sonst", "");
    expect(ablauf).toEqual([...VERBOTEN, ...VERBOTEN, ...VERBOTEN, ...VERBOTEN]);
  });
  test("Nonce fuer eine andere Aktion, geoeffnet statt abgesendet, ohne Aktion: 403, nicht eingeloest", async () => {
    await mitKnopf("/boost", "reset");
    await rufe({ path: "/boost", method: "GET", body: { nonce: createNonce("boost", GEHEIM) } });
    await mitKnopf("/sonst", "");
    expect(ablauf).toEqual([...VERBOTEN, ...VERBOTEN, ...VERBOTEN]);
  });
});

describe("Link oeffnen: nur die Bestaetigungsseite", () => {
  test.each([
    ["/boost", "Boost bestaetigen — malziME | icon--warn | Limit um 100 Analysen erhoehen? | /api/admin/boost"],
    [
      "/api/admin/reset",
      "Reset bestaetigen — malziME | icon--warn | Stundenzaehler komplett zuruecksetzen? | /api/admin/reset",
    ],
  ])("%s", async (path, seite) => {
    expect(await mitLink(path)).toEqual([`seite 200 html: ${seite} | nonce gueltig`]);
  });
  test("auch mit gueltigem Bearer daneben bleibt es bei der Seite", async () => {
    await mitLink("/boost", "boost", PER_BEARER);
    expect(ablauf).toEqual([expect.stringMatching(/^seite 200 html: Boost bestaetigen/)]);
  });
});

describe("Boost", () => {
  test("per Bearer: Betrag, dann Statistik, dann Antwort", async () => {
    expect(await mitBearer("/boost", { amount: 200 })).toEqual([
      "boost [200]",
      "statistik",
      'antwort 200 {"ok":true,"action":"boost","limit":600,"stats":{"current":{"limit":500}}}',
    ]);
  });
  test.each([
    [undefined, 100],
    [{}, 100],
    [{ amount: 0 }, 100],
    [{ amount: "abc" }, 100],
    [{ amount: "250" }, 250],
    [{ amount: -5 }, 1],
    [{ amount: 500 }, 500],
    [{ amount: 501 }, 500],
  ])("Betrag aus %j ist %i", async (body, betrag) => {
    expect((await mitBearer("/api/admin/boost", body))[0]).toBe(`boost [${betrag}]`);
  });
  test("per Knopf: einloesen, alte Nonces raeumen, immer 100, Ergebnisseite", async () => {
    expect(await mitKnopf("/boost", "boost", { amount: 400 })).toEqual([
      ...EINGELOEST,
      "boost [100]",
      "statistik",
      'seite 200 html: Boost — malziME | icon--ok | +100 Analysen hinzugefuegt. Neues Limit: 600 | http-equiv="refresh" content="3;url=/stats"',
    ]);
  });
  test("mit Bearer UND Nonce gilt der Knopf: eingeloest, 100, Seite", async () => {
    await rufe({
      path: "/boost",
      method: "POST",
      body: { nonce: createNonce("boost", GEHEIM), amount: 400 },
      ...PER_BEARER,
    });
    expect(ablauf.slice(0, 3)).toEqual([...EINGELOEST, "boost [100]"]);
    expect(ablauf.at(-1)).toMatch(/^seite 200/);
  });
  test("die neue Grenze: aus dem Boost, sonst aus der Statistik, sonst keine", async () => {
    welt.boost = undefined;
    expect((await mitBearer("/boost")).at(-1)).toContain('"limit":500');
    welt.statistik = null;
    expect((await mitBearer("/boost")).at(-1)).toBe(
      'antwort 200 {"ok":true,"action":"boost","limit":null,"stats":null}'
    );
    expect((await mitKnopf("/boost")).at(-1)).toContain("| +100 Analysen hinzugefuegt. |");
  });
  test.each([
    [1000, "Die Obergrenze (1000) ist erreicht."],
    [0, "Die Obergrenze (0) ist erreicht."],
    [null, "Die aktuelle Grenze war nicht lesbar."],
  ])("abgelehnt bei Grenze %s: der Grund steht in Antwort und Seite", async (limit, grund) => {
    welt.boost = { limit, abgelehnt: true };
    expect((await mitBearer("/boost")).at(-1)).toBe(
      `antwort 200 ${JSON.stringify({ ok: false, action: "boost", abgelehnt: true, grund, stats: STATISTIK })}`
    );
    expect((await mitKnopf("/boost")).at(-1)).toBe(
      `seite 200 html: Boost abgelehnt — malziME | icon--warn | ${grund} | http-equiv="refresh" content="3;url=/stats"`
    );
  });
  test("scheitert er: 500, eine Protokollzeile, keine Statistik", async () => {
    welt.boost = new Error("Zaehler weg");
    expect(await mitBearer("/boost")).toEqual([
      "boost [100]",
      'log: {"warning":"admin-error","error":"Zaehler weg"}',
      'antwort 500 {"error":"Admin action failed"}',
    ]);
  });
  test("Statistik nicht lesbar: trotzdem Erfolg", async () => {
    welt.statistik = new Error("weg");
    expect((await mitBearer("/boost")).at(-1)).toBe(
      'antwort 200 {"ok":true,"action":"boost","limit":600,"stats":null}'
    );
  });
});

describe("Reset", () => {
  test("per Bearer", async () => {
    expect(await mitBearer("/api/admin/reset")).toEqual([
      "reset",
      "statistik",
      'antwort 200 {"ok":true,"action":"reset","stats":{"current":{"limit":500}}}',
    ]);
  });
  test("per Knopf", async () => {
    expect(await mitKnopf("/reset")).toEqual([
      ...EINGELOEST,
      "reset",
      "statistik",
      'seite 200 html: Reset — malziME | icon--ok | Stundenzaehler zurueckgesetzt. | http-equiv="refresh" content="3;url=/stats"',
    ]);
  });
  test("scheitert er: 500", async () => {
    welt.reset = new Error("weg");
    expect((await mitBearer("/reset")).at(-1)).toBe('antwort 500 {"error":"Admin action failed"}');
  });
});

describe("Nonce einloesen", () => {
  test("schon verwendet: 403, nichts geaendert, nichts geraeumt", async () => {
    welt.einloesen = false;
    expect(await mitKnopf("/boost")).toEqual(['einloesen ["nonce"]', 'antwort 403 {"error":"Nonce already used"}']);
  });
  test("Einloesen wirft: 500, nichts geaendert", async () => {
    welt.einloesen = new Error("weg");
    expect(await mitKnopf("/reset")).toEqual([
      'einloesen ["nonce"]',
      'log: {"warning":"admin-error","error":"weg"}',
      'antwort 500 {"error":"Admin action failed"}',
    ]);
  });
  test("scheitert das Raeumen alter Nonces: eine Zeile, die Aenderung laeuft weiter", async () => {
    welt["alte-nonces"] = new Error("raeumen weg");
    await mitKnopf("/reset");
    expect(ablauf).toContain('log: {"warning":"nonce-cleanup-error","error":"raeumen weg"}');
    expect(ablauf.at(-1)).toMatch(/^seite 200 html: Reset/);
  });
  test("haengt das Raeumen, wartet niemand darauf", async () => {
    auth.cleanupNonces.mockImplementation(() => new Promise(() => {}));
    expect((await mitKnopf("/reset")).at(-1)).toMatch(/^seite 200 html: Reset/);
  });
});

describe("Wartungsmodus", () => {
  const STAND = 'antwort 200 {"ok":true,"action":"maintenance","maintenance":{"enabled":true,"message":"x"}}';
  test.each([
    [undefined, [true, ""]],
    [{}, [true, ""]],
    [{ enabled: false, message: "gleich" }, [false, "gleich"]],
    [{ enabled: 0 }, [false, ""]],
    [{ enabled: null }, [false, ""]],
    [{ enabled: "ja", message: 7 }, [true, "7"]],
    [{ message: "m".repeat(501) }, [true, "m".repeat(500)]],
  ])("Rumpf %j: setzen, dann den Stand lesen", async (body, gesetzt) => {
    expect(await mitBearer("/maintenance", body)).toEqual([
      `wartung ${JSON.stringify(gesetzt)}`,
      "wartung-lesen",
      STAND,
    ]);
  });
  test("mit Nonce statt Bearer: 403, der Modus bleibt", async () => {
    expect(await mitKnopf("/api/admin/maintenance")).toEqual([
      ...EINGELOEST,
      'antwort 403 {"error":"Maintenance requires Bearer auth"}',
    ]);
  });
});

describe("Pfade", () => {
  test("nur die sechs genauen Pfade aendern etwas", async () => {
    for (const path of ["/sonst", "/boost/", "/x/boost", "/api/admin/", "/resetten"]) await mitBearer(path);
    expect(ablauf).toEqual(Array(5).fill(UNBEKANNT));
  });
  test("ein aehnlicher Pfad: Link zeigt die Seite, der Knopf loest ein und endet mit 404", async () => {
    await mitLink("/x/boost");
    await mitKnopf("/x/boost");
    expect(ablauf).toEqual([expect.stringMatching(/^seite 200 html: Boost bestaetigen/), ...EINGELOEST, UNBEKANNT]);
  });
  test("stehen mehrere Aktionen im Pfad, gilt Wartung vor Boost vor Reset", async () => {
    await mitLink("/boost/reset", "reset");
    await mitLink("/reset/boost", "boost");
    await mitLink("/boost/maintenance", "boost");
    expect(ablauf).toEqual([...VERBOTEN, expect.stringMatching(/^seite 200 html: Boost/), ...VERBOTEN]);
  });
});
