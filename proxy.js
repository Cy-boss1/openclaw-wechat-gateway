// Front proxy on $PORT: /muse-queue/* served here (token auth), rest -> gateway 127.0.0.1:18789
import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const PORT = Number(process.env.PORT || 8080);
const GW = "http://127.0.0.1:18789";
const QUEUE = process.env.MUSE_BRIDGE_QUEUE || "/data/queue.json";
const TOKEN = process.env.MUSE_BRIDGE_TOKEN || "";

function readQueue() {
  try { const q = JSON.parse(fs.readFileSync(QUEUE, "utf8")); return Array.isArray(q.msgs) ? q : { msgs: [] }; }
  catch { return { msgs: [] }; }
}
function writeQueue(q) {
  fs.mkdirSync(path.dirname(QUEUE), { recursive: true });
  const tmp = QUEUE + ".tmp." + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(q));
  fs.renameSync(tmp, QUEUE);
}
function authed(req) {
  return TOKEN && (req.headers.authorization || "") === `Bearer ${TOKEN}`;
}
function withMedia(msg) {
  const out = { ...msg };
  const p = msg.media_path;
  if (p && fs.existsSync(p)) {
    const st = fs.statSync(p);
    if (st.size <= 10 * 1024 * 1024) {
      out.media_b64 = fs.readFileSync(p).toString("base64");
      out.media_name = path.basename(p);
    }
  }
  return out;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/muse-queue/pull" || url.pathname === "/muse-queue/ack") {
    if (!authed(req)) { res.writeHead(401); return res.end("unauthorized"); }
    if (url.pathname.endsWith("/pull")) {
      const q = readQueue();
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ msgs: q.msgs.map(withMedia) }));
    }
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      let ids = [];
      try { ids = JSON.parse(body).ids || []; } catch {}
      const q = readQueue();
      q.msgs = q.msgs.filter((m) => !ids.map(String).includes(String(m.message_id)));
      writeQueue(q);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, remaining: q.msgs.length }));
    });
    return;
  }
  // proxy to gateway (health, /tools/invoke, ws upgrade not needed for our use)
  try {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const r = await fetch(GW + req.url, {
      method: req.method,
      headers: { ...req.headers, host: "127.0.0.1:18789" },
      body: ["GET", "HEAD"].includes(req.method) ? undefined : Buffer.concat(chunks),
    });
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(Buffer.from(await r.arrayBuffer()));
  } catch (e) {
    res.writeHead(502); res.end("gateway unavailable");
  }
});
server.listen(PORT, "0.0.0.0", () => console.log(`proxy listening ${PORT}`));
