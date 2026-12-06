"use strict";
/* Messege Api — zero-dependency server (Node 18+). Works on Render out of the box. */
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

// Minimal .env loader (local use). On Render, set variables in the dashboard instead.
try {
  for (const line of fs.readFileSync(path.join(__dirname, ".env"), "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
  }
} catch (_) { /* no .env file — fine */ }

const PORT = Number(process.env.PORT) || 3000;
const GRAPH_VERSION = process.env.GRAPH_API_VERSION || "v22.0";
const PUBLIC = path.join(__dirname, "public");
const ACCESS_USER = process.env.ACCESS_USER || "admin";
const ACCESS_PASSWORD = process.env.ACCESS_PASSWORD || "";

const MIME = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg",
  ".ico": "image/x-icon", ".txt": "text/plain; charset=utf-8", ".webp": "image/webp" };

const configReady = () => {
  const t = process.env.WHATSAPP_TOKEN, p = process.env.PHONE_NUMBER_ID;
  return Boolean(t && p && !t.startsWith("YOUR_") && !p.startsWith("YOUR_"));
};
const normalizePhone = v => String(v || "").replace(/\D/g, "");
const validPhone = n => /^\d{8,15}$/.test(n);
const httpError = (status, message, details) => Object.assign(new Error(message), { status, details });

const baseHeaders = {
  "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Referrer-Policy": "strict-origin-when-cross-origin"
};
function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...baseHeaders, ...headers });
  res.end(body);
}
const sendJson = (res, status, obj) => send(res, status, JSON.stringify(obj), { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });

/* ---------- rate limit: 60 API requests / minute / IP ---------- */
const hits = new Map();
const clientIp = req => (req.headers["x-forwarded-for"] || "").split(",")[0].trim() || req.socket.remoteAddress || "unknown";
function limited(req) {
  const now = Date.now(), ip = clientIp(req);
  const rec = (hits.get(ip) || []).filter(t => now - t < 60000);
  rec.push(now); hits.set(ip, rec);
  return rec.length > 60;
}
setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (!v.some(t => now - t < 60000)) hits.delete(k); }, 60000).unref();

/* ---------- optional password protection (set ACCESS_PASSWORD) ---------- */
const sha = s => crypto.createHash("sha256").update(String(s)).digest();
function authorized(req) {
  if (!ACCESS_PASSWORD) return true;
  const h = req.headers.authorization || "";
  if (!h.startsWith("Basic ")) return false;
  const [u, ...rest] = Buffer.from(h.slice(6), "base64").toString().split(":");
  const okUser = crypto.timingSafeEqual(sha(u), sha(ACCESS_USER));
  const okPass = crypto.timingSafeEqual(sha(rest.join(":")), sha(ACCESS_PASSWORD));
  return okUser && okPass;
}
const isProtected = p => p === "/app" || p === "/app/" || p === "/dashboard" || p === "/dashboard.html" || p.startsWith("/api/");

/* ---------- Meta WhatsApp Cloud API ---------- */
async function sendCloudMessage(payload) {
  if (!configReady()) throw httpError(503, "WhatsApp Cloud API is not configured. Add WHATSAPP_TOKEN and PHONE_NUMBER_ID in your environment variables and redeploy.");
  const url = `https://graph.facebook.com/${GRAPH_VERSION}/${process.env.PHONE_NUMBER_ID}/messages`;
  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", ...payload }),
      signal: AbortSignal.timeout(15000)
    });
  } catch (e) {
    throw httpError(504, e.name === "TimeoutError" ? "Meta API timed out. Try again." : "Could not reach Meta API.");
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw httpError(response.status, data.error?.message || "Meta WhatsApp API request failed.", data.error || data);
  return data;
}
const textPayload = (to, body) => ({ to, type: "text", text: { preview_url: false, body } });
const templatePayload = (to, name, language) => ({ to, type: "template", template: { name, language: { code: language } } });
function parseTemplate(t) {
  const name = String(t?.name || "").trim(), language = String(t?.language || "en_US").trim();
  if (!/^[a-z0-9_]+$/i.test(name)) throw httpError(400, "Enter a valid approved template name (letters, numbers, underscores).");
  if (!/^[a-z]{2,3}(_[A-Za-z]{2,4})?$/.test(language)) throw httpError(400, "Enter a valid language code such as en_US.");
  return { name, language };
}
function parseBody(v) {
  const body = String(v || "").trim();
  if (!body || body.length > 4096) throw httpError(400, "Message must contain 1–4096 characters.");
  return body;
}

const routes = {
  "GET /api/status": async () => ({
    configured: configReady(), mode: configReady() ? "live" : "setup-required", graphVersion: GRAPH_VERSION,
    phoneNumberId: configReady() ? `${process.env.PHONE_NUMBER_ID.slice(0, 5)}••••` : null
  }),
  "POST /api/messages": async body => {
    const to = normalizePhone(body.to);
    if (!validPhone(to)) throw httpError(400, "Enter a valid international phone number with country code.");
    return { success: true, data: await sendCloudMessage(textPayload(to, parseBody(body.body))) };
  },
  "POST /api/templates": async body => {
    const to = normalizePhone(body.to);
    if (!validPhone(to)) throw httpError(400, "Enter a valid international phone number with country code.");
    const { name, language } = parseTemplate(body);
    return { success: true, data: await sendCloudMessage(templatePayload(to, name, language)) };
  },
  "POST /api/bulk": async body => {
    const list = Array.isArray(body.recipients) ? body.recipients : [];
    if (!list.length || list.length > 100) throw httpError(400, "Provide between 1 and 100 opted-in recipients per batch.");
    const numbers = [...new Set(list.map(normalizePhone).filter(validPhone))];
    if (!numbers.length) throw httpError(400, "No valid phone numbers found.");
    let build;
    if (body.template && body.template.name) { const t = parseTemplate(body.template); build = to => templatePayload(to, t.name, t.language); }
    else { const b = parseBody(body.body); build = to => textPayload(to, b); }
    const results = [];
    for (const to of numbers) { // sequential on purpose
      try {
        const data = await sendCloudMessage(build(to));
        results.push({ to, success: true, messageId: data.messages?.[0]?.id || null });
      } catch (err) {
        results.push({ to, success: false, error: err.message });
        if (err.status === 503 || err.status === 401) break;
      }
    }
    const sent = results.filter(r => r.success).length;
    return { success: sent === results.length, total: numbers.length, attempted: results.length, sent, failed: results.length - sent, results };
  }
};

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on("data", c => { size += c.length; if (size > 1e6) { reject(httpError(413, "Request body too large.")); req.destroy(); } else chunks.push(c); });
    req.on("end", () => {
      if (!chunks.length) return resolve({});
      try { const v = JSON.parse(Buffer.concat(chunks).toString("utf8")); resolve(v && typeof v === "object" ? v : {}); }
      catch (_) { reject(httpError(400, "Request body is not valid JSON.")); }
    });
    req.on("error", () => reject(httpError(400, "Could not read request.")));
  });
}

/* ---------- static files ---------- */
function serveFile(req, res, file, status = 200) {
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 500, "Site files are missing on the server. Make sure the 'public' folder (index.html, dashboard.html) is deployed next to server.js.", { "Content-Type": "text/plain; charset=utf-8" });
    const ext = path.extname(file).toLowerCase();
    send(res, status, req.method === "HEAD" ? "" : data, {
      "Content-Type": MIME[ext] || "application/octet-stream",
      "Content-Length": data.length,
      "Cache-Control": ext === ".html" ? "no-cache" : "public, max-age=3600"
    });
  });
}
function serveStatic(req, res, pathname) {
  if (pathname === "/app" || pathname === "/app/" || pathname === "/dashboard") return serveFile(req, res, path.join(PUBLIC, "dashboard.html"));
  let rel;
  try { rel = decodeURIComponent(pathname); } catch (_) { return serveFile(req, res, path.join(PUBLIC, "index.html"), 404); }
  if (rel.includes("\0")) return serveFile(req, res, path.join(PUBLIC, "index.html"), 404);
  const file = path.normalize(path.join(PUBLIC, rel === "/" ? "index.html" : rel));
  if (!file.startsWith(PUBLIC + path.sep)) return serveFile(req, res, path.join(PUBLIC, "index.html"), 404);
  fs.stat(file, (err, st) => {
    if (!err && st.isFile()) return serveFile(req, res, file);
    serveFile(req, res, path.join(PUBLIC, "index.html"), 404);
  });
}

/* ---------- server ---------- */
const server = http.createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url, "http://x").pathname;
    if (pathname === "/healthz") return send(res, 200, "ok", { "Content-Type": "text/plain" });
    if (isProtected(pathname) && !authorized(req)) {
      return send(res, 401, pathname.startsWith("/api/") ? JSON.stringify({ error: "Authentication required." }) : "Authentication required.",
        { "WWW-Authenticate": 'Basic realm="Messege Api", charset="UTF-8"', "Content-Type": pathname.startsWith("/api/") ? "application/json" : "text/plain" });
    }
    if (pathname.startsWith("/api/")) {
      if (limited(req)) return sendJson(res, 429, { error: "Too many requests. Please wait a minute." });
      const handler = routes[`${req.method} ${pathname}`];
      if (!handler) return sendJson(res, 404, { error: "Unknown API endpoint." });
      try {
        const body = req.method === "POST" ? await readJson(req) : {};
        return sendJson(res, 200, await handler(body));
      } catch (err) {
        return sendJson(res, err.status && err.status >= 400 && err.status < 600 ? err.status : 500, { error: err.message || "Unexpected error", details: err.details });
      }
    }
    if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, "Method not allowed", { Allow: "GET, HEAD" });
    serveStatic(req, res, pathname);
  } catch (err) {
    console.error(err);
    if (!res.headersSent) sendJson(res, 500, { error: "Internal server error." });
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Messege Api running on port ${PORT}`);
  if (!ACCESS_PASSWORD) console.warn("WARNING: ACCESS_PASSWORD is not set — the dashboard and API are open to anyone with the URL.");
  if (!configReady()) console.warn("NOTE: WhatsApp credentials not set yet (WHATSAPP_TOKEN, PHONE_NUMBER_ID).");
});
process.on("SIGTERM", () => server.close(() => process.exit(0)));
