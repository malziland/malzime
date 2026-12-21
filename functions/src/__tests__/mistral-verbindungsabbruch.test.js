/**
 * mistral-verbindungsabbruch.test.js — Reisst die Verbindung zu Mistral ab,
 * bekommt das Kind nicht sofort eine Fehlermeldung, und im Protokoll steht,
 * WARUM sie abriss.
 *
 * HINTERGRUND (Workshop 01.10.2026, 11:01 und 11:03): Zwei von 30 Analysen
 * scheiterten mit `error: "terminated"` — Node.js meldet so einen Strom, der
 * mitten in der Antwort abreisst. Den eigentlichen Grund ("Gegenseite hat
 * geschlossen", "Zeitlimit", ...) liefert Node.js in einem zweiten Feld
 * (`cause`), das nie protokolliert wurde; wer abgebrochen hatte, war deshalb
 * nicht feststellbar. Und es gab keinen zweiten Versuch: Beide Geraete zeigten
 * nach 82 bzw. 114 Sekunden "blocked.apiError".
 *
 * DATENSCHUTZ (Vorgabe, nicht Funktion): Das technische Protokoll darf laut
 * Datenschutzerklaerung nur Schritt, Erfolg, Dauer, Textmenge und die
 * Zufallsnummer tragen — "keine IP-Adresse". Node.js haengt an den Grund die
 * Verbindungsdaten (Adressen und Ports beider Seiten). Davon darf NICHTS ins
 * Protokoll, auch nicht die Adresse des Servers. Geprueft unten an jeder
 * geschriebenen Zeile.
 *
 * Reine Mock-Pruefung — kein Netzwerk, keine Cloud.
 */

jest.mock("../betriebsprofil", () => require("../test-satz").betriebsprofilMock());

const { setFetchForTest, runSingleLargeCall, generateBeastAds, _setLiveIntervalMsForTest } = require("../mistral");
const { ursacheVon } = require("../verbindungsfehler");

const ORIGINAL_API_KEY = process.env.MISTRAL_API_KEY;
let protokoll;
let spione;
beforeEach(() => {
  process.env.MISTRAL_API_KEY = "test-key-not-real";
  protokoll = [];
  spione = ["log", "warn", "error"].map((art) =>
    jest.spyOn(console, art).mockImplementation((...args) => protokoll.push({ art, text: args.join(" ") }))
  );
});
afterEach(() => {
  setFetchForTest(null);
  _setLiveIntervalMsForTest(null);
  for (const s of spione) s.mockRestore();
  if (ORIGINAL_API_KEY === undefined) delete process.env.MISTRAL_API_KEY;
  else process.env.MISTRAL_API_KEY = ORIGINAL_API_KEY;
});

/* Die Pflichtkarten aus dem Programm selbst — eine abgeschriebene Liste liefe
   still auseinander, und eine fehlende Karte loest eine Nachfrage aus, die
   hier wie ein dritter Versuch aussaehe. */
const { REQUIRED_CARDS: KARTEN } = require("../mistral-antwort");
function alleKarten(prefix) {
  const out = {};
  for (const k of KARTEN) out[k] = { label: k, value: `${prefix} ${k}`, confidence: 0.8 };
  return out;
}
const VOLLSTAENDIG = JSON.stringify({
  subject: "PERSON",
  visible_text: "",
  hard_facts: {},
  ad_targeting: ["A"],
  manipulation_triggers: ["T"],
  standard: { profileText: "Du bist sachlich beschrieben.", categories: alleKarten("Standard") },
  beast: { profileText: "Du bist zynisch beschrieben.", categories: alleKarten("Beast") },
});

/* Der Grund, wie ihn Node.js (undici) bei einem abgerissenen Strom liefert —
   samt Verbindungsdaten, die NIE ins Protokoll duerfen. */
function abrissGrund() {
  const grund = new Error("other side closed");
  grund.name = "SocketError";
  grund.code = "UND_ERR_SOCKET";
  grund.socket = {
    localAddress: "169.254.8.1",
    localPort: 51234,
    remoteAddress: "104.18.33.7",
    remotePort: 443,
    remoteFamily: "IPv4",
    bytesWritten: 900000,
    bytesRead: 4321,
  };
  return grund;
}

/* Strom, der erst Text liefert und dann abreisst wie am 01.10. */
function stromDerAbreisst(text) {
  const bytes = new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);
  let gesendet = false;
  return {
    ok: true,
    status: 200,
    body: new ReadableStream({
      pull(controller) {
        if (!gesendet) {
          gesendet = true;
          controller.enqueue(bytes);
          return;
        }
        controller.error(new TypeError("terminated", { cause: abrissGrund() }));
      },
    }),
  };
}

/* Vollstaendiger Strom in mehreren Stuecken, mit Ende-Marker. */
function stromVollstaendig(text) {
  const stuecke = [text.slice(0, 40), text.slice(40)].map((t) =>
    new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}\n\n`)
  );
  stuecke.push(
    new TextEncoder().encode(
      `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }], usage: {} })}\n\ndata: [DONE]\n\n`
    )
  );
  return {
    ok: true,
    status: 200,
    body: new ReadableStream({
      pull(controller) {
        if (stuecke.length) controller.enqueue(stuecke.shift());
        else controller.close();
      },
    }),
  };
}

/* Antwort in einem Stueck — so antwortet Mistral, wenn ohne Strom gefragt
   wird (die Nachfrage nach fehlenden Karten fragt ohne Live-Text). */
function stueckAntwort(text) {
  return {
    ok: true,
    status: 200,
    json: async () => ({ choices: [{ message: { content: text }, finish_reason: "stop" }], usage: {} }),
  };
}
function stueckDasAbreisst() {
  return {
    ok: true,
    status: 200,
    json: async () => {
      throw new TypeError("terminated", { cause: abrissGrund() });
    },
  };
}
/* Wie Mistral: Strom nur, wenn danach gefragt wurde. */
const gestreamt = (init) => JSON.parse(init.body).stream === true;
/* Gezaehlt wird nur der Analyse-Aufruf MIT Bild — zu jeder Analyse gehoert
   ausserdem ein kleiner zweiter Aufruf ohne Bild (Werbeliste), der hier
   nicht interessiert und eine fertige Antwort bekommt. */
const mitBild = (init) => String(init && init.body).includes("image_url");
const WERBUNG = { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: "{}" } }], usage: {} }) };

/* Auch Bruchstuecke: zwei Zahlengruppen mit Punkt, "::" oder Hex-Gruppen mit
   Doppelpunkt — eine halb maskierte Adresse ist auch eine Adresse. */
const IP = /\d{1,3}\.\d{1,3}|::|[0-9a-f]{1,4}:[0-9a-f]{1,4}:/i;
function keineAdressenImProtokoll() {
  for (const z of protokoll) {
    expect(z.text).not.toMatch(IP);
    expect(z.text).not.toMatch(/remoteAddress|localAddress|remotePort|localPort|bytesWritten/);
  }
}
const zeilen = (art) => protokoll.filter((z) => z.art === art).map((z) => z.text);

describe("Verbindungsabriss beim Single-Large-Aufruf", () => {
  test("ein Abriss mitten im Strom wird einmal neu versucht — das Kind bekommt sein Ergebnis", async () => {
    let aufrufe = 0;
    const strom = [];
    setFetchForTest(async (_url, init) => {
      if (!mitBild(init)) return WERBUNG;
      aufrufe += 1;
      strom.push(gestreamt(init));
      return aufrufe === 1
        ? stromDerAbreisst('{"subject":"HUMAN","standard":{"profileText":"Du bist alt')
        : stromVollstaendig(VOLLSTAENDIG);
    });

    const ergebnis = await runSingleLargeCall(Buffer.from("bild"), "image/jpeg", () => 240000, "de", {
      onLiveText: () => {},
    });

    expect(aufrufe).toBe(2);
    expect(ergebnis.normal.profileText).toBe("Du bist sachlich beschrieben.");
    /* Kein Alarm aus dem KI-Aufruf: Der erste Versuch ist eine Warnung. */
    expect(zeilen("error")).toEqual([]);
    const warnung = zeilen("warn").find((t) => t.includes("abbruch-neuversuch"));
    expect(warnung).toBeDefined();
    const w = JSON.parse(warnung);
    expect(w.severity).toBe("WARNING");
    expect(w.ursache).toEqual({ code: "UND_ERR_SOCKET", text: "other side closed" });
    keineAdressenImProtokoll();
  });

  /* Abnahme 13.10.2026: Der Auftrag endet mit einer von drei gewuerfelten
     Vorlagen. Der Neuversuch muss mit DERSELBEN laufen — sonst ersetzt den
     halben Text des ersten Versuchs einer mit anderem Satzbau. Zwoelf
     Durchlaeufe, weil ein neues Wuerfeln in einem von drei Faellen zufaellig
     dieselbe Vorlage traefe. */
  test("der Neuversuch laeuft mit demselben Auftrag wie der erste Versuch", async () => {
    const vorlagen = new Set();
    for (let lauf = 0; lauf < 12; lauf++) {
      const auftraege = [];
      setFetchForTest(async (_url, init) => {
        if (!mitBild(init)) return WERBUNG;
        auftraege.push(JSON.parse(init.body).messages[0].content);
        return auftraege.length === 1
          ? stromDerAbreisst('{"subject":"HUMAN","standard":{"profileText":"Du bist alt')
          : stromVollstaendig(VOLLSTAENDIG);
      });
      await runSingleLargeCall(Buffer.from("bild"), "image/jpeg", () => 240000, "de", { onLiveText: () => {} });
      expect(auftraege).toHaveLength(2);
      expect(auftraege[1]).toBe(auftraege[0]);
      vorlagen.add(auftraege[0]);
    }
    /* Gegenprobe: Es wurde wirklich gewuerfelt. */
    expect(vorlagen.size).toBeGreaterThan(1);
  });

  /* Befund R-01 (01.10.2026): Lief der Neuversuch ohne Live-Text, blieb der
     halbe Text des ersten Versuchs rund 40 s stehen, und am Ende ersetzte ihn
     ein ANDERER Text. Jetzt laeuft auch der Neuversuch als Strom; seine erste
     Welle kommt sofort und leer, jede traegt `versuch: 2` — der Bildschirm
     faengt sichtbar von vorn an (live-anzeige.js). */
  test("Neuversuch: die Anzeige bekommt sofort eine leere Welle des zweiten Versuchs, dann dessen Text", async () => {
    _setLiveIntervalMsForTest(0);
    let aufrufe = 0;
    const strom = [];
    setFetchForTest(async (_url, init) => {
      if (!mitBild(init)) return WERBUNG;
      aufrufe += 1;
      strom.push(gestreamt(init));
      return aufrufe === 1
        ? stromDerAbreisst('{"subject":"HUMAN","standard":{"profileText":"Du bist alt und gerne dabei')
        : stromVollstaendig(VOLLSTAENDIG);
    });
    const wellen = [];
    await runSingleLargeCall(Buffer.from("bild"), "image/jpeg", () => 240000, "de", {
      onLiveText: (t) => wellen.push(t),
    });

    expect(strom).toEqual([true, true]);
    const erste = wellen.findIndex((w) => w.versuch === 2);
    /* Vorher Text des ersten Versuchs, ohne Versuchsnummer — ohne die drei
       letzten Woerter, an denen die KI noch schreibt (P3-K10). */
    expect(wellen.slice(0, erste).map((w) => w.standard)).toContain("Du bist alt");
    expect(wellen.slice(0, erste).every((w) => w.versuch === undefined)).toBe(true);
    /* Dann sofort die leere Welle, danach nur noch Text des zweiten Versuchs. */
    expect(wellen[erste]).toEqual({ standard: "", beast: null, versuch: 2 });
    const danach = wellen.slice(erste + 1);
    expect(danach.length).toBeGreaterThan(0);
    expect(danach.every((w) => w.versuch === 2)).toBe(true);
    expect(danach[danach.length - 1].standard).toBe("Du bist sachlich beschrieben.");
  });

  /* Befund V-07 (Pruefrunde 01.10.2026): Weil der Neuversuch jetzt streamt,
     bringt auch sein Abriss den schon gelesenen Text mit — und der wird
     gerettet wie beim ersten Versuch, statt dass das Kind die Fehlermeldung
     sieht. */
  test("reisst der Neuversuch ab, nachdem das Ergebnis fast da ist, wird es gerettet", async () => {
    let aufrufe = 0;
    const fastFertig = VOLLSTAENDIG.slice(0, -3);
    setFetchForTest(async (_url, init) => {
      if (!mitBild(init)) return WERBUNG;
      aufrufe += 1;
      return aufrufe === 1 ? stromDerAbreisst('{"subj') : stromDerAbreisst(fastFertig);
    });
    const ergebnis = await runSingleLargeCall(Buffer.from("bild"), "image/jpeg", () => 240000, "de", {
      onLiveText: () => {},
    });
    expect(ergebnis.normal.profileText).toBe("Du bist sachlich beschrieben.");
    const rettung = zeilen("log")
      .map((t) => JSON.parse(t))
      .filter((z) => z.step === "single-large-rettung");
    expect(rettung.map((z) => [z.attempt, z.status])).toEqual([
      ["first", "nicht-rettbar"],
      ["neuversuch", "gerettet"],
    ]);
    expect(zeilen("error")).toEqual([]);
    keineAdressenImProtokoll();
  });

  test("reisst auch der zweite Versuch ab: Grund im Protokoll, ohne Adressen — kein dritter Versuch, keine Fehlerzeile hier", async () => {
    let aufrufe = 0;
    setFetchForTest(async (_url, init) => {
      if (!mitBild(init)) return WERBUNG;
      aufrufe += 1;
      return gestreamt(init) ? stromDerAbreisst('{"subj') : stueckDasAbreisst();
    });

    await expect(
      runSingleLargeCall(Buffer.from("bild"), "image/jpeg", () => 240000, "de", { onLiveText: () => {} })
    ).rejects.toThrow(/terminated/);

    expect(aufrufe).toBe(2);
    /* Den Alarm loest der Ausgang des Auftrags aus (ein-alarm-je-fehlermeldung
       .test.js) — eine Fehlerzeile hier waere eine zweite Nachricht. */
    expect(zeilen("error")).toEqual([]);
    const f = zeilen("warn")
      .map((t) => JSON.parse(t))
      .find((z) => z.attempt === "neuversuch");
    expect(f).toMatchObject({ severity: "WARNING", status: "error" });
    expect(f.alert).toBeUndefined();
    expect(f.ursache).toEqual({ code: "UND_ERR_SOCKET", text: "other side closed" });
    keineAdressenImProtokoll();
  });

  test("steht im abgerissenen Strom schon ein brauchbares Ergebnis, wird es gerettet statt neu gefragt", async () => {
    let aufrufe = 0;
    const fastFertig = JSON.stringify({
      subject: "HUMAN",
      standard: {
        profileText: "Du bist ein Mann Anfang dreissig.",
        categories: { alter_geschlecht: { value: "30-35" } },
      },
      beast: {
        profileText: "Wir wissen, dass du gerne wanderst.",
        categories: { alter_geschlecht: { value: "30-35" } },
      },
    }).slice(0, -3);
    setFetchForTest(async (_url, init) => {
      if (!mitBild(init)) return WERBUNG;
      aufrufe += 1;
      return aufrufe === 1 ? stromDerAbreisst(fastFertig) : stueckAntwort(VOLLSTAENDIG);
    });

    const ergebnis = await runSingleLargeCall(Buffer.from("bild"), "image/jpeg", () => 240000, "de", {
      onLiveText: () => {},
    });

    expect(ergebnis.normal.profileText).toContain("Anfang dreissig");
    /* Die Rettung kommt vor dem Neuversuch; ein zweiter Aufruf kann nur die
       Nachfrage nach fehlenden Karten sein, nie ein Neuversuch. */
    expect(zeilen("warn").join("\n")).not.toMatch(/abbruch-neuversuch/);
    keineAdressenImProtokoll();
  });

  test("Abbruch schon vor der Antwort (fetch failed) wird ebenso einmal neu versucht", async () => {
    let aufrufe = 0;
    setFetchForTest(async (_url, init) => {
      if (!mitBild(init)) return WERBUNG;
      aufrufe += 1;
      if (aufrufe === 1) {
        const grund = new Error("read ECONNRESET 104.18.33.7:443");
        grund.code = "ECONNRESET";
        throw new TypeError("fetch failed", { cause: grund });
      }
      return stromVollstaendig(VOLLSTAENDIG);
    });

    const ergebnis = await runSingleLargeCall(Buffer.from("bild"), "image/jpeg", () => 240000, "de", {
      onLiveText: () => {},
    });

    expect(aufrufe).toBe(2);
    expect(ergebnis.normal).toBeTruthy();
    const w = JSON.parse(zeilen("warn").find((t) => t.includes("abbruch-neuversuch")));
    /* Der Text enthielt eine Adresse und steht nicht in der Positivliste:
       Er wird verworfen, nur der Code bleibt. */
    expect(w.ursache).toEqual({ code: "ECONNRESET", text: null });
    keineAdressenImProtokoll();
  });

  test("ein HTTP-Fehler von Mistral (400) ist KEIN Verbindungsabriss — kein Neuversuch", async () => {
    let aufrufe = 0;
    setFetchForTest(async (_url, init) => {
      if (!mitBild(init)) return WERBUNG;
      aufrufe += 1;
      return { ok: false, status: 400, text: async () => '{"message":"bad request"}' };
    });

    await expect(
      runSingleLargeCall(Buffer.from("bild"), "image/jpeg", () => 240000, "de", { onLiveText: () => {} })
    ).rejects.toThrow(/HTTP 400/);
    expect(aufrufe).toBe(1);
  });

  test("Abriss beim Lesen einer Antwort OHNE Strom wird ebenso einmal neu versucht", async () => {
    let aufrufe = 0;
    setFetchForTest(async (_url, init) => {
      if (!mitBild(init)) return WERBUNG;
      aufrufe += 1;
      return aufrufe === 1 ? stueckDasAbreisst() : stueckAntwort(VOLLSTAENDIG);
    });
    /* Ohne onLiveText: kein Strom, die Antwort kommt in einem Stueck. */
    const ergebnis = await runSingleLargeCall(Buffer.from("bild"), "image/jpeg", () => 240000, "de");
    expect(aufrufe).toBe(2);
    expect(ergebnis.normal.profileText).toBe("Du bist sachlich beschrieben.");
    keineAdressenImProtokoll();
  });

  /* Scheitert die Nachfrage nach fehlenden Karten, schreibt mistral.js nur
     eine Warnung — gleich, ob das erste Ergebnis schon Karten trug. Ob das
     Kind eine Fehlermeldung sieht, entscheidet der Ausgang des Auftrags, und
     nur dort entsteht der Alarm (ein-alarm-je-fehlermeldung.test.js; dort auch
     das Tierfoto, das trotz gescheiterter Nachfrage sein Profil bekommt). */
  test.each([
    ["mit Karten", { standard: { profileText: "Du bist da.", categories: { herkunft: { value: "x" } } } }],
    ["ohne Karten", { standard: { profileText: "Du bist da." } }],
    ["ohne Profil", {}],
  ])("erste Antwort %s, Nachfrage scheitert: Warnung, keine Fehlerzeile", async (_name, erste) => {
    let aufrufe = 0;
    setFetchForTest(async (_url, init) => {
      if (!mitBild(init)) return WERBUNG;
      aufrufe += 1;
      return aufrufe === 1 ? stueckAntwort(JSON.stringify({ subject: "HUMAN", ...erste })) : stueckDasAbreisst();
    });
    await runSingleLargeCall(Buffer.from("bild"), "image/jpeg", () => 240000, "de");
    expect(aufrufe).toBe(2);
    expect(zeilen("error")).toEqual([]);
    const w = zeilen("warn")
      .map((t) => JSON.parse(t))
      .filter((z) => z.status === "nachfrage-gescheitert");
    expect(w).toHaveLength(1);
    expect(w[0]).toMatchObject({ severity: "WARNING", attempt: "retry" });
    expect(w[0].ursache).toEqual({ code: "UND_ERR_SOCKET", text: "other side closed" });
    keineAdressenImProtokoll();
  });

  /* Seit 21.10.2026 ist ein Abriss beim Werbe-Aufruf ein kurzer Aussetzer —
     eine Warnung, keine Fehlerzeile (werbe-aufruf-ueberlast.test.js). Der
     Grund steht trotzdem darin, und nie eine Adresse. */
  test("auch die Warnung des Werbe-Aufrufs nennt den Grund — ohne Adressen", async () => {
    setFetchForTest(async () => {
      const grund = new Error("connect ECONNREFUSED ::ffff:104.18.33.7:443");
      grund.code = "ECONNREFUSED";
      throw new TypeError("fetch failed", { cause: grund });
    });
    const liste = await generateBeastAds({ profileText: "x", categories: {} }, ["A"], "de");
    expect(liste).toBeNull();
    const w = JSON.parse(zeilen("warn").find((t) => t.includes("beast-ads-failed")));
    expect(w.ursache).toEqual({ code: "ECONNREFUSED", text: null });
    keineAdressenImProtokoll();
  });
});

/* Befund R-03: Die Positivliste laesst nur feste, bekannte Texte durch —
   jede Adress-Schreibweise, auch die, an denen eine Maskierung scheiterte. */
describe("ursacheVon: nur Code und bekannte feste Texte", () => {
  const grund = (meldung, code) => {
    const g = new Error(meldung);
    if (code) g.code = code;
    return ursacheVon(new TypeError("fetch failed", { cause: g }));
  };
  test.each([
    ["connect ECONNREFUSED ::ffff:192.168.1.1", "ECONNREFUSED"],
    ["connect ECONNREFUSED [::ffff:10.20.30.40]:443", "ECONNREFUSED"],
    ["attempted address: ::ffff:104.18.33.7", "ECONNREFUSED"],
    ["getaddrinfo ENOTFOUND api.mistral.ai", "ENOTFOUND"],
    ["connect ECONNREFUSED ::1:45871", "ECONNREFUSED"],
    ["connect ECONNREFUSED 127.0.0.1:443", "ECONNREFUSED"],
  ])("%s -> nur der Code", (meldung, code) => {
    expect(grund(meldung, code)).toEqual({ code, text: null });
  });
  test("bekannte feste Texte bleiben", () => {
    expect(grund("other side closed", "UND_ERR_SOCKET")).toEqual({ code: "UND_ERR_SOCKET", text: "other side closed" });
    expect(grund("read ECONNRESET", "ECONNRESET")).toEqual({ code: "ECONNRESET", text: "read ECONNRESET" });
  });
  test("ein Code, der keine feste Kennung ist, faellt weg", () => {
    expect(grund("x", "nicht 1.2.3.4")).toBeNull();
  });
});
