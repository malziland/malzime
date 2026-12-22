const { getStats, boostLimit, resetCounter, setMaintenanceMode, getMaintenanceStatus } = require("./counter");
const { verifyAdminToken, createNonce, verifyNonce, consumeNonce, cleanupNonces, safeCompare } = require("./auth");

/** @param {unknown} str */
function escapeHtml(str) {
  return String(str).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

const ADMIN_PAGE_STYLE = `*,*::before,*::after{box-sizing:border-box;margin:0}
body{font-family:'Inter',system-ui,sans-serif;background:#0a0c10;color:#c8cdd8;
  display:flex;align-items:center;justify-content:center;min-height:100vh;
  position:relative;overflow:hidden}
body::before{content:'';position:fixed;inset:0;
  background:repeating-linear-gradient(0deg,transparent,transparent 2px,rgba(255,255,255,.015) 2px,rgba(255,255,255,.015) 4px);
  pointer-events:none;z-index:1}
.card{text-align:center;padding:2.5rem 3rem;background:#161921;border:1px solid #1e222d;
  border-radius:12px;position:relative;z-index:2;max-width:400px;width:90%}
.icon{width:64px;height:64px;border-radius:50%;
  display:flex;align-items:center;justify-content:center;margin:0 auto 1.25rem;
  font-size:1.75rem}
.icon--warn{background:rgba(251,191,36,.12);color:#fbbf24}
.icon--ok{background:rgba(74,222,128,.12);color:#4ade80}
.title{font-family:'JetBrains Mono',monospace;font-size:1.1rem;color:#e8ecf4;margin-bottom:.5rem}
.msg{color:#9ca3af;font-size:.9rem;line-height:1.5;margin-bottom:1.25rem}
.btn{display:inline-block;padding:.6rem 1.5rem;background:rgba(56,189,248,.1);
  border:1px solid rgba(56,189,248,.25);border-radius:6px;color:#38bdf8;
  font-size:.9rem;cursor:pointer;transition:background .2s;font-family:inherit}
.btn:hover{background:rgba(56,189,248,.2)}
.link{display:inline-block;padding:.5rem 1.25rem;background:rgba(56,189,248,.1);
  border:1px solid rgba(56,189,248,.25);border-radius:6px;color:#38bdf8;
  text-decoration:none;font-size:.85rem;transition:background .2s}
.link:hover{background:rgba(56,189,248,.2)}
.redirect{color:#6b7280;font-size:.75rem;margin-top:1rem}
.cancel{color:#6b7280;font-size:.8rem;margin-top:.75rem}
.cancel a{color:#9ca3af;text-decoration:none}
.cancel a:hover{color:#e8ecf4}`;

/**
 * SEC-001: Bestaetigungsseite — zeigt Warnung + POST-Formular mit Nonce.
 * Wird bei GET+HMAC angezeigt, fuehrt KEINE Mutation aus.
 * @param {string} action
 * @param {string} title
 * @param {string} message
 * @param {string} nonce
 */
function adminConfirmPage(action, title, message, nonce) {
  const safeTitle = escapeHtml(title);
  const safeMessage = escapeHtml(message);
  const safeAction = escapeHtml(action);
  const safeNonce = escapeHtml(nonce);
  return `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${safeTitle} — malziME</title>
<style>${ADMIN_PAGE_STYLE}</style></head>
<body>
<div class="card">
  <div class="icon icon--warn">&#9888;</div>
  <div class="title">${safeTitle}</div>
  <p class="msg">${safeMessage}</p>
  <form method="POST" action="/api/admin/${safeAction}">
    <input type="hidden" name="nonce" value="${safeNonce}">
    <button type="submit" class="btn">Bestaetigen</button>
  </form>
  <p class="cancel"><a href="/stats">&larr; Abbrechen</a></p>
</div>
</body></html>`;
}

/**
 * Ergebnisseite nach der Mutation. Bei einer Ablehnung (`abgelehnt`) traegt sie
 * das Warnzeichen der Bestaetigungsseite statt des gruenen Hakens (P2-K06).
 * @param {string} title
 * @param {string} message
 * @param {{ abgelehnt?: boolean }} [optionen]
 */
function adminResultPage(title, message, { abgelehnt = false } = {}) {
  const zeichen = abgelehnt
    ? '<div class="icon icon--warn">&#9888;</div>'
    : '<div class="icon icon--ok">&#10003;</div>';
  const safeTitle = escapeHtml(title);
  const safeMessage = escapeHtml(message);
  return `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${safeTitle} — malziME</title><meta http-equiv="refresh" content="3;url=/stats">
<style>${ADMIN_PAGE_STYLE}</style></head>
<body>
<div class="card">
  ${zeichen}
  <div class="title">${safeTitle}</div>
  <p class="msg">${safeMessage}</p>
  <a href="/stats" class="link">Stats ansehen &rarr;</a>
  <p class="redirect">Automatische Weiterleitung in 3 Sekunden&hellip;</p>
</div>
</body></html>`;
}

/* Nach einer gelungenen Aenderung ist die Statistik nur Beiwerk: Ist sie gerade
   nicht lesbar, bleibt die Antwort ein Erfolg (P2-K06). */
const statistikOderNull = () => Promise.resolve(getStats()).catch(() => null);

/** Welche Aktion der Pfad meint. Fuer Token und Nonce, die an die Aktion
   gebunden sind; was wirklich geaendert wird, entscheidet der genaue Pfad
   (AENDERUNGEN).
   @param {string} path */
function aktionAus(path) {
  if (path.includes("maintenance")) return "maintenance";
  if (path.includes("boost")) return "boost";
  if (path.includes("reset")) return "reset";
  return "";
}

/** SEC-01: Konstantzeitiger Vergleich — kein Timing-Seitenkanal aufs Admin-Secret.
   Nur POST: Ein GET aendert nie etwas (bis 22.12.2026 schaltete es mit
   gueltigem Schluessel trotzdem).
   @param {Anfrage} req
   @param {() => string} geheimnis */
function bearerGueltig(req, geheimnis) {
  if (req.method !== "POST") return false;
  const auth = req.headers["authorization"] || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  return Boolean(token && safeCompare(token, geheimnis()));
}

/** Der Link aus der Benachrichtigung: nur zum Oeffnen (GET), nie fuer die Wartung.
 * @param {Anfrage} req
 * @param {string} action
 * @param {() => string} geheimnis */
function linkGueltig(req, action, geheimnis) {
  const token = req.query.hmac || "";
  if (!token || !action || action === "maintenance" || req.method !== "GET") return false;
  return verifyAdminToken(token, action, geheimnis());
}

/** Der Knopf der Bestaetigungsseite: nur zum Absenden (POST).
 * @param {Anfrage} req
 * @param {unknown} nonce
 * @param {string} action
 * @param {() => string} geheimnis */
function nonceGueltig(req, nonce, action, geheimnis) {
  if (!nonce || !action || req.method !== "POST") return false;
  return verifyNonce(nonce, action, geheimnis());
}

/** SEC-001: GET+HMAC → Bestaetigungsseite (KEINE Mutation)
 * @param {Antwort} res
 * @param {string} action
 * @param {() => string} geheimnis */
function zeigeBestaetigung(res, action, geheimnis) {
  const nonce = createNonce(action, geheimnis());
  const [titel, frage] =
    action === "boost"
      ? ["Boost bestaetigen", "Limit um 100 Analysen erhoehen?"]
      : ["Reset bestaetigen", "Stundenzaehler komplett zuruecksetzen?"];
  res.type("html").send(adminConfirmPage(action, titel, frage, nonce));
}

/** SEC-002: Nonce-Replay-Schutz — jede Nonce nur 1x verwendbar. `false`: schon
   verwendet, die Antwort ist gegeben.
   @param {Antwort} res
   @param {string} nonce */
async function loeseNonceEin(res, nonce) {
  const consumed = await consumeNonce(nonce);
  if (!consumed) {
    res.status(403).json({ error: "Nonce already used" });
    return false;
  }
  /* Alte Nonces aufräumen (fire-and-forget) */
  cleanupNonces().catch((err) => {
    console.log(JSON.stringify({ warning: "nonce-cleanup-error", error: err.message }));
  });
  return true;
}

/** SEC-002: Nonce-Auth bekommt immer 100. Custom Amount nur per Bearer.
 * @param {Anfrage} req
 * @param {boolean} perNonce */
function boostBetrag(req, perNonce) {
  if (perNonce) return 100;
  const gewuenscht = Number((req.body && req.body.amount) || 100) || 100;
  return Math.min(Math.max(gewuenscht, 1), 500);
}

/** @param {Antwort} res
 * @param {{ limit?: number|null }} boost
 * @param {{ perNonce: boolean, stats: Kennzahlenstand|null }} lage */
function antworteBoostAbgelehnt(res, boost, { perNonce, stats }) {
  /* Der Grund kommt nur aus dem Boost: Ohne Limit ist er gescheitert, nicht
     an der Obergrenze — auch wenn die Statistik gerade lesbar ist. */
  const grund =
    boost.limit == null ? "Die aktuelle Grenze war nicht lesbar." : `Die Obergrenze (${boost.limit}) ist erreicht.`;
  if (perNonce) {
    res.type("html").send(adminResultPage("Boost abgelehnt", grund, { abgelehnt: true }));
  } else {
    res.json({ ok: false, action: "boost", abgelehnt: true, grund, stats });
  }
}

/** @param {Antwort} res
 * @param {{ amount: number, limit: number|null|undefined, perNonce: boolean, stats: Kennzahlenstand|null }} lage */
function antworteBoostGelungen(res, { amount, limit, perNonce, stats }) {
  if (perNonce) {
    const neu = limit == null ? "" : ` Neues Limit: ${limit}`;
    res.type("html").send(adminResultPage("Boost", `+${amount} Analysen hinzugefuegt.${neu}`));
  } else {
    res.json({ ok: true, action: "boost", limit, stats });
  }
}

/** @param {Anfrage} req
 * @param {Antwort} res
 * @param {Anmeldung} anmeldung */
async function fuehreBoostAus(req, res, { perNonce }) {
  const amount = boostBetrag(req, perNonce);
  /* SEC-2026-08-13-D: Rückgabewert auswerten. Vorher wurde er verworfen und
     die Antwort meldete IMMER Erfolg — auch wenn boostLimit ablehnte
     (Obergrenze erreicht, Grenze nicht lesbar). Genau dann läuft eine Reaktion
     auf einen Überlast-Alarm, und die Antwort muss die Wahrheit sagen (KERN 10:
     Vollzugsmeldung am Rückgabewert, nicht an der Reihenfolge). */
  const boost = await boostLimit(amount);
  const stats = await statistikOderNull();
  if (boost && boost.abgelehnt) return antworteBoostAbgelehnt(res, boost, { perNonce, stats });
  /* P2-K06: Die neue Grenze kommt aus dem Boost selbst. Vorher kam sie aus
     der Statistik; war die gerade nicht lesbar, antwortete ein gelungener
     Boost mit 500 — wer erneut drueckte, erhoehte noch einmal. */
  const limit = boost?.limit ?? stats?.current?.limit ?? null;
  antworteBoostGelungen(res, { amount, limit, perNonce, stats });
}

/** @param {Anfrage} _req
 * @param {Antwort} res
 * @param {Anmeldung} anmeldung */
async function fuehreResetAus(_req, res, { perNonce }) {
  await resetCounter();
  const stats = await statistikOderNull();
  if (perNonce) {
    res.type("html").send(adminResultPage("Reset", "Stundenzaehler zurueckgesetzt."));
  } else {
    res.json({ ok: true, action: "reset", stats });
  }
}

/** Maintenance nur per Bearer-Auth (kein HMAC/Nonce-Flow nötig)
 * @param {Anfrage} req
 * @param {Antwort} res
 * @param {Anmeldung} anmeldung */
async function stelleWartungUm(req, res, { perBearer }) {
  if (!perBearer) {
    res.status(403).json({ error: "Maintenance requires Bearer auth" });
    return;
  }
  const enabled = req.body && req.body.enabled !== undefined ? !!req.body.enabled : true;
  const message = String((req.body && req.body.message) || "").slice(0, 500);
  await setMaintenanceMode(enabled, message);
  const status = await getMaintenanceStatus();
  res.json({ ok: true, action: "maintenance", maintenance: status });
}

/* Nur genau diese Pfade aendern etwas. */
const AENDERUNGEN = new Map([
  ["/boost", fuehreBoostAus],
  ["/api/admin/boost", fuehreBoostAus],
  ["/reset", fuehreResetAus],
  ["/api/admin/reset", fuehreResetAus],
  ["/maintenance", stelleWartungUm],
  ["/api/admin/maintenance", stelleWartungUm],
]);

/** Mutation ausfuehren (POST+Bearer oder POST+Nonce)
 * @param {Anfrage} req
 * @param {Antwort} res
 * @param {string} path
 * @param {Anmeldung} anmeldung */
async function fuehreAenderungAus(req, res, path, anmeldung) {
  if (anmeldung.perNonce && !(await loeseNonceEin(res, anmeldung.nonce))) return;
  const aendere = AENDERUNGEN.get(path);
  if (!aendere) {
    res.status(404).json({ error: "Unknown action" });
    return;
  }
  await aendere(req, res, anmeldung);
}

/** @param {Anfrage} req
 * @param {Antwort} res
 * @param {{ adminSecret: Geheimnis }} secrets */
async function handleAdmin(req, res, secrets) {
  const path = req.path || "";
  const action = aktionAus(path);
  const geheimnis = () => secrets.adminSecret.value();
  const nonce = (req.body && req.body.nonce) || "";

  /* Auth: Bearer (POST), HMAC (GET → Bestaetigungsseite), oder Nonce (POST → Mutation) */
  const perBearer = bearerGueltig(req, geheimnis);
  const perLink = linkGueltig(req, action, geheimnis);
  const perNonce = nonceGueltig(req, nonce, action, geheimnis);
  if (!perBearer && !perLink && !perNonce) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  try {
    if (perLink) zeigeBestaetigung(res, action, geheimnis);
    else await fuehreAenderungAus(req, res, path, { perBearer, perNonce, nonce });
  } catch (err) {
    console.log(JSON.stringify({ warning: "admin-error", error: /** @type {Fehler} */ (err).message }));
    res.status(500).json({ error: "Admin action failed" });
  }
}

module.exports = { handleAdmin };
