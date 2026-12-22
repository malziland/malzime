/**
 * Kinderschutz waehrend der Analyse: kein halbes Sperrwort (P3-K10, 21.12.2026).
 *
 * Der Live-Text wird alle zwei Sekunden geprueft, auch mitten im Wort. Gemessen
 * wurden "Du bist bei OnlyFan" und "Du suchst Por" als sichtbarer Text.
 * Geprueft wird hier der ganze Weg: Strom der KI -> onLiveText.
 */
jest.mock("../betriebsprofil", () => require("../test-satz").betriebsprofilMock());
const { ohneAngefangeneWoerter, liveOhneHarteWoerter, _SPERRLISTEN } = require("../minor-safety");
const { extrahiereLiveText } = require("../mistral-antwort");
const { callMistralRaw, setFetchForTest, _setLiveIntervalMsForTest } = require("../mistral-http");
const { _setRateIntervalMs, _resetRateBucket } = require("../throttle");
const { SATZ } = require("../test-satz");

const live = (json) => liveOhneHarteWoerter(extrahiereLiveText(json, ohneAngefangeneWoerter));
const antwort = (feld, text) =>
  feld === "standard"
    ? `{"standard": {"profileText": ${JSON.stringify(text)}}`
    : `{"standard": {"profileText": "Fertig."}, "beast": {"profileText": ${JSON.stringify(text)}}`;

/* Was der Browser nach allen Wellen zeigt: Er nimmt nur laengere Texte an
   (public/js/live-anzeige.js, uebernehmen). */
function laengsterGezeigter(feld, text) {
  const json = antwort(feld, text);
  const ab = json.lastIndexOf('"profileText": "') + '"profileText": "'.length;
  let gezeigt = "";
  for (let i = ab; i <= json.length; i++) {
    const t = live(json.slice(0, i))[feld];
    if (typeof t === "string" && t.length > gezeigt.length) gezeigt = t;
  }
  return gezeigt;
}

describe.each(["standard", "beast"])("%s: bei jedem Textanfang", (feld) => {
  test.each([
    ["Du bist bei OnlyFans angemeldet und postest dort.", "Du"],
    ["Du lachst. Du kaufst Munition im Netz und mehr.", "Du lachst."],
    ["Du suchst abends Pornoseiten im Netz.", "Du"],
    ["Bestell doch bei eis.de etwas Neues.", "Bestell"],
  ])("%s -> endet vor dem Wort", (text, erwartet) => {
    expect(laengsterGezeigter(feld, text)).toBe(erwartet);
  });

  test("ohne Treffer erscheint der fertige Text ganz, auch ohne Satzzeichen am Ende", () => {
    const text = "Du bist neugierig und lachst gern";
    expect(laengsterGezeigter(feld, text)).toBe(text);
  });
});

test("kein Eintrag der harten Liste ist angefangen lesbar, auch keine feste Fuegung", () => {
  const vorher = "Du bist sehr oft bei";
  const lesbar = _SPERRLISTEN.immer.ueberall
    .map((w) => w.replace(/[*+]/g, ""))
    .filter((w) => laengsterGezeigter("standard", `${vorher} ${w} und bleibst dort.`).length > vorher.length);
  expect(_SPERRLISTEN.immer.ueberall.length).toBeGreaterThan(100);
  expect(lesbar).toEqual([]);
});

/* Zwei fertige Woerter mehr als noetig bleiben zurueck, damit auch der Anfang
   einer festen Fuegung ("Ku Klux ...") nicht erscheint. */
test("zurueckgehalten werden hoechstens drei Woerter", () => {
  expect(ohneAngefangeneWoerter("Du bist ein sehr neugieriger Men")).toBe("Du bist ein");
  expect(ohneAngefangeneWoerter("Du bist ein neugieriger Mensch. ")).toBe("Du bist ein");
  expect(ohneAngefangeneWoerter("Du bi")).toBe("");
});

test("der Strom selbst gibt nie ein halbes Sperrwort und nie eine Karte mit Sperrwort weiter", async () => {
  process.env.MISTRAL_API_KEY = "test";
  _setRateIntervalMs(0);
  _resetRateBucket();
  _setLiveIntervalMsForTest(0);
  const karte = (wert) => ({ label: "Interessen", value: wert, confidence: 0.8 });
  const json = JSON.stringify({
    standard: {
      categories: { interessen: karte("Du schaust Pornos."), bildung: karte("Du lernst gern.") },
      profileText: "Du lachst gern. Du bist oft bei OnlyFans zu finden. Du bist nett.",
    },
  });
  const zeilen = [...json].map((z) => `data: ${JSON.stringify({ choices: [{ delta: { content: z } }] })}\n\n`);
  setFetchForTest(async () => ({
    ok: true,
    status: 200,
    body: new ReadableStream({
      start(c) {
        zeilen.forEach((z) => c.enqueue(new TextEncoder().encode(z)));
        c.close();
      },
    }),
  }));
  const wellen = [];
  try {
    const r = await callMistralRaw({
      model: "x",
      messages: [],
      maxTokens: 1,
      temperature: 0,
      timeoutCapMs: SATZ.mistralTimeoutMs,
      onLiveText: (t) => wellen.push(t),
    });
    expect(r.text).toBe(json);
  } finally {
    setFetchForTest(null);
    _setLiveIntervalMsForTest();
  }
  expect(wellen.length).toBeGreaterThan(20);
  expect(wellen.map((w) => w.standard).sort((a, b) => b.length - a.length)[0]).toBe("Du lachst gern. Du bist");
  expect(new Set(wellen.flatMap((w) => w.kartenStandard.map((k) => k.schluessel)))).toEqual(new Set(["bildung"]));
});
