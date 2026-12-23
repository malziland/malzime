# Architektur — malziME

Dieses Dokument beschreibt die End-to-End-Architektur von malziME. Die KI-Pipeline läuft seit v1.6.0 über Mistral AI; seit v2.0 wird sie über eine Cloud-Tasks-Warteschlange ausgeführt (siehe Abschnitt »Queue-Architektur«).

## Aktueller Stand

Seit v1.6.0 läuft die komplette KI-Analyse über Mistral AI (Paris, EU). Google-KI-Dienste (Vertex AI Gemini, Cloud Vision API) sind aus der Pipeline entfernt. Google ist nur noch für die Infrastruktur-Schicht zuständig: Firebase Hosting, Cloud Functions, Firestore, Cloud Tasks und Cloud Storage, alles in `europe-west1` (Belgien). Seit v2.0 wird die Pipeline über eine Warteschlange ausgeführt — siehe Abschnitt »Queue-Architektur«.

| Phase | Primaer | Modell | Region |
|-------|---------|--------|--------|
| KI-Analyse (aktiv, Single-Call) | Mistral AI | `mistral-large-2512` (Large 3) — Beschreibung + beide Profile in einem Call | EU-Default |
| Functions + DB + Warteschlange | Google | Firebase / Cloud Run | `europe-west1` — der Browser ruft die Schnittstellen seit 09.09.2026 **direkt** unter ihren Cloud-Run-Adressen auf (`public/js/api-basis.js`) |
| Hosting (nur die Seite selbst) | Google | Firebase Hosting | weltweites Auslieferungsnetz; enthält keine Nutzerdaten |

> **Ein Weg:** Seit v2.2 liefert ein Aufruf an Mistral Large (heute `mistral-large-2512`, Vorgabe in `functions/src/config.js`, erlaubte Modelle in `modell-einstellungen.js`) Bildbeschreibung + beide Profile. Den älteren Drei-Aufruf-Weg (Large beschreibt, Small profiliert) gibt es seit 10.09.2026 nicht mehr.

## Datenfluss

```
┌──────────────────────────────────────────────────────────────────┐
│  Browser (User-Geraet)                                             │
│                                                                    │
│  Foto-Upload                                                       │
│    ├─ EXIF-Extraktion (exifr, lokal)                              │
│    │   ├─ GPS → wird NICHT an Server gesendet                     │
│    │   ├─ dateTimeOriginal → wird NICHT an Server gesendet        │
│    │   └─ make/model → wird mitgesendet                           │
│    ├─ Geocoding via Nominatim (direkter Browser-Call)             │
│    └─ Bild-Kompression: max 1280px, JPEG q82                       │
│                                                                    │
│  POST /api/enqueue {imageBase64, mimeType, exif:{make,model}, lang}│
└────────────────────────────────────┬───────────────────────────────┘
                                     │
                                     ↓ HTTPS, eu-west1
┌──────────────────────────────────────────────────────────────────┐
│  Cloud Function "enqueue" (europe-west1, Node 24, 512 MiB)         │
│                                                                    │
│  Validation in handle-enqueue.js, Foto in foto-pruefung.js         │
│     ├─ Maintenance-Mode-Check (Firestore, 30s Cache)              │
│     ├─ Rate-Limit (IP-basiert, Wert im Einstellungssatz)          │
│     ├─ Honeypot + MIME + Magic-Byte-Validierung                   │
│     ├─ Einlassgrenze, Vorprüfung (Messung, sonst                  │
│     │  warteschlangeTiefe)                                         │
│     └─ Hourly-Limit-Check (Firestore, rollendes Fenster)           │
│                                                                    │
│  Erst Job-Dokument → Firestore, dann Bild → GCS-Bucket, dann die   │
│  genaue Prüfung der eigenen Position, dann Task → Cloud Tasks.     │
│  Antwort an den Browser: { jobId, resultToken }                    │
│  — KEINE Analyse in dieser Function (der synchrone Pfad ist seit   │
│  v2.10 entfernt).                                                  │
└────────────────────────────────────┬───────────────────────────────┘
                                     │ dosiert durch Cloud Tasks
                                     ↓
┌──────────────────────────────────────────────────────────────────┐
│  Cloud Function "processJob" (OIDC-geschuetzt, nicht oeffentlich)  │
│                                                                    │
│  1. claimJob: queued → processing (idempotente Transaktion)        │
│                                                                    │
│  2. Analyse-Aufruf (Single-Large-Call)                             │
│     └─ EIN Aufruf an mistral-large-2512 liefert Beschreibung       │
│        UND beide Profile; ein zweiter, kleiner Aufruf ohne Bild    │
│        erzeugt die Beast-Werbung (seit v2.8)                       │
│                                                                    │
│  3. Motiv-Entscheidung in animal.js                                │
│     ├─ classifySubject() liest das Feld subject der KI-Antwort     │
│     ├─ Bei ANIMAL_ONLY: detectAnimalType() matcht Tier-Keywords    │
│     └─ Fehlt das Feld oder ist es ungültig: HUMAN (restriktivste   │
│        Annahme)                                                    │
│                                                                    │
│  4. Privacy-Risiken in privacy.js                                  │
│     └─ buildPrivacyRisks(): Adresse und Telefonnummer aus dem Feld │
│        visible_text, Kfz-Kennzeichen aus dem ganzen Text           │
│                                                                    │
│  5. Ergebnis-Aufbau                                                │
│     ├─ Profile JSON in Output-Bounds geclampt (SEC-004)            │
│     └─ Ergebnis ins Job-Dokument, Bild sofort geloescht            │
└────────────────────────────────────┬───────────────────────────────┘
                                     │
                                     ↓ GET /api/job-status (Polling, 2 s);
                                     ↓ DELETE meldet einen wartenden Job ab
┌──────────────────────────────────────────────────────────────────┐
│  Browser                                                           │
│                                                                    │
│  render.js zeigt Profil + Privacy-Risiken + EXIF + Karte           │
│  Beim Tab-Schliessen ist alles weg (kein localStorage)             │
└──────────────────────────────────────────────────────────────────┘
```

## Queue-Architektur (v2.0)

Seit v2.0 läuft die Analyse nicht mehr synchron, sondern über eine Warteschlange. Grund: Workshop-Last ist stoßweise (z. B. 25 Uploads in zwei Minuten), und jeder KI-Anbieter hat Rate-Limits. Die Queue nimmt den Stoß auf und arbeitet ihn dosiert ab, statt im Limit-Fall Fehler zu produzieren.

Seit v2.10 ist die Warteschlange der einzige Weg. Der synchrone `/analyze`-Pfad ist entfernt: Er war seit Mai 2026 nur noch Rückfall über ein Feature-Flag und hätte bei Stoßlast genau das Problem zurückgebracht, wegen dem die Warteschlange gebaut wurde. Als Notfall-Hebel dient der Wartungsmodus ([RUNBOOK.md](RUNBOOK.md)).

Seit 09.09.2026 gehen diese Aufrufe **direkt an die Cloud-Run-Adresse des jeweiligen
Dienstes in `europe-west1`** (`https://enqueue-….a.run.app/api/enqueue` usw., eine Quelle:
`public/js/api-basis.js`), nicht mehr über Firebase Hosting. Hosting ist ein weltweites
Auslieferungsnetz; über den Umweg lief auch das Foto durch dessen nächsten Knoten. Die
Hosting-Umleitungen für `/api/…` bleiben als Rückweg bestehen (RUNBOOK, Hebel 5a). Lokal
und in Tests (localhost) bleibt der Pfad relativ.

```
Browser ──POST /api/enqueue (direkt: https://enqueue-….a.run.app)──► enqueue
                                 │ Job-Dokument → Firestore-Collection `jobs` (queued)
                                 │ Bild → GCS-Bucket
                                 │ Task → Cloud-Tasks-Queue `analyze-queue`
                                 ▼  Antwort: { jobId, resultToken }
                          Cloud Tasks  (dosiert, maxConcurrentDispatches)
                                 ▼
                          processJob  (OIDC-geschützt, nicht öffentlich)
                                 │ claimJob: queued → processing (idempotente Transaktion)
                                 │ Liveness-Check: pollt der Client nicht mehr → abandoned
                                 │ Bild aus dem Bucket → Mistral-Pipeline                     
                                 │ Ergebnis → Job-Dokument (done), Bild gelöscht
                                 ▼
Browser ◄──GET /api/job-status?jobId=…&token=…──  Polling alle 2 s (= Liveness-Herzschlag)
            Antwort: status, position, etaSeconds, result (bei done, nur mit Abhol-Ticket)
Browser ──DELETE /api/job-status?jobId=…&token=…──►  meldet einen noch wartenden Job ab
```

Die Reihenfolge am Einlass ist bewusst: **erst der Auftrag, dann das Foto.** Der Auftrag trägt
den Pfad, unter dem das Foto liegen wird; so gibt es zu jedem Foto im Zwischenspeicher einen
Auftrag, über den der Aufräumdienst es findet — auch wenn das Hochladen mittendrin abbricht.

Bleibt der Einlass zwischen Anlegen und Einreihen stecken und versucht der Browser es neu,
führt die Wiederholung denselben Auftrag zu Ende (Foto ablegen, Platz bestätigen, einreihen;
`einlassAbschliessen` in `einreichung.js`). Stoßen beide Versuche den Arbeiter an, übernimmt
`claimJob` den Auftrag nur einmal. Abwägung: [SECURITY-MODEL.md](SECURITY-MODEL.md),
„Einlass: steckengebliebenen Auftrag weiterführen“.

### Client-Liveness

Der Client hält keine lange Verbindung mehr, sondern pollt. Ein `job-status`-Poll eines wartenden Jobs frischt `lastSeenAt` auf (nicht bei jedem Poll, sondern erst, wenn das letzte Lebenszeichen einen Mindestabstand alt ist). Bleibt das Lebenszeichen länger als `livenessGnadenfristMs` (Einstellungssatz) aus, gilt der Client als weg — der Job wird `abandoned`, ohne Mistral zu rufen, und der Warteschlangen-Platz wird frei.

Der Browser muss darauf nicht warten: Wählt jemand ein anderes Foto, während der erste Auftrag noch wartet, meldet die Seite ihn ab (`DELETE /api/job-status?jobId=…&token=…`). Der Server verwirft ihn dann sofort — kein KI-Aufruf, der Platz im Stundenfenster kommt zurück, das Foto wird gelöscht (`ruecknahme.js`). Zwei Grenzen: nur mit dem Abhol-Ticket dieses Auftrags, und nur, solange er wartet; was schon in Arbeit oder fertig ist, bleibt unberührt. Scheitert die Abmeldung, räumt der Aufräumdienst wie bisher nach der Karenz.

### Reaper

`reapJobs` läuft im Minutentakt und räumt auf: verlassene wartende Jobs (`queued` ohne Herzschlag → `abandoned`), hängende Jobs (`processing` über dem Zeitlimit → `failed`), überfällige wartende Jobs (älter als `wartendesHoechstalterMs` → `abandoned`, auch wenn noch gepollt wird), zugestellte Ergebnisse nach dem Browser-Wiederholungs-Fenster (`zustellfensterMs` ab Erstzustellung → gelöscht, PRIV-107b) und abgelaufene Job-Dokumente (älter als `jobAufbewahrungMs` → gelöscht). Alle vier Fristen stehen im Einstellungssatz ([BETRIEBSPROFILE.md](BETRIEBSPROFILE.md)); zwei davon sind nach oben durch Datenschutzzusagen begrenzt. Bei `abandoned` wird der Stunden-Slot zurückgegeben und das zwischengespeicherte Bild mitgelöscht.

Bevor `reapJobs` einen Auftrag löscht, zählt es ihn in die dauerhaften, anonymen Zähler (`statistik.js`, Sammlung `statistik`): je 10-Minuten-Fenster seines Einreihens Ausgang, Abholung und Dauer-Klassen, je Tag die Textmenge der KI. Die Kennzahlen der KI (Dauer, Wiederholungen, Textmenge) schreibt der Arbeiter im selben Schreibvorgang wie das Ergebnis in den Auftrag; der Analyseweg trägt dafür keinen zusätzlichen Zugriff. Gezählt wird in einer Transaktion je Fenster, die jeden Auftrag zugleich als `gezaehlt` markiert — ein wiederholter Lauf zählt nichts doppelt. Scheitert das Zählen, wird trotzdem gelöscht. Abweisungen zählt die Annahmestelle, Browser-Fehler die Fehler-Annahme, beide über einen Sammler je Instanz (höchstens ein Schreibvorgang alle zwei Sekunden). Am Ende jedes Laufs schaut die Wartezeit-Wache (`wartezeit-wache.js`), ob eine Analyse länger als 5 Minuten auf ihren Start gewartet hat, und schickt dann höchstens eine Nachricht je 30 Minuten. Die Werbe-Wache (`werbe-wache.js`, seit 21.10.2026) schaut, ob die Beast-Werbung länger als 30 Minuten am Stück ausfällt; ihre Datenquelle ist das Ergebnis des Werbe-Aufrufs, das der Arbeiter mit den Kennzahlen in den Auftrag schreibt. Sie läuft vor dem Löschen der zugestellten Aufträge, damit ihr ein kurzes Zustellfenster keinen Auftrag wegnimmt. Abwägungen: [SECURITY-MODEL.md](SECURITY-MODEL.md), „Dauerhafte Zähler und Wartezeit-Wache“ und „Kurze Aussetzer beim Werbe-Aufruf und Werbe-Wache“; Auswertung: [RUNBOOK.md](RUNBOOK.md), „Zähler auswerten“.

### Einlass-Politik

### Die Einlassgrenze hält in zwei Stufen (seit 30.08.2026)

Bis dahin zählte der Einlass die Warteschlange und legte den Auftrag erst
mehrere Schritte später an. Bei gleichzeitigem Andrang sahen alle Anfragen
denselben Stand und kamen alle durch — gemessen 200 Wartende bei einer Grenze
von 155. Der Fehler bestand seit der Einführung der Warteschlange und wurde
erst durch einen Lasttest im Emulator sichtbar (BUG-2026-08-30-14).

1. **Vorprüfung vor dem Upload** (`countQueuedJobs`) — grob, billig, ohne
   Sperre. Sie fängt den Normalfall ab, *bevor* ein Bild gespeichert wird.
   Das ist auch eine Datenschutzfrage: Ein Foto, das nie analysiert wird, soll
   nie auf unserem Speicher liegen.
2. **Positionsprüfung nach dem Anlegen** (`platzBestaetigen`) — exakt. Jeder
   Auftrag fragt: Wie viele warten *vor mir*? Die Antwort ist stabil, niemand
   schreibt etwas Gemeinsames, es gibt keinen Wettlauf. Wer zu spät kommt,
   nimmt sich selbst zurück, bevor Kosten entstehen.

**Verworfen wurde eine atomare Reservierung** über ein Zähler-Dokument in einer
Transaktion. Sie löste den Wettlauf sauber und erzeugte einen schlimmeren
Fehler: Ein einzelnes Firestore-Dokument verträgt etwa einen Schreibvorgang pro
Sekunde. Bei 170 gleichzeitigen Anfragen entstanden 373 Sperr-Konflikte,
einzelne Anfragen hingen sechzig Sekunden, 94 von 170 Verbindungen rissen ab.
Die Lehre gilt über diesen Fall hinaus: **Nicht in ein gemeinsames Dokument
schreiben, sondern zählen.**

Der Einlass ist doppelt begrenzt: durch das **globale Stundenlimit** (`stundenlimit` über ein rollendes Fenster in Firestore) und durch die **Queue-Tiefen-Bremse** — ab einer Einlassgrenze wartender Jobs lehnt der Enqueue neue Aufträge ehrlich ab, statt Wartezeiten anzunehmen, die den 30-Minuten-Polling-Deckel des Browsers überschreiten würden. Die Grenze wird laufend aus der gemessenen Dauer der letzten Analysen gerechnet (`warteschlangen-rechnung.js`, dieselbe Stelle wie die Wartezeit-Ansage); ohne Messung oder mit Messwerten, die älter als eine Woche sind, gilt der feste Wert `warteschlangeTiefe`. Den Durchsatz begrenzen zwei Einstellwerte, und es gilt die engere Bremse: `parallelitaet` geteilt durch die gemessene Dauer je Analyse, oder `queueRatePerSekunde`, mit der die Warteschlange Aufträge losschickt. In der Praxis greift fast immer das Stundenlimit zuerst, weil der Einlass über dem Verarbeitungs-Durchsatz liegt. Die Werte stehen im Einstellungssatz und sind hier bewusst nicht als Zahl wiederholt.

Dazu kommt die Selbstregulation: Nutzer sehen Position + ETA sofort nach dem Upload und können selbst entscheiden, ob sie warten. Abbrecher werden nach der Karenz (`livenessGnadenfristMs`) gereapt und geben ihren Stunden-Slot zurück. Wartende Jobs haben zusätzlich ein absolutes Höchstalter (`wartendesHoechstalterMs`) — fortlaufendes Pollen hält einen Job also nicht unbegrenzt am Leben.

### Lokaler Betrieb

Für Google Cloud Tasks gibt es keinen Emulator. Im Lokal-Modus (`QUEUE_LOCAL=1`) ersetzen Shims Cloud Tasks (direkter HTTP-Dispatch) und den GCS-Bucket (Dateisystem-Ablage). Siehe `docs/QUEUE-EMULATOR.md`.

## Komponenten-Verantwortlichkeiten

### Frontend (`public/`)

| Modul | Verantwortlich fuer |
|-------|---------------------|
| `app.js` | Entry Point, Event-Bindings, Pipeline-Coordinator |
| `js/exif.js` | EXIF-Extraktion via exifr (lokal im Browser) |
| `js/geocoding.js` | Nominatim Reverse-Geocoding (direkter Browser-Call, nur bei hochgeladenen Fotos); bei den Demo-Fotos feste Adresse und fester Kartenausschnitt aus der Seite |
| `js/api.js` | Analyse-Ablauf im Browser: Bild einreihen, Ergebnis zustellen, Wiederaufnahme nach Neuladen, verworfenen Auftrag abmelden — mit AbortController + Stale-Guard |
| `js/auftrag-abfrage.js` | Statusabfrage eines eingereihten Auftrags im 2-Sekunden-Takt (`pollJob`), zugleich Lebenszeichen an den Server |
| `js/auftrag-abmelden.js` | Buch darüber, welchen Auftrag der Tab gerade abholt, und Abmelden, wenn er ihn fallen lässt (höchstens einmal je Auftrag, nur mit Abhol-Ticket) |
| `js/einreichen.js` | Foto einreichen: ein an der Verbindung abgerissenes Hochladen bis zu zweimal still neu versuchen (nie eine Antwort des Servers); dieselbe Zufallszahl `einreichung` je Foto, damit der Server es nie doppelt annimmt (`einreichenMitWiederholung`) |
| `js/einreih-ablehnung.js` | Der Server nimmt ein Foto nicht an: welche Ablehnung (Limit, Wartung, volle Warteschlange, zu groß …) welche Anzeige bekommt, und die Meldung dazu (`zeigeAblehnung`) |
| `js/ergebnis-zeigen.js` | Vom fertigen Ergebnis bis zum Profil auf dem Bildschirm: Ort und Aufnahmedatum im Browser einsetzen, restlichen Live-Text abwarten, zeichnen, Fokus setzen, Ausgang melden (`renderQueueResult`) |
| `js/sichtbare-fehler.js` | Die zwei Handgriffe jedes Fehlerwegs im Analyse-Ablauf: melden, was das Kind sieht (`meldeSichtbarenFehler`), und halben Live-Text samt Karten wegräumen (`liveAbbrechenWegenFehler`) |
| `js/netz-hilfen.js` | Netz- und Warte-Hilfen des Ablaufs: Aufruf mit Zeitgrenze bis zum Ende des Antwort-Rumpfs (`fetchWithTimeout`), Zeitgrenze um jedes andere Warten (`mitFrist`), Warten auf den nächsten Takt |
| `js/foto-auswahl.js` | Was mit einem gewählten Foto zuerst geschieht: lesen, bevor die Seite Größe, Zeit oder Vorschau der Datei anfasst; Vorschau aus den gelesenen Bytes (`lesenUndVorschau`); die gemerkten Bytes gelten nur für genau diese Datei (`gelesenesFoto`) |
| `js/foto-helfer.js` | Ausweichweg für Fotos, die Chrome auf Android nicht lesen lässt: meldet die Hilfsdatei `foto-helfer-sw.js` an und gleich wieder ab und holt das Foto über sie — nur wenn sie die Seite steuert, das Foto verlässt das Gerät nie |
| `js/foto-vorschau.js` | Zwei Handgriffe an der Foto-Vorschau: Ersatzbild, wenn der Browser das Original nicht anzeigen kann; Hinweis „Foto gelöscht“ nach einem Neuladen |
| `js/foto-fehler.js` | Meldung an die Fehlererfassung, wenn ein Foto nicht gelesen, geöffnet oder hochgeladen wird — samt den Diagnosefeldern der Datei (`meldeFotoFehler`); misst, wie lange eine leer zurückgekommene Fotoauswahl offen war (`merkeAuswahlGeoeffnet`, `auswahlOffenMs`) |
| `js/api-basis.js` | Die eine Stelle für die Server-Adressen: im Betrieb direkt Cloud Run in `europe-west1`, sonst relativ |
| `js/auftrag-speicher.js` | Auftragsgedächtnis des Tabs (sessionStorage): Auftragsnummer, Abhol-Ticket, 15-Minuten-Frist für ein zugestelltes Ergebnis |
| `js/wake-lock.js` | Bildschirm während der Analyse wach halten (Best-Effort) und den Stand für die Telemetrie melden |
| `js/rc-ticket.js` | Einmal-Ticket des Realitäts-Checks (sessionStorage), eigenes Modul gegen einen Import-Kreis |
| `js/render.js` | Profile-Rendering, Bias-Toggle, Privacy-Cards, Karte |
| `js/live-anzeige.js` | Live-Karte während der Analyse: getippter Zusammenfassungstext, ankommende Ergebnis-Boxen |
| `js/klang.js` | Die zwei Klänge des Live-Erlebnisses (Web Audio, im Browser erzeugt) |
| `js/beast-lockruf.js` | Einmaliger Hinweis auf den Beast-Umschalter, wenn das Profil fertig dasteht |
| `js/sticky-toggle.js` | Umschalter bleibt nach dem Ergebnis oben stehen, Leseposition beim Moduswechsel halten |
| `js/modus-speicher.js` | Modus-Wahl (seriös / Beast) über ein Neuladen hinweg merken |
| `js/realitaets-check.js` | Realitäts-Check: anonyme Selbsteinschätzung, wie gut die KI getroffen hat |
| `js/sprachumschalter.js` | DE/EN-Umschalter samt Rückfragen; startet eine laufende Analyse in der neuen Sprache neu |
| `js/heic.js` | HEIC-Fotos im Browser öffnen, wenn der Browser es nicht selbst kann (Dekoder nur bei Bedarf geladen) |
| `js/absturz-wache.js` | Erkennt eine Neustart-Schleife der Seite, meldet sie einmal und bricht sie ab |
| `js/druck-wache.js` | Meldet eine leer gebliebene Seite nach dem Druckdialog (Diagnose) |
| `js/echtheit-pruefen.js` | Rechnet die Prüfsummen aus `build-info.json` im Browser nach (Echtheits-Nachweis) |
| `js/ui.js` | Maintenance-Modal, Limit-Banner, Scan-Animation, Warteschlangen-Anzeige |
| `js/state.js` | Globaler State (`requestId`, `isAnalyzing`) |
| `js/i18n.js` | i18n Micro-Modul (`initI18n`, `t`, `applyTranslations`) |
| `js/demo.js` | Demo-Bild-Logik (KI-generierte Demo-Fotos durch die echte KI schicken — keine realen Personen, siehe `public/img/demo/LICENSE.md`) |
| `js/stats.js` | Stats-Seite mit Limit-Balken + Countdown |
| `js/dom.js` | DOM-Helpers (`elements`, `escapeHtml`) |
| `js/error-logger.js` | Anonymes Client-Fehler-Logging an `/api/errors` (Fehler-Typ, Phase, Dauer — grober User-Agent, keine PII) |
| `js/telemetry-logger.js` | Anonyme Success-/Performance-Telemetrie an `/api/telemetry` (Gegenstück zum Error-Logger: Timings statt Fehler, ohne Geräteangaben und ohne Vorgangsnummer) |
| `js/client-context.js` | Anonyme Geräte-/Netzwerk-Klassen für die Diagnose (`coarseUserAgent`, Bildschirm-Größenklasse, Netzwerk-Klasse) + Trace-ID |

### Backend (`functions/src/`)

| Modul | Verantwortlich fuer |
|-------|---------------------|
| `index.js` | Cloud-Function-Exports, Secret-Deklarationen (`ADMIN_SECRET_EU`, `MISTRAL_API_KEY_EU`, `NTFY_*_EU`, alle an europe-west1 gebunden) |
| `handle-stats.js` | GET-only Stats-Endpunkt |
| `handle-admin.js` | Admin-Endpunkte: Boost und Reset per Bearer-Secret oder per Knopf aus der Benachrichtigung (HMAC-Link → Bestätigungsseite → POST mit Einmal-Nonce); Maintenance nur per Bearer-Secret |
| `handle-errors.js` | Anonymes Client-Error-Logging (whitelist-validiert, längenbegrenzt; severity ERROR → Log-Bucket `client-diagnostics`) |
| `handle-telemetry.js` | Anonyme Success-/Performance-Telemetrie (Gegenstück zu `handle-errors.js`, severity INFO, eigener Endpoint; verwirft Geräteangaben und Vorgangsnummer) |
| `einreichung.js` | Dasselbe Foto bei einem Neu-Versuch nur einmal: Auftragsnummer aus der Zufallszahl `einreichung`, vorhandenen Auftrag zurückgeben oder weiterführen; dazu die zweite Hälfte des Einlasses: Bild in den Bucket, Platz bestätigen, Task einreihen, antworten oder alles zurücknehmen |
| `handle-enqueue.js` | Queue-Annahme: prüfen, Stundenlimit zählen, Job anlegen, dann weiter in `einreichung.js` |
| `foto-pruefung.js` | Queue-Annahme: Rumpf eines Uploads lesen, Größe und Bildart am Inhalt prüfen; liefert Abweisungen, zählt und antwortet nie selbst |
| `handle-process-job.js` | Queue-Worker: claimt den Job, ruft die Mistral-Pipeline, schreibt das Ergebnis |
| `handle-job-status.js` | Queue: Status-Polling für den Client + Liveness-Herzschlag (`GET`); Abmelden eines noch wartenden Auftrags, nur mit Abhol-Ticket (`DELETE`) |
| `ergebnis-abholung.js` | Queue: fertiges Ergebnis nur mit Abhol-Ticket herausgeben, erstes Abholen samt Einmal-Ticket des Realitäts-Checks festhalten |
| `handle-reap.js` | Queue: Reaper (Minutentakt) für verlassene / hängende / abgelaufene Jobs |
| `handle-erinnerung.js` | Täglicher Lauf, höchstens ein ntfy-Push je Zusage und Woche: erinnert, bevor die halbjährliche ZDR-Nachprüfung (eine Woche vorher) oder die halbjährliche Prüfung der Barrierefreiheit (drei Wochen vorher) fällig wird — inkl. Handlungsanleitung im Text |
| `zusagen.js` | Gemeinsame Fristlogik für datierte öffentliche Zusagen: ZDR-Prüfdatum und Prüfdatum der Barrierefreiheit (Erinnerung + CI-Wächter rechnen mit derselben Definition) |
| `jobs.js` | Queue: Job-Lebenszyklus + Firestore-Zugriff auf die `jobs`-Collection |
| `cloud-tasks.js` | Queue: Cloud-Tasks-Anbindung (+ Lokal-Shim) |
| `queue-storage.js` | Queue: temporäre Bild-Ablage im GCS-Bucket |
| `foto-laden.js` | Queue: ein Foto mit einer Anfrage direkt aus dem Bucket holen, mit Prüfsumme und Wiederholungen |
| `feature-flags.js` | Laufzeit-Feature-Flags (`useBeastAdsCall`, `useGemesseneDauer`; Firestore, 30 s Cache, je Flag ein fail-safe-Wert, siehe `FLAGS.md`) |
| `config.js` | Nur, was bewusst nicht einstellbar ist: Mistral-Modell-IDs, EU-Endpunkt, EU-Datenbank, Upload-Grenze, erlaubte Dateiformate |
| `mistral.js` | Mistral AI: ein Aufruf an `mistral-large-2512` liefert Beschreibung + beide Profile, je Analyse mit einer von mehreren Formvorlagen (`locales/*/muster.js`); ein zweiter, kleiner Aufruf ohne Bild erzeugt die Beast-Werbung |
| `job-pipelines.js` | Der Analyseweg eines Auftrags (`runPipeline`): ein Aufruf an Mistral Large liefert Beschreibung und beide Profile, danach die Beast-Werbung |
| `ueberlast.js` | Was ein Mistral-Aufruf tut, wenn Mistral ablehnt (429) oder kurz weg ist (502, 503, 504); was beim Werbe-Aufruf als kurzer Aussetzer gilt |
| `verbindungsfehler.js` | Verbindungsabriss zu einem fremden Dienst: erkennen, einmal neu versuchen, schon gelesenen Text retten, Grund protokollieren — nur Code und Kurztext, nie Adressen |
| `protokoll-ohne-inhalt.js` | Fehlermeldungen und Kartennamen fürs Betriebsprotokoll, nie mit Text der KI |
| `json-repair.js` | Defensiver JSON-Parser (direkt → heuristisch → json5 → Truncation-Recovery) |
| `json-abgeschnitten.js` | Letzte Stufe davon: eine mitten im Text abgebrochene Antwort retten |
| `throttle.js` | In-Memory-Semaphore + Token-Bucket gegen Mistral-Bursts (seit v1.7.0 in `mistral.js` aktiv) |
| `counter.js` | Firestore-Zaehler: Stundenlimit (rollend), Totals, Stats, Boost, Reset, Maintenance |
| `limit-meldung.js` | Wann die Nachricht „Stundenlimit erreicht“ fällig ist: bei vollem Limit genau eine je Zeitfenster und Limit |
| `animal.js` | Motiv-Entscheidung am Feld `subject` der KI-Antwort (`classifySubject`), Tierart aus dem Beschreibungstext (`detectAnimalType`) + Easter-Egg-Profile |
| `privacy.js` | Privacy-Risiken (`buildPrivacyRisks`): lesbare Adresse und Telefonnummer aus dem Feld `visible_text` der KI-Antwort, Kennzeichen aus dem ganzen Text |
| `middleware.js` | Rate-Limit + IP-Extraktion |
| `upload.js` | Multipart- und JSON-Body-Parsing |
| `auth.js` | HMAC-Admin-Tokens + Nonces |
| `notify.js` | ntfy-Push (Stundenlimit, Wachen, Erinnerung); Fehlerzeile, wenn einer nicht zugestellt wird |
| `domains.js` | Zentrale CORS-Whitelist |
| `i18n.js` | Backend-Locale-Loader |
| `mistral-http.js` | Netzschicht zu Mistral: Anfrage, Zeitgrenzen, Wiederholung bei Überlast |
| `mistral-strom.js` | Den Datenstrom einer Antwort lesen, während sie entsteht, und den Live-Text weitergeben (vorher durch den Kinderschutz) |
| `mistral-antwort.js` | Auswertung der KI-Antwort: Live-Text, fehlende Karten, Maskierung (`escapeXml`) |
| `mistral-ergebnis.js` | Aus der gelesenen Antwort das Ergebnis bauen: Alter bestimmen (lesbar oder nicht), verbindliche Angaben auf die Karten schreiben, beide Profile zusammensetzen |
| `mistral-fehler.js` | Fehlerantworten von Mistral in einen Fehler übersetzen, auch mit HTTP 200 oder mitten im Strom; nur Status und Fehlercode, nie Antworttext |
| `mistral-nachfrage.js` | Fehlende Teile einer Antwort erkennen und aus der Nachfrage nachtragen (eine Regel für „fehlt“); von zwei Versuchen den vollständigeren nehmen |
| `mistral-absage.js` | Hat die KI abgelehnt, ganz (`istAbsage`) oder im Fazit, auf einer Karte, bei den Hebeln? |
| `kurzauftrag.js` | Auftrag und festes Antwortschema für Mistral 5 Nano (vorbereitet, nicht in Betrieb), aus dem normalen Auftrag abgeleitet; Unterschiede in `locales/*/kurzauftrag.js` |
| `sicherheit.js` | Wie sicher sich die KI bei einer Karte ist: Wort oder Zahl, für die Anzeige immer Zahl |
| `auftrag-wechsel.js` | Was am Analyse-Auftrag je Analyse wechselt: die Marken-Sperre hinter dem Bild und die Formvorlage am Ende |
| `mistral-mock.js` | Mistral-Attrappe für Unit-Tests und Emulator (`MISTRAL_MOCK=1`) |
| `lokale-schalter.js` | Schalter nur für lokale Läufe (`MISTRAL_MOCK`, `QUEUE_LOCAL`, `NTFY_STUMM`): wirken nie in der Produktion; steht dort einer auf 1, startet `index.js` nicht |
| `job-helfer.js` | Kleine Entscheidungen im Analyseablauf (Werbe-Schalter, Fehlerarten, Ersatzbeschreibung) |
| `minor-safety.js` | Kinderschutz-Filter für Werbekategorien bei möglicherweise Minderjährigen (Schwelle mit Puffer: `SCHUTZ_BIS`) |
| `minor-safety-fliesstext.js` | Was mit einem Treffer in Fazit, Kartentext oder Überschrift geschieht: melden, Satz entfernen, feste Überschrift, Karte löschen; die Wortprüfungen kommen aus `minor-safety.js` |
| `minor-safety-saetze.js` | Ganze Sätze mit einem Wort der harten Liste entfernen (bei möglicherweise Minderjährigen) und die Live-Anzeige davon frei halten; die Wortprüfung kommt aus `minor-safety.js` |
| `profil-texte.js` | Die eine Liste der Textfelder eines Profils (Fazit, Kartentext, Überschrift), die der Kinderschutz prüft |
| `minor-safety-woerter.js` | Wortlisten des Kinderschutz-Filters: je Thema deutsch und englisch, „nur als Werbe-Eintrag“, harmlose Wendungen (reine Daten, angewandt von `minor-safety.js`) |
| `alters-lesbarkeit.js` | Erkennung nicht lesbarer Altersangaben: erster Satz einer Karte, Altersversuch (Filter, Alterskarte, Live-Anzeige) |
| `alters-auslese.js` | Altersauslese aus dem KI-Text: Zahlwörter, Kategorien, untere und obere Altersgrenze (weitergereicht von `alters-lesbarkeit.js`) |
| `alters-obergrenze.js` | Kann die Person 13 oder jünger sein (`kindBis13`)? Bei 14 bis 18 zählt nur eine Angabe aus bekannten klaren Wörtern, sonst gilt Kind |
| `alters-lesbarkeit-woerter.js` | Wörter, Kategorien und Abkürzungen der Altersauslese (reine Daten, angewandt von `alters-auslese.js` und `alters-lesbarkeit.js`) |
| `betriebsprofil.js` | Betriebswerte aus Firestore (`config/betriebsprofil`): Felder und Bereiche, Cache; ist der Satz nur gerade nicht lesbar, gilt der zuletzt gültig gelesene weiter |
| `analyse-ausgang.js` | Welche Fehlermeldung ein Endzustand eines Auftrags zeigt, und die eine Fehlerzeile dazu („ein Alarm je gescheiterter Analyse“) |
| `meldungs-annahme.js` | Gemeinsames der zwei Annahmestellen für Meldungen des Browsers (`handle-errors.js`, `handle-telemetry.js`): Rumpfprüfung, Wertgrenze, Messwert-Prüfung; die Feldlisten bleiben bei den Annahmestellen |
| `ruecknahme.js` | Zurückgeben, was ein nie analysierter Auftrag belegt: Foto löschen und Platz im Stundenfenster freigeben, beides sofort begonnen — die eine Stelle dafür, abgewartet (auf jedes höchstens fünf Sekunden) |
| `oeffentliche-huelle.js` | Was für jede öffentliche Schnittstelle gilt: `Cache-Control: no-store`, gepackte Anfragen abweisen (von `index.js` um jede öffentliche Function gelegt) |
| `warteschlangen-rechnung.js` | Die eine Rechnung für Einlassgrenze und Wartezeit-Ansage: die engere von zwei Bremsen (Parallelität, Rate) |
| `aufraeum-abfragen.js` | Die Abfragen des Aufräumdienstes und das Abarbeiten ihrer Funde: einzeln abgesichert, mit Zeitgrenze, und ab wann Ausfälle hintereinander ein Alarm sind |
| `aufraeumdienst-lebenszeichen.js` | Lebenszeichen des Aufräumdienstes (nach jedem vollständigen Lauf, höchstens alle zehn Minuten); die tägliche Wache meldet, wenn es älter als 60 Minuten ist |
| `erinnerungs-waechter.js` | Wächter über Läufe und Zustände, deren Ausfall sonst niemand meldet: Lebenszeichen der Erinnerung und der täglichen Wache, nicht zugestellter Push der Erinnerung, Wartungsmodus länger als 60 Minuten an (vom Aufräumdienst je Lauf gerufen) |
| `wachen-hilfen.js` | Was mehrere Wachen brauchen: Zeitgrenze um Datenbank-Zugriffe, Wiener Uhrzeit für die Nachrichten |
| `modell-einstellungen.js` | Erlaubte Mistral-Modelle und was am Aufruf je Modell anders ist; jedes außer Large 3 nur mit bestätigter Datenschutz-Zusage (weitergereicht von `config.js`) |
| `betriebsprofil-lesen.js` | Ein Lesevorgang des Einstellungsdokuments mit Zeitgrenze (von `betriebsprofil.js` gerufen); meldet die Dauer einer zu späten Antwort |
| `betriebsprofil-kopplung.js` | Welche Werte eines Satzes zusammenpassen müssen (reine Rechnung, von `betriebsprofil.js` aufgerufen) |
| `produktiv-satz.js` | Betriebswerte für den echten Betrieb — Quelle für `config/betriebsprofil` |
| `test-satz.js` | Einstellungssatz für die Tests |
| `durchsatz.js` | Gemessene Analysedauer (Wartezeit-Ansage, Einlassgrenze) |
| `kapazitaets-wache.js` | Meldet, wenn Einstellungssatz und Warteschlange auseinanderlaufen |
| `laufzeit-wache.js` | Meldet, wenn Analysen an ihre Zeitgrenze stoßen |
| `wartezeit-wache.js` | Push, wenn eine Analyse länger als 5 Minuten auf ihren Start wartet (vom Aufräumdienst je Lauf gerufen) |
| `guthaben-wache.js` | Push, wenn Mistral wegen der Abrechnung ablehnt, etwa bei leerem Guthaben (vom Arbeiter vermerkt, vom Aufräumdienst gesendet) |
| `werbe-wache.js` | Push, wenn die Beast-Werbung länger als 30 Minuten am Stück ausfällt (vom Aufräumdienst je Lauf gerufen) |
| `statistik.js` | Dauerhafte, anonyme Zähler (Sammlung `statistik`): je 10-Minuten-Fenster Ausgänge und Dauer-Klassen, je Tag Browser-Fehler und Textmenge der KI; der Aufräumdienst zählt vor dem Löschen |
| `db.js` | Firestore-Zugang (benannte Datenbank `malzime-eu`) |

## Externe Abhängigkeiten

| Dienst | Genutzt fuer | Datensouveraenitaet |
|--------|--------------|---------------------|
| **Mistral AI API** | Alle KI-Analysen | Mistral AI SAS, Paris, FR — EU-Hosting Default |
| **Firebase Hosting** | Auslieferung der Seite (HTML, JS, CSS, Bilder) — keine Nutzerdaten; die Schnittstellen ruft der Browser direkt in `europe-west1` auf | Google Ireland Ltd. — Edge-Caches weltweit, Origin EU |
| **Firebase Cloud Functions** | Backend-Runtime | Google Ireland Ltd. — `europe-west1` |
| **Google Cloud Tasks** | Dosierter Job-Dispatch (Queue) | Google Ireland Ltd. — `europe-west1` |
| **Google Cloud Storage** | Temporaere Bild-Ablage der Queue | Google Ireland Ltd. — `europe-west1` |
| **Cloud Firestore** | Zaehler, Maintenance-Flag, Queue-Jobs | Google Ireland Ltd. — `europe-west1` |
| **OpenStreetMap / Nominatim** | Reverse-Geocoding (direkt vom Browser) | OpenStreetMap Foundation, UK |
| **ntfy** | Push-Benachrichtigungen bei Limit | Self-hosted oder ntfy.sh, je nach Setup |

Mistrals Sub-Prozessoren (Cloud-Provider, Compute) können temporär außerhalb der EU operieren, dann mit DSGVO-Schutzmaßnahmen nach Art. 46 (Standardvertragsklauseln). Aktuelle Liste im [Mistral Trust Center](https://trust.mistral.ai/subprocessors).

## SUBJECT-Klassifikation

Der Analyse-Aufruf liefert im JSON die Felder `subject` (`ANIMAL_ONLY | HUMAN | MIXED | OTHER`) und `visible_text`. Beide werden als **Felder** ausgewertet (`job-pipelines.js`):

- Das Motiv entscheidet sich allein am Wert von `subject` (`animal.js: classifySubject()`):
  - `ANIMAL_ONLY` → Tier-Easter-Egg-Pfad (Profile aus `animals.js`, keine zweite KI-Anfrage)
  - `HUMAN` / `MIXED` / `OTHER` → die Profile aus demselben Aufruf werden ausgeliefert
- Der Hinweis auf eine lesbare Adresse oder Telefonnummer liest allein den Wert von `visible_text` (`privacy.js: buildPrivacyRisks()`).

Aus dem zusammengesetzten Text (Profiltext und Kartenwerte) wird nur zweierlei gelesen: welche Tierart das Easter-Egg zeigt (`detectAnimalType()`) und ob ein Kfz-Kennzeichen vorkommt. Eine Zeile in diesem Text entscheidet nichts — ein Wort, das zufällig auf dem Foto oder im Profil steht, macht aus einem Menschen kein Tier.

Fehlt das Feld `subject` oder trägt es keinen der vier Werte, gilt fail-safe `HUMAN` — d.h. kein versehentliches Easter-Egg bei kaputter Mistral-Antwort. Fehlt `visible_text`, gilt: kein sichtbarer Text.

## Fehler-Handling

Da es keine alternativen KI-Provider mehr gibt:

| Mistral-Antwort | Reaktion |
|---|---|
| 200 OK mit auswertbarem JSON | Normale Pipeline weiter |
| Absage der KI (ein Satz statt eines Profils, oder eine lesbare Antwort ohne jedes Profil) | `blocked.profileBlocked` |
| Leere Antwort, Fehlermeldung in der Antwort oder mitten im Strom | ein zweiter Versuch, wenn mindestens 60 s Budget bleiben → sonst `blocked.apiError` |
| JSON nicht parsbar | `json-repair.js` (4 Stufen) → wenn alle scheitern: ein zweiter Versuch → sonst `blocked.apiError` |
| HTTP 429 (Rate-Limit) | `blocked.overloaded` (vorher Wiederholungen mit wachsender Wartezeit, `ueberlast.js`) |
| Sonstiger HTTP-Fehler oder Timeout | `blocked.apiError` |
| Einstellungssatz fehlt oder ungültig | `blocked.configMissing` |

Der User sieht in allen Blocked-Fällen eine erklärende Meldung statt eines internen Server-Fehlers. Das `blockedReason`-Feld in der Response erlaubt frontend-seitiges Mapping zu i18n-Strings.

## JSON-Repair-Strategie

Mistral-API liefert gelegentlich invalides JSON (max-tokens-Truncation, unescapte Inner-Quotes, unescapte Control-Chars). `json-repair.js` versucht in 4 Stufen:

1. **Direkter Parse** — `JSON.parse()` ohne Aenderung.
2. **Heuristik** — Markdown-Fences entfernen, Trailing-Commas, Control-Chars und Inner-Quotes escapen, Slice zum letzten `}`.
3. **json5-Toleranz** — `json5.parse()` toleriert Trailing-Commas, Single-Quotes, Comments.
4. **Truncation-Recovery** — Stack-basierte Suche nach dem letzten sauber geschlossenen Wert, Auffuellen der offenen Brackets in umgekehrter Reihenfolge.

Typografische Anführungszeichen („…“) bleiben zuerst, wie sie sind: In einem Kartentext sind sie gültig. Erst wenn alle Stufen scheitern, laufen 2 bis 4 noch einmal mit geraden Zeichen.

Scheitert auch das, liefert `json-repair.js` `null`. Ein zweites Modell als Rückfall gibt es nicht: Dasselbe Modell wird einmal neu gefragt; bleibt auch das unlesbar, endet die Analyse mit `blocked.apiError` (Tabelle oben). Ist die Antwort lesbar, aber unvollständig (Karten fehlen), fragt `mistral.js` einmal beim selben Modell nach.

## Sicherheits-Architektur

- **CSP** auf `firebase.json` — nur self + OpenStreetMap-Tiles + Nominatim + die fünf Cloud-Run-Adressen unserer Schnittstellen in `europe-west1` (`connect-src`; Liste identisch mit `public/js/api-basis.js`, Wächter `public/__tests__/api-basis.test.js`); dazu `https://foto-lokal.invalid`, die Adresse des Ausweichwegs für unlesbare Fotos — es gibt sie nie (RFC 6761), nur die Hilfsdatei im Browser beantwortet sie
- **CORS** auf den öffentlichen Functions — nur unsere eigenen Ursprünge (`functions/src/domains.js`), keine Platzhalter
- **HSTS** mit Preload
- **Magic-Byte-Validierung** der hochgeladenen Bilder
- **Honeypot-Feld** + **Timing-Check** als Bot-Defense
- **HMAC-signierte Admin-Tokens** mit Nonce-Replay-Schutz (SEC-001/SEC-002)
- **escapeXml()** auf alle dynamischen Prompt-Inhalte (SEC-003)
- **Output-Bounds** auf Profil-Strings (max 800 chars / Kategorie, SEC-004)
- **Maintenance-Kill-Switch** via Firestore-Doc (30s Cache)
- **Per-Instance-Throttle** (`throttle.js` — Semaphore + Token-Bucket, seit v1.7.0 in `mistral.js` aktiv)

## Privacy-Architektur

- EXIF wird client-seitig extrahiert (exifr im Browser)
- GPS erreicht NIE unsere Server — Nominatim und die Kartenkacheln ruft der Browser
  direkt auf, die Koordinaten verlassen das Geraet also sehr wohl, nur nie in Richtung
  malziME (Formulierung nach DOC-2026-08-12-05: die alte Fassung war im Netzwerk-Tab
  widerlegbar). Bei den Demo-Fotos fragt der Browser nichts nach aussen: Adresse und
  Kartenausschnitt ihrer erfundenen Orte liegen in der Seite
- Server bekommt nur: komprimiertes Bild + Kamera-make/model, die Sprache, eine Zufallsnummer des Durchgangs und eine zweite gegen doppeltes Ankommen beim Neu-Versuch (KEIN GPS, KEIN dateTimeOriginal)
- Keine externen Scripts: alles self-hosted (Fonts, Leaflet, exifr, libheif)
- CSP nur self + OpenStreetMap Tiles + Nominatim + die Cloud-Run-Adressen der eigenen Schnittstellen (`europe-west1`)
- Foto und Analysedaten gehen direkt an den EU-Server, nicht über das Auslieferungsnetz von Firebase Hosting (seit 09.09.2026)
- Keine dauerhafte Persistenz: im Queue-Betrieb liegt das Bild kurz im GCS-Bucket und wird unmittelbar nach der Verarbeitung gelöscht; das Job-Dokument spätestens nach 2 h
- Anwendungs-Logs enthalten keine Bildinhalte und keine personenbezogenen Daten — nur Request-ID, Step-Name, Status, Token-Counts
