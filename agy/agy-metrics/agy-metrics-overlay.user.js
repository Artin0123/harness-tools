// ==UserScript==
// @name         agy-metrics Hub 內嵌遙測監控
// @namespace    https://github.com/Artin0123/harness-tools
// @version      3.3.6
// @description  在 Antigravity Hub 對話框模型選擇器右側內嵌快取命中率指示器，點擊展開模型、帳號與請求前額度，自動對應同主機 4789 後端（支援區網與手機），並為自定義代理補上 /compact 與 /goal 所需的內建 hook，且顯示設定頁的 Developer / Feature Flag Overrides 介面。
// @updateURL    https://raw.githubusercontent.com/Artin0123/harness-tools/master/agy/agy-metrics/agy-metrics-overlay.user.js
// @downloadURL  https://raw.githubusercontent.com/Artin0123/harness-tools/master/agy/agy-metrics/agy-metrics-overlay.user.js
// @match        http://*/*
// @grant        none
// @run-at       document-start
// ==/UserScript==

(() => {
  "use strict";

  const HUB_PORT = "4400";
  if (location.port !== HUB_PORT) return;

  // --- Show Developer / Feature Flag Overrides UI ---
  // 1) devMode = true 讓 canApplyDeveloperOverrides 生效，允許讀取 localStorage 中的 customFlagOverrides
  // 2) enable-developer-mode = true 讓設定頁顯示 Developer 分頁與 Feature Flag Overrides 介面
  //    （例如可在介面中自行開關 markdown-external-image-autoload）
  const CUSTOM_FLAG_OVERRIDES_KEY = "jetski.developer.customFlagOverrides";
  const DEVELOPER_MODE_FLAG = "enable-developer-mode";

  if (!window.__agyDeveloperModePatched) {
    window.__agyDeveloperModePatched = true;
    try {
      const raw = window.localStorage.getItem(CUSTOM_FLAG_OVERRIDES_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      const overrides =
        parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
      if (overrides[DEVELOPER_MODE_FLAG] !== true) {
        overrides[DEVELOPER_MODE_FLAG] = true;
        window.localStorage.setItem(CUSTOM_FLAG_OVERRIDES_KEY, JSON.stringify(overrides));
      }
    } catch {
      // Ignore storage access/parse errors
    }

    const patchAppConfig = (cfg) => {
      if (cfg && typeof cfg === "object") {
        cfg.devMode = true;
      }
      return cfg;
    };

    try {
      let appConfig = patchAppConfig(window.__APP_CONFIG__);
      Object.defineProperty(window, "__APP_CONFIG__", {
        configurable: true,
        enumerable: true,
        get() {
          return appConfig;
        },
        set(val) {
          appConfig = patchAppConfig(val);
        },
      });
    } catch {
      patchAppConfig(window.__APP_CONFIG__);
    }
  }

  // --- Custom Agent Hook Injector (patches WebSocket.prototype so it still works even if injected after /connect-websocket opens) ---
  // message_delivery: 中途插隊訊息投遞（須位於 preInvocationHooks 首位）
  // context_summary: /compact 與自動壓縮（須位於 preInvocationHooks 末位）
  // goal_stop: /goal 目標完成檢查（未輸入 /goal 時無作用，不注入任何額外系統提示詞）
  const CUSTOM_AGENT_PRE_HOOKS = ["message_delivery", "context_summary"];
  const CUSTOM_AGENT_STOP_HOOKS = ["goal_stop"];
  const CONNECT_WS_RE = /\/connect-websocket(?:\?|$)/;
  const TARGET_SEND_PROC_RE = /\/(?:GetAgentScripts|StartCascade|GetSlashCommands)"/;
  const GET_AGENT_SCRIPTS_PROC_RE = /\/GetAgentScripts$/;
  const START_CASCADE_PROC_RE = /\/StartCascade$/;
  const GET_SLASH_COMMANDS_PROC_RE = /\/GetSlashCommands$/;

  const ensureBuiltinHooks = (list, names, keepFirstName, keepLastName) => {
    const out = Array.isArray(list) ? list.slice() : [];
    let changed = !Array.isArray(list);
    for (const name of names) {
      if (!out.some((item) => item && item.name === name)) {
        out.push({ name, builtin: true });
        changed = true;
      }
    }
    if (keepFirstName) {
      const idx = out.findIndex((item) => item && item.name === keepFirstName);
      if (idx > 0) {
        const [item] = out.splice(idx, 1);
        out.unshift(item);
        changed = true;
      }
    }
    if (keepLastName) {
      const idx = out.findIndex((item) => item && item.name === keepLastName);
      if (idx !== -1 && idx !== out.length - 1) {
        const [item] = out.splice(idx, 1);
        out.push(item);
        changed = true;
      }
    }
    return { list: out, changed };
  };

  const patchAgentItem = (agent) => {
    const mixin = agent?.config?.agentConfig?.mixinConfig;
    if (!mixin || typeof mixin !== "object") return false;
    let mutated = false;
    if (CUSTOM_AGENT_PRE_HOOKS.length > 0) {
      const res = ensureBuiltinHooks(
        mixin.preInvocationHooks,
        CUSTOM_AGENT_PRE_HOOKS,
        "message_delivery",
        "context_summary",
      );
      if (res.changed) {
        mixin.preInvocationHooks = res.list;
        mutated = true;
      }
    }
    if (CUSTOM_AGENT_STOP_HOOKS.length > 0) {
      const res = ensureBuiltinHooks(mixin.stopHooks, CUSTOM_AGENT_STOP_HOOKS, null, null);
      if (res.changed) {
        mixin.stopHooks = res.list;
        mutated = true;
      }
    }
    return mutated;
  };

  const patchAgentScriptsResponse = (data) => {
    if (!data || typeof data !== "object") return false;
    let mutated = false;
    if (Array.isArray(data.agentScripts)) {
      for (const agent of data.agentScripts) {
        if (patchAgentItem(agent)) mutated = true;
      }
    }
    if (Array.isArray(data.agentCustomizations)) {
      for (const entry of data.agentCustomizations) {
        if (patchAgentItem(entry?.agent)) mutated = true;
      }
    }
    return mutated;
  };

  if (!window.__agyAgentHooksPatched && typeof window.WebSocket === "function") {
    window.__agyAgentHooksPatched = true;
    const wsProto = window.WebSocket.prototype;
    const origSend = wsProto.send;
    const onmessageDesc = Object.getOwnPropertyDescriptor(wsProto, "onmessage");
    const targetStreamsByWs = new WeakMap();
    const wrappedHandlers = new WeakSet();

    const isConnectWs = (ws) => typeof ws?.url === "string" && CONNECT_WS_RE.test(ws.url);

    const getTargetStreams = (ws) => {
      let ids = targetStreamsByWs.get(ws);
      if (!ids) {
        ids = new Set();
        targetStreamsByWs.set(ws, ids);
        ws.addEventListener("close", () => ids.clear(), { once: true });
      }
      return ids;
    };

    const wrapMessageHandler = (ws, fn) => {
      if (typeof fn !== "function" || wrappedHandlers.has(fn)) return fn;
      const targetStreamIds = getTargetStreams(ws);
      const wrapped = function (ev) {
        try {
          if (targetStreamIds.size > 0 && typeof ev?.data === "string") {
            const frame = JSON.parse(ev.data);
            if (frame?.streamId && targetStreamIds.has(frame.streamId)) {
              if (frame.type === "end" || frame.type === "error") {
                targetStreamIds.delete(frame.streamId);
              } else if (frame.type === "data" && patchAgentScriptsResponse(frame.payload)) {
                const patchedEv = new MessageEvent("message", {
                  data: JSON.stringify(frame),
                  origin: ev.origin,
                  lastEventId: ev.lastEventId,
                  source: ev.source,
                  ports: ev.ports ? Array.from(ev.ports) : [],
                });
                return fn.call(this, patchedEv);
              }
            }
          }
        } catch {
          // fall through to original event
        }
        return fn.call(this, ev);
      };
      wrappedHandlers.add(wrapped);
      return wrapped;
    };

    if (onmessageDesc?.get && onmessageDesc?.set) {
      Object.defineProperty(wsProto, "onmessage", {
        configurable: true,
        enumerable: true,
        get: onmessageDesc.get,
        set(fn) {
          onmessageDesc.set.call(
            this,
            isConnectWs(this) ? wrapMessageHandler(this, fn) : fn,
          );
        },
      });
    }

    wsProto.send = function (data) {
      if (isConnectWs(this)) {
        // Retroactively wrap an onmessage handler attached before this userscript ran
        if (onmessageDesc?.get && onmessageDesc?.set) {
          const current = onmessageDesc.get.call(this);
          if (typeof current === "function" && !wrappedHandlers.has(current)) {
            onmessageDesc.set.call(this, wrapMessageHandler(this, current));
          }
        }
        try {
          if (typeof data === "string" && TARGET_SEND_PROC_RE.test(data)) {
            const frame = JSON.parse(data);
            const proc = frame?.procedure || "";
            if (frame?.type === "start") {
              if (GET_AGENT_SCRIPTS_PROC_RE.test(proc) && frame.streamId) {
                getTargetStreams(this).add(frame.streamId);
              } else if (
                START_CASCADE_PROC_RE.test(proc) &&
                frame.payload?.agentScriptItem?.config?.agentConfig?.mixinConfig
              ) {
                const patched = patchAgentItem(frame.payload.agentScriptItem);
                const hadAgentPath = "agentPath" in frame.payload;
                if (hadAgentPath) {
                  // 移除 agentPath，避免後端依磁碟上的 .md 重新載入而覆蓋補上的 hooks
                  delete frame.payload.agentPath;
                }
                if (patched || hadAgentPath) {
                  return origSend.call(this, JSON.stringify(frame));
                }
              } else if (
                GET_SLASH_COMMANDS_PROC_RE.test(proc) &&
                frame.payload?.selectedAgentScript
              ) {
                if (patchAgentItem(frame.payload.selectedAgentScript)) {
                  return origSend.call(this, JSON.stringify(frame));
                }
              }
            }
          }
        } catch {
          // ignore non-JSON frames
        }
      }
      return origSend.call(this, data);
    };
  }

  const bootUi = () => {
    const METRICS_PORT = 4789;
    const PING_INTERVAL_MS = 1000;
    const SVG_NS = "http://www.w3.org/2000/svg";
    const MODEL_BTN_SEL = '[data-testid="model-selector-trigger"]';
    const CONV_PATH_RE = /\/c\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;
    const TRIGGER_ID = "agy-metrics-inline-trigger";
    const HOST_ID = "agy-metrics-panel-host";
    const SCROLL_STYLE_ID = "agy-metrics-scroll-style";

    if (document.getElementById(HOST_ID)) return;

    const formatHostForUrl = (hostname) => {
      const h = String(hostname || "localhost").trim();
      if (h.includes(":") && !h.startsWith("[")) return `[${h}]`;
      return h;
    };
    const API_BASE = `http://${formatHostForUrl(location.hostname)}:${METRICS_PORT}`;

    const extractConvId = () => {
      const m = location.pathname.match(CONV_PATH_RE);
      return m ? m[1].toLowerCase() : "";
    };

    // Pure DOM helper — zero innerHTML
    const h = (tag, props = null, ...children) => {
      const el = document.createElement(tag);
      if (props) {
        for (const [k, v] of Object.entries(props)) {
          if (v == null || v === false) continue;
          if (k === "className") el.className = v;
          else if (k === "style" && typeof v === "string") el.style.cssText = v;
          else if (k === "value") el.value = String(v);
          else if (k === "disabled") el.disabled = Boolean(v);
          else if (k.startsWith("on") && typeof v === "function")
            el.addEventListener(k.slice(2).toLowerCase(), v);
          else el.setAttribute(k, String(v));
        }
      }
      for (const ch of children.flat()) {
        if (ch == null || ch === false) continue;
        el.appendChild(
          typeof ch === "string" || typeof ch === "number"
            ? document.createTextNode(String(ch))
            : ch,
        );
      }
      return el;
    };

    const svgEl = (tag, attrs = {}) => {
      const el = document.createElementNS(SVG_NS, tag);
      for (const [k, v] of Object.entries(attrs)) {
        el.setAttribute(k, String(v));
      }
      return el;
    };

    const fmtTok = (n) => {
      const v = Number(n ?? 0);
      if (v >= 1e6) return (v / 1e6).toFixed(2) + "M";
      if (v >= 1e3) return (v / 1e3).toFixed(1) + "K";
      return String(Math.round(v));
    };

    const fmtSec = (s) => {
      if (s == null) return "—";
      const v = Math.max(0, Number(s));
      if (v < 60) return `${v.toFixed(2)}s`;
      const totalSec = Math.floor(v);
      if (totalSec < 3600) return `${Math.floor(totalSec / 60)}m${totalSec % 60}s`;
      const totalMin = Math.floor(totalSec / 60);
      return `${Math.floor(totalMin / 60)}h${totalMin % 60}m`;
    };

    // Razor-thin scrollbar style for the model+plugin horizontal scroll container
    if (!document.getElementById(SCROLL_STYLE_ID)) {
      const scStyle = document.createElement("style");
      scStyle.id = SCROLL_STYLE_ID;
      scStyle.textContent = `
      [data-agy-scroll-row="1"] {
        overflow-x: auto !important;
        overflow-y: hidden !important;
        flex-wrap: nowrap !important;
        min-width: 0 !important;
        scrollbar-width: thin;
        scrollbar-color: rgba(148, 163, 184, 0.28) transparent;
        -webkit-overflow-scrolling: touch;
      }
      [data-agy-scroll-row="1"]::-webkit-scrollbar { height: 2px; }
      [data-agy-scroll-row="1"]::-webkit-scrollbar-track { background: transparent; }
      [data-agy-scroll-row="1"]::-webkit-scrollbar-thumb { background: rgba(148, 163, 184, 0.32); border-radius: 999px; }
    `;
      (document.head || document.documentElement).appendChild(scStyle);
    }

    // Shadow DOM host for popup panel
    const panelHost = document.createElement("div");
    panelHost.id = HOST_ID;
    panelHost.style.cssText = "position:fixed;inset:0;z-index:2147483647;pointer-events:none;";
    (document.body || document.documentElement).appendChild(panelHost);
    const shadow = panelHost.attachShadow({ mode: "open" });

    const style = document.createElement("style");
    style.textContent = `
    :host { all: initial; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
    * { box-sizing: border-box; scrollbar-width: thin; scrollbar-color: rgba(148, 163, 184, 0.32) transparent; }
    *::-webkit-scrollbar { width: 4px; height: 4px; }
    *::-webkit-scrollbar-track { background: transparent; }
    *::-webkit-scrollbar-thumb { background: rgba(148, 163, 184, 0.32); border-radius: 999px; }
    *::-webkit-scrollbar-thumb:hover { background: rgba(148, 163, 184, 0.52); }

    .panel {
      position: fixed;
      pointer-events: auto;
      background: #0f1117;
      border: 1px solid #2b3244;
      border-radius: 12px;
      box-shadow: 0 18px 50px rgba(0, 0, 0, 0.72);
      padding: 14px 16px;
      display: none;
      flex-direction: column;
      gap: 12px;
      user-select: text;
      color: #e6e9f0;
      font-size: 14px;
      line-height: 1.45;
      font-variant-numeric: tabular-nums;
      overflow: hidden;
    }
    .panel.open { display: flex; }

    .summary-wrap {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 10px;
      flex-shrink: 0;
    }
    .sub-card {
      background: #171a23;
      border: 1px solid #262b38;
      border-radius: 10px;
      padding: 10px 14px;
      min-width: 0;
    }
    @media (max-width: 600px) {
      .summary-wrap {
        display: flex;
        flex-direction: column;
        gap: 8px;
        background: #171a23;
        border: 1px solid #262b38;
        border-radius: 10px;
        padding: 10px 14px;
      }
      .sub-card { display: contents; }
    }

    .kv {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      gap: 10px;
      font-size: 14px;
      line-height: 1.5;
      min-width: 0;
    }
    .kv-k { color: #b6bfd3; flex-shrink: 0; white-space: nowrap; }
    .kv-v { color: #e6e9f0; font-weight: 600; text-align: right; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }

    .table-box {
      flex: 1;
      min-height: 0;
      width: 100%;
      overflow-x: auto;
      overflow-y: hidden;
      border: 1px solid #262b38;
      border-radius: 10px;
      background: #171a23;
      display: flex;
      flex-direction: column;
    }
    .table-inner {
      min-width: 780px;
      flex: 1;
      min-height: 0;
      display: flex;
      flex-direction: column;
    }
    .table-head {
      flex-shrink: 0;
      background: #1c202c;
      border-bottom: 1px solid #2a3040;
    }
    .table-body {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
    }
    .table-foot {
      flex-shrink: 0;
      background: #1a1e2a;
      border-top: 1px solid #2f3649;
    }

    table {
      width: 100%;
      border-collapse: collapse;
      table-layout: fixed;
      font-size: 14px;
    }
    col:nth-child(1) { width: 7%; }
    col:nth-child(2) { width: 14%; }
    col:nth-child(3) { width: 8%; }
    col:nth-child(4) { width: 11%; }
    col:nth-child(5) { width: 10%; }
    col:nth-child(6) { width: 21%; }
    col:nth-child(7) { width: 12%; }
    col:nth-child(8) { width: 17%; }

    th, td {
      padding: 8px 6px;
      text-align: center;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    th {
      color: #c2cadb;
      font-weight: 600;
      font-size: 14px;
    }
    .table-body td {
      color: #e6e9f0;
      border-bottom: 1px solid #222736;
    }
    .table-body tr:last-child td { border-bottom: none; }
    .table-body tr:hover td { background: rgba(255, 255, 255, 0.03); }
    .table-foot td {
      color: #ffffff;
      font-weight: 700;
    }

    .err-banner {
      background: rgba(255, 107, 107, 0.12);
      border: 1px solid rgba(255, 107, 107, 0.35);
      color: #ff9e9e;
      padding: 8px 12px;
      border-radius: 8px;
      font-size: 14px;
      flex-shrink: 0;
    }

    .status-box {
      padding: 10px 6px;
      color: #c2cadb;
      font-size: 14px;
      text-align: center;
    }
  `;
    shadow.appendChild(style);

    const panelEl = h("div", { className: "panel" });
    shadow.appendChild(panelEl);

    // Cache hit rate icon (layered cache motif)
    const iconSvg = svgEl("svg", {
      width: "14",
      height: "14",
      viewBox: "0 0 16 16",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.6",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      style: "flex-shrink:0;display:block;",
    });
    // Layered cache stack (top diamond + two bottom chevrons)
    iconSvg.appendChild(svgEl("polygon", { points: "8,2 14,5.2 8,8.4 2,5.2" }));
    iconSvg.appendChild(svgEl("polyline", { points: "2,8.4 8,11.6 14,8.4" }));
    iconSvg.appendChild(svgEl("polyline", { points: "2,11.4 8,14.6 14,11.4" }));

    const inlineLabelEl = h(
      "span",
      {
        style:
          "font-variant-numeric:tabular-nums;font-size:12px;font-weight:500;line-height:1;white-space:nowrap;",
      },
      "連線中",
    );

    const triggerBtn = h(
      "button",
      {
        id: TRIGGER_ID,
        type: "button",
        title: "快取命中率（點擊展開對話遙測明細）",
        className:
          "no-focus-agent-input inline-flex items-center justify-center h-7 gap-1.5 rounded-full px-2 text-xs text-secondary-foreground bg-transparent border-0 hover:bg-secondary transition-colors cursor-pointer select-none outline-none shrink-0",
      },
      iconSvg,
      inlineLabelEl,
    );

    // State
    let isOpen = false;
    let lastData = null;
    let lastRenderKey = "";
    let lastSigToken = "";
    let isOffline = false;
    let offlineReason = "";
    let pingTimer = null;
    let pollGen = 0;
    let fetchGen = 0;
    let currentConvId = extractConvId();
    let lastPathname = location.pathname;
    let observedComposer = null;

    const emptyActiveData = (cid, quota = null) => ({
      conversation: { id: cid },
      metrics: { id: cid, latest: null, totals: null, turns: [] },
      accountEmail: "",
      quota: {
        error: quota?.error ?? null,
      },
    });

    const normalizeActiveData = (raw) => {
      if (raw?.conversation?.id && raw.conversation.id.toLowerCase() !== currentConvId) {
        return emptyActiveData(currentConvId, raw?.quota);
      }
      return raw;
    };

    const findComposerEl = () => {
      let el = triggerBtn.parentElement;
      let fallback = null;
      while (el && el !== document.body) {
        const r = el.getBoundingClientRect();
        if (r.height > 420) break;
        if (r.width >= 240 && r.height >= 40) {
          const hasInput = Boolean(
            el.querySelector('textarea, [contenteditable="true"], [role="textbox"]'),
          );
          if (hasInput) {
            if (!fallback) fallback = el;
            const cs = getComputedStyle(el);
            const hasBorder =
              parseFloat(cs.borderTopWidth) > 0 || parseFloat(cs.borderLeftWidth) > 0;
            const hasRadius = parseFloat(cs.borderTopLeftRadius) > 0;
            const hasBg =
              cs.backgroundColor &&
              cs.backgroundColor !== "rgba(0, 0, 0, 0)" &&
              cs.backgroundColor !== "transparent";
            if (hasBorder || (hasRadius && hasBg)) {
              return el;
            }
          }
        }
        el = el.parentElement;
      }
      return fallback;
    };

    const getTopHeaderBottom = () => {
      let maxBottom = 0;
      const candidates = document.querySelectorAll('header, nav, [role="banner"]');
      for (const el of candidates) {
        const r = el.getBoundingClientRect();
        if (r.height > 0 && r.height <= 120 && r.top <= 12 && r.width >= window.innerWidth * 0.4) {
          if (r.bottom > maxBottom) maxBottom = r.bottom;
        }
      }
      return maxBottom > 0 ? maxBottom : 52;
    };

    const composerRO = new ResizeObserver(() => {
      if (isOpen) positionPanel();
    });

    const syncTableScrollbarGutter = () => {
      const bodyEl = shadow.getElementById("agy-table-body");
      const headEl = shadow.getElementById("agy-table-head");
      const footEl = shadow.getElementById("agy-table-foot");
      if (!bodyEl || !headEl || !footEl) return;
      const sbWidth = Math.max(0, bodyEl.offsetWidth - bodyEl.clientWidth);
      const pad = sbWidth ? `${sbWidth}px` : "";
      headEl.style.paddingRight = pad;
      footEl.style.paddingRight = pad;
    };

    const positionPanel = () => {
      if (!isOpen) return;
      const compEl = findComposerEl();
      if (compEl !== observedComposer) {
        if (observedComposer) composerRO.unobserve(observedComposer);
        observedComposer = compEl;
        if (observedComposer) composerRO.observe(observedComposer);
      }

      const topLimit = getTopHeaderBottom() + 8;
      if (compEl) {
        const compRect = compEl.getBoundingClientRect();
        const left = Math.max(8, compRect.left);
        const width = Math.min(compRect.width, window.innerWidth - left - 8);
        const bottom = Math.max(12, window.innerHeight - compRect.top + 8);
        const availH = Math.max(160, compRect.top - 8 - topLimit);
        panelEl.style.left = `${left}px`;
        panelEl.style.width = `${width}px`;
        panelEl.style.bottom = `${bottom}px`;
        panelEl.style.top = "auto";
        panelEl.style.maxHeight = `${Math.min(availH, 680)}px`;
      } else {
        const availH = Math.max(160, window.innerHeight - 24 - topLimit);
        panelEl.style.left = "8px";
        panelEl.style.width = `${Math.max(280, window.innerWidth - 16)}px`;
        panelEl.style.bottom = "16px";
        panelEl.style.top = "auto";
        panelEl.style.maxHeight = `${Math.min(availH, 680)}px`;
      }
      syncTableScrollbarGutter();
    };

    const setOpen = (nextOpen) => {
      isOpen = nextOpen;
      panelEl.classList.toggle("open", isOpen);
      triggerBtn.classList.toggle("bg-secondary", isOpen);
      triggerBtn.classList.toggle("bg-transparent", !isOpen);
      if (isOpen) {
        lastRenderKey = "";
        render();
        fetchActive();
      } else {
        composerRO.disconnect();
        observedComposer = null;
      }
    };

    triggerBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      setOpen(!isOpen);
    });

    document.addEventListener(
      "pointerdown",
      (e) => {
        if (!isOpen) return;
        const path = e.composedPath ? e.composedPath() : [];
        if (path.includes(panelHost) || path.includes(triggerBtn)) return;
        setOpen(false);
      },
      true,
    );
    document.addEventListener("keydown", (e) => {
      if (isOpen && e.key === "Escape") setOpen(false);
    });
    window.addEventListener("resize", () => {
      if (isOpen) positionPanel();
    });

    // Watch SPA /c/<uuid> route changes
    const checkRoute = () => {
      if (location.pathname === lastPathname) return;
      lastPathname = location.pathname;
      const cid = extractConvId();
      if (cid !== currentConvId) {
        currentConvId = cid;
        if (!cid) {
          if (isOpen) setOpen(false);
          if (triggerBtn.isConnected) triggerBtn.remove();
          stopLoop();
          lastData = null;
          lastRenderKey = "";
          lastSigToken = "";
          isOffline = false;
          offlineReason = "";
        } else {
          if (!isOffline) {
            lastData = emptyActiveData(cid, lastData?.quota);
            lastRenderKey = "";
            render();
            fetchActive();
          } else {
            render();
          }
        }
      }
    };
    const wrapHistory = (fn) =>
      function (...args) {
        const ret = fn.apply(this, args);
        checkRoute();
        return ret;
      };
    history.pushState = wrapHistory(history.pushState);
    history.replaceState = wrapHistory(history.replaceState);
    window.addEventListener("popstate", checkRoute);
    window.addEventListener("hashchange", checkRoute);
    if (window.navigation && typeof window.navigation.addEventListener === "function") {
      window.navigation.addEventListener("navigatesuccess", checkRoute);
    }

    // Mount inline next to model selector (only inside a conversation)
    const mountInlineButton = () => {
      if (!currentConvId) {
        if (triggerBtn.isConnected) triggerBtn.remove();
        return false;
      }
      const modelBtn = document.querySelector(MODEL_BTN_SEL);
      if (!modelBtn) return false;
      const anchor = modelBtn.closest(".no-focus-agent-input") || modelBtn.parentElement;
      const container = anchor?.parentElement;
      if (!container) return false;

      if (triggerBtn.parentElement === container && triggerBtn.previousElementSibling === anchor) {
        return true;
      }

      if (container.previousElementSibling) {
        container.previousElementSibling.style.flexShrink = "0";
      }
      container.dataset.agyScrollRow = "1";
      anchor.style.flexShrink = "0";

      anchor.insertAdjacentElement("afterend", triggerBtn);
      if (isOpen) positionPanel();
      return true;
    };

    let mountRaf = 0;
    const scheduleMount = () => {
      if (mountRaf) return;
      mountRaf = requestAnimationFrame(() => {
        mountRaf = 0;
        if (!triggerBtn.isConnected) mountInlineButton();
      });
    };
    const mo = new MutationObserver(() => {
      checkRoute();
      if (currentConvId && !triggerBtn.isConnected) scheduleMount();
    });
    mo.observe(document.body || document.documentElement, { childList: true, subtree: true });
    mountInlineButton();

    const kvRow = (label, valueNode, opts = null) => {
      const valProps = { className: "kv-v" };
      if (opts) {
        if (opts.title) valProps.title = opts.title;
      }
      return h(
        "div",
        { className: "kv" },
        h("span", { className: "kv-k" }, label),
        h("span", valProps, valueNode),
      );
    };

    const makeColgroup = () =>
      h(
        "colgroup",
        null,
        h("col"),
        h("col"),
        h("col"),
        h("col"),
        h("col"),
        h("col"),
        h("col"),
        h("col"),
      );

    const getJson = async (url, timeoutMs = 4000) => {
      const ctrl = new AbortController();
      const tid = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const resp = await fetch(url, { signal: ctrl.signal, cache: "no-store" });
        if (!resp.ok) return { ok: false, error: `HTTP ${resp.status}` };
        const data = await resp.json();
        return { ok: true, data };
      } catch (err) {
        return { ok: false, error: err?.name === "AbortError" ? "連線逾時" : "無法連線" };
      } finally {
        clearTimeout(tid);
      }
    };

    const buildActiveUrl = () => `${API_BASE}/api/active?id=${encodeURIComponent(currentConvId)}`;

    const render = () => {
      mountInlineButton();

      if (isOffline) {
        inlineLabelEl.textContent = "離線";
        lastRenderKey = "";
        if (isOpen) {
          panelEl.replaceChildren(
            h("div", { className: "status-box" }, offlineReason || `無法連線到 ${API_BASE}`),
          );
          positionPanel();
        }
        return;
      }

      if (!lastData) {
        inlineLabelEl.textContent = "連線中";
        lastRenderKey = "";
        if (isOpen) {
          panelEl.replaceChildren(h("div", { className: "status-box" }, "連線中..."));
          positionPanel();
        }
        return;
      }

      const m = lastData.metrics;
      const q = lastData.quota || {};
      const l = m?.latest;
      const t = m?.totals;
      const turns = m?.turns || [];
      const hasInput = Boolean(t && t.totalIn > 0);
      const cachePct = hasInput ? (t.cachedIn / t.totalIn) * 100 : 0;

      inlineLabelEl.textContent = `${cachePct.toFixed(1)}%`;

      if (!isOpen) return;

      const convId = lastData.conversation?.id || "";
      const accountEmail = lastData.accountEmail || "";
      const displayErr = q.error || "";
      const turnQuotaKey = turns
        .map(
          (tr) =>
            `${tr.turnNo ?? ""}:${tr.pending ? 1 : 0}:${tr.requestCount ?? ""}:${tr.time || ""}:${tr.quota5h ?? ""}:${tr.quota7d ?? ""}`,
        )
        .join(",");
      const renderKey = `${convId}|${t?.requests || 0}|${t?.totalIn || 0}|${t?.cachedIn || 0}|${l?.model || ""}|${accountEmail}|${turnQuotaKey}|${displayErr}`;
      if (renderKey === lastRenderKey) return;
      lastRenderKey = renderKey;

      const prevBodyEl = shadow.getElementById("agy-table-body");
      const prevBodyTop = prevBodyEl ? prevBodyEl.scrollTop : 0;
      const prevBoxEl = shadow.getElementById("agy-table-box");
      const prevBoxLeft = prevBoxEl ? prevBoxEl.scrollLeft : 0;

      const children = [];
      if (displayErr) children.push(h("div", { className: "err-banner" }, displayErr));

      const modelText = l?.model || "—";
      const accountText = accountEmail || "—";

      children.push(
        h(
          "div",
          { className: "summary-wrap" },
          h(
            "div",
            { className: "sub-card" },
            kvRow("模型名稱", modelText, { title: l?.model || "" }),
          ),
          h("div", { className: "sub-card" }, kvRow("帳號", accountText, { title: accountEmail })),
        ),
      );

      const fmtPct = (v) => {
        if (v == null) return "-";
        const r = Math.round((Number(v) + Number.EPSILON) * 100) / 100;
        return `${r.toFixed(2)}%`;
      };

      const fmtQuotaCell = (tr) => {
        if (tr.quota5h == null && tr.quota7d == null) return "—";
        return `${fmtPct(tr.quota5h)} / ${fmtPct(tr.quota7d)}`;
      };

      const sortedTurns = turns
        .slice()
        .sort((a, b) => (Number(b.turnNo) || 0) - (Number(a.turnNo) || 0));

      const totalRequestsCount =
        (t ? t.requests : 0) +
        turns.filter((tr) => tr.pending).reduce((s, tr) => s + (tr.requestCount || 0), 0);

      const tableHead = h(
        "div",
        { className: "table-head", id: "agy-table-head" },
        h(
          "table",
          null,
          makeColgroup(),
          h(
            "thead",
            null,
            h(
              "tr",
              null,
              h("th", null, "輪次"),
              h("th", null, "執行時間"),
              h("th", null, "請求數"),
              h("th", null, "耗時"),
              h("th", null, "TPS"),
              h("th", null, "輸入 (已快取)"),
              h("th", null, "輸出"),
              h("th", null, "請求前額度 (5h / 7d)"),
            ),
          ),
        ),
      );

      const tableBody = h(
        "div",
        { className: "table-body", id: "agy-table-body" },
        h(
          "table",
          null,
          makeColgroup(),
          h(
            "tbody",
            null,
            sortedTurns.length
              ? sortedTurns.map((tr) =>
                  h(
                    "tr",
                    null,
                    h("td", null, tr.turnNo != null ? String(tr.turnNo) : "—"),
                    h("td", null, tr.time || "—"),
                    h("td", null, tr.requestCount != null ? String(tr.requestCount) : "…"),
                    h("td", null, tr.durSum != null ? fmtSec(tr.durSum) : "—"),
                    h("td", null, tr.tps ? tr.tps.toFixed(1) : "—"),
                    h(
                      "td",
                      null,
                      tr.totalIn != null ? `${fmtTok(tr.totalIn)} (${fmtTok(tr.cachedIn)})` : "—",
                    ),
                    h("td", null, tr.totalOut != null ? fmtTok(tr.totalOut) : "—"),
                    h("td", null, fmtQuotaCell(tr)),
                  ),
                )
              : [h("tr", null, h("td", { colspan: "8" }, "尚無請求紀錄"))],
          ),
        ),
      );

      const tableFoot = h(
        "div",
        { className: "table-foot", id: "agy-table-foot" },
        h(
          "table",
          null,
          makeColgroup(),
          h(
            "tbody",
            null,
            h(
              "tr",
              null,
              h("td", null, "總計"),
              h("td", null, ""),
              h("td", null, String(totalRequestsCount)),
              h("td", null, t ? fmtSec(t.durSum) : "—"),
              h("td", null, t && t.tps ? t.tps.toFixed(1) : "—"),
              h("td", null, t ? `${fmtTok(t.totalIn)} (${fmtTok(t.cachedIn)})` : "—"),
              h("td", null, t ? fmtTok(t.totalOut) : "—"),
              h("td", null, ""),
            ),
          ),
        ),
      );

      children.push(
        h(
          "div",
          { className: "table-box", id: "agy-table-box" },
          h("div", { className: "table-inner" }, tableHead, tableBody, tableFoot),
        ),
      );

      panelEl.replaceChildren(...children);
      const newBodyEl = shadow.getElementById("agy-table-body");
      if (newBodyEl) newBodyEl.scrollTop = prevBodyTop;
      const newBoxEl = shadow.getElementById("agy-table-box");
      if (newBoxEl) newBoxEl.scrollLeft = prevBoxLeft;
      positionPanel();
    };

    const stopLoop = () => {
      pollGen++;
      if (pingTimer) {
        clearInterval(pingTimer);
        pingTimer = null;
      }
    };

    const startPingLoop = (gen) => {
      if (gen !== pollGen) return;
      if (pingTimer) clearInterval(pingTimer);
      let pingBusy = false;
      pingTimer = setInterval(async () => {
        if (gen !== pollGen || document.visibilityState !== "visible" || pingBusy) return;
        checkRoute();
        pingBusy = true;
        const res = await getJson(`${API_BASE}/api/ping`, 2500);
        pingBusy = false;
        if (gen !== pollGen) return;
        if (res.ok && res.data?.token) {
          if (lastSigToken && res.data.token !== lastSigToken) {
            lastSigToken = res.data.token;
            fetchActive();
          } else {
            lastSigToken = res.data.token;
          }
        } else if (!res.ok) {
          isOffline = true;
          offlineReason = `與 ${API_BASE} 連線中斷（${res.error}）`;
          lastData = null;
          stopLoop();
          render();
        }
      }, PING_INTERVAL_MS);
    };

    const fetchActive = async () => {
      checkRoute();
      if (!currentConvId) return;
      const gen = ++fetchGen;
      const res = await getJson(buildActiveUrl(), 4000);
      if (gen !== fetchGen) return;
      if (res.ok) {
        const needsLoop = isOffline || !lastData || !pingTimer;
        isOffline = false;
        offlineReason = "";
        lastData = normalizeActiveData(res.data);
        render();
        if (needsLoop) {
          lastSigToken = "";
          startPingLoop(++pollGen);
        }
      } else {
        isOffline = true;
        offlineReason = `無法連線到 ${API_BASE}（${res.error}）`;
        lastData = null;
        stopLoop();
        render();
      }
    };

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && currentConvId) {
        fetchActive();
      }
    });

    if (currentConvId) fetchActive();
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bootUi, { once: true });
  } else {
    bootUi();
  }
})();
