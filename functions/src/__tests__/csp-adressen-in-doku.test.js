"use strict";

/**
 * SECURITY.md und README zaehlen auf, welche fremden Adressen die
 * Inhaltsrichtlinie (Content-Security-Policy) erlaubt. P4-K06, 21.12.2026: Die
 * Adresse des Ausweichwegs fuer Fotos stand in firebase.json, in keinem der
 * beiden Texte. Jede Adresse muss dort vorkommen — unter ihrem gewohnten Namen
 * oder, ohne Eintrag hier, woertlich.
 */
const fs = require("fs");
const path = require("path");

const WURZEL = path.join(__dirname, "../../..");
const lies = (datei) => fs.readFileSync(path.join(WURZEL, datei), "utf8");

const NAMEN = [
  [/^https:\/\/\*\.tile\.openstreetmap\.org$/, /OpenStreetMap[ -](tiles|Kacheln)/i],
  [/^https:\/\/nominatim\.openstreetmap\.org$/, /Nominatim/],
  [/^https:\/\/[a-z0-9-]+(-ew\.a|\.europe-west1)\.run\.app$/, /Cloud[ -]Run/],
];

const richtlinie = JSON.parse(lies("firebase.json"))
  .hosting.headers.flatMap((h) => h.headers)
  .filter((h) => h.key === "Content-Security-Policy")
  .map((h) => h.value)
  .join(" ");
const adressen = [...new Set(richtlinie.match(/https?:\/\/[^\s;]+/g))];

test("Kontrolle: die Richtlinie nennt die bekannten Adressen", () => {
  expect(adressen).toContain("https://foto-lokal.invalid");
  expect(adressen.length).toBeGreaterThanOrEqual(8);
});

test.each([
  ["SECURITY.md", /^- \*\*Content Security Policy\*\*.*$/m],
  ["README.md", /^- \*\*Strenge CSP\*\*.*$/m],
  ["README.md", /^- \*\*Content Security Policy\*\*.*$/m],
])("%s nennt in %s jede erlaubte Adresse", (datei, zeile) => {
  const text = lies(datei).match(zeile)[0];
  const fehlt = adressen.filter((a) => {
    const name = NAMEN.find(([muster]) => muster.test(a));
    return name ? !name[1].test(text) : !text.includes(a);
  });
  expect(fehlt).toEqual([]);
});
