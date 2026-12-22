# Betriebswerte

**Alle einstellbaren Zahlen von malziME stehen in Firestore, in genau einem
Dokument.** Im Programmcode steht keine davon ein zweites Mal.

Umgestellt wird ohne Auslieferung: ein Feld ändern, dreißig Sekunden warten.

---

## Die eine Regel

> Jeder einstellbare Wert existiert **genau einmal** — im Einstellungssatz.
> Es gibt keine Rückfallwerte im Code.

Der Grund ist Erfahrung, nicht Ästhetik. Zwei Orte für dieselbe Zahl laufen
früher oder später auseinander, und dann hängt es vom Aufrufweg ab, welche
gilt. Dieser Fehler zeigt sich nicht beim Testen — er zeigt sich, wenn jemand
eine Einstellung ändert und nichts passiert.

**Ohne gültigen Satz läuft keine Analyse.** Das ist Absicht: Ein
Konfigurationsfehler soll auffallen, nicht monatelang unbemerkt bleiben.

**Die Datenbank ist die Wahrheit, `functions/src/produktiv-satz.js` die Kopie,
aus der das Anlege-Skript schreibt.** Vor jedem Deploy vergleicht
`verify-infrastructure.sh` beide feldweise (`scripts/betriebsprofil-vergleichen.js`);
eine Abweichung stoppt die Auslieferung. Grund: Am 30.08.2026 wurde das Repo
geändert und die Datenbank danach mit einem älteren Stand beschrieben — zwei
Tage lang wichen acht Felder ab, sieben davon in den Ersatz-Profilen, ohne
Signal (OPS-2026-09-01-02).

---

## Das Dokument

Firestore-Datenbank `malzime-eu`, Dokument **`config/betriebsprofil`**:

```json
{
  "aktiv": "t1-normal",
  "modell": "mistral-large-2512",
  "profile": {
    "t1-normal": { … alle Werte … },
    "t1-langsam": { … }
  }
}
```

**Umstellen heißt: das Feld `aktiv` ändern.** Alle Werte des Satzes ziehen
mit.

**Das Feld `modell` wählt das Mistral-Modell** (seit 19.11.2026). Erlaubt sind
nur die Modelle mit eigenen Einstellungen in `functions/src/modell-einstellungen.js`
(`MODELL_EINSTELLUNGEN`: Large 3, Large 4 und, vorbereitet, Mistral 5 Nano). Jedes
außer Large 3 rechnet nur, wenn daneben das Feld `modellFreigabe` denselben Modellnamen trägt; das
Umschalt-Skript schreibt es mit (docs/RUNBOOK.md, 3c). Jeder andere Wert legt den
Satz still. Fehlt das Feld, gilt die Vorgabe `MISTRAL_MODEL` aus `config.js`.
Der aktive Satz muss zum gewählten Modell passen (genug Text), sonst wird er
abgelehnt. Zeitgrenze des Aufrufs, Werbe-Aufruf, Ersatz-Wartezeit und Tipp-Anlauf wechseln
mit dem Modell. Umgeschaltet wird mit `scripts/modell-umschalten.js`, das vor
dem Schreiben beides prüft (`docs/RUNBOOK.md`, Abschnitt 3c). Der Abgleich vor
der Auslieferung duldet jedes erlaubte Modell: Es ist ein Schalter für den
Betrieb, kein Wert aus dem Repo.

Ein Satz muss **vollständig** sein. Fehlt ein Feld, wird der ganze Satz
abgelehnt — es gibt nichts, womit sich das fehlende Feld ersetzen ließe.

---

## Die Werte

### 1 · Die KI-Aufrufe

| Feld | heute | Bedeutung |
|---|---|---|
| `singleLargeTimeoutMs` | 410000 | Obergrenze für einen Analyse-Aufruf; jedes Modell hat eine eigene, kleinere (`modell-einstellungen.js`: Large 3 300 s, Large 4 und Nano 200 s) |
| `singleLargeMaxTokens` | 16000 | Wie viel Text die KI ausgeben darf |
| `mistralTimeoutMs` | 90000 | Zeitgrenze der übrigen Aufrufe |
| `requestBudgetMs` | 480000 | Gesamtbudget eines Durchlaufs |

### 2 · Andrang und Einlass

| Feld | heute | Bedeutung |
|---|---|---|
| `parallelitaet` | 15 | Wie viele Analysen gleichzeitig laufen |
| `queueRatePerSekunde` | 0.5 | Wie schnell die Warteschlange Aufträge losschickt |
| `warteschlangeTiefe` | 100 | Ab wie vielen Wartenden abgelehnt wird, wenn keine gemessene Dauer vorliegt |
| `durchschnittsdauerSekunden` | 80 | Ausgangswert der Wartezeit-Ansage, gemessen an Large 4; je Modell mal `dauerFaktor` (`modell-einstellungen.js`: Large 3 0,5, Large 4 1, Nano 0,6), nur solange keine gemessene Dauer vorliegt |
| `stundenlimit` | 500 | Analysen pro Zeitfenster |
| `stundenfensterMinuten` | 60 | Größe dieses Fensters |
| `adressLimit` | 500 | Anfragen je Internetanschluss |
| `adressfensterMs` | 600000 | Größe dieses Fensters |

### 3 · Der Notaufschlag

| Feld | heute | Bedeutung |
|---|---|---|
| `boostFaktor` | 2 | Höchstens das Doppelte des Stundenlimits |
| `boostFristMs` | 7200000 | Wie lange ein Aufschlag gilt |

### 4 · Rücksicht auf den KI-Anbieter

| Feld | heute | Bedeutung |
|---|---|---|
| `drosselMaxParallel` | 15 | Gleichzeitige Aufrufe an Mistral |
| `drosselWartelimitMs` | 360000 | Wie lange ein Aufruf auf seinen Platz wartet |
| `tokenAbstandGrossMs` | 1000 | Mindestabstand zwischen zwei KI-Aufrufen (je Server-Instanz) |
| `ueberlastWarteMs` | 10000 | Wartezeit vor der ersten Wiederholung, wenn Mistral ablehnt oder kurz weg ist; jede weitere verdoppelt sich |
| `ueberlastVersuche` | 4 | Wie oft wiederholt wird, bevor der Auftrag als blockiert endet |

**Was die beiden letzten Werte tun (seit 08.09.2026):** Lehnt Mistral den
Analyse-Aufruf ab (HTTP 429, Limit erreicht) oder ist der Dienst kurz weg (502,
503, 504), wartet der Auftrag 10, 20, 40 und 80 Sekunden und versucht es
jeweils wieder. Der Platz in der Warteschlange bleibt dabei belegt, das nimmt
Last von Mistral. Für das Kind vor dem Bildschirm ist das eine längere
Wartezeit, kein Fehler. Vorher gab es eine Wiederholung nach 2 Sekunden, und
die war bei einem Limit von 15 Aufrufen je Minute wirkungslos: Am 08.09.
scheiterten so 6 von 47 Analysen einer Klasse. Die Reihe ist an den Messdaten
dieses Vormittags nachgerechnet (Herleitung in
`functions/src/produktiv-satz.js`). Die Summe der Wartezeiten muss unter dem
Gesamtbudget liegen, sonst wird der Satz abgelehnt. Jede Wiederholung steht als
Zeile `mistral-wiederholung` im Log, mit Wartezeit und einer etwaigen
Retry-After-Angabe von Mistral.

Für den zweiten, kleinen Aufruf einer Analyse (die Beast-Werbung) gilt die
ganze Reihe nicht: Er hat fest 30 Sekunden und kommt damit auf höchstens EINE
Wiederholung nach 10 Sekunden (10 s + 20 s wären schon die 30). Scheitert er,
bleibt die Werbeliste aus dem Analyse-Aufruf stehen — das Kind bekommt sein
Ergebnis. Bei einem kurzen Aussetzer (429, 502, 503, 504, Zeitgrenze,
Verbindungsabriss) steht dazu eine Warnung im Log (`beast-ads-failed`), bei
einer Antwort ohne verwertbare Einträge nur die gewöhnliche Protokollzeile, bei
jedem anderen Fehlschlag eine Fehlerzeile. Fällt die Werbung länger aus, gleich aus welchem dieser
Gründe, meldet das die Werbe-Wache (`docs/ERROR-ALERTING.md`).

### 5 · Fristen und Aufräumen

| Feld | heute | Bedeutung |
|---|---|---|
| `jobAufbewahrungMs` | 7200000 | Wie lange ein Auftrag höchstens liegt |
| `zustellfensterMs` | 900000 | Abholfenster für das Ergebnis |
| `livenessGnadenfristMs` | 480000 | Karenz, bevor ein Wartender als weg gilt |
| `verarbeitungsZeitlimitMs` | 540000 | Ab wann ein laufender Auftrag als hängend gilt |
| `wartendesHoechstalterMs` | 2100000 | Absolutes Höchstalter eines Wartenden |
| `aufraeumStapel` | 200 | Wie viele Aufträge je Aufräumlauf |
| `ticketGueltigkeitMs` | 1800000 | Gültigkeit der Verwaltungs-Knöpfe |

---

## Vier Obergrenzen sind Zusagen

Bei vier Feldern ist die zulässige Obergrenze **nicht** großzügig gewählt,
sondern exakt das, was eine öffentliche Seite verspricht — drei stehen in der
Datenschutzerklärung, eine auf der Statistik-Seite:

| Feld | Obergrenze | Seite | Wortlaut dort |
|---|---|---|---|
| `jobAufbewahrungMs` | höchstens 2 Stunden | `public/datenschutz.html` | „Wird es nie abgeholt: nach rund 2 Stunden.“ |
| `zustellfensterMs` | höchstens 15 Minuten | `public/datenschutz.html` | „Rund 15 Minuten, nachdem dein Browser es abgeholt hat.“ |
| `adressfensterMs` | höchstens 10 Minuten | `public/datenschutz.html` | „Rund 10 Minuten, nur im Arbeitsspeicher, nie auf einer Festplatte.“ |
| `stundenfensterMinuten` | höchstens 60 Minuten | `public/stats.html` | „Analysen in der letzten Stunde“ |

Die Tabelle wird geprüft (`oeffentliche-zahlen-gegen-satz.test.js`): Jede
Obergrenze muss die der Feldliste sein, jeder Wortlaut auf der genannten Seite
stehen. Ändert sich dort ein Satz, wird der Test rot, bis diese Tabelle
nachgezogen ist.

Der Einstellungssatz kann diese Fristen nur **verkürzen**. Wäre es anders,
ließe sich eine öffentliche Zusage mit einem Datenbankeintrag brechen —
während die Erklärung auf der Website weiter dasselbe sagt.

Das gilt auch für einen fehlenden oder ungültigen Satz: Die zwei Löschfristen
hängen nicht an ihm. Der Aufräumdienst löscht dann nach genau diesen
Obergrenzen (jeder Auftrag samt Foto nach 2 Stunden, ein abgeholtes Ergebnis
nach 15 Minuten). Was ohne gültigen Satz steht, ist das vorzeitige Abräumen
wartender und hängender Aufträge — dafür gibt es keine zugesagte Frist, und die
Werte dazu kommen nur aus dem Satz (`aufraeumer-loescht-ohne-satz.test.js`).

**Wer eine dieser Grenzen anheben will, ändert zuerst die Seite, auf der die
Zusage steht.**

Zwei weitere Zahlen stehen in einem öffentlichen Text, ohne dass eine
Obergrenze sie hält: `adressLimit` (mit `adressfensterMs`) und `stundenlimit`
in den Nutzungsbedingungen, Abschnitt „Automatisierte Zugriffe" (deutsch und
englisch). Derselbe Test hält beide Fassungen gegen
`functions/src/produktiv-satz.js`. Wer einen dieser Werte im Betrieb umstellt,
zieht die Nutzungsbedingungen nach.

---

## Was ausdrücklich nicht einstellbar ist

Nicht jede Zahl darf sich im Betrieb ändern lassen. Ein Eintrag in der
Datenbank ist in Sekunden geändert: ohne Commit, ohne Review, ohne Spur im
offenen Quelltext.

Für eine Zeitgrenze ist das genau richtig. Für eine Zusage wäre es fatal.
Stünde dort der KI-Endpunkt, könnte ein einziger Schreibzugriff die Analyse
still auf einen Server außerhalb der EU umlenken — während die Website weiter
dasselbe verspricht, der Quelltext auf GitHub unverändert bleibt und die
Prüfsummen unter `malzi.me/build-info.json` weiter stimmen. Der Bruch wäre von
außen nicht nachweisbar.

Im Code bleiben deshalb, jeweils mit ausgeschriebener Begründung an Ort und
Stelle:

| bleibt im Code | Grund |
|---|---|
| EU-Endpunkt `api.eu.mistral.ai` | Datenschutzzusage |
| EU-Datenbank `malzime-eu` | Datenschutzzusage |
| Welche KI-Modelle überhaupt wählbar sind, mit ihren Grenzen (`MODELL_EINSTELLUNGEN`) | Zusage, welches Modell rechnen kann; gewählt wird im Satz (Feld `modell`), nur aus dieser Liste |
| Upload-Obergrenze 25 MB | Sicherheitsgrenze |
| Erlaubte Dateiformate | Sicherheitsliste |
| Gekürzte Feldlängen der Fehlerprotokolle | Datenschutz in Zahlenform |
| Langsamste gemessene KI-Geschwindigkeit | Messergebnis, kein Sollwert |
| Schwellen der Wachen (z. B. Wartezeit-Alarm ab mehr als 5 Minuten, höchstens eine Nachricht je 30 Minuten) | sagen, wann jemand Bescheid bekommt, ändern keinen Ablauf |
| Format der dauerhaften Zähler (10-Minuten-Fenster, Dauer-Klassen) | eine Änderung machte alle bisherigen Zähler unvergleichbar |

Zwei Mechanismen halten die Trennung aufrecht:

1. **Der Satz kann diese Werte nicht übernehmen.** Gelesen werden
   ausschließlich die bekannten Zahlenfelder und die zwei Wahlfelder `aktiv`
   und `modell`; `modell` nur aus der Liste im Code. Alles andere im Dokument
   wird ignoriert.
2. **`scripts/pruefe-doppelte-werte.py` geht vom Code aus** — nicht von dieser
   Liste — und verlangt für jede Zahlenkonstante, die es erkennt
   (Grenze: docs/WAECHTER.md), eine von zwei Antworten: Sie
   steht im Satz (dann darf sie im Code nicht noch einmal stehen), oder sie
   trägt einen Kommentar `BLEIBT IM CODE — <Grund>`. Alles andere hält die
   Auslieferung an. Läuft in der Pipeline und vor jedem Push.

---

## Was die Werte im Betrieb bewirken — und was nicht

Zwei Grenzen halten seit dem 30.08.2026 nachweislich, auch bei Andrang:

**Die Einlassgrenze** (`warteschlangeTiefe`) wird nicht mehr überschritten.
Bis dahin zählte der Einlass und legte den Auftrag erst später an — bei
gleichzeitigem Andrang kamen alle durch (gemessen: 200 bei einer Grenze von
155). Jetzt prüft jeder Auftrag nach dem Anlegen seine eigene Position.
Gemessen nach der Reparatur: **156 bei Grenze 155**.

**Das Stundenlimit** (`stundenlimit`) fällt nicht mehr aus. Der Zähler schreibt
in ein einzelnes Dokument und stand bei Andrang Schlange — die Bremse fiel im
Test 206-mal aus. Jetzt springt ein zweiter Weg ein, der nur zählt und keine
Sperre braucht. Gemessen nach der Reparatur: **0 Ausfälle**.

Beide Reparaturen sind in `docs/SECURITY-MODEL.md` ausführlich beschrieben.

## Die Riegel

**Ein Satz wird geprüft, bevor er gilt.** Abgelehnt wird er, wenn:

- ein Pflichtfeld fehlt
- ein Wert keine positive Zahl ist
- ein Wert außerhalb seines zulässigen Bereichs liegt
- die erlaubte Textmenge nicht in die erlaubte Zeit passt
- eine Einzelgrenze über dem Gesamtbudget liegt
- das Budget über dem liegt, was Google der Funktion gibt
- das Zustellfenster über der Aufbewahrung liegt
- das Hänge-Limit (`verarbeitungsZeitlimitMs`) unter dem liegt, was Google der
  Funktion gibt (540 s) — sonst gälte eine Analyse als gescheitert, während sie
  noch läuft
- das Budget dem Werbe-Aufruf (30 s) und dem Abschluss (10 s) keinen Platz mehr
  lässt, also über 500 s liegt
- die Karenz (`livenessGnadenfristMs`) unter 2 Minuten liegt — sonst würde als
  verlassen abgeräumt, wer noch wartet
- das Höchstalter eines Wartenden und das Hänge-Limit zusammen über der Aufbewahrung
  liegen — sonst würde ein Auftrag gelöscht, während er noch wartet oder rechnet

Die letzten vier koppeln einen Wert an eine feste Größe des Programms
(`betriebsprofil-kopplung.test.js`, je mit dem Fall genau auf der Grenze).

Die Kopplungsprüfung „Textmenge muss in die Zeit passen" ist der Riegel gegen
den Ausfall vom 17. August 2026. Sie lief früher nur beim Start der Funktion;
jetzt prüft sie **jeden** Satz, auch die, die erst im Betrieb entstehen.

**Ein abgelehnter Satz meldet sich sofort.** Ein Firestore-Auslöser (`satzWache`)
feuert im Moment der Änderung und schickt eine Nachricht auf beide Kanäle: bei
einem gültigen Satz die übernommenen Werte, bei einem abgelehnten den Grund im
Klartext plus einen Fehlereintrag, der die Alarmierung auslöst.

Ohne diesen Auslöser hätte sich ein kaputter Satz erst gemeldet, wenn jemand
eine Analyse versucht — nachts also gar nicht.

---

## Beim Ausliefern: die Reihenfolge zählt

> **Erst den Einstellungssatz anlegen, dann ausliefern.**

Umgekehrt stünde zwischen Auslieferung und Anlegen ein Zeitraum, in dem keine
Analyse läuft. Der Satz kann gefahrlos vorher angelegt werden — die alte
Fassung liest ihn nicht.

```bash
# 1. ANSEHEN, was geschrieben würde — schreibt noch nichts
node scripts/betriebsprofil-anlegen.js

# 2. Wirklich schreiben. Das Skript misst danach nach und sagt
#    ausdrücklich "Bereit fuer den Deploy" — oder bricht ab.
node scripts/betriebsprofil-anlegen.js --ausfuehren

# 3. Erst danach ausliefern
bash scripts/deploy.sh
```

Das Skript hat vier Sicherungen, weil es in die Produktionsdatenbank schreibt:

- Es **weigert sich**, wenn `FIRESTORE_EMULATOR_HOST` gesetzt ist — dann wäre
  der Emulator gemeint, nicht die echte Datenbank.
- Es zeigt zuerst nur an und verlangt `--ausfuehren`.
- Es überschreibt einen vorhandenen Satz nicht ohne `--ueberschreiben`.
- Es prüft jeden Satz **vor** dem Schreiben mit derselben Funktion, die auch
  im Betrieb entscheidet — und liest danach zurück, statt Erfolg zu behaupten.

### Zwei vorbereitete Sätze

| Satz | wofür |
|---|---|
| `t1-normal` | der Alltag |
| `t1-langsam` | wenn die KI langsamer wird (der Fall vom 28.08.2026) |

Umstellen heißt: `aktiv` auf einen dieser Namen setzen. Kein Deploy, wirksam
binnen dreißig Sekunden.

## Zurück auf einen früheren Stand

Die Rückwege stehen an einer Stelle: [RUNBOOK.md](RUNBOOK.md), Abschnitt
„Rollback-Hebel". Für den Einstellungssatz heißt zurück: `aktiv` wieder auf den
vorherigen Namen setzen, oder, wenn beide Profile den neuen Wert tragen, die
Änderung per `git revert` zurücknehmen und den Satz aus
`functions/src/produktiv-satz.js` neu schreiben
(`node scripts/betriebsprofil-anlegen.js --ausfuehren --ueberschreiben`).
