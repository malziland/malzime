/* Der Text springt beim Laden nicht (Lighthouse 22.12.2026: CLS 0,221 auf der
   Datenschutzseite). Zwei Dinge halten ihn fest: Poppins laedt gleichzeitig mit
   der Gestaltung, und bis dahin steht eine gleich breite Ersatzschrift. */
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const WURZEL = join(import.meta.dirname, "..");
const SEITEN = ["", "en"].flatMap((ordner) =>
  readdirSync(join(WURZEL, ordner))
    .filter((name) => name.endsWith(".html"))
    .map((name) => join(ordner, name))
);
const css = readFileSync(join(WURZEL, "styles.css"), "utf8");

describe("Schrift ohne Textsprung", () => {
  it("findet die Seiten", () => {
    expect(SEITEN.length).toBeGreaterThanOrEqual(12);
  });

  it.each(SEITEN)("%s laedt Poppins 400 und 700 vor der Gestaltung", (seite) => {
    const html = readFileSync(join(WURZEL, seite), "utf8");
    const gestaltung = html.search(/<link[^>]*rel="stylesheet"[^>]*styles\.css/);
    expect(gestaltung).toBeGreaterThan(0);
    for (const staerke of [400, 700]) {
      const datei = `fonts/poppins/poppins-${staerke}-latin.woff2`;
      const verweis = [...html.matchAll(/<link[^>]*rel="preload"[^>]*>/g)].find((m) => m[0].includes(datei));
      expect(verweis, datei).toBeTruthy();
      expect(verweis.index).toBeLessThan(gestaltung);
      /* Ohne crossorigin laedt der Browser die Schrift ein zweites Mal. */
      expect(verweis[0]).toMatch(/as="font"/);
      expect(verweis[0]).toMatch(/\scrossorigin[\s/>]/);
      expect(existsSync(join(WURZEL, datei))).toBe(true);
    }
  });

  it("hat je Staerke eine auf Poppins gestreckte Ersatzschrift, und jede Schriftangabe nutzt sie", () => {
    for (const familie of ["Poppins Ersatz Arial", "Poppins Ersatz Roboto"]) {
      const bloecke = css.match(/@font-face\s*\{[^}]*\}/g).filter((b) => b.includes(`font-family: "${familie}"`));
      expect(bloecke).toHaveLength(4);
      for (const block of bloecke) {
        expect(block).toMatch(/size-adjust: 1[01]\d(\.\d)?%/);
        expect(block).not.toContain("url(");
      }
    }
    const angaben = css.replace(/@font-face\s*\{[^}]*\}/g, "").match(/font-family:\s*"Poppins"[^;]*;/g);
    expect(angaben.length).toBeGreaterThan(0);
    for (const angabe of angaben)
      expect(angabe).toMatch(/"Poppins",\s*"Poppins Ersatz Arial",\s*"Poppins Ersatz Roboto"/);
  });
});
