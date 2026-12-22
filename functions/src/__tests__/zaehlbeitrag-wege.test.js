"use strict";

/* zaehlbeitrag-wege.test.js — was ein Auftrag je Ausgang zu den dauerhaften
   Zaehlern beitraegt, ganze Rueckgabe (22.12.2026, vor dem Zerlegen von
   `beitragEinesAuftrags` geschrieben). Reine Rechnung, keine Seiteneffekte. */

const { beitragEinesAuftrags } = require("../statistik");

const T = Date.parse("2026-10-16T06:25:00Z");
const SEK = 1000;
const PROFIL = {
  profiles: { normal: { profileText: "a" }, boost: { profileText: "b" } },
  meta: { mode: "multimodal" },
};
const GESPERRT = { profiles: null, blockedReason: "blocked.overloaded", meta: { mode: "blocked" } };
const beitrag = (felder, tagFelder = {}) => ({
  fenster: "fenster-2026-10-16T06-20Z",
  beginn: Date.parse("2026-10-16T06:20:00Z"),
  tag: "tag-2026-10-16",
  felder: { eingereiht: 1, ...felder },
  tagFelder,
});
const fertig = { status: "done", result: PROFIL, deliveredAt: T + 1 };

test.each([
  ["kein Auftrag", null],
  ["ohne Einreihezeit", { status: "done" }],
  ["Einreihezeit ist keine Zahl", { status: "done", createdAt: "gestern" }],
  ["am Einlass zurueckgenommen", { status: "abandoned", createdAt: T, abbruchArt: "einlass" }],
])("%s: zaehlt nicht", (_name, job) => {
  expect(beitragEinesAuftrags(job)).toBeNull();
});

test.each([
  ["verworfen", { status: "abandoned" }, { verworfen: 1 }],
  ["verworfen aus anderem Grund als dem Einlass", { status: "abandoned", abbruchArt: "tab" }, { verworfen: 1 }],
  ["noch wartend", { status: "queued" }, { gescheitert: { ohneAbschluss: 1 } }],
  ["noch laufend", { status: "processing" }, { gescheitert: { ohneAbschluss: 1 } }],
  ["fertig, abgeholt", fertig, { fertig: 1, abgeholt: 1 }],
  ["fertig, nie abgeholt", { ...fertig, deliveredAt: null }, { fertig: 1, nieAbgeholt: 1 }],
  [
    "fertig, mit Gesamtzeit",
    { ...fertig, finishedAt: T + 59 * SEK },
    { fertig: 1, abgeholt: 1, gesamtzeit: { unter1min: 1 } },
  ],
  ["fertig, Gesamtzeit unmoeglich", { ...fertig, finishedAt: T - 1 }, { fertig: 1, abgeholt: 1 }],
  [
    "gesperrt: Grund und Abholung, keine Gesamtzeit",
    { ...fertig, result: GESPERRT, finishedAt: T + 59 * SEK },
    { gescheitert: { overloaded: 1 }, abgeholt: 1 },
  ],
  [
    "gescheitert: nur der Grund, keine Abholung, keine Gesamtzeit",
    { status: "failed", errorReason: "processing_timeout", deliveredAt: T, finishedAt: T + SEK },
    { gescheitert: { processing_timeout: 1 } },
  ],
  ["gescheitert ohne Grund", { status: "failed" }, { gescheitert: { unbekannt: 1 } }],
  [
    "Wartezeit bis zum Start",
    { status: "queued", startedAt: T + 30 * SEK },
    { gescheitert: { ohneAbschluss: 1 }, wartezeit: { unter1min: 1 } },
  ],
  ["Start vor dem Einreihen: keine Wartezeit", { status: "abandoned", startedAt: T - 1 }, { verworfen: 1 }],
  ["Kennzahlen sind kein Objekt", { status: "abandoned", kennzahlen: "x" }, { verworfen: 1 }],
])("%s", (_name, job, felder) => {
  expect(beitragEinesAuftrags({ createdAt: T, ...job })).toEqual(beitrag(felder));
});

test("Kennzahlen zaehlen bei jedem Ausgang, ungueltige Werte fallen heraus", () => {
  const kennzahlen = {
    kiMs: 500 * SEK,
    kiWiederholungen: 2,
    tokenEingabe: 10,
    tokenZwischenspeicher: 4,
    tokenAusgabe: 3,
  };
  expect(beitragEinesAuftrags({ createdAt: T, status: "failed", kennzahlen })).toEqual(
    beitrag(
      { gescheitert: { unbekannt: 1 }, kiDauer: { laenger: 1 }, kiWiederholungen: 2 },
      { kiText: { eingabe: 10, zwischenspeicher: 4, ausgabe: 3 } }
    )
  );
  expect(
    beitragEinesAuftrags({ createdAt: T, status: "abandoned", kennzahlen: { kiMs: null, tokenEingabe: -1 } })
  ).toEqual(beitrag({ verworfen: 1 }));
});
