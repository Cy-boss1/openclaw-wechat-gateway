#!/bin/sh
set -e
export HOME=/data/home
mkdir -p "$HOME/.openclaw" /data
export MUSE_BRIDGE_QUEUE=/data/queue.json
# Generate config from env (no secrets in repo)
node - <<'NODE'
const fs = require("fs");
const disabled = JSON.parse(fs.readFileSync("/app/disabled-plugins.json", "utf8"));
const entries = {
  "muse-bridge": { enabled: true, hooks: { allowConversationAccess: true } },
  "openclaw-weixin": { enabled: true },
};
for (const id of disabled) entries[id] = { enabled: false };
const cfg = {
  gateway: { mode: "local", bind: "loopback", port: 18789,
             auth: { mode: "token", token: process.env.OPENCLAW_GATEWAY_TOKEN } },
  agents: { defaults: { model: "glm/glm-4.7-flash" } },
  models: { providers: { glm: { baseUrl: "http://127.0.0.1:9", apiKey: "placeholder",
             api: "anthropic-messages",
             models: [{ id: "glm-4.7-flash", name: "GLM placeholder" }] } } },
  plugins: { entries, load: { paths: ["/app/bridge-plugin",
             "/app/node_modules/@tencent-weixin/openclaw-weixin"] } },
  session: { dmScope: "per-account-channel-peer" },
};
fs.writeFileSync(process.env.HOME + "/.openclaw/openclaw.json", JSON.stringify(cfg, null, 2), { mode: 0o600 });
NODE
node /app/proxy.js &
export NODE_OPTIONS=--max-old-space-size=512
exec node /app/node_modules/openclaw/openclaw.mjs gateway run
