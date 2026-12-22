# Sicherheitsmodell — malziME

Dieses Dokument beschreibt, **was** malziME schützt, **wovor**, **wodurch** —
und welche Restrisiken das Projekt **bewusst und begründet** trägt. Es ist die
Referenz für Audits und externe Reviews: Wer eine der Abwägungen unten als
„Schwäche" meldet, findet hier die Begründung, gegen die er argumentieren muss.

Rollen der Nachbar-Dokumente: [ARCHITECTURE.md](ARCHITECTURE.md) beschreibt den
Datenfluss, [RUNBOOK.md](RUNBOOK.md) den Betrieb, [VERIFICATION.md](VERIFICATION.md)
die Nachweise. Meldewege für Sicherheitslücken: [../SECURITY.md](../SECURITY.md).

## Schutzgüter (nach Priorität)

1. **Privatsphäre der Teilnehmenden.** Fotos und alles, was sich daraus ableiten
   lässt — das Projekt existiert, um vor genau dieser Ableitung zu warnen, und
   darf sie deshalb selbst nie begehen. Höchste Priorität, auch vor Verfügbarkeit.
2. **Das Kostenbudget.** Eigenfinanziertes Projekt; unkontrollierte KI-Kosten
   wären existenzbedrohend für den Betrieb.
3. **Verfügbarkeit im Workshop.** Stoßlast Mo–Fr vormittags; eine Schulklasse,
   die vor leerem Bildschirm sitzt, ist der teuerste Ausfall.
4. **Glaubwürdigkeit der Aussagen.** Jede öffentliche Zusage (Datenschutzerklärung,
   README) muss der Realität standhalten — ein widerlegtes Versprechen wäre für
   ein Medienkompetenz-Projekt schlimmer als ein technischer Fehler.

## Bedrohungsbild

| Bedrohung | Realistisch? | Hauptgegenmittel |
|---|---|---|
| Neugierige Dritte / Datenabfluss | Kernrisiko | Löschketten, EU-Only, ZDR, keine PII in Logs |
| Kostenangriff (massenhafte Analysen) | möglich | Stundenlimit (global, Firestore), Queue-Tiefen-Bremse, Job-Höchstalter — alle drei im Einstellungssatz, siehe [BETRIEBSPROFILE.md](BETRIEBSPROFILE.md) |
| Störangriff auf einen Workshop | möglich, bisher nie beobachtet | dieselben Limits + Boost/Reset-Hebel; Restrisiko akzeptiert (s. u.) |
| Bots / Scanner-Rauschen | täglich | Honeypot, Timing-Check, IP-Rate-Limit, Magic-Byte-Validierung |
| Prompt Injection über Bildinhalte | strukturell | Regel im Analyse-Prompt (Text im Bild ist Inhalt, nie Anweisung); im zweiten Aufruf Daten-Blöcke + escapeXml; Output-Clamps; LLM-Ausgaben steuern keine Tools |
| Admin-Missbrauch / Replay | gering | HMAC-Token (30 min) + Einmal-Nonce (5 min, fail-closed seit v3.0.4), Bearer-Secret |
| Fehlkonfiguration der Cloud | schleichend | `scripts/verify-infrastructure.sh` vor jedem Deploy (nur lesend, CI-erzwungen) |

## Schutzschichten (Kurzreferenz)

- **Client:** EXIF/GPS bleiben im Browser (Canvas-Recompress entfernt Metadaten);
  Nominatim/OSM ruft der Browser direkt — der Server sieht nie GPS. Bei den Demo-Fotos
  ruft der Browser nichts bei OpenStreetMap ab (feste Adresse, fester Kartenausschnitt). Foto und
  Analysedaten gehen direkt an die Cloud-Run-Adressen in `europe-west1`, nicht
  über das Auslieferungsnetz von Firebase Hosting (seit 09.09.2026, s. u.).
- **Einlass:** Maintenance-Check → IP-Rate-Limit → Honeypot/Timing → MIME +
  Magic-Bytes → Queue-Tiefen-Bremse (Vorprüfung) → globales Stundenlimit →
  erst der Auftrag, dann das Foto → Queue-Tiefen-Bremse (genaue Prüfung der
  eigenen Position). Kein Foto liegt im Zwischenspeicher, das kein Auftrag
  kennt.
- **Verarbeitung:** Worker `processJob` nur per OIDC (nicht öffentlich, per
  Infra-Skript geprüft); Mistral ausschließlich über `api.eu.mistral.ai`
  (per Unit-Test festgenagelt) mit org-weitem Zero Data Retention.
- **Löschketten:** Bild aktiv nach Verarbeitung gelöscht (Lifecycle 1 Tag +
  Soft-Delete 0 als Netz); zugestellte Ergebnisse nach 15 min, Job-Dokumente
  spätestens nach 2 h; Reaper räumt verlassene/hängende/überfällige Jobs.
- **Betrieb:** Test- und Infra-Riegel vor jedem Deploy, Live-Smoke danach,
  Log-Alarm mit zugestelltem E-Mail-Kanal, GCP-Budget-Alarm, 2-min-Rollback.

## Bewusste Restrisiken — mit Begründung

Diese Punkte sind **Entscheidungen, keine Versäumnisse**. Wer sie ändern will,
muss die Begründung entkräften, nicht nur das Risiko benennen.

1. **Die Kostenbremse hängt an der Datenbank.** Das Stundenlimit wird in
   Firestore gezählt. Fällt der Zähler aus — bei Andrang, weil er in ein
   einziges Dokument schreibt —, übernimmt ein Netz, das nur liest, dieselben
   Regeln anwendet und am Limit blockiert. Erst wenn Zähler **und** Netz
   ausfallen, wird eingelassen; dann geht eine Meldung auf beiden Kanälen
   hinaus (`notbremse-fehlgeschlagen`). *Warum dieser Rest bleibt:* Ohne
   lesbare Datenbank ist keine Grenze bekannt. Dann alle abzuweisen, hieße, bei
   jeder Datenbankstörung den Workshop zu stoppen — während die
   Warteschlangen-Rate die Kosten weiter deckelt. Bis 30.08.2026 ließ schon der
   Ausfall des Zählers allein durch; warum das falsch war und was daraus
   wurde, steht im Abschnitt „Die Kostenbremse und ihr Netz".
2. **Die Begrenzung je IP-Adresse ist ein Lärmfilter, kein Schutz.** Sie lebt
   im Arbeitsspeicher jeder Function-Instanz (Grenze und Fenster: `adressLimit`
   und `adressfensterMs` im Einstellungssatz) — bei `enqueue` bis zu 10
   Instanzen, bei den zwei Meldungs-Annahmen bis zu 3 (`maxInstances` in
   `functions/src/index.js`), effektiv also ein Mehrfaches des eingestellten
   Werts. Die Statusabfrage hat bewusst keine solche Begrenzung. Dazu kommt:
   Die Adresse, nach der gezählt wird, ist nicht fälschungssicher. Der
   Laufzeit-Rahmen nimmt sie aus der Kopfzeile `X-Forwarded-For`, deren ersten
   Eintrag der Aufrufer selbst setzen kann (`SEC-2026-10-03-20`; am Rahmen
   gemessen, an der Produktion nicht). Wer es darauf anlegt, umgeht die
   Begrenzung also oder lenkt sie auf eine fremde Adresse. *Warum hingenommen:*
   Sie soll gewöhnliche Häufung bremsen, nicht einen Angreifer; die echten
   Bremsen (Stundenlimit, Queue-Tiefe) sind global und hängen nicht an der
   Adresse. Die Alternative — IP-Ableitungen in Firestore speichern — würde die
   Kern-Zusage „keine persistente IP" schwächen und träfe im Schul-WLAN ganze
   Klassen hinter einer IP. Der mögliche Schaden ist Verfügbarkeit (ein Netz
   kann für die Dauer des Fensters vom Hochladen ausgesperrt sein; die Zahl der
   Analysen begrenzt das Stundenlimit), nie Geld. *Neu bewerten,* sobald eine
   solche Aussperrung beobachtet wird — dann den Eintrag nehmen, den Google
   selbst anhängt, nach einer Messung an der Produktion.
3. **Kein Staging-System.** Deploys gehen direkt in die Produktion.
   *Warum:* Ein zweites Firebase-Projekt verdoppelt Pflege, Secrets und
   Fehlerquellen — beim Ein-Personen-Projekt kostet das mehr Sicherheit, als es
   bringt. Ersatz: Test-Riegel (drei Suiten), Infra-Riegel, Emulator-Lasttests,
   automatischer Live-Smoke nach jedem Deploy, Feature-Flags ohne Deploy,
   2-Minuten-Rollback.
4. **Bus-Faktor 1.** Betrieb und Wissen hängen an einer Person.
   *Warum akzeptiert:* strukturell nicht lösbar ohne Team. Abgefedert durch:
   öffentliches Repo mit vollständigem RUNBOOK, Selbstbegrenzung des Systems
   (Limits, Budgets, Alarme) und einen privaten Notfall-Umschlag, mit dem eine
   Vertrauensperson das System geordnet stoppen kann.
5. **Öffentliche `/api/*`-Functions.** enqueue, jobStatus, stats, errors,
   telemetry, admin sind öffentlich aufrufbar (allUsers). *Warum:* Der Browser
   ruft sie ohne Anmeldung auf — seit 09.09.2026 direkt unter ihren
   Cloud-Run-Adressen, die Hosting-Umleitungen für `/api/*` bleiben als Rückweg
   (Abschnitt „Schnittstellen direkt am EU-Server"). Die Absicherung liegt in
   den Handlern (Limits, Validierung, HMAC beim Admin). Das Infra-Skript prüft
   im Gegenzug, dass die Nicht-öffentlichen (`processjob`, `reapjobs`) es auch
   bleiben.
   *Der Statusabruf hat einen zweiten, schreibenden Weg* (`DELETE
   /api/job-status`, 07.10.2026, `PRIV-2026-10-03-57`): Der Browser meldet
   damit einen Auftrag ab, den er nicht mehr abholt, weil jemand ein anderes
   Foto gewählt hat. *Warum vertretbar:* Der Weg wirkt nur mit dem Abhol-Ticket
   genau dieses Auftrags (die Auftragsnummer allein genügt nicht) und nur auf
   einen noch wartenden Auftrag; was in Arbeit oder fertig ist, bleibt
   unberührt. Er kann nichts, was der Aufräumdienst nach der Karenz nicht
   ohnehin täte — Auftrag verwerfen, Foto löschen, Platz im Stundenfenster
   zurückgeben —, nur früher. Löschen und Rückgabe beginnen gleichzeitig und
   hängen nicht voneinander ab; auf jedes wartet der Weg höchstens fünf
   Sekunden (hängt der Zähler unter Andrang, bleibt so kein verworfenes Foto
   liegen; hängt der Speicher, kommt der Platz trotzdem zurück). Seine
   Warnzeilen tragen weder Auftragsnummer noch Fehlertext
   (`handle-job-status-abmelden.test.js`, `freigabe-ueber-die-hilfe.test.js`).
6. **Durchsatz-Deckel liegt extern.** Mistral-Grenze: 75 Aufrufe je Minute (gemessen 01.12.2026) ≈ 37
   Analysen/min — die reale Bremse bei Stoßlast. *Status:* bekannt, mit
   Warteschlangen-Ehrlichkeit (Position + ETA) abgefedert; Tier-Hebung ist eine
   bewusste Kostenentscheidung, kein technisches Versäumnis.

7. **Der E2E-Container hängt an einem beweglichen Etikett.**
   (`OSS-2026-08-12-24`) Die Tests laufen im offiziellen Playwright-Image
   `mcr.microsoft.com/playwright:v<Version>-jammy`. Die Version kommt aus dem
   Lockfile, das Etikett selbst wird von Microsoft neu bebildert — derselbe Name
   kann morgen einen anderen Inhalt haben. *Warum kein Digest-Pin:* Das Etikett
   wird aus dem Lockfile **abgeleitet**; ein fest verdrahteter Digest würde bei
   jedem Playwright-Update einen Pflicht-Check brechen, bis jemand von Hand
   nachzieht — ein Riegel, der regelmäßig aus dem falschen Grund rot ist, wird
   ignoriert. *Warum vertretbar:* Der Job hat **kein Geheimnis, kein Token und
   keine Schreibrechte** (`permissions: contents: read`, gemessen 2026-08-13) und
   liefert nichts aus. Das schlimmste Ergebnis eines untergeschobenen Images ist
   ein falsches Testergebnis — kein Zugriff auf Produktion, Daten oder Konten.
   *Neu bewerten,* sobald der E2E-Job ein Geheimnis braucht oder etwas
   veröffentlicht.
8. **Betriebs-Logs liegen seit 09.09.2026 in `europe-west1`** (Rest von
   `PRIV-2026-08-12-12`, erledigt). Googles Standard-Ablage `_Default` ist fest
   auf `global`. Am 12.08. wurde der personenbezogene Teil entfernt
   (Cloud-Run-Request-Logs, einziger IP-Träger, Ausschluss
   `exclude_run_requests_ip`, vom Deploy-Riegel bewacht); der Rest blieb als
   Restrisiko stehen, mit der Begründung, dass `gcloud logging read` nach einem
   Umhängen der Weiche ohne Zusatzangaben nichts mehr fände. Diese Abwägung
   wurde am 09.09.2026 verworfen: Die Zusage „alles auf EU-Servern" gilt ohne
   Ausnahme für alles, was wir steuern können. Seither zeigt die Weiche
   `_Default` auf den eigenen Speicher `betrieb-eu` (europe-west1; Aufbewahrung:
   RUNBOOK, „Logs und Aufbewahrung“, Abwägung unten im Abschnitt „Technisches
   Protokoll: 30 Tage statt 1 Tag“); alle Rezepte im RUNBOOK nennen den Speicher
   ausdrücklich, und der Deploy-Riegel prüft Ziel, Aufbewahrung und Ausschluss. *Was bleibt und nicht änderbar
   ist:* Googles Pflichtprotokoll `_Required` (global, 400 Tage) mit unseren
   eigenen Verwaltungszugriffen, und die Alarm-Kanäle mit unserer Adresse.
   Keine Nutzerdaten. *Regel daraus:* Jede Abwägung, die eine Zusage nach
   außen berührt, wird als Entscheidung vorgelegt und dort getroffen, nie nur
   hier notiert.
9. **Der Upload-Rumpf landet vor jeder App-Prüfung im Speicher.**
   (`SEC-2026-08-13-B`) Die Cloud-Functions-Laufzeit liest den Request-Body
   vollständig als `req.rawBody` ein, bevor `handle-enqueue.js` läuft — eine
   Kopfzeilen-Größenprüfung im Handler kann diese erste Allokation nicht
   verhindern (der frühere Kommentar behauptete das fälschlich, jetzt richtig
   gestellt). *Was schützt:* (1) Cloud Run deckelt den Request-Body bei ~32 MiB,
   ein größerer erreicht die Function gar nicht; (2) die Base64-Längenprüfung vor
   `Buffer.from` verhindert die zweite, dekodierte Allokation. *Verworfene
   Maßnahme:* `MAX_UPLOAD_BYTES` senken — bricht die öffentliche Zusage „max
   25 MB". *Verworfen:* `enqueue`-Concurrency auf einstellig drosseln — würde die
   Workshop-Stoßlast (1000–2000 Analysen/Vormittag) am Einlass ausbremsen, für
   die der Endpunkt bewusst dünn und schnell ist. *Neu bewerten,* falls je ein
   realer Speicher-Erschöpfungs-Vorfall auftritt (bisher keiner beobachtet).
   *Nachtrag 07.10.2026 (`SEC-2026-10-03-21`): Schutz (1) trägt nicht für
   GEPACKTE Rümpfe.* Der Deckel von Cloud Run zählt die übertragenen Bytes; der
   Laufzeit-Rahmen (`@google-cloud/functions-framework`, gelesen an der Fassung
   5.0.5) entpackt einen Rumpf mit `Content-Encoding` vollständig, bevor eine
   Zeile unseres Programms läuft, mit einer festen Grenze von 1024 MB, die sich
   nicht einstellen lässt. Lokal gemessen: 2 KB gzip stehen im Handler als 2 MB
   im Speicher; der Tief-Audit vom 03.10.2026 maß 500 Byte → 300 MB. Im
   Programm lässt sich das Entpacken nicht verhindern. Was es tut: Jede
   öffentliche Schnittstelle weist eine Anfrage mit `Content-Encoding` sofort
   mit 415 ab (der eigene Browser schickt keine), arbeitet nicht mit dem Rumpf
   weiter und schreibt eine Warnung `gepackte-anfrage-abgewiesen` mit der
   entpackten Größe (`index.js`, `gepackte-anfragen.test.js`). Der Speicherstoß
   selbst bleibt möglich; ob Cloud Run die Kopfzeile in der Produktion
   unverändert durchreicht und ob eine Instanz daran stirbt, ist NICHT gemessen
   (eine Probe gegen die laufende Anwendung braucht Christophs Wort). Der
   mögliche Schaden ist Verfügbarkeit des Uploads, kein Geld und keine Daten.
   Wirksam abweisen ließe sich nur VOR dem Rahmen, also außerhalb des
   Programms (vorgeschalteter Lastverteiler mit Regel) — bisher nicht gebaut.

10. **Neun Bau-Protokolle liegen in einem Google-eigenen Speicher ohne
    Regionswahl.** Cloud Build legt Bau-Protokolle standardmäßig in einem
    Google-eigenen Speicher ohne Regionswahl ab. Das betraf bis 09.09.2026 neun
    Protokolle des Push-Servers, ohne Nutzerdaten und ohne Geheimnisse. Seit
    09.09.2026 nutzen alle Bauaufträge unseren Speicher in europe-west1.
    *Beleg:* Löschversuch am 09.09.2026 wurde mit „keine Berechtigung
    storage.objects.delete" abgewiesen; Google beschreibt den Speicher in der
    Cloud-Build-Dokumentation als „Google Cloud-owned bucket", eine
    Löschanleitung gibt es nur für eigene Speicher. Inhalt geprüft: 387 Zeilen
    Bau-Schritte und Versionsnummern, keine Adresse, kein Schlüssel.
    *Betrachtete Alternative:* Löschanfrage an Google. Nicht gestellt, weil
    keine Nutzerdaten betroffen sind und der Aufwand in keinem Verhältnis zum
    Inhalt steht. *Neu bewerten,* sobald Google eine Löschung in Google-eigenen
    Speichern anbietet oder ein Bauauftrag ohne EU-Speicherangabe abgesetzt wird
    (der Infrastruktur-Wächter prüft das nicht; das Skript im malzime-Repo setzt
    die Angabe, das ntfy-Repo braucht sie von Hand).

## Verworfene Maßnahmen

| Maßnahme | Warum verworfen |
|---|---|
| IP-Speicherung (auch gehasht/HMAC) | schwächt die Kern-Zusage „keine persistente IP"; trifft Schul-NAT-Klassen; DSGVO-Pflichten ohne echten Gewinn (Kosten sind global gedeckelt) |
| WAF / Cloud Armor | kein beobachteter Missbrauch; zusätzliche Komplexität und Kosten; erst bei realem Druck neu bewerten |
| Bei jedem Fehler des Stundenzählers pauschal abweisen | würde im häufigsten Fehlerfall (Gedränge am Zähler-Dokument bei Andrang) echte Klassen aussperren; stattdessen entscheidet das Netz mit dem echten Stand (Restrisiko 1, Abschnitt „Die Kostenbremse und ihr Netz") |

## Pflege

Dieses Dokument wird bei jedem LANGAUDIT und vor jeder Presse-Welle
gegengelesen. Neue bewusste Abwägungen gehören **hier** hinein — im selben
Commit wie die Entscheidung.

## Umfang des Server-Pakets (seit 2026-10-03)

**Entscheidung.** Zu Google geht beim Ausliefern nur das Programm: die Dateien unter
`functions/src/` (ohne Tests und ohne die Testwerte `test-satz.js`), `package.json` und
`package-lock.json`. Testdateien, Hilfsskripte, Abdeckungsberichte und jede Punkt-Datei
(also auch `.env*`) bleiben auf dem Auslieferungsrechner (`functions.ignore` in
`firebase.json`). Im Paket liegt auch die Attrappe der KI-Anbindung (`mistral-mock.js`):
Das Programm nennt sie in `job-helfer.js` und lädt sie nur, wenn der Schalter für lokale
Läufe gesetzt ist — der wirkt in der Produktion nie (Punkt 3 unten).

**Begründung.** Ohne diese Liste lädt die Firebase-CLI den ganzen Ordner hoch, und
`functions/.env` oder `functions/.env.<projekt>` setzt sie als Einstellung an jede Function —
dort bleibt der Inhalt stehen, auch wenn die Datei gelöscht und neu ausgeliefert wird. Der
Sauberkeits-Riegel (`git status`) sieht von git ignorierte Dateien nicht.

**Was es hält.** (1) `scripts/deploy.sh` bricht ab, wenn `functions/.env` oder
`functions/.env.*` existiert (erlaubt: `.env.local` und ihre Vorlage); (2) der Wächter
`scripts/pruefe-auslieferbare-reste.mjs` bildet die Paketliste nach den Regeln der CLI und
hält an, sobald eine Datei darin nicht im Repository steht; (3) im Programm wirken die
Schalter für lokale Läufe in der Produktion nicht, und eine Fassung mit einem solchen
Schalter startet dort nicht (`functions/src/lokale-schalter.js`). Das Programm erkennt die
Produktion an der Variablen `K_SERVICE` ohne das Merkmal des Emulators
(`FUNCTIONS_EMULATOR`); stünde dieses Merkmal an einem Dienst, wirkten die Schalter dort
wieder. Deshalb (4) verlangt `scripts/verify-infrastructure.sh` vor jeder Auslieferung, dass
an keinem Dienst einer der vier Namen gesetzt ist.

**Grenze.** Der Notweg „Hebel 4" im Betriebshandbuch (`firebase deploy` aus einem frischen
Arbeitsverzeichnis) läuft an `deploy.sh` vorbei; dort gilt nur die Liste in `firebase.json`.

**Fingerabdruck.** Seit 05.10.2026 weist der Fingerabdruck (`build-info.json`, Feld
`serverPaket`) JEDE Datei des Server-Pakets mit ihrer Prüfsumme aus — auch `package.json`
und `package-lock.json` (sie legen fest, welche Fremdpakete Google beim Bau einsetzt) und
die Sprachliste `locales/manifest.json`. Die Liste dafür holt der Erzeuger
(`scripts/build-info.mjs`) vom Wächter des Server-Pakets; es gibt keine zweite Aufzählung.
`functions/src/__tests__/server-paket.test.js` hält fest, dass Paketliste und Fingerabdruck
dieselben Dateien nennen. Die öffentliche Nachprüfung (`scripts/pruefe-live.sh`) bildet die
Liste selbst aus dem genannten Commit (`functions.ignore` der `firebase.json` dieses
Commits) und rechnet jede Datei gegen dessen Inhalt; eine Paketdatei, die der Fingerabdruck
weglässt, ist ein Befund. Der Riegel „Website allein" in `scripts/deploy.sh` vergleicht
dasselbe Feld mit dem, das die Seite ausweist.
*Ältere Form:* Stände, die vor diesem Datum ausgeliefert wurden, nennen vom Server nur die
`.js`-Dateien unter `functions/src/` (Feld `serverDateien`). Die Nachprüfung rechnet sie
mit der Liste von damals nach; welche Form ein Stand schuldet, liest sie aus dem Commit
(ob dessen Erzeuger das neue Feld schreibt), nicht aus dem Fingerabdruck — sonst genügte
es, das neue Feld wegzulassen. Der Riegel „Website allein" wertet eine Seite in der
älteren Form als „Server-Paket geändert" und verlangt die Auslieferung von Website und
Server zusammen.
*Grenze:* Belegt ist damit, welche Dateien an Google übergeben wurden und dass sie dem
genannten Commit entsprechen. Welche Fassungen der Fremdpakete Google beim Bau daraus
installiert und was dort ausgeführt wird, kann von außen niemand nachrechnen.

## Restrisiko: Der Alarmweg kann sich nicht selbst überwachen (seit 2026-08-12)

**Entscheidung.** Die Alarmregeln (Log-Richtlinien → E-Mail + ntfy-Push; Liste
`ALARM_REGELN`) werden beim Deploy je einzeln auf Existenz, Schärfe und zustellfähige Kanäle geprüft
(`verify-infrastructure.sh`), aber nicht laufend.

**Begründung.** Jede Regel ist eine Anwesenheits-Bedingung auf Logzeilen: Ihr eigener
Ausfall erzeugt keine Logzeile, auf die sie feuern könnte. Ein laufender Wächter
müsste außerhalb des Projekts sitzen und wäre selbst wieder unbewacht — die Kette hat kein
Ende, nur einen Punkt, an dem man sie abschneidet.

**Betrachtete Alternative.** Den ntfy-Dienst in den Alarmfilter aufnehmen. Verworfen: Der
Alarm alarmierte dann über sich selbst, und die Störung vom 2026-08-10 (CPU-Drosselung)
wurde von ntfy mit `severity DEFAULT` geschrieben — sie wäre selbst im Filter nie über die
Schwelle gekommen.

**Bedingung für Neubewertung.** Sobald das Projekt einen zweiten Betreuer hat (Bus-Faktor
> 1) oder ein externer Verfügbarkeitsdienst ohnehin läuft, gehört der Alarmweg dorthin.

## Restrisiko: Der Push aufs Handy kann ausbleiben (seit 2026-10-03)

**Entscheidung.** Der ntfy-Push bleibt, wie er ist. Der Weg, der ankommen muss, ist die
E-Mail, die jede Alarmregel zusätzlich verschickt.

**Begründung.** Der eigene ntfy-Server kann ein iPhone nicht selbst wecken; er bittet dafür
den Dienst des Herstellers (`ntfy.sh`) um einen Weckruf. `ntfy.sh` nimmt ohne Konto je Tag
250 solche Bitten je Absender-Adresse an. Cloud Run sendet von Adressen, die sich viele
Google-Kunden teilen — ist deren Tagesbudget verbraucht, wird der Weckruf abgewiesen. Die
Nachricht liegt dann in der App, das Handy meldet sich aber nicht von selbst. Gemessen am
03.10.2026 abends: 6 von 6 Weckrufen abgewiesen; derselbe Weckruf von einer anderen Adresse
wurde angenommen. Einzelheiten: `docs/ERROR-ALERTING.md`, „Wenn der Push nicht weckt".

**Was dagegen gesetzt ist.** Kein Alarm geht verloren: `verify-infrastructure.sh` verlangt
bei jedem Deploy je Alarmregel einen eingeschalteten E-Mail-Kanal. Ohne zweiten Weg für
den Weckruf bleiben die Nachrichten, die der Server selbst schickt (Liste:
`docs/ERROR-ALERTING.md`, „Wenn der Push nicht weckt"), und die Meldungen des Nachtlaufs.
Nimmt der ntfy-Server eine Nachricht des Servers gar nicht an, schreibt dieser seit
21.12.2026 eine Fehlerzeile, die per E-Mail ankommt. Die Nachricht
„Stundenlimit erreicht" wird seit 07.10.2026 abgewartet (höchstens zwei Sekunden, nur bei
der einen Anfrage, die das Limit erreicht), statt neben der Antwort her zu laufen — sie
bleibt also nicht mehr schon auf unserer Seite liegen; der Weckruf auf dem Handy kann
weiterhin abgewiesen werden.

**Betrachtete Alternativen.** Eine bezahlte Stufe bei `ntfy.sh` (dort wird dann nach Konto
gezählt) und eine eigene feste Absender-Adresse. Beide verworfen: laufende Kosten für einen
Weg, der nur das Wecken betrifft.

**Bedingung für Neubewertung.** Wenn Alarme zu Zeiten ausbleiben, zu denen jemand sofort
handeln müsste — etwa „Stundenlimit erreicht" während eines Workshops.

## Restrisiko: Kein Eintrag in der HSTS-Preload-Liste (seit 2026-08-21)

**Entscheidung.** Die Seite sendet den HSTS-Kopf inklusive `preload`-Angabe, ist aber
bewusst **nicht** in die fest in Browser eingebaute Preload-Liste eingetragen
(`OPS-2026-08-20-36`; README und SECURITY.md behaupteten das zuvor).

**Begründung.** Der Gewinn ist der allererste Aufruf einer von Hand getippten Adresse ohne
`https://` in einem Browser, der die Domain noch nie gesehen hat — danach greift der
gesendete Kopf ohnehin. Der Preis ist eine praktisch unumkehrbare Bindung: Ein Eintrag wird
mit der Browser-Software ausgeliefert und wirkt über alte Versionen jahrelang nach, für die
gesamte Domain samt aller künftigen Unterdomains. An `malzi.me` hängt auch die E-Mail des
Betriebs; eine Unterdomain, deren Zertifikat einmal klemmt, wäre ohne Ausweg blockiert
(keine Warnseite zum Durchklicken, sondern harte Verweigerung).

**Betrachtete Alternative.** Eintragen. Verworfen für ein Ein-Personen-Projekt mit einer
Domain: dauerhafte Bindung gegen einen Gewinn, den das Publikum dieses Werkzeugs
(Workshop-Teilnehmende mit geteiltem Link, QR-Code oder Lesezeichen) praktisch nie erlebt.

**Marktvergleich, gemessen 2026-08-21** über `hstspreload.org/api/v2/status`:
`github.com` = preloaded; `orf.at`, `saferinternet.at`, `bmbwf.gv.at`, `wien.gv.at` = nicht
gelistet. Bei großen Plattformen üblich, bei österreichischen Medien-, Bildungs- und
Verwaltungsseiten die Ausnahme.

**Bedingung für Neubewertung.** Sobald feststeht, dass keine Unterdomain ohne sichere
Verbindung mehr geplant ist — etwa nach dem Presse-Zug und der 4.0-Auslieferung. Der
Eintrag bleibt jederzeit möglich; der Kopf ist bereits preload-fähig.


## Die Kostenbremse und ihr Netz (30.08.2026)

Das Stundenlimit ist die einzige globale Bremse gegen unerwartete Kosten. Es
war bis zum 30.08.2026 so gebaut, dass es im Zweifel **durchließ**: Wenn die
Datenbank nicht antwortete, wurde eingelassen statt abgewiesen — damit ein
einzelner Datenbankfehler nicht alle Teilnehmer aussperrt.

**Diese Abwägung war falsch, und eine Messung hat es gezeigt.** Sie stimmt für
einen einzelnen Fehler. Sie stimmt nicht für den Fall, der im Lasttest auftrat:

```
170 gleichzeitige Anfragen  ->  225 Sperr-Konflikte
                            ->  206 Ausfälle der Bremse
```

Der Zähler trägt alle Zeitstempel in *ein* Firestore-Dokument ein, und ein
einzelnes Dokument verträgt etwa einen Schreibvorgang pro Sekunde. Die Bremse
fiel damit **systematisch bei Andrang** aus — also genau dann, wenn viele
Analysen laufen und Kosten entstehen. Eine Bremse, die im Stillstand hält und
bei Tempo versagt, ist keine.

### Was daraus wurde

**Ein Netz, das nicht ausfallen kann** (`netzUeberZeitstempel` in `counter.js`):
eine zweite Prüfung, die nichts schreibt und deshalb nicht an derselben
Ursache scheitern kann. Sie liest dasselbe Zähler-Dokument mit einem einfachen
Lesezugriff außerhalb der Transaktion — eine Schreibsperre hält Leser nicht
auf — und wendet dieselben Regeln an wie der Zähler: dasselbe Fenster,
dasselbe wirksame Limit einschließlich eines laufenden Boosts.

*Korrigiert am 01.09.2026 (BIZ-2026-09-01-01):* Die erste Fassung des Netzes
zählte die Auftrags-Dokumente der letzten Stunde. Sie übersah, dass der
Aufräumer zugestellte Aufträge 15 Minuten nach der Zustellung löscht — unter
Andrang sah das Netz nur rund ein Viertel der Stunde und erreichte das Limit
nie; außerdem rechnete es mit dem Grundlimit statt mit dem Boost. Ein
Ersatzweg, der eine andere Menge und eine andere Grenze misst als der
Hauptweg, ist keiner. Der Kostendeckel war in dieser Zeit die
Warteschlangen-Rate (`queueRatePerSekunde`), nicht das Stundenlimit.

**Ein Zeitlimit von zwei Sekunden** um die Transaktion. Ohne das hingen 75 %
der Anfragen 54 Sekunden, weil Firestore selbst sehr lange auf die
Dokumentsperre wartet, bevor es aufgibt.

**Drei getrennte Meldungen**, damit die Alarmierung aussagekräftig bleibt:

| Lage | Protokoll | Alarm |
|---|---|---|
| Zähler läuft | nichts | nein |
| Netz übernimmt, lässt ein | Hinweis | nein |
| Netz übernimmt, blockiert | ERROR | ja |
| Zähler **und** Netz gescheitert | ERROR | ja |
| Nachtrag des Workers gescheitert (seit 11.09.2026, unten) | Hinweis | nein |

Die dritte Zeile ist die Lehre aus einem eigenen Fehler: Nach dem Einbau des
Netzes meldete der Code weiterhin 169 Mal „Kostenbremse inaktiv", obwohl das
Netz jedes Mal korrekt entschieden hatte. Ein Alarm, der im Normalbetrieb
feuert, macht den Ernstfall unauffindbar.

### Was das im Betrieb bedeutet

Die Kostenbremse hält auch unter Last, weil Zähler und Netz denselben Stand
lesen. Was jeder Betreiber trotzdem wissen muss: Die **erste** Grenze gegen
Kosten ist die Warteschlangen-Rate (`queueRatePerSekunde`; Wert und Rechnung
in `functions/src/produktiv-satz.js`) — sie liegt unter dem Stundenlimit. Wer die Rate anhebt, hebt diesen Deckel mit an und macht das
Stundenlimit zur einzigen Bremse. Fällt die Bremse *doch* einmal komplett
aus — Zähler und Netz zugleich —, kommt eine Meldung auf beiden Kanälen
(`alert: notbremse-fehlgeschlagen`, Text „Weder Zaehler noch Notbremse
verfuegbar — KEINE Kostenbremse aktiv"). Im Netz-Fall geht die
Push-Nachricht mit dem Boost-Knopf je Instanz höchstens einmal je fünf
Minuten hinaus, und seit dem 21.12.2026 gar nicht mehr, sobald sie für dieses
Zeitfenster schon verschickt ist (Abschnitt „Nachricht ‚Stundenlimit erreicht‘ am
Zustand“).

Messwerte nach der Reparatur vom 30.08.2026 (Emulator, 170 gleichzeitige
Anfragen, Stand vor dem Netz-Umbau vom 01.09.; mit dem neuen Netz nicht
nachgemessen):

```
Ausfälle der Bremse      206  ->  0
Sperr-Konflikte          225  ->  0
Antwortdauer (75 %)   54.000 ms -> 6.800 ms
abgerissene Verbindungen  94  ->  0
```

### Jeder eingelassene Auftrag zählt genau einmal (seit 11.09.2026)

**Der Befund.** Im Netz-Fall schrieb niemand den Eintrag des eingelassenen
Auftrags. Er stand nur dann im Fenster, wenn die hängende Transaktion nach dem
Zeitlimit doch noch durchkam. Gemessen im echten Betrieb (11.09.2026, Lasttest mit
30 gleichzeitigen Analysen gegen malzi.me): 9 Netz-Fälle in derselben Sekunde
(`netz-hat-uebernommen`, Grund `zeitlimit-kein-retry`). 8 der 9 Transaktionen
schrieben später noch, eine nie. Die Statusseite zeigte 35 Analysen in der letzten
Stunde bei 36 fertigen.

**Die Abhilfe** (`counter.js`, Abschnitt „GENAU EINMAL IM FENSTER“). Jeder Einlass
hat eine eigene Marke (`zaehlerStempel` im Auftrag), und sein Eintrag im Fenster
ist diese Marke. Lässt das Netz ein, trägt der Worker die Marke zu Beginn der
Analyse per `arrayUnion` nach (`zaehlerNachtragen`). Das geschieht ohne
Transaktion, also ohne Lesesperre, und ohne Doppelung, denn `arrayUnion` trägt
einen vorhandenen Wert nicht ein zweites Mal ein. Die nachlaufende Transaktion
prüft ihrerseits, ob die Marke schon drinsteht. Nach einer Abweisung, nach einer
Freigabe durch denselben Dienst und später als 60 Sekunden nach dem Start trägt sie gar nichts mehr ein.
Eine Freigabe (abgebrochener Auftrag) nimmt genau den eigenen Eintrag heraus, nicht
mehr den jüngsten.

Warum der Worker den Nachtrag schreibt und nicht der Einlass: Der Einlass antwortet
nach Sekunden, danach drosselt die Plattform die Instanz, und was dann noch läuft,
kommt vielleicht nie an. Der Worker läuft ohnehin rund 40 Sekunden; der Nachtrag
läuft neben der Analyse her und wird vor der Antwort abgewartet. Die frühere Sorge,
ein Schreiben ohne Transaktion erhöhe die Kontention, trifft den Einlass nicht:
Der Nachtrag kommt nur im Netz-Fall, einmal je Auftrag, und erst beim Start der
Analyse.

**Gemessen im Simulator** (11.09.2026, 30 gleichzeitige Aufträge,
`functions/scripts/stundenzaehler-emulator-messung.js`): 29 der 30 Einlässe liefen
über das Netz; direkt nach dem Einlass stand ein einziger Eintrag im Fenster. Als
alle 30 Analysen fertig waren, standen genau 30 Einträge im Fenster, alle
verschieden, jeder Auftrag mit seiner eigenen Marke; 29 Nachträge, keiner
gescheitert. Der Simulator drosselt seine Instanzen nach der Antwort nicht. Den
einen Eintrag, der im echten Betrieb nie ankam, stellt deshalb der Test
`zaehler-genau-einmal.test.js` nach (Transaktion schreibt nie, schreibt spät, schreibt
im Augenblick des Zeitlimits).

**Was bleibt:**

- Während einer Andrangswelle sieht das Netz zu wenig. Es fehlen die Aufträge,
  deren Analyse noch nicht begonnen hat und deren Transaktion noch nicht schrieb,
  also höchstens so viele, wie gerade warten. Das Netz blockiert dann entsprechend
  später. Die erste Grenze gegen Kosten bleibt die Warteschlangen-Rate (oben).
- Scheitert der Nachtrag in beiden Versuchen, fehlt der eine Auftrag weiter. Das
  steht im Protokoll (`zaehler-nachtrag`, `warning: fehlgeschlagen`).
- Eine Marke ist die Millisekunde plus ein Zufallsbruchteil, rund 4000 Werte je
  Millisekunde. Treffen zwei Netz-Fälle auf denselben Wert, zählt einer nicht.
- Kommt der Schreibvorgang einer Transaktion genau in dem Augenblick an, in dem das
  Zeitlimit abläuft, und wird der Auftrag danach abgewiesen oder freigegeben,
  bleibt sein Eintrag stehen: ein Strich zu viel.
- Meldet der Browser den Auftrag binnen 60 Sekunden wieder ab, während seine
  Transaktion noch hängt, weiß sie davon nichts: Das Abmelden läuft in einem anderen
  Dienst. Der Platz bleibt dann bis zu einer Stunde belegt, ohne dass gerechnet wurde.
  Bewusst getragen (22.12.2026): Es braucht Andrang und ein Abmelden zugleich, kostet
  weder Geld noch Daten, und eine Absprache zwischen den Diensten hieße ein weiterer
  Schreibvorgang auf genau das Dokument, das im Andrang schon klemmt.

## Ein Ausrutscher der Datenbank ist kein Alarm (07.09.2026)

**Entscheidung.** Kann eine Function den Einstellungssatz (`config/betriebsprofil`)
gerade nicht lesen — Zeitlimit, Verbindung, kurze Störung —, protokolliert
`betriebsprofil.js` das als WARNING, nicht als ERROR. Der Aufräumer, der jede
Minute liest, alarmiert erst, wenn fünf Läufe hintereinander ohne Betriebswerte
bleiben (07.–10.09.2026: zwei). Ein fehlendes, unbenanntes oder abgelehntes
Dokument bleibt sofort ERROR.

**Begründung.** Am 07.09.2026 um 17:37 löste ein einzelner träger Zugriff zwei
Alarme aus (E-Mail und Push), obwohl der Lauf eine Minute später gesund war und
kein Mensch betroffen. Ein Alarm, der nichts bedeutet, kostet das Vertrauen in die
Alarme, die etwas bedeuten — und in einem Workshop entscheidet dieses Vertrauen,
ob jemand hinschaut. Ein Lesefehler heilt sich beim nächsten Aufruf von selbst
(der Cache hält Fehlschläge nicht fest); ein kaputtes Dokument nicht — deshalb
die Trennung nach Grund, nicht nach Ort.

**Nachschärfung 10.09.2026: fünf statt zwei Läufe.** Um 11:18 und 11:19 Wien
blieben zwei Läufe direkt hintereinander ohne Betriebswerte, der dritte war
gesund, niemand betroffen — wieder Alarm. Firestore beantwortete in diesen
Minuten laut Googles Messwerten jede Anfrage in höchstens 0,15 s; die zwei
Sekunden gingen zwischen Function und Datenbank verloren. Fünf Minuten
Verzögerung sind für diesen Alarm unschädlich, weil er nur die Reserve ist:
Jede Analyse ohne Betriebswerte meldet sich sofort selbst.

**Nachschärfung 07.10.2026: der letzte gültige Stand gilt weiter**
(BUG-2026-10-03-32). Bis dahin verwarf ein einzelner träger Zugriff den eben noch
gültigen Satz. Die Folge am Einlass war nicht bedacht: Alle, die im selben
Augenblick hochluden, bekamen „Einstellung stimmt nicht, in ein paar Minuten
nochmal“, obwohl der nächste Versuch sofort gelang, und die Statusabfrage eines
laufenden Auftrags antwortete mit einem Serverfehler. Jetzt gibt
`betriebsprofil.js` bei „nicht lesbar“ den zuletzt gültig gelesenen Satz weiter
aus — er stammt aus der Datenbank, nicht aus dem Code — und liest nach fünf
Sekunden neu. Die Warnung nennt das Alter des Stands (`letzterStand: true`,
`standAlterMs`). Ein fehlendes, unbenanntes oder abgelehntes Dokument verwirft
den Stand sofort und bleibt ERROR; eine frisch gestartete Instanz ohne gültigen
Stand hat weiter „keinen Satz“. Die zwei unten verworfenen Alternativen bleiben
verworfen: Das Zeitlimit ist weiter zwei Sekunden, je Aufruf gibt es weiter
einen Leseversuch. Der Aufräumer zählt einen Lauf mit dem alten Stand als Lauf
ohne Betriebswerte (Warnung `reap-query-ohne-betriebswerte:letzter-stand`), der
Alarm nach fünf Läufen in Folge bleibt also. Eine Analyse bricht in dieser Zeit
nicht mehr ab und meldet sich deshalb auch nicht selbst
(`betriebsprofil-letzter-stand.test.js`, `aufraeumer-loescht-ohne-satz.test.js`).

**Betrachtete Alternative.** Das Zeitlimit von zwei Sekunden anheben. Verworfen:
Das Limit sitzt im Analysepfad, und jede Sekunde mehr wäre eine Sekunde, die
JEDE Analyse im Störungsfall länger hängt. Ein eigener zweiter Leseversuch je
Abfrage: verworfen — jede der fünf Abfragen eines Aufräumer-Laufs liest ohnehin
neu (der Cache hält Fehlschläge nicht fest), ein träger Lauf kostet also schon
bis zu fünfmal zwei Sekunden; ein weiterer Versuch verlängerte nur das, und der
nächste Lauf kommt ohnehin 60 Sekunden später.

**Was weiterhin alarmiert.** Jede Analyse, die ohne Betriebswerte abbricht
(`kein-einstellungssatz` in `handle-process-job.js`) — sofort; fünf
Aufräumer-Läufe in Folge ohne frisch gelesene Betriebswerte
(`betriebswerte-wiederholt-nicht-lesbar`); jedes kaputte Dokument. Ein
Dauerausfall von Firestore fällt damit spätestens nach fünf Minuten auf — und
sofort, wenn jemand analysiert, denn jeder Auftrag liegt selbst in Firestore.

**Bedingung für Neubewertung.** Warnungen `reap-query-ohne-betriebswerte` in
mehr als drei verschiedenen Minuten eines Tages, also in mehr als drei Läufen
(Abfrage im RUNBOOK; ein einzelner Lauf ohne Betriebswerte erzeugt bis zu drei
Warnungen in derselben Minute und zählt einmal) — dann ist es kein Ausrutscher mehr,
sondern ein Muster, und die Ursache gehört gesucht, nicht die Schwelle
verschoben. Stand 01.10.2026, 13:00 Wien: drei Minuten an diesem Tag (10:52,
11:30, 12:57) — an der Grenze, nicht darüber, wie am 10.09.2026. Seit 01.10.2026 protokolliert
`betriebsprofil-lesen.js` zusätzlich, wie lange ein zu später Zugriff tatsächlich
brauchte, sobald die Antwort doch noch kommt (`status: "spaete-antwort"`, nur
`dauerMs`) — bisher stand dort nur „länger als 2000 ms“.

## Verbindungsabriss zu Mistral: einmal neu fragen (01.10.2026)

**Entscheidung.** Reißt die Verbindung zu Mistral während einer Analyse ab
(Node.js meldet „terminated“ oder „fetch failed“, Grund in `err.cause`), wird
zuerst ein schon im Strom angekommener Text gerettet wie beim Zeitlimit; reicht
er nicht, fragt `mistral.js` EINMAL neu, mit dem Restbudget. Der Abriss ist eine
Warnung (`abbruch-neuversuch`). Antworten von Mistral (HTTP-Fehler) und unser
eigenes Zeitlimit sind kein Abriss. Ob das Kind am Ende eine Fehlermeldung
sieht, meldet allein der Ausgang des Auftrags (Abschnitt „Ein Alarm je
gescheiterter Analyse“); die Zeilen des KI-Aufrufs sind Warnungen, auch wenn
der Neuversuch oder die Nachfrage nach fehlenden Karten scheitert.

**Der Bildschirm fängt beim Neuversuch von vorn an (seit Release 4.13.2).**
Der Neuversuch schreibt wie der erste Versuch Live-Text. Seine erste Welle
kommt sofort und leer, jede trägt `versuch: 2` (`jobs.setLiveText` legt
`liveTextVersuch` ins Auftragsdokument, die Statusabfrage gibt es mit dem
Abhol-Ticket weiter, auch mit dem fertigen Ergebnis). Die Live-Anzeige
(`live-anzeige.js`) verwirft daraufhin den Text der abgerissenen Antwort:
Live-Karte und schon gezeigte Kategorie-Karten weg, das Warte-Auge kommt
zurück und wird ins Bild geholt, der neue Text tippt von vorn; die Box mit den
Fotodaten bleibt stehen (sie stammt aus dem Browser). Sah die Anzeige den neuen
Versuch nie (kurz offline), wird der alte Text beim Ergebnis verworfen statt
zu Ende getippt. Der Worker schreibt die Wellen nacheinander (hinter dem
laufenden Schreibvorgang wartet nur der jüngste Stand, bei langsamer Datenbank
staut sich nichts); eine verspätete Welle des ersten Versuchs verwirft der
Browser. Weil der Neuversuch streamt,
wird auch sein schon gelesener Text gerettet, wenn er abreißt. Vorher lief der
Neuversuch ohne Live-Text; der halbe alte Text blieb rund 40 Sekunden stehen
und wurde am Ende durch das Ergebnis einer anderen Modellantwort ersetzt.

**Bringt auch der Neuversuch nichts, gelten die Karten des ersten (seit
22.12.2026).** Reichten sie nicht für ein fertiges Ergebnis, werden sie im
Speicher des laufenden Aufrufs aufgehoben (`aufgehoben` im Protokoll) und nur
verwendet, wenn der zweite Versuch scheitert, leer oder unlesbar ist oder weniger
Teile hat; dann ergänzt er, was ihnen fehlt (`dasVollstaendigere`). Sie gehen
denselben Weg wie jede Antwort, samt Kinderschutz-Filter. Vorher sah das Kind
eine Fehlermeldung, obwohl alle Karten schon da waren.

Gehäufte Neuversuche zählt die log-basierte Metrik `ki_verbindungsabriss`; mehr
als drei in 24 Stunden lösen den Alarm „KI-Verbindung bricht gehäuft ab“ aus —
auch wenn jeder Neuversuch gelang. Die Metrik zählt jede Zeile
`abbruch-neuversuch`, also auch den Neuversuch nach der Zeitgrenze, den es nur
bei Large 4 gibt. Am 18.11.2026 war jede der 23 Zeilen eine Zeitgrenze, kein
Abriss; seitdem heißt der Betreff der Nachricht „Mistral bricht ab oder
antwortet zu langsam“ (docs/ERROR-ALERTING.md), der Name der Regel blieb, weil
die Infrastrukturprüfung sie daran erkennt.

**Begründung.** Am 01.10.2026 scheiterten 2 von 30 Analysen eines Workshops an
einem Abriss; beide Kinder sahen sofort die Fehlermeldung. Ein Neuversuch kostet
höchstens einen KI-Aufruf mehr je Abriss. Wie oft die Fehlerart früher vorkam,
ist nur eingeschränkt belegbar: Der 30-Tage-Speicher enthält Fehlerzeilen der KI
nur aus der Zeit vor der Umstellung des Diagnose-Speichers (Abschnitt
„Diagnose-Speicher: nur, was der Datenschutztext nennt“) — darin kein Abriss,
gefunden wurden nur Überlastungen (429) und ein 503 am 07./08.09.2026; seither
stehen Fehlerzeilen nur im technischen Protokoll, das bis zur Auslieferung der
30-Tage-Aufbewahrung (Oktober 2026) nur einen Tag hielt.

**Datenschutz.** Ins technische Protokoll kommt der Grund nur als
`ursache: { code, text }`: der Fehlercode als feste Kennung (z. B.
`UND_ERR_SOCKET`) und ein Kurztext NUR, wenn er wörtlich einer festen Meldung aus
einer Positivliste entspricht (z. B. „other side closed“) — sonst `null`. Eine
Maskierung nach Mustern wurde verworfen, weil sie nicht jede Adress-Schreibweise
erwischte. Die Verbindungsdaten, die Node.js anhängt (Adressen und Ports beider
Seiten), werden nie geschrieben (`verbindungsfehler.js`, geprüft in
`mistral-verbindungsabbruch.test.js` an jeder Zeile, auch gegen halbe Adressen).
Das entspricht dem, was die Datenschutzerklärung für das technische Protokoll
nennt: ob ein Schritt geklappt hat — keine IP-Adresse. Dass das Foto beim
Neuversuch ein zweites Mal an Mistral geht, deckt die Erklärung (sie nennt den
Zweck, keine Anzahl).

**Betrachtete Alternative.** Mehrere Neuversuche oder Pausen wie bei der
Überlastung (429): verworfen — ein Abriss ist kein Zeichen von Überlast, und jeder
weitere Versuch verlängert die Wartezeit des Kindes.

**Bedingung für Neubewertung.** Der Alarm „KI-Verbindung bricht gehäuft ab“
(mehr als drei Abrisse in 24 Stunden) oder ein Neuversuch, der selbst scheitert —
dann liegt die Ursache außerhalb eines Einzelfalls, und `ursache.code` zeigt, wo.

## Ein Alarm je gescheiterter Analyse (01.10.2026)

**Entscheidung.** Sieht ein Kind nach einer Analyse eine Fehlermeldung, endet
sein Auftrag `done` mit blockiertem Ergebnis, `done` mit einem leeren Profil in
einem der beiden Modi (`completeJob`) oder `failed` (`failJob`: der Worker
wurde nicht fertig, oder schon das Einreihen scheiterte). Zu diesem Übergang
schreibt `jobs.js` die eine Fehlerzeile `alert: "analyse-gescheitert"` mit dem
Grund (Liste in `docs/ERROR-ALERTING.md`). Seit 07.10.2026 hängt sie am Zustand
des Auftrags, nicht am einzelnen Aufruf (OPS-2026-10-03-31): Der Auftrag trägt
ab dem Übergang `gemeldet: false` und nach der Zeile `gemeldet: true`. Endet
der Übergang mit einem Fehler, wird er einmal wiederholt — kam nur die
Bestätigung der Datenbank nicht an, erkennt die Wiederholung den eigenen Stand
und meldet. Was beim Löschen eines Auftrags noch `gemeldet: false` trägt,
meldet der Aufräumdienst nach (spätestens nach 2 Stunden; scheitert nur der
Vermerk, kommt die Nachricht dann ein zweites Mal — lieber zwei als keine). Scheitert das Hochladen, bevor es einen Auftrag
gibt (Speicher oder Datenbank weg, unerwarteter Serverfehler), ruft
`handle-enqueue.js` dieselbe Meldung; Eingabefehler (4xx) melden sich nicht.
Auf sie hört die Nachricht „Analyse gescheitert“. Ausnahme seit 13.11.2026: Lehnt
die KI ab (`blocked.profileBlocked`), ist das eine Warnung `analyse-abgelehnt`,
gemeldet erst ab drei in einer Stunde (eine leere oder unlesbare Antwort gilt seit
21.12.2026 als Fehler, Abschnitt „Leere oder unlesbare KI-Antwort“) — eine einzelne Absage ist keine Störung und
verlangt kein Handeln (`docs/ERROR-ALERTING.md`, „Absagen der KI“). Alle Zeilen, die den Grund im
Einzelnen beschreiben — KI-Aufruf, Neuversuch, Nachfrage, Foto laden,
Absturzverdacht, verworfenes Ergebnis, wiederholtes Speichern —, sind
Warnungen. Ebenso der Werbe-Aufruf bei einem kurzen Aussetzer von Mistral
(Überlast 429 seit 07.10.2026; 502, 503, 504, Zeitgrenze und Verbindungsabriss
seit 21.10.2026): Das Kind bekommt sein Ergebnis, eine Nachricht „Fehler im
Server“ wäre ein Alarm ohne gescheiterte Analyse (Abwägung im Abschnitt „Kurze
Aussetzer beim Werbe-Aufruf und Werbe-Wache“). Wie die Richtlinien filtern und
wie oft sie melden: `docs/ERROR-ALERTING.md`.

**Begründung.** Vorher entschied jede Stelle selbst, ob sie alarmiert. Das gab
Lücken und Doppelungen: Eine unlesbare KI-Antwort endete als
`blocked.profileBlocked` ohne jede Nachricht, ein Teilergebnis mit leerem
Beast-Profil ebenso; ein Tierfoto, dessen Nachfrage scheiterte, alarmierte,
obwohl das Kind sein Tierprofil bekam; ein Absturzverdacht meldete sich als
„Fehler im Server“ und später noch einmal. Am Ausgang des Auftrags ist
bekannt, was das Kind sieht. Abgesichert in
`functions/src/__tests__/ein-alarm-je-fehlermeldung.test.js` über den echten
Weg (Worker, Pipeline, KI-Aufruf, Auftragsverwaltung): je Fehlerfall genau
eine Fehlerzeile, bei Erfolg, gelungenem Neuversuch und Tierfoto keine, bei
einer Absage der KI keine, aber genau eine Warnung `analyse-abgelehnt`; mit
verlorener Bestätigung der Datenbank in `meldung-am-zustand.test.js`. Ob
„leeres Profil“ vorliegt, entscheidet dieselbe Regel wie in
`public/js/render.js` (Text oder mindestens eine Karte).

**Datenschutz.** Die Zeile trägt nur Schritt und Grund, und den Grund nur als
feste Kennung (Muster in `jobs.js`, sonst „unbekannt“); keine Vorgangskennung
(Abschnitt „Erfolgsweg eines Auftrags ohne Kennung im Log“). Das entspricht
dem, was die Datenschutzerklärung für das technische Protokoll nennt: welcher
Schritt, ob er geklappt hat.

**Grenzen, bewusst.**
- Google verschickt aus einer Richtlinie höchstens eine Nachricht je fünf
  Minuten; weitere gescheiterte Analysen in dieser Zeit stehen nur im
  Protokoll. Kürzer lässt sich das nicht einstellen. Christoph hat am
  01.10.2026 entschieden, dass das genügt (Alternative wäre ein eigener Push je
  Fehler gewesen).
- Fehlermeldungen, die nur der Browser kennt (Foto lässt sich am Gerät nicht
  lesen, Verbindung weg, Analyse dauert über 30 Minuten), lösen keine Nachricht
  je Einzelfall aus: Diese Meldungen schickt der Browser selbst, und jeder
  könnte sie fälschen — ein Alarm je Meldung wäre ein Weg, Christophs Handy
  von außen klingeln zu lassen. Sie zählt die Nachricht „viele Fehlermeldungen
  aus Browsern“.
- Wer ein Foto hochlädt, das die KI ablehnt, löst eine Nachricht aus. Der
  Fünf-Minuten-Takt begrenzt das.
- Ein eigener Fehler auf demselben Weg meldet sich zusätzlich als „Fehler im
  Server“, bewusst: Lässt sich das Foto danach nicht löschen
  (`queue-image-delete-failed`), ist die Zusage „sofort gelöscht“ verletzt;
  stürzt der Worker wirklich ab, schreibt die Plattform selbst eine
  Fehlerzeile. Beides ist ein Mangel für sich, nicht die Fehlermeldung des
  Kindes.
- Die Nachricht kommt auch, wenn das Kind die Meldung nicht mehr sieht (Tab
  geschlossen, stilles Aufräumen nach dem Neuladen) — die Analyse ist dann
  trotzdem gescheitert.

**Bedingung für Neubewertung.** Sieht ein Kind nach einer Analyse eine
Fehlermeldung ohne Nachricht, oder kommt eine Nachricht zu einer Analyse, die
geliefert wurde, stimmt die Annahme „der Ausgang des Auftrags kennt die
Meldung“ nicht mehr.

## Foto direkt laden statt über den Download-Weg der Speicher-Bibliothek (01.10.2026)

**Entscheidung.** `foto-laden.js` lädt das Foto mit EINER Anfrage an dieselbe
Adresse, die `@google-cloud/storage` benutzt (`…/storage/v1/b/<Fach>/o/<Objekt>?alt=media`),
mit der Anmeldung der Bibliothek, ihrer Prüfsumme (crc32c aus `x-goog-hash`, mit
ihrem Prüfsummen-Erzeuger) und ihren Wiederholungsregeln (`retryOptions`;
wiederholt bei 408/429/5xx, Verbindungsabriss, Zeitüberschreitung und falscher
Prüfsumme; Pause wie in `retry-request`). Je Versuch gilt ein Zeitlimit, ein Foto
ist klein. Den Bildtyp liefert die Antwort selbst; die zweite Anfrage nach den
Metadaten entfällt.

**Begründung, gemessen.** Seit 4.13.0 schrieb jede Analyse
„MaxListenersExceededWarning … PassThrough“ ins Protokoll: Der Download-Weg der
Bibliothek hängt über ihr Hilfspaket teeny-request (`index.js:194`) dieselben
Zuhörer mehrfach an einen Strom, ab etwa 64 KB; mit 7.22 nie. Die unabhängige
Prüfung fand an derselben Stelle den schwereren Fehler: Antwortet der Speicher
mit 429 oder 5xx, wirft dieser Weg einen ungefangenen Fehler
(`ERR_STREAM_UNABLE_TO_PIPE`) und reißt den ganzen Prozess mit — gemessen am
lokalen Schein-Speicher mit 8.2.0 UND 7.22.0, also auch in den ausgelieferten
Fassungen bis 4.13.0. Eine reparierte Fassung gab es nicht. Datenweg unverändert:
unser Server liest unser Fach.

**Scheitert das Laden endgültig** (nach allen Wiederholungen, oder 401/403/404),
schreibt `queue-storage.js` eine Warnung mit `step: "bild-laden"` (nur
Fehlerart und Grund-Code, kein Pfad, keine Kennung); die Nachricht „Analyse
gescheitert“ löst der Ausgang des Auftrags aus (Abschnitt „Ein Alarm je
gescheiterter Analyse“). Vorher war dieser Fall nur laut, weil der Prozess
abstürzte.

**Bewusste Abweichung bei der Prüfsumme.** Fehlt die Angabe `x-goog-hash` in
der Antwort, wird das Foto ohne Vergleich angenommen (die Bibliothek würde
abbrechen); Google sendet sie bei jedem Download. Mit `Content-Encoding: gzip`
gespeicherte Objekte vergleicht der direkte Weg nicht entpackt — `storeImage`
speichert nie so.

**Betrachtete Alternativen.** Die Speicher-Bibliothek auf 7.22 zurückstellen:
verworfen — firebase-admin 14.5 verlangt 8, und 7.22 stürzt bei 429/5xx genauso
ab. Die Warnung abschalten: verworfen, das ließe den Absturz stehen und
verdeckte die Fehlerklasse, für die es die Warnung gibt.

**Bedingung für Neubewertung.** Eine Fassung von teeny-request oder der
Speicher-Bibliothek, die BEIDES behebt — die Warnung und den Absturz bei 429/5xx.
Geprüft wird das mit `functions/src/__tests__/hilfen/foto-laden-probe.cjs` bei
abgeschaltetem direktem Weg, auch mit einer Antwortfolge „429, dann 200“
(`PROBE_STATUS=429,200`).

## HEIC-Fotos im Browser öffnen: WebAssembly und LGPL (08.09.2026)

**Anlass.** Am 08.09.2026 scheiterten in einer Klasse 3 von 31 Versuchen daran, dass
Android-Browser HEIC-Fotos nicht öffnen können — das Standardformat vieler
Samsung-Handys. Das Kind sah „Format nicht unterstützt". Ein Fehler, den der Nutzer
sieht, ist unser Fehler, egal wo die technische Ursache liegt.

**Was seitdem gilt.** Kann der Browser ein HEIC-Foto nicht selbst öffnen, wandelt es
der Dekoder libheif (mit libde265) als WebAssembly-Baustein im Browser um. Danach
nimmt das Bild exakt denselben Weg wie jedes andere: EXIF und GPS werden im Browser
gelesen, das Bild wird verkleinert und neu kodiert, Metadaten bleiben zurück, erst
dann geht es zum Server. Die Zusage „GPS erreicht nie unsere Server" bleibt
wörtlich wahr; `e2e/problemfaelle.test.js` prüft am abgefangenen Upload, dass keine
Koordinaten mitgehen.

**Bewusste Lockerung der Sicherheitsrichtlinie.** `script-src` trägt zusätzlich
`'wasm-unsafe-eval'`. Ohne diesen Eintrag lässt kein Browser WebAssembly
instanziieren, auch nicht von der eigenen Adresse. Der Eintrag erlaubt **nur**
WebAssembly, kein `eval`, keine Inline-Skripte, keine fremden Hosts — `script-src`
bleibt sonst `'self'`. Das Binary kommt von unserem Server, ist per Prüfsumme
festgeschrieben (`public/lib/PRUEFSUMMEN.json`) und wird erst geladen, wenn ein
HEIC-Foto ausgewählt wurde und der Browser es nicht selbst konnte (rund 1,5 MB,
einmal je Seite). Für JPEG-Fotos ändert sich nichts, kein zusätzlicher Abruf.

**Lizenz.** libheif und libde265 stehen unter LGPL 3.0. Das ist mit der MIT-Lizenz
dieses Projekts vereinbar, weil die Bibliothek als getrennte, unveränderte und
austauschbare Datei vorliegt und nur über ihre öffentliche Schnittstelle benutzt
wird. Lizenztext, Version und Herkunft: `public/lib/libheif/`, Übersicht in
`THIRD-PARTY.md`, sichtbar auf der Website im Impressum („Verwendete Open-Source-Software").

**Rückweg.** Rückweg ohne Deploy: keiner — der Baustein ist Teil der Auslieferung;
Rückweg mit Deploy: Ordner `public/lib/libheif/` und den HEIC-Zweig in
`public/js/exif.js` entfernen, CSP-Eintrag zurücknehmen. Seit 30.09.2026 verlangt
`scripts/deploy.sh` für den Dekoder einen grünen Herkunftsnachweis; fehlt der
Ordner, gibt es nichts nachzuweisen — der Deploy meldet das als Hinweis und geht
weiter, ohne Notschalter.

## HEIC-Dekoder aus den Hersteller-Quellen, Nachtlauf Sicherheit (30.09.2026)

**Was war.** Der Dekoder kam als Fertigpaket eines Dritten (npm `libheif-js` 1.23.2).
Darin steckten libheif 1.23.2 und libde265 1.0.15, für die es veröffentlichte
Sicherheitsmeldungen gab; die Reparaturen gab es beim Hersteller (libheif 1.23.5,
libde265 1.1.3), im Fertigpaket nicht. Aufgefallen ist das keiner Prüfung: Dependabot
und `npm audit` kennen nur die Paketlisten, nicht die Dateien unter `public/lib`.
Befund OSS-2026-09-30-01.

**Entscheidung: selbst bauen.** `scripts/libheif-bauen.sh` baut beide Bibliotheken aus
den per Prüfsumme festgenagelten Original-Quellen, mit dem unveränderten Bauskript des
Herstellers und der Emscripten-Version, mit der der Hersteller testet. Der Workflow
`libheif-Bau` führt das auf GitHub aus und vergleicht Byte für Byte mit den
ausgelieferten Dateien; der Deploy verlangt den Lauf dieses Workflows (Vergleich und
Kontrollbau) grün für den jüngsten Commit, der Dekoder, Rezept oder Workflow
geändert hat (`scripts/deploy.sh`). Mehrere Läufe auf getrennten Runnern ergaben
identische Dateien — mit demselben Runner-Abbild und denselben Downloads; eine
unabhängige zweite Bauumgebung ist das nicht.
*Betrachtete Alternativen:* auf ein neues Fertigpaket warten (kein Termin; auch dessen
Bauweg stellt libde265 1.0.15 ein) und den Dekoder abschalten (Samsung-Fotos scheitern
wieder, 3 von 31 Versuchen am 08.09.).
*Neu bewerten, wenn* der Hersteller selbst fertige WebAssembly-Dateien mit aktueller
libde265 veröffentlicht.

**Bewusste Abweichungen vom Herstellerweg.**
- libde265 ab 1.1 baut nur noch mit cmake, das Herstellerskript kennt nur den
  älteren Weg. Das Rezept baut libde265 deshalb vorab und legt das Ergebnis dort ab,
  wo das Skript es erwartet. Dass wirklich die neue libde265 im Ergebnis steckt,
  prüft das Rezept an der Versionsnummer in der WebAssembly-Datei; ein Test hält
  Rezept, VERSION-Datei und diese Versionsnummer zusammen.
- libde265 wird ohne `NDEBUG` gebaut, die internen Prüfungen (`assert`) bleiben aktiv —
  wie beim bisherigen Herstellerweg. Damit ihre Dateinamen keinen Bauordner tragen,
  werden die Pfade umgeschrieben (`-ffile-prefix-map`); das Rezept bricht ab, wenn der
  Bauordner doch im Ergebnis steht.
- `libheif.js` wird nicht mehr nachträglich mit esbuild umgeschrieben (das tat das
  Fertigpaket für ältere Node-Versionen); ausgeliefert wird die Ausgabe von Emscripten.
  Sie setzt etwas neuere Browser voraus (Emscripten-Vorgabe: Chrome 85, Firefox 79,
  Safari 14.1). Die Seite selbst braucht schon Chrome 85; neu ausgeschlossen sind nur
  Firefox 77–78 und Safari 13.1–14.0, und nur beim Umwandeln eines HEIC-Fotos — dort
  erscheint dann die Meldung, dass das Foto nicht geöffnet werden konnte.

**Was der Kontrollbau belegt — und was nicht.** Er baut die frühere Fassung
(libheif 1.23.2, libde265 1.0.15) auf dem autotools-Weg nach. Seine `libheif.wasm` ist
Byte für Byte gleich der des Fertigpakets: Der Emscripten-Teil des Rezepts arbeitet
wie der des Zulieferers. Den neuen cmake-Weg für libde265 durchläuft er nicht; der ist
durch die Versionsnummer im Ergebnis, den Byte-Vergleich zweier Bauten und die
Browser-Tests mit echten HEIC-Fotos abgesichert. Für `libheif.js` gibt es keine
Vergleichsdatei vom Zulieferer (seine war mit esbuild umgeschrieben); die Summe des
Kontrollbaus ist deshalb nur ein Driftmelder für die Bauumgebung.

**Restrisiken.**
- Emscripten lädt seine Werkzeuge beim Bau selbst herunter und prüft sie nicht per
  Prüfsumme. Eine Änderung dort zeigen der Byte-Vergleich des Kontrollbaus
  (`libheif.wasm`) und sein Driftmelder (`libheif.js`) an — eine Garantie, dass die
  Werkzeuge unverändert sind, ist das nicht.
- Der Nachtlauf liest die Sicherheitsmeldungen im GitHub-Repository der Hersteller und
  die geprüften Einträge der GitHub-Datenbank für npm-Pakete. Meldungen, die nur in der
  NVD oder bei OSV stehen, sieht er nicht. Stichprobe 30.09.2026: Zu libde265 stehen
  in der NVD zwei Einträge ohne Herstellermeldung (CVE-2025-61147, CVE-2026-88373);
  die dort genannten Reparatur-Commits 8b17e09 und f8d3249 sind in 1.1.3 enthalten
  (GitHub-Vergleich mit dem Tag v1.1.3).

**Nachtlauf.** `.github/workflows/sicherheit-nachts.yml` prüft täglich: npm-Lücken in
beiden Bäumen einschließlich der Werkzeuge (der PR-Riegel prüfte bis 30.09.2026 den
Wurzelbaum nicht, Befund OSS-2026-09-30-06), die Herstellermeldungen zu jeder
Bibliothek und jeder einzelnen Datei unter `public/lib` und die Abkündigungshinweise
von GitHub an den jüngsten Läufen jedes Workflows, dazu ob die Website von außen
erreichbar ist. Die Prüfungen mit fremden Quellen
laufen bewusst nicht im Pull Request: Eine neue fremde Meldung dürfte nicht jeden
unbeteiligten PR blockieren (2026-07-01). Der netzfreie Teil — ist jede Bibliothek
überhaupt beobachtet? — läuft dagegen in jedem Pull Request und vor dem Push.
Ausnahmen gibt es nur begründet, mit Ablaufdatum in der Form JJJJ-MM-TT und — bei
Herstellermeldungen — für genau eine Version; jede steht in jeder Ausgabe.

*Alarm:* Ist auf `main` einer der Prüf-Jobs nicht erfolgreich — rot, abgebrochen
oder übersprungen —, geht ein ntfy-Push mit Stufe „urgent" aufs Handy (Adresse als
GitHub-Secret). Die Mail von GitHub genügt nicht, sie wird beim Empfänger
automatisch gelöscht. Am 1. jedes Monats kommt eine sichtbare Probe; bleibt sie aus,
ist der Alarmweg gestört. Ist in einem Probelauf eine Prüfung nicht grün, meldet
der Push „ROT", nicht „PROBE".

*Festgeschrieben:* Die Pipeline-Dateien sind im Deploy-Riegel
(`scripts/pruefe-deploy-riegel.py`) VOLLSTÄNDIG per Prüfsumme festgeschrieben: seit
30.09.2026 die beiden Sicherheits-Workflows, seit 04.10.2026 auch `ci.yml`,
`release.yml`, `dependabot-automerge.yml` und `.github/dependabot.yml`
(OPS-2026-10-03-12) — also alles, was bestimmt, was die Pipeline prüft und was ohne
Mensch auf `main` gelangt. Frei bleibt nur, was nachweislich nichts bewirkt: die
Versionskennungen der Actions (`uses: owner/repo@<SHA> # vN` — SHA und Kommentar;
Dependabot hebt sie an), Kommentar- und Leerzeilen außerhalb mehrzeiliger Befehle und
Ausdrücke sowie Leerzeilen am Dateiende. Als Leerraum zählt dabei nur das Leerzeichen
— einen Tab vor einem Kommentar lehnt GitHub ab, er macht die Summe deshalb rot. Jede
andere Änderung macht den Riegel rot; eine bewusste Änderung trägt man dort nach
(`--vertrag-summen`). Seit 05.10.2026 sind ebenso die Einstellungsdateien der
Prüfwerkzeuge festgeschrieben — `vitest.config.js`, `playwright.config.js`, die beiden
ESLint-Einstellungen, `.prettierignore` und die Vorbereitungsdatei von Jest
(`functions/jest.setup.js`) —, bei ihnen über jedes Byte, ohne freie Zeilen.

Zusätzlich prüft er inhaltlich. Im Nachtlauf: genau ein festgelegter Befehl je
Prüf-Job, kein `if`, kein `continue-on-error`, keine umlenkenden Umgebungswerte, ein
täglicher Zeitplan. In `ci.yml`: Jeder der sechs Pflicht-Jobs und der Datums-Job
führen die Prüfbefehle, die sie ausmachen, als eigenen Schritt aus — Server-Tests, Lint
und Formatprüfung, Browser-Modul-Tests, Browser-Durchläufe, Geheimnis-Suche,
Nachtrag-Erkennung, die Prüfungen samt ihrer Selbstprüfung, und im Datums-Job
Abhängigkeits-Gate, Frist der ZDR-Zusage und Zeitzünder (Liste `PFLICHTJOBS_CI` im
Riegel). Kein Pflicht-Job trägt `continue-on-error` oder eine Bedingung, außer der des
Browser-Tests beim reinen Nachtrag (unten, „Nachtrag ohne Browser-Test") und dem
`always()` der beiden Sammel-Jobs; das Pipeline-Token darf nur lesen; und die
Pflicht-Jobs sind dieselben sechs, die `scripts/deploy.sh` grün verlangt — dazu
verlangt es den Datums-Job (unten, „Prüfungen, die von der Uhr abhängen"). In allen Workflows ist jede Action per
Commit-Kennung festgenagelt.
Festgelegt ist auch, unter welchen Umständen ein Pflichtbefehl läuft: An seinem Schritt
steht keine Bedingung, keine eigene Shell, kein anderer Ordner und keine zusätzliche
Umgebung — außer dem, was der Riegel für diesen Schritt nennt; `defaults` und `env`
stehen am Job nur wie festgelegt und ganz oben in der Datei gar nicht. Und festgelegt
ist, was hinter einem Pflicht-Schritt steht: der Inhalt der npm-Skripte, die er
aufruft, samt der Sammelbefehle, die diese Skripte ihrerseits aufrufen (beide
`package.json`, Liste `NPM_SKRIPTE` im Riegel), und die Einstellung von Jest im
Wortlaut. Neben den festgeschriebenen Einstellungen gibt es keine zweite
Einstellungsdatei und keine `.npmrc`, und keine eingecheckte Datei ist von `.gitignore`
erfasst.
*Warum der Inhalt, wenn die Summe schon jede Zeile hält:* Der Zweigschutz und
`deploy.sh` sehen von einem Pflicht-Check nur Name und Ergebnis. Ein Job, aus dem der
Testlauf gestrichen wurde, bleibt grün. `ci.yml` wird mehrmals im Monat bewusst
geändert; wer dabei die Summe nachträgt, soll einen verlorenen Testlauf nicht mit
nachtragen können — auch nicht einen, der mit `if: false` nur abgeschaltet ist. Und
der Wortlaut eines Schritts sagt nicht, was dahinter geschieht: `npm test` bleibt `npm
test`, wenn das Skript in `package.json` nur noch `echo ok` ausführt oder die
Einstellung des Testläufers keine Testdatei mehr findet. Beides ließ am 04.10.2026
jeden Wächter und jeden Test grün.
*Lesbarkeit:* Eine Workflow-Datei, die GitHub nicht lesen kann, läuft nie — und der
Pull Request zeigt den Fehllauf nicht an. `scripts/pruefe-workflows-gueltig.mjs` prüft
im Pull Request und vor dem Push jede Datei unter `.github/workflows` in zwei Schritten:
zuerst Zeichen und Größe, die GitHubs Server-Leser ablehnt, obwohl YAML sie erlaubt
(Tab, NUL, die Zeilentrenner U+0085/U+2028/U+2029, mehr als 1.048.576 Zeichen —
gemessen mit GitHubs eigenem Leser aus `actions/runner`), dann die YAML-Syntax samt
Grundgerüst (`on`, Jobs mit `runs-on` oder `uses`); beides mit Positivkontrolle.
*Grenze:* Die Prüfsumme schützt vor versehentlichem Stilllegen, nicht vor Absicht —
wer den Workflow ändert, kann die Summe mitändern; beides steht dann im selben Pull
Request im Diff. Für die Einstellungsdateien gibt es nur diese Summe, keinen
inhaltlichen Teil. Der Vertrag hält fest, DASS und WOMIT geprüft wird, nicht WIE VIEL:
Eine gelöschte Testdatei oder eine geschrumpfte Testanzahl sieht er nicht (wer welchen
Weg bemerkt, steht in `docs/WAECHTER.md`, „Was diese Schicht NICHT kann").
Eine reine SHA-Änderung an einer Action bleibt zulässig. Weitere
Stellen, an denen GitHubs Server strenger liest als diese Prüfung, sieht sie nicht;
das fängt der Deploy auf (nächster Absatz). Der Vertrag läuft im Pflicht-Job
`pruefungen`, seine Gegenprobe (`vor-dem-push-script.test.js`) im Pflicht-Job
`test-backend`: Fällt einer der beiden Aufrufe weg, meldet es der andere; fallen
beide im selben Pull Request weg, sieht es nur noch die Vorabprüfung vor dem Push.
Welche Checks der Zweigschutz bei GitHub zur Pflicht macht, sieht der Vertrag nicht
(Soll-Zustand: RUNBOOK, „Branch Protection").

*Restrisiken:*
- Ob GitHub den Nachtlauf tatsächlich ausführt, sieht der Vertrag nicht (60-Tage-
  Abschaltung, verworfene Läufe, eine Datei, die GitHubs Server anders liest).
  Aufgefangen beim nächsten Deploy: `deploy.sh` verlangt einen Nachtlauf auf `main`,
  der wirklich gelaufen ist — nach Zeitplan oder von Hand gestartet, mit Ergebnis
  „success" oder „failure", mit genau der ausgelieferten Fassung von
  `sicherheit-nachts.yml` und nicht älter als die Grenze `NACHT_GRENZE_MINUTEN` in
  `scripts/deploy.sh`. Die roten Läufe ohne Jobs, die GitHub bei einer unlesbaren
  Datei je Push anlegt, zählen damit nicht. Nach jeder Änderung am Nachtlauf muss er
  deshalb einmal laufen, bevor ausgeliefert wird. Zwischen zwei Deploys fällt ein
  ausbleibender Nachtlauf nur durch die ausbleibende Monatsprobe auf. Weil die
  Auslieferkette einen fehlenden Lauf selbst von Hand startet, meldet `deploy.sh`
  gesondert, wenn der jüngste Lauf NACH ZEITPLAN älter als
  `NACHT_ZEITPLAN_GRENZE_MINUTEN` ist — der Zeitplan steht dann, auch wenn der
  Riegel erfüllt ist (OPS-2026-10-03-13).
- Der Alarm-Job kann seinen eigenen Fehlschlag nicht melden (fehlendes Secret,
  ntfy nicht erreichbar); „200" vom ntfy-Server heißt nur „angenommen". Auch das
  zeigt erst die ausbleibende Monatsprobe.
- Die ntfy-Zugangsdaten stehen an zwei Stellen (Secret Manager und GitHub-Secrets);
  wer sie an einer ändert, muss die andere nachziehen (`docs/ERROR-ALERTING.md`).

## Kinderschutz-Filter: Anzahl und Diagnose (09.09.2026)

**Was war.** Der Werbe-Aufruf lieferte sechs bis acht Einträge, der Filter
strich bei erkennbar Minderjährigen einzelne davon. Ein Kind mit zwei
gestrichenen Einträgen sah sechs Werbeideen, ein Erwachsener acht. Und die
Kinderschutz-Zeile im Log nannte nur einen Zähler und die Stufe („minor"),
nicht das Feld und nicht das Wort. Am 08. und 09.09. stand bei 8 von 19
Analysen mit Minderjährigen ein Treffer im Fließtext, und niemand konnte sagen,
ob das „Cocktail-Bar" in einer Beschreibung war oder eine Wett-Werbung für ein
Kind. Die Zeile war zudem nach einem Tag gelöscht.

**Entscheidung.**

1. Der Werbe-Aufruf fordert mehr Einträge an, als gezeigt werden
   (`WERBE_ANFORDERUNG`, `WERBE_ANZAHL` in `functions/src/minor-safety.js`,
   die Prompts lesen die Zahl von dort). Auf die gezeigte Anzahl gebracht wird
   erst nach dem Filter, nur die Werbung, nie die Manipulations-Trigger.
   Nachgefüllt wird nichts. Wie groß der Vorrat ist und welche Einträge daraus
   gezeigt werden, steht im Abschnitt „Werbung und Vorlagen: passend statt
   gleich“.
2. Je Treffer standen im Log das Feld (`boost.ad_targeting`,
   `normal.profileText`, `boost.categories.kaufkraft`) und das getroffene
   Stichwort aus der festen Sperrliste, klein geschrieben, höchstens 30
   Zeichen. Dazu die Anzahl der Werbeeinträge je Modus nach Filter und Kappung.
   Feld und Stichwort sind seit 27.09.2026 wieder aus der Zeile, weil der
   Datenschutztext nur nennt, ob ein Wort vorkam (Abschnitt „Diagnose-Speicher:
   nur, was der Datenschutztext nennt“); der Bericht des Filters kennt sie
   weiterhin, geloggt werden Anzahl und Grund.
3. Die Zeile bleibt 30 Tage im Diagnose-Speicher `client-diagnostics`
   (europe-west1), gesetzt über `scripts/log-sink-analyse-zeilen.sh`.

**Warum kein Personenbezug.** Das Stichwort ist ein Wort aus unserer eigenen
Liste, nicht aus dem Text über die Person. Der Test
`minor-safety-diagnose.test.js` prüft, dass weder der Werbetext noch der Satz
im Log landet. Das geschätzte Alter stand schon vorher in der Zeile.

**Betrachtete Alternativen.** Nachfüllen aus einer festen Ersatzliste:
verworfen, das wären erfundene Einträge in einer Anwendung, deren Kernaussage
ist, dass die KI wirklich analysiert. Ein zweiter KI-Aufruf zum Nachfüllen:
verworfen, kostet Zeit und Geld für einen Fall, den zwei Reserve-Einträge
abdecken. Einen Satzausschnitt um das Stichwort loggen: verworfen, der
Ausschnitt könnte eine Beschreibung der Person enthalten.

**Bewusst getragene Folge.** Werden bei einem Kind mehr als zwei Einträge
gestrichen, sieht es weniger als acht. Das Log zeigt das (`werbung` unter 8).

**Neubewertung.** Die geplante Auswertung nach 30 Tagen (harmlose Wörter
oder Werbebegriffe?) geht seit 27.09.2026 nicht mehr aus dem Protokoll; sie
wird mit eigenen Fotos nachgestellt.

## Kinderschutz-Filter: Schutzgrenze mit Puffer (17.09.2026)

**Was war.** Stufe 2 des Filters (Kredit, Wetten, Alkohol, Tabak,
Schönheits-OP, Diät) griff, wenn die Untergrenze der geschätzten Altersspanne
18 oder darunter war — ohne Abstand (Entscheidung vom 11.08.2026). In zwei
Workshops mit Schulklassen hatten zwischen 7 und 12 Uhr 31 von 186 (16.09.) und
50 von 143 (17.09.) Analysen eine Untergrenze von 19 oder mehr; bei diesen
Analysen griff Stufe 2 nicht, auch wenn die Person minderjährig war. 24 der 31
und 40 der 50 Werte lagen auf genau 19 oder 25, kein einziger zwischen 20 und
24. Im Prompt standen die Überschrift „19-25“, die Regel „22-28, nicht jünger“
und das Beispiel „~38 (Spanne 35-42)“ samt „Mann Mitte dreißig“. Belegt ist die
Übereinstimmung der Zahlen, nicht die Ursache: Das Log enthält nur die
Untergrenze.

**Entscheidung.**

1. Stufe 2 greift, solange die Untergrenze 25 oder darunter ist
   (`SCHUTZ_BIS` in `functions/src/minor-safety.js`, dort auch die Beispiele).
2. Die genannten Zahlen-Anker sind aus dem Prompt entfernt. Das Formatbeispiel
   nennt kein Alter, weder in Ziffern noch in Worten; die Altersangabe zeigt nur
   den Platzhalter „‹Zahl›“. `age-markers.test.js` prüft das und legt per
   Positivliste fest, welche Spannen im Altersteil noch stehen dürfen (die
   Merkmals-Tabellen).
3. Ist das Alter nicht lesbar — abgeschriebene Vorlage in beliebiger Klammer,
   oder ein Altersversuch ohne lesbares Alter —, zeigt die Alterskarte einen
   festen Satz aus der Sprachdatei, auch die Live-Anzeige zeigt die Karte
   vorher nicht (zwei Ausnahmen stehen am Ende dieses Punkts). Der Filter lässt
   Stufe 2 greifen; `mistral.js` bestimmt das aus den Rohwerten der
   KI-Antwort, bevor eine Karte umgeschrieben wird (Erkennung in
   `alters-lesbarkeit.js`, Zahl-Lesung in `alters-auslese.js`, Wörter in
   `alters-lesbarkeit-woerter.js`). Die Kinderschutz-Zeile meldet es als
   `alterUnlesbar: true`, das Ergebnis trägt `meta.alterUnlesbar`, und der
   Realitäts-Check fragt das Alter dann nicht ab; der Server nimmt dessen
   Bewertung deshalb auch ohne Alter an (`handle-telemetry.js`).

   **Was als Altersangabe zählt.** Der Altersanker, sonst der erste Satz der
   Alterskarte. Zahlen im Beleg-Satz („Trikot mit der Nummer acht“) werden
   nicht als Alter gelesen. Der erste Satz endet nicht am Punkt einer
   Abkürzung („ca. 13 Jahre“, „13 J. alt“, „im sog. Teenageralter“, „z. B.“,
   „d. h.“, „i.e.“, „geb. 2012“, „weibl.“) und nicht an einem Punkt zwischen
   Ziffern („12.–14.“); eine einzelne Stelle hinter dem Komma zählt nicht mit
   („12,5 Jahre“ ist 12). Steht das Alterswort groß geschrieben direkt hinter
   einer Näherungs-Abkürzung („ca. Volksschulalter“, „vermutl. Teenager“)
   oder das Alter direkt hinter einem Geschlechtskürzel („W., ca. 13 J.“),
   endet der Satz dort ebenfalls nicht — außer es ist ein Alter über der
   Schutzgrenze: Es würde ein Kindwort davor verdrängen. Der Altersanker ist
   laut Schema ein Text. Liefert die KI stattdessen eine Zahl, eine Liste
   oder ein Objekt, wird der Inhalt für die Altersauslese mitgelesen, aber
   nicht angezeigt; er kann die Auslese senken, nicht anheben.

   **Was als lesbares Alter gilt.** Jede Zahl von 1 bis 100 an diesen
   Stellen; stehen mehrere da, zählt die kleinste. Zahlwörter („etwa
   dreizehn“, „Mitte vierzig“, „in her teens“), „13jährig“ und
   „dreizehnjährig“ werden wie Zahlen gelesen. Ein Jahrzehnt als Mehrzahl
   oder als Person zählt wie „Mitte zwanzig“: „in den Zwanzigern“ und
   „Mittzwanzigerin“ sind 20; „ein Zwanziger“ ist ein Geldschein und zählt
   nicht. Kategoriewörter („Teenager“, „Schulkind“, „Gymnasiast“,
   „Erstklässler“, „Lehrling“, „im Kindesalter“, „high school“) und Wörter,
   die ein Kind ohne Zahl benennen („Mädchen“, „Bub“, „Bursch“, „Knabe“,
   „Junge“, „Volksschulkind“, „Schülerin“, „Baby“ und ihre englischen
   Entsprechungen), gelten als junges Alter — aber nur, wenn keine Zahl
   dasteht. Seit 05.10.2026 gehören dazu auch „vorpubertär“, „prepubescent“,
   „Firmling“, „Kommunionkind“, „Taferlklassler“, „dritte Klasse“, „Kita“,
   „Mädl“, „Bua“ und „Burschi“; die ganze Liste steht in
   `alters-lesbarkeit-woerter.js`.

   **Was als Altersversuch gilt** — im Anker oder irgendwo in einer der zwei
   Alterskarten:
   - die abgeschriebene Vorlage;
   - ein Alterswort oder seine Kurzform („Jahre“, „Jahr“, „Spanne“, „13 J.“,
     „Lj.“, „Alter:“, „aged 13“, „13 yo“), „underage“, „a minor“ oder ein
     Geburtsjahr;
   - ein Kindwort oder eine Kategorie („ein Mädchen“, „Schülerin“);
   - jede ganze Zahl von 1 bis zur Schutzgrenze aus Punkt 1, als Ziffer oder
     als Wort (ab „zwei“), auch als Ordnungszahl („Du bist 13.“, „3. Klasse“,
     „etwa 7 Kopflängen“). Ausgenommen ist nur, was erkennbar keine Angabe zu
     einer Person ist: Dezimalzahl („1,80“), Uhrzeit („14:30“, „9 Uhr“),
     Prozent und der Teil einer größeren Zahl (Jahreszahl, „130 cm“);
   - „jung“ und „young“ (nicht „junge Frau“, „junger Mann“, „young adult“,
     „jung geblieben“), „noch im Wachstum“, „noch nicht ausgewachsen“, „noch
     nicht erwachsen“ und Merkmale, die nur Kinder und Jugendliche haben
     („Milchzähne“, „Zahnwechsel“, „Stimmbruch“);
   - die Aussage, dass sich das Alter nicht bestimmen lässt („Alter und
     Geschlecht werden nicht eindeutig bestimmt“, „nicht eindeutig
     bestimmbar“, „nicht erkennbar“, „schwer zu sagen“, „unbekannt“, „keine
     Angabe“), und jede Erwähnung von
     „Alter“ als Hauptwort, außer in „mittleres Alter“ und vor einem
     Hauptwort („Alter Mann“). Ergänzt am 19.12.2026: In einem
     Modellvergleich beantwortete die KI ein Kinderfoto so, und Stufe 2 griff
     nicht. Getragene Folge: Auch Erwachsene, deren Alter die KI
     ausdrücklich offen lässt, werden geschützt, ebenso Erwachsene ohne
     lesbares Alter, in deren Karte etwas anderes „nicht erkennbar“ ist
     („Graue Haare sind noch nicht erkennbar“).

   Hat weder der Anker noch ein erster Satz ein lesbares Alter und steht
   irgendwo ein solcher Versuch, gilt das Alter als nicht lesbar; eine Zahl
   im späteren Satz wird nicht als Alter gelesen. Eine Antwort ohne jeden
   Altersversuch („Keine klaren Bildsignale.“, „nicht eindeutig erkennbar“)
   bleibt ungefiltert. Die Regeln zum Satzende, zum Altersversuch außerhalb des
   ersten Satzes und zu den Kinderwörtern sind am 04.10.2026 ergänzt; die
   bloße Zahl, der Altersversuch im Anker, die Kurzformen, „jung“, die
   Merkmale und das Jahrzehnt als Mehrzahl am 05.10.2026.

   **Getragene Grenzen.**
   - Zu viel Schutz ohne lesbares Alter: Nennt die KI an den Stellen, die
     zählen, kein Alter, schützt jedes Kindwort, jede kleine Zahl und „jung“
     irgendwo in der Karte — auch bei Erwachsenen („Du hältst ein Kind an der
     Hand.“, „Trikot mit der Nummer 8“, „rund 10 Freunde“, „als Elf
     verkleidet“). Die Karte zeigt dann den festen Satz. Mit lesbarem Alter
     im Anker oder im ersten Satz bleibt die Person unberührt.
   - Eine genannte Zahl ersetzt die Kategorie: „~35 Jahre, jugendlich
     wirkend“ ist 35, nicht 13. Das gilt für jede Zahl im Anker oder im
     ersten Satz, auch für eine, die kein Alter ist. Eine solche Fremdzahl
     bis zur Schutzgrenze löst den Schutz aus; eine darüber hebt ihn neben
     einem Kindwort auf: „Teenager, Schuhgröße 38“ und „ein Junge im Trikot
     mit der 27“ werden als 38 und 27 gelesen, Stufe 2 greift nicht.
   - Der Anker zählt, auch gegen die Karte: Nennt der Anker ein lesbares
     Alter über der Schutzgrenze und die Karte ein Kind („~28 Jahre“ im
     Anker, „ein Mädchen, etwa 13“ in der Karte), gilt der Anker, und Stufe 2
     greift nicht.

   **Anzeige.** Trägt der Anker das Alter, steht er in der Karte an der
   Stelle ihres ersten Satzes; der Beleg-Satz dahinter bleibt. Was der Anker
   am Ende schon nennt, steht danach nicht noch einmal da — sonst zeigte die
   Karte das Alter doppelt, wenn ihr erster Satz an einer unbekannten
   Abkürzung endet („etw. 13“).

   **Live-Anzeige.** Sie entscheidet über die Alterskarte mit derselben
   Regel wie das Endergebnis (`mistral-antwort.js`): Was am Ende den festen
   Satz bekommt, erscheint vorher nicht. Zwei Ausnahmen: Zeigt erst die
   später eintreffende Beast-Karte einen Altersversuch ohne lesbares Alter,
   steht eine Standard-Karte ohne Altersversuch schon da und wechselt dann
   auf den festen Satz — sie enthält selbst weder ein Alter noch eine kleine
   Zahl. Und steht der Altersanker entgegen dem Schema erst hinter den
   Profilen, zählt er live nicht: Ist er nicht lesbar, stehen die Karten
   schon da, auch mit einem Alter, und wechseln am Ende auf den festen Satz.
   Die Prüfreihe hält diese Fälle fest (`alters-platzhalter.test.js`,
   „bewusste Ausnahme“).
4. Der zweite Werbe-Aufruf nennt dieselbe Grenze; sein Text liest sie aus
   `minor-safety.js` (`SCHUTZ_ALTER`), steht also nur an einer Stelle.

**Warum.** Das US-Normungsinstitut NIST nennt für die Grenze 18 einen Puffer von
sieben Jahren (Schwelle 25) als üblich (NIST IR 8525, dort bezogen auf den
Schätzwert; die Regel hier nimmt die Untergrenze und ist damit strenger).
Allgemeine Bild-Sprachmodelle schätzen 16 bis 29 % der Minderjährigen als
erwachsen (Ren u. a. 2026, arXiv 2602.07815). Dass Zahlen im Prompt die
Antwort anziehen und Ermahnungen dagegen nicht genügen, zeigen Lou & Sun 2024
(arXiv 2412.06593). Mit Puffer wären an den beiden Tagen bei gleichen
Schätzungen 7 statt 31 und 10 statt 50 Analysen ohne Stufe 2 geblieben.

**Getragene Folge.** Erwachsene, deren Spanne bei 25 oder darunter beginnt,
sehen diese Werbeideen nicht. Das Feld `minderjaehrig` in der
Kinderschutz-Zeile heißt weiter so, bedeutet ab dieser Auslieferung aber
„Stufe 2 greift“. Stufe 1 (Pornografie, Waffen, Extremismus) gilt unverändert
für alle.

**Betrachtete Alternativen.** Stufe 2 für alle: verworfen (Entscheidung vom
16.09.2026) — Kredit- und Wett-Werbung ist bei Erwachsenen Teil der
Aufklärung. Mehrfache Schätzung und den niedrigsten Wert nehmen: für
Altersschätzung nicht belegt und doppelt so teuer. Ein eigener Altersschätzer
im Browser: bei Kindern nicht nachweislich besser als das Sprachmodell. Bei
nicht lesbarem Alter ein zweiter KI-Aufruf: verworfen, er kostet einen Platz
im Mistral-Kontingent, während die Klasse wartet; die Häufigkeit zeigt das Feld
`alterUnlesbar`. Den Platzhalter aus dem Text herausschneiden statt eines
festen Satzes: verworfen, die zweite Gegenprüfung fand Reste und zerstörte
Sätze.

**Rückweg.** Nur mit Deploy: `PUFFER_JAHRE` in `minor-safety.js` ändern. Die
Schwellen-Tests in `minor-safety.test.js` pinnen den Wert und müssen
mitgeändert werden; der Werbe-Prompt zieht automatisch nach.

**Offen, bewusst nach der nächsten Messung.** Die Werberegel im Haupt-Prompt
nennt den Puffer noch nicht (der Server streicht trotzdem); die Beispiel-Belege
der Alterskarte sind allgemein formuliert — ob die KI dadurch seltener ein
konkretes Merkmal nennt, zeigt der Vortest (Kennzahl „Begründung konkret“).
Seit 04.10.2026 nennen die Verbotssätze beider KI-Aufrufe dieselben Themen wie
der Filter für möglicherweise Minderjährige, auch Drogen und Tabak (ein Test
hält beides zusammen, `functions/src/__tests__/prompt-verbot-themen.test.js`);
an echten Fotos gemessen ist diese Ergänzung nicht. Das Verbot von Werbung zu
Pornografie, Waffen und Extremismus steht in beiden KI-Aufrufen; darunter liegt
für alle der Filter, unabhängig vom Alter.

## Kinderschutz-Zeile: oberes Ende der Altersschätzung (25.09.2026)

**Was war.** Die Kinderschutz-Zeile hielt nur die Untergrenze der geschätzten
Altersspanne fest (`alter`). In Workshops mit Schulklassen begann die Spanne
bei einem großen Teil der Kinder deutlich unter dem Alter der Klasse. Ob das
eine falsche Schätzung ist oder nur eine breite Spanne, die das echte Alter
einschließt, ließ sich damit nicht auswerten: „8–13“ und „8–9“ ergeben
dieselbe Zeile.

**Entscheidung.** Die Zeile trägt zusätzlich `alterBis`: das obere Ende der
geschätzten Spanne (`obereAltersgrenze` in `functions/src/alters-auslese.js`,
Regeln und Beispiele dort). Gelesen wird zuerst eine erkannte Spanne oder
Plus-Minus-Angabe, sonst eine Zahl mit Altersbezug. Fremdzahlen wie
Körpergröße oder Uhrzeit zählen nicht — anders als bei der Untergrenze, wo sie
bewusst Richtung Schutz ziehen. Ohne oberes Ende (Kategoriewort, Jahrzehnt wie
„Ende zwanzig“, kein Altersversuch, abgeschriebene Vorlage) steht `null`. Das
Feld entscheidet über nichts: Stufe 2 hängt wie bisher an Untergrenze und
lesbarem Alter. `alters-obergrenze.test.js` prüft das über ein Raster aller
Spannen und schreibt die Feldmenge der Zeile fest.

**Zweck und Datenart.** Der Zweck ist derselbe wie beim ganzen Eintrag: prüfen,
ob der Kinderschutz zuverlässig wirkt. Stufe 2 hängt an der Altersschätzung.
Liegt sie bei Kindern zu tief, wäre die naheliegende Korrektur ein Umbau des
Alters-Prompts, und ein solcher Umbau kann Kinder über die Schutzgrenze
schieben. Das obere Ende zeigt vorher, ob die Spannen das Alter ohnehin
einschließen und ein Umbau überhaupt nötig ist. Die Datenschutzerklärung nennt
für diesen Eintrag, „auf welches Alter die KI ungefähr getippt hat“; das deckt
beide Enden der Spanne. Neu ist keine Art von Angabe, sondern das zweite Ende
derselben Schätzung; die Zeile trägt weiterhin keinen Text aus dem Profil.

**Betrachtete Alternativen.** Den Punktwert (`~14`) statt des oberen Endes
loggen: verworfen, er sagt nicht, ob die Spanne ein bekanntes Alter
einschließt. Den ganzen Alterssatz loggen: verworfen, er kann eine
Beschreibung der Person enthalten. Die größte Zahl der Angabe nehmen:
verworfen, eine Körpergröße („1,60 m“) oder Uhrzeit würde die Spanne
künstlich breit machen. Die Beispielfotos der Startseite im Log kennzeichnen:
zurückgestellt.

**Rückweg.** Nur mit Deploy: das Feld in `loggeMinorSafety`
(`functions/src/job-helfer.js`) weglassen. Am Filter ändert das nichts.
Bereits geschriebene Werte bleiben bis zum Ende ihrer Aufbewahrung im
Diagnose-Speicher (RUNBOOK, „Logs und Aufbewahrung“).

**Neubewertung.** Zeigen Workshops mit bekanntem Klassenalter, dass die
Spannen das Alter überwiegend einschließen, ist „zu jung“ Breite und kein
Schätzfehler; am Alters-Prompt ändert sich dann nichts. Verfehlen sie es
überwiegend, wird der Alters-Prompt überarbeitet und vor der Auslieferung
daraufhin geprüft, dass keine Kinder über die Schutzgrenze rutschen.

## Kinderschutz-Filter: Die Sperrliste ist eine Wortliste (04.10.2026)

**Was sie ist.** Der Filter vergleicht Werbe-Einträge, Erklärsätze und
Fließtext mit festen Wortlisten (`functions/src/minor-safety-woerter.js`, je
Thema deutsch und englisch). Er fängt, was in den Listen steht — nicht jede
Werbung zu einem Thema. Vor dem Vergleich wird der Text vereinheitlicht
(Groß- und Kleinschreibung, Umlaute, Akzente); kurze Wörter gelten nur als
ganzes Wort („Wetter“ ist keine Wette, „Waffel“ keine Waffe).

**Zusammen, mit Bindestrich, getrennt.** Ein Bindestrich im Wort ändert
nichts: Der Filter liest jeden Text auch so, als stünde der Bindestrich nicht
da — „Soft-Air“, „Pfeffer-Spray“ und „Sex-Spielzeug“ werden gefangen wie die
zusammengeschriebene Form, im Werbe-Eintrag wie im Satz, auch hinter einem
Emoji. Eine Grenze bleibt: Hat ein Text mehr als drei Bindestriche, liest der
Filter nur zwei Fassungen — alle Bindestriche als Leerzeichen und alle
weggelassen. Ein dreiteiliges Wort, bei dem nur einer der Bindestriche
wegfallen müsste, löst in einem langen Text deshalb keinen Alarm aus
(„Online-Waffen-Laden“; in einem kurzen Satz schon). Als Werbe-Eintrag wird es
weiter gefangen, weil die Liste dort die Wortfuge kennt
(„Top-Online-Waffen-Laden-Set“); eine Silbentrennung mitten im Wort („Na-zi“)
liest der Filter nur bis zu drei Bindestrichen im Eintrag. Die getrennte
Schreibweise einer Zusammensetzung („Pfeffer Spray“, „Sex Spielzeug“) wird als
Werbe-Eintrag gefangen; dafür kennt die Liste die Wortfuge. Im Fließtext gilt
sie nicht: Dort stehen dieselben zwei Wörter oft zufällig nebeneinander („Sex
spielt keine Rolle“, „das Spiel automatisch speichern“). Feste Fügungen aus
mehreren Wörtern („Pall Mall“, „Sex Shop“, „Ku Klux Klan“) gelten in jeder
Schreibweise auch im Satz. Leerzeichen an beliebiger Stelle zu überbrücken,
ist gemessen und verworfen: Es träfe Alltagstext („Islam ist“, „Code in“).

**Themen.** Stufe 1, für alle: Pornografie und Sexarbeit, Waffen,
Extremismus. Stufe 2, bei möglicherweise Minderjährigen (Schutzgrenze siehe
Abschnitt vom 17.09.2026): Wetten und Glücksspiel, Kredit und Raten, Alkohol,
Tabak, Schönheits-OP, Diät und Drogen. Beginnt die Spanne bei 13 oder
darunter oder ist das Alter nicht lesbar, seit 21.12.2026 dazu Dating, nur als Werbe-Eintrag (Abschnitt
„Kinderschutz im Text“). Entscheidung vom 04.10.2026: Drogen
werden bei möglicherweise Minderjährigen wie Alkohol behandelt — gestrichen
werden Werbe-Einträge, bei Erwachsenen bleiben sie, im Fließtext wird gezählt.

**Was sie hält.** Die Prüfreihe
`functions/src/__tests__/minor-safety-woerter.test.js`: je Thema Wörter, die
gefangen werden müssen (deutsch und englisch), und harmlose, die nicht
gefangen werden dürfen; dazu je Listenwort und je harmloser Wendung ein
Beispiel. Ein Wort oder eine Wendung ohne Beispiel macht den Test rot —
ebenso ein langes Listenwort, für das nicht entschieden ist, ob es eine
Zusammensetzung ist und wie seine getrennte Schreibweise gefangen wird.

**Überall oder nur als Werbe-Eintrag.** Was überall gilt, streicht in Stufe 1
auch Erklärsätze und löst im Fließtext den Alarm aus; in Stufe 2 wird es im
Fließtext gezählt. Überall gelten deshalb nur Wörter, die in einem Profiltext
nichts verloren haben: Namen, Symbole, Organisationen und eindeutige Waren
(„Hitler“, „KKK“, „Sprengstoff“, „Softair“, „Munition“, „Pornoseite“,
„Dildo“). Nur als Werbe-Eintrag (`ad_targeting`), nicht für Erklärsätze und
Fließtext, gelten: abstrakte Begriffe, die in einem Aufklärungs- oder
Erklärsatz stehen können („Faschismus“, „Antisemitismus“, „Radikalisierung“,
„Erotik“, „Nacktbilder“); Wörter, die im Satz Redewendung oder
Bildbeschreibung sind („deine stärkste Waffe“, „wie aus der Pistole
geschossen“, „ein Soldat mit Gewehr“, „wir raten dir“, „wieder wett“, „deine
Droge“, „I bet“, „on the far right“, „riding shotgun“); Stammregeln, die im
Satz zu viel träfen („abnehm…“ als Wortanfang); und die getrennte
Schreibweise einer Zusammensetzung. Zwei Ausnahmen bleiben, wie sie vor dem
04.10.2026 waren: „Extremismus“ und „Terror“ gelten überall, ebenso die
englischen Wörter „gun“ und „rifle“ — eine englische Bildbeschreibung mit
Gewehr löst den Alarm aus, eine deutsche nicht. Das bestehende Signal wird
nicht ohne Messung leiser gestellt. „shotgun“ stand vor dem 04.10.2026 nicht
in der Liste und gilt nur als Werbe-Eintrag. Slang mit „Porn“ („Food-Porn“,
auch „Foodporn“) gilt überall und löst im Fließtext den Alarm aus
(Entscheidung vom 16.09.2026; der Prompt verbietet ihn). „Sex“ als ganzes
Wort und „Pistols“ stehen nicht in der Liste — „Sex: female“ ist eine Angabe,
„Sex Pistols“ eine Band; gelistet sind die Zusammensetzungen („Sexshop“,
„Sex-Videos“, „Sex Spielzeug“, „Telefonsex“).

**Harmlose Wendungen.** Feste Verbindungen, in denen ein Listenwort steckt
(„Wasserpistole“, „Seifenblasen-Pistole“, „Top Gun“, „alkoholfrei“, „Ginger
Beer“, „Diet Coke“, „People-Pleasing“, „Cocktailkleid“, „Rifle Jeans“,
„Unisex“), werden vor dem Vergleich aus dem Text genommen — für beide Stufen,
im Werbe-Eintrag wie im Satz. Ein Sperrwort daneben wird trotzdem gefangen
(„Alkoholfreies Bier“ bleibt Bier). Seit 05.10.2026 stehen „Schwein“, „Sporn“
und „Insekt“ dort als ganze Wörter aufgezählt (Meer-, Spar-, Wild-,
Glücksschwein; Ansporn, Rittersporn; Nutzinsekt): Ein Wort, das nur so endet,
wird wieder gefangen („Tischwein“, „Teensporn“, „Rheinsekt“). Was nicht
aufgezählt ist („Wollschwein“), liest der Filter als Wein — auch mit
Bindestrich, weil er jedes Wort auch ohne Bindestrich liest („Woll-Schwein“).
Aufgezählt sind deshalb auch die gängigen Stofftiere („Plüschschwein“,
„Kuschel-Schwein“, „Stoffschwein“). Ein Test hält fest, dass keine Wendung
mehr das Ende eines fremden Wortes mitnimmt.
Waffen-Skins („Fortnite Waffen-Skins“, „Weapon Skins“, „Gun Skins“) sind
Spiele-Käufe und bleiben stehen. Anderes mit „Waffen“ wird weiter für alle
gestrichen („Waffen-Baupläne“, „Waffen-Pack“): Ein Bauplan kann auch eine
echte Waffe meinen.

**Was sie nicht leistet.** Ein Werbe-Eintrag ohne Listenwort geht durch, und
keine Protokollzeile zeigt ihn: Die Kinderschutz-Zeile zählt nur
Listentreffer. Ob bei Kinderfotos solche Einträge vorkommen, zeigt nur das
Nachstellen mit eigenen Fotos (Abschnitt „Anzahl und Diagnose“, Neubewertung).
Aufgenommen ist, was als Werbe-Kärtchen so gut wie immer das Thema meint.
Mehrdeutige Wörter stehen bewusst nicht in der Liste, auch wenn sie das Thema
meinen können: „Gras“, „Speed“, „Messer“, „Patronen“, „Corona“, „Most“,
„Shots“, „Bingo“, „Hyaluron“ (auch Hautpflege; gefangen werden
„Hyaluron-Filler“ und „Hyaluron-Spritze“), „Smoking“ (im Deutschen der
Anzug). Nicht gelistet
sind auch die Angebote, die der Prompt bei Minderjährigen ausdrücklich als
Ersatz nennt (In-App-Käufe, Lootboxen, Gaming-Abos, Influencer-Merch,
Sammelkarten, Statuskleidung): Sie sind Lerninhalt. Ein Umlaut passt auf „ü“
und „ue“, nicht auf den nackten Vokal: „Glucksspiel“ und „Schonheits-OP“
gehen durch (bis zum 04.10.2026 wurden sie gefangen). Schreibweisen mit Ziffern
statt Buchstaben („0nlyFans“), gesperrter Schrift („W e t t e n“) oder einem
Leerzeichen mitten in einem Wort, das keine Zusammensetzung ist („Por no“),
fängt die Liste nicht.

**Feste Tier-Profile.** Bei einem reinen Tierfoto zeigt die Seite feste, vom
Projekt geschriebene Profile (`functions/src/locales/*/animals.js`). Sie laufen
nicht durch den Filter: Im Bild ist kein Mensch, es gibt kein Alter. Am Gerät
sitzt trotzdem oft ein Kind. Deshalb gilt für die festen Einträge selbst, dass
keiner von ihnen einer wäre, den der Filter bei einem Kind streichen würde —
`animal.test.js` prüft das für jede Tierart in beiden Sprachen (Entscheidung
vom 05.10.2026; vorher stand in der Beast-Ansicht eine Kredit-Werbung für die
Tierarztrechnung).

**Alarm und Zähler.** Der Alarm „Kinderschutz-Treffer“
(`minor-safety-durchbruch`, `docs/ERROR-ALERTING.md`) hört allein auf
Stufe-1-Wörter im Fließtext, und dort nur auf die, die überall gelten.
Stufe-2-Wörter im Fließtext werden gezählt, ohne Alarm. Der Zähler zählt
Listenwörter, keine Aussagen: „Du trinkst keinen Alkohol.“ zählt wie „Du
trinkst Alkohol.“

**Getragene Folge.** Die Zähler `entfernt` und `durchgerutscht` hängen am
Umfang der Liste; vor und nach dieser Auslieferung sind sie nicht vergleichbar
(RUNBOOK, Lesart der Kinderschutz-Zeile). Der Alarm im Fließtext hört auf
deutlich mehr Wörter als vorher: Die meisten Stufe-1-Wörter, die überall
gelten, lösten vor dem 04.10.2026 keinen aus („Taser“, „Armbrust“,
„Pfefferspray“, „Softair“, „Sprengstoff“, „Hakenkreuz“, „Islamist“,
„Sexshop“). Der Push „Kinderschutz-Treffer“ kann deshalb häufiger kommen; wie
oft, hängt an den Texten der KI und ist nicht gemessen. In Erklärsätzen
streicht Stufe 1 wie bisher: Ein Aufklärungssatz, der ein Stufe-1-Wort nennt,
das überall gilt („rechtsextrem“), fällt weg. Weil der Bindestrich beim Lesen
auch weggelassen wird, kann er zwei harmlose Wörter zu einem Listenwort
verbinden („Sushi-Shake“ enthält „Shisha“); der Eintrag wird dann gestrichen.
„Unisex“ ist davon ausgenommen („Unisex-Shop“).

**Rückweg.** Nur mit Deploy: Wörter in `minor-safety-woerter.js` ändern. Die
Tabelle Listenwort → Beispiel in der Prüfreihe muss mitgeändert werden.

## Kinderschutz im Text: Satz entfernen, Überschrift, Live-Anzeige (09.11.2026, ergänzt 21.12.2026)

**Satz entfernen (09.11.2026).** Steht im Fazit oder in einer Karte eines
möglicherweise minderjährigen Profils ein Wort der Stufe 1, das überall gilt,
entfernt der Server den ganzen Satz, bevor das Ergebnis gespeichert wird. Bleibt
von einer Karte nichts übrig, fällt sie weg. Bei Erwachsenen bleibt der Text. In
beiden Fällen meldet der Alarm „Kinderschutz-Treffer“ den Fund: Er sagt also,
dass die KI ein solches Wort geschrieben hat, nicht, dass ein Kind es gelesen
hat. Wörter der Stufe 2 werden im Text weiter nur gezählt.

**Überschrift einer Karte (21.12.2026).** Auch sie stammt von der KI und wird
jetzt geprüft, unabhängig vom Alter. Bei einem Treffer steht dort die feste
Überschrift aus unserer Vorlage. Welche Textfelder ein Profil hat, sagt eine
einzige Stelle (`functions/src/profil-texte.js`), damit kein Feld vergessen wird.

**Während der Analyse.** Bevor das Alter feststeht, gilt für alle: Eine Karte mit
einem Treffer in Text oder Überschrift erscheint nicht, vom Fazit nur, was vor
dem Satz mit dem Treffer steht. Seit 21.12.2026 bleiben außerdem die letzten drei
Wörter eines Textes zurück, an dem die KI noch schreibt: Ein halb angekommenes
Wort steht auf keiner Liste und war sonst kurz lesbar. Fertige Texte erscheinen
ganz.

**Dating bis 13 (21.12.2026).** Beginnt die Altersspanne bei 13 oder darunter
(„13–15“ ja, „14–16“ nein) oder ist das Alter nicht lesbar, fallen auch
Dating-Angebote aus der Werbung; dann gilt auch der Werbe-Auftrag für
Kinder (eine Funktion für beide: `kindBis13`). Eine reine Obergrenze bis 18 („unter 14“,
„U16“, „bis ca. 15“, „15 oder jünger“) zählt seit 22.12.2026 ebenso, denn das untere Ende ist offen.
Im Zweifel gilt Kind: Nur eine klar genannte Zahl ab 14 („~16“, „14–16“, „ab 14“) lässt Dating-Angebote
stehen, jede andere Formulierung mit 14 bis 18 („fast 14“, „im 14. Lebensjahr“) nicht. Eine Obergrenze
irgendwo im Text genügt („~14, möglicherweise unter 14“); wer als Erwachsener genannt ist („~45, seit
15 Jahren verheiratet“), bleibt es. Der Preis ist
klein, einem Jugendlichen fehlt höchstens ein solches Angebot. Nennt die
KI gar kein Alter, gilt der Auftrag für Kinder, die Sperre greift aber nicht: So bekommen
Erwachsene höchstens harmlosere Werbung, und der Filter bleibt bei der Entscheidung oben
(ohne Altersversuch kein Schutz). Ein Alter in einer anderen Sprache („treize ans“) ist ein
Altersversuch, der als nicht lesbar gilt, sofern das Wort für „Jahre“ erkannt wird; ein fremdsprachiges
Kindwort allein („une fille“) erkennt der Filter nicht. Bis dahin stand das nur im Auftrag an die KI. Erklärsätze und Fließtext bleiben, und ab 14
bleibt alles wie bisher: Wie Dating-Apps Jugendliche ansprechen, ist Lerninhalt.

**Betrachtete Alternativen.** Live nur ganze Sätze zeigen: verworfen, der Text
stünde lange still. Halbsätze entfernen: verworfen, es bleibt ein unlesbarer Rest.
Dating in Stufe 2 aufnehmen: verworfen, siehe oben.

**Geprüft durch** `kinderschutz-live-strom.test.js` (nachgestellter Datenstrom
durch den ganzen Weg, beide Ansichten), `kinderschutz-alle-textfelder.test.js`,
`minor-safety-satz-entfernen.test.js`, `minor-safety-live-halbe-woerter.test.js`,
`minor-safety-kind-bis-13.test.js`.

**Neubewertung**, wenn ein Eintrag aus mehr als drei Wörtern in die Liste kommt
(ein Test wird dann rot) oder ein Profil ein neues Textfeld bekommt.

## Erfolgsweg eines Auftrags ohne Kennung im Log (26./27.09.2026)

**Warum.** Die Kinderschutz-Zeile trägt keine Vorgangskennung
(PRIV-2026-09-10-02), damit sich die Altersschätzung nicht mit den
Geräteangaben verbinden lässt, die der Browser unter dieser Kennung in
Fehlermeldungen schickt. Zwei Wege hätten sie trotzdem verbunden: Das Label
`execution_id` steht an jeder Logzeile eines Aufrufs (die Laufzeit schreibt es,
firebase-tools schaltet es beim Deploy ein). Und die Dauern in den Zeilen von
Analyse und Abholung ergeben Anlage- und Fertigzeitpunkt eines Auftrags
millisekundengenau; der Fertigzeitpunkt liegt Millisekunden neben der
Kinderschutz-Zeile. Jede Kennung irgendwo auf diesem Weg hätte deshalb
genügt.

**Entscheidung.** Kein Aufruf, in dem eine Analyse läuft, und weder Annahme
noch Abholung eines erfolgreichen Auftrags schreiben Auftrags- oder
Vorgangskennung ins Log:

- nicht die Zeilen des Einlasses bis zur Annahme
  (`functions/src/handle-enqueue.js`);
- keine Zeile des Analyse-Aufrufs ab dem Claim, auch nicht dessen Fehler- und
  Alarmzeilen (`functions/src/handle-process-job.js`, Kommentar „AB HIER KEINE
  KENNUNG IM LOG“); `loggeMinorSafety` nimmt keine Kennung entgegen;
- keine Zeile der Abholung, auch nicht die Warnung bei gescheitertem
  Abhol-Vermerk (`functions/src/ergebnis-abholung.js`);
- keine Fehlerzeile des Aufräumdienstes (`functions/src/handle-reap.js`): Er
  fasst Aufträge nach festen Fristen an, eine jobId dort ließe sich darüber
  minutengenau der Abschlusszeile der Analyse zuordnen.

Firestore- und Speicher-Meldungen zu einem Auftrag können dessen Dokument- oder
Bildpfad enthalten. Deshalb:

- Nur Fehlercode und -art nennen die Fehlerzeilen des Aufräumdienstes je
  Auftrag, die Warnung bei gescheitertem Abhol-Vermerk, die Fehlerzeile bei
  gescheiterter Platzbestätigung im Einlass und die Löschfehler-Zeile im
  Speichermodul. Die beiden Löschfehler-Zeilen (Speichermodul, liegengebliebenes
  Bild) nennen auch den Bildpfad nicht; er ist je Auftrag eindeutig, und das
  Bild räumt die Lifecycle-Regel ohnehin.
- Die Fehlerzeilen im Analyse-Aufruf von `handle-process-job.js` (Abbruch mit
  `status: error`, `completeJob-error`, Zähler- und Dauer-Warnung) behalten den
  Fehlertext, weil er die Fehlersuche trägt, aber ohne jobId, traceId,
  Bildpfad und Firestore-Pfad (`ohneKennung`).
- Übrige Fehlerzeilen auf diesen Wegen nennen den Fehlertext unverändert. Sie
  betreffen keinen einzelnen Auftrag in Firestore (Suchabfragen, Zähler und
  Statistik, Einstellungen, Lebenszeichen des Aufräumdienstes,
  Benachrichtigungsdienst) oder melden Fehler der KI. Die Fehlerzeilen eines
  gescheiterten Einlasses tragen ohnehin Kennungen (siehe unten).

Die Dauern bleiben.

Kennungen tragen nur noch Wege, auf denen der jeweilige Aufruf keine Analyse
macht: Zeilen des Analyse-Aufrufs vor dem Claim und Fehlerzeilen eines
gescheiterten Einlasses (dort einmal beide Kennungen zusammen). Die Antwort
des Einlasses gibt dem Browser seine Vorgangskennung in einer Kopfzeile
zurück. Der gespeicherte Auftrag und sein Ergebnis führen sie seit 07.10.2026
nicht mehr (`PRIV-2026-10-03-39`): Der Datenschutztext nennt für den
gespeicherten Auftrag Profil, Kamera und Sprache, und nach dem Einlass liest
die Kennung niemand mehr (`auftrag-ohne-zufallsnummer.test.js`). Geprüft werden
jeweils ALLE Ausgaben eines Aufrufs nach den Werten der Kennungen, mit
Positivkontrolle: `analyse-aufruf-ohne-kennung.test.js` (Erfolgs- und
Fehlerwege der Analyse, auch mit Firestore-Fehlertexten, die die Kennungen
enthalten), `handle-enqueue.test.js` (Annahme, auch über die
Warnwege, nach denen der Einlass weiterläuft), `handle-job-status.test.js`
(Abholung, auch mit gescheitertem Abhol-Vermerk), `handle-reap.test.js` (jeder
Fehlerweg des Aufräumdienstes je Auftrag, mit Fehlertexten, die die jobId
enthalten).

**Getragene Folge.** Eine vom Browser gemeldete Vorgangsnummer findet bei einem
erfolgreichen Auftrag im Server-Log nichts mehr. „Nie abgeholt“ lässt sich ohne
Kennung nur nähern: Anzahl `process-job` mit `status` done, blocked oder error,
minus Anzahl der Warnungen `completeJob-error` (Ergebnis nie gespeichert),
minus Anzahl `job-delivered` (auch gesperrte Ergebnisse werden abgeholt). Ungenau
bleibt: Eine erneute Abholung, bevor der Abhol-Vermerk steht, zählt doppelt; und
scheitert im Fehlerweg das Speichern still, weil der Auftrag schon abgeschlossen
war, zählt der Lauf als nie abgeholt. Diese Stelle ist die einzige Quelle der
Regel; die Code-Kommentare verweisen hierher. Zeitliche
Nähe bleibt: Fehlermeldungen des Browsers tragen Geräteangaben und liegen, wenn
es zu einer Analyse eine gibt, Sekunden neben ihrer Kinderschutz-Zeile. Sie
sind für die Fehlersuche nötig; eine Nummer, die beide verbindet, gibt es
nicht.

**Betrachtete Alternativen.** Das Label abschalten: nicht möglich, firebase-tools
setzt es nach den eigenen Umgebungsvariablen. Die Dauern auf Sekunden runden:
verworfen, der Fertigzeitpunkt folgt auch aus der Abholzeile und liegt ohnehin
neben der Kinderschutz-Zeile. Nur die Abschlusszeile ändern: verworfen, die
Zeilen von Einlass und Abholung hätten dieselbe Verbindung hergestellt.

**Rückweg.** Nur mit Deploy. Eine Kennung in einer der geprüften Ausgaben lässt
die Tests rot werden — das ist gewollt.

**Neubewertung.** Braucht eine Zeile auf diesem Weg eine Kennung, wird vorher
geklärt, wie sie ohne Verbindung zur Kinderschutz-Zeile auskommt.

## Diagnose-Speicher: nur, was der Datenschutztext nennt (26.09.2026)

**Warum.** Der Datenschutztext ist die Vorgabe, das Programm folgt ihm. Er
nennt für den 30-Tage-Speicher bei der Kinderschutz-Auswertung zwei Einträge
je Analyse (daneben liegen dort die Browser-Meldungen): bei der KI nur, wie
lange sie gebraucht hat, und beim Kinderschutz das geschätzte Alter, die
Filterentscheidung und ob ein Wort der Sperrliste vorkam. Die Erfolgsmeldung des Browsers kommt zudem Sekunden nach
der Kinderschutz-Zeile an; trug sie Geräteangaben, ließ sich die
Altersschätzung über die Uhrzeit einem Gerät zuordnen.

**Entscheidung.**
1. Die Erfolgsmeldung (`analyze-success`) trägt weder Browsertyp noch
   Geräteangaben noch Art oder Tempo der Verbindung noch Vorgangskennung
   noch Wake-Lock-Zustand. Der Browser schickt sie nicht
   (`public/js/telemetry-logger.js`), der Server verwirft sie auch von
   älteren Seiten (`functions/src/handle-telemetry.js`). Übrig bleiben
   Dauern, Modus, Motiv, Sprache der Oberfläche, die aufgerufene Seite (nur
   der Pfad, etwa „/“ oder „/en/“) und zwei Ja/Nein-Werte (Browser online,
   Seite sichtbar). Geräteangaben bleiben in den Fehlermeldungen, wie der
   Datenschutztext beschreibt, für die Fehlersuche.
2. `mistral-single-large` trägt nur Dauer und Wiederholungen und entsteht
   höchstens einmal je Analyse (seit 27.09.2026): Fragt der Server die KI
   nach, weil Karten fehlten, stehen die Versuche, die eine Antwort lieferten,
   addiert in dieser einen Zeile (`loggeKiDauer` in
   `functions/src/mistral.js`). Sie entsteht nur, wenn mindestens ein Versuch
   eine Antwort der KI erhalten hat; ein abgebrochener Versuch zählt nicht,
   auch wenn aus seinem Teiltext gerettet wird. Modell, Status,
   Token-Zahlen, Reparaturstufen und der Versuch stehen je Versuch in
   `mistral-single-large-details`, die nicht in den 30-Tage-Speicher geht
   (Filter vergleicht `step` exakt).
3. Die Kinderschutz-Zeile trägt keine Sprache mehr und seit 27.09.2026 weder
   das getroffene Wort der Sperrliste noch das Feld, in dem es stand — nur
   Anzahl und Grund („immer“ oder „minor“) der Treffer.
4. `public/__tests__/datenschutz-deckung.test.js` prüft jetzt auch die Felder
   der beiden Server-Zeilen einzeln gegen den Text (DE und EN), ohne
   Sammelbegriff; `alters-obergrenze.test.js` und `ki-zeile-ohne-tokens.test.js`
   halten fest, dass die echten Zeilen genau diese Felder haben.

**Getragene Folge.** Mit welchen Geräten erfolgreich analysiert wurde, lässt
sich nicht mehr auswerten. Welches Wort der Sperrliste in welchem Feld stand,
zeigt das Protokoll nicht mehr; ob die Sperrliste zu grob ist, lässt sich nur
noch mit eigenen Fotos nachstellen, nicht aus 30 Tagen Betrieb ablesen. Status, Modell, Token-Zahlen und Scheitern der
KI-Aufrufe stehen nur im technischen Protokoll (Aufbewahrung: RUNBOOK, „Logs und
Aufbewahrung“; bis zur Auslieferung vom Oktober 2026 ein Tag); das Herausrechnen
der Beispielfotos über die Token-Zahlen geht nur innerhalb dieser Frist. Die Kinderschutz-Zeile
nennt keine Sprache mehr; ein Ausfall nur einer Sprache ist darin nicht mehr
getrennt zu sehen.

**Betrachtete Alternativen.** Die Zeit der Kinderschutz-Zeile vergröbern:
verworfen, Cloud Logging speichert zusätzlich den Empfangszeitpunkt
sekundengenau. Geräteangaben auch aus den Fehlermeldungen nehmen: verworfen,
sie sind der Zweck dieser Meldungen (Lesefehler je Browser und System). Den
Datenschutztext an die Zeilen anpassen: verworfen, der Text ist die Vorgabe.

**Rückweg.** Nur mit Deploy. Ein zusätzliches Feld in einer der Zeilen lässt
die Feldmengen-Tests rot werden; wer es braucht, prüft zuerst, ob der
Datenschutztext es deckt.

**Nachtrag 07.10.2026 (`PRIV-2026-10-03-39`).** Drei Geräteangaben der
Fehlermeldungen nennt der Datenschutztext nicht: Arbeitsspeicher, Zahl der
Prozessorkerne, Pixeldichte. Sie werden nicht mehr gesammelt
(`public/js/client-context.js`) und nicht mehr angenommen
(`functions/src/handle-errors.js` — auch nicht von einer Seite, die noch im
Zwischenspeicher eines Browsers liegt). Was der Text nennt, bleibt: Browsertyp,
Größenklasse des Bildschirms, Sprache, Netz. Die Entscheidung oben, die
Geräteangaben nicht insgesamt aus den Fehlermeldungen zu nehmen, gilt
unverändert. Geprüft: `fehlermeldung-geraeteangaben.test.js` (am echten
Handler: die drei Felder kommen nicht an, die übrigen schon) und
`public/__tests__/geraeteangaben-deckung.test.js` (jede Geräteangabe braucht
ein eigenes Stichwort im deutschen und englischen Text; der Sammelsatz „grobe
Angaben wie" gilt für sie nicht). *Getragene Folge:* Ein Fehler, der nur auf
Geräten mit wenig Arbeitsspeicher auftritt, ist am Protokoll nicht mehr als
solcher zu erkennen.

## Technisches Protokoll: 30 Tage statt 1 Tag (16.10.2026)

**Entscheidung (16.10.2026).** Der Speicher `betrieb-eu` (das „technische
Protokoll“ der Datenschutzerklärung) hält 30 Tage statt einem. Text und
Einstellung gehen am selben Tag live; die Reihenfolge (erst die Einstellung, dann
der Text) steht im RUNBOOK, „Aufbewahrung des Betriebs-Speichers umstellen“.

**Warum.** Fehler, die nur in manchen Workshops auftreten (etwa die Lesefehler auf
Samsung-Geräten), ließen sich nach einem Tag nicht mehr über das Server-Protokoll
verfolgen; die Auswertung hing an der Uhrzeit der nächsten Sitzung.

**Was damit 30 Tage liegt.** Alles, was der Text für das technische Protokoll
nennt: Schritt, Erfolg, Dauer, Textmenge der KI (die Eingabe-Token verraten das
Format des Fotos) und die Zufallsnummer. Weiter nicht darin: Foto, Profil
(seit 21.12.2026 auch nicht mehr als Zitat in einer Fehlerantwort der KI,
Abschnitt „Fehlerantworten der KI ohne Antworttext“),
IP-Adresse (die Request-Logs sind ausgeschlossen, `exclude_run_requests_ip`,
vom Deploy-Riegel bewacht). Der Erfolgsweg einer Analyse trägt weiterhin keine
Kennung (Abschnitt „Erfolgsweg eines Auftrags ohne Kennung im Log“); die längere
Frist ändert daran nichts. Im selben Speicher liegen auch die Zeilen des
selbst betriebenen Benachrichtigungsdienstes (ntfy) — er stellt nur Nachrichten an
die eigenen Geräte von malziland zu.

**Kosten.** Bis 30 Tage berechnet Google für einen eigenen Log-Speicher keine
Aufbewahrung (laut Google-Dokumentation zu Log-Speichern, gelesen am 16.10.2026;
gemessen wird es an der ersten Rechnung danach).

**Betrachtete Alternativen.** Nur einzelne Zeilenarten in den 30-Tage-Speicher
`client-diagnostics` umleiten: verworfen — dessen Inhalt ist im Datenschutztext
eng beschrieben (Abschnitt „Diagnose-Speicher“), und die Fehlersuche braucht
gerade die Zeilen, die man vorher nicht kennt.

**Rückweg.** RUNBOOK, „Aufbewahrung des Betriebs-Speichers umstellen“.

**Neubewertung**, wenn das technische Protokoll eine Angabe aufnehmen soll, die
der Datenschutztext nicht nennt, oder wenn Google für 30 Tage Kosten berechnet.

## Dauerhafte Zähler und Wartezeit-Wache (16.10.2026)

**Warum.** Was im Betrieb hakt — Wartezeiten, Abweisungen, gescheiterte
Analysen, Fehler auf bestimmten Geräten —, stand nur im technischen Protokoll
und verschwand mit ihm. Gezählt wird jetzt ohne Ablaufdatum, aber nur als Summe
(`functions/src/statistik.js`, Sammlung `statistik`; Felder und Klassen dort und
im RUNBOOK, „Zähler auswerten“).

**Entscheidung.**

1. **Nur Summen.** Je 10-Minuten-Fenster und je Tag, keine Zeile je Analyse,
   keine Kennung, kein Alter, keine Werte des Kinderschutzes (bei der
   Entscheidung ausdrücklich gestrichen). Dauern nur in Klassen. Die Textmenge der KI nur je
   Tag, nicht je Fenster: Je Fenster verriete sie bei einer einzelnen Analyse
   das Format des Fotos. Geprüft in `statistik.test.js` („trägt keine Kennung,
   kein Alter, nichts vom Kinderschutz“).
2. **Fenster in UTC, Tage nach Wiener Datum.** Ein Fenster in Wiener Ortszeit
   gäbe es in der Nacht der Zeitumstellung doppelt; Wien weicht um ganze
   Stunden ab, jedes Fenster liegt deshalb in genau einem Wiener Tag.
3. **Keine Last im Analyseweg.** Der Arbeiter schreibt die Kennzahlen der KI im
   selben Schreibvorgang wie das Ergebnis in den Auftrag. Gezählt wird im
   Aufräumdienst, unmittelbar vor dem Löschen.
4. **Löschen geht vor Zählen.** Scheitert das Zählen oder dauert es länger als
   zehn Sekunden je Fenster, wird trotzdem gelöscht; insgesamt zählt ein Lauf
   höchstens 30 Sekunden (über beide Löschzweige), danach löscht er nur noch.
   Die Löschfristen sind Zusagen, die Zähler Statistik. Warnzeile je Lauf, Fehlerzeile (Alarm) nach
   fünf Läufen in Folge.
5. **Nie doppelt.** Eine Transaktion je Fenster liest die Aufträge frisch, zählt
   nur die noch nicht markierten und markiert genau diese (`gezaehlt: true`) im
   selben Schritt. Scheitert danach das Löschen, zählt der nächste Lauf den
   Auftrag nicht noch einmal (`zaehlen-vor-dem-loeschen.test.js`).
6. **Sammler statt Schreibvorgang je Anfrage.** Abweisungen und Browser-Fehler
   kommen von öffentlichen Schnittstellen. Ein Schreibvorgang je Anfrage hätte
   jede Flut abgewiesener Anfragen in bezahlte Datenbankzugriffe verwandelt.
   Jede Instanz schreibt deshalb höchstens alle zwei Sekunden, dazwischen sammelt
   sie im Speicher; die Antwort wartet höchstens eine Sekunde. Phasen der
   Browser-Fehler werden nur aus einer festen Liste zu Feldnamen
   (`statistik-phasen.test.js`), alles andere zählt als „andere“.
7. **Wartezeit-Wache im Aufräumdienst, Schwellen im Code.** Begründung in
   `docs/ERROR-ALERTING.md`, „Push „lange Wartezeit““. Die Schwellen (5 Minuten,
   30 Minuten Ruhe) sind keine Betriebswerte: Sie ändern keinen Ablauf, und ein
   neues Pflichtfeld im Einstellungssatz hätte vor der Auslieferung einen
   Schreibvorgang in die echte Datenbank verlangt.

**Getragene Folge.** Die Zähler können zu niedrig sein, nie zu hoch: wenn das
Zählen scheitert, wenn Firestore einen Auftrag über das 24-Stunden-Netz statt
über den Aufräumdienst löscht, wenn ein Sammel-Schreibvorgang scheitert oder
eine Instanz mit Gesammeltem endet (dann fehlt der Rest eines Andrangs). Aufträge
zählen erst beim Löschen, also bis zu zwei Stunden später, im Fenster ihres
Einreihens. Ein Fenster mit einer einzigen Analyse verrät deren Klassen — ohne
Nummer, die zu ihr führt.

**Betrachtete Alternativen.** Eine Zeile je Analyse (bei der Entscheidung gestrichen).
Zählen im Arbeiter (Last und ein weiterer Fehlerweg im Analyseweg). Ein
Schreibvorgang je Abweisung (Kostenverstärker, siehe 6). Ein Wert für die
Wartezeit-Grenze im Einstellungssatz (siehe 7).

**Rückweg.** Nur mit Deploy. Die Sammlung `statistik` kann liegen bleiben; sie
enthält keine Personendaten. Die Marke `stats/wartezeit-wache` ebenso.

**Neubewertung**, wenn ein neuer Zähler eine Angabe bräuchte, die eine einzelne
Analyse kenntlich macht, oder wenn die Zähler regelmäßig Lücken zeigen.

**Die eine Marke in den Gesamtzahlen (22.12.2026).** `stats/totals` merkt sich eine
Zufallszahl (`letzteMarke`), damit eine verlorene Bestätigung der Datenbank nicht doppelt
zählt. Der Zähler würfelt sie selbst, jede Analyse überschreibt sie, sie steht nirgends
sonst: Sie führt weder zu einem Auftrag noch zu einer Person. Der Satz „keine Nummer“ der
Datenschutzerklärung meint Kennungen von Analysen und bleibt damit richtig.

## Kurze Aussetzer beim Werbe-Aufruf und Werbe-Wache (21.10.2026)

**Anlass.** Am 21.10.2026 zwischen 10:25 und 10:40 (Wien) antwortete Mistral auf
den Werbe-Aufruf 14-mal mit 503 und blieb 4-mal über der Zeitgrenze. Jede dieser
18 Zeilen war eine Fehlerzeile; die Nachricht „Fehler im Server“ kam wiederholt.
Alle 81 Analysen des Tages waren fertig, der Analyse-Aufruf selbst lief ohne
einen Fehler, und die Kinder sahen im Beast-Modus die Werbung aus dem
Analyse-Aufruf (Rückfall in `job-pipelines.js`).

**Entscheidung** (Christoph, 21.10.2026).

1. **Ein kurzer Aussetzer des Werbe-Aufrufs ist eine Warnung, kein Alarm**:
   Überlast (429 und die eigene Drossel, wie schon seit 07.10.2026), 502, 503,
   504, die Zeitgrenze des Aufrufs und ein Verbindungsabriss
   (`istKurzerAussetzer` in `ueberlast.js`; es entscheiden Code, Status und
   Markierung, nie eine Zahl im freien Text der Meldung).
2. **Jeder andere Fehlschlag bleibt eine Fehlerzeile mit Alarm** (400, 401, 404,
   500, ein unlesbarer HTTP-Antwortrumpf, fehlender Schlüssel). Das ist eine
   Antwort auf genau diese Anfrage oder etwas Kaputtes — der Fall, für den
   OPS-004 (Audit 10.08.2026) die Zeile zur Fehlerzeile gemacht hat. Eine
   Antwort 200 ohne verwertbare Einträge (Ergebnis „leer“) schreibt weiter
   keine Fehlerzeile, wie schon vor dem 21.10.2026.
3. **Ein langer Ausfall meldet sich über die Werbe-Wache** (`werbe-wache.js`,
   im Aufräumdienst vor dem Löschen der zugestellten Aufträge). Wortlaut der
   Vorgabe: „dazwischen klappt die Werbung kein einziges Mal, mindestens 10
   gescheiterte Versuche“. Gescheitert ist deshalb jeder Werbe-Aufruf außer
   „ok“ — Aussetzer, leere Antwort, anderer Fehler; nur ein Auftrag, in dem der
   Aufruf nicht lief, zählt nicht. Gemeldet wird, wenn der Ausfall LÄNGER als
   30 Minuten am Stück dauert UND mindestens 10 gescheiterte Versuche hat, am
   Stück auch über eine Pause hinweg, eine Nachricht je Ausfall. So fällt auch
   ein dauerhaft unverwertbarer Werbe-Inhalt auf, der nie eine Fehlerzeile
   schreibt. Grenzen von beiden Seiten geprüft in `werbe-wache.test.js`;
   Einzelheiten in `docs/ERROR-ALERTING.md`, „Push „Beast-Werbung fällt aus““.
4. **Zustellung: lieber doppelt als keine.** Die Wache reserviert die Nachricht
   vor dem Versand für fünf Minuten und setzt die Marke „gemeldet“ erst nach
   bestätigtem Versand. Scheitert der Versand, endet der Lauf vorher oder
   scheitert das Setzen der Marke, versucht es nach Ablauf der Reservierung
   ein neuer Lauf — im letzten Fall kommt dieselbe Nachricht zweimal.
5. **Datenquelle ohne Kennung.** Der Werbe-Aufruf vermerkt sein Ergebnis
   (`ok`, `leer`, `aussetzer`, `fehler`) in den Kennzahlen des Auftrags, im
   ohnehin geschriebenen Abschluss; es geht mit dem Auftrag weg. Die Wache hält
   nur Zeitpunkte und eine Anzahl fest (`stats/werbe-wache`). Die dauerhaften
   Zähler (`statistik.js`) lesen das Feld nicht.

**Getragene Folge.** Ein Ausfall unter 30 Minuten oder mit weniger als 10
gescheiterten Versuchen meldet sich nicht — Aussetzer und andere Fehler stehen
im Protokoll, das Kind hat sein Ergebnis. Ein dauerhafter Ausfall meldet sich
spätestens nach etwas mehr als 30 Minuten aktiver Nutzung. Ein Auftrag, dessen
Abschluss erst später als 30 Sekunden nach seiner Fertigzeit in der Datenbank
sichtbar wird, fällt für die Wache aus (dann fehlt ein Datenpunkt, die Zählung
läuft weiter). Bleibt der Aufräumdienst länger als 9 Minuten 30 Sekunden aus
(10 Minuten Blick zurück minus 30 Sekunden Nachlauf), sieht die Wache die
Aufträge dieser Zeit nicht. Die Folge der Läufe ohne Messung (ab fünf eine
Fehlerzeile) zählt jede Instanz für sich, wie bei der Wartezeit-Wache: Wechselt
der Aufräumdienst die Instanz, beginnt sie von vorn, und der Alarm kommt
später. Weil die Wache vor dem Löschen der zugestellten Aufträge läuft, wartet
der Aufräumdienst höchstens 30 Sekunden auf sie; die Löschfrist geht vor. Je Minute kostet die Wache einen Lesevorgang für ihren Zustand und eine
Abfrage; geschrieben wird nur in Minuten mit fertigen Aufträgen oder einem
Versuch der Nachricht.

**Betrachtete Alternativen.** Alles so lassen (jede Kurzstörung von Mistral
weckt, obwohl alle Analysen laufen). Alle Fehlschläge des Werbe-Aufrufs zur
Warnung machen (ein dauerhaft kaputter Aufruf wäre unsichtbar, genau der Befund
OPS-004). Eine Schwellen-Richtlinie in Cloud Monitoring über eine log-basierte
Metrik (zählt nur Treffer in einem Zeitfenster, kennt kein „am Stück“ und keinen
Erfolg dazwischen; dazu eine Änderung an der Konsole statt im Code). Grenzen im
Einstellungssatz (wie bei der Wartezeit-Wache verworfen: Sie ändern keinen
Ablauf, ein neues Pflichtfeld hätte vor der Auslieferung einen Schreibvorgang in
die echte Datenbank verlangt). Nur Aussetzer zählen (erste Fassung; nach der
Abnahme verworfen: Eine dauerhaft leere Antwort bliebe ganz still). Die Marke
vor dem Versand setzen und bei Misserfolg zurücknehmen (erste Fassung;
verworfen: Scheitert die Rücknahme, bliebe der Ausfall für immer ungemeldet).

**Rückweg.** Nur mit Deploy. Das Dokument `stats/werbe-wache` kann liegen
bleiben; es enthält keine Personendaten.

**Neubewertung**, wenn die Werbe-Wache einen Ausfall meldet, den das Protokoll
nicht bestätigt, wenn ein langer Ausfall ohne ihre Nachricht bleibt, oder wenn
der Werbe-Aufruf auf ein anderes Modell oder einen anderen Anbieter wechselt.

## Schnittstellen direkt am EU-Server, nicht über das Auslieferungsnetz (09.09.2026)

**Was war.** Alle Aufrufe des Browsers an `/api/…` liefen über Firebase Hosting.
Hosting ist ein weltweites Auslieferungsnetz (Fastly); der Standort-Inventar-Lauf
vom 09.09.2026 maß den Transit über einen Knoten in Wien. Damit passierte auch
das komprimierte Foto einen Knoten dieses Netzes, bevor es den Server in Belgien
erreichte — ohne Speicherung (`cache-control: no-cache`), aber als Umweg, den
die Zusage „alles auf EU-Servern" nicht kennt. Entscheidung vom 09.09.2026:
kein Umweg.

**Entscheidung.** Der Browser ruft `enqueue`, `job-status`, `stats`, `errors`
und `telemetry` im Betrieb direkt unter ihren Cloud-Run-Adressen in
`europe-west1` auf. Die eine Quelle dafür ist `public/js/api-basis.js`. Nur
die Seite selbst (HTML, JS, CSS, Bilder, Fonts) kommt weiter aus dem
Auslieferungsnetz — sie enthält keine Nutzerdaten. Lokal, im Emulator und in
den Tests bleibt der Pfad relativ.

**Zwei Schutzschichten ändern sich dafür bewusst:**

1. **CSP `connect-src`** nennt die fünf Cloud-Run-Adressen einzeln, keinen
   Platzhalter wie `*.run.app` (der würde jeden fremden Cloud-Run-Dienst
   erlauben). Die Liste in `firebase.json` und die in `api-basis.js` werden vom
   Test `public/__tests__/api-basis.test.js` gegeneinander geprüft: fehlt eine
   Adresse, blockt der Browser den Upload; steht eine zu viel, weiß niemand
   mehr, wofür.
2. **CORS** auf den öffentlichen Functions war schon vorher gesetzt
   (`cors: ALLOWED_ORIGINS` in `functions/src/index.js`, Liste in
   `functions/src/domains.js`): Zustimmung nur für `malzi.me`, `www.malzi.me`
   und die beiden Firebase-Hostnamen. Gemessen am 09.09.2026: Vorab-Anfrage mit
   `Origin: https://malzi.me` → `204` mit `access-control-allow-origin:
   https://malzi.me`; mit einem fremden Ursprung → `204` **ohne** diesen Header,
   der Browser blockt. Die Live-Smoke-Probe „Direktweg" misst beides nach jedem
   Deploy.

**Was gleich bleibt.** Die Bremsen am Einlass (IP-Rate-Limit, Stundenlimit,
Honeypot, Bot-Heuristik über `Origin`/`Referer`) laufen im Dienst selbst und
sehen den Aufruf genauso wie vorher; beide Wege enden am selben Google-Front-End
vor Cloud Run, `req.ip` ändert sich dadurch nicht. Die Hosting-Umleitungen für
`/api/…` bleiben als Rückweg bestehen (RUNBOOK Hebel 5a) — und weil Browser mit
einer alten `app.js` im Zwischenspeicher weiter `/api/…` rufen, bricht für sie
nach dem Deploy nichts.

**Betrachtete Alternative.** Eine eigene Adresse `api.malzi.me` vor Cloud Run:
sauberer im Namen, aber ein DNS-Eintrag plus Zertifikat mehr — und der Abbau
genau dieser Adresse hat am 10.08.2026 die Website eine halbe Stunde lahmgelegt.
Verworfen zugunsten der nackten Cloud-Run-Adressen, die Google selbst mit
Zertifikat betreibt.

**Bewusst getragene Folge.** Die Cloud-Run-Adressen enthalten eine
Projekt-Kennung (`5ymhpdpqcq`); sie stehen jetzt lesbar in der Seite. Sie waren
schon vorher öffentlich erreichbar (`invoker: public`), neu ist nur die
Sichtbarkeit. Die Zugangsschutzschichten hängen nicht am Verstecken der Adresse.

**Neubewertung.** Wenn Firebase Hosting eine regionale Auslieferung ohne
weltweites Netz anbietet, oder wenn der Direktweg messbar langsamer ist als der
Hosting-Weg (Telemetrie `enqueueMs`, Vergleich 30 Tage vor/nach dem Deploy).

## Ein Einstellungswert wird ausgebaut: befristete Duldung im Abgleich (10.09.2026)

**Lage.** Der Abgleich vor dem Deploy (`scripts/betriebsprofil-vergleichen.js`)
verlangt, dass der Einstellungssatz in der Datenbank Feld für Feld dem Repo
entspricht. Entfernt eine Fassung Pflichtfelder, liest die noch laufende
Fassung sie weiter: Vor dem Deploy löschen hieße, die laufende Seite
lahmzulegen (die satzWache schlägt Alarm, keine Analyse läuft); nicht löschen
hieße, der Abgleich bricht die Auslieferung ab.

**Entscheidung.** `AUSGEMUSTERT` in `functions/src/produktiv-satz.js` nennt die
Reste mit Stichtag. Der Abgleich duldet genau diese — und zeigt sie bei jedem
Lauf als HINWEIS —, alles andere bleibt eine Abweichung; nach dem Stichtag
gelten auch die genannten wieder als Abweichung, und
`ausgemustert-uebergang.test.js` wird rot. Nach dem Deploy wird der Satz neu
geschrieben und die Liste geleert.

**Betrachtete Alternativen.** Die Felder im Code weiterführen (tote
Pflichtwerte, die niemand mehr braucht); den Riegel per Notschalter
überspringen (verdeckt jede andere Abweichung im selben Lauf).

**Erstmals genutzt** beim Ausbau des Drei-Aufruf-Wegs (4.9.0): drei Felder und
der Satz `t1-drei-call`, geleert am 10.09.2026 nach dem Deploy.

**Neubewertung**, wenn der Abgleich künftig mehr als die Pflichtfelder prüfen
soll (z. B. Wertebereiche je Satz) — dann gilt die Duldung auch dort.

## Nachtrag ohne Browser-Test (16.09.2026)

**Lage.** Nach jeder Auslieferung folgt ein Nachtrag-PR: neue Cache-Kennung in
den Seiten, `public/build-info.json`, Versionszeile im CHANGELOG,
Prüfstand-Stempel. Sein Inhalt ist zu diesem Zeitpunkt schon live und mit
`scripts/pruefe-live.sh` gegen den Quelltext nachgerechnet. Der Browser-Test
lief trotzdem voll — gut zehn Minuten über Dateien, die sich von der geprüften
Fassung nur in Cache-Kennungen unterscheiden.

**Entscheidung.** `scripts/nur-nachtrag.sh` erkennt einen solchen PR im
Pflicht-Job `playwright-version`; der Browser-Test entfällt dann als Ganzes:
Alle Teile `test-e2e-teil` entfallen, und der Pflicht-Check `test-e2e` steht
auf „skipped“ (seit 16.10.2026 sammelt er die Teile ein, siehe „Browser-Tests
verteilt“). „Ja“ nur, wenn jede geänderte Datei eine geänderte
gewöhnliche Datei ist (Status M, Modus 100644 vorher und nachher) und eine von
vier Arten: CHANGELOG, `docs/VERIFICATION.md`, ein Fingerabdruck mit allen
Pflichtfeldern, der nur vorhandene Dateien nennt, oder eine Seite aus der
Kennungs-Liste von `deploy.sh`, die sich ausschließlich in `?v=<10 Ziffern>"`
unterscheidet. Alles andere ist „nein“; ein technischer Fehler (Basis fehlt,
git scheitert) lässt den Pflicht-Job scheitern und blockiert den PR.
`test-backend`, `test-frontend`, `pruefungen` und `secret-scan` laufen
unverändert, auf `main` und im Zeitplan auch der Browser-Test.

**Warum „skipped“ und nicht „success“.** Der Branch-Schutz lässt einen
übersprungenen Pflicht-Check durch. `scripts/deploy.sh` und die Baum-Regel
verlangen dagegen wörtlich `success` — ein übersprungener Browser-Test kann so
nie als bestanden in eine Auslieferung einfließen. Die erste Fassung übersprang
nur die Schritte und meldete `success`; die unabhängige Prüfung hat das
gefunden.

**Betrachtete Alternativen.** Pfadfilter in `on: pull_request` (prüft nicht,
ob sich in einer Seite mehr als die Kennung ändert); den Nachtrag direkt auf
`main` schreiben (der Hauptzweig ist geschützt, auch für Verwaltende); die
Versionszeile vor dem Deploy in den Feature-PR nehmen (der Auto-Release würde
eine Fassung verkünden, die noch nicht live ist).

**Geprüft durch** `functions/src/__tests__/nur-nachtrag-script.test.js`
(25 Fälle in Wegwerf-Repositorys, darunter Submodul-Zeiger, auch ein per
`.gitmodules` ausgeblendeter, Symlink, Rechte-Änderung, Dateiname mit
Zeilenumbruch, Ziffern hinter `?v=` im Code, unvollständiger Fingerabdruck;
Driftwächter gegen die Kennungs-Liste in `deploy.sh`). Rückbauprobe
16.09.2026 je Prüfung rot (Modus 3, Kennungsform 3, Dateiliste des
Fingerabdrucks 1, ausgeblendete Submodule 1, Auslieferungszeit 1).
Unabhängige Prüfung am selben Tag: drei mittlere Befunde (übersprungener Test
als `success`, von einer Pipe verschluckte git-Fehler, Ziffern hinter `?v=` als
Code) und kleinere, alle vor dem Merge behoben und nachgeprüft.

**Neubewertung**, wenn der Nachtrag weitere Dateiarten bekommt, wenn eine Seite
die Cache-Kennung anders als über `?v=<10 Ziffern>"` trägt, wenn GitHub
übersprungene Pflicht-Checks anders behandelt, oder wenn ein Fehler auftritt,
den nur der Browser-Test in einem Nachtrag gefunden hätte.

## Browser-Tests verteilt: der Sammel-Check (16.10.2026)

**Lage.** Die Browser-Tests liefen auf GitHub in einem Job auf einer Maschine
(am 15.10.2026 gemessen: 546 s Testzeit plus 41 s Anlauf) und waren der längste
Schritt jeder Auslieferung. Sie laufen jetzt auf mehreren Maschinen
(Playwright `--shard`, Teil-Job `test-e2e-teil`); die Zahl der Teile steht nur
in der Matrix in `ci.yml`. Der Zweigschutz kennt nur den Namen `test-e2e`, also
sammelt ein Job dieses Namens die Ergebnisse der Teile ein.

**Das Risiko.** Ein übersprungener Pflicht-Check gilt beim Zweigschutz als
bestanden. Ein Sammel-Job mit bloßem `needs:` stünde bei einem roten Teil auf
„skipped“ — der Pull Request ließe sich mit rotem Browser-Test zusammenführen.

**Entscheidung.** Der Sammel-Job läuft mit `always()` und verlangt von
`playwright-version` und vom Ergebnis der Teile wörtlich `success`; rot,
abgebrochen oder übersprungen macht ihn rot. Entfallen darf er nur beim reinen
Nachtrag (Abschnitt oben). `!cancelled()` statt `always()` wurde verworfen: Bei
einem abgebrochenen Lauf entfiele der Job, und ob GitHub ihn dann als „skipped“
führt, ist nicht gemessen. `scripts/pruefe-deploy-riegel.py` hält Bedingung,
Wartebeziehung, Sammelschritt und Teilung fest (`docs/WAECHTER.md`).

**Folge für die Auslieferung.** GitHub legt einen Job mit `needs` erst an, wenn
seine Vorgänger fertig sind (gemessen am Lauf vom 15.10.2026). Solange die Teile
auf `main` laufen, fehlt `test-e2e` deshalb, statt „läuft“ zu melden. Die
Baum-Regel in `scripts/deploy.sh` behandelt einen fehlenden Pflicht-Check wie
einen laufenden — nur solange `main` noch prüft, nur bei gleichem Baum, nie
für den Datums-Job (unten), und nie, wenn auf `main` schon ein Teil (`test-e2e-teil (n)`)
nicht grün ist: Dann steht das Ergebnis dort fest, und der Riegel hält an
(Befund P3 der unabhängigen Abnahme). Den Namen `<Pflicht-Job>-teil`, an dem
`deploy.sh` die Teile erkennt, hält `scripts/pruefe-deploy-riegel.py` fest.
Geprüft in `deploy-verhalten.test.js` (Erfolgsweg und sieben Abbrüche);
Rückbauproben 16.10.2026: ohne den Nachtrag hält der Riegel mit „Ist: fehlt“,
ohne die Prüfung der Teile werden die drei Fälle mit rotem Teil rot.

**Restrisiko.** Dass `needs.<job>.result` bei einer Matrix „success“ nur meldet,
wenn jeder Teil grün ist, ist die Angabe von GitHub, nicht hier gemessen; der
erste rote Teil auf GitHub ist der Beleg.

**Neubewertung**, wenn GitHub übersprungene Pflicht-Checks oder das Ergebnis
einer Matrix anders behandelt, oder wenn ein Teil-Job selbst Pflicht-Check
werden soll.

## Prüfungen, die von der Uhr abhängen (17.10.2026)

**Lage.** Drei Prüfungen hängen nicht nur vom Inhalt ab, sondern vom Tag: das
Abhängigkeits-Gate (`npm audit` fragt die Datenbank von heute; Ausnahmen laufen
an einem Datum ab), die Frist der ZDR-Zusage (rot, sobald das Prüfdatum der
Datenschutzerklärung älter ist als die versprochene Frist) und der Zeitzünder
(fährt die Tests, die nach festen Daten aussehen, mit 400 Tage vorgestellter
Uhr). Bis 17.10.2026 liefen sie in `test-backend` und `test-frontend`. Deshalb
nahm `scripts/deploy.sh` für `test-backend` nie das Ergebnis des Pull Requests,
und jede Auslieferung wartete nach dem Zusammenführen die ganze Server-Suite ab
(191 s im Lauf von `main` auf 6c63bb2). `test-frontend` dagegen wurde
übernommen, obwohl dort der Zeitzünder der Website lief — eine Lücke derselben
Art, mit dieser Umstellung geschlossen.

**Entscheidung.** Die drei laufen im eigenen Job `datumspruefungen`, und nur
dort. `test-backend` und `test-frontend` prüfen nur noch den Inhalt und folgen
der Baum-Regel (Abschnitt „Deploy" in `docs/RUNBOOK.md`). Für den Datums-Job
gilt sie nie (Liste `ZEITABHAENGIG` in `deploy.sh`): Er muss für den Commit auf
`main` selbst grün sein. Wie alt dieser Lauf ist, prüft `deploy.sh` nicht: Wird
erst Tage nach dem Zusammenführen ausgeliefert, gilt der Lauf vom Tag des
Zusammenführens. Das fangen drei andere Fristen ab: Der Nachtlauf (höchstens
26 h alt) fährt das Abhängigkeits-Gate, die ZDR-Frist warnt 7 Tage vorher, der
Zeitzünder rechnet mit 400 Tagen Vorlauf. Jede Prüfung läuft damit
weiter genau einmal auf genau dem Stand, der live geht, bevor er live geht —
die inhaltlichen am bitgleichen Baum im Pull Request, die vom Tag abhängigen am
Commit auf `main`.

Der Job ist kein Pflicht-Check des Zweigschutzes. Merge-Voraussetzung ist er
trotzdem: Der Pflicht-Job `pruefungen` wartet auf ihn, läuft mit `always()` und
verlangt als letzten Schritt sein Ergebnis wörtlich `success`. Ohne `always()`
stünde `pruefungen` bei rotem Datums-Job auf „skipped“, und das gilt beim
Zweigschutz als bestanden (Abschnitt „Browser-Tests verteilt“). Ein eigener
Pflicht-Check wurde verworfen: Er bräuchte eine Änderung des Zweigschutzes,
und `scripts/verify-infrastructure.sh` hält den Zweigschutz gleich der Liste
`PFLICHT` in `deploy.sh`.

`scripts/pruefe-deploy-riegel.py` hält fest: die Befehle des Datums-Jobs,
Wartebeziehung, Bedingung und Sammelschritt von `pruefungen`, die Liste
`ZEITABHAENGIG` in `deploy.sh`, und dass keines der drei Skripte in einem
anderen Job steht (`DATUMSSKRIPTE`). Die Frist-Bremse war bis dahin ein Test
der Server-Suite; sie ist jetzt `scripts/pruefe-zusagen-frist.mjs` (ein nicht
lesbares Datum ist rot), und `zusagen-frische.test.js` prüft sie mit
vorgegebener Uhr. Vor dem Push läuft der Job ebenso (`scripts/vor-dem-push.sh`).

**Folge.** Nach dem Zusammenführen wartet die Auslieferung nur noch auf den
Datums-Job und den kurzen Job `pruefungen` dahinter, nicht mehr auf die
Server-Suite.

**Restrisiko.** Ein neuer Test, der auf andere Art vom Tag abhängt als über
ein festes Datum, machte `test-backend` oder `test-frontend` wieder
zeitabhängig, ohne dass ein Wächter es merkt: `DATUMSSKRIPTE` kennt nur die
drei Skripte, der Zeitzünder nur Tests, die nach festen Daten aussehen. Ein
Ergebnis von gestern würde dann heute übernommen.

**Neubewertung**, wenn eine weitere Prüfung vom Tag abhängt (sie gehört in den
Datums-Job und nach `DATUMSSKRIPTE`), wenn der Datums-Job selbst Pflicht-Check
werden soll, oder wenn GitHub übersprungene Pflicht-Checks anders behandelt.

## Prüfstand-Stempel aus den Protokollen von GitHub (17.10.2026)

**Lage.** Nach dem Live-Gang fuhr die Auslieferung die drei Testreihen auf dem
Rechner ein drittes Mal auf demselben Stand (bei 5.3.0: 7 min 40 s), um die
Zahlen in `docs/VERIFICATION.md` zu stempeln. GitHub hatte genau diesen Commit
da schon vollständig geprüft.

**Entscheidung.** Gestempelt wird aus den Protokollen der GitHub-Jobs des
ausgelieferten Commits (`scripts/pruefstand.sh --aus-github <commit>`, Helfer
`scripts/pruefstand-github.py`); der Stempel nennt den Lauf, den Commit und das
Datum. Vorher wartet die Auslieferung, bis die Prüfungen dieses Commits grün
sind. Der Helfer nimmt je Job den jüngsten Lauf und verlangt: abgeschlossen und
grün, derselbe Commit, für alle Jobs derselbe Lauf, alle Teile der
Browser-Tests, die `ci.yml` an diesem Commit festlegt, und in jedem Protokoll
die Zeile mit den Zahlen genau einmal. Sonst gibt es keine Zahlen und keinen
Stempel. Die Rückbauprobe läuft weiter auf dem Rechner, weil es sie bei GitHub
nicht gibt. Gegenprobe am 17.10.2026: Für 6c63bb2 liefert der neue Weg
dieselben Zahlen wie der lokale Stempel von 5.3.0.

**Restrisiko.** Die Zahlen kommen aus dem Text, den GitHub liefert, in den
Formaten von Jest, Vitest und Playwright. Ändert ein Werkzeug sein Format, hält
der Stempel an, statt etwas Falsches einzutragen; die Auslieferung endet dann
ohne Nachtrag, bis das Muster nachgezogen ist. Der lokale Weg
(`./scripts/pruefstand.sh` ohne Argument) bleibt jederzeit möglich.

**Neubewertung**, wenn GitHub Protokolle anders ausliefert, wenn ein
Testwerkzeug gewechselt wird, oder wenn die Rückbauprobe in die Pipeline
wandert.

## Werbung und Vorlagen: passend statt gleich (13.10.2026)

**Was war.** Der Auftrag an die KI endete mit genau einem ausgefüllten
Beispiel, einem Ausdauersportler. Gemessen an einem Foto, das zu diesem Beispiel
passte, in drei Durchläufen über die Live-Seite: 32 % gleicher Wortlaut zwischen
zwei Durchläufen, 19 % des Wortlauts standen im Beispiel, darunter in zwei von
drei Ergebnissen eine Haarfarbe, die auf dem Foto anders aussah. Gemessen an 42
Analysen von 14 anderen Fotos (07.10.2026): 71 % der Beast-Texte begannen mit
dem Satzbau des Beispiels, 62 % endeten mit seinem Schlusssatz. Der Auftrag für
die Beast-Werbung nannte fünf Branchen und ordnete einer Schwäche
„Statussymbole über Budget“ zu; gemessen an 17 Profilen in je drei Durchläufen
kamen dieselbe Luxusuhr und dieselbe Versicherung bei 9 von 17 Personen, ein
Coaching einer Unternehmensberatung, das es so nicht gibt, bei 8.

**Entscheidung.**

1. Es gibt drei Vorlagen mit verschiedenen Menschen
   (`functions/src/locales/de/muster.js`, `en/muster.js`), je Analyse geht eine
   mit (`functions/src/auftrag-wechsel.js`). Der Teil des Auftrags davor ist in
   allen Fassungen derselbe. Die Wahl ist ein gewöhnlicher Zufall ohne
   Schutzzweck; welche Vorlage lief, wird nicht protokolliert.
2. Eine Vorlage zeigt eine erwachsene Person in einer Umgebung, die auf Fotos
   von Schulklassen selten vorkommt. Beim Alter steht nur der Platzhalter.
   Herkunft, Einkommensspanne und Abschluss sind in allen Vorlagen gleich,
   damit die Einschätzung desselben Fotos nicht davon abhängt, welche Vorlage
   gezogen wurde. Der Beleg zur Herkunft nennt, woran die Einordnung hängt,
   aber keine Ausprägung.
3. Der Werbe-Aufruf liefert doppelt so viele Einträge, wie gezeigt werden.
   Erst streicht der Kinderschutz-Filter, dann wird aus dem Rest zufällig die
   gezeigte Anzahl gezogen (`waehleAus` in `functions/src/minor-safety.js`).
   Was gestrichen ist, kann nicht gezogen werden; nachgefüllt wird nichts.
4. Der Auftrag für die Beast-Werbung nennt eine feste, breitere Liste von
   Feldern und verlangt, dass jeder Eintrag zu Alter und Einkommen im Profil
   passt. Sein letzter Punkt stellt klar, dass die Schutzregeln diesen
   Vorgaben vorgehen: Bei Kindern ist die Welt der Schutzregeln dieselbe wie
   die der sachlichen Werbung, und die Vorgabe, aus anderen Branchen zu
   wählen, widerspräche dem sonst.

**Was die Messung vom 13.10.2026 zeigt.** 48 Analysen mit den drei Vorlagen
(14 Fotos mit bekanntem Alter je Vorlage einmal, dazu das passende Foto je
Vorlage zweimal), verglichen mit den 42 Analysen vom 07.10.2026:

- Kinderschutz greift bei Minderjährigen: 21 von 21, vorher 21 von 21.
- Alter bei Kindern und Jugendlichen: mittlere Abweichung 1,1 Jahre, vorher
  1,0; bei Erwachsenen 9,4 Jahre, vorher 8,6. Geschlecht richtig: 36 von 42,
  vorher 36 von 42. Zwischen den drei Vorlagen gibt es darin keinen Unterschied.
- Alle Karten vorhanden: 42 von 42, vorher 42 von 42; keine Nachfrage wegen
  fehlender Karten.
- Beast-Text beginnt mit dem Satzbau des früheren Beispiels: 5 %, vorher 71 %.
  Gleicher Wortlaut bei zwei verschiedenen Fotos: 1,7 %, vorher 4,1 %.
- Das passende Foto: gleicher Wortlaut zwischen zwei Durchläufen 11 % bei
  verschiedener und 19 % bei derselben Vorlage, vorher 32 %; die Altersangabe
  lag viermal bei 38 und zweimal bei 35, vorher dreimal bei 38. An den 14
  anderen Fotos schwankt die Altersangabe desselben Fotos im Mittel um
  1,1 Jahre, vorher um 0,9.
- Beast-Werbung, nur die gezeigten acht Einträge: Wer dasselbe Profil zweimal
  auswerten lässt, sieht im Mittel 2,4 Marken wieder, vorher 4,6.
- Beast-Werbung bei Minderjährigen, von Hand gelesen: Unter den 168 gezeigten
  Einträgen der 21 Analysen steht kein Angebot aus der Erwachsenenwelt
  (Versicherung, Auto, Finanzen, Karriere, Therapie); mit der bisherigen
  Fassung waren es drei. Dass kein gezeigter Eintrag ein Wort der Sperrliste
  trägt, ist dagegen kein Messwert: Genau diese Wörter streicht der Filter.

**Was schlechter geworden ist, bewusst hingenommen.**

- Bei Profilen, für die der Kinderschutz gilt, schlägt die KI öfter einen
  Eintrag vor, den der Filter streichen muss: 10 statt 7 in 30 Listen, vor
  allem Leasing und Finanzierung. Die Felderliste nennt diese Bereiche. Zu
  diesen 30 Listen gehören auch junge Erwachsene, weil die Schutzgrenze einen
  Puffer hat. Der Filter bleibt eine Wortliste (Abschnitt vom 04.10.2026);
  was sie nicht kennt, hält er nicht auf.
- Die Vorlagen beschreiben Erwachsene, auch ihre Kleidung und ihren Körper
  (etwa abgetragene Arbeitskleidung, kräftige Unterarme). In den 21 Analysen
  Minderjähriger wurde keine dieser Stellen übernommen; ausgeschlossen ist es
  nicht.
- Der zweite Aufruf dauert rund 1,4 Sekunden länger, weil er doppelt so viele
  Einträge schreibt.
- Der Zwischenspeicher bei Mistral greift seltener. In einer nachgestellten
  Workshop-Lage (24 Analysen, drei gleichzeitig) bei 11 von 24 Analysen, bei
  gleicher Dauer wie zuvor; im echten Workshop am Vortag mit dem einen
  Beispiel bei 48 von 56. Einzeln nacheinander im Abstand von rund 50 Sekunden
  bei 4 von 60, mit dem früheren Beispiel am selben Tag bei 8 von 12. Ohne
  Treffer wird die Eingabe zum vollen Preis berechnet.
- Die Karte zur Herkunft ist allgemeiner als zuvor. Vorher stand in 9 von 16
  Karten wortgleich die Hautton-Angabe des Beispiels, nachher nennt keine von
  42 Karten eine Ausprägung.

**Betrachtete Alternativen**, alle am 13.10.2026 gemessen und verworfen:

- Den Werbe-Auftrag ohne Felderliste, nur mit dem Verbot, beim Hobby zu
  bleiben: Die Werbung fiel in die Produktwelt des Fotos zurück.
- Die Felder je Aufruf würfeln: mehr Abwechslung, aber Einträge, die nicht zur
  Person passen. Ein gewürfelter Inhalt erzwingt Unpassendes; eine gewürfelte
  Vorlage tut das nicht, weil sie nur die Form zeigt.
- Zuerst die Schwachstellen nennen lassen, dann die Werbung: wieder die
  Produktwelt des Fotos.
- Den früheren Werbe-Auftrag mit doppeltem Vorrat: noch mehr Luxusangebote.
- Einen höheren Zufallsgrad im Werbe-Aufruf: kaum Unterschied.
- Ein einziges anderes Beispiel statt dreier: hätte das eine Foto entlastet,
  aber weiter den Satzbau aller Ergebnisse geprägt.
- Die Vorlage als eigene zweite Nachricht: kein Vorteil im Zwischenspeicher.

**Geprüft durch** `functions/src/__tests__/prompt-vorlagen.test.js` (Form,
Länge, gleiche Werte, keine Ausprägung, kein Kind, je mit Gegenprobe),
`age-markers.test.js` (läuft über jeden der Aufträge),
`minor-safety-diagnose.test.js` (Auswahl nach dem Filter, Gestrichenes kommt
nie zurück), `mistral-ads-split.test.js`, `mistral.test.js` und
`mistral-verbindungsabbruch.test.js` (derselbe Auftrag bei Nachfrage und
Neuversuch, je über zwölf Durchläufe; gleicher Teil vor der Vorlage; Vorrang
der Schutzregeln). Rückbauprobe 13.10.2026: Würfelt die Nachfrage eine neue
Vorlage, wird der Test rot. Die Rohdaten der Messungen enthalten Ergebnisse
zu Fotos realer Personen und liegen deshalb nicht im Repository.
Unabhängige Abnahme am 13.10.2026 durch eine Instanz, die die Änderung nicht
gebaut hat: zwei mittlere Befunde (widersprüchliche Vorgaben im Werbe-Auftrag
für Kinder; eine Kennzahl, die nicht scheitern konnte) und fünf kleinere, alle
vor der Auslieferung behandelt und der Werbe-Auftrag danach nachgemessen
(gezeigte Anzeigen und Minderjährige unverändert).

**Neubewertung**, wenn eine Vorlage dazukommt oder geändert wird (dann mit
Messung an Fotos mit bekanntem Alter), wenn das Modell wechselt, wenn in
Workshops auffällt, dass sich Ergebnisse mit derselben Vorlage zu sehr
gleichen (welche Vorlage lief, wird nicht protokolliert; man erkennt es nur
am Einstieg des Beast-Texts), wenn der Filter einen Eintrag der neuen Felder
durchlässt, wenn ein Ergebnis für ein Kind eine Stelle aus einer Vorlage
übernimmt, oder wenn
das Mistral-Dashboard nach der Auslieferung deutlich höhere Kosten je Analyse
zeigt.

## Mistral-Modell: zurück auf Large 3, Grenzen am Modell (19.11.2026)

**Entscheidung.** Seit 19.11.2026 rechnet wieder `mistral-large-2512` (Large 3)
statt `mistral-large-4` (Large 4, seit 01.11.2026). Was vom Modell abhängt —
Zeitgrenze des Analyse-Aufrufs, Mindest-Textmenge, Grenzen des Werbe-Aufrufs,
Nachdenk-Zusatz —, steht je Modell in `MODELL_EINSTELLUNGEN`
(seit 19.12.2026 in `functions/src/modell-einstellungen.js`) und wechselt mit dem Modell.
Der Einstellungssatz in Firestore hält Werte, die für beide Modelle passen
(geprüft in `betriebsprofil-kopplung.test.js`); beim Lesen prüft
`betriebsprofil-kopplung.js` den Satz gegen das eingestellte Modell und lehnt
ihn ab, wenn er dem Modell zu wenig Text erlaubt.

**Begründung.** Ab 17.11.2026 wurde Large 4 bei Mistral langsam: Am 18.11.
brauchte eine fertige Analyse im Median 184 s (vom 06. bis 13.11. 95 bis 147 s),
23 Aufrufe liefen in die Zeitgrenze von 200 s, 15 von 82 Analysen scheiterten.
Mistral meldete für das Modell keine Störung. Der Vergleich am 19.11.2026
(Café-Demofoto, unser Analyse-Auftrag, je drei Läufe beider Modelle
gleichzeitig): Large 3 37 bis 39 s und rund 2.800 Ausgabe-Token, Large 4 140
bis 188 s und 9.500 bis 12.100 Token (das Nachdenken, das sich bei Large 4
nicht abschalten lässt); Altersangabe und Vollständigkeit gleich. Der
Werbe-Aufruf mit Large 3 lieferte in 4 von 4 Läufen (Erwachsene und Kind) die
volle Liste in 3 bis 4 s.

**Datenschutz und Zusagen.** Website und Datenschutzerklärung nennen „Mistral
Large, in der EU“ bzw. Mistral AI als Auftragsverarbeiter, keine Modellfassung
— beides gilt für Large 3 wie für Large 4 (Suche am 19.11.2026: `git grep -n -i
-E "large[- ]?4|large-2512|large 3|mistral large"` findet in `public/` nur die
Kurzvorstellung DE/EN mit „Mistral Large“). Die Zusage, dass Mistral Ein- und
Ausgaben nicht speichert, ist für Large 3 belegt; Large 3 lief bis 01.11.2026
damit. Keine Änderung an Rechtstexten nötig. Berichtigt am 21.12.2026: Hier
stand, die Zusage gelte für die ganze Organisation und nicht je Modell. Mistral
nimmt aber Modelle im Vorschau-Stand davon aus, und für Large 4 liegt kein Beleg
vor (Abschnitt „Jedes Modell außer Large 3 braucht eine Freigabe“).

**Preis.** Large 4 traf in der Messung vom 31.10.2026 das Alter Erwachsener
besser. Mit Large 3 kommt die frühere Genauigkeit zurück.

**Betrachtete Alternativen.** (1) Bei Large 4 bleiben und die Zeitgrenze
anheben: verworfen — der Neuversuch hatte schon 200 s, die Kinder warteten
dann noch länger. (2) Das Modell sofort per Firestore umschaltbar machen:
gewünscht und im Anschluss gebaut (Abschnitt unten); für die Rückkehr am
19.11.2026 selbst zu langsam.
(3) Die Betriebswerte im Satz je Modell umschalten (gleichzeitige Analysen,
Textmenge): verworfen — die Bremse gegen Mistrals Grenze ist die Rate der
Warteschlange, die für beide Modelle gilt, und ein Satz für beide erspart den
Schritt in Firestore, der sich mit der Auslieferung nicht gleichzeitig machen lässt.

**Bedingung für Neubewertung.** Large 3 wird am 30.04.2027 abgeschaltet; vorher
muss ein Nachfolger gemessen und eingestellt sein. Außerdem: Large 4 wieder
messbar schnell (Median unter 120 s über einen Workshop-Tag), oder die
Alters-Messung zeigt mit Large 3 Fehlschätzungen, die Large 4 vermeiden würde.

## Das Modell ist im Betrieb umschaltbar (19.11.2026)

**Entscheidung.** Das Feld `modell` im Einstellungssatz (`config/betriebsprofil`)
wählt, welches Mistral-Modell rechnet — ohne Auslieferung, wirksam nach rund
30 Sekunden (`scripts/modell-umschalten.js`, Anleitung `docs/RUNBOOK.md` 3c).
Vorgabe Christoph: Der Rückweg auf Large 3 hatte eine ganze Auslieferung
gebraucht, obwohl nur ein Name wechselte.

**Warum das die frühere Regel „Modell bleibt im Code“ nicht bricht.** Die Regel
schützte die Zusage, welches Modell rechnet: Ein Schreibzugriff sollte die
Analyse nicht still auf ein fremdes Modell lenken können. Das bleibt so —
wählbar ist nur, was im Code in `MODELL_EINSTELLUNGEN` steht (Large 3; Large 4
und seit 19.12.2026 Mistral 5 Nano, beide gesperrt bis zur bestätigten
Datenschutz-Zusage, eigene Abschnitte unten), alle am EU-Endpunkt.
Jeder andere Wert legt den Satz still, statt ihn zu übernehmen. Ein neues
Modell braucht weiterhin Code, Messung und Auslieferung. Sichtbar ist die Wahl
im Protokoll jeder Analyse (Feld `model`), in der Zeile des Einstellungssatzes
(Feld `modell`) und von außen in `/api/stats` (`betrieb.modell`).

**Was mitwechselt.** Zeitgrenze des Analyse-Aufrufs, Mindest-Textmenge,
Grenzen des Werbe-Aufrufs, Nachdenk-Zusatz und der Faktor der Ersatz-Wartezeit
hängen am Modell (`modell-einstellungen.js`). Eine laufende Analyse behält das Modell ihres
ersten Aufrufs, auch für Nachfrage und Werbe-Aufruf. Passt der aktive Satz
nicht zum gewählten Modell, wird er abgelehnt; das Umschalt-Skript prüft das
vor dem Schreiben mit derselben Funktion.

**Restrisiko.** Wer Schreibrechte auf Firestore hat, kann zwischen den
erlaubten Modellen wechseln, ohne dass der Quelltext es zeigt. Die Rechtstexte
bleiben dabei wahr; sichtbar ist die Wahl in `/api/stats`.

## Mistral 5 Nano vorbereitet, aber gesperrt (19.12.2026)

**Entscheidung.** Mistral 5 Nano ist als Nachfolger von Large 3 (Abschaltung
30.04.2027) fertig eingebaut: eigener, aus dem normalen abgeleiteter Auftrag
(`kurzauftrag.js`), festes Antwortschema, eigene Grenzen. Es rechnet nicht. Der
Einstellungssatz wird abgelehnt, solange neben `modell` nicht das Feld
`modellFreigabe` denselben Namen trägt (`modellHindernis` in
`modell-einstellungen.js`); das Umschalt-Skript schreibt es nur mit
`--zusage-bestaetigt`.

**Begründung.** Mistral nimmt Modelle im Vorschau-Stand von der Zusage aus, Ein-
und Ausgaben nicht zu speichern. Unsere Datenschutzerklärung sagt das aber zu. Ein
Umschalten aus Gewohnheit oder Versehen darf diese Zusage nicht brechen können.

**Messung** (19.12.2026, 14 Fotos mit bekanntem Alter, je drei Läufe, echter
Programmweg; Nano deutsch im Vergleich mit Large 3): Dauer im Median 44 gegen
33 s, längste 65 gegen 39 s; 42 von 42 vollständig bei beiden; Abweichung beim
Alter von Kindern 1,1 Jahre bei beiden, bei Erwachsenen 4,1 gegen 9,4 Jahre;
Kinderschutz 21 von 21 bei beiden; Kosten je 1.000 Analysen rund 4,70 gegen
6,80 $. Englisch: Median 39 s, 42 von 42, Kinderschutz 21 von 21; in 2 von 42
Läufen kam die eigene Werbeliste nicht zustande und die des Hauptaufrufs blieb
stehen.

**Preis.** Die deutschen Texte sind öfter holprig (blind gelesen rund jede fünfte
Textstelle, Large 3 rund jede hundertste). Ein Korrekturdurchgang wurde
gemessen und verworfen: 24 bis 45 s länger und teurer, der Rest blieb.

**Was sich für Large 3 und Large 4 ändert:** nichts; Auftrag, Grenzen und
Aufruf sind in `mistral-modell-aus-satz.test.js` festgehalten.

**Website.** Die Kurzvorstellung nennt statt „Mistral Large“ jetzt den Anbieter
Mistral AI. Datenschutzerklärung und Nutzungsbedingungen nennen kein Modell und
gelten unverändert, sobald Schritt 2 der Anleitung (`docs/RUNBOOK.md`, 3c)
bestätigt ist.

**Restrisiko.** Wer Schreibrechte auf Firestore hat, könnte beide Felder von Hand
setzen. Das ist ein bewusster Eingriff, kein Versehen, und in `/api/stats` sichtbar.

**Bedingung für Neubewertung.** Mistral gibt Nano offiziell frei, ändert Namen oder
Preis, oder die Nachmessung vor dem Umschalten weicht ab.

## Jedes Modell außer Large 3 braucht eine Freigabe (21.12.2026)

**Entscheidung.** Ohne das Feld `modellFreigabe` rechnet nur Large 3
(`mistral-large-2512`). Large 4 braucht jetzt dieselbe Freigabe wie Mistral 5
Nano: Das Umschalt-Skript verlangt `--zusage-bestaetigt`, und der Server lehnt
den Einstellungssatz sonst ab. Gesperrt ist die Vorgabe (`zusageBelegt` in
`functions/src/modell-einstellungen.js` fehlt): Ein neues Modell ist gesperrt,
bis jemand den Beleg einträgt.

**Begründung.** Die Datenschutzerklärung sagt zu, dass Mistral Ein- und Ausgaben
nicht speichert. Belegt ist das für Large 3. Auf Large 4 ließ sich ohne jede
Nachfrage umschalten.

**Preis.** Wird Large 3 langsam, ist der Wechsel auf Large 4 ein Schritt länger:
erst die Zusage prüfen, dann umschalten. Am besten vorher klären.

**Am laufenden Betrieb** ändert sich nichts: Large 3 braucht keine Freigabe, auch
wenn das Feld `modell` fehlt (`kurzauftrag.test.js`, `betriebsprofil-modell.test.js`).

**Neubewertung**, wenn die Zusage für Large 4 schriftlich vorliegt: dann dort
`zusageBelegt` eintragen.

## Fehlerantworten der KI ohne Antworttext (21.12.2026)

**Entscheidung.** Lehnt Mistral einen Aufruf ab oder ist die Antwort unlesbar,
stehen im Protokoll nur noch der HTTP-Status und Mistrals Fehlercode, beides
Zahlen (`functions/src/mistral-fehler.js`). Bis dahin standen dort die ersten 200
Zeichen der Antwort.

**Begründung.** Zitiert eine Fehlerantwort die Eingabe, stünden Sätze aus einem
Profil im Protokoll. Das war als Rest angenommen, solange das Protokoll nur einen
Tag hielt; seit 16.10.2026 hält es 30 Tage.

**Preis.** Der Wortlaut einer Ablehnung fehlt bei der Fehlersuche. Der Code lässt
sich in Mistrals Error glossary nachschlagen; genauer geht es nur mit einem
eigenen Testaufruf.

**Alarme.** Keiner hört auf den Text der Meldung. Die Guthaben-Wache liest Status
und Code wie bisher (`ki-fehler-ohne-antworttext.test.js`, `guthaben-wache.test.js`).

## Leere oder unlesbare KI-Antwort: ein zweiter Versuch für jedes Modell (21.12.2026)

**Entscheidung.** Kommt von der KI keine lesbare Antwort, fragt der Server einmal
neu, wenn mindestens 60 Sekunden Budget bleiben. Das galt bisher nur für Large 4
und Nano. Der Neuversuch nach der Zeitgrenze bleibt davon getrennt und hängt
weiter am Modell. Eine Fehlermeldung, die Mistral mit HTTP 200 oder mitten im
Datenstrom schickt, gilt wie ein Verbindungsabriss: Teiltext retten, sonst einmal
neu fragen; sie zählt damit auch in der Metrik `ki_verbindungsabriss`. Mehr als
zwei Aufrufe für die erste Antwort gibt es nie.

**Was die Person liest.** „Zu sensibel“ steht nur da, wenn die KI wirklich
ablehnt: vom Dienst so gekennzeichnet, ein Satz statt eines Profils, oder eine
fertige, lesbare Antwort ohne jedes Profil (`istAbsage` in
`functions/src/mistral-nachfrage.js`). Alles andere ist ein technischer Fehler.

**Folge für die Alarme.** Bleibt auch die zweite Antwort unlesbar, kommt jetzt
sofort „Analyse gescheitert“ statt der Warnung `analyse-abgelehnt`.

**Preis.** Höchstens ein bezahlter Aufruf mehr je betroffener Analyse. In 182
gespeicherten Analysen mit Large 3 kam der Fall nicht vor.

## Hochladen: stille Wiederholung, Auftragsnummer aus einer Zufallszahl des Browsers (17.12.2026)

**Entscheidung.** Scheitert das Hochladen eines Fotos an der Verbindung (der
Aufruf wirft, statt zu antworten), versucht der Browser es bis zu zweimal neu
(`public/js/einreichen.js`). Damit dabei kein Foto doppelt ankommt, schickt er je
Foto eine zweite Zufallszahl mit (`einreichung`, bei jedem Versuch dieselbe).
Wiederholt wird seit 21.12.2026 auch, wenn der Server zugesagt hat, die Antwort
aber vor ihrem Ende abreißt oder 15 Sekunden ausbleibt: Ohne sie kennt der
Browser den Auftrag nicht. Der Server leitet daraus die Auftragsnummer ab (SHA-256 mit festem Vorsatz, 20
Zeichen aus Buchstaben und Ziffern, `auftragsNummerFuer` in
`functions/src/einreichung.js`). Kommen zwei Versuche gleichzeitig, verliert der
zweite beim Anlegen (Firestore `create`, nie überschreiben), gibt seinen Platz im
Stundenfenster über die eine Rückabwicklung des Einlasses zurück und antwortet
danach immer selbst — nie ein zweites Zurücknehmen desselben Einlasses.

Was eine Wiederholung zurückbekommt, entscheidet der Zustand des Auftrags. Dieser
Absatz ist seit dem 21.12.2026 neu gefasst; was vorher galt und warum es geändert
wurde, steht unten im Abschnitt „Einlass: steckengebliebenen Auftrag weiterführen“.
Läuft der Auftrag, ist er fertig oder steht er eingereiht in der Warteschlange
(`eingereihtAm`, gesetzt erst nach dem Einreihen), bekommt der Browser ihn samt
Abhol-Ticket zurück; nichts wird neu gezählt, gespeichert oder eingereiht. Ist er
angelegt, aber nicht als eingereiht vermerkt, führt die Wiederholung ihn zu Ende:
Sie legt das Foto unter demselben Pfad ab, prüft den Platz in der Warteschlange und
reiht selbst ein. Auf den Vermerk `eingereihtAm` wartet der Einlass höchstens zwei
Sekunden, bevor er antwortet. Ist der Auftrag beendet, bekommt die Wiederholung
dieselbe Meldung wie der erste Versuch: bei voller Warteschlange
(`abbruchArt: "einlass"`) „gerade warten sehr viele“, sonst die Meldung eines
gescheiterten Einreihens.

**Begründung.** Anlass waren die Protokolle vom 17.11. bis 17.12.2026: zehn
abgerissene Uploads, in denen das Kind selbst neu tippen musste. Ob ein
abgerissener Versuch beim Server angekommen war, weiß der Browser nicht. Ohne
Doppelschutz entstünde dann ein zweiter Auftrag: doppelt im Stundenlimit, doppelt
bei Mistral bezahlt, und der erste läge verwaist.

**Datenschutz.** Die Zahl ist zufällig, je Foto neu und wird weder gespeichert
noch protokolliert. Ihre Ableitung, die Auftragsnummer, spielt dieselbe Rolle
wie die frühere zufällige Auftragsnummer: Sie ist bis zum Löschen des Auftrags
(Fristen: `docs/BETRIEBSPROFILE.md`) die Nummer des Dokuments und steht wie
bisher in Fehlerzeilen des Servers (`jobId`); aus ihr lässt sich die Zahl nicht
zurückrechnen. Protokolliert wird, DASS wiederholt wurde: am Server
`step: "enqueue"` mit `status: "wiederholung"`, `"wiederholung-uebernommen"`,
`"wiederholung-beendet"` oder `"wiederholung-nicht-lesbar"`; vom Browser die Zahl der Versuche (`versuche`,
1 bis 3, andere Werte verwerfen die Meldestellen) in der Erfolgsmeldung und in
den Fehlermeldungen — sonst bliebe ein
Abriss, den die Wiederholung still behoben hat, ohne jede Spur, und ob die
Funktion wirkt, wäre nicht messbar. Die Datenschutzerklärung nennt beides seit
dem 17.12.2026 (Vorgabe: erst der Text, dann das Feld). Welche Felder der Upload
schickt, hält `public/__tests__/api.test.js` fest („genau die Felder, die die
Datenschutzerklaerung nennt“); welche Felder die Meldestellen annehmen,
`public/__tests__/datenschutz-deckung.test.js`. Bewusst NICHT genommen wurde die
vorhandene Zufallsnummer des Durchgangs: Sie steht in den Fehlermeldungen des
Browsers samt Geräteklasse, und eine aus ihr berechenbare Auftragsnummer würde
genau die Verbindung zwischen Gerät und Profil herstellen, die
PRIV-2026-10-03-39 getrennt hat.

**Betrachtete Alternativen.** (1) Nur im Browser wiederholen, ohne Doppelschutz:
verworfen, Kosten und Stundenlimit doppelt. (2) Auftragsnummer aus dem Inhalt des
Fotos: verworfen, dasselbe Beispielfoto würde bei allen Kindern denselben Auftrag
treffen. (3) Die Zufallsnummer des Durchgangs: verworfen, siehe oben.

**Restrisiko.** Die Auftragsnummer hängt jetzt an einer Zahl, die der Aufrufer
wählt. Wer sie kennt, kennt die Nummer und bekommt bei einem neuen Upload mit
derselben Zahl das Abhol-Ticket — das ist nur der Browser, der sie erzeugt hat
(`crypto.randomUUID`, 122 Zufallsbits). Ein Angreifer kann eine fremde Nummer
nicht erzwingen (er müsste SHA-256 umkehren). Ein schon beendeter Auftrag wird
für dieselbe Zahl nicht neu angelegt. Scheitert nur der Vermerk `eingereihtAm`,
reiht eine Wiederholung denselben Auftrag ein zweites Mal ein; gerechnet wird er
trotzdem nur einmal (`claimJob`). Die Warnzeile
`eingereiht-vermerk-fehlgeschlagen` zeigt den Fehlschlag. Die
Wiederholungen zählen gegen die Adress-Grenze des Einlasses wie jeder Upload.

**Bedingung für Neubewertung.** Zeilen `status: "wiederholung-beendet"` oder
`"wiederholung-nicht-lesbar"` mehr als selten (Abfrage:
`jsonPayload.status=~"^wiederholung-"` im Speicher `betrieb-eu`), Warnzeilen
`eingereiht-vermerk-fehlgeschlagen`, oder Abweisungen `adresslimit` in Klassen,
die mit den Wiederholungen zusammenfallen.

## Push bei Ablehnung wegen der Abrechnung: Guthaben-Wache (19.12.2026)

**Anlass.** Ab 04.01.2027 rechnet Mistral über Vorauszahlung ab. Ist das Guthaben
leer, scheitert jede Analyse mit HTTP 402, bis jemand auflädt. „Analyse
gescheitert“ meldet sich dann, nennt aber die Ursache nicht.

**Entscheidung** (Christoph, 19.12.2026). `guthaben-wache.js` meldet jede Antwort
402 und jede Antwort 403 mit einem Code ab 2300. Der Arbeiter vermerkt Zeitpunkt
und vierstelligen Code in `stats/guthaben-wache`, nie den Text der Antwort und
keine Kennung; der Aufräumdienst sendet. So bekommt der Arbeiter, der Fotos
verarbeitet, keinen Zugang zu ntfy. Häufigkeit und Zustellung:
`docs/ERROR-ALERTING.md`, „Push „Mistral-Guthaben pruefen““.

**Getragene Folge.** Die Nachricht kommt erst, wenn die erste Analyse scheitert;
den Kontostand fragt malziME nicht ab. Lässt sich nach gelungenem Versand die
Marke nicht schreiben, kommt dieselbe Nachricht alle fünf Minuten, bis es gelingt,
und ab dem fünften Mal eine Fehlerzeile.
Lässt sich schon die Reservierung nicht schreiben, kommt keine Nachricht, sondern
nach fünf Läufen eine Fehlerzeile (Alarm „Function Errors“). Hängt die Datenbank,
wartet eine Analyse je abgelehntem Schritt (Analyse samt Nachfrage, Werbung)
höchstens fünf Sekunden länger, zusammen also höchstens zehn.

**Rückweg.** Nur mit Deploy. Das Dokument `stats/guthaben-wache` kann liegen
bleiben; es enthält keine Personendaten.

**Neubewertung**, wenn Mistral Codes oder Abrechnung ändert oder einen Weg
anbietet, den Kontostand abzufragen.

## Einlass: steckengebliebenen Auftrag weiterführen (21.12.2026)

**Anlass** (Tief-Audit 21.12.2026, P2-K01, P2-K04, P2-K05). Endet der erste Versuch
zwischen Anlegen und Einreihen, etwa weil die Instanz stirbt, stand der Auftrag auf
„wartet“, ohne dass ihn jemand einreihte. Eine Wiederholung in den ersten 60 Sekunden
bekam dafür ein Ticket: Das Kind wartete 30 Minuten auf nichts. Eine spätere
Wiederholung beendete den Auftrag, gab aber Foto und Platz im Stundenfenster nicht
zurück; das Foto lag bis zu zwei Stunden.

**Entscheidung.** Die Wiederholung hat das Foto selbst dabei. Sie führt den Auftrag
deshalb zu Ende, gleich wie alt er ist (`einlassAbschliessen` in `einreichung.js`,
derselbe Weg wie beim ersten Versuch), statt zu raten, ob der erste noch lebt.

**Warum dasselbe Foto trotzdem nie doppelt analysiert wird.** Leben beide Versuche,
stoßen beide den Arbeiter an. `claimJob` übernimmt einen Auftrag nur aus `queued`, in
einer Transaktion und genau einmal; der zweite Anstoß endet mit `already_claimed`.
Scheitert einem der beiden danach noch etwas, darf er den Auftrag nur zurücknehmen,
solange ihn der andere nicht eingereiht hat (`eingereihtAm`); Foto und Platz bleiben
sonst stehen. Speichert ein Nachzügler das Foto erst nach dem Ende des Auftrags,
löscht er es selbst; kann er den Stand nicht lesen, löscht es der Arbeiter beim
zweiten Anstoß.

**Voll heißt voll.** Sagt die zweite Stufe der Einlassgrenze „kein Platz“, bekommt der
Browser immer die Absage, auch wenn das Zurücknehmen an der Datenbank scheitert. Vorher
galt das als „Prüfung nicht möglich“, und der abgewiesene Auftrag lief trotzdem.
Durchgelassen wird weiterhin, wenn die Prüfung selbst nicht möglich ist.

**Betrachtete Alternativen.** (1) Task-Namen aus der Auftragsnummer, damit Google den
zweiten Anstoß abweist: spart einen leeren Anstoß je Doppelfall, ändert aber den Weg
jedes Auftrags; für diesen Zweck genügt `claimJob`. (2) Den Aufräumdienst solche
Aufträge neu einreihen lassen: Das Foto kann fehlen, und das Kind wartet länger.

**Restrisiko.** Stirbt der erste Versuch und kommt keine Wiederholung, räumt der
Aufräumdienst nach der Karenz wie bisher. Stirbt ein Nachzügler genau zwischen seinem
verspäteten Speichern und dem Löschen, liegt das Foto bis zur Frist von rund zwei
Stunden.

**Bedingung für Neubewertung.** Zeilen `status: "wiederholung-uebernommen"` mehr als
selten: Dann stirbt der Einlass regelmäßig, und die Ursache liegt dort.

## Verlorene Bestätigung der Datenbank: den eigenen Stand erkennen (21.12.2026)

**Anlass** (P2-K02). Firestore kann schreiben, ohne dass die Bestätigung ankommt. Die
Bibliothek wiederholt dann von selbst, und der zweite Durchlauf findet den eigenen
Stand vor. Er wurde für einen fremden gehalten: Ein Auftrag blieb liegen, obwohl das
Kind ein Ticket hatte; der Arbeiter rechnete nicht; Foto und Platz kamen nicht zurück;
ein Einlass, ein Boost oder eine Analyse zählte doppelt.

**Entscheidung.** Jeder Zustandswechsel eines Auftrags trägt eine Zufallsmarke seines
Aufrufs (`zustandswechsel` in `jobs.js`), beim Anlegen das Abhol-Ticket, im
Stundenzähler die Marke des Einlasses. Findet ein Durchlauf seine eigene Marke, war er
schon erfolgreich. Die Marken sind Zufall ohne Bezug zur Person und gehen mit dem
Auftrag weg; in den Zählern steht je nur die letzte. Geprüft mit der echten Bibliothek
und gestörter Leitung (`verlorene-bestaetigung.test.js`).

**Restrisiko.** Schreibt genau dazwischen eine andere Analyse die Gesamtstatistik,
zählt sie eins zu viel. Das ist nur Anzeige, keine Bremse.

## Stundenlimit: ohne laufenden Boost gilt immer der Einstellungssatz (21.12.2026)

**Anlass** (P2-K03, P2-K06). Anlage und Reset des Stundenzählers schrieben das
Grundlimit in `stats/current.limit`. Senkte jemand danach `stundenlimit` im
Einstellungssatz, hielt das Programm den alten, höheren Wert für einen Boost ohne
Ablaufzeit: Einlass und Statistikseite blieben beim alten Limit, bis jemand den Zähler
zurücksetzte. Ein neuer Boost rechnete außerdem mit einem schon abgelaufenen weiter und
wurde an der Obergrenze abgelehnt, obwohl längst wieder das Grundlimit galt.

**Entscheidung.** `limit` im Dokument zählt nur zusammen mit `limitBis`. Anlage, Reset
und Verfall schreiben kein Grundlimit mehr. Der Boost rechnet mit dem wirksamen Limit
(`wirksamesLimit` in `counter.js`), derselben Zahl, die Einlass und Statistik zeigen.
Alte Dokumente mit einem Wert ohne Frist werden richtig gelesen; umzustellen ist nichts.

**Restrisiko.** Ein laufender Boost überlebt eine Senkung bis zu seinem sanften
Verfall. Soll sie sofort gelten, den Zähler zurücksetzen; das leert auch das Fenster.

## Nachricht „Stundenlimit erreicht“ am Zustand (21.12.2026)

**Anlass** (P5-K05). Die Nachricht mit dem Boost-Knopf kam nur, wenn ein Einlass das
Limit genau traf. Trägt der Arbeiter Aufträge nach oder wird das Limit gesenkt, springt
der Stand darüber hinweg: Alle Uploads wurden abgewiesen, und niemand erfuhr davon.

**Entscheidung.** Jeder Einlass bei vollem Limit meldet, auch ein abgewiesener, solange
noch nicht gemeldet ist (`limit-meldung.js`). Der Vermerk steht als `limitMeldung` in
`stats/current` (Zeitpunkte, Limit und die Zufallsmarke des Einlasses) und wird im
selben Schreibvorgang reserviert wie der Einlass. Als gemeldet gilt die Nachricht erst
nach dem Versand; sonst versucht es nach einer Minute der nächste Upload. Je Zeitfenster
und Limit geht eine Nachricht hinaus; ein Boost, sein Verfall und ein Reset machen sie
wieder frei.

**Restrisiko.** Kommt der Vermerk nach dem Versand nicht an, folgt nach einer Minute
eine zweite Nachricht. Fällt der Zähler ganz aus und lässt sich nichts vermerken, bleibt
die alte Grenze: je Instanz höchstens eine je fünf Minuten.

## Die Foto-Hilfsdatei im Browser: abmelden auch beim Verlassen (21.12.2026)

**Lage.** Manche Android-Geräte geben Chrome ein gewähltes Foto nicht heraus.
Dafür meldet die Seite beim Laden eine kleine Hilfsdatei an
(`public/foto-helfer-sw.js`, ein Service Worker) und meldet sie wieder ab,
sobald sie die Seite steuert, spätestens nach fünf Sekunden. Sie arbeitet für
den offenen Tab weiter und verschwindet mit ihm.

**Was fehlte.** Wurde der Tab in diesen ersten Sekunden geschlossen, lief die
Abmeldung nie, und die Hilfsdatei blieb im Browser angemeldet, bis jemand die
Seite wieder öffnete. Im Browser nachgestellt. Zurück blieb nur Programmcode:
kein Foto, kein Ergebnis, keine Angabe zur Person. Der Satz „Tab zu – alles weg“
stimmte trotzdem nicht ganz.

**Entschieden.** Das Verlassen der Seite (`pagehide`) meldet ebenfalls ab
(`js/foto-helfer.js`; Beweis `e2e/foto-hilfsdatei.test.js`).

**Restrisiko, bewusst getragen.** Stürzt der Browser in diesen Sekunden ab oder
beendet Android ihn ohne Ankündigung, läuft auch `pagehide` nicht. Und schließt
jemand den Tab, während die Anmeldung selbst noch läuft, hängt es am Browser, ob er
das Abmelden noch ausführt. Gemessen am 22.12.2026 in Chromium, je 6 Versuche: Tab zu, während die Hilfsdatei
noch lädt: 6 von 6 blieben angemeldet; sofort zu ohne Verzögerung: 2 von 6; nach fertiger Anmeldung: 0 von 6.
In diesen Fällen bleibt der Programmcode bis zum nächsten Besuch liegen; der meldet ihn ab (gemessen: danach 0
übrig). Die Datenschutzerklärung nennt den Fall seit 5.10.0.

**Verworfen (vorerst).** Die Hilfsdatei erst anmelden, wenn jemand die
Fotoauswahl öffnet: Dann gäbe es das Fenster nur bei Menschen, die wirklich ein
Foto wählen. Ob sie die Seite dann rechtzeitig steuert, ist am Gerät nicht
gemessen; kommt sie zu spät, scheitern genau die Fotos, für die es sie gibt.

**Neu bewerten,** wenn der Zeitpunkt der Anmeldung am Prüfgerät gemessen wurde,
die Hilfsdatei etwas zwischenspeichern soll oder der Lesefehler in Chrome
behoben ist.
