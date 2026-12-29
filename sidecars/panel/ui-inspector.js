// 插件卡片右键快捷菜单与仿原生插件详情页交互模块（零依赖、XSS 安全）

let activeDetailDir = "";
let activeDetailData = null;
let activeDetailTab = "overview";
let activeReadmeId = "";
let detailLoading = false;
let detailError = "";
let detailRequestSeq = 0;
let contextMenuPlugin = null;

function inspectorT() {
  return (typeof I18N !== "undefined" && I18N[currentLang]) ? I18N[currentLang] : I18N.zh;
}

function escapeHtml(raw) {
  return String(raw ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeAttr(raw) {
  return escapeHtml(raw).replace(/`/g, "&#96;");
}

function getPluginSummaryByDir(pluginDir) {
  const list = (typeof state !== "undefined" && Array.isArray(state.plugins)) ? state.plugins : [];
  return list.find((item) => item && item.dir === pluginDir) || null;
}

function getPluginDisplayTitle(pluginObj) {
  if (!pluginObj) return "";
  const t = inspectorT();
  if (pluginObj.dir === "plugin-switcher") return t.selfPluginTitle || pluginObj.displayName || pluginObj.name || pluginObj.dir;
  return pluginObj.displayName || pluginObj.name || pluginObj.dir || "";
}

function getPluginDisplayDesc(pluginObj) {
  if (!pluginObj) return "";
  const t = inspectorT();
  if (pluginObj.dir === "plugin-switcher") return t.selfPluginDesc || pluginObj.description || "";
  return pluginObj.description || "";
}

function getEffectivePluginEnabled(pluginDir, fallbackSummary = null) {
  if (fallbackSummary && fallbackSummary.protected) return true;
  if (typeof localEditedPlugins !== "undefined" && localEditedPlugins[pluginDir] !== undefined) {
    return Boolean(localEditedPlugins[pluginDir]);
  }
  const summary = fallbackSummary || getPluginSummaryByDir(pluginDir);
  return summary ? Boolean(summary.enabled) : false;
}

function createInspectorSvg(pathsHtml, className = "inspector-icon") {
  const wrap = document.createElement("span");
  wrap.className = className;
  wrap.setAttribute("aria-hidden", "true");
  wrap.innerHTML = `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${pathsHtml}</svg>`;
  return wrap;
}

const SVG_PATHS = {
  info: `<circle cx="10" cy="10" r="7.5"></circle><line x1="10" y1="9" x2="10" y2="14"></line><circle cx="10" cy="6.2" r="0.6" fill="currentColor"></circle>`,
  folder: `<path d="M2.5 5.5a1.5 1.5 0 0 1 1.5-1.5h3.6l1.6 1.8H16a1.5 1.5 0 0 1 1.5 1.5v7.2A1.5 1.5 0 0 1 16 16H4a1.5 1.5 0 0 1-1.5-1.5V5.5z"></path>`,
  copy: `<rect x="7" y="7" width="9.5" height="9.5" rx="1.8"></rect><path d="M13 7V4.8A1.3 1.3 0 0 0 11.7 3.5H4.8A1.3 1.3 0 0 0 3.5 4.8v6.9A1.3 1.3 0 0 0 4.8 13H7"></path>`,
  back: `<polyline points="12.5 4.5 7 10 12.5 15.5"></polyline>`,
  external: `<path d="M11 4h5v5"></path><line x1="9" y1="11" x2="16" y2="4"></line><path d="M15 11.5V15a1.5 1.5 0 0 1-1.5 1.5h-8A1.5 1.5 0 0 1 4 15V7a1.5 1.5 0 0 1 1.5-1.5H9"></path>`
};

function fallbackCopyText(text) {
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "-9999px";
    ta.style.left = "-9999px";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return Boolean(ok);
  } catch {
    return false;
  }
}

function copyPluginPath(dirPath, pluginDir = "") {
  const t = inspectorT();
  const target = String(
    dirPath ||
    (activeDetailData && activeDetailData.dir === pluginDir ? activeDetailData.dirPath : "") ||
    (getPluginSummaryByDir(pluginDir)?.dirPath) ||
    ""
  ).trim();
  if (!target) {
    if (typeof showToast === "function") showToast(t.toastCopyFailed);
    return;
  }

  const notify = (ok) => {
    if (typeof showToast === "function") showToast(ok ? t.toastPathCopied : t.toastCopyFailed);
  };

  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function" && window.isSecureContext) {
    navigator.clipboard.writeText(target).then(() => notify(true)).catch(() => {
      notify(fallbackCopyText(target));
    });
    return;
  }
  notify(fallbackCopyText(target));
}

async function openPluginFolder(pluginDir) {
  const t = inspectorT();
  if (!pluginDir) return;
  try {
    const res = await fetch("/api/open-plugin-dir", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dir: pluginDir })
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.success) {
      if (typeof showToast === "function") showToast(t.toastFolderOpened);
    } else {
      if (typeof showToast === "function") showToast(t.toastOpenFolderFailed + (data.error || `HTTP ${res.status}`));
    }
  } catch (err) {
    if (typeof showToast === "function") showToast(t.toastOpenFolderFailed + (err?.message || "Unknown error"));
  }
}

function hidePluginContextMenu() {
  const menu = document.getElementById("pluginContextMenu");
  if (!menu) return;
  menu.hidden = true;
  menu.innerHTML = "";
  contextMenuPlugin = null;
}

function showPluginContextMenu(event, plugin) {
  if (!plugin || !plugin.dir) return;
  event.preventDefault();
  event.stopPropagation();
  if (typeof closeCustomDropdown === "function") closeCustomDropdown();

  const menu = document.getElementById("pluginContextMenu");
  if (!menu) return;

  const t = inspectorT();
  contextMenuPlugin = plugin;
  menu.innerHTML = "";

  const items = [
    {
      label: t.ctxViewDetails,
      icon: SVG_PATHS.info,
      onClick: () => {
        const targetDir = plugin.dir;
        hidePluginContextMenu();
        openPluginDetail(targetDir);
      }
    },
    {
      divider: true
    },
    {
      label: t.ctxOpenFolder,
      icon: SVG_PATHS.folder,
      onClick: () => {
        const targetDir = plugin.dir;
        hidePluginContextMenu();
        openPluginFolder(targetDir);
      }
    },
    {
      label: t.ctxCopyPath,
      icon: SVG_PATHS.copy,
      onClick: () => {
        const pPath = plugin.dirPath || "";
        const pDir = plugin.dir;
        hidePluginContextMenu();
        copyPluginPath(pPath, pDir);
      }
    }
  ];

  for (const item of items) {
    if (item.divider) {
      const div = document.createElement("div");
      div.className = "plugin-context-divider";
      div.setAttribute("role", "separator");
      menu.appendChild(div);
      continue;
    }
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "plugin-context-item";
    btn.setAttribute("role", "menuitem");
    btn.appendChild(createInspectorSvg(item.icon, "plugin-context-icon"));
    const label = document.createElement("span");
    label.textContent = item.label;
    btn.appendChild(label);
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      item.onClick();
    });
    menu.appendChild(btn);
  }

  menu.hidden = false;
  menu.style.left = "0px";
  menu.style.top = "0px";

  const rect = menu.getBoundingClientRect();
  const margin = 8;
  const maxX = Math.max(margin, window.innerWidth - rect.width - margin);
  const maxY = Math.max(margin, window.innerHeight - rect.height - margin);
  const x = Math.min(Math.max(event.clientX, margin), maxX);
  const y = Math.min(Math.max(event.clientY, margin), maxY);
  menu.style.left = `${x}px`;
  menu.style.top = `${y}px`;
}

function bindGlobalInspectorListeners() {
  if (window.__inspectorListenersBound) return;
  window.__inspectorListenersBound = true;

  document.addEventListener("pointerdown", (ev) => {
    const menu = document.getElementById("pluginContextMenu");
    if (menu && !menu.hidden && !menu.contains(ev.target)) {
      hidePluginContextMenu();
    }
  });
  document.addEventListener("scroll", () => {
    hidePluginContextMenu();
  }, true);
  window.addEventListener("resize", () => {
    hidePluginContextMenu();
  });
  window.addEventListener("blur", () => {
    hidePluginContextMenu();
  });
  document.addEventListener("keydown", (ev) => {
    if (ev.key !== "Escape") return;
    if (typeof isPluginModalOpen === "function" && isPluginModalOpen()) {
      ev.preventDefault();
      if (typeof closePluginModal === "function") closePluginModal();
      return;
    }
    const menu = document.getElementById("pluginContextMenu");
    if (menu && !menu.hidden) {
      ev.preventDefault();
      hidePluginContextMenu();
      return;
    }
    if (activeDetailDir) {
      ev.preventDefault();
      closePluginDetail();
    }
  });
}

function resolveSafeLinkUrl(rawHref, details) {
  const href = String(rawHref || "").trim();
  if (!href) return { kind: "none", value: "" };

  const cleanFile = href.split(/[?#]/)[0].replace(/^\.\//, "").toLowerCase();
  if (details && Array.isArray(details.readmes)) {
    const matchReadme = details.readmes.find((r) => r.filename.toLowerCase() === cleanFile || r.id === cleanFile);
    if (matchReadme) {
      return { kind: "readme", value: matchReadme.id };
    }
  }
  if (/^(https?:\/\/|mailto:)/i.test(href)) {
    return { kind: "external", value: href };
  }
  return { kind: "none", value: "" };
}

function resolveSafeMediaUrl(rawSrc, pluginDir) {
  const src = String(rawSrc || "").trim();
  if (!src) return { ok: false, url: "", isRemote: false, isBadge: false };
  if (/^(javascript:|vbscript:|file:|data:)/i.test(src)) {
    return { ok: false, url: "", isRemote: false, isBadge: false };
  }
  const isBadge = /shields\.io|badge|badgen\.net|github\.com\/.*\/actions\/workflows/i.test(src);
  if (/^https?:\/\//i.test(src)) {
    return { ok: true, url: src, isRemote: true, isBadge };
  }
  if (src.startsWith("//")) {
    return { ok: true, url: "https:" + src, isRemote: true, isBadge };
  }
  let cleanRel = src.split(/[?#]/)[0].replace(/\\/g, "/").trim();
  while (cleanRel.startsWith("./")) cleanRel = cleanRel.slice(2);
  if (!cleanRel || cleanRel.startsWith("/") || /^[a-zA-Z]:/.test(cleanRel) || cleanRel.includes("..")) {
    return { ok: false, url: "", isRemote: false, isBadge: false };
  }
  return {
    ok: true,
    url: `/api/plugin-asset?dir=${encodeURIComponent(pluginDir)}&rel=${encodeURIComponent(cleanRel)}`,
    isRemote: false,
    isBadge: false
  };
}

function renderMdImgTag(rawSrc, rawAlt, rawWidth, pluginDir) {
  const media = resolveSafeMediaUrl(rawSrc, pluginDir);
  if (!media.ok) {
    return rawAlt ? `<span class="md-badge-fallback">${escapeHtml(rawAlt)}</span>` : "";
  }
  const cls = media.isBadge ? "md-img md-badge-img" : "md-img";
  const altAttr = escapeAttr(rawAlt || "");
  const widthNum = parseInt(String(rawWidth || ""), 10);
  const styleAttr = Number.isFinite(widthNum) && widthNum > 0 && widthNum <= 640
    ? ` style="max-width: min(100%, ${widthNum}px);"`
    : "";
  return `<img class="${cls}" src="${escapeAttr(media.url)}" alt="${altAttr}" loading="lazy"${styleAttr}>`;
}

function renderInlineMarkdown(text, pluginDir, details) {
  const placeholders = [];
  const stash = (html) => {
    const token = `\uE000MD${placeholders.length}\uE001`;
    placeholders.push(html);
    return token;
  };

  const parseInline = (raw) => {
    let s = String(raw || "");

    // 1. Protect inline code spans first
    s = s.replace(/`([^`\n]+)`/g, (_m, code) => stash(`<code>${escapeHtml(code)}</code>`));

    // 2. Protect safe inline <img> tags
    s = s.replace(/<img\b([^>]*)>/gi, (_m, attrs) => {
      const srcM = attrs.match(/\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
      const altM = attrs.match(/\balt\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
      const widthM = attrs.match(/\bwidth\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
      const src = srcM ? (srcM[1] ?? srcM[2] ?? srcM[3] ?? "") : "";
      const alt = altM ? (altM[1] ?? altM[2] ?? altM[3] ?? "") : "";
      const w = widthM ? (widthM[1] ?? widthM[2] ?? widthM[3] ?? "") : "";
      return stash(renderMdImgTag(src, alt, w, pluginDir));
    });

    // 3. Protect safe inline <a>, <br>, <b>/<strong>, <i>/<em>, <code> sharing outer placeholders
    s = s.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (_m, attrs, inner) => {
      const hrefM = attrs.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
      const href = hrefM ? (hrefM[1] ?? hrefM[2] ?? hrefM[3] ?? "") : "";
      const resolved = resolveSafeLinkUrl(href, details);
      const renderedInner = parseInline(inner);
      if (resolved.kind === "readme") {
        return stash(`<a href="#" data-readme-switch="${escapeAttr(resolved.value)}">${renderedInner}</a>`);
      }
      if (resolved.kind === "external") {
        return stash(`<a class="md-inline-link" href="${escapeAttr(resolved.value)}" target="_blank" rel="noopener noreferrer">${renderedInner}</a>`);
      }
      return stash(renderedInner);
    });

    s = s.replace(/<br\s*\/?>/gi, () => stash("<br>"));
    s = s.replace(/<(b|strong)>([\s\S]*?)<\/\1>/gi, (_m, _tag, inner) => stash(`<strong>${parseInline(inner)}</strong>`));
    s = s.replace(/<(i|em)>([\s\S]*?)<\/\1>/gi, (_m, _tag, inner) => stash(`<em>${parseInline(inner)}</em>`));
    s = s.replace(/<code>([\s\S]*?)<\/code>/gi, (_m, inner) => stash(`<code>${escapeHtml(inner)}</code>`));

    // 4. Linked images: [![alt](img)](href)
    s = s.replace(/\[!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_m, alt, imgSrc, href) => {
      const imgHtml = renderMdImgTag(imgSrc, alt, "", pluginDir);
      const resolved = resolveSafeLinkUrl(href, details);
      if (resolved.kind === "external") {
        return stash(`<a class="md-badge-link" href="${escapeAttr(resolved.value)}" target="_blank" rel="noopener noreferrer">${imgHtml}</a>`);
      }
      if (resolved.kind === "readme") {
        return stash(`<a class="md-badge-link" href="#" data-readme-switch="${escapeAttr(resolved.value)}">${imgHtml}</a>`);
      }
      return stash(imgHtml);
    });

    // 5. Standalone images: ![alt](src)
    s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_m, alt, src) => stash(renderMdImgTag(src, alt, "", pluginDir)));

    // 6. Links: [label](href)
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_m, label, href) => {
      const resolved = resolveSafeLinkUrl(href, details);
      const safeLabel = escapeHtml(label);
      if (resolved.kind === "readme") {
        return stash(`<a href="#" data-readme-switch="${escapeAttr(resolved.value)}">${safeLabel}</a>`);
      }
      if (resolved.kind === "external") {
        return stash(`<a href="${escapeAttr(resolved.value)}" target="_blank" rel="noopener noreferrer">${safeLabel}</a>`);
      }
      return stash(`<span>${safeLabel}</span>`);
    });

    // 7. Escape remaining raw text so untrusted HTML is never executed
    s = escapeHtml(s);

    // 8. Basic emphasis & strikethrough
    s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/__([^_]+)__/g, "<strong>$1</strong>");
    s = s.replace(/~~([^~]+)~~/g, "<del>$1</del>");
    s = s.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,;:!?]|$)/g, "$1<em>$2</em>");
    return s;
  };

  let result = parseInline(String(text || "").replace(/[\uE000\uE001]/g, ""));
  for (let pass = 0; pass < 10 && /\uE000MD\d+\uE001/.test(result); pass++) {
    result = result.replace(/\uE000MD(\d+)\uE001/g, (_m, idx) => placeholders[Number(idx)] ?? "");
  }
  return result.replace(/[\uE000\uE001]/g, "");
}

function isMarkdownHtmlWrapperLine(trimmed) {
  return /^<\/?(div|p|section|header|footer|details|summary|picture|source)\b[^>]*>$/i.test(trimmed);
}

function isMarkdownBlockBoundary(line) {
  const trimmed = String(line || "").trim();
  if (!trimmed) return true;
  if (/^(`{3,}|~{3,})/.test(trimmed)) return true;
  if (/^\s{0,3}#{1,6}\s+/.test(line)) return true;
  if (/^\s*>\s?/.test(line)) return true;
  if (/^\s*[-*+]\s+/.test(line)) return true;
  if (/^\s*\d+[.)]\s+/.test(line)) return true;
  if (/^(?:---+|\*\*\*+|___+)$/.test(trimmed)) return true;
  if (/^<h[1-6]\b[^>]*>[\s\S]*?<\/h[1-6]>$/i.test(trimmed)) return true;
  if (/^<img\b[^>]*\/?>$/i.test(trimmed)) return true;
  if (isMarkdownHtmlWrapperLine(trimmed)) return true;
  return false;
}

function renderMarkdownBlocks(rawMd, pluginDir, details) {
  const lines = String(rawMd || "").replace(/\r\n/g, "\n").split("\n");
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code blocks
    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})(.*)$/);
    if (fenceMatch) {
      const fence = fenceMatch[1];
      const lang = fenceMatch[2].trim();
      const codeLines = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence)) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      const langAttr = lang ? ` data-lang="${escapeAttr(lang)}"` : "";
      out.push(`<pre class="detail-code-block"${langAttr}><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
      continue;
    }

    // Centered README header wrapper blocks (<div align="center"> ... </div>)
    if (/^<(div|p)\b[^>]*align\s*=\s*["']?center["']?[^>]*>/i.test(trimmed)) {
      const tag = trimmed.match(/^<(div|p)\b/i)[1].toLowerCase();
      const openTagRe = new RegExp(`<${tag}\\b`, "gi");
      const closeTagRe = new RegExp(`</${tag}>`, "gi");
      const closeRe = new RegExp(`</${tag}>`, "i");
      const innerLines = [];
      let depth = 1;
      let cur = trimmed.replace(new RegExp(`^<${tag}\\b[^>]*>`, "i"), "");
      if (closeRe.test(cur)) {
        innerLines.push(cur.replace(closeRe, ""));
        i++;
      } else {
        if (cur.trim()) innerLines.push(cur);
        i++;
        while (i < lines.length) {
          const opens = (lines[i].match(openTagRe) || []).length;
          const closes = (lines[i].match(closeTagRe) || []).length;
          if (closes >= depth && opens === 0) {
            const before = lines[i].replace(closeRe, "");
            if (before.trim()) innerLines.push(before);
            i++;
            break;
          }
          depth += opens - closes;
          innerLines.push(lines[i]);
          i++;
        }
      }
      const innerRendered = renderMarkdownBlocks(innerLines.join("\n"), pluginDir, details);
      if (innerRendered.trim()) {
        out.push(`<div class="md-center">${innerRendered}</div>`);
      }
      continue;
    }

    // Single-line HTML headings (<h1>..<h6>)
    const htmlHeading = trimmed.match(/^<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>$/i);
    if (htmlHeading) {
      const level = Number(htmlHeading[1]);
      out.push(`<h${level}>${renderInlineMarkdown(htmlHeading[2], pluginDir, details)}</h${level}>`);
      i++;
      continue;
    }

    // Standalone HTML <img> line
    if (/^<img\b[^>]*\/?>$/i.test(trimmed)) {
      out.push(`<div class="md-img-block">${renderInlineMarkdown(trimmed, pluginDir, details)}</div>`);
      i++;
      continue;
    }

    // Skip stray standalone closing/opening wrapper tags like <div> / </div> / <p> / </p> / <details>
    if (isMarkdownHtmlWrapperLine(trimmed)) {
      i++;
      continue;
    }

    // Horizontal rule
    if (/^(?:---+|\*\*\*+|___+)$/.test(trimmed)) {
      out.push("<hr>");
      i++;
      continue;
    }

    // ATX Heading
    const headingMatch = line.match(/^\s{0,3}(#{1,6})\s+(.+?)\s*#*$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      out.push(`<h${level}>${renderInlineMarkdown(headingMatch[2], pluginDir, details)}</h${level}>`);
      i++;
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const quoteLines = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ""));
        i++;
      }
      out.push(`<blockquote>${renderMarkdownBlocks(quoteLines.join("\n"), pluginDir, details)}</blockquote>`);
      continue;
    }

    // Pipe Table
    if (line.includes("|") && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(lines[i + 1])) {
      const splitRow = (rowStr) => rowStr.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
      const headers = splitRow(line);
      i += 2;
      const bodyRows = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
        bodyRows.push(splitRow(lines[i]));
        i++;
      }
      const thHtml = headers.map((h) => `<th>${renderInlineMarkdown(h, pluginDir, details)}</th>`).join("");
      const trHtml = bodyRows.map((row) => {
        const tds = headers.map((_h, idx) => `<td>${renderInlineMarkdown(row[idx] || "", pluginDir, details)}</td>`).join("");
        return `<tr>${tds}</tr>`;
      }).join("");
      out.push(`<div class="md-table-wrap"><table><thead><tr>${thHtml}</tr></thead><tbody>${trHtml}</tbody></table></div>`);
      continue;
    }

    // Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*+]\s+/, ""));
        i++;
      }
      out.push(`<ul>${items.map((it) => `<li>${renderInlineMarkdown(it, pluginDir, details)}</li>`).join("")}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+[.)]\s+/, ""));
        i++;
      }
      out.push(`<ol>${items.map((it) => `<li>${renderInlineMarkdown(it, pluginDir, details)}</li>`).join("")}</ol>`);
      continue;
    }

    // Paragraph (stop before any Markdown or HTML block boundary)
    const paraLines = [];
    while (i < lines.length && !isMarkdownBlockBoundary(lines[i])) {
      paraLines.push(lines[i].trim());
      i++;
    }
    const isBadgeLine = paraLines.length > 0 && paraLines.every((l) => /(!\[|shields\.io|badge|<img)/i.test(l));
    const paraHtml = isBadgeLine
      ? paraLines.map((l) => renderInlineMarkdown(l, pluginDir, details)).join(" ")
      : paraLines.map((l) => renderInlineMarkdown(l, pluginDir, details)).join("<br>").replace(/<br\s*\/?>\s*<br>/gi, "<br>");
    out.push(isBadgeLine ? `<div class="md-badge-row">${paraHtml}</div>` : `<p>${paraHtml}</p>`);
  }

  return out.join("\n");
}

function hydrateMarkdownContainer(container, details) {
  if (!container) return;

  const imgs = container.querySelectorAll("img.md-img");
  for (const img of imgs) {
    img.addEventListener("error", () => {
      const altText = img.getAttribute("alt") || "";
      if (altText) {
        const chip = document.createElement("span");
        chip.className = "md-badge-fallback";
        chip.textContent = altText;
        img.replaceWith(chip);
      } else {
        img.remove();
      }
    }, { once: true });
  }

  const readmeLinks = container.querySelectorAll("a[data-readme-switch]");
  for (const link of readmeLinks) {
    link.addEventListener("click", (ev) => {
      ev.preventDefault();
      const targetId = link.getAttribute("data-readme-switch");
      if (targetId && details && Array.isArray(details.readmes)) {
        activeReadmeId = targetId;
        renderPluginDetail();
      }
    });
  }
}

function pickDefaultReadme(readmes) {
  if (!Array.isArray(readmes) || readmes.length === 0) return null;
  if (activeReadmeId) {
    const existing = readmes.find((r) => r.id === activeReadmeId);
    if (existing) return existing;
  }
  const preferredLang = currentLang === "zh" ? "zh" : "en";
  const byLang = readmes.find((r) => r.lang === preferredLang);
  return byLang || readmes[0];
}

function buildCapabilityTabs(details, t) {
  const counts = details?.counts || {};
  const tabs = [{ id: "overview", label: t.detailTabOverview, count: null }];
  if ((counts.hooks || 0) > 0) tabs.push({ id: "hooks", label: t.detailTabHooks, count: counts.hooks });
  tabs.push({ id: "mcp", label: t.detailTabMcp, count: (counts.mcp || 0) > 0 ? counts.mcp : null });
  if ((counts.skills || 0) > 0) tabs.push({ id: "skills", label: t.detailTabSkills, count: counts.skills });
  if ((counts.rules || 0) > 0) tabs.push({ id: "rules", label: t.detailTabRules, count: counts.rules });
  if ((counts.sidecars || 0) > 0) tabs.push({ id: "sidecars", label: t.detailTabSidecars, count: counts.sidecars });
  if ((counts.agents || 0) > 0) tabs.push({ id: "agents", label: t.detailTabAgents, count: counts.agents });
  if ((counts.commands || 0) > 0) tabs.push({ id: "commands", label: t.detailTabCommands, count: counts.commands });
  return tabs;
}

function createPluginSettingsCard(details, t) {
  const settings = details && details.settings;
  if (!settings || !Array.isArray(settings.fields) || settings.fields.length === 0) return null;
  const isEn = typeof currentLang !== "undefined" && currentLang === "en";

  const card = document.createElement("div");
  card.className = "detail-card detail-settings-card";

  const headerTitle = isEn ? (settings.titleEn || settings.title) : (settings.title || t.pluginSettingsTitle);
  if (headerTitle) {
    const heading = document.createElement("div");
    heading.className = "detail-card-title";
    heading.textContent = headerTitle;
    card.appendChild(heading);
  }

  for (const field of settings.fields) {
    const grp = document.createElement("div");
    grp.className = "detail-setting-group";

    const lbl = document.createElement("div");
    lbl.className = "detail-setting-label";
    lbl.textContent = isEn ? (field.labelEn || field.label) : field.label;
    grp.appendChild(lbl);

    const descText = isEn ? (field.descriptionEn || field.description) : field.description;
    if (descText) {
      const desc = document.createElement("div");
      desc.className = "detail-setting-desc";
      desc.textContent = descText;
      grp.appendChild(desc);
    }

    if (field.type === "segmented" && Array.isArray(field.options)) {
      const seg = document.createElement("div");
      seg.className = "prefs-seg-group";
      const hintEl = document.createElement("div");
      hintEl.className = "detail-setting-hint";

      const updateHint = (val) => {
        const matched = field.options.find((o) => o.value === val);
        const h = matched ? (isEn ? (matched.hintEn || matched.hint) : matched.hint) : "";
        hintEl.textContent = h;
        hintEl.style.display = h ? "" : "none";
      };

      for (const opt of field.options) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "prefs-seg-btn" + (field.value === opt.value ? " active" : "");
        btn.textContent = isEn ? (opt.labelEn || opt.label) : opt.label;
        btn.addEventListener("click", async () => {
          if (field.value === opt.value) return;
          const prevVal = field.value;
          field.value = opt.value;
          for (const b of seg.querySelectorAll("button")) b.classList.remove("active");
          btn.classList.add("active");
          updateHint(opt.value);
          try {
            const res = await fetch("/api/plugin-settings", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ dir: details.dir, key: field.key, value: opt.value })
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || !data.success) throw new Error(data.error || `HTTP ${res.status}`);
            if (data.settings && activeDetailData && activeDetailData.dir === details.dir) {
              activeDetailData.settings = data.settings;
            }
            if (typeof showToast === "function") showToast(t.toastSettingSaved);
          } catch (err) {
            field.value = prevVal;
            renderPluginDetail();
            if (typeof showToast === "function") showToast(err?.message || "Save failed");
          }
        });
        seg.appendChild(btn);
      }

      grp.appendChild(seg);
      updateHint(field.value);
      grp.appendChild(hintEl);
    }

    card.appendChild(grp);
  }
  return card;
}

function createExpandableDocPreview(content, pluginDir, details, t) {
  if (!content || !String(content).trim()) return null;
  const wrap = document.createElement("details");
  wrap.className = "detail-expand";

  const summary = document.createElement("summary");
  summary.className = "detail-expand-summary";
  summary.textContent = t.detailExpandDoc;
  wrap.addEventListener("toggle", () => {
    summary.textContent = wrap.open ? t.detailCollapseDoc : t.detailExpandDoc;
  });
  wrap.appendChild(summary);

  const mdBody = document.createElement("div");
  mdBody.className = "detail-markdown detail-expand-body";
  mdBody.innerHTML = renderMarkdownBlocks(content, pluginDir, details);
  hydrateMarkdownContainer(mdBody, details);
  wrap.appendChild(mdBody);
  return wrap;
}

function createKvRow(label, value, isCode = false, isMasked = false) {
  const row = document.createElement("div");
  row.className = "detail-kv-row";

  const k = document.createElement("span");
  k.className = "detail-kv-key";
  k.textContent = label;
  row.appendChild(k);

  const v = document.createElement(isCode ? "code" : "span");
  v.className = "detail-kv-val" + (isCode ? " detail-code-inline" : "") + (isMasked ? " is-masked" : "");
  v.textContent = value;
  row.appendChild(v);
  return row;
}

function renderTabOverview(panel, details, t) {
  if (details.settings && details.settings.placement !== "hooks") {
    const sCard = createPluginSettingsCard(details, t);
    if (sCard) panel.appendChild(sCard);
  }
  const readmes = Array.isArray(details.readmes) ? details.readmes : [];
  if (readmes.length > 1) {
    const langSwitch = document.createElement("div");
    langSwitch.className = "detail-readme-switcher";
    const cur = pickDefaultReadme(readmes);
    for (const r of readmes) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "detail-readme-lang-btn" + (cur && cur.id === r.id ? " active" : "");
      btn.textContent = r.filename;
      btn.addEventListener("click", () => {
        activeReadmeId = r.id;
        renderPluginDetail();
      });
      langSwitch.appendChild(btn);
    }
    panel.appendChild(langSwitch);
  }

  const chosen = pickDefaultReadme(readmes);
  if (chosen && chosen.content) {
    const mdWrap = document.createElement("div");
    mdWrap.className = "detail-card detail-markdown";
    mdWrap.innerHTML = renderMarkdownBlocks(chosen.content, details.dir, details);
    hydrateMarkdownContainer(mdWrap, details);
    panel.appendChild(mdWrap);
  } else {
    const empty = document.createElement("div");
    empty.className = "detail-card detail-empty";
    empty.textContent = t.detailEmptyReadme;
    panel.appendChild(empty);
  }

  if (Array.isArray(details.suggestedPrompts) && details.suggestedPrompts.length > 0) {
    const promptCard = document.createElement("div");
    promptCard.className = "detail-card";
    const heading = document.createElement("div");
    heading.className = "detail-card-title";
    heading.textContent = t.detailSuggestedPrompts;
    promptCard.appendChild(heading);

    const list = document.createElement("div");
    list.className = "detail-chip-list";
    for (const p of details.suggestedPrompts) {
      const chip = document.createElement("span");
      chip.className = "detail-prompt-chip";
      chip.textContent = p;
      list.appendChild(chip);
    }
    promptCard.appendChild(list);
    panel.appendChild(promptCard);
  }
}

function renderTabHooks(panel, details, t) {
  if (details.settings && details.settings.placement === "hooks") {
    const sCard = createPluginSettingsCard(details, t);
    if (sCard) panel.appendChild(sCard);
  }

  const hooks = Array.isArray(details.hooks) ? details.hooks : [];
  if (!hooks.length) {
    panel.appendChild(createDetailEmptyEl(t.detailNoItems));
    return;
  }
  for (const h of hooks) {
    const card = document.createElement("div");
    card.className = "detail-card detail-item-card hook-clickable-card";
    card.addEventListener("click", () => {
      if (typeof openHookDefinitionModal === "function") {
        openHookDefinitionModal(details, h.group);
      }
    });

    const head = document.createElement("div");
    head.className = "detail-item-head";

    const evBadge = document.createElement("span");
    evBadge.className = "detail-tag is-primary";
    evBadge.textContent = h.event;
    head.appendChild(evBadge);

    if (h.group && h.group !== "default") {
      const gTag = document.createElement("span");
      gTag.className = "detail-tag";
      gTag.textContent = h.group;
      head.appendChild(gTag);
    }
    if (h.matcher) {
      const mTag = document.createElement("span");
      mTag.className = "detail-tag is-subtle";
      mTag.textContent = `${t.detailHookMatcher}: ${h.matcher}`;
      head.appendChild(mTag);
    }
    if (h.timeout !== null && h.timeout !== undefined) {
      const tTag = document.createElement("span");
      tTag.className = "detail-tag is-subtle";
      tTag.textContent = `${t.detailHookTimeout}: ${h.timeout}s`;
      head.appendChild(tTag);
    }

    const defBtn = document.createElement("button");
    defBtn.type = "button";
    defBtn.className = "secondary small hook-def-btn";
    defBtn.textContent = t.hookViewDefinition;
    defBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (typeof openHookDefinitionModal === "function") {
        openHookDefinitionModal(details, h.group);
      }
    });
    head.appendChild(defBtn);
    card.appendChild(head);

    if (h.command) {
      const pre = document.createElement("pre");
      pre.className = "detail-code-block compact";
      const code = document.createElement("code");
      code.textContent = h.command;
      pre.appendChild(code);
      card.appendChild(pre);
    }
    panel.appendChild(card);
  }
}

function renderTabMcp(panel, details, t) {
  const topBar = document.createElement("div");
  topBar.className = "mcp-tab-topbar";

  const addBtn = document.createElement("button");
  addBtn.type = "button";
  addBtn.className = "primary small";
  addBtn.textContent = t.mcpAddBtn;
  addBtn.addEventListener("click", () => {
    if (typeof openPluginMcpEditorModal === "function") {
      openPluginMcpEditorModal({
        mode: "add",
        dir: details.dir,
        onSaved: () => fetchPluginDetails(details.dir)
      });
    }
  });
  topBar.appendChild(addBtn);
  panel.appendChild(topBar);

  const servers = Array.isArray(details.mcpServers) ? details.mcpServers : [];
  if (!servers.length) {
    panel.appendChild(createDetailEmptyEl(t.mcpEmptyPlugin));
    return;
  }
  for (const srv of servers) {
    if (typeof createPluginMcpCard === "function") {
      panel.appendChild(createPluginMcpCard(srv, {
        dir: details.dir,
        onChanged: () => fetchPluginDetails(details.dir)
      }));
    }
  }
}

function renderTabSkills(panel, details, t) {
  const skills = Array.isArray(details.skills) ? details.skills : [];
  if (!skills.length) {
    panel.appendChild(createDetailEmptyEl(t.detailNoItems));
    return;
  }
  for (const sk of skills) {
    const card = document.createElement("div");
    card.className = "detail-card detail-item-card";

    const head = document.createElement("div");
    head.className = "detail-item-head";

    const title = document.createElement("span");
    title.className = "detail-card-title";
    title.textContent = sk.name;
    head.appendChild(title);

    const pathTag = document.createElement("span");
    pathTag.className = "detail-tag is-subtle";
    pathTag.textContent = sk.relPath;
    head.appendChild(pathTag);
    card.appendChild(head);

    if (sk.description) {
      const desc = document.createElement("div");
      desc.className = "detail-item-desc";
      desc.textContent = sk.description;
      card.appendChild(desc);
    }

    if (Array.isArray(sk.companionDirs) && sk.companionDirs.length > 0) {
      const chips = document.createElement("div");
      chips.className = "detail-chip-list";
      for (const d of sk.companionDirs) {
        const tag = document.createElement("span");
        tag.className = "detail-tag is-subtle";
        tag.textContent = `${d}/`;
        chips.appendChild(tag);
      }
      card.appendChild(chips);
    }

    const exp = createExpandableDocPreview(sk.content, details.dir, details, t);
    if (exp) card.appendChild(exp);
    panel.appendChild(card);
  }
}

function renderTabRules(panel, details, t) {
  const rules = Array.isArray(details.rules) ? details.rules : [];
  if (!rules.length) {
    panel.appendChild(createDetailEmptyEl(t.detailNoItems));
    return;
  }
  for (const rule of rules) {
    const card = document.createElement("div");
    card.className = "detail-card detail-item-card";

    const head = document.createElement("div");
    head.className = "detail-item-head";

    const title = document.createElement("span");
    title.className = "detail-card-title";
    title.textContent = rule.filename || rule.name;
    head.appendChild(title);

    if (rule.trigger) {
      const trig = document.createElement("span");
      trig.className = "detail-tag is-primary";
      trig.textContent = `${t.detailRuleTrigger}: ${rule.trigger}`;
      head.appendChild(trig);
    }
    if (rule.globs) {
      const gl = document.createElement("span");
      gl.className = "detail-tag is-subtle";
      gl.textContent = `${t.detailRuleGlobs}: ${rule.globs}`;
      head.appendChild(gl);
    }
    card.appendChild(head);

    if (rule.description) {
      const desc = document.createElement("div");
      desc.className = "detail-item-desc";
      desc.textContent = rule.description;
      card.appendChild(desc);
    }

    const exp = createExpandableDocPreview(rule.content, details.dir, details, t);
    if (exp) card.appendChild(exp);
    panel.appendChild(card);
  }
}

function renderTabSidecars(panel, details, t) {
  const sidecars = Array.isArray(details.sidecars) ? details.sidecars : [];
  if (!sidecars.length) {
    panel.appendChild(createDetailEmptyEl(t.detailNoItems));
    return;
  }
  for (const sc of sidecars) {
    const card = document.createElement("div");
    card.className = "detail-card detail-item-card";

    const head = document.createElement("div");
    head.className = "detail-item-head";

    const title = document.createElement("span");
    title.className = "detail-card-title";
    title.textContent = sc.displayName || sc.id;
    head.appendChild(title);

    const modeTag = document.createElement("span");
    modeTag.className = "detail-tag " + (sc.hasWebUi ? "is-primary" : "is-subtle");
    modeTag.textContent = sc.hasWebUi ? t.detailSidecarWebUi : t.detailSidecarHeadless;
    head.appendChild(modeTag);

    if (sc.restartPolicy) {
      const rp = document.createElement("span");
      rp.className = "detail-tag is-subtle";
      rp.textContent = `${t.detailSidecarRestart}: ${sc.restartPolicy}`;
      head.appendChild(rp);
    }
    card.appendChild(head);

    if (sc.description) {
      const desc = document.createElement("div");
      desc.className = "detail-item-desc";
      desc.textContent = sc.description;
      card.appendChild(desc);
    }

    if (sc.command) {
      const fullCmd = [sc.command, ...(sc.args || [])].join(" ");
      card.appendChild(createKvRow(t.detailSidecarCommand, fullCmd, true));
    }

    if (Array.isArray(sc.views) && sc.views.length > 0) {
      const sub = document.createElement("div");
      sub.className = "detail-subsection";
      const lbl = document.createElement("div");
      lbl.className = "detail-sub-label";
      lbl.textContent = t.detailSidecarViews;
      sub.appendChild(lbl);
      for (const v of sc.views) {
        const line = [v.title, v.path, v.entrypoint ? `(${v.entrypoint})` : ""].filter(Boolean).join(" · ");
        sub.appendChild(createKvRow(v.path || "/", line || v.entrypoint, false));
      }
      card.appendChild(sub);
    }

    panel.appendChild(card);
  }
}

function renderTabAgents(panel, details, t) {
  const agents = Array.isArray(details.agents) ? details.agents : [];
  if (!agents.length) {
    panel.appendChild(createDetailEmptyEl(t.detailNoItems));
    return;
  }
  for (const ag of agents) {
    const card = document.createElement("div");
    card.className = "detail-card detail-item-card";

    const head = document.createElement("div");
    head.className = "detail-item-head";

    const title = document.createElement("span");
    title.className = "detail-card-title";
    title.textContent = ag.name;
    head.appendChild(title);

    if (ag.model) {
      const m = document.createElement("span");
      m.className = "detail-tag is-primary";
      m.textContent = `${t.detailAgentModel}: ${ag.model}`;
      head.appendChild(m);
    }
    if (ag.workspace) {
      const w = document.createElement("span");
      w.className = "detail-tag is-subtle";
      w.textContent = ag.workspace;
      head.appendChild(w);
    }
    card.appendChild(head);

    if (ag.description) {
      const desc = document.createElement("div");
      desc.className = "detail-item-desc";
      desc.textContent = ag.description;
      card.appendChild(desc);
    }

    if (Array.isArray(ag.tools) && ag.tools.length > 0) {
      const sub = document.createElement("div");
      sub.className = "detail-chip-list";
      for (const toolName of ag.tools) {
        const tag = document.createElement("span");
        tag.className = "detail-tag is-subtle";
        tag.textContent = toolName;
        sub.appendChild(tag);
      }
      card.appendChild(sub);
    }

    const exp = createExpandableDocPreview(ag.content, details.dir, details, t);
    if (exp) card.appendChild(exp);
    panel.appendChild(card);
  }
}

function renderTabCommands(panel, details, t) {
  const cmds = Array.isArray(details.commands) ? details.commands : [];
  if (!cmds.length) {
    panel.appendChild(createDetailEmptyEl(t.detailNoItems));
    return;
  }
  for (const cmd of cmds) {
    const card = document.createElement("div");
    card.className = "detail-card detail-item-card";

    const head = document.createElement("div");
    head.className = "detail-item-head";

    const title = document.createElement("span");
    title.className = "detail-card-title";
    title.textContent = `/${cmd.name}`;
    head.appendChild(title);

    const k = document.createElement("span");
    k.className = "detail-tag is-subtle";
    k.textContent = cmd.kind;
    head.appendChild(k);
    card.appendChild(head);

    if (cmd.description) {
      const desc = document.createElement("div");
      desc.className = "detail-item-desc";
      desc.textContent = cmd.description;
      card.appendChild(desc);
    }

    const exp = createExpandableDocPreview(cmd.content, details.dir, details, t);
    if (exp) card.appendChild(exp);
    panel.appendChild(card);
  }
}

function createDetailEmptyEl(text) {
  const box = document.createElement("div");
  box.className = "detail-card detail-empty";
  box.textContent = text;
  return box;
}

function renderPluginDetail() {
  const container = document.getElementById("pluginDetailView");
  if (!container || !activeDetailDir) return;

  const t = inspectorT();
  const summary = getPluginSummaryByDir(activeDetailDir) || {};
  const details = activeDetailData && activeDetailData.dir === activeDetailDir ? activeDetailData : null;
  const merged = { ...summary, ...(details || {}), dir: activeDetailDir };
  const titleText = getPluginDisplayTitle(merged);
  const descText = getPluginDisplayDesc(merged);
  const isEnabled = getEffectivePluginEnabled(activeDetailDir, summary);
  const isProtected = Boolean(summary.protected);
  const dirPath = String((details && details.dirPath) || summary.dirPath || "");

  container.innerHTML = "";

  // 1. Breadcrumb bar (Plugins / <dir>) + quick actions
  const topBar = document.createElement("div");
  topBar.className = "detail-topbar";

  const breadcrumb = document.createElement("div");
  breadcrumb.className = "detail-breadcrumb";

  const backBtn = document.createElement("button");
  backBtn.type = "button";
  backBtn.className = "detail-back-btn";
  backBtn.title = t.detailBackBtn;
  backBtn.appendChild(createInspectorSvg(SVG_PATHS.back, "detail-btn-icon"));
  const rootLbl = document.createElement("span");
  rootLbl.textContent = t.detailBreadcrumbRoot;
  backBtn.appendChild(rootLbl);
  backBtn.addEventListener("click", () => closePluginDetail());
  breadcrumb.appendChild(backBtn);

  const sep = document.createElement("span");
  sep.className = "detail-breadcrumb-sep";
  sep.textContent = "/";
  breadcrumb.appendChild(sep);

  const curDir = document.createElement("span");
  curDir.className = "detail-breadcrumb-current";
  curDir.textContent = activeDetailDir;
  breadcrumb.appendChild(curDir);
  topBar.appendChild(breadcrumb);

  const quickActions = document.createElement("div");
  quickActions.className = "detail-quick-actions";

  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = "secondary small detail-action-btn";
  copyBtn.title = t.detailCopyPath;
  copyBtn.appendChild(createInspectorSvg(SVG_PATHS.copy, "detail-btn-icon"));
  const copyLbl = document.createElement("span");
  copyLbl.textContent = t.detailCopyPath;
  copyBtn.appendChild(copyLbl);
  copyBtn.addEventListener("click", () => copyPluginPath(dirPath, activeDetailDir));
  quickActions.appendChild(copyBtn);

  const openBtn = document.createElement("button");
  openBtn.type = "button";
  openBtn.className = "secondary small detail-action-btn";
  openBtn.title = t.detailOpenFolder;
  openBtn.appendChild(createInspectorSvg(SVG_PATHS.folder, "detail-btn-icon"));
  const openLbl = document.createElement("span");
  openLbl.textContent = t.detailOpenFolder;
  openBtn.appendChild(openLbl);
  openBtn.addEventListener("click", () => openPluginFolder(activeDetailDir));
  quickActions.appendChild(openBtn);

  topBar.appendChild(quickActions);
  container.appendChild(topBar);

  // 2. Hero card (icon + title + version + synced toggle + description + metadata)
  const hero = document.createElement("div");
  hero.className = "detail-hero";

  const heroRow = document.createElement("div");
  heroRow.className = "detail-hero-row";

  const iconEl = typeof createPluginIconEl === "function"
    ? createPluginIconEl(merged, titleText)
    : document.createElement("div");
  iconEl.classList.add("detail-hero-icon");
  heroRow.appendChild(iconEl);

  const heroMain = document.createElement("div");
  heroMain.className = "detail-hero-main";

  const titleLine = document.createElement("div");
  titleLine.className = "detail-title-line";

  const h2 = document.createElement("h2");
  h2.className = "detail-title";
  h2.textContent = titleText;
  titleLine.appendChild(h2);

  if (merged.version) {
    const ver = document.createElement("span");
    ver.className = "detail-tag is-subtle";
    ver.textContent = merged.version.startsWith("v") ? merged.version : `v${merged.version}`;
    titleLine.appendChild(ver);
  }
  if (isProtected) {
    const core = document.createElement("span");
    core.className = "badge";
    core.textContent = t.coreBadge;
    titleLine.appendChild(core);
  }
  heroMain.appendChild(titleLine);

  const statusRow = document.createElement("div");
  statusRow.className = "detail-status-line";
  statusRow.textContent = isProtected
    ? t.detailStatusProtected
    : (isEnabled ? t.detailStatusEnabled : t.detailStatusDisabled);
  statusRow.id = "detailStatusLabel";
  heroMain.appendChild(statusRow);
  heroRow.appendChild(heroMain);

  const switchLabel = document.createElement("label");
  switchLabel.className = "switch detail-switch";
  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.id = "detailToggleCheckbox";
  checkbox.checked = isEnabled;
  checkbox.disabled = isProtected;
  checkbox.addEventListener("change", () => {
    if (typeof applyPluginToggleChange === "function") {
      applyPluginToggleChange(activeDetailDir, checkbox.checked, checkbox, null);
    }
  });
  const slider = document.createElement("span");
  slider.className = "slider";
  switchLabel.appendChild(checkbox);
  switchLabel.appendChild(slider);
  heroRow.appendChild(switchLabel);
  hero.appendChild(heroRow);

  if (descText) {
    const descEl = document.createElement("p");
    descEl.className = "detail-desc";
    descEl.textContent = descText;
    hero.appendChild(descEl);
  }

  const metaChips = document.createElement("div");
  metaChips.className = "detail-meta-row";
  if (details && details.author) {
    const chip = document.createElement("span");
    chip.className = "detail-meta-chip";
    chip.textContent = `${t.detailMetaAuthor}: ${details.author}`;
    metaChips.appendChild(chip);
  }
  if (details && details.license) {
    const chip = document.createElement("span");
    chip.className = "detail-meta-chip";
    chip.textContent = `${t.detailMetaLicense}: ${details.license}`;
    metaChips.appendChild(chip);
  }
  if (details && details.repository) {
    const repoLink = document.createElement("a");
    repoLink.className = "detail-meta-chip is-link";
    repoLink.href = details.repository;
    repoLink.target = "_blank";
    repoLink.rel = "noopener noreferrer";
    repoLink.textContent = t.detailMetaRepo;
    repoLink.appendChild(createInspectorSvg(SVG_PATHS.external, "detail-inline-icon"));
    metaChips.appendChild(repoLink);
  }
  if (dirPath) {
    const pathChip = document.createElement("button");
    pathChip.type = "button";
    pathChip.className = "detail-meta-chip is-path";
    pathChip.title = `${t.detailCopyPath}: ${dirPath}`;
    pathChip.textContent = dirPath;
    pathChip.addEventListener("click", () => copyPluginPath(dirPath, activeDetailDir));
    metaChips.appendChild(pathChip);
  }
  if (metaChips.childNodes.length > 0) {
    hero.appendChild(metaChips);
  }
  container.appendChild(hero);

  // 3. Loading / error states
  if (detailLoading && !details) {
    const loadingCard = document.createElement("div");
    loadingCard.className = "detail-card detail-empty";
    loadingCard.textContent = t.detailLoading;
    container.appendChild(loadingCard);
    return;
  }

  if (detailError && !details) {
    const errCard = document.createElement("div");
    errCard.className = "detail-card detail-empty";
    const msg = document.createElement("span");
    msg.textContent = t.detailLoadFailed + detailError;
    errCard.appendChild(msg);
    const retryBtn = document.createElement("button");
    retryBtn.type = "button";
    retryBtn.className = "secondary small";
    retryBtn.textContent = t.detailRetry;
    retryBtn.addEventListener("click", () => fetchPluginDetails(activeDetailDir));
    errCard.appendChild(retryBtn);
    container.appendChild(errCard);
    return;
  }

  if (!details) return;

  // 4. Pill tabs (Overview + non-empty capability tabs)
  const tabs = buildCapabilityTabs(details, t);
  if (!tabs.some((tab) => tab.id === activeDetailTab)) {
    activeDetailTab = "overview";
  }

  const tabBar = document.createElement("div");
  tabBar.className = "detail-tabs";
  tabBar.setAttribute("role", "tablist");
  for (const tab of tabs) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "detail-tab-pill" + (tab.id === activeDetailTab ? " active" : "");
    btn.setAttribute("role", "tab");
    btn.setAttribute("aria-selected", tab.id === activeDetailTab ? "true" : "false");

    const lbl = document.createElement("span");
    lbl.textContent = tab.label;
    btn.appendChild(lbl);

    if (tab.count !== null) {
      const cnt = document.createElement("span");
      cnt.className = "detail-tab-count";
      cnt.textContent = String(tab.count);
      btn.appendChild(cnt);
    }

    btn.addEventListener("click", () => {
      activeDetailTab = tab.id;
      renderPluginDetail();
    });
    tabBar.appendChild(btn);
  }
  container.appendChild(tabBar);

  // 5. Active tab panel
  const panel = document.createElement("div");
  panel.className = "detail-panel";
  if (activeDetailTab === "overview") renderTabOverview(panel, details, t);
  else if (activeDetailTab === "hooks") renderTabHooks(panel, details, t);
  else if (activeDetailTab === "mcp") renderTabMcp(panel, details, t);
  else if (activeDetailTab === "skills") renderTabSkills(panel, details, t);
  else if (activeDetailTab === "rules") renderTabRules(panel, details, t);
  else if (activeDetailTab === "sidecars") renderTabSidecars(panel, details, t);
  else if (activeDetailTab === "agents") renderTabAgents(panel, details, t);
  else if (activeDetailTab === "commands") renderTabCommands(panel, details, t);
  container.appendChild(panel);
}

async function fetchPluginDetails(pluginDir) {
  const reqSeq = ++detailRequestSeq;
  detailLoading = true;
  detailError = "";
  renderPluginDetail();

  try {
    const res = await fetch(`/api/plugin-details?dir=${encodeURIComponent(pluginDir)}`, { cache: "no-store" });
    const data = await res.json().catch(() => ({}));
    if (reqSeq !== detailRequestSeq || activeDetailDir !== pluginDir) return;
    if (!res.ok || !data.success || !data.details) {
      detailError = data.error || `HTTP ${res.status}`;
      detailLoading = false;
      renderPluginDetail();
      return;
    }
    activeDetailData = data.details;
    activeReadmeId = "";
    detailLoading = false;
    detailError = "";
    renderPluginDetail();
  } catch (err) {
    if (reqSeq !== detailRequestSeq || activeDetailDir !== pluginDir) return;
    detailError = err?.message || "Unknown error";
    detailLoading = false;
    renderPluginDetail();
  }
}

function openPluginDetail(pluginDir) {
  if (!pluginDir) return;
  bindGlobalInspectorListeners();
  hidePluginContextMenu();
  if (typeof closeCustomDropdown === "function") closeCustomDropdown();

  const mainEl = document.getElementById("mainView");
  const prefsEl = document.getElementById("preferencesView");
  const detailEl = document.getElementById("pluginDetailView");
  if (!detailEl) return;

  activeDetailDir = pluginDir;
  activeDetailData = null;
  activeDetailTab = "overview";
  activeReadmeId = "";
  detailLoading = true;
  detailError = "";

  if (mainEl) mainEl.style.display = "none";
  if (prefsEl) prefsEl.style.display = "none";
  detailEl.style.display = "";

  const tabMain = document.getElementById("tabMainBtn");
  const tabPrefs = document.getElementById("tabPrefsBtn");
  if (tabMain) tabMain.classList.add("active");
  if (tabPrefs) tabPrefs.classList.remove("active");

  renderPluginDetail();
  window.scrollTo({ top: 0, behavior: "auto" });
  fetchPluginDetails(pluginDir);
}

function closePluginDetail(opts = {}) {
  const silent = Boolean(opts && opts.silent);
  if (!activeDetailDir) return;
  detailRequestSeq++;
  activeDetailDir = "";
  activeDetailData = null;
  detailLoading = false;
  detailError = "";

  const detailEl = document.getElementById("pluginDetailView");
  const mainEl = document.getElementById("mainView");
  if (detailEl) {
    detailEl.style.display = "none";
    detailEl.innerHTML = "";
  }
  if (!silent && mainEl) {
    mainEl.style.display = "";
  }
}

function refreshPluginDetailViewState() {
  if (!activeDetailDir) return;
  const summary = getPluginSummaryByDir(activeDetailDir);
  if (!summary) {
    closePluginDetail();
    return;
  }
  const cb = document.getElementById("detailToggleCheckbox");
  const statusEl = document.getElementById("detailStatusLabel");
  const t = inspectorT();
  const isEnabled = getEffectivePluginEnabled(activeDetailDir, summary);
  if (cb) {
    cb.checked = isEnabled;
    cb.disabled = Boolean(summary.protected);
  }
  if (statusEl) {
    statusEl.textContent = summary.protected
      ? t.detailStatusProtected
      : (isEnabled ? t.detailStatusEnabled : t.detailStatusDisabled);
  }
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bindGlobalInspectorListeners);
  } else {
    bindGlobalInspectorListeners();
  }
}
