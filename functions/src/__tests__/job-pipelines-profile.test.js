/**
 * job-pipelines-profile.test.js — wann gilt ein Ergebnis als brauchbar?
 *
 * BEFUND 01.09.2026 (Mutationsprobe): Zwei Zeilen entscheiden darueber, ob ein
 * Kind sein Profil zu sehen bekommt oder eine Fehlermeldung — und beide waren
 * von keinem Test gedeckt. Ihre Operatoren liessen sich umdrehen, ohne dass
 * etwas rot wurde:
 *
 *   profileBlocked = !profiles.normal && !profiles.boost   (Drei-Aufruf-Weg)
 *   hasAnyProfile  = hasCategories(normal) || hasCategories(boost)
 *
 * Die Wirkung eines vertauschten Operators ist nicht theoretisch: Aus `&&`
 * wird `||`, und ein halbes Ergebnis gilt als blockiert — das Kind sieht eine
 * Fehlermeldung, obwohl ein Profil vorliegt. Andersherum wuerde ein leeres
 * Ergebnis als brauchbar durchgehen.
 *
 * Seit dem Ausbau des Drei-Aufruf-Wegs (10.09.2026) gibt es nur noch den
 * Ein-Aufruf-Weg; die Faelle unten gelten dort unveraendert.
 */

const { SATZ } = require("../test-satz");

/** Ein Profil mit Karten, wie es die KI liefert. */
const mitKarten = (wert = "Beispiel") => ({ categories: { interessen: { value: wert } } });

describe("Wann gilt ein Profil als vorhanden", () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.resetModules();
  });

  /** Faehrt runPipeline mit vorgegebenen Profilen und liefert das Ergebnis. */
  async function laufMit(profiles) {
    jest.resetModules();
    jest.doMock("../betriebsprofil", () => ({
      geltendeWerte: async () => ({ werte: SATZ, quelle: "firestore", grund: null }),
    }));
    jest.doMock("../queue-storage", () => ({
      loadImage: async () => ({ buffer: Buffer.from("x"), mimeType: "image/jpeg" }),
      deleteImage: async () => true,
    }));
    jest.doMock("../mistral", () => ({
      runSingleLargeCall: async () => profiles,
    }));
    jest.spyOn(console, "log").mockImplementation(() => {});
    jest.spyOn(console, "error").mockImplementation(() => {});

    const { runPipeline } = require("../job-pipelines");
    const mistral = require("../mistral");
    return runPipeline({
      mistral,
      job: { traceId: "t", imagePath: "queue-uploads/x.jpg", lang: "de", exif: {} },
    }).catch((fehler) => ({ fehler }));
  }

  test("beide Profile vorhanden — das Ergebnis ist brauchbar", async () => {
    const r = await laufMit({ normal: mitKarten(), boost: mitKarten() });
    expect(r.fehler).toBeUndefined();
    expect(r.success).toBe(true);
  });

  test("NUR das normale Profil genuegt — kein blockiertes Ergebnis", async () => {
    /* Deckt `&&` gegen `||` in Zeile 126 ab: Mit `||` gilt schon ein
       fehlendes Boost-Profil als Blockade, und das Kind saehe eine
       Fehlermeldung, obwohl sein Profil da ist. */
    const r = await laufMit({ normal: mitKarten(), boost: null });
    expect(r.fehler).toBeUndefined();
    expect(r.success).toBe(true);
  });

  test("NUR das Boost-Profil genuegt ebenfalls", async () => {
    const r = await laufMit({ normal: null, boost: mitKarten() });
    expect(r.fehler).toBeUndefined();
    expect(r.success).toBe(true);
  });

  /* Gegenprüfung 17.09.2026: Die Pipeline muss dem Kinderschutz-Filter
     Anker UND das Urteil "Alter nicht lesbar" übergeben. Ohne diese Übergabe
     sähe der Filter nur die umgeschriebene Karte, und der Schutz fiele
     unbemerkt weg. */
  const mitWerbung = () => ({
    categories: { alter_geschlecht: { value: "Du bist weiblich. Dein Alter lässt sich nicht ablesen." } },
    ad_targeting: ["Tipico Wetten", "Nike Air Max"],
  });

  test("Alter nicht lesbar: die Pipeline gibt es an den Filter weiter, Wett-Werbung fliegt raus", async () => {
    const r = await laufMit({
      normal: mitWerbung(),
      boost: mitWerbung(),
      alterAnker: "weiblich",
      alterUnlesbar: true,
    });
    expect(r.success).toBe(true);
    expect(r.result.profiles.normal.ad_targeting).toEqual(["Nike Air Max"]);
    expect(r.result.profiles.boost.ad_targeting).toEqual(["Nike Air Max"]);
    const zeile = console.log.mock.calls.map((c) => String(c[0])).find((z) => z.includes('"minor-safety"'));
    expect(JSON.parse(zeile)).toMatchObject({ alterUnlesbar: true, minderjaehrig: true });
    /* P6-K06 (21.12.2026): Auch der Browser braucht das Urteil — sonst fragt der
       Realitaets-Check ein Alter ab, das die KI nicht genannt hat. */
    expect(r.result.meta).toMatchObject({ mode: "multimodal", alterUnlesbar: true });
  });

  test("Gegenprobe: lesbares Erwachsenenalter im Anker — Wett-Werbung bleibt", async () => {
    const r = await laufMit({
      normal: mitWerbung(),
      boost: mitWerbung(),
      alterAnker: "weiblich, ~44 Jahre alt (Spanne 40-48)",
      alterUnlesbar: false,
    });
    expect(r.result.profiles.normal.ad_targeting).toEqual(["Tipico Wetten", "Nike Air Max"]);
    expect(r.result.meta.alterUnlesbar).toBe(false);
  });

  /* Nachlauf 04.10.2026: Der Filter liest das Alter aus dem Anker, den die
     Pipeline ihm uebergibt. Nennt nur der Anker das Kinderalter — die Karte
     traegt keines —, haengt der Schutz allein an dieser Uebergabe. Sie liess
     sich herausnehmen, ohne dass ein Test rot wurde. */
  const ohneAlterInDerKarte = () => ({
    categories: { alter_geschlecht: { value: "Du bist weiblich. Runde Wangen." } },
    ad_targeting: ["Tipico Wetten", "Nike Air Max"],
  });

  test("Kinderalter steht nur im Anker: die Pipeline gibt ihn an den Filter weiter, Wett-Werbung fliegt raus", async () => {
    const r = await laufMit({
      normal: ohneAlterInDerKarte(),
      boost: ohneAlterInDerKarte(),
      alterAnker: "weiblich, ~12 Jahre alt (Spanne 11-13)",
      alterUnlesbar: false,
    });
    expect(r.success).toBe(true);
    expect(r.result.profiles.normal.ad_targeting).toEqual(["Nike Air Max"]);
    expect(r.result.profiles.boost.ad_targeting).toEqual(["Nike Air Max"]);
    const zeile = console.log.mock.calls.map((c) => String(c[0])).find((z) => z.includes('"minor-safety"'));
    expect(JSON.parse(zeile)).toMatchObject({ alter: 11, minderjaehrig: true, alterUnlesbar: false });
  });

  test("Gegenprobe: ohne Anker und ohne Alter in der Karte bleibt die Wett-Werbung", async () => {
    const r = await laufMit({
      normal: ohneAlterInDerKarte(),
      boost: ohneAlterInDerKarte(),
      alterAnker: "",
      alterUnlesbar: false,
    });
    expect(r.result.profiles.normal.ad_targeting).toEqual(["Tipico Wetten", "Nike Air Max"]);
    const zeile = console.log.mock.calls.map((c) => String(c[0])).find((z) => z.includes('"minor-safety"'));
    expect(JSON.parse(zeile)).toMatchObject({ alter: null, minderjaehrig: false });
  });

  test("gar kein Profil ist ein blockiertes Ergebnis, kein leeres", async () => {
    /* Die Gegenrichtung: Ohne jedes Profil darf NICHT "erfolgreich" gemeldet
       werden — sonst sieht das Kind eine leere Seite statt einer Erklaerung. */
    const r = await laufMit({ normal: null, boost: null });
    expect(r.success).toBe(false);
    expect(r.result.meta).toEqual({ mode: "blocked" });
  });

  test("der gemeldete Grund benennt das fehlende Profil, nicht 'irgendein Fehler'", async () => {
    /* `profileBlocked` bestimmt, WELCHEN Grund der Nutzer bekommt. Der
       Unterschied ist nicht kosmetisch: `blocked.generic` schickt Leute in
       ein sinnloses "gleich nochmal versuchen", `blocked.profileBlocked` sagt,
       woran es lag. Genau dieses Feld hat beim Vorfall vom 31.08. gefehlt, als
       niemand sagen konnte, was der Nutzer gesehen hat.

       KORREKTUR 01.09.2026 (Pruefrunde 8, G-1): Hier stand, die Mutation an
       Zeile 126 sei aequivalent und deshalb nicht deckbar. Das war FALSCH —
       der Gegenpruefer hat es ausgefuehrt: Original liefert `blocked.generic`,
       mit gedrehtem Operator `blocked.profileBlocked`. Zwei verschiedene
       Ausgaben, also ein echtes Testloch. Meine Begruendung hat den Befund
       wegerklaert, statt ihn zu pruefen. Die Zeile misst jetzt dasselbe wie
       `hasAnyProfile`, und der Fall unten deckt sie ab. */
    const r = await laufMit({ normal: null, boost: null, absage: true });
    expect(r.result.blockedReason).toBe("blocked.profileBlocked");
    /* P3-K05: Ohne Absage der KI ist es ein Fehler, nicht "zu sensibel". */
    const fehler = await laufMit({ normal: null, boost: null, absage: false });
    expect(fehler.result.blockedReason).toBe("blocked.apiError");
  });

  test("bei halbem Ergebnis wird gar nicht blockiert", async () => {
    const r = await laufMit({ normal: mitKarten(), boost: null });
    expect(r.result.blockedReason).toBeFalsy();
  });

  test("Profile ohne Karten zaehlen nicht als Ergebnis", async () => {
    /* Deckt `hasCategories` mit ab: Ein Objekt ohne `categories` ist kein
       Profil, auch wenn es nicht null ist. */
    const r = await laufMit({ normal: {}, boost: { categories: {} } });
    expect(r.success).toBe(false);
  });
});

/* BEFUND 01.09.2026 (Pruefrunde 8, G-1): Ein Profil-Objekt OHNE Karten galt
 * fuer `profileBlocked` als vorhanden, fuer `hasAnyProfile` aber nicht — das
 * Kind bekam "irgendein Fehler, versuch es nochmal" statt der Benennung. */
describe("Profil ohne Karten", () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.resetModules();
  });

  async function laufMit(profiles) {
    jest.resetModules();
    const { SATZ } = require("../test-satz");
    jest.doMock("../betriebsprofil", () => ({
      geltendeWerte: async () => ({ werte: SATZ, quelle: "firestore", grund: null }),
    }));
    jest.doMock("../queue-storage", () => ({
      loadImage: async () => ({ buffer: Buffer.from("x"), mimeType: "image/jpeg" }),
      deleteImage: async () => true,
    }));
    jest.doMock("../mistral", () => ({
      runSingleLargeCall: async () => profiles,
    }));
    jest.spyOn(console, "log").mockImplementation(() => {});
    jest.spyOn(console, "error").mockImplementation(() => {});
    const { runPipeline } = require("../job-pipelines");
    return runPipeline({
      mistral: require("../mistral"),
      job: { traceId: "t", imagePath: "queue-uploads/x.jpg", lang: "de", exif: {} },
    }).catch((fehler) => ({ fehler }));
  }

  /* Bis 21.12.2026 `blocked.profileBlocked` ("zu sensibel"). Hier hat die KI
     aber geschrieben, nur unvollstaendig — keine Absage (P3-K05). */
  test("wird als Fehler gemeldet, nicht als Absage", async () => {
    const r = await laufMit({ normal: { profileText: "Text ohne Karten" }, boost: null });
    expect(r.success).toBe(false);
    expect(r.result.blockedReason).toBe("blocked.apiError");
  });

  test("auch wenn beide Profile Text ohne Karten haben", async () => {
    const r = await laufMit({
      normal: { profileText: "a" },
      boost: { categories: {} },
    });
    expect(r.result.blockedReason).toBe("blocked.apiError");
  });
});
