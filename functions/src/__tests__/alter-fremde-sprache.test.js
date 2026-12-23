"use strict";

/* Schreibt die KI das Alter als Wort in einer anderen Sprache, kennt der Filter
   die Zahl nicht. Dann gilt das Alter als nicht lesbar, und der Kinderschutz
   greift (Schluss-Audit 22.12.2026, S3-K05). */

const { hatAltersversuch, hatLesbaresAlter, istAlterUnlesbar } = require("../alters-lesbarkeit");

test.each([
  "femme, treize ans",
  "femme, treize ans.",
  "mujer, trece años",
  "ragazza, tredici anni",
  "meisje, dertien jaar",
  "kız, on üç yaşında",
  "девочка, тринадцать лет",
  "dívka, třináct let",
  "dziewczyna, trzynaście lat",
  "femme, ~treize ans (fourchette douze à quatorze)",
  "treize ans environ",
  "fille, treize ans et demi",
  "dziewczyna, ~trzynaście lat (przedział dwanaście-czternaście)",
  "flicka, tretton år gammal",
  "lány, tizenhárom éves",
  "fată, treisprezece ani",
  "κορίτσι, δεκατριών ετών",
])("%s: ein Altersversuch ohne lesbares Alter", (text) => {
  expect([istAlterUnlesbar(text), hatAltersversuch(text), hatLesbaresAlter(text)]).toEqual([true, true, false]);
});

test("mit Ziffern bleibt es lesbar", () => {
  expect(istAlterUnlesbar("femme, 13 ans")).toBe(false);
  expect(hatLesbaresAlter("femme, 13 ans")).toBe(true);
});

test.each([
  "Du gehst gern ans Meer.",
  "Dein Blick geht ans Fenster, die Hand ans Kinn gelegt.",
  "You let people in easily.",
  "Keine klaren Bildsignale.",
  "weiblich",
  "Anosmie ist kein Thema.",
])("kein Alter: %s", (text) => {
  expect([istAlterUnlesbar(text), hatAltersversuch(text)]).toEqual([false, false]);
});
