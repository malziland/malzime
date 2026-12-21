import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

/* Bildschirm wach halten während der Analyse (js/wake-lock.js). Bis 10.09.2026
   lag dieser Teil ungetestet in api.js; die Tests halten das Verhalten fest,
   das beim Auslagern erhalten bleiben musste:
   - nur die ERSTE Anfrage zählt (iOS verweigert eine zweite nach `await`),
   - der Status für die Telemetrie nennt Erfolg, fehlende API oder den Grund
     der Verweigerung,
   - Freigeben erlaubt der nächsten Analyse eine neue Anfrage. */

let modul;
let ursprung;

beforeEach(async () => {
  vi.resetModules();
  ursprung = Object.getOwnPropertyDescriptor(navigator, "wakeLock");
  modul = await import("../js/wake-lock.js");
});

afterEach(() => {
  modul.releaseWakeLock(); /* sonst hoert das Modul dieses Tests im naechsten noch mit */
  if (ursprung) Object.defineProperty(navigator, "wakeLock", ursprung);
  else delete navigator.wakeLock;
});

function setzeWakeLock(request) {
  Object.defineProperty(navigator, "wakeLock", { value: { request }, configurable: true });
}

describe("wake-lock", () => {
  it("vor jeder Anfrage steht der Status auf not-attempted", () => {
    expect(modul.wakeLockStatus()).toBe("not-attempted");
  });

  it("ohne die Browser-Schnittstelle meldet der Status unsupported", async () => {
    delete navigator.wakeLock;
    expect("wakeLock" in navigator).toBe(false);
    await modul.acquireWakeLock();
    expect(modul.wakeLockStatus()).toBe("unsupported");
  });

  it("eine erfolgreiche Anfrage meldet acquired", async () => {
    const request = vi.fn().mockResolvedValue({ release: vi.fn().mockResolvedValue() });
    setzeWakeLock(request);
    await modul.acquireWakeLock();
    expect(request).toHaveBeenCalledWith("screen");
    expect(modul.wakeLockStatus()).toBe("acquired");
  });

  it("eine Verweigerung nennt den Fehlernamen und bricht nichts ab", async () => {
    const fehler = Object.assign(new Error("nein"), { name: "NotAllowedError" });
    setzeWakeLock(vi.fn().mockRejectedValue(fehler));
    await expect(modul.acquireWakeLock()).resolves.toBeUndefined();
    expect(modul.wakeLockStatus()).toBe("denied:NotAllowedError");
  });

  it("nur die erste Anfrage zählt, eine zweite überschreibt den Status nicht", async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce({ release: vi.fn().mockResolvedValue() })
      .mockRejectedValueOnce(Object.assign(new Error("zu spaet"), { name: "NotAllowedError" }));
    setzeWakeLock(request);
    await modul.acquireWakeLock();
    await modul.acquireWakeLock();
    expect(request).toHaveBeenCalledTimes(1);
    expect(modul.wakeLockStatus()).toBe("acquired");
  });

  it("Freigeben gibt die Sperre zurück und erlaubt der nächsten Analyse eine neue Anfrage", async () => {
    const release = vi.fn().mockResolvedValue();
    const request = vi.fn().mockResolvedValue({ release });
    setzeWakeLock(request);
    await modul.acquireWakeLock();
    modul.releaseWakeLock();
    expect(release).toHaveBeenCalledTimes(1);
    await modul.acquireWakeLock();
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("Freigeben ohne gehaltene Sperre wirft nicht", () => {
    expect(() => modul.releaseWakeLock()).not.toThrow();
  });

  /* P1-K10 (Audit 21.12.2026): Beim Wechsel in eine andere App gibt der Browser
     die Sperre von selbst frei. Danach schlief das Geraet mitten im Warten ein. */
  describe("nach einem Tab-Wechsel", () => {
    /* Wie der Browser: jede Zusage traegt `released`. */
    const sperren = [];
    const zusage = async () => {
      const s = { released: false, release: vi.fn(async () => void (s.released = true)) };
      sperren.push(s);
      return s;
    };
    const wechsel = async (stand) => {
      Object.defineProperty(document, "visibilityState", { value: stand, configurable: true });
      if (stand === "hidden") for (const s of sperren) s.released = true;
      document.dispatchEvent(new Event("visibilitychange"));
      await new Promise((r) => setTimeout(r, 0));
    };
    beforeEach(() => (sperren.length = 0));
    afterEach(() => {
      delete document.visibilityState;
    });

    it("wird die Sperre waehrend eines Durchgangs neu angefordert", async () => {
      const request = vi.fn(zusage);
      setzeWakeLock(request);
      await modul.acquireWakeLock();
      await wechsel("hidden");
      expect(request).toHaveBeenCalledTimes(1);
      await wechsel("visible");
      expect(request).toHaveBeenCalledTimes(2);
      expect(sperren[1].released).toBe(false);
      modul.releaseWakeLock();
      expect(sperren[1].release).toHaveBeenCalledTimes(1);
    });

    it("bleibt eine noch gehaltene Sperre unangetastet, und ohne Durchgang geschieht nichts", async () => {
      const request = vi.fn(zusage);
      setzeWakeLock(request);
      await modul.acquireWakeLock();
      await wechsel("visible");
      expect(request).toHaveBeenCalledTimes(1);
      modul.releaseWakeLock();
      await wechsel("hidden");
      await wechsel("visible");
      expect(request).toHaveBeenCalledTimes(1);
    });

    it("wird die neue Anfrage verweigert, sagt der Stand das, und das naechste Foto fragt wieder", async () => {
      const nein = Object.assign(new Error("nein"), { name: "NotAllowedError" });
      const request = vi.fn(zusage);
      setzeWakeLock(request);
      await modul.acquireWakeLock();
      request.mockRejectedValueOnce(nein);
      await wechsel("hidden");
      await wechsel("visible");
      expect(modul.wakeLockStatus()).toBe("denied:NotAllowedError");
      await modul.acquireWakeLock(); /* das Antippen des naechsten Fotos */
      expect(request).toHaveBeenCalledTimes(3);
      expect(modul.wakeLockStatus()).toBe("acquired");
    });
  });
});
