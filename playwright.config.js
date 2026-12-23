import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  timeout: 30000,
  /* OPS-2026-08-21-04: Ohne diese Angabe schaltet Playwright in der Pipeline auf
     EINEN Arbeiter herunter (CI-Erkennung). Die 279 Tests liefen deshalb streng
     nacheinander — rund zehn Minuten je Lauf, und die Kette faehrt zweimal je
     Auslieferung. Am 2026-08-21 hat das an einem Tag ueber eine Stunde reine
     Wartezeit gekostet.
     VIER Arbeiter. Der Weg dorthin ist es wert, festgehalten zu werden, weil
     die naheliegende Erklaerung zweimal falsch war:
     - Vier Arbeiter allein: 6:40 statt 10:29 — aber rot, weil der teuerste Test
       (axe ueber vier Sprach-/Themen-Kombinationen in WebKit) unter der Last die
       30-Sekunden-Grenze riss. Kein Befund, ein Messfehler.
     - Daraufhin auf zwei zurueckgenommen: 10:39, also kein Gewinn. Erst da war
       klar, dass die Arbeiterzahl wirkt und die Reissleine das Problem war.
     Jetzt beides zusammen: vier Arbeiter UND `test.slow()` fuer den teuren Test
     (siehe e2e/sprachumschalter.test.js). Diese Kombination gab es vorher nie.
     Mehr als vier bringt nichts: Der Pipeline-Rechner hat vier Kerne.
     AUCH AUF DEM MAC VIER (19.12.2026): Ohne Angabe nimmt Playwright dort die
     Haelfte der Kerne, also sieben. Testet daneben eine zweite Sitzung, reissen
     reihenweise Tests ihre Zeitgrenze (Lauf nach 25 Minuten abgebrochen). Mit
     vier: 6,7 Minuten neben einer testenden Sitzung. */
  workers: 4,
  /* Ein vergessenes `test.only` schaltete alle uebrigen Tests ab, und der
     Pflicht-Check blieb gruen (Schluss-Audit 22.12.2026, S5-K01). */
  forbidOnly: true,
  /* BEFUND 31.08.2026 (Runde 4, F-8): Hier stand nichts zu `retries` —
     Playwright nimmt dann 0. Das Ergebnis war richtig, aber es war keine
     Entscheidung, sondern eine Vorgabe, die niemand geprueft hatte.
     Sie bleibt bei 0, ausdruecklich: Ein Wiederholungslauf macht einen
     flackernden Test gruen, ohne dass jemand erfaehrt, dass er flackert. In
     einem Projekt, das "gruen" nur nach einer Messung gelten laesst, ist das
     die falsche Richtung. Flackern wird an der Ursache behoben — so geschehen
     bei e2e/sprachumschalter.test.js, wo eine zu knappe Reissleine der Grund
     war und nicht der Test.
     Wer das aendert, aendert damit die Aussage von "gruen". */
  retries: 0,
  use: {
    baseURL: "http://localhost:8081",
    headless: true,
    /* BEWEISE BEI FEHLSCHLAG (30.08.2026). Vorher zeichnete der Lauf nichts
       auf: Ein Test, der nur in der Pipeline umfaellt — andere Schriften,
       andere Parallelitaet, anderes Timing — war damit nicht untersuchbar.
       Man konnte nur wiederholen und hoffen. In einer einzigen Nacht hat das
       vier verschiedene Tests betroffen und die Auslieferung fuenfmal
       blockiert, ohne dass je eine Ursache sichtbar wurde.

       Im gruenen Normalfall entsteht nichts, die Laufzeit bleibt gleich. Erst
       der Fehlschlag hinterlaesst Bild und Ablaufprotokoll; die CI laedt sie
       als Artefakt hoch (siehe .github/workflows/ci.yml). */
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  projects: [
    { name: "chromium", use: { browserName: "chromium" } },
    /* WebKit ist die Maschine hinter Safari auf iPhone und iPad — dort laufen
       die Workshops. Am 2026-08-13 hat genau dieser Lauf einen Fehler gezeigt,
       den Chromium nicht zeigte: Safari setzt den Fokus ohne „Vollzugriff
       Tastatur" nicht auf Knoepfe; wer den Dialog per Tab verliess, kam nicht
       mehr zurueck. Nur die Umschalter-Tests, damit die Pipeline nicht
       unnoetig waechst — das offizielle Playwright-Abbild bringt WebKit ohne
       Zusatzinstallation mit. */
    {
      name: "webkit-sprachumschalter",
      /* serviceWorkers "block": siehe firefox-barrierefreiheit (09.11.2026). */
      use: { browserName: "webkit", viewport: { width: 390, height: 844 }, serviceWorkers: "block" },
      /* Auch das Barrierefreiheits-Protokoll laeuft hier: Die Workshops finden
         auf iPhones statt, also auf WebKit. Am 2026-08-17 hat genau dieser
         Unterschied einen echten Fehler gezeigt, den Chromium nicht zeigte —
         nur in einem Browser zu messen und "geprueft" zu sagen, waere eine
         halbe Pruefung. */
      /* Auch die Zusage „Beispielbild fragt nichts nach aussen“ gilt fuer jeden
         Browser, nicht nur fuer Chromium. */
      testMatch:
        /(sprachumschalter|barrierefreiheit-protokoll|problemfaelle|beispielbild-ohne-ortsabfrage).*\.test\.js/,
    },
    /* Firefox — Nutzer-Ansage 2026-08-17: Die Workshops laufen NICHT nur auf
       iPhone und Mac. Schulen und Schueler bringen mit, was sie haben; darauf
       haben wir keinen Einfluss. Die Accessibility-Support-Baseline ist damit
       breit, und eine Pruefung, die nur Chromium und WebKit kennt, deckt sie
       nicht ab. Gecko ist die dritte Maschine im Feld — und Firefox mit NVDA
       unter Windows eine der haeufigsten Kombinationen ueberhaupt.
       Nur die Barrierefreiheits-Pruefungen, damit die Pipeline nicht unnoetig
       waechst. */
    {
      name: "firefox-barrierefreiheit",
      /* serviceWorkers "block" (09.11.2026): Steuert die Hilfsdatei des
         Ausweichwegs (public/foto-helfer-sw.js) die Seite, sieht page.route in
         Firefox und WebKit die Anfragen der Seite nicht mehr — die abgefangene Einreihung
         kam nie an. Echte Nutzer betrifft das nicht (die Hilfsdatei reicht alle
         anderen Anfragen unberuehrt durch). Chromium laeuft weiter MIT
         Hilfsdatei. */
      use: { browserName: "firefox", serviceWorkers: "block" },
      /* Problemfaelle auch hier: Firefox kann HEIC nicht — der Dekoder muss
         greifen (08.09.2026). */
      testMatch:
        /(a11y|tastatur-erreichbarkeit|barrierefreiheit-protokoll|ansagen|problemfaelle|beispielbild-ohne-ortsabfrage)/,
    },
  ],
  webServer: {
    /* OPS-2026-08-21-04: `python3 -m http.server` bedient GENAU EINE Anfrage zur
       Zeit. Bei mehreren Arbeitern (und schon bei einem, wenn eine Seite viele
       Dateien nachlaedt) reisst er Verbindungen ab: "BrokenPipeError" und
       "ConnectionResetError" standen wiederholt im Pipeline-Protokoll, einmal
       hat ein solcher Aussetzer einen Testlauf rot gemacht. Die mehrspurige
       Variante steht in derselben Standardbibliothek und kostet nichts.
       WARTESCHLANGE 128 (16.09.2026): Der Server nimmt von Haus aus nur 5
       wartende Verbindungen an. Auf dem Mac (14 Kerne, 7 Arbeiter) liefen
       dadurch drei volle Laeufe hintereinander mit 5 bis 12 roten Tests —
       in den Aufzeichnungen jedes Mal ERR_CONNECTION_RESET, die Seite bekam
       app.js nicht. macOS bricht ueberzaehlige Verbindungen ab, Linux (die
       Pipeline) laesst sie warten; deshalb war die Pipeline gruen. Mit 128
       Plaetzen: 373 von 373 gruen bei voller Parallelitaet (gemessen mit
       einem von Hand gestarteten Server und PW_REUSE=1).
       KOPFZEILEN (Befund G-19, 30.09.2026): Der Server setzt jetzt die
       Kopfzeilen der Produktion aus firebase.json, allen voran die
       Sicherheitsrichtlinie — sonst fiele ein Verstoss dagegen erst live auf.
       Mehrspurigkeit und Warteschlange 128 bleiben (scripts/e2e-server.mjs).
       NODE STATT PYTHON (19.12.2026): Das Playwright-Abbild der Pipeline
       enthaelt seit Fassung 1.66 kein python3 mehr. */
    command: "node scripts/e2e-server.mjs",
    port: 8081,
    // TEST-2026-08-13-K6: Standardmäßig NICHT wiederverwenden. Vorher teilten
    // sich zwei gleichzeitige Läufe Port 8081 — der zweite bekam einen fremden
    // oder halb toten Server, und der Prüfstand stempelte die dabei entstandene
    // Zahl in docs/VERIFICATION.md. Jetzt scheitert ein Lauf bei belegtem Port
    // laut, statt still gegen etwas Fremdes zu messen. Wer bewusst einen schon
    // laufenden Dev-Server nutzen will, setzt PW_REUSE=1.
    reuseExistingServer: process.env.PW_REUSE === "1",
  },
});
