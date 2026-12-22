# Verifikationsmatrix

**Datierter Prüfstand — keine Aussage über den heutigen Zustand.**
Welche Qualitäts- und Sicherheitsanforderung ist wodurch **belegt** — nicht behauptet.
Jede Zeile nennt den Nachweisweg (Befehl bzw. CI-Job) und das letzte belastbare
Ergebnis mit Referenz (Commit, CI-Run, Datum). Die Zahlen und Häkchen beschreiben
den Stand **zum jeweils genannten Datum**; der aktuelle Stand ergibt sich immer
aus einem frischen Lauf des genannten Nachweiswegs (bzw. dem letzten CI-Lauf).
Audits nutzen diese Tabelle als Einstieg; ein Datum allein ist keine Evidenz.
Einträge mit Status **offen** sind bewusst als offen ausgewiesen.

## Kernnachweise

| Anforderung | Nachweisweg | Letztes Ergebnis |
|---|---|---|
| Backend-Unit-Tests | CI-Job `test-backend` (jeder Push/PR); lokal `npm test --prefix functions` | ✅ 8427/8427 grün — `scripts/pruefstand.sh --aus-github`: Protokolle des GitHub-Laufs 51118651115, Commit 5f44526, 2026-12-22 |
| Frontend-Unit-Tests | CI-Job `test-frontend`; lokal `npm run test:frontend` | ✅ 1458/1458 grün — `scripts/pruefstand.sh --aus-github`: Protokolle des GitHub-Laufs 51118651115, Commit 5f44526, 2026-12-22 |
| E2E kritischster Nutzerfluss (Demo-Foto → Queue → Disclaimer → Profil) | CI: Teil-Jobs `test-e2e-teil` (Playwright `--shard`, Container-Image = Paketversion), Pflicht-Check `test-e2e` sammelt ein; lokal `npm run test:e2e` | ✅ 454/454 grün — `scripts/pruefstand.sh --aus-github`: Protokolle des GitHub-Laufs 51118651115, Commit 5f44526, 2026-12-22 |
| Lint + Format (Backend & Frontend) | Teil der CI-Jobs `test-backend`/`test-frontend` (ESLint, Prettier `--check`) | ✅ sauber — 2026-08-10 |
| Secret-Scan (inkl. voller Historie) | CI-Job `secret-scan` (gitleaks v3.0.0, SHA-gepinnt, `fetch-depth: 0`) | ✅ kein Fund — CI-Run 29562535095, 2026-07-17 |
| Dependency-Audit | CI-Job `datumspruefungen`: `node scripts/audit-gate.mjs functions .` (seit 17.10.2026 dort, weil es von der Uhr abhängt — vorher im Server-Job; nachts zusätzlich im Nachtlauf) — **beide** Abhängigkeitsbäume mit **allen** Abhängigkeiten einschließlich der Werkzeuge (Gate, bricht Build; High/Critical blockieren, Ausnahmen nur begründet **und mit Ablaufdatum** in `.github/audit-allowlist.json`). Bis 30.09.2026 lief das Gate mit `--omit=dev` und sah den Wurzelbaum, der nur aus Werkzeugen besteht, gar nicht | ✅ **0 Meldungen, Ausnahmeliste leer** — Gate-Lauf 2026-09-30 auf Zweig `sicherheit/abhaengigkeiten-libheif`; Gegenprobe: mit dem Wurzel-Lockfile vor #293 (undici 8.9.0) wird das Gate rot, das frühere Gate blieb dabei grün |
| Lockfile ↔ package.json synchron (Linux-CI) | `npm ci --dry-run` in Root und `functions/` — reproduziert den `EUSAGE`-Abbruch lokal, den eine Textsuche nach „linux" im Lockfile **nicht** findet | ✅ beide exit 0 — 2026-07-29 |
| Web-Schicht (Multipart-Streaming, Body-/Query-Parsing) | `functions/src/__tests__/upload-http.test.js` — echter HTTP-Server + echtes Express gegen den echten Parser, in beiden Betriebsarten `pipe` und `rawBody` (Firebase-Produktion nachgebildet). **Schließt die Lücke, dass alle übrigen Backend-Tests `onRequest` durch eine Attrappe ersetzen und die Express-Schicht überspringen.** | ✅ 12/12 grün; Gegenprobe: ohne die `rawBody`-Behandlung in `upload.js` fallen 3 davon durch — 2026-07-29 |
| Queue-Robustheit unter Stoßlast (kein Job verloren) | Queue-Emulator-Lasttest: `firebase emulators:exec` + `functions/scripts/queue-emulator-loadtest.js` (Mistral-Mock, `QUEUE_LOCAL=1`) | ✅ 100 Jobs: 100 done / 0 failed / 0 abandoned / 0 verloren — 2026-07-17 |
| Stundenzähler: jeder eingelassene Auftrag genau einmal im Fenster, auch wenn der Zähler unter Andrang aufs Netz ausweicht | `functions/src/__tests__/zaehler-genau-einmal.test.js` (Transaktion schreibt nie / spät / im Augenblick des Zeitlimits; Freigabe trifft den eigenen Eintrag) und Simulator: `firebase emulators:exec --only functions,firestore "node functions/scripts/stundenzaehler-emulator-messung.js 30"`. Ungültig, sobald `counter.js` Einlass, Nachtrag oder Freigabe ändert | ✅ Simulator, 30 gleichzeitig: 29 Netz-Fälle, 30 von 30 genau einmal, 0 doppelt, 0 fehlend — 2026-09-11 (Arbeitsbaum auf 1c96577) |
| Performance-/Qualitäts-Schwellen | CI-Job `lighthouse` gegen malzi.me, /datenschutz, /impressum mit den Schwellen aus `.github/lighthouserc.json` (Barrierefreiheit, Best Practices, SEO je 100; Performance rot unter 80, Warnung unter 90) | Ergebnis je Lauf am Job `lighthouse`. Gemessen am 07.10.2026 an den Berichten des CI-Laufs 37476769426 (noch ohne Schwellen): Performance 86 / 97 / 99, die drei anderen Wertungen je 100 |
| Reproduzierbares Setup (frischer Checkout) | `npm ci` (Root + `functions/`, Lockfiles committet, Node per `.nvmrc`/`engines`/CI gepinnt) | ✅ belegt durch Rollback-Probe (unten), 2026-07-14 |
| Reproduzierbarer Build | Anwendung: kein Build-Schritt (Vanilla-JS-Frontend wird direkt ausgeliefert, Functions deployen Quellcode). HEIC-Dekoder `public/lib/libheif/`: Workflow `libheif-bau.yml` baut mit `scripts/libheif-bauen.sh` aus den per Prüfsumme festgenagelten Quellen nach und vergleicht jede `.js`/`.wasm` in beide Richtungen Byte für Byte (Job `bauen`); Job `kontrollbau` baut die bis 30.09.2026 ausgelieferte Fassung nach. `scripts/deploy.sh` verlangt den jüngsten Lauf des Workflows (beide Jobs) grün für den jüngsten Commit, der Dekoder, Rezept oder Workflow geändert hat | ✅ Stand ca83ed5 (2026-09-30, letzte Änderung an Workflow und Rezept: 59ea949): Läufe 36765556880 (push) und 36765561749 (PR) grün, Vergleich „gleich“ für `libheif.js` (`2e611632…`) und `libheif.wasm` (`b2d06c10…`); dieselben Dateien lieferten zuvor zwei weitere Läufe auf getrennten Runnern (gleiches Abbild, gleiche Downloads). Kontrollbau: `libheif.wasm` byte-gleich mit dem früheren Fertigpaket (`e4aa8333…`). Ungültig, sobald Rezept, Workflow oder Dekoder geändert werden — dann gilt der Lauf, den `deploy.sh` verlangt |
| **Rollback-Probe** (Release-Stand aus sich heraus lauffähig) | Release-Tag in temporärem `git worktree` auschecken, `npm ci` Root + functions, beide Test-Suiten | ✅ Tag `v2.3.1` (Commit `8d39a10`): Setup ok, 435/435 + 165/165 Tests grün, Exit 0 — 2026-07-14, Node 24, macOS; Worktree danach entfernt |
| Betriebs-Rollback ohne Deploy (Feature-Flags, Wartungsmodus) | Firestore `featureFlags/current`, `config/betriebsprofil`, `config/maintenance`; Verfahren in [RUNBOOK.md](RUNBOOK.md) | ✅ produktiv erprobt (Architektur-Umstellungen v2.0/v2.2 über Flags; Wartungsmodus bei jedem Deploy) |
| Branch Protection auf `main` | `gh api repos/malziland/malzime/branches/main/protection` — ungültig, sobald ein Check umbenannt wird oder dazukommt | ✅ sechs Pflicht-Checks inkl. `pruefungen`, `strict: true`, `enforce_admins: true` — 2026-08-12 (OPS-2026-08-12-04) |
| Formulierungs-Sperrliste in Außentexten | CI-Job `pruefungen` (blockierend); lokal `python3 scripts/pruefungen/checks/aussentext.py .` — Regeln in `.pruefungen/aussentext.txt`. Ungültig, sobald eine Regel dazukommt oder ein neuer Außentext entsteht | ✅ 0 Verstöße — 2026-08-13. Geprüfte Dateien und Regelzahl gibt der Lauf selbst aus; sie stehen bewusst nicht hier, weil sie sich mit jedem Text ändern. Gegenprobe: absichtliche Verstöße im Beispielmaterial lösen Treffer aus |
| Die Prüfungen selbst können rot werden | CI-Job `pruefungen`, Schritt 1: `sh scripts/pruefungen/selbstpruefung.sh` — je Prüfung eine Probe gegen kaputtes und eine gegen sauberes Material, dazu Proben gegen stille Abschwächung und gegen Fehlalarm | ✅ alle Proben bestanden, Exit 0 — 2026-08-13. **Die Anzahl steht nur im Skript** und wird von ihm gezählt; sie hier zu wiederholen hieß, sie irgendwann falsch zu wiederholen (DOC-2026-08-12-07). Rückbauprobe je Korrektur durchgeführt: jede Korrektur lässt genau ihre Probe fallen |

## Profilpflichten

| Profil | Pflicht | Status |
|---|---|---|
| UI | E2E-Test des kritischsten Nutzerflusses | ✅ `e2e/smoke.test.js` (CI-Pflicht-Check) |
| UI | Automatisierter Accessibility-Check dieses Flows | ✅ `e2e/a11y.test.js` (axe-core im Playwright-E2E, CI-Pflicht-Check): serious/critical-Verstöße brechen die CI — **ohne Ausnahmen seit v2.3.2** (Warmgrau-Textstufe `#6e675e`, `role="img"` an Konfidenz-Punkten, Attribution-Unterstreichung; Messung mit reducedMotion gegen Animations-Artefakte). Seit v2.3.3 meldet axe auf beiden Ansichten **null Funde über alle Schweregrade** (Landmarken + Überschriften-Reihenfolge behoben). 2026-07-14 |
| UI | Tastatur-Smoketest des kritischsten Flusses | ✅ `e2e/keyboard.test.js` (CI-Pflicht-Check, seit v2.3.3): kompletter Weg Demo-Foto → Disclaimer → Profil nur mit Tab + Enter, inkl. Prüfung sichtbarer Fokus-Markierung. Erstmals grün 2026-07-14 — damit dauerhaft automatisiert statt einmalig manuell |
| SERVICE_API | Request-/Upload-/Response-Grenzen, Rate Limits | ✅ Upload-/Größen-Limits + Magic-Byte-Check (`upload.js`), IP-Rate-Limit (`middleware.js`), Stundenlimit (Einstellungssatz, `counter.js`) + Output-Bounds (`json-repair.js`) — durch Unit-Tests abgedeckt |
| SERVICE_API | Autorisierung fail-closed | ✅ Admin nur mit HMAC-Token + Nonce (`auth.js`, Tests); Nonce-Verbrauch seit v3.0.4 auch bei Firestore-Fehlern fail-closed (vorher fail-open); `processJob` nur via OIDC (Cloud Tasks) |
| DATA_ML_GENAI | LLM-Ausgaben schema-validiert, kein ungeprüftes Freitext-Parsing für Logik | ✅ JSON-Schema in Prompts + `json-repair.js` + Output-Clamps; LLM-Ausgaben steuern keine Tools/Folgeprozesse |
| DATA_ML_GENAI | Untrusted-Input-Annahme (Prompt Injection) | ✅ XML-Isolation + `escapeXml()` (SEC-003), Bounds (SEC-004) |
| DATA_ML_GENAI | Kosten-Grenzen | ✅ Stundenlimit (Einstellungssatz in Firestore) + GCP-Budget-Alarm (extern, siehe unten) |

## Externe Kontrollen (nicht aus dem Repo verifizierbar)

Diese Kontrollen existieren außerhalb des Repositories; ihr tatsächlicher Zustand
ist bei jedem Audit **extern** zu verifizieren (z. B. `gh api`), Stand hier nur
nachrichtlich (2026-07):

- Branch Protection auf `main` mit sechs Pflicht-Checks (`test-backend`, `test-frontend`, `test-e2e`, `secret-scan`, `playwright-version`, `pruefungen`), `strict: true`, `enforce_admins: true`. Kanonisch: `gh api repos/malziland/malzime/branches/main/protection`.
- Dependabot Security-Alerts **und Security-Updates** aktiviert (Letztere seit 2026-07-29 — vorher meldete Dependabot Lücken nur, ohne einen Reparatur-PR zu öffnen). Version-Updates monatlich und je Bereich gebündelt; Auto-Merge nur patch/minor.
- CodeQL („Code scanning“, Standard-Einrichtung) seit 2026-12-22: GitHub prüft den Quelltext bei jedem Pull Request und wöchentlich. Ein Fund hält weder das Zusammenführen noch die Auslieferung an; gelesen wird er im Reiter „Security“. Dass die Prüfung eingeschaltet ist, misst `scripts/verify-infrastructure.sh` bei jeder Auslieferung. Kanonisch: `gh api repos/malziland/malziME/code-scanning/default-setup`.
- GCP-Budget-Alarm und ntfy-Fehleralarm (log-basiert, siehe [ERROR-ALERTING.md](ERROR-ALERTING.md)).

## Pflege

Ein Eintrag wird aktualisiert, wenn sein Nachweis durch eine Änderung ungültig wird
oder ein neuer Pflicht-Nachweis entsteht (z. B. neue Profilpflicht, behobenes
Audit-Finding). Die Rollback-Probe wird bei größeren Toolchain-Wechseln (Node-Major,
Test-Runner) wiederholt, nicht bei jedem Release.

**Die drei Suiten-Zeilen oben stempelt `scripts/pruefstand.sh` automatisch**,
auf einem von zwei Wegen, und der Stempel nennt, welcher es war. Ohne Argument
lässt das Skript alle drei Suiten auf dem Rechner laufen. Mit `--aus-github
<commit>` (seit 17.10.2026; so stempelt die Auslieferung nach dem Live-Gang)
liest es die Zahlen aus den Protokollen der GitHub-Jobs genau dieses Commits
(`scripts/pruefstand-github.py`) und nennt den GitHub-Lauf. In beiden Fällen
läuft die Rückbauprobe auf dem Rechner, und gestempelt wird nur, was grün und
lesbar ist: Bei einer roten Suite, einem fehlenden, laufenden oder roten Job,
einem fehlenden Teil der Browser-Tests oder einer nicht lesbaren Zahl wird
nichts gestempelt. Von Hand gepflegte Zahlen sind in diesen drei Zeilen nicht
mehr vorgesehen. Der CI-Test
`doku-drift.test.js` wacht darüber, dass das README zahlenfrei bleibt, interne
Doku-Links existieren und die Suiten-Zeilen datiert sind.
