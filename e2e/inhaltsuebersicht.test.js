import { test, expect } from "@playwright/test";

/* Die Inhaltsübersicht der langen Rechtsseiten (Aufbau wie malziMAIL,
 * 23.12.2026). Sie steht zweimal im HTML, weil die Seiten ohne Skript
 * auskommen: breit offen neben dem Text, schmal zum Aufklappen darüber.
 * Geprüft wird, was ein Mensch davon merkt: genau eine ist sichtbar, beide
 * nennen dieselben Abschnitte, und jeder Eintrag führt zu seiner Überschrift. */

const SEITEN = [
  "/datenschutz.html",
  "/nutzungsbedingungen.html",
  "/barrierefreiheit.html",
  "/en/privacy.html",
  "/en/terms.html",
  "/en/accessibility.html",
];

const glatt = (t) => t.replace(/\s+/g, " ").trim();

for (const pfad of SEITEN) {
  test(`Inhaltsübersicht: ${pfad} nennt jeden Abschnitt und führt hin`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(pfad);
    const lesen = (wo) =>
      page
        .locator(`${wo} a`)
        .evaluateAll((els) => els.map((a) => [a.getAttribute("href"), a.textContent]))
        .then((l) => l.map(([ziel, text]) => [ziel, glatt(text)]));
    const breit = await lesen(".inhalt-breit");
    const schmal = await lesen(".inhalt-schmal");
    const abschnitte = (
      await page.locator(".legal-text h2").evaluateAll((els) => els.map((h) => [`#${h.id}`, h.textContent]))
    ).map(([ziel, text]) => [ziel, glatt(text)]);

    expect(abschnitte.length, "keine Abschnitte gefunden, der Vergleich prüft nichts").toBeGreaterThan(5);
    expect(breit).toEqual(abschnitte);
    expect(schmal).toEqual(abschnitte);

    const letzter = page.locator(".inhalt-breit a").nth(4);
    await letzter.click();
    await expect(page.locator(await letzter.getAttribute("href"))).toBeInViewport();
  });
}

test("Inhaltsübersicht: breit neben dem Text, schmal zugeklappt darüber", async ({ page }) => {
  await page.goto("/datenschutz.html");

  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(page.locator(".inhalt-breit")).toBeVisible();
  await expect(page.locator(".inhalt-schmal")).toBeHidden();
  const [liste, text] = await Promise.all([page.locator(".inhalt").boundingBox(), page.locator("h1").boundingBox()]);
  expect(liste.x + liste.width, "die Übersicht ragt in den Text").toBeLessThan(text.x);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator(".inhalt-breit")).toBeHidden();
  const eintrag = page.locator(".inhalt-schmal a").first();
  await expect(eintrag).toBeHidden();
  await page.locator(".inhalt-schmal summary").click();
  await expect(eintrag).toBeVisible();
});

test("Inhaltsübersicht: auf dem Ausdruck steht nur der Text", async ({ page }) => {
  await page.goto("/datenschutz.html");
  await page.emulateMedia({ media: "print" });
  for (const wo of [".kopfleiste", ".zurueck", ".inhalt", ".site-footer"]) await expect(page.locator(wo)).toBeHidden();
  await expect(page.locator(".legal-text h1")).toBeVisible();
});

test("Rechtstext: im Querformat gedruckt nutzt er die Seite", async ({ page }) => {
  await page.setViewportSize({ width: 1045, height: 700 });
  await page.goto("/datenschutz.html");
  await page.emulateMedia({ media: "print" });
  expect((await page.locator(".legal-text").boundingBox()).width).toBeGreaterThan(500);
});

test("Rechtsseiten: Logo und Text stehen auf derselben Kante", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  for (const pfad of SEITEN) {
    await page.goto(pfad);
    const [logo, zurueck] = await Promise.all([
      page.locator(".wortmarke").boundingBox(),
      page.locator(".zurueck").boundingBox(),
    ]);
    expect(Math.abs(logo.x - zurueck.x), pfad).toBeLessThanOrEqual(1);
  }
});

for (const breite of [320, 360]) {
  test(`Rechtsseiten: bei ${breite} px bricht keine Überschrift mitten im Wort`, async ({ page }) => {
    await page.setViewportSize({ width: breite, height: 700 });
    for (const pfad of SEITEN) {
      await page.goto(pfad);
      await page.evaluate(() => document.fonts.ready);
      const [breitestesWort, platz] = await page.locator("h1").evaluate((h) => {
        const platz = h.getBoundingClientRect().width;
        h.style.width = "min-content";
        h.style.overflowWrap = "normal";
        return [h.getBoundingClientRect().width, platz];
      });
      expect(breitestesWort, pfad).toBeLessThanOrEqual(platz);
    }
  });
}
