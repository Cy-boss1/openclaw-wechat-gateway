// muse-bridge: OpenClaw 当门面，Muse 当脑子。
// 入站微信消息被 before_dispatch 拦下（OpenClaw 模型不干活），
// 原子追加进 Muse hook 队列文件，立刻回秒回确认。
// 2026-12-15 隐患排查加固：主人白名单、队列锁、message_id 去重、媒体路径透传。
import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const QUEUE = process.env.MUSE_BRIDGE_QUEUE
  || path.join(os.homedir(), "..", "..", "..", "hooks", "state", "openclaw-pending.json");
const OWNER_FILE = process.env.MUSE_BRIDGE_OWNER_FILE
  || "/home/hatch/workspace/tools/wechat-ilink-muse-bridge/data/owner.json";
const ACKS = ["收到", "好的，收到", "好，我看一下", "嗯，收到，我处理一下"];
let ackIdx = 0;

function ownerIds() {
  const env = (process.env.MUSE_BRIDGE_OWNER_IDS || "").split(",").map(s=>s.trim()).filter(Boolean);
  if (env.length) return env;
  try {
    const o = JSON.parse(fs.readFileSync(OWNER_FILE, "utf8"));
    const ids = [o.owner_id, ...(Array.isArray(o.owner_ids) ? o.owner_ids : [])].filter(Boolean);
    return ids.map(String);
  } catch { return []; }
}

function enqueue(msg) {
  fs.mkdirSync(path.dirname(QUEUE), { recursive: true });
  // 目录锁防并发 read-modify-write 丢消息（worker 的 mv 认领是原子的，不受影响）
  const lock = QUEUE + ".lock";
  let locked = false;
  for (let i = 0; i < 50 && !locked; i++) {
    try { fs.mkdirSync(lock); locked = true; }
    catch { const end = Date.now() + 20; while (Date.now() < end) {} }
  }
  try {
    let cur = { msgs: [] };
    try { cur = JSON.parse(fs.readFileSync(QUEUE, "utf8")); if (!Array.isArray(cur.msgs)) cur = { msgs: [] }; } catch {}
    // 去重：同 message_id 已在队列则跳过
    if (msg.message_id && cur.msgs.some((m) => String(m.message_id) === String(msg.message_id))) return false;
    cur.msgs.push(msg);
    const tmp = QUEUE + ".tmp." + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(cur));
    fs.renameSync(tmp, QUEUE);
    return true;
  } finally {
    if (locked) { try { fs.rmdirSync(lock); } catch {} }
  }
}

const senderByMsgId = new Map();

export default definePluginEntry({
  id: "muse-bridge",
  name: "Muse Bridge",
  description: "Forward inbound channel messages to Muse; OpenClaw model stays idle.",
  register(api) {
    api.on("message_received", async (event, ctx) => {
      const sid = ctx?.senderId || event?.senderId || event?.from || "";
      const mid = event?.messageId || ctx?.messageId || "";
      if (sid && mid) {
        senderByMsgId.set(String(mid), String(sid));
        if (senderByMsgId.size > 200) senderByMsgId.delete(senderByMsgId.keys().next().value);
      }
      return undefined;
    });
    api.on("before_dispatch", async (event, ctx) => {
      const channelId = ctx?.channelId || event?.channelId || event?.channel || "";
      if (!String(channelId).includes("weixin")) return undefined;
      const mid = event?.messageId || ctx?.messageId || "";
      const fromUserId = ctx?.senderId || event?.senderId || event?.from
        || event?.sender || ctx?.from || event?.metadata?.senderId
        || event?.metadata?.from || senderByMsgId.get(String(mid)) || "";
      // 白名单：只认主人。from 为空时用 session_key 小写比对兜底；都对不上则丢弃不回。
      const owners = ownerIds();
      if (owners.length) {
        const sk = String(ctx?.sessionKey || "").toLowerCase();
        const ok = owners.includes(String(fromUserId))
          || owners.some((id) => sk.includes(id.toLowerCase()));
        if (!ok) {
          try {
            fs.appendFileSync(path.join(path.dirname(QUEUE), "openclaw-dropped.log"),
              `${new Date().toISOString()} dropped non-owner sender=${String(fromUserId).slice(0, 12)}… mid=${mid}\n`);
          } catch {}
          return { handled: true };
        }
      }
      const mediaPaths = ctx?.MediaPaths || (ctx?.MediaPath ? [ctx.MediaPath] : undefined);
      const msg = {
        message_id: mid || String(Date.now()),
        from_user_id: String(fromUserId),
        channel: channelId,
        account_id: ctx?.accountId || event?.accountId || "",
        text: event?.content || event?.body || event?.text || ctx?.Body || "",
        media: event?.media || ctx?.media || undefined,
        media_path: mediaPaths?.[0] || undefined,
        media_paths: mediaPaths,
        media_type: ctx?.MediaType || undefined,
        reply_to_id: ctx?.replyToId || undefined,
        quoted_text: ctx?.replyToBody || undefined,
        session_key: ctx?.sessionKey || undefined,
        received_at: new Date().toISOString(),
        source: "openclaw-gateway",
        raw_keys: Object.keys(event || {}),
        ctx_keys: Object.keys(ctx || {}),
      };
      try {
        enqueue(msg);
      } catch (e) {
        api.logger?.error?.(`muse-bridge enqueue failed: ${e}`);
        return { handled: true, text: "我这边出了点问题，稍等一下再发。" };
      }
      const ack = ACKS[ackIdx++ % ACKS.length];
      return { handled: true, text: ack };
    });
  },
});
