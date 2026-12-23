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

async function amPunkt(icon) {
  await expect(icon.locator(".tooltip")).toBeVisible();
  await icon.locator(".tooltip").evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  const l = await lage(icon);
  expect(l.hoehe, "leere Box, die Messung sagt nichts").toBeGreaterThan(40);
  expect(l.abstand).toBeGreaterThanOrEqual(6);
  expect(l.abstand).toBeLessThanOrEqual(12);
  expect(Math.abs(l.pfeilVersatz), "der Pfeil zeigt nicht auf den Punkt").toBeLessThanOrEqual(2);
  expect(Math.min(l.links, l.rechts), "die Box ragt aus dem Fenster").toBeGreaterThanOrEqual(8);
}

for (const nr of [0, 1]) {
  test(`Info-Box ${nr + 1}: steht beim Drüberfahren am Punkt, auch nach Klick und Scrollen`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 700 });
    await page.goto("/");
    const icon = page.locator(".bias-toggle .info-icon").nth(nr);
    await icon.hover();
    await amPunkt(icon);

    await icon.click();
    await amPunkt(icon);
    await icon.click();
    await page.mouse.move(5, 5);
    await page.evaluate(() => window.scrollBy(0, 150));
    await icon.hover();
    await amPunkt(icon);
  });

  test(`Info-Box ${nr + 1}: am Handy nach dem Antippen am Punkt und ganz im Bild`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 700 });
    await page.goto("/");
    const icon = page.locator(".bias-toggle .info-icon").nth(nr);
    await icon.click();
    await amPunkt(icon);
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
  await amPunkt(icon);
});
