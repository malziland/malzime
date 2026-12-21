/**
 * lokal-lauschen.mjs — bindet einen Server nur an diesen Rechner.
 *
 * WARUM (K-K01, 21.12.2026): `server.listen(port)` ohne Adresse lauscht in ALLEN
 * Netzen. Die Vorschau und der Testserver waren damit fuer jeden im selben WLAN
 * erreichbar.
 *
 * BEIDE eigenen Adressen, 127.0.0.1 und ::1: "localhost" heisst je nach Browser
 * die eine oder die andere. Mit nur einer koennte ein fremder Server auf der
 * anderen antworten, ohne dass ein Test es merkt. Hat der Rechner kein IPv6
 * (manche Container), genuegt 127.0.0.1. Jeder andere Fehler, vor allem ein
 * belegter Port, beendet den Server laut.
 */
import { createServer } from "node:http";

const OHNE_IPV6 = ["EADDRNOTAVAIL", "EAFNOSUPPORT"];

function lausche(antworte, port, host, backlog) {
  return new Promise((fertig, scheitern) => {
    const server = createServer(antworte);
    server.once("error", scheitern);
    server.listen({ port, host, backlog }, () => fertig(server));
  });
}

export async function lokalLauschen(antworte, port, backlog = 128) {
  try {
    await lausche(antworte, port, "127.0.0.1", backlog);
    await lausche(antworte, port, "::1", backlog).catch((fehler) => {
      if (!OHNE_IPV6.includes(fehler.code)) throw fehler;
    });
  } catch (fehler) {
    console.error(`FEHLER: Port ${port} auf diesem Rechner nicht nutzbar (${fehler.message}).`);
    process.exit(1);
  }
}
