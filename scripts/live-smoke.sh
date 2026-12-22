#!/usr/bin/env bash
# malziME Live-Smoke — vier kostenfreie Proben gegen die echte Produktion.
#
# Läuft automatisch am Ende von scripts/deploy.sh (Notschalter SKIP_SMOKE=1)
# und kann jederzeit direkt gestartet werden. Jeder Deploy endet damit mit
# einem Live-Beweis statt mit Hoffnung.
#
# Alle vier Proben enden VOR dem KI-Aufruf und VOR dem Stundenzähler:
# sie kosten nichts, verändern nichts und verfälschen keine Statistik
# (Rezept dokumentiert seit 2026-07-29, Live-Smoke-Regel: immer den Pfad
# messen, den der echte Client nimmt — JSON+Base64 über malzi.me/api/…).
#
# Exit-Codes: 0 = alle Proben wie erwartet · 1 = Abweichung

set -u
BASIS="https://malzi.me"
FEHLER=0

probe() { # $1 Beschreibung, $2 erwarteter HTTP-Code, $3 Methode, $4 Pfad, $5 Body (leer = GET ohne Body)
  local IST
  if [ -n "$5" ]; then
    IST=$(curl -s -o /dev/null -w "%{http_code}" --max-time 20 -X "$3" "$BASIS$4" -H "Content-Type: application/json" -d "$5")
  else
    IST=$(curl -s -o /dev/null -w "%{http_code}" --max-time 20 "$BASIS$4")
  fi
  if [ "$IST" = "$2" ]; then
    printf "  \033[32m✓\033[0m %s: HTTP %s\n" "$1" "$IST"
  else
    printf "  \033[31m✗\033[0m %s: SOLL HTTP %s, IST HTTP %s\n" "$1" "$2" "$IST"
    FEHLER=1
  fi
}

echo "Live-Smoke gegen $BASIS (kostenfrei, ohne Zustandsänderung)"

# 0) ZUERST den Wartungsmodus abfragen.
#
#    BEFUND 01.09.2026: Bei aktivem Wartungsmodus antwortet /api/enqueue mit
#    503 (handle-enqueue.js, noch vor jeder Validierung). Die Proben unten
#    erwarten 400 bzw. 403 — der Smoke meldete deshalb ROT und nannte nur
#    "SOLL 400, IST 503". Wer das im Ernstfall liest, sucht den Fehler in der
#    Auslieferung, obwohl bloss die Wartung noch an ist. Ein Messmittel, das
#    die falsche Ursache nennt, kostet mehr Zeit als gar keines.
#
#    Kein stiller Durchwinken: Der Lauf bricht ab und sagt, was zu tun ist.
WARTUNG=$(curl -s --max-time 20 "$BASIS/api/stats" | grep -o '"maintenance":{"enabled":[a-z]*' | grep -o '[a-z]*$' || true)
if [ "$WARTUNG" = "true" ]; then
  printf "  \033[33m?\033[0m Wartungsmodus ist AN — die Proben unten koennen nicht messen.\n"
  echo
  echo "ERGEBNIS: NICHT MESSBAR (kein Fehler, aber auch kein Beleg)."
  echo "  Der Einlass antwortet im Wartungsmodus mit 503, bevor er irgendetwas"
  echo "  prueft. Erst ausschalten, dann erneut messen:"
  echo "    sh scripts/wartungsmodus.sh aus"
  exit 2
fi

# 1) Kompletter Request-Weg: Body ankommen, Base64 dekodieren, Validierung
#    erreichen — BMP steht nicht auf der Erlaubt-Liste und MUSS 400 geben.
probe "Upload-Weg (BMP → Ablehnung)" 400 POST "/api/enqueue" '{"imageBase64":"aGFsbG8gbWFsemlNRQ==","mimeType":"image/bmp","lang":"de"}'

#    Zusatz-Schärfe: die Ablehnung muss die ECHTE Validierungs-Meldung sein
#    (nicht irgendein anderer 400er).
ANTWORT=$(curl -s --max-time 20 -X POST "$BASIS/api/enqueue" -H "Content-Type: application/json" -d '{"imageBase64":"aGFsbG8gbWFsemlNRQ==","mimeType":"image/bmp","lang":"de"}')
case "$ANTWORT" in
  *"Invalid file type"*) printf "  \033[32m✓\033[0m Ablehnungs-Text: echte Dateityp-Validierung\n" ;;
  *) printf "  \033[31m✗\033[0m Ablehnungs-Text unerwartet: %.80s\n" "$ANTWORT"; FEHLER=1 ;;
esac

# 2) Bot-Schutz: gefülltes Honeypot-Feld MUSS 403 geben.
probe "Honeypot" 403 POST "/api/enqueue" '{"imageBase64":"aGFsbG8=","mimeType":"image/jpeg","lang":"de","website":"bot"}'

# 3) Admin-Schutz: ungültige Nonce MUSS 403 geben (keine Mutation möglich).
probe "Admin-Zugriffsschutz" 403 POST "/api/admin/boost" '{"nonce":"ungueltig"}'

# 4) Lebenszeichen: öffentliche Stats MUSS 200 geben.
probe "Stats-Endpunkt" 200 GET "/api/stats" ""

# 4a) DIREKTWEG (seit 09.09.2026): Der Browser ruft die Dienste im Betrieb
#     nicht mehr über Hosting (Auslieferungsnetz), sondern direkt unter ihrer
#     Cloud-Run-Adresse in europe-west1 auf. Das geht nur, wenn der Dienst
#     einem Aufruf von https://malzi.me per CORS zustimmt. Diese Probe stellt
#     die Vorab-Anfrage des Browsers nach (OPTIONS mit Origin) und verlangt die
#     Zustimmung genau für unseren Ursprung; die Negativprobe verlangt, dass ein
#     fremder Ursprung KEINE Zustimmung bekommt. Die Adresse kommt aus der
#     einen Quelle im Client (public/js/api-basis.js), nicht aus diesem Skript.
DIREKT_ENQUEUE=$(grep -o 'https://enqueue-[a-z0-9-]*\.a\.run\.app' public/js/api-basis.js | head -1 || true)
if [ -z "$DIREKT_ENQUEUE" ]; then
  printf "  \033[31m✗\033[0m Direktweg: keine Cloud-Run-Adresse in public/js/api-basis.js gefunden\n"
  FEHLER=1
else
  CORS_EIGEN=$(curl -s -D - -o /dev/null --max-time 20 -X OPTIONS "$DIREKT_ENQUEUE/api/enqueue" \
    -H "Origin: https://malzi.me" -H "Access-Control-Request-Method: POST" \
    -H "Access-Control-Request-Headers: content-type" | tr -d '\r' | grep -i '^access-control-allow-origin:' | awk '{print $2}' || true)
  # Die Kopfzeilen zuerst festhalten: Scheitert curl, gibt es auch keine
  # Zustimmungszeile — das darf nicht als bestandene Negativprobe gelten.
  KOPF_FREMD=$(curl -s -D - -o /dev/null --max-time 20 -X OPTIONS "$DIREKT_ENQUEUE/api/enqueue" \
    -H "Origin: https://boese.example" -H "Access-Control-Request-Method: POST" | tr -d '\r' || true)
  if [ "$CORS_EIGEN" = "https://malzi.me" ]; then
    printf "  \033[32m✓\033[0m Direktweg: %s stimmt Aufrufen von https://malzi.me zu\n" "$DIREKT_ENQUEUE"
  else
    printf "  \033[31m✗\033[0m Direktweg: %s antwortet ohne CORS-Zustimmung für https://malzi.me (IST: '%s')\n" "$DIREKT_ENQUEUE" "$CORS_EIGEN"
    FEHLER=1
  fi
  if ! grep -q '^HTTP/' <<<"$KOPF_FREMD"; then
    printf "  \033[31m✗\033[0m Direktweg-Negativprobe: NICHT MESSBAR — keine Antwort auf die Anfrage mit fremdem Ursprung\n"
    FEHLER=1
  elif ! grep -qi '^access-control-allow-origin:' <<<"$KOPF_FREMD"; then
    printf "  \033[32m✓\033[0m Direktweg-Negativprobe: fremder Ursprung bekommt keine Zustimmung\n"
  else
    printf "  \033[31m✗\033[0m Direktweg-Negativprobe: fremder Ursprung bekommt CORS-Zustimmung — Server-CORS zu weit\n"
    FEHLER=1
  fi
fi

# 5) OPS-2026-08-13-42/K3: Kennungs-Rückmessung. Die vier Proben oben galten
#    schon VOR dem Deploy — ein wirkungsloser Hosting-Deploy (Teil-Upload,
#    falsches Ziel, CDN) wäre von ihnen nicht zu unterscheiden. Wird eine
#    erwartete Buster-Version übergeben (deploy.sh tut das nur bei Hosting im
#    Ziel), liest diese Probe den AUSGELIEFERTEN Buster von / zurück und
#    vergleicht. So misst der Smoke die Wirkung, nicht nur die Erreichbarkeit
#    (KERN 10: den ausgelieferten Stand auslesen, nicht "deployt" behaupten).
ERWARTETE_VERSION="${1:-}"
if [ -n "$ERWARTETE_VERSION" ]; then
  LIVE_BUSTER=$(curl -s --max-time 20 "$BASIS/" | grep -o 'styles\.css?v=[0-9]*' | head -1 | grep -o '[0-9]*$' || true)
  if [ -z "$LIVE_BUSTER" ]; then
    printf "  \033[31m✗\033[0m Kennung: Buster auf / nicht lesbar — kein bestandener Beweis\n"
    FEHLER=1
  elif [ "$LIVE_BUSTER" = "$ERWARTETE_VERSION" ]; then
    printf "  \033[32m✓\033[0m Kennung: ausgelieferter Buster %s == erwartet\n" "$LIVE_BUSTER"
  else
    printf "  \033[31m✗\033[0m Kennung: ausgeliefert %s, erwartet %s — Hosting-Deploy wirkungslos?\n" "$LIVE_BUSTER" "$ERWARTETE_VERSION"
    FEHLER=1
  fi
fi

# 6) DER EINSTELLUNGSSATZ (seit v4.4, 30.08.2026).
#    Ohne ihn läuft keine Analyse — das ist Absicht. Diese Probe stellt fest,
#    ob er in der Produktion wirklich gilt, und zwar OHNE eine Analyse
#    auszulösen: Der Stats-Endpunkt nennt das geltende Stundenlimit, und das
#    kommt seit v4.4 ausschließlich aus dem Satz.
#
#    WARUM DAS NÖTIG IST: Der Deploy und das Anlegen des Satzes sind zwei
#    getrennte Schritte. Wird der zweite vergessen, läuft die Seite, nimmt
#    Fotos an — und JEDE Analyse scheitert. Ohne diese Probe fiele das erst
#    einem Teilnehmer auf.
STATS=$(curl -s --max-time 20 "$BASIS/api/stats" || true)
LIMIT_LIVE=$(printf '%s' "$STATS" | grep -o '"limit":[0-9]*' | head -1 | grep -o '[0-9]*$' || true)
if [ -z "$LIMIT_LIVE" ]; then
  printf "  \033[31m✗\033[0m Einstellungssatz: kein Stundenlimit in /api/stats — gilt der Satz?\n"
  FEHLER=1
elif [ "$LIMIT_LIVE" -gt 0 ] 2>/dev/null; then
  printf "  \033[32m✓\033[0m Einstellungssatz gilt: Stundenlimit %s aus der Datenbank\n" "$LIMIT_LIVE"
else
  printf "  \033[31m✗\033[0m Einstellungssatz: Stundenlimit ist »%s« — unbrauchbar\n" "$LIMIT_LIVE"
  FEHLER=1
fi

if [ "$FEHLER" = "0" ]; then
  echo "ERGEBNIS: Live-Smoke grün — alle Proben wie erwartet."
  exit 0
else
  echo "ERGEBNIS: Live-Smoke ROT — Abweichung an der Produktion! Störungs-Rezepte: docs/RUNBOOK.md." >&2
  exit 1
fi
