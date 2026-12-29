// Shared modal dialog + Hook definition viewer + Plugin-bundled MCP card & editor UI (zero dependencies)

let mcpModalOpen = false;
let mcpDeleteTimers = new Map();

function mcpT() {
  return (typeof I18N !== "undefined" && I18N[currentLang]) ? I18N[currentLang] : I18N.zh;
}

function getHookEventDesc(eventName, t) {
  const map = {
    PreInvocation: t.hookDescPreInvocation,
    PostInvocation: t.hookDescPostInvocation,
    PreToolUse: t.hookDescPreToolUse,
    PostToolUse: t.hookDescPostToolUse,
    SessionStart: t.hookDescSessionStart,
    SessionEnd: t.hookDescSessionEnd,
    Stop: t.hookDescStop,
    SubagentStop: t.hookDescSubagentStop,
    Notification: t.hookDescNotification
  };
  return map[eventName] || "";
}

function openPluginModal(title, subtitle, bodyEl) {
  const overlay = document.getElementById("pluginModalOverlay");
  if (!overlay) return;
  overlay.innerHTML = "";

  const dialog = document.createElement("div");
  dialog.className = "plugin-modal";
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");

  const header = document.createElement("div");
  header.className = "plugin-modal-header";

  const titleWrap = document.createElement("div");
  titleWrap.className = "plugin-modal-title-wrap";
  const h3 = document.createElement("h3");
  h3.className = "plugin-modal-title";
  h3.textContent = title;
  titleWrap.appendChild(h3);
  if (subtitle) {
    const sub = document.createElement("div");
    sub.className = "plugin-modal-subtitle";
    sub.textContent = subtitle;
    titleWrap.appendChild(sub);
  }
  header.appendChild(titleWrap);

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "plugin-modal-close";
  closeBtn.setAttribute("aria-label", "Close");
  closeBtn.textContent = "×";
  closeBtn.addEventListener("click", closePluginModal);
  header.appendChild(closeBtn);

  dialog.appendChild(header);

  const body = document.createElement("div");
  body.className = "plugin-modal-body";
  if (bodyEl) body.appendChild(bodyEl);
  dialog.appendChild(body);

  overlay.appendChild(dialog);
  overlay.hidden = false;
  mcpModalOpen = true;

  overlay.onclick = (ev) => {
    if (ev.target === overlay) closePluginModal();
  };
}

function closePluginModal() {
  const overlay = document.getElementById("pluginModalOverlay");
  if (!overlay) return;
  overlay.hidden = true;
  overlay.innerHTML = "";
  mcpModalOpen = false;
}

function isPluginModalOpen() {
  return mcpModalOpen;
}

function copyModalText(text, successMsg) {
  const val = String(text || "");
  if (!val) return;
  const done = () => {
    if (typeof showToast === "function") showToast(successMsg);
  };
  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function" && window.isSecureContext) {
    navigator.clipboard.writeText(val).then(done).catch(() => {
      if (typeof fallbackCopyText === "function" && fallbackCopyText(val)) done();
    });
    return;
  }
  if (typeof fallbackCopyText === "function" && fallbackCopyText(val)) done();
}

function openHookDefinitionModal(details, groupName = "") {
  const t = mcpT();
  const allHooks = Array.isArray(details?.hooks) ? details.hooks : [];
  const groupHooks = groupName
    ? allHooks.filter((h) => h.group === groupName)
    : allHooks;
  const items = groupHooks.length > 0 ? groupHooks : allHooks;

  const uniqueEvents = Array.from(new Set(items.map((h) => h.event).filter(Boolean)));
  const uniqueCommands = Array.from(new Set(items.map((h) => h.command).filter(Boolean)));
  const uniqueTimeouts = Array.from(new Set(items.map((h) => h.timeout).filter((x) => x !== null && x !== undefined)));

  const title = groupName && groupName !== "default" ? groupName : (details?.dir || "Hooks");
  const subtitle = uniqueCommands.join(", ");

  const body = document.createElement("div");
  body.className = "hook-modal-content";

  // Events row
  const evRow = document.createElement("div");
  evRow.className = "hook-modal-meta-row";
  const evLabel = document.createElement("span");
  evLabel.className = "hook-modal-meta-label";
  evLabel.textContent = `${t.hookModalEvents}:`;
  evRow.appendChild(evLabel);

  const evPill = document.createElement("span");
  evPill.className = "detail-tag is-primary";
  evPill.textContent = uniqueEvents.join(", ") || "-";
  evRow.appendChild(evPill);

  const descParts = uniqueEvents.map((ev) => getHookEventDesc(ev, t)).filter(Boolean);
  if (descParts.length > 0) {
    const descSpan = document.createElement("span");
    descSpan.className = "hook-modal-meta-desc";
    descSpan.textContent = descParts.join("; ");
    evRow.appendChild(descSpan);
  }
  body.appendChild(evRow);

  // Command summary
  if (uniqueCommands.length > 0) {
    const cmdSec = document.createElement("div");
    cmdSec.className = "hook-modal-section";
    const cmdLbl = document.createElement("div");
    cmdLbl.className = "hook-modal-meta-label";
    cmdLbl.textContent = `${t.hookModalCommand}:`;
    cmdSec.appendChild(cmdLbl);

    const cmdPre = document.createElement("pre");
    cmdPre.className = "detail-code-block compact";
    const cmdCode = document.createElement("code");
    cmdCode.textContent = uniqueCommands.join("\n");
    cmdPre.appendChild(cmdCode);
    cmdSec.appendChild(cmdPre);
    body.appendChild(cmdSec);
  }

  // Timeout
  if (uniqueTimeouts.length > 0) {
    const tRow = document.createElement("div");
    tRow.className = "hook-modal-meta-row";
    const tLbl = document.createElement("span");
    tLbl.className = "hook-modal-meta-label";
    tLbl.textContent = `${t.hookModalTimeout}:`;
    tRow.appendChild(tLbl);
    const tVal = document.createElement("code");
    tVal.className = "detail-code-inline";
    tVal.textContent = uniqueTimeouts.map((sec) => `${sec}s`).join(", ");
    tRow.appendChild(tVal);
    body.appendChild(tRow);
  }

  // Raw hooks.json definition
  const defSec = document.createElement("div");
  defSec.className = "hook-modal-section";
  const defHead = document.createElement("div");
  defHead.className = "hook-modal-def-head";
  const defLbl = document.createElement("span");
  defLbl.className = "hook-modal-meta-label";
  defLbl.textContent = `${t.hookModalDefinition}${details?.hooksFilePath ? ` (${details.hooksFilePath})` : ""}:`;
  defHead.appendChild(defLbl);

  const rawJson = String(details?.hooksRawJson || JSON.stringify(items, null, 2));
  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = "secondary small";
  copyBtn.textContent = t.hookCopyJson;
  copyBtn.addEventListener("click", () => copyModalText(rawJson, t.hookCopiedJson));
  defHead.appendChild(copyBtn);
  defSec.appendChild(defHead);

  const pre = document.createElement("pre");
  pre.className = "detail-code-block hook-json-block";
  const code = document.createElement("code");
  code.textContent = rawJson;
  pre.appendChild(code);
  defSec.appendChild(pre);
  body.appendChild(defSec);

  openPluginModal(title, subtitle, body);
}

function getMcpStatusLabel(status, t) {
  switch (status) {
    case "ready": return t.mcpStatusReady;
    case "pending": return t.mcpStatusPending;
    case "error": return t.mcpStatusError;
    case "disabled": return t.mcpStatusDisabled;
    default: return t.mcpStatusOffline;
  }
}

function createPluginMcpCard(srv, opts = {}) {
  const t = mcpT();
  const dir = opts.dir || srv.dir || "";
  const onChanged = typeof opts.onChanged === "function" ? opts.onChanged : () => {};

  const card = document.createElement("div");
  card.className = "detail-card detail-item-card mcp-server-card" + (srv.disabled ? " is-disabled" : "");

  // Header row: status dot + id + transport + actions + server switch
  const head = document.createElement("div");
  head.className = "mcp-card-head";

  const headLeft = document.createElement("div");
  headLeft.className = "mcp-card-head-left";

  const dot = document.createElement("span");
  dot.className = `mcp-status-dot is-${srv.status || "offline"}`;
  dot.title = getMcpStatusLabel(srv.status, t);
  headLeft.appendChild(dot);

  const title = document.createElement("span");
  title.className = "detail-card-title";
  title.textContent = srv.id;
  headLeft.appendChild(title);

  const transportTag = document.createElement("span");
  transportTag.className = "detail-tag is-primary";
  transportTag.textContent = srv.transport === "http" ? t.detailMcpTransportHttp : t.detailMcpTransportStdio;
  headLeft.appendChild(transportTag);
  head.appendChild(headLeft);

  const headRight = document.createElement("div");
  headRight.className = "mcp-card-actions";

  const switchLabel = document.createElement("label");
  switchLabel.className = "switch mcp-switch";
  switchLabel.title = srv.disabled ? t.detailStatusDisabled : t.detailStatusEnabled;
  const cb = document.createElement("input");
  cb.type = "checkbox";
  cb.checked = !srv.disabled;
  cb.addEventListener("change", async () => {
    const nextEnabled = cb.checked;
    try {
      const res = await fetch("/api/mcp-toggle-server", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dir, serverId: srv.id, enabled: nextEnabled })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) throw new Error(data.error || `HTTP ${res.status}`);
      if (typeof showToast === "function") showToast(t.mcpToastServerToggled);
      onChanged();
    } catch (err) {
      cb.checked = !nextEnabled;
      if (typeof showToast === "function") showToast(err?.message || "Failed");
    }
  });
  const slider = document.createElement("span");
  slider.className = "slider";
  switchLabel.appendChild(cb);
  switchLabel.appendChild(slider);
  headRight.appendChild(switchLabel);
  head.appendChild(headRight);
  card.appendChild(head);

  // Action button strip (Refresh / Edit / Delete)
  const actionRow = document.createElement("div");
  actionRow.className = "mcp-btn-strip";

  const refreshBtn = document.createElement("button");
  refreshBtn.type = "button";
  refreshBtn.className = "secondary small mcp-mini-btn";
  refreshBtn.textContent = t.mcpRefreshBtn;
  refreshBtn.addEventListener("click", async () => {
    refreshBtn.disabled = true;
    try {
      const res = await fetch("/api/mcp-refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dir, serverId: srv.id })
      });
      const data = await res.json().catch(() => ({}));
      if (typeof showToast === "function") {
        showToast(data.success ? t.mcpToastRefreshed : (data.error || "Refresh failed"));
      }
      onChanged();
    } catch (err) {
      if (typeof showToast === "function") showToast(err?.message || "Refresh failed");
    } finally {
      refreshBtn.disabled = false;
    }
  });
  actionRow.appendChild(refreshBtn);

  const editBtn = document.createElement("button");
  editBtn.type = "button";
  editBtn.className = "secondary small mcp-mini-btn";
  editBtn.textContent = t.mcpEditBtn;
  editBtn.addEventListener("click", () => {
    openPluginMcpEditorModal({ mode: "edit", dir, server: srv, onSaved: onChanged });
  });
  actionRow.appendChild(editBtn);

  const delBtn = document.createElement("button");
  delBtn.type = "button";
  delBtn.className = "danger small mcp-mini-btn";
  delBtn.textContent = t.mcpDeleteBtn;
  const delKey = `${dir}:${srv.id}`;
  delBtn.addEventListener("click", async () => {
    if (!delBtn.classList.contains("confirming")) {
      delBtn.classList.add("confirming");
      delBtn.textContent = t.mcpDeleteConfirm;
      clearTimeout(mcpDeleteTimers.get(delKey));
      mcpDeleteTimers.set(delKey, setTimeout(() => {
        delBtn.classList.remove("confirming");
        delBtn.textContent = t.mcpDeleteBtn;
      }, 4000));
      return;
    }
    clearTimeout(mcpDeleteTimers.get(delKey));
    try {
      const res = await fetch("/api/mcp-delete-server", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dir, serverId: srv.id })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) throw new Error(data.error || `HTTP ${res.status}`);
      if (typeof showToast === "function") showToast(t.mcpToastServerDeleted);
      onChanged();
    } catch (err) {
      if (typeof showToast === "function") showToast(err?.message || "Delete failed");
    }
  });
  actionRow.appendChild(delBtn);

  const statusSpan = document.createElement("span");
  statusSpan.className = "mcp-status-text";
  statusSpan.textContent = getMcpStatusLabel(srv.status, t);
  actionRow.appendChild(statusSpan);
  card.appendChild(actionRow);

  if (srv.error) {
    const errBox = document.createElement("div");
    errBox.className = "mcp-error-box";
    errBox.textContent = srv.error;
    card.appendChild(errBox);
  }

  // Clickable live tool pills (matching Antigravity native MCP tool toggle UI)
  const tools = Array.isArray(srv.tools) ? srv.tools : [];
  if (tools.length > 0) {
    const toolSection = document.createElement("div");
    toolSection.className = "mcp-tools-section";

    const sumEl = document.createElement("div");
    sumEl.className = "mcp-tools-summary";
    const enabledCount = tools.filter((x) => x.enabled).length;
    sumEl.textContent = t.mcpToolsEnabledSummary
      .replace("{enabled}", String(enabledCount))
      .replace("{total}", String(tools.length));
    toolSection.appendChild(sumEl);

    const pillGrid = document.createElement("div");
    pillGrid.className = "mcp-tool-grid";

    for (const tool of tools) {
      const pill = document.createElement("button");
      pill.type = "button";
      pill.className = "mcp-tool-pill" + (tool.enabled ? "" : " is-disabled");
      pill.textContent = tool.name;
      const tipAction = tool.enabled ? t.mcpToolClickDisable : t.mcpToolClickEnable;
      pill.title = tool.description ? `${tool.description}\n(${tipAction})` : tipAction;
      pill.addEventListener("click", async () => {
        const nextEnabled = !tool.enabled;
        tool.enabled = nextEnabled;
        pill.classList.toggle("is-disabled", !nextEnabled);
        const nowEnabled = tools.filter((x) => x.enabled).length;
        sumEl.textContent = t.mcpToolsEnabledSummary
          .replace("{enabled}", String(nowEnabled))
          .replace("{total}", String(tools.length));
        pill.disabled = true;
        try {
          const res = await fetch("/api/mcp-toggle-tool", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              dir,
              serverId: srv.id,
              toolName: tool.name,
              enabled: nextEnabled
            })
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || !data.success) throw new Error(data.error || `HTTP ${res.status}`);
          if (typeof showToast === "function") showToast(t.mcpToastToolUpdated);
        } catch (err) {
          tool.enabled = !nextEnabled;
          pill.classList.toggle("is-disabled", nextEnabled);
          const revertEnabled = tools.filter((x) => x.enabled).length;
          sumEl.textContent = t.mcpToolsEnabledSummary
            .replace("{enabled}", String(revertEnabled))
            .replace("{total}", String(tools.length));
          if (typeof showToast === "function") showToast(err?.message || "Toggle failed");
        } finally {
          pill.disabled = false;
        }
      });
      pillGrid.appendChild(pill);
    }
    toolSection.appendChild(pillGrid);
    card.appendChild(toolSection);
  } else {
    const offHint = document.createElement("div");
    offHint.className = "mcp-tools-offline";
    offHint.textContent = t.mcpToolsOffline;
    card.appendChild(offHint);
  }

  // Collapsible connection details
  const connDetails = document.createElement("details");
  connDetails.className = "detail-expand";
  const connSummary = document.createElement("summary");
  connSummary.className = "detail-expand-summary";
  connSummary.textContent = t.mcpConnectionDetails;
  connDetails.appendChild(connSummary);

  const connBody = document.createElement("div");
  connBody.className = "mcp-conn-body";
  if (srv.serverUrl && typeof createKvRow === "function") {
    connBody.appendChild(createKvRow(t.detailMcpUrl, srv.serverUrl, true));
  }
  if (srv.command && typeof createKvRow === "function") {
    const fullCmd = [srv.command, ...(srv.args || [])].join(" ");
    connBody.appendChild(createKvRow(t.detailMcpCommand, fullCmd, true));
  }
  if (Array.isArray(srv.headers) && srv.headers.length > 0 && typeof createKvRow === "function") {
    const lbl = document.createElement("div");
    lbl.className = "detail-sub-label";
    lbl.textContent = t.detailMcpHeaders;
    connBody.appendChild(lbl);
    for (const kv of srv.headers) {
      connBody.appendChild(createKvRow(kv.key, kv.value, true, kv.masked));
    }
  }
  if (Array.isArray(srv.env) && srv.env.length > 0 && typeof createKvRow === "function") {
    const lbl = document.createElement("div");
    lbl.className = "detail-sub-label";
    lbl.textContent = t.detailMcpEnv;
    connBody.appendChild(lbl);
    for (const kv of srv.env) {
      connBody.appendChild(createKvRow(kv.key, kv.value, true, kv.masked));
    }
  }
  connDetails.appendChild(connBody);
  card.appendChild(connDetails);

  return card;
}

function createKvEditorSection(labelText, initialRows, addBtnLabel, keepSecretHint) {
  const wrap = document.createElement("div");
  wrap.className = "mcp-form-group";

  const head = document.createElement("div");
  head.className = "mcp-kv-head";
  const lbl = document.createElement("span");
  lbl.className = "mcp-form-label";
  lbl.textContent = labelText;
  head.appendChild(lbl);

  const addBtn = document.createElement("button");
  addBtn.type = "button";
  addBtn.className = "secondary small mcp-mini-btn";
  addBtn.textContent = addBtnLabel;
  head.appendChild(addBtn);
  wrap.appendChild(head);

  const rowsWrap = document.createElement("div");
  rowsWrap.className = "mcp-kv-rows";
  wrap.appendChild(rowsWrap);

  const addRow = (rowObj = {}) => {
    const row = document.createElement("div");
    row.className = "mcp-kv-edit-row";

    const keyInput = document.createElement("input");
    keyInput.type = "text";
    keyInput.className = "mcp-form-input";
    keyInput.placeholder = "KEY";
    keyInput.value = rowObj.key || "";

    const valInput = document.createElement("input");
    valInput.type = "text";
    valInput.className = "mcp-form-input";
    const isMaskedExisting = Boolean(rowObj.masked);
    if (isMaskedExisting) {
      valInput.value = "";
      valInput.placeholder = `${rowObj.value || "••••••"} (${keepSecretHint})`;
      valInput.dataset.keepSecret = "1";
      valInput.addEventListener("input", () => {
        valInput.dataset.keepSecret = valInput.value.trim() ? "0" : "1";
      });
    } else {
      valInput.placeholder = "VALUE";
      valInput.value = rowObj.value || "";
      valInput.dataset.keepSecret = "0";
    }

    const rmBtn = document.createElement("button");
    rmBtn.type = "button";
    rmBtn.className = "secondary small mcp-kv-rm";
    rmBtn.textContent = "×";
    rmBtn.addEventListener("click", () => row.remove());

    row.appendChild(keyInput);
    row.appendChild(valInput);
    row.appendChild(rmBtn);
    rowsWrap.appendChild(row);
  };

  for (const r of (initialRows || [])) addRow(r);
  addBtn.addEventListener("click", () => addRow({}));

  return {
    el: wrap,
    readRows: () => {
      const out = [];
      for (const row of rowsWrap.querySelectorAll(".mcp-kv-edit-row")) {
        const inputs = row.querySelectorAll("input");
        const k = inputs[0]?.value?.trim() || "";
        if (!k) continue;
        const v = inputs[1]?.value ?? "";
        const keepSecret = inputs[1]?.dataset?.keepSecret === "1";
        out.push({ key: k, value: v, keepSecret });
      }
      return out;
    }
  };
}

function openPluginMcpEditorModal({ mode = "add", dir, server = null, onSaved = () => {} }) {
  const t = mcpT();
  const isEdit = mode === "edit" && Boolean(server);
  let transport = isEdit ? (server.transport === "http" ? "http" : "stdio") : "stdio";

  const form = document.createElement("form");
  form.className = "mcp-editor-form";

  // Server ID
  const idGrp = document.createElement("div");
  idGrp.className = "mcp-form-group";
  const idLbl = document.createElement("label");
  idLbl.className = "mcp-form-label";
  idLbl.textContent = t.mcpFieldId;
  const idInput = document.createElement("input");
  idInput.type = "text";
  idInput.className = "mcp-form-input";
  idInput.placeholder = "e.g. my-server";
  idInput.value = isEdit ? (server.id || "") : "";
  idGrp.appendChild(idLbl);
  idGrp.appendChild(idInput);
  form.appendChild(idGrp);

  // Transport segmented toggle
  const trGrp = document.createElement("div");
  trGrp.className = "mcp-form-group";
  const trLbl = document.createElement("div");
  trLbl.className = "mcp-form-label";
  trLbl.textContent = t.mcpFieldTransport;
  const trSeg = document.createElement("div");
  trSeg.className = "prefs-seg-group";
  const btnStdio = document.createElement("button");
  btnStdio.type = "button";
  btnStdio.className = "prefs-seg-btn";
  btnStdio.textContent = t.detailMcpTransportStdio;
  const btnHttp = document.createElement("button");
  btnHttp.type = "button";
  btnHttp.className = "prefs-seg-btn";
  btnHttp.textContent = t.detailMcpTransportHttp;
  trSeg.appendChild(btnStdio);
  trSeg.appendChild(btnHttp);
  trGrp.appendChild(trLbl);
  trGrp.appendChild(trSeg);
  form.appendChild(trGrp);

  // Stdio fields
  const stdioWrap = document.createElement("div");
  stdioWrap.className = "mcp-form-stack";
  const cmdGrp = document.createElement("div");
  cmdGrp.className = "mcp-form-group";
  const cmdLbl = document.createElement("label");
  cmdLbl.className = "mcp-form-label";
  cmdLbl.textContent = t.mcpFieldCommand;
  const cmdInput = document.createElement("input");
  cmdInput.type = "text";
  cmdInput.className = "mcp-form-input";
  cmdInput.placeholder = "npx";
  cmdInput.value = isEdit ? (server.command || "") : "";
  cmdGrp.appendChild(cmdLbl);
  cmdGrp.appendChild(cmdInput);
  stdioWrap.appendChild(cmdGrp);

  const argsGrp = document.createElement("div");
  argsGrp.className = "mcp-form-group";
  const argsLbl = document.createElement("label");
  argsLbl.className = "mcp-form-label";
  argsLbl.textContent = t.mcpFieldArgs;
  const argsArea = document.createElement("textarea");
  argsArea.className = "mcp-form-input mcp-form-textarea";
  argsArea.rows = 3;
  argsArea.placeholder = "-y\n@modelcontextprotocol/server-example";
  argsArea.value = isEdit && Array.isArray(server.args) ? server.args.join("\n") : "";
  argsGrp.appendChild(argsLbl);
  argsGrp.appendChild(argsArea);
  stdioWrap.appendChild(argsGrp);

  const envEditor = createKvEditorSection(
    t.mcpFieldEnv,
    isEdit ? (server.env || []) : [],
    t.mcpAddRowBtn,
    t.mcpKeepSecretHint
  );
  stdioWrap.appendChild(envEditor.el);
  form.appendChild(stdioWrap);

  // HTTP fields
  const httpWrap = document.createElement("div");
  httpWrap.className = "mcp-form-stack";
  const urlGrp = document.createElement("div");
  urlGrp.className = "mcp-form-group";
  const urlLbl = document.createElement("label");
  urlLbl.className = "mcp-form-label";
  urlLbl.textContent = t.mcpFieldUrl;
  const urlInput = document.createElement("input");
  urlInput.type = "text";
  urlInput.className = "mcp-form-input";
  urlInput.placeholder = "https://example.com/mcp";
  urlInput.value = isEdit ? (server.serverUrl || "") : "";
  urlGrp.appendChild(urlLbl);
  urlGrp.appendChild(urlInput);
  httpWrap.appendChild(urlGrp);

  const headersEditor = createKvEditorSection(
    t.mcpFieldHeaders,
    isEdit ? (server.headers || []) : [],
    t.mcpAddRowBtn,
    t.mcpKeepSecretHint
  );
  httpWrap.appendChild(headersEditor.el);
  form.appendChild(httpWrap);

  const syncTransportUi = () => {
    btnStdio.classList.toggle("active", transport === "stdio");
    btnHttp.classList.toggle("active", transport === "http");
    stdioWrap.style.display = transport === "stdio" ? "" : "none";
    httpWrap.style.display = transport === "http" ? "" : "none";
  };
  btnStdio.addEventListener("click", () => { transport = "stdio"; syncTransportUi(); });
  btnHttp.addEventListener("click", () => { transport = "http"; syncTransportUi(); });
  syncTransportUi();

  const errLine = document.createElement("div");
  errLine.className = "mcp-error-box";
  errLine.hidden = true;
  form.appendChild(errLine);

  const actions = document.createElement("div");
  actions.className = "mcp-modal-actions";
  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "secondary";
  cancelBtn.textContent = t.mcpCancelBtn;
  cancelBtn.addEventListener("click", closePluginModal);

  const saveBtn = document.createElement("button");
  saveBtn.type = "submit";
  saveBtn.className = "primary";
  saveBtn.textContent = t.mcpSaveBtn;
  actions.appendChild(cancelBtn);
  actions.appendChild(saveBtn);
  form.appendChild(actions);

  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    errLine.hidden = true;
    saveBtn.disabled = true;
    try {
      const payload = {
        dir,
        originalId: isEdit ? server.id : "",
        serverId: idInput.value.trim(),
        transport,
        serverUrl: urlInput.value.trim(),
        command: cmdInput.value.trim(),
        args: argsArea.value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean),
        env: envEditor.readRows(),
        headers: headersEditor.readRows(),
        disabled: isEdit ? Boolean(server.disabled) : false
      };
      const res = await fetch("/api/mcp-save-server", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) throw new Error(data.error || `HTTP ${res.status}`);
      closePluginModal();
      if (typeof showToast === "function") showToast(t.mcpToastServerSaved);
      onSaved();
    } catch (err) {
      errLine.textContent = err?.message || "Save failed";
      errLine.hidden = false;
    } finally {
      saveBtn.disabled = false;
    }
  });

  openPluginModal(isEdit ? t.mcpFormTitleEdit : t.mcpFormTitleAdd, dir, form);
}
