/* einreichen.js: stilles Neu-Versuchen beim Hochladen (17.12.2026). */
import { describe, it, expect, vi } from "vitest";
import { einreichenMitWiederholung, neueEinreichung, WIEDERHOLUNGS_PAUSEN_MS } from "../js/einreichen.js";

const ok = { ok: true, status: 200 };
const netzfehler = () => new TypeError("Load failed");
const ohneWarten = async () => {};

describe("einreichenMitWiederholung", () => {
  it("Erfolg beim ersten Versuch: keine Wiederholung", async () => {
    const senden = vi.fn(async () => ok);
    const beiWiederholung = vi.fn();
    const r = await einreichenMitWiederholung({ senden, beiWiederholung, warten: ohneWarten });
    expect(r).toEqual({ antwort: ok, versuche: 1 });
    expect(beiWiederholung).not.toHaveBeenCalled();
  });

  it("Verbindung reisst einmal ab: zweiter Versuch nach der ersten Pause, Hinweis vorher", async () => {
    const senden = vi.fn().mockRejectedValueOnce(netzfehler()).mockResolvedValueOnce(ok);
    const warten = vi.fn(ohneWarten);
    const beiWiederholung = vi.fn();
    const r = await einreichenMitWiederholung({ senden, beiWiederholung, warten });
    expect(r.versuche).toBe(2);
    expect(beiWiederholung).toHaveBeenCalledWith(2);
    expect(warten).toHaveBeenCalledWith(WIEDERHOLUNGS_PAUSEN_MS[0]);
  });

  it("hoechstens zwei Wiederholungen, dann der letzte Fehler", async () => {
    const senden = vi.fn(async () => {
      throw netzfehler();
    });
    const warten = vi.fn(ohneWarten);
    await expect(einreichenMitWiederholung({ senden, warten })).rejects.toMatchObject({ versuche: 3 });
    expect(senden).toHaveBeenCalledTimes(3);
    expect(warten.mock.calls).toEqual([[2000], [5000]]);
  });

  it("eine Fehlerantwort des Servers wird NICHT wiederholt", async () => {
    const antwort = { ok: false, status: 503 };
    const senden = vi.fn(async () => antwort);
    const r = await einreichenMitWiederholung({ senden, warten: ohneWarten });
    expect(r.antwort).toBe(antwort);
    expect(senden).toHaveBeenCalledTimes(1);
  });

  it("abgebrochen (anderes Foto gewaehlt): keine Wiederholung", async () => {
    const abbruch = new AbortController();
    abbruch.abort();
    const senden = vi.fn(async () => {
      throw netzfehler();
    });
    await expect(einreichenMitWiederholung({ senden, abbruch, warten: ohneWarten })).rejects.toBeTruthy();
    expect(senden).toHaveBeenCalledTimes(1);
  });

  it("abgebrochen waehrend der Pause: kein weiterer Versuch", async () => {
    const abbruch = new AbortController();
    const senden = vi.fn(async () => {
      throw netzfehler();
    });
    const warten = vi.fn(async () => abbruch.abort());
    await expect(einreichenMitWiederholung({ senden, abbruch, warten })).rejects.toBeTruthy();
    expect(senden).toHaveBeenCalledTimes(1);
  });

  it("Geraet offline: keine Wiederholung (eigene Meldung dafuer)", async () => {
    const senden = vi.fn(async () => {
      throw netzfehler();
    });
    await expect(
      einreichenMitWiederholung({ senden, warten: ohneWarten, istOnline: () => false })
    ).rejects.toBeTruthy();
    expect(senden).toHaveBeenCalledTimes(1);
  });
});

describe("neueEinreichung", () => {
  it("passt zum Muster des Servers und ist jedes Mal neu", () => {
    const a = neueEinreichung();
    const b = neueEinreichung();
    expect(a).toMatch(/^[A-Za-z0-9-]{16,64}$/);
    expect(a).not.toBe(b);
  });
});
