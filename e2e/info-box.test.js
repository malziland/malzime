import { test, expect } from "@playwright/test";

/* Die Info-Boxen an „Seriöse Analyse“ und „Beast Mode“.
 *
 * ANLASS 23.12.2026, vom Nutzer gefunden: Beim Drüberfahren stand die Box
 * mitten im Fenster statt am Punkt. Ausgerichtet wurde sie nur beim Anklicken;
 * nach dem Scrollen blieb sogar die Lage vom letzten Klick stehen. */

async function lage(icon) {
  return icon.evaluate((el) => {
    const punkt = el.getBoundingClientRect();
    const tip = el.querySelector(".tooltip");
    const box = tip.getBoundingClientRect();
    return {
      abstand: Math.round(tip.classList.contains("below") ? box.top - punkt.bottom : punkt.top - box.bottom),
      pfeilVersatz: Math.round(
        box.left + parseFloat(getComputedStyle(tip, "::after").left) - (punkt.left + punkt.width / 2)
      ),
      links: box.left,
      rechts: document.documentElement.clientWidth - box.right,
      hoehe: box.height,
    };
  });
}

/** Was an der Lage der Box nicht stimmt; leer heißt: sie steht am Punkt. */
async function maengel(icon) {
  await expect(icon.locator(".tooltip")).toBeVisible();
  await icon.locator(".tooltip").evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  const l = await lage(icon);
  const liste = [];
  if (l.hoehe <= 40) liste.push(`leere Box, die Messung sagt nichts (${l.hoehe} px hoch)`);
  if (l.abstand < 6 || l.abstand > 12) liste.push(`Abstand zum Punkt ${l.abstand} px`);
  if (Math.abs(l.pfeilVersatz) > 2) liste.push(`der Pfeil zeigt ${l.pfeilVersatz} px daneben`);
  if (Math.min(l.links, l.rechts) < 8) liste.push("die Box ragt aus dem Fenster");
  return liste;
}

for (const nr of [0, 1]) {
  test(`Info-Box ${nr + 1}: steht beim Drüberfahren am Punkt, auch nach Klick und Scrollen`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 700 });
    await page.goto("/");
    const icon = page.locator(".bias-toggle .info-icon").nth(nr);
    await icon.hover();
    expect(await maengel(icon)).toEqual([]);

    await icon.click();
    expect(await maengel(icon)).toEqual([]);
    await icon.click();
    await page.mouse.move(5, 5);
    await page.evaluate(() => window.scrollBy(0, 150));
    await icon.hover();
    expect(await maengel(icon)).toEqual([]);
  });

  test(`Info-Box ${nr + 1}: am Handy nach dem Antippen am Punkt und ganz im Bild`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 700 });
    await page.goto("/");
    const icon = page.locator(".bias-toggle .info-icon").nth(nr);
    await icon.click();
    expect(await maengel(icon)).toEqual([]);
  });
}

test("Info-Box: bleibt am Punkt, während der Schalter auf sich aufmerksam macht", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 700 });
  await page.goto("/");
  await page.locator(".bias-toggle").evaluate((el) => el.classList.add("bias-lockruf"));
  await page.waitForTimeout(1300); /* mitten in der ersten Hebung */
  const bewegt = await page.locator(".bias-toggle").evaluate((el) => getComputedStyle(el).transform);
  expect(bewegt, "die Pille bewegt sich nicht, der Test prüft nichts").not.toBe("none");
  const icon = page.locator(".bias-toggle .info-icon").first();
  await icon.hover({ force: true });
  expect(await maengel(icon)).toEqual([]);
});

for (const breite of [320, 340, 360, 375, 380, 389, 390, 412, 429, 430]) {
  test(`Schalter: bei ${breite} px steht jede Beschriftung in einer Zeile`, async ({ page }) => {
    await page.setViewportSize({ width: breite, height: 500 });
    for (const sprache of ["de", "en"]) {
      await page.goto(`/?lang=${sprache}`);
      await page.evaluate(() => document.fonts.ready);
      const messen = (pille) => {
        const p = pille.getBoundingClientRect();
        return {
          breite: p.width,
          /* Dieselbe Schrift läuft auf Linux rund 18 px breiter als auf dem Mac
             (gemessen 23.12.2026: 300 statt 282 px). */
          reserve: (() => {
            const rahmen = getComputedStyle(pille.parentElement);
            const platz =
              pille.parentElement.clientWidth - parseFloat(rahmen.paddingLeft) - parseFloat(rahmen.paddingRight);
            return platz - p.width;
          })(),
          hoehen: [...pille.querySelectorAll(".bias-opt")].map((o) => o.getBoundingClientRect().height),
          rand: Math.min(p.left, document.documentElement.clientWidth - p.right),
        };
      };
      const pille = page.locator(".bias-toggle");
      const frei = await pille.evaluate(messen);
      /* Oben festgeklebt gelten eigene Abstände, deshalb auch dort messen. */
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await expect(page.locator(".bias-toggle-wrap")).toHaveClass(/is-stuck/);
      /* allSettled: Eine abgelöste Bewegung meldet sich als Abbruch, nicht als Ende. */
      await pille.evaluate((el) => Promise.allSettled(el.getAnimations().map((a) => a.finished)));
      const geklebt = await pille.evaluate(messen);
      /* Auf dem Mac so viel Reserve verlangen, dass es auch auf Linux passt. */
      expect(frei.reserve, `${sprache}: zu wenig Platz für breiter laufende Schrift`).toBeGreaterThanOrEqual(
        process.platform === "linux" ? 0 : 16
      );
      for (const [wo, m] of Object.entries({ frei, geklebt })) {
        expect(Math.max(...m.hoehen), `${sprache}, ${wo}: Beschriftung bricht um`).toBeLessThan(30);
        expect(m.rand, `${sprache}, ${wo}: Schalter ragt hinaus`).toBeGreaterThanOrEqual(4);
      }
      expect(geklebt.breite, `${sprache}: Schalter wird beim Festkleben breiter`).toBeLessThanOrEqual(
        frei.breite + 0.5
      );
    }
  });
}
