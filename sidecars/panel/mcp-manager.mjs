// Plugin-only MCP manager: reads/writes ONLY <PLUGINS_DIR>/<dir>/mcp_config.json
// and syncs live tool states with Antigravity Language Server via RPC.
// Strictly NEVER reads, writes, or modifies global mcp_config.json.
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import {
  CONFIG_FILE,
  PROFILES_FILE,
  resolveSwitcherInstanceContext,
  resolveLsRpcTarget,
  readJsonSafe
} from "./ls-bridge.mjs";
import { resolveSafePluginDir } from "./plugin-inspector.mjs";

const SENSITIVE_KEY_RE = /(authorization|token|api[-_]?key|secret|password|passwd|cookie|bearer|credential|auth)/i;
const SENSITIVE_KEY_STRICT_RE = /(^|[_-])key$/i;
const SENSITIVE_VALUE_RE = /^(bearer\s+|basic\s+|ghp_|gho_|github_pat_|sk-|xox[baprs]-|AIza)/i;
const SERVER_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

function writeFileAtomicSync(targetPath, content) {
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmpPath, content, "utf-8");
    fs.renameSync(tmpPath, targetPath);
    return true;
  } catch {
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
    fs.writeFileSync(targetPath, content, "utf-8");
    return true;
  }
}

function isSensitiveEntry(key, val) {
  return SENSITIVE_KEY_RE.test(String(key || "")) ||
    SENSITIVE_KEY_STRICT_RE.test(String(key || "")) ||
    SENSITIVE_VALUE_RE.test(String(val || "").trim());
}

function discoverHubDaemonTarget() {
  try {
    const geminiDir = path.dirname(path.dirname(CONFIG_FILE));
    const daemonDir = path.join(geminiDir, "antigravity", "daemon");
    if (!fs.existsSync(daemonDir)) return null;
    const files = fs.readdirSync(daemonDir)
      .filter((f) => /^hub_.*\.json$/i.test(f))
      .map((f) => {
        const full = path.join(daemonDir, f);
        let mtimeMs = 0;
        try { mtimeMs = fs.statSync(full).mtimeMs; } catch {}
        return { full, mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const item of files) {
      const parsed = readJsonSafe(item.full, null);
      if (parsed && parsed.httpPort && parsed.csrfToken) {
        return {
          hostname: "127.0.0.1",
          port: Number(parsed.httpPort),
          csrf: String(parsed.csrfToken)
        };
      }
    }
  } catch {}
  return null;
}

function postLsRpcOnce(target, method, payload, timeoutMs = 4500) {
  return new Promise((resolve) => {
    if (!target || !target.port || !target.csrf) {
      return resolve({ ok: false, status: 0, data: null, error: "LS RPC target unavailable" });
    }
    const bodyStr = JSON.stringify(payload || {});
    let settled = false;
    const done = (res) => {
      if (settled) return;
      settled = true;
      resolve(res);
    };
    try {
      const req = http.request({
        hostname: target.hostname || "127.0.0.1",
        port: Number(target.port),
        path: `/exa.language_server_pb.LanguageServerService/${method}`,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Connect-Protocol-Version": "1",
          "x-codeium-csrf-token": String(target.csrf),
          "Content-Length": Buffer.byteLength(bodyStr)
        },
        timeout: timeoutMs
      }, (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf-8");
          let parsed = null;
          try { parsed = text.trim() ? JSON.parse(text) : {}; } catch {}
          if (res.statusCode >= 200 && res.statusCode < 300) {
            done({ ok: true, status: res.statusCode, data: parsed || {}, error: "" });
          } else {
            done({ ok: false, status: res.statusCode, data: parsed, error: text.slice(0, 200) || `HTTP ${res.statusCode}` });
          }
        });
      });
      req.on("error", (err) => done({ ok: false, status: 0, data: null, error: err?.message || "network error" }));
      req.on("timeout", () => {
        req.destroy();
        done({ ok: false, status: 0, data: null, error: "timeout" });
      });
      req.write(bodyStr);
      req.end();
    } catch (err) {
      done({ ok: false, status: 0, data: null, error: err?.message || "rpc error" });
    }
  });
}

async function callLsRpc(method, payload = {}, opts = {}) {
  const localPort = Number(opts.localPort || 0);
  const timeoutMs = Number(opts.timeoutMs || 4500);
  const profiles = readJsonSafe(PROFILES_FILE, null);
  const ctx = localPort ? resolveSwitcherInstanceContext(localPort) : null;
  const primaryTarget = resolveLsRpcTarget(profiles, ctx);
  if (primaryTarget) {
    const res = await postLsRpcOnce(primaryTarget, method, payload, timeoutMs);
    if (res.ok) return res;
  }
  const hubTarget = discoverHubDaemonTarget();
  if (hubTarget && (!primaryTarget || hubTarget.port !== primaryTarget.port || hubTarget.csrf !== primaryTarget.csrf)) {
    return postLsRpcOnce(hubTarget, method, payload, timeoutMs);
  }
  return { ok: false, status: 0, data: null, error: "Language Server RPC unavailable" };
}

export async function fetchLiveMcpStates(localPort = 0) {
  const res = await callLsRpc("GetMcpServerStates", {}, { localPort, timeoutMs: 3500 });
  if (!res.ok || !res.data) {
    return { reachable: false, states: [], isLoading: false, error: res.error || "" };
  }
  return {
    reachable: true,
    states: Array.isArray(res.data.states) ? res.data.states : [],
    isLoading: Boolean(res.data.isLoading),
    error: ""
  };
}

function resolvePluginRootForMcp(pluginDir, pluginRootOverride = "") {
  if (pluginRootOverride && typeof pluginRootOverride === "string") {
    const resolved = path.resolve(pluginRootOverride);
    if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
      return resolved;
    }
    return null;
  }
  return resolveSafePluginDir(pluginDir);
}

export function resolvePluginMcpConfigPath(pluginDir, opts = {}) {
  const pluginRoot = resolvePluginRootForMcp(pluginDir, opts.pluginRootOverride || "");
  if (!pluginRoot) return null;
  const candidates = ["mcp_config.json", ".mcp.json", "mcp.json"];
  for (const rel of candidates) {
    const full = path.join(pluginRoot, rel);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      return { pluginRoot, configPath: full, sourceFile: rel, exists: true };
    }
  }
  return {
    pluginRoot,
    configPath: path.join(pluginRoot, "mcp_config.json"),
    sourceFile: "mcp_config.json",
    exists: false
  };
}

function readMcpConfigObject(configPath) {
  const raw = readJsonSafe(configPath, null);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { rootObj: { mcpServers: {} }, mapKey: "mcpServers", servers: {} };
  }
  if (raw.mcpServers && typeof raw.mcpServers === "object" && !Array.isArray(raw.mcpServers)) {
    return { rootObj: raw, mapKey: "mcpServers", servers: raw.mcpServers };
  }
  if (raw.servers && typeof raw.servers === "object" && !Array.isArray(raw.servers)) {
    return { rootObj: raw, mapKey: "servers", servers: raw.servers };
  }
  raw.mcpServers = {};
  return { rootObj: raw, mapKey: "mcpServers", servers: raw.mcpServers };
}

function mapServerStatus(rawStatus, isDisabled, lsReachable) {
  if (isDisabled) return "disabled";
  if (!lsReachable) return "offline";
  switch (String(rawStatus || "")) {
    case "MCP_SERVER_STATUS_READY": return "ready";
    case "MCP_SERVER_STATUS_PENDING": return "pending";
    case "MCP_SERVER_STATUS_ERROR": return "error";
    case "MCP_SERVER_STATUS_DISABLED_BY_ADMIN": return "disabled";
    default: return "offline";
  }
}

export async function enrichPluginMcpServers(pluginDir, pluginServers = [], localPort = 0) {
  const list = Array.isArray(pluginServers) ? pluginServers : [];
  const target = resolvePluginMcpConfigPath(pluginDir);
  const diskConfig = target && target.exists ? readMcpConfigObject(target.configPath).servers : {};
  const live = await fetchLiveMcpStates(localPort);

  return list.map((srv) => {
    const diskEntry = (diskConfig && diskConfig[srv.id]) || {};
    const matched = live.states.find((st) => {
      const spec = st && st.spec;
      if (!spec || spec.pluginName !== pluginDir) return false;
      return spec.originalServerName === srv.id ||
        spec.serverName === `${pluginDir}_${srv.id}` ||
        spec.serverName === srv.id;
    }) || null;

    const diskDisabledTools = Array.isArray(diskEntry.disabledTools)
      ? diskEntry.disabledTools.map((x) => String(x)).filter(Boolean)
      : null;
    const liveDisabledTools = matched && Array.isArray(matched.spec?.disabledTools)
      ? matched.spec.disabledTools.map((x) => String(x)).filter(Boolean)
      : [];
    const disabledTools = diskDisabledTools !== null ? diskDisabledTools : liveDisabledTools;
    const disabledSet = new Set(disabledTools);

    const isDisabled = diskEntry.disabled === true || Boolean(srv.disabled) || Boolean(matched?.spec?.disabled);
    const liveTools = matched && Array.isArray(matched.tools) ? matched.tools : [];
    const tools = liveTools.map((t) => ({
      name: String(t?.name || ""),
      description: String(t?.description || "").trim(),
      enabled: !disabledSet.has(String(t?.name || ""))
    })).filter((t) => t.name);

    const enabledToolCount = tools.filter((t) => t.enabled).length;
    const status = matched
      ? mapServerStatus(matched.status, isDisabled, live.reachable)
      : (isDisabled ? "disabled" : "offline");

    return {
      ...srv,
      dir: pluginDir,
      liveServerName: matched?.spec?.serverName || `${pluginDir}_${srv.id}`,
      disabled: isDisabled,
      disabledTools,
      status,
      error: matched?.error ? String(matched.error) : "",
      tools,
      enabledToolCount,
      totalToolCount: tools.length,
      lsReachable: live.reachable
    };
  });
}

function mergePreservingSecrets(nextEntries, prevMap) {
  const out = {};
  const prev = prevMap && typeof prevMap === "object" ? prevMap : {};
  if (Array.isArray(nextEntries)) {
    for (const item of nextEntries) {
      if (!item || typeof item !== "object") continue;
      const key = String(item.key || "").trim();
      if (!key) continue;
      const rawVal = item.value !== undefined && item.value !== null ? String(item.value) : "";
      const shouldKeep = Boolean(
        item.keepSecret ||
        rawVal.includes("••••••") ||
        (rawVal === "" && Object.prototype.hasOwnProperty.call(prev, key) && isSensitiveEntry(key, prev[key]))
      );
      if (shouldKeep && Object.prototype.hasOwnProperty.call(prev, key)) {
        out[key] = String(prev[key]);
      } else if (rawVal !== "" || !isSensitiveEntry(key, "")) {
        out[key] = rawVal;
      }
    }
  } else if (nextEntries && typeof nextEntries === "object") {
    for (const [k, v] of Object.entries(nextEntries)) {
      const key = String(k || "").trim();
      if (!key) continue;
      const val = String(v ?? "");
      if (val.includes("••••••") && Object.prototype.hasOwnProperty.call(prev, key)) {
        out[key] = String(prev[key]);
      } else {
        out[key] = val;
      }
    }
  }
  return out;
}

export async function togglePluginMcpTool({ dir, serverId, toolName, enabled, localPort = 0, pluginRootOverride = "", skipLsSync = false }) {
  const target = resolvePluginMcpConfigPath(dir, { pluginRootOverride });
  if (!target || !target.exists) {
    const err = new Error("Plugin MCP config not found");
    err.statusCode = 404;
    throw err;
  }
  const cleanServerId = String(serverId || "").trim();
  const cleanToolName = String(toolName || "").trim();
  if (!cleanServerId || !cleanToolName) {
    const err = new Error("serverId and toolName are required");
    err.statusCode = 400;
    throw err;
  }
  const cfg = readMcpConfigObject(target.configPath);
  const entry = cfg.servers[cleanServerId];
  if (!entry || typeof entry !== "object") {
    const err = new Error("MCP server not found");
    err.statusCode = 404;
    throw err;
  }
  const cur = new Set(Array.isArray(entry.disabledTools) ? entry.disabledTools.map((x) => String(x)).filter(Boolean) : []);
  if (enabled) cur.delete(cleanToolName);
  else cur.add(cleanToolName);
  const nextList = Array.from(cur).sort();
  if (nextList.length > 0) entry.disabledTools = nextList;
  else delete entry.disabledTools;
  cfg.rootObj[cfg.mapKey] = cfg.servers;
  writeFileAtomicSync(target.configPath, JSON.stringify(cfg.rootObj, null, 2) + "\n");

  let lsSynced = false;
  if (!skipLsSync) {
    const liveName = `${dir}_${cleanServerId}`;
    const rpcRes = await callLsRpc("RefreshMcpServers", { shallow: true, serverName: liveName }, { localPort });
    lsSynced = rpcRes.ok;
    if (!lsSynced) {
      const retry = await callLsRpc("RefreshMcpServers", { shallow: true }, { localPort });
      lsSynced = retry.ok;
    }
  }
  return { success: true, disabledTools: nextList, lsSynced };
}

export async function togglePluginMcpServer({ dir, serverId, enabled, localPort = 0, pluginRootOverride = "", skipLsSync = false }) {
  const target = resolvePluginMcpConfigPath(dir, { pluginRootOverride });
  if (!target || !target.exists) {
    const err = new Error("Plugin MCP config not found");
    err.statusCode = 404;
    throw err;
  }
  const cleanServerId = String(serverId || "").trim();
  const cfg = readMcpConfigObject(target.configPath);
  const entry = cfg.servers[cleanServerId];
  if (!entry || typeof entry !== "object") {
    const err = new Error("MCP server not found");
    err.statusCode = 404;
    throw err;
  }
  const shouldEnable = Boolean(enabled);
  if (shouldEnable) delete entry.disabled;
  else entry.disabled = true;
  cfg.rootObj[cfg.mapKey] = cfg.servers;
  writeFileAtomicSync(target.configPath, JSON.stringify(cfg.rootObj, null, 2) + "\n");

  let lsSynced = false;
  if (!skipLsSync) {
    const liveName = `${dir}_${cleanServerId}`;
    const tRes = await callLsRpc("ToggleMcpServer", { serverName: liveName, enabled: shouldEnable }, { localPort });
    const rRes = await callLsRpc("RefreshMcpServers", { shallow: true, serverName: liveName }, { localPort });
    lsSynced = Boolean(tRes.ok || rRes.ok);
  }
  return { success: true, disabled: !shouldEnable, lsSynced };
}

export async function refreshPluginMcpServer({ dir, serverId = "", localPort = 0 }) {
  if (!resolveSafePluginDir(dir)) {
    const err = new Error("Invalid plugin directory");
    err.statusCode = 400;
    throw err;
  }
  const cleanServerId = String(serverId || "").trim();
  const payload = cleanServerId ? { shallow: false, serverName: `${dir}_${cleanServerId}` } : { shallow: false };
  const res = await callLsRpc("RefreshMcpServers", payload, { localPort, timeoutMs: 8000 });
  if (!res.ok && cleanServerId) {
    const fallback = await callLsRpc("RefreshMcpServers", { shallow: false }, { localPort, timeoutMs: 8000 });
    return { success: fallback.ok, lsSynced: fallback.ok, error: fallback.error || "" };
  }
  return { success: res.ok, lsSynced: res.ok, error: res.error || "" };
}

export async function savePluginMcpServer({
  dir,
  originalId = "",
  serverId = "",
  transport = "stdio",
  serverUrl = "",
  command = "",
  args = [],
  env = [],
  headers = [],
  disabled = false,
  localPort = 0,
  pluginRootOverride = "",
  skipLsSync = false
}) {
  const target = resolvePluginMcpConfigPath(dir, { pluginRootOverride });
  if (!target) {
    const err = new Error("Invalid plugin directory");
    err.statusCode = 400;
    throw err;
  }
  const cleanId = String(serverId || "").trim();
  const cleanOrigId = String(originalId || "").trim();
  if (!SERVER_ID_RE.test(cleanId)) {
    const err = new Error("Invalid MCP server ID (letters, digits, ., _, - only)");
    err.statusCode = 400;
    throw err;
  }
  const cleanTransport = transport === "http" ? "http" : "stdio";
  const cfg = target.exists ? readMcpConfigObject(target.configPath) : { rootObj: { mcpServers: {} }, mapKey: "mcpServers", servers: {} };
  const prevEntry = (cleanOrigId && cfg.servers[cleanOrigId]) || cfg.servers[cleanId] || {};

  const nextEntry = {};
  if (cleanTransport === "http") {
    const url = String(serverUrl || "").trim();
    if (!url || !/^https?:\/\//i.test(url)) {
      const err = new Error("Valid http:// or https:// Server URL is required");
      err.statusCode = 400;
      throw err;
    }
    nextEntry.serverUrl = url;
    const mergedHeaders = mergePreservingSecrets(headers, prevEntry.headers);
    if (Object.keys(mergedHeaders).length > 0) nextEntry.headers = mergedHeaders;
  } else {
    const cmd = String(command || "").trim();
    if (!cmd) {
      const err = new Error("Command is required for Stdio MCP server");
      err.statusCode = 400;
      throw err;
    }
    nextEntry.command = cmd;
    const normArgs = Array.isArray(args)
      ? args.map((a) => String(a)).filter((a) => a.length > 0)
      : String(args || "").split(/\r?\n/).map((a) => a.trim()).filter(Boolean);
    if (normArgs.length > 0) nextEntry.args = normArgs;
    const mergedEnv = mergePreservingSecrets(env, prevEntry.env);
    if (Object.keys(mergedEnv).length > 0) nextEntry.env = mergedEnv;
  }

  if (Array.isArray(prevEntry.disabledTools) && prevEntry.disabledTools.length > 0) {
    nextEntry.disabledTools = prevEntry.disabledTools;
  }
  if (disabled === true) {
    nextEntry.disabled = true;
  }

  if (cleanOrigId && cleanOrigId !== cleanId && Object.prototype.hasOwnProperty.call(cfg.servers, cleanOrigId)) {
    delete cfg.servers[cleanOrigId];
  }
  cfg.servers[cleanId] = nextEntry;
  cfg.rootObj[cfg.mapKey] = cfg.servers;
  writeFileAtomicSync(target.configPath, JSON.stringify(cfg.rootObj, null, 2) + "\n");

  let lsSynced = false;
  if (!skipLsSync) {
    const rpcRes = await callLsRpc("RefreshMcpServers", { shallow: false }, { localPort, timeoutMs: 8000 });
    lsSynced = rpcRes.ok;
  }
  return { success: true, serverId: cleanId, sourceFile: target.sourceFile, lsSynced };
}

export async function deletePluginMcpServer({ dir, serverId, localPort = 0, pluginRootOverride = "", skipLsSync = false }) {
  const target = resolvePluginMcpConfigPath(dir, { pluginRootOverride });
  if (!target || !target.exists) {
    const err = new Error("Plugin MCP config not found");
    err.statusCode = 404;
    throw err;
  }
  const cleanId = String(serverId || "").trim();
  if (!cleanId || !Object.prototype.hasOwnProperty.call(target.exists ? readMcpConfigObject(target.configPath).servers : {}, cleanId)) {
    const err = new Error("MCP server not found");
    err.statusCode = 404;
    throw err;
  }
  const cfg = readMcpConfigObject(target.configPath);
  delete cfg.servers[cleanId];
  cfg.rootObj[cfg.mapKey] = cfg.servers;
  writeFileAtomicSync(target.configPath, JSON.stringify(cfg.rootObj, null, 2) + "\n");

  let lsSynced = false;
  if (!skipLsSync) {
    const rpcRes = await callLsRpc("RefreshMcpServers", { shallow: false }, { localPort, timeoutMs: 8000 });
    lsSynced = rpcRes.ok;
  }
  return { success: true, lsSynced };
}
