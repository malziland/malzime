/* P4-K04 (Audit 21.12.2026): Die Foto-Hilfsdatei (public/foto-helfer-sw.js)
   meldet sich ab, sobald sie die Seite steuert, spaetestens nach 5 s. Wird der
   Tab vorher geschlossen, blieb sie im Browser angemeldet — gegen „Tab zu –
   alles weg“. Nur Chromium: Gemessen wird das Verhalten von Chrome auf Android,
   fuer das es die Hilfsdatei gibt. */
const { test, expect } = require("@playwright/test");

const anmeldungen = (seite) =>
  seite.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).map((a) => a.active?.scriptURL || "?"));

/* Haelt die Seite im Zeitfenster vor der Steuerung fest, sonst waere sie nach
   wenigen Millisekunden abgemeldet und der Test bewiese nichts. */
const steuerungBleibtAus = () => {
  Object.defineProperty(navigator.serviceWorker, "ready", { get: () => new Promise(() => {}) });
  Object.defineProperty(navigator.serviceWorker, "controller", { get: () => null });
};

for (const [wie, verlassen] of [
  ["geschlossen", (seite) => seite.close()],
  ["verlassen", (seite) => seite.goto("about:blank")],
]) {
  test(`Tab in den ersten Sekunden ${wie}: Die Foto-Hilfsdatei bleibt nicht angemeldet`, async ({ context }) => {
    const seite = await context.newPage();
    await seite.addInitScript(steuerungBleibtAus);
    await seite.goto("/");
    /* Positivkontrolle: Im Fenster ist sie wirklich angemeldet. */
    await expect.poll(() => anmeldungen(seite), { timeout: 4000 }).toHaveLength(1);
    await verlassen(seite);

    const danach = await context.newPage();
    await danach.goto("/robots.txt"); /* dieselbe Adresse, ohne das Programm der Seite */
    await expect.poll(() => anmeldungen(danach), { timeout: 3000 }).toEqual([]);
  });
}

test("Kontrolle: Bleibt der Tab offen, ist die Hilfsdatei nach dem Start von selbst abgemeldet", async ({ page }) => {
  await page.goto("/");
  await expect.poll(() => anmeldungen(page), { timeout: 8000 }).toEqual([]);
});
