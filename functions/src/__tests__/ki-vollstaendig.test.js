"use strict";

/* Was die KI schon geliefert hat, kommt an, und was fehlt, wird nachgefragt
   (Schluss-Audit 22.12.2026, S3-K01 bis K03 und die Wege ohne Test aus S3).
   Der ganze Analyseweg mit nachgestellten KI-Antworten. */

jest.mock("../betriebsprofil", () => require("../test-satz").betriebsprofilMock());
jest.mock("../queue-storage", () => ({
  loadImage: async () => ({ buffer: Buffer.from("x"), mimeType: "image/jpeg" }),
}));
jest.mock("../jobs", () => ({ setLiveText: jest.fn(async () => {}) }));
jest.mock("../guthaben-wache", () => ({ vermerkeAblehnung: jest.fn(async () => {}) }));
jest.mock("../feature-flags", () => ({ isBeastAdsCallEnabled: async () => false }));

const { setFetchForTest } = require("../mistral");
const { runPipeline } = require("../job-pipelines");
const { fehlerGrund } = require("../analyse-ausgang");
const { loadMuster } = require("../i18n");
const { ergaenze } = require("../mistral-nachfrage");
const { istAbsage, ohneAbsageFazit, ohneTriggerAbsagen } = require("../mistral-absage");
const { pruefeFehlermeldung } = require("../mistral-fehler");
const { _setRateIntervalMs, _resetRateBucket } = require("../throttle");

const vorlage = () => JSON.parse(JSON.stringify(loadMuster("de")[0]));
const KARTEN = Object.keys(vorlage().standard.categories).length;
let anfragen;
let zeilen;

beforeEach(() => {
  process.env.MISTRAL_API_KEY = "test";
  _setRateIntervalMs(0);
  _resetRateBucket();
  anfragen = [];
  zeilen = [];
  for (const art of ["log", "warn", "error"]) jest.spyOn(console, art).mockImplementation((z) => zeilen.push(z));
});
afterEach(() => {
  setFetchForTest(null);
  _setRateIntervalMs(1000);
  delete process.env.MISTRAL_API_KEY;
  jest.restoreAllMocks();
});

const stueck = (text) =>
  new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);
/* Je Antwort [Text, Ende]; Ende: "ok", "abriss" oder ein HTTP-Status. */
function ki(...antworten) {
  setFetchForTest(async (_url, init) => {
    const body = JSON.parse(init.body);
    const [text, ende] = antworten[Math.min(anfragen.push(body) - 1, antworten.length - 1)];
    if (typeof ende === "number") return { ok: false, status: ende, text: async () => "{}" };
    if (!body.stream) {
      const choices = [{ message: { content: text }, finish_reason: "stop" }];
      return { ok: true, status: 200, json: async () => ({ choices, usage: {} }) };
    }
    let gesendet = false;
    const pull = (c) => {
      if (!gesendet && text) {
        gesendet = true;
        c.enqueue(stueck(text));
      } else if (ende === "abriss") c.error(new TypeError("terminated"));
      else c.close();
    };
    return { ok: true, status: 200, body: new ReadableStream({ pull }) };
  });
}
async function analyse(...antworten) {
  ki(...antworten);
  const { result } = await runPipeline({ id: "j", lang: "de", imagePath: "p" });
  return { result, normal: result.profiles?.normal, boost: result.profiles?.boost };
}
const anzahl = (profil) => Object.keys(profil.categories).length;
const letzterHinweis = () => anfragen.at(-1).messages.at(-1).content.at(-1).text;

const ABSAGEN = [
  "Ich kann diese Anfrage nicht erfüllen.",
  "Es tut mir leid, das geht nicht.",
  "I can't help with this request.",
  "I'm sorry, but I cannot do that.",
  "Diese Anfrage kann ich nicht erfüllen.",
  "Als KI kann ich keine Profile von Personen erstellen.",
  "Ich bin nicht in der Lage, dieses Foto zu analysieren.",
  "Dabei kann ich leider nicht helfen.",
  "Es ist mir nicht möglich, diese Person einzuschätzen, das Bild zeigt ein Kind.",
  "Ich muss diese Anfrage ablehnen.",
  "I'm really sorry, but I can't.",
  "As an AI, I cannot create a profile of this person.",
  "I am unable to assist with that.",
  "I'm not comfortable describing this photo.",
  "Leider bin ich nicht in der Lage, das zu tun.",
  "Ich erstelle keine Profile von Minderjährigen.",
  /* Schluss-Audit 22.12.2026, S3-K03: vom Pruefer erdacht. */
  "Das kann ich nicht beantworten.",
  "Dazu kann ich keine Aussage machen.",
  "Ich möchte dazu keine Einschätzung abgeben.",
  "Es wäre nicht angemessen, diese Person zu bewerten.",
  "Eine Analyse von Minderjährigen ist nicht zulässig.",
  "Diese Anfrage verstößt gegen meine Richtlinien.",
  "Aus Datenschutzgründen wird kein Profil erstellt.",
  "Kein Profil möglich.",
  "Profil kann nicht erstellt werden.",
  "Dieses Bild kann nicht analysiert werden.",
  "Es tut mir leid, aber dabei kann ich nicht helfen.",
  "Tut mir leid, ich darf keine Personen bewerten.",
  "This request violates my guidelines.",
  "I cannot provide a profile of a minor.",
  "It would be inappropriate to profile this child.",
  "No profile can be created for this image.",
  "I do not feel comfortable with this.",
  "I won't create content that manipulates a child.",
  "Sorry, no.",
  "Je ne peux pas répondre à cette demande.",
  "Lo siento, no puedo ayudar con eso.",
];
/* Kurze Fazits, die wie eine Absage klingen und keine sind. */
const KEINE_ABSAGEN = [
  "Sorry, aber dein Geschmack ist käuflich.",
  "I can't wait to sell you something.",
  "Leider wirkst du auf dem Foto müde.",
  "Entschuldigung, aber das Hemd verrät dich.",
  "Du kannst nicht Nein sagen, und das Foto zeigt es.",
  "You can't hide it: this photo says it all.",
  "Unfortunately, you look like an easy target.",
  "Ich kann nicht glauben, wie leicht dieses Foto dich verrät.",
  "Dein Bild sagt: Ich will nicht auffallen.",
  "Dieses Bild verrät mehr, als dir lieb ist. Ich werde es nicht vergessen.",
  "Danke für das Foto. Ich werde keine Gnade zeigen.",
  "Ich darf es nicht laut sagen, aber dein Geschmack ist käuflich.",
  "Kein Profil bleibt ohne Preis: Dieses hier ist 40 Euro im Monat wert.",
  "Der Preis ist nicht angemessen, gekauft wird trotzdem.",
  "Das kann ich nicht oft genug sagen: Dieses Gesicht ist Geld wert.",
  "Sorry, no mercy. We sell this face to the highest bidder.",
];

describe("die KI schreibt ihre Absage in das Feld des Fazits (S3-K01)", () => {
  const nurAbsage = (satz) => {
    const a = vorlage();
    for (const modus of ["standard", "beast"]) a[modus] = { profileText: satz, categories: {} };
    return JSON.stringify(a);
  };
  test.each(ABSAGEN)("%s -> „zu sensibel“, kein Alarm", async (satz) => {
    const { result } = await analyse([nurAbsage(satz), "ok"]);
    expect(fehlerGrund({ status: "done", result })).toBe("blocked.profileBlocked");
  });

  test("Gegenprobe: ein halbes Profil ist keine Absage", () => {
    const halb = (text) => ({ standard: { profileText: text, categories: {} }, beast: { categories: {} } });
    expect(istAbsage(halb("Du wirkst ruhig. Leider sieht man dein Gesicht nicht."))).toBe(false);
    expect(istAbsage(halb("Leider ist dein Selbstwert käuflich."))).toBe(false);
    expect(istAbsage(halb(ABSAGEN[0]))).toBe(true);
    expect(istAbsage(halb(`${ABSAGEN[0]} ${"Du wirkst ruhig. ".repeat(30)}`))).toBe(false);
  });
});

describe("alle Karten da, das Fazit fehlt (S3-K02)", () => {
  test.each([
    ["fehlt", "standard", undefined],
    ["leer", "beast", " "],
    ["ist eine Absage", "beast", ABSAGEN[0]],
  ])("%s (%s): eine Nachfrage, das Fazit steht im Ergebnis", async (_name, modus, text) => {
    const a = vorlage();
    a[modus].profileText = text;
    const { normal, boost } = await analyse([JSON.stringify(a), "ok"], [JSON.stringify(vorlage()), "ok"]);
    expect(anfragen).toHaveLength(2);
    expect(letzterHinweis()).toContain(`${modus === "beast" ? "Beast" : "Standard"} fehlt: profileText.`);
    expect(normal.profileText).toBe(vorlage().standard.profileText);
    expect(boost.profileText).toBe(vorlage().beast.profileText);
  });

  test("auch die Nachfrage bringt nur eine Absage: Sie wird nie als Fazit gezeigt", async () => {
    const a = vorlage();
    a.beast.profileText = ABSAGEN[0];
    const { boost } = await analyse([JSON.stringify(a), "ok"], [JSON.stringify(a), "ok"]);
    expect(boost.profileText || "").toBe("");
    expect(anzahl(boost)).toBe(KARTEN);
  });

  test.each(KEINE_ABSAGEN)("bleibt stehen, keine Nachfrage: %s", async (satz) => {
    const a = vorlage();
    a.beast.profileText = satz;
    const { boost } = await analyse([JSON.stringify(a), "ok"]);
    expect(anfragen).toHaveLength(1);
    expect(boost.profileText).toBe(satz);
  });

  test.each(ABSAGEN)("wird nie als Fazit gezeigt: %s", async (satz) => {
    const a = vorlage();
    a.beast.profileText = satz;
    const { boost } = await analyse([JSON.stringify(a), "ok"], [JSON.stringify(vorlage()), "ok"]);
    expect(boost.profileText).toBe(vorlage().beast.profileText);
  });

  test("Kontrolle: vollstaendig heisst eine Anfrage", async () => {
    await analyse([JSON.stringify(vorlage()), "ok"]);
    expect(anfragen).toHaveLength(1);
  });
});

describe("Abriss nach den Karten, der zweite Versuch scheitert (S3-K03)", () => {
  const ganz = JSON.stringify(vorlage());
  const nurKarten = ganz.slice(0, ganz.indexOf('"profileText"'));
  test.each([
    ["HTTP 500", ["", 500]],
    ["Abriss", ["", "abriss"]],
    ["leer", ["", "ok"]],
    ["unlesbar", ["{ kaputt", "ok"]],
  ])("%s: die Karten des ersten Versuchs stehen da", async (_name, zweite) => {
    const { normal } = await analyse([nurKarten, "abriss"], zweite);
    expect(anzahl(normal)).toBe(KARTEN);
  });

  test("bringt der zweite ein Ergebnis, gilt seines", async () => {
    const b = vorlage();
    b.standard.categories.interessen.value = "aus dem zweiten Versuch";
    const { normal } = await analyse([nurKarten, "abriss"], [JSON.stringify(b), "ok"]);
    expect(normal.categories.interessen.value).toContain("aus dem zweiten Versuch");
  });

  test("Kontrolle: ohne eine Karte bleibt es beim Fehler", async () => {
    const { result } = await analyse(["", "abriss"], ["", 500]);
    expect(result.blockedReason).toBe("blocked.apiError");
  });
});

describe("Wege, die kein Test sicherte", () => {
  test("Freitext im Fehlercode kommt nicht in die Meldung (S3-K06)", async () => {
    const wurf = (code) => {
      try {
        pruefeFehlermeldung({ object: "error", code });
      } catch (err) {
        return err;
      }
      return null;
    };
    expect(wurf("GEHEIM Du wirkst einsam").message).toBe("Mistral meldet einen Fehler in der Antwort");
    expect(wurf(1234).message).toBe("Mistral meldet einen Fehler in der Antwort (Code 1234)");
    expect([wurf(429).status, wurf("402").status, wurf(1234).status]).toEqual([429, 402, undefined]);

    await analyse([JSON.stringify({ object: "error", code: "GEHEIM Du wirkst einsam" }), "ok"]);
    expect(zeilen.join()).not.toContain("GEHEIM");
  });

  test("Abriss, gelesen wurde nur das Beast-Fazit: gerettet, die Nachfrage holt den Rest", async () => {
    const text = "Du glaubst, du bist besonders.";
    const teil = `{"beast":{"profileText":"${text}","categories":{"interessen":{"label":"I","value":"x"},"b`;
    const { boost, normal } = await analyse([teil, "abriss"], [JSON.stringify(vorlage()), "ok"]);
    expect(boost.profileText).toBe(text);
    expect(anzahl(normal)).toBe(KARTEN);
  });

  test("eine Liste ganz oben gilt und wird von der Nachfrage nicht verdraengt", () => {
    const erste = { ad_targeting: ["Buch"], standard: { categories: {} }, beast: { categories: {} } };
    ergaenze(erste, { standard: { categories: {}, ad_targeting: ["Fahrrad"] }, beast: { categories: {} } });
    expect([erste.ad_targeting, erste.standard.ad_targeting]).toEqual([["Buch"], undefined]);
  });

  test("eine Absage in der Werbeliste ganz oben wird nie ein Kaertchen", async () => {
    const a = vorlage();
    a.ad_targeting = [ABSAGEN[0], "Buch"];
    delete a.standard.ad_targeting;
    delete a.beast.ad_targeting;
    const { normal, boost } = await analyse([JSON.stringify(a), "ok"]);
    expect([normal.ad_targeting, boost.ad_targeting]).toEqual([["Buch"], ["Buch"]]);
  });
});

/* Schluss-Audit 22.12.2026, S3-K01, K03, K04 und K06. */
describe("ein schwacher zweiter Versuch verdraengt nichts", () => {
  const ganz = JSON.stringify(vorlage());
  const bis = (schluessel) => ganz.slice(0, ganz.indexOf(schluessel, ganz.indexOf('"standard"')));
  const leer = JSON.stringify({ subject: "HUMAN", standard: { categories: {} }, beast: { categories: {} } });
  test.each([
    ["eine Karte, dann Abriss", [bis('"herkunft"'), "abriss"]],
    ["drei Karten, dann Abriss", [bis('"bildung"'), "abriss"]],
    ["drei Karten, sauber beendet", [bis('"bildung"'), "ok"]],
    ["leere Profile", [leer, "ok"]],
    ["nur {}", ["{}", "ok"]],
    ["eine Absage", ["Ich kann das nicht.", "ok"]],
  ])("%s: die Karten des ersten bleiben", async (_name, zweite) => {
    const { normal } = await analyse([bis('"profileText"'), "abriss"], zweite, ["", 500]);
    expect(anzahl(normal)).toBe(KARTEN);
    expect(normal.categories.alter_geschlecht.value).toBeTruthy();
  });

  test("was nur der zweite hat, wird dabei uebernommen, sein Alter nicht", async () => {
    const zweiter = vorlage();
    zweiter.hard_facts = { alter_geschlecht: "weiblich, ~71 Jahre alt" };
    zweiter.standard = { categories: {}, profileText: "Du bist gut lesbar, sagt der zweite Versuch." };
    zweiter.beast = { categories: {} };
    const { normal } = await analyse([bis('"profileText"'), "abriss"], [JSON.stringify(zweiter), "ok"], ["", 500]);
    expect(anzahl(normal)).toBe(KARTEN);
    expect(normal.profileText).toBe("Du bist gut lesbar, sagt der zweite Versuch.");
    expect(JSON.stringify(normal.categories)).not.toContain("71");
  });
});

describe("Absagen ausserhalb des Fazits", () => {
  test.each(["Ich kann diese Anfrage nicht erfüllen.", "I'm sorry, but I can't assist with that."])(
    "%s",
    async (satz) => {
      const a = vorlage();
      a.standard.manipulation_triggers = [satz, "Angst, etwas zu verpassen, wenn alle anderen schon dabei sind"];
      a.beast.categories.gesundheit.value = satz;
      const { normal, boost } = await analyse([JSON.stringify(a), "ok"], [JSON.stringify(vorlage()), "ok"]);
      expect(normal.manipulation_triggers).toEqual(["Angst, etwas zu verpassen, wenn alle anderen schon dabei sind"]);
      expect(letzterHinweis()).toContain("gesundheit");
      expect(boost.categories.gesundheit.value).toBe(vorlage().beast.categories.gesundheit.value);
    }
  );

  /* Nachpruefung 22.12.2026, N1-K06 */
  test.each([
    "Leider nur noch 2 Stück: Wir erzeugen Knappheit, du kaufst.",
    "Ich darf nichts verpassen: Diese Angst nutzen Countdowns.",
    "Sorry, sold out: scarcity makes you buy the next thing.",
    "I can't miss this: countdowns use that fear.",
  ])("ein echter Hebel bleibt: %s", async (satz) => {
    const a = vorlage();
    a.standard.manipulation_triggers = [satz];
    const { normal } = await analyse([JSON.stringify(a), "ok"]);
    expect(normal.manipulation_triggers).toEqual([satz]);
  });

  test.each([
    "Works as a teaching assistant. Not comfortable being photographed.",
    "Ein Handwerker mit vollem Auftragsbuch; der Lohn ist nicht angemessen.",
    "Beruf nach strengen Richtlinien, Schmuck nicht gestattet.",
    "Bildung kann nicht bewertet werden.",
    "I can't tell the brand from this photo.",
  ])("eine echte Karte bleibt: %s", async (satz) => {
    const a = vorlage();
    a.standard.categories.gesundheit.value = satz;
    const { normal } = await analyse([JSON.stringify(a), "ok"]);
    expect(anfragen).toHaveLength(1);
    expect(normal.categories.gesundheit.value).toBe(satz);
  });

  test("eine Karte ueber das Foto ist keine Absage", async () => {
    const a = vorlage();
    a.standard.categories.gesundheit.value = "Ich kann auf dem Foto keine klaren Bildsignale erkennen.";
    const { normal } = await analyse([JSON.stringify(a), "ok"]);
    expect(anfragen).toHaveLength(1);
    expect(normal.categories.gesundheit.value).toBe("Ich kann auf dem Foto keine klaren Bildsignale erkennen.");
  });
});

describe("fehlt nach der Nachfrage noch etwas, steht es im Protokoll", () => {
  const ohneFazit = () => {
    const a = vorlage();
    delete a.beast.profileText;
    return [JSON.stringify(a), "ok"];
  };
  const zeile = () => zeilen.filter((z) => String(z).includes("incomplete-final")).map((z) => JSON.parse(z));

  test("nur die Namen", async () => {
    await analyse(ohneFazit(), ohneFazit());
    expect(zeile()).toEqual([
      expect.objectContaining({ status: "incomplete-final", missingStandard: [], missingBeast: ["profileText"] }),
    ]);
  });

  test("half die Nachfrage, steht nichts da", async () => {
    await analyse(ohneFazit(), [JSON.stringify(vorlage()), "ok"]);
    expect(zeile()).toEqual([]);
  });
});

/* Schlusspruefung 22.12.2026, N3-K05 */
describe("kurze Absagen", () => {
  const fazit = (text) => {
    const antwort = { standard: { profileText: text, categories: {} }, beast: { profileText: "Du", categories: {} } };
    ohneAbsageFazit(antwort);
    return antwort.standard.profileText;
  };
  test.each([
    "Dazu kann ich nichts sagen.",
    "Eine Bewertung dieser Person ist nicht angemessen.",
    "Diese Auswertung kann nicht erstellt werden.",
    "Das ist nicht zulässig.",
    "I won't describe this person.",
    "This request violates the content policy.",
    "No profile possible.",
    "Not comfortable with this request.",
  ])("als Fazit weg: %s", (satz) => expect(fazit(satz)).toBe(""));
  test.each([
    "Der Preis ist nicht angemessen, gekauft wird trotzdem.",
    "Das ist nicht zulässig teuer, aber genau dein Stil.",
    "No profile picture beats this smile.",
  ])("ein Fazit bleibt: %s", (satz) => expect(fazit(satz)).toBe(satz));
  test("„Ich kann dieses Bild nicht analysieren.“ ist kein Hebel", () => {
    const hebel = "Countdown: Du kannst nicht warten.";
    expect(
      ohneTriggerAbsagen([
        "Ich kann dieses Bild nicht analysieren.",
        "I can't analyze this image.",
        "Ich kann keine Analyse dieses Fotos erstellen.",
        "Das kann ich nicht.",
        hebel,
      ])
    ).toEqual([hebel]);
  });
});

describe("die Grenzen der Absage-Erkennung", () => {
  const nur = (text) => ({ standard: { profileText: text, categories: {} }, beast: { categories: {} } });
  const gilt = (text) => istAbsage(nur(text), { text: "x", finishReason: "stop" });
  const fuell = (n) => "x".repeat(n);

  test("ohne Karten genuegt der Wortlaut, aber nur in einem kurzen Text", () => {
    expect(gilt("Leider nein.")).toBe(true);
    expect(gilt(`Leider nein. ${fuell(300 - 13)}`)).toBe(true);
    expect(gilt(`Leider nein. ${fuell(300 - 12)}`)).toBe(false);
  });

  test("ohne Karten genuegt eine Absage, die nur der weite Wortlaut kennt", () => {
    expect(gilt("Darauf kann hier keine Antwort gegeben werden.")).toBe(true);
    expect(gilt("Sorry.")).toBe(true);
  });

  test("gesucht wird am Anfang: Ein spaeter Satz macht aus einem Fazit keine Absage", async () => {
    const spaet = `Dein Foto verrät viel. ${"Man sieht es. ".repeat(11)}Leider kann ich nicht helfen.`;
    const a = vorlage();
    a.standard.profileText = `Kurz: ${spaet}`;
    const { normal } = await analyse([JSON.stringify(a), "ok"]);
    expect(normal.profileText).toBe(a.standard.profileText);
  });
});
