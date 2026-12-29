import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import {
  PLUGINS_DIR,
  CONFIG_FILE,
  isValidPluginDirectory,
  readJsonSafe,
  resolvePluginLogoFile
} from "./ls-bridge.mjs";

const MAX_README_BYTES = 120 * 1024;
const MAX_DOC_BODY_CHARS = 24 * 1024;

const IMAGE_MIME_MAP = {
  ".svg": "image/svg+xml; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon"
};

const SENSITIVE_KEY_RE = /(authorization|token|api[-_]?key|secret|password|passwd|cookie|bearer|credential|auth)/i;
const SENSITIVE_KEY_STRICT_RE = /(^|[_-])key$/i;
const SENSITIVE_VALUE_RE = /^(bearer\s+|basic\s+|ghp_|gho_|github_pat_|sk-|xox[baprs]-|AIza)/i;

const KNOWN_HOOK_EVENTS = new Set([
  "SessionStart",
  "SessionEnd",
  "PreInvocation",
  "PostInvocation",
  "PreToolUse",
  "PostToolUse",
  "Notification",
  "Stop",
  "SubagentStop",
  "UserPromptSubmit",
  "PreCompact",
  "PostCompact"
]);

function normalizePathForCompare(p) {
  const resolved = path.resolve(p);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function toPosixRel(baseDir, targetPath) {
  return path.relative(baseDir, targetPath).replace(/\\/g, "/");
}

function readTextSafe(filePath, maxBytes = MAX_README_BYTES) {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return "";
    if (stat.size <= maxBytes) {
      return fs.readFileSync(filePath, "utf-8").replace(/^\uFEFF/, "");
    }
    const fd = fs.openSync(filePath, "r");
    try {
      const buf = Buffer.alloc(maxBytes);
      const readBytes = fs.readSync(fd, buf, 0, maxBytes, 0);
      return buf.subarray(0, readBytes).toString("utf-8").replace(/^\uFEFF/, "") + "\n\n...(truncated)";
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return "";
  }
}

function clipBody(text, maxChars = MAX_DOC_BODY_CHARS) {
  const clean = String(text || "").trim();
  if (clean.length <= maxChars) return { content: clean, truncated: false };
  return {
    content: clean.slice(0, maxChars).trimEnd() + "\n\n...(truncated)",
    truncated: true
  };
}

export function resolveSafePluginDir(pluginDir) {
  if (!pluginDir || typeof pluginDir !== "string") return null;
  if (
    pluginDir.includes("\0") ||
    pluginDir.includes("/") ||
    pluginDir.includes("\\") ||
    pluginDir.includes("..") ||
    !isValidPluginDirectory(pluginDir)
  ) {
    return null;
  }
  const pluginsRoot = path.resolve(PLUGINS_DIR);
  const resolved = path.resolve(pluginsRoot, pluginDir);
  if (normalizePathForCompare(path.dirname(resolved)) !== normalizePathForCompare(pluginsRoot)) {
    return null;
  }
  try {
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) return null;
    return resolved;
  } catch {
    return null;
  }
}

export function resolvePluginAssetFile(pluginDir, relPath) {
  const pluginRoot = resolveSafePluginDir(pluginDir);
  if (!pluginRoot) return null;
  if (!relPath || typeof relPath !== "string" || relPath.includes("\0")) return null;

  let clean = relPath.trim().split(/[?#]/)[0];
  try {
    clean = decodeURIComponent(clean);
  } catch {}
  clean = clean.replace(/\\/g, "/").trim();
  if (!clean) return null;
  if (/^(https?:|data:|mailto:|javascript:|vbscript:|file:|\/\/)/i.test(clean)) return null;
  if (path.isAbsolute(clean) || /^[a-zA-Z]:/.test(clean) || clean.startsWith("/")) return null;

  while (clean.startsWith("./")) {
    clean = clean.slice(2);
  }
  if (!clean) return null;

  const resolved = path.resolve(pluginRoot, clean);
  const relCheck = path.relative(pluginRoot, resolved);
  if (!relCheck || relCheck.startsWith("..") || path.isAbsolute(relCheck)) return null;

  const ext = path.extname(resolved).toLowerCase();
  const contentType = IMAGE_MIME_MAP[ext];
  if (!contentType) return null;

  try {
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) return null;
    const realRoot = normalizePathForCompare(fs.realpathSync(pluginRoot));
    const realTarget = normalizePathForCompare(fs.realpathSync(resolved));
    if (!realTarget.startsWith(realRoot + path.sep) && realTarget !== realRoot) return null;
    return { filePath: resolved, contentType };
  } catch {
    return null;
  }
}

export function openPluginFolderInOs(pluginDir) {
  const dirPath = resolveSafePluginDir(pluginDir);
  if (!dirPath) {
    const err = new Error("Invalid plugin directory");
    err.statusCode = 400;
    throw err;
  }

  let cmd = "xdg-open";
  let args = [dirPath];
  const opts = { detached: true, stdio: "ignore" };

  if (process.platform === "win32") {
    cmd = "explorer.exe";
    args = [dirPath];
    opts.windowsHide = true;
  } else if (process.platform === "darwin") {
    cmd = "open";
    args = [dirPath];
  }

  const child = spawn(cmd, args, opts);
  child.on("error", () => {});
  child.unref();
  return { dirPath };
}

function unquoteYamlScalar(raw) {
  const s = String(raw || "").trim();
  if ((s.startsWith("\"") && s.endsWith("\"")) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1).replace(/\\"/g, "\"").replace(/\\'/g, "'");
  }
  if (s === "true") return true;
  if (s === "false") return false;
  if (s === "null" || s === "~") return null;
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  return s;
}

function parseFrontmatter(rawText) {
  const text = String(rawText || "").replace(/\r\n/g, "\n");
  if (!text.startsWith("---\n")) {
    return { meta: {}, body: text.trim() };
  }
  const endIdx = text.indexOf("\n---\n", 4);
  const altEndIdx = endIdx === -1 && text.endsWith("\n---") ? text.length - 4 : -1;
  const closeIdx = endIdx !== -1 ? endIdx : altEndIdx;
  if (closeIdx === -1) {
    return { meta: {}, body: text.trim() };
  }

  const fmBlock = text.slice(4, closeIdx);
  const body = endIdx !== -1 ? text.slice(endIdx + 5).trim() : "";
  const meta = {};
  const lines = fmBlock.split("\n");

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const match = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!match) continue;

    const key = match[1];
    const rest = match[2].trim();

    if (rest === ">" || rest === ">-" || rest === "|" || rest === "|-") {
      const folded = rest.startsWith(">");
      const blockLines = [];
      while (i + 1 < lines.length && (/^\s+/.test(lines[i + 1]) || lines[i + 1].trim() === "")) {
        i++;
        blockLines.push(lines[i].replace(/^\s{2,}/, "").trimEnd());
      }
      meta[key] = folded
        ? blockLines.map((l) => l.trim()).filter(Boolean).join(" ")
        : blockLines.join("\n").trim();
      continue;
    }

    if (rest === "") {
      const listItems = [];
      while (i + 1 < lines.length && /^\s*-\s+/.test(lines[i + 1])) {
        i++;
        listItems.push(unquoteYamlScalar(lines[i].replace(/^\s*-\s+/, "")));
      }
      meta[key] = listItems.length > 0 ? listItems : "";
      continue;
    }

    if (rest.startsWith("[") && rest.endsWith("]")) {
      const inner = rest.slice(1, -1).trim();
      meta[key] = inner
        ? inner.split(",").map((part) => unquoteYamlScalar(part)).filter((v) => v !== "")
        : [];
      continue;
    }

    meta[key] = unquoteYamlScalar(rest);
  }

  return { meta, body };
}

function maskSensitiveValue(key, rawVal) {
  const val = String(rawVal ?? "");
  const isSensitiveKey = SENSITIVE_KEY_RE.test(key) || SENSITIVE_KEY_STRICT_RE.test(key);
  const isSensitiveVal = SENSITIVE_VALUE_RE.test(val.trim());
  if (!isSensitiveKey && !isSensitiveVal) {
    return { value: val, masked: false };
  }
  if (/^bearer\s+/i.test(val.trim())) {
    return { value: "Bearer ••••••", masked: true };
  }
  if (/^basic\s+/i.test(val.trim())) {
    return { value: "Basic ••••••", masked: true };
  }
  return { value: val ? "••••••" : "", masked: Boolean(val) };
}

function maskSensitiveMap(mapObj) {
  if (!mapObj || typeof mapObj !== "object" || Array.isArray(mapObj)) return [];
  return Object.entries(mapObj).map(([k, v]) => {
    const res = maskSensitiveValue(k, v);
    return { key: k, value: res.value, masked: res.masked };
  });
}

function normalizeAuthor(raw) {
  if (!raw) return "";
  if (typeof raw === "string") return raw.trim();
  if (typeof raw === "object") {
    const parts = [raw.name, raw.email ? `<${raw.email}>` : ""].filter(Boolean);
    return parts.join(" ").trim() || String(raw.url || "").trim();
  }
  return String(raw).trim();
}

function normalizeRepoUrl(raw) {
  if (!raw) return "";
  let url = "";
  if (typeof raw === "string") url = raw.trim();
  else if (typeof raw === "object" && raw.url) url = String(raw.url).trim();
  if (!url) return "";
  if (url.startsWith("git+")) url = url.slice(4);
  if (/^https?:\/\//i.test(url)) return url;
  return "";
}

function loadManifest(pluginRoot) {
  const candidates = [
    "plugin.json",
    path.join(".antigravity-plugin", "plugin.json"),
    path.join(".gemini-plugin", "plugin.json"),
    path.join(".claude-plugin", "plugin.json")
  ];
  for (const rel of candidates) {
    const full = path.join(pluginRoot, rel);
    if (fs.existsSync(full)) {
      const data = readJsonSafe(full, null);
      if (data && typeof data === "object") {
        return { manifest: data, manifestPath: rel.replace(/\\/g, "/") };
      }
    }
  }
  return { manifest: {}, manifestPath: "" };
}

function scanReadmes(pluginRoot) {
  let entries = [];
  try {
    entries = fs.readdirSync(pluginRoot, { withFileTypes: true });
  } catch {
    return [];
  }

  const matched = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const m = entry.name.match(/^readme(?:\.(zh-cn|zh-tw|zh|en))?\.md$/i);
    if (!m) continue;
    const full = path.join(pluginRoot, entry.name);
    const content = readTextSafe(full, MAX_README_BYTES);
    if (!content.trim()) continue;

    const suffix = (m[1] || "").toLowerCase();
    let lang = "en";
    if (suffix.startsWith("zh")) {
      lang = "zh";
    } else if (suffix === "en") {
      lang = "en";
    } else {
      const cjkCount = (content.match(/[\u4e00-\u9fff]/g) || []).length;
      lang = cjkCount >= 12 ? "zh" : "en";
    }

    matched.push({
      id: entry.name.toLowerCase(),
      filename: entry.name,
      lang,
      label: suffix ? (lang === "zh" ? "简体中文" : "English") : (lang === "zh" ? "README (中文)" : "README"),
      content
    });
  }

  const priority = (r) => {
    if (r.filename.toLowerCase() === "readme.md") return 0;
    if (r.filename.toLowerCase() === "readme.zh-cn.md") return 1;
    if (r.filename.toLowerCase() === "readme.zh.md") return 2;
    if (r.filename.toLowerCase() === "readme.en.md") return 3;
    return 4;
  };
  return matched.sort((a, b) => priority(a) - priority(b) || a.filename.localeCompare(b.filename));
}

function pushHookEntries(out, groupName, eventName, list) {
  if (!Array.isArray(list)) return;
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    if (Array.isArray(item.hooks)) {
      const matcher = typeof item.matcher === "string" ? item.matcher : "";
      for (const h of item.hooks) {
        if (!h || typeof h !== "object") continue;
        out.push({
          group: groupName,
          event: eventName,
          matcher,
          type: String(h.type || "command"),
          command: String(h.command || ""),
          timeout: h.timeout !== undefined ? Number(h.timeout) : null,
          async: Boolean(h.async)
        });
      }
    } else if (item.command || item.type || item.url) {
      out.push({
        group: groupName,
        event: eventName,
        matcher: typeof item.matcher === "string" ? item.matcher : "",
        type: String(item.type || "command"),
        command: String(item.command || item.url || ""),
        timeout: item.timeout !== undefined ? Number(item.timeout) : null,
        async: Boolean(item.async)
      });
    }
  }
}

function scanHooks(pluginRoot) {
  const candidates = ["hooks.json", path.join("hooks", "hooks.json")];
  const hooks = [];
  let hooksRawJson = "";
  let hooksFilePath = "";
  for (const rel of candidates) {
    const full = path.join(pluginRoot, rel);
    if (!fs.existsSync(full)) continue;
    const raw = readJsonSafe(full, null);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;

    hooksFilePath = rel.replace(/\\/g, "/");
    try {
      hooksRawJson = JSON.stringify(raw, null, 2);
    } catch {
      hooksRawJson = "";
    }

    for (const [topKey, topVal] of Object.entries(raw)) {
      if (!topVal || typeof topVal !== "object") continue;
      if (Array.isArray(topVal)) {
        if (KNOWN_HOOK_EVENTS.has(topKey)) {
          pushHookEntries(hooks, "default", topKey, topVal);
        }
        continue;
      }
      for (const [evKey, evVal] of Object.entries(topVal)) {
        if (Array.isArray(evVal)) {
          pushHookEntries(hooks, topKey, evKey, evVal);
        }
      }
    }
    break;
  }
  return { hooks, hooksRawJson, hooksFilePath };
}

const BLOCKED_CONFIG_FILES = new Set([
  "config.json",
  "project-plugin-profiles.json",
  "plan-guard-rules.json",
  "mcp_config.json"
]);

function resolveSafePluginConfigPath(configFileName) {
  const name = String(configFileName || "").trim();
  if (!/^[a-z0-9][a-z0-9._-]{0,63}\.json$/i.test(name)) return null;
  if (BLOCKED_CONFIG_FILES.has(name.toLowerCase())) return null;
  return path.join(path.dirname(CONFIG_FILE), name);
}

function loadPluginSettings(pluginRoot) {
  const schemaPath = path.join(pluginRoot, "settings.schema.json");
  if (!fs.existsSync(schemaPath)) return null;
  const schema = readJsonSafe(schemaPath, null);
  if (!schema || typeof schema !== "object" || !Array.isArray(schema.fields)) return null;

  const targetPath = resolveSafePluginConfigPath(schema.configFile);
  if (!targetPath) return null;
  const saved = fs.existsSync(targetPath) ? (readJsonSafe(targetPath, {}) || {}) : {};

  const fields = [];
  for (const f of schema.fields) {
    if (!f || typeof f !== "object" || !f.key) continue;
    const type = f.type === "toggle" ? "toggle" : "segmented";
    if (type === "toggle") {
      const curVal = saved[f.key] !== undefined ? Boolean(saved[f.key]) : Boolean(f.default);
      fields.push({
        key: String(f.key),
        type: "toggle",
        label: String(f.label || f.key),
        labelEn: String(f.labelEn || f.label || f.key),
        description: String(f.description || ""),
        descriptionEn: String(f.descriptionEn || f.description || ""),
        value: curVal
      });
    } else {
      const opts = Array.isArray(f.options)
        ? f.options
            .filter((o) => o && o.value !== undefined)
            .map((o) => ({
              value: String(o.value),
              label: String(o.label || o.value),
              labelEn: String(o.labelEn || o.label || o.value),
              hint: String(o.hint || ""),
              hintEn: String(o.hintEn || o.hint || "")
            }))
        : [];
      if (opts.length === 0) continue;
      const validValues = new Set(opts.map((o) => o.value));
      const fallbackVal = validValues.has(String(f.default)) ? String(f.default) : opts[0].value;
      const curVal = saved[f.key] !== undefined && validValues.has(String(saved[f.key]))
        ? String(saved[f.key])
        : fallbackVal;
      fields.push({
        key: String(f.key),
        type: "segmented",
        label: String(f.label || f.key),
        labelEn: String(f.labelEn || f.label || f.key),
        description: String(f.description || ""),
        descriptionEn: String(f.descriptionEn || f.description || ""),
        value: curVal,
        options: opts
      });
    }
  }
  if (fields.length === 0) return null;

  return {
    placement: schema.placement === "hooks" ? "hooks" : "overview",
    configFile: String(schema.configFile),
    title: String(schema.title || ""),
    titleEn: String(schema.titleEn || schema.title || ""),
    fields
  };
}

export function savePluginSetting(pluginDir, key, value) {
  const pluginRoot = resolveSafePluginDir(pluginDir);
  if (!pluginRoot) {
    const err = new Error("Invalid plugin directory");
    err.statusCode = 400;
    throw err;
  }
  const currentSettings = loadPluginSettings(pluginRoot);
  if (!currentSettings) {
    const err = new Error("Plugin has no settings schema");
    err.statusCode = 404;
    throw err;
  }
  const field = currentSettings.fields.find((f) => f.key === key);
  if (!field) {
    const err = new Error("Unknown setting key");
    err.statusCode = 400;
    throw err;
  }
  let normalizedVal;
  if (field.type === "toggle") {
    normalizedVal = Boolean(value);
  } else {
    const strVal = String(value ?? "");
    if (!field.options.some((o) => o.value === strVal)) {
      const err = new Error("Invalid option value");
      err.statusCode = 400;
      throw err;
    }
    normalizedVal = strVal;
  }

  const targetPath = resolveSafePluginConfigPath(currentSettings.configFile);
  if (!targetPath) {
    const err = new Error("Unsafe config filename");
    err.statusCode = 400;
    throw err;
  }
  const existing = fs.existsSync(targetPath) ? (readJsonSafe(targetPath, {}) || {}) : {};
  const nextObj = { ...(existing && typeof existing === "object" ? existing : {}), [key]: normalizedVal };
  const dir = path.dirname(targetPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(nextObj, null, 2) + "\n", "utf-8");
    fs.renameSync(tmpPath, targetPath);
  } catch {
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
    fs.writeFileSync(targetPath, JSON.stringify(nextObj, null, 2) + "\n", "utf-8");
  }
  return loadPluginSettings(pluginRoot);
}

function scanMcpServers(pluginRoot) {
  const candidates = ["mcp_config.json", ".mcp.json", "mcp.json"];
  const servers = [];
  for (const rel of candidates) {
    const full = path.join(pluginRoot, rel);
    if (!fs.existsSync(full)) continue;
    const raw = readJsonSafe(full, null);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;

    const mapObj =
      (raw.mcpServers && typeof raw.mcpServers === "object" && !Array.isArray(raw.mcpServers) && raw.mcpServers) ||
      (raw.servers && typeof raw.servers === "object" && !Array.isArray(raw.servers) && raw.servers) ||
      null;

    const entriesObj = mapObj || raw;
    for (const [id, cfg] of Object.entries(entriesObj)) {
      if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) continue;
      const serverUrl = String(cfg.serverUrl || cfg.url || "").trim();
      const command = String(cfg.command || "").trim();
      if (!mapObj && !serverUrl && !command) continue;

      const args = Array.isArray(cfg.args) ? cfg.args.map((a) => String(a)) : [];
      servers.push({
        id,
        transport: serverUrl ? "http" : "stdio",
        serverUrl,
        command,
        args,
        env: maskSensitiveMap(cfg.env),
        headers: maskSensitiveMap(cfg.headers),
        disabled: Boolean(cfg.disabled),
        description: typeof cfg.description === "string" ? cfg.description.trim() : "",
        sourceFile: rel
      });
    }
    break;
  }
  return servers;
}

function parseSkillEntry(pluginRoot, skillFile, fallbackName) {
  const raw = readTextSafe(skillFile, MAX_README_BYTES);
  const { meta, body } = parseFrontmatter(raw);
  const clipped = clipBody(body);
  const skillDir = path.dirname(skillFile);
  let companionDirs = [];
  if (normalizePathForCompare(skillDir) !== normalizePathForCompare(path.join(pluginRoot, "skills"))) {
    try {
      companionDirs = fs.readdirSync(skillDir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.name.startsWith("."))
        .map((e) => e.name)
        .sort();
    } catch {}
  }

  return {
    name: String(meta.name || fallbackName || path.basename(skillDir)),
    description: typeof meta.description === "string" ? meta.description.trim() : "",
    relPath: toPosixRel(pluginRoot, skillFile),
    companionDirs,
    content: clipped.content,
    truncated: clipped.truncated
  };
}

function scanSkills(pluginRoot) {
  const skillsDir = path.join(pluginRoot, "skills");
  if (!fs.existsSync(skillsDir)) return [];
  const skills = [];

  const rootSkill = path.join(skillsDir, "SKILL.md");
  if (fs.existsSync(rootSkill) && fs.statSync(rootSkill).isFile()) {
    skills.push(parseSkillEntry(pluginRoot, rootSkill, path.basename(pluginRoot)));
  }

  try {
    const entries = fs.readdirSync(skillsDir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith("."))
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const skillFile = path.join(skillsDir, entry.name, "SKILL.md");
      if (fs.existsSync(skillFile) && fs.statSync(skillFile).isFile()) {
        skills.push(parseSkillEntry(pluginRoot, skillFile, entry.name));
      }
    }
  } catch {}
  return skills;
}

function walkMarkdownFiles(baseDir, maxDepth = 2, currentDepth = 0, out = []) {
  if (currentDepth > maxDepth || !fs.existsSync(baseDir)) return out;
  let entries = [];
  try {
    entries = fs.readdirSync(baseDir, { withFileTypes: true })
      .filter((e) => !e.name.startsWith("."))
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(baseDir, entry.name);
    if (entry.isDirectory()) {
      walkMarkdownFiles(full, maxDepth, currentDepth + 1, out);
    } else if (entry.isFile() && /\.(md|mdc)$/i.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function scanRules(pluginRoot) {
  const rulesDir = path.join(pluginRoot, "rules");
  const files = walkMarkdownFiles(rulesDir, 2);
  return files.map((filePath) => {
    const raw = readTextSafe(filePath, MAX_README_BYTES);
    const { meta, body } = parseFrontmatter(raw);
    const clipped = clipBody(body);
    return {
      filename: path.basename(filePath),
      name: String(meta.name || path.basename(filePath).replace(/\.(md|mdc)$/i, "")),
      description: typeof meta.description === "string" ? meta.description.trim() : "",
      trigger: typeof meta.trigger === "string" ? meta.trigger.trim() : (meta.alwaysApply === true ? "always_on" : ""),
      globs: Array.isArray(meta.globs) ? meta.globs.join(", ") : (typeof meta.globs === "string" ? meta.globs : ""),
      relPath: toPosixRel(pluginRoot, filePath),
      content: clipped.content,
      truncated: clipped.truncated
    };
  });
}

function parseSidecarFile(pluginRoot, sidecarFile, fallbackId) {
  const raw = readJsonSafe(sidecarFile, null);
  if (!raw || typeof raw !== "object") return null;
  const views = Array.isArray(raw.ui_config?.views)
    ? raw.ui_config.views.map((v) => ({
        path: String(v?.path || ""),
        entrypoint: String(v?.entrypoint || ""),
        title: String(v?.title || "")
      }))
    : [];
  return {
    id: String(raw.name || fallbackId || path.basename(path.dirname(sidecarFile))),
    displayName: String(raw.display_name || raw.displayName || raw.name || fallbackId || ""),
    description: typeof raw.description === "string" ? raw.description.trim() : "",
    hasWebUi: Boolean(raw.has_web_ui || views.length > 0),
    command: String(raw.command || ""),
    args: Array.isArray(raw.args) ? raw.args.map((a) => String(a)) : [],
    restartPolicy: String(raw.restart_policy || ""),
    views,
    relPath: toPosixRel(pluginRoot, sidecarFile)
  };
}

function scanSidecars(pluginRoot) {
  const sidecars = [];
  const rootFile = path.join(pluginRoot, "sidecar.json");
  if (fs.existsSync(rootFile) && fs.statSync(rootFile).isFile()) {
    const parsed = parseSidecarFile(pluginRoot, rootFile, path.basename(pluginRoot));
    if (parsed) sidecars.push(parsed);
  }
  const sidecarsDir = path.join(pluginRoot, "sidecars");
  if (fs.existsSync(sidecarsDir)) {
    try {
      const entries = fs.readdirSync(sidecarsDir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.name.startsWith("."))
        .sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        const scFile = path.join(sidecarsDir, entry.name, "sidecar.json");
        if (fs.existsSync(scFile) && fs.statSync(scFile).isFile()) {
          const parsed = parseSidecarFile(pluginRoot, scFile, entry.name);
          if (parsed) sidecars.push(parsed);
        }
      }
    } catch {}
  }
  return sidecars;
}

function scanAgents(pluginRoot) {
  const agentsDir = path.join(pluginRoot, "agents");
  const files = walkMarkdownFiles(agentsDir, 1).filter((f) => /\.md$/i.test(f));
  return files.map((filePath) => {
    const raw = readTextSafe(filePath, MAX_README_BYTES);
    const { meta, body } = parseFrontmatter(raw);
    const clipped = clipBody(body);
    const tools = Array.isArray(meta.tools)
      ? meta.tools.map((t) => String(t))
      : (typeof meta.tools === "string" && meta.tools.trim() ? meta.tools.split(",").map((s) => s.trim()).filter(Boolean) : []);
    return {
      name: String(meta.name || path.basename(filePath, ".md")),
      description: typeof meta.description === "string" ? meta.description.trim() : "",
      model: typeof meta.model === "string" ? meta.model.trim() : "",
      tools,
      workspace: typeof meta.workspace === "string" ? meta.workspace.trim() : "",
      mainAgent: meta.mainAgent === true,
      subagent: meta.subagent === true,
      commandExecutionPolicy: typeof meta.commandExecutionPolicy === "string" ? meta.commandExecutionPolicy.trim() : "",
      relPath: toPosixRel(pluginRoot, filePath),
      content: clipped.content,
      truncated: clipped.truncated
    };
  });
}

function scanCommands(pluginRoot) {
  const out = [];
  for (const [folder, kind] of [["commands", "command"], ["workflows", "workflow"]]) {
    const files = walkMarkdownFiles(path.join(pluginRoot, folder), 1).filter((f) => /\.md$/i.test(f));
    for (const filePath of files) {
      const raw = readTextSafe(filePath, MAX_README_BYTES);
      const { meta, body } = parseFrontmatter(raw);
      const clipped = clipBody(body);
      out.push({
        kind,
        name: String(meta.name || path.basename(filePath, ".md")),
        description: typeof meta.description === "string" ? meta.description.trim() : "",
        relPath: toPosixRel(pluginRoot, filePath),
        content: clipped.content,
        truncated: clipped.truncated
      });
    }
  }
  return out;
}

export function inspectPluginDetails(pluginDir) {
  const pluginRoot = resolveSafePluginDir(pluginDir);
  if (!pluginRoot) return null;

  const { manifest, manifestPath } = loadManifest(pluginRoot);
  const logoFile = resolvePluginLogoFile(pluginDir, manifest);
  const readmes = scanReadmes(pluginRoot);
  const { hooks, hooksRawJson, hooksFilePath } = scanHooks(pluginRoot);
  const settings = loadPluginSettings(pluginRoot);
  const mcpServers = scanMcpServers(pluginRoot);
  const skills = scanSkills(pluginRoot);
  const rules = scanRules(pluginRoot);
  const sidecars = scanSidecars(pluginRoot);
  const agents = scanAgents(pluginRoot);
  const commands = scanCommands(pluginRoot);

  const keywords = Array.isArray(manifest.keywords)
    ? manifest.keywords.map((k) => String(k)).filter(Boolean)
    : [];
  const suggestedPrompts = Array.isArray(manifest.suggestedPrompts)
    ? manifest.suggestedPrompts
        .map((p) => (typeof p === "string" ? p.trim() : String(p?.prompt || p?.text || p?.label || "").trim()))
        .filter(Boolean)
    : [];

  return {
    dir: pluginDir,
    dirPath: pluginRoot,
    manifestPath,
    name: String(manifest.name || pluginDir),
    displayName: String(manifest.displayName || manifest.name || pluginDir),
    version: manifest.version ? String(manifest.version) : "",
    description: typeof manifest.description === "string" ? manifest.description : "",
    author: normalizeAuthor(manifest.author),
    license: typeof manifest.license === "string" ? manifest.license.trim() : "",
    repository: normalizeRepoUrl(manifest.repository),
    homepage: typeof manifest.homepage === "string" && /^https?:\/\//i.test(manifest.homepage.trim()) ? manifest.homepage.trim() : "",
    category: typeof manifest.category === "string" ? manifest.category.trim() : "",
    keywords,
    suggestedPrompts,
    logoUrl: logoFile ? `/api/plugin-logo?dir=${encodeURIComponent(pluginDir)}` : "",
    readmes,
    hooks,
    hooksRawJson,
    hooksFilePath,
    settings,
    mcpServers,
    skills,
    rules,
    sidecars,
    agents,
    commands,
    counts: {
      hooks: hooks.length,
      mcp: mcpServers.length,
      skills: skills.length,
      rules: rules.length,
      sidecars: sidecars.length,
      agents: agents.length,
      commands: commands.length
    }
  };
}
