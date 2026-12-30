(() => {
  "use strict";

  const U = window.LitMTrans?.Utils;
  const Markdown = window.LitMTrans?.Markdown;
  const Mindmap = window.LitMTrans?.Mindmap;
  const Flowchart = window.LitMTrans?.Flowchart;
  const Layout = window.LitMTrans?.LayoutHelpers;
  const SentenceHighlight = window.LitMTrans.SentenceHighlight;
  const P = window.LitMTrans?.PortedCore || {};
  const pageParams = new URLSearchParams(typeof location !== "undefined" ? location.search || "" : "");
  const HEADLESS_EXPORT = pageParams.get("headlessExport") === "1";
  const HEADLESS_REPLACE_EXISTING = pageParams.get("replaceExisting") === "1";
  const HEADLESS_TARGET_LANGUAGE = pageParams.get("targetLanguage") || "";
  const pending = new Map();
  let agentStatusTimer = null;
  let agentStatusRefreshing = false;
  const state = {
    data: null,
    settings: null,
    mode: "stream",
    modeInitialized: false,
    modeUserSelected: false,
    // Zero means this document has no manual layout-font override. The reader
    // control then reflects the fitted size once it is available.
    layoutFontPt: 0,
    detectedLayoutFontPt: 0,
    // A display-only multiplier for the single translated layout pane. It
    // deliberately never participates in layout fitting or PDF export.
    layoutPageZoom: 1,
    readerView: "both",
    readerViewDocumentID: null,
    paperAICacheDocumentID: null,
    paperAICacheStatus: {},
    syncScroll: false,
    aiMode: "web",
    aiModeInitialized: false,
    cleanReadingSnapshot: null,
    modeScrollPositions: { stream: null, layout: null },
    readerSyncPage: 0,
    readerSyncPageRatio: 0,
    readerSyncUntil: 0,
    layoutSyncLeader: "",
    layoutSyncLeaderUntil: 0,
    announcements: null,
    nativePDFSelection: null,
    swapped: false,
    selectedText: "",
    referenceQuotes: [],
    currentSession: null,
    sessions: [],
    running: new Set(),
    stopping: new Set(),
    progress: 0,
    streamingChatMessageID: "",
    streamingChatInsertIndex: -1,
    streamingChatText: "",
    chatFollowLatest: true,
    // Translation deltas stay as chunks until completion.  Keeping the
    // growing result out of `state.data` prevents each token from copying a
    // document-sized string or triggering a full Markdown/KaTeX render.
    liveTranslationActive: false,
    liveTranslationParts: [],
    // Layout responses are strict JSON and can arrive concurrently from
    // several groups. Keep each response separate so the live preview stays
    // readable while the final layout model is being validated.
    layoutLiveTranslationGroups: new Map(),
    // A final layout event is the primary publication path. The bridge
    // response remains a fallback when that event is lost.
    layoutPublicationRevision: 0,
    layoutPDFGenerationKey: "",
    layoutPDFAttachmentStatus: "",
    documentStatus: { text: "正在连接Zotero…", kind: "neutral" },
    reasoning: "",
    expandedReasoningIDs: new Set(),
    pendingImages: [],
    pendingDocuments: [],
    referencePaths: [],
    pendingComposerSubmission: null,
    pendingTaskType: "",
    chatRenderMarkdown: true,
    expandedMessageIDs: new Set(),
    previewImage: null,
    previewTable: null,
    previewScale: 1,
    previewFormulaTarget: null,
    previewFormulaTeX: "",
    previewFormulaScale: 1,
    previewFormulaX: 0,
    previewFormulaY: 0,
    editingProviderCardID: "",
    providerCardPurpose: "chat",
    providerCardKeyLoading: false,
    editingPromptID: "",
    syncSource: null,
    syncFrame: null,
    logEntries: [],
    logAutoCloseTimer: null,
    logAutoOpened: false,
    systemMessages: [],
    exportCapabilities: null,
    exportSelectedKind: ""
  };
  // Bump when the print snapshot format changes.
  const LAYOUT_PDF_EXPORT_REVISION = 36;
  const NATIVE_PDF_EXPORT_REVISION = 2;
  let readerPrintSnapshotTask = Promise.resolve();
  // 开发诊断仍保留在日志和状态中，但暂不展示给普通用户。
  const SHOW_DEVELOPMENT_PROBES_IN_USER_UI = false;

  // Paint streaming text at a bounded cadence to keep Gecko responsive.
  let translationRenderTimer = null;
  let translationRenderQueued = false;
  let renderedTranslationMarkdown = null;
  let layoutLivePreviewRenderTimer = null;
  let layoutLivePreviewRenderQueued = false;
  let renderedSourceMarkdown = null;
  let sourcePDFAvailable = false;
  let translatedPDF = null;
  let pendingNativePDFJump = null;
  let nativePDFJumpInFlight = false;
  let sourcePDFLoading = false;
  let sourcePDFAttachmentID = null;
  let sourcePDFFailedAttachmentID = null;
  let sourcePDFRetryBlocked = false;
  let sourcePDFFittedAttachmentID = null;
  let sourcePDFFirstPageWidth = 0;
  let sourcePDFFitFrame = 0;
  let sourcePDFFitRetries = 0;
  let sentenceHighlightEnabled = false;
  let sentenceHighlightRequest = 0;
  let initializePromise = null;
  let initializeCompleted = false;
  let bridgeHandshakePromise = null;
  let bridgeVerified = false;
  let manualTranslationSteps = [];
  let activeManualTranslationStep = 0;
  let lastActionError = "";
  let copySourceMarkdownBusy = false;
  let exportBusy = false;
  let manualLayoutTranslations = {};
  let promptLibrarySaveTimer = 0;
  let promptLibrarySavePromise = null;
  let promptLibrarySaveRevision = 0;
  let promptLibrarySavedRevision = 0;
  let tableInteraction = false;
  let tableSupplementRunning = false;
  let tablePreferenceSaving = false;
  let tablePreferenceRevision = 0;
  let tableOpenChecked = "";
  let tableOpenResolved = "";
  let imagePreferenceRevision = 0;
  let imageOpenChecked = "";
  let imageOpenResolved = "";
  let tableDecisionQueue = Promise.resolve();
  let manualTablesOnly = false;
  let manualTableContext = null;
  let openTableManualTranslation = null;

  const $ = id => document.getElementById(id);
  const els = {};
  const PAPER_AI_TASK_BUTTONS = Object.freeze({
    key_points: "key-points-button",
    paper_mindmap: "paper-mindmap-button",
    paper_logic_flow: "paper-logic-flow-button"
  });
  let paperAICacheRefreshToken = 0;

  function renderPaperAITaskIndicators() {
    for (const [taskType, buttonID] of Object.entries(PAPER_AI_TASK_BUTTONS)) {
      const button = els[buttonID];
      if (button) button.classList.toggle("has-persistent-diagram", Boolean(state.paperAICacheStatus?.[taskType]));
    }
  }

  function markPaperAITaskCached(taskType, cached) {
    if (!Object.prototype.hasOwnProperty.call(PAPER_AI_TASK_BUTTONS, taskType)) return;
    state.paperAICacheStatus = { ...(state.paperAICacheStatus || {}), [taskType]: Boolean(cached) };
    renderPaperAITaskIndicators();
  }

  async function refreshPaperAITaskIndicators(documentID, data) {
    const token = ++paperAICacheRefreshToken;
    if (!documentID || (!data?.capabilities?.hasParsed && !data?.parsed?.markdown)) {
      state.paperAICacheStatus = {};
      renderPaperAITaskIndicators();
      return;
    }
    const entries = await Promise.all(Object.keys(PAPER_AI_TASK_BUTTONS).map(async taskType => {
      const result = await hostCall("diagram-get-cached", { taskType }, { timeout: 5000 }).catch(() => null);
      return [taskType, Boolean(result?.cached && result.data?.diagram)];
    }));
    if (token !== paperAICacheRefreshToken
        || String(state.data?.item?.documentID || "") !== documentID) return;
    state.paperAICacheStatus = Object.fromEntries(entries);
    renderPaperAITaskIndicators();
  }

  function cacheElements() {
    for (const id of [
      "app", "document-title", "document-subtitle", "document-state", "reconnect-host-button", "progress-bar", "progress-label",
      "manual-translate-button", "translate-button", "stop-button", "export-pdf-button", "clean-reader-button", "clean-exit-button", "clean-switch-normal-button", "clean-switch-book-button", "clean-reader-ai-button", "book-reader-overlay", "settings-button",
      "log-toggle", "log-drawer", "log-content", "log-clear", "log-close", "stream-mode-button", "layout-mode-button",
      "both-panes-button", "source-only-button", "translation-only-button",
      "sync-scroll-check", "sentence-highlight-check", "sentence-highlight-control", "translate-tables-check", "translate-tables-control",
      "translate-images-check", "translate-images-control",
      "reader-font-input", "key-points-button", "paper-mindmap-button", "paper-logic-flow-button", "prompt-library-button",
      "copy-source-markdown-button", "supplement-ocr-button", "swap-panes-button", "debug-boxes-control", "debug-boxes-check", "reader-split", "source-pane", "translation-pane", "split-handle", "sidebar-split-handle",
      "source-scroll", "translation-scroll", "source-placeholder", "translation-placeholder", "retry-source-pdf-button", "source-pdf", "source-content", "source-layout", "translation-content",
      "translation-layout", "translation-pdf", "retry-translation-pdf-button", "empty-actions", "empty-parse-only-button", "empty-parse-button", "native-pdf-selection-toolbar", "native-pdf-ask-button",
      "system-messages-button", "system-messages-badge", "system-messages-dialog", "task-messages-list", "system-messages-list", "close-system-messages",
      "announcements-list", "mark-all-announcements-read-button",
      "announcement-modal", "announcement-modal-title", "close-announcement-modal", "announcement-modal-date", "announcement-modal-level", "announcement-modal-message", "announcement-modal-dismiss-button", "announcement-modal-action-button",
      "welcome-guide-dialog", "welcome-guide-title", "welcome-guide-close", "welcome-guide-body", "welcome-guide-settings", "welcome-guide-dismiss",
      "release-notes-dialog", "release-notes-title", "release-notes-subtitle", "release-notes-close", "release-notes-body", "release-notes-dismiss",
      "ai-mode-api-button", "ai-mode-web-button", "ai-api-view",
      "deepseek-web-container", "deepseek-web-frame",
      "chat-render-markdown", "selection-chip", "selection-text", "clear-selection-button", "chat-messages", "chat-empty", "chat-navigator-button", "chat-navigator-popup",
      "chat-form", "chat-input", "chat-session-select",
      "chat-document-preview", "chat-document-button", "remove-pending-documents-button", "chat-image-preview", "chat-image-input", "context-status", "chat-send-button",
      "chat-model-settings-dialog", "embedded-chat-provider", "embedded-provider-cards-button", "embedded-chat-base-url", "embedded-chat-model", "embedded-refresh-chat-models", "embedded-chat-api-key", "embedded-chat-thinking-mode", "embedded-chat-reasoning-effort", "embedded-chat-show-reasoning", "embedded-chat-render-markdown", "embedded-chat-api-key-state", "embedded-chat-image-group", "embedded-chat-image-note", "embedded-chat-image-size", "embedded-chat-image-quality", "embedded-chat-image-format", "save-embedded-chat-settings",
      "settings-dialog", "settings-form", "settings-advanced", "open-token-guide-button", "open-feedback-button", "open-web-mode-info-button", "setting-chat-engine-web", "setting-model-heading", "setting-web-mode-advanced", "setting-model-form-container", "setting-provider", "setting-provider-label", "translation-provider-cards-button", "setting-base-url", "setting-model", "refresh-models-button", "setting-chat-uses-translation-model", "setting-chat-model-section", "setting-chat-form-container", "setting-web-input-mode-auto", "setting-web-input-mode-clipboard", "setting-delete-web-translation-sessions", "setting-web-page-images-group", "setting-web-page-image-quality",
      "setting-api-key", "setting-thinking-mode", "setting-reasoning-effort", "setting-deepseek-fast-layout-group", "setting-deepseek-fast-layout",
      "setting-chat-provider", "setting-chat-provider-label", "setting-chat-base-url", "setting-chat-model", "refresh-chat-models-button",
      "setting-chat-api-key", "setting-chat-thinking-mode", "setting-chat-reasoning-effort", "provider-cards-button",
      "setting-chat-image-group", "setting-chat-image-size", "setting-chat-image-quality", "setting-chat-image-format",
      "setting-mineru-token", "setting-mineru-model", "setting-parse-provider", "setting-paddle-token", "setting-mineru-fields", "setting-paddle-fields",
      "setting-target-language", "setting-target-language-picker", "setting-machine-source-language-group", "setting-machine-source-language", "setting-machine-source-language-picker", "setting-translation-mode",
      "long-document-translation-dialog", "chat-parse-before-send-dialog", "mineru-token-link-dialog", "mineru-token-link-dialog-title", "close-mineru-token-link-dialog", "mineru-token-link-guide", "mineru-token-link-direct", "mineru-token-dialog", "mineru-token-dialog-title", "mineru-token-dialog-description", "mineru-token-input", "mineru-token-link-note", "mineru-token-link-prefix", "mineru-token-link-suffix", "mineru-token-error", "save-mineru-token-and-parse", "manual-translation-dialog", "manual-translation-command-tabs", "manual-translation-response-tabs", "manual-translation-command", "manual-translation-response", "copy-manual-translation-command", "render-manual-translation", "open-ai-websites-button", "ai-websites-dialog", "close-ai-websites-button", "dismiss-ai-websites-button", "web-mode-info-dialog", "close-web-mode-info-button", "dismiss-web-mode-info-button",
      "export-dialog", "export-dialog-close", "export-dialog-cancel", "export-dialog-confirm", "export-option-list", "export-empty",
      "setting-reference-list", "add-reference-button", "edit-custom-translation-instruction", "edit-custom-translation-instruction-preview", "custom-translation-instruction-preview", "custom-translation-instruction-preview-content", "remove-reference-button", "clear-reference-button",
      "setting-show-native-reader-ask-ai", "setting-key-points-prompt", "restore-key-points-prompt", "setting-caj-double-click-action",
      "setting-auto-update", "check-update-button", "update-status-label",
      "setting-agent-enabled", "setting-agent-access-mode", "setting-agent-allow-configured-services", "setting-agent-allow-chat-history", "setting-agent-background-provider", "setting-agent-status", "setting-agent-hint", "setting-agent-client", "copy-agent-bootstrap", "copy-agent-client-config",
      "open-storage-manager-button", "clear-document-button", "close-settings-button",
      "storage-manager-dialog", "close-storage-manager", "done-storage-manager",
      "storage-chart-card", "storage-donut-chart", "storage-chart-legend",
      "storage-cache-warning-banner", "storage-warning-banner-text", "storage-warning-clean-button", "storage-warning-dismiss-button", "storage-warning-close-button",
      "storage-total-bytes", "storage-root-path", "storage-doc-count", "storage-doc-bytes",
      "storage-caj-bytes", "storage-caj-count",
      "storage-temp-bytes", "storage-temp-count", "storage-runtime-card", "storage-runtime-bytes", "storage-runtime-count", "storage-local-ocr-card", "storage-local-ocr-bytes", "storage-local-ocr-count", "storage-orphaned-card", "storage-orphaned-bytes", "storage-orphaned-count",
      "storage-expand-all", "storage-collapse-all", "storage-search-input",
      "storage-migrate", "storage-location", "storage-open-root", "storage-clean-temp", "storage-clean-orphaned", "storage-refresh", "storage-tree-container",
      "custom-translation-instruction-dialog", "custom-translation-instruction-input", "save-custom-translation-instruction",
      "clear-chat-button",
      "provider-cards-dialog", "close-provider-cards", "done-provider-cards", "provider-card-list", "new-provider-card",
      "delete-provider-card", "provider-card-name", "provider-card-provider", "provider-card-base-url", "provider-card-api-key", "provider-card-api-key-state",
      "save-provider-card", "apply-provider-card",
      "image-preview-dialog", "image-preview-images", "image-preview-original", "image-preview-image", "image-preview-compare", "image-preview-scale", "image-preview-zoom-out", "image-preview-zoom-in",
      "image-preview-fit", "image-preview-reuse", "image-preview-copy", "image-preview-save", "image-preview-close",
      "table-preview-tables", "table-preview-original", "table-preview-original-image", "table-preview-original-content", "table-preview-original-body",
      "table-preview-content", "table-preview-body", "table-preview-copy", "table-preview-save-html",
      "prompt-library-dialog", "prompt-library-close", "prompt-library-done", "prompt-library-list", "prompt-library-new",
      "prompt-library-delete", "prompt-library-title", "prompt-library-content", "prompt-library-copy", "prompt-library-save-state",
      "formula-preview-dialog", "formula-preview-viewport", "formula-preview-stage", "formula-preview-body",
      "formula-preview-scale", "formula-preview-zoom-out", "formula-preview-zoom-in", "formula-preview-fit",
      "formula-preview-ask", "formula-preview-copy", "formula-preview-close", "toast-region"
    ]) els[id] = $(id);
  }

  function requestID() {
    return `ui-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  }

  function hostFunction() {
    return window.__LitMTrans_HOST_CALL__ || window.wrappedJSObject?.__LitMTrans_HOST_CALL__ || null;
  }

  function hostCall(method, payload = {}, options = {}) {
    const fn = hostFunction();
    if (typeof fn !== "function") return Promise.reject(new Error("LitMTrans尚未准备好，请稍后重试"));
    const id = requestID();
    return new Promise((resolve, reject) => {
      const timeout = Math.max(0, Number(options.timeout || 0));
      const timer = timeout ? setTimeout(() => {
        pending.delete(id);
        reject(new Error("LitMTrans响应超时，请稍后重试"));
      }, timeout) : null;
      pending.set(id, { resolve, reject, method, timer });
      try {
        fn(String(method), JSON.stringify(payload || {}), id);
      }
      catch (error) {
        pending.delete(id);
        if (timer) clearTimeout(timer);
        reject(error);
      }
    });
  }

  function syncWorkbenchViewport() {
    // Gecko can keep vh units at the tab's pre-maximize size. The host knows
    // the actual embedded-browser rectangle, so use it as a final sizing
    // authority whenever the Zotero window changes size.
    return hostCall("viewport", {}, { timeout: 3000 }).then(viewport => {
      const width = Number(viewport?.width || 0);
      const height = Number(viewport?.height || 0);
      if (width > 0) {
        els["app"].style.width = `${width}px`;
        document.documentElement.style.setProperty("--litmtrans-viewport-width", `${width}px`);
      }
      if (height > 0) {
        els["app"].style.height = `${height}px`;
        document.documentElement.style.setProperty("--litmtrans-viewport-height", `${height}px`);
      }
      return viewport;
    }).catch(() => {});
  }

  window.__LitMTrans_RECEIVE__ = raw => {
    let message;
    try { message = typeof raw === "string" ? JSON.parse(raw) : raw; }
    catch (_) { return; }
    if (!message || typeof message !== "object") return;
    if (message.type === "response") {
      const waiter = pending.get(String(message.requestID || ""));
      if (!waiter) return;
      pending.delete(String(message.requestID || ""));
      if (waiter.timer) clearTimeout(waiter.timer);
      if (["chat-send", "chat-resend", "chat-edit-message"].includes(waiter.method)) {
        void releaseChatLockAfterTerminalEvent();
      }
      if (message.ok) waiter.resolve(message.payload);
      else {
        const error = new Error(message.error?.message || "操作失败");
        error.name = message.error?.name || "Error";
        error.cancelled = Boolean(message.error?.cancelled);
        waiter.reject(error);
      }
      return;
    }
    if (message.type === "event") handleEvent(message.payload || {});
    else if (message.type === "open-context") applyOpenContext(message.payload || {});
    else if (message.type === "host-ready") void startHost();
  };

  async function verifyHostBridge() {
    if (bridgeVerified) return true;
    if (bridgeHandshakePromise) return bridgeHandshakePromise;
    bridgeHandshakePromise = (async () => {
      const result = await hostCall("bridge-handshake", {}, { timeout: 5000 });
      if (!result?.ready) throw new Error("LitMTrans bridge握手未确认");
      bridgeVerified = true;
      return true;
    })().finally(() => {
      bridgeHandshakePromise = null;
    });
    return bridgeHandshakePromise;
  }

  async function startHost() {
    try {
      await verifyHostBridge();
      await initialize();
      if (initializeCompleted) els["reconnect-host-button"].hidden = true;
    }
    catch (error) {
      setStatus(error.message, 0, "error");
      els["reconnect-host-button"].hidden = false;
      toast(error.message, "error");
    }
  }

  async function reconnectHost() {
    els["reconnect-host-button"].hidden = true;
    setStatus("正在重新连接Zotero…", 0, "running");
    bridgeVerified = false;
    for (let attempt = 0; attempt < 20; attempt++) {
      if (hostFunction()) {
        await startHost();
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    setStatus("LitMTrans未能重新连接，请关闭标签页后重试", 0, "error");
    els["reconnect-host-button"].hidden = false;
  }

  function imageResolver(target) {
    let value = String(target || "").trim();
    const fixMatch = value.match(/(?:https?:\/\/)?(?:images\/)?(image_\d+\.[a-zA-Z0-9]+)/i);
    if (fixMatch) {
      value = `images/${fixMatch[1]}`;
    }
    if (/^(?:resource|data|file|chrome):/i.test(value)) return value;
    const imageRecord = (state.data?.parsed?.imageMap || []).find(record =>
      record?.cleanTarget === value || record?.originalTarget === value
    );
    // Do not emit a broken resource:// image when MinerU's ZIP did not
    // contain the referenced binary. The Markdown renderer will show a
    // readable inline placeholder instead.
    if (imageRecord?.warning) return "";
    const documentID = state.data?.item?.documentID || "";
    return documentID ? U.resourceURL(documentID, value) : value;
  }

  function renderMarkdown(markdown, options = {}) {
    if (!Markdown) return `<pre>${U.escapeHTML(String(markdown || ""))}</pre>`;
    let source = String(markdown || "");
    if (options.normalizeEscapedTeX && Markdown.normalizeEscapedTeXDelimiters) {
      source = Markdown.normalizeEscapedTeXDelimiters(source);
    }
    if (options.repairBareTeX && Markdown.normalizeBareTeXFragments) {
      source = Markdown.normalizeBareTeXFragments(source);
    }
    source = options.syncAnchors && Markdown.injectSyncAnchors
      ? Markdown.injectSyncAnchors(source)
      : source;
    return Markdown.renderMarkdown(source, {
      parseProvider: options.parseProvider,
      resolveImage: imageResolver,
      imageLoading: options.imageLoading,
      resolveImageWidth: target => {
        const normalized = String(target || "")
          .replace(/\\/g, "/")
          .replace(/^(?:[.][/])+/, "")
          .split(/[?#]/, 1)[0]
          .toLowerCase();
        const name = normalized.split("/").pop() || normalized;
        return Number(
          state.data?.parsed?.imageWidths?.[normalized]
          || state.data?.parsed?.imageWidths?.[name]
          || 0
        );
      }
    });
  }

  function renderMarkdownInto(target, markdown, options = {}) {
    const source = String(markdown || "");
    const html = Markdown?.toXHTMLFragment
      ? Markdown.toXHTMLFragment(renderMarkdown(source, options))
      : renderMarkdown(source, options);
    try {
      target.innerHTML = html;
      target.classList.remove("markdown-render-fallback");
      return true;
    }
    catch (error) {
      // The workbench is XHTML, but KaTeX or a malformed MinerU fragment can
      // still contain HTML which Firefox refuses to assign through innerHTML.
      // Parse it as tolerant HTML and import the resulting DOM nodes instead
      // of discarding the rendered document and showing its raw Markdown.
      try {
        const parsed = new DOMParser().parseFromString(html, "text/html");
        const nodes = [...(parsed?.body?.childNodes || [])].map(node => document.importNode(node, true));
        if (nodes.length) {
          target.replaceChildren(...nodes);
          target.classList.remove("markdown-render-fallback");
          return true;
        }
      }
      catch (_) {
        // Fall through to a readable plain-text representation below.
      }

      // MinerU and model output is untrusted markup. An unrecoverable fragment
      // must never turn a successful parse/translation into a failed operation.
      const fallback = document.createElement("pre");
      fallback.className = "markdown-render-fallback";
      fallback.textContent = source;
      target.replaceChildren(fallback);
      target.classList.add("markdown-render-fallback");
      return false;
    }
  }

  function safeSetElementHTML(target, htmlInput) {
    if (!target) return false;
    const html = Markdown?.toXHTMLFragment
      ? Markdown.toXHTMLFragment(String(htmlInput || ""))
      : String(htmlInput || "");
    try {
      target.innerHTML = html;
      return true;
    }
    catch (_) {
      try {
        const parsed = new DOMParser().parseFromString(html, "text/html");
        const nodes = [...(parsed?.body?.childNodes || [])].map(node => document.importNode(node, true));
        if (nodes.length) {
          target.replaceChildren(...nodes);
          return true;
        }
      }
      catch (__) {}
      target.textContent = String(htmlInput || "");
      return false;
    }
  }

  function normalizeUserMessage(message) {
    return String(message || "")
      .replace(/\r\n?/g, "\n")
      .replace(/[ \t]+/g, " ")
      .replace(/([\p{Script=Han}：，、（【]) (?=[A-Za-z0-9])/gu, "$1")
      .replace(/([A-Za-z0-9%％)]) (?=[\p{Script=Han}，。；：、！？）】])/gu, "$1")
      .replace(/(\d) (?=[(（]\d+[%％][)）])/g, "$1")
      .replace(/ *\n */g, "\n")
      .trim();
  }

  function isDevelopmentProbeMessage(message) {
    if (SHOW_DEVELOPMENT_PROBES_IN_USER_UI) return false;
    const text = normalizeUserMessage(message);
    return text.startsWith("[探针") || text.startsWith("[LitMTrans-Probe]");
  }

  function toast(message, kind = "") {
    if (kind === "error" || kind === "warning") recordSystemMessage(message, kind);
    const node = document.createElement("div");
    node.className = `toast ${kind}`.trim();
    node.textContent = normalizeUserMessage(message);
    const activeDialog = [...document.querySelectorAll("dialog[open]")]
      .find(dialog => dialog.id !== "diagram-viewer-dialog");
    let container = els["toast-region"];
    if (activeDialog) {
      container = activeDialog.querySelector(".dialog-toast-region");
      if (!container) {
        container = document.createElement("div");
        container.className = "toast-region dialog-toast-region";
        activeDialog.appendChild(container);
      }
    }
    if (container) {
      container.appendChild(node);
    }
    else {
      document.body.appendChild(node);
    }
    setTimeout(() => node.remove(), kind === "error" ? 6500 : 3800);
  }

  function recordSystemMessage(message, kind = "info") {
    const text = normalizeUserMessage(message);
    if (!text) return;
    const previous = state.systemMessages[state.systemMessages.length - 1];
    if (previous?.text === text && previous?.kind === kind && Date.now() - previous.at < 1000) return;
    state.systemMessages.push({
      at: Date.now(),
      time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
      text,
      kind
    });
    if (state.systemMessages.length > 300) state.systemMessages.splice(0, state.systemMessages.length - 300);
  }

  function updateReasoningText(node, text) {
    if (!node) return;
    const followLatest = node.scrollHeight - node.scrollTop - node.clientHeight < 36;
    node.textContent = text;
    if (followLatest) node.scrollTop = node.scrollHeight;
  }

  function appendLogRow(row) {
    if (isDevelopmentProbeMessage(row?.text)) return null;
    const log = els["log-content"];
    const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 36;
    const node = document.createElement("div");
    node.className = `log-entry ${row.kind || "info"}`.trim();
    const time = document.createElement("time");
    time.textContent = row.time;
    const marker = document.createElement("span");
    marker.className = "log-entry-marker";
    marker.setAttribute("aria-hidden", "true");
    const content = document.createElement("div");
    content.className = "log-entry-content";
    if (row.kind === "reasoning") {
      const label = document.createElement("div");
      label.className = "log-reasoning-label";
      label.textContent = row.text;
      const reasoningText = document.createElement("div");
      reasoningText.className = "log-reasoning-text";
      reasoningText.textContent = row.rawText || "模型正在思考…";
      content.append(label, reasoningText);
      row.reasoningNode = reasoningText;
    }
    else {
      const text = document.createElement("span");
      text.className = "log-entry-text";
      text.textContent = row.text;
      content.appendChild(text);
      row.textNode = text;
    }
    node.append(time, marker, content);
    row.node = node;
    log.appendChild(node);
    if (row.reasoningNode) row.reasoningNode.scrollTop = row.reasoningNode.scrollHeight;
    if (els["system-messages-dialog"]?.open && els["task-messages-list"]) {
      appendTaskMessageRow(row);
    }
    if (nearBottom) log.scrollTop = log.scrollHeight;
    return node;
  }

  function appendTaskMessageRow(row) {
    const list = els["task-messages-list"];
    if (!list || !row.node || isDevelopmentProbeMessage(row.text)) return;
    const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 36;
    list.querySelector(".task-message-empty")?.remove();
    const clone = row.node.cloneNode(true);
    row.messageNode = clone;
    row.messageTextNode = clone.querySelector(".log-entry-text");
    row.messageReasoningNode = clone.querySelector(".log-reasoning-text");
    list.appendChild(clone);
    if (row.messageReasoningNode) row.messageReasoningNode.scrollTop = row.messageReasoningNode.scrollHeight;
    if (nearBottom) list.scrollTop = list.scrollHeight;
  }

  function renderTaskMessages() {
    const list = els["task-messages-list"];
    if (!list) return;
    list.replaceChildren();
    const visibleRows = state.logEntries.filter(row => !isDevelopmentProbeMessage(row.text));
    for (const row of visibleRows) appendTaskMessageRow(row);
    if (!visibleRows.length) {
      const empty = document.createElement("p");
      empty.className = "task-message-empty";
      empty.textContent = "当前还没有任务进度。";
      list.appendChild(empty);
    }
  }

  function addLog(message, kind = "info", key = "") {
    const text = normalizeUserMessage(message);
    if (!text) return;
    // Streaming progress events can be emitted once per token/chunk even
    // when the human-readable status has not changed. Keep the operation
    // log useful by folding consecutive identical entries from all sources.
    const previous = key
      ? state.logEntries.slice(-5).reverse().find(item => item.key === key && item.kind === kind && item.textNode)
      : state.logEntries.at(-1);
    if (previous && previous.text === text && previous.kind === kind && previous.key === key) return;
    if (key && previous?.key === key && previous.kind === kind && previous.textNode) {
      const log = els["log-content"];
      const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 36;
      previous.text = text;
      previous.time = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
      previous.node.querySelector("time").textContent = previous.time;
      previous.textNode.textContent = text;
      if (previous.messageNode) previous.messageNode.querySelector("time").textContent = previous.time;
      if (previous.messageTextNode) previous.messageTextNode.textContent = text;
      state.logEntries.splice(state.logEntries.indexOf(previous), 1);
      state.logEntries.push(previous);
      log.appendChild(previous.node);
      if (previous.messageNode?.parentElement) {
        const list = previous.messageNode.parentElement;
        const follow = list.scrollHeight - list.scrollTop - list.clientHeight < 36;
        list.appendChild(previous.messageNode);
        if (follow) list.scrollTop = list.scrollHeight;
      }
      if (nearBottom) log.scrollTop = log.scrollHeight;
      return;
    }
    const row = {
      time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
      text,
      kind,
      key
    };
    state.logEntries.push(row);
    if (state.logEntries.length > 300) {
      const removed = state.logEntries.splice(0, state.logEntries.length - 300);
      for (const item of removed) {
        item.node?.remove();
        item.messageNode?.remove();
      }
    }
    appendLogRow(row);
  }

  function reasoningLogLabel(event) {
    const scope = String(event?.scope || "translation");
    if (scope.startsWith("layout")) {
      return scope.includes("retry") ? "翻译模型正在校对排版内容" : "翻译模型正在思考";
    }
    if (scope === "guide") return "模型正在整理术语和行文风格";
    if (scope.includes("retry")) return "翻译模型正在校对译文";
    return "翻译模型正在思考";
  }

  function appendReasoningLog(event) {
    if (!String(event?.delta || "")) return;

    const label = state.settings?.translationProvider === "openai" ? "思考摘要" : reasoningLogLabel(event);
    const scope = String(event?.scope || "translation");
    const group = event?.group ? String(event.group) : "";
    const key = `reasoning:${scope}:${group}`;

    const previous = state.logEntries.at(-1);
    if (
      previous &&
      previous.kind === "reasoning" &&
      previous.key === key &&
      previous.node &&
      els["log-content"] &&
      els["log-content"].contains(previous.node)
    ) {
      const log = els["log-content"];
      const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 36;
      previous.rawText = (previous.rawText || "") + String(event.delta || "");
      updateReasoningText(previous.reasoningNode, previous.rawText);
      updateReasoningText(previous.messageReasoningNode, previous.rawText);
      if (nearBottom) log.scrollTop = log.scrollHeight;
      return;
    }

    const time = new Date().toLocaleTimeString();
    const text = label;
    const row = { time, text, kind: "reasoning", key, label, rawText: String(event.delta || ""), node: null, reasoningNode: null };
    state.logEntries.push(row);
    if (state.logEntries.length > 300) {
      const removed = state.logEntries.splice(0, state.logEntries.length - 300);
      for (const item of removed) {
        item.node?.remove();
        item.messageNode?.remove();
      }
    }

    if (els["log-content"]) appendLogRow(row);
  }

  function showOperationLog(autoOpened = false) {
    if (state.logAutoCloseTimer) {
      clearTimeout(state.logAutoCloseTimer);
      state.logAutoCloseTimer = null;
    }
    if (!autoOpened) state.logAutoOpened = false;
    else state.logAutoOpened = true;
    els["log-drawer"].hidden = false;
  }

  function hideOperationLogAfterCompletion() {
    if (!state.logAutoOpened) return;
    if (state.logAutoCloseTimer) clearTimeout(state.logAutoCloseTimer);
    // Leave the completion message visible briefly before collapsing the progress panel.
    state.logAutoCloseTimer = setTimeout(() => {
      if (!state.running.size && state.logAutoOpened) {
        els["log-drawer"].hidden = true;
        state.logAutoOpened = false;
      }
      state.logAutoCloseTimer = null;
    }, 1400);
  }

  function shouldAutoOpenOperationLog(operation) {
    // Translation starts with parsing when needed, then proceeds as either
    // stream or layout translation. Chat and document attachment work stay
    // within the sidebar and must never cover the reader with this popup.
    return ["parse", "translate", "layout", "layout-lines"].includes(String(operation || ""));
  }

  function setStatus(message, progress = null, kind = "neutral") {
    const text = normalizeUserMessage(message || "就绪");
    els["progress-label"].textContent = text;
    if (progress !== null && Number.isFinite(Number(progress))) {
      state.progress = Math.max(0, Math.min(100, Number(progress)));
      els["progress-bar"].style.width = `${state.progress}%`;
    }
    state.documentStatus = { text, kind };
    renderDocumentStatus();
  }

  function renderDocumentStatus() {
    const { text, kind } = state.layoutPDFAttachmentStatus
      ? { text: state.layoutPDFAttachmentStatus, kind: "running" }
      : state.documentStatus;
    const chip = els["document-state"];
    chip.textContent = text;
    chip.title = text;
    chip.className = `status-chip status-${kind}${state.layoutPDFAttachmentStatus ? " status-pdf" : ""}`;
  }

  function restoreIdleStatus() {
    const parsed = Boolean(state.data?.capabilities?.hasParsed || state.data?.parsed?.markdown);
    const translated = Boolean(
      state.data?.translation?.markdown
      || state.data?.layout?.meta?.complete
      || Object.keys(state.data?.layout?.translations || {}).length
    );
    setStatus(parsed ? (translated ? "可阅读" : "已解析") : "尚未解析", 0, parsed ? "success" : "neutral");
  }

  function updateOperationUI() {
    const running = state.running.size > 0;
    if (els["translate-tables-check"]) els["translate-tables-check"].disabled = (tableInteraction && !tableSupplementRunning) || tablePreferenceSaving || exportBusy;
    if (els["translate-images-check"]) els["translate-images-check"].disabled = (tableInteraction && !tableSupplementRunning) || tablePreferenceSaving || exportBusy || state.running.has("local-ocr");
    els["stop-button"].hidden = !running;
    els["translate-button"].disabled = running || !state.data?.capabilities?.canTranslate;
    els["manual-translate-button"].disabled = running || !state.data?.capabilities?.canTranslate;
    if (els["empty-parse-button"]) {
      els["empty-parse-button"].disabled = running || !state.data?.capabilities?.canTranslate;
    }
    if (els["empty-parse-only-button"]) {
      els["empty-parse-only-button"].disabled = running || !state.data?.capabilities?.canParse;
    }
    els["export-pdf-button"].disabled = running || exportBusy;
    const isChatRunning = state.running.has("chat");
    const isDocRunning = state.running.has("document");
    els["chat-send-button"].disabled = isChatRunning || isDocRunning;
    if (isChatRunning) {
      els["chat-send-button"].textContent = "响应中…";
      els["chat-send-button"].classList.add("is-loading");
    }
    else {
      els["chat-send-button"].textContent = "发送";
      els["chat-send-button"].classList.remove("is-loading");
    }
    els["chat-document-button"].disabled = isChatRunning || isDocRunning;
    if (els["copy-source-markdown-button"]) {
      els["copy-source-markdown-button"].disabled = copySourceMarkdownBusy || state.running.has("parse");
    }
    if (els["supplement-ocr-button"]) {
      const detection = state.data?.layout?.model?.lineDetection;
      els["supplement-ocr-button"].hidden = !(state.data?.parsed?.meta?.parseProvider === "paddle"
        && detection?.kind === "mixed" && detection.missingPages?.length);
      els["supplement-ocr-button"].disabled = running;
    }
    renderPendingDocuments();
    if (!running && state.progress >= 100) setTimeout(() => {
      if (!state.running.size) els["progress-bar"].style.width = "0%";
    }, 900);
  }

  async function releaseChatLockAfterTerminalEvent() {
    try {
      const result = await hostCall("operation-state", {}, { timeout: 5000 });
      const active = new Set(Array.isArray(result?.operations) ? result.operations.map(String) : []);
      if (active.has("chat")) return;
      state.running.delete("chat");
      state.stopping.delete("chat");
      updateOperationUI();
      if (!state.running.size) restoreIdleStatus();
    }
    catch (_) {
      // operation-state reconciliation will retry on the next focus tick.
    }
  }

  async function reconcileOperationState() {
    if (!hostFunction() || document.hidden) return;
    try {
      const result = await hostCall("operation-state", {}, { timeout: 5000 });
      const active = new Set(Array.isArray(result?.operations) ? result.operations.map(String) : []);
      const stopping = new Set(Array.isArray(result?.stopping) ? result.stopping.map(String) : []);
      let changed = false;
      for (const operation of [...state.running]) {
        if (!active.has(operation)) {
          state.running.delete(operation);
          changed = true;
        }
      }
      for (const operation of active) {
        if (!state.running.has(operation)) {
          state.running.add(operation);
          changed = true;
        }
      }
      for (const operation of [...state.stopping]) {
        if (!stopping.has(operation)) {
          state.stopping.delete(operation);
          changed = true;
        }
      }
      for (const operation of stopping) {
        if (!state.stopping.has(operation)) {
          state.stopping.add(operation);
          changed = true;
        }
      }
      if (changed) {
        updateOperationUI();
        if (state.stopping.size) setStatus("正在停止…", null, "running");
        else if (!state.running.size) restoreIdleStatus();
      }
    }
    catch (_) {
      // A transient tab switch can briefly detach the content bridge. The
      // next visibility/focus tick retries without disturbing a real task.
    }
  }

  function resetLayoutFontForTranslation(event) {
    const documentID = String(state.data?.item?.documentID || "");
    if (!event.complete || event.cached || !event.resetLayoutFont || !documentID || event.documentID !== documentID) return;
    const layoutReaderFonts = { ...(state.settings?.layoutReaderFonts || {}) };
    delete layoutReaderFonts[documentID];
    state.settings = { ...state.settings, layoutReaderFonts };
    state.layoutFontPt = 0;
    state.detectedLayoutFontPt = 0;
    // 重新翻译可能沿用同一配置标识，但译文和自动字号已变化，仍需重新生成PDF。
    state.data.item.layoutPDFIdentity = "";
    state.layoutPDFGenerationKey = "";
    delete document.body.dataset.userBodyFontPt;
    if (state.mode === "layout") els["reader-font-input"].value = "";
  }

  function handleEvent(event) {
    const type = String(event?.type || "");
    if (type === "document-state") {
      if (event.state?.item?.attachmentID === state.data?.item?.attachmentID) setData(event.state);
      return;
    }
    if (type === "caj-cache-cleared") {
      sourcePDFAvailable = false;
      sourcePDFLoading = false;
      sourcePDFAttachmentID = null;
      sourcePDFFailedAttachmentID = Number(state.data?.item?.attachmentID || 0);
      sourcePDFRetryBlocked = false;
      sourcePDFFittedAttachmentID = null;
      renderMode();
      return;
    }
    if (type === "close-active-dialog") {
      const activeDialog = document.querySelector("dialog[open]");
      activeDialog?.close?.();
      return;
    }
    if (type === "ensure-ai-mode") {
      setAIMode(event.mode || "web", { syncPref: false });
      return;
    }
    if (type === "toast") {
      toast(event.message || "操作失败", event.level || "error");
      return;
    }
    if (type === "update-progress") {
      const label = els["update-status-label"];
      if (label && label.classList.contains("busy") && event.message) {
        label.textContent = normalizeUserMessage(event.message);
      }
      return;
    }
    if (type === "table-preference") {
      void changeTablePreference(event.enabled, { external: true });
      return;
    }
    if (type === "image-preference") {
      void changeImagePreference(event.enabled, { external: true });
      return;
    }
    if (type === "announcements-updated") {
      state.announcements = event.announcements || null;
      updateAnnouncementUI();
      renderAnnouncementsList();
      return;
    }
    if (type === "deepseek-web-cache-warning") {
      showDeepSeekWebCacheWarningBanner(event.bytes, event.formatted);
      return;
    }
    if (type === "export-reader-pdf") {
      void exportCurrentReaderPDF(event.pane);
      return;
    }
    if (type === "operation") {
      if (event.running) {
        state.running.add(event.operation);
        if (event.stopping) state.stopping.add(event.operation);
        else state.stopping.delete(event.operation);
        if (event.operation === "layout" && !event.stopping) {
          state.layoutLiveTranslationGroups.clear();
          flushLayoutLivePreview();
        }
        if (!event.stopping && shouldAutoOpenOperationLog(event.operation)) showOperationLog(true);
      }
      else {
        state.running.delete(event.operation);
        state.stopping.delete(event.operation);
      }
      updateOperationUI();
      if (event.running && event.stopping) setStatus("正在停止…", null, "running");
      else if (event.running) setStatus("正在处理…", null, "running");
      else if (!state.running.size) {
        restoreIdleStatus();
        hideOperationLogAfterCompletion();
      }
      return;
    }
    if (type === "progress" || type === "status") {
      addLog(event.message || event.phase || "", "progress", String(event.phase || ""));
      // Events emitted by a cancelled or completed worker can reach the page
      // after its operation-finished notification. They remain useful in the
      // log, but must not resurrect the running indicator.
      if (state.running.size) {
        setStatus(event.message || event.phase || "正在处理…", event.progress ?? null, "running");
      }
      return;
    }
    if (type === "log") {
      addLog(event.message || "", "info");
      return;
    }
    if (type === "warning") {
      addLog(event.message || "", "warning");
      recordSystemMessage(event.message || "有一项内容需要核对", "warning");
      // Recoverable warnings remain available in the progress panel and message center.
      return;
    }
    if (type === "system-info") {
      const message = String(event.message || "").trim();
      if (!message) return;
      recordSystemMessage(message, "info");
      addLog(message);
      return;
    }
    if (type === "chat-usage") {
      if (isWebChatSession(event)) return;
      // Per-turn usage is retained for the message-center dialog, but it is
      // intentionally not a toast or task-log entry.
      recordSystemMessage(event.message || "", "info");
      return;
    }
    if (type === "reasoning") {
      if (isWebChatSession(event)) return;
      const isChatReasoning = String(event.scope || "") === "chat";
      // Translation/layout reasoning belongs to the running operation, not to
      // an assistant chat turn.  Keeping it in the shared chat accumulator can
      // create a phantom conversation message the next time the chat pane renders.
      if (!isChatReasoning) {
        appendReasoningLog(event);
        return;
      }
      const showReasoning = Boolean(state.settings?.chatShowReasoning ?? state.settings?.showReasoning);
      if (!showReasoning) return;
      state.reasoning += String(event.delta || "");
      state.streamingChatMessageID ||= String(event.messageID || "streaming");
      updateStreamingChatDOM();
      return;
    }
    if (type === "guide-delta" || type === "layout-raw-delta") {
      if (type === "guide-delta") {
        addLog("正在整理术语和行文风格…");
        return;
      }
      const group = Math.max(1, Number(event.group || 1));
      const attempt = String(event.attempt || "primary");
      const key = `${group}:${attempt}`;
      const previous = state.layoutLiveTranslationGroups.get(key) || {
        group,
        groupCount: Math.max(group, Number(event.groupCount || group)),
        attempt,
        text: ""
      };
      previous.groupCount = Math.max(previous.groupCount, Number(event.groupCount || 0));
      previous.text += String(event.delta || "");
      state.layoutLiveTranslationGroups.set(key, previous);
      scheduleLayoutLivePreview();
      addLog(`正在接收排版译文 ${group}/${previous.groupCount}…`);
      return;
    }
    if (type === "reader-theme") {
      if (Number(event.attachmentID) === Number(state.data?.item?.attachmentID)) applyReaderTheme(event.theme);
      return;
    }
    if (type === "reader-user-scroll") {
      state.readerSyncUntil = 0;
      state.layoutSyncLeader = event.pane === "translation" ? "translation" : "source";
      state.layoutSyncLeaderUntil = performance.now() + 900;
      els["translation-scroll"]._litmtransProgrammaticUntil = 0;
      return;
    }
    if (type === "reader-page-number") {
      if (Number(event.attachmentID) !== Number(state.data?.item?.attachmentID)) return;
      const frame = els[event.pane === "translation" ? "translation-pdf" : "source-pdf"];
      frame.dataset.pageNumber = event.total ? `${event.page} / ${event.total}` : "";
      updateReaderPageNumber();
      return;
    }
    if (type === "reader-location") {
      const page = Math.max(1, Math.trunc(Number(event.page || 1)));
      const pageRatio = Math.max(-0.15, Math.min(1.15, Number(event.pageRatio || 0)));
      const anchorRatio = Math.max(0, Math.min(1, Number(event.anchorRatio ?? .35)));
      const now = performance.now();
      if (state.data?.layout?.nativePDF && translatedPDF?.available) {
        const pane = event.pane === "translation" ? "translation" : "source";
        if (state.mode !== "layout") return;
        if (state.readerView !== "both") {
          if (state.readerView === pane) {
            state.readerSyncPage = page;
            state.readerSyncPageRatio = pageRatio;
          }
          return;
        }
        if (!state.syncScroll) return;
        if (now < state.layoutSyncLeaderUntil && state.layoutSyncLeader && state.layoutSyncLeader !== pane) return;
        state.readerSyncPage = page;
        state.readerSyncPageRatio = pageRatio;
        pendingNativePDFJump = { pane: pane === "source" ? "translation" : "source", page, pageRatio, anchorRatio, syncScroll: true };
        flushNativePDFJump();
        return;
      }
      if (event.pane === "translation") return;
      const translationDriving = state.layoutSyncLeader === "translation" && now < state.layoutSyncLeaderUntil;
      if (state.mode === "layout" && state.syncScroll && now >= state.readerSyncUntil && !translationDriving) {
        state.readerSyncPage = page;
        state.readerSyncPageRatio = pageRatio;
        alignLayoutPagePosition(els["translation-scroll"], page, pageRatio, anchorRatio);
      }
      return;
    }
    if (type === "native-pdf-reference-hover") {
      document.dispatchEvent(new CustomEvent("litmtrans-native-reference", { detail: event }));
      return;
    }
    if (type === "native-pdf-sentence-click") {
      if (state.data?.parsed?.meta?.parseProvider === "babeldoc") {
        if (event.reference) document.dispatchEvent(new CustomEvent("litmtrans-native-reference", { detail: event }));
        if (openBabelDocMedia(event)) return;
        if (sentenceHighlightEnabled && translatedPDF?.available) highlightNativePDFPair(event);
        return;
      }
      if (sentenceHighlightEnabled) highlightSentenceFromPDF(event.page, event.point);
      return;
    }
    if (type === "native-pdf-selection") {
      const text = String(event.text || "").replace(/\s+/g, " ").trim();
      const pane = event.pane === "translation" ? "translation" : "source";
      if (!text && state.nativePDFSelection?.pane !== pane) return;
      state.nativePDFSelection = text ? {
        text,
        pane,
        page: Math.max(1, Math.trunc(Number(event.page || 1))),
        pageLabel: String(event.pageLabel || ""),
        x: Number(event.x || 0),
        y: Number(event.y || 0),
        pdfRects: Array.isArray(event.pdfRects) ? event.pdfRects : []
      } : null;
      renderNativePDFSelectionToolbar();
      return;
    }
    if (type === "translation") {
      if (!state.data) return;
      state.data.translation = state.data.translation || {};
      state.data.translation.meta = { ...(state.data.translation.meta || {}), mode: event.mode, complete: Boolean(event.complete) };
      if (event.complete) {
        state.liveTranslationActive = false;
        state.liveTranslationParts = [];
        state.data.translation.markdown = String(event.markdown || "");
        // Only the completed document receives Markdown, TeX, and layout
        // rendering.  This is intentionally synchronous for a stable final
        // reader state.
        scheduleTranslationRender(true);
      }
      else if (Object.prototype.hasOwnProperty.call(event, "markdown")) {
        // Resume/checkpoint events are infrequent full snapshots. They reset
        // the plain live preview, but never invoke the Markdown renderer.
        state.liveTranslationActive = true;
        state.liveTranslationParts = [String(event.markdown || "")];
        replaceLiveTranslationPreview(state.liveTranslationParts[0]);
      }
      else if (event.delta) {
        state.liveTranslationActive = true;
        state.liveTranslationParts.push(String(event.delta));
        appendLiveTranslationPreview(String(event.delta));
      }
      setStatus(event.complete ? "全文翻译完成" : `正在翻译${event.chunkCount ? `：${event.chunk || 0}/${event.chunkCount}` : ""}`, event.complete ? 100 : null, event.complete ? "success" : "running");
      return;
    }
    if (type === "layout-translation") {
      if (!state.data) return;
      if (state.data.parsed?.meta?.parseProvider === "babeldoc") {
        if (event.complete) {
          state.layoutLiveTranslationGroups.clear();
          flushLayoutLivePreview();
          renderMode();
        }
        return;
      }
      resetLayoutFontForTranslation(event);
      state.data.layout = state.data.layout || {};
      state.data.layout.translations = event.translations || {};
      state.data.layout.model = event.model || state.data.layout.model;
      state.data.layout.meta = {
        ...(state.data.layout.meta || {}),
        ...(event.meta || {}),
        complete: Boolean(event.complete),
        translatedBlocks: event.translatedBlocks,
        totalBlocks: event.totalBlocks
      };
      // Layout geometry is a document-wide solve.  Publishing each group
      // tears down the page while formula and text measurements are changing,
      // so retain the last stable DOM and publish this model only as one unit.
      if (event.complete) {
        state.layoutLiveTranslationGroups.clear();
        flushLayoutLivePreview();
        renderLayoutPanes();
        state.layoutPublicationRevision += 1;
        queueLayoutPDFAttachmentsAfterFinalPublication();
      }
      setStatus(event.complete ? "排版翻译完成" : `排版翻译：${event.translatedBlocks || 0}/${event.totalBlocks || "?"}`, event.complete ? 100 : null, event.complete ? "success" : "running");
      return;
    }
    if (type === "chat-session") {
      if (isWebChatSession(event)) return;
      state.currentSession = event.session || state.currentSession;
      if (state.pendingComposerSubmission) {
        state.pendingComposerSubmission = null;
        state.pendingImages = [];
        state.pendingDocuments = [];
        renderPendingImages();
        renderPendingDocuments();
      }
      renderChat();
      return;
    }
    if (type === "chat-delta") {
      if (isWebChatSession(event)) return;
      state.streamingChatMessageID = String(event.messageID || "streaming");
      state.streamingChatInsertIndex = Number.isInteger(event.insertIndex) ? event.insertIndex : -1;
      state.streamingChatText += String(event.delta || "");
      updateStreamingChatDOM();
      return;
    }
    if (type === "chat-complete") {
      if (isWebChatSession(event)) return;
      void releaseChatLockAfterTerminalEvent();
      state.expandedReasoningIDs.delete(String(event.messageID || state.streamingChatMessageID || ""));
      state.streamingChatMessageID = "";
      state.streamingChatInsertIndex = -1;
      state.streamingChatText = "";
      state.reasoning = "";
      state.currentSession = event.session || state.currentSession;
      void refreshChatSessions(false);
      renderChat();
      return;
    }
    if (type === "chat-error") {
      if (isWebChatSession(event)) return;
      void releaseChatLockAfterTerminalEvent();
      state.streamingChatMessageID = "";
      state.streamingChatInsertIndex = -1;
      state.streamingChatText = "";
      state.reasoning = "";
      state.currentSession = event.session || state.currentSession;
      renderChat();
    }
  }

  function setData(data, { preserveLayout = false } = {}) {
    const previousDocumentID = String(state.data?.item?.documentID || "");
    state.data = data || null;
    applyReaderTheme(data?.readerTheme);
    const documentID = String(data?.item?.documentID || "");
    if (state.readerViewDocumentID !== documentID) {
      state.readerViewDocumentID = documentID;
      state.readerView = data?.item?.isCAJ ? "source" : "both";
    }
    if (state.paperAICacheDocumentID !== documentID) {
      state.paperAICacheDocumentID = documentID;
      state.paperAICacheStatus = {};
      renderPaperAITaskIndicators();
    }
    void refreshPaperAITaskIndicators(documentID, data);
    state.chatFollowLatest = true;
    renderedTranslationMarkdown = null;
    renderedSourceMarkdown = null;
    state.settings = mergePromptLibraryDraft(data?.settings || state.settings);
    els["translate-tables-check"].checked = state.settings?.translateTables !== false;
    els["translate-images-check"].checked = Boolean(state.settings?.translateImages);
    if (!state.aiModeInitialized) {
      state.aiModeInitialized = true;
      const preferredMode = (state.settings?.chatEngine || "deepseek_web") === "deepseek_web" ? "web" : "api";
      setAIMode(preferredMode, { syncPref: false });
    }
    const isLayoutDebug = Boolean(els["debug-boxes-check"]?.checked || state.settings?.layoutDevelopmentMode);
    document.body.classList.toggle("layout-debug", isLayoutDebug);
    if (els["debug-boxes-check"]) els["debug-boxes-check"].checked = isLayoutDebug;
    const canUseLayoutReader = Boolean(data?.capabilities?.canUseLayoutReader);
    const supportsStreamReader = data?.capabilities?.supportsStreamReader !== false;
    if (!supportsStreamReader && canUseLayoutReader) {
      state.mode = "layout";
      state.modeInitialized = true;
    }
    else if (!state.modeInitialized) {
      // Reading mode belongs to this paper, not to the global preferences.
      // Documents without a saved choice deliberately enter layout mode first.
      state.mode = data?.item?.readerMode === "stream" ? "stream" : "layout";
      state.modeInitialized = true;
    }
    else if (state.mode === "layout" && !canUseLayoutReader) {
      state.mode = "stream";
    }
    state.syncScroll = state.mode === "layout"
      ? true
      : Boolean(state.settings?.streamSyncScroll ?? state.settings?.syncScroll ?? false);
    state.sessions = data?.chat?.sessions || [];
    state.currentSession = data?.chat?.session || null;
    els["sync-scroll-check"].checked = state.syncScroll;
    const layoutFonts = state.settings?.layoutReaderFonts || {};
    // An absent per-document layout font means automatic fitting owns the body
    // font. Treating the stream reader's default as an override would replace
    // the fitted result after every render and can make dense blocks overlap.
    const savedLayoutFont = Number(layoutFonts[documentID]);
    state.layoutFontPt = Number.isFinite(savedLayoutFont) && savedLayoutFont > 0
      ? savedLayoutFont
      : 0;
    if (!preserveLayout || previousDocumentID !== documentID || state.detectedLayoutFontPt < 4) {
      state.detectedLayoutFontPt = 0;
    }
    if (HEADLESS_EXPORT) {
      state.mode = "layout";
      state.modeInitialized = true;
      state.readerView = "translation";
    }
    if (state.mode === "layout") {
      if (state.layoutFontPt > 0) document.body.dataset.userBodyFontPt = String(state.layoutFontPt);
      else delete document.body.dataset.userBodyFontPt;
      if (!HEADLESS_EXPORT) ensureSourcePDF();
    }
    // In layout mode an empty control explicitly means "automatic fitting is
    // still in progress". Showing the stream reader's unrelated 12pt default
    // here makes it look like the fitter selected 12 and invites the first
    // user adjustment to persist a false override.
    els["reader-font-input"].value = state.mode === "layout"
      ? (state.layoutFontPt || state.detectedLayoutFontPt || "")
      : (state.settings?.readerFontPt || 12);
    document.documentElement.style.setProperty(
      "--reader-font-size",
      `${Number(els["reader-font-input"].value) || Number(state.settings?.readerFontPt) || 12}pt`
    );
    renderAll({ preserveLayout });
    if (preserveLayout && state.mode === "layout") {
      const pages = [...els["translation-layout"].querySelectorAll(".layout-page")];
      if (pages.length) void ensureLayoutFit(pages);
    }
    updateOperationUI();
    if (!HEADLESS_EXPORT) {
      queueTableOpenCheck();
      queueImageOpenCheck();
    }
  }

  function applyReaderTheme(theme) {
    // Zotero 打印时会临时切换配色；这些事件不能覆盖屏幕阅读主题。
    if (document.body?.dataset?.printSnapshot) return;
    if (!theme || !CSS.supports("color", theme.background) || !CSS.supports("color", theme.foreground)) return;
    const root = document.documentElement;
    root.style.setProperty("--reader-paper", theme.background);
    root.style.setProperty("--reader-ink", theme.foreground);
    root.dataset.readerTheme = "true";
    SentenceHighlight.retheme(document, theme);
    if (typeof window !== "undefined") {
      window.LitMTrans?.ReaderImages?.setTheme(theme);
      window.LitMTransBookReader?.applyTheme?.(theme);
    }
  }

  async function syncReaderTheme() {
    const attachmentID = Number(state.data?.item?.attachmentID || 0);
    if (!attachmentID) return;
    try {
      const theme = await hostCall("reader-theme");
      if (Number(state.data?.item?.attachmentID || 0) === attachmentID) applyReaderTheme(theme);
    }
    catch (_) {}
  }

  function ensureSourcePDF() {
    if (state.mode !== "layout") return;
    const attachmentID = Number(state.data?.item?.attachmentID || 0);
    if (!attachmentID || attachmentID === sourcePDFAttachmentID) return;
    if (sourcePDFFailedAttachmentID === attachmentID) return;
    sourcePDFAttachmentID = attachmentID;
    sourcePDFFailedAttachmentID = null;
    sourcePDFRetryBlocked = false;
    sourcePDFFittedAttachmentID = null;
    sourcePDFFirstPageWidth = 0;
    delete els["source-pdf"].dataset.pageNumber;
    sourcePDFFitRetries = 0;
    sourcePDFAvailable = false;
    sourcePDFLoading = true;
    void hostCall("initialize-pdf-preview").then(result => {
      if (Number(state.data?.item?.attachmentID || 0) !== attachmentID) return;
      if (result?.initializing) {
        sourcePDFLoading = false;
        sourcePDFFailedAttachmentID = attachmentID;
        sourcePDFRetryBlocked = true;
        renderMode();
        toast("PDF初始化仍未结束，请关闭标签页后重新打开", "error");
        return;
      }
      sourcePDFAvailable = Boolean(result?.available);
      if (sourcePDFAvailable) {
        applyReaderTheme(result.theme);
        els["translation-layout"]?._litmtransBgManager?.refreshVisible?.();
      }
      sourcePDFLoading = false;
      sourcePDFRetryBlocked = false;
      if (!sourcePDFAvailable) {
        sourcePDFFailedAttachmentID = attachmentID;
      }
      renderMode();
    }).catch(error => {
      if (Number(state.data?.item?.attachmentID || 0) === attachmentID) {
        sourcePDFLoading = false;
        sourcePDFFailedAttachmentID = attachmentID;
        sourcePDFRetryBlocked = false;
        renderMode();
      }
      toast(error.message, "error");
    });
  }

  function retrySourcePDF() {
    const attachmentID = Number(state.data?.item?.attachmentID || 0);
    if (!attachmentID) return;
    sourcePDFAttachmentID = null;
    sourcePDFFailedAttachmentID = null;
    sourcePDFRetryBlocked = false;
    sourcePDFAvailable = false;
    sourcePDFLoading = false;
    renderMode();
  }

  function scheduleSourcePDFFit(force = false) {
    const attachmentID = Number(state.data?.item?.attachmentID || 0);
    if (!sourcePDFAvailable || !attachmentID) return;
    if (!force && sourcePDFFittedAttachmentID === attachmentID) return;
    sourcePDFFittedAttachmentID = attachmentID;
    if (sourcePDFFitFrame) cancelAnimationFrame(sourcePDFFitFrame);
    sourcePDFFitFrame = requestAnimationFrame(() => {
      sourcePDFFitFrame = requestAnimationFrame(() => {
        sourcePDFFitFrame = 0;
        void hostCall("fit-pdf-preview", { attachmentID }).then(result => {
          if (attachmentID !== sourcePDFAttachmentID) return;
          if (result?.firstPageWidth > 0 && result.firstPageWidth !== sourcePDFFirstPageWidth) {
            sourcePDFFirstPageWidth = result.firstPageWidth;
            const layout = els["translation-layout"];
            if (layout.querySelector(".layout-page-wrap[data-mixed-width]")) queueLayoutPageScaleRefresh(layout);
          }
          if (!result?.available) {
            sourcePDFFittedAttachmentID = null;
            if (sourcePDFFitRetries++ < 5) setTimeout(() => scheduleSourcePDFFit(), 120);
          }
        }).catch(() => {
          sourcePDFFittedAttachmentID = null;
          if (sourcePDFFitRetries++ < 5) setTimeout(() => scheduleSourcePDFFit(), 120);
        });
      });
    });
  }

  function renderAll({ preserveLayout = false } = {}) {
    const data = state.data;
    if (!data) return;
    els["document-title"].textContent = data.item?.title || "LitMTrans";
    els["document-subtitle"].textContent = data.item?.isCAJ
      ? `${data.item?.fileName || "附件"} · 已转换为 PDF`
      : (data.item?.fileName || "附件");
    updateCapabilities();
    renderStreamPanes();
    if (!preserveLayout) renderLayoutPanes();
    renderMode();
    renderChatSessions();
    renderChat();
    renderPendingDocuments();
    renderSelection();
    populateSettings(state.settings);
    const parsed = Boolean(data.parsed?.markdown);
    const translated = Boolean(data.translation?.markdown);
    setStatus(parsed ? (translated ? "可阅读" : "已解析") : "尚未解析", parsed ? 0 : 0, parsed ? "success" : "neutral");
  }

  function updateCapabilities() {
    const caps = state.data?.capabilities || {};
    const supportsStream = caps.supportsStreamReader !== false;
    els["translate-button"].disabled = !caps.canTranslate || state.running.size > 0;
    els["manual-translate-button"].disabled = !caps.canTranslate || state.running.size > 0;
    els["layout-mode-button"].disabled = !caps.canUseLayoutReader;
    els["layout-mode-button"].title = caps.canUseLayoutReader
      ? "按原始PDF页面布局阅读；排版译文会在翻译后显示"
      : "排版阅读仅支持PDF附件";
    if (els["stream-mode-button"]) {
      els["stream-mode-button"].disabled = !supportsStream;
      els["stream-mode-button"].title = supportsStream
        ? "按流式Markdown阅读"
        : "当前文献由 BabelDoc 本地解析，仅支持排版阅读";
    }
    if (els["copy-source-markdown-button"]) {
      els["copy-source-markdown-button"].hidden = !supportsStream;
    }
  }

  function renderStreamPanes() {
    const parseProvider = state.data?.parsed?.meta?.parseProvider;
    // MinerU can misread PDF equation-reference parentheses as `\~2!`.
    // Normalize only the display copy; parsed Markdown remains byte-for-byte
    // available for cache identity, retranslation, and export.
    const source = Markdown.repairEquationReferenceTranslation(
      "",
      String(state.data?.parsed?.markdown || "")
    );
    if (source !== renderedSourceMarkdown) {
      if (source) {
        renderMarkdownInto(els["source-content"], source, { syncAnchors: true, imageLoading: "eager", parseProvider });
        linkifyStreamDocument(els["source-content"], "stream-source");
      }
      else els["source-content"].replaceChildren();
      renderedSourceMarkdown = source;
    }
    const liveTranslation = state.liveTranslationActive;
    const translation = liveTranslation
      ? state.liveTranslationParts.join("")
      : String(state.data?.translation?.markdown || state.data?.translation?.live || "");
    const stale = Boolean(state.data?.translation?.stale);
    els["translation-placeholder"].hidden = Boolean(translation);
    const placeholderTitle = els["translation-placeholder"].querySelector("h2");
    const placeholderText = els["translation-placeholder"].querySelector("p");
      if (placeholderTitle) placeholderTitle.textContent = stale ? "当前译文已失效" : "尚无译文";
    if (placeholderText) {
      placeholderText.textContent = stale
        ? (state.data?.translation?.error || "解析正文已变化，请重新翻译当前文档。")
        : "点击“翻译”即可翻译当前阅读模式。";
    }
    els["translation-content"].hidden = !translation || state.mode !== "stream";
    if (translation !== renderedTranslationMarkdown) {
      if (liveTranslation) replaceLiveTranslationPreview(translation);
      else if (translation) {
        renderMarkdownInto(els["translation-content"], translation, { syncAnchors: true, imageLoading: "eager", parseProvider });
        linkifyStreamDocument(els["translation-content"], "stream-translation");
      }
      else els["translation-content"].replaceChildren();
      renderedTranslationMarkdown = translation;
    }
  }

  function liveTranslationPreviewNode() {
    const container = els["translation-content"];
    // Delta events bypass renderStreamPanes for performance, so they must
    // perform the small visibility transition that a full render normally
    // handles. Without this, the preview accumulates while still hidden and
    // appears only when the final Markdown render arrives.
    els["translation-placeholder"].hidden = true;
    container.hidden = state.mode !== "stream";
    let preview = container.querySelector(".translation-live-preview");
    if (!preview) {
      preview = document.createElement("pre");
      preview.className = "translation-live-preview streaming-cursor";
      container.replaceChildren(preview);
    }
    return preview;
  }

  function replaceLiveTranslationPreview(text) {
    const preview = liveTranslationPreviewNode();
    preview.textContent = String(text || "");
  }

  function appendLiveTranslationPreview(delta) {
    const preview = liveTranslationPreviewNode();
    const text = String(delta || "");
    if (!text) return;
    // Use bounded text nodes instead of repeatedly assigning one ever-growing
    // textContent string.  This keeps a long streaming translation linear in
    // allocation while retaining a single, cheap plain-text preview.
    let tail = preview.lastChild;
    if (!tail || tail.nodeType !== Node.TEXT_NODE || tail.data.length > 8192) {
      tail = document.createTextNode("");
      preview.appendChild(tail);
    }
    tail.data += text;
    requestAnimationFrame(() => keepTranslationAtLatest(true));
  }

  function translationIsNearBottom() {
    const scroll = els["translation-scroll"];
    return scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 120;
  }

  function keepTranslationAtLatest(shouldFollow) {
    if (!shouldFollow) return;
    const scroll = els["translation-scroll"];
    scroll.scrollTop = Math.max(0, scroll.scrollHeight - scroll.clientHeight);
  }

  function flushTranslationRender(shouldFollow = translationIsNearBottom()) {
    if (translationRenderTimer) {
      clearTimeout(translationRenderTimer);
      translationRenderTimer = null;
    }
    translationRenderQueued = false;
    renderStreamPanes();
    requestAnimationFrame(() => keepTranslationAtLatest(shouldFollow));
  }

  function scheduleTranslationRender(complete = false) {
    if (complete) {
      // A partial stream may have fallen back to plain text because a formula
      // or tag was temporarily incomplete. Always render the final payload
      // again, even when its text equals the last streamed payload.
      renderedTranslationMarkdown = null;
      flushTranslationRender(translationIsNearBottom() || state.running.has("translate"));
      return;
    }
    if (translationRenderQueued) return;
    translationRenderQueued = true;
    translationRenderTimer = setTimeout(() => {
      translationRenderTimer = null;
      translationRenderQueued = false;
      const shouldFollow = translationIsNearBottom();
      renderStreamPanes();
      requestAnimationFrame(() => keepTranslationAtLatest(shouldFollow));
    }, 100);
  }

  function hasLayoutLivePreview() {
    return state.layoutLiveTranslationGroups.size > 0;
  }

  function renderLayoutLivePreview() {
    const active = hasLayoutLivePreview();
    const container = els["translation-content"];
    if (!active) {
      container.replaceChildren();
      return;
    }
    const fragment = document.createDocumentFragment();
    const heading = document.createElement("div");
    heading.className = "layout-live-preview-heading";
    heading.textContent = "正在生成译文，完成后会自动恢复页面排版";
    fragment.appendChild(heading);
    const groups = [...state.layoutLiveTranslationGroups.values()]
      .sort((first, second) => first.group - second.group || first.attempt.localeCompare(second.attempt));
    for (const item of groups) {
      const section = document.createElement("section");
      section.className = "layout-live-preview-group";
      const title = document.createElement("div");
      title.className = "layout-live-preview-group-title";
      title.textContent = `第 ${item.group}/${item.groupCount} 部分${item.attempt === "retry" ? "（校对中）" : ""}`;
      const text = document.createElement("pre");
      text.className = "layout-live-preview-text streaming-cursor";
      text.textContent = item.text;
      section.append(title, text);
      fragment.appendChild(section);
    }
    container.replaceChildren(fragment);
  }

  function flushLayoutLivePreview(shouldFollow = translationIsNearBottom()) {
    if (layoutLivePreviewRenderTimer) {
      clearTimeout(layoutLivePreviewRenderTimer);
      layoutLivePreviewRenderTimer = null;
    }
    layoutLivePreviewRenderQueued = false;
    renderLayoutLivePreview();
    renderMode();
    if (hasLayoutLivePreview()) requestAnimationFrame(() => keepTranslationAtLatest(shouldFollow));
  }

  function scheduleLayoutLivePreview() {
    if (layoutLivePreviewRenderQueued) return;
    layoutLivePreviewRenderQueued = true;
    layoutLivePreviewRenderTimer = setTimeout(() => {
      layoutLivePreviewRenderTimer = null;
      layoutLivePreviewRenderQueued = false;
      flushLayoutLivePreview();
    }, 80);
  }

  function splitTeXEquationTag(value) {
    const raw = String(value || "").trim()
      .replace(/^\\\[|\\\]$/g, "")
      .replace(/^\$\$|\$\$$/g, "")
      .trim();
    const match = raw.match(/\\tag\s*\{([^{}]+)\}\s*,?\s*$/);
    if (!match) return { body: raw, number: "" };
    return {
      body: raw.slice(0, match.index).replace(/,\s*$/, "").trim(),
      number: String(match[1] || "").trim()
    };
  }

  function formulaTeXWithoutTag(value) {
    const raw = String(value || "").trim();
    const equation = splitTeXEquationTag(raw);
    if (!equation.number) return raw;
    for (const [open, close] of [["\\[", "\\]"], ["$$", "$$"], ["\\(", "\\)"], ["$", "$"]]) {
      if (raw.startsWith(open) && raw.endsWith(close)) return `${open}${equation.body}${close}`;
    }
    return equation.body;
  }

  // 默认按内容类型保留换行；仅实验时开启模型换行全量保留。
  const LAYOUT_PRESERVE_MODEL_LINE_BREAKS = false;

  function decodeCommonLayoutEntities(text) {
    let value = String(text || "");
    if (!/&(?:amp|lt|gt|quot|apos|#39|#x27);/i.test(value)) return value;
    // 解析器或机翻结果常自带文本实体；先还原再交给 Markdown.renderInline 单次安全转义，
    // 避免页面出现字面 &amp; / &lt; / &quot; / &#39;，同时不把 &lt;sup&gt; 等还原成白名单标签。
    const decodeOnce = str => str
      .replace(/&quot;/gi, '"')
      .replace(/&(?:apos|#39|#x27);/gi, "'")
      .replace(/&lt;(?!\/?(?:sup|sub|br)\b)/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&amp;/gi, "&");
    value = decodeOnce(value);
    if (/&(?:amp|lt|gt|quot|apos|#39|#x27);/i.test(value)) value = decodeOnce(value);
    return value;
  }

  function renderLayoutTranslatedText(text, preserveLineBreaks = false) {
    // Layout translations are stored as plain text blocks.  Models can retain
    // TeX but omit its delimiters (for example `\\sigma _ { t }`), which
    // makes the inline renderer show the source literally.  Use the same
    // deliberately narrow repair path used for rendered chat replies.
    // Never trust persisted model text to be DOM-safe. Older cache entries
    // may contain JSON escape artefacts such as U+0008 from `\boldsymbol`.
    const source = decodeCommonLayoutEntities([...String(text || "")].filter(character => {
      const code = character.codePointAt(0);
      return code === 9 || code === 10 || code === 13 || (code >= 32 && !(code >= 0xD800 && code <= 0xDFFF));
    }).join(""));
    const normalized = Markdown.normalizeEscapedTeXDelimiters
      ? Markdown.normalizeEscapedTeXDelimiters(source)
      : source;
    const repaired = Markdown.normalizeBareTeXFragments
      ? Markdown.normalizeBareTeXFragments(normalized)
      : normalized;
    if (LAYOUT_PRESERVE_MODEL_LINE_BREAKS) {
      return Markdown.renderInline(repaired, { resolveImage: imageResolver, preserveLineBreaks: true });
    }
    return Markdown.renderInline(preserveLineBreaks ? repaired.replace(/\r\n?|\n/g, "<br />") : repaired, { resolveImage: imageResolver });
  }

  function renderLayoutTocRows(rows) {
    return (rows || []).map(row => {
      if (row?.gap) return '<div class="toc-gap" aria-hidden="true"></div>';
      if (!row?.page) {
        return `<div class="toc-unparsed">${U.escapeHTML(String(row?.text || ""))}</div>`;
      }
      const level = Math.max(0, Math.min(8, Number(row.level || 0)));
      return (
        `<div class="toc-row toc-level-${level}" style="--toc-level:${level}">` +
        `<span class="toc-label"><span class="toc-number">${U.escapeHTML(String(row.number || ""))}</span> ` +
        `<span class="toc-title">${U.escapeHTML(String(row.title || ""))}</span></span>` +
        '<span class="toc-leader" aria-hidden="true"></span>' +
        `<span class="toc-page">${U.escapeHTML(String(row.page || ""))}</span></div>`
      );
    }).join("");
  }

  function layoutBlockHTML(block, translated, useTranslation = false) {
    if (useTranslation && block.translatedTableHTML) {
      return `<div class="layout-table-original">${layoutBlockHTML({ ...block, translatedTableHTML: "" }, "", false)}</div>`
        + `<div class="layout-translated-table" hidden="hidden">${block.translatedTableHTML}</div>`;
    }
    if (block.kind === "image" && block.imageURL) {
      const ocrDebugHTML = useTranslation && block.imageOCRDebugBoxes?.length
        ? block.imageOCRDebugBoxes.map(item => {
          const statusLabel = item.status === "translated" ? "已翻译" : item.status === "skipped" ? "未翻译/跳过" : item.status === "protected" ? "保留原文" : "仅识别";
          const tip = [`OCR识别（${statusLabel}）`, `原文：${item.text || "(空)"}`, item.translatedText ? `译文：${item.translatedText}` : ""].filter(Boolean).join("\n");
          return `<span class="layout-image-ocr-debug-box" data-box="${U.escapeAttribute(JSON.stringify(item.bbox))}" data-ocr-status="${U.escapeAttribute(item.status || "ocr")}" data-debug-title="${U.escapeAttribute(tip)}"></span>`;
        }).join("")
        : "";
      if (useTranslation && block.translatedImageLabels?.length) {
        return `<div class="layout-image-translation" data-protected-boxes="${U.escapeAttribute(JSON.stringify(block.imageProtectedBoxes || []))}"><img src="${U.escapeAttribute(block.imageURL)}" alt="" loading="lazy" decoding="async" />`
          + block.translatedImageLabels.map(label => `<span class="layout-image-label" hidden="hidden" data-box="${U.escapeAttribute(JSON.stringify(label.bbox))}"${Array.isArray(label.poly) ? ` data-poly="${U.escapeAttribute(JSON.stringify(label.poly))}"` : ""} data-rotation="${Number.isFinite(Number(label.rotation)) ? Number(label.rotation) : 0}" data-source-text="${U.escapeAttribute(label.sourceText || '')}">${U.escapeHTML(label.text)}</span>`).join("")
          + `</div>${ocrDebugHTML}`;
      }
      return `<img src="${U.escapeAttribute(block.imageURL)}" alt="" loading="lazy" decoding="async" />${ocrDebugHTML}`;
    }
    if (block.kind === "table" && block.tableHTML) {
      return `<div class="layout-table-wrap">${block.tableHTML}</div>`;
    }
    if (block.kind === "code") {
      const language = String(block.codeLanguage || "text");
      return (
        `<pre class="layout-code" data-code-language="${U.escapeAttribute(language)}">` +
        `<code>${U.escapeHTML(String(block.text || ""))}</code></pre>`
      );
    }
    if (block.kind === "formula") {
      const formula = block.formulas?.[0] || block.text || "";
      const formulaID = block.formulaItems?.[0]?.id || block.id || "";
      const equation = splitTeXEquationTag(formula);
      const number = equation.number
        ? `<span class="layout-equation-number">(${U.escapeHTML(equation.number)})</span>`
        : "";
      const numberRight = Number(block.numberRight);
      const numberStyle = equation.number && Number.isFinite(numberRight) && Array.isArray(block.bbox)
        ? ` style="--equation-number-right:${(numberRight - Number(block.bbox[0] || 0)).toFixed(2)}px"`
        : "";
      return (
        `<div class="layout-formula-target layout-equation-text${equation.number ? " has-number" : ""}"${numberStyle} ` +
        `data-formula-id="${U.escapeAttribute(formulaID)}" data-formula-tex="${U.escapeAttribute(formula)}">` +
        `<span class="layout-equation-formula">${Markdown.renderTeX(equation.body || formula, true)}</span>${number}</div>`
      );
    }
    if (!translated && block.sourceHTML) return markLayoutCitationSupers(restoreLayoutDOIWraps(block.sourceHTML, block.text, true), block.sourceHTML);
    translated = restoreLayoutDOIWraps(translated, block.text);
    const html = useTranslation
      ? renderLayoutTranslatedText(translated, Layout?.isKeywordListText?.(block.text))
      : Markdown.renderInline(decodeCommonLayoutEntities(translated), { resolveImage: imageResolver });
    return markLayoutCitationSupers(html, block.sourceHTML || Markdown.renderInline(decodeCommonLayoutEntities(String(block.text || "")), { resolveImage: imageResolver }));
  }

  function placeLayoutNode(node, bbox, page) {
    const [left, top, right, bottom] = bbox || [0, 0, 1, 1];
    node.style.left = `${left / page.width * 100}%`;
    node.style.top = `${top / page.height * 100}%`;
    node.style.width = `${Math.max(.1, (right - left) / page.width * 100)}%`;
    node.style.height = `${Math.max(.1, (bottom - top) / page.height * 100)}%`;
  }

  function restoreLayoutDOIWraps(content, sourceText, html = false) {
    let result = String(content || "");
    const source = String(sourceText || "");
    // 只拼接原文记录的 DOI 换行，保留标识符中的连字符。
    const pattern = /(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:[ \t]*)?\b10\.(?:[ \t]*\r?\n[ \t]*)?\d{4,9}\/(?:[ \t]*\r?\n[ \t]*)?[^\s<>"\u3400-\u9fff]+(?:[ \t]*\r?\n[ \t]*(?!PMID\b|https?:|doi:|\d+[.)]\s)[A-Za-z0-9][^\s<>"\u3400-\u9fff]*)*/gi;
    for (const match of source.matchAll(pattern)) {
      let raw = match[0];
      if (!/[\r\n]/.test(raw)) continue;
      const pieces = raw.split(/([ \t]*\r?\n[ \t]*)/);
      raw = pieces[0];
      for (let index = 2; index < pieces.length; index += 2) {
        const continuation = pieces[index];
        // 换行本身不足以证明延续；普通英文单词保留为后续正文。
        if (!/\d/.test(continuation) && !raw.endsWith('/') && !continuation.startsWith('/')) break;
        raw += pieces[index - 1] + continuation;
      }
      if (!/[\r\n]/.test(raw)) continue;
      const escaped = html ? U.escapeHTML(raw) : raw;
      const wrapped = escaped.split(/[ \t]*\r?\n[ \t]*/)
        .map(piece => piece.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s*');
      const joined = raw.replace(/[ \t]*\r?\n[ \t]*/g, '');
      result = result.replace(new RegExp(wrapped, 'g'), () => html ? U.escapeHTML(joined) : joined);
    }
    return result;
  }

  function layoutPartHTML(part, useTranslation) {
    const translated = String(part?.translatedText || "");
    const sourceHTML = part?.html || Markdown.renderInline(decodeCommonLayoutEntities(String(part?.text || "")), { resolveImage: imageResolver });
    const html = useTranslation && translated
      ? renderLayoutTranslatedText(restoreLayoutDOIWraps(translated, part.text), Layout?.isKeywordListText?.(part.text))
      : !useTranslation && part?.html ? restoreLayoutDOIWraps(part.html, part.text, true)
      : Markdown.renderInline(decodeCommonLayoutEntities(restoreLayoutDOIWraps(part?.text, part?.text)), { resolveImage: imageResolver });
    return markLayoutCitationSupers(html, sourceHTML);
  }

  function markLayoutCitationSupers(html, sourceHTML) {
    if (!/<sup\b|litmtrans-math-inline|katex/i.test(html) || !/<sup\b|litmtrans-math-inline|katex/i.test(sourceHTML)) return html;
    const source = document.createElement('div'), rendered = document.createElement('div');
    safeSetElementHTML(source, sourceHTML);
    safeSetElementHTML(rendered, html);
    const normalize = text => text.replace(/\s/g, '').replace(/[–−—]/g, '-').replace(/^[\[【]+|[\]】]+$/g, '');
    const expandNumbers = text => {
      const clean = normalize(text);
      const numbers = new Set();
      for (const token of clean.split(/[,，;；]+/)) {
        const range = token.match(/^(\d+)(?:-(\d+))?$/);
        if (!range) return null;
        const start = Number(range[1]), end = range[2] ? Number(range[2]) : start;
        if (end < start || end - start > 40) return null;
        for (let n = start; n <= end; n++) numbers.add(n);
      }
      return numbers.size ? numbers : null;
    };
    const eligible = (sup, text = sup.textContent, math = false) => {
      if ((math ? sup.parentElement : sup)?.closest('a, code, pre, .layout-formula, .katex, .litmtrans-math')) return false;
      if (!/^\s*[\[【]?\s*\d+(?:\s*[-–−—]\s*\d+)?(?:\s*[,，;；]\s*\d+(?:\s*[-–−—]\s*\d+)?)*\s*[\]】]?\s*$/.test(text)) return false;
      const before = sup.previousSibling;
      if (before?.nodeType === Node.ELEMENT_NODE && (before.matches('sub, sup, .katex, .litmtrans-math') || before.querySelector('.katex, .litmtrans-math'))) return false;
      // 普通 HTML 中的变量和单位指数也不作为文献引用。
      return !/(?:^|[^A-Za-z])(?:[A-Za-z]|cm|mm|km|kg|ms|mol|Pa|Hz)\s*$/.test(before?.textContent || '');
    };
    // Paddle 会把独立的引用上标输出为数学表达式，运行时转成普通上标后复用链接逻辑。
    const normalizeMath = root => {
      for (const node of root.querySelectorAll('.litmtrans-math-inline[title], .katex')) {
        if (!root.contains(node)) continue;
        const tex = node.getAttribute('title') || node.querySelector('annotation[encoding="application/x-tex"]')?.textContent || '';
        const match = tex.match(/^\s*(?:\{\s*\})?\s*\^\s*\{\s*[\[【]?\s*([\d\s,，;；–−—-]+)\s*[\]】]?\s*\}\s*$/);
        if (!match || !eligible(node, match[1], true)) continue;
        const sup = document.createElement('sup');
        sup.textContent = match[1].trim();
        node.replaceWith(sup);
      }
    };
    normalizeMath(source);
    normalizeMath(rendered);
    const sourceTokens = new Set();
    const sourceNumbers = new Set();
    for (const sup of source.querySelectorAll('sup')) {
      if (!eligible(sup)) continue;
      sourceTokens.add(normalize(sup.textContent));
      const nums = expandNumbers(sup.textContent);
      if (nums) for (const n of nums) sourceNumbers.add(n);
    }
    for (const sup of rendered.querySelectorAll('sup')) {
      if (!eligible(sup)) continue;
      const token = normalize(sup.textContent);
      const nums = expandNumbers(sup.textContent);
      if (sourceTokens.has(token) || (nums && [...nums].every(n => sourceNumbers.has(n)))) {
        sup.dataset.layoutCitation = '1';
      }
    }
    return rendered.innerHTML;
  }

  function appendLayoutDebugLines(node, lines, bbox, page) {
    if (!state.settings?.layoutDevelopmentMode || !Array.isArray(lines)) return;
    const width = Math.max(1, Number(bbox?.[2] || 0) - Number(bbox?.[0] || 0));
    const height = Math.max(1, Number(bbox?.[3] || 0) - Number(bbox?.[1] || 0));
    for (const line of lines) {
      if (!Array.isArray(line) || line.length < 4) continue;
      const overlay = document.createElement("span");
      overlay.className = "layout-line-debug-box";
      overlay.style.left = `${(line[0] - bbox[0]) / width * 100}%`;
      overlay.style.top = `${(line[1] - bbox[1]) / height * 100}%`;
      overlay.style.width = `${Math.max(.2, (line[2] - line[0]) / width * 100)}%`;
      overlay.style.height = `${Math.max(.2, (line[3] - line[1]) / height * 100)}%`;
      node.appendChild(overlay);
    }
  }

  function hasStackedSourceTextLines(stream, page) {
    if (stream.debugRole !== "text" || stream.styleKind !== "text" || stream.refsOnly
        || stream.bodyInherited || stream.textRegion || stream.items?.length !== 1) return false;
    const item = stream.items[0];
    if (item.type !== "text" || item.fromList || item.symbolGlossary) return false;
    return Boolean(Layout?.collapsedSourceTextLines({
      type: "text", bbox: stream.bbox, lineCount: item.originalLineCount || 1
    }, page.restoration?.ocrBoxes).length);
  }

  function buildFlowStreamNode(stream, page, useTranslation) {
    const node = document.createElement("div");
    const roles = String(stream.debugRole || "text").replace(/[^a-z0-9_-]+/gi, "-");
    node.className = `layout-flow-stream debug-${roles}`;
    if (stream.refsOnly) node.classList.add("refs");
    const fromList = (stream.items || []).some(item => item.fromList || item.parts?.some(part => part.fromList));
    if (fromList) node.classList.add("from-list");
    if (stream.equationDense) node.classList.add("equation-dense");
    const sourceTocRows = (stream.items || []).flatMap(item => Array.isArray(item.tocRows) ? item.tocRows : []);
    const translatedTocText = (stream.items || [])
      .map(item => String(item.translatedText || ""))
      .filter(Boolean)
      .join("\n");
    const tocRows = useTranslation
      ? (Layout?.parseTocTextRows?.(translatedTocText, sourceTocRows.length > 0) || null)
      : (sourceTocRows.length ? sourceTocRows : null);
    const isToc = Boolean(sourceTocRows.length && tocRows?.length);
    if (isToc) node.classList.add("toc-stream");
    const originalLineCount = (stream.items || []).reduce((sum, item) =>
      sum + Number(item.originalLineCount || item.parts?.reduce((partSum, part) => partSum + Number(part.originalLineCount || 0), 0) || 0), 0);
    const paragraphCount = (stream.items || []).reduce((sum, item) =>
      sum + (Array.isArray(item.paragraphs) && item.paragraphs.length ? item.paragraphs.length : 1), 0);
    const originalLines = isToc || (stream.items || []).length > 1 || paragraphCount > 1 || originalLineCount > 1
      || (useTranslation && LAYOUT_PRESERVE_MODEL_LINE_BREAKS && /[\r\n]/.test(translatedTocText))
      || hasStackedSourceTextLines(stream, page) ? "multi" : "single";
    const [left, , right] = stream.bbox || [0, 0, 0, 0];
    const symmetry = Math.abs(left - (page.width - right)) / Math.max(1, right - left) <= .07;
    node.dataset.flowKind = stream.refsOnly ? "ref_text" : "text";
    node.dataset.styleKind = stream.styleKind || "text";
    node.dataset.bodyInherited = stream.bodyInherited ? "1" : "0";
    node.dataset.originalLines = originalLines;
    node.dataset.singleLineAlign = originalLines === "single" && stream.debugRole === "text" && symmetry ? "center" : "left";
    node.dataset.fromList = fromList ? "1" : "0";
    node.dataset.equationDense = stream.equationDense ? "1" : "0";
    node.dataset.toc = isToc ? "1" : "0";
    node.dataset.columnKey = String(stream.columnKey || "");
    node.dataset.blockID = String(stream.items?.[0]?.id || stream.items?.[0]?.parts?.[0]?.id || "");
    placeLayoutNode(node, stream.bbox, page);
    const baseFont = Math.max(4, Number(stream.fontSize || 7.6));
    const baseLineRatio = Math.max(1, Number(stream.lineHeight || 1.16));
    node.dataset.baseFont = String(baseFont);
    node.dataset.baseLineRatio = String(baseLineRatio);
    // Store fitting values in source-page coordinates while applying styles in
    // the reader's canonical 920px page coordinate system.
    node.dataset.lineRatio = String(baseLineRatio);
    node.dataset.layoutFontScale = "1";
    node.dataset.pageHeight = String(Math.max(1, Number(page.height) || 1));
    node.style.fontSize = `calc(${baseFont}px * var(--layout-scale))`;
    node.style.lineHeight = String(baseLineRatio);
    node.style.setProperty("--para-gap", `${Math.max(0, Number(stream.paragraphGap || .16))}em`);
    if (isToc) {
      safeSetElementHTML(node, renderLayoutTocRows(tocRows));
      if (useTranslation) {
        const originals = sourceTocRows.filter(row => !row.gap);
        const rows = [...node.querySelectorAll(".toc-row, .toc-unparsed")];
        if (rows.length === originals.length) rows.forEach((row, index) => {
          const source = originals[index];
          const text = source.text || [source.number, source.title, source.page].filter(Boolean).join(" ");
          rememberSentenceSource(row, stream.bbox, [{ text }], false);
        });
      }
    }
    else {
      const paragraphs = (stream.items || []).flatMap(item =>
        Array.isArray(item.paragraphs) && item.paragraphs.length
          ? item.paragraphs
          : [{ parts: item.parts || [item], indent: item.indent || 0 }]);
      for (const paragraph of paragraphs) {
        const paragraphNode = document.createElement("div");
        paragraphNode.className = stream.refsOnly ? "flow-ref" : "flow-para";
        const parts = Array.isArray(paragraph.parts) ? paragraph.parts : [];
        if (!stream.refsOnly && Number(paragraph.indent || 0) > 0) {
          paragraphNode.style.textIndent = `calc(${Number(paragraph.indent)}px * var(--layout-scale))`;
        }
        const htmlParts = [];
        for (let index = 0; index < parts.length; index++) {
          const part = parts[index];
          const previous = parts[index - 1];
          const separator = index && !/[-−–]\s*$/.test(String(previous?.text || "")) ? " " : "";
          htmlParts.push(separator, layoutPartHTML(part, useTranslation));
        }
        safeSetElementHTML(paragraphNode, htmlParts.join(""));
        if (!stream.refsOnly) {
          const plainPara = String(paragraphNode.textContent || "").replace(/\s+/g, " ").trim();
          // 含长裸 URL / ORCID 的短段落保持左对齐，避免折行时两端对齐把前面英文词拉散。
          if (plainPara.length <= 120 && /https?:\/\/\S{16,}/i.test(plainPara)) {
            paragraphNode.style.textAlign = "left";
          }
        }
        for (const part of parts) {
          if (part.id) paragraphNode.dataset.blockID ||= part.id;
        }
        if (useTranslation && parts.length) {
          const boxes = parts.map(part => part.bbox).filter(box => box?.length === 4);
          const bbox = boxes.length ? boxes.reduce((a, b) => [
            Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])
          ]) : stream.bbox;
          rememberSentenceSource(paragraphNode, bbox, parts);
        }
        node.appendChild(paragraphNode);
      }
    }
    const debugLines = (stream.items || []).flatMap(item => item.debugLines || item.parts?.flatMap(part => part.debugLines || []) || []);
    appendLayoutDebugLines(node, debugLines, stream.bbox, page);
    return node;
  }

  function buildAbsoluteLayoutNode(block, page, useTranslation) {
    const node = document.createElement("div");
    const safeType = String(block.type || "unknown").replace(/[^a-z0-9_-]+/gi, "-");
    node.className = `layout-block type-${safeType} layout-${block.kind || "text"}`;
    if (block.type === "title") node.classList.add("layout-title");
    if (block.mainTitle) {
      node.classList.add("main-title");
      const [left, , right] = block.bbox || [0, 0, 0, 0];
      const symmetric = Math.abs(left - (page.width - right)) / Math.max(1, right - left) <= .07;
      node.dataset.titleAlign = symmetric ? "center" : "left";
      if (symmetric) node.classList.add("title-center");
    }
    if (/caption|footnote/.test(block.type || "")) node.classList.add("layout-caption");
    const translatedText = useTranslation ? String(block.translatedText || "") : "";
    placeLayoutNode(node, block.bbox, page);
    const baseFont = Math.max(4, Number(block.fontSize || 8));
    // The fitter uses this metadata for multi-line absolute text; without it,
    // those blocks silently bypass collision and backoff iteration.
    const originalLineCount = Math.max(1, Number(block.lineCount || 1),
      LAYOUT_PRESERVE_MODEL_LINE_BREAKS && /[\r\n]/.test(translatedText) ? 2 : 1);
    node.dataset.baseFont = String(baseFont);
    node.dataset.baseLineRatio = String(Math.max(1, Number(block.lineHeight || 1.12)));
    node.dataset.lineRatio = node.dataset.baseLineRatio;
    node.dataset.blockKind = String(block.type || "text");
    node.dataset.parseProvider = String(state.data?.parsed?.meta?.parseProvider || "");
    node.dataset.fitLabel = "";
    if (/^(?:table_caption|table_footnote|chart_caption|image_caption|image_footnote)$/i.test(String(block.type || ""))) {
      // Caption blocks use a tight, frame-relative fill band. Without it the
      // page-wide fallback can treat a caption as already full and skip the
      // font-size and line-height iteration.
      node.dataset.fitBandRatio = "0.120";
    }
    if (String(block.type || "").toLowerCase() === "text") {
      node.dataset.originalLines = originalLineCount > 1 ? "multi" : "single";
      const [left, , right] = block.bbox || [0, 0, 0, 0];
      const symmetric = Math.abs(left - (page.width - right)) / Math.max(1, right - left) <= .07;
      node.dataset.singleLineAlign = node.dataset.originalLines === "single" && symmetric ? "center" : "left";
    }
    node.dataset.layoutFontScale = "1";
    node.dataset.pageHeight = String(Math.max(1, Number(page.height) || 1));
    node.style.fontSize = `calc(${baseFont}px * var(--layout-scale))`;
    if (String(block.kind || "").toLowerCase() === "code") {
      // Code blocks are positioned frames, not flowing content. Keep the
      // pre/code line box tied to the parent so the translated fit pass can
      // compact the frame without changing the geometry of following blocks.
      const codeLineRatio = Math.max(.95, Number(block.lineHeight || 1.18));
      node.dataset.baseLineRatio = String(codeLineRatio);
      node.dataset.lineRatio = node.dataset.baseLineRatio;
      node.style.lineHeight = String(codeLineRatio);
    }
    node.dataset.blockID = block.id || "";
    safeSetElementHTML(
      node,
      layoutBlockHTML(
        block,
        useTranslation
          ? (translatedText || (block.sourceOnly && block.sourceHTML ? "" : String(block.text || "")))
          : (block.sourceHTML ? "" : String(block.text || "")),
        useTranslation
      )
    );
    appendLayoutDebugLines(node, block.debugLines, block.bbox, page);
    if (useTranslation && block.translatedTableHTML) {
      node.classList.add("layout-table-translation-host");
      node.dataset.tableSourceWidth = String(block.bbox[2] - block.bbox[0]);
      node.litmtransOriginalTableHTML = block.originalTableHTML || "";

    }
    if (useTranslation && block.translatedImageLabels?.length) {
      node.classList.add("layout-image-translation-host");
      node.dataset.imageSourceWidth = String(block.bbox[2] - block.bbox[0]);
    }
    if (useTranslation && block.translatedImageLabels?.length) {
      for (const label of node.querySelectorAll(".layout-image-label[data-source-text]")) {
        const [left, top, right, bottom] = block.bbox;
        const box = JSON.parse(label.dataset.box).map((value, index) => index % 2
          ? top + value * (bottom - top) : left + value * (right - left));
        rememberSentenceSource(label, box, [{ text: label.dataset.sourceText }]);
      }
    }
    if (useTranslation) {
      if (block.kind === "formula" || block.kind === "table" || block.translatedTableHTML) {
        node.dataset.sentenceHighlightExcluded = "";
        node.litmtransSentenceExcludedBox = block.bbox;
      }
      else if (block.kind !== "image" && (block.text || block.sourceHTML)) {
        rememberSentenceSource(node, block.bbox, [{ text: block.text, html: block.sourceHTML }]);
      }
    }
    return node;
  }

  function tablePreviewData(table) {
    const rows = [];
    for (const [y, row] of [...table.rows].entries()) {
      rows[y] ||= [];
      let x = 0;
      for (const cell of row.cells) {
        while (rows[y][x] !== undefined) x++;
        const clone = cell.cloneNode(true);
        for (const math of clone.querySelectorAll(".katex")) {
          math.replaceWith(math.querySelector('annotation[encoding="application/x-tex"]')?.textContent || math.textContent);
        }
        for (const br of clone.querySelectorAll("br")) br.replaceWith("\n");
        rows[y][x] = clone.textContent.trim();
        for (let dy = 0; dy < cell.rowSpan; dy++) {
          rows[y + dy] ||= [];
          for (let dx = 0; dx < cell.colSpan; dx++) if (dy || dx) rows[y + dy][x + dx] = "";
        }
        x += cell.colSpan;
      }
    }
    const columns = Math.max(0, ...rows.map(row => row.length));
    const grid = rows.map(row => Array.from({ length: columns }, (_, x) => row[x] || ""));
    const quote = value => '"' + value.replace(/"/g, '""') + '"';
    const html = table.cloneNode(true);
    html.style.cssText = "border-collapse:collapse";
    html.querySelector("colgroup[data-layout-fit-columns]")?.remove();
    for (const cell of html.querySelectorAll("td,th")) cell.style.cssText = "border:1px solid #999;padding:4px;vertical-align:middle";
    return {
      html: html.outerHTML,
      tsv: grid.map(row => row.map(value => /[\t\r\n"]/u.test(value) ? quote(value) : value).join("\t")).join("\n"),
    };
  }

  function setPreviewTableMode(enabled) {
    els["image-preview-images"].hidden = enabled;
    els["image-preview-compare"].hidden = enabled
      ? !(state.previewTable?.isTranslated && (state.previewTable.imageURL || state.previewTable.originalHTML))
      : !state.previewImage?.displayURL;
    els["table-preview-tables"].hidden = !enabled;
    els["image-preview-copy"].hidden = enabled;
    els["image-preview-save"].hidden = enabled;
    els["table-preview-copy"].hidden = !enabled;
    els["table-preview-save-html"].hidden = !enabled;
    els["table-preview-save-html"].disabled = enabled && !state.previewTable?.originalHTML;
    els["image-preview-reuse"].disabled = enabled && !state.previewTable?.imageURL;
    els["image-preview-reuse"].title = enabled && !state.previewTable?.imageURL ? "当前表格没有可用原图" : "";
    els["image-preview-dialog"].setAttribute("aria-label", enabled ? "表格预览" : "图片预览");
    els["image-preview-dialog"].querySelector(".image-preview-toolbar").setAttribute("aria-label", enabled ? "表格操作" : "图片操作");
    els["table-preview-tables"].closest(".image-preview-stage").classList.toggle("table-preview-stage", enabled);
  }

  function fitPreviewTableAspect(body, baseWidth, targetRatio) {
    body.style.width = `${baseWidth}px`;
    body.style.lineHeight = "";
    body.style.removeProperty("--table-preview-pad-y");
    let w = body.offsetWidth || baseWidth;
    let h = body.offsetHeight || 1;
    if (!(targetRatio > 0) || !h) return { width: w, height: h, layoutScale: 1 };

    const ratio = () => (body.offsetWidth || baseWidth) / Math.max(1, body.offsetHeight || 1);
    if (ratio() < targetRatio * 0.98) {
      for (const [padY, lineHeight] of [[3.5, "1.3"], [2, "1.22"]]) {
        body.style.setProperty("--table-preview-pad-y", `${padY}px`);
        body.style.lineHeight = lineHeight;
        if (ratio() >= targetRatio * 0.98) break;
      }
      if (ratio() < targetRatio * 0.98) {
        let low = baseWidth;
        let high = Math.min(2200, Math.max(baseWidth, Math.round(baseWidth * Math.max(2.2, targetRatio / Math.max(0.1, ratio()) * 1.3))));
        for (let step = 0; step < 8 && high - low > 6; step++) {
          const mid = Math.round((low + high) / 2);
          body.style.width = `${mid}px`;
          if (ratio() >= targetRatio) high = mid;
          else low = mid;
        }
        body.style.width = `${high}px`;
      }
    } else if (ratio() > targetRatio * 1.02) {
      const minWidth = Math.max(420, Math.round(baseWidth * 0.65));
      let low = minWidth;
      let high = baseWidth;
      for (let step = 0; step < 7 && high - low > 6; step++) {
        const mid = Math.round((low + high) / 2);
        body.style.width = `${mid}px`;
        const overflows = body.scrollWidth > body.clientWidth + 1;
        if (overflows || ratio() < targetRatio) low = mid;
        else high = mid;
      }
      body.style.width = `${high}px`;
      w = body.offsetWidth || high;
      h = body.offsetHeight || 1;
      if (w / h > targetRatio * 1.02) {
        const rows = Math.max(1, body.querySelectorAll("tr").length);
        const targetH = w / targetRatio;
        const padY = Math.min(36, 5 + Math.max(0, targetH - h) / (2 * rows));
        body.style.setProperty("--table-preview-pad-y", `${padY.toFixed(2)}px`);
      }
    }
    w = body.offsetWidth || baseWidth;
    h = body.offsetHeight || 1;
    const layoutScale = baseWidth / w;
    return {
      width: baseWidth,
      height: Math.max(1, Math.round(h * layoutScale)),
      layoutScale
    };
  }

  function syncTablePreviewLayout() {
    const tableState = state.previewTable;
    const body = els["table-preview-body"];
    if (!tableState || !body) return;
    const baseWidth = Number(tableState.baseWidth || tableState.width || 640);
    if (els["table-preview-original"].hidden) {
      body.style.width = `${baseWidth}px`;
      body.style.lineHeight = "";
      body.style.removeProperty("--table-preview-pad-y");
      tableState.width = body.offsetWidth || baseWidth;
      tableState.height = body.offsetHeight || tableState.baseHeight || 1;
      tableState.layoutScale = 1;
      return;
    }
    if (!els["table-preview-original-content"].hidden) {
      const originalBody = els["table-preview-original-body"];
      tableState.compareWidth = originalBody.offsetWidth || baseWidth;
      tableState.compareHeight = originalBody.offsetHeight || tableState.baseHeight || 1;
    } else if (!els["table-preview-original-image"].hidden) {
      const img = els["table-preview-original-image"];
      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
        tableState.compareWidth = baseWidth;
        tableState.compareHeight = Math.max(1, Math.round(baseWidth * img.naturalHeight / img.naturalWidth));
      }
    }
    const targetRatio = Number(tableState.compareWidth || 0) / Math.max(1, Number(tableState.compareHeight || 0));
    const fitted = fitPreviewTableAspect(body, baseWidth, targetRatio);
    tableState.width = fitted.width;
    tableState.height = fitted.height;
    tableState.layoutScale = fitted.layoutScale;
  }

  function openLayoutTableViewer(target) {
    const table = target.querySelector(".layout-translated-table table") || (target.matches("table") ? target : target.querySelector("table"));
    if (!table) return;
    const data = tablePreviewData(table);
    const host = target.closest(".layout-table-translation-host");
    const originalHTML = host?.litmtransOriginalTableHTML;
    const originalImage = host?.querySelector(".layout-table-original img");
    const originalTableEl = host?.querySelector(".layout-table-original table");
    const resolvedOriginalHTML = originalHTML || (originalTableEl ? tablePreviewData(originalTableEl).html : "");
    const imageURL = originalImage?.currentSrc || originalImage?.src || "";
    const isTranslated = Boolean(table.closest(".layout-translated-table"));
    const baseWidth = Math.max(640, Number(target.dataset.tableSourceWidth || table.clientWidth) * 1.5);
    state.previewTable = {
      ...data,
      originalHTML: resolvedOriginalHTML,
      imageURL,
      isTranslated,
      baseWidth,
      layoutScale: 1,
      name: target.closest("[data-block-id]")?.dataset.blockId || "table"
    };
    setPreviewTableMode(true);
    els["image-preview-compare"].setAttribute("aria-pressed", "false");
    els["table-preview-original"].hidden = true;
    els["table-preview-original-image"].hidden = true;
    els["table-preview-original-image"].removeAttribute("src");
    els["table-preview-original-content"].hidden = true;
    els["table-preview-original-body"].replaceChildren();

    const body = els["table-preview-body"];
    safeSetElementHTML(body, data.html);
    const bodyWidth = baseWidth + "px";
    body.style.width = bodyWidth;
    body.style.lineHeight = "";
    body.style.removeProperty("--table-preview-pad-y");
    body.style.transform = "";
    els["image-preview-dialog"].showModal();
    state.previewTable.baseWidth = body.offsetWidth || baseWidth;
    state.previewTable.baseHeight = body.offsetHeight;
    state.previewTable.width = state.previewTable.baseWidth;
    state.previewTable.height = state.previewTable.baseHeight;

    if (isTranslated && imageURL) {
      els["table-preview-original-image"].src = imageURL;
      els["table-preview-original-image"].hidden = false;
      const naturalW = Number(originalImage?.naturalWidth || 0);
      const naturalH = Number(originalImage?.naturalHeight || 0);
      if (naturalW > 0 && naturalH > 0) {
        state.previewTable.compareWidth = state.previewTable.baseWidth;
        state.previewTable.compareHeight = Math.max(1, Math.round(state.previewTable.baseWidth * naturalH / naturalW));
      } else {
        state.previewTable.compareWidth = state.previewTable.baseWidth;
        state.previewTable.compareHeight = state.previewTable.baseHeight;
      }
    } else if (isTranslated && resolvedOriginalHTML) {
      const originalBody = els["table-preview-original-body"];
      safeSetElementHTML(originalBody, resolvedOriginalHTML);
      originalBody.style.width = bodyWidth;
      originalBody.style.transform = "";
      els["table-preview-original-content"].hidden = false;
    }

    fitPreviewImage();
    syncDeepSeekWebBounds();
  }

  async function copyPreviewTable() {
    if (!state.previewTable) return;
    try {
      await hostCall("clipboard-write-table", { html: state.previewTable.html, text: state.previewTable.tsv });
      toast("表格已复制，可粘贴到 Excel 查看");
    } catch (error) {
      try {
        await copyText(state.previewTable.tsv, "表格已复制，可粘贴到 Excel 查看");
      }
      catch (_) { toast(error.message || "复制表格失败", "error"); }
    }
  }

  function renderedTableDocument(html) {
    const content = document.createElement("div");
    safeSetElementHTML(content, html);
    for (const formula of content.querySelectorAll(".katex")) {
      const math = formula.querySelector("math");
      if (math) formula.replaceWith(math.cloneNode(true));
    }
    return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>表格</title><style>'
      + 'body{margin:24px;color:#222;background:#fff;font:16px/1.4 serif}table{width:100%;border-collapse:collapse}'
      + 'td,th{border:1px solid #999;padding:5px 8px;vertical-align:middle}.layout-table-fixed-cell{white-space:nowrap}math{font-size:1.05em}'
      + '</style><body>' + content.innerHTML + '</body></html>';
  }

  async function savePreviewTableHTML() {
    if (!state.previewTable?.originalHTML) return;
    try {
      const result = await hostCall("save-table-html", {
        name: state.previewTable.name,
        originalHTML: renderedTableDocument(state.previewTable.originalHTML),
        translatedHTML: renderedTableDocument(state.previewTable.html)
      });
      if (!result?.cancelled) toast("表格已导出");
    } catch (error) { toast(error.message || "导出表格失败", "error"); }
  }

  function measureLayoutTableColumns(wrap) {
    const probe = wrap.cloneNode(true);
    probe.hidden = false;
    probe.style.cssText = "position:fixed;left:-100000px;top:0;width:max-content;height:auto;visibility:hidden;overflow:visible;--table-padding-y:0em;--table-padding-x:0em";
    const font = getComputedStyle(wrap);
    for (const property of ["fontFamily", "fontSize", "fontWeight", "fontStyle", "letterSpacing"]) probe.style[property] = font[property];
    const table = probe.querySelector("table");
    table.querySelector("colgroup[data-layout-fit-columns]")?.remove();
    table.style.tableLayout = "auto";
    table.style.maxWidth = "none";
    const occupied = [];
    let columns = 0;
    for (const row of table.rows) {
      let column = 0;
      for (const cell of row.cells) {
        while (occupied[column] > 0) column++;
        for (let offset = 0; offset < cell.colSpan; offset++) occupied[column + offset] = cell.rowSpan;
        column += cell.colSpan;
      }
      columns = Math.max(columns, occupied.length);
      for (let index = 0; index < occupied.length; index++) occupied[index] = Math.max(0, occupied[index] - 1);
    }
    const row = table.insertRow();
    const cells = Array.from({ length: columns }, () => {
      const cell = row.insertCell();
      cell.style.cssText = "padding:0;border:0;height:0;font-size:0;line-height:0";
      return cell;
    });
    wrap.parentNode.appendChild(probe);
    try {
      const read = width => {
        table.style.width = width;
        return cells.map(cell => cell.getBoundingClientRect().width);
      };
      return { minimum: read("min-content"), preferred: read("max-content") };
    } finally { probe.remove(); }
  }

  function fitLayoutImageLabels(pages) {
    for (const page of pages) for (const host of page.querySelectorAll(".layout-image-translation")) {
      const image = host.querySelector("img");
      if (!state.settings?.translateImages) {
        host.querySelectorAll(".layout-image-label").forEach(label => { label.hidden = true; });
        image.style.visibility = "";
        if (host._litmtransCleanedImage) host._litmtransCleanedImage.hidden = true;
        window.LitMTrans?.ReaderImages?.refreshImageHost(host);
        delete host._litmtransImageLabelFit;
        continue;
      }
      const paint = () => {
        if (!state.settings?.translateImages || !host.isConnected || !image.naturalWidth || !host.clientWidth || !host.clientHeight) return;
        const hostStyle = getComputedStyle(host);
        const hostWidth = parseFloat(hostStyle.width) || host.clientWidth, hostHeight = parseFloat(hostStyle.height) || host.clientHeight;
        const key = `${image.src}|${hostWidth}|${hostHeight}|${document.fonts?.status || ""}`;
        if (host._litmtransImageLabelFit === key) return;
        const canvas = document.createElement("canvas");
        canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
        try {
          const ctx = canvas.getContext("2d"); ctx.drawImage(image, 0, 0);
          const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
          const combined = ctx.createImageData(canvas.width, canvas.height);
          combined.data.set(pixels);
          let hasLabels = false;
          const scale = Math.min(hostWidth / canvas.width, hostHeight / canvas.height);
          const offsetX = (hostWidth - canvas.width * scale) / 2, offsetY = (hostHeight - canvas.height * scale) / 2;
          const protectedBoxes = JSON.parse(host.dataset.protectedBoxes || '[]');
          const baseLabels = [...host.querySelectorAll(".layout-image-label:not([data-split-child='1'])")];
          const labels = [];
          for (const label of baseLabels) {
            if (!label.dataset.splitOrigText) {
              label.dataset.splitOrigText = label.textContent;
              label.dataset.splitOrigBox = label.dataset.box || "[]";
              label.dataset.splitOrigSource = label.dataset.sourceText || "";
            }
            const origBox = JSON.parse(label.dataset.splitOrigBox);
            const splitParts = !Number(label.dataset.rotation)
              ? window.LitMTrans?.LayoutImages?.splitMergedImageLabel?.(pixels, canvas.width, canvas.height, origBox, label.dataset.splitOrigSource, label.dataset.splitOrigText)
              : null;
            if (splitParts?.length === 2) {
              label.textContent = splitParts[0].text;
              label.dataset.sourceText = splitParts[0].sourceText;
              label.dataset.box = JSON.stringify(splitParts[0].bbox);
              let sibling = label._litmtransSplitSibling;
              if (!sibling) {
                sibling = document.createElement("span");
                sibling.className = "layout-image-label";
                sibling.hidden = true;
                sibling.dataset.splitChild = "1";
                label.after?.(sibling);
                if (!sibling.parentNode) host.appendChild(sibling);
                label._litmtransSplitSibling = sibling;
              }
              sibling.textContent = splitParts[1].text;
              sibling.dataset.sourceText = splitParts[1].sourceText;
              sibling.dataset.box = JSON.stringify(splitParts[1].bbox);
              sibling.dataset.rotation = label.dataset.rotation || "0";
              labels.push(label, sibling);
            } else {
              label.textContent = label.dataset.splitOrigText;
              label.dataset.sourceText = label.dataset.splitOrigSource;
              label.dataset.box = label.dataset.splitOrigBox;
              if (label._litmtransSplitSibling) label._litmtransSplitSibling.hidden = true;
              labels.push(label);
            }
          }
          const parsePoly = label => {
            if (!label.dataset.poly) return null;
            try {
              const poly = JSON.parse(label.dataset.poly);
              return Array.isArray(poly) && poly.length === 4 ? poly : null;
            } catch (_) { return null; }
          };
          const labelBoxes = labels.map(label => JSON.parse(label.dataset.box));
          const labelItems = labels.map((label, i) => ({ bbox: labelBoxes[i], poly: parsePoly(label) }));
          const rotateBox = box => [1 - box[3], box[0], 1 - box[1], box[2]];
          let rotatedPixels = null;
          const fittedItems = [];
          for (const [index, label] of labels.entries()) {
            label.hidden = true;
            const rawRotation = Number(label.dataset.rotation) || 0;
            const rotated = rawRotation === -90;
            const poly = labelItems[index].poly;
            const tilted = !rotated && rawRotation !== 0 && Boolean(poly);
            if (tilted) {
              const restoredTilted = window.LitMTrans.LayoutImages.restoreRotatedImageLabel?.(
                pixels, canvas.width, canvas.height, poly, protectedBoxes, label.dataset.sourceText,
                labelItems.filter((_, other) => other !== index)
              );
              if (!restoredTilted) {
                label.hidden = true;
                label.style.backgroundColor = "";
                continue;
              }
              const [cx, cy] = restoredTilted.center;
              const labelWidth = restoredTilted.width * scale, labelHeight = restoredTilted.height * scale;
              const left = offsetX + cx * scale - labelWidth / 2;
              const top = offsetY + cy * scale - labelHeight / 2;
              label.style.cssText = `left:${left}px;top:${top}px;width:${labelWidth}px;height:${labelHeight}px;color:rgb(${restoredTilted.color.join(",")});transform:rotate(${restoredTilted.angle}deg)`;
              label.dataset.neutralInk = Math.max(...restoredTilted.color) - Math.min(...restoredTilted.color) <= 25 ? "1" : "0";
              const font = getComputedStyle(host).fontFamily;
              let size = Math.min(restoredTilted.height, restoredTilted.sourceHeight) * scale * .8;
              ctx.font = `${size}px ${font}`;
              size *= Math.min(1, labelWidth / Math.max(1, ctx.measureText(label.textContent).width));
              const minimum = 3 * host.closest(".layout-block").clientWidth / Math.max(1, Number(host.closest(".layout-block").dataset.imageSourceWidth));
              size = Math.max(size, minimum);
              label.style.fontSize = `${size}px`;
              label.hidden = false;
              while ((label.scrollWidth > label.clientWidth + 1 || label.scrollHeight > label.clientHeight + 1) && size > minimum) {
                size = Math.max(minimum, size - .5);
                label.style.fontSize = `${size}px`;
              }
              if (label.scrollWidth > label.clientWidth + 1 || label.scrollHeight > label.clientHeight + 1) label.style.overflow = "visible";
              fittedItems.push({ index, label, rotated: true, box: [cx - restoredTilted.width / 2, cy - restoredTilted.height / 2, cx + restoredTilted.width / 2, cy + restoredTilted.height / 2], align: "center", fontSize: size, minimum });
              hasLabels = true;
              window.LitMTrans.LayoutImages.applyRestoredImageLabel?.(combined.data, pixels, canvas.width, canvas.height, restoredTilted);
              continue;
            }
            if (rotated && !rotatedPixels) {
              const turn = document.createElement("canvas");
              turn.width = canvas.height; turn.height = canvas.width;
              const context = turn.getContext("2d"); context.translate(turn.width, 0); context.rotate(Math.PI / 2); context.drawImage(image, 0, 0);
              rotatedPixels = context.getImageData(0, 0, turn.width, turn.height).data;
              turn.width = turn.height = 1;
            }
            const sourceWidth = rotated ? canvas.height : canvas.width, sourceHeight = rotated ? canvas.width : canvas.height;
            const box = rotated ? rotateBox(labelBoxes[index]) : [...labelBoxes[index]];
            if (!rotated) box[2] = Math.min(1, box[2] + 4 / canvas.width);
            const restoredRaw = window.LitMTrans.LayoutImages.restoreImageLabel(rotated ? rotatedPixels : pixels, sourceWidth, sourceHeight, box,
              rotated ? protectedBoxes.map(rotateBox) : protectedBoxes, label.dataset.sourceText,
              labelBoxes.filter((_, other) => other !== index).map(other => rotated ? rotateBox(other) : other));
            const rawBox = labelBoxes[index];
            // 斜向文字外接框高度或面积异常膨胀时，若无法擦除底色，绝不用实心白底遮毁原图几何曲线。
            if (!restoredRaw && !rotated && ((rawBox[3] - rawBox[1]) > .22 || (rawBox[2] - rawBox[0]) * (rawBox[3] - rawBox[1]) > .10)) {
              label.hidden = true;
              label.style.backgroundColor = "";
              continue;
            }
            const restored = restoredRaw || {
                box: box.map((value, axis) => Math.round(value * (axis % 2 ? sourceHeight : sourceWidth))),
                width: 0, height: 0, pixels: [], color: [20, 20, 20],
                fallbackColor: window.LitMTrans.LayoutImages.imageLabelFallbackColor(rotated ? rotatedPixels : pixels, sourceWidth, sourceHeight, box)
              };
            const [x0, y0, x1, y1] = restored.box;
            const labelWidth = (x1 - x0) * scale, labelHeight = (y1 - y0) * scale;
            const left = rotated ? offsetX + (y0 + y1) * scale / 2 - labelWidth / 2 : offsetX + x0 * scale;
            const top = rotated ? offsetY + (canvas.height - (x0 + x1) / 2) * scale - labelHeight / 2 : offsetY + y0 * scale;
            label.style.cssText = `left:${left}px;top:${top}px;width:${labelWidth}px;height:${labelHeight}px;color:rgb(${restored.color.join(",")});${rotated ? "transform:rotate(-90deg)" : ""}`;
            if (restored.fallbackColor) label.style.backgroundColor = restored.fallbackColor;
            if (!rotated) {
              const bx = Math.floor(box[0] * canvas.width), y0 = Math.max(0, Math.floor(box[1] * canvas.height)), y1 = Math.min(canvas.height, Math.ceil(box[3] * canvas.height));
              let colored = 0;
              for (let y = y0; y < y1; y++) for (let x = Math.max(0, bx - (y1 - y0) * 3); x < bx; x++) {
                const at = (y * canvas.width + x) * 4, rgb = [pixels[at], pixels[at + 1], pixels[at + 2]];
                if (Math.max(...rgb) - Math.min(...rgb) > 25) colored++;
              }
              if (colored >= 8) label.style.justifyContent = "flex-start";
              else {
                const right = Math.ceil(box[2] * canvas.width);
                let adjacent = 0;
                for (let y = y0; y < y1; y++) for (let x = right; x < Math.min(canvas.width, right + y1 - y0); x++) {
                  const at = (y * canvas.width + x) * 4;
                  if (Math.max(pixels[at], pixels[at + 1], pixels[at + 2]) < 160) adjacent++;
                }
                if (adjacent >= 3) label.style.justifyContent = "flex-end";
              }
            }
            label.dataset.neutralInk = Math.max(...restored.color) - Math.min(...restored.color) <= 25 ? "1" : "0";
            const font = getComputedStyle(host).fontFamily;
            let size = Math.min(y1 - y0, (box[3] - box[1]) * sourceHeight) * scale * .8;
            ctx.font = `${size}px ${font}`;
            size *= Math.min(1, (x1 - x0) * scale / Math.max(1, ctx.measureText(label.textContent).width));
            const minimum = 3 * host.closest(".layout-block").clientWidth / Math.max(1, Number(host.closest(".layout-block").dataset.imageSourceWidth));
            size = Math.max(size, minimum);
            label.style.fontSize = `${size}px`;
            label.hidden = false;
            while ((label.scrollWidth > label.clientWidth + 1 || label.scrollHeight > label.clientHeight + 1) && size > minimum) {
              size = Math.max(minimum, size - .5);
              label.style.fontSize = `${size}px`;
            }
            if (label.scrollWidth > label.clientWidth + 1 || label.scrollHeight > label.clientHeight + 1) label.style.overflow = "visible";
            fittedItems.push({ index, label, rotated, box: [x0, y0, x1, y1], align: label.style.justifyContent || "center", fontSize: size, minimum });
            hasLabels = true;
            if (window.LitMTrans.LayoutImages.applyRestoredImageLabel) {
              window.LitMTrans.LayoutImages.applyRestoredImageLabel(combined.data, pixels, canvas.width, canvas.height, restored, rotated);
            } else {
              for (let y = 0; y < restored.height; y++) for (let x = 0; x < restored.width; x++) {
                const at = (y * restored.width + x) * 4;
                const target = rotated ? ((canvas.height - 1 - (x0 + x)) * canvas.width + y0 + y) * 4 : ((y0 + y) * canvas.width + x0 + x) * 4;
                if (restored.pixels[at] === pixels[target] && restored.pixels[at + 1] === pixels[target + 1]
                  && restored.pixels[at + 2] === pixels[target + 2]) continue;
                for (let c = 0; c < 4; c++) combined.data[target + c] = restored.pixels[at + c];
              }
            }
          }
          // 同图内左边缘相近的相邻垂直图例/列表统一到众数左边缘、统一字号并消除微弱上下叠边。
          const alignedUpdates = window.LitMTrans?.LayoutImages?.planAlignedImageLabelGroups?.(
            fittedItems.map(({ index, rotated, box: itemBox, align, fontSize }) => ({ index, rotated, box: itemBox, align, fontSize }))
          ) || [];
          for (const update of alignedUpdates) {
            const entry = fittedItems.find(item => item.index === update.index);
            if (!entry) continue;
            const [ax0, ay0, ax1, ay1] = update.box;
            const unifiedSize = Math.max(entry.minimum, update.fontSize);
            entry.label.style.left = `${offsetX + ax0 * scale}px`;
            entry.label.style.top = `${offsetY + ay0 * scale}px`;
            entry.label.style.width = `${Math.max(1, (ax1 - ax0) * scale)}px`;
            entry.label.style.height = `${Math.max(1, (ay1 - ay0) * scale)}px`;
            entry.label.style.justifyContent = update.align;
            entry.label.style.textAlign = "left";
            entry.label.style.fontSize = `${unifiedSize}px`;
            entry.label.style.overflow = (entry.label.scrollWidth > entry.label.clientWidth + 1 || entry.label.scrollHeight > entry.label.clientHeight + 1) ? "visible" : "hidden";
          }
          // 清理相邻子图裁切重叠带入的边缘英文残片，并在后绘图片覆盖先绘译文时透明让位。
          const blockRect = item => {
            const block = item?.closest?.(".layout-block");
            if (!block) return null;
            const l = parseFloat(block.style.left), t = parseFloat(block.style.top), w = parseFloat(block.style.width), h = parseFloat(block.style.height);
            return [l, t, l + w, t + h].every(Number.isFinite) && w > 0 && h > 0 ? [l, t, l + w, t + h] : null;
          };
          const myRect = blockRect(host);
          if (myRect) {
            const mw = myRect[2] - myRect[0], mh = myRect[3] - myRect[1], edgePad = 0.45;
            const overlapsOwn = (nx, ny) => labelBoxes.some(b => nx >= b[0] && nx < b[2] && ny >= b[1] && ny < b[3])
              || protectedBoxes.some(b => nx >= b[0] && nx < b[2] && ny >= b[1] && ny < b[3]);
            const allHosts = [...page.querySelectorAll(".layout-image-translation")];
            const myIndex = allHosts.indexOf(host);
            for (const [otherIndex, otherHost] of allHosts.entries()) {
              if (otherHost === host) continue;
              const oRect = blockRect(otherHost);
              if (!oRect || oRect[2] < myRect[0] - 0.6 || oRect[0] > myRect[2] + 0.6 || oRect[3] < myRect[1] - 0.6 || oRect[1] > myRect[3] + 0.6) continue;
              const ow = oRect[2] - oRect[0], oh = oRect[3] - oRect[1];
              const isBefore = otherIndex >= 0 && myIndex >= 0 && otherIndex < myIndex;
              for (const otherLabel of otherHost.querySelectorAll(".layout-image-label")) {
                let lb;
                try { lb = JSON.parse(otherLabel.dataset.box); } catch (_) { continue; }
                if (!Array.isArray(lb) || lb.length !== 4) continue;
                const lp = [oRect[0] + lb[0] * ow, oRect[1] + lb[1] * oh, oRect[0] + lb[2] * ow, oRect[1] + lb[3] * oh];
                const fb = [
                  Math.max(0, (lp[0] - edgePad - myRect[0]) / mw),
                  Math.max(0, (lp[1] - edgePad - myRect[1]) / mh),
                  Math.min(1, (lp[2] + edgePad - myRect[0]) / mw),
                  Math.min(1, (lp[3] + edgePad - myRect[1]) / mh)
                ];
                if (fb[2] <= fb[0] || fb[3] <= fb[1]) continue;
                if (!(fb[0] < 0.08 || fb[1] < 0.08 || fb[2] > 0.92 || fb[3] > 0.92)) continue;
                if ((fb[2] - fb[0]) * (fb[3] - fb[1]) >= 0.15) continue;
                const cleanedEdge = window.LitMTrans.LayoutImages.restoreImageLabel(
                  pixels, canvas.width, canvas.height, fb, protectedBoxes, "", labelBoxes, { allowPartialEdge: true }
                );
                if (cleanedEdge && cleanedEdge.changed > 0) {
                  hasLabels = true;
                  const [ex0, ey0] = cleanedEdge.box;
                  for (let y = 0; y < cleanedEdge.height; y++) for (let x = 0; x < cleanedEdge.width; x++) {
                    const at = (y * cleanedEdge.width + x) * 4;
                    const target = ((ey0 + y) * canvas.width + ex0 + x) * 4;
                    if (cleanedEdge.pixels[at] === pixels[target] && cleanedEdge.pixels[at + 1] === pixels[target + 1]
                      && cleanedEdge.pixels[at + 2] === pixels[target + 2]) continue;
                    for (let c = 0; c < 4; c++) combined.data[target + c] = cleanedEdge.pixels[at + c];
                  }
                }
                if (isBefore && lp[2] > myRect[0] - 0.1 && lp[0] < myRect[2] + 0.1 && lp[3] > myRect[1] - 0.1 && lp[1] < myRect[3] + 0.1) {
                  const tx0 = Math.max(0, Math.floor(((lp[0] - 0.15 - myRect[0]) / mw) * canvas.width));
                  const ty0 = Math.max(0, Math.floor(((lp[1] - 0.15 - myRect[1]) / mh) * canvas.height));
                  const tx1 = Math.min(canvas.width, Math.ceil(((lp[2] + 0.15 - myRect[0]) / mw) * canvas.width));
                  const ty1 = Math.min(canvas.height, Math.ceil(((lp[3] + 0.15 - myRect[1]) / mh) * canvas.height));
                  for (let y = ty0; y < ty1; y++) for (let x = tx0; x < tx1; x++) {
                    if (overlapsOwn(x / canvas.width, y / canvas.height)) continue;
                    combined.data[(y * canvas.width + x) * 4 + 3] = 0;
                  }
                  hasLabels = true;
                }
              }
            }
          }
          if (hasLabels) {
            ctx.putImageData(combined, 0, 0);
            const cleaned = host._litmtransCleanedImage || document.createElement("img");
            if (!host._litmtransCleanedImage) { cleaned.className = "layout-image-cleaned";cleaned.alt = "";host.appendChild(cleaned);host._litmtransCleanedImage = cleaned; }
            cleaned.src = canvas.toDataURL("image/png");cleaned.hidden = false;image.style.visibility = "hidden";
          } else {
            image.style.visibility = "";
            if (host._litmtransCleanedImage) host._litmtransCleanedImage.hidden = true;
          }
          window.LitMTrans?.ReaderImages?.refreshImageHost(host);
          host._litmtransImageLabelFit = key;
        } catch (_) { host.querySelectorAll(".layout-image-label").forEach(label => { label.hidden = true; });image.style.visibility = "";if (host._litmtransCleanedImage) host._litmtransCleanedImage.hidden = true;window.LitMTrans?.ReaderImages?.refreshImageHost(host); }
        finally { canvas.width = canvas.height = 1; }
      };
      if (image.complete) paint();
      else if (!host._litmtransImageLabelWaiting) {
        host._litmtransImageLabelWaiting = true;
        image.addEventListener("load", () => { host._litmtransImageLabelWaiting = false; paint(); }, { once: true });
      }
    }
  }

  function fitLayoutTables(pages) {
    fitLayoutImageLabels(pages);
    for (const page of pages) {
      for (const host of page.querySelectorAll(".layout-table-translation-host")) {
        const original = host.querySelector(".layout-table-original");
        const wrap = host.querySelector(".layout-translated-table");
        const table = wrap?.querySelector("table");
        if (!table || host.clientWidth <= 0 || host.clientHeight <= 0) continue;
        if (state.settings?.translateTables === false) {
          wrap.hidden = true;
          original.hidden = false;
          host.dataset.tableDisplay = "original";
          continue;
        }
        const fitKey = `${host.clientWidth}|${host.clientHeight}|${document.fonts?.status || ""}`;
        if (host._litmtransTableFit?.key === fitKey) {
          const fits = host._litmtransTableFit.fits;
          wrap.hidden = !fits;
          original.hidden = fits;
          host.dataset.tableDisplay = fits ? "translation" : "original";
          continue;
        }
        const scale = host.clientWidth / Math.max(1, Number(host.dataset.tableSourceWidth));
        original.hidden = true;
        wrap.hidden = false;
        table.querySelector("colgroup[data-layout-fit-columns]")?.remove();
        const group = document.createElement("colgroup");
        group.dataset.layoutFitColumns = "1";
        const profiles = [{ line: 1.15, y: .8, x: .2 }];
        const fitsFrame = () => {
          const frame = host.getBoundingClientRect();
          const bounds = table.getBoundingClientRect();
          if (wrap.scrollWidth > host.clientWidth + 1 || wrap.scrollHeight > host.clientHeight + 1
            || bounds.right > frame.right + 1 || bounds.bottom > frame.bottom + 1) return false;
          for (const cell of table.querySelectorAll("td, th")) {
            if (cell.scrollWidth > cell.clientWidth + 1) return false;
          }
          for (const token of table.querySelectorAll(".layout-table-fixed-cell, .katex")) {
            const cell = token.closest("td, th");
            const rect = token.getBoundingClientRect(), box = cell.getBoundingClientRect();
            if (rect.left < box.left - 1 || rect.right > box.right + 1 || rect.top < box.top - 1 || rect.bottom > box.bottom + 1) return false;
          }
          return true;
        };
        let metrics = null;
        let fits = false;
        for (let size = 9; size >= 3; size -= .5) {
          wrap.style.fontSize = `${size * scale}px`;
          // 固定上下留白，先调整列宽，再迭代字号；所有测量只作用于表格自身。
          for (const profile of profiles) {
            wrap.style.lineHeight = String(profile.line);
            wrap.style.setProperty("--table-padding-y", `${profile.y * scale}px`);
            wrap.style.setProperty("--table-padding-x", `${profile.x}em`);
            group.remove();
            table.style.tableLayout = "auto";
            if (fitsFrame()) { fits = true; break; }
            if (!metrics) metrics = measureLayoutTableColumns(wrap);
            const zoom = host.getBoundingClientRect().width / host.clientWidth;
            const padding = 2 * profile.x * size * scale;
            const minimum = metrics.minimum.map(value => value / zoom * size / 9 + padding);
            const preferred = metrics.preferred.map(value => value / zoom * size / 9 + padding);
            for (const balanced of [false, true]) {
              const widths = LitMTrans.LayoutTables.fitColumnWidths(minimum, preferred, host.clientWidth - 1, balanced);
              if (!widths) continue;
              group.replaceChildren(...widths.map(width => {
                const col = document.createElement("col");
                col.style.width = `${width / (host.clientWidth - 1) * 100}%`;
                return col;
              }));
              table.prepend(group);
              table.style.tableLayout = "fixed";
              if (fitsFrame()) { fits = true; break; }
            }
            if (fits) break;
          }
          if (fits) break;
        }
        wrap.hidden = !fits;
        original.hidden = fits;
        host.dataset.tableDisplay = fits ? "translation" : "original";
        host._litmtransTableFit = { key: fitKey, fits };
      }
    }
  }

  function layoutTextRects(node) {
    if (!node?.isConnected) return [];
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT, {
      acceptNode(textNode) {
        if (!textNode.textContent?.trim()) return NodeFilter.FILTER_REJECT;
        if (textNode.parentElement?.closest(".layout-line-debug-box, .layout-collision-debug-layer, [aria-hidden='true']")) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    const range = document.createRange();
    const rects = [];
    let textNode;
    while ((textNode = walker.nextNode())) {
      range.selectNodeContents(textNode);
      for (const rect of range.getClientRects()) {
        if (rect.width <= .5 || rect.height <= .5) continue;
        rects.push({
          left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom,
          width: rect.width, height: rect.height
        });
      }
    }
    range.detach?.();
    return rects;
  }

  function layoutRectsOverlap(first, second, tolerance = 1.5) {
    return (
      Math.min(first.right, second.right) - Math.max(first.left, second.left) > tolerance
      && Math.min(first.bottom, second.bottom) - Math.max(first.top, second.top) > tolerance
    );
  }

  // Use cheap block/union checks as a broad phase, then compare glyph ranges
  // only for candidates that may actually overlap.
  function layoutRectUnion(rects) {
    if (!rects?.length) return null;
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (const rect of rects) {
      if (!rect) continue;
      left = Math.min(left, rect.left);
      top = Math.min(top, rect.top);
      right = Math.max(right, rect.right);
      bottom = Math.max(bottom, rect.bottom);
    }
    return Number.isFinite(left) ? { left, top, right, bottom } : null;
  }

  function layoutNodeCollision(node, sourceRects = null) {
    const page = node?.closest?.(".layout-page");
    if (!page) return null;
    const own = node.getBoundingClientRect();
    const rects = sourceRects || layoutTextRects(node);
    if (!rects.length) return null;
    const textUnionBox = layoutRectUnion(rects);
    const barriers = [...page.querySelectorAll(":scope > .layout-flow-stream, :scope > .layout-block")]
      .filter(barrier => barrier !== node && !barrier.hidden && barrier.getClientRects().length);
    for (const barrier of barriers) {
      const barrierBox = barrier.getBoundingClientRect();
      if (!layoutRectsOverlap(own, barrierBox, 0) && !layoutRectsOverlap(textUnionBox, barrierBox, 0)) continue;
      const barrierIsText = barrier.matches(".layout-flow-stream, .layout-block.layout-text, .layout-block.layout-title, .layout-block.layout-caption");
      const barrierRects = barrierIsText ? layoutTextRects(barrier) : [barrierBox];
      const barrierUnionBox = layoutRectUnion(barrierRects) || barrierBox;
      if (!layoutRectsOverlap(textUnionBox, barrierUnionBox, 1.5)) continue;
      for (const rect of rects) {
        for (const barrierRect of barrierRects) {
          if (!layoutRectsOverlap(rect, barrierRect, 1.5)) continue;
          // Adjacent columns and stacked boxes often share a mathematical
          // boundary. A small italic/MathJax optical overhang is harmless;
          // deeper ink intrusion is a real collision and must constrain the
          // document-wide fit.
          const sharesRight = Math.abs(own.right - barrierBox.left) <= 1.5;
          const sharesLeft = Math.abs(own.left - barrierBox.right) <= 1.5;
          const sharesBottom = Math.abs(own.bottom - barrierBox.top) <= 1.5;
          const sharesTop = Math.abs(own.top - barrierBox.bottom) <= 1.5;
          const horizontalIntrusion = Math.min(rect.right, barrierRect.right) - Math.max(rect.left, barrierRect.left);
          const verticalIntrusion = Math.min(rect.bottom, barrierRect.bottom) - Math.max(rect.top, barrierRect.top);
          if ((sharesRight || sharesLeft) && horizontalIntrusion <= 2.5) continue;
          if ((sharesBottom || sharesTop) && verticalIntrusion <= 2.5) continue;
          return { source: node, blocker: barrier, rect, barrierRect };
        }
      }
    }
    return null;
  }

  function layoutNodeFits(node, allowHorizontalOverflow = false, allowOwnOverflow = false) {
    if (!node?.isConnected || node.clientHeight <= 0 || node.clientWidth <= 0) return true;
    const vertical = node.scrollHeight <= node.clientHeight + 1;
    const horizontal = allowHorizontalOverflow || node.scrollWidth <= node.clientWidth + 1;
    if (!allowOwnOverflow && (!vertical || !horizontal)) {
      node._litmtransFitFailure = { type: vertical ? "horizontal-overflow" : "vertical-overflow" };
      return false;
    }
    const page = node.closest(".layout-page");
    if (!page) return true;
    const pageRect = page.getBoundingClientRect();
    const rects = layoutTextRects(node);
    for (const rect of rects) {
      if (rect.bottom > pageRect.bottom + 1 || rect.top < pageRect.top - 3) {
        node._litmtransFitFailure = { type: "page-vertical-overflow", rect };
        return false;
      }
      if (!allowHorizontalOverflow && (rect.left < pageRect.left - 1 || rect.right > pageRect.right + 1)) {
        node._litmtransFitFailure = { type: "page-horizontal-overflow", rect };
        return false;
      }
    }
    const collision = layoutNodeCollision(node, rects);
    if (collision) {
      node._litmtransFitFailure = { type: "block-collision", ...collision };
      return false;
    }
    node._litmtransFitFailure = null;
    return true;
  }

  function applyLayoutNodeStyle(node, fontPx, lineRatio) {
    node.style.fontSize = `calc(${fontPx}px * var(--layout-scale))`;
    node.style.lineHeight = String(lineRatio);
    node.dataset.fittedFontPx = Number(fontPx).toFixed(2);
    node.dataset.fittedLineRatio = Number(lineRatio).toFixed(3);
  }

  function allNodesFit(nodes, allowHorizontal, allowOwnOverflow = false) {
    let ok = true;
    for (const node of nodes) {
      if (!layoutNodeFits(node, allowHorizontal, allowOwnOverflow)) ok = false;
    }
    return ok;
  }

  function medianValueLocal(values) {
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  }

  function layoutTitleFrameFill(node) {
    const frame = node?.getBoundingClientRect?.();
    const ink = layoutRectUnion(layoutTextRects(node));
    if (!frame || !ink || frame.width <= 0 || frame.height <= 0) return { area: 0, width: 0, height: 0 };
    const usedWidth = Math.max(0, Math.min(frame.right, ink.right) - Math.max(frame.left, ink.left));
    const usedHeight = Math.max(0, Math.min(frame.bottom, ink.bottom) - Math.max(frame.top, ink.top));
    const width = Math.min(1, usedWidth / frame.width);
    const height = Math.min(1, usedHeight / frame.height);
    return { area: width * height, width, height };
  }

  // After the shared section-title pass, only titles that leave most of their
  // original source frame unused may grow on their own. Their glyphs still
  // undergo the same page-boundary and collision checks as every other block.
  function expandUnderfilledLayoutTitles(nodes, options = {}) {
    const areaThreshold = Number(options.areaThreshold ?? .42);
    const dimensionThreshold = Number(options.dimensionThreshold ?? .72);
    const maxFont = Number(options.maxFont ?? 42);
    const step = Number(options.fontStep ?? .25);
    for (const node of nodes || []) {
      const initial = layoutTitleFrameFill(node);
      if (initial.area >= areaThreshold || (initial.width >= dimensionThreshold && initial.height >= dimensionThreshold)) continue;
      let font = Number(node.dataset.fittedFontPx || node.dataset.baseFont || 8);
      const lineRatio = Number(node.dataset.fittedLineRatio || node.dataset.baseLineRatio || 1.12);
      for (let iteration = 0; iteration < 136 && font + step <= maxFont; iteration++) {
        const next = font + step;
        applyLayoutNodeStyle(node, next, lineRatio);
        if (!layoutNodeFits(node, true, true)) {
          applyLayoutNodeStyle(node, font, lineRatio);
          break;
        }
        font = next;
        const fill = layoutTitleFrameFill(node);
        if (fill.area >= areaThreshold || (fill.width >= dimensionThreshold && fill.height >= dimensionThreshold)) break;
      }
    }
  }

  // Keep near-equal headings visually coherent after the exceptional recovery
  // above. A cluster spans at most one px from its smallest member; different
  // semantic levels remain separate. Shrinking cannot introduce collisions.
  function clusterLayoutTitleFontSizes(nodes, maxDifference = 1.0) {
    const entries = (nodes || [])
      .filter(node => node?.isConnected)
      .map(node => ({ node, font: Number(node.dataset.fittedFontPx || node.dataset.baseFont || 0) }))
      .filter(entry => entry.font > 0)
      .sort((left, right) => left.font - right.font);
    let cluster = [];
    let minimum = 0;
    const applyCluster = () => {
      if (cluster.length < 2) return;
      for (const entry of cluster) {
        applyLayoutNodeStyle(entry.node, minimum, Number(entry.node.dataset.fittedLineRatio || entry.node.dataset.baseLineRatio || 1.12));
      }
    };
    for (const entry of entries) {
      if (!cluster.length || entry.font - minimum <= maxDifference + .001) {
        cluster.push(entry);
        if (cluster.length === 1) minimum = entry.font;
      } else {
        applyCluster();
        cluster = [entry];
        minimum = entry.font;
      }
    }
    applyCluster();
  }

  function collectPageColumnRights(page) {
    const pageWidth = Number(page.dataset.sourceWidth || page.clientWidth || 612);
    const nodes = [...page.querySelectorAll(".layout-flow-stream, .layout-block.type-text")];
    if (!nodes.length) return null;

    const columns = [];
    for (const node of nodes) {
      if (node.classList.contains("refs") || node.classList.contains("toc-stream")
        || node.classList.contains("layout-caption") || node.classList.contains("layout-title")) continue;
      const leftPct = Number.parseFloat(node.style.left);
      const widthPct = Number.parseFloat(node.style.width);
      if (!Number.isFinite(leftPct) || !Number.isFinite(widthPct)) continue;
      const left = leftPct * pageWidth / 100;
      const width = widthPct * pageWidth / 100;
      const right = left + width;
      if (width > pageWidth * 0.82 || width < 20) continue;
      const key = String(node.dataset.columnKey || "");
      if (key === "full") continue;

      let col = key
        ? columns.find(c => c.key === key)
        : columns.find(c => Math.abs(c.anchor - left) < 28);

      if (!col) {
        col = { key: key || `col-${columns.length}`, anchor: left, minLeft: left, maxRight: right };
        columns.push(col);
      } else {
        col.minLeft = Math.min(col.minLeft, left);
        col.maxRight = Math.max(col.maxRight, right);
      }
    }
    return columns.length ? columns : null;
  }

  function calibrateEquationNumberRight(block, target, page, columns) {
    const pageWidth = Number(page.dataset.sourceWidth || page.clientWidth || 612);
    const blockLeftPct = Number.parseFloat(block.style.left);
    const blockWidthPct = Number.parseFloat(block.style.width);
    if (!Number.isFinite(blockLeftPct)) return;

    const blockLeft = blockLeftPct * pageWidth / 100;
    const blockWidth = (Number.isFinite(blockWidthPct) ? blockWidthPct : 0) * pageWidth / 100;
    const blockRight = blockLeft + blockWidth;

    let bestCol = null;
    let minDist = Infinity;
    for (const col of columns) {
      const dist = Math.abs(blockLeft - col.anchor);
      if (dist < minDist) {
        minDist = dist;
        bestCol = col;
      }
    }
    if (!bestCol) return;

    let targetRight = bestCol.maxRight;
    const colWidth = Math.max(1, bestCol.maxRight - bestCol.minLeft);

    if (blockWidth >= colWidth * 1.25 || blockRight > bestCol.maxRight + 15) {
      const spanningCols = columns.filter(col => col.maxRight >= blockLeft && col.minLeft <= blockRight + 15);
      if (spanningCols.length > 1) {
        targetRight = Math.max(...spanningCols.map(c => c.maxRight));
      }
    }

    const desiredNumberRightPx = targetRight - blockLeft;
    if (desiredNumberRightPx > 20) {
      const currentVal = Number.parseFloat(target.style.getPropertyValue("--equation-number-right") || "0");
      if (!currentVal || desiredNumberRightPx > currentVal + 4) {
        target.style.setProperty("--equation-number-right", `${desiredNumberRightPx.toFixed(2)}px`);
      }
      const effectiveRight = blockLeft + Math.max(currentVal || 0, desiredNumberRightPx);
      const erasureItem = (page._litmtransErasureItems || []).find(item => item?.node === block && item.kind === "formula");
      if (erasureItem?.boxes?.[0] && effectiveRight + 6 > erasureItem.boxes[0][2]) {
        erasureItem.boxes[0][2] = Math.max(erasureItem.boxes[0][2], effectiveRight + 6);
        if (page.classList?.contains("has-pdf-bg")) {
          const canvas = page.querySelector?.(":scope > canvas.layout-page-bg");
          if (canvas && page._litmtransPageModel) {
            eraseAndPatchPageBackground(canvas, page._litmtransPageModel, [erasureItem]);
            window.LitMTrans?.ReaderImages?.paintBackground?.(canvas);
          }
        }
      }
    }
  }

  function fitLayoutFormulas(pages, { expand = false } = {}) {
    for (const page of (pages || []).filter(Boolean)) {
      const formulas = [...page.querySelectorAll(".layout-block.layout-formula")];
      if (!formulas.length) continue;

      const columns = expand ? collectPageColumnRights(page) : null;

      for (const block of formulas) {
        const target = block.querySelector(".layout-formula-target") || block;
        const number = target.querySelector(".layout-equation-number");
        const formula = target.querySelector(".katex, .litmtrans-math") || target.firstElementChild || target;

        if (expand && number && columns) {
          calibrateEquationNumberRight(block, target, page, columns);
        }

        formula.style.transform = "";
        formula.style.transformOrigin = number ? "left center" : "center center";
        formula.style.display = "inline-block";
        // `.litmtrans-math` normally has max-width:100% for flowing Markdown.
        // Inside an absolute equation block that cap hides the true overflowing
        // content width from getBoundingClientRect(), so the scale calculation
        // can report success while descendants still cross into the next column.
        // Measure its intrinsic equation width, matching MathJax's width:auto
        formula.style.width = "max-content";
        formula.style.maxWidth = "none";
        formula.style.overflow = "visible";

        const blockRect = block.getBoundingClientRect();
        const formulaRect = formula.getBoundingClientRect();
        if (blockRect.width <= 0 || formulaRect.width <= 0) continue;

        const availableWidth = Math.max(1, blockRect.width - 4);
        let maxFormulaWidth = availableWidth;
        if (number) {
          const numRect = number.getBoundingClientRect();
          if (numRect.left > formulaRect.left) {
            const spaceBeforeNumber = numRect.left - formulaRect.left - 8;
            if (spaceBeforeNumber > 10) {
              maxFormulaWidth = Math.min(maxFormulaWidth, spaceBeforeNumber);
            }
          }
        }

        const scaleW = maxFormulaWidth / Math.max(1, formulaRect.width);
        let scale = Math.min(1, scaleW);

        if (expand && blockRect.height > 0 && formulaRect.height > 0) {
          const targetHeight = blockRect.height * 0.92;
          const scaleH = targetHeight / formulaRect.height;
          scale = Math.min(scaleW, Math.max(0.7, scaleH), 1.35);
        }

        if (Math.abs(scale - 1) > 0.005) {
          formula.style.transform = `scale(${scale.toFixed(4)})`;
        }
        block.classList.toggle("layout-fitted", scale < .999);
        if (state.settings?.layoutDevelopmentMode || document.body.classList.contains("layout-debug")) {
          block.dataset.fitLabel = `formula · ${scale.toFixed(3)}×`;
        }
      }
    }
  }

  function resetBodyLeadingRelease(pages) {
    for (const page of pages) {
      for (const node of page.querySelectorAll('[data-body-leading-before-release], [data-text-font-before-reduction]')) {
        const { textFontBeforeReduction, textLeadingBeforeReduction, bodyLeadingBeforeRelease } = node.dataset;
        if (textFontBeforeReduction !== undefined) node.style.fontSize = textFontBeforeReduction;
        node.style.setProperty('line-height', bodyLeadingBeforeRelease ?? textLeadingBeforeReduction);
        delete node.dataset.textFontBeforeReduction;
        delete node.dataset.textLeadingBeforeReduction;
        delete node.dataset.bodyLeadingBeforeRelease;
      }
    }
  }

  function releaseBodyLeading(pages) {
    const target = 1.35;
    for (const page of pages) {
      if (page.closest('#source-layout')) continue;
      const nodes = page.querySelectorAll('.layout-flow-stream[data-style-kind="body_text"][data-flow-kind="text"], .layout-flow-stream[data-body-style-inherited="1"], .layout-flow-stream[data-abstract-body="1"], .layout-block[data-abstract-body="1"], .layout-block.type-abstract');
      for (const node of nodes) {
        const computed = getComputedStyle(node);
        const ratio = parseFloat(computed.lineHeight) / parseFloat(computed.fontSize);
        if (!Number.isFinite(ratio) || ratio <= 0 || ratio >= target - .001 || !textRectsInPage(node).length) continue;
        const own = elementBoxInPage(node);
        // 与现有文字测量一致，框顶允许 1.5 个源像素的字形度量悬出；其余三边严格守界。
        const fits = () => renderedContentRectsInPage(node).every(rect =>
          rect.left >= own.left - .01 && rect.top >= own.top - 1.5
          && rect.right <= own.right + .01 && rect.bottom <= own.bottom + .01)
          && !textCollisionDetails([node], {
            checkAllTextForCollisions: true, includeGroupPeers: true,
            avoidPageOverflow: true, bodyTextCollisionGeometry: true
          });
        // 正文与摘要共用释放规则；已越框或已有碰撞时保持原样，不按行数筛选。
        if (!fits()) continue;
        const original = node.style.lineHeight;
        const priority = node.style.getPropertyPriority('line-height');
        const releasePriority = node.dataset.equationDense === '1' ? 'important' : priority;
        let safe = ratio;
        let upper = target;
        // 公式间正文默认有紧凑的 CSS !important；仅在实测安全时覆盖它。
        node.style.setProperty('line-height', String(target), releasePriority);
        if (fits()) safe = target;
        else {
          while (upper - safe > .005) {
            const probe = (safe + upper) / 2;
            node.style.setProperty('line-height', String(probe), releasePriority);
            if (fits()) safe = probe;
            else upper = probe;
          }
        }
        if (safe > ratio + .001) {
          node.dataset.bodyLeadingBeforeRelease = original;
          node.style.setProperty('line-height', String(safe), releasePriority);
        } else node.style.setProperty('line-height', original, priority);
      }
    }
  }

  function fitLayoutPages(pageNodes) {
    const pages = (pageNodes || []).filter(Boolean);
    const wraps = pages.map(page => page.closest(".layout-page-wrap")).filter(Boolean);

    // 重新求解从释放前的行距开始，避免上次的局部美化影响统一字号。
    resetBodyLeadingRelease(pages);
    // Initial pass: shrink-only so oversized un-fitted formulas do not become
    // false body-text barriers during shared font iteration.
    fitLayoutFormulas(pages);
    const titleClusters = runLayoutParityEngine(wraps, false);
    // Post-pass: adapt formulas to bbox and right-align equation numbers.
    fitLayoutFormulas(pages, { expand: true });
    enforceFinalTextCollisionSafety(pages);
    return titleClusters;
  }

  function finalizeLayoutTypography(pages) {
    // 公式与自动避碰已收敛；先继承样式，再只增大安全行距，之后不再运行自动修正。
    inheritFinalDualColumnBodyFont(pages);
    inheritFinalSingleColumnBodyFont(pages);
    inheritFinalTextRegionBodyFont(pages);
    releaseBodyLeading(pages);
    applyLayoutBodyFont(pages);
  }

  function usesOnlineLayoutTypography() {
    const provider = state.data?.parsed?.meta?.parseProvider || state.data?.capabilities?.parseProvider || "mineru";
    return provider === "mineru" || provider === "paddle";
  }

  function reduceFinalLayoutTextFont(pages) {
    if (!usesOnlineLayoutTypography()) return;
    const selector = '.layout-flow-stream, .layout-block.layout-text';
    const excluded = '.layout-title, .type-title, .layout-formula, .type-formula_number, .type-interline_equation, .type-equation, .type-inline_equation, .type-block_equation, .type-table_body, .type-chart_body, .type-image_body';
    const adjustments = [];
    for (const page of pages) {
      if (page.closest('#source-layout')) continue;
      for (const node of page.querySelectorAll(selector)) {
        if (node.matches(excluded)) continue;
        if (state.layoutFontPt > 0 && (node.dataset.styleKind === 'body_text' || node.dataset.bodyStyleInherited === '1')) continue;
        const computed = getComputedStyle(node);
        const fontPx = parseFloat(computed.fontSize);
        const pxPerPt = (4 / 3) * Number(node.dataset.layoutFontScale || 1);
        if (fontPx < 8 * pxPerPt) continue;
        adjustments.push({ node, fontPx: fontPx - 0.5 * pxPerPt, lineHeight: computed.lineHeight });
      }
    }
    for (const { node, fontPx, lineHeight } of adjustments) {
      node.dataset.textFontBeforeReduction = node.style.fontSize;
      node.dataset.textLeadingBeforeReduction = node.style.lineHeight;
      node.style.setProperty('line-height', lineHeight, node.dataset.equationDense === '1' ? 'important' : '');
      node.style.fontSize = `${fontPx.toFixed(2)}px`;
    }
  }

  // A layout solve is expensive because it measures real glyph rectangles.
  // The result is deterministic for one translated-layout identity, viewport
  // width and body-font choice, so retain the solved inline styles instead of
  // repeating the measurement whenever the user switches reading modes.
  const LAYOUT_FIT_SNAPSHOT_VERSION = 39;
  const layoutFitSnapshots = new Map();
  let legacyFitStorageCleaned = false;
  function pruneLegacyLayoutFitStorage() {
    if (legacyFitStorageCleaned) return;
    legacyFitStorageCleaned = true;
    const prefix = "litmtrans-layout-fit-runtime:snapshot-v";
    const currentPrefix = `${prefix}${LAYOUT_FIT_SNAPSHOT_VERSION}:`;
    try {
      // chrome:// 页面中访问 localStorage getter 本身就会抛出 NS_ERROR_NOT_AVAILABLE，必须在 try 内探测。
      if (typeof localStorage === "undefined") return;
      const obsolete = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && key.startsWith(prefix) && !key.startsWith(currentPrefix)) obsolete.push(key);
      }
      for (const key of obsolete) localStorage.removeItem(key);
    } catch (_) {}
  }
  function layoutFitSnapshotKey(pane = "translation") {
    const documentID = String(state.data?.item?.documentID || "");
    const model = state.data?.layout?.model || {};
    const identity = String(
      state.data?.layout?.stale
        ? model.sourceFingerprint
        : (state.data?.layout?.meta?.identity || model.sourceFingerprint || "")
    );
    const bodyFont = Number(state.layoutFontPt || 0).toFixed(1);
    const rulesVersion = LitMTrans.Constants.LAYOUT_READER_FONT_RULES_VERSION;
    const lineSuffix = model.geometryHash ? `|lines:${model.geometryHash}` : "";
    return `${documentID}|${identity}|${bodyFont}|rules:${rulesVersion}${lineSuffix}${pane === "source" ? "|source" : (model.tableTranslationHash ? `|tables:${model.tableTranslationHash}` : "") + (model.imageTranslationHash ? `|images:${model.imageTranslationHash}` : "")}`;
  }

  function layoutFitPageKey(page) {
    const nodes = [...page.querySelectorAll(".layout-block, .layout-flow-stream")];
    // 公式缩放、碰撞标记和图片着色由渲染过程产生，不能改变排版输入的标识。
    const transientClasses = new Set(["layout-fitted", "body-iteration-collision", "fit-limiter", "fit-blocker", "reader-image-host"]);
    const structure = nodes.map(node => [
      node.dataset.blockId || node.id || "",
      node.dataset.styleKind || "",
      node.dataset.bodyFontCandidate || "",
      node.dataset.singleColumnBodyCandidate || "",
      node.dataset.offsetBodyRole || "",
      node.dataset.offsetBodyPromoted || "",
      node.dataset.centeredBodyPromoted || "",
      node.dataset.flowKind || "",
      // Fitting may correct MinerU's single-line classification.
      node.dataset.originalLines || "",
      node.dataset.singleLineAlign || "",
      node.dataset.titleAlign || "",
      [...node.classList].filter(name => !transientClasses.has(name)).join(" "),
      // Different wording can produce different line breaks, so text is part
      // of the fit-cache identity.
      U.hashString(String(node.textContent || "").replace(/\s+/g, " ").trim())
    ].join(":")).join("|");
    const pageIndex = page.closest(".layout-page-wrap")?.dataset.page || "";
    const pane = page.closest("#source-layout") ? "source" : "translation";
    return `${layoutFitSnapshotKey(pane)}|${pageIndex}|${Math.round(page.clientWidth || 0)}|${U.hashString(navigator.userAgent + "|" + structure)}`;
  }

  function layoutFitPaneForPages(pages) {
    return pages?.find(page => page?.closest?.("#source-layout")) ? "source" : "translation";
  }

  function layoutFitStorageKey(key) {
    // Change this namespace whenever cached fitting rules become incompatible.
    return `litmtrans-layout-fit-runtime:snapshot-v${LAYOUT_FIT_SNAPSHOT_VERSION}:${U.hashString(key)}`;
  }

  function applyLayoutBodyFont(pages) {
    const requested = Number(state.layoutFontPt || 0);
    if (!Number.isFinite(requested) || requested <= 0) return;
    for (const page of pages || []) {
      if (page.closest?.('#source-layout')) continue;
      for (const node of page.querySelectorAll(".layout-flow-stream[data-style-kind='body_text'][data-flow-kind='text'], .layout-flow-stream[data-body-style-inherited='1'][data-flow-kind='text']")) {
        // 手动字号在自动拟合结束后应用，保留用户主动放大和局部重叠的选择。
        node.style.fontSize = `${(requested * 4 / 3).toFixed(2)}px`;
        node.dataset.userBodyFontPt = requested.toFixed(2);
      }
    }
  }

  function applyLayoutFitSnapshot(pages, snapshot) {
    const restored = new Set();
    const requested = (pages || []).filter(Boolean);
    if (snapshot?.version !== LAYOUT_FIT_SNAPSHOT_VERSION || !Array.isArray(snapshot.pages)) return restored;
    // Document-wide groups must be restored as one atomic fit.
    if (!requested.length || snapshot.pages.length !== requested.length) return restored;
    const byKey = new Map(snapshot.pages.map(page => [page.key, page]));
    const plans = [];
    for (const page of requested) {
      const pageKey = layoutFitPageKey(page);
      const record = byKey.get(pageKey);
      const nodes = [...page.querySelectorAll(".layout-block, .layout-flow-stream")];
      if (!record || !Array.isArray(record.styles) || record.styles.length !== nodes.length) return restored;
      plans.push({ page, pageKey, record, nodes });
    }
    for (const { page, pageKey, record, nodes } of plans) {
      for (let index = 0; index < nodes.length; index++) {
        const node = nodes[index];
        const style = record.styles[index];
        node.style.fontSize = style.fontSize;
        node.style.lineHeight = style.lineHeight;
        node.style.textAlign = style.textAlign || '';
        if (style.shortTitleWidth) {
          node.style.width = style.shortTitleWidth;
          node.style.whiteSpace = 'nowrap';
          node.dataset.shortTitleNoWrap = '1';
        }
        for (const key of ['bodyLeadingBeforeRelease', 'textFontBeforeReduction', 'textLeadingBeforeReduction', 'bodyStyleInherited']) {
          if (style[key] !== undefined) node.dataset[key] = style[key];
          else delete node.dataset[key];
        }
        if (node.dataset.equationDense === '1'
            && (style.bodyLeadingBeforeRelease !== undefined || style.textFontBeforeReduction !== undefined)) {
          node.style.setProperty('line-height', style.lineHeight, 'important');
        }
        if (style.singleLineTop !== undefined) {
          const paragraph = node.querySelector(':scope > .flow-para');
          if (paragraph) paragraph.style.top = style.singleLineTop;
        }
      }
      page.dataset.layoutFitKey = pageKey;
      restored.add(page);
    }
    return restored;
  }

  function restoreInjectedLayoutFitSnapshot(pages) {
    const pane = layoutFitPaneForPages(pages);
    if (pane === "source") return new Set();
    const key = layoutFitSnapshotKey(pane);
    const snapshot = layoutFitSnapshots.get(key) || state.data?.layout?.fitSnapshot;
    if (snapshot?.version !== LAYOUT_FIT_SNAPSHOT_VERSION || !Array.isArray(snapshot.pages)) return new Set();
    const restored = applyLayoutFitSnapshot(pages, snapshot);
    if (restored.size) layoutFitSnapshots.set(key, snapshot);
    return restored;
  }

  async function restoreLayoutFitSnapshot(pages) {
    const key = layoutFitSnapshotKey(layoutFitPaneForPages(pages));
    let snapshot = layoutFitSnapshots.get(key);
    if (!snapshot) {
      const restoredInjected = restoreInjectedLayoutFitSnapshot(pages);
      if (restoredInjected.size) return restoredInjected;
      try { snapshot = await hostCall("load-layout-cache", { key }); }
      catch (_) { snapshot = null; }
      if (!snapshot) {
        try { snapshot = JSON.parse(localStorage.getItem(layoutFitStorageKey(key)) || "null"); }
        catch (_) { snapshot = null; }
      }
      if (snapshot?.version === LAYOUT_FIT_SNAPSHOT_VERSION && Array.isArray(snapshot.pages)) layoutFitSnapshots.set(key, snapshot);
    }
    return applyLayoutFitSnapshot(pages, snapshot);
  }

  function saveLayoutFitSnapshot(pages) {
    const key = layoutFitSnapshotKey(layoutFitPaneForPages(pages));
    const snapshot = {
      version: LAYOUT_FIT_SNAPSHOT_VERSION,
      pages: (pages || []).map(page => {
        const nodes = [...page.querySelectorAll(".layout-block, .layout-flow-stream")];
        return {
          key: layoutFitPageKey(page),
          styles: nodes.map(node => ({ fontSize: node.style.fontSize, lineHeight: node.style.lineHeight, textAlign: node.style.textAlign,
            ...(node.dataset.shortTitleNoWrap === '1' ? { shortTitleWidth: node.style.width } : {}),
            ...(node.dataset.bodyLeadingBeforeRelease !== undefined ? { bodyLeadingBeforeRelease: node.dataset.bodyLeadingBeforeRelease } : {}),
            ...(node.dataset.textFontBeforeReduction !== undefined ? {
              textFontBeforeReduction: node.dataset.textFontBeforeReduction, textLeadingBeforeReduction: node.dataset.textLeadingBeforeReduction,
              singleLineTop: node.querySelector(':scope > .flow-para')?.style.top || undefined
            } : {}),
            ...(node.dataset.bodyStyleInherited === '1' ? { bodyStyleInherited: '1' } : {}) }))
        };
      })
    };
    layoutFitSnapshots.set(key, snapshot);
    pruneLegacyLayoutFitStorage();
    try { localStorage.setItem(layoutFitStorageKey(key), JSON.stringify(snapshot)); } catch (_) {}
    hostCall("save-layout-cache", { key, data: snapshot }).catch(() => {});
    // Keep the in-memory cache bounded across documents opened in one window.
    while (layoutFitSnapshots.size > 12) layoutFitSnapshots.delete(layoutFitSnapshots.keys().next().value);
    for (const page of pages || []) page.dataset.layoutFitKey = layoutFitPageKey(page);
  }

  async function runLayoutFit(pages) {
    // A hidden pane reports a zero-sized page.  Fitting and snapshotting that
    // transient geometry made a source-only -> translation-only switch retain
    // a 0px/0.2-scale solution until another resize happened.
    const requested = (pages || []).filter(page => page?.isConnected);
    const documentRoots = new Set(requested.map(page => page.closest(".layout-document")).filter(Boolean));
    // 两栏可能同时触发尺寸变化，各自按整篇拟合并保存。
    if (documentRoots.size > 1) {
      for (const root of documentRoots) await runLayoutFit([...root.querySelectorAll(".layout-page")]);
      return;
    }
    // A resize, cache miss or single-page request still needs a document-wide
    // body-font solution. Expand requests for one document before checking
    // page keys so no page acquires a private body-font result.
    const candidates = documentRoots.size === 1
      ? [...documentRoots.values().next().value.querySelectorAll(".layout-page")]
      : requested;
    for (const root of documentRoots) root.classList.add("layout-fit-measuring");
    const active = candidates.filter(page => {
      if (!page || !page.isConnected) return false;
      const rect = page.getBoundingClientRect();
      return page.clientWidth > 0 && page.clientHeight > 0 && rect.width > 0 && rect.height > 0;
    });
    if (!active.length) {
      for (const root of documentRoots) root.classList.remove("layout-fit-measuring");
      return;
    }

    // Measure in canonical source-page coordinates. CSS zoom then keeps CJK
    // glyph rasterization and baseline metrics stable in the visible reader.
    const transforms = active.map(page => page.style.transform);
    const zooms = active.map(page => page.style.zoom);
    try {
      if (typeof document !== "undefined" && document.fonts?.ready) {
        try { await document.fonts.ready; } catch (_) {}
      }
      fitLayoutTables(active);
      // A whole paragraph may arrive as one `lines` item. Render it once in
      // canonical coordinates before using cached measurements; if its
      // single-line presentation escapes the page, convert it to a wrapped
      // block first because that changes the measured geometry.
      demoteFalseSingleLineText(active);
      let pending = active.filter(page => page.dataset.layoutFitKey !== layoutFitPageKey(page));
      if (pending.length) {
        const restored = await restoreLayoutFitSnapshot(active);
        // Full snapshot or full solve: document-wide groups must never combine
        // cached neighbouring pages with a newly fitted subset.
        pending = restored.size === active.length ? [] : active;
      }
      if (!pending.length) {
        // A restored snapshot already has fitted text styles, but equation
        // dimensions depend on the newly created KaTeX nodes. Re-converge
        // those cheaply in canonical coordinates without re-running text fit.
        fitLayoutFormulas(active, { expand: true });
        const codeFitChanged = clampTranslatedCodeOverflow();
        fitSingleLineTextInk(active);
        if (codeFitChanged) saveLayoutFitSnapshot(active);
        return;
      }
      // Any invalid page invalidates the shared document solution.
      const titleClusters = fitLayoutPages(pending);
      finalizeLayoutTypography(pending);
      fitSingleLineTextInk(active);
      if (titleClusters?.length) shrinkTitleClusters(titleClusters);
      reduceFinalLayoutTextFont(pending);
      fitArticleTitlesWithinFrames(pending);
      saveLayoutFitSnapshot(active);
    }
    finally {
      publishCompactLayoutDebugLabels();
      for (let index = 0; index < active.length; index++) {
        active[index].style.transform = transforms[index];
        active[index].style.zoom = zooms[index];
      }
      for (const root of documentRoots) root.classList.remove("layout-fit-measuring");
    }
  }

  // The initial paint and ResizeObserver can both request a fit in one frame.
  // Coalescing keeps an uncached document to one measurement pass and lets a
  // restored snapshot skip the duplicate work entirely.
  const MAX_CONSECUTIVE_LAYOUT_FIT_PASSES = 2;
  const queuedLayoutFitPages = new Set();
  let layoutFitRun = null;
  function ensureLayoutFit(pages) {
    for (const page of pages || []) {
      if (page?.isConnected) queuedLayoutFitPages.add(page);
    }
    if (layoutFitRun) return layoutFitRun;
    layoutFitRun = (async () => {
      let fittedTranslation = false;
      let passCount = 0;
      // A page-size observer can fire while the fitter is writing zoom and
      // height styles. Never let that feedback keep the Zotero UI thread in
      // one unbroken all-document solve. A later turn can safely reconcile
      // any genuinely newer geometry after the host has processed input.
      while (queuedLayoutFitPages.size && passCount < MAX_CONSECUTIVE_LAYOUT_FIT_PASSES) {
        const batch = [...queuedLayoutFitPages];
        queuedLayoutFitPages.clear();
        fittedTranslation ||= batch.some(page => Boolean(page?.closest?.("#translation-layout")));
        await runLayoutFit(batch);
        passCount += 1;
      }
      if (queuedLayoutFitPages.size) {
        const deferred = [...queuedLayoutFitPages];
        queuedLayoutFitPages.clear();
        setTimeout(() => {
          void ensureLayoutFit(deferred);
        }, 0);
      }
      // Keep the control synchronized with refits triggered after reveal.
      if (fittedTranslation) reflectAutomaticLayoutFont(els["translation-layout"]);
    })().finally(() => { layoutFitRun = null; });
    return layoutFitRun;
  }

  function nextLayoutPaint() {
    return new Promise(resolve => requestAnimationFrame(resolve));
  }

  function queueLayoutPageScaleRefresh(container) {
    // A completed layout can be published while Gecko is still applying the
    // conversation sidebar's width. ResizeObserver normally catches that
    // later, but an unchanged final size has no second notification. Re-read
    // existing page wrappers after two settled paints; this only reapplies
    // their visual scale and deliberately does not rerun text fitting.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (state.mode !== "layout" || !container?.isConnected || container.hidden) return;
      for (const page of container.querySelectorAll(".layout-page")) {
        page._litmtransRefreshLayoutScale?.(false);
      }
    }));
  }

  async function waitForLayoutFitToSettle(pageNodes) {
    // Building a pane registers its ResizeObservers in a frame, then those
    // observers queue their first fit in the following frame.  Revealing the
    // page after only a direct `ensureLayoutFit()` therefore exposes a
    // transient, pre-scale layout on slower hosts.  Let that observer turn
    // happen, drain its work, then require one quiet paint/fit cycle before
    // lifting the mask.
    await nextLayoutPaint();
    await nextLayoutPaint();
    const visiblePages = (pageNodes || []).filter(page => {
      if (!page?.isConnected || page.closest("[hidden]")) return false;
      const rect = page.getBoundingClientRect();
      return page.clientWidth > 0 && page.clientHeight > 0 && rect.width > 0 && rect.height > 0;
    });
    // Translation can finish while the reader is in stream mode or while the
    // live-preview pane is being replaced. A zero-sized/hidden page cannot be
    // measured. Keep the pending mask; renderMode() resumes this same atomic
    // settle operation when the pane becomes visible.
    if (!visiblePages.length) return false;
    await ensureLayoutFit(pageNodes);
    await nextLayoutPaint();
    await ensureLayoutFit(pageNodes);
    return true;
  }

  function scheduleLayoutPaneSettle(container, scroll, renderVersion, position = null) {
    if (!container?.isConnected) return Promise.resolve(false);
    const version = String(renderVersion || container.dataset.layoutRenderVersion || "0");
    if (container._litmtransSettlePromise && container._litmtransSettleVersion === version) {
      return container._litmtransSettlePromise;
    }
    const task = (async () => {
      const pageNodes = [...container.querySelectorAll(".layout-page")];
      const fitted = await waitForLayoutFitToSettle(pageNodes);
      if (!fitted || container.dataset.layoutRenderVersion !== version) return false;
      reflectAutomaticLayoutFont(container);
      if (position) restoreLayoutScrollPosition(scroll, position);
      container.classList.remove("layout-fit-pending");
      queueLayoutPageScaleRefresh(container);
      // A completed translation can become visible after its final event was
      // received. This is the first safe point for deferred PDF attachments.
      if (container === els["translation-layout"] && state.data?.layout?.meta?.complete) {
        queueLayoutPDFAttachmentsAfterFinalPublication();
      }
      return true;
    })().finally(() => {
      if (container._litmtransSettlePromise === task) {
        container._litmtransSettlePromise = null;
        container._litmtransSettleVersion = "";
      }
    });
    container._litmtransSettleVersion = version;
    container._litmtransSettlePromise = task;
    return task;
  }

  function applyLayoutPageRenderScale(pageNode, scale) {
    // `transform: scale()` resamples already-rasterized glyphs and produces
    // visibly uneven text sharpness between layout blocks at fractional scales.
    // Modern Zotero/Firefox supports CSS zoom, which lays out and rasterizes
    // glyphs at their final size. Keep the transform path only for old hosts.
    const supportsZoom = typeof CSS !== "undefined" && typeof CSS.supports === "function"
      && CSS.supports("zoom", "1");
    if (supportsZoom) {
      pageNode.style.transform = "none";
      pageNode.style.zoom = String(scale);
      pageNode.dataset.renderScaleMode = "zoom";
      return;
    }
    pageNode.style.zoom = "1";
    pageNode.style.transform = `scale(${scale})`;
    pageNode.dataset.renderScaleMode = "transform-fallback";
  }

  function layoutTranslationPageState(page, useTranslation) {
    const blocks = Array.isArray(page?.blocks) ? page.blocks : [];
    const hasTranslatableBlocks = blocks.some(block => Boolean(block?.translatable));
    const hasPageTranslation = blocks.some(block => Boolean((block?.translatable && block?.translatedText) || block?.translatedTableHTML || block?.translatedImageLabels?.length))
      || (page?.restoration?.absoluteBlocks || []).some(block => Boolean(block?.translatedTableHTML || block?.translatedImageLabels?.length));
    // Reference-only and media-only pages have no requested translation IDs.
    // Keep rendering their source representation in the translation pane;
    // otherwise a complete bibliography becomes an unexplained blank page.
    const showAwaitingOverlay = Boolean(useTranslation && hasTranslatableBlocks && !hasPageTranslation);
    return { showAwaitingOverlay };
  }

  function fitLayoutText(pageNode) {
    const documentRoot = pageNode.closest(".layout-document");
    fitLayoutPages(documentRoot ? [...documentRoot.querySelectorAll(".layout-page")] : [pageNode]);
  }

  function abstractBlockIDs(model) {
    const ids = new Set();
    const bodyIDs = new Set();
    const collectBody = (item) => {
      if (item.id) bodyIDs.add(item.id);
      for (const part of item.parts || []) collectBody(part);
      for (const paragraph of item.paragraphs || []) {
        for (const part of paragraph.parts || []) collectBody(part);
      }
    };
    for (const page of model?.pages || []) {
      for (const stream of page.restoration?.streams || []) {
        if (stream.styleKind === 'body_text') {
          for (const item of stream.items || []) collectBody(item);
        }
      }
    }
    for (const page of model?.pages || []) {
      // 缺少明确边界时不跨页延续摘要状态，正文分类始终优先。
      let inAbstract = false;
      for (const block of page.blocks || []) {
        const type = String(block.type || '').toLowerCase();
        const text = String(block.text || '').replace(/\s+/g, ' ').trim();
        const label = /^(?:(?:\d+|[IVX]+)[.)．、]?\s+)?(?:abstract\b|摘\s*要)/i.exec(text);
        const remainder = label ? text.slice(label[0].length) : '';
        const heading = Boolean(label && /^[\s:：.．—–-]*$/.test(remainder));
        const inlineAbstract = Boolean(label && /^(?:\s*[:：.．—–-]\s*|\s+)\S/.test(remainder));
        if (type === 'body_text' || block.styleKind === 'body_text' || bodyIDs.has(block.id)) {
          inAbstract = false;
          continue;
        }
        if (heading || type === 'abstract_title') {
          inAbstract = true;
          continue;
        }
        if (type === 'title' || type === 'ref_text' || /^(?:key\s*words?\b|index\s+terms?\b|关\s*键\s*词|關\s*鍵\s*詞)/i.test(text) ||
            /^(?:(?:\d+(?:\.\d+)*|[IVX]+)[.)．、]?\s*)?(?:introduction|background|materials\s+and\s+methods|methods|results|discussion|conclusions?|引言|绪论|緒論|背景|方法|结果|結論|结论)\s*[:：.．—–-]?\s*$/i.test(text) ||
            (text.length <= 100 && /^(?:\d+(?:\.\d+)*|[IVX]+)[.)．、]?\s+\p{L}[^。!?！？]*$/u.test(text))) {
          inAbstract = false;
        }
        if (inlineAbstract || type === 'abstract') inAbstract = true;
        if (type === 'abstract' || inlineAbstract || (inAbstract && type === 'text')) {
          if (block.id) ids.add(block.id);
        }
      }
    }
    return ids;
  }

  function shouldAdjustAbstractFont(node) {
    return node.dataset.abstractBody === '1'
      && node.dataset.styleKind !== 'body_text'
      && node.dataset.blockKind !== 'body_text';
  }

  function dualColumnBodyFontCandidates(model) {
    const candidates = new Set();
    const profiles = [];
    const laneBox = (stream, page) => {
      const box = stream.bbox;
      if (!Array.isArray(box) || box.length < 4 || !(page.width > 0 && page.height > 0)) return null;
      const [left, top, right, bottom] = box.map(Number);
      const width = (right - left) / page.width;
      if (![left, top, right, bottom].every(Number.isFinite) || width < .28 || width > .50 || bottom <= top) return null;
      return { left: left / page.width, right: right / page.width, top: top / page.height, bottom: bottom / page.height };
    };
    for (const page of model?.pages || []) {
      for (const stream of page.restoration?.streams || []) {
        if (stream.styleKind !== 'body_text' || stream.bodyInherited) continue;
        const box = laneBox(stream, page);
        if (box) profiles.push(box);
      }
    }
    if (!profiles.length) return candidates;
    for (const page of model?.pages || []) {
      // 首页作者、摘要和出版信息保持原处理；这里只补后续双栏页的长正文。
      if (!(page.index > 1)) continue;
      const streams = page.restoration?.streams || [];
      const lanes = streams.filter(s => ['text', 'body_text'].includes(s.styleKind) && !s.refsOnly)
        .map(s => laneBox(s, page)).filter(Boolean);
      const dualColumn = lanes.some(a => lanes.some(b =>
        b.left >= a.right + .02 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) >= .08));
      if (!dualColumn) continue;
      for (const stream of streams) {
        if (stream.styleKind !== 'text' || stream.debugRole !== 'text' || stream.refsOnly) continue;
        const box = laneBox(stream, page);
        if (!box || box.top < .06 || box.bottom > .94 || !profiles.some(p =>
          Math.abs(p.left - box.left) <= .025 && Math.abs(p.right - box.right) <= .025)) continue;
        const parts = (stream.items || []).flatMap(item => item.parts || [item]);
        if (!parts.length || parts.some(p => p.kind !== 'text' || p.fromList || p.symbolGlossary || p.tocRows?.length)) continue;
        const sourceLines = parts.reduce((sum, p) => sum + Number(p.originalLineCount || 0), 0);
        const text = parts.map(p => p.roleText || p.text || '').join(' ').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
        if (sourceLines < 4 || /^(?:abstract\b|摘要|fig(?:ure)?\.?\s*\d|table\s*\d|图\s*\d|表\s*\d|citation:|copyright|funding:|received:|accepted:|published:|correspondence:|keywords?\s*:|doi\s*:)/i.test(text)
            || /https?:\/\/|www\.|@|©/.test(text)) continue;
        if (Layout?.affiliationLikeText?.(text) || Layout?.authorBylineLikeText?.(text) || Layout?.bibliographyLikeText?.(text)) continue;
        const words = text.match(/[A-Za-z][A-Za-z'-]{2,}/g) || [];
        const cjk = text.match(/[\u3400-\u9fff]/g) || [];
        const sentences = (text.match(/[.!?。！？]/g) || []).length;
        if (sentences >= 2 && ((words.length >= 32 && text.length >= 180) || cjk.length >= 80)) candidates.add(stream);
      }
    }
    return candidates;
  }

  function isNonProseSingleColumnText(text) {
    return /^(?:abstract\b|摘要|fig(?:ure)?\.?\s*\d|table\s*\d|图\s*\d|表\s*\d|citation:|editor:|copyright|funding:|data availability|competing interests|received\b|accepted\b|published\b|correspondence:|keywords?\s*:|doi\s*:|equal contribution\b|[*∗†‡§])/i.test(text)
      || /https?:\/\/|www\.|@|©/.test(text)
      || Boolean(Layout?.affiliationLikeText?.(text) || Layout?.authorBylineLikeText?.(text) || Layout?.bibliographyLikeText?.(text));
  }

  function pageHasParallelSingleColumnLanes(page) {
    const streams = page.restoration?.streams || [];
    const laneBoxes = streams
      .filter(s => ['text', 'body_text'].includes(s.styleKind) && !s.refsOnly && Array.isArray(s.bbox) && s.bbox.length >= 4)
      .map(s => ({
        left: s.bbox[0] / page.width, right: s.bbox[2] / page.width,
        top: s.bbox[1] / page.height, bottom: s.bbox[3] / page.height,
        width: (s.bbox[2] - s.bbox[0]) / page.width
      }))
      .filter(b => b.width >= .18 && b.width <= .72 && b.bottom - b.top >= .025);
    return laneBoxes.some(a => laneBoxes.some(b =>
      b.left >= a.right + .035 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) >= .06));
  }

  function singleColumnBodyFontCandidates(model, abstractIDs = new Set(), centeredProfile = null) {
    const candidates = new Set();
    const bodyByPage = new Map();
    const allBodies = [];
    for (const page of model?.pages || []) {
      if (!(page.width > 0 && page.height > 0)) continue;
      const bodies = [];
      for (const stream of page.restoration?.streams || []) {
        const isPromoted = centeredProfile?.promote?.has(stream);
        if ((!isPromoted && (stream.styleKind !== 'body_text' || stream.bodyInherited)) || stream.refsOnly) continue;
        const box = stream.bbox;
        if (!Array.isArray(box) || box.length < 4 || !box.every(Number.isFinite)) continue;
        const [left, top, right, bottom] = box;
        if (bottom <= top) continue;
        bodies.push({
          left: left / page.width, right: right / page.width,
          top: top / page.height, bottom: bottom / page.height,
          width: (right - left) / page.width
        });
      }
      if (bodies.some(a => bodies.some(b =>
        b.left >= a.right + .02 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) >= .08))) {
        return candidates;
      }
      if (bodies.length) {
        bodyByPage.set(page, bodies);
        allBodies.push(...bodies);
      }
    }
    const wideBodies = allBodies.filter(b => b.width >= .50);
    if (wideBodies.length < 2) return candidates;
    const docLefts = wideBodies.map(b => b.left).sort((a, b) => a - b);
    const docRights = wideBodies.map(b => b.right).sort((a, b) => a - b);
    const docLane = {
      left: docLefts[Math.floor(docLefts.length / 2)],
      right: docRights[Math.floor(docRights.length / 2)],
      minLeft: docLefts[0],
      maxRight: docRights[docRights.length - 1]
    };
    const docLaneWidth = Math.max(.2, docLane.right - docLane.left);
    let p1AbstractBottom = 0;
    const firstPage = (model?.pages || []).find(page => page.index === 1);
    if (firstPage && firstPage.height > 0) {
      for (const stream of firstPage.restoration?.streams || []) {
        const parts = (stream.items || []).flatMap(item => item.parts || [item]);
        if (parts.some(part => abstractIDs.has(part.id)) && Array.isArray(stream.bbox)) {
          p1AbstractBottom = Math.max(p1AbstractBottom, stream.bbox[3] / firstPage.height);
        }
      }
    }
    for (const page of model?.pages || []) {
      if (!(page.width > 0 && page.height > 0)) continue;
      if (page.index > 1 && pageHasParallelSingleColumnLanes(page)) continue;
      const streams = page.restoration?.streams || [];
      const pageBodies = (bodyByPage.get(page) || []).filter(b => b.width >= .50);
      const laneLeftMin = pageBodies.length ? Math.min(...pageBodies.map(b => b.left)) : docLane.minLeft;
      const laneRightMax = pageBodies.length ? Math.max(...pageBodies.map(b => b.right)) : docLane.maxRight;
      const laneWidth = Math.max(.2, laneRightMax - laneLeftMin);
      const equations = (page.restoration?.absoluteBlocks || page.blocks || [])
        .filter(block => ['interline_equation', 'equation'].includes(String(block?.type || '').toLowerCase()) && Array.isArray(block.bbox) && block.bbox.length >= 4)
        .map(block => block.bbox);
      for (const stream of streams) {
        if (centeredProfile?.promote?.has(stream)) continue;
        if (stream.styleKind !== 'text' || stream.debugRole !== 'text' || stream.refsOnly
          || stream.bodyInherited || stream.textRegion || stream.sidebarInfo) continue;
        const box = stream.bbox;
        if (!Array.isArray(box) || box.length < 4 || !box.every(Number.isFinite)) continue;
        const [leftPx, topPx, rightPx, bottomPx] = box;
        const left = leftPx / page.width, right = rightPx / page.width;
        const top = topPx / page.height, bottom = bottomPx / page.height;
        const width = right - left;
        if (top < .055 || bottom > .94 || bottom <= top) continue;
        const parts = (stream.items || []).flatMap(item => item.parts || [item]);
        if (!parts.length || parts.some(p => p.kind !== 'text' || p.fromList || p.symbolGlossary || p.tocRows?.length || abstractIDs.has(p.id))) continue;
        const sourceLines = parts.reduce((sum, p) => sum + Number(p.originalLineCount || 0), 0);
        const text = parts.map(p => p.roleText || p.text || '').join(' ').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
        if (!text || isNonProseSingleColumnText(text)) continue;
        if (/^\([A-Z0-9._-]{1,10}\)$/.test(text)
          || /^\d+(?:\.\d+)?\s*(?:[a-zA-Zμµ°%/]+)?$/.test(text)) continue;
        if (page.index === 1) {
          // 首页仅对摘要之后的整栏引言段做末尾继承（有明确摘要时允许 2 行起），保持作者、单位、摘要和脚注原路径。
          const minTop = p1AbstractBottom > 0 ? p1AbstractBottom - .01 : .50;
          const minP1Lines = p1AbstractBottom > 0 ? 2 : 3;
          if (top < minTop || sourceLines < minP1Lines) continue;
          if (Math.abs(left - docLane.left) > .035 || Math.abs(right - docLane.right) > .035) continue;
          if (width < docLaneWidth * .85) continue;
          candidates.add(stream);
          continue;
        }
        const leftMatches = pageBodies.length
          ? pageBodies.some(b => Math.abs(left - b.left) <= .035)
          : (left >= docLane.minLeft - .045 && left <= docLane.left + .045);
        // 允许单栏内缩进列表/定理子项（右缩进不超过栏宽 16% 且右边界仍在主栏内）走末尾纯继承。
        const indentedInLane = left >= laneLeftMin - .045 && left <= laneLeftMin + laneWidth * .16;
        const staysInside = right <= laneRightMax + .055;
        if ((!leftMatches && !indentedInLane) || !staysInside) continue;
        const fullLaneMatch = Math.abs(left - docLane.left) <= .045 && Math.abs(right - docLane.right) <= .045 && width >= docLaneWidth * .85;
        const indentedRightMatch = indentedInLane && Math.abs(right - docLane.right) <= .045 && width >= docLaneWidth * .72;
        if (sourceLines >= 3) {
          if (fullLaneMatch || indentedRightMatch) candidates.add(stream);
          continue;
        }
        if (sourceLines < 1 || sourceLines > 2) continue;
        const nearEquation = equations.some(eq => Math.max(topPx - eq[3], eq[1] - bottomPx, 0) <= 36);
        if (width < laneWidth * .20 && !nearEquation) continue;
        candidates.add(stream);
      }
    }
    return candidates;
  }

  function offsetSingleColumnBodyProfile(model, abstractIDs = new Set()) {
    const records = [];
    for (const page of model?.pages || []) {
      if (!(page.index > 1 && page.width > 0 && page.height > 0)) continue;
      for (const stream of page.restoration?.streams || []) {
        if (!['text', 'body_text'].includes(stream.styleKind) || stream.refsOnly || stream.bodyInherited) continue;
        const parts = (stream.items || []).flatMap(item => item.parts || [item]);
        if (!parts.length || parts.some(p => p.kind !== 'text' || p.fromList || p.symbolGlossary || p.tocRows?.length || abstractIDs.has(p.id))) continue;
        const text = parts.map(p => p.roleText || p.text || '').join(' ').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
        if (/^(?:abstract\b|摘要|fig(?:ure)?\.?\s*\d|table\s*\d|图\s*\d|表\s*\d|citation:|editor:|copyright|funding:|data availability|competing interests|received\b|accepted\b|published\b|correspondence:|keywords?\s*:|doi\s*:)/i.test(text)
          || /https?:\/\/|www\.|@|©/.test(text) || Layout?.affiliationLikeText?.(text)
          || Layout?.authorBylineLikeText?.(text) || Layout?.bibliographyLikeText?.(text)) continue;
        const box = stream.bbox;
        if (!Array.isArray(box) || box.length < 4 || !box.every(Number.isFinite)) continue;
        const [left, top, right, bottom] = box;
        if (top < page.height * .055 || bottom > page.height * .94 || bottom <= top) continue;
        const lines = parts.reduce((sum, p) => sum + Number(p.originalLineCount || 0), 0);
        const words = (text.match(/[A-Za-z][A-Za-z'-]{2,}/g) || []).length;
        const cjk = (text.match(/[\u3400-\u9fff]/g) || []).length;
        const sentences = (text.match(/[.!?。！？]/g) || []).length;
        const long = lines >= 3 && sentences >= 2 && (words >= 32 && text.length >= 180 || cjk >= 80);
        records.push({ stream, page: page.index, left: left / page.width, right: right / page.width,
          top: top / page.height, bottom: bottom / page.height, lines, long, text, parts });
      }
    }
    const seeds = records.filter(r => r.long && r.left >= .20 && r.right >= .82
      && r.right - r.left >= .50 && r.right - r.left <= .70 && r.left - (1 - r.right) >= .12);
    let anchors = [];
    for (const seed of seeds) {
      const cluster = seeds.filter(r => Math.abs(r.left - seed.left) <= .025 && Math.abs(r.right - seed.right) <= .035);
      if (cluster.length > anchors.length) anchors = cluster;
    }
    if (anchors.length < 3 || new Set(anchors.map(r => r.page)).size < 2) return null;
    const median = values => { const sorted = values.sort((a, b) => a - b); return sorted[Math.floor(sorted.length / 2)]; };
    const left = median(anchors.map(r => r.left)), right = median(anchors.map(r => r.right));
    const parallelPages = new Set(records.filter(r => r.long && r.right <= left - .02 && r.right - r.left >= .18
      && anchors.some(a => a.page === r.page && Math.min(a.bottom, r.bottom) - Math.max(a.top, r.top) >= .08)).map(r => r.page));
    if (parallelPages.size >= 2) return null;
    const members = records.filter(r => Math.abs(r.left - left) <= .025 && r.right <= right + .035
      && r.right - r.left >= (right - left) * .45 && r.text.length >= 40 && r.lines >= 1);
    const sourceFonts = anchors.flatMap(r => r.parts.map(p => Number(p.fontEstimate)).filter(f => Number.isFinite(f) && f >= 4 && f <= 20));
    return { roles: new Map(members.map(r => [r.stream, r.stream.styleKind === 'body_text' ? 'donor' : r.long ? 'anchor' : 'candidate'])),
      sourceFont: sourceFonts.length ? median(sourceFonts) : 0, leftRatio: left };
  }

  function promoteOffsetBodyNode(node, role, sourceFont) {
    node.dataset.offsetBodyRole = role;
    if (role === 'donor' || !(sourceFont > 0)) return;
    // 只调整译文 DOM 的排版角色，原始模型和块坐标保持不变。
    node.dataset.offsetBodyPromoted = '1';
    node.dataset.styleKind = 'body_text';
    node.dataset.bodyInherited = '0';
    node.dataset.baseFont = String(sourceFont);
    node.dataset.baseLineRatio = '1.22';
    node.dataset.lineRatio = '1.22';
    node.style.lineHeight = '1.22';
    node.classList.remove('debug-text');
    node.classList.add('debug-body_candidate');
  }

  function centeredSingleColumnBodyProfile(model, abstractIDs = new Set()) {
    const records = [];
    let parallelPages = 0;
    for (const page of model?.pages || []) {
      if (!(page.index > 1 && page.width > 0 && page.height > 0)) continue;
      if (pageHasParallelSingleColumnLanes(page)) {
        parallelPages++;
        continue;
      }
      for (const stream of page.restoration?.streams || []) {
        if (!['text', 'body_text'].includes(stream.styleKind) || stream.refsOnly || stream.bodyInherited
          || stream.textRegion || stream.sidebarInfo) continue;
        const parts = (stream.items || []).flatMap(item => item.parts || [item]);
        if (!parts.length || parts.some(p => p.kind !== 'text' || p.fromList || p.symbolGlossary || p.tocRows?.length || abstractIDs.has(p.id))) continue;
        const text = parts.map(p => p.roleText || p.text || '').join(' ').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
        if (!text || isNonProseSingleColumnText(text)) continue;
        const box = stream.bbox;
        if (!Array.isArray(box) || box.length < 4 || !box.every(Number.isFinite)) continue;
        const [leftPx, topPx, rightPx, bottomPx] = box;
        const left = leftPx / page.width, right = rightPx / page.width;
        const top = topPx / page.height, bottom = bottomPx / page.height;
        const width = right - left;
        if (top < .055 || bottom > .94 || bottom <= top) continue;
        const lines = parts.reduce((sum, p) => sum + Number(p.originalLineCount || 0), 0);
        const words = (text.match(/[A-Za-z][A-Za-z'-]{2,}/g) || []).length;
        const cjk = (text.match(/[\u3400-\u9fff]/g) || []).length;
        const sentences = (text.match(/[.!?。！？]/g) || []).length;
        const long = lines >= 3 && sentences >= 2 && ((words >= 32 && text.length >= 180) || cjk >= 80);
        records.push({ stream, page: page.index, left, right, width, lines, long, parts });
      }
    }
    if (parallelPages >= 2) return null;
    const seeds = records.filter(r => r.long
      && r.left <= .42 && r.right >= .58
      && r.width >= .50 && r.width <= .74
      && Math.abs(r.left - (1 - r.right)) <= .12);
    let anchors = [];
    for (const seed of seeds) {
      const cluster = seeds.filter(r => Math.abs(r.left - seed.left) <= .045 && Math.abs(r.right - seed.right) <= .045);
      if (cluster.length > anchors.length) anchors = cluster;
    }
    if (anchors.length < 3 || new Set(anchors.map(r => r.page)).size < 2) return null;
    // 已有稳定正文组（覆盖 >= 50% 长正文锚点）时直接退出，零干扰现有排版。
    const alreadyBody = anchors.filter(r => r.stream.styleKind === 'body_text').length;
    if (alreadyBody / anchors.length >= .50) return null;
    const median = values => { const sorted = values.slice().sort((a, b) => a - b); return sorted[Math.floor(sorted.length / 2)]; };
    const left = median(anchors.map(r => r.left));
    const right = median(anchors.map(r => r.right));
    const promote = new Set(anchors.filter(r => r.stream.styleKind !== 'body_text').map(r => r.stream));
    for (const r of records) {
      if (r.stream.styleKind !== 'text' || r.lines < 3) continue;
      if (Math.abs(r.left - left) <= .045 && Math.abs(r.right - right) <= .045 && r.width >= (right - left) * .85) {
        promote.add(r.stream);
      }
    }
    if (!promote.size) return null;
    const sourceFonts = anchors.flatMap(r => r.parts.map(p => Number(p.fontEstimate)).filter(f => Number.isFinite(f) && f >= 4 && f <= 20));
    return { promote, leftRatio: left, rightRatio: right, sourceFont: sourceFonts.length ? median(sourceFonts) : 9.0 };
  }

  function promoteCenteredBodyNode(node, sourceFont) {
    if (!(sourceFont > 0)) return;
    // 只在译文 DOM 补建居中窄单栏正文基准，不修改原始编译模型与缓存。
    node.dataset.centeredBodyPromoted = '1';
    node.dataset.styleKind = 'body_text';
    node.dataset.bodyInherited = '0';
    node.dataset.baseFont = String(sourceFont);
    node.dataset.baseLineRatio = '1.22';
    node.dataset.lineRatio = '1.22';
    node.style.lineHeight = '1.22';
    node.classList.remove('debug-text');
    node.classList.add('debug-body_candidate');
  }

  function groupedAuxiliaryTextStreams(page) {
    const streams = page.restoration?.streams || [];
    const headings = (page.restoration?.absoluteBlocks || page.blocks || [])
      .filter(block => block.type === 'title' && Array.isArray(block.bbox))
      .sort((a, b) => a.bbox[1] - b.bbox[1]);
    const replacements = new Map(), consumed = new Set();
    for (const heading of headings) {
      const text = String(heading.text || '').replace(/<[^>]*>/g, '').trim();
      const region = /^(?:author contributions?|作者贡献|作者贡献声明)\s*[:：]?$/i.test(text) ? 'author-contributions'
        : /^(?:supporting information|supplementary information|支持信息|补充信息|补充材料)\s*[:：]?$/i.test(text) ? 'supporting-information' : '';
      if (!region) continue;
      const [left, top, , bottom] = heading.bbox;
      const next = headings.find(block => block.bbox[1] > top + 1 && Math.abs(block.bbox[0] - left) < page.width * .06);
      const end = next?.bbox[1] ?? page.height * .94;
      const members = streams.filter(stream => !consumed.has(stream) && !stream.refsOnly
        && ['text', 'body_text'].includes(stream.styleKind) && Array.isArray(stream.bbox)
        && stream.bbox[1] >= bottom - 1 && stream.bbox[3] <= end + 1
        && Math.abs(stream.bbox[0] - left) < page.width * .04
        && (stream.items || []).every(item => (item.parts || [item]).every(part => part.kind === 'text')))
        .sort((a, b) => a.bbox[1] - b.bbox[1]);
      if (members.length < 2) continue;
      // 只合并明确小标题下的文本区域，保留条目分行和原始缓存。
      const merged = { ...members[0], styleKind: 'text', debugRole: 'text', bodyInherited: false,
        textRegion: region, lineHeight: 1.22, paragraphGap: .08,
        items: members.flatMap(stream => stream.items || []),
        bbox: [Math.min(...members.map(s => s.bbox[0])), Math.min(...members.map(s => s.bbox[1])),
          Math.max(...members.map(s => s.bbox[2])), Math.max(...members.map(s => s.bbox[3]))] };
      replacements.set(members[0], merged);
      for (const member of members) consumed.add(member);
    }
    return streams.flatMap(stream => replacements.has(stream) ? [replacements.get(stream)] : consumed.has(stream) ? [] : [stream]);
  }

  function mergeOffsetBodyStreams(streams, page, profile) {
    if (!profile || !Layout?.mergeVerticalBodyItems) return streams;
    const main = streams.filter(stream => !stream.textRegion && profile.roles.has(stream));
    if (main.length < 2) return streams;
    const selected = new Set(main);
    const parts = main.flatMap(stream => (stream.items || []).flatMap(item => item.parts || [item]))
      .map(part => ({ ...part, kind: 'text', debugRole: 'body_candidate', columnKey: 'runtime-offset-main' }));
    const blockers = streams.filter(stream => !selected.has(stream))
      .map(stream => ({ kind: 'text', debugRole: 'runtime-barrier', bbox: stream.bbox }));
    // 复用原正文合并条件和障碍物保护，仅在运行时处理已确认的新主栏。
    const merged = Layout.mergeVerticalBodyItems([...parts, ...blockers], page.restoration?.absoluteBlocks || [])
      .filter(item => item.debugRole === 'merged_body')
      .map(item => {
        const stream = { ...main[0], items: [item], bbox: [...item.bbox],
          debugRole: 'merged_body', styleKind: 'body_text', bodyInherited: false };
        profile.roles.set(stream, 'anchor');
        return stream;
      });
    if (!merged.length) return streams;
    let emitted = false;
    return streams.flatMap(stream => {
      if (!selected.has(stream)) return [stream];
      if (emitted) return [];
      emitted = true;
      return merged;
    });
  }

  function mergeSidebarInfoStreams(streams, page, profile) {
    if (page.index !== 1 || !profile || !Layout?.mergeVerticalBodyItems) return streams;
    const left = page.width * profile.leftRatio;
    const candidates = streams.filter(stream => !stream.textRegion && !stream.refsOnly
      && ['text', 'body_text'].includes(stream.styleKind) && Array.isArray(stream.bbox)
      && stream.bbox[2] <= left + 1 && stream.bbox[0] < left * .65
      && (stream.items || []).every(item => (item.parts || [item]).every(part => part.kind === 'text')));
    const metadata = candidates.filter(stream => /^(?:citation:|editor:|received:|accepted:|published:|peer review history:|copyright:|funding:|data availability|competing interests:)/i
      .test((stream.items || []).map(item => item.roleText || item.text || '').join(' ').trim()));
    if (metadata.length < 2) return streams;
    const start = Math.min(...metadata.map(stream => stream.bbox[1]));
    const selected = new Set(candidates.filter(stream => stream.bbox[1] >= start));
    if (selected.size < 2) return streams;
    const parts = [...selected].flatMap(stream => (stream.items || []).flatMap(item => item.parts || [item]))
      .map(part => ({ ...part, kind: 'text', debugRole: 'body_candidate', columnKey: 'runtime-sidebar' }));
    const blockers = streams.filter(stream => !selected.has(stream)).map(stream => ({ kind: 'text', debugRole: 'runtime-barrier', bbox: stream.bbox }));
    const merged = Layout.mergeVerticalBodyItems([...parts, ...blockers], page.restoration?.absoluteBlocks || [])
      .filter(item => item.debugRole === 'merged_body')
      .map(item => ({ ...[...selected][0], styleKind: 'text', debugRole: 'text', bodyInherited: false,
        sidebarInfo: true, bbox: [...item.bbox], items: [{ ...item,
          paragraphs: item.parts.flatMap(part => part.paragraphs?.length ? part.paragraphs : [{ parts: part.parts || [part], indent: part.indent || 0 }]) }] }));
    if (!merged.length) return streams;
    let emitted = false;
    return streams.flatMap(stream => {
      if (!selected.has(stream)) return [stream];
      if (emitted) return [];
      emitted = true;
      return merged;
    });
  }

  function linkifyLayoutDocument(root, pane, referenceNumbers = {}) {
    root?.normalize?.();
    const references = new Map();
    const authorYears = new Map();
    const authorNames = new Set();
    let authorSerial = 0;
    const setUnique = (map, key, id) => {
      map.set(key, map.has(key) ? null : id);
    };
    for (const entry of root.querySelectorAll('.flow-ref, .layout-block.type-ref_text')) {
      const match = entry.textContent.match(/^\s*(?:\[(\d+)\]|【(\d+)】|(\d+)[.)])\s*/);
      const first = [...entry.childNodes].find(node => node.textContent.trim());
      const superscript = first?.nodeType === Node.ELEMENT_NODE && first.matches('sup')
        && /^\s*[\[(]?\s*\d+\s*[\])]?\s*$/.test(first.textContent)
        ? Number(first.textContent.match(/\d+/)[0]) : 0;
      const localNumber = referenceNumbers[entry.dataset.blockID];
      const number = localNumber || superscript || (match && Number(match[1] || match[2] || match[3]));
      if (localNumber && localNumber !== (superscript || (match && Number(match[1] || match[2] || match[3])))) {
        if (superscript) first.textContent = String(localNumber);
        else if (match && first?.nodeType === Node.TEXT_NODE) {
          first.textContent = first.textContent.replace(/^\s*(?:\[\d+\]|【\d+】|\d+[.)])/, label => label.replace(/\d+/, String(localNumber)));
        }
        else if (!match) {
          const marker = document.createElement('sup');
          marker.textContent = String(localNumber);
          entry.prepend(marker);
        }
      }
      if (number && !references.has(number)) {
        entry.id ||= `litmtrans-reference-${pane}-${number}`;
        references.set(number, entry.id);
      }
      const meta = extractReferenceMetadata(entry.textContent);
      if (meta) {
        entry.id ||= `litmtrans-reference-${pane}-author-${authorSerial++}`;
        for (const name of meta.names) {
          authorNames.add(name);
          setUnique(authorYears, `${name}:${meta.year}`, entry.id);
          if (meta.hasEtAl) setUnique(authorYears, `${name}|etal:${meta.year}`, entry.id);
          else if (meta.coAuthor) setUnique(authorYears, `${name}|co:${meta.coAuthor}:${meta.year}`, entry.id);
          else setUnique(authorYears, `${name}|solo:${meta.year}`, entry.id);
        }
      }
    }
    for (const sup of root.querySelectorAll('sup[data-layout-citation="1"]')) {
      const block = sup.closest('.layout-flow-stream, .layout-block');
      if (!block || block.classList.contains('refs') || sup.closest('.refs, .flow-ref, .type-ref_text, .layout-formula, .katex, .litmtrans-math')) continue;
      if (!(
        block.dataset.styleKind === 'body_text' || block.dataset.abstractBody === '1'
        || block.dataset.bodyStyleInherited === '1' || block.classList.contains('type-body_text')
      )) continue;
      const raw = sup.textContent, fragment = document.createDocumentFragment();
      let cursor = 0;
      for (const token of raw.matchAll(/\d+(?:\s*[-–−—]\s*\d+)?/g)) {
        fragment.appendChild(document.createTextNode(raw.slice(cursor, token.index)));
        const numbers = token[0].split(/[-–−—]/).map(Number), start = numbers[0], end = numbers[1] || start;
        const valid = end >= start && end - start < references.size
          && Array.from({ length: end - start + 1 }, (_, i) => start + i).every(number => references.has(number));
        if (valid) {
          const anchor = document.createElement('a');
          anchor.className = 'litmtrans-link';
          anchor.textContent = token[0];
          anchor.setAttribute('href', `#${references.get(start)}`);
          anchor.dataset.layoutReferenceTarget = references.get(start);
          anchor.dataset.layoutReferenceEnd = String(end);
          fragment.appendChild(anchor);
        } else fragment.appendChild(document.createTextNode(token[0]));
        cursor = token.index + token[0].length;
      }
      fragment.appendChild(document.createTextNode(raw.slice(cursor)));
      sup.replaceChildren(fragment);
    }
    const nodes = collectLayoutTextNodes(
      root,
      'a, code, pre, .layout-formula, .katex, .litmtrans-math, .layout-line-debug-box, .layout-collision-debug-layer'
    );
    for (const node of nodes) {
      const text = node.textContent;
      const pattern = /https?:\/\/[^\s<>"（）【】《》「」『』“”\u3400-\u9fff]+|www\.[^\s<>"（）【】《》「」『』“”\u3400-\u9fff]+|(?:doi:\s*)?\b10\.\d{4,9}\/[^\s<>"（）【】《》「」『』“”\u3400-\u9fff]+|\bPMID\s*:\s*\d{4,10}\b|[\[【]\s*\d+(?:\s*[-–−—~～]\s*\d+)?(?:\s*[,，;；]\s*\d+(?:\s*[-–−—~～]\s*\d+)?)*\s*[\]】]/gi;
      const matches = [...text.matchAll(pattern)];
      if (!matches.length) continue;
      const fragment = document.createDocumentFragment();
      let cursor = 0;
      const appendLink = (label, href, target = '') => {
        const anchor = document.createElement('a');
        anchor.textContent = label;
        anchor.setAttribute('href', href);
        anchor.className = 'litmtrans-link';
        if (target) {
          anchor.dataset.layoutReferenceTarget = target;
          anchor.dataset.layoutReferenceEnd = String(Number(label.split(/[-–−—~～]/).at(-1)));
        }
        fragment.appendChild(anchor);
      };
      for (const match of matches) {
        fragment.appendChild(document.createTextNode(text.slice(cursor, match.index)));
        const raw = match[0];
        if (raw.startsWith('[') || raw.startsWith('【')) {
          const isReference = node.parentElement.closest('.refs, .flow-ref, .type-ref_text');
          if (isReference) fragment.appendChild(document.createTextNode(raw));
          else {
            let position = 0;
            for (const token of raw.matchAll(/\d+(?:\s*[-–−—~～]\s*\d+)?/g)) {
              fragment.appendChild(document.createTextNode(raw.slice(position, token.index)));
              const numbers = token[0].split(/[-–−—~～]/).map(Number), start = numbers[0], end = numbers[1] || start;
              const valid = end >= start && end - start < references.size && Array.from({ length: end - start + 1 }, (_, i) => start + i).every(number => references.has(number));
              if (valid) appendLink(token[0], `#${references.get(start)}`, references.get(start));
              else fragment.appendChild(document.createTextNode(token[0]));
              position = token.index + token[0].length;
            }
            fragment.appendChild(document.createTextNode(raw.slice(position)));
          }
        } else {
          let label = raw.replace(/[.,;:!?，。；：！？]+$/g, '');
          while (/[)\]}]$/.test(label)) {
            const close = label.at(-1), open = { ')': '(', ']': '[', '}': '{' }[close];
            if ([...label].filter(c => c === close).length <= [...label].filter(c => c === open).length) break;
            label = label.slice(0, -1);
          }
          const pmid = label.match(/^PMID\s*:\s*(\d+)$/i);
          const href = pmid ? `https://pubmed.ncbi.nlm.nih.gov/${pmid[1]}/`
            : /^(?:doi:\s*)?10\./i.test(label) ? `https://doi.org/${label.replace(/^doi:\s*/i, '')}`
            : /^www\./i.test(label) ? `https://${label}` : label;
          const incompleteDOI = /^https?:\/\/(?:dx\.)?doi\.org\//i.test(href)
            && !/^https?:\/\/(?:dx\.)?doi\.org\/10\.\d{4,9}\/\S+$/i.test(href);
          if (incompleteDOI) fragment.appendChild(document.createTextNode(label));
          else appendLink(label, href);
          fragment.appendChild(document.createTextNode(raw.slice(label.length)));
        }
        cursor = match.index + raw.length;
      }
      fragment.appendChild(document.createTextNode(text.slice(cursor)));
      node.replaceWith(fragment);
    }
    if (authorNames.size) {
      const names = [...authorNames].sort((a, b) => b.length - a.length).map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
      const nameToken = "[A-ZÀ-ÖØ-Þ][A-Za-zÀ-ÖØ-öø-ÿ'’−-]+";
      const pattern = new RegExp(
        `(?<![A-Za-zÀ-ÖØ-öø-ÿ\\u4e00-\\u9fff])(${names})`
        + `(?:(\\s+et\\s+al\\.?|\\s*等人?)|(?:\\s*,\\s*${nameToken})?\\s*(?:and|&|和|与)\\s+(${nameToken}))?`
        + `\\s*(?:[,，]\\s*|([(（])\\s*|(?=\\s+(?:19|20)\\d{2}))`
        + `((?:19|20)\\d{2}[a-z]?(?:\\s*[,，]\\s*(?:19|20)\\d{2}[a-z]?)*)`
        + `(?=[)）;；,，、。：:！？!?\\s]|$)`,
        'g'
      );
      const resolveAuthorTarget = (author, isEtAl, coAuthor, year) => {
        if (isEtAl) {
          const exact = authorYears.get(`${author}|etal:${year}`);
          if (exact) return exact;
        } else if (coAuthor) {
          const exact = authorYears.get(`${author}|co:${coAuthor}:${year}`);
          if (exact) return exact;
        } else {
          const exact = authorYears.get(`${author}|solo:${year}`);
          if (exact) return exact;
        }
        return authorYears.get(`${author}:${year}`) || '';
      };
      const candidates = collectLayoutTextNodes(
        root,
        'a, code, pre, .refs, .flow-ref, .type-ref_text, .layout-formula, .katex, .litmtrans-math, .layout-line-debug-box, .layout-collision-debug-layer'
      );
      for (const node of candidates) {
        const text = node.textContent, fragment = document.createDocumentFragment();
        let cursor = 0;
        for (const match of text.matchAll(pattern)) {
          const author = match[1], isEtAl = Boolean(match[2]), coAuthor = match[3] || '', openParen = match[4] || '', yearsRaw = match[5];
          const afterIndex = match.index + match[0].length;
          const trailingParen = openParen && /^[)）]/.test(text.slice(afterIndex)) ? text[afterIndex] : '';
          const matchEnd = afterIndex + trailingParen.length;
          const years = [...yearsRaw.matchAll(/(?:19|20)\d{2}[a-z]?/g)];
          if (years.length > 1) {
            if (!years.some(year => resolveAuthorTarget(author, isEtAl, coAuthor, year[0]))) continue;
            fragment.appendChild(document.createTextNode(text.slice(cursor, match.index)));
            let position = 0;
            const offset = match[0].indexOf(yearsRaw);
            for (const year of years) {
              const start = offset + year.index, target = resolveAuthorTarget(author, isEtAl, coAuthor, year[0]);
              fragment.appendChild(document.createTextNode(match[0].slice(position, start)));
              if (target) {
                const anchor = document.createElement('a');
                anchor.className = 'litmtrans-link'; anchor.textContent = year[0];
                anchor.setAttribute('href', `#${target}`); anchor.dataset.layoutReferenceTarget = target;
                fragment.appendChild(anchor);
              } else fragment.appendChild(document.createTextNode(year[0]));
              position = start + year[0].length;
            }
            fragment.appendChild(document.createTextNode(match[0].slice(position) + trailingParen));
            cursor = matchEnd;
            continue;
          }
          const target = resolveAuthorTarget(author, isEtAl, coAuthor, yearsRaw);
          if (!target) continue;
          fragment.appendChild(document.createTextNode(text.slice(cursor, match.index)));
          const anchor = document.createElement('a');
          anchor.className = 'litmtrans-link';
          anchor.textContent = match[0] + trailingParen;
          anchor.setAttribute('href', `#${target}`);
          anchor.dataset.layoutReferenceTarget = target;
          fragment.appendChild(anchor);
          cursor = matchEnd;
        }
        if (cursor) { fragment.appendChild(document.createTextNode(text.slice(cursor))); node.replaceWith(fragment); }
      }
    }
    return { numbers: references, authorYears };
  }

  function parseLayoutRomanNumeral(raw) {
    const unicode = { 'Ⅰ': 1, 'Ⅱ': 2, 'Ⅲ': 3, 'Ⅳ': 4, 'Ⅴ': 5, 'Ⅵ': 6, 'Ⅶ': 7, 'Ⅷ': 8, 'Ⅸ': 9, 'Ⅹ': 10, 'Ⅺ': 11, 'Ⅻ': 12 };
    const text = String(raw || '').trim();
    if (unicode[text]) return unicode[text];
    if (!/^(?:X{1,3}(?:IX|IV|V?I{0,3})|IX|IV|V?I{1,3})$/.test(text)) return 0;
    const values = { I: 1, V: 5, X: 10 };
    let total = 0;
    for (let i = 0; i < text.length; i++) {
      const current = values[text[i]] || 0, next = values[text[i + 1]] || 0;
      total += current < next ? -current : current;
    }
    return total > 0 && total <= 39 ? total : 0;
  }

  function parseLayoutChineseNumeral(raw) {
    const digits = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9 };
    const text = String(raw || '').trim();
    if (!text) return 0;
    if (text === '十') return 10;
    if (digits[text]) return digits[text];
    if (text.length === 2 && text[0] === '十' && digits[text[1]]) return 10 + digits[text[1]];
    if (text.length === 2 && digits[text[0]] && text[1] === '十') return digits[text[0]] * 10;
    if (text.length === 3 && digits[text[0]] && text[1] === '十' && digits[text[2]]) return digits[text[0]] * 10 + digits[text[2]];
    return 0;
  }

  function collectLayoutTextNodes(root, excludedSelector) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) {
      const node = walker.currentNode, parent = node.parentElement;
      if (parent?.closest('.layout-flow-stream, .layout-block, p, li, figcaption, td, th, blockquote')
        && !parent.closest(excludedSelector)) {
        nodes.push(node);
      }
    }
    return nodes;
  }

  function extractReferenceMetadata(rawText) {
    const clean = String(rawText || '').replace(/([A-Za-zÀ-ÖØ-öø-ÿ])\s*[ˇ´¨ˆ]\s*(?=[A-Za-zÀ-ÖØ-öø-ÿ])/g, '$1')
      .replace(/\s+/g, ' ').trim();
    const body = clean.replace(/^\s*(?:\[\d+\]|【\d+】|\d+[.)])\s*/, '').trim();
    if (!body) return null;

    // 剥离 URL/DOI 防止其中的数字被误识别为出版年份。
    const noLinks = body.replace(/(?:https?:\/\/|www\.|(?:doi:\s*)?\b10\.\d{4,9}\/)\S+/gi, ' ');
    let year = '';
    const endYear = noLinks.match(/[,.;(\s]\s*((?:19|20)\d{2}[a-z]?)\s*[.)]?\s*$/);
    if (endYear) {
      year = endYear[1];
    } else {
      const parenYear = noLinks.match(/(?:[(（](?:[^()（）]{0,60}[,，]\s*)?)((?:19|20)\d{2}[a-z]?)\s*[)）]/);
      if (parenYear) {
        year = parenYear[1];
      } else {
        const candidates = [...noLinks.matchAll(/(?:^|[,.;\s])((?:19|20)\d{2}[a-z]?)(?=[.,;\s]|$)/g)].filter(match => {
          const idx = match.index + match[0].length - match[1].length;
          const prev = idx > 0 ? noLinks[idx - 1] : '';
          const after = noLinks.slice(idx + match[1].length);
          return !/[-–—/:]/.test(prev) && !/^\s*[-–—]\s*\d/.test(after);
        });
        if (candidates.length) year = candidates[0][1];
      }
    }
    if (!year) return null;

    const cnMatch = body.match(/^\s*([\u4e00-\u9fff]{2,4})(?:\s*[,，、.．(（]|\s+等)/);
    if (cnMatch) {
      return { names: [cnMatch[1]], year, coAuthor: '', hasEtAl: /\s*等/.test(body.slice(0, 30)) };
    }

    let cut = body.length;
    const yearBoundary = body.search(/[,.;\s]*[(（]\s*(?:19|20)\d{2}[a-z]?\s*[)）]|,\s*(?:19|20)\d{2}[a-z]?\b/);
    if (yearBoundary > 0) cut = Math.min(cut, yearBoundary);
    const etAlBoundary = body.search(/\bet\s+al\.?/i);
    const hasEtAlFlag = etAlBoundary > 0 && etAlBoundary < 240;
    if (hasEtAlFlag) cut = Math.min(cut, etAlBoundary + 6);

    for (let i = 1; i < Math.min(cut, 260); i++) {
      if (body[i] !== '.') continue;
      const before = body.slice(Math.max(0, i - 6), i);
      if (/(?:^|[\s.,-])(?:[A-Z]|St|Jr|Sr|Dr|al)$/i.test(before)) continue;
      if (i + 1 >= body.length || /[\s´ˇ¨ˆ˜]/.test(body[i + 1])) {
        cut = Math.min(cut, i);
        break;
      }
    }
    const authorSeg = body.slice(0, cut).trim().replace(/[.,;:\s´ˇ¨ˆ˜]+$/, '');
    if (!authorSeg) return null;

    const particles = /^(?:de|del|della|der|den|van|von|ben|al|el|la|le|du|da|di|dos|das|st\.?)$/i;
    const surnameWord = "[A-ZÀ-ÖØ-Þ][A-Za-zÀ-ÖØ-öø-ÿ'’−-]+";
    const extractLastSurname = chunk => {
      const words = chunk.replace(/\b(?:Jr|Sr|II|III|IV)\.?$/i, '').trim().split(/\s+/).filter(Boolean);
      if (!words.length) return [];
      const last = words[words.length - 1].replace(/^[,;.(]+|[,;.)´ˇ¨ˆ˜]+$/g, '');
      if (!/^[A-ZÀ-ÖØ-Þ]/.test(last) || /^[A-Z]\.?$/.test(last)) return [];
      const out = [last];
      if (words.length >= 2) {
        const prev = words[words.length - 2].replace(/[.,;]+$/g, '');
        if (particles.test(prev)) out.unshift(`${prev} ${last}`);
        if (words.length >= 3 && particles.test(words[words.length - 3]) && particles.test(prev)) {
          out.unshift(`${words[words.length - 3]} ${prev} ${last}`);
        }
      }
      return out;
    };

    let surnames = [];
    let secondSurname = '';
    let authorCount = 1;
    const commaInitialStyle = new RegExp(`^(${surnameWord}(?:\\s+${surnameWord})?),\\s*(?:[A-Z](?:\\.|\\b)|[A-Z]\\.[A-Z]\\.)`).test(authorSeg)
      || /;/.test(authorSeg);

    if (commaInitialStyle) {
      const segments = authorSeg.includes(';')
        ? authorSeg.split(/\s*;\s*/)
        : authorSeg.split(/,\s*(?:and\s+|&\s*)?(?=[A-ZÀ-ÖØ-Þ][A-Za-zÀ-ÖØ-öø-ÿ'’−-]+(?:\s+[A-Za-zÀ-ÖØ-öø-ÿ'’−-]+)?,\s*[A-Z])|\s+(?:and|&)\s+/i);
      const validSegments = segments.filter(segment => segment && !/^et\s+al/i.test(segment.trim()));
      authorCount = validSegments.length;
      const first = validSegments[0]?.split(',')[0]?.trim() || '';
      if (first) {
        surnames = [first];
        const parts = first.split(/\s+/);
        if (parts.length > 1) surnames.push(parts[parts.length - 1]);
      }
      if (authorCount === 2 && validSegments[1]) {
        secondSurname = validSegments[1].split(',')[0].trim().split(/\s+/).pop() || '';
      }
    } else {
      const cleanList = authorSeg.replace(/,?\s*\bet\s+al\.?$/i, '').trim();
      const segments = cleanList.split(/\s*,\s*(?:and\s+|&\s*)?|\s+(?:and|&)\s+/i).map(segment => segment.trim()).filter(Boolean);
      authorCount = segments.length;
      if (segments[0]) surnames = extractLastSurname(segments[0]);
      if (authorCount === 2 && segments[1]) {
        const secondary = extractLastSurname(segments[1]);
        secondSurname = secondary[0] || '';
      }
    }

    surnames = [...new Set(surnames.filter(name => name.length >= 2))];
    if (!surnames.length) return null;
    return { names: surnames, year, coAuthor: secondSurname, hasEtAl: hasEtAlFlag || authorCount >= 3 };
  }

  function linkifyLayoutFigures(root, pane) {
    const targets = new Map();
    const romanAliasKeys = new Map();
    const captionVerbAfter = /^(?:shows?|compares?|illustrates?|presents?|depicts?|summarizes?|lists?|gives?|indicates?|demonstrates?|reveals?|plots?|displays?|contains?|provides?|reports?|describes?|is|are|was|were|has|have|can|will|显示|表明|说明|展示|给出|列出|对比|比较|描述|总结|反映|揭示|包含|是|为)\b/i;
    const captionHeadPattern = /^(?:(?:fig(?:ure)?s?[.,]?|tables?[.,]?)(?![a-z])|[图表])\s*(?:([1-9]\d*(?:[.\-]\d+)*)(?!\d|[.\-]\d)|((?:X{1,3}(?:IX|IV|V?I{0,3})|IX|IV|V?I{1,3}|[Ⅰ-Ⅻ]))(?![A-Za-z\d])|([一二三四五六七八九十]{1,3})(?=[\s.:：、\-—，。,.;；)）\]】中内里的和与及所]|$))/i;
    const bodyPattern = /(?:\b(?:fig(?:ure)?s?\.?|tables?)(?![a-z])|[图表])\s*(?:([1-9]\d*(?:[.\-]\d+)*)(?!\d|[.\-]\d)|((?:X{1,3}(?:IX|IV|V?I{0,3})|IX|IV|V?I{1,3}|[Ⅰ-Ⅻ]))(?![A-Za-z\d])|([一二三四五六七八九十]{1,3})(?=[\s，。,.;；:：)）\]】中内里的和与及所]|$))/gi;
    const parseCaptionTarget = (text, strictFormat) => {
      const clean = String(text || '').replace(/\s+/g, ' ').trim();
      const match = captionHeadPattern.exec(clean);
      if (!match) return null;
      if (match[2] && !/^[Ⅰ-Ⅻ]$/.test(match[2]) && match[2] !== match[2].toUpperCase()) return null;
      const rest = clean.slice(match[0].length);
      const hasPunct = /^\s*[.:：、\-—]/.test(rest);
      const restAfterSpace = rest.replace(/^\s+/, '');
      if (!hasPunct && captionVerbAfter.test(restAfterSpace)) return null;
      if (hasPunct && /^\s*\.\s*(?:shows?|compares?|illustrates?|is|are|显示|表明)/i.test(rest)) return null;
      if (strictFormat && ((!hasPunct && restAfterSpace.length > 0) || clean.length > 350)) return null;
      const kind = /^(?:表|table)/i.test(match[0]) ? 'table' : 'figure';
      if (match[1]) return { key: `${kind}-${match[1]}`, aliasKey: '' };
      if (match[3]) {
        const cnValue = parseLayoutChineseNumeral(match[3]);
        return cnValue ? { key: `${kind}-${cnValue}`, aliasKey: '' } : null;
      }
      const romanValue = parseLayoutRomanNumeral(match[2]);
      if (!romanValue) return null;
      return { key: `${kind}-roman-${romanValue}`, aliasKey: `${kind}-${romanValue}` };
    };
    const keyOfBodyMatch = match => {
      const kind = /^(?:表|table)/i.test(match[0]) ? 'table' : 'figure';
      if (match[1]) return `${kind}-${match[1]}`;
      if (match[3]) {
        const cnValue = parseLayoutChineseNumeral(match[3]);
        return cnValue ? `${kind}-${cnValue}` : '';
      }
      if (!match[2]) return '';
      if (!/^[Ⅰ-Ⅻ]$/.test(match[2]) && match[2] !== match[2].toUpperCase()) return '';
      const romanValue = parseLayoutRomanNumeral(match[2]);
      return romanValue ? `${kind}-roman-${romanValue}` : '';
    };
    let serial = 0;
    const registerCaption = (element, strictFormat) => {
      const parsed = parseCaptionTarget(element.textContent, strictFormat);
      if (!parsed) return;
      element.id ||= `litmtrans-figure-${pane}-${serial++}`;
      targets.set(parsed.key, targets.has(parsed.key) ? null : element.id);
      if (parsed.aliasKey) romanAliasKeys.set(parsed.aliasKey, romanAliasKeys.has(parsed.aliasKey) ? null : element.id);
    };
    for (const caption of root.querySelectorAll('.type-image_caption, .type-chart_caption, .type-table_caption, figcaption, p.caption-like')) {
      registerCaption(caption, false);
    }
    // 兜底识别被解析器误归类为普通正文或附注的独立图/表题注。
    for (const block of root.querySelectorAll('.layout-block.type-text, .layout-block.type-image_footnote, .layout-block.type-table_footnote, .flow-para, p')) {
      if (block.matches('.layout-caption, .caption-like') || block.closest('.layout-caption, figcaption, .refs, .flow-ref, .type-ref_text')) continue;
      registerCaption(block, true);
    }
    for (const [aliasKey, id] of romanAliasKeys.entries()) {
      if (id && !targets.has(aliasKey)) targets.set(aliasKey, id);
    }
    if (!targets.size) return;
    const nodes = collectLayoutTextNodes(
      root,
      'a, sup, code, pre, .layout-caption, figcaption, .caption-like, .type-title, h1, h2, h3, h4, h5, h6, .refs, .flow-ref, .type-ref_text, .layout-formula, .katex, .litmtrans-math, .layout-line-debug-box, .layout-collision-debug-layer'
    );
    for (const node of nodes) {
      const text = node.textContent, fragment = document.createDocumentFragment();
      let cursor = 0;
      bodyPattern.lastIndex = 0;
      for (const match of text.matchAll(bodyPattern)) {
        const key = keyOfBodyMatch(match);
        const target = key ? targets.get(key) : null;
        if (!target) continue;
        // 范围和子图编号暂不推断，避免把不完整的编号链接到整图。
        if (/^[a-z\d]|^\s*[-–−(（]/i.test(text.slice(match.index + match[0].length))) continue;
        fragment.appendChild(document.createTextNode(text.slice(cursor, match.index)));
        const anchor = document.createElement('a');
        anchor.className = 'litmtrans-link';
        anchor.textContent = match[0];
        anchor.setAttribute('href', `#${target}`);
        anchor.dataset.layoutReferenceTarget = target;
        anchor.dataset.layoutReferenceKind = key.startsWith('table-') ? 'table' : 'figure';
        fragment.appendChild(anchor);
        cursor = match.index + match[0].length;
      }
      if (cursor) {
        fragment.appendChild(document.createTextNode(text.slice(cursor)));
        node.replaceWith(fragment);
      }
    }
  }

  function linkifyLayoutSections(root, pane) {
    const sections = new Map();
    const romanAliases = new Map();
    let serial = 0;
    const setUnique = (map, key, element) => {
      element.id ||= `litmtrans-section-${pane}-${serial++}`;
      map.set(key, map.has(key) ? null : element.id);
    };
    for (const title of root.querySelectorAll('.layout-block.type-title, h1, h2, h3, h4, h5, h6')) {
      const text = title.textContent.replace(/\s+/g, ' ').trim();
      const numMatch = text.match(/^([1-9]\d?(?:\.\d+)*)\s*[.)．、:：\s]\s*\S/);
      if (numMatch) {
        setUnique(sections, `sec-${numMatch[1]}`, title);
        continue;
      }
      const romanMatch = text.match(/^([IVX]{1,5})\s*[.)．、]\s*\S/);
      if (romanMatch) {
        const romanValue = parseLayoutRomanNumeral(romanMatch[1]);
        if (romanValue) {
          setUnique(sections, `sec-${romanMatch[1]}`, title);
          setUnique(romanAliases, `sec-${romanValue}`, title);
          continue;
        }
      }
      const cnMatch = text.match(/^第\s*([一二三四五六七八九十]{1,3})\s*[章节](?:\s|[.:：、]|\S)/);
      if (cnMatch) {
        const cnValue = parseLayoutChineseNumeral(cnMatch[1]);
        if (cnValue) {
          setUnique(sections, `sec-${cnValue}`, title);
          continue;
        }
      }
      const appendixMatch = text.match(/^(?:Appendix|附录)\s*([A-Z](?:\.\d+)?)\s*[.)．、:：\s]\s*\S/i);
      if (appendixMatch) setUnique(sections, `app-${appendixMatch[1].toUpperCase()}`, title);
    }
    for (const [aliasKey, id] of romanAliases.entries()) {
      if (id && !sections.has(aliasKey)) sections.set(aliasKey, id);
    }
    if (!sections.size) return;
    const sectionKey = token => {
      const cn = parseLayoutChineseNumeral(token);
      return `sec-${cn || token}`;
    };
    const nodes = collectLayoutTextNodes(
      root,
      'a, sup, code, pre, .type-title, h1, h2, h3, h4, h5, h6, .toc-stream, .refs, .flow-ref, .type-ref_text, .layout-formula, .katex, .litmtrans-math, .layout-line-debug-box, .layout-collision-debug-layer'
    );
    const pattern = /\b(Sections?|Secs?\.?)\s+((?:[1-9]\d?(?:\.\d+)*|[IVX]{1,5})(?:\s*(?:,\s*(?:and|&)?|and|&)\s*(?:[1-9]\d?(?:\.\d+)*|[IVX]{1,5}))*)\b|\bAppendix\s+([A-Z](?:\.\d+)?)\b|第\s*((?:[1-9]\d?(?:\.\d+)*|[IVX]{1,5}|[一二三四五六七八九十]{1,3})(?:\s*[、,，和与]\s*(?:[1-9]\d?(?:\.\d+)*|[IVX]{1,5}|[一二三四五六七八九十]{1,3}))*)\s*[章节]|([1-9]\d?(?:\.\d+)+)\s*节|附录\s*([A-Z](?:\.\d+)?)/g;
    for (const node of nodes) {
      const text = node.textContent, fragment = document.createDocumentFragment();
      let cursor = 0;
      for (const match of text.matchAll(pattern)) {
        const prefix = match[1] || '';
        const listRaw = match[2] || match[4] || '';
        const singleSection = match[5] || '';
        const appendixCode = match[3] || match[6] || '';
        if (appendixCode) {
          const target = sections.get(`app-${appendixCode.toUpperCase()}`);
          if (!target) continue;
          fragment.appendChild(document.createTextNode(text.slice(cursor, match.index)));
          const anchor = document.createElement('a');
          anchor.className = 'litmtrans-link';
          anchor.textContent = match[0];
          anchor.setAttribute('href', `#${target}`);
          anchor.dataset.layoutReferenceTarget = target;
          fragment.appendChild(anchor);
          cursor = match.index + match[0].length;
          continue;
        }
        if (singleSection) {
          const target = sections.get(sectionKey(singleSection));
          if (!target) continue;
          fragment.appendChild(document.createTextNode(text.slice(cursor, match.index)));
          const anchor = document.createElement('a');
          anchor.className = 'litmtrans-link';
          anchor.textContent = match[0];
          anchor.setAttribute('href', `#${target}`);
          anchor.dataset.layoutReferenceTarget = target;
          fragment.appendChild(anchor);
          cursor = match.index + match[0].length;
          continue;
        }
        if (!listRaw) continue;
        const numbers = [...listRaw.matchAll(/[1-9]\d?(?:\.\d+)*|[IVX]{1,5}|[一二三四五六七八九十]{1,3}/g)];
        if (!numbers.some(item => sections.get(sectionKey(item[0])))) continue;
        fragment.appendChild(document.createTextNode(text.slice(cursor, match.index)));
        if (numbers.length === 1) {
          const target = sections.get(sectionKey(numbers[0][0]));
          const anchor = document.createElement('a');
          anchor.className = 'litmtrans-link';
          anchor.textContent = match[0];
          anchor.setAttribute('href', `#${target}`);
          anchor.dataset.layoutReferenceTarget = target;
          fragment.appendChild(anchor);
        } else {
          const listOffset = match[0].indexOf(listRaw);
          let pos = 0;
          const leadText = match[0].slice(0, listOffset);
          const firstTarget = sections.get(sectionKey(numbers[0][0]));
          const includePrefixInFirst = Boolean(prefix && firstTarget);
          if (!includePrefixInFirst && leadText) fragment.appendChild(document.createTextNode(leadText));
          for (const item of numbers) {
            const gap = listRaw.slice(pos, item.index);
            if (gap) fragment.appendChild(document.createTextNode(gap));
            const target = sections.get(sectionKey(item[0]));
            if (target) {
              const anchor = document.createElement('a');
              anchor.className = 'litmtrans-link';
              anchor.textContent = (pos === 0 && includePrefixInFirst) ? leadText + item[0] : item[0];
              anchor.setAttribute('href', `#${target}`);
              anchor.dataset.layoutReferenceTarget = target;
              fragment.appendChild(anchor);
            } else {
              fragment.appendChild(document.createTextNode(item[0]));
            }
            pos = item.index + item[0].length;
          }
          fragment.appendChild(document.createTextNode(listRaw.slice(pos) + match[0].slice(listOffset + listRaw.length)));
        }
        cursor = match.index + match[0].length;
      }
      if (cursor) {
        fragment.appendChild(document.createTextNode(text.slice(cursor)));
        node.replaceWith(fragment);
      }
    }
  }

  function linkifyLayoutEquations(root, pane) {
    const equations = new Map();
    let serial = 0;
    const register = (number, element) => {
      const key = String(number || '').replace(/\s+/g, '').replace(/^[(\[（]+|[)\]）]+$/g, '');
      if (!/^[A-Za-z]?\d+(?:[.\-]\d+)*[a-z]?$/.test(key)) return;
      element.id ||= `litmtrans-equation-${pane}-${serial++}`;
      equations.set(key, equations.has(key) ? null : element.id);
    };
    for (const block of root.querySelectorAll('.layout-block.layout-formula, .layout-block.type-formula_number, .litmtrans-math-display, .litmtrans-display-formula, .katex-display')) {
      if (block.matches('.katex-display') && block.closest('.layout-formula')) continue;
      const numberNode = block.querySelector?.('.layout-equation-number');
      if (numberNode) {
        register(numberNode.textContent, block);
        continue;
      }
      if (block.classList?.contains('type-formula_number')) {
        register(block.textContent, block);
        continue;
      }
      const tex = block.dataset?.formulaTex
        || block.querySelector?.('[data-formula-tex]')?.dataset?.formulaTex
        || block.getAttribute?.('title')
        || block.querySelector?.('annotation[encoding="application/x-tex"]')?.textContent
        || '';
      const tagMatches = [...tex.matchAll(/\\tag\s*\{\s*([^{}]+?)\s*\}/g)];
      for (const tagMatch of tagMatches) register(tagMatch[1], block);
    }
    if (!equations.size) return;
    const expandRange = (startKey, endKey) => {
      if (!startKey || !endKey || startKey === endKey) return null;
      if (/^\d+$/.test(startKey) && /^\d+$/.test(endKey)) {
        const start = Number(startKey), end = Number(endKey);
        if (end <= start || end - start > 12 || !equations.get(startKey) || !equations.get(endKey)) return null;
        const ids = [];
        for (let n = start; n <= end; n++) {
          const target = equations.get(String(n));
          if (target) ids.push(target);
        }
        return ids.length >= 2 ? ids : null;
      }
      const startAlpha = startKey.match(/^(.+?)([a-z])$/), endAlpha = endKey.match(/^(.+?)([a-z])$/);
      if (startAlpha && endAlpha && startAlpha[1] === endAlpha[1]) {
        const startCode = startAlpha[2].charCodeAt(0), endCode = endAlpha[2].charCodeAt(0);
        if (endCode <= startCode || endCode - startCode > 8 || !equations.get(startKey) || !equations.get(endKey)) return null;
        const ids = [];
        for (let code = startCode; code <= endCode; code++) {
          const target = equations.get(`${startAlpha[1]}${String.fromCharCode(code)}`);
          if (target) ids.push(target);
        }
        return ids.length >= 2 ? ids : null;
      }
      return null;
    };
    const makeAnchor = (label, targets) => {
      const anchor = document.createElement('a');
      anchor.className = 'litmtrans-link';
      anchor.textContent = label;
      anchor.setAttribute('href', `#${targets[0]}`);
      anchor.dataset.layoutReferenceTarget = targets[0];
      anchor.dataset.layoutReferenceKind = 'equation';
      if (targets.length > 1) anchor.dataset.layoutReferenceTargets = targets.join(',');
      return anchor;
    };
    const keyToken = '[A-Za-z]?\\d+(?:[.\\-]\\d+)*[a-z]?';
    const parenItem = `[(（]\\s*${keyToken}\\s*[)）]`;
    const rangeJoin = '\\s*(?:[-–−—~～]|至|到)\\s*';
    const listSep = '\\s*(?:[,，、;；]\\s*(?:and|&|和|与)?\\s*|\\s+(?:and|&)\\s+|\\s*[和与]\\s*)';
    const enItem = `(?:${parenItem}|${keyToken}(?![.\\d]))`;
    const cnPattern = `(?:公式|方程|等式|式)\\s*(${parenItem}(?:${rangeJoin}${parenItem})?(?:${listSep}${parenItem}(?:${rangeJoin}${parenItem})?)*)`;
    const enPattern = `\\b(?:Equations?|Eqs?\\.?)\\s+(${enItem}(?:${rangeJoin}${enItem})?(?:${listSep}${enItem}(?:${rangeJoin}${enItem})?)*)`;
    const pattern = new RegExp(`${enPattern}|${cnPattern}`, 'gi');
    const itemPattern = new RegExp(
      `([(（]\\s*(${keyToken})\\s*[)）])(?:${rangeJoin}([(（]\\s*(${keyToken})\\s*[)）]))?|(${keyToken})(?:${rangeJoin}(${keyToken}))?`,
      'g'
    );
    const resolveSegment = segment => {
      itemPattern.lastIndex = 0;
      const parts = itemPattern.exec(segment);
      if (!parts) return null;
      const firstKey = parts[2] || parts[5] || '';
      const secondKey = parts[4] || parts[6] || '';
      if (secondKey) {
        if (!parts[1] && equations.get(`${firstKey}-${secondKey}`)) {
          const single = equations.get(`${firstKey}-${secondKey}`);
          return single ? [single] : null;
        }
        return expandRange(firstKey, secondKey);
      }
      const single = firstKey ? equations.get(firstKey) : null;
      return single ? [single] : null;
    };
    const nodes = collectLayoutTextNodes(
      root,
      'a, sup, code, pre, .layout-formula, .type-formula_number, .katex, .litmtrans-math, .refs, .flow-ref, .type-ref_text, .layout-line-debug-box, .layout-collision-debug-layer'
    );
    for (const node of nodes) {
      const text = node.textContent, fragment = document.createDocumentFragment();
      let cursor = 0;
      for (const match of text.matchAll(pattern)) {
        const listRaw = match[1] || match[2] || '';
        const segPattern = new RegExp(
          `${parenItem}(?:${rangeJoin}${parenItem})?|${keyToken}(?:${rangeJoin}${keyToken})?`,
          'g'
        );
        const segments = [...listRaw.matchAll(segPattern)];
        const resolved = segments.map(segment => resolveSegment(segment[0]));
        if (!resolved.some(Boolean)) continue;
        fragment.appendChild(document.createTextNode(text.slice(cursor, match.index)));
        if (segments.length === 1) {
          fragment.appendChild(makeAnchor(match[0], resolved[0]));
        } else {
          const listOffset = match[0].indexOf(listRaw);
          const leadText = match[0].slice(0, listOffset);
          const includePrefixInFirst = Boolean(leadText && resolved[0]);
          if (!includePrefixInFirst && leadText) fragment.appendChild(document.createTextNode(leadText));
          let pos = 0;
          segments.forEach((segment, index) => {
            const gap = listRaw.slice(pos, segment.index);
            if (gap) fragment.appendChild(document.createTextNode(gap));
            const targets = resolved[index];
            if (targets) {
              const label = index === 0 && includePrefixInFirst ? leadText + segment[0] : segment[0];
              fragment.appendChild(makeAnchor(label, targets));
            } else {
              fragment.appendChild(document.createTextNode(segment[0]));
            }
            pos = segment.index + segment[0].length;
          });
          fragment.appendChild(document.createTextNode(listRaw.slice(pos) + match[0].slice(listOffset + listRaw.length)));
        }
        cursor = match.index + match[0].length;
      }
      if (cursor) {
        fragment.appendChild(document.createTextNode(text.slice(cursor)));
        node.replaceWith(fragment);
      }
    }
  }

  function linkifyStreamDocument(root, pane) {
    if (!root) return;
    let inReferences = false;
    for (const child of [...root.children]) {
      if (/^H[1-6]$/.test(child.tagName)) {
        const headingText = child.textContent.replace(/\s+/g, ' ').trim();
        if (/^(?:(?:\d+|[IVX]+)[.)．、]?\s*)?(?:references|bibliography|参考文献)\s*[:：]?$/i.test(headingText)) {
          inReferences = true;
        } else if (inReferences && /^(?:(?:\d+|[IVX]+|[A-Z])[.)．、]?\s*)?(?:appendix|acknowledg|致谢|附录|附注)/i.test(headingText)) {
          inReferences = false;
        }
        continue;
      }
      if (!inReferences) continue;
      if (child.tagName === 'P') {
        child.classList.add('flow-ref');
      } else if (child.tagName === 'OL' || child.tagName === 'UL') {
        const ordered = child.tagName === 'OL';
        const items = [...child.querySelectorAll(':scope > li')];
        items.forEach((item, index) => {
          item.classList.add('flow-ref');
          if (ordered && !/^\s*(?:\[\d+\]|\d+[.)])/.test(item.textContent) && !item.querySelector(':scope > sup')) {
            const marker = document.createElement('span');
            marker.className = 'stream-ref-order-marker';
            marker.hidden = true;
            marker.textContent = `[${index + 1}] `;
            item.prepend(marker);
          }
        });
      }
    }
    linkifyLayoutDocument(root, pane);
    linkifyLayoutFigures(root, pane);
    linkifyLayoutSections(root, pane);
    linkifyLayoutEquations(root, pane);
    setLayoutReferencePreviews(root);
  }

  function setLayoutReferencePreviews(root) {
    const entries = new Map([...root.querySelectorAll('[id]')].map(entry => [entry.id, entry]));
    const readPreview = entry => {
      if (!entry) return '';
      const tex = entry.dataset?.formulaTex
        || entry.querySelector?.('[data-formula-tex]')?.dataset?.formulaTex
        || entry.getAttribute?.('title')
        || entry.querySelector?.('annotation[encoding="application/x-tex"]')?.textContent;
      if (tex) return tex.replace(/\s+/g, ' ').trim();
      return entry.textContent.trim();
    };
    for (const anchor of root.querySelectorAll('a[data-layout-reference-target]')) {
      const target = anchor.dataset.layoutReferenceTarget;
      const ids = anchor.dataset.layoutReferenceTargets
        ? anchor.dataset.layoutReferenceTargets.split(',').filter(Boolean)
        : [target];
      const match = target.match(/^(litmtrans-reference-.+-)(\d+)$/);
      const end = Number(anchor.dataset.layoutReferenceEnd);
      if (match && end > Number(match[2])) {
        for (let number = Number(match[2]) + 1; number <= end; number++) ids.push(`${match[1]}${number}`);
      }
      anchor.title = ids.map(id => readPreview(entries.get(id))).filter(Boolean).join('\n\n');
    }
  }

  function buildLayoutDocument(model, useTranslation) {
    const root = document.createDocumentFragment();
    const observers = [];
    const firstWidth = Number(model?.pages?.[0]?.width);
    const mixedWidth = useTranslation && firstWidth > 0 && model.pages.some(page => Math.abs(page.width - firstWidth) > 1);
    const abstractIDs = abstractBlockIDs(model);
    const bodyFontCandidates = dualColumnBodyFontCandidates(model);
    const offsetBodyProfile = useTranslation ? offsetSingleColumnBodyProfile(model, abstractIDs) : null;
    const centeredBodyProfile = useTranslation && !offsetBodyProfile ? centeredSingleColumnBodyProfile(model, abstractIDs) : null;
    const singleColumnFontCandidates = useTranslation ? singleColumnBodyFontCandidates(model, abstractIDs, centeredBodyProfile) : new Set();
    for (const page of model?.pages || []) {

      // scales the completed page for the reader viewport.  Keeping 920px as
      // a composition width changed glyph hinting, line breaks and every
      // fixed collision tolerance.  The wrapper may still display at up to
      // 920px, but the layout page itself remains in source coordinates.
      const canonicalWidth = Math.max(1, Number(page.width) || 1);
      const wrap = document.createElement("section");
      wrap.className = "layout-page-wrap";
      if (mixedWidth) wrap.dataset.mixedWidth = "1";
      wrap.dataset.page = String(page.index);
      wrap.dataset.canonicalWidth = String(canonicalWidth);
      wrap.dataset.sourceWidth = String(page.width);
      wrap.dataset.sourceHeight = String(page.height);
      wrap.style.setProperty("--layout-canonical-width", `${canonicalWidth}px`);
      const pageNode = document.createElement("div");
      pageNode.className = "layout-page";
      pageNode.style.width = `${canonicalWidth}px`;
      pageNode.style.aspectRatio = `${page.width} / ${page.height}`;
      pageNode.style.setProperty("--layout-scale", "1");
      pageNode.dataset.sourceWidth = String(page.width);
      pageNode.dataset.sourceHeight = String(page.height);
      const { showAwaitingOverlay } = layoutTranslationPageState(page, useTranslation);
      const restoration = page.restoration;
      const erasureItems = [];
      if (useTranslation && !showAwaitingOverlay) {
        const bgCanvas = document.createElement("canvas");
        bgCanvas.className = "layout-page-bg";
        bgCanvas.setAttribute("aria-hidden", "true");
        pageNode.appendChild(bgCanvas);
      }
      // An untranslated page must remain a clean placeholder. Rendering the
      // source blocks with translation coordinates produces an unreadable
      // pile-up while a layout job has not started yet. Once a page has at
      // least one translated block, the normal source fallback behavior is
      // retained for individual blocks that still need retry/fallback.
      if (!showAwaitingOverlay) {
        if (restoration?.streams?.length || restoration?.absoluteBlocks?.length) {
          const streams = useTranslation
            ? mergeOffsetBodyStreams(mergeSidebarInfoStreams(groupedAuxiliaryTextStreams(page), page, offsetBodyProfile), page, offsetBodyProfile)
            : restoration.streams || [];
          for (const stream of streams) {
            const node = buildFlowStreamNode(stream, page, useTranslation);
            if (stream.textRegion) node.dataset.textRegion = stream.textRegion;
            if (stream.sidebarInfo) node.dataset.sidebarInfo = '1';
            if (bodyFontCandidates.has(stream)) node.dataset.bodyFontCandidate = '1';
            if (singleColumnFontCandidates.has(stream)) node.dataset.singleColumnBodyCandidate = '1';
            if (offsetBodyProfile?.roles.has(stream)) {
              promoteOffsetBodyNode(node, offsetBodyProfile.roles.get(stream), offsetBodyProfile.sourceFont);
            }
            if (centeredBodyProfile?.promote.has(stream)) {
              promoteCenteredBodyNode(node, centeredBodyProfile.sourceFont);
            }
            const parts = (stream.items || []).flatMap(item => item.parts || [item]);
            if (stream.styleKind !== 'body_text' && parts.length && parts.every(part => abstractIDs.has(part.id))) node.dataset.abstractBody = '1';
            if (useTranslation) registerStreamErasureItem(erasureItems, stream, node, page);
            pageNode.appendChild(node);
          }
          for (const block of restoration.absoluteBlocks || []) {
            const node = buildAbsoluteLayoutNode(block, page, useTranslation);
            if (abstractIDs.has(block.id)) node.dataset.abstractBody = '1';
            if (useTranslation) registerBlockErasureItem(erasureItems, block, node, page);
            pageNode.appendChild(node);
          }
        }
        else {
          for (const block of page.blocks || []) {
            const node = buildAbsoluteLayoutNode(block, page, useTranslation);
            if (abstractIDs.has(block.id)) node.dataset.abstractBody = '1';
            if (useTranslation) registerBlockErasureItem(erasureItems, block, node, page);
            pageNode.appendChild(node);
          }
        }
      }
      if (useTranslation && !showAwaitingOverlay) {
        pageNode._litmtransPageModel = page;
        pageNode._litmtransErasureItems = erasureItems;
      }
      if (showAwaitingOverlay) {
        const overlay = document.createElement("div");
        overlay.className = "layout-awaiting-overlay";
        overlay.innerHTML = "<strong>尚无排版译文</strong><span>切换到排版阅读后点击“翻译”，即可生成与原页布局对应的译文。</span>";
        pageNode.appendChild(overlay);
      }
      wrap.append(pageNode);
      root.appendChild(wrap);
      observers.push(pageNode);
    }
    const pane = useTranslation ? 'translation' : 'source';
    const references = linkifyLayoutDocument(root, pane, model.referenceNumbers);
    if (useTranslation) for (const page of observers) page.litmtransSentenceReferences = references;
    linkifyLayoutFigures(root, pane);
    linkifyLayoutSections(root, pane);
    linkifyLayoutEquations(root, pane);
    setLayoutReferencePreviews(root);
    requestAnimationFrame(() => {
      let fitQueued = false;
      let fitInProgress = false;
      const scheduleFit = () => {
        if (fitQueued || fitInProgress) {
          if (fitInProgress) fitQueued = true;
          return;
        }
        fitQueued = true;
        requestAnimationFrame(async () => {
          fitQueued = false;
          fitInProgress = true;
          await ensureLayoutFit(observers);
          fitInProgress = false;
          for (const wrap of observers.map(node => node.closest(".layout-page-wrap"))) {
            if (wrap) wrap._litmtransInitialFitComplete = true;
          }
          if (fitQueued) scheduleFit();
        });
      };
      for (const pageNode of observers) {
        const wrap = pageNode.closest(".layout-page-wrap");
        const documentRoot = wrap?.closest(".layout-document");
        // Observe reader width, not wrapper styles written by update(), to
        // avoid a ResizeObserver feedback loop.
        const observerTarget = documentRoot || wrap;
        let observedWidth = Number(observerTarget?.clientWidth || 0);
        const update = () => {
          const canonical = Number(wrap?.dataset.canonicalWidth || pageNode.clientWidth || 1);
          const sourceWidth = Number(wrap?.dataset.sourceWidth || pageNode.dataset.sourceWidth || 1);
          const sourceHeight = Number(wrap?.dataset.sourceHeight || pageNode.dataset.sourceHeight || 1);
          // The wrapper's physical footprint must grow with a display-only
          // zoom. Otherwise the zoomed page paints beyond its old single-pane
          // box and gets clipped before the scroll container can expose it.
          // Measure the unzoomed reader width from the document root, rather
          // than the wrapper itself, so repeated ResizeObserver passes never
          // compound the selected zoom level.
          const dualPane = state.readerView === "both" && documentRoot?.id === "translation-layout";
          const availableWidth = Math.max(0, Number(documentRoot?.clientWidth || wrap?.clientWidth || 0) - (dualPane ? 12 : 24));
          // 混合纸张沿用原文首页的显示倍率，窄页不再单独放大。
          const matchPDF = mixedWidth && state.readerView === "both";
          const renderedWidth = matchPDF
            ? Math.min(availableWidth, (sourcePDFFirstPageWidth || availableWidth) * sourceWidth / firstWidth)
            : dualPane ? availableWidth : Math.min(920, availableWidth);
          // `display: none` is used for the inactive pane.  Its ResizeObserver
          // callback is expected, but it is not a valid layout measurement.
          // Do not write a fallback scale or cache a fit while that happens.
          if (renderedWidth <= 0) return;
          const viewZoom = pageNode.closest("#translation-layout") && state.readerView === "translation"
            ? state.layoutPageZoom
            : 1;
          const pageScale = renderedWidth / Math.max(1, canonical) * viewZoom;
          // Set an explicit visual footprint for both the layout-level zoom
          // path and the transform fallback, so page scrolling stays stable.
          if (wrap) {
            if (viewZoom === 1) {
              // Preserve the reader's regular dual-pane and 100% layout
              // rules. The single-pane footprint below is strictly a custom
              // display zoom, not a replacement for normal positioning.
              wrap.style.width = dualPane ? `${renderedWidth}px` : "";
              wrap.style.marginLeft = "";
              wrap.style.marginRight = "";
            }
            else {
              const scaledWidth = Math.max(1, renderedWidth * viewZoom);
              // Auto margins cannot center a width that was written by the
              // ResizeObserver consistently in Gecko's nested scroll layout.
              // Give a smaller page equal explicit side margins; once it grows
              // beyond the viewport, remove those margins so horizontal scroll
              // starts at the page's left edge rather than clipping it.
              const sideMargin = Math.max(0, (availableWidth - scaledWidth) / 2);
              wrap.style.width = `${scaledWidth}px`;
              wrap.style.marginLeft = `${sideMargin}px`;
              wrap.style.marginRight = `${sideMargin}px`;
            }
            wrap.style.height = `${Math.max(1, canonical * sourceHeight / Math.max(1, sourceWidth) * pageScale)}px`;
          }
          const scroll = documentRoot?.closest?.(".document-scroll");
          if (scroll) scroll._litmtransLayoutPageIndex = null;
          applyLayoutPageRenderScale(pageNode, pageScale);
        };
        // Kept on the page node so a known visibility/rail-width transition
        // can reapply this exact measurement without rebuilding its document.
        pageNode._litmtransRefreshLayoutScale = update;
        update();
        const observer = new ResizeObserver(() => {
          const width = Number(observerTarget?.clientWidth || 0);
          if (width <= 0 || Math.abs(width - observedWidth) < .5) return;
          observedWidth = width;
          update();
        });
        if (observerTarget) observer.observe(observerTarget);
        pageNode._litmtransResizeObserver = observer;
      }
      // All pages have their initial scale now. Queue exactly one cold fit;
      // subsequent ResizeObserver callbacks only rescale the rendered pages.
      scheduleFit();
    });
    return root;
  }

  function cleanupLayoutObservers(container) {
    try { container._litmtransImageMemoryManager?.disconnect(); } catch (_) {}
    container._litmtransImageMemoryManager = null;
    try { container._litmtransBgManager?.disconnect(); } catch (_) {}
    container._litmtransBgManager = null;
    for (const page of container.querySelectorAll(".layout-page")) {
      try { page._litmtransResizeObserver?.disconnect(); } catch (_) {}
      page._litmtransRefreshLayoutScale = null;
    }
  }

  function installLayoutImageMemoryManager(container, scroll) {
    try { container._litmtransImageMemoryManager?.disconnect(); } catch (_) {}
    const images = [...container.querySelectorAll(".layout-block.layout-image img:not(.layout-image-cleaned)")];
    if (!images.length || typeof IntersectionObserver !== "function") return;
    const timers = new Set();
    const pageImages = new Map();
    let paused = false;
    for (const wrap of container.querySelectorAll(".layout-page-wrap")) {
      const rows = [...wrap.querySelectorAll(".layout-block.layout-image img:not(.layout-image-cleaned)")];
      if (!rows.length) continue;
      pageImages.set(wrap, rows);
      for (const image of rows) {
        const source = image.getAttribute("src");
        if (source) image.dataset.layoutImageSrc = source;
        image.loading = "lazy";
        image.decoding = "async";
      }
    }
    const cancelUnload = image => {
      if (!image._litmtransUnloadTimer) return;
      clearTimeout(image._litmtransUnloadTimer);
      timers.delete(image._litmtransUnloadTimer);
      image._litmtransUnloadTimer = null;
    };
    const restoreImage = image => {
      const source = image.dataset.layoutImageSrc;
      if (!source || image.getAttribute("src")) return;
      if (image.closest(".layout-image-translation")) image.addEventListener("load", () => {
        const page = image.closest(".layout-page");
        if (page) fitLayoutImageLabels([page]);
      }, { once: true });
      image.setAttribute("src", source);
    };
    const observer = new IntersectionObserver(entries => {
      if (paused) return;
      for (const entry of entries) {
        const rows = pageImages.get(entry.target) || [];
        for (const image of rows) {
          cancelUnload(image);
          if (entry.isIntersecting) {
            restoreImage(image);
            image.classList.remove("layout-image-unloaded");
            continue;
          }
          const timer = setTimeout(() => {
            timers.delete(timer);
            image._litmtransUnloadTimer = null;
            if (!image.isConnected) return;
            const source = image.getAttribute("src");
            if (source) image.dataset.layoutImageSrc = source;
            image.removeAttribute("src");
            image.classList.add("layout-image-unloaded");
            const host = image.closest(".layout-image-translation");
            if (host?._litmtransCleanedImage) {
              host._litmtransCleanedImage.hidden = true;
              image.style.visibility = "";
              window.LitMTrans?.ReaderImages?.refreshImageHost(host);
              host._litmtransCleanedImage.remove();
              host._litmtransCleanedImage = null;
              host.querySelectorAll(".layout-image-label").forEach(label => { label.hidden = true; });
              delete host._litmtransImageLabelFit;
            }
          }, 750);
          image._litmtransUnloadTimer = timer;
          timers.add(timer);
        }
      }
    }, {
      root: scroll || null,
      // Keep roughly one or two pages decoded on each side so ordinary
      // scrolling never waits for an image to be restored.
      rootMargin: "1800px 0px",
      threshold: 0
    });
    for (const wrap of pageImages.keys()) observer.observe(wrap);
    const restoreAll = () => {
      paused = true;
      observer.disconnect();
      for (const rows of pageImages.values()) {
        for (const image of rows) {
          cancelUnload(image);
          restoreImage(image);
          image.classList.remove("layout-image-unloaded");
          image.loading = "eager";
        }
      }
    };
    const waitForImages = async () => {
      const waits = images.map(image => {
        if (!image.getAttribute("src")) return Promise.resolve();
        if (image.complete) {
          return image.naturalWidth > 0 && typeof image.decode === "function"
            ? image.decode().catch(() => {})
            : Promise.resolve();
        }
        return new Promise(resolve => {
          const finish = () => {
            clearTimeout(timeout);
            image.removeEventListener("load", finish);
            image.removeEventListener("error", finish);
            resolve();
          };
          const timeout = setTimeout(finish, 10000);
          image.addEventListener("load", finish, { once: true });
          image.addEventListener("error", finish, { once: true });
        });
      });
      await Promise.all(waits);
    };
    container._litmtransImageMemoryManager = {
      async prepareForPrint() {
        restoreAll();
        await waitForImages();
        await Promise.all([...container.querySelectorAll(".layout-image-cleaned:not([hidden])")].map(image =>
          typeof image.decode === "function" ? image.decode().catch(() => {}) : Promise.resolve()));
      },
      restoreForPrintEvent() {
        // `beforeprint` is synchronous. Restore sources immediately; the
        // explicit PDF export path additionally awaits decoding above.
        restoreAll();
      },
      resume() {
        if (!paused) return;
        paused = false;
        for (const image of images) image.loading = "lazy";
        for (const wrap of pageImages.keys()) observer.observe(wrap);
      },
      disconnect() {
        paused = true;
        observer.disconnect();
        for (const timer of timers) clearTimeout(timer);
        timers.clear();
      }
    };
  }

  function layoutImageMemoryManagers() {
    return ["source-layout", "translation-layout"]
      .map(id => els[id]?._litmtransImageMemoryManager)
      .filter(Boolean);
  }

  async function prepareLayoutImagesForPrint() {
    await Promise.all([
      ...layoutImageMemoryManagers().map(manager => manager.prepareForPrint()),
      els["translation-layout"]?._litmtransBgManager?.prepareForPrint?.()
    ]);
  }

  function restoreLayoutImagesForPrintEvent() {
    for (const manager of layoutImageMemoryManagers()) manager.restoreForPrintEvent();
  }

  function resumeLayoutImageMemoryManagement() {
    for (const manager of layoutImageMemoryManagers()) manager.resume();
    els["translation-layout"]?._litmtransBgManager?.resume();
  }

  const BG_RETAINED_FURNITURE_TYPES = new Set([
    "header", "page_header", "footer", "page_footer", "page_number", "aside_text"
  ]);
  const LAYOUT_BG_RENDER_SCALE = 2;
  const LAYOUT_BG_CACHE_LIMIT = 12;
  const layoutPageBgCache = new Map();
  const layoutPageBgInFlight = new Map();
  const layoutPageBgRenderLanes = [Promise.resolve(), Promise.resolve()];
  let layoutPageBgNextLane = 0;

  function isBackgroundRetainedBlock(block, useTranslation = true) {
    if (!useTranslation || !block) return false;
    const type = String(block.type || "").toLowerCase();
    if (BG_RETAINED_FURNITURE_TYPES.has(type)) return true;
    if (block.sourceOnly === true) return true;
    const hasTranslation = Boolean(String(block.translatedText || "").trim() || block.translatedTableHTML);
    if (String(block.id || "").startsWith("model-") && !hasTranslation) return true;
    if ((type === "footnote" || type === "page_footnote") && !hasTranslation) return true;
    return false;
  }

  function extractStreamLeafParts(stream) {
    const out = [];
    const seen = new Set();
    const pushPart = part => {
      if (!part || typeof part !== "object" || seen.has(part)) return;
      seen.add(part);
      out.push(part);
    };
    for (const item of stream?.items || []) {
      if (Array.isArray(item?.parts) && item.parts.length) {
        for (const part of item.parts) pushPart(part);
      }
      else if (Array.isArray(item?.paragraphs) && item.paragraphs.length) {
        for (const paragraph of item.paragraphs) {
          for (const part of paragraph?.parts || []) pushPart(part);
        }
      }
      else {
        pushPart(item);
      }
    }
    return out;
  }

  function normalizeSourceErasureBox(rawBBox, debugLines = null) {
    if (!Array.isArray(rawBBox) || rawBBox.length < 4) return null;
    let [x0, y0, x1, y1] = rawBBox.slice(0, 4).map(Number);
    if (![x0, y0, x1, y1].every(Number.isFinite) || x1 <= x0 || y1 <= y0) return null;
    if (Array.isArray(debugLines)) {
      for (const line of debugLines) {
        if (!Array.isArray(line) || line.length < 4) continue;
        const [lx0, ly0, lx1, ly1] = line.slice(0, 4).map(Number);
        if (![lx0, ly0, lx1, ly1].every(Number.isFinite) || lx1 <= lx0 || ly1 <= ly0) continue;
        if (lx1 < x0 - 8 || lx0 > x1 + 8 || ly1 < y0 - 8 || ly0 > y1 + 8) continue;
        x0 = Math.min(x0, lx0);
        y0 = Math.min(y0, ly0);
        x1 = Math.max(x1, lx1);
        y1 = Math.max(y1, ly1);
      }
    }
    return [x0, y0, x1, y1];
  }

  function registerStreamErasureItem(erasureItems, stream, node, page) {
    if (!stream || !node) return;
    const parts = extractStreamLeafParts(stream);
    if (parts.length && parts.every(part => isBackgroundRetainedBlock(part, true))) {
      node.dataset.bgRedundant = "1";
      return;
    }
    const boxes = [];
    for (const part of parts) {
      if (isBackgroundRetainedBlock(part, true)) continue;
      const box = normalizeSourceErasureBox(part.bbox, part.debugLines);
      if (box) boxes.push(box);
    }
    if (!boxes.length) {
      const fallback = normalizeSourceErasureBox(stream.bbox);
      if (fallback) boxes.push(fallback);
    }
    if (boxes.length) {
      erasureItems.push({ boxes, node, kind: "stream", allowDarkBg: true });
    }
  }

  function registerBlockErasureItem(erasureItems, block, node, page) {
    if (!block || !node) return;
    if (isBackgroundRetainedBlock(block, true)) {
      node.dataset.bgRedundant = "1";
      return;
    }
    const box = normalizeSourceErasureBox(block.bbox, block.debugLines);
    if (!box) return;
    const boxes = [box];
    const kind = String(block.kind || block.type || "text").toLowerCase();
    const isFormula = kind === "formula" || String(block.type || "").toLowerCase() === "interline_equation";
    const isFormulaNumber = String(block.type || "").toLowerCase() === "formula_number" || kind === "formula_number";
    if (isFormula) {
      const numberRight = Number(block.numberRight);
      if (Number.isFinite(numberRight) && numberRight > box[2]) {
        box[2] = Math.max(box[2], numberRight + 2.5);
      }
      for (const candidate of page?.blocks || []) {
        if (String(candidate?.type || "").toLowerCase() !== "formula_number") continue;
        const numBox = normalizeSourceErasureBox(candidate.bbox);
        if (!numBox) continue;
        const overlapY = Math.min(box[3], numBox[3]) - Math.max(box[1], numBox[1]);
        if (overlapY > -4) boxes.push(numBox);
      }
    }
    erasureItems.push({
      boxes,
      node,
      kind: isFormula ? "formula" : (isFormulaNumber ? "formula_number" : kind),
      allowDarkBg: kind !== "image" && kind !== "table" && !isFormula && !isFormulaNumber
    });
  }

  function medianByte(values, fallback = 255) {
    if (!values.length) return fallback;
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  }

  function samplePerimeterColor(data, W, H, x0, y0, x1, y1, paperRGB = [255, 255, 255]) {
    const bgRs = [], bgGs = [], bgBs = [];
    const [pr, pg, pb] = paperRGB;
    let paperCount = 0;
    const addSample = (px, py) => {
      if (px < 0 || px >= W || py < 0 || py >= H) return;
      const idx = (py * W + px) * 4;
      if (data[idx + 3] < 250) return;
      const r = data[idx], g = data[idx + 1], b = data[idx + 2];
      const distToPaper = Math.max(Math.abs(r - pr), Math.abs(g - pg), Math.abs(b - pb));
      bgRs.push(r);
      bgGs.push(g);
      bgBs.push(b);
      if (distToPaper <= 12) paperCount++;
    };
    const stepX = Math.max(2, Math.floor((x1 - x0) / 32));
    const stepY = Math.max(1, Math.floor((y1 - y0) / 12));
    for (let y = y0; y <= y1; y += stepY) {
      for (let x = x0; x <= x1; x += stepX) {
        addSample(x, y);
      }
    }
    const innerTop = Math.min(y1, y0 + 1);
    const innerBot = Math.max(y0, y1 - 1);
    const innerLeft = Math.min(x1, x0 + 1);
    const innerRight = Math.max(x0, x1 - 1);
    for (let x = x0; x <= x1; x += stepX) {
      addSample(x, innerTop);
      addSample(x, innerBot);
    }
    for (let y = y0; y <= y1; y += stepY) {
      addSample(innerLeft, y);
      addSample(innerRight, y);
    }
    const medR = medianByte(bgRs, pr);
    const medG = medianByte(bgGs, pg);
    const medB = medianByte(bgBs, pb);
    const medianDist = Math.max(Math.abs(medR - pr), Math.abs(medG - pg), Math.abs(medB - pb));
    const paperRatio = bgRs.length ? paperCount / bgRs.length : 0;
    const isWhitePaper = medianDist <= 8 && paperRatio >= .50;
    return { r: medR, g: medG, b: medB, isWhitePaper, available: bgRs.length > 0 };
  }

  function sampleTableBackground(data, W, H, x0, y0, x1, y1) {
    const left = Math.max(0, Math.ceil(x0)), top = Math.max(0, Math.ceil(y0));
    const right = Math.min(W, Math.floor(x1)), bottom = Math.min(H, Math.floor(y1));
    if (right <= left || bottom <= top) return null;
    const columns = Math.min(37, right - left), rows = Math.min(29, bottom - top);
    const samples = [];
    // 仅采表框内部；中位数排除少量文字和线条，避免外侧纸色覆盖表格自身底色。
    for (let row = 0; row < rows; row++) {
      const y = top + Math.floor((row + .5) * (bottom - top) / rows);
      for (let col = 0; col < columns; col++) {
        const x = left + Math.floor((col + .5) * (right - left) / columns);
        const index = (y * W + x) * 4;
        if (data[index + 3] >= 250) samples.push([data[index], data[index + 1], data[index + 2]]);
      }
    }
    if (samples.length < 16 || samples.length < columns * rows * .8) return null;
    const rgb = [0, 1, 2].map(channel => medianByte(samples.map(sample => sample[channel])));
    const matching = samples.filter(sample => sample.every((value, channel) => Math.abs(value - rgb[channel]) <= 20));
    // 首版只恢复整表主底色；明显混色时保留现有白底，不猜测单元格颜色。
    if (matching.length < samples.length * .7) return null;
    return rgb;
  }

  function eraseAndPatchPageBackground(canvas, page, erasureItems, options = {}) {
    const W = canvas.width;
    const H = canvas.height;
    if (!(W > 0 && H > 0 && page?.width > 0 && page?.height > 0)) return false;
    const ctx = canvas.getContext("2d");
    if (!ctx) return false;
    let data = null;
    try {
      data = ctx.getImageData(0, 0, W, H).data;
    } catch (_) {
      return false;
    }
    const sx = W / page.width;
    const sy = H / page.height;
    const paperRGB = options.paperRGB || [255, 255, 255];
    const paperFill = options.paperRGB ? `rgb(${paperRGB.join(",")})` : "#ffffff";
    for (const item of erasureItems || []) {
      if (options.displayRetainedImages && item.kind === "image"
        && !item.node?.matches(".layout-table-translation-host, .layout-image-translation-host, .type-table, .type-table_body")) {
        options.displayRetainedImages.push(item.node);
        continue;
      }
      const isTranslatedTable = item.node?.classList.contains("layout-table-translation-host");
      const isMedia = item.kind === "image" || item.kind === "table";
      const isFormula = item.kind === "formula";
      const isFormulaNumber = item.kind === "formula_number";
      let padX = 1.2;
      let padY = 1.0;
      if (isFormula) {
        padX = 3.0;
        padY = 3.5;
      } else if (isFormulaNumber) {
        padX = 3.0;
        padY = 2.0;
      } else if (isMedia) {
        padX = 1.5;
        padY = 1.5;
      }
      const isMediaOrFormula = isMedia || isFormula || isFormulaNumber;
      let darkDetected = false;
      let darkest = null;
      for (const [bx0, by0, bx1, by1] of item.boxes || []) {
        const x0 = Math.max(0, Math.floor((bx0 - padX) * sx));
        const y0 = Math.max(0, Math.floor((by0 - padY) * sy));
        const x1 = Math.min(W, Math.ceil((bx1 + padX) * sx));
        const y1 = Math.min(H, Math.ceil((by1 + padY) * sy));
        const rw = x1 - x0;
        const rh = y1 - y0;
        if (rw <= 0 || rh <= 0) continue;
        let sample = samplePerimeterColor(data, W, H, x0, y0, x1, y1, paperRGB);
        if (isTranslatedTable) {
          const rgb = sampleTableBackground(data, W, H, bx0 * sx, by0 * sy, bx1 * sx, by1 * sy) || paperRGB;
          sample = { r: rgb[0], g: rgb[1], b: rgb[2], isWhitePaper: false, available: true };
        }
        // 读不到原始底色时不猜测修补，沿用已有的独立排版渲染。
        if (!sample.available && !isMediaOrFormula) return false;
        // 原始底图保持不透明，屏幕主题的透明化只发生在显示副本上。
        ctx.fillStyle = !isTranslatedTable && (sample.isWhitePaper || isMediaOrFormula) ? paperFill : `rgb(${sample.r}, ${sample.g}, ${sample.b})`;
        ctx.fillRect(x0, y0, rw, rh);
        const lum = 0.299 * sample.r + 0.587 * sample.g + 0.114 * sample.b;
        if (isTranslatedTable) {
          const linear = [sample.r, sample.g, sample.b].map(value => {
            const channel = value / 255;
            return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
          });
          const luminance = linear[0] * .2126 + linear[1] * .7152 + linear[2] * .0722;
          if (1.05 / (luminance + .05) > (luminance + .05) / .05) darkDetected = true;
        } else if (lum < 140) darkDetected = true;
        if (!darkest || lum < darkest.lum) darkest = { ...sample, lum };
      }
      if (item.node && (item.allowDarkBg || isTranslatedTable)) {
        if (options.displayBackgrounds) {
          if (darkest) options.displayBackgrounds.push({ node: item.node, rgb: [darkest.r, darkest.g, darkest.b] });
        } else if (darkDetected) {
          item.node.dataset.onDarkBg = "1";
        } else {
          delete item.node.dataset.onDarkBg;
        }
        if (!options.displayBackgrounds && darkest) item.node.dataset.pdfBackgroundRgb = `${darkest.r},${darkest.g},${darkest.b}`;
      }
    }
    return true;
  }

  function queueLayoutBackgroundRender(callback) {
    const lane = layoutPageBgNextLane++ % layoutPageBgRenderLanes.length;
    const task = layoutPageBgRenderLanes[lane].then(callback);
    layoutPageBgRenderLanes[lane] = task.catch(() => {});
    return task;
  }

  async function renderLayoutDisplayBackground(attachmentID, pageNumber, page, erasureItems) {
    return queueLayoutBackgroundRender(async () => {
      const result = await hostCall("render-pdf-page-background", {
        attachmentID, pageNumber, scale: LAYOUT_BG_RENDER_SCALE
      });
      if (!result?.available || !result.dataURL) return null;
      const image = new Image();
      image.src = result.dataURL;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      canvas.getContext("2d").drawImage(image, 0, 0);
      const displayBackgrounds = [];
      const displayRetainedImages = [];
      if (!eraseAndPatchPageBackground(canvas, page, erasureItems, { displayBackgrounds, displayRetainedImages })) {
        canvas.width = canvas.height = 1;
        return null;
      }
      return { canvas, displayBackgrounds, displayRetainedImages };
    });
  }

  function fetchLayoutPageBackgroundImage(attachmentID, pageNumber) {
    const sourceIdentity = state.data?.parsed?.meta?.parseRevisionID || state.data?.layout?.model?.sourceFingerprint || "";
    const key = `${attachmentID}:${sourceIdentity}:${pageNumber}:${LAYOUT_BG_RENDER_SCALE}`;
    if (layoutPageBgCache.has(key)) {
      const cached = layoutPageBgCache.get(key);
      layoutPageBgCache.delete(key);
      layoutPageBgCache.set(key, cached);
      return Promise.resolve(cached);
    }
    if (layoutPageBgInFlight.has(key)) return layoutPageBgInFlight.get(key);
    const task = queueLayoutBackgroundRender(async () => {
      try {
        const result = await hostCall("render-pdf-page-background", {
          attachmentID,
          pageNumber,
          scale: LAYOUT_BG_RENDER_SCALE
        });
        if (!result?.available || !result.dataURL) return null;
        const img = new Image();
        await new Promise((resolve, reject) => {
          img.onload = resolve;
          img.onerror = reject;
          img.src = result.dataURL;
        });
        if (typeof img.decode === "function") await img.decode().catch(() => {});
        if (!(img.naturalWidth > 0 && img.naturalHeight > 0)) return null;
        if (layoutPageBgCache.size >= LAYOUT_BG_CACHE_LIMIT) {
          const oldestKey = layoutPageBgCache.keys().next().value;
          if (oldestKey !== undefined) layoutPageBgCache.delete(oldestKey);
        }
        layoutPageBgCache.set(key, img);
        return img;
      } catch (_) {
        return null;
      } finally {
        layoutPageBgInFlight.delete(key);
      }
    });
    layoutPageBgInFlight.set(key, task);
    return task;
  }

  async function renderLayoutPageBackground(pageNode, isCurrent = () => true, screen = true) {
    if (!pageNode || !pageNode.isConnected) return false;
    const canvas = pageNode.querySelector(":scope > canvas.layout-page-bg");
    const page = pageNode._litmtransPageModel;
    const attachmentID = Number(state.data?.item?.attachmentID || 0);
    const pageNumber = Math.max(1, Math.trunc(Number(page?.index || pageNode.closest(".layout-page-wrap")?.dataset.page || 1)));
    if (!canvas || !page || !attachmentID) return false;
    if (pageNode.classList.contains("has-pdf-bg")) {
      if (screen) window.LitMTrans?.ReaderImages?.paintBackground(canvas);
      return true;
    }
    if (pageNode._litmtransBgPromise) return pageNode._litmtransBgPromise;
    const version = pageNode._litmtransBgVersion || 0;
    const promise = (async () => {
      const img = await fetchLayoutPageBackgroundImage(attachmentID, pageNumber);
      if (!img || !pageNode.isConnected || version !== (pageNode._litmtransBgVersion || 0) || !isCurrent()) return false;
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) return false;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0);
      if (!eraseAndPatchPageBackground(canvas, page, pageNode._litmtransErasureItems || [])) {
        canvas.width = canvas.height = 1;
        return false;
      }
      canvas._litmtransBgVersion = version;
      canvas._litmtransRenderTheme = () => renderLayoutDisplayBackground(attachmentID, pageNumber, page, pageNode._litmtransErasureItems || []);
      pageNode.classList.add("has-pdf-bg");
      if (screen) window.LitMTrans?.ReaderImages?.paintBackground(canvas);
      return true;
    })().finally(() => {
      if (pageNode._litmtransBgPromise === promise) pageNode._litmtransBgPromise = null;
    });
    pageNode._litmtransBgPromise = promise;
    return promise;
  }

  function installLayoutBackgroundManager(container, scroll) {
    try { container._litmtransBgManager?.disconnect(); } catch (_) {}
    if (container !== els["translation-layout"]) return;
    const wraps = [...container.querySelectorAll(".layout-page-wrap")];
    if (!wraps.length) return;
    let disconnected = false;
    let printing = false;
    const visible = new Set();
    let scrollActiveUntil = 0;
    let scrollIdleTimer = 0;
    const scheduleIdleRefresh = () => {
      if (!scroll) return;
      if (scrollIdleTimer && typeof clearTimeout === "function") clearTimeout(scrollIdleTimer);
      if (typeof setTimeout !== "function") return;
      scrollIdleTimer = setTimeout(() => {
        scrollIdleTimer = 0;
        if (disconnected || printing) return;
        for (const wrap of visible) void renderWrap(wrap);
      }, 120);
    };
    const onScroll = () => {
      scrollActiveUntil = performance.now() + 120;
      scheduleIdleRefresh();
    };
    scroll?.addEventListener?.("scroll", onScroll, { passive: true });
    const releasePage = pageNode => {
      if (!pageNode) return;
      pageNode._litmtransBgVersion = (pageNode._litmtransBgVersion || 0) + 1;
      pageNode._litmtransBgPromise = null;
      pageNode.classList.remove("has-pdf-bg");
      const canvas = pageNode.querySelector(":scope > canvas.layout-page-bg");
      if (canvas) {
        window.LitMTrans?.ReaderImages?.clearBackground(canvas);
        canvas.width = canvas.height = 1;
      }
    };
    const renderWrap = wrap => {
      if (disconnected) return Promise.resolve(false);
      const pageNode = wrap?.querySelector(".layout-page");
      return pageNode ? renderLayoutPageBackground(pageNode, () => !disconnected && (printing || visible.has(wrap))) : Promise.resolve(false);
    };
    const observer = typeof IntersectionObserver === "function"
      ? new IntersectionObserver(entries => {
        if (disconnected) return;
        for (const entry of entries) {
          if (entry.isIntersecting) {
            visible.add(entry.target);
            if (!printing) {
              if (!scroll || performance.now() >= scrollActiveUntil) void renderWrap(entry.target);
              else scheduleIdleRefresh();
            }
          } else {
            visible.delete(entry.target);
            if (!printing) releasePage(entry.target.querySelector(".layout-page"));
          }
        }
      }, {
        root: scroll || null,
        rootMargin: "1800px 0px",
        threshold: 0
      })
      : null;
    if (observer) {
      for (const wrap of wraps) observer.observe(wrap);
    } else {
      for (const wrap of wraps) {
        visible.add(wrap);
        void renderWrap(wrap);
      }
    }
    container._litmtransBgManager = {
      prepareForPrint() {
        printing = true;
      },
      async preparePageForPrint(pageNode) {
        await pageNode._litmtransBgPromise;
        if (!disconnected) await renderLayoutPageBackground(pageNode, () => true, false);
      },
      releasePageAfterPrint(pageNode) {
        if (!visible.has(pageNode.closest(".layout-page-wrap"))) releasePage(pageNode);
      },
      refreshVisible() {
        if (disconnected) return;
        for (const wrap of visible) void renderWrap(wrap);
      },
      resume() {
        printing = false;
        for (const wrap of wraps) {
          if (!visible.has(wrap)) releasePage(wrap.querySelector(".layout-page"));
        }
        this.refreshVisible();
      },
      disconnect() {
        disconnected = true;
        if (scrollIdleTimer && typeof clearTimeout === "function") clearTimeout(scrollIdleTimer);
        scrollIdleTimer = 0;
        scroll?.removeEventListener?.("scroll", onScroll);
        observer?.disconnect();
        for (const wrap of wraps) releasePage(wrap.querySelector(".layout-page"));
      }
    };
  }

  function reflectAutomaticLayoutFont(container) {
    // An unmodified layout-font control reports the computed result of
    // automatic fitting, but does not turn that result into
    // a persisted override. Without this, the control still shows its 12 pt
    // placeholder and a user's first "decrease" can accidentally enlarge a
    // 7 pt fitted layout to 11 pt.
    if (state.mode !== "layout" || state.layoutFontPt > 0 || container !== els["translation-layout"]) return;
    const body = container.querySelector('.layout-flow-stream[data-offset-body-role][data-style-kind="body_text"][data-flow-kind="text"]')
      || container.querySelector('.layout-flow-stream[data-style-kind="body_text"][data-flow-kind="text"]:not([data-abstract-body="1"])')
      || container.querySelector('.layout-flow-stream[data-style-kind="body_text"][data-flow-kind="text"]');
    const node = body || [...container.querySelectorAll(
      '.layout-flow-stream[data-flow-kind="text"]:not([data-style-kind="toc"]), .layout-block.type-text'
    )].filter(candidate => !candidate.matches('[data-style-kind="ref_text"]'))
      .sort((a, b) => String(b.textContent || "").length - String(a.textContent || "").length)[0];
    if (!node) return;
    const fittedSize = /^([\d.]+)px$/.exec(String(node.style.fontSize || ""));
    const px = fittedSize ? Number(fittedSize[1]) : 0;
    const fontPt = px > 0 ? px * 72 / 96 : 0;
    if (!Number.isFinite(fontPt) || fontPt < 4) return;
    state.detectedLayoutFontPt = Math.round(fontPt * 10) / 10;
    els["reader-font-input"].value = String(state.detectedLayoutFontPt);
    document.documentElement.style.setProperty("--reader-font-size", `${state.detectedLayoutFontPt}pt`);
  }

  function renderLayoutPane(container, scroll, model, useTranslation) {
    if (useTranslation && sentenceHighlightEnabled) clearSentenceHighlight();
    // Layout translation arrives group by group. Rebuilding the positioned
    // page DOM without retaining the viewport made the reader jump back (or
    // appear to oscillate while both panes were synchronised).
    const position = captureLayoutScrollPosition(scroll);
    // Invalidate any in-flight settling task before deciding whether this
    // update has pages. A transition to an empty/hidden pane is a new render
    // too, so an older task must not restore its scroll state afterwards.
    const renderVersion = (Number(container.dataset.layoutRenderVersion || "0") || 0) + 1;
    container.dataset.layoutRenderVersion = String(renderVersion);
    if (scroll) scroll._litmtransLayoutPageIndex = null;
    if (!model?.pages?.length) {
      cleanupLayoutObservers(container);
      container.replaceChildren();
      container.hidden = true;
      container.classList.remove("layout-fit-pending");
      return;
    }
    // Compose first, then swap. If one malformed model response cannot be
    // rendered, the last stable page stays visible instead of becoming blank.
    const nextDocument = buildLayoutDocument(model, useTranslation);
    cleanupLayoutObservers(container);
    container.classList.add("layout-fit-pending");
    container.replaceChildren();
    container.hidden = false;
    container.appendChild(nextDocument);
    if (useTranslation) container.dataset.layoutExportIdentity = `${layoutFitSnapshotKey("translation")}|${model.pages.length}`;
    installLayoutImageMemoryManager(container, scroll);
    if (useTranslation) installLayoutBackgroundManager(container, scroll);
    // KaTeX renders synchronously, but CSS layout, fonts, and ResizeObserver
    // work settle across several frames. Keep every page hidden until the
    // complete document has reached a quiet final fit.
    const pageNodes = [...container.querySelectorAll(".layout-page")];
    restoreInjectedLayoutFitSnapshot(pageNodes);
    requestAnimationFrame(() => {
      // A later model/state update may replace this pane while its old task is
      // awaiting fonts or visibility. The settle helper validates the render
      // version before it can reveal anything.
      void scheduleLayoutPaneSettle(container, scroll, renderVersion, position);
    });
  }

  function updateTableDisplay() {
    const pages = [...els["translation-layout"].querySelectorAll(".layout-page")];
    fitLayoutTables(pages);
  }

  function renderLayoutPanes() {
    const meta = state.data?.layout?.meta;
    const partial = meta?.complete === false && Object.keys(state.data?.layout?.translations || {}).length > 0;
    if (partial) return;
    const model = state.data?.layout?.model;
    if (state.data?.layout?.nativePDF) {
      renderMode();
      return;
    }
    renderLayoutPane(els["translation-layout"], els["translation-scroll"], model, true);
    if (!model?.pages?.length) {
      renderMode();
      return;
    }
    // 首次译文发布时重新读取原文主题，避免沿用初始化时的纸张颜色。
    void syncReaderTheme();
    renderMode();
  }

  function flushNativePDFJump() {
    if (nativePDFJumpInFlight || !pendingNativePDFJump) return;
    const target = pendingNativePDFJump;
    pendingNativePDFJump = null;
    if (state.mode !== "layout" || state.readerView !== "both" || !translatedPDF?.available) return;
    if (state.layoutSyncLeader === target.pane && performance.now() < state.layoutSyncLeaderUntil) return;
    nativePDFJumpInFlight = true;
    void hostCall("reader-preview-jump", target).catch(() => {}).finally(() => {
      nativePDFJumpInFlight = false;
      flushNativePDFJump();
    });
  }

  function updateTranslatedPDFPane(visible) {
    const native = state.data?.layout?.nativePDF;
    const frame = els["translation-pdf"];
    const placeholder = els["translation-placeholder"];
    if (!native && translatedPDF) {
      translatedPDF = null;
      void hostCall("close-translated-pdf-preview").catch(() => {});
      placeholder.querySelector("h2").textContent = "尚无译文";
      placeholder.querySelector("p").textContent = "点击“翻译”即可翻译当前阅读模式。";
    }
    if (native && visible && translatedPDF?.url !== native.url) {
      delete frame.dataset.pageNumber;
      const previous = translatedPDF;
      const request = { url: native.url, loading: true };
      translatedPDF = request;
      request.promise = Promise.resolve(previous?.promise).then(async () => {
        if (translatedPDF !== request) return;
        const result = await hostCall("initialize-pdf-preview", { pane: "translation", nativeRevision: native.revision,
          targetLanguage: state.data?.layout?.meta?.targetLanguage });
        request.available = Boolean(result?.available);
        if (result?.reopenRequired) request.error = "PDF阅读器初始化超时，请关闭标签页后重新打开。";
        request.attachmentID = Number(result?.translationAttachmentID || 0);
        if (request.available && state.readerSyncPage) {
          void hostCall("reader-preview-jump", { pane: "translation", page: state.readerSyncPage,
            pageRatio: state.readerSyncPageRatio, anchorRatio: .35, syncScroll: true }).catch(() => {});
        }
      }).catch(error => {
        request.available = false;
        request.error = String(error?.message || "");
      }).finally(() => {
        request.loading = false;
        if (translatedPDF === request) {
          renderReaderView();
          if (request.available) void hostCall("fit-pdf-preview", { pane: "translation" }).catch(() => {});
        }
      });
    }
    const showPDF = Boolean(native && visible && (translatedPDF?.available || translatedPDF?.loading));
    frame.hidden = !showPDF;
    if (native && visible) {
      placeholder.hidden = showPDF || hasLayoutLivePreview();
      placeholder.querySelector("h2").textContent = translatedPDF?.loading ? "正在加载译文PDF" : "译文PDF加载失败";
      placeholder.querySelector("p").textContent = translatedPDF?.error || "";
    } else if (visible && state.data?.layout?.canRegenerateNativePDF) {
      placeholder.hidden = !els["translation-layout"].hidden || hasLayoutLivePreview();
      placeholder.querySelector("h2").textContent = "译文PDF尚未生成";
      placeholder.querySelector("p").textContent = "译文已保存，可重试生成PDF。";
    } else {
      placeholder.hidden = state.mode === "layout" || Boolean(state.data?.translation?.markdown);
    }
    els["retry-translation-pdf-button"].hidden = !native || !visible || translatedPDF?.loading || translatedPDF?.available;
    const regenerate = document.getElementById("regenerate-native-pdf-button");
    if (regenerate) {
      regenerate.hidden = !state.data?.layout?.canRegenerateNativePDF;
      regenerate.textContent = native ? "重新生成译文PDF" : "重试生成译文PDF";
      regenerate.disabled = state.running.size > 0;
    }
    renderNativePDFSelectionToolbar();
  }

  function layoutPageAtViewportAnchor(scroll, anchorRatio = .5) {
    if (!scroll) return null;
    const metrics = getLayoutPageMetrics(scroll);
    const entries = metrics?.entries;
    if (!entries?.length) return null;
    const focusY = scroll.scrollTop + scroll.clientHeight * anchorRatio;
    let lo = 0;
    let hi = entries.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (entries[mid].bottom < focusY) lo = mid + 1;
      else hi = mid;
    }
    let target = entries[lo];
    if (focusY < target.top && lo > 0) {
      const prev = entries[lo - 1];
      if (focusY <= (prev.bottom + target.top) / 2) target = prev;
    }
    const rawRatio = (focusY - target.top) / Math.max(1, target.height);
    return {
      page: target.page,
      pageRatio: Math.max(-0.15, Math.min(1.15, rawRatio)),
      pageHeight: target.height,
      anchorRatio
    };
  }

  function getLayoutPageMetrics(scroll) {
    if (!scroll) return null;
    const signature = `${scroll.scrollHeight}:${scroll.clientHeight}:${scroll.clientWidth}:${state.layoutPageZoom}`;
    const cached = scroll._litmtransLayoutPageIndex;
    if (cached?.signature === signature) return cached;
    const wraps = [...scroll.querySelectorAll(".layout-page-wrap")];
    if (!wraps.length) return null;
    const scrollRect = wraps.some(node => node.offsetParent !== scroll) ? scroll.getBoundingClientRect() : null;
    const entries = [];
    const byPage = new Map();
    for (const wrap of wraps) {
      const page = Math.max(1, Number(wrap.dataset.page || 1));
      let top = 0;
      let height = 0;
      if (wrap.offsetParent === scroll) {
        top = wrap.offsetTop;
        height = wrap.offsetHeight;
      } else {
        const pageNode = wrap.querySelector(".layout-page") || wrap;
        const rect = pageNode.getBoundingClientRect();
        top = scroll.scrollTop + rect.top - scrollRect.top;
        height = rect.height;
      }
      if (!(height > 0)) continue;
      const entry = { page, wrap, top, height, bottom: top + height };
      entries.push(entry);
      if (!byPage.has(page)) byPage.set(page, entry);
    }
    if (!entries.length) return null;
    entries.sort((a, b) => a.top - b.top);
    const result = { signature, entries, byPage };
    scroll._litmtransLayoutPageIndex = result;
    return result;
  }

  function alignLayoutPagePosition(scroll, pageNumber, pageRatio = 0, anchorRatio = .35) {
    if (!scroll) return false;
    const metrics = getLayoutPageMetrics(scroll);
    const entry = metrics?.byPage.get(Number(pageNumber));
    if (!entry) return false;
    const range = Math.max(0, scroll.scrollHeight - scroll.clientHeight);
    const clampedPageRatio = Math.max(-0.15, Math.min(1.15, Number(pageRatio || 0)));
    const clampedAnchorRatio = Math.max(0, Math.min(1, Number(anchorRatio || 0)));
    const top = entry.top + entry.height * clampedPageRatio - scroll.clientHeight * clampedAnchorRatio;
    const target = Math.max(0, Math.min(range, top));
    scroll._litmtransProgrammaticUntil = performance.now() + 240;
    scroll._litmtransProgrammaticTarget = target;
    if (Math.abs(scroll.scrollTop - target) > 0.5) scroll.scrollTop = target;
    return true;
  }

  function captureLayoutScrollPosition(scroll) {
    if (!scroll || state.mode !== "layout") return null;
    const location = layoutPageAtViewportAnchor(scroll, .5);
    if (!location) return { ratio: scroll.scrollTop / Math.max(1, scroll.scrollHeight - scroll.clientHeight) };
    return {
      page: String(location.page),
      pageRatio: location.pageRatio,
      ratio: scroll.scrollTop / Math.max(1, scroll.scrollHeight - scroll.clientHeight)
    };
  }

  function restoreLayoutScrollPosition(scroll, position) {
    if (!scroll || !position || state.mode !== "layout") return;
    const range = Math.max(0, scroll.scrollHeight - scroll.clientHeight);
    const metrics = position.page ? getLayoutPageMetrics(scroll) : null;
    const entry = position.page ? metrics?.byPage.get(Number(position.page)) : null;
    let top = Number(position.ratio || 0) * range;
    if (entry) {
      top = entry.top + entry.height * Number(position.pageRatio || 0) - scroll.clientHeight * .5;
    }
    const target = Math.max(0, Math.min(range, top));
    scroll._litmtransProgrammaticUntil = performance.now() + 140;
    scroll._litmtransProgrammaticTarget = target;
    scroll.scrollTop = target;
  }

  function renderMode() {
    const layout = state.mode === "layout";
    const documentID = String(state.data?.item?.documentID || "");
    const layoutFont = Number(state.layoutFontPt)
      || Number(state.detectedLayoutFontPt)
      || Number(state.settings?.layoutReaderFonts?.[documentID])
      || 0;
    const readerFont = layout ? layoutFont : (Number(state.settings?.readerFontPt) || 12);
    els["reader-font-input"].value = readerFont || "";
    document.documentElement.style.setProperty(
      "--reader-font-size",
      `${readerFont || Number(state.settings?.readerFontPt) || 12}pt`
    );
    const restoreLayout = layout;
    const hasLayout = Boolean(state.data?.layout?.model?.pages?.length || state.data?.layout?.nativePDF?.pageCount);
    const hasParsedSource = Boolean(state.data?.parsed?.markdown);
    if (layout) ensureSourcePDF();
    const showPDF = layout && sourcePDFAvailable;
    const showParsedSource = !layout && hasParsedSource;
    els["app"].dataset.view = state.mode;
    els["stream-mode-button"].classList.toggle("active", !layout);
    els["layout-mode-button"].classList.toggle("active", layout);
    // In layout mode this control changes body text only; titles, captions,
    // references, formulas and media retain their fitted styles.
    els["reader-font-input"].closest("label").hidden = Boolean(layout && state.data?.layout?.nativePDF);
    // Boundary diagnostics remain available through the developer shortcut,
    // but must never be exposed in the release reader toolbar.
    if (els["debug-boxes-control"]) els["debug-boxes-control"].hidden = true;
    const showLayoutLivePreview = layout && hasLayoutLivePreview();
    els["translation-content"].hidden = showLayoutLivePreview
      ? false
      : (layout || !state.data?.translation?.markdown);
    els["translation-layout"].hidden = !(layout && hasLayout) || showLayoutLivePreview || Boolean(state.data?.layout?.nativePDF);
    updateSentenceHighlightControl();
    if (!els["translation-layout"].hidden && els["translation-layout"].classList.contains("layout-fit-pending")) {
      // A translation published while this pane was hidden deliberately kept
      // its pending mask. Becoming visible resumes the real document-wide
      // solve; never expose the model's provisional ~6pt body base.
      requestAnimationFrame(() => {
        void scheduleLayoutPaneSettle(
          els["translation-layout"],
          els["translation-scroll"],
          els["translation-layout"].dataset.layoutRenderVersion
        );
      });
    }
    const preparingPDF = layout && sourcePDFLoading && !sourcePDFAvailable;
    const sourcePDFFailed = layout && sourcePDFFailedAttachmentID === Number(state.data?.item?.attachmentID || 0);
    const isCAJ = Boolean(state.data?.item?.isCAJ);
    els["empty-parse-only-button"].classList.toggle("button-primary", isCAJ);
    els["empty-parse-button"].classList.toggle("button-primary", !isCAJ);
    els["source-placeholder"].hidden = showPDF || showParsedSource;
    els["retry-source-pdf-button"].textContent = isCAJ ? "重试加载转换后的 PDF" : "重试加载原始 PDF";
    els["retry-source-pdf-button"].hidden = !sourcePDFFailed || sourcePDFRetryBlocked;
    const hideEmptyActions = Boolean(layout);
    if (els["empty-actions"]) els["empty-actions"].hidden = hideEmptyActions;
    if (els["empty-parse-only-button"]) els["empty-parse-only-button"].hidden = hideEmptyActions;
    els["empty-parse-button"].hidden = hideEmptyActions;
    // ReaderPreview needs a laid-out iframe to finish PDF.js initialization.
    // Keep it in the layout tree behind the loading placeholder instead of
    // using hidden="hidden" (display:none), which deadlocks Zotero 7.
    els["source-pdf"].hidden = !(showPDF || preparingPDF);
    els["source-pdf"].classList.toggle("is-initializing", preparingPDF);
    if (showPDF) scheduleSourcePDFFit();
    els["source-content"].hidden = !showParsedSource;
    // 排版阅读仍使用Zotero原生PDF选文；解析版原文只作为排版原文导出缓存，
    // 避免把原始PDF阅读器的嵌入页面误当成可打印的工作台内容。
    const sourceLayoutExportReady = layout && hasLayout
      && Boolean(els["source-layout"].querySelector(".layout-page"));
    els["source-layout"].classList.toggle("layout-export-cache", sourceLayoutExportReady);
    els["source-layout"].hidden = !sourceLayoutExportReady;
    if (!showPDF && !showParsedSource) {
      const title = els["source-placeholder"].querySelector("h2");
      const text = els["source-placeholder"].querySelector("p");
      if (layout) {
        title.textContent = sourcePDFLoading
          ? (isCAJ ? "正在准备 PDF" : "正在加载 PDF")
          : (sourcePDFFailed
            ? (isCAJ ? "转换后的 PDF 加载失败" : "原始 PDF 加载失败")
            : (isCAJ ? "无法显示转换后的 PDF" : "无法显示原始 PDF"));
        text.textContent = sourcePDFLoading
          ? (isCAJ ? "首次打开会准备一个可复用的 PDF 阅读附件。" : "原文将在 Zotero PDF 阅读器中显示。")
          : (sourcePDFFailed
            ? (sourcePDFRetryBlocked
              ? "PDF 初始化仍未结束，请关闭标签页后重新打开。"
              : (isCAJ ? "可以点击重试；原 CAJ 文件和已有译文不会被修改。" : "可以点击重试加载原始 PDF，或关闭标签页后重新打开。"))
            : (isCAJ ? "请确认原 CAJ 附件仍可读取，然后重试。" : "请确认当前附件是 PDF，并且可以在 Zotero 中正常打开。"));
      }
      else {
        title.textContent = "尚未解析文档";
        text.textContent = "首次翻译前需要先解析正文、图片、公式、表格和页面结构。";
      }
    }
    renderReaderView();
  }

  function updateReaderPageNumber() {
    const badge = document.getElementById("reader-page-number");
    const translation = state.readerView === "translation" || (state.readerView === "both" && state.swapped);
    const frame = els[translation ? "translation-pdf" : "source-pdf"];
    let text = frame.hidden ? "" : frame.dataset.pageNumber || "";
    if (translation && !els["translation-layout"].hidden) {
      const current = layoutPageAtViewportAnchor(els["translation-scroll"], .35);
      const total = state.data?.layout?.model?.pages?.length;
      text = current && total ? `${current.page} / ${total}` : "";
    }
    if (badge.textContent !== text) badge.textContent = text;
  }

  function renderReaderView() {
    const view = ["source", "translation"].includes(state.readerView) ? state.readerView : "both";
    els["export-pdf-button"].textContent = "导出";
    els["export-pdf-button"].title = "选择要导出的对象";
    els["export-pdf-button"].setAttribute("aria-label", "选择要导出的对象");
    els["reader-split"].dataset.readerView = view;
    els["both-panes-button"].classList.toggle("active", view === "both");
    els["source-only-button"].classList.toggle("active", view === "source");
    els["translation-only-button"].classList.toggle("active", view === "translation");
    const singlePane = view !== "both";
    const caps = state.data?.capabilities || {};
    const layoutLocked = state.mode === "layout";
    updateTranslatedPDFPane(layoutLocked && view !== "source");
    updateReaderPageNumber();
    const showTablesControl = layoutLocked && (caps.supportsTableHTML !== false || caps.supportsTableTranslation === true);
    const showImagesControl = layoutLocked && caps.supportsImageTranslation !== false;
    els["translate-tables-control"].hidden = !showTablesControl;
    els["translate-images-control"].hidden = !showImagesControl;
    if (state.data?.layout?.nativePDF) {
      els["translate-tables-check"].checked = nativeTablePreference();
      els["translate-images-check"].checked = Boolean(state.data.layout.meta?.nativeImages);
    }
    els["translate-images-control"].parentElement.hidden = !(showTablesControl || showImagesControl);
    els["sync-scroll-check"].checked = layoutLocked ? true : state.syncScroll;
    els["sync-scroll-check"].disabled = singlePane || layoutLocked;
    updateSentenceHighlightControl();
    els["sync-scroll-check"].title = singlePane
      ? "单栏阅读时无需同步滚动"
      : (layoutLocked ? "排版模式按页面和块锚点固定同步" : "同步两侧阅读位置");
    // Grid visibility and ResizeObserver delivery happen in separate layout
    // phases in Zotero's embedded browser.  Waiting for the second frame keeps
    // a just-unhidden translation pane from being measured at its old width.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (view !== "source") {
        const pages = [...els["translation-layout"].querySelectorAll(".layout-page")];
        if (pages.length) ensureLayoutFit(pages);
      }
    }));
    updateOperationUI();
  }

  function changeTranslationLayoutPageZoom(delta, event) {
    if (state.mode !== "layout" || state.readerView !== "translation") return;
    const scroll = els["translation-scroll"];
    const rect = scroll.getBoundingClientRect();
    const viewportY = Math.max(0, Math.min(scroll.clientHeight, event.clientY - rect.top));
    const anchorRatio = (scroll.scrollTop + viewportY) / Math.max(1, scroll.scrollHeight);
    const factor = delta < 0 ? 1.12 : 1 / 1.12;
    state.layoutPageZoom = Math.max(.5, Math.min(3, state.layoutPageZoom * factor));
    refreshLayoutPageScales([...els["translation-layout"].querySelectorAll(".layout-page-wrap")]);
    requestAnimationFrame(() => {
      const top = anchorRatio * scroll.scrollHeight - viewportY;
      scroll.scrollTop = Math.max(0, Math.min(Math.max(0, scroll.scrollHeight - scroll.clientHeight), top));
    });
  }

  function renderChatSessions() {
    const select = els["chat-session-select"];
    if (!select) return;
    const sessions = Array.isArray(state.sessions) ? state.sessions : [];
    select.replaceChildren(...sessions.map(session => {
      const option = document.createElement("option");
      option.value = session.id;
      option.textContent = session.title || "历史会话";
      return option;
    }));
    select.hidden = sessions.length < 2 || state.aiMode === "web";
    select.value = state.currentSession?.id || sessions[0]?.id || "";
  }

  const CHAT_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif", "image/bmp", "image/jp2", "image/svg+xml"]);

  function readFileAsDataURL(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.addEventListener("load", () => resolve(String(reader.result || "")), { once: true });
      reader.addEventListener("error", () => reject(reader.error || new Error("读取图片失败")), { once: true });
      reader.readAsDataURL(file);
    });
  }

  function dataURLByteLength(dataURL) {
    const encoded = String(dataURL || "").split(",", 2)[1]?.replace(/\s+/g, "") || "";
    if (!encoded) return 0;
    return Math.max(0, Math.floor(encoded.length * 3 / 4) - (encoded.endsWith("==") ? 2 : (encoded.endsWith("=") ? 1 : 0)));
  }

  function loadComposerImage(dataURL) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.addEventListener("load", () => resolve(image), { once: true });
      image.addEventListener("error", () => reject(new Error("无法解析剪贴板图片")), { once: true });
      image.src = dataURL;
    });
  }

  async function prepareComposerImage(file, mimeType, source) {
    const originalDataURL = await readFileAsDataURL(file);
    const prepared = {
      dataURL: originalDataURL,
      mimeType,
      size: Number(file?.size || dataURLByteLength(originalDataURL)),
      width: 0,
      height: 0,
      originalWidth: 0,
      originalHeight: 0,
      optimizedForVision: false
    };
    if (source !== "paste" || ["image/gif", "image/svg+xml"].includes(mimeType)) return prepared;
    try {
      const image = await loadComposerImage(originalDataURL);
      const width = Math.max(0, Number(image.naturalWidth || image.width || 0));
      const height = Math.max(0, Number(image.naturalHeight || image.height || 0));
      prepared.width = width;
      prepared.height = height;
      prepared.originalWidth = width;
      prepared.originalHeight = height;
      if (!width || !height) return prepared;
      const shortSide = Math.min(width, height);
      const longSide = Math.max(width, height);
      const scale = Math.min(6, 256 / Math.max(1, shortSide), 2048 / Math.max(1, longSide));
      if (!(scale > 1.05)) return prepared;
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      const context = canvas.getContext("2d", { alpha: false });
      if (!context) return prepared;
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.imageSmoothingEnabled = false;
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const dataURL = canvas.toDataURL("image/png");
      return {
        ...prepared,
        dataURL,
        mimeType: "image/png",
        size: dataURLByteLength(dataURL),
        width: canvas.width,
        height: canvas.height,
        optimizedForVision: true
      };
    }
    catch (_) {
      return prepared;
    }
  }

  function isImageFileCandidate(file) {
    const type = String(file?.type || "").toLowerCase();
    if (type.startsWith("image/")) return true;
    return /\.(?:png|jpe?g|webp|gif|bmp|jp2|svg)$/i.test(String(file?.name || ""));
  }

  function inferImageMimeType(url = "", fallback = "image/png") {
    const clean = String(url || "").split("?")[0].toLowerCase();
    if (clean.endsWith(".png")) return "image/png";
    if (clean.endsWith(".jpg") || clean.endsWith(".jpeg")) return "image/jpeg";
    if (clean.endsWith(".webp")) return "image/webp";
    if (clean.endsWith(".gif")) return "image/gif";
    if (clean.endsWith(".bmp")) return "image/bmp";
    if (clean.endsWith(".jp2")) return "image/jp2";
    if (clean.endsWith(".svg")) return "image/svg+xml";
    return fallback;
  }

  async function imageDescriptorDataURL(image, preferDisplay = false) {
    const display = preferDisplay ? image?.displayURL : "";
    const rawDataURL = String(display || image?.dataURL || "");
    if (/^data:image\//i.test(rawDataURL)) return rawDataURL;
    if (/^data:(?:application\/octet-stream|;)/i.test(rawDataURL)) {
      try {
        const decoded = U.decodeImageDataURL(rawDataURL);
        return `data:${decoded.mimeType};base64,${U.encodeBytesBase64(decoded.bytes)}`;
      }
      catch (_) {}
    }
    const url = String(display || image?.url || "");
    if (!url) throw new Error("图片资源地址无效");
    let blob;
    try {
      const response = await fetch(url, { credentials: "omit", cache: "no-store" });
      if (!response.ok) throw new Error(`读取图片失败：HTTP ${response.status}`);
      blob = await response.blob();
    }
    catch (fetchErr) {
      const previewImg = [els["image-preview-original"], els["image-preview-image"]].find(image =>
        image && (image.src === url || image.currentSrc === url) && image.naturalWidth);
      if (previewImg) {
        const canvas = document.createElement("canvas");
        canvas.width = previewImg.naturalWidth;
        canvas.height = previewImg.naturalHeight;
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.drawImage(previewImg, 0, 0);
          return canvas.toDataURL("image/png");
        }
      }
      throw fetchErr;
    }

    let mimeType = String(blob?.type || "").toLowerCase();
    if (mimeType === "image/jpg") mimeType = "image/jpeg";
    if (!mimeType || !mimeType.startsWith("image/")) {
      try {
        const buffer = await blob.slice(0, 64).arrayBuffer();
        const detected = U.detectImageMimeType(new Uint8Array(buffer), image?.mimeType || "");
        if (detected && detected.startsWith("image/")) {
          mimeType = detected;
        }
      }
      catch (_) {}
      if (!mimeType || !mimeType.startsWith("image/")) {
        const urlMime = inferImageMimeType(url || image?.name || "");
        if (urlMime) mimeType = urlMime;
      }
      if (mimeType && mimeType.startsWith("image/")) {
        blob = new Blob([blob], { type: mimeType });
      }
    }
    const dataURL = await readFileAsDataURL(blob);
    if (!/^data:image\//i.test(dataURL) && mimeType && mimeType.startsWith("image/")) {
      const comma = dataURL.indexOf(",");
      if (comma !== -1) {
        return `data:${mimeType};base64,${dataURL.slice(comma + 1)}`;
      }
    }
    return dataURL;
  }

  function applyPreviewScale(scale, anchor = null) {
    const image = state.previewTable ? els["table-preview-content"] : els["image-preview-image"];
    const anchorTarget = state.previewTable ? els["table-preview-tables"] : image;
    const stage = image.closest(".image-preview-stage");
    const oldRect = anchorTarget.getBoundingClientRect();
    const stageRect = stage?.getBoundingClientRect();
    const anchorX = anchor && oldRect.width
      ? Math.max(0, Math.min(1, (anchor.clientX - oldRect.left) / oldRect.width))
      : .5;
    const anchorY = anchor && oldRect.height
      ? Math.max(0, Math.min(1, (anchor.clientY - oldRect.top) / oldRect.height))
      : .5;
    const naturalWidth = Number(state.previewTable?.width || image.naturalWidth || 1);
    const naturalHeight = Number(state.previewTable?.height || image.naturalHeight || 1);
    state.previewScale = Math.max(.1, Math.min(8, Number(scale) || 1));
    image.style.width = `${Math.max(1, Math.round(naturalWidth * state.previewScale))}px`;
    image.style.height = `${Math.max(1, Math.round(naturalHeight * state.previewScale))}px`;
    if (!state.previewTable && !els["image-preview-original"].hidden) {
      els["image-preview-original"].style.width = image.style.width;
      els["image-preview-original"].style.height = image.style.height;
    }
    if (state.previewTable) {
      const bodyScale = state.previewScale * Number(state.previewTable.layoutScale || 1);
      els["table-preview-body"].style.transform = `scale(${bodyScale})`;
      if (!els["table-preview-original"].hidden) {
        const compareWidth = Math.max(1, Math.round(Number(state.previewTable.compareWidth || naturalWidth) * state.previewScale));
        const compareHeight = Math.max(1, Math.round(Number(state.previewTable.compareHeight || naturalHeight) * state.previewScale));
        if (!els["table-preview-original-image"].hidden) {
          els["table-preview-original-image"].style.width = `${compareWidth}px`;
          els["table-preview-original-image"].style.height = `${compareHeight}px`;
        } else if (!els["table-preview-original-content"].hidden) {
          els["table-preview-original-content"].style.width = `${compareWidth}px`;
          els["table-preview-original-content"].style.height = `${compareHeight}px`;
          els["table-preview-original-body"].style.transform = `scale(${state.previewScale})`;
        }
      }
    }
    els["image-preview-scale"].textContent = `${Math.round(state.previewScale * 100)}%`;
    if (anchor && stage && stageRect) {
      const nextRect = anchorTarget.getBoundingClientRect();
      stage.scrollLeft += nextRect.left + nextRect.width * anchorX - anchor.clientX;
      stage.scrollTop += nextRect.top + nextRect.height * anchorY - anchor.clientY;
    }
  }

  function fitPreviewImage() {
    const image = els["image-preview-image"];
    const stage = image.closest(".image-preview-stage");
    const width = state.previewTable?.width || image.naturalWidth;
    const height = state.previewTable?.height || image.naturalHeight;
    if (!width || !height || !stage) return;
    const comparingTable = Boolean(state.previewTable && !els["table-preview-original"].hidden);
    const comparingImage = Boolean(!state.previewTable && !els["image-preview-original"].hidden);
    const compareGap = (comparingTable || comparingImage) ? 16 : 0;
    const totalWidth = comparingTable
      ? width + Number(state.previewTable.compareWidth || width)
      : width * (comparingImage ? 2 : 1);
    const book = !state.previewTable && stage.closest?.('body.book-reader-open');
    const scale = book ? Math.min(2, stage.clientWidth * .82 / totalWidth, stage.clientHeight * .8 / height) : Math.min(
      1,
      Math.max(.1, (stage.clientWidth - 34 - compareGap) / totalWidth),
      state.previewTable ? 1 : Math.max(.1, (stage.clientHeight - 34) / height)
    );
    applyPreviewScale(scale);
    stage.scrollLeft = 0;
    stage.scrollTop = 0;
  }

  function translatedImagePreviewDataURL(host) {
    const source = host?._litmtransCleanedImage;
    if (!source || source.hidden || !source.complete || !source.naturalWidth || !host.clientWidth || !host.clientHeight) return "";
    const width = source.naturalWidth, height = source.naturalHeight;
    const style = getComputedStyle(host), hostWidth = parseFloat(style.width) || host.clientWidth, hostHeight = parseFloat(style.height) || host.clientHeight;
    const scale = Math.min(hostWidth / width, hostHeight / height);
    const offsetX = (hostWidth - width * scale) / 2, offsetY = (hostHeight - height * scale) / 2;
    const canvas = document.createElement("canvas");canvas.width = width;canvas.height = height;
    try {
      const ctx = canvas.getContext("2d");ctx.drawImage(source, 0, 0);
      ctx.textBaseline = "middle";
      for (const label of host.querySelectorAll(".layout-image-label")) {
        if (label.hidden) continue;
        const left = parseFloat(label.style.left), top = parseFloat(label.style.top), w = parseFloat(label.style.width), h = parseFloat(label.style.height);
        const size = parseFloat(label.style.fontSize);
        if (![left, top, w, h, size].every(Number.isFinite) || size <= 0) continue;
        const textStyle = getComputedStyle(label), labelWidth = w / scale, labelHeight = h / scale;
        ctx.save();
        ctx.translate((left + w / 2 - offsetX) / scale, (top + h / 2 - offsetY) / scale);
        const rotation = Number(label.dataset.rotation) || 0;
        if (rotation) ctx.rotate(rotation * Math.PI / 180);
        if (textStyle.overflow !== "visible") {
          ctx.beginPath();ctx.rect(-labelWidth / 2, -labelHeight / 2, labelWidth, labelHeight);ctx.clip();
        }
        ctx.fillStyle = textStyle.backgroundColor;
        ctx.fillRect(-labelWidth / 2, -labelHeight / 2, labelWidth, labelHeight);
        ctx.font = `${textStyle.fontWeight || "normal"} ${size / scale}px ${textStyle.fontFamily}`;
        ctx.fillStyle = label.style.color || "#111";
        const align = textStyle.justifyContent;
        ctx.textAlign = align === "flex-start" ? "left" : align === "flex-end" ? "right" : "center";
        ctx.fillText(label.textContent, align === "flex-start" ? -labelWidth / 2 : align === "flex-end" ? labelWidth / 2 : 0, 0);
        ctx.restore();
      }
      return canvas.toDataURL("image/png");
    } catch (_) { return ""; }
    finally { canvas.width = canvas.height = 1; }
  }

  function openImagePreview(image) {
    if (!image) return;
    state.previewTable = null;
    state.previewImage = {
      name: String(image.name || "image.png"),
      mimeType: String(image.mimeType || "image/png"),
      size: Number(image.size || 0),
      url: String(image.dataURL || image.url || ""),
      dataURL: String(image.dataURL || ""),
      quote: normalizeReferenceQuote(image.quote),
      displayURL: String(image.displayURL || "")
    };
    setPreviewTableMode(false);
    els["image-preview-original"].hidden = true;
    if (state.previewImage.displayURL) els["image-preview-original"].src = state.previewImage.url;
    else els["image-preview-original"].removeAttribute("src");
    els["image-preview-compare"].setAttribute("aria-pressed", "false");
    els["image-preview-image"].src = state.previewImage.displayURL || state.previewImage.url;
    els["image-preview-image"].alt = state.previewImage.name;
    els["image-preview-dialog"].showModal();
    syncDeepSeekWebBounds();
  }

  async function addImageDescriptorToComposer(image) {
    if (!image) return;
    const isWeb = state.aiMode === "web";
    const dataURL = await imageDescriptorDataURL(image);
    if (isWeb) {
      await prepareWebReference({ image: { name: image.name || "reference-image.png", dataURL } });
      return;
    }
    const decodedSize = dataURLByteLength(dataURL);
    state.pendingImages.push({
      id: `reused-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`,
      name: image.name || "reference-image.png",
      mimeType: image.mimeType || String(dataURL.match(/^data:([^;,]+)/i)?.[1] || "image/png"),
      size: decodedSize,
      dataURL,
      source: "reuse",
      originalName: String(image.originalName || image.name || ""),
      capturedAt: new Date().toISOString(),
      width: Number(image.width || 0),
      height: Number(image.height || 0),
      originalWidth: Number(image.originalWidth || image.width || 0),
      originalHeight: Number(image.originalHeight || image.height || 0),
      optimizedForVision: Boolean(image.optimizedForVision)
    });
    if (image.quote) appendReferenceQuote(image.quote);
    renderPendingImages();
    renderSelection();
    focusReferenceComposer();
    toast("图片已添加到对话");
  }

  async function reusePreviewImage() {
    if (state.previewTable) {
      const table = state.previewTable;
      if (!table.imageURL) return;
      try {
        const image = { url: table.imageURL, name: table.name + "-original" };
        if (state.aiMode === "web") {
          const dataURL = await imageDescriptorDataURL(image);
          await prepareWebReference({ image: { name: image.name, dataURL } });
        } else await addImageDescriptorToComposer(image);
        els["image-preview-dialog"].close();
      } catch (error) { toast(error.message || "添加表格原图失败", "error"); }
      return;
    }
    if (!state.previewImage) return;
    try {
      const image = state.previewImage;
      const nativeTranslation = image.quote?.origin === "zotero-reader" && image.quote.pane === "translation" && image.displayURL;
      await addImageDescriptorToComposer(nativeTranslation ? { ...image, dataURL: await imageDescriptorDataURL(image, true) } : image);
      els["image-preview-dialog"].close();
    }
    catch (error) {
      toast(error.message || "复用图片失败", "error");
    }
  }

  async function copyPreviewImage() {
    if (!state.previewImage) return;
    try {
      const dataURL = await imageDescriptorDataURL(state.previewImage, true);
      try {
        await hostCall("copy-image", { dataURL });
        toast("图片已复制");
        return;
      }
      catch (hostError) {
        const response = await fetch(dataURL);
        const blob = await response.blob();
        if (navigator.clipboard?.write && typeof ClipboardItem === "function") {
          await navigator.clipboard.write([new ClipboardItem({ [blob.type || "image/png"]: blob })]);
          toast("图片已复制");
          return;
        }
        throw hostError;
      }
    }
    catch (error) {
      toast(error.message || "复制图片失败", "error");
    }
  }

  async function savePreviewImage() {
    if (!state.previewImage) return;
    try {
      const dataURL = await imageDescriptorDataURL(state.previewImage, true);
      const result = await hostCall("save-image", {
        dataURL,
        name: state.previewImage.displayURL ? `${String(state.previewImage.name || "image").replace(/\.[^.]+$/, "")}-translation.png` : (state.previewImage.name || "generated_image.png")
      });
      if (!result?.cancelled) toast(`图片已保存：${result.path}`);
    }
    catch (error) {
      toast(error.message || "保存图片失败", "error");
    }
  }

  async function addImageFiles(files, options = {}) {
    const source = ["paste", "drop", "file"].includes(String(options.source || ""))
      ? String(options.source)
      : "file";
    const capturedAt = new Date();
    let accepted = 0;
    let optimized = 0;
    for (const file of Array.from(files || [])) {
      const extension = String(file?.name || "").toLowerCase().match(/\.[a-z0-9]+$/)?.[0] || "";
      const mimeType = String(file?.type || "").toLowerCase() || ({
        ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
        ".webp": "image/webp", ".gif": "image/gif", ".bmp": "image/bmp",
        ".jp2": "image/jp2", ".svg": "image/svg+xml"
      }[extension] || "");
      if (!CHAT_IMAGE_TYPES.has(mimeType)) {
        toast(`不支持的图片格式：${file?.name || mimeType || "未知"}`, "warning");
        continue;
      }
      try {
        const prepared = await prepareComposerImage(file, mimeType, source);
        accepted++;
        if (prepared.optimizedForVision) optimized++;
        const name = source === "paste"
          ? U.pastedImageName(capturedAt, accepted, prepared.mimeType)
          : String(file.name || `image-${accepted}${U.chatImageExtension(prepared.mimeType)}`);
        state.pendingImages.push({
          id: `pending-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`,
          name,
          mimeType: prepared.mimeType,
          size: prepared.size,
          dataURL: prepared.dataURL,
          source,
          originalName: String(file.name || ""),
          capturedAt: capturedAt.toISOString(),
          width: prepared.width,
          height: prepared.height,
          originalWidth: prepared.originalWidth,
          originalHeight: prepared.originalHeight,
          optimizedForVision: prepared.optimizedForVision
        });
      }
      catch (error) {
        toast(error.message || "读取图片失败", "error");
      }
    }
    renderPendingImages();
    if (optimized) toast(`已放大 ${optimized} 张过小的剪贴板图片，便于模型识别。`);
  }

  function renderPendingImages() {
    const container = els["chat-image-preview"];
    container.replaceChildren();
    container.hidden = !state.pendingImages.length;
    for (const image of state.pendingImages) {
      const wrap = document.createElement("div");
      wrap.className = "pending-image";
      wrap.title = `${image.name} · ${Math.ceil(Number(image.size || 0) / 1024)} KB`;
      const img = document.createElement("img");
      img.src = image.dataURL;
      img.alt = image.name;
      img.addEventListener("click", () => openImagePreview(image));
      const name = document.createElement("span");
      name.className = "pending-image-name";
      name.textContent = image.name;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "pending-image-remove";
      remove.textContent = "×";
      remove.title = "移除图片";
      remove.addEventListener("click", event => {
        event.stopPropagation();
        state.pendingImages = state.pendingImages.filter(item => item.id !== image.id);
        renderPendingImages();
      });
      wrap.append(img, name, remove);
      container.appendChild(wrap);
    }
  }

  function renderPendingDocuments() {
    const container = els["chat-document-preview"];
    container.replaceChildren();
    container.hidden = !state.pendingDocuments.length;
    for (const documentRecord of state.pendingDocuments) {
      const row = document.createElement("div");
      row.className = "pending-document";
      const main = document.createElement("div");
      main.className = "pending-document-main";
      const name = document.createElement("strong");
      name.textContent = documentRecord.name || "未命名文档";
      const meta = document.createElement("small");
      meta.textContent = `${Number(documentRecord.charCount || 0).toLocaleString()} 字符${documentRecord.imageCount ? ` · ${documentRecord.imageCount} 图` : ""} · 本轮全文`;
      main.append(name, meta);
      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = "×";
      remove.title = "移除本轮文档";
      remove.addEventListener("click", () => {
        state.pendingDocuments = state.pendingDocuments.filter(item => item.id !== documentRecord.id);
        renderPendingDocuments();
      });
      row.append(main, remove);
      container.appendChild(row);
    }
    const currentSent = (state.currentSession?.messages || []).some(message => message?.role === "user" && message.currentDocument);
    const currentTitle = String(state.data?.item?.title || state.data?.item?.fileName || "当前文献");
    const isChatRunning = state.running.has("chat");
    els["context-status"].textContent = state.running.has("document")
      ? "正在解析添加的文件，请等待解析完成后再发送…"
      : (
        state.pendingDocuments.length
          ? `本轮将额外发送 ${state.pendingDocuments.length} 个文件：${state.pendingDocuments.map(item => item.name || "未命名文档").join("；")}`
          : (
            isChatRunning
              ? `AI 正在响应回答中…（当前文献：${currentTitle}）`
              : (
                currentSent
                  ? `当前文献全文及图片已附加，可以继续提问：${currentTitle}`
                  : `首次提问会自动附上当前文献全文及图片：${currentTitle}`
              )
          )
      );
    els["remove-pending-documents-button"].disabled = !state.pendingDocuments.length;
  }

  function documentGallery(documents) {
    const rows = Array.isArray(documents) ? documents : [];
    if (!rows.length) return null;
    const gallery = document.createElement("div");
    gallery.className = "chat-documents";
    for (const documentRecord of rows) {
      const row = document.createElement(documentRecord.originalRelativePath ? "button" : "div");
      row.className = "chat-document-record";
      if (row.tagName === "BUTTON") {
        row.type = "button";
        row.title = "使用系统默认程序打开已发送的原始文档副本";
        row.addEventListener("click", async () => {
          try {
            await hostCall("chat-open-document", { relativePath: documentRecord.originalRelativePath });
          }
          catch (error) {
            toast(error.message || "无法打开原始文档", "error");
          }
        });
      }
      const main = document.createElement("div");
      main.className = "chat-document-record-main";
      const name = document.createElement("strong");
      name.textContent = documentRecord.name || "未命名文档";
      const meta = document.createElement("small");
      meta.textContent = `${Number(documentRecord.charCount || 0).toLocaleString()} 字符${documentRecord.imageCount ? ` · ${documentRecord.imageCount} 图` : ""} · 已随本轮发送`;
      main.append(name, meta);
      row.appendChild(main);
      gallery.appendChild(row);
    }
    return gallery;
  }

  function attachmentGallery(attachments) {
    const rows = (Array.isArray(attachments) ? attachments : []).filter(item => item?.url && /^(?:resource|data):/i.test(String(item.url)));
    if (!rows.length) return null;
    const gallery = document.createElement("div");
    gallery.className = "chat-attachments";
    for (const attachment of rows) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "chat-attachment";
      button.title = attachment.name || "打开图片";
      const img = document.createElement("img");
      img.src = String(attachment.url);
      img.alt = String(attachment.name || "对话图片");
      const name = document.createElement("span");
      name.className = "chat-attachment-name";
      name.textContent = String(attachment.name || "图片");
      button.append(img, name);
      button.addEventListener("click", () => openImagePreview(attachment));
      button.addEventListener("contextmenu", event => {
        event.preventDefault();
        event.stopPropagation();
        const menu = document.createElement("div");
        menu.className = "layout-formula-menu";
        const addAction = (label, action) => {
          const item = document.createElement("button");
          item.type = "button";
          item.textContent = label;
          item.addEventListener("click", () => {
            menu.remove();
            action();
          });
          menu.appendChild(item);
        };
        addAction("在对话中提问", () => {
          void addImageDescriptorToComposer(attachment).catch(error => toast(error.message || "读取图片失败", "error"));
        });
        addAction("打开图片预览", () => openImagePreview(attachment));
        menu.style.left = `${Math.max(4, Math.min(window.innerWidth - 230, event.clientX))}px`;
        menu.style.top = `${Math.max(4, Math.min(window.innerHeight - 100, event.clientY))}px`;
        document.body.appendChild(menu);
        const dismiss = dismissEvent => {
          if (menu.contains(dismissEvent.target)) return;
          menu.remove();
          document.removeEventListener("pointerdown", dismiss, true);
        };
        setTimeout(() => document.addEventListener("pointerdown", dismiss, true), 0);
      });
      gallery.appendChild(button);
    }
    return gallery;
  }

  function legacyImageGallery(parts) {
    const images = (Array.isArray(parts) ? parts : [])
      .filter(part => part?.type === "image_url")
      .map(part => typeof part.image_url === "object" ? part.image_url?.url : part.image_url)
      .filter(url => /^data:image\//i.test(String(url || "")))
      .map((url, index) => ({ url: String(url), name: `历史图片 ${index + 1}` }));
    return attachmentGallery(images);
  }

  function citedImageGallery(citations) {
    const rows = (Array.isArray(citations) ? citations : []).filter(item =>
      item?.url && /^(?:resource|data):/i.test(String(item.url))
    );
    if (!rows.length) return null;
    const wrap = document.createElement("section");
    wrap.className = "chat-cited-image-wrap";
    const heading = document.createElement("div");
    heading.className = "chat-cited-image-heading";
    heading.textContent = `回答引用了 ${rows.length} 张论文图片`;
    const gallery = attachmentGallery(rows.map((item, index) => ({
      ...item,
      name: `${item.sourceDocumentName || "论文"} · ${item.alt || item.name || `图片 ${index + 1}`}`
    })));
    if (!gallery) return null;
    gallery.classList.add("chat-cited-images");
    wrap.append(heading, gallery);
    return wrap;
  }

  function imageCitationDisplayText(content, citations) {
    let output = String(content || "");
    (Array.isArray(citations) ? citations : []).forEach((citation, index) => {
      const marker = String(citation?.markdownRef || "");
      if (!marker) return;
      const label = String(citation.alt || citation.name || `图片 ${index + 1}`);
      output = output.split(marker).join(`〔引用图片 ${index + 1}：${label}〕`);
    });
    return output;
  }

  // Older sessions stored the whole document prompt as plain text. Keep the
  // raw value for copy/resend, but render a compact history summary so
  // reopening a session does not flood the chat viewport.
  function legacyDocumentDisplayText(content) {
    const text = Array.isArray(content)
      ? content.filter(part => part && ["text", "input_text"].includes(part.type)).map(part => String(part.text || "")).join("\n")
      : String(content || "");
    const stripped = text.trimStart();
    if (!stripped.startsWith("以下是用户添加的文档全文。请基于这些文档回答后续问题")) return null;
    const records = [...stripped.matchAll(/^===== 文档\s+\d+:\s*(.*?)\s*=====\s*\n来源:\s*([^\n]+)/gm)];
    if (!records.length) return null;
    const questionMarker = "===== 用户问题 =====";
    const question = stripped.includes(questionMarker)
      ? stripped.slice(stripped.lastIndexOf(questionMarker) + questionMarker.length).trim()
      : "请先阅读并概括这些文档。";
    const names = records.map(match => match[1].trim() || "未命名文档").join("；");
    return `已附加历史文档\n\n文档数量：${records.length}\n文档：${names}\n\n问题：\n${question || "请先阅读并概括这些文档。"}`;
  }

  function reasoningNode(message, streaming) {
    const reasoning = String(message.reasoning || "");
    if (!reasoning.trim() || !Boolean(state.settings?.chatShowReasoning ?? state.settings?.showReasoning)) return null;
    const details = document.createElement("details");
    details.className = `chat-reasoning${streaming ? " streaming" : ""}`;
    const messageID = String(message.id || "");
    details.open = streaming || state.expandedReasoningIDs.has(messageID);
    const summary = document.createElement("summary");
    const provider = streaming ? state.settings?.chatProvider : message.responseInfo?.provider;
    summary.textContent = provider === "openai" ? "思考摘要" : "思考过程";
    const content = document.createElement("pre");
    content.textContent = reasoning;
    details.append(summary, content);
    if (streaming) requestAnimationFrame(() => { content.scrollTop = content.scrollHeight; });
    details.addEventListener("toggle", () => {
      if (streaming || !messageID) return;
      if (details.open) state.expandedReasoningIDs.add(messageID);
      else state.expandedReasoningIDs.delete(messageID);
    });
    return details;
  }



  const askDiagramNode = node => {
    prepareReaderAsk({ type: "text", text: `${node.label || ""}${node.detail ? `：${node.detail}` : ""}`, title: "图形节点" });
  };
  const saveDiagramImage = async image => {
    try {
      const result = await hostCall("save-image", { name: image.name || "图形.svg", dataURL: image.dataURL });
      if (result?.cancelled) return;
      if (!result?.path) throw new Error("未能确认图形保存结果，请重试。");
      toast("图形已保存", "success");
    }
    catch (error) { toast(error.message || "保存图形失败", "error"); }
  };
  const resolveEvidence = evidence => hostCall("diagram-resolve-evidence", { evidence });
  const locateEvidence = resolved => {
    if (state.data?.capabilities?.parseProvider === "babeldoc") {
      state.mode = "layout";
      if (state.readerView === "translation") state.readerView = "both";
      renderMode();
    }
    void hostCall("reader-preview-jump", {
      page: resolved.page,
      highlightRects: resolved.highlightRects || [],
      highlightText: resolved.highlightText || ""
    }).catch(error => toast(error.message || "无法定位原文", "error"));
  };

  function openDiagramViewerForTask(taskType, cachedData) {
    const taskNameMap = { key_points: "要点提炼", paper_mindmap: "论文思维导图", paper_logic_flow: "论文思路流程" };
    const taskName = taskNameMap[taskType] || "图形";
    const mode = cachedData?.mode || (taskType === "paper_logic_flow" ? "flowchart" : "mindmap");
    const diagram = cachedData?.diagram;
    if (!diagram) return;
    LitMTrans.DiagramViewer?.open?.({
      title: cachedData.title || taskName,
      mode,
      diagram,
      onAsk: askDiagramNode,
      onExport: saveDiagramImage,
      onError: error => toast(error.message || "导出图形失败", "error"),
      resolveEvidence,
      onLocate: locateEvidence,
      onClear: async () => {
        const result = await hostCall("diagram-clear-cached", { taskType }, { timeout: 5000 }).catch(() => null);
        if (!result?.cleared) {
          toast(`清空[${taskName}]数据失败，请稍后重试`, "error");
          return;
        }
        markPaperAITaskCached(taskType, false);
        LitMTrans.DiagramViewer?.close?.();
        toast(`已清空当前[${taskName}]数据，再次点击顶栏按钮将重新生成`, "info");
      }
    });
  }

  function messageNode(message, streaming = false, quoteStartIndex = 0) {
    const wrap = document.createElement("article");
    wrap.className = `chat-message ${message.role}`;
    wrap.dataset.messageID = message.id || "";
    if (streaming) wrap.dataset.streamingChat = "true";
    const actions = document.createElement("span");
    actions.className = "chat-message-actions";
    const addAction = (label, handler, title = label) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "chat-message-action";
      button.textContent = label;
      button.title = title;
      button.disabled = streaming;
      button.addEventListener("click", handler);
      actions.appendChild(button);
    };
    addAction("复制", () => copyText(message.content || ""), "复制消息文本");
    if (!streaming) {
      const lines = String(message.content || "").split(/\r?\n/);
      if (lines.length > 15) {
        const expanded = state.expandedMessageIDs.has(message.id);
        addAction(expanded ? "折叠" : "展开", () => {
          if (expanded) state.expandedMessageIDs.delete(message.id);
          else state.expandedMessageIDs.add(message.id);
          renderChat();
        }, expanded ? "折叠为前 15 行" : "展开完整消息");
      }
      addAction("编辑", () => editChatMessage(message), message.role === "user" ? "编辑并重新生成该轮回答" : "编辑这条回答");
      if (message.role === "user") addAction("重发", () => resendChatMessage(message), "重新生成该轮回答");
      addAction("删除本轮", () => deleteChatTurn(message), "删除这条问题及其对应回答");
    }
    const bubble = document.createElement("div");
    const hasStreamingCursor = streaming && Boolean(message.content);
    bubble.className = `chat-bubble${hasStreamingCursor ? " streaming-cursor" : ""}`;
    const messageQuotes = Array.isArray(message.referenceQuotes) ? message.referenceQuotes : [];
    if (messageQuotes.length) {
      const quoteList = document.createElement("div");
      quoteList.className = "chat-sent-quotes";
      messageQuotes.forEach((quote, index) => {
        quoteList.appendChild(referenceQuoteNode(quote, quoteStartIndex + index, false));
      });
      bubble.appendChild(quoteList);
    }
    if (message.role === "user" && String(message.formatInstruction || "").trim()) {
      const format = document.createElement("div");
      format.className = "chat-format-instruction";
      const taskLabels = { key_points: "要点提炼", paper_mindmap: "论文思维导图", paper_logic_flow: "论文思路流程", generic_mindmap: "思维导图", generic_flowchart: "流程图" };
      format.textContent = `本轮任务：${taskLabels[message.taskType] || "图形生成"}（结构由程序自动校验）`;
      bubble.appendChild(format);
    }
    const gallery = attachmentGallery(message.attachments);
    const legacyGallery = legacyImageGallery(message.legacyContentParts);
    const citedGallery = citedImageGallery(message.citedImages);
    const documents = documentGallery(message.documents);
    if (documents) bubble.appendChild(documents);
    if (gallery) bubble.appendChild(gallery);
    if (legacyGallery) bubble.appendChild(legacyGallery);
    const rawContent = String(message.content || "");
    const legacyDisplay = message.role === "user" ? legacyDocumentDisplayText(message.content) : null;
    const displaySource = legacyDisplay || rawContent;
    const contentLines = displaySource.split(/\r?\n/);
    let collapsed = !streaming && contentLines.length > 15 && !state.expandedMessageIDs.has(message.id);
    let displayContent = collapsed ? contentLines.slice(0, 15).join("\n") : displaySource;
    const reasoning = reasoningNode(message, streaming);
    // Completed replies use Markdown so headings, lists and TeX are preserved.
    // Live chunks remain plain text until completion to avoid reparsing on every
    // token. Saved preferences must not downgrade delimited TeX to raw text.
    const renderAssistantMarkdown = message.role === "assistant" && !streaming;
    const body = document.createElement(renderAssistantMarkdown ? "div" : "pre");
    // This document is XHTML, where tagName retains lowercase `div`.  Testing
    // against the HTML-only uppercase spelling silently sent every completed
    // assistant reply through the raw-text branch.
    // Parse diagram protocols from the complete response, not its preview.
    const flowchart = renderAssistantMarkdown ? Flowchart?.parseFlowchart?.(displaySource) : null;
    const mapV2 = !flowchart && renderAssistantMarkdown ? LitMTrans.MindmapV2?.parse?.(displaySource) : null;
    const map = !flowchart && !mapV2 && renderAssistantMarkdown ? Mindmap?.parseMarkdownMindmap?.(displaySource) : null;
    if ((flowchart && !flowchart.error) || (mapV2 && !mapV2.error) || map) {
      collapsed = false;
      displayContent = displaySource;
    }
    if (flowchart && !flowchart.error) {
      body.className = "markdown-body chat-mindmap-body";
      Flowchart.renderFlowchart(body, flowchart, image => LitMTrans.DiagramViewer?.open?.({
        title: flowchart.title || "流程图",
        mode: "flowchart",
        diagram: flowchart,
        image,
        onAsk: askDiagramNode,
        onExport: saveDiagramImage,
        onError: error => toast(error.message || "导出图形失败", "error"),
        resolveEvidence,
        onLocate: locateEvidence
      }));
      bubble.appendChild(body);
    }
    else if (mapV2 && !mapV2.error) {
      body.className = "markdown-body chat-mindmap-body";
      const image = LitMTrans.MindmapV2.imageForMap(mapV2);
      const open = document.createElement("button"); open.type = "button"; open.className = "chat-diagram-image"; open.title = "打开交互思维导图";
      const preview = document.createElement("img"); preview.src = image.dataURL; preview.alt = `思维导图：${mapV2.title}`;
      open.appendChild(preview); open.addEventListener("click", () => LitMTrans.DiagramViewer?.open?.({
        title: mapV2.title,
        mode: "mindmap",
        diagram: mapV2,
        onAsk: askDiagramNode,
        onExport: saveDiagramImage,
        onError: error => toast(error.message || "导出图形失败", "error"),
        resolveEvidence,
        onLocate: locateEvidence
      }));
      body.appendChild(open);
      bubble.appendChild(body);
    }
    else if (map) {
      body.className = "markdown-body chat-mindmap-body";
      Mindmap.renderMindmap(body, map, openImagePreview);
      bubble.appendChild(body);
    }
    else if (renderAssistantMarkdown) {
      body.className = "markdown-body";
      // Go through the XHTML-safe insertion path used by the reader.  This
      // avoids a malformed model fragment making an entire completed reply
      // fall back to literal Markdown in Zotero's XHTML browser surface.
      renderMarkdownInto(
        body,
        imageCitationDisplayText(displayContent, message.citedImages),
        { normalizeEscapedTeX: true, repairBareTeX: true }
      );
      bubble.appendChild(body);
    }
    else if (streaming && !displayContent) {
      const loadingWrap = document.createElement("div");
      const hasReasoningText = Boolean(String(message.reasoning || "").trim());
      loadingWrap.className = `chat-loading-indicator${hasReasoningText ? " chat-thinking-indicator" : ""}`;
      const dots = document.createElement("span");
      dots.className = "chat-loading-dots";
      dots.innerHTML = '<span class="chat-loading-dot"></span><span class="chat-loading-dot"></span><span class="chat-loading-dot"></span>';
      const label = document.createElement("span");
      label.className = "chat-loading-text";
      label.textContent = hasReasoningText ? "正在思考并组织回答…" : "AI 正在响应…";
      loadingWrap.append(dots, label);
      bubble.appendChild(loadingWrap);
    }
    else {
      body.className = "chat-raw";
      body.textContent = displayContent;
      bubble.appendChild(body);
    }
    if (citedGallery) bubble.appendChild(citedGallery);
    const info = message.responseInfo;
    if (info?.provider === "openai" && Number.isFinite(info.reasoningTokens)) {
      const usage = document.createElement("div");
      usage.className = "chat-fold-note";
      usage.textContent = `推理消耗${info.reasoningTokens} Token`;
      bubble.appendChild(usage);
    }
    if (collapsed) {
      const note = document.createElement("div");
      note.className = "chat-fold-note";
      note.textContent = "……（内容已折叠，点击“展开”查看全文）";
      bubble.appendChild(note);
      bubble.addEventListener("click", event => {
        if (event.target.closest("button, a")) return;
        state.expandedMessageIDs.add(message.id);
        renderChat();
      });
    }
    // Keep message operations out of the reading line and at the bubble's
    // lower-left edge, where they do not compete with the content itself.
    if (!streaming || Boolean(displayContent)) bubble.appendChild(actions);
    if (reasoning) wrap.appendChild(reasoning);
    wrap.appendChild(bubble);
    return wrap;
  }

  function renderChat() {
    const container = els["chat-messages"];
    const shouldFollowLatest = state.chatFollowLatest || chatIsNearBottom(container);
    if (shouldFollowLatest) state.chatFollowLatest = true;
    container.replaceChildren();
    let messages = (state.currentSession?.messages || []).slice();
    if (state.pendingComposerSubmission?.text || state.pendingComposerSubmission?.images?.length || state.pendingComposerSubmission?.documents?.length) {
      const last = messages[messages.length - 1];
      const pendingText = String(state.pendingComposerSubmission.text || "").trim();
      if (!last || last.role !== "user" || String(last.content || "").trim() !== pendingText) {
        messages.push({
          id: "pending-user-submission",
          role: "user",
          content: pendingText,
          attachments: state.pendingComposerSubmission.images || [],
          documents: state.pendingComposerSubmission.documents || [],
          referenceQuotes: state.referenceQuotes || []
        });
      }
    }
    const isChatRunning = state.running.has("chat");
    const hasStreamingTurn = Boolean(state.streamingChatText || state.reasoning) || isChatRunning;
    if (!messages.length && !hasStreamingTurn) {
      const empty = document.createElement("div");
      empty.id = "chat-empty";
      empty.className = "chat-empty";
      empty.innerHTML = `<div class="empty-mark small">问</div><p>询问文献的方法、公式、结果和局限，也可以在阅读器中选中文字后发送到这里。</p>`;
      container.appendChild(empty);
    }
    else {
      let quoteOrdinal = 0;
      const streamNode = () => messageNode({
        id: state.streamingChatMessageID,
        role: "assistant",
        content: state.streamingChatText,
        reasoning: state.reasoning
      }, true, quoteOrdinal);
      for (let index = 0; index < messages.length; index++) {
        if (hasStreamingTurn && state.streamingChatInsertIndex === index) container.appendChild(streamNode());
        container.appendChild(messageNode(messages[index], false, quoteOrdinal));
        quoteOrdinal += Array.isArray(messages[index]?.referenceQuotes) ? messages[index].referenceQuotes.length : 0;
      }
      if (hasStreamingTurn && (state.streamingChatInsertIndex < 0 || state.streamingChatInsertIndex >= messages.length)) {
        container.appendChild(streamNode());
      }
    }
    if (shouldFollowLatest) requestAnimationFrame(() => {
      scrollChatToLatest();
      if (hasStreamingTurn) {
        for (const reasoning of container.querySelectorAll(".chat-reasoning.streaming pre")) {
          reasoning.scrollTop = reasoning.scrollHeight;
        }
      }
    });
    renderChatSessions();
    renderMessageNavigator();
  }

  // During streaming, update only the transient bubble. Re-render the complete
  // history once on chat-complete.
  function chatIsNearBottom(container = els["chat-messages"]) {
    return !container || container.scrollHeight - container.scrollTop - container.clientHeight < 80;
  }

  function scrollChatToLatest() {
    if (!state.chatFollowLatest) return;
    const container = els["chat-messages"];
    container.scrollTop = container.scrollHeight;
  }

  function updateStreamingChatDOM() {
    const container = els["chat-messages"];
    const stream = container.querySelector('[data-streaming-chat="true"]');
    if (!stream) {
      renderChat();
      return;
    }
    const reasoning = stream.querySelector(".chat-reasoning.streaming pre");
    if (state.reasoning && !reasoning) {
      // The first reasoning fragment needs its disclosure element created.
      renderChat();
      return;
    }
    if (reasoning) reasoning.textContent = state.reasoning;

    const output = stream.querySelector(".chat-raw");
    if (state.streamingChatText) {
      if (!output) {
        renderChat();
        return;
      }
      output.textContent = state.streamingChatText;
    }

    requestAnimationFrame(() => {
      scrollChatToLatest();
      if (reasoning) reasoning.scrollTop = reasoning.scrollHeight;
    });
  }

  function messageNavigatorSummary(message) {
    const text = String(message?.content || "").replace(/\s+/g, " ").trim();
    if (!text) return "（图片或附件消息）";
    const end = text.search(/[。！？!?\n]/);
    const summary = end >= 0 ? text.slice(0, end + 1) : text;
    return summary.length <= 48 ? summary : `${summary.slice(0, 47).trim()}…`;
  }

  function renderMessageNavigator() {
    const popup = els["chat-navigator-popup"];
    if (!popup) return;
    popup.replaceChildren();
    const messages = (state.currentSession?.messages || []).filter(message => message?.role === "user");
    const showNavigator = state.aiMode !== "web" && messages.length > 0;
    els["chat-navigator-button"].disabled = true;
    els["chat-navigator-button"].hidden = true;
    if (!showNavigator) {
      popup.hidden = true;
      return;
    }
    const heading = document.createElement("div");
    heading.className = "chat-navigator-heading";
    heading.textContent = "已发送的问题";
    popup.appendChild(heading);
    messages.forEach((message, index) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "chat-navigator-entry";
      button.textContent = `${index + 1}. ${messageNavigatorSummary(message)}`;
      button.title = messageNavigatorSummary(message);
      button.addEventListener("click", () => {
        const target = els["chat-messages"].querySelector(`[data-message-id="${CSS.escape(String(message.id || ""))}"]`);
        popup.hidden = true;
        target?.scrollIntoView({ behavior: "smooth", block: "center" });
      });
      popup.appendChild(button);
    });
  }

  function renderSystemMessages() {
    const list = els["system-messages-list"];
    list.replaceChildren();
    const visibleMessages = state.systemMessages.filter(item => !isDevelopmentProbeMessage(item.text));
    if (!visibleMessages.length) {
      const empty = document.createElement("p");
      empty.className = "system-message-empty";
      empty.textContent = "暂无消息。";
      list.appendChild(empty);
      return;
    }
    for (const item of visibleMessages) {
      const row = document.createElement("div");
      const kind = ["success", "warning", "error"].includes(item.kind) ? item.kind : "info";
      row.className = `system-message-row ${kind}`;
      const time = document.createElement("time");
      time.textContent = item.time;
      const badge = document.createElement("span");
      badge.className = "system-message-kind";
      badge.textContent = ({ success: "完成", warning: "提醒", error: "错误", info: "信息" })[kind];
      const text = document.createElement("span");
      text.className = "system-message-text";
      text.textContent = item.text;
      row.append(time, badge, text);
      list.appendChild(row);
    }
    requestAnimationFrame(() => { list.scrollTop = list.scrollHeight; });
  }

  async function showPersistentTranslationLogs() {
    try {
      const entries = await hostCall("translation-logs", { limit: 300 });
      const visibleTypes = new Set(["started", "completed", "warning", "error"]);
      const rows = (Array.isArray(entries) ? entries : []).filter(entry => visibleTypes.has(String(entry.type || ""))).map(entry => {
        const at = new Date(entry.at || Date.now());
        const time = Number.isNaN(at.getTime()) ? "" : at.toLocaleString();
        const type = String(entry.type || "");
        const kind = type === "completed" ? "success" : type === "error" ? "error" : type === "warning" ? "warning" : "info";
        return { at: at.getTime() || 0, time, kind, text: normalizeUserMessage(entry.text) };
      });
      // Keep warnings generated in the still-open page alongside the
      // persisted history; only the latter survives a tab reload.
      const merged = [...rows, ...state.systemMessages].sort((a, b) => a.at - b.at);
      state.systemMessages = merged.filter((item, index) => {
        const next = merged[index + 1];
        return !next || item.text !== next.text || item.kind !== next.kind || Math.abs(item.at - next.at) > 1000;
      }).slice(-300);
      renderTaskMessages();
      renderSystemMessages();
      renderAnnouncementsList();
      els["system-messages-dialog"].showModal();
    }
    catch (error) { toast(`无法读取翻译日志：${error.message}`, "error"); }
  }

  let currentAlertAnnouncement = null;
  const shownAlertNoticeIds = new Set();
  let activeStartupNotice = null;
  let startupNoticeGateClosed = false;

  async function triggerPluginUpdate(updateInfo = null) {
    const target = updateInfo || pendingUpdateInfo;
    if (target && target.version) {
      toast(`正在启动更新 (v${target.version})...`);
      try {
        await hostCall("apply-update", { updateInfo: target });
        toast(`已成功更新至 v${target.version}！`, "success");
        return true;
      } catch (error) {
        toast(`更新失败: ${error.message || error}`, "error");
        return false;
      }
    } else {
      toast("正在检查可用更新...", "info");
      try {
        const result = await hostCall("check-for-updates");
        if (result?.hasUpdate) {
          pendingUpdateInfo = result;
          toast(`发现新版本 v${result.version}，正在下载...`, "info");
          await hostCall("apply-update", { updateInfo: result });
          toast(`已成功更新至 v${result.version}！`, "success");
          return true;
        } else {
          toast("当前已是最新版本", "info");
          return false;
        }
      } catch (error) {
        toast(`检查更新失败: ${error.message || error}`, "error");
        return false;
      }
    }
  }

  function updateAnnouncementUI() {
    const unread = Number(state.announcements?.unreadCount || 0);
    if (els["system-messages-badge"]) {
      els["system-messages-badge"].hidden = unread <= 0;
    }

    if (!startupNoticeGateClosed || tableInteraction || document.querySelector("dialog[open]")) return;

    const modal = els["announcement-modal"];
    if (currentAlertAnnouncement || modal?.open) return;

    const pending = state.announcements?.pendingAlert;
    if (pending && pending.id && !shownAlertNoticeIds.has(pending.id)) {
      if (showAnnouncementAlert(pending)) {
        shownAlertNoticeIds.add(pending.id);
      }
    }
  }

  function openTokenGuide() {
    void hostCall("open-token-guide")
      .catch(error => toast(error.message || "无法打开令牌创建指南", "error"));
  }

  function renderWelcomeGuide(notice) {
    const title = els["welcome-guide-title"];
    const body = els["welcome-guide-body"];
    if (!body) return;
    if (title) title.textContent = notice.title || "欢迎使用LitMTrans";
    body.replaceChildren();
    for (const paragraph of Array.isArray(notice.paragraphs) ? notice.paragraphs : []) {
      const node = document.createElement("p");
      node.textContent = String(paragraph || "");
      if (node.textContent) body.appendChild(node);
    }
    const callout = document.createElement("div");
    callout.className = "startup-notice-callout";
    const calloutTitle = document.createElement("strong");
    calloutTitle.textContent = notice.calloutTitle || "开始使用";
    const calloutText = document.createElement("p");
    calloutText.textContent = notice.calloutText || "";
    callout.append(calloutTitle, calloutText);
    body.appendChild(callout);

    const tutorial = document.createElement("div");
    tutorial.className = "startup-notice-tutorial";
    const tutorialCopy = document.createElement("div");
    const tutorialTitle = document.createElement("strong");
    tutorialTitle.textContent = "第一次使用？";
    const tutorialHint = document.createElement("p");
    tutorialHint.textContent = "先查看新手教程，了解如何创建并配置MinerU令牌。";
    tutorialCopy.append(tutorialTitle, tutorialHint);
    const tutorialButton = document.createElement("button");
    tutorialButton.className = "button button-primary startup-notice-tutorial-button";
    tutorialButton.type = "button";
    tutorialButton.textContent = "查看新手教程";
    tutorialButton.addEventListener("click", openTokenGuide);
    tutorial.append(tutorialCopy, tutorialButton);
    body.appendChild(tutorial);
  }

  function renderReleaseNotes(notice) {
    const title = els["release-notes-title"];
    const subtitle = els["release-notes-subtitle"];
    const body = els["release-notes-body"];
    if (!body) return;
    if (title) title.textContent = notice.title || "本次更新";
    if (subtitle) subtitle.textContent = notice.date ? `版本 v${notice.version} · ${notice.date}` : `版本 v${notice.version}`;
    body.replaceChildren();
    const sections = Array.isArray(notice.sections) ? notice.sections : [{ version: notice.version, entries: notice.entries }];
    for (const section of sections) {
      if (sections.length > 1) {
        const heading = document.createElement("h3");
        heading.className = "startup-notice-version";
        heading.textContent = `v${section.version}`;
        body.appendChild(heading);
      }
      const list = document.createElement("ul");
      list.className = "startup-notice-list";
      for (const entry of Array.isArray(section.entries) ? section.entries : []) {
        const item = document.createElement("li");
        if (typeof entry === "string") {
          const mdMatch = entry.match(/^\s*(?:[-*]\s*)?(?:\*\*([^*]+)\*\*|__([^_]+)__)[：:]\s*(.*)$/);
          if (mdMatch) {
            const entryTitle = (mdMatch[1] || mdMatch[2] || "").trim();
            const detail = (mdMatch[3] || "").trim();
            const strong = document.createElement("strong");
            strong.textContent = entryTitle;
            item.appendChild(strong);
            if (detail) item.append(`：${detail}`);
          } else {
            item.textContent = entry;
          }
        }
        else {
          const entryTitle = String(entry?.title || "").trim();
          const detail = String(entry?.detail || "").trim();
          if (entryTitle) {
            const strong = document.createElement("strong");
            strong.textContent = entryTitle;
            item.appendChild(strong);
          }
          if (detail) item.append(`${entryTitle ? "：" : ""}${detail}`);
        }
        if (item.textContent) list.appendChild(item);
      }
      body.appendChild(list);
    }
  }

  function finishStartupNotice(options = {}) {
    const active = activeStartupNotice;
    if (!active) return;
    activeStartupNotice = null;
    active.dialog.close();
    if (options.openSettings) {
      void openSettingsDialog("setting-mineru-token")
        .then(() => {
          const settingsDialog = els["settings-dialog"];
          if (!settingsDialog?.open) {
            startupNoticeGateClosed = true;
            updateAnnouncementUI();
            return;
          }
          settingsDialog.addEventListener("close", () => {
            startupNoticeGateClosed = true;
            updateAnnouncementUI();
          }, { once: true });
        })
        .catch(error => {
          startupNoticeGateClosed = true;
          updateAnnouncementUI();
          toast(error.message || "无法打开设置", "error");
        });
      return;
    }
    startupNoticeGateClosed = true;
    updateAnnouncementUI();
  }

  function handleStartupNoticeClosed(dialog) {
    if (activeStartupNotice?.dialog !== dialog) return;
    activeStartupNotice = null;
    startupNoticeGateClosed = true;
    updateAnnouncementUI();
  }

  function showStartupNotice(notice) {
    if (!notice || !notice.type) {
      startupNoticeGateClosed = true;
      updateAnnouncementUI();
      return;
    }
    const isWelcome = notice.type === "welcome";
    const dialog = els[isWelcome ? "welcome-guide-dialog" : "release-notes-dialog"];
    if (!dialog) {
      startupNoticeGateClosed = true;
      updateAnnouncementUI();
      return;
    }
    if (isWelcome) renderWelcomeGuide(notice);
    else renderReleaseNotes(notice);
    try {
      dialog.showModal();
      activeStartupNotice = { dialog, notice };
      void hostCall("mark-startup-notice-seen", { version: notice.version }).catch(() => {});
    }
    catch (_) {
      startupNoticeGateClosed = true;
      updateAnnouncementUI();
    }
  }

  function showAnnouncementAlert(alertItem) {
    const modal = els["announcement-modal"];
    if (!alertItem || !modal || currentAlertAnnouncement || modal.open) return false;
    if (els["announcement-modal-title"]) els["announcement-modal-title"].textContent = alertItem.title || "重要系统通知";
    if (els["announcement-modal-date"]) els["announcement-modal-date"].textContent = alertItem.date || "";
    const levelMap = { alert: "重要提醒", warning: "注意", info: "通知" };
    if (els["announcement-modal-level"]) {
      els["announcement-modal-level"].textContent = levelMap[alertItem.level] || "重要提醒";
      els["announcement-modal-level"].className = `announcement-level-badge ${alertItem.level || "alert"}`;
    }
    if (els["announcement-modal-message"]) els["announcement-modal-message"].textContent = alertItem.message || "";

    if (alertItem.action && alertItem.action.text) {
      if (els["announcement-modal-action-button"]) {
        els["announcement-modal-action-button"].hidden = false;
        els["announcement-modal-action-button"].textContent = alertItem.action.text;
      }
    } else if (els["announcement-modal-action-button"]) {
      els["announcement-modal-action-button"].hidden = true;
    }
    if (els["announcement-modal-dismiss-button"]) {
      els["announcement-modal-dismiss-button"].textContent = alertItem.cancelText || "我知道了";
    }

    try {
      modal.showModal();
      currentAlertAnnouncement = alertItem;
      return true;
    } catch (_) {
      return false;
    }
  }

  async function dismissCurrentAnnouncementAlert() {
    const item = currentAlertAnnouncement;
    currentAlertAnnouncement = null;
    els["announcement-modal"]?.close();
    if (item?.id) {
      try {
        const res = await hostCall("dismiss-announcement", { id: item.id });
        if (res?.success && state.announcements?.history) {
          const target = state.announcements.history.find(entry => entry.id === item.id);
          if (target) target.isDismissed = true;
          state.announcements.unreadCount = Math.max(0, (state.announcements.unreadCount || 1) - 1);
          updateAnnouncementUI();
        }
      } catch (_) {}
    }
    updateAnnouncementUI();
  }

  async function handleAnnouncementAlertAction() {
    const item = currentAlertAnnouncement;
    currentAlertAnnouncement = null;
    els["announcement-modal"]?.close();
    if (!item?.action) return;

    if (item.action.type === "update") {
      // 只有更新成功时才标记为已读！更新失败保持未读，下次仍可提醒
      const success = await triggerPluginUpdate();
      if (success && item.id) {
        const res = await hostCall("dismiss-announcement", { id: item.id }).catch(() => null);
        if (res?.success && state.announcements?.history) {
          const target = state.announcements.history.find(entry => entry.id === item.id);
          if (target) target.isDismissed = true;
          state.announcements.unreadCount = Math.max(0, (state.announcements.unreadCount || 1) - 1);
        }
      }
    } else if (item.action.type === "url" && item.action.url) {
      const opened = await hostCall("open-external-url", { url: item.action.url })
        .catch(err => {
          toast(err.message || "无法打开链接", "error");
          return null;
        });
      if (opened?.opened && item.id) {
        const res = await hostCall("dismiss-announcement", { id: item.id }).catch(() => null);
        if (res?.success && state.announcements?.history) {
          const target = state.announcements.history.find(entry => entry.id === item.id);
          if (target) target.isDismissed = true;
          state.announcements.unreadCount = Math.max(0, (state.announcements.unreadCount || 1) - 1);
        }
      }
    } else if (item.action.type === "dismiss") {
      if (item.id) {
        await hostCall("dismiss-announcement", { id: item.id }).catch(() => {});
      }
    }
    updateAnnouncementUI();
  }

  function renderAnnouncementsList() {
    const list = els["announcements-list"];
    if (!list) return;
    list.replaceChildren();
    const history = Array.isArray(state.announcements?.history) ? state.announcements.history : [];
    if (!history.length) {
      const empty = document.createElement("p");
      empty.className = "system-message-empty";
      empty.textContent = "暂无系统公告。";
      list.appendChild(empty);
      return;
    }

    for (const item of history) {
      const card = document.createElement("div");
      card.className = "announcement-item";

      const top = document.createElement("div");
      top.className = "announcement-item-top";

      const title = document.createElement("div");
      title.className = "announcement-item-title";
      const badge = document.createElement("span");
      badge.className = `announcement-level-badge ${item.level || "info"}`;
      badge.textContent = ({ alert: "重要提醒", warning: "注意", info: "通知" })[item.level] || "通知";
      const titleSpan = document.createElement("span");
      titleSpan.textContent = item.title;
      title.append(badge, titleSpan);

      const date = document.createElement("time");
      date.className = "announcement-item-date";
      date.textContent = item.date || "";
      top.append(title, date);

      const msg = document.createElement("div");
      msg.className = "announcement-item-message";
      msg.textContent = item.message;

      const actions = document.createElement("div");
      actions.className = "announcement-item-actions";

      if (item.isDismissed) {
        const readText = document.createElement("span");
        readText.className = "announcement-status-text";
        readText.textContent = "已读";
        actions.appendChild(readText);
      } else if (!item.isApplicable) {
        const inactiveText = document.createElement("span");
        inactiveText.className = "announcement-status-text";
        inactiveText.textContent = "已失效";
        actions.appendChild(inactiveText);
      } else {
        const markReadBtn = document.createElement("button");
        markReadBtn.className = "link-button small";
        markReadBtn.type = "button";
        markReadBtn.textContent = "标为已读";
        markReadBtn.addEventListener("click", async () => {
          const res = await hostCall("dismiss-announcement", { id: item.id }).catch(() => null);
          if (res?.success) {
            item.isDismissed = true;
            state.announcements.unreadCount = Math.max(0, (state.announcements.unreadCount || 1) - 1);
            updateAnnouncementUI();
            renderAnnouncementsList();
          }
        });
        actions.appendChild(markReadBtn);
      }

      if (item.action && item.action.type === "update") {
        const actBtn = document.createElement("button");
        actBtn.className = "button small button-primary";
        actBtn.type = "button";
        actBtn.textContent = item.action.text || "立即更新";
        actBtn.addEventListener("click", async () => {
          els["system-messages-dialog"]?.close();
          const updateSuccess = await triggerPluginUpdate();
          if (updateSuccess && !item.isDismissed) {
            const res = await hostCall("dismiss-announcement", { id: item.id }).catch(() => null);
            if (res?.success) {
              item.isDismissed = true;
              state.announcements.unreadCount = Math.max(0, (state.announcements.unreadCount || 1) - 1);
              updateAnnouncementUI();
              renderAnnouncementsList();
            }
          }
        });
        actions.appendChild(actBtn);
      } else if (item.action && item.action.type === "url" && item.action.url) {
        const actBtn = document.createElement("button");
        actBtn.className = "button small";
        actBtn.type = "button";
        actBtn.textContent = item.action.text || "查看链接";
        actBtn.addEventListener("click", async () => {
          const opened = await hostCall("open-external-url", { url: item.action.url })
            .catch(err => {
              toast(err.message || "无法打开链接", "error");
              return null;
            });
          if (!opened?.opened || item.isDismissed) return;
          const res = await hostCall("dismiss-announcement", { id: item.id }).catch(() => null);
          if (res?.success) {
            item.isDismissed = true;
            state.announcements.unreadCount = Math.max(0, (state.announcements.unreadCount || 1) - 1);
            updateAnnouncementUI();
            renderAnnouncementsList();
          }
        });
        actions.appendChild(actBtn);
      } else if (item.action && item.action.type === "dismiss") {
        const actBtn = document.createElement("button");
        actBtn.className = "button small";
        actBtn.type = "button";
        actBtn.textContent = item.action.text || "知道了";
        actBtn.addEventListener("click", async () => {
          if (!item.isDismissed) {
            const res = await hostCall("dismiss-announcement", { id: item.id }).catch(() => null);
            if (res?.success) {
              item.isDismissed = true;
              state.announcements.unreadCount = Math.max(0, (state.announcements.unreadCount || 1) - 1);
              updateAnnouncementUI();
              renderAnnouncementsList();
            }
          }
        });
        actions.appendChild(actBtn);
      }

      card.append(top, msg, actions);
      list.appendChild(card);
    }
  }

  function exportToolbarPane() {
    // 两栏同时显示时，译文是工作台的主要产出；只有明确切到原文单栏
    // 时，顶部按钮才跟随用户导出原文。
    return state.readerView === "source" ? "source" : "translation";
  }

  function exportPaneLabel(pane) {
    return pane === "source" ? "原文" : "译文";
  }

  function exportActionLabel(pane, layout = state.mode === "layout") {
    return `导出${layout ? "排版" : ""}${exportPaneLabel(pane)}`;
  }

  function hasCurrentExportContent(layout, pane) {
    const target = pane === "source" ? "source" : "translation";
    if (layout) {
      if (target === "source") {
        return Boolean(state.data?.layout?.model?.pages?.length);
      }
      if (state.data?.layout?.nativePDF) return true;
      return Boolean(state.data?.layout?.model?.tableTranslationHash || state.data?.layout?.model?.imageTranslationHash || state.data?.layout?.model?.pages?.some(page =>
        (page.blocks || []).some(block => block.translatable && block.translatedText)
      ));
    }
    return target === "source"
      ? Boolean(state.data?.parsed?.markdown)
      : Boolean(state.data?.translation?.markdown);
  }

  function hasCurrentTranslationForExport(layout) {
    return hasCurrentExportContent(layout, "translation");
  }

  function layoutPDFExportIdentity() {
    const layoutIdentity = String(state.data?.layout?.meta?.identity || state.data?.layout?.meta?.sourceFingerprint || state.data?.layout?.model?.sourceFingerprint || "");
    const parseRevisionID = String(state.data?.parsed?.meta?.parseRevisionID || "");
    if (state.data?.layout?.nativePDF) return `${parseRevisionID}:${layoutIdentity}:pdf-${LAYOUT_PDF_EXPORT_REVISION}:native-${NATIVE_PDF_EXPORT_REVISION}:babeldoc-${U.hashString(state.data.layout.nativePDF.root)}`;
    const tables = state.settings?.translateTables === false ? "" : state.data?.layout?.model?.tableTranslationHash;
    const images = state.settings?.translateImages ? state.data?.layout?.model?.imageTranslationHash : "";
    const retranslationCount = Number(state.data?.layout?.meta?.retranslationCount || 0);
    const rev = retranslationCount > 0 ? `:rev-${retranslationCount}` : "";
    return layoutIdentity ? `${parseRevisionID ? `${parseRevisionID}:` : ""}${layoutIdentity}${tables ? `:tables-${tables}` : ""}${images ? `:images-${images}` : ""}${rev}:pdf-${LAYOUT_PDF_EXPORT_REVISION}` : "";
  }

  async function waitForLayoutPanePDFReady(pane = "translation") {
    const container = pane === "source" ? els["source-layout"] : els["translation-layout"];
    // Export is a consumer of the completed reader state, never a reason to
    // start another collision/size solve.  If a normal reader settle is
    // already running, wait for that exact promise; otherwise require its
    // completed result to still be visible and current.
    if (!container) return false;
    for (let attempt = 0; attempt < 6; attempt++) {
      const pending = container._litmtransSettlePromise;
      if (pending) await pending;
      if (!container.classList.contains("layout-fit-pending") && container.querySelector(".layout-page")) {
        await nextLayoutPaint();
        if (!container.classList.contains("layout-fit-pending") && container.querySelector(".layout-page")) return true;
      }
      await nextLayoutPaint();
    }
    return false;
  }

  async function waitForLayoutPDFReady() {
    return waitForLayoutPanePDFReady("translation");
  }

  async function ensureSourceLayoutExportPane() {
    const model = state.data?.layout?.model;
    if (!model?.pages?.length) throw new Error("排版原文尚未准备好，请先完成文献解析");
    const container = els["source-layout"];
    container.classList.add("layout-export-cache");
    container.hidden = false;
    const identity = `${layoutFitSnapshotKey("source")}|${model.pages.length}`;
    if (container.dataset.layoutExportIdentity !== identity || !container.querySelector(".layout-page")) {
      renderLayoutPane(container, els["source-scroll"], model, false);
      container.dataset.layoutExportIdentity = identity;
    }
    if (!await waitForLayoutPanePDFReady("source")) throw new Error("排版原文尚未完成排版，请稍后再试");
    return container;
  }

  async function ensureTranslationLayoutExportPane() {
    const model = state.data?.layout?.model;
    if (!model?.pages?.length) throw new Error("排版译文尚未准备好，请先完成排版翻译");
    const container = els["translation-layout"];
    const identity = `${layoutFitSnapshotKey("translation")}|${model.pages.length}`;
    if (container.dataset.layoutExportIdentity !== identity || !container.querySelector(".layout-page")) {
      renderLayoutPane(container, els["translation-scroll"], model, true);
      container.dataset.layoutExportIdentity = identity;
    }
    updateTableDisplay();
    if (!await waitForLayoutPanePDFReady("translation")) throw new Error("排版译文尚未完成排版，请稍后再试");
    return container;
  }

  function frozenPrintStyle(pages, paper) {
    const paperWidth = Math.max(1, Number(paper?.width || 1));
    const paperHeight = Math.max(1, Number(paper?.height || 1));
    // Firefox's silent print backend cannot reliably combine named @page
    // rules with `page:` on each child: it emits a blank continuation after
    // every named fragment. The native print settings set this same paper
    // size, so a single non-named page rule is both sufficient and stable.
    return `@page {size:${paperWidth}px ${paperHeight}px;margin:0}\n#litmtrans-layout-print-root{display:none}\n@media print {
      body[data-print-snapshot="layout"] > :not(#litmtrans-layout-print-root) { display:none !important; }
      #litmtrans-layout-print-root { display:block !important; margin:0; padding:0; }
      #litmtrans-layout-print-root .layout-print-page { position:relative; box-sizing:border-box; contain:layout paint; margin:0; overflow:hidden; break-inside:avoid; page-break-inside:avoid; break-after:page; page-break-after:always; }
      #litmtrans-layout-print-root .layout-print-page:last-child { break-after:auto; page-break-after:auto; }
      #litmtrans-layout-print-root .layout-page { zoom:1 !important; transform:none !important; box-shadow:none !important; }
    }`;
  }

  function clearFlowingTextForPrint(node) {
    // Inline KaTeX belongs to a flowing paragraph in the reader. Remove it
    // from that blanked clone and add one page-coordinate atom below; leaving
    // it in place creates a second, stale formula position beside frozen text.
    for (const formula of node.querySelectorAll(".layout-flow-stream .litmtrans-math, .layout-flow-stream .katex-display, .layout-flow-stream .katex, .layout-flow-stream mjx-container")) formula.remove();
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    const textNodes = [];
    let text;
    while ((text = walker.nextNode())) textNodes.push(text);
    for (const item of textNodes) {
      if (item.parentElement?.closest(".layout-formula, .katex, svg, canvas")) continue;
      item.textContent = "";
    }
  }

  function copyFrozenTextStyle(target, source, scale) {
    const style = getComputedStyle(source);
    const sourcePx = value => {
      const number = Number.parseFloat(value || "");
      return Number.isFinite(number) ? `${number / Math.max(1, scale)}px` : value;
    };
    Object.assign(target.style, {
      position: "absolute", display: "block", whiteSpace: "pre", margin: "0", padding: "0",
      fontFamily: style.fontFamily, fontSize: sourcePx(style.fontSize), fontWeight: style.fontWeight,
      fontStyle: style.fontStyle, fontStretch: style.fontStretch, lineHeight: sourcePx(style.lineHeight),
      letterSpacing: sourcePx(style.letterSpacing), wordSpacing: sourcePx(style.wordSpacing),
      color: style.color, textDecoration: style.textDecoration, textTransform: style.textTransform,
      fontKerning: style.fontKerning, fontFeatureSettings: style.fontFeatureSettings, direction: style.direction
    });
  }

  function printTextSegments(value) {
    const text = String(value || "");
    if (!text) return [];
    const pieces = [];
    let start = 0;
    const wordSegments = typeof Intl?.Segmenter === "function"
      ? [...new Intl.Segmenter("und", { granularity: "word" }).segment(text)]
      : [{ segment: text, index: 0 }];
    for (const part of wordSegments) {
      const segment = String(part.segment || "");
      const hasHan = /\p{Script=Han}/u.test(segment);
      if (hasHan) {
        for (const glyph of [...segment]) {
          pieces.push({ start, end: start + glyph.length });
          start += glyph.length;
        }
      }
      else {
        pieces.push({ start, end: start + segment.length });
        start += segment.length;
      }
    }
    return pieces.filter(part => part.end > part.start);
  }

  function appendFrozenTextFragments(sourcePage, printPage) {
    const pageRect = sourcePage.getBoundingClientRect();
    const sourceWidth = Math.max(1, Number(sourcePage.dataset.sourceWidth || sourcePage.offsetWidth || 1));
    const screenScale = Math.max(.001, pageRect.width / sourceWidth);
    const coordinateScale = Math.max(.001, layoutPageCoordinateScale(sourcePage));
    const walker = document.createTreeWalker(sourcePage, NodeFilter.SHOW_TEXT);
    const textNodes = [];
    let node;
    while ((node = walker.nextNode())) textNodes.push(node);
    const range = document.createRange();
    for (const textNode of textNodes) {
      const parent = textNode.parentElement;
      if (!parent || !textNode.textContent?.trim() || parent.closest(".layout-formula, .katex, svg, canvas, .layout-line-debug-box")) continue;
      if (sourcePage.classList.contains("has-pdf-bg") && parent.closest('[data-bg-redundant="1"]')) continue;
      for (const part of printTextSegments(textNode.textContent)) {
        range.setStart(textNode, part.start);
        range.setEnd(textNode, part.end);
        const rects = [...range.getClientRects()].filter(rect => rect.width > .05 && rect.height > .05);
        // A long Latin run that crosses a visual line is split only in this
        // exceptional case; ordinary words remain shaping runs.
        const segments = rects.length > 1
          ? [...textNode.textContent.slice(part.start, part.end)].map((glyph, index) => ({ start: part.start + index, end: part.start + index + glyph.length }))
          : [part];
        for (const segment of segments) {
          range.setStart(textNode, segment.start);
          range.setEnd(textNode, segment.end);
          for (const rect of [...range.getClientRects()].filter(item => item.width > .05 && item.height > .05)) {
            const link = parent.closest("a");
            const fragment = link ? document.createElement("a") : document.createElement("span");
            if (link?.href) fragment.href = link.href;
            fragment.textContent = textNode.textContent.slice(segment.start, segment.end);
            copyFrozenTextStyle(fragment, parent, coordinateScale);
            fragment.style.left = `${(rect.left - pageRect.left) / screenScale}px`;
            fragment.style.top = `${(rect.top - pageRect.top) / screenScale}px`;
            fragment.style.width = `${rect.width / screenScale}px`;
            fragment.style.height = `${rect.height / screenScale}px`;
            printPage.appendChild(fragment);
          }
        }
      }
    }
  }

  function appendFrozenKaTeXFragments(katexRoot, printPage, pageRect, screenScale, coordinateScale) {
    // KaTeX's outer box is not a paint snapshot. Its internal vlist and
    // baseline offsets are recomputed in Gecko's print context, which can move
    // the visible formula by an entire text line even when the outer box has
    // the correct page coordinates. Freeze the visible HTML glyph tree at the
    // same granularity as ordinary reader text instead.
    const svgNS = "http://www.w3.org/2000/svg";
    const pageWidth = Math.max(1, Number.parseFloat(printPage.style.width || "0") || printPage.offsetWidth || 1);
    const pageHeight = Math.max(1, Number.parseFloat(printPage.style.height || "0") || printPage.offsetHeight || 1);
    const layer = document.createElementNS(svgNS, "svg");
    layer.classList.add("layout-print-math-layer");
    layer.setAttribute("width", String(pageWidth));
    layer.setAttribute("height", String(pageHeight));
    layer.setAttribute("viewBox", `0 0 ${pageWidth} ${pageHeight}`);
    layer.setAttribute("aria-hidden", "true");
    Object.assign(layer.style, {
      position: "absolute", display: "block", left: "0", top: "0",
      width: `${pageWidth}px`, height: `${pageHeight}px`, overflow: "visible",
      pointerEvents: "none", zIndex: "5"
    });
    const sourcePx = value => {
      const number = Number.parseFloat(value || "");
      return Number.isFinite(number) ? `${number / Math.max(.001, coordinateScale)}px` : value;
    };
    const range = document.createRange();
    const walker = document.createTreeWalker(katexRoot, NodeFilter.SHOW_TEXT, {
      acceptNode(text) {
        if (!text.textContent) return NodeFilter.FILTER_REJECT;
        const parent = text.parentElement;
        if (!parent || parent.closest(".katex-mathml")) return NodeFilter.FILTER_REJECT;
        const style = getComputedStyle(parent);
        return style.display !== "none" && style.visibility !== "hidden" && style.opacity !== "0"
          ? NodeFilter.FILTER_ACCEPT
          : NodeFilter.FILTER_REJECT;
      }
    });
    let textNode;
    while ((textNode = walker.nextNode())) {
      const parent = textNode.parentElement;
      const marker = document.createElement("span");
      marker.setAttribute("aria-hidden", "true");
      marker.style.cssText = "display:inline-block;width:0;height:0;margin:0;padding:0;border:0;vertical-align:baseline;";
      parent.insertBefore(marker, textNode);
      const baseline = marker.getBoundingClientRect().top;
      marker.remove();
      range.selectNodeContents(textNode);
      const rects = [...range.getClientRects()].filter(rect => rect.width > .02 && rect.height > .02);
      const style = getComputedStyle(parent);
      for (const rect of rects) {
        const glyph = document.createElementNS(svgNS, "text");
        glyph.classList.add("layout-print-math-glyph");
        glyph.textContent = textNode.textContent;
        glyph.setAttribute("x", String((rect.left - pageRect.left) / screenScale));
        glyph.setAttribute("y", String((baseline - pageRect.top) / screenScale));
        glyph.setAttribute("dominant-baseline", "alphabetic");
        glyph.setAttribute("textLength", String(rect.width / screenScale));
        glyph.setAttribute("lengthAdjust", "spacingAndGlyphs");
        glyph.setAttribute("fill", style.color);
        glyph.style.fontFamily = style.fontFamily;
        glyph.style.fontSize = sourcePx(style.fontSize);
        glyph.style.fontWeight = style.fontWeight;
        glyph.style.fontStyle = style.fontStyle;
        glyph.style.fontStretch = style.fontStretch;
        glyph.style.fontKerning = style.fontKerning;
        glyph.style.fontFeatureSettings = style.fontFeatureSettings;
        glyph.style.letterSpacing = sourcePx(style.letterSpacing);
        glyph.style.wordSpacing = sourcePx(style.wordSpacing);
        glyph.style.opacity = style.opacity;
        layer.appendChild(glyph);
      }
    }

    // Fraction/radical rules and stretchy delimiters may be SVGs or empty
    // bordered spans, so they have no text Range to freeze. Preserve those as
    // independent vector/paint fragments at their measured visual boxes.
    const graphics = [...katexRoot.querySelectorAll(
      "svg, .frac-line, .sqrt-line, .overline-line, .underline-line, .rule"
    )].filter(node => !node.parentElement?.closest(
      "svg, .frac-line, .sqrt-line, .overline-line, .underline-line, .rule"
    ));
    for (const graphic of graphics) {
      const rect = graphic.getBoundingClientRect();
      if (rect.width <= .02 || rect.height <= .02) continue;
      const style = getComputedStyle(graphic);
      const left = (rect.left - pageRect.left) / screenScale;
      const top = (rect.top - pageRect.top) / screenScale;
      const width = rect.width / screenScale;
      const height = rect.height / screenScale;
      if (graphic.localName === "svg") {
        const clone = graphic.cloneNode(true);
        clone.classList.add("layout-print-math-graphic");
        clone.setAttribute("x", String(left));
        clone.setAttribute("y", String(top));
        clone.setAttribute("width", String(rect.width / screenScale));
        clone.setAttribute("height", String(rect.height / screenScale));
        layer.appendChild(clone);
        continue;
      }
      const bottomWidth = Number.parseFloat(style.borderBottomWidth || "0") || 0;
      const topWidth = Number.parseFloat(style.borderTopWidth || "0") || 0;
      const rule = document.createElementNS(svgNS, "line");
      rule.classList.add("layout-print-math-graphic");
      rule.setAttribute("x1", String(left));
      rule.setAttribute("x2", String(left + width));
      rule.setAttribute("y1", String(top + (bottomWidth > 0 ? height - bottomWidth / (2 * screenScale) : topWidth / (2 * screenScale))));
      rule.setAttribute("y2", rule.getAttribute("y1"));
      rule.setAttribute("stroke", bottomWidth > 0 ? style.borderBottomColor : (topWidth > 0 ? style.borderTopColor : style.color));
      rule.setAttribute("stroke-width", String(Math.max(.35, Math.max(bottomWidth, topWidth) / screenScale)));
      layer.appendChild(rule);
    }
    if (layer.childNodes.length) printPage.appendChild(layer);
  }

  function appendFrozenInlineAtoms(sourcePage, printPage) {
    const pageRect = sourcePage.getBoundingClientRect();
    const sourceWidth = Math.max(1, Number(sourcePage.dataset.sourceWidth || sourcePage.offsetWidth || 1));
    const screenScale = Math.max(.001, pageRect.width / sourceWidth);
    const coordinateScale = Math.max(.001, layoutPageCoordinateScale(sourcePage));
    const candidates = [...sourcePage.querySelectorAll(".layout-flow-stream .litmtrans-math, .layout-flow-stream .katex-display, .layout-flow-stream .katex, .layout-flow-stream mjx-container")]
      // A display formula owns its inner .katex node.  Freezing only that
      // inner node loses the full-line centering and the right-side equation
      // tag, which is why display equations drifted left in exported PDFs.
      .filter(atom => !(atom.classList.contains("katex") && atom.closest(".katex-display, .litmtrans-math")));
    for (const atom of candidates) {
      if (candidates.some(other => other !== atom && other.contains(atom))) continue;
      if (sourcePage.classList.contains("has-pdf-bg") && atom.closest('[data-bg-redundant="1"]')) continue;
      const rect = atom.getBoundingClientRect();
      if (rect.width <= .05 || rect.height <= .05) continue;
      const katexRoot = atom.classList.contains("katex") ? atom : atom.querySelector(".katex");
      const isDisplayMath = atom.classList.contains("katex-display")
        || atom.classList.contains("litmtrans-math-display")
        || Boolean(atom.closest(".layout-formula"))
        || Boolean(katexRoot?.closest(".katex-display"));
      if (katexRoot && !isDisplayMath) {
        appendFrozenKaTeXFragments(katexRoot, printPage, pageRect, screenScale, coordinateScale);
        continue;
      }
      const clone = atom.cloneNode(true);
      const style = getComputedStyle(atom);
      // Display equations own full-line alignment and equation-number layout,
      // so retain their wrapper while fixing it to the measured page box.
      const sourceLeft = (rect.left - pageRect.left) / screenScale;
      const sourceTop = (rect.top - pageRect.top) / screenScale;
      clone.style.position = "absolute";
      clone.style.display = "inline-block";
      clone.style.left = `${sourceLeft}px`;
      clone.style.top = `${sourceTop}px`;
      clone.style.width = `${rect.width / screenScale}px`;
      clone.style.height = "auto";
      clone.style.margin = "0";
      clone.style.transform = style.transform;
      clone.style.fontSize = `${Number.parseFloat(style.fontSize || "0") / coordinateScale}px`;
      const lineHeight = Number.parseFloat(style.lineHeight || "");
      if (Number.isFinite(lineHeight) && lineHeight > 0) clone.style.lineHeight = `${lineHeight / coordinateScale}px`;
      clone.style.verticalAlign = style.verticalAlign;
      clone.style.zIndex = "5";
      printPage.appendChild(clone);
    }
  }

  async function withFrozenLayoutPrintRoot(callback) {
    return withReaderPrintSnapshot(() => buildFrozenLayoutPrintRoot(callback));
  }

  async function withReaderPrintSnapshot(callback) {
    const previous = readerPrintSnapshotTask;
    let release;
    readerPrintSnapshotTask = new Promise(resolve => { release = resolve; });
    await previous;
    try { return await callback(); }
    finally { release(); }
  }

  async function buildFrozenLayoutPrintRoot(callback) {
    if (!await waitForLayoutPDFReady()) throw new Error("排版尚未完成，无法生成固定文本PDF");
    const source = els["translation-layout"];
    const pages = [...source.querySelectorAll(".layout-page")];
    if (!pages.length) throw new Error("没有可导出的排版页面");
    if (document.fonts?.ready) await document.fonts.ready;
    if (document.fonts?.load) await document.fonts.load('400 16px "LitMTrans Source Han Serif"');
    if (document.fonts?.check && !document.fonts.check('400 16px "LitMTrans Source Han Serif"')) throw new Error("排版字体未加载，已停止PDF导出");
    await prepareLayoutImagesForPrint();
    const root = document.createElement("main");
    root.id = "litmtrans-layout-print-root";
    const style = document.createElement("style");
    style.id = "litmtrans-layout-print-style";
    const paper = pages.reduce((size, page) => ({
      width: Math.max(size.width, Math.max(1, Number(page.dataset.sourceWidth || page.offsetWidth || 1))),
      height: Math.max(size.height, Math.max(1, Number(page.dataset.sourceHeight || page.offsetHeight || 1)))
    }), { width: 1, height: 1 });
    style.textContent = frozenPrintStyle(pages, paper);
    document.head.appendChild(style);
    const backgrounds = source._litmtransBgManager;
    try {
      for (const page of pages) {
        await backgrounds?.preparePageForPrint(page);
        const width = Math.max(1, Number(page.dataset.sourceWidth || page.offsetWidth || 1));
        const height = Math.max(1, Number(page.dataset.sourceHeight || page.offsetHeight || 1));
        const sheet = document.createElement("section");
        sheet.className = "layout-print-page";
        // Gecko can round a custom sheet a fraction of a CSS pixel short. The
        // page and its cloned paint root must use the *same* quantized height:
        // making only the outer sheet shorter turns every source page into a
        // one-pixel overflow continuation (16 pages became 32).
        const printedHeight = Math.max(1, height - 1);
        sheet.style.cssText = `width:${width}px;height:${printedHeight}px;`;
        const clone = page.cloneNode(true);
        clone.style.width = `${width}px`;
        clone.style.height = `${printedHeight}px`;
        clone.style.zoom = "1";
        clone.style.transform = "none";
        clearFlowingTextForPrint(clone);
        if (page.classList.contains("has-pdf-bg")) {
          clone.querySelectorAll('[data-bg-redundant="1"]').forEach(node => node.remove());
        }
        await copyLayoutCanvasPaint(page, clone);
        sheet.appendChild(clone);
        // 冻结文字和公式前暂用纸张配色，避免把夜间颜色写入导出副本。
        page.classList.add("layout-print-source");
        try {
          appendFrozenTextFragments(page, clone);
          appendFrozenInlineAtoms(page, clone);
        }
        finally { page.classList.remove("layout-print-source"); }
        root.appendChild(sheet);
        backgrounds?.releasePageAfterPrint(page);
      }
      document.body.appendChild(root);
      document.body.dataset.printSnapshot = "layout";
      const pageSizes = pages.map(page => ({
        width: Math.max(1, Number(page.dataset.sourceWidth || page.offsetWidth || 1)),
        height: Math.max(1, Number(page.dataset.sourceHeight || page.offsetHeight || 1))
      }));
      return await callback(pages.length, paper, pageSizes);
    }
    finally {
      delete document.body.dataset.printSnapshot;
      void syncReaderTheme();
      root.remove();
      style.remove();
      resumeLayoutImageMemoryManagement();
    }
  }

  function layoutPaintPrintStyle(paper, printScale) {
    const paperWidth = Math.max(1, Number(paper?.width || 1));
    const paperHeight = Math.max(1, Number(paper?.height || 1));
    // Keep the complete reader DOM in source-PDF coordinates. A paint-only
    // transform converts those point-like coordinates to the browser's 96dpi
    // print canvas, while the native paper uses the same physical dimensions.
    return `@page {size:${paperWidth}px ${paperHeight}px;margin:0}
    #litmtrans-layout-paint-print-root{display:none}
    @media screen {
      #litmtrans-layout-paint-print-root[data-measure-links] {
        display:block; position:fixed; top:0; left:0; width:${paperWidth}px; visibility:hidden; pointer-events:none;
      }
    }
    @media print {
      html, body { margin:0 !important; padding:0 !important; background:#fff !important; overflow:visible !important; }
      body[data-print-snapshot="layout-paint"] > :not(#litmtrans-layout-paint-print-root) { display:none !important; }
      #litmtrans-layout-paint-print-root { display:block !important; width:${paperWidth}px; margin:0; padding:0; }
      #litmtrans-layout-paint-print-root .layout-paint-print-page { position:relative; box-sizing:border-box; contain:layout paint; width:${paperWidth}px; margin:0; overflow:hidden; break-inside:avoid; page-break-inside:avoid; break-after:page; page-break-after:always; }
      #litmtrans-layout-paint-print-root .layout-paint-print-page:last-child { break-after:auto; page-break-after:auto; }
      #litmtrans-layout-paint-print-root .layout-page { zoom:1 !important; transform:scale(${printScale}) !important; transform-origin:top left !important; box-shadow:none !important; print-color-adjust:exact; }
      #litmtrans-layout-paint-print-root .layout-line-debug-box,
      #litmtrans-layout-paint-print-root .layout-image-ocr-debug-box,
      #litmtrans-layout-paint-print-root .layout-collision-debug-layer,
      #litmtrans-layout-paint-print-root .layout-awaiting-overlay { display:none !important; }
    }`;
  }

  async function copyLayoutCanvasPaint(sourcePage, printPage) {
    printPage.classList.remove("has-themed-pdf-bg");
    printPage.querySelectorAll(".reader-background-overlay, .reader-image-overlay").forEach(node => node.remove());
    const sourceCanvases = [...sourcePage.querySelectorAll("canvas:not(.reader-background-overlay):not(.reader-image-overlay)")];
    const printCanvases = [...printPage.querySelectorAll("canvas")];
    for (let index = 0; index < Math.min(sourceCanvases.length, printCanvases.length); index++) {
      const source = sourceCanvases[index];
      const target = printCanvases[index];
      if (source.classList.contains("layout-page-bg")) {
        if (!sourcePage.classList.contains("has-pdf-bg")) {
          target.remove();
          continue;
        }
        // 压缩原始背景交给浏览器按需解码，打印副本不再常驻一整页画布。
        const image = document.createElement("img");
        image.className = "layout-page-bg";
        image.setAttribute("aria-hidden", "true");
        image.alt = "";
        image.src = source.toDataURL("image/png");
        target.replaceWith(image);
        await image.decode();
        continue;
      }
      try {
        target.width = source.width;
        target.height = source.height;
        target.getContext("2d")?.drawImage(source, 0, 0);
      }
      catch (_) {}
    }
  }

  function layoutPrintLinks(root, paper) {
    const pages = [...root.querySelectorAll(".layout-paint-print-page > .layout-page")];
    const targets = new Map();
    const anchors = [];
    const positions = [];
    const mediaKinds = new Map(pages.flatMap(node =>
      [...node.querySelectorAll("a[data-layout-reference-target]")].flatMap(anchor => {
        const { layoutReferenceTarget, layoutReferenceKind } = anchor.dataset;
        return layoutReferenceKind === "figure" || layoutReferenceKind === "table" ? [[layoutReferenceTarget, layoutReferenceKind]] : [];
      })));
    for (const [page, node] of pages.entries()) {
      const bounds = node.getBoundingClientRect();
      const point = (x, y) => [(x - bounds.left) / paper.width, (y - bounds.top) / paper.height];
      const visible = element => !element.closest("[hidden], .layout-awaiting-overlay, .has-pdf-bg [data-bg-redundant='1']")
        && element.getClientRects().length;
      for (const element of node.querySelectorAll("[id], .type-title, .type-page_footnote, .type-footnote, .type-image_caption, .type-chart_caption, .type-table_caption")) {
        if (!visible(element)) continue;
        const { left, top, right, bottom } = element.getBoundingClientRect();
        const target = { page, point: point(left, top) };
        const kind = mediaKinds.get(element.id) || (element.matches(".type-table_caption") ? "table"
          : element.matches(".type-image_caption, .type-chart_caption") ? "figure" : "");
        if (kind && element.dataset.blockID) target.id = element.dataset.blockID;
        const media = kind && findLayoutMediaBlockForCaption(element, kind);
        if (media && visible(media)) {
          const box = media.getBoundingClientRect();
          target.region = [...point(Math.min(left, box.left), Math.min(top, box.top)),
            ...point(Math.max(right, box.right), Math.max(bottom, box.bottom))];
        }
        if (element.id) targets.set(element.id, target);
        if ((kind || element.matches(".type-title, .type-page_footnote, .type-footnote")) && element.dataset.blockID) {
          positions.push({ id: element.dataset.blockID, kind, ...target });
        }
      }
      for (const anchor of node.querySelectorAll("a[href]")) {
        if (!visible(anchor)) continue;
        const href = anchor.getAttribute("href");
        const targetID = anchor.dataset.layoutReferenceTarget || (href.startsWith("#") ? href.slice(1) : "");
        for (const { left, top, right, bottom, width, height } of anchor.getClientRects()) {
          if (width && height) anchors.push({ page, rect: [...point(left, top), ...point(right, bottom)], href, targetID });
        }
      }
    }
    const links = anchors.flatMap(({ page, rect, href, targetID }) => {
      const target = targets.get(targetID);
      if (target) return [{ page, rect, target }];
      return /^(?:https?:\/\/|mailto:|tel:|ftp:\/\/)/i.test(href) ? [{ page, rect, uri: href }] : [];
    });
    return { links, positions };
  }

  async function withLayoutPaintPrintRoot(callback, pane, includeLinks = false) {
    return withReaderPrintSnapshot(() => buildLayoutPaintPrintRoot(callback, pane, includeLinks));
  }

  async function buildLayoutPaintPrintRoot(callback, requestedPane, includeLinks) {
    const pane = requestedPane === "source" ? "source" : "translation";
    const source = pane === "source"
      ? await ensureSourceLayoutExportPane()
      : await ensureTranslationLayoutExportPane();
    if (pane !== "source" && !await waitForLayoutPanePDFReady(pane)) throw new Error("排版尚未完成，无法生成文本PDF");
    const renderVersion = String(source?.dataset.layoutRenderVersion || "");
    const pages = [...source.querySelectorAll(".layout-page")];
    if (!pages.length) throw new Error("没有可导出的排版页面");
    if (document.fonts?.ready) await document.fonts.ready;
    if (document.fonts?.load) await document.fonts.load('400 16px "LitMTrans Source Han Serif"');
    if (document.fonts?.check && !document.fonts.check('400 16px "LitMTrans Source Han Serif"')) throw new Error("排版字体未加载，已停止PDF导出");
    await prepareLayoutImagesForPrint();
    if (source.classList.contains("layout-fit-pending") || String(source.dataset.layoutRenderVersion || "") !== renderVersion) {
      resumeLayoutImageMemoryManagement();
      throw new Error("排版在PDF准备期间发生变化，请重试");
    }

    const printScale = 96 / 72;
    const pageSizes = pages.map(page => ({
      width: Math.max(1, Number(page.dataset.sourceWidth || page.offsetWidth || 1)),
      height: Math.max(1, Number(page.dataset.sourceHeight || page.offsetHeight || 1))
    }));
    const sourcePaper = pageSizes.reduce((size, page) => ({
      width: Math.max(size.width, page.width),
      height: Math.max(size.height, page.height)
    }), { width: 1, height: 1 });
    const printPaper = {
      width: sourcePaper.width * printScale,
      height: sourcePaper.height * printScale
    };
    const root = document.createElement("main");
    root.id = "litmtrans-layout-paint-print-root";
    const style = document.createElement("style");
    style.id = "litmtrans-layout-paint-print-style";
    style.textContent = layoutPaintPrintStyle(printPaper, printScale);
    document.head.appendChild(style);
    const backgrounds = source._litmtransBgManager;
    try {
      for (const [index, page] of pages.entries()) {
        await backgrounds?.preparePageForPrint(page);
        const { width, height } = pageSizes[index];
        const sheet = document.createElement("section");
        sheet.className = "layout-paint-print-page";
        // Match the Python/Qt exporter: the physical page and paint scale agree,
        // while the containing sheet stays one CSS pixel short to absorb printer
        // quantization without producing a blank continuation page.
        sheet.style.height = `${Math.max(1, printPaper.height - 1)}px`;
        const clone = page.cloneNode(true);
        clone.style.width = `${width}px`;
        clone.style.height = `${height}px`;
        clone.style.zoom = "1";
        clone.style.transform = `scale(${printScale})`;
        clone.style.transformOrigin = "top left";
        clone.querySelectorAll(".layout-line-debug-box, .layout-image-ocr-debug-box, .layout-collision-debug-layer, .layout-awaiting-overlay")
          .forEach(node => node.remove());
        await copyLayoutCanvasPaint(page, clone);
        sheet.appendChild(clone);
        root.appendChild(sheet);
        backgrounds?.releasePageAfterPrint(page);
      }
      document.body.appendChild(root);
      document.body.dataset.printSnapshot = "layout-paint";
      await nextLayoutPaint();
      await nextLayoutPaint();
      let navigation;
      if (includeLinks) {
        root.dataset.measureLinks = "1";
        try { navigation = layoutPrintLinks(root, printPaper); }
        finally { delete root.dataset.measureLinks; }
      }
      return await callback(pages.length, printPaper, navigation?.links, navigation?.positions);
    }
    finally {
      delete document.body.dataset.printSnapshot;
      void syncReaderTheme();
      root.remove();
      style.remove();
      resumeLayoutImageMemoryManagement();
      if (state.mode !== "layout") renderMode();
    }
  }

  function streamPrintStyle() {
    return `@media print {
      @page { size: A4 portrait; margin: 20mm 18mm 20mm 22mm; }
      html, body { width:auto !important; height:auto !important; overflow:visible !important; background:#fff !important; }
      body[data-print-snapshot="stream"] > :not(#litmtrans-stream-print-root) { display:none !important; }
      body[data-print-snapshot="stream"] > #litmtrans-stream-print-root {
        display:block !important; position:static !important; left:auto !important; top:auto !important;
        width:auto !important; min-height:0 !important; visibility:visible !important; overflow:visible !important;
      }
      body[data-print-snapshot="stream"] #litmtrans-stream-print-root .markdown-body {
        display:block !important; max-width:none !important; margin:0 !important; padding:0 !important;
        color:#111 !important; background:#fff !important; font-size:var(--reader-font-size) !important; line-height:1.72 !important;
      }
      body[data-print-snapshot="stream"] #litmtrans-stream-print-root .markdown-body > p {
        text-align:justify;
        text-indent:.8cm;
      }
      body[data-print-snapshot="stream"] #litmtrans-stream-print-root .markdown-body > p.caption-like {
        width:fit-content; max-width:100%; margin:.7em auto .25em; color:#333; font-size:.92em;
        font-weight:500; text-align:center; text-indent:0;
      }
      body[data-print-snapshot="stream"] #litmtrans-stream-print-root .markdown-body h1,
      body[data-print-snapshot="stream"] #litmtrans-stream-print-root .markdown-body h2,
      body[data-print-snapshot="stream"] #litmtrans-stream-print-root .markdown-body h3,
      body[data-print-snapshot="stream"] #litmtrans-stream-print-root .markdown-body h4,
      body[data-print-snapshot="stream"] #litmtrans-stream-print-root .markdown-body h5,
      body[data-print-snapshot="stream"] #litmtrans-stream-print-root .markdown-body h6 {
        break-after:avoid; page-break-after:avoid;
      }
      body[data-print-snapshot="stream"] #litmtrans-stream-print-root .markdown-body p,
      body[data-print-snapshot="stream"] #litmtrans-stream-print-root .markdown-body li,
      body[data-print-snapshot="stream"] #litmtrans-stream-print-root .markdown-body blockquote {
        orphans:3; widows:3;
      }
      body[data-print-snapshot="stream"] #litmtrans-stream-print-root .markdown-body figure,
      body[data-print-snapshot="stream"] #litmtrans-stream-print-root .markdown-body table,
      body[data-print-snapshot="stream"] #litmtrans-stream-print-root .markdown-body pre {
        break-inside:avoid; page-break-inside:avoid;
      }
      body[data-print-snapshot="stream"] #litmtrans-stream-print-root .markdown-body img {
        max-width:100% !important; max-height:88vh !important; object-fit:contain;
      }
    }`;
  }

  function waitForPrintImages(root) {
    const images = [...root.querySelectorAll("img")];
    return Promise.all(images.map(image => new Promise(resolve => {
      if (image.complete) {
        resolve();
        return;
      }
      let timer = 0;
      const done = () => {
        if (timer) clearTimeout(timer);
        image.removeEventListener("load", done);
        image.removeEventListener("error", done);
        resolve();
      };
      image.addEventListener("load", done, { once: true });
      image.addEventListener("error", done, { once: true });
      timer = setTimeout(done, 5000);
    })));
  }

  async function withStreamPrintRoot(pane, callback) {
    return withReaderPrintSnapshot(() => buildStreamPrintRoot(pane, callback));
  }

  async function buildStreamPrintRoot(pane, callback) {
    const sourceMarkdown = Markdown.repairEquationReferenceTranslation(
      "",
      String(state.data?.parsed?.markdown || "")
    );
    const markdown = pane === "source"
      ? sourceMarkdown
      : String(state.data?.translation?.markdown || "");
    if (!markdown.trim()) throw new Error(`当前没有可导出的${exportPaneLabel(pane)}`);

    const root = document.createElement("main");
    root.id = "litmtrans-stream-print-root";
    root.style.cssText = "position:absolute;left:-100000px;top:0;width:920px;min-height:1px;visibility:hidden;pointer-events:none;";
    const content = document.createElement("article");
    content.className = "markdown-body";
    root.appendChild(content);
    renderMarkdownInto(content, markdown, { imageLoading: "eager", parseProvider: state.data?.parsed?.meta?.parseProvider });
    linkifyStreamDocument(content, `stream-print-${pane}`);
    const style = document.createElement("style");
    style.id = "litmtrans-stream-print-style";
    style.textContent = streamPrintStyle();
    document.head.appendChild(style);
    document.body.appendChild(root);
    document.body.dataset.printSnapshot = "stream";
    document.body.dataset.printPane = pane;
    document.body.dataset.printLayout = "false";
    try {
      if (document.fonts?.ready) await document.fonts.ready;
      await waitForPrintImages(root);
      await nextLayoutPaint();
      await nextLayoutPaint();
      return await callback();
    }
    finally {
      delete document.body.dataset.printSnapshot;
      void syncReaderTheme();
      delete document.body.dataset.printPane;
      delete document.body.dataset.printLayout;
      root.remove();
      style.remove();
    }
  }

  // 隔离诊断使用正式导出快照和打印后端，不另造测试打印页面。
  window.__LitMTrans_DIAGNOSTIC_EXPORT__ = async (kind, label) => {
    if (!state.data?.developerDiagnosticsEnabled) throw new Error("隔离诊断未启用");
    const print = (expectedPages, layoutPaper) => hostCall("diagnostic-print-pdf", {
      kind, label, expectedPages, layoutPaper, layout: kind !== "stream" && kind !== "stream-source"
    }, { timeout: 120000 });
    if (kind === "layout") return withLayoutPaintPrintRoot(print);
    if (kind === "frozen") return withFrozenLayoutPrintRoot(print);
    if (kind === "stream" || kind === "stream-source") return withStreamPrintRoot(kind === "stream-source" ? "source" : "translation", () => print());
    throw new Error("未知的导出诊断类型");
  };
  window.__LitMTrans_DIAGNOSTIC_READER_MODE__ = mode => {
    if (!state.data?.developerDiagnosticsEnabled) throw new Error("隔离诊断未启用");
    if (mode === "stream" || mode === "layout") {
      state.mode = mode;
      renderMode();
    }
    return state.mode;
  };
  window.__LitMTrans_DIAGNOSTIC_THEME_STATE__ = () => {
    if (!state.data?.developerDiagnosticsEnabled) return { ready: false };
    const page = els["translation-layout"].querySelector(".layout-page");
    const style = page && getComputedStyle(page);
    return {
      ready: initializeCompleted, attachmentID: state.data?.item?.attachmentID,
      parsed: Boolean(state.data?.parsed?.markdown), complete: Boolean(state.data?.layout?.meta?.complete),
      running: [...state.running], error: lastActionError,
      fitPending: els["translation-layout"].classList.contains("layout-fit-pending"),
      rootPaper: document.documentElement.style.getPropertyValue("--reader-paper"),
      rootInk: document.documentElement.style.getPropertyValue("--reader-ink"),
      screen: matchMedia("screen").matches, print: matchMedia("print").matches,
      printSnapshot: document.body.dataset.printSnapshot || "",
      pageClass: page?.className, pageStyle: page?.getAttribute("style"),
      paper: style?.backgroundColor, ink: style?.color,
      layoutPaper: style?.getPropertyValue("--layout-paper"),
      status: els["status-chip"]?.textContent
    };
  };

  async function exportCurrentReaderPDF(pane = exportToolbarPane(), options = {}) {
    const target = pane === "source" ? "source" : "translation";
    const layout = options.layout === undefined ? state.mode === "layout" : Boolean(options.layout);
    if (exportBusy) return;
    if (state.running.size) {
      toast("当前任务完成后才能导出", "warning");
      return;
    }
    if (!hasCurrentExportContent(layout, target)) {
      toast(layout
        ? `当前没有可导出的${exportPaneLabel(target)}`
        : `当前没有可导出的${exportPaneLabel(target)}`, "warning");
      return;
    }
    exportBusy = true;
    updateOperationUI();
    try {
      let result;
      if (layout && target === "source") {
        result = await withLayoutPaintPrintRoot((expectedPages, layoutPaper) =>
          hostCall("export-pdf", { pane: target, layout: true, expectedPages, layoutPaper }),
          target
        );
      }
      else if (layout && state.data?.layout?.nativePDF) {
        result = await hostCall("export-pdf", { pane: target, layout: true });
      }
      else if (layout) {
        result = await withLayoutPaintPrintRoot((expectedPages, layoutPaper) =>
          hostCall("export-pdf", { pane, layout: true, expectedPages, layoutPaper })
        );
      }
      else {
        // 流式导出只使用完整持久化Markdown构造独立打印快照，不读取当前滚动区。
        result = await withStreamPrintRoot(target, () =>
          hostCall("export-pdf", { pane: target, layout: false })
        );
      }
      if (!result?.cancelled) {
        recordSystemMessage(`PDF已导出：${result.path}`);
        toast("PDF已导出");
      }
    }
    catch (error) {
      toast(error.message, "error");
    }
    finally {
      exportBusy = false;
      updateOperationUI();
    }
  }

  async function exportStreamMarkdown(pane) {
    const target = pane === "source" ? "source" : "translation";
    const markdown = target === "source"
      ? String(state.data?.parsed?.markdown || "")
      : String(state.data?.translation?.markdown || "");
    if (!markdown.trim()) {
      toast(`当前没有可导出的${exportPaneLabel(target)}`, "warning");
      return;
    }
    if (exportBusy) return;
    if (state.running.size) {
      toast("当前任务完成后才能导出", "warning");
      return;
    }
    exportBusy = true;
    updateOperationUI();
    try {
      const result = await hostCall("export-stream-markdown", { pane: target });
      if (!result?.cancelled) {
        const missing = Number(result?.missingCount || 0);
        const message = missing > 0
          ? `Markdown和图片已导出，${missing}张图片未找到`
          : (Number(result?.assetCount || 0) > 0 ? "Markdown和图片已导出" : "Markdown已导出");
        recordSystemMessage(`${message}：${result.path}`);
        toast(message, missing > 0 ? "warning" : undefined);
      }
    }
    catch (error) {
      toast(error.message, "error");
    }
    finally {
      exportBusy = false;
      updateOperationUI();
    }
  }

  const EXPORT_HELP_TEXT = Object.freeze({
    "layout-translation": "导出的pdf的字号基于界面当前的显示效果，如果手动调整过字号，导出的是调整后的当前字号",
    "layout-comparison": "导出的pdf的字号基于界面当前的显示效果，如果手动调整过字号，导出的是调整后的当前字号",
    "layout-source": "导出的pdf原文是经过解析后的排版原文，扫描版pdf会变成文字可识别的pdf"
  });

  function fallbackExportCapabilities() {
    const fileName = String(state.data?.item?.fileName || "");
    const extension = fileName.includes(".") ? fileName.slice(fileName.lastIndexOf(".")).toLowerCase() : "";
    const imageCount = Array.isArray(state.data?.parsed?.imageMap)
      ? state.data.parsed.imageMap.filter(record => !record?.warning).length
      : 0;
    return {
      originalPDF: extension === ".pdf",
      originalCAJ: Boolean(state.data?.item?.isCAJ),
      pdfPages: extension === ".pdf" || Boolean(state.data?.item?.isCAJ),
      streamSource: Boolean(state.data?.parsed?.markdown),
      streamTranslation: Boolean(state.data?.translation?.markdown),
      imageCount,
      title: state.data?.item?.title || ""
    };
  }

  function exportOptionDefinitions(capabilities = fallbackExportCapabilities()) {
    const available = capabilities || fallbackExportCapabilities();
    const supportsStream = state.data?.capabilities?.supportsStreamReader !== false;
    return [
      {
        kind: "layout-translation",
        label: "排版译文（当前字体）",
        meta: "PDF",
        help: EXPORT_HELP_TEXT["layout-translation"],
        available: hasCurrentExportContent(true, "translation")
      },
      {
        kind: "layout-comparison",
        label: "排版对照版（当前字体）",
        meta: "PDF",
        help: EXPORT_HELP_TEXT["layout-comparison"],
        available: Boolean(available.pdfPages) && hasCurrentExportContent(true, "translation")
      },
      {
        kind: "layout-source",
        label: "排版原文（解析结果）",
        meta: "PDF",
        help: EXPORT_HELP_TEXT["layout-source"],
        available: hasCurrentExportContent(true, "source")
      },
      {
        kind: "original-pdf",
        label: "原始文件",
        meta: "PDF",
        available: Boolean(available.originalPDF)
      },
      {
        kind: "original-caj",
        label: "原始CAJ文件",
        meta: "CAJ",
        available: Boolean(available.originalCAJ)
      },
      {
        kind: "stream-source",
        label: "流式原文",
        meta: "PDF",
        available: supportsStream && Boolean(available.streamSource || state.data?.parsed?.markdown)
      },
      {
        kind: "stream-source-markdown",
        label: "流式原文",
        meta: "Markdown + 图片",
        available: supportsStream && Boolean(available.streamSource || state.data?.parsed?.markdown)
      },
      {
        kind: "stream-translation",
        label: "流式译文",
        meta: "PDF",
        available: supportsStream && Boolean(available.streamTranslation || state.data?.translation?.markdown)
      },
      {
        kind: "stream-translation-markdown",
        label: "流式译文",
        meta: "Markdown + 图片",
        available: supportsStream && Boolean(available.streamTranslation || state.data?.translation?.markdown)
      },
      {
        kind: "images",
        label: "文献图片",
        meta: "图片文件",
        available: Number(available.imageCount || 0) > 0
      },
      {
        kind: "pdf-pages",
        label: "文献转图片",
        meta: "PNG · 300 DPI",
        available: Boolean(available.pdfPages)
      }
    ].filter(option => option.available);
  }

  function setExportDialogSelection(kind) {
    state.exportSelectedKind = String(kind || "");
    els["export-dialog-confirm"].disabled = !state.exportSelectedKind;
    for (const input of els["export-option-list"].querySelectorAll('input[type="radio"]')) {
      input.checked = input.value === state.exportSelectedKind;
      input.closest(".export-option")?.classList.toggle("selected", input.checked);
    }
  }

  function toggleExportHelp(button, visible) {
    const explanation = button.closest(".export-option")?.querySelector(".export-option-explanation");
    if (!explanation) return;
    const next = visible === undefined ? button.getAttribute("aria-expanded") !== "true" : Boolean(visible);
    button.setAttribute("aria-expanded", String(next));
    explanation.hidden = !next;
  }

  function renderExportOptions(capabilities, loading = false) {
    const list = els["export-option-list"];
    list.replaceChildren();
    if (loading) {
      const hint = document.createElement("p");
      hint.className = "export-loading-hint";
      hint.textContent = "正在检查可导出的文件…";
      list.appendChild(hint);
      els["export-empty"].hidden = true;
      els["export-dialog-confirm"].disabled = true;
      return;
    }
    const options = exportOptionDefinitions(capabilities);
    els["export-empty"].hidden = options.length > 0;
    if (!options.length) {
      state.exportSelectedKind = "";
      els["export-dialog-confirm"].disabled = true;
      return;
    }
    const selected = options.some(option => option.kind === state.exportSelectedKind)
      ? state.exportSelectedKind
      : options[0].kind;
    for (const option of options) {
      const row = document.createElement("div");
      row.className = "export-option";
      row.addEventListener("click", event => {
        if (event.target.closest(".export-option-help")) return;
        setExportDialogSelection(option.kind);
      });

      const input = document.createElement("input");
      input.type = "radio";
      input.name = "export-object";
      input.value = option.kind;
      input.checked = option.kind === selected;
      input.setAttribute("aria-label", option.label);
      input.addEventListener("change", () => setExportDialogSelection(option.kind));

      const label = document.createElement("label");
      label.className = "export-option-label";
      const title = document.createElement("span");
      title.className = "export-option-title";
      title.textContent = option.label;
      label.appendChild(title);
      if (option.meta) {
        const meta = document.createElement("span");
        meta.className = "export-option-meta";
        meta.textContent = option.meta;
        label.appendChild(meta);
      }

      row.append(input, label);
      if (option.help) {
        const help = document.createElement("button");
        help.className = "export-option-help";
        help.type = "button";
        help.textContent = "?";
        help.title = option.help;
        help.setAttribute("aria-label", `${option.label}说明`);
        help.setAttribute("aria-expanded", "false");
        help.addEventListener("mouseenter", () => toggleExportHelp(help, true));
        help.addEventListener("mouseleave", () => {
          if (help.dataset.pinned !== "true") toggleExportHelp(help, false);
        });
        help.addEventListener("focus", () => toggleExportHelp(help, true));
        help.addEventListener("blur", () => {
          if (help.dataset.pinned !== "true") toggleExportHelp(help, false);
        });
        help.addEventListener("click", event => {
          event.preventDefault();
          event.stopPropagation();
          const next = help.dataset.pinned !== "true";
          help.dataset.pinned = String(next);
          toggleExportHelp(help, next);
        });
        row.appendChild(help);
        const explanation = document.createElement("p");
        explanation.className = "export-option-explanation";
        explanation.hidden = true;
        explanation.textContent = option.help;
        row.appendChild(explanation);
      }
      list.appendChild(row);
    }
    setExportDialogSelection(selected);
  }

  async function openExportDialog() {
    if (state.running.size || exportBusy || els["export-dialog"].open) return;
    state.exportSelectedKind = "";
    renderExportOptions(null, true);
    els["export-dialog"].showModal();
    try {
      state.exportCapabilities = await hostCall("export-capabilities", {}, { timeout: 12000 });
    }
    catch (_) {
      state.exportCapabilities = fallbackExportCapabilities();
    }
    if (els["export-dialog"].open) renderExportOptions(state.exportCapabilities);
  }

  async function exportLayoutComparisonPDF() {
    if (exportBusy) return;
    if (!hasCurrentExportContent(true, "translation")) {
      toast("当前没有可导出的排版译文", "warning");
      return;
    }
    exportBusy = true;
    updateOperationUI();
    try {
      const targetLanguage = state.data?.layout?.meta?.targetLanguage;
      const result = state.data?.layout?.nativePDF ? await hostCall("export-layout-comparison-pdf", { targetLanguage })
        : await withLayoutPaintPrintRoot((expectedPages, layoutPaper, pdfLinks, pdfPositions) =>
          hostCall("export-layout-comparison-pdf", { expectedPages, layoutPaper, pdfLinks, pdfPositions, targetLanguage }),
          "translation", true
      );
      if (!result?.cancelled) {
        recordSystemMessage(`PDF已导出：${result.path}`);
        toast("PDF已导出");
      }
    }
    catch (error) {
      toast(error.message, "error");
    }
    finally {
      exportBusy = false;
      updateOperationUI();
    }
  }

  async function runSelectedExport() {
    const kind = state.exportSelectedKind;
    if (!kind) return;
    els["export-dialog"].close();
    if (kind === "layout-translation") {
      await exportCurrentReaderPDF("translation", { layout: true });
      return;
    }
    if (kind === "layout-comparison") {
      await exportLayoutComparisonPDF();
      return;
    }
    if (kind === "layout-source") {
      await exportCurrentReaderPDF("source", { layout: true });
      return;
    }
    if (kind === "stream-source") {
      await exportCurrentReaderPDF("source", { layout: false });
      return;
    }
    if (kind === "stream-source-markdown") {
      await exportStreamMarkdown("source");
      return;
    }
    if (kind === "stream-translation") {
      await exportCurrentReaderPDF("translation", { layout: false });
      return;
    }
    if (kind === "stream-translation-markdown") {
      await exportStreamMarkdown("translation");
      return;
    }

    const requests = {
      "original-pdf": ["export-original-file", { kind: "pdf" }, "原始文件已导出"],
      "original-caj": ["export-original-file", { kind: "caj" }, "原始CAJ文件已导出"],
      "images": ["export-document-images", {}, "文献图片已导出"],
      "pdf-pages": ["export-pdf-pages", {}, "文献页面图已导出"]
    };
    const request = requests[kind];
    if (!request || exportBusy) return;
    exportBusy = true;
    updateOperationUI();
    try {
      const result = await hostCall(request[0], request[1]);
      if (!result?.cancelled) {
        recordSystemMessage(`${request[2]}：${result.path || "已保存"}`);
        toast(request[2]);
      }
    }
    catch (error) {
      toast(error.message, "error");
    }
    finally {
      exportBusy = false;
      updateOperationUI();
    }
  }

  async function createLayoutPDFAttachmentsAfterTranslation(documentKey, layoutIdentity) {
    if (!hasCurrentTranslationForExport(true)) return null;
    const targetLanguage = state.data?.layout?.meta?.targetLanguage || state.settings?.targetLanguage;
    const isCurrent = () => documentKey === tableDocumentKey() && state.data?.layout?.meta?.complete
      && state.layoutPDFGenerationKey === `${documentKey}:${layoutIdentity}` && layoutIdentity === layoutPDFExportIdentity();
    if (!await waitForTableDecisionSlot(documentKey) || !isCurrent()) return null;
    const { hasExisting } = await hostCall("layout-pdf-attachment-status", { targetLanguage });
    if (!isCurrent()) return null;
    if (hasExisting) {
      if (!await waitForTableDecisionSlot(documentKey) || !isCurrent()) return null;
      const pages = state.data.layout.model.pages.length;
      const previousRevision = Number(state.data.item?.layoutPDFIdentity?.match(/:pdf-(\d+)\b/)?.[1]);
      const reason = previousRevision < LAYOUT_PDF_EXPORT_REVISION ? "新版本已优化译文排版。" : "";
      const accepted = await tableDecision(`${reason}是否更新已挂载的译文PDF和对照PDF？\n本文共${pages}页，重新生成可能需要一些时间。`, {
        title: "更新PDF附件", yesLabel: "立即更新", noLabel: "暂不更新",
      });
      if (!isCurrent()) return null;
      if (!accepted) return { declined: true };
    }
    const nativePDF = state.data?.layout?.nativePDF;
    state.layoutPDFAttachmentStatus = hasExisting ? "正在更新PDF附件…" : nativePDF ? "正在挂载PDF附件…" : "正在生成PDF附件…";
    renderDocumentStatus();
    try {
      // 先让状态显示出来，再准备打印页面和写入附件。
      await nextLayoutPaint();
      await nextLayoutPaint();
      if (!isCurrent()) return null;
      const parseRevisionID = state.data?.parsed?.meta?.parseRevisionID || "";
      const replaceExisting = hasExisting;
      if (nativePDF) {
        return await hostCall("create-layout-pdf-attachments", { layoutIdentity, parseRevisionID, targetLanguage, replaceExisting });
      }
      const needsExportPane = replaceExisting && (state.mode !== "layout" || state.readerView === "source");
      const previousMode = state.mode, previousView = state.readerView;
      try {
        if (needsExportPane) {
          state.mode = "layout";
          state.readerView = "both";
          renderMode();
          await ensureTranslationLayoutExportPane();
        }
        if (!await waitForLayoutPDFReady()) return null;
        if (!await waitForTableDecisionSlot(documentKey) || !isCurrent() || tablePreferenceSaving) return null;
        exportBusy = true;
        updateOperationUI();
        try {
          return await withLayoutPaintPrintRoot((expectedPages, layoutPaper, pdfLinks, pdfPositions) =>
            (isCurrent() ? hostCall("create-layout-pdf-attachments", { layoutIdentity, parseRevisionID, targetLanguage, expectedPages, layoutPaper, pdfLinks, pdfPositions, replaceExisting }) : null),
            "translation", true
          );
        } finally {
          exportBusy = false;
          updateOperationUI();
        }
      } finally {
        if (needsExportPane && documentKey === tableDocumentKey()) {
          state.mode = previousMode;
          state.readerView = previousView;
          renderMode();
        }
      }
    } finally {
      state.layoutPDFAttachmentStatus = "";
      renderDocumentStatus();
    }
  }

  function queueLayoutPDFAttachmentsAfterFinalPublication() {
    const layout = state.data?.layout;
    if (!layout?.meta?.complete || layout.canRegenerateNativePDF) return;
    if (state.data?.parsed?.meta?.parseProvider === "babeldoc" && !layout.nativePDF) return;
    const documentKey = tableDocumentKey();
    if (!layout.nativePDF && (tableOpenResolved !== documentKey || imageOpenResolved !== documentKey)) return;
    const layoutIdentity = layoutPDFExportIdentity();
    if (!layout.model?.pages?.length || !layoutIdentity || state.data.item?.layoutPDFIdentity === layoutIdentity) return;
    const key = `${documentKey}:${layoutIdentity}`;
    const declinedVersions = state.declinedLayoutPDFVersions ||= new Set();
    if (state.layoutPDFGenerationKey === key || declinedVersions.has(key)) return;
    state.layoutPDFGenerationKey = key;
    // 首次打开时先处理表格和图片显示，再按最终版本询问一次。
    tableDecisionQueue = tableDecisionQueue.then(async () => {
      if (state.layoutPDFGenerationKey !== key) return;
      try {
        const attachments = await createLayoutPDFAttachmentsAfterTranslation(documentKey, layoutIdentity);
        if (state.layoutPDFGenerationKey !== key) return;
        if (attachments?.declined) {
          declinedVersions.add(key);
          return;
        }
        if (!attachments || attachments.cancelled) {
          state.layoutPDFGenerationKey = "";
          return;
        }
        if (documentKey !== tableDocumentKey() || layoutIdentity !== layoutPDFExportIdentity()) return;
        state.data.item.layoutPDFIdentity = layoutIdentity;
        state.data.item.tablePDFPending = false;
        state.data.item.imagePDFPending = false;
        // 缓存预览与附件入库并行完成。仅在同一版本的首次预览失败后改用新附件。
        const preview = state.data.layout.nativePDF && translatedPDF;
        if (attachments.translationAttachmentID && preview && preview.url === state.data.layout.nativePDF?.url) {
          void preview.promise.then(() => {
            if (translatedPDF !== preview || preview.available || preview.url !== state.data?.layout?.nativePDF?.url) return;
            translatedPDF = null;
            renderReaderView();
          });
        }
        addLog(`已在文献条目下生成PDF附件：${attachments.translationTitle}、${attachments.comparisonTitle}`);
        toast("译文和对照PDF附件已保存", "success");
      } catch (error) {
        if (state.layoutPDFGenerationKey !== key) return;
        state.layoutPDFGenerationKey = "";
        const message = `PDF附件生成失败：${error.message || error}`;
        addLog(message, "error");
        toast(message, "warning");
      }
    });
  }

  function tableDocumentKey() {
    return `${state.data?.item?.documentID || ""}|${state.settings?.targetLanguage || ""}`;
  }

  async function waitForTableDecisionSlot(key) {
    while (key === tableDocumentKey() && (!startupNoticeGateClosed || document.hidden
      || document.querySelector("dialog[open]") || state.running.size || exportBusy || document.body.dataset.printSnapshot)) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return key === tableDocumentKey();
  }

  function tableDecision(message, { manual = false, title = "翻译表格", yesLabel = "是", noLabel = "否", manualLabel = "手动翻译",
    yesValue = true, noValue = false, manualValue = "manual", cancelValue = false } = {}) {
    const dialog = $("table-decision-dialog");
    $("table-decision-title").textContent = title;
    $("table-decision-message").textContent = message;
    $("table-decision-yes").textContent = yesLabel;
    $("table-decision-no").textContent = noLabel;
    $("table-decision-manual").textContent = manualLabel;
    $("table-decision-manual").hidden = !manual;
    return new Promise(resolve => {
      let accepted = cancelValue;
      const yes = () => { accepted = yesValue; dialog.close(); };
      const no = () => { accepted = noValue; dialog.close(); };
      const byHand = () => { accepted = manualValue; dialog.close(); };
      const close = () => {
        $("table-decision-yes").removeEventListener("click", yes);
        $("table-decision-no").removeEventListener("click", no);
        $("table-decision-manual").removeEventListener("click", byHand);
        dialog.removeEventListener("close", close);
        $("table-decision-yes").textContent = "是";
        $("table-decision-no").textContent = "否";
        $("table-decision-manual").textContent = "手动翻译";
        resolve(accepted);
      };
      $("table-decision-yes").addEventListener("click", yes);
      $("table-decision-no").addEventListener("click", no);
      $("table-decision-manual").addEventListener("click", byHand);
      dialog.addEventListener("close", close);
      dialog.showModal();
    });
  }

  function queueTableTask(action) {
    const key = tableDocumentKey();
    tableDecisionQueue = tableDecisionQueue.then(async () => {
      if (!await waitForTableDecisionSlot(key)) return;
      tableInteraction = true;
      updateOperationUI();
      try { await action(key); }
      catch (error) { if (!error.cancelled) toast(error.message || String(error), "error"); }
      finally {
        tableInteraction = false;
        updateOperationUI();
        updateAnnouncementUI();
      }
    });
    return tableDecisionQueue;
  }

  async function rememberTableDisplay(enabled, changed, status) {
    status ||= await hostCall("table-translation-status");
    const result = await hostCall("set-table-display", { enabled, changed, hasPDF: status.hasPDF });
    state.data.item.layoutTableDisplay = enabled;
    state.data.item.tablePDFPending = Boolean(result.tablePDFPending);
  }

  function queueTableOpenCheck() {
    const key = tableDocumentKey();
    if (tableOpenChecked === key) return;
    tableOpenChecked = key;
    queueTableTask(async current => {
      try {
        if (!state.data?.parsed?.hasLayout || state.data?.capabilities?.supportsTableHTML === false) return;
        const status = await hostCall("table-translation-status");
        const revision = tablePreferenceRevision;
        let enabled = state.settings?.translateTables !== false;
        const previous = status.previousDisplay ?? status.available;
        if (!enabled && previous && status.available) {
          if (!await waitForTableDecisionSlot(current)) return;
          enabled = await tableDecision("这篇文献此前启用了翻译表格，当前全局设置为不翻译。是否重新勾选“翻译表格”？此选择会修改全局设置。选择否将显示原表图片。");
          if (revision !== tablePreferenceRevision) return;
          if (enabled) {
            await hostCall("set-table-preference", { enabled: true });
            state.settings.translateTables = true;
          }
        }
        els["translate-tables-check"].checked = enabled;
        const changed = Boolean(status.available && previous !== enabled);
        await rememberTableDisplay(enabled, changed, status);
        updateTableDisplay();
      } finally {
        if (current === tableDocumentKey()) tableOpenResolved = current;
      }
    }).then(() => {
      if (key === tableDocumentKey() && tableOpenResolved === key && state.data?.layout?.meta?.complete) {
        queueLayoutPDFAttachmentsAfterFinalPublication();
      }
    });
  }

  function nativeTablePreference() {
    const layout = state.data?.layout;
    return layout?.nativePDF && layout.hasNativeTableText !== false
      ? layout.meta?.nativeTables !== false : state.settings?.translateTables !== false;
  }

  async function changeTablePreference(enabled, { external = false } = {}) {
    const originalKey = tableDocumentKey();
    const hasNativePDF = Boolean(state.data?.layout?.nativePDF);
    const before = nativeTablePreference();
    const revision = ++tablePreferenceRevision;
    tablePreferenceSaving = true;
    updateOperationUI();
    try {
      while (exportBusy || document.body.dataset.printSnapshot) await new Promise(resolve => setTimeout(resolve, 100));
      if (external) enabled = (await hostCall("get-settings")).translateTables !== false;
      if (!external) await hostCall("set-table-preference", { enabled });
      if (originalKey !== tableDocumentKey() || revision !== tablePreferenceRevision) return;
      state.settings = { ...state.settings, translateTables: enabled };
      els["translate-tables-check"].checked = enabled;
      if (before !== enabled && state.data?.layout?.model?.tableTranslationHash) state.data.item.tablePDFPending = true;
      updateTableDisplay();
    } catch (error) {
      els["translate-tables-check"].checked = before;
      toast(error.message || String(error), "error");
      return;
    } finally { tablePreferenceSaving = false; updateOperationUI(); }
    if (state.data?.capabilities?.parseProvider === "babeldoc") {
      if (state.data.layout?.hasNativeTableText === false) return;
      if (external) {
        if (hasNativePDF) els["translate-tables-check"].checked = before;
        return;
      }
      return refreshNativeMedia("tables", enabled, originalKey, before !== enabled);
    }
    return queueTableTask(async key => {
      if (key !== originalKey || revision !== tablePreferenceRevision) return;
      if (!state.data?.parsed?.hasLayout) return;
      const status = await hostCall("table-translation-status");
      const changed = Boolean(status.available && before !== enabled);
      await rememberTableDisplay(enabled, changed, status);
      if (enabled && status.missing && !external) {
        const message = status.available ? "部分表格缺少译文，是否补翻缺失的表格？" : "当前文献的表格尚无可用译文，是否翻译？";
        if (!await waitForTableDecisionSlot(key)) return;
        const choice = await tableDecision(message, { manual: true });
        if (key !== tableDocumentKey() || revision !== tablePreferenceRevision) return;
        if (choice) {
          if (choice === "manual") {
            await openTableManualTranslation();
            return;
          }
          const oldHash = state.data?.layout?.model?.tableTranslationHash || "";
          let result, failure;
          tableSupplementRunning = true;
          updateOperationUI();
          try { result = await hostCall("translate-tables", { engine: state.aiMode === "web" ? "deepseek_web" : "api", aiMode: state.aiMode }); }
          catch (error) { failure = error; }
          finally { tableSupplementRunning = false; updateOperationUI(); }
          if (key !== tableDocumentKey()) return;
          if (failure) {
            if (!failure.cancelled) toast(failure.message || String(failure), "error");
            if (revision === tablePreferenceRevision) queueLayoutPDFAttachmentsAfterFinalPublication();
            return;
          }
          setData(result.state);
          if (state.settings?.translateTables !== false && (state.data?.layout?.model?.tableTranslationHash || "") !== oldHash) await rememberTableDisplay(true, true, status);
          if (result.remaining) toast("部分表格未获得有效译文，已保留原图", "warning");
        }
      } else if (enabled && !status.total && !external) {
        toast("当前文献没有可翻译的结构化表格");
      }
      if (revision === tablePreferenceRevision) queueLayoutPDFAttachmentsAfterFinalPublication();
    });
  }

  async function rememberImageDisplay(enabled, changed, status) {
    status ||= await hostCall("image-translation-status");
    const result = await hostCall("set-image-display", { enabled, changed, hasPDF: status.hasPDF });
    state.data.item.layoutImageDisplay = enabled;
    state.data.item.imagePDFPending = Boolean(result.imagePDFPending);
  }

  function queueImageOpenCheck() {
    const key = tableDocumentKey();
    if (imageOpenChecked === key) return;
    imageOpenChecked = key;
    queueTableTask(async current => {
      try {
        if (!state.data?.parsed?.hasLayout || state.data?.capabilities?.supportsImageTranslation === false
          || state.data?.capabilities?.parseProvider === "babeldoc") return;
        const status = await hostCall("image-translation-status"), revision = imagePreferenceRevision;
        let enabled = Boolean(state.settings?.translateImages);
        const previous = status.previousDisplay ?? status.available;
        if (!enabled && previous && status.available) {
          if (!await waitForTableDecisionSlot(current)) return;
          enabled = await tableDecision("这篇文献此前启用了翻译图片，当前全局设置为不翻译。是否重新勾选“翻译图片”？此选择会修改全局设置。选择否将显示原图。", { title: "翻译图片" });
          if (revision !== imagePreferenceRevision || current !== tableDocumentKey()) return;
          if (enabled) {
            const ready = await ensureImageOCRReady({ mode: "toggle" });
            if (revision !== imagePreferenceRevision || current !== tableDocumentKey()) return;
            if (!ready.proceed) enabled = false;
          }
          if (enabled) { await hostCall("set-image-preference", { enabled: true });state.settings.translateImages = true; }
        }
        els["translate-images-check"].checked = enabled;
        const changed = Boolean(status.available && previous !== enabled);
        await rememberImageDisplay(enabled, changed, status);updateTableDisplay();
      } finally { if (current === tableDocumentKey()) imageOpenResolved = current; }
    }).then(() => {
      if (key === tableDocumentKey() && imageOpenResolved === key && state.data?.layout?.meta?.complete) queueLayoutPDFAttachmentsAfterFinalPublication();
    });
  }

  async function changeImagePreference(enabled, { external = false } = {}) {
    const hasNativePDF = Boolean(state.data?.layout?.nativePDF);
    const originalKey = tableDocumentKey(), revision = ++imagePreferenceRevision;
    const before = Boolean(hasNativePDF ? state.data.layout.meta?.nativeImages : state.settings?.translateImages);
    tablePreferenceSaving = true;updateOperationUI();
    try {
      while (exportBusy || document.body.dataset.printSnapshot) await new Promise(resolve => setTimeout(resolve, 100));
      if (external) enabled = Boolean((await hostCall("get-settings")).translateImages);
      else {
        if (enabled && !before) {
          els["translate-images-check"].checked = false;
          const ready = await ensureImageOCRReady({ mode: "toggle" });
          if (originalKey !== tableDocumentKey() || revision !== imagePreferenceRevision) return;
          if (!ready.proceed || ready.translateImages === false) {
            els["translate-images-check"].checked = before;
            return;
          }
        }
        await hostCall("set-image-preference", { enabled });
      }
      if (originalKey !== tableDocumentKey() || revision !== imagePreferenceRevision) return;
      state.settings = { ...state.settings, translateImages: enabled };
      els["translate-images-check"].checked = enabled;
      if (before !== enabled && state.data?.layout?.model?.imageTranslationHash) state.data.item.imagePDFPending = true;
      updateTableDisplay();
    } catch (error) {
      els["translate-images-check"].checked = before;toast(error.message || String(error), "error");return;
    } finally { tablePreferenceSaving = false;updateOperationUI(); }
    if (state.data?.capabilities?.parseProvider === "babeldoc") {
      if (external) {
        if (hasNativePDF) els["translate-images-check"].checked = before;
        return;
      }
      return refreshNativeMedia("images", enabled, originalKey, before !== enabled);
    }
    return queueTableTask(async key => {
      if (key !== originalKey || revision !== imagePreferenceRevision || !state.data?.parsed?.hasLayout) return;
      const status = await hostCall("image-translation-status");
      await rememberImageDisplay(enabled, Boolean(status.available && before !== enabled), status);
      if (enabled && status.missing && !external) {
        if (!await waitForTableDecisionSlot(key)) return;
        const accepted = await tableDecision(status.available ? "部分图片缺少译文，是否补翻缺失的图片？" : "当前文献的图片尚无可用译文，是否翻译？", { title: "翻译图片" });
        if (key !== tableDocumentKey() || revision !== imagePreferenceRevision) return;
        if (accepted) {
          const ready = await ensureImageOCRReady({ mode: "toggle" });
          if (key !== tableDocumentKey() || revision !== imagePreferenceRevision || !ready.proceed) return;
          const oldHash = state.data?.layout?.model?.imageTranslationHash || "";
          let result, failure;tableSupplementRunning = true;updateOperationUI();
          try { result = await hostCall("translate-images", { engine: state.aiMode === "web" ? "deepseek_web" : "api", aiMode: state.aiMode }); }
          catch (error) { failure = error; }
          finally { tableSupplementRunning = false;updateOperationUI(); }
          if (key !== tableDocumentKey()) return;
          if (failure) { if (!failure.cancelled) toast(failure.message || String(failure), "error");return; }
          setData(result.state);
          if (state.settings?.translateImages && (state.data?.layout?.model?.imageTranslationHash || "") !== oldHash) await rememberImageDisplay(true, true, status);
          if (!state.data?.layout?.model?.imageTranslationHash) toast("未识别到可翻译的图片文字");
          if (result.remaining) toast("部分图片未获得有效译文，已保留原图", "warning");
        }
      } else if (enabled && !status.total && !external) toast("当前文献没有可翻译的图片");
      if (revision === imagePreferenceRevision) queueLayoutPDFAttachmentsAfterFinalPublication();
    });
  }

  function refreshNativeMedia(media, enabled, documentKey, changed) {
    if (!changed || !state.data?.layout?.meta?.complete) return;
    return queueTableTask(async key => {
      if (key !== documentKey) return;
      const previous = state.data?.layout?.nativePDF?.url;
      tableSupplementRunning = true;
      updateOperationUI();
      try {
        const data = await hostCall("update-native-media", { media, enabled, aiMode: state.aiMode });
        if (!data || key !== tableDocumentKey()) return;
        setData(data);
      } catch (error) {
        await refreshState();
        throw error;
      } finally {
        tableSupplementRunning = false;
        updateOperationUI();
      }
      if (previous === state.data?.layout?.nativePDF?.url) return;
      if (media === "images") {
        const status = await hostCall("image-translation-status");
        await rememberImageDisplay(enabled, true, status);
        queueLayoutPDFAttachmentsAfterFinalPublication();
      } else {
        const status = await hostCall("table-translation-status");
        await rememberTableDisplay(enabled, true, status);
        queueLayoutPDFAttachmentsAfterFinalPublication();
      }
    });
  }

  function chatContextPayload() {
    const isWeb = state.aiMode === "web" || state.settings?.chatEngine === "deepseek_web";
    return {
      sessionID: isWeb ? "web-document-chat" : state.currentSession?.id,
      contextMode: "source",
      selectedText: state.selectedText,
      referenceQuotes: state.referenceQuotes,
      // 对话模式属于当前工作台，而不是可异步刷新的设置快照。所有入口都
      // 显式携带它，避免重发、选文和附件提问回退到 API 默认链路。
      engine: isWeb ? "deepseek_web" : "api",
      aiMode: isWeb ? "web" : "api"
    };
  }

  async function ensureImageOCRReady({ mode = "toggle" } = {}) {
    const parsed = state.data?.parsed;
    const selected = state.settings?.parseProvider;
    const current = parsed?.meta?.parseProvider;
    const provider = current === "babeldoc" || (selected === "babeldoc" && parsed?.hasLayout) ? current || "mineru" : selected;
    const localOnly = provider === "babeldoc";
    if (state.data?.capabilities?.supportsImageTranslation === false) {
      return { proceed: true, translateImages: false };
    }
    const readiness = await hostCall("image-ocr-readiness", { parseProvider: provider });
    if (readiness?.ready) return { proceed: true, translateImages: true };
    const mb = Math.max(1, Math.round(Number(readiness?.totalBytes || 35886301) / 1000000));
    const isTranslation = mode === "translation";
    const choice = await tableDecision(
      localOnly
        ? `翻译 BabelDoc 图中文字需要下载本地图片识别模型（约${mb}MB）。`
        : isTranslation
        ? `当前已开启“翻译图片”，但解析服务为MinerU且尚未下载本地图片识别模型（约${mb}MB）。请下载本地模型或切换为Paddle服务；也可本次不翻图片直接继续。`
        : `当前解析服务为MinerU，使用“翻译图片”需下载本地图片识别模型（约${mb}MB），或直接切换为Paddle解析服务进行云端识别。`,
      {
        title: "翻译图片",
        manual: !localOnly,
        yesLabel: "下载本地模型",
        yesValue: "download",
        manualLabel: "切换为Paddle",
        manualValue: "paddle",
        noLabel: isTranslation ? "仅翻译正文" : "取消",
        noValue: isTranslation ? "skip" : "cancel",
        cancelValue: "cancel"
      }
    );
    if (choice === "download") {
      setStatus("正在准备本地图片识别模型…", 0, "running");
      try {
        await hostCall("prepare-local-ocr");
        toast("本地图片识别模型已就绪");
        return { proceed: true, translateImages: true };
      } catch (error) {
        if (!error?.cancelled) toast(error?.message || String(error), "error");
        restoreIdleStatus();
        return { proceed: false, translateImages: false };
      }
    }
    if (choice === "paddle") {
      try {
        const settings = await hostCall("save-settings", { parseProvider: "paddle" });
        state.settings = mergePromptLibraryDraft(settings);
        populateSettings(state.settings);
        toast(state.settings?.paddleToken ? "已切换为Paddle解析服务" : "已切换为Paddle解析服务，可在设置中填写Paddle令牌");
        return { proceed: true, translateImages: true };
      } catch (error) {
        toast(error?.message || String(error), "error");
        return { proceed: false, translateImages: false };
      }
    }
    if (choice === "skip" && isTranslation) {
      try {
        await hostCall("set-image-preference", { enabled: false });
        state.settings = { ...state.settings, translateImages: false };
        if (els["translate-images-check"]) els["translate-images-check"].checked = false;
        updateTableDisplay();
        return { proceed: true, translateImages: false };
      } catch (error) {
        toast(error?.message || String(error), "error");
        return { proceed: false, translateImages: false };
      }
    }
    return { proceed: false, translateImages: false };
  }

  function isWebChatSession(target) {
    if (!target) return false;
    if (typeof target === "string") return target === "web-document-chat";
    const id = target.id || target.sessionID || target.session?.id;
    return String(id || "") === "web-document-chat";
  }

  function hasParsedCurrentDocument() {
    return Boolean(state.data?.capabilities?.hasParsed || state.data?.parsed?.markdown);
  }

  async function confirmParseBeforeChatSend() {
    const dialog = els["chat-parse-before-send-dialog"];
    if (!dialog?.showModal) {
      return window.confirm("这篇文献尚未解析。解析完成后将自动发送当前问题。\n\n是否立即解析？");
    }
    return new Promise(resolve => {
      const onClose = () => {
        dialog.removeEventListener("close", onClose);
        resolve(dialog.returnValue === "parse");
      };
      dialog.addEventListener("close", onClose);
      dialog.showModal();
    });
  }

  async function ensureParsedBeforeChatSend() {
    if (hasParsedCurrentDocument()) return true;
    if (!await confirmParseBeforeChatSend()) return false;
    const parsed = await runAction("parse", {}, { success: "解析完成，正在发送问题…" });
    return Boolean(parsed && hasParsedCurrentDocument());
  }

  async function resendChatMessage(message) {
    if (state.running.has("chat") || message?.role !== "user") return;
    state.reasoning = "";
    state.streamingChatText = "";
    const userIndex = (state.currentSession?.messages || []).findIndex(m => m.id === message.id);
    state.streamingChatInsertIndex = userIndex >= 0 ? userIndex + 1 : -1;
    state.running.add("chat");
    updateOperationUI();
    renderChat();
    try {
      const result = await hostCall("chat-resend", {
        ...chatContextPayload(),
        messageID: message.id
      });
      if (!isWebChatSession(result?.session)) {
        state.currentSession = result.session;
        await refreshChatSessions(false);
        renderChat();
      }
    }
    catch (error) {
      state.running.delete("chat");
      updateOperationUI();
      renderChat();
      if (!error.cancelled) toast(error.message, "error");
    }
  }

  async function editChatMessage(message) {
    if (state.running.has("chat")) return;
    const text = window.prompt(
      message.role === "user" ? "编辑问题（保存后会重新生成这一轮回答）" : "编辑回答",
      String(message.content || "")
    );
    if (text === null || !text.trim() || text.trim() === String(message.content || "").trim()) return;
    state.reasoning = "";
    state.streamingChatText = "";
    const userIndex = (state.currentSession?.messages || []).findIndex(m => m.id === message.id);
    state.streamingChatInsertIndex = userIndex >= 0 ? userIndex + 1 : -1;
    state.running.add("chat");
    updateOperationUI();
    renderChat();
    try {
      const result = await hostCall("chat-edit-message", {
        ...chatContextPayload(),
        messageID: message.id,
        text
      });
      if (!isWebChatSession(result?.session)) {
        state.currentSession = result.session;
        await refreshChatSessions(false);
        renderChat();
      }
    }
    catch (error) {
      state.running.delete("chat");
      updateOperationUI();
      renderChat();
      if (!error.cancelled) toast(error.message, "error");
    }
  }

  async function deleteChatTurn(message) {
    if (state.running.has("chat")) return;
    if (!window.confirm("删除这一整轮对话（用户消息及其对应回答）？")) return;
    try {
      const result = await hostCall("chat-delete-turn", {
        sessionID: state.currentSession?.id,
        messageID: message.id
      });
      if (!isWebChatSession(result?.session)) {
        state.currentSession = result.session;
        await refreshChatSessions(false);
        renderChat();
      }
    }
    catch (error) {
      toast(error.message, "error");
    }
  }

  function normalizeReferenceQuote(quote) {
    if (typeof quote === "string") quote = { type: "text", text: quote };
    if (!quote || typeof quote !== "object") return null;
    const text = String(quote.text || quote.formulaTex || quote.formula_tex || "").trim();
    if (!text) return null;
    const pageValue = Number(quote.page ?? quote.pageNumber ?? 0);
    return {
      type: ["formula", "image"].includes(String(quote.type || "").toLowerCase()) ? String(quote.type).toLowerCase() : "text",
      text,
      formulaTex: String(quote.formulaTex || quote.formula_tex || ""),
      pane: String(quote.pane || "") === "translation" ? "translation" : "source",
      readerMode: ["stream", "layout", "zotero-reader"].includes(String(quote.readerMode || quote.reader_mode || ""))
        ? String(quote.readerMode || quote.reader_mode)
        : "",
      origin: String(quote.origin || ""),
      page: Number.isFinite(pageValue) ? Math.max(0, pageValue) : 0,
      pageLabel: String(quote.pageLabel || quote.page_label || "").trim().slice(0, 40),
      blockID: String(quote.blockID || quote.blockId || quote.block_id || ""),
      imageSrc: String(quote.imageSrc || quote.image_src || ""),
      imageAlt: String(quote.imageAlt || quote.image_alt || "").trim().slice(0, 240),
      nativePageIndex: Number.isFinite(Number(quote.nativePageIndex ?? quote.native_page_index))
        ? Math.max(0, Math.trunc(Number(quote.nativePageIndex ?? quote.native_page_index)))
        : null,
      title: String(quote.title || ""),
      anchorRatio: Number.isFinite(Number(quote.anchorRatio ?? quote.anchor_ratio))
        ? Math.max(0, Math.min(1, Number(quote.anchorRatio ?? quote.anchor_ratio)))
        : null,
      anchorRect: quote.anchorRect || quote.anchor_rect || null,
      anchorPoint: quote.anchorPoint || quote.anchor_point || null,
      nativePDFRevision: String(quote.nativePDFRevision || ""),
      pdfReaderView: ["both", "source", "translation"].includes(String(quote.pdfReaderView || quote.pdf_reader_view || ""))
        ? String(quote.pdfReaderView || quote.pdf_reader_view)
        : "",
      pdfRects: (Array.isArray(quote.pdfRects || quote.pdf_rects) ? (quote.pdfRects || quote.pdf_rects) : [])
        .map(rect => ({ x: Number(rect?.x), y: Number(rect?.y), width: Number(rect?.width), height: Number(rect?.height) }))
        .filter(rect => [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) && rect.x >= 0 && rect.y >= 0 && rect.width > 0 && rect.height > 0)
        .map(rect => ({ x: Math.min(1, rect.x), y: Math.min(1, rect.y), width: Math.min(1, rect.width), height: Math.min(1, rect.height) })),
      pdfRawRects: (Array.isArray(quote.pdfRawRects || quote.pdf_raw_rects) ? (quote.pdfRawRects || quote.pdf_raw_rects) : [])
        .map(rect => Array.isArray(rect) ? rect.slice(0, 4).map(Number) : [])
        .filter(rect => rect.length === 4 && rect.every(Number.isFinite))
    };
  }

  function referenceQuoteIdentity(quote) {
    const item = normalizeReferenceQuote(quote);
    return item
      ? [item.type, item.origin, item.readerMode, item.pane, item.page, item.pageLabel, item.blockID, item.imageSrc, item.formulaTex || item.text].join("\u001f")
      : "";
  }

  function appendReferenceQuote(quote) {
    const item = normalizeReferenceQuote(quote);
    const identity = referenceQuoteIdentity(item);
    if (!item || !identity || state.referenceQuotes.some(row => referenceQuoteIdentity(row) === identity)) return false;
    state.referenceQuotes.push(item);
    return true;
  }

  function layoutFormulaTarget(target) {
    return target?.closest?.(".layout-formula-target, .layout-page .litmtrans-math, .markdown-body .katex, .markdown-body .litmtrans-math") || null;
  }

  function layoutFormulaTeX(target) {
    return String(
      target?.dataset?.formulaTex
      || target?.getAttribute?.("title")
      || target?.closest?.("[data-formula-tex]")?.dataset?.formulaTex
      || target?.querySelector?.('annotation[encoding="application/x-tex"]')?.textContent
      || ""
    ).trim();
  }

  function layoutFormulaQuote(target, event = null) {
    const tex = layoutFormulaTeX(target);
    if (!tex) return null;
    const page = target.closest(".layout-page-wrap");
    const block = target.closest("[data-block-id]");
    const pageRect = page?.querySelector(".layout-page")?.getBoundingClientRect() || page?.getBoundingClientRect();
    const formulaRect = target.getBoundingClientRect();
    const anchorRect = pageRect?.width && pageRect?.height ? {
      x: Math.max(0, Math.min(1, (formulaRect.left - pageRect.left) / pageRect.width)),
      y: Math.max(0, Math.min(1, (formulaRect.top - pageRect.top) / pageRect.height)),
      width: Math.max(.01, Math.min(1, formulaRect.width / pageRect.width)),
      height: Math.max(.01, Math.min(1, formulaRect.height / pageRect.height))
    } : null;
    const anchorPoint = event && anchorRect && formulaRect.width && formulaRect.height ? {
      x: Math.max(0, Math.min(1, anchorRect.x
        + Math.max(0, Math.min(1, (event.clientX - formulaRect.left) / formulaRect.width)) * anchorRect.width)),
      y: Math.max(0, Math.min(1, anchorRect.y
        + Math.max(0, Math.min(1, (event.clientY - formulaRect.top) / formulaRect.height)) * anchorRect.height))
    } : null;
    return {
      type: "formula",
      text: tex,
      formulaTex: tex,
      pane: target.closest("#translation-pane") ? "translation" : "source",
      readerMode: state.mode,
      origin: "workbench",
      page: Math.max(0, Number(page?.dataset?.page || 0)),
      pageLabel: String(page?.dataset?.page || ""),
      blockID: String(block?.dataset?.blockId || ""),
      title: "版面公式",
      anchorRatio: anchorRect?.y ?? null,
      anchorRect,
      anchorPoint
    };
  }

  function askLayoutFormula(target, event = null) {
    const quote = layoutFormulaQuote(target, event);
    if (!quote) return;
    prepareReaderAsk(quote);
  }

  function applyFormulaPreviewTransform(scale = state.previewFormulaScale, anchor = null) {
    const stage = els["formula-preview-stage"];
    const viewport = els["formula-preview-viewport"];
    const previous = state.previewFormulaScale || 1;
    const next = Math.max(.2, Math.min(10, Number(scale) || 1));
    if (anchor && viewport) {
      const viewportRect = viewport.getBoundingClientRect();
      const localX = anchor.clientX - viewportRect.left - viewportRect.width / 2;
      const localY = anchor.clientY - viewportRect.top - viewportRect.height / 2;
      state.previewFormulaX -= (localX - state.previewFormulaX) * (next / previous - 1);
      state.previewFormulaY -= (localY - state.previewFormulaY) * (next / previous - 1);
    }
    state.previewFormulaScale = next;
    stage.style.transform = `translate(${state.previewFormulaX}px, ${state.previewFormulaY}px) scale(${next})`;
    els["formula-preview-scale"].textContent = `${Math.round(next * 100)}%`;
  }

  function fitFormulaPreview() {
    state.previewFormulaScale = 1;
    state.previewFormulaX = 0;
    state.previewFormulaY = 0;
    applyFormulaPreviewTransform(1);
  }

  function openLayoutFormulaViewer(target) {
    const tex = layoutFormulaTeX(target);
    if (!tex) return;
    const previewTex = formulaTeXWithoutTag(tex);
    const equation = splitTeXEquationTag(previewTex);
    state.previewFormulaTarget = target;
    state.previewFormulaTeX = previewTex;
    els["formula-preview-body"].innerHTML = Markdown.renderTeX(equation.body || previewTex, true);
    fitFormulaPreview();
    els["formula-preview-dialog"].showModal();
    if (document.body.classList.contains("book-reader-open")) {
      const body = els["formula-preview-body"];
      applyFormulaPreviewTransform(Math.min(3, window.innerWidth * .78 / body.scrollWidth, window.innerHeight * .7 / body.scrollHeight));
    }
    syncDeepSeekWebBounds();
  }

  function readerPaneForTarget(target) {
    return target?.closest?.("#source-pane, #translation-pane") || null;
  }

  function readerSelectionQuote(pane, eventTarget) {
    const selection = window.getSelection?.();
    if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
    const range = selection.getRangeAt(0);
    if (!pane.contains(range.commonAncestorContainer)) return null;
    const text = String(selection.toString() || "").replace(/\s+/g, " ").trim();
    if (!text) return null;
    const paneName = pane.id === "translation-pane" ? "translation" : "source";
    const page = eventTarget?.closest?.(".layout-page-wrap");
    const block = eventTarget?.closest?.("[data-block-id]");
    const scroll = paneName === "source" ? els["source-scroll"] : els["translation-scroll"];
    const rect = range.getBoundingClientRect?.();
    const scrollRect = scroll?.getBoundingClientRect?.();
    const pageRect = page?.querySelector?.(".layout-page")?.getBoundingClientRect?.() || page?.getBoundingClientRect?.();
    const anchorRatio = rect && scrollRect && scroll?.scrollHeight
      ? Math.max(0, Math.min(1, (scroll.scrollTop + rect.top - scrollRect.top) / scroll.scrollHeight))
      : null;
    const anchorRect = rect && pageRect?.width && pageRect?.height ? {
      x: Math.max(0, Math.min(1, (rect.left - pageRect.left) / pageRect.width)),
      y: Math.max(0, Math.min(1, (rect.top - pageRect.top) / pageRect.height)),
      width: Math.max(.01, Math.min(1, rect.width / pageRect.width)),
      height: Math.max(.01, Math.min(1, rect.height / pageRect.height))
    } : null;
    return {
      type: "text",
      text,
      pane: paneName,
      readerMode: state.mode,
      origin: "workbench",
      page: Math.max(0, Number(page?.dataset?.page || 0)),
      blockID: String(block?.dataset?.blockId || ""),
      title: paneName === "translation" ? "译文选文" : "原文选文",
      anchorRatio,
      anchorRect
    };
  }

  function readerImageQuote(image, pane) {
    if (!image) return null;
    const page = image.closest?.(".layout-page-wrap");
    const block = image.closest?.("[data-block-id]");
    const pageRect = page?.querySelector?.(".layout-page")?.getBoundingClientRect?.() || page?.getBoundingClientRect?.();
    const imageRect = image.getBoundingClientRect?.();
    const anchorRect = imageRect && pageRect?.width && pageRect?.height ? {
      x: Math.max(0, Math.min(1, (imageRect.left - pageRect.left) / pageRect.width)),
      y: Math.max(0, Math.min(1, (imageRect.top - pageRect.top) / pageRect.height)),
      width: Math.max(.01, Math.min(1, imageRect.width / pageRect.width)),
      height: Math.max(.01, Math.min(1, imageRect.height / pageRect.height))
    } : null;
    const name = String(
      image.alt
      || image.title
      || block?.dataset?.blockId
      || "阅读区图片"
    ).trim();
    return {
      type: "image",
      text: `图片：${name}`,
      pane: pane.id === "translation-pane" ? "translation" : "source",
      readerMode: state.mode,
      origin: "workbench",
      page: Math.max(0, Number(page?.dataset?.page || 0)),
      pageLabel: String(page?.dataset?.page || ""),
      blockID: String(block?.dataset?.blockId || ""),
      imageSrc: String(image.getAttribute?.("src") || image.currentSrc || image.src || ""),
      imageAlt: name,
      title: name,
      anchorRatio: anchorRect?.y ?? null,
      anchorRect
    };
  }

  function scrollRatio(scroll) {
    return Number(scroll?.scrollTop || 0) / Math.max(1, Number(scroll?.scrollHeight || 0) - Number(scroll?.clientHeight || 0));
  }

  function captureModeScrollPosition(mode = state.mode) {
    state.modeScrollPositions[mode] = {
      sourceTop: Number(els["source-scroll"]?.scrollTop || 0),
      translationTop: Number(els["translation-scroll"]?.scrollTop || 0),
      sourceRatio: scrollRatio(els["source-scroll"]),
      translationRatio: scrollRatio(els["translation-scroll"]),
      page: Number(state.readerSyncPage || 0),
      pageRatio: Number(state.readerSyncPageRatio || 0)
    };
  }

  function restoreModeScrollPosition(mode = state.mode) {
    const saved = state.modeScrollPositions[mode];
    if (!saved) return;
    const restore = (scroll, top, ratio) => {
      const range = Math.max(0, scroll.scrollHeight - scroll.clientHeight);
      const target = Math.min(range, Math.max(0, Number.isFinite(Number(top)) ? Number(top) : Number(ratio || 0) * range));
      scroll._litmtransProgrammaticUntil = performance.now() + 160;
      scroll.scrollTop = target;
    };
    restore(els["source-scroll"], saved.sourceTop, saved.sourceRatio);
    restore(els["translation-scroll"], saved.translationTop, saved.translationRatio);
    if (mode === "layout" && saved.page > 0 && sourcePDFAvailable) {
      state.readerSyncUntil = performance.now() + 250;
      void hostCall("reader-preview-jump", { page: saved.page }).catch(() => {});
    }
    if (mode === "layout" && saved.page > 0 && translatedPDF?.available) {
      void hostCall("reader-preview-jump", { pane: "translation", page: saved.page, pageRatio: saved.pageRatio || 0 }).catch(() => {});
    }
  }

  function cleanReadingSnapshot() {
    const source = els["source-scroll"];
    const translation = els["translation-scroll"];
    const share = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--source-share")) || 50;
    const input = {
      active: true,
      mode: state.mode,
      readerView: state.readerView,
      swapped: state.swapped,
      sourceSharePercent: share,
      sourceScrollTop: source.scrollTop,
      translationScrollTop: translation.scrollTop,
      sourceScrollRatio: scrollRatio(source),
      translationScrollRatio: scrollRatio(translation),
      focusedElementID: String(document.activeElement?.id || ""),
      logDrawerOpen: !els["log-drawer"].hidden,
      chatRailVisible: true,
      enteredAt: Date.now()
    };
    return P.captureCleanReadingSnapshot ? P.captureCleanReadingSnapshot(input) : input;
  }

  const FOCUS_READER_MODE_KEY = "litmtrans.focusReaderMode";

  function preferredFocusReaderMode() {
    try {
      const saved = window.localStorage?.getItem(FOCUS_READER_MODE_KEY);
      return saved === "normal" ? "normal" : "book";
    } catch (_) {
      return "book";
    }
  }

  function saveFocusReaderMode(mode) {
    try {
      window.localStorage?.setItem(FOCUS_READER_MODE_KEY, mode === "normal" ? "normal" : "book");
    } catch (_) {}
  }

  function updateCleanReaderButton(active) {
    const bookOpen = Boolean(window.LitMTransBookReader?.isOpen?.());
    els["clean-reader-button"].textContent = "专注阅读";
    els["clean-reader-button"].title = bookOpen ? "退出书页模式" : active ? "对话侧栏已隐藏；按Esc退出专注阅读" : "进入专注阅读";
    els["clean-reader-button"].setAttribute("aria-label", els["clean-reader-button"].title);
    els["clean-reader-button"].setAttribute("aria-pressed", active || bookOpen ? "true" : "false");
  }

  function currentBookReaderPage() {
    if (Number(state.readerSyncPage) > 0) return Number(state.readerSyncPage);
    for (const key of ["source-pdf", "translation-pdf"]) {
      const text = String(els[key]?.dataset?.pageNumber || "");
      const m = text.match(/^\s*(\d+)/);
      if (m) return Math.max(1, Number(m[1]));
    }
    return 1;
  }

  function currentBookReaderTotalHint() {
    const text = String(els["source-pdf"]?.dataset?.pageNumber || "");
    const m = text.match(/\/\s*(\d+)/);
    return m ? Number(m[1]) : Number(state.data?.layout?.model?.pages?.length || 0);
  }

  let activeBookReaderIsStream = false;
  let bookReaderEntering = false;

  function bookPageBlocks(page) {
    const model = state.data?.layout?.model?.pages?.find(item => item.index === page);
    if (!model) return [];
    return model.blocks.filter(block => block.bbox?.length === 4).map(block => ({
      block, box: block.bbox.map((v, i) => v / (i % 2 ? model.height : model.width))
    }));
  }

  function bookReadingBox(page, point, pane = "source") {
    if (activeBookReaderIsStream && pane === "translation") return null;
    const blocks = bookPageBlocks(page).filter(({ block, box }) =>
      block.type === "text" && box[2] - box[0] > .24 && box[3] - box[1] > .025);
    if (point) return blocks.find(({ box }) => SentenceHighlight.contains(box, point, .008))?.box;
    return blocks.sort((a, b) => a.box[1] - b.box[1])[0]?.box;
  }

  function bookMediaAt(event) {
    if (activeBookReaderIsStream && event.pane === "translation") return null;
    return bookPageBlocks(event.page).find(({ block, box }) =>
      (block.kind === "formula" || block.type === "interline_equation" || block.type === "image" || block.imageURL)
      && SentenceHighlight.contains(box, event.point));
  }

  function previewBookMedia(event, image) {
    const item = bookMediaAt(event);
    if (!item) return false;
    const { block } = item;
    if (block.kind === "formula" || block.type === "interline_equation") {
      const tex = block.formulas?.[0] || block.text;
      if (tex) {
        const target = document.createElement("span");
        target.dataset.formulaTex = tex;
        openLayoutFormulaViewer(target);
        return true;
      }
    }
    if (block.imageURL) return openBabelDocMedia(event);
    if (block.type === "image") {
      if (!image?.naturalWidth) return false;
      const [x, y, right, bottom] = item.box;
      const canvas = document.createElement("canvas");
      canvas.width = Math.round((right - x) * image.naturalWidth);
      canvas.height = Math.round((bottom - y) * image.naturalHeight);
      canvas.getContext("2d").drawImage(image, -Math.round(x * image.naturalWidth), -Math.round(y * image.naturalHeight));
      openImagePreview({ name: block.id + ".png", dataURL: canvas.toDataURL("image/png") });
      return true;
    }
    return false;
  }

  function ensureBookReaderMounted() {
    const reader = window.LitMTransBookReader;
    const overlay = els["book-reader-overlay"];
    if (!reader || !overlay || reader._litmtransMounted) return reader;
    reader._litmtransMounted = true;
    window.addEventListener("pagehide", () => reader.dispose?.(), { once: true });
    reader.mount(overlay, {
      getInfo: () => hostCall("book-reader-info", { isStream: activeBookReaderIsStream, layoutIdentity: layoutPDFExportIdentity() }),
      renderPage: payload => hostCall("render-book-page", payload),
      readingBox: bookReadingBox,
      mediaAt: bookMediaAt,
      previewMedia: previewBookMedia,
      references: (pane, page) => hostCall("book-page-references", { pane, page }),
      showReference: detail => document.dispatchEvent(new CustomEvent("litmtrans-native-reference", {
        detail: { ...detail, book: true }
      })),
      highlight: async event => {
        if (!els["sentence-highlight-check"].checked) return;
        if (!state.data?.layout?.nativePDF) {
          const marks = await bookLayoutSentence(event);
          if (marks !== undefined) return marks;
        }
        return highlightNativePDFPair(event, true);
      },
      onExit: () => exitBookReader(),
      onSwitchToNormal: () => switchBookToNormalFocus()
    });
    return reader;
  }

  function switchBookToNormalFocus() {
    saveFocusReaderMode("normal");
    const reader = window.LitMTransBookReader;
    if (!reader?.isOpen?.()) return;
    const { currentPage } = reader.close();
    if (Number(currentPage) > 0) {
      state.readerSyncPage = Number(currentPage);
      state.readerSyncPageRatio = 0;
      void hostCall("reader-preview-jump", { pane: "source", page: Number(currentPage), pageRatio: 0 }).catch(() => {});
      if (state.data?.layout?.nativePDF) {
        void hostCall("reader-preview-jump", { pane: "translation", page: Number(currentPage), pageRatio: 0 }).catch(() => {});
      }
    }
    if (!document.body.classList.contains("clean-reader-mode")) {
      document.body.classList.add("clean-reader-mode");
    }
    updateCleanReaderButton(true);
    requestAnimationFrame(() => {
      restoreModeScrollPosition(state.mode);
      queueLayoutPageScaleRefresh(els["translation-layout"]);
    });
    els["source-scroll"]?.focus();
  }

  async function enterBookReader() {
    if (bookReaderEntering) return;
    bookReaderEntering = true;
    try {
      saveFocusReaderMode("book");
      const reader = ensureBookReaderMounted();
      if (!reader) {
        toast("书页模式模块未加载", "error");
        return;
      }
      const initialPage = currentBookReaderPage();
      const streamMarkdown = String(state.data?.translation?.markdown || "").trim();
      const hasStreamTranslation = Boolean(streamMarkdown);
      const hasLayoutTranslation = Boolean(state.data?.capabilities?.hasLayoutTranslation && state.data?.layout?.model?.pages?.length);
      const preferStream = state.mode === "stream" && hasStreamTranslation;

      let info = null;
      try { info = await hostCall("book-reader-info", { isStream: preferStream, layoutIdentity: layoutPDFExportIdentity() }); } catch (_) {}
      let hasTranslation = !preferStream && Boolean(info?.translationAvailable && Number(info?.translationPageCount || 0) > 0);
      let allowPaired = !preferStream && hasTranslation;
      let translationPageCountHint = hasTranslation ? Number(info?.translationPageCount || 0) : 0;

      if (preferStream && typeof withStreamPrintRoot === "function") {
        // 流式译文无逐页对应关系：临时分页打印到 litmtrans-tmp/，仅开放 原文 / 译文 双页视图
        const streamIdentity = `stream:${U.hashString(streamMarkdown)}`;
        toast("正在准备流式译文书页…");
        try {
          const result = await withStreamPrintRoot("translation", () =>
            hostCall("prepare-book-translation-pdf", { isStream: true, layoutIdentity: streamIdentity })
          );
          if (result?.available && Number(result.pageCount || 0) > 0) {
            hasTranslation = true;
            allowPaired = false;
            translationPageCountHint = Number(result.pageCount);
          }
        } catch (error) {
          toast(`未能生成流式译文书页，已先打开原文：${error?.message || error}`, "error");
        }
      } else if (!hasTranslation && hasLayoutTranslation && typeof withLayoutPaintPrintRoot === "function") {
        // 若当前文献为排版阅读DOM译文且尚无对应译文PDF，则在打开书页覆盖层前静默生成临时PDF（不污染Zotero附件）
        const layoutIdentity = typeof layoutPDFExportIdentity === "function" ? layoutPDFExportIdentity() : "";
        toast("正在准备译文书页…");
        try {
          const result = await withLayoutPaintPrintRoot((expectedPages, layoutPaper) =>
            hostCall("prepare-book-translation-pdf", { layoutIdentity, expectedPages, layoutPaper }),
            "translation", false
          );
          if (result?.available && Number(result.pageCount || 0) > 0) {
            hasTranslation = true;
            allowPaired = true;
            translationPageCountHint = Number(result.pageCount);
          }
        } catch (error) {
          toast(`未能生成译文书页，已先打开原文：${error?.message || error}`, "error");
        }
      } else if (!hasTranslation && hasStreamTranslation && typeof withStreamPrintRoot === "function") {
        const streamIdentity = `stream:${U.hashString(streamMarkdown)}`;
        toast("正在准备流式译文书页…");
        try {
          const result = await withStreamPrintRoot("translation", () =>
            hostCall("prepare-book-translation-pdf", { isStream: true, layoutIdentity: streamIdentity })
          );
          if (result?.available && Number(result.pageCount || 0) > 0) {
            hasTranslation = true;
            allowPaired = false;
            translationPageCountHint = Number(result.pageCount);
          }
        } catch (error) {
          toast(`未能生成流式译文书页，已先打开原文：${error?.message || error}`, "error");
        }
      }

      if (!document.body.classList.contains("clean-reader-mode")) {
        captureModeScrollPosition();
        state.cleanReadingSnapshot = cleanReadingSnapshot();
        document.body.classList.add("clean-reader-mode");
      }
      void hostCall("set-deepseek-web-bounds", { visible: false });
      void hostCall("set-focus-fullscreen", { active: true }).catch(() => {});
      activeBookReaderIsStream = !allowPaired && hasTranslation;
      void reader.open({
        initialPage,
        hasTranslation,
        allowPaired,
        contentMode: allowPaired ? "paired" : hasTranslation ? "translation" : "source",
        pageCountHint: Number(info?.sourcePageCount || currentBookReaderTotalHint()),
        translationPageCountHint
      });
      updateCleanReaderButton(true);
    } finally {
      bookReaderEntering = false;
    }
  }

  function exitBookReader() {
    const reader = window.LitMTransBookReader;
    if (!reader?.isOpen?.()) return;
    const { currentPage } = reader.close();
    if (Number(currentPage) > 0) {
      state.readerSyncPage = Number(currentPage);
      state.readerSyncPageRatio = 0;
      void hostCall("reader-preview-jump", { pane: "source", page: Number(currentPage), pageRatio: 0 }).catch(() => {});
      if (state.data?.layout?.nativePDF) {
        void hostCall("reader-preview-jump", { pane: "translation", page: Number(currentPage), pageRatio: 0 }).catch(() => {});
      }
    }
    exitCleanReader();
  }

  function enterCleanReader() {
    if (document.body.classList.contains("clean-reader-mode")) return;
    captureModeScrollPosition();
    state.cleanReadingSnapshot = cleanReadingSnapshot();
    document.body.classList.add("clean-reader-mode");
    updateCleanReaderButton(true);
    syncDeepSeekWebBounds();
    void hostCall("set-focus-fullscreen", { active: true }).catch(() => {});
    requestAnimationFrame(() => {
      restoreModeScrollPosition(state.mode);
      queueLayoutPageScaleRefresh(els["translation-layout"]);
    });
    els["source-scroll"]?.focus();
  }

  function exitCleanReader({ focusChat = false } = {}) {
    if (!document.body.classList.contains("clean-reader-mode")) return;
    const snapshot = state.cleanReadingSnapshot;
    document.body.classList.remove("clean-reader-mode");
    updateCleanReaderButton(false);
    void hostCall("set-focus-fullscreen", { active: false }).catch(() => {});
    if (snapshot) {
      state.mode = snapshot.mode === "layout" ? "layout" : "stream";
      state.readerView = ["source", "translation"].includes(snapshot.readerView) ? snapshot.readerView : "both";
      state.swapped = Boolean(snapshot.swapped);
      els["reader-split"].classList.toggle("swapped", state.swapped);
      document.documentElement.style.setProperty("--source-share", `${Math.max(22, Math.min(78, Number(snapshot.sourceSharePercent || 50)))}%`);
      els["log-drawer"].hidden = !snapshot.logDrawerOpen;
      state.modeScrollPositions[state.mode] = {
        sourceTop: Number(snapshot.sourceScrollTop || 0),
        translationTop: Number(snapshot.translationScrollTop || 0),
        sourceRatio: Number(snapshot.sourceScrollRatio || 0),
        translationRatio: Number(snapshot.translationScrollRatio || 0),
        page: Number(state.readerSyncPage || 0)
      };
      state.cleanReadingSnapshot = P.exitCleanReadingSnapshot ? P.exitCleanReadingSnapshot(snapshot) : { ...snapshot, active: false };
      renderMode();
      renderReaderView();
    }
    syncDeepSeekWebBounds();
    requestAnimationFrame(() => {
      restoreModeScrollPosition(state.mode);
      queueLayoutPageScaleRefresh(els["translation-layout"]);
      if (focusChat) els["chat-input"]?.focus();
      else if (snapshot?.focusedElementID) document.getElementById(snapshot.focusedElementID)?.focus?.();
      else els["source-scroll"]?.focus();
    });
  }

  function setAIMode(mode, { syncPref = true } = {}) {
    const isWeb = mode === "web" || mode === "deepseek_web";
    state.aiMode = isWeb ? "web" : "api";
    if (state.settings) state.settings.chatEngine = isWeb ? "deepseek_web" : "api";
    if (els["ai-mode-api-button"]) {
      els["ai-mode-api-button"].classList.toggle("active", !isWeb);
      els["ai-mode-api-button"].setAttribute("aria-selected", String(!isWeb));
    }
    if (els["ai-mode-web-button"]) {
      els["ai-mode-web-button"].classList.toggle("active", isWeb);
      els["ai-mode-web-button"].setAttribute("aria-selected", String(isWeb));
    }
    if (els["ai-api-view"]) els["ai-api-view"].hidden = isWeb;
    els["clear-chat-button"].hidden = isWeb;
    if (els["deepseek-web-container"]) els["deepseek-web-container"].hidden = !isWeb;
    if (isWeb) {
      void hostCall("load-deepseek-web").catch(error => toast(`DeepSeek网页加载失败：${error.message || error}`));
      syncDeepSeekWebBounds();
    } else {
      void hostCall("set-deepseek-web-bounds", { visible: false });
    }
    if (syncPref) {
      void hostCall("save-chat-engine", { chatEngine: isWeb ? "deepseek_web" : "api" }).catch(() => {});
    }
    renderMessageNavigator();
    renderSelection();
    if (!isWeb) renderChat();
  }

  function syncDeepSeekWebBounds() {
    const isCleanReader = document.body.classList.contains("clean-reader-mode");
    if (state.aiMode !== "web" || els["deepseek-web-container"]?.hidden || isCleanReader) {
      void hostCall("set-deepseek-web-bounds", { visible: false });
      return;
    }
    const frame = els["deepseek-web-frame"];
    if (!frame) return;
    const rect = frame.getBoundingClientRect();
    const hasOpenDialog = Boolean(document.querySelector("dialog[open]"));
    if (rect.width > 20 && rect.height > 20) {
      void hostCall("set-deepseek-web-bounds", {
        visible: true,
        dimmed: hasOpenDialog,
        left: Math.ceil(rect.left),
        top: Math.round(rect.top),
        width: Math.floor(rect.width),
        height: Math.round(rect.height)
      });
    } else {
      void hostCall("set-deepseek-web-bounds", { visible: false });
    }
  }

  async function sendToDeepSeekWeb(text) {
    if (!text) return;
    if (els["chat-input"]) {
      els["chat-input"].value = text;
      els["chat-input"].focus();
    }
  }

  function focusReferenceComposer() {
    if (document.body.classList.contains("clean-reader-mode")) exitCleanReader({ focusChat: true });
    requestAnimationFrame(() => {
      syncDeepSeekWebBounds();
      els["chat-input"].focus();
    });
  }

  async function prepareWebReference(payload) {
    if (document.body.classList.contains("clean-reader-mode")) exitCleanReader();
    syncDeepSeekWebBounds();
    await hostCall("deepseek-web-reference", payload);
  }

  function prepareReaderAsk(quote) {
    if (!quote) return;
    if (state.aiMode === "web") {
      void prepareWebReference({ quote }).catch(error => toast(error.message || "添加网页引用失败", "error"));
      return;
    }
    appendReferenceQuote(quote);
    renderSelection();
    focusReferenceComposer();
  }

  function renderNativePDFSelectionToolbar() {
    const toolbar = els["native-pdf-selection-toolbar"];
    const selection = state.nativePDFSelection;
    if (!toolbar) return;
    toolbar.hidden = !selection || state.mode !== "layout"
      || (selection.pane === "translation" ? !translatedPDF?.available || state.readerView === "source"
        : !sourcePDFAvailable || state.readerView === "translation");
    if (toolbar.hidden) return;
    const width = Math.max(1, Number(toolbar.offsetWidth || 112));
    const height = Math.max(1, Number(toolbar.offsetHeight || 38));
    toolbar.style.left = `${Math.max(6, Math.min(window.innerWidth - width - 6, selection.x - width / 2))}px`;
    toolbar.style.top = `${Math.max(6, Math.min(window.innerHeight - height - 6, selection.y + 10))}px`;
  }

  function askNativePDFSelection() {
    const selection = state.nativePDFSelection;
    if (!selection) return;
    const rect = selection.pdfRects[0];
    const point = rect ? { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 } : null;
    const page = state.data?.layout?.model?.pages?.find(entry => entry.index === selection.page);
    const block = page && point && page.blocks.find(entry => entry.text && entry.bbox?.length === 4
      && SentenceHighlight.contains(entry.bbox.map((value, index) => value / (index % 2 ? page.height : page.width)), point));
    prepareReaderAsk({
      type: "text",
      text: selection.text,
      pane: selection.pane,
      readerMode: "layout",
      origin: "zotero-reader",
      page: selection.page,
      pageLabel: selection.pageLabel || String(selection.page),
      nativePageIndex: selection.page - 1,
      nativePDFRevision: selection.pane === "translation" ? state.data?.layout?.nativePDF?.revision : "",
      blockID: block?.id,
      anchorPoint: point,
      pdfRects: selection.pdfRects,
      pdfReaderView: state.readerView,
      title: selection.pane === "translation" ? "译文PDF选文" : "原始PDF选文"
    });
    state.nativePDFSelection = null;
    renderNativePDFSelectionToolbar();
  }

  function exportReaderPDF(pane) {
    void exportCurrentReaderPDF(pane);
  }

  function parseLayoutBlockBox(element) {
    if (!element?.style) return null;
    const left = parseFloat(element.style.left);
    const top = parseFloat(element.style.top);
    const width = parseFloat(element.style.width);
    const height = parseFloat(element.style.height);
    if (![left, top, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return null;
    return {
      left,
      top,
      right: left + width,
      bottom: top + height,
      width,
      height,
      cx: left + width / 2,
      cy: top + height / 2
    };
  }

  function findLayoutMediaBlockForCaption(captionElement, kind) {
    if (!captionElement) return null;
    const page = captionElement.closest(".layout-page");
    if (page) {
      const captionBoxNode = captionElement.closest(".layout-block, .layout-flow-stream") || captionElement;
      const capBox = parseLayoutBlockBox(captionBoxNode);
      if (!capBox) return null;
      const selector = kind === "table"
        ? ".layout-block.type-table_body, .layout-block.type-table, .layout-block.layout-table, .layout-block.layout-table-translation-host"
        : ".layout-block.layout-image:not(.type-table_body):not(.type-table), .layout-block.type-image_body, .layout-block.type-chart_body";
      const numberedCaptionPattern = /^(?:(?:fig(?:ure)?s?[.,]?|tables?[.,]?)(?![a-z])|[图表])\s*(?:[1-9]\d*|[IVXⅠ-Ⅻ]+|[一二三四五六七八九十]{1,3})\b/i;
      // 仅将其他带编号的题注视为间隔屏障；同一图/表的续行说明（如单独拆出的 "表1" + 标题行）不阻断匹配。
      const numberedCaptions = [...page.querySelectorAll(".type-image_caption, .type-chart_caption, .type-table_caption, .layout-caption")]
        .filter(node => node !== captionElement && node !== captionBoxNode && numberedCaptionPattern.test(node.textContent.replace(/\s+/g, " ").trim()))
        .map(node => parseLayoutBlockBox(node))
        .filter(Boolean);
      let best = null;
      let bestScore = Infinity;
      const narrowCaption = capBox.width < 22;
      for (const candidate of page.querySelectorAll(selector)) {
        const hasMedia = kind === "table"
          ? Boolean(candidate.querySelector("table, img"))
          : Boolean(candidate.querySelector("img"));
        if (!hasMedia) continue;
        const candBox = parseLayoutBlockBox(candidate);
        if (!candBox) continue;
        const hOverlap = Math.max(0, Math.min(capBox.right, candBox.right) - Math.max(capBox.left, candBox.left));
        const vOverlap = Math.max(0, Math.min(capBox.bottom, candBox.bottom) - Math.max(capBox.top, candBox.top));
        const vGap = Math.max(0, candBox.top - capBox.bottom, capBox.top - candBox.bottom);
        const hGap = Math.max(0, candBox.left - capBox.right, capBox.left - candBox.right);
        const verticalMatch = narrowCaption
          ? (vGap <= 28 && (hOverlap > 0 || hGap <= 25))
          : ((hOverlap > 0 && vGap <= 26) || (hGap <= 8 && vGap <= 18));
        const horizontalMatch = vOverlap > 0 && hGap <= 14;
        if (!verticalMatch && !horizontalMatch) continue;
        const minY = Math.min(capBox.cy, candBox.cy);
        const maxY = Math.max(capBox.cy, candBox.cy);
        const blockedByCaption = verticalMatch && numberedCaptions.some(other =>
          other.cy > minY && other.cy < maxY
          && Math.min(other.right, candBox.right) > Math.max(other.left, candBox.left)
        );
        if (blockedByCaption) continue;
        // 常规排版中图注多在图下方、表注多在表上方，作为同距候选的偏向。
        const directionPenalty = (kind === "figure" && candBox.top >= capBox.bottom - 0.5)
          || (kind === "table" && capBox.top >= candBox.bottom - 0.5)
          ? 3 : 0;
        const score = vGap + hGap * 1.2 + directionPenalty - Math.min(hOverlap, 20) * 0.05;
        if (score < bestScore) {
          bestScore = score;
          best = candidate;
        }
      }
      return best;
    }
    if (kind === "figure") {
      const figure = captionElement.closest("figure.litmtrans-figure");
      if (figure?.querySelector("img")) return figure;
    }
    const isStreamBoundary = node => !node || node.matches("h1, h2, h3, h4, h5, h6, .caption-like, figcaption");
    const matchStreamTable = node => {
      if (node.matches(".litmtrans-table-wrap, table")) return node;
      return node.querySelector?.(".litmtrans-table-wrap, table") || null;
    };
    const matchStreamImage = node => {
      if (node.matches("figure.litmtrans-figure, img")) return node;
      return node.querySelector?.("img") ? node : null;
    };
    const directions = kind === "table"
      ? ["nextElementSibling", "previousElementSibling"]
      : ["previousElementSibling", "nextElementSibling"];
    const scanStream = (matcher) => {
      for (const direction of directions) {
        let cursor = captionElement[direction];
        let steps = 0;
        while (cursor && steps < 3) {
          if (!cursor.classList?.contains("litmtrans-sync-anchor")) {
            if (isStreamBoundary(cursor)) break;
            const hit = matcher(cursor);
            if (hit) return hit;
            steps++;
          }
          cursor = cursor[direction];
        }
      }
      return null;
    };
    if (kind === "table") {
      return scanStream(matchStreamTable)
        || scanStream(node => (node.matches("figure.litmtrans-figure") && !node.querySelector("figcaption") && node.querySelector("img") ? node : null));
    }
    return scanStream(matchStreamImage);
  }

  function cleanPreviewTableClone(table) {
    const clone = table.cloneNode(true);
    clone.querySelector("colgroup[data-layout-fit-columns]")?.remove();
    clone.style.removeProperty("width");
    clone.style.removeProperty("height");
    clone.style.removeProperty("table-layout");
    clone.style.removeProperty("font-size");
    return clone;
  }

  async function renderOffscreenTranslatedImageURL(host) {
    const ready = translatedImagePreviewDataURL(host);
    if (ready) return ready;
    const image = host?.querySelector("img:not(.layout-image-cleaned)");
    const src = image?.getAttribute("src") || image?.dataset?.layoutImageSrc || "";
    if (!src) return "";
    const labels = [...(host?.querySelectorAll(".layout-image-label") || [])];
    if (!labels.length || host?._litmtransImageLabelFit || !window.LitMTrans?.LayoutImages?.restoreImageLabel) {
      return src;
    }
    const signature = `${src}|${labels.map(label => label.textContent).join("\u001f")}`;
    if (host._litmtransTranslatedPreviewCache?.signature === signature) {
      return host._litmtransTranslatedPreviewCache.url;
    }
    const loaded = await new Promise(resolve => {
      const probe = new Image();
      probe.onload = () => resolve(probe);
      probe.onerror = () => resolve(null);
      probe.src = src;
    });
    if (!loaded?.naturalWidth || !loaded?.naturalHeight) return src;
    const canvas = document.createElement("canvas");
    canvas.width = loaded.naturalWidth;
    canvas.height = loaded.naturalHeight;
    try {
      const ctx = canvas.getContext("2d");
      ctx.drawImage(loaded, 0, 0);
      const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      const combined = ctx.createImageData(canvas.width, canvas.height);
      combined.data.set(pixels);
      const protectedBoxes = JSON.parse(host.dataset.protectedBoxes || "[]");
      const labelBoxes = labels.map(label => JSON.parse(label.dataset.box));
      const labelItems = labels.map((label, i) => {
        let poly = null;
        if (label.dataset.poly) {
          try {
            const parsed = JSON.parse(label.dataset.poly);
            if (Array.isArray(parsed) && parsed.length === 4) poly = parsed;
          } catch (_) {}
        }
        return { bbox: labelBoxes[i], poly };
      });
      const rotateBox = box => [1 - box[3], box[0], 1 - box[1], box[2]];
      let rotatedPixels = null;
      const drawItems = [];
      for (const [index, label] of labels.entries()) {
        const rawRotation = Number(label.dataset.rotation) || 0;
        const rotated = rawRotation === -90;
        const poly = labelItems[index].poly;
        if (!rotated && rawRotation !== 0 && poly) {
          const restoredTilted = window.LitMTrans.LayoutImages.restoreRotatedImageLabel?.(
            pixels,
            canvas.width,
            canvas.height,
            poly,
            protectedBoxes,
            label.dataset.sourceText,
            labelItems.filter((_, other) => other !== index)
          );
          if (!restoredTilted) continue;
          window.LitMTrans.LayoutImages.applyRestoredImageLabel?.(combined.data, pixels, canvas.width, canvas.height, restoredTilted);
          drawItems.push({
            text: label.textContent,
            tilted: true,
            angle: restoredTilted.angle,
            center: restoredTilted.center,
            width: restoredTilted.width,
            height: restoredTilted.height,
            sourceHeight: restoredTilted.sourceHeight,
            color: restoredTilted.color
          });
          continue;
        }
        if (rotated && !rotatedPixels) {
          const turn = document.createElement("canvas");
          turn.width = canvas.height;
          turn.height = canvas.width;
          const turnCtx = turn.getContext("2d");
          turnCtx.translate(turn.width, 0);
          turnCtx.rotate(Math.PI / 2);
          turnCtx.drawImage(loaded, 0, 0);
          rotatedPixels = turnCtx.getImageData(0, 0, turn.width, turn.height).data;
          turn.width = turn.height = 1;
        }
        const sourceWidth = rotated ? canvas.height : canvas.width;
        const sourceHeight = rotated ? canvas.width : canvas.height;
        const box = rotated ? rotateBox(labelBoxes[index]) : [...labelBoxes[index]];
        if (!rotated) box[2] = Math.min(1, box[2] + 4 / canvas.width);
        const restoredRaw = window.LitMTrans.LayoutImages.restoreImageLabel(
          rotated ? rotatedPixels : pixels,
          sourceWidth,
          sourceHeight,
          box,
          rotated ? protectedBoxes.map(rotateBox) : protectedBoxes,
          label.dataset.sourceText,
          labelBoxes.filter((_, other) => other !== index).map(other => rotated ? rotateBox(other) : other)
        );
        const rawBox = labelBoxes[index];
        if (!restoredRaw && !rotated && ((rawBox[3] - rawBox[1]) > .22 || (rawBox[2] - rawBox[0]) * (rawBox[3] - rawBox[1]) > .10)) {
          continue;
        }
        const restored = restoredRaw || {
          box: box.map((value, axis) => Math.round(value * (axis % 2 ? sourceHeight : sourceWidth))),
          width: 0,
          height: 0,
          pixels: [],
          color: [20, 20, 20],
          fallbackColor: window.LitMTrans.LayoutImages.imageLabelFallbackColor(rotated ? rotatedPixels : pixels, sourceWidth, sourceHeight, box)
        };
        if (window.LitMTrans.LayoutImages.applyRestoredImageLabel) {
          window.LitMTrans.LayoutImages.applyRestoredImageLabel(combined.data, pixels, canvas.width, canvas.height, restored, rotated);
        } else {
          const [x0, y0] = restored.box;
          for (let y = 0; y < restored.height; y++) {
            for (let x = 0; x < restored.width; x++) {
              const at = (y * restored.width + x) * 4;
              const target = rotated
                ? ((canvas.height - 1 - (x0 + x)) * canvas.width + y0 + y) * 4
                : ((y0 + y) * canvas.width + x0 + x) * 4;
              if (restored.pixels[at] === pixels[target] && restored.pixels[at + 1] === pixels[target + 1]
                && restored.pixels[at + 2] === pixels[target + 2]) continue;
              for (let c = 0; c < 4; c++) combined.data[target + c] = restored.pixels[at + c];
            }
          }
        }
        drawItems.push({
          text: label.textContent,
          rotated,
          box,
          sourceHeight,
          restored
        });
      }
      if (!drawItems.length) return src;
      ctx.putImageData(combined, 0, 0);
      const fontFamily = getComputedStyle(host).fontFamily || "sans-serif";
      ctx.textBaseline = "middle";
      ctx.textAlign = "center";
      for (const item of drawItems) {
        if (item.tilted) {
          const labelWidth = Math.max(1, item.width);
          const labelHeight = Math.max(1, item.height);
          let size = Math.min(labelHeight, item.sourceHeight) * 0.8;
          ctx.font = `${size}px ${fontFamily}`;
          size *= Math.min(1, labelWidth / Math.max(1, ctx.measureText(item.text).width));
          size = Math.max(size, Math.min(labelHeight * 0.75, 8));
          ctx.font = `${size}px ${fontFamily}`;
          ctx.save();
          ctx.translate(item.center[0], item.center[1]);
          ctx.rotate(item.angle * Math.PI / 180);
          ctx.fillStyle = `rgb(${item.color.join(",")})`;
          ctx.fillText(item.text, 0, 0);
          ctx.restore();
          continue;
        }
        const [x0, y0, x1, y1] = item.restored.box;
        const labelWidth = Math.max(1, x1 - x0);
        const labelHeight = Math.max(1, y1 - y0);
        const cx = item.rotated ? (y0 + y1) / 2 : (x0 + x1) / 2;
        const cy = item.rotated ? canvas.height - (x0 + x1) / 2 : (y0 + y1) / 2;
        let size = Math.min(labelHeight, (item.box[3] - item.box[1]) * item.sourceHeight) * 0.8;
        ctx.font = `${size}px ${fontFamily}`;
        size *= Math.min(1, labelWidth / Math.max(1, ctx.measureText(item.text).width));
        size = Math.max(size, Math.min(labelHeight * 0.75, 8));
        ctx.font = `${size}px ${fontFamily}`;
        ctx.save();
        ctx.translate(cx, cy);
        if (item.rotated) ctx.rotate(-Math.PI / 2);
        if (item.restored.fallbackColor) {
          ctx.fillStyle = item.restored.fallbackColor;
          ctx.fillRect(-labelWidth / 2, -labelHeight / 2, labelWidth, labelHeight);
        }
        ctx.fillStyle = `rgb(${item.restored.color.join(",")})`;
        ctx.fillText(item.text, 0, 0);
        ctx.restore();
      }
      const dataURL = canvas.toDataURL("image/png");
      host._litmtransTranslatedPreviewCache = { signature, url: dataURL };
      return dataURL;
    } catch (_) {
      return src;
    } finally {
      canvas.width = canvas.height = 1;
    }
  }

  function findFormulaBlockForNumber(numberBlock) {
    if (!numberBlock?.classList?.contains("type-formula_number")) return null;
    const page = numberBlock.closest(".layout-page");
    const numBox = parseLayoutBlockBox(numberBlock);
    if (!page || !numBox) return null;
    let best = null;
    let bestScore = Infinity;
    for (const candidate of page.querySelectorAll(".layout-block.layout-formula, .layout-block.layout-image.type-interline_equation, .layout-block.layout-image.type-equation")) {
      const candBox = parseLayoutBlockBox(candidate);
      if (!candBox || candBox.left > numBox.right + 2) continue;
      const vOverlap = Math.max(0, Math.min(numBox.bottom, candBox.bottom) - Math.max(numBox.top, candBox.top));
      const vGap = Math.max(0, candBox.top - numBox.bottom, numBox.top - candBox.bottom);
      if (vOverlap <= 0 && vGap > 2.5) continue;
      const hGap = Math.max(0, numBox.left - candBox.right);
      const score = Math.abs(numBox.cy - candBox.cy) * 3 + vGap * 4 + hGap * 0.25;
      if (score < bestScore) {
        bestScore = score;
        best = candidate;
      }
    }
    return best;
  }

  function resolveEquationPreviewItem(target) {
    if (!target) return null;
    const paired = target.classList?.contains("type-formula_number") ? findFormulaBlockForNumber(target) : null;
    const source = paired || target;
    const tex = source.dataset?.formulaTex
      || source.querySelector?.("[data-formula-tex]")?.dataset?.formulaTex
      || source.getAttribute?.("title")
      || source.querySelector?.('annotation[encoding="application/x-tex"]')?.textContent
      || "";
    if (tex) {
      const clean = tex.trim().replace(/^\\\[|\\\]$/g, "").replace(/^\$\$|\$\$$/g, "").trim();
      const tagMatch = clean.match(/\\tag\s*\{([^{}]+)\}\s*,?\s*$/);
      const body = tagMatch ? clean.slice(0, tagMatch.index).replace(/,\s*$/, "").trim() : clean;
      const numberText = tagMatch
        ? `(${String(tagMatch[1] || "").trim()})`
        : (paired ? target.textContent.replace(/\s+/g, " ").trim() : "");
      return { tex: body || clean, number: numberText };
    }
    const img = source.querySelector?.("img:not(.layout-image-cleaned)");
    const imageURL = img?.getAttribute("src") || img?.dataset?.layoutImageSrc || "";
    if (imageURL) {
      return {
        imageURL,
        number: paired ? target.textContent.replace(/\s+/g, " ").trim() : ""
      };
    }
    return null;
  }

  function resolveLayoutCaptionText(captionElement, kind) {
    const base = captionElement.textContent.replace(/\s+/g, " ").trim();
    const page = captionElement.closest(".layout-page");
    if (!page || base.length > 20) return base;
    const capBox = parseLayoutBlockBox(captionElement.closest(".layout-block, .layout-flow-stream") || captionElement);
    if (!capBox) return base;
    const continuationSelector = kind === "table"
      ? ".layout-block.type-table_caption, .layout-block.layout-caption"
      : ".layout-block.type-image_caption, .layout-block.type-chart_caption, .layout-block.layout-caption";
    const numberedPattern = /^(?:(?:fig(?:ure)?s?[.,]?|tables?[.,]?)(?![a-z])|[图表])\s*(?:[1-9]\d*|[IVXⅠ-Ⅻ]+|[一二三四五六七八九十]{1,3})\b/i;
    const extra = [...page.querySelectorAll(continuationSelector)]
      .filter(node => node !== captionElement && !numberedPattern.test(node.textContent.replace(/\s+/g, " ").trim()))
      .map(node => ({ node, box: parseLayoutBlockBox(node) }))
      .filter(({ box }) => box && box.top >= capBox.top - 1 && box.top - capBox.bottom <= 5
        && Math.min(box.right, capBox.right + 35) > Math.max(box.left, capBox.left - 5))
      .sort((a, b) => a.box.top - b.box.top)[0];
    if (!extra) return base;
    const tail = extra.node.textContent.replace(/\s+/g, " ").trim();
    return tail ? `${base} ${tail}` : base;
  }

  function resolveLinkPreviewPayload(link) {
    const targetId = link?.dataset?.layoutReferenceTarget || "";
    const target = targetId ? document.getElementById(targetId) : null;
    if (!target) return null;
    const kind = link.dataset.layoutReferenceKind
      || (target.classList.contains("type-table_caption") ? "table"
        : (targetId.startsWith("litmtrans-figure-") ? "figure"
          : (targetId.startsWith("litmtrans-equation-") ? "equation" : "")));
    if (kind === "equation") {
      const ids = link.dataset.layoutReferenceTargets
        ? link.dataset.layoutReferenceTargets.split(",").filter(Boolean)
        : [targetId];
      const equations = ids.map(id => resolveEquationPreviewItem(document.getElementById(id))).filter(Boolean);
      return equations.length ? { kind: "equation", equations } : null;
    }
    if (kind !== "figure" && kind !== "table") return null;
    const media = findLayoutMediaBlockForCaption(target, kind);
    if (!media) return null;
    const caption = resolveLayoutCaptionText(target, kind);
    if (kind === "table") {
      const showTranslatedTable = state.settings?.translateTables !== false;
      if (media.classList.contains("layout-table-translation-host")) {
        if (showTranslatedTable) {
          const translatedTable = media.querySelector(".layout-translated-table table");
          if (translatedTable) return { kind, caption, table: cleanPreviewTableClone(translatedTable) };
        }
        const originalHost = media.querySelector(".layout-table-original");
        const originalTable = originalHost?.querySelector("table");
        if (originalTable) return { kind, caption, table: cleanPreviewTableClone(originalTable) };
        const originalImg = originalHost?.querySelector("img");
        const imageURL = originalImg?.getAttribute("src") || originalImg?.dataset?.layoutImageSrc || "";
        return imageURL ? { kind, caption, imageURL } : null;
      }
      const table = media.matches("table") ? media : media.querySelector("table");
      if (table) return { kind, caption, table: cleanPreviewTableClone(table) };
      const img = media.querySelector("img");
      const imageURL = img?.getAttribute("src") || img?.dataset?.layoutImageSrc || "";
      return imageURL ? { kind, caption, imageURL } : null;
    }
    const imageHost = media.matches(".layout-image-translation")
      ? media
      : media.querySelector(".layout-image-translation");
    const rawImg = (imageHost || media).querySelector("img:not(.layout-image-cleaned)");
    const originalURL = rawImg?.getAttribute("src") || rawImg?.dataset?.layoutImageSrc || "";
    if (!originalURL) return null;
    const showTranslatedImage = Boolean(state.settings?.translateImages);
    if (imageHost && showTranslatedImage) {
      const readyURL = translatedImagePreviewDataURL(imageHost);
      return {
        kind,
        caption,
        imageURL: readyURL || originalURL,
        asyncImageURL: readyURL ? null : () => renderOffscreenTranslatedImageURL(imageHost)
      };
    }
    return { kind, caption, imageURL: originalURL };
  }

  function positionLinkPreviewCard(card, anchorRect, anchorElement = null) {
    const margin = 10;
    const gap = 8;
    const container = anchorElement?.closest?.("#reader-split, .reader-workspace")
      || document.getElementById("reader-split")
      || document.querySelector(".reader-workspace");
    const containerRect = document.body.classList.contains("book-reader-open") ? null : container?.getBoundingClientRect?.();
    const minLeft = Math.max(margin, (containerRect?.left ?? 0) + margin);
    const maxRight = Math.min(window.innerWidth - margin, (containerRect?.right ?? window.innerWidth) - margin);
    const minTop = Math.max(margin, (containerRect?.top ?? 0) + margin);
    const maxBottom = Math.min(window.innerHeight - margin, (containerRect?.bottom ?? window.innerHeight) - margin);
    const availWidth = Math.max(200, maxRight - minLeft);
    const availHeight = Math.max(160, maxBottom - minTop);
    card.style.maxWidth = `${Math.round(Math.min(560, availWidth))}px`;
    card.style.maxHeight = `${Math.round(Math.min(460, availHeight))}px`;

    const rect = card.getBoundingClientRect();
    const spaceBelow = maxBottom - (anchorRect.bottom + gap);
    const spaceAbove = (anchorRect.top - gap) - minTop;
    const spaceRight = maxRight - (anchorRect.right + gap);
    const spaceLeft = (anchorRect.left - gap) - minLeft;
    const fitsBelow = rect.height <= spaceBelow;
    const fitsAbove = rect.height <= spaceAbove;
    const fitsRight = rect.width <= spaceRight;
    const fitsLeft = rect.width <= spaceLeft;

    let left;
    let top;
    if (fitsBelow || fitsAbove) {
      top = (fitsBelow && (!fitsAbove || spaceBelow >= spaceAbove || anchorRect.bottom + gap + rect.height <= maxBottom))
        ? anchorRect.bottom + gap
        : anchorRect.top - gap - rect.height;
      left = Math.max(minLeft, Math.min(maxRight - rect.width, anchorRect.left));
    } else if (fitsLeft || fitsRight) {
      left = (fitsLeft && (!fitsRight || spaceLeft >= spaceRight))
        ? anchorRect.left - gap - rect.width
        : anchorRect.right + gap;
      top = Math.max(minTop, Math.min(maxBottom - rect.height, anchorRect.top));
    } else {
      // 上下左右均不足以完整容纳时，选垂直空间更大一侧并收缩卡片高度，避免覆盖超链接或越界被侧栏遮挡。
      const putBelow = spaceBelow >= spaceAbove;
      const clampedHeight = Math.max(120, Math.min(460, putBelow ? spaceBelow : spaceAbove));
      card.style.maxHeight = `${Math.round(clampedHeight)}px`;
      const resized = card.getBoundingClientRect();
      top = putBelow
        ? anchorRect.bottom + gap
        : Math.max(minTop, anchorRect.top - gap - resized.height);
      left = Math.max(minLeft, Math.min(maxRight - resized.width, anchorRect.left));
    }
    card.style.left = `${Math.round(left)}px`;
    card.style.top = `${Math.round(top)}px`;
  }

  function bookSectionPreview(pages, pane, reference) {
    const display = block => SentenceHighlight.decodeEntities(
      ((pane === "translation" && block.translatedText) || block.text || "").replace(/<[^>]+>/g, "")
    ).replace(/\s+/g, " ").trim();
    const key = token => String(parseLayoutChineseNumeral(token) || parseLayoutRomanNumeral(token) || token);
    for (const page of pages) {
      for (const [i, block] of page.blocks.entries()) {
        if (block.type !== "title") continue;
        const title = block.text.trim().normalize("NFKC");
        if (reference.kind === "appendix") {
          const code = title.match(/^(?:Appendix|附录)\s*([A-Z](?:\.\d+)?)(?![a-z\d])/i)?.[1];
          if (code?.toUpperCase() !== reference.number) continue;
        } else {
          const match = title.match(/^(?:([IVX]+|\d+(?:\.\d+)*)(?=[.):、\s])|第\s*([一二三四五六七八九十\dIVX]+)\s*[章节])/);
          if (!match || key(match[1] || match[2]) !== key(reference.number)) continue;
        }
        const intro = page.blocks.slice(i + 1).find(b => b.type === "text" && b.text);
        const text = intro ? display(intro) : "";
        const excerpt = text.length > 180 ? text.slice(0, 180).replace(/\\\([^)]*$/, "") + "…" : text;
        return { kind: "section", title: display(block), page: page.index, excerpt };
      }
    }
    return null;
  }

  function nativeReferencePayload({ pane, reference, book }) {
    const pages = state.data?.layout?.model?.pages || [];
    if (book && ["section", "appendix"].includes(reference.kind)) return bookSectionPreview(pages, pane, reference);
    if (book && reference.kind === "url") return { kind: "citation", entries: [reference.url] };
    if (book && !state.data?.layout?.nativePDF && reference.kind !== "citation") {
      const root = els[pane + "-pane"];
      const links = root?.querySelectorAll(`a[data-layout-reference-kind="${reference.kind}"]`) || [];
      for (const link of links) {
        const number = SentenceHighlight.bookReferences(link.textContent)[0]?.number || link.textContent.normalize("NFKC").match(/S?\d+(?:[.-]\d+)*/i)?.[0];
        if (number?.toUpperCase() !== reference.number) continue;
        const payload = resolveLinkPreviewPayload(link);
        if (payload) return payload;
      }
    }
    if (reference.kind === "citation") {
      const bibliography = SentenceHighlight.pdfBibliography(pages);
      if (book && !state.data?.layout?.nativePDF) {
        for (const { block } of SentenceHighlight.pdfBibliographyBlocks(pages)) {
          const match = block.text.match(/^\s*<sup>(\d+)<\/sup>(.*)/s);
          if (match) bibliography.set(match[1], `[${match[1]}] ${SentenceHighlight.decodeEntities(match[2].replace(/<[^>]+>/g, ""))}`);
        }
      }
      const entries = (reference.numbers || [reference.number]).map(number => bibliography.get(number)).filter(Boolean);
      return entries.length ? { kind: "citation", entries } : null;
    }
    if (reference.kind === "equation") {
      for (const page of pages) {
        if (book && !state.data?.layout?.nativePDF) {
          for (const block of page.blocks) {
            if (block.kind !== "formula") continue;
            const { number, body } = splitTeXEquationTag(block.formulas?.[0] || block.text);
            if (number === reference.number) return { kind: "equation", equations: [{ number: `(${number})`, tex: body }] };
          }
        }
        const equation = page.blocks.find(block => block.type === "interline_equation" && block.imageURL
          && block.equationNumber === reference.number);
        if (equation) return { kind: "equation", equations: [{ number: `(${reference.number})`, imageURL: equation.imageURL }] };
      }
      return null;
    }
    const isFigure = reference.kind === "figure";
    const captionType = isFigure ? "image_caption" : "table_caption";
    for (const page of pages) {
      const captions = page.blocks.filter(block => block.type === captionType);
      const caption = captions.find(block => {
        const lead = (book ? SentenceHighlight.bookReferences : SentenceHighlight.pdfReferences)(String(block.text || ""))[0];
        return lead?.kind === reference.kind && lead.number === reference.number && lead.start < 4;
      });
      if (!caption?.bbox) continue;
      const text = pane === "translation" ? caption.translatedText || caption.text : caption.text;
      const distance = (block, target) => Math.hypot(
        Math.max(0, target.bbox[0] - block.bbox[2], block.bbox[0] - target.bbox[2]),
        Math.max(0, target.bbox[1] - block.bbox[3], block.bbox[1] - target.bbox[3])
      );
      if (book && !isFigure && !state.data.layout.nativePDF) {
        const table = page.blocks.filter(block => block.type === "table_body" && block.imageURL && block.bbox)
          .sort((a, b) => distance(a, caption) - distance(b, caption))[0];
        if (table) return { kind: "table", caption: text, imageURL: table.imageURL };
      }
      if (isFigure) {
        const figure = page.blocks.filter(block => block.imageURL && block.bbox?.length === 4
          && ["image", "image_body", "chart_body"].includes(block.type))
          .sort((a, b) => distance(a, caption) - distance(b, caption))[0];
        if (!figure) continue;
        const translated = pane === "translation" && state.data.layout.nativePDF?.figureURLs?.[figure.id];
        return { kind: "figure", caption: text, imageURL: translated || figure.imageURL };
      }
      const cells = page.blocks.filter(block => block.bbox?.length === 4
        && block.semanticRole === "table_text"
        && !captions.some(other => other !== caption && other.bbox && distance(block, other) < distance(block, caption)));
      const referenceBox = caption.referenceBox;
      if (!referenceBox && !cells.length) continue;
      const boxes = referenceBox ? [referenceBox] : cells.map(block => block.bbox);
      const bbox = [
        Math.max(0, (Math.min(...boxes.map(box => box[0])) - 5) / page.width),
        Math.max(0, (Math.min(...boxes.map(box => box[1])) - 5) / page.height),
        Math.min(1, (Math.max(...boxes.map(box => box[2])) + 5) / page.width),
        Math.min(1, (Math.max(...boxes.map(box => box[3])) + 5) / page.height)
      ];
      const rows = [];
      for (const cell of cells.filter(block => block.text).sort((a, b) => a.bbox[1] - b.bbox[1])) {
        const last = rows.at(-1);
        if (last && cell.bbox[1] - last.top <= 5) last.cells.push(cell);
        else rows.push({ top: cell.bbox[1], cells: [cell] });
      }
      const fallbackTable = rows.length ? document.createElementNS(document.documentElement.namespaceURI, "table") : null;
      for (const row of rows) {
        const tr = fallbackTable.insertRow();
        for (const cell of row.cells.sort((a, b) => a.bbox[0] - b.bbox[0])) {
          tr.insertCell().textContent = pane === "translation" && state.settings?.translateTables !== false
            ? cell.translatedText || cell.text : cell.text;
        }
      }
      return { kind: "table", caption: text, fallbackTable, cacheKey: JSON.stringify([pane, page.index, bbox]),
        asyncImageURL: async () => {
          const request = { pane, pageNumber: page.index, bbox, nativeReference: true };
          const result = await hostCall("render-pdf-page-background", request);
          if (result?.dataURL || pane === "source") return result?.dataURL;
          return (await hostCall("render-pdf-page-background", { ...request, pane: "source" }))?.dataURL;
        } };
    }
    return null;
  }

  function bindReferenceLinkPreview() {
    let card = document.getElementById("layout-link-preview");
    if (!card) {
      card = document.createElement("div");
      card.id = "layout-link-preview";
      card.className = "layout-link-preview";
      card.setAttribute("role", "tooltip");
      card.hidden = true;
      document.body.appendChild(card);
    }
    let activeLink = null;
    let showTimer = null;
    let hideTimer = null;
    let serial = 0;

    const suppressTitle = link => {
      if (!link || link.dataset.savedPreviewTitle !== undefined) return;
      const current = link.getAttribute("title");
      if (current != null) {
        link.dataset.savedPreviewTitle = current;
        link.removeAttribute("title");
      }
    };
    const restoreTitle = link => {
      if (!link || link.dataset.savedPreviewTitle === undefined) return;
      link.setAttribute("title", link.dataset.savedPreviewTitle);
      delete link.dataset.savedPreviewTitle;
    };
    const hideCard = () => {
      clearTimeout(showTimer);
      clearTimeout(hideTimer);
      showTimer = null;
      hideTimer = null;
      serial++;
      if (activeLink) {
        restoreTitle(activeLink);
        activeLink = null;
      }
      card.hidden = true;
      card.replaceChildren();
    };
    const scheduleHide = () => {
      clearTimeout(showTimer);
      showTimer = null;
      clearTimeout(hideTimer);
      hideTimer = setTimeout(hideCard, 180);
    };
    const showForLink = (link, payload = resolveLinkPreviewPayload(link), anchor = link?.getBoundingClientRect()) => {
      if (!payload) return;
      const currentSerial = ++serial;
      if (activeLink && activeLink !== link) restoreTitle(activeLink);
      activeLink = link;
      suppressTitle(link);

      const content = document.createDocumentFragment();
      let imgEl = null;
      let fallback = null;
      if (payload.kind === "section") {
        const title = document.createElement("strong");
        title.textContent = payload.title + " · 第" + payload.page + "页";
        content.appendChild(title);
        if (payload.excerpt) {
          const excerpt = document.createElement("div");
          excerpt.className = "layout-link-preview-citation";
          safeSetElementHTML(excerpt, Markdown.renderInline(payload.excerpt));
          content.appendChild(excerpt);
        }
      } else if (payload.kind === "citation") {
        for (const text of payload.entries) {
          const entry = document.createElement("div");
          entry.className = "layout-link-preview-citation";
          entry.textContent = text;
          content.appendChild(entry);
        }
      } else if (payload.kind === "equation" && payload.equations?.length) {
        const list = document.createElement("div");
        list.className = "layout-link-preview-equations";
        for (const item of payload.equations) {
          const row = document.createElement("div");
          row.className = "layout-link-preview-equation-row";
          if (item.tex) {
            const math = document.createElement("div");
            math.className = "layout-link-preview-equation-math";
            const rendered = Markdown?.renderTeX
              ? Markdown.renderTeX(item.tex, true)
              : U.escapeHTML(item.tex);
            safeSetElementHTML(math, rendered);
            row.appendChild(math);
          } else if (item.imageURL) {
            const eqImg = document.createElement("img");
            eqImg.className = "layout-link-preview-equation-image";
            eqImg.alt = item.number || "";
            eqImg.src = item.imageURL;
            eqImg.addEventListener("load", () => {
              if (currentSerial === serial && !card.hidden) {
                positionLinkPreviewCard(card, activeLink?.getBoundingClientRect() || anchor, activeLink);
              }
            }, { once: true });
            row.appendChild(eqImg);
          }
          if (item.number) {
            const num = document.createElement("span");
            num.className = "layout-link-preview-equation-num";
            num.textContent = item.number;
            row.appendChild(num);
          }
          list.appendChild(row);
        }
        content.appendChild(list);
      } else if (payload.table) {
        const wrap = document.createElement("div");
        wrap.className = "layout-link-preview-table-wrap";
        wrap.appendChild(payload.table);
        content.appendChild(wrap);
      } else if (payload.imageURL || payload.asyncImageURL) {
        if (payload.fallbackTable) {
          fallback = document.createElement("div");
          fallback.className = "layout-link-preview-table-wrap";
          fallback.appendChild(payload.fallbackTable);
          content.appendChild(fallback);
        }
        imgEl = document.createElement("img");
        imgEl.className = "layout-link-preview-image";
        imgEl.alt = payload.caption || "";
        imgEl.hidden = Boolean(fallback);
        if (payload.imageURL) imgEl.src = payload.imageURL;
        imgEl.addEventListener("load", () => {
          if (currentSerial === serial && !card.hidden) {
            if (fallback) {
              fallback.hidden = true;
              imgEl.hidden = false;
            }
            positionLinkPreviewCard(card, link?.getBoundingClientRect() || anchor, link);
          }
        }, { once: true });
        content.appendChild(imgEl);
      }
      if (payload.caption) {
        const caption = document.createElement("div");
        caption.className = "layout-link-preview-caption";
        caption.textContent = payload.caption;
        content.appendChild(caption);
      }
      // 章节摘录不需要交互，允许直接移到浮层下方的相邻引用。
      card.style.pointerEvents = payload.kind === "section" ? "none" : "";
      card.replaceChildren(content);
      card.hidden = false;
      positionLinkPreviewCard(card, anchor, link);
      if (imgEl && payload.asyncImageURL) {
        void payload.asyncImageURL().then(url => {
          if (currentSerial !== serial || card.hidden || !imgEl.isConnected || !url || url === imgEl.src) return;
          imgEl.addEventListener("load", () => {
            if (currentSerial === serial && !card.hidden) {
              positionLinkPreviewCard(card, link?.getBoundingClientRect() || anchor, link);
            }
          }, { once: true });
          imgEl.src = url;
        }).catch(() => {});
      }
    };

    let nativeCrops = new Map();
    let nativeDocumentKey = "";
    document.addEventListener("litmtrans-native-reference", event => {
      const detail = event.detail;
      if (!detail?.book && document.body.classList.contains("book-reader-open")) return;
      const payload = detail?.reference && nativeReferencePayload(detail);
      if (!payload) {
        if (!activeLink) scheduleHide();
        return;
      }
      clearTimeout(hideTimer);
      clearTimeout(showTimer);
      const documentKey = JSON.stringify([state.data?.item?.documentID, state.data?.parsed?.meta?.parseRevisionID, state.data?.layout?.nativePDF?.revision]);
      if (nativeDocumentKey !== documentKey) {
        nativeDocumentKey = documentKey;
        nativeCrops = new Map();
      }
      if (payload.cacheKey) {
        const render = payload.asyncImageURL;
        const cache = nativeCrops;
        payload.asyncImageURL = () => {
          if (!cache.has(payload.cacheKey)) {
            cache.set(payload.cacheKey, render().then(url => {
              if (!url) cache.delete(payload.cacheKey);
              return url;
            }, () => { cache.delete(payload.cacheKey); }));
          }
          return cache.get(payload.cacheKey);
        };
      }
      showForLink(null, payload, detail.reference.anchor);
    });

    document.addEventListener("mouseover", event => {
      const link = event.target?.closest?.("a[data-layout-reference-target]");
      if (!link) return;
      const targetId = link.dataset.layoutReferenceTarget || "";
      const kind = link.dataset.layoutReferenceKind
        || (targetId.startsWith("litmtrans-figure-") ? "figure"
          : (targetId.startsWith("litmtrans-equation-") ? "equation" : ""));
      if (!kind) return;
      clearTimeout(hideTimer);
      hideTimer = null;
      if (activeLink === link && !card.hidden) return;
      clearTimeout(showTimer);
      showTimer = setTimeout(() => {
        if (!link.isConnected) return;
        showForLink(link);
      }, 90);
    });
    document.addEventListener("mouseout", event => {
      const fromLink = event.target?.closest?.("a[data-layout-reference-target]");
      if (!fromLink) return;
      const to = event.relatedTarget;
      if (to && (fromLink.contains(to) || card.contains(to))) return;
      if (activeLink === fromLink || showTimer) scheduleHide();
    });
    card.addEventListener("mouseenter", () => {
      clearTimeout(hideTimer);
      hideTimer = null;
    });
    card.addEventListener("mouseleave", event => {
      const to = event.relatedTarget;
      if (to && activeLink && activeLink.contains(to)) return;
      scheduleHide();
    });
    document.addEventListener("scroll", event => {
      if (card.hidden) return;
      if (event.target instanceof Node && card.contains(event.target)) return;
      hideCard();
    }, true);
    document.addEventListener("click", event => {
      if (card.hidden) return;
      if (event.target instanceof Node && card.contains(event.target)) return;
      hideCard();
    }, true);
    document.addEventListener("keydown", event => {
      if (event.key === "Escape" && !card.hidden) hideCard();
    });
  }

  const sentenceTextExcluded = "[hidden], .katex-mathml, .layout-line-debug-box";

  function rememberSentenceSource(node, box, parts, allowFallback = true) {
    node.dataset.sentenceSource = "";
    node.litmtransSentenceSource = { box, parts, allowFallback };
  }

  function clearSentenceHighlight() {
    sentenceHighlightRequest++;
    SentenceHighlight.clear(document);
    void hostCall("reader-sentence-highlight").catch(() => {});
    if (translatedPDF?.available) void hostCall("reader-sentence-highlight", { pane: "translation" }).catch(() => {});
  }

  function updateSentenceHighlightControl() {
    const layout = state.mode === "layout";
    const check = els["sentence-highlight-check"];
    const translation = els["translation-layout"];
    els["sentence-highlight-control"].hidden = !layout;
    check.disabled = !layout || state.readerView !== "both"
      || (state.data?.layout?.nativePDF ? !translatedPDF?.available || !sourcePDFAvailable : translation.hidden);
    const enabled = !check.disabled && check.checked;
    if (enabled === sentenceHighlightEnabled) return;
    sentenceHighlightEnabled = enabled;
    translation.toggleAttribute("data-sentence-highlight", enabled);
    sentenceHighlightRequest++;
    SentenceHighlight.clear(document);
    void hostCall("reader-sentence-highlight", { enabled }).catch(() => {});
    if (translatedPDF?.available) void hostCall("reader-sentence-highlight", { pane: "translation", enabled }).catch(() => {});
  }

  function nativePDFMediaAt(pageNumber, point) {
    const page = state.data?.layout?.model?.pages?.find(page => page.index === pageNumber);
    if (!page || !point) return null;
    const matches = page.blocks.filter(block => block.imageURL && block.bbox?.length === 4
      && SentenceHighlight.contains(block.bbox.map((value, index) => value / (index % 2 ? page.height : page.width)), point));
    return matches.sort((a, b) => (a.bbox[2] - a.bbox[0]) * (a.bbox[3] - a.bbox[1])
      - (b.bbox[2] - b.bbox[0]) * (b.bbox[3] - b.bbox[1]))[0] || null;
  }

  function openBabelDocMedia({ pane, page, point }) {
    const block = nativePDFMediaAt(page, point);
    if (!block) return false;
    const label = block.type === "interline_equation" ? "公式" : "图片";
    const url = block.imageURL;
    const displayURL = pane === "translation" ? state.data?.layout?.nativePDF?.figureURLs?.[block.id] : "";
    openImagePreview({ name: `${block.id}.png`, mimeType: inferImageMimeType(url, "image/png"), url, displayURL,
      quote: { type: "image", text: label, imageAlt: label, pane, origin: "zotero-reader", readerMode: "layout",
        page, nativePageIndex: page - 1, blockID: block.id, imageSrc: url, anchorPoint: point, pdfReaderView: state.readerView,
        nativePDFRevision: pane === "translation" ? state.data?.layout?.nativePDF?.revision : "" }
    });
    return true;
  }

  async function highlightNativePDFPair({ pane, page, point }, book = false) {
    const modelPage = state.data?.layout?.model?.pages?.find(item => item.index === page);
    if (!modelPage) return;
    const opposite = pane === "translation" ? "source" : "translation";
    const pairs = [];
    let paragraphIndex = 0;
    for (const block of modelPage.blocks) {
      if (!block.translatable || !block.text || !block.translatedText || !block.bbox?.length) continue;
      const box = block.bbox.map((value, index) => value / (index % 2 ? modelPage.height : modelPage.width));
      if (pane === "source" && !SentenceHighlight.contains(box, point, .018)) continue;
      const translation = SentenceHighlight.decodeEntities(block.translatedText.replace(/<\/?(?:sup|sub|strong|em|b|i)>/gi, ""));
      const { nativeSentenceText } = SentenceHighlight;
      const aligned = SentenceHighlight.pairs(nativeSentenceText(block.text), nativeSentenceText(translation));
      if (!aligned.length) continue;
      const currentParagraph = aligned.length > 1 ? paragraphIndex++ : undefined;
      const allowFallback = aligned.length === 1;
      const sourceOccurrences = new Map();
      const translationOccurrences = new Map();
      const group = [];
      for (const pair of aligned) {
        const sourceText = block.text.slice(pair.sourceStart, pair.sourceEnd).trim();
        const translationText = translation.slice(pair.start, pair.end).trim();
        const sourceOcc = sourceOccurrences.get(sourceText) || 0;
        sourceOccurrences.set(sourceText, sourceOcc + 1);
        const translationOcc = translationOccurrences.get(translationText) || 0;
        translationOccurrences.set(translationText, translationOcc + 1);
        const entry = {
          group,
          localIndex: group.length,
          source: { text: sourceText, box, occurrence: sourceOcc, allowFallback, region: Boolean(pair.region),
            ...(currentParagraph !== undefined && { paragraphIndex: currentParagraph }) },
          translation: { text: translationText, box, occurrence: translationOcc, allowFallback, region: Boolean(pair.region),
            ...(currentParagraph !== undefined && { paragraphIndex: currentParagraph }) }
        };
        group.push(entry);
        pairs.push(entry);
      }
    }
    const request = ++sentenceHighlightRequest;
    try {
      if (book && !pairs.length) return;
      const found = await hostCall("reader-sentence-highlight", { pane, page, point, native: true, book, candidates: pairs.map(pair => pair[pane]) });
      if (request !== sentenceHighlightRequest) return;
      const match = found && pairs[found.index];
      if (book && !match) return;
      const oppositePayload = match
        ? {
          pane: opposite, page, native: true, book,
          targetIndex: match.localIndex,
          candidates: match.group.map(item => ({ ...item[opposite], allowFallback: true }))
        }
        : { pane: opposite };
      const other = await hostCall("reader-sentence-highlight", oppositePayload);
      if (book && request === sentenceHighlightRequest && other?.rects) {
        return { [pane]: found.rects, [opposite]: other.rects };
      }
    } catch (_) {}
  }

  function sentenceSourceBox(node, page, box = node.litmtransSentenceSource?.box) {
    if (!box?.length || node.closest("[hidden], [data-bg-redundant='1']")) return null;
    const { width, height } = layoutPageSourceSize(page);
    return box.map((value, index) => value / (index % 2 ? height : width));
  }

  function sentenceCandidates(node, page, box, paragraphIndex = 0) {
    const { parts, allowFallback } = node.litmtransSentenceSource;
    const references = page.litmtransSentenceReferences;
    const maskCitations = !node.closest(".refs, .flow-ref, .type-ref_text");
    const sourceParts = parts.map(part => {
      const holder = document.createElement("div");
      const html = part.html || Markdown.renderInline(String(part.text || ""));
      safeSetElementHTML(holder, maskCitations ? markLayoutCitationSupers(html, html) : html);
      return SentenceHighlight.textOffsets(holder, sentenceTextExcluded, maskCitations, references);
    });
    const source = sourceParts.map(part => part.text).join(" ");
    const sentenceSource = sourceParts.map(part => part.sentenceText).join(" ");
    const { text, nodes, sentenceText } = SentenceHighlight.textOffsets(node, sentenceTextExcluded, maskCitations, references);
    const { pairs, textRange, relativeRects } = SentenceHighlight;
    const pageBox = page.getBoundingClientRect();
    const occurrenceByText = new Map();
    const behindText = !node.matches(".layout-image-label");
    const candidates = pairs(sentenceSource, sentenceText).map(pair => {
      const phrase = source.slice(pair.sourceStart, pair.sourceEnd).trim();
      const occurrence = occurrenceByText.get(phrase) || 0;
      occurrenceByText.set(phrase, occurrence + 1);
      return {
        source: { text: phrase, box, occurrence: allowFallback ? occurrence : undefined, region: Boolean(pair.region) },
        behindText,
        rects: relativeRects(textRange(nodes, pair.start, pair.end), pageBox)
      };
    });
    if (allowFallback && candidates.length > 1 && candidates.every(candidate => candidate.rects.length)) {
      for (const candidate of candidates) candidate.source.paragraphIndex = paragraphIndex;
    }
    const visible = candidates.filter(candidate => candidate.rects.length);
    if (allowFallback && visible.length) {
      if (visible.length === 1) visible[0].source.allowFallback = true;
      else visible.push({
        source: { text: source.trim(), box, allowFallback: true, region: true },
        behindText,
        rects: relativeRects(textRange(nodes, 0, text.length), pageBox),
        whole: true
      });
    }
    return visible;
  }

  function paintLayoutSentence(page, candidate) {
    const style = document.documentElement.style;
    SentenceHighlight.paint(page, candidate.rects, {
      layer: candidate.behindText ? "paper" : "image",
      region: candidate.source.region,
      theme: { background: style.getPropertyValue("--reader-paper"), foreground: style.getPropertyValue("--reader-ink") }
    });
  }

  function layoutTranslationCandidates(node, page, point) {
    const box = node && sentenceSourceBox(node, page);
    const candidates = box ? sentenceCandidates(node, page, box) : [];
    const targetIndex = candidates.findIndex(candidate => !candidate.whole
      && candidate.rects.some(rect => SentenceHighlight.contains(rect, point)));
    return { candidates, targetIndex };
  }

  function highlightSentenceFromTranslation(event) {
    if (!sentenceHighlightEnabled || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey
        || !event.detail || event.detail > 1 || window.getSelection()?.isCollapsed === false) return false;
    const page = event.target.closest?.("#translation-layout .layout-page");
    if (!page) return false;
    const node = event.target.closest("[data-sentence-source]");
    const pageBox = page.getBoundingClientRect();
    const point = { x: (event.clientX - pageBox.left) / pageBox.width, y: (event.clientY - pageBox.top) / pageBox.height };
    const { candidates, targetIndex } = layoutTranslationCandidates(node, page, point);
    if (targetIndex < 0) {
      clearSentenceHighlight();
      return false;
    }
    sentenceHighlightRequest++;
    paintLayoutSentence(page, candidates[targetIndex]);
    void hostCall("reader-sentence-highlight", {
      page: Number(page.closest(".layout-page-wrap").dataset.page),
      targetIndex, candidates: candidates.map(candidate => candidate.source)
    }).catch(() => {});
    return true;
  }

  function layoutSourceCandidates(page, point) {
    if ([...page.querySelectorAll("[data-sentence-highlight-excluded]")].some(node => {
      const box = sentenceSourceBox(node, page, node.litmtransSentenceExcludedBox);
      return box && SentenceHighlight.contains(box, point);
    })) {
      return null;
    }
    return [...page.querySelectorAll("[data-sentence-source]")].map(node => ({
      node, box: sentenceSourceBox(node, page)
    })).filter(({ box }) => box && SentenceHighlight.contains(box, point, .012))
      .sort((a, b) => (a.box[2] - a.box[0]) * (a.box[3] - a.box[1]) - (b.box[2] - b.box[0]) * (b.box[3] - b.box[1]))
      .flatMap(({ node, box }, index) => sentenceCandidates(node, page, box, index));
  }

  async function bookLayoutSentence({ pane, page, point }) {
    const paper = els["translation-layout"].querySelector(`.layout-page-wrap[data-page="${page}"] .layout-page`);
    if (!paper?.clientWidth) return;
    let candidates, targetIndex;
    if (pane === "source") {
      candidates = layoutSourceCandidates(paper, point);
      if (!candidates) return null;
    } else {
      // 书页上没有DOM事件目标，用纸面坐标定位普通模式的译文节点。
      const bounds = paper.getBoundingClientRect();
      const x = bounds.left + point.x * bounds.width;
      const y = bounds.top + point.y * bounds.height;
      for (const node of paper.querySelectorAll("[data-sentence-source]")) {
        const rect = node.getBoundingClientRect();
        if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) continue;
        ({ candidates, targetIndex } = layoutTranslationCandidates(node, paper, point));
        if (targetIndex >= 0) break;
      }
      if (targetIndex === undefined || targetIndex < 0) return null;
    }
    if (!candidates.length) return null;
    const hit = await hostCall("reader-sentence-highlight", {
      book: true, page, point: pane === "source" ? point : undefined,
      targetIndex, candidates: candidates.map(item => item.source)
    });
    return hit ? { source: hit.rects, translation: candidates[hit.index].rects } : null;
  }

  function highlightSentenceFromPDF(pageNumber, point) {
    const page = els["translation-layout"].querySelector(`.layout-page-wrap[data-page="${Number(pageNumber)}"] .layout-page`);
    if (!page) {
      clearSentenceHighlight();
      return;
    }
    const candidates = layoutSourceCandidates(page, point);
    if (!candidates) {
      clearSentenceHighlight();
      return;
    }
    const request = ++sentenceHighlightRequest;
    SentenceHighlight.clear(document);
    void hostCall("reader-sentence-highlight", {
      page: pageNumber, point, candidates: candidates.map(candidate => candidate.source)
    }).then(result => {
      if (request !== sentenceHighlightRequest || !page.isConnected || !result) return;
      const candidate = candidates[result.index];
      const { rects } = candidate;
      paintLayoutSentence(page, candidate);
      const scroll = els["translation-scroll"];
      const viewport = scroll.getBoundingClientRect();
      const pageBox = page.getBoundingClientRect();
      const y = pageBox.top + rects[0][1] * pageBox.height;
      if (y < viewport.top || y >= viewport.bottom) {
        scroll._litmtransProgrammaticUntil = performance.now() + 260;
        scroll.scrollTop += y - viewport.top - scroll.clientHeight * .35;
      }
    }).catch(() => {});
  }

  function bindLayoutInteractions() {
    let menu = null;
    const removeMenu = () => {
      menu?.remove();
      menu = null;
    };
    document.addEventListener("click", event => {
      if (menu && !menu.contains(event.target)) removeMenu();
      if (event.button !== 0) return;
      if (event.target?.closest?.("a[href], a[data-layout-reference-target]") && !event.ctrlKey && !event.metaKey && !event.shiftKey) return;
      const tableTarget = event.target?.closest?.(".layout-table-translation-host, .layout-table-wrap table");
      if (tableTarget && readerPaneForTarget(tableTarget)
        && (state.settings?.translateTables !== false || !tableTarget.classList.contains("layout-table-translation-host"))
        && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        if (sentenceHighlightEnabled) clearSentenceHighlight();
        openLayoutTableViewer(tableTarget);
        return;
      }
      const formula = layoutFormulaTarget(event.target);
      if (formula && !event.ctrlKey && !event.metaKey && !event.shiftKey && !formula.closest("#layout-formula-lightbox")) {
        event.preventDefault();
        event.stopPropagation();
        if (sentenceHighlightEnabled) clearSentenceHighlight();
        openLayoutFormulaViewer(formula);
        return;
      }
      if (highlightSentenceFromTranslation(event)) return;
      const image = event.target?.closest?.(".layout-block.layout-image img, #source-content img, #translation-content img")
        || event.target?.closest?.(".layout-image-translation, .layout-block.layout-image")?.querySelector("img:not(.layout-image-cleaned)");
      if (image) {
        event.preventDefault();
        const pane = readerPaneForTarget(image);
        const srcUrl = String(image.currentSrc || image.src || "");
        const urlFileName = srcUrl.split("/").pop()?.split("?")[0] || "";
        const blockId = image.closest(".layout-block")?.dataset?.blockId || "";
        const mimeType = inferImageMimeType(srcUrl, "image/png");
        const ext = mimeType === "image/jpeg" ? ".jpg" : (mimeType === "image/svg+xml" ? ".svg" : `.${mimeType.replace("image/", "")}`);
        const name = blockId ? `${blockId}${ext}` : (urlFileName || `layout-image${ext}`);
        openImagePreview({
          name,
          mimeType,
          url: srcUrl,
          displayURL: state.settings?.translateImages ? translatedImagePreviewDataURL(image.closest(".layout-image-translation")) : "",
          quote: pane ? readerImageQuote(image, pane) : null
        });
      }
    }, true);
    document.addEventListener("contextmenu", event => {
      const pane = readerPaneForTarget(event.target);
      if (!pane) return;
      const formula = layoutFormulaTarget(event.target);
      event.preventDefault();
      removeMenu();
      menu = document.createElement("div");
      menu.className = "layout-formula-menu";
      const paneName = pane.id === "translation-pane" ? "translation" : "source";
      const image = event.target?.closest?.("img")
        || event.target?.closest?.(".layout-image-translation")?.querySelector("img:not(.layout-image-cleaned)");
      const selectionQuote = readerSelectionQuote(pane, event.target);
      const imageQuote = readerImageQuote(image, pane);
      const addAction = (label, action, disabled = false) => {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = label;
        button.disabled = disabled;
        button.addEventListener("click", () => {
          removeMenu();
          action();
        });
        menu.appendChild(button);
      };
      const addSeparator = () => {
        const separator = document.createElement("div");
        separator.className = "layout-formula-menu-separator";
        menu.appendChild(separator);
      };

      addAction("重新翻译", () => {
        els["translate-button"].click();
      }, !state.data?.parsed?.markdown || state.running.size > 0);
      addSeparator();

      if (formula) {
        addAction("在对话中提问…", () => askLayoutFormula(formula, event));
        addAction("复制TeX", () => { void copyText(formulaTeXWithoutTag(layoutFormulaTeX(formula))); });
      }
      else if (imageQuote) {
        addAction("在对话中提问…", () => {
          const srcUrl = String(image?.currentSrc || image?.src || "");
          const mimeType = inferImageMimeType(srcUrl, "image/png");
          void addImageDescriptorToComposer({
            name: imageQuote.imageAlt || "reader-image.png",
            mimeType,
            url: srcUrl,
            quote: imageQuote
          }).catch(error => toast(error.message || "读取图片失败", "error"));
        });
      }
      else if (selectionQuote) {
        addAction("在对话中提问…", () => prepareReaderAsk(selectionQuote));
      }
      addAction("要点提炼", () => els["key-points-button"].click(), !state.data?.parsed?.markdown);
      if (state.aiMode === "web") {
        addAction(
          "原文添加至AI",
          () => {
            void hostCall("deepseek-web-add-paper-source")
              .catch(error => toast(`添加论文原文失败：${error.message || error}`));
          }
        );
        addAction(
          "图形式添加至AI",
          () => {
            void hostCall("deepseek-web-add-paper-pages")
              .catch(error => toast(`添加论文页面图像失败：${error.message || error}`));
          }
        );
      }
      addSeparator();
      addAction(
        `${exportActionLabel(paneName)}为PDF`,
        () => exportReaderPDF(paneName),
        state.running.size > 0 || exportBusy || !hasCurrentExportContent(state.mode === "layout", paneName)
      );

      document.body.appendChild(menu);
      const rect = menu.getBoundingClientRect();
      const left = Math.max(4, Math.min(window.innerWidth - (rect.width || 180) - 8, event.clientX));
      const top = Math.max(4, Math.min(window.innerHeight - (rect.height || 220) - 8, event.clientY));
      menu.style.left = `${left}px`;
      menu.style.top = `${top}px`;
    }, true);
    document.addEventListener("keydown", event => {
      if (event.key === "Escape") {
        removeMenu();
        document.getElementById("layout-formula-lightbox")?.classList.remove("open");
      }
    });
  }

  function removeReferenceQuote(quote) {
    const identity = referenceQuoteIdentity(quote);
    state.referenceQuotes = state.referenceQuotes.filter(row => referenceQuoteIdentity(row) !== identity);
    renderSelection();
  }

  function referenceQuoteNode(quote, index, removable) {
    const item = normalizeReferenceQuote(quote);
    const row = document.createElement("div");
    row.className = "reference-quote";
    const open = document.createElement("button");
    open.type = "button";
    open.className = "reference-quote-open";
    const kind = item?.type === "formula" ? "公式" : (item?.type === "image" ? "图片" : "引用");
    const page = item?.pageLabel
      ? ` · 页码 ${item.pageLabel}`
      : (item?.page ? ` · 第 ${item.page} 页` : "");
    open.innerHTML = `<span>${kind} ${index + 1}${page}</span><strong></strong>`;
    open.querySelector("strong").textContent = item?.text || "";
    open.title = "在阅读区定位这条引用";
    open.addEventListener("click", () => revealReferenceQuote(item));
    row.appendChild(open);
    if (removable) {
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "reference-quote-remove";
      remove.textContent = "×";
      remove.title = "移除这条引用";
      remove.addEventListener("click", () => removeReferenceQuote(item));
      row.appendChild(remove);
    }
    return row;
  }

  function normalizedVisibleText(value) {
    return String(value || "").replace(/\s+/g, " ").trim();
  }

  function exactTextRange(root, wantedText) {
    if (!root || !wantedText) return null;
    const wanted = normalizedVisibleText(wantedText);
    if (!wanted) return null;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const positions = [];
    let searchable = "";
    let previousWhitespace = false;
    let node = null;
    while ((node = walker.nextNode())) {
      const value = String(node.nodeValue || "");
      for (let offset = 0; offset < value.length; offset++) {
        const whitespace = /\s/.test(value[offset]);
        if (whitespace) {
          if (previousWhitespace || !searchable) continue;
          searchable += " ";
          positions.push({ node, offset });
          previousWhitespace = true;
        }
        else {
          searchable += value[offset];
          positions.push({ node, offset });
          previousWhitespace = false;
        }
      }
    }
    let index = searchable.indexOf(wanted);
    let matchPositions = positions;
    let matchLength = wanted.length;
    if (index < 0) {
      const compactPositions = [];
      let compactSearchable = "";
      for (let offset = 0; offset < searchable.length; offset++) {
        if (searchable[offset] === " ") continue;
        compactSearchable += searchable[offset];
        compactPositions.push(positions[offset]);
      }
      const compactWanted = wanted.replace(/\s+/g, "");
      index = compactSearchable.indexOf(compactWanted);
      matchPositions = compactPositions;
      matchLength = compactWanted.length;
    }
    if (index < 0) return null;
    const start = matchPositions[index];
    const end = matchPositions[index + matchLength - 1];
    if (!start || !end) return null;
    const range = document.createRange();
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset + 1);
    return range;
  }

  function showReferenceFocus(rects) {
    document.getElementById("litmtrans-reference-focus")?.remove();
    const usable = Array.from(rects || []).filter(rect => rect && rect.width >= 2 && rect.height >= 2);
    if (!usable.length) return false;
    const overlay = document.createElement("div");
    overlay.id = "litmtrans-reference-focus";
    overlay.setAttribute("aria-hidden", "true");
    for (const rect of usable) {
      const segment = document.createElement("span");
      segment.style.cssText = `position:fixed;z-index:2147483646;pointer-events:none;box-sizing:border-box;left:${Math.max(0, rect.left - 4)}px;top:${Math.max(0, rect.top - 3)}px;width:${Math.max(9, rect.width + 8)}px;height:${Math.max(9, rect.height + 6)}px;border:3px solid #d89400;background:rgba(255,193,7,.22);box-shadow:0 0 0 2px rgba(216,148,0,.22),0 3px 12px rgba(0,0,0,.2);border-radius:3px`;
      overlay.appendChild(segment);
    }
    document.body.appendChild(overlay);
    requestAnimationFrame(() => overlay.classList.add("visible"));
    setTimeout(() => overlay.remove(), 4200);
    return true;
  }

  function imageLocatorKey(value) {
    const source = String(value || "").replace(/[?#].*$/, "").replace(/\\/g, "/");
    try {
      return decodeURIComponent(source).split("/").pop()?.toLowerCase() || source.toLowerCase();
    }
    catch (_) {
      return source.split("/").pop()?.toLowerCase() || source.toLowerCase();
    }
  }

  function switchToReferenceMode(item) {
    if (!["stream", "layout"].includes(item.readerMode) || item.readerMode === state.mode) return true;
    if (item.readerMode === "layout" && !state.data?.capabilities?.canUseLayoutReader) {
      toast("无法在Zotero PDF阅读器中打开这条引用", "warning");
      return false;
    }
    captureModeScrollPosition();
    state.modeUserSelected = true;
    state.mode = item.readerMode;
    if (state.mode === "layout") {
      state.syncScroll = true;
    }
    else {
      state.syncScroll = Boolean(state.settings?.streamSyncScroll ?? state.syncScroll);
    }
    els["sync-scroll-check"].checked = state.syncScroll;
    renderMode();
    void hostCall("save-reader-mode", { mode: state.mode }).catch(() => {});
    return true;
  }

  function revealReferenceQuote(quote) {
    const item = normalizeReferenceQuote(quote);
    if (!item) return;
    const localSource = state.data?.capabilities?.parseProvider === "babeldoc" && item.pane === "source"
      && item.readerMode === "layout" && item.page > 0;
    if (localSource || item.origin === "zotero-reader" || item.readerMode === "zotero-reader") {
      const jump = () => {
        const page = Math.max(1, Number(item.nativePageIndex ?? -1) + 1 || Number(item.page || 1));
        const hasCurrentRects = !item.nativePDFRevision || item.nativePDFRevision === state.data?.layout?.nativePDF?.revision;
        const highlightRects = hasCurrentRects ? item.pdfRects : [];
        const highlightRawRects = hasCurrentRects ? item.pdfRawRects : [];
        void hostCall("reader-preview-jump", { pane: item.pane, page, pageRatio: item.anchorPoint?.y ?? item.pdfRects[0]?.y,
          highlightRects, highlightRawRects, highlightText: item.type === "text" && !highlightRects.length && !highlightRawRects.length ? item.text : "" })
          .catch(error => toast(error.message || "无法定位PDF引用", "error"));
      };
      if (item.pane === "translation") {
        if (!state.data?.layout?.nativePDF || !switchToReferenceMode({ ...item, readerMode: "layout" })) return;
        state.readerView = item.pdfReaderView === "translation" ? "translation" : "both";
        renderReaderView();
        const request = translatedPDF;
        void request?.promise.then(() => {
          if (translatedPDF === request && request.available) jump();
        });
        return;
      }
      // Native-reader selections can now be displayed and selected inside the
      // workbench's embedded PDF. Prefer that already-open left pane so a
      // citation click does not unexpectedly leave this LitMTrans task.
      if (sourcePDFAvailable && switchToReferenceMode({ ...item, readerMode: "layout" })) {
        const wantedReaderView = item.pdfReaderView === "source" ? "source" : "both";
        if (state.readerView !== wantedReaderView) {
          state.readerView = wantedReaderView;
          renderReaderView();
        }
        jump();
        return;
      }
      // The genuine Zotero tab remains a compatibility fallback when the
      // embedded reader could not be opened for this attachment.
      void hostCall("reveal-native-reference", {
        page: item.page,
        pageLabel: item.pageLabel,
        nativePageIndex: item.nativePageIndex
      }).catch(error => toast(error.message || "无法返回Zotero PDF阅读器", "error"));
      return;
    }
    if (!switchToReferenceMode(item)) return;
    let sourcePane = item.pane !== "translation";
    if (state.readerView !== "both") {
      const targetHidden = (sourcePane && state.readerView === "translation")
        || (!sourcePane && state.readerView === "source");
      if (targetHidden) {
        state.readerView = sourcePane ? "source" : "translation";
        renderReaderView();
      }
    }
    const root = sourcePane ? els["source-pane"] : els["translation-pane"];
    let target = null;
    let exactRange = null;
    let pageTarget = null;
    if (item.type === "formula" && item.formulaTex) {
      target = [...root.querySelectorAll("[data-formula-tex], .layout-page .litmtrans-math")]
        .find(node => layoutFormulaTeX(node) === item.formulaTex) || null;
    }
    if (item.type === "image") {
      const candidates = [...root.querySelectorAll("img")];
      if (item.blockID) {
        target = [...root.querySelectorAll("[data-block-id]")]
          .find(node => node.dataset.blockId === item.blockID)?.querySelector("img") || null;
      }
      const wantedSource = String(item.imageSrc || "");
      const wantedKey = imageLocatorKey(wantedSource);
      target ||= candidates.find(node => {
        const sources = [node.getAttribute?.("src"), node.currentSrc, node.src].filter(Boolean).map(String);
        return sources.includes(wantedSource)
          || (wantedKey && sources.some(source => imageLocatorKey(source) === wantedKey));
      }) || null;
      if (!target && item.imageAlt) {
        const wantedAlt = normalizedVisibleText(item.imageAlt);
        target = candidates.find(node =>
          normalizedVisibleText(node.alt || node.title) === wantedAlt
        ) || null;
      }
    }
    if (item.type !== "image" && item.blockID) {
      target ||= [...root.querySelectorAll("[data-block-id]")].find(node => node.dataset.blockId === item.blockID) || null;
    }
    if (!target && item.page) {
      pageTarget = [...root.querySelectorAll(".layout-page-wrap")].find(node => Number(node.dataset.page) === item.page) || null;
    }
    pageTarget ||= item.page
      ? [...root.querySelectorAll(".layout-page-wrap")].find(node => Number(node.dataset.page) === item.page) || null
      : null;
    if (item.type === "text" && item.text) {
      exactRange = exactTextRange(target || pageTarget || root, item.text)
        || exactTextRange(pageTarget || root, item.text)
        || exactTextRange(root, item.text);
      if (exactRange) target = exactRange.startContainer.parentElement;
    }
    if (item.type !== "image" && !target && !exactRange) {
      const needle = normalizedVisibleText(item.formulaTex || item.text);
      const shortNeedle = needle.slice(0, Math.min(100, needle.length));
      const candidates = root.querySelectorAll(".layout-block, .markdown-body p, .markdown-body li, .markdown-body h1, .markdown-body h2, .markdown-body h3, .markdown-body blockquote, .markdown-body pre");
      target = [...candidates].find(node => {
        const haystack = normalizedVisibleText(node.textContent);
        return haystack.includes(shortNeedle) || (haystack.length >= 20 && needle.includes(haystack));
      }) || null;
    }
    if (!target && !(pageTarget && item.anchorRect)) {
      const kind = item.type === "image" ? "图片" : (item.type === "formula" ? "公式" : "文本");
      toast(item.page ? `已打开引用所在栏，但未能精确匹配第 ${item.page} 页${kind}` : `已打开引用所在栏，但未能精确匹配${kind}`, "warning");
      return;
    }
    (exactRange?.startContainer?.parentElement || target || pageTarget)?.scrollIntoView({ behavior: "auto", block: "center" });
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const exactRects = exactRange ? [...exactRange.getClientRects()] : [];
      if (showReferenceFocus(exactRects)) return;
      if (target) {
        showReferenceFocus([target.getBoundingClientRect()]);
        return;
      }
      if (pageTarget && item.anchorRect) {
        const pageRect = (pageTarget.querySelector(".layout-page") || pageTarget).getBoundingClientRect();
        showReferenceFocus([{
          left: pageRect.left + pageRect.width * Number(item.anchorRect.x || 0),
          top: pageRect.top + pageRect.height * Number(item.anchorRect.y || 0),
          width: pageRect.width * Math.max(.01, Number(item.anchorRect.width || .08)),
          height: pageRect.height * Math.max(.01, Number(item.anchorRect.height || .035))
        }]);
      }
    }));
  }

  function renderSelection() {
    const hasQuotes = state.referenceQuotes.length > 0;
    const legacyText = String(state.selectedText || "").trim();
    els["selection-chip"].hidden = !hasQuotes && !legacyText;
    els["selection-text"].replaceChildren();
    if (hasQuotes) {
      const sentQuoteCount = (state.aiMode === "web" ? [] : state.currentSession?.messages || []).reduce(
        (total, message) => total + (Array.isArray(message?.referenceQuotes) ? message.referenceQuotes.length : 0),
        0
      );
      state.referenceQuotes.forEach((quote, index) => {
        els["selection-text"].appendChild(referenceQuoteNode(quote, sentQuoteCount + index, true));
      });
    }
    else if (legacyText) {
      els["selection-text"].textContent = legacyText;
    }
    const quoteCount = hasQuotes ? state.referenceQuotes.length : (legacyText ? 1 : 0);
    els["context-status"].title = quoteCount ? `另附 ${quoteCount} 条Reader引用` : "";
  }

  function setSelectOptions(select, options, selected = "") {
    const selectedValue = String(selected || "").trim();
    const normalized = options
      .map(option => typeof option === "string" ? { id: option, label: option } : option)
      .filter(option => String(option?.id || "").trim());
    if (selectedValue && !normalized.some(option => option.id === selectedValue)) {
      normalized.unshift({ id: selectedValue, label: selectedValue });
    }
    select.replaceChildren(...normalized.map(model => {
      const option = document.createElement("option");
      option.value = String(model.id);
      option.textContent = model.label || model.id;
      return option;
    }));
    select.value = normalized.some(option => option.id === selectedValue) ? selectedValue : normalized[0]?.id || "";
  }

  function setSelectValue(select, value) {
    const selectedValue = String(value || "").trim();
    if (String(select?.tagName || "").toUpperCase() === "INPUT") {
      select.value = selectedValue;
      return;
    }
    if (selectedValue && ![...select.options].some(option => option.value === selectedValue)) {
      const option = document.createElement("option");
      option.value = selectedValue;
      option.textContent = selectedValue;
      select.appendChild(option);
    }
    select.value = selectedValue;
  }

  function bindLanguagePicker(input, picker) {
    picker.addEventListener("change", () => {
      const selected = String(picker.value || "").trim();
      if (!selected) return;
      input.value = selected;
      picker.selectedIndex = 0;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
      input.focus();
    });
  }

  function isWebMachineTranslationProvider(value) {
    return Boolean(U?.isWebMachineProvider?.(value));
  }

  function isEdgeLocalTranslationProvider(value) {
    return String(value || "").trim().toLowerCase() === "edge_local";
  }

  function isOfficialDeepSeekTranslation() {
    return String(els["setting-provider"]?.value || "").trim().toLowerCase() === "deepseek"
      && /(?:^|:\/\/)api\.deepseek\.com(?:[/:]|$)/i.test(String(els["setting-base-url"]?.value || "").trim());
  }

  function updateProviderLabel(prefix = "setting-") {
    const provider = String(els[`${prefix}provider`]?.value || "").trim().toLowerCase();
    const label = els[`${prefix}provider-label`];
    if (!label) return;
    label.replaceChildren("服务商");
    if (isWebMachineTranslationProvider(provider) && !isEdgeLocalTranslationProvider(provider)) {
      label.append("（外网google，国内自动切换bing，bing较慢）");
      return;
    }
    const providerLinks = {
      deepseek: ["https://platform.deepseek.com/api_keys", "DeepSeek key官网"],
      openai: ["https://platform.openai.com/api-keys", "OpenAI官网"],
      anthropic: ["https://console.anthropic.com/settings/keys", "Anthropic官网"],
      gemini: ["https://aistudio.google.com/api-keys", "Google AI Studio官网"],
      openrouter: ["https://openrouter.ai/workspaces/default/keys", "OpenRouter官网"],
      siliconflow: ["https://cloud.siliconflow.cn/account/ak", "SiliconFlow官网"],
      zai: ["https://open.bigmodel.cn/apikey/platform", "Z.ai key官网"]
    };
    const [href, text] = providerLinks[provider] || [];
    if (!href) return;
    const link = document.createElement("a");
    link.href = href;
    link.dataset.externalUrl = link.href;
    link.textContent = text;
    label.append("（", link, "）");
  }

  function updateDeepSeekFastLayoutControl() {
    const group = els["setting-deepseek-fast-layout-group"];
    const available = isOfficialDeepSeekTranslation();
    group.hidden = !available;
  }

  function syncChatSettingsFromTranslation() {
    const provider = els["setting-provider"]?.value || "oneapi";
    const option = els["setting-provider"]?.selectedOptions?.[0];
    els["setting-chat-provider"].value = provider;
    els["setting-chat-provider"].dataset.activeProvider = provider;
    els["setting-chat-base-url"].value = els["setting-base-url"].value;
    setSelectOptions(els["setting-chat-model"], [], els["setting-model"].value);
    els["setting-chat-thinking-mode"].value = els["setting-thinking-mode"].value;
    setSelectValue(els["setting-chat-reasoning-effort"], els["setting-reasoning-effort"].value);
    els["setting-chat-api-key"].value = els["setting-api-key"].value;
    if (!els["setting-chat-base-url"].value && option?.dataset.baseURL) {
      els["setting-chat-base-url"].value = option.dataset.baseURL;
    }
    updateChatImageSettingsVisibility();
    updateProviderLabel("setting-chat-");
  }

  function updateTranslationContextControls(disabled) {
    const hint = els["reference-list-empty-hint"];
    if (hint) {
      hint.textContent = disabled
        ? "免费或本地机器翻译不使用参考文件和自定义翻译要求；切换回模型服务后可继续使用。"
        : "可添加同领域、同目标语言的文献作为参考。模型会参考其中的术语和行文风格，但始终以当前文献的原意为准。也可用于将中文文献翻译成符合目标期刊参考文献风格的目标语言。支持PDF、Office文档、Markdown、文本和图片。";
    }
    for (const id of [
      "setting-reference-list", "add-reference-button", "edit-custom-translation-instruction",
      "edit-custom-translation-instruction-preview", "remove-reference-button", "clear-reference-button",
      "custom-translation-instruction-input"
    ]) {
      if (els[id]) els[id].disabled = disabled;
    }
  }

  let pendingUpdateInfo = null;

  function populateSettings(settings) {
    if (!settings) return;
    for (const [selectID, chat] of [["setting-provider", false], ["setting-chat-provider", true]]) {
      const providerSelect = els[selectID];
      providerSelect.replaceChildren();
      for (const provider of settings.providers || []) {
        if (provider.webDriver === true) continue;
        if (chat && provider.supportsChat === false) continue;
        const option = document.createElement("option");
        option.value = provider.id;
        option.textContent = provider.name;
        option.dataset.baseURL = provider.defaultBaseURL || "";
        option.dataset.model = provider.defaultModel || "";
        option.dataset.chatModel = provider.chatDefaultModel || "";
        providerSelect.appendChild(option);
      }
    }
    els["setting-provider"].value = settings.translationProvider || settings.provider || "deepseek";
    els["setting-provider"].dataset.activeProvider = els["setting-provider"].value;
    els["setting-base-url"].value = settings.translationBaseURL || settings.baseURL || "";
    setSelectOptions(els["setting-model"], isOfficialDeepSeekTranslation() ? settings.deepseekModelOptions || [] : [], settings.translationModel || settings.model || "");
    els["setting-thinking-mode"].value = settings.translationThinkingMode || settings.thinkingMode || "default";
    setSelectValue(els["setting-reasoning-effort"], settings.translationReasoningEffort || settings.reasoningEffort || "default");
    els["setting-deepseek-fast-layout"].checked = Boolean(settings.deepseekFastLayoutTranslation);
    els["setting-api-key"].value = settings.apiKey || "";
    if (els["setting-chat-engine-web"]) {
      els["setting-chat-engine-web"].checked = (settings.chatEngine || "deepseek_web") === "deepseek_web";
    }
    const pageImageQuality = settings.webPageImageQuality;
    els["setting-web-page-image-quality"].value = (pageImageQuality && pageImageQuality !== "none") ? pageImageQuality : "high";
    els["setting-web-input-mode-auto"].checked = (settings.webInputMode || "auto") === "auto";
    els["setting-web-input-mode-clipboard"].checked = settings.webInputMode === "clipboard";
    els["setting-delete-web-translation-sessions"].checked = settings.deleteWebTranslationSessions !== false;
    els["setting-web-mode-advanced"].open = false;
    els["setting-chat-uses-translation-model"].checked = settings.chatUsesTranslationModel !== false;
    els["setting-chat-provider"].value = settings.chatProvider ?? "oneapi";
    els["setting-chat-provider"].dataset.activeProvider = els["setting-chat-provider"].value;
    els["setting-chat-base-url"].value = settings.chatBaseURL ?? "";
    setSelectOptions(els["setting-chat-model"], [], settings.chatModel ?? "");
    els["setting-chat-thinking-mode"].value = settings.chatThinkingMode || "default";
    setSelectValue(els["setting-chat-reasoning-effort"], settings.chatReasoningEffort || "default");
    els["setting-chat-image-size"].value = settings.chatImageSize || "auto";
    els["setting-chat-image-quality"].value = settings.chatImageQuality || "auto";
    els["setting-chat-image-format"].value = settings.chatImageFormat || "png";
    updateChatImageSettingsVisibility();
    state.chatRenderMarkdown = settings.chatRenderMarkdown !== false;
    els["setting-chat-api-key"].value = settings.chatAPIKey || "";
    els["setting-mineru-token"].value = settings.mineruToken || "";
    const parseProvider = els["setting-parse-provider"];
    const localParser = parseProvider.querySelector('option[value="babeldoc"]');
    localParser.hidden = localParser.disabled = settings.babelDocStatus?.platformSupported === false;
    parseProvider.value = settings.parseProvider || "mineru";
    els["setting-paddle-token"].value = settings.paddleToken || "";
    updateParserFields();
    els["setting-mineru-model"].value = "vlm";
    if (els["setting-caj-double-click-action"]) els["setting-caj-double-click-action"].value = settings.cajDoubleClickAction || "ask";
    if (els["setting-show-native-reader-ask-ai"]) els["setting-show-native-reader-ask-ai"].checked = settings.showNativeReaderAskAI !== false;
    if (els["setting-auto-update"]) els["setting-auto-update"].checked = settings.autoUpdate !== false;
    els["setting-target-language"].value = settings.targetLanguage || "简体中文";
    els["setting-machine-source-language"].value = settings.machineSourceLanguage || "英文";
    els["setting-translation-mode"].value = settings.translationMode || "full_context";
    state.referencePaths = Array.isArray(settings.translationReferencePaths) ? [...settings.translationReferencePaths] : [];
    els["custom-translation-instruction-input"].value = settings.customTranslationInstruction || "";
    renderReferencePaths();
    renderCustomTranslationInstructionPreview();
    els["setting-key-points-prompt"].value = settings.effectiveKeyPointsPrompt || settings.keyPointsDefaultPrompt || "";
    const agent = settings.agent || {};
    if (els["setting-agent-enabled"]) els["setting-agent-enabled"].checked = agent.enabled === true;
    if (els["setting-agent-access-mode"]) els["setting-agent-access-mode"].value = ["read", "full", "developer"].includes(agent.mode) ? agent.mode : "full";
    if (els["setting-agent-allow-configured-services"]) els["setting-agent-allow-configured-services"].checked = agent.allowConfiguredServices !== false;
    if (els["setting-agent-allow-chat-history"]) els["setting-agent-allow-chat-history"].checked = agent.allowChatHistory !== false;
    if (els["setting-agent-background-provider"]) els["setting-agent-background-provider"].value = ["auto", "deepseek", "oneapi", "openai", "anthropic", "openai_compatible", "gemini", "siliconflow", "zai", "openrouter"].includes(agent.backgroundProvider) ? agent.backgroundProvider : "auto";
    const agentViewModel = window.LitMTrans?.AgentSettingsViewModel;
    if (els["setting-agent-status"]) els["setting-agent-status"].textContent = agentViewModel?.statusText?.(agent) || (agent.enabled ? "等待智能体连接" : "未启用");
    if (els["setting-agent-hint"]) els["setting-agent-hint"].textContent = agentViewModel?.statusHint?.(agent) || "打开后，AI助手可以帮你查找和整理Zotero文献。";
    updateWebMachineTranslationSettings();
    updateDeepSeekFastLayoutControl();
    updateProviderLabel();
    updateProviderLabel("setting-chat-");
    updateChatModelSectionVisibility();
    if (els["update-status-label"] && els["check-update-button"]) {
      if (settings?.availableUpdate?.hasUpdate) {
        pendingUpdateInfo = settings.availableUpdate;
        els["update-status-label"].className = "update-status-label success";
        els["update-status-label"].textContent = `发现可用新版本: v${settings.availableUpdate.version}`;
        els["check-update-button"].textContent = "立即安装更新";
      } else if (!pendingUpdateInfo) {
        els["update-status-label"].textContent = "";
        els["check-update-button"].textContent = "检查更新";
      }
    }
    state.announcements = settings.announcements || null;
    updateAnnouncementUI();
  }

  function updateWebMachineTranslationSettings({ previousProvider = null, syncChatMode = false } = {}) {
    const provider = els["setting-provider"]?.value || "";
    const enabled = isWebMachineTranslationProvider(provider);
    const edgeLocal = isEdgeLocalTranslationProvider(provider);
    const baseURL = els["setting-base-url"];
    const model = els["setting-model"];
    const key = els["setting-api-key"];
    const refresh = els["refresh-models-button"];
    const thinkingMode = els["setting-thinking-mode"];
    const reasoningEffort = els["setting-reasoning-effort"];
    for (const input of [baseURL, model, key, refresh, thinkingMode, reasoningEffort]) {
      if (input) input.disabled = enabled;
    }
    els["setting-machine-source-language-group"].hidden = !edgeLocal;
    updateTranslationContextControls(enabled);
    if (enabled) {
      if (baseURL) { baseURL.value = ""; baseURL.placeholder = `${edgeLocal ? "Edge本地翻译" : "联网翻译"}不需要API地址`; }
      if (key) { key.value = ""; key.placeholder = `${edgeLocal ? "Edge本地翻译" : "联网翻译"}不需要API密钥`; }
      if (model) {
        model.replaceChildren();
        const option = document.createElement("option");
        option.value = "";
        option.textContent = `${edgeLocal ? "Edge本地翻译" : "联网翻译"}不需要模型`;
        model.appendChild(option);
        model.value = "";
      }
      if (thinkingMode) thinkingMode.value = "default";
      if (reasoningEffort) reasoningEffort.value = "default";
    } else {
      if (baseURL) baseURL.placeholder = "https://api.example.com/v1";
      if (key) key.placeholder = "未配置";
    }
    if (syncChatMode) {
      const wasWeb = isWebMachineTranslationProvider(previousProvider);
      if (enabled) els["setting-chat-uses-translation-model"].checked = false;
      else if (wasWeb) {
        els["setting-chat-uses-translation-model"].checked = true;
        syncChatSettingsFromTranslation();
      }
    }
  }

  function updateChatModelSectionVisibility() {
    const isWebEngine = Boolean(els["setting-chat-engine-web"]?.checked);
    const modelForm = els["setting-model-form-container"];
    if (modelForm) modelForm.hidden = isWebEngine;
    updateWebModeAdvancedControls(isWebEngine);
    const sharedToggle = els["setting-chat-uses-translation-model"];
    if (sharedToggle) {
      sharedToggle.disabled = isWebEngine || isWebMachineTranslationProvider(els["setting-provider"]?.value);
    }
    const shared = !isWebEngine && Boolean(sharedToggle?.checked);
    const chatSection = els["setting-chat-model-section"];
    if (chatSection) chatSection.hidden = isWebEngine || shared;
    const modelHeading = els["setting-model-heading"];
    if (modelHeading) modelHeading.textContent = isWebEngine ? "模型设置" : "翻译模型设置";
    els["settings-dialog"].querySelector(".settings-grid")?.classList.toggle("shared-chat-model", shared);
    const chatForm = els["setting-chat-form-container"];
    if (chatForm) chatForm.hidden = Boolean(isWebEngine || shared);
    if (els["settings-dialog"].open) requestAnimationFrame(() => fitSettingsDialog(els["settings-dialog"]));
  }

  function updateWebModeAdvancedControls(isWebEngine = Boolean(els["setting-chat-engine-web"]?.checked)) {
    const advanced = els["setting-web-mode-advanced"];
    if (advanced) advanced.hidden = !isWebEngine;
    const pageImagesGroup = els["setting-web-page-images-group"];
    if (pageImagesGroup) pageImagesGroup.hidden = !isWebEngine;
  }

  function fitSettingsDialog(dialog) {
    if (!dialog?.open) return;
    const card = dialog.querySelector(".modal-card");
    if (!card) return;
    // 先按自然高度测量，再把超出视口的部分交给设置内容区滚动；底部操作栏
    // 始终属于弹窗的固定网格行，不随内容区一起滚走。
    dialog.style.height = "auto";
    card.style.height = "auto";
    const available = Math.max(280, window.innerHeight - 48);
    const desired = Math.min(available, Math.ceil(card.scrollHeight));
    dialog.style.height = `${desired}px`;
    card.style.height = "100%";
  }

  function updateChatImageSettingsVisibility() {
    const group = els["setting-chat-image-group"];
    if (!group) return false;
    const providerID = String(els["setting-chat-provider"]?.value || "oneapi");
    const provider = (state.settings?.providers || []).find(item => item.id === providerID);
    const visible = provider?.supportsImages !== false
      && U.isProbablyImageModel(els["setting-chat-model"]?.value);
    group.hidden = !visible;
    return visible;
  }

  function restoreChatReasoningPreference(prefix) {
    const provider = String(els[`${prefix}-provider`]?.value || "").trim().toLowerCase();
    const model = String(els[`${prefix}-model`]?.value || "").trim().toLowerCase();
    const key = `${provider} | ${model}`;
    const preference = state.settings?.chatReasoningPreferences?.[key];
    if (!preference || typeof preference !== "object") return;
    const thinking = els[`${prefix}-thinking-mode`];
    const effort = els[`${prefix}-reasoning-effort`];
    const visible = els[`${prefix}-show-reasoning`];
    if (thinking) thinking.value = preference.thinkingMode || "default";
    if (effort) setSelectValue(effort, preference.reasoningEffort || "default");
    if (visible) visible.checked = Boolean(preference.showReasoning);
  }

  function updateEmbeddedChatImageSettingsVisibility() {
    const group = els["embedded-chat-image-group"];
    const note = els["embedded-chat-image-note"];
    const providerID = String(els["embedded-chat-provider"]?.value || "oneapi");
    const provider = (state.settings?.providers || []).find(item => item.id === providerID);
    const visible = provider?.supportsImages !== false && U.isProbablyImageModel(els["embedded-chat-model"]?.value);
    group.hidden = !visible;
    note.hidden = visible;
    return visible;
  }

  function populateEmbeddedChatSettings(settings) {
    if (!settings) return;
    const provider = els["embedded-chat-provider"];
    provider.replaceChildren(...(settings.providers || []).filter(spec => spec.webDriver !== true && spec.supportsChat !== false).map(spec => {
      const option = document.createElement("option");
      option.value = spec.id;
      option.textContent = spec.name;
      option.dataset.baseURL = spec.defaultBaseURL || "";
      option.dataset.chatModel = spec.chatDefaultModel || "";
      return option;
    }));
    provider.value = settings.chatProvider || "oneapi";
    provider.dataset.activeProvider = provider.value;
    els["embedded-chat-base-url"].value = settings.chatBaseURL || "";
    setSelectOptions(els["embedded-chat-model"], [...els["setting-chat-model"].options].map(option => ({ id: option.value, label: option.textContent })), settings.chatModel || "");
    els["embedded-chat-thinking-mode"].value = settings.chatThinkingMode || "default";
    setSelectValue(els["embedded-chat-reasoning-effort"], settings.chatReasoningEffort || "default");
    els["embedded-chat-show-reasoning"].checked = Boolean(settings.chatShowReasoning);
    els["embedded-chat-api-key"].value = settings.chatAPIKey || "";
    els["embedded-chat-api-key-state"].textContent = settings.hasChatAPIKey ? "对话API密钥已保存" : "尚未配置对话API密钥";
    els["embedded-chat-render-markdown"].checked = settings.chatRenderMarkdown !== false;
    els["embedded-chat-image-size"].value = settings.chatImageSize || "auto";
    els["embedded-chat-image-quality"].value = settings.chatImageQuality || "auto";
    els["embedded-chat-image-format"].value = settings.chatImageFormat || "png";
    updateEmbeddedChatImageSettingsVisibility();
  }

  async function refreshInlineChatModels() {
    const button = els["refresh-chat-models-inline"];
    const provider = String(state.settings?.chatProvider || "oneapi").trim();
    const profile = state.settings?.chatProviderProfiles?.[provider] || {};
    const requested = els["chat-model-inline"].value.trim() || profile.model || state.settings?.chatModel || "";
    try {
      button.disabled = true;
      const credential = await hostCall("get-provider-api-key", { provider });
      const received = await hostCall("list-models", {
        purpose: "chat",
        provider,
        baseURL: String(profile.baseURL || state.settings?.chatBaseURL || "").trim(),
        apiKey: credential?.apiKey || "",
        currentModel: requested
      });
      if (provider !== state.settings?.chatProvider) return;
      const modelOptions = received.map(model => typeof model === "string" ? { id: model, label: model } : model);
      const models = modelOptions.map(model => String(model.id || "")).filter(Boolean);
      const selected = U.chooseChatModel(models, requested);
      setSelectOptions(els["chat-model-inline"], modelOptions, selected || requested);
      setSelectOptions(els["setting-chat-model"], modelOptions, selected || requested);
      if (selected) {
        els["chat-model-inline"].value = selected;
        els["setting-chat-model"].value = selected;
      }
      toast(`已刷新 ${models.length} 个对话模型${selected ? ` · 当前 ${selected}` : ""}`, "success");
    }
    catch (error) { toast(error.message, "error"); }
    finally { button.disabled = false; }
  }

  function embeddedChatSettingsPayload() {
    const provider = els["embedded-chat-provider"].value;
    return {
      chatUsesTranslationModel: false,
      chatProvider: provider,
      chatBaseURL: els["embedded-chat-base-url"].value.trim(),
      chatModel: els["embedded-chat-model"].value.trim(),
      chatThinkingMode: els["embedded-chat-thinking-mode"].value,
      chatReasoningEffort: els["embedded-chat-reasoning-effort"].value.trim(),
      chatShowReasoning: els["embedded-chat-show-reasoning"].checked,
      chatRenderMarkdown: els["embedded-chat-render-markdown"].checked,
      chatImageSize: els["embedded-chat-image-size"].value.trim() || "auto",
      chatImageQuality: els["embedded-chat-image-quality"].value,
      chatImageFormat: els["embedded-chat-image-format"].value,
      chatProviderProfiles: {
        ...(state.settings?.chatProviderProfiles || {}),
        [provider]: {
          baseURL: els["embedded-chat-base-url"].value.trim(),
          model: els["embedded-chat-model"].value.trim(),
          thinkingMode: els["embedded-chat-thinking-mode"].value,
          reasoningEffort: els["embedded-chat-reasoning-effort"].value.trim()
        }
      }
    };
  }

  function renderReferencePaths() {
    const list = els["setting-reference-list"];
    if (!list) return;
    list.replaceChildren(...state.referencePaths.map(path => {
      const option = document.createElement("option");
      option.value = path;
      option.textContent = String(path).replace(/\\/g, "/").split("/").pop() || path;
      option.title = path;
      return option;
    }));
    list.dataset.hasItems = state.referencePaths.length ? "true" : "false";
  }

  function renderCustomTranslationInstructionPreview() {
    const instruction = els["custom-translation-instruction-input"].value.trim();
    els["custom-translation-instruction-preview"].hidden = !instruction;
    els["custom-translation-instruction-preview-content"].value = instruction;
    els["edit-custom-translation-instruction"].textContent = instruction ? "编辑翻译要求" : "添加自定义翻译指令";
  }

  function providerCardByID(cardID) {
    return (state.settings?.providerCards || []).find(card => card.id === cardID) || null;
  }

  function setProviderCardAPIKeyState(label, stateName = "") {
    const status = els["provider-card-api-key-state"];
    status.textContent = label;
    if (stateName) status.dataset.state = stateName;
    else delete status.dataset.state;
  }

  function loadProviderCardEditor(cardID) {
    const card = providerCardByID(cardID);
    if (!card) return newProviderCard();
    state.editingProviderCardID = card.id;
    els["provider-card-list"].value = card.id;
    els["provider-card-name"].value = card.name || "";
    els["provider-card-provider"].value = card.provider || "oneapi";
    els["provider-card-base-url"].value = card.baseURL || "";
    els["provider-card-api-key"].value = "";
    els["provider-card-api-key"].placeholder = card.hasAPIKey ? "正在读取…" : "未配置";
    state.providerCardKeyLoading = Boolean(card.hasAPIKey);
    els["provider-card-api-key"].disabled = state.providerCardKeyLoading;
    setProviderCardAPIKeyState(card.hasAPIKey ? "正在读取…" : "未配置", card.hasAPIKey ? "pending" : "");
    if (!card.hasAPIKey) return;
    const requestedID = card.id;
    void hostCall("provider-card-get-api-key", { cardID: requestedID }).then(result => {
      if (state.editingProviderCardID !== requestedID) return;
      const apiKey = String(result?.apiKey || "");
      els["provider-card-api-key"].value = apiKey;
      els["provider-card-api-key"].placeholder = apiKey ? "已保存" : "未配置";
      setProviderCardAPIKeyState(apiKey ? "已保存" : "未配置", apiKey ? "saved" : "");
    }).catch(error => {
      if (state.editingProviderCardID === requestedID) setProviderCardAPIKeyState("读取失败", "delete");
      toast(error.message, "error");
    }).finally(() => {
      if (state.editingProviderCardID !== requestedID) return;
      state.providerCardKeyLoading = false;
      els["provider-card-api-key"].disabled = false;
    });
  }

  function newProviderCard() {
    state.editingProviderCardID = "";
    els["provider-card-list"].value = "";
    const translation = state.providerCardPurpose === "translation";
    const provider = els[translation ? "setting-provider" : "setting-chat-provider"].value || "oneapi";
    const spec = (state.settings?.providers || []).find(item => item.id === provider);
    els["provider-card-name"].value = `${spec?.name || provider}卡片${(state.settings?.providerCards || []).length + 1}`;
    els["provider-card-provider"].value = provider;
    els["provider-card-base-url"].value = els[translation ? "setting-base-url" : "setting-chat-base-url"].value || spec?.defaultBaseURL || "";
    els["provider-card-api-key"].value = els[translation ? "setting-api-key" : "setting-chat-api-key"].value || "";
    els["provider-card-api-key"].disabled = false;
    els["provider-card-api-key"].placeholder = "未配置";
    state.providerCardKeyLoading = false;
    setProviderCardAPIKeyState(els["provider-card-api-key"].value ? "待保存" : "未配置", els["provider-card-api-key"].value ? "pending" : "");
    els["provider-card-name"].focus();
    els["provider-card-name"].select();
  }

  function renderProviderCards(purpose = state.providerCardPurpose, selectID = "") {
    state.providerCardPurpose = purpose === "translation" ? "translation" : "chat";
    const providerSelect = els["provider-card-provider"];
    providerSelect.replaceChildren(...(state.settings?.providers || [])
      .filter(provider => provider.webDriver !== true
        && (state.providerCardPurpose === "translation" || provider.supportsChat !== false))
      .map(provider => {
      const option = document.createElement("option");
      option.value = provider.id;
      option.textContent = provider.name;
      return option;
      }));
    const list = els["provider-card-list"];
    list.replaceChildren(...(state.settings?.providerCards || []).map(card => {
      const option = document.createElement("option");
      option.value = card.id;
      option.textContent = card.name || "未命名卡片";
      return option;
    }));
    const target = selectID || state.editingProviderCardID || state.settings?.providerCards?.[0]?.id || "";
    if (target && providerCardByID(target)) loadProviderCardEditor(target);
    else newProviderCard();
  }

  async function saveProviderCard(apply = false) {
    if (state.providerCardKeyLoading) throw new Error("正在读取记忆卡片中的API密钥，请稍后再试");
    const payload = {
      cardID: state.editingProviderCardID,
      name: els["provider-card-name"].value.trim(),
      provider: els["provider-card-provider"].value,
      baseURL: els["provider-card-base-url"].value.trim(),
      apiKey: els["provider-card-api-key"].value.trim()
    };
    const saved = await hostCall("provider-card-save", payload);
    state.settings = { ...state.settings, providerCards: saved.cards || [] };
    state.editingProviderCardID = saved.card?.id || "";
    renderProviderCards(state.editingProviderCardID);
    if (!apply) {
      toast(`记忆卡片“${saved.card?.name || payload.name}”已保存`);
      return saved.card;
    }
    const applied = await hostCall("provider-card-apply", {
      cardID: state.editingProviderCardID,
      purpose: state.providerCardPurpose
    });
    state.settings = mergePromptLibraryDraft(applied.settings);
    populateSettings(state.settings);
    renderChat();
    els["provider-cards-dialog"].close();
    toast(`已应用记忆卡片：${applied.card?.name || payload.name}`);
    return applied.card;
  }

  function promptLibraryRows() {
    if (!state.settings) state.settings = {};
    if (!Array.isArray(state.settings.promptLibrary)) state.settings.promptLibrary = [];
    return state.settings.promptLibrary;
  }

  function mergePromptLibraryDraft(settings) {
    const hasPendingChanges = Boolean(promptLibrarySaveTimer || promptLibrarySavePromise)
      || promptLibrarySavedRevision < promptLibrarySaveRevision;
    if (!hasPendingChanges) return settings;
    return { ...(settings || {}), promptLibrary: promptLibraryRows() };
  }

  function selectedPrompt() {
    return promptLibraryRows().find(item => item.id === state.editingPromptID) || null;
  }

  function setPromptLibrarySaveState(kind, text) {
    const node = els["prompt-library-save-state"];
    node.textContent = text;
    if (kind) node.dataset.state = kind;
    else delete node.dataset.state;
  }

  function renderPromptLibraryEditor() {
    const item = selectedPrompt();
    els["prompt-library-title"].value = item ? item.title : "";
    els["prompt-library-content"].value = item ? item.content : "";
    els["prompt-library-title"].disabled = !item;
    els["prompt-library-content"].disabled = !item;
    els["prompt-library-copy"].disabled = !item;
    if (!item) setPromptLibrarySaveState("", "");
  }

  let draggedPromptID = null;

  function renderPromptLibrary(selectID = state.editingPromptID) {
    const rows = promptLibraryRows();
    const target = rows.some(item => item.id === selectID) ? selectID : (rows[0]?.id || "");
    state.editingPromptID = target;
    const list = els["prompt-library-list"];
    if (!rows.length) {
      const empty = document.createElement("div");
      empty.className = "prompt-library-empty";
      empty.textContent = "还没有保存的提示词，点击下方“新建条目”开始。";
      list.replaceChildren(empty);
    }
    else {
      list.replaceChildren(...rows.map(item => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "prompt-library-item";
        button.dataset.id = item.id;
        button.textContent = item.title.trim() || "未命名条目";
        button.title = `${item.title.trim() || "未命名条目"} (可拖动调整排序)`;
        button.classList.toggle("active", item.id === target);
        button.draggable = true;

        button.addEventListener("click", () => {
          if (item.id === state.editingPromptID) return;
          void flushPromptLibrarySave();
          state.editingPromptID = item.id;
          renderPromptLibraryEditor();
          for (const node of list.children) {
            node.classList.toggle("active", node.dataset?.id === item.id);
          }
        });

        button.addEventListener("dragstart", (e) => {
          draggedPromptID = item.id;
          button.classList.add("dragging");
          if (e.dataTransfer) {
            e.dataTransfer.effectAllowed = "move";
            e.dataTransfer.setData("text/plain", item.id);
          }
        });

        button.addEventListener("dragend", () => {
          draggedPromptID = null;
          button.classList.remove("dragging");
          for (const node of list.children) {
            node.classList.remove("drag-over-before", "drag-over-after");
          }
        });

        button.addEventListener("dragover", (e) => {
          e.preventDefault();
          if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
          if (!draggedPromptID || draggedPromptID === item.id) return;
          const rect = button.getBoundingClientRect();
          const isBefore = e.clientY < rect.top + rect.height / 2;
          button.classList.toggle("drag-over-before", isBefore);
          button.classList.toggle("drag-over-after", !isBefore);
        });

        button.addEventListener("dragleave", (e) => {
          if (!button.contains(e.relatedTarget)) {
            button.classList.remove("drag-over-before", "drag-over-after");
          }
        });

        button.addEventListener("drop", (e) => {
          e.preventDefault();
          e.stopPropagation();
          button.classList.remove("drag-over-before", "drag-over-after");
          const sourceID = draggedPromptID || e.dataTransfer?.getData("text/plain");
          if (!sourceID || sourceID === item.id) return;

          const currentRows = promptLibraryRows();
          const fromIndex = currentRows.findIndex(r => r.id === sourceID);
          const toIndex = currentRows.findIndex(r => r.id === item.id);
          if (fromIndex === -1 || toIndex === -1) return;

          const rect = button.getBoundingClientRect();
          const insertBefore = e.clientY < rect.top + rect.height / 2;

          const [movedItem] = currentRows.splice(fromIndex, 1);
          let newTargetIndex = currentRows.findIndex(r => r.id === item.id);
          if (!insertBefore) newTargetIndex += 1;
          currentRows.splice(newTargetIndex, 0, movedItem);

          renderPromptLibrary(state.editingPromptID);
          schedulePromptLibrarySave();
        });

        return button;
      }));
    }
    renderPromptLibraryEditor();
  }

  function newPromptEntry() {
    void flushPromptLibrarySave();
    const rows = promptLibraryRows();
    const item = {
      id: `prompt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      title: "",
      content: ""
    };
    rows.push(item);
    promptLibrarySaveRevision += 1;
    renderPromptLibrary(item.id);
    els["prompt-library-title"].focus();
  }

  function schedulePromptLibrarySave() {
    promptLibrarySaveRevision += 1;
    setPromptLibrarySaveState("saving", "正在保存…");
    clearTimeout(promptLibrarySaveTimer);
    promptLibrarySaveTimer = setTimeout(() => { void persistPromptLibrary(); }, 500);
  }

  async function persistPromptLibrary() {
    clearTimeout(promptLibrarySaveTimer);
    promptLibrarySaveTimer = 0;
    while (true) {
      if (promptLibrarySavePromise) {
        try { await promptLibrarySavePromise; }
        catch (_) {}
        if (promptLibrarySavedRevision >= promptLibrarySaveRevision) return;
        if (promptLibrarySaveTimer) return;
      }

      const revision = promptLibrarySaveRevision;
      const cleaned = promptLibraryRows()
        .map(item => ({ id: item.id, title: String(item.title || "").trim(), content: String(item.content || "") }))
        .filter(item => item.title || item.content);
      const selectionSurvives = cleaned.some(item => item.id === state.editingPromptID);
      const request = hostCall("save-prompt-library", { library: cleaned });
      promptLibrarySavePromise = request;
      let saved;
      try {
        saved = await request;
      }
      catch (error) {
        if (revision !== promptLibrarySaveRevision) {
          if (promptLibrarySaveTimer) return;
          continue;
        }
        setPromptLibrarySaveState("error", "保存失败");
        toast(error.message, "error");
        return;
      }
      finally {
        if (promptLibrarySavePromise === request) promptLibrarySavePromise = null;
      }

      if (revision !== promptLibrarySaveRevision) {
        if (promptLibrarySaveTimer) return;
        continue;
      }

      state.settings = { ...(state.settings || {}), promptLibrary: saved };
      promptLibrarySavedRevision = revision;
      if (!selectionSurvives) renderPromptLibrary("");
      setPromptLibrarySaveState("", "已自动保存");
      return;
    }
  }

  function flushPromptLibrarySave() {
    if (!promptLibrarySaveTimer
        && !promptLibrarySavePromise
        && promptLibrarySavedRevision >= promptLibrarySaveRevision) return Promise.resolve();
    return persistPromptLibrary();
  }

  function updateParserFields() {
    const provider = els["setting-parse-provider"].value;
    els["setting-mineru-fields"].hidden = provider !== "mineru";
    els["setting-paddle-fields"].hidden = provider !== "paddle";
  }

  function settingsPayload() {
    const translationProvider = els["setting-provider"].value;
    const chatProvider = els["setting-chat-provider"].value;
    const translationProviderProfiles = {
      ...(state.settings?.translationProviderProfiles || {}),
      [translationProvider]: {
        baseURL: els["setting-base-url"].value.trim(),
        model: els["setting-model"].value.trim(),
        thinkingMode: els["setting-thinking-mode"].value,
        reasoningEffort: els["setting-reasoning-effort"].value
      }
    };
    const chatProviderProfiles = {
      ...(state.settings?.chatProviderProfiles || {}),
      [chatProvider]: {
        baseURL: els["setting-chat-base-url"].value.trim(),
        model: els["setting-chat-model"].value.trim(),
        thinkingMode: els["setting-chat-thinking-mode"].value,
        reasoningEffort: els["setting-chat-reasoning-effort"].value
      }
    };
    const isWebEngine = Boolean(els["setting-chat-engine-web"]?.checked);
    const sharedChatModel = !isWebMachineTranslationProvider(translationProvider)
      && els["setting-chat-uses-translation-model"].checked;
    const payload = {
      translationProvider,
      translationBaseURL: els["setting-base-url"].value.trim(),
      translationModel: els["setting-model"].value.trim(),
      translationThinkingMode: els["setting-thinking-mode"].value,
      translationReasoningEffort: els["setting-reasoning-effort"].value.trim(),
      deepseekFastLayoutTranslation: isOfficialDeepSeekTranslation()
        ? els["setting-deepseek-fast-layout"].checked
        : Boolean(state.settings?.deepseekFastLayoutTranslation),
      translationProviderProfiles,
      chatUsesTranslationModel: sharedChatModel,
      chatEngine: isWebEngine ? "deepseek_web" : "api",
      webPageImageQuality: els["setting-web-page-image-quality"].value,
      webInputMode: els["setting-web-input-mode-auto"].checked ? "auto" : "clipboard",
      deleteWebTranslationSessions: els["setting-delete-web-translation-sessions"].checked,
      parseProvider: els["setting-parse-provider"].value,
      mineruModel: "vlm",
      // MinerU's stable parsing profile is intentionally not user-configurable.
      mineruOCR: false,
      mineruTable: true,
      mineruFormula: true,
      targetLanguage: U.normalizeLanguageName(els["setting-target-language"].value, "简体中文"),
      machineSourceLanguage: U.normalizeLanguageName(els["setting-machine-source-language"].value, "英文"),
      translationMode: els["setting-translation-mode"].value,
      cajDoubleClickAction: els["setting-caj-double-click-action"] ? els["setting-caj-double-click-action"].value : "ask",
      showNativeReaderAskAI: els["setting-show-native-reader-ask-ai"]?.checked !== false,
      autoUpdate: els["setting-auto-update"] ? els["setting-auto-update"].checked !== false : true,
      translationReferencePaths: [...state.referencePaths],
      customTranslationInstruction: els["custom-translation-instruction-input"].value.trim(),
      keyPointsPrompt: els["setting-key-points-prompt"].value.trim() === String(state.settings?.keyPointsDefaultPrompt || "").trim()
        ? ""
        : els["setting-key-points-prompt"].value,
      agentEnabled: els["setting-agent-enabled"]?.checked === true,
      agentAccessMode: ["read", "full", "developer"].includes(els["setting-agent-access-mode"]?.value) ? els["setting-agent-access-mode"].value : "full",
      agentAllowConfiguredServices: els["setting-agent-access-mode"]?.value === "developer" ? els["setting-agent-allow-configured-services"]?.checked !== false : true,
      agentAllowChatHistory: els["setting-agent-access-mode"]?.value === "developer" ? els["setting-agent-allow-chat-history"]?.checked !== false : true,
      agentBackgroundProvider: els["setting-agent-access-mode"]?.value === "developer" ? (els["setting-agent-background-provider"]?.value || "auto") : "auto",
      showLayoutRestoration: true,
      layoutDevelopmentMode: Boolean(els["debug-boxes-check"]?.checked ?? state.settings?.layoutDevelopmentMode),
      showReasoning: true,
      requestAudit: false,
      syncScroll: true,
      streamSyncScroll: true
    };
    // Preserve both profiles on every save. Shared mode is synchronized by
    // the controller; independent mode restores the user's saved chat values.
    Object.assign(payload, {
      chatProvider,
      chatBaseURL: els["setting-chat-base-url"].value.trim(),
      chatModel: els["setting-chat-model"].value.trim(),
      chatThinkingMode: els["setting-chat-thinking-mode"].value,
      chatReasoningEffort: els["setting-chat-reasoning-effort"].value.trim(),
      chatShowReasoning: true,
      chatProviderProfiles,
      chatRenderMarkdown: true,
      chatImageSize: els["setting-chat-image-size"].value.trim() || "auto",
      chatImageQuality: els["setting-chat-image-quality"].value,
      chatImageFormat: els["setting-chat-image-format"].value
    });
    return payload;
  }

  let settingsAutoSaveTimer = null;
  let settingsAutoSavePromise = null;
  let settingsAutoSaveRevision = 0;
  let settingsAutoSavedRevision = 0;
  let settingsAutoSaveBaseline = null;
  let settingsClosePromise = null;
  const settingsCredentialWrites = new Map();

  function queueSettingsCredentialWrite(method, payload, key) {
    const previous = settingsCredentialWrites.get(key);
    const entry = { method, payload, failed: false, promise: null };
    entry.promise = Promise.resolve(previous?.promise).catch(() => {}).then(() => hostCall(method, payload)).then(() => {
      if (settingsCredentialWrites.get(key) === entry) settingsCredentialWrites.delete(key);
    }, error => {
      entry.failed = true;
      throw error;
    });
    settingsCredentialWrites.set(key, entry);
    void entry.promise.catch(error => {
      if (!settingsClosePromise) toast(error.message || String(error), "error");
    });
  }

  function changedSettingsPayload(payload) {
    const baseline = settingsAutoSaveBaseline || {};
    const changed = {};
    for (const [key, value] of Object.entries(payload)) {
      if (JSON.stringify(value) === JSON.stringify(baseline[key])) continue;
      if (key === "translationProviderProfiles" || key === "chatProviderProfiles") {
        const previous = baseline[key] || {};
        const profiles = Object.fromEntries(Object.entries(value).filter(([provider, profile]) =>
          JSON.stringify(profile) !== JSON.stringify(previous[provider])));
        if (Object.keys(profiles).length) changed[key] = profiles;
      } else changed[key] = value;
    }
    return changed;
  }

  function flushSettingsAutoSaveWithFeedback() {
    void flushSettingsAutoSave(true).catch(error => toast(error.message || String(error), "error"));
  }

  function scheduleSettingsAutoSave(delay = 400) {
    settingsAutoSaveRevision += 1;
    if (settingsAutoSaveTimer) {
      clearTimeout(settingsAutoSaveTimer);
      settingsAutoSaveTimer = null;
    }
    if (delay <= 0) {
      flushSettingsAutoSaveWithFeedback();
      return;
    }
    settingsAutoSaveTimer = setTimeout(() => {
      settingsAutoSaveTimer = null;
      flushSettingsAutoSaveWithFeedback();
    }, delay);
  }

  async function flushSettingsAutoSave(silent = true) {
    if (settingsAutoSaveTimer) {
      clearTimeout(settingsAutoSaveTimer);
      settingsAutoSaveTimer = null;
    }
    while (true) {
      if (settingsAutoSavedRevision >= settingsAutoSaveRevision) return state.settings;
      if (settingsAutoSavePromise) {
        try { await settingsAutoSavePromise; } catch (_) {}
        if (settingsAutoSavedRevision >= settingsAutoSaveRevision) return;
        if (settingsAutoSaveTimer) {
          if (silent) return;
          clearTimeout(settingsAutoSaveTimer);
          settingsAutoSaveTimer = null;
        }
      }
      const revision = settingsAutoSaveRevision;
      const payload = settingsPayload();
      const changed = changedSettingsPayload(payload);
      if (!Object.keys(changed).length) {
        settingsAutoSavedRevision = revision;
        return state.settings;
      }
      const savePromise = hostCall("save-settings", changed);
      settingsAutoSavePromise = savePromise;
      let savedSettings;
      try {
        savedSettings = await savePromise;
      } catch (error) {
        if (revision !== settingsAutoSaveRevision) {
          if (settingsAutoSaveTimer) {
            if (silent) return;
            clearTimeout(settingsAutoSaveTimer);
            settingsAutoSaveTimer = null;
          }
          continue;
        }
        throw error;
      } finally {
        if (settingsAutoSavePromise === savePromise) settingsAutoSavePromise = null;
      }
      if (revision !== settingsAutoSaveRevision) {
        if (settingsAutoSaveTimer) {
          if (silent) return;
          clearTimeout(settingsAutoSaveTimer);
          settingsAutoSaveTimer = null;
        }
        continue;
      }
      state.settings = mergePromptLibraryDraft(savedSettings);
      settingsAutoSaveBaseline = payload;
      settingsAutoSavedRevision = revision;
      if (Object.prototype.hasOwnProperty.call(changed, "chatEngine")) {
        const preferredMode = savedSettings.chatEngine === "deepseek_web" ? "web" : "api";
        if (state.aiMode !== preferredMode) setAIMode(preferredMode, { syncPref: false });
        renderMode();
      }
      if (savedSettings?.agent) {
        const viewModel = window.LitMTrans?.AgentSettingsViewModel;
        if (els["setting-agent-status"]) els["setting-agent-status"].textContent = viewModel?.statusText?.(savedSettings.agent) || (savedSettings.agent.enabled ? "等待智能体连接" : "未启用");
        if (els["setting-agent-hint"]) els["setting-agent-hint"].textContent = viewModel?.statusHint?.(savedSettings.agent) || "打开后，AI助手可以帮你查找和整理Zotero文献。";
      }
      return savedSettings;
    }
  }

  async function closeSettingsDialog() {
    if (settingsClosePromise) {
      try { await settingsClosePromise; } catch (_) {}
      return;
    }
    settingsClosePromise = (async () => {
      if (!els["settings-dialog"].open) return;
      const focused = document.activeElement;
      if (focused?.closest?.("#settings-dialog")) focused.blur?.();
      for (const [key, entry] of [...settingsCredentialWrites]) {
        if (entry.failed) queueSettingsCredentialWrite(entry.method, entry.payload, key);
      }
      while (settingsCredentialWrites.size) {
        await Promise.all([...settingsCredentialWrites.values()].map(entry => entry.promise));
      }
      if (settingsAutoSavedRevision < settingsAutoSaveRevision) await flushSettingsAutoSave(false);
      els["settings-dialog"].close();
    })();
    try { await settingsClosePromise; }
    catch (error) { toast(error.message || String(error), "error"); }
    finally { settingsClosePromise = null; }
  }

  async function initialize() {
    if (!hostFunction()) return;
    if (initializeCompleted) return;
    if (initializePromise) return initializePromise;
    initializePromise = (async () => {
      try {
        setStatus("正在读取文献状态…", 0, "running");
        if (HEADLESS_EXPORT) {
          startupNoticeGateClosed = true;
          const data = await hostCall("initialize");
          setData(data);
          initializeCompleted = true;
          await runHeadlessLayoutPDFExport();
          return;
        }
        const startupNotice = await hostCall("get-startup-notice").catch(() => null);
        const data = await hostCall("initialize");
        setData(data);
        initializeCompleted = true;
        // Recover an already-completed translation if the application was closed
        // between publication and attachment import. The persisted identity
        // prevents any duplicate generation on ordinary reopen.
        if (data?.layout?.meta?.complete) requestAnimationFrame(() => queueLayoutPDFAttachmentsAfterFinalPublication());
        void reconcileOperationState();
        await syncWorkbenchViewport();
        setStatus(data.capabilities?.hasParsed ? "已就绪" : "尚未解析", 0, data.capabilities?.hasParsed ? "success" : "neutral");
        requestAnimationFrame(() => showStartupNotice(startupNotice));
      }
      catch (error) {
        startupNoticeGateClosed = true;
        if (!error.cancelled) {
          setStatus(error.message, 0, "error");
          toast(error.message, "error");
        }
      }
      finally {
        initializePromise = null;
      }
    })();
    return initializePromise;
  }

  async function runHeadlessLayoutPDFExport() {
    try {
      const layout = state.data?.layout;
      if (!layout?.meta?.complete) throw new Error("当前文献尚无已完成的排版译文");
      const targetLanguage = HEADLESS_TARGET_LANGUAGE || layout.meta.targetLanguage || state.settings?.targetLanguage;
      const parseRevisionID = state.data?.parsed?.meta?.parseRevisionID || "";
      const layoutIdentity = layoutPDFExportIdentity();
      if (!layoutIdentity) throw new Error("缺少已完成排版译文的版本标识");
      if (layout.nativePDF) {
        const result = await hostCall("create-layout-pdf-attachments", {
          layoutIdentity, parseRevisionID, targetLanguage, replaceExisting: HEADLESS_REPLACE_EXISTING
        });
        await hostCall("headless-export-done", { ok: true, result });
        return;
      }
      state.mode = "layout";
      state.readerView = "translation";
      renderMode();
      await syncWorkbenchViewport();
      await ensureTranslationLayoutExportPane();
      if (!await waitForLayoutPDFReady()) throw new Error("排版译文尚未完成渲染");
      const result = await withLayoutPaintPrintRoot(
        (expectedPages, layoutPaper, pdfLinks, pdfPositions) => hostCall("create-layout-pdf-attachments", {
          layoutIdentity, parseRevisionID, targetLanguage, expectedPages, layoutPaper, pdfLinks, pdfPositions,
          replaceExisting: HEADLESS_REPLACE_EXISTING
        }),
        "translation",
        true
      );
      await hostCall("headless-export-done", { ok: true, result });
    }
    catch (error) {
      await hostCall("headless-export-done", { ok: false, error: error?.message || String(error) });
    }
  }

  async function refreshState(options = {}) {
    const data = await hostCall("refresh");
    setData(data, options);
    return data;
  }

  async function refreshAgentStatus() {
    if (agentStatusRefreshing || !els["settings-dialog"]?.open) return;
    agentStatusRefreshing = true;
    try {
      const agent = await hostCall("get-agent-status", {}, { timeout: 5000 });
      const viewModel = window.LitMTrans?.AgentSettingsViewModel;
      if (els["setting-agent-status"]) els["setting-agent-status"].textContent = viewModel?.statusText?.(agent) || (agent?.enabled ? "等待智能体连接" : "未启用");
      if (els["setting-agent-hint"]) els["setting-agent-hint"].textContent = viewModel?.statusHint?.(agent) || "打开后，AI助手可以帮你查找和整理Zotero文献。";
    }
    catch (_) {}
    finally { agentStatusRefreshing = false; }
  }

  function startAgentStatusPolling() {
    if (agentStatusTimer) return;
    agentStatusTimer = window.setInterval(() => void refreshAgentStatus(), 2500);
  }

  function stopAgentStatusPolling() {
    if (agentStatusTimer) window.clearInterval(agentStatusTimer);
    agentStatusTimer = null;
  }

  function translationConfigurationField(message) {
    const text = String(message || "");
    const missing = /(?:尚未配置|尚未选择|请先(?:在.*设置中)?(?:配置|填写|选择))/.test(text);
    if (!missing) return "";
    if (/API\s*密钥/i.test(text)) return "setting-api-key";
    if (/API\s*地址/i.test(text)) return "setting-base-url";
    if (/模型/.test(text)) return "setting-model";
    return "";
  }

  async function openSettingsDialog(focusID = "") {
    // Always fetch the canonical settings snapshot when this entry opens.
    // The Zotero preference pane and this workbench must never render two
    // independently cached versions of the configuration.
    if (settingsAutoSavedRevision < settingsAutoSaveRevision) await flushSettingsAutoSave(false);
    state.settings = mergePromptLibraryDraft(await hostCall("get-settings"));
    populateSettings(state.settings);
    settingsAutoSaveBaseline = settingsPayload();
    settingsAutoSavedRevision = settingsAutoSaveRevision;
    els["settings-advanced"].open = false;
    els["settings-dialog"].style.height = "auto";
    els["settings-dialog"].querySelector(".modal-card")?.style.setProperty("height", "auto");
    if (!els["settings-dialog"].open) els["settings-dialog"].showModal();
    startAgentStatusPolling();
    void refreshAgentStatus();
    requestAnimationFrame(() => {
      syncDeepSeekWebBounds();
      fitSettingsDialog(els["settings-dialog"]);
      const field = focusID ? els[focusID] : null;
      field?.focus();
      field?.select?.();
    });
  }

  async function ensureParserTokenForParse(options = {}) {
    const settings = await hostCall("get-settings");
    state.settings = mergePromptLibraryDraft(settings);
    if (!options.force && !options.ignoreExistingParse && state.data?.parsed?.markdown) return true;
    const provider = options.parseProvider || settings.parseProvider;
    if (provider === "babeldoc") return true;
    const expired = options.reason === "expired";
    const paddle = provider === "paddle";
    const name = paddle ? "Paddle" : "MinerU";
    const key = paddle ? "paddleToken" : "mineruToken";
    if (!options.force && String(settings?.[key] || "").trim()) return true;
    const dialog = els["mineru-token-dialog"];
    const title = els["mineru-token-dialog-title"];
    const description = els["mineru-token-dialog-description"];
    const input = els["mineru-token-input"];
    const errorNode = els["mineru-token-error"];
    const saveButton = els["save-mineru-token-and-parse"];
    const linkPrefix = els["mineru-token-link-prefix"];
    const linkSuffix = els["mineru-token-link-suffix"];
    title.textContent = expired ? (paddle ? "Paddle访问令牌无法通过验证" : "MinerU访问令牌已过期") : `配置${name}访问令牌`;
    dialog.querySelector("label[for=mineru-token-input]").textContent = `${name}访问令牌`;
    const link = dialog.querySelector("a[data-external-url]");
    if (link) {
      const url = paddle ? "https://aistudio.baidu.com/account/accessToken" : "https://mineru.net/apiManage/token";
      link.href = link.dataset.externalUrl = url;
      link.dataset.mineruTokenLink = paddle ? "false" : "true";
      link.textContent = `${name}令牌官网`;
    }
    if (linkPrefix) linkPrefix.textContent = expired ? "请前往" : "还没有令牌？前往";
    if (linkSuffix) linkSuffix.textContent = expired ? (paddle ? "检查或重新获取。" : "重新创建令牌后替换。") : "获取。";
    input.placeholder = `请粘贴${name}访问令牌`;
    description.textContent = expired
      ? (paddle
        ? "Paddle访问令牌无法通过验证，请前往官网检查并替换。"
        : "MinerU官方访问令牌每3个月会自动过期（属正常现象，并非账号异常），重新创建并替换即可。")
      : "解析文献前需要先填写访问令牌。";
    input.value = "";
    errorNode.hidden = !expired;
    errorNode.textContent = expired
      ? (paddle
        ? "当前令牌已无法通过Paddle验证，请粘贴新令牌后重试。"
        : "旧令牌已过期，请粘贴新创建的MinerU访问令牌后重试。")
      : "";
    saveButton.disabled = false;
    saveButton.textContent = expired ? "保存新令牌并重试" : "保存并继续解析";

    return new Promise(resolve => {
      let settled = false;
      const finish = value => {
        if (settled) return;
        settled = true;
        dialog.removeEventListener("close", onClose);
        saveButton.removeEventListener("click", onSave);
        input.removeEventListener("keydown", onKeyDown);
        resolve(value);
      };
      const onClose = () => finish(false);
      const onKeyDown = event => {
        if (event.key === "Enter") {
          event.preventDefault();
          void onSave();
        }
      };
      const onSave = async () => {
        const token = input.value.trim();
        if (!token) {
          errorNode.textContent = `请先填写${name}访问令牌。`;
          errorNode.hidden = false;
          input.focus();
          return;
        }
        try {
          saveButton.disabled = true;
          errorNode.hidden = true;
          await hostCall(paddle ? "save-paddle-token" : "save-mineru-token", { token });
          state.settings = { ...state.settings, [key]: token };
          els[paddle ? "setting-paddle-token" : "setting-mineru-token"].value = token;
          finish(true);
          dialog.close("saved");
        }
        catch (error) {
          errorNode.textContent = String(error?.message || error);
          errorNode.hidden = false;
          saveButton.disabled = false;
          input.focus();
        }
      };
      dialog.addEventListener("close", onClose);
      saveButton.addEventListener("click", onSave);
      input.addEventListener("keydown", onKeyDown);
      dialog.showModal();
      requestAnimationFrame(() => input.focus());
    });
  }

  async function selectDocumentParser(message = "", failedProvider = "", attachment = false) {
    const dialog = document.getElementById("document-parser-dialog");
    if (dialog.open || state.running.size) return null;
    const select = document.getElementById("document-parser-provider");
    const notice = document.getElementById("document-parser-message");
    const parsed = Boolean(state.data?.parsed?.markdown);
    notice.hidden = !message;
    notice.textContent = message;
    const local = select.querySelector('option[value="babeldoc"]');
    local.disabled = (!attachment && state.data?.capabilities?.canUseLayoutReader === false)
      || state.settings?.babelDocStatus?.platformSupported === false;
    select.value = failedProvider === "babeldoc" ? "mineru" : failedProvider ? (local.disabled ? "mineru" : "babeldoc")
      : state.data?.parsed?.meta?.parseProvider || state.settings?.parseProvider || "mineru";
    if (select.selectedOptions[0]?.disabled) select.value = "mineru";
    document.getElementById("document-parser-title").textContent = attachment ? "选择附件的解析服务" : "选择本文献的解析服务";
    document.getElementById("document-parser-submit").textContent = attachment ? "解析附件" : parsed ? "重新解析本文献" : "解析本文献";
    dialog.returnValue = "cancel";
    const choice = new Promise(resolve => dialog.addEventListener("close", () => {
      resolve(dialog.returnValue === "parse" ? select.value : "");
    }, { once: true }));
    dialog.showModal();
    return choice;
  }

  async function chooseDocumentParser(message = "", failedProvider = "") {
    const parseProvider = await selectDocumentParser(message, failedProvider);
    if (!parseProvider) return null;
    return runAction("parse", { parseProvider, force: Boolean(state.data?.parsed?.markdown) }, { success: "文献已解析", offerParserSwitch: false });
  }

  async function runAction(method, payload = {}, options = {}) {
    try {
      lastActionError = "";
      state.reasoning = "";
      if (method === "parse" && !await ensureParserTokenForParse({ ignoreExistingParse: Boolean(payload.force), parseProvider: payload.parseProvider })) return null;
      const publicationRevision = state.layoutPublicationRevision;
      const result = await hostCall(method, payload);
      if (["parse", "supplement-paddle-lines", "regenerate-native-pdf"].includes(method) && result?.state) {
        setData(result.state);
        if (method === "regenerate-native-pdf") queueLayoutPDFAttachmentsAfterFinalPublication();
      }
      else if (method === "translate") {
        state.data.translation = result;
        renderStreamPanes();
        await refreshState();
      }
      else if (method === "translate-layout") {
        state.data.layout = { ...(state.data.layout || {}), ...result };
        // The completed layout event is normally delivered before this bridge
        // response. Publish from the response only if that event was lost;
        // otherwise this would re-create the same fully fitted DOM twice.
        if (state.layoutPublicationRevision === publicationRevision) renderLayoutPanes();
        // Refresh metadata/settings without mounting the just-published model
        // once more. The response above already provides the final model when
        // the event fallback was needed.
        await refreshState({ preserveLayout: true });
        // A first translation has no prior meta.json when its final event is
        // emitted, so that event intentionally lacks the new identity. Its
        // bridge response carries the persisted final metadata; use it as the
        // fallback trigger. Existing/retranslated layouts were already queued
        // by the final publication event and are deduplicated by identity.
        if (result?.meta?.complete === true) queueLayoutPDFAttachmentsAfterFinalPublication();
      }
      else if (method === "manual-translation-import") {
        if (payload.mode === "layout") {
          state.data.layout = { ...(state.data.layout || {}), ...result };
          if (state.layoutPublicationRevision === publicationRevision) renderLayoutPanes();
          if (result?.meta?.complete) queueLayoutPDFAttachmentsAfterFinalPublication();
        }
        else {
          state.data.translation = result;
          renderStreamPanes();
        }
        await refreshState({ preserveLayout: payload.mode === "layout" });
      }
      if (options.success) {
        // The operation-finished event only clears the busy state. Make the
        // successful result visible even if the final streaming event was
        // lost or arrived before the bridge response was rendered.
        setStatus(options.success, 100, "success");
        addLog(options.success);
        toast(options.success);
      }
      if (method === "parse" && result?.state?.capabilities?.parseProvider === "babeldoc") {
        const missing = result.state.parsed?.meta?.scannedPages?.length;
        if (missing) toast(`${missing} 页扫描内容未完整提取。可通过「解析服务」改用 MinerU 或 PaddleOCR。`, "warning");
      }
      return result;
    }
    catch (error) {
      if (!error.cancelled) {
        const message = String(error?.message || error);
        lastActionError = message;
        const cacheProtectionPrefix = "DEEPSEEK_FAST_CACHE_PROTECTION:";
        const parser = payload.parseProvider || state.settings?.parseProvider;
        const isBabelDoc = parser === "babeldoc";
        const paddle = parser === "paddle";
        const tokenError = !isBabelDoc && (paddle ? U.isPaddleTokenCredentialError?.(error) : U.isMinerUTokenCredentialError?.(error));
        if (method === "parse" && tokenError) {
          const notice = paddle
            ? "Paddle访问令牌无法通过验证，请前往官网检查或重新获取。"
            : "MinerU访问令牌已过期（官方令牌每3个月自动失效，并非账号异常），请前往官网重新创建并替换。";
          lastActionError = notice;
          setStatus(paddle ? "Paddle访问令牌需要更新" : "MinerU访问令牌已过期，请更新", null, "error");
          addLog(notice, "error");
          const replaced = await ensureParserTokenForParse({ force: true, reason: "expired", parseProvider: parser });
          if (replaced) return runAction(method, payload, options);
        }
        else if (message.startsWith(cacheProtectionPrefix)) {
          const detail = message.slice(cacheProtectionPrefix.length);
          setStatus("DeepSeek 快速翻译已停止", null, "neutral");
          toast(detail, "warning");
          addLog(detail, "warning");
          window.alert(`DeepSeek 快速翻译已停止\n\n${detail}`);
        }
        else {
          setStatus(message, null, "error");
          toast(message, "error");
          addLog(message, "error");
          if (method === "parse" && options.offerParserSwitch !== false) {
            return chooseDocumentParser(message, parser);
          }
          if (state.data?.capabilities?.parseProvider === "babeldoc"
            && ["translate-layout", "manual-translation-import", "regenerate-native-pdf"].includes(method)) await refreshState();
          const configurationField = ["translate", "translate-layout"].includes(method)
            ? translationConfigurationField(message)
            : "";
          if (configurationField) {
            try { await openSettingsDialog(configurationField); }
            catch (settingsError) { toast(settingsError.message || "无法打开设置", "error"); }
          }
        }
      }
      return null;
    }
  }

  async function refreshChatSessions(loadCurrent = true) {
    try {
      state.sessions = await hostCall("chat-list");
      if (loadCurrent && state.currentSession?.id) state.currentSession = await hostCall("chat-load", { sessionID: state.currentSession.id });
      renderChatSessions();
      renderChat();
    }
    catch (error) { toast(error.message, "error"); }
  }

  function applyOpenContext(payload) {
    if (payload.quote) {
      state.selectedText = "";
      prepareReaderAsk(typeof payload.quote === "object" ? payload.quote : { type: "text", text: String(payload.quote), pane: "source" });
    }
    if (payload.prompt && !payload.quote) {
      els["chat-input"].value = String(payload.prompt);
      els["chat-input"].focus();
    }
  }

  async function copyText(text, successMessage = "已复制") {
    const value = String(text || "");
    try {
      const result = await hostCall("clipboard-write-text", { text: value });
      if (result?.copied) {
        toast(successMessage);
        return true;
      }
    }
    catch (_) {}
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
        toast(successMessage);
        return true;
      }
    }
    catch (_) {}
    const textarea = document.createElement("textarea");
    textarea.value = value;
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    let copied = false;
    try {
      textarea.select();
      copied = document.execCommand("copy") === true;
    }
    catch (_) {}
    textarea.remove();
    if (copied) {
      toast(successMessage);
      return true;
    }
    toast("复制失败，请重试", "warning");
    return false;
  }

  function bindScrollSync() {
    // Keep anchor measurement out of the scroll hot path. Repeatedly walking
    // every positioned layout block and reading its rect forced synchronous
    // reflow for every wheel tick, which was particularly visible in layout
    // mode. The original reader caches anchors and only invalidates them on a
    // size/content change.
    const anchorCache = new WeakMap();
    const anchorY = (scroll, node) => {
      const scrollRect = scroll.getBoundingClientRect();
      return scroll.scrollTop + node.getBoundingClientRect().top - scrollRect.top;
    };
    const dedupeAnchors = anchors => {
      anchors.sort((a, b) => a.y - b.y || b.priority - a.priority);
      const deduped = [];
      for (const anchor of anchors) {
        const previous = deduped[deduped.length - 1];
        if (previous && Math.abs(previous.y - anchor.y) < 1 && previous.priority >= anchor.priority) continue;
        if (previous && Math.abs(previous.y - anchor.y) < 1) deduped.pop();
        deduped.push(anchor);
      }
      return deduped;
    };
    const imageAnchor = (scroll, image) => {
      // Distant layout images deliberately drop `src`; retain their stable
      // resource identity so scroll synchronization does not collapse them
      // into the current document URL while they are unloaded.
      const source = image.dataset.layoutImageSrc || image.getAttribute("src") || image.currentSrc || "";
      const key = U.imageAnchorKey(source);
      return key
        ? { key, y: anchorY(scroll, image), node: image, priority: 85 }
        : null;
    };
    const anchorCatalogFor = scroll => {
      const cached = anchorCache.get(scroll);
      const signature = `${scroll.scrollHeight}:${scroll.clientHeight}:${scroll.clientWidth}`;
      if (cached?.signature === signature) return cached.catalog;
      const top = { key: "__top__", y: 0, node: null, priority: 100 };
      const fallbackAnchors = [top];
      const imageAnchors = [top];
      // The inactive layout DOM remains mounted in the same scroll containers.
      // Hidden pages must not change the stream reader's anchor catalog.
      const pageNodes = state.mode === "layout"
        ? [...scroll.querySelectorAll(".layout-page-wrap")]
        : [];
      if (pageNodes.length) {
        for (const page of pageNodes) {
          fallbackAnchors.push({ key: `page:${page.dataset.page || ""}`, y: anchorY(scroll, page), node: page, priority: 90 });
        }
        const seenBlocks = new Set();
        for (const block of scroll.querySelectorAll("[data-block-id]")) {
          const id = String(block.dataset.blockId || "");
          if (!id || seenBlocks.has(id)) continue;
          seenBlocks.add(id);
          fallbackAnchors.push({ key: `block:${id}`, y: anchorY(scroll, block), node: block, priority: 95 });
        }
        [...scroll.querySelectorAll(".layout-block.layout-image img")].forEach(image => {
          const anchor = imageAnchor(scroll, image);
          if (anchor) imageAnchors.push(anchor);
        });
      }
      else {
        const explicitBlocks = [...scroll.querySelectorAll(".markdown-body .litmtrans-sync-anchor[id]")];
        for (const anchor of explicitBlocks) {
          fallbackAnchors.push({ key: `block:${anchor.id}`, y: anchorY(scroll, anchor), node: anchor, priority: 95 });
        }
        const headingCounts = new Map();
        for (const heading of scroll.querySelectorAll(".markdown-body h1, .markdown-body h2, .markdown-body h3, .markdown-body h4, .markdown-body h5, .markdown-body h6")) {
          const level = Number(heading.tagName.slice(1));
          const next = (headingCounts.get(level) || 0) + 1;
          headingCounts.set(level, next);
          fallbackAnchors.push({ key: `heading:${level}:${next}`, y: anchorY(scroll, heading), node: heading, priority: 90 });
        }
        [...scroll.querySelectorAll(".markdown-body img")].forEach(image => {
          const anchor = imageAnchor(scroll, image);
          if (anchor) imageAnchors.push(anchor);
        });
        [...scroll.querySelectorAll(".markdown-body table")].forEach((table, index) => {
          fallbackAnchors.push({ key: `table:${index + 1}`, y: anchorY(scroll, table), node: table, priority: 85 });
        });
        // Older cached renders may not contain explicit block markers. Keep
        // positional anchors solely as a backwards-compatible fallback.
        if (!explicitBlocks.length) {
          [...scroll.querySelectorAll(".markdown-body > p, .markdown-body > ul, .markdown-body > ol, .markdown-body > blockquote, .markdown-body > pre")].forEach((node, index) => {
            fallbackAnchors.push({ key: `flow:${index + 1}`, y: anchorY(scroll, node), node, priority: 40 });
          });
        }
      }
      const bottom = {
        key: "__bottom__",
        y: Math.max(0, scroll.scrollHeight - scroll.clientHeight),
        node: null,
        priority: 100
      };
      fallbackAnchors.push(bottom);
      imageAnchors.push(bottom);
      const catalog = {
        fallbackAnchors: dedupeAnchors(fallbackAnchors),
        imageAnchors: dedupeAnchors(imageAnchors)
      };
      anchorCache.set(scroll, { signature, catalog });
      return catalog;
    };
    const pairedAnchorsFor = (source, target) => {
      const sourceCatalog = anchorCatalogFor(source);
      const targetCatalog = anchorCatalogFor(target);
      const sharedImageKeys = new Set(U.sharedImageAnchorKeys(
        sourceCatalog.imageAnchors.filter(anchor => anchor.node).map(anchor => anchor.key),
        targetCatalog.imageAnchors.filter(anchor => anchor.node).map(anchor => anchor.key)
      ));
      if (sharedImageKeys.size) {
        const keepSharedImageOrEdge = anchor => !anchor.node || sharedImageKeys.has(anchor.key);
        return {
          mode: "image",
          source: sourceCatalog.imageAnchors.filter(keepSharedImageOrEdge),
          target: targetCatalog.imageAnchors.filter(keepSharedImageOrEdge)
        };
      }
      return {
        mode: "fallback",
        source: sourceCatalog.fallbackAnchors,
        target: targetCatalog.fallbackAnchors
      };
    };
    const payloadFor = (scroll, anchors, anchorMode) => {
      const y = scroll.scrollTop;
      let previous = anchors[0];
      let next = anchors[anchors.length - 1];
      for (const anchor of anchors) {
        if (anchor.y <= y) previous = anchor;
        if (anchor.y >= y) {
          next = anchor;
          break;
        }
      }
      const range = Math.max(1, scroll.scrollHeight - scroll.clientHeight);
      const span = Math.max(1, next.y - previous.y);
      let focusImage = null;
      const viewport = scroll.getBoundingClientRect();
      const focusLine = viewport.top + scroll.clientHeight * .42;
      for (const anchor of anchors.filter(candidate => candidate.node && candidate.key.startsWith("image:"))) {
        const image = anchor.node;
        const rect = image.getBoundingClientRect();
        const distance = Math.abs((rect.top + rect.bottom) / 2 - focusLine);
        if (!focusImage || distance < focusImage.distance) {
          focusImage = {
            key: anchor.key,
            viewportTop: rect.top - viewport.top,
            distance,
            visible: rect.bottom > viewport.top && rect.top < viewport.bottom
          };
        }
      }
      if (focusImage && !focusImage.visible && focusImage.distance > Math.max(180, scroll.clientHeight * .3)) focusImage = null;
      return {
        anchorMode,
        ratio: Math.max(0, Math.min(1, y / range)),
        previousKey: previous.key,
        nextKey: next.key,
        localRatio: Math.max(0, Math.min(1, (y - previous.y) / span)),
        offset: y - previous.y,
        focusImageKey: focusImage?.key || "",
        focusImageViewportTop: focusImage?.viewportTop ?? null
      };
    };
    const scrollToPayload = (scroll, payload, anchors) => {
      const byKey = new Map(anchors.map(anchor => [anchor.key, anchor]));
      const previous = byKey.get(payload.previousKey);
      const next = byKey.get(payload.nextKey);
      const focus = payload.focusImageKey ? byKey.get(payload.focusImageKey) : null;
      let top = null;
      if (focus?.node && payload.focusImageViewportTop != null) {
        top = focus.y - Number(payload.focusImageViewportTop);
      }
      else if (previous && next && next.y >= previous.y) {
        top = previous.y + (next.y - previous.y) * Number(payload.localRatio || 0);
      }
      else if (previous) top = previous.y + Number(payload.offset || 0);
      else if (next) top = next.y - (1 - Number(payload.localRatio || 0)) * Math.max(0, next.y);
      const range = Math.max(0, scroll.scrollHeight - scroll.clientHeight);
      if (top == null || !Number.isFinite(top)) top = Number(payload.ratio || 0) * range;
      const nextTop = Math.max(0, Math.min(range, top));
      if (Math.abs(scroll.scrollTop - nextTop) > .5) scroll.scrollTop = nextTop;
    };
    const invalidate = scroll => anchorCache.delete(scroll);
    let lastUserPair = null;
    const queueSync = (source, target) => {
      state.syncSource = { source, target };
      if (state.syncFrame) return;
      state.syncFrame = requestAnimationFrame(() => {
        state.syncFrame = null;
        const pending = state.syncSource;
        state.syncSource = null;
        if (!pending || !state.syncScroll || state.mode === "layout") return;
        pending.target._litmtransProgrammaticUntil = performance.now() + 140;
        const pairedAnchors = pairedAnchorsFor(pending.source, pending.target);
        scrollToPayload(
          pending.target,
          payloadFor(pending.source, pairedAnchors.source, pairedAnchors.mode),
          pairedAnchors.target
        );
      });
    };
    const bind = (source, target) => {
      const markUserIntent = () => {
        const now = performance.now();
        source._litmtransUserScrollAt = now;
        source._litmtransUserScrollUntil = now + 700;
        lastUserPair = { source, target, at: now };
      };
      source.addEventListener("wheel", markUserIntent, { passive: true });
      source.addEventListener("touchstart", markUserIntent, { passive: true });
      source.addEventListener("pointerdown", markUserIntent, { passive: true });
      source.addEventListener("keydown", markUserIntent, { passive: true });
      new ResizeObserver(() => invalidate(source)).observe(source);
      new MutationObserver(() => invalidate(source)).observe(source, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["src"]
      });
      source.addEventListener("load", event => {
        if (String(event.target?.tagName || "").toLowerCase() !== "img") return;
        invalidate(source);
        // Loading image metadata changes every following anchor coordinate.
        // Repeat the newest user-driven mapping after that geometry settles,
        // like the original reader's post-load synchronization pass.
        if (lastUserPair && performance.now() - lastUserPair.at < 3000) {
          invalidate(lastUserPair.source);
          invalidate(lastUserPair.target);
          queueSync(lastUserPair.source, lastUserPair.target);
        }
      }, true);
      source.addEventListener("scroll", () => {
        // A target assignment emits its own scroll event. Never treat that
        // event (or geometry restoration) as new user intent, otherwise the
        // opposite pane immediately sends a slightly different anchor back.
        if (!state.syncScroll || performance.now() < Number(source._litmtransProgrammaticUntil || 0)) return;
        if (performance.now() > Number(source._litmtransUserScrollUntil || 0)) return;
        if (lastUserPair?.source !== source) return;
        if (source.scrollHeight <= source.clientHeight || target.scrollHeight <= target.clientHeight) return;
        queueSync(source, target);
      }, { passive: true });
    };
    bind(els["source-scroll"], els["translation-scroll"]);
    bind(els["translation-scroll"], els["source-scroll"]);
    let readerJumpFrame = null;
    let readerJumpInFlight = false;
    let pendingReaderJump = null;
    let layoutSyncSettleTimer = 0;
    const translationScroll = els["translation-scroll"];
    const markTranslationLayoutIntent = () => {
      translationScroll._litmtransProgrammaticUntil = 0;
      state.readerSyncUntil = 0;
      if (state.mode === "layout") {
        state.layoutSyncLeader = "translation";
        state.layoutSyncLeaderUntil = performance.now() + 900;
      }
    };
    translationScroll.addEventListener("wheel", markTranslationLayoutIntent, { passive: true });
    translationScroll.addEventListener("pointerdown", markTranslationLayoutIntent, { passive: true });
    translationScroll.addEventListener("touchstart", markTranslationLayoutIntent, { passive: true });
    translationScroll.addEventListener("keydown", markTranslationLayoutIntent, { passive: true });
    const flushReaderJump = () => {
      if (state.mode !== "layout" || !state.syncScroll || state.layoutSyncLeader === "source") {
        pendingReaderJump = null;
        return;
      }
      if (readerJumpInFlight || !pendingReaderJump) return;
      const next = pendingReaderJump;
      pendingReaderJump = null;
      readerJumpInFlight = true;
      state.readerSyncUntil = performance.now() + 260;
      state.readerSyncPage = next.page;
      state.readerSyncPageRatio = next.pageRatio;
      void hostCall("reader-preview-jump", {
        page: next.page,
        pageRatio: next.pageRatio,
        anchorRatio: next.anchorRatio,
        syncScroll: true
      }).catch(() => {}).finally(() => {
        readerJumpInFlight = false;
        if (pendingReaderJump) flushReaderJump();
      });
    };
    const syncTranslationToSource = (force = false) => {
      if (state.mode !== "layout" || !state.syncScroll || state.layoutSyncLeader === "source") {
        pendingReaderJump = null;
        return;
      }
      const location = layoutPageAtViewportAnchor(translationScroll, .35);
      if (!location) return;
      const page = location.page;
      if (!force && page === state.readerSyncPage && Math.abs(location.pageRatio - state.readerSyncPageRatio) * location.pageHeight < 1) return;
      pendingReaderJump = {
        page,
        pageRatio: location.pageRatio,
        anchorRatio: location.anchorRatio
      };
      flushReaderJump();
    };
    els["translation-scroll"].addEventListener("scroll", () => {
      if (state.readerView === "translation" || state.swapped) updateReaderPageNumber();
      if (state.mode !== "layout" || !state.syncScroll) return;
      const now = performance.now();
      const programmaticUntil = Number(translationScroll._litmtransProgrammaticUntil || 0);
      const programmaticTarget = Number(translationScroll._litmtransProgrammaticTarget);
      if (now < programmaticUntil) {
        if (!Number.isFinite(programmaticTarget) || Math.abs(translationScroll.scrollTop - programmaticTarget) <= 3) return;
        markTranslationLayoutIntent();
      }
      state.layoutSyncLeader = "translation";
      state.layoutSyncLeaderUntil = now + 900;
      clearTimeout(layoutSyncSettleTimer);
      layoutSyncSettleTimer = setTimeout(() => {
        layoutSyncSettleTimer = 0;
        if (state.mode === "layout" && state.syncScroll && state.layoutSyncLeader === "translation") {
          syncTranslationToSource(true);
        }
      }, 110);
      if (readerJumpFrame) return;
      readerJumpFrame = requestAnimationFrame(() => {
        readerJumpFrame = null;
        syncTranslationToSource(false);
      });
    }, { passive: true });
  }

  function bindSplitHandle() {
    const handle = els["split-handle"];
    let dragging = false;
    const isStacked = () => window.matchMedia?.("(max-width: 700px)")?.matches;
    const move = event => {
      if (!dragging) return;
      const rect = els["reader-split"].getBoundingClientRect();
      const vertical = isStacked();
      const size = vertical ? rect.height : rect.width;
      if (size <= 0) return;
      const origin = vertical ? rect.top : rect.left;
      const pointer = vertical ? event.clientY : event.clientX;
      const ratio = Math.max(.22, Math.min(.78, (pointer - origin) / size));
      document.documentElement.style.setProperty("--source-share", `${ratio * 100}%`);
    };
    handle.addEventListener("pointerdown", event => {
      dragging = true;
      handle.setPointerCapture(event.pointerId);
      event.preventDefault();
    });
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", event => {
      dragging = false;
      try { handle.releasePointerCapture(event.pointerId); } catch (_) {}
      scheduleSourcePDFFit(true);
    });
    handle.addEventListener("keydown", event => {
      const vertical = isStacked();
      const keys = vertical ? ["ArrowUp", "ArrowDown"] : ["ArrowLeft", "ArrowRight"];
      if (!keys.includes(event.key)) return;
      const current = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--source-share")) || 50;
      const decrease = vertical ? event.key === "ArrowUp" : event.key === "ArrowLeft";
      const next = Math.max(22, Math.min(78, current + (decrease ? -3 : 3)));
      document.documentElement.style.setProperty("--source-share", `${next}%`);
      scheduleSourcePDFFit(true);
      event.preventDefault();
    });
  }

  function bindSidebarSplitHandle() {
    const handle = els["sidebar-split-handle"];
    if (!handle) return;
    const minimum = 320;
    const minimumReaderWidth = 500;
    let dragging = false;
    let userSized = false;
    let requestedWidth = null;
    const appWidth = () => Math.round(Number(els["app"].getBoundingClientRect?.().width || 0));
    const isStacked = () => {
      const width = appWidth();
      return width > 0 ? width <= 860 : Boolean(window.matchMedia?.("(max-width: 860px)")?.matches);
    };
    const responsiveDefaultWidth = () => {
      const width = appWidth();
      if (width > 0) {
        if (width <= 860) return 0;
        if (width <= 1180) return 320;
        if (width <= 1280) return 330;
      }
      return parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--sidebar-width")) || 350;
    };
    const maximumWidth = () => Math.max(minimum, els["app"].getBoundingClientRect().width - minimumReaderWidth);
    const updateHandleState = (width, maximum) => {
      handle.setAttribute("aria-valuemin", String(minimum));
      handle.setAttribute("aria-valuemax", String(Math.round(maximum)));
      handle.setAttribute("aria-valuenow", String(Math.round(width)));
    };
    const apply = (width, remember = true) => {
      const maximum = maximumWidth();
      const requested = Number(width);
      const next = Math.max(minimum, Math.min(maximum, Math.round(Number.isFinite(requested) ? requested : minimum)));
      if (remember) {
        userSized = true;
        requestedWidth = Number.isFinite(requested) ? requested : next;
      }
      document.documentElement.style.setProperty("--sidebar-width", `${next}px`);
      updateHandleState(next, maximum);
      syncDeepSeekWebBounds();
    };
    const move = event => {
      if (!dragging) return;
      const rect = els["main-grid"]?.getBoundingClientRect?.() || els["app"].getBoundingClientRect();
      apply(rect.right - event.clientX);
    };
    handle.addEventListener("pointerdown", event => {
      if (isStacked()) return;
      dragging = true;
      handle.setPointerCapture(event.pointerId);
      event.preventDefault();
    });
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", event => {
      dragging = false;
      try { handle.releasePointerCapture(event.pointerId); } catch (_) {}
    });
    handle.addEventListener("keydown", event => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      if (isStacked()) return;
      const current = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--sidebar-width")) || 350;
      const next = event.key === "Home" ? minimum
        : event.key === "End" ? maximumWidth()
          : current + (event.key === "ArrowLeft" ? 20 : -20);
      apply(next);
      event.preventDefault();
    });
    const syncResponsiveWidth = () => {
      if (isStacked()) {
        document.documentElement.style.setProperty("--sidebar-width", "0px");
        handle.setAttribute("aria-valuemax", "0");
        handle.setAttribute("aria-valuenow", "0");
        syncDeepSeekWebBounds();
        return;
      }
      if (userSized && Number.isFinite(requestedWidth)) {
        apply(requestedWidth, false);
        return;
      }
      // 按工作区实测宽度重新计算默认值，避免小窗口宽度被内联样式冻结。
      const responsiveWidth = responsiveDefaultWidth();
      const maximum = maximumWidth();
      const next = Math.max(minimum, Math.min(maximum, responsiveWidth));
      document.documentElement.style.setProperty("--sidebar-width", `${next}px`);
      updateHandleState(next, maximum);
      syncDeepSeekWebBounds();
    };
    window.addEventListener("resize", syncResponsiveWidth);
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(syncResponsiveWidth);
      observer.observe(els["app"]);
    }
    syncResponsiveWidth();
  }

  function syncSplitHandleOrientation() {
    const handle = els["split-handle"];
    if (!handle) return;
    handle.setAttribute("aria-orientation", window.matchMedia?.("(max-width: 700px)")?.matches ? "horizontal" : "vertical");
  }

  // Local intent detection is deliberately conservative: diagram nouns alone
  // often occur in questions about an existing diagram rather than a request
  // to create one. Button tasks bypass this detector entirely.
  function detectDiagramIntent(value) {
    const text = String(value || "").trim();
    const flow = /(?:流程图|算法图|flow\s*chart|flowchart|workflow)/i.test(text);
    const map = /(?:思维导图|脑图|mind\s*map|mindmap)/i.test(text);
    if (!flow && !map) return { taskType: "" };
    const negative = /(?:不要|别|无需|不需要)\s*(?:画|绘制|生成|制作|整理|转成|用).{0,10}(?:流程图|算法图|脑图|思维导图|flow\s*chart|mind\s*map)|(?:什么是|区别|解释.{0,12}(?:刚才|这个|该).{0,12}(?:流程图|脑图))/i;
    if (negative.test(text)) return { taskType: "" };
    const action = /(?:画|绘制|生成|制作|整理成|转成|用.{0,8}(?:表示|展示)|visuali[sz]e|create|draw)/i;
    const terse = /^(?:思维导图|脑图|mind\s*map|mindmap|流程图|算法图|flow\s*chart|flowchart|workflow)[！!。.]?$/i;
    if (!action.test(text) && !terse.test(text)) return { taskType: "" };
    return { taskType: flow ? "generic_flowchart" : "generic_mindmap" };
  }

  function bindEditableContextMenu() {
    let menu = null;
    let contextTarget = null;
    let savedRange = null;
    const editableInputTypes = new Set(["", "text", "password", "search", "email", "url", "tel", "number"]);
    const editableControl = target => {
      const control = target?.closest?.("input, textarea");
      if (!control || control.disabled) return null;
      if (control.localName === "input" && !editableInputTypes.has(String(control.type || "").toLowerCase())) return null;
      return control;
    };
    const removeMenu = () => {
      menu?.remove();
      menu = null;
      contextTarget = null;
      savedRange = null;
    };
    const selectionRange = control => {
      const length = String(control.value || "").length;
      const start = Number.isInteger(control.selectionStart) ? control.selectionStart : length;
      const end = Number.isInteger(control.selectionEnd) ? control.selectionEnd : start;
      return { start, end };
    };
    const replaceSelection = (control, replacement, targetRange = null) => {
      control.focus();
      const current = selectionRange(control);
      const range = targetRange && Number.isInteger(targetRange.start) && Number.isInteger(targetRange.end)
        ? targetRange
        : current;
      const insertText = String(replacement || "");
      if (Number.isInteger(range.start) && typeof control.setRangeText === "function") {
        control.setRangeText(insertText, range.start, range.end, "end");
        if (typeof control.setSelectionRange === "function") {
          const nextPos = range.start + insertText.length;
          control.setSelectionRange(nextPos, nextPos);
        }
      }
      else {
        control.value = insertText;
      }
      control.dispatchEvent(new Event("input", { bubbles: true }));
      control.dispatchEvent(new Event("change", { bubbles: true }));
    };
    const selectedText = (control, targetRange = null) => {
      const { start, end } = targetRange && Number.isInteger(targetRange.start) && Number.isInteger(targetRange.end)
        ? targetRange
        : selectionRange(control);
      return String(control.value || "").slice(start, end);
    };
    const writeSelectedText = async (control, targetRange = null) => {
      const text = selectedText(control, targetRange);
      if (!text) return false;
      try {
        await hostCall("clipboard-write-text", { text });
        return true;
      }
      catch (_) {
        if (navigator.clipboard?.writeText) {
          try {
            await navigator.clipboard.writeText(text);
            return true;
          }
          catch (_) {}
        }
        return false;
      }
    };

    document.addEventListener("contextmenu", event => {
      const control = editableControl(event.target);
      if (!control) return;
      event.preventDefault();
      event.stopPropagation();
      removeMenu();

      contextTarget = control;
      savedRange = selectionRange(control);
      const { start, end } = savedRange;
      const hasSelection = end > start;
      const readOnly = Boolean(control.readOnly);
      menu = document.createElement("div");
      menu.className = "layout-formula-menu editable-context-menu";
      menu.setAttribute("role", "menu");
      const addAction = (label, action, disabled = false) => {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = label;
        button.disabled = disabled;
        button.setAttribute("role", "menuitem");
        button.addEventListener("mousedown", downEvent => downEvent.preventDefault());
        button.addEventListener("click", () => {
          const currentControl = contextTarget || control;
          const currentRange = savedRange;
          removeMenu();
          void Promise.resolve(action(currentControl, currentRange)).catch(error => toast(error.message || `${label}失败`, "error"));
        });
        menu.appendChild(button);
      };
      addAction("剪切", async (targetControl, targetRange) => {
        const c = targetControl || control;
        if (await writeSelectedText(c, targetRange)) replaceSelection(c, "", targetRange);
      }, readOnly || !hasSelection);
      addAction("复制", (targetControl, targetRange) => writeSelectedText(targetControl || control, targetRange), !hasSelection);
      addAction("粘贴", async (targetControl, targetRange) => {
        const c = targetControl || control;
        let pastedText = "";
        try {
          const result = await hostCall("clipboard-read-text");
          if (typeof result?.text === "string" && result.text.length > 0) {
            pastedText = result.text;
          }
        }
        catch (_) {}
        if (!pastedText && typeof navigator?.clipboard?.readText === "function") {
          try {
            const webText = await navigator.clipboard.readText();
            if (typeof webText === "string" && webText.length > 0) {
              pastedText = webText;
            }
          }
          catch (_) {}
        }
        if (pastedText) {
          replaceSelection(c, pastedText, targetRange);
        }
        else {
          c.focus();
          const executed = document.execCommand("paste");
          if (!executed && !String(c.value || "").length) {
            toast("剪贴板内容为空", "info");
          }
        }
      }, readOnly);
      addAction("全选", (targetControl) => {
        const c = targetControl || control;
        c.focus();
        c.select();
      }, !String(control.value || "").length);

      menu.style.left = `${Math.max(4, Math.min(window.innerWidth - 150, event.clientX))}px`;
      menu.style.top = `${Math.max(4, Math.min(window.innerHeight - 150, event.clientY))}px`;
      // A modal <dialog> lives in the browser's top layer. No z-index on an
      // element under <body> can place it above that layer, so keep the menu
      // inside the active dialog when the edited control belongs to one.
      (control.closest("dialog[open]") || document.body).appendChild(menu);
    }, true);
    document.addEventListener("pointerdown", event => {
      if (menu && !menu.contains(event.target)) removeMenu();
    }, true);
    document.addEventListener("keydown", event => {
      if (event.key === "Escape") removeMenu();
    });
    window.addEventListener("blur", removeMenu);
  }

  function bindEvents() {
    bindEditableContextMenu();
    bindReferenceLinkPreview();
    document.addEventListener("click", event => {
      const link = event.target?.closest?.("a");
      if (!link) return;
      if (link.dataset.mineruTokenLink === "true") {
        event.preventDefault();
        if (!els["mineru-token-link-dialog"]?.open) els["mineru-token-link-dialog"]?.showModal();
        return;
      }
      if (link.dataset.layoutReferenceTarget) {
        event.preventDefault();
        const ids = link.dataset.layoutReferenceTargets
          ? link.dataset.layoutReferenceTargets.split(',').filter(Boolean)
          : [link.dataset.layoutReferenceTarget];
        const targets = ids.map(id => document.getElementById(id)).filter(Boolean);
        if (targets.length) {
          for (const entry of document.querySelectorAll('.layout-reference-focus')) entry.classList.remove('layout-reference-focus');
          const primary = (targets[0].classList?.contains('type-formula_number') ? findFormulaBlockForNumber(targets[0]) : null) || targets[0];
          primary.scrollIntoView({ behavior: 'smooth', block: 'center' });
          for (const target of targets) {
            target.classList.add('layout-reference-focus');
            const paired = target.classList?.contains('type-formula_number') ? findFormulaBlockForNumber(target) : null;
            if (paired) paired.classList.add('layout-reference-focus');
          }
          setTimeout(() => {
            for (const target of targets) {
              target.classList.remove('layout-reference-focus');
              const paired = target.classList?.contains('type-formula_number') ? findFormulaBlockForNumber(target) : null;
              if (paired) paired.classList.remove('layout-reference-focus');
            }
          }, 2000);
        }
        return;
      }
      const rawUrl = link.dataset.externalUrl || link.getAttribute("href") || link.href;
      if (!rawUrl || rawUrl.startsWith("#") || rawUrl.startsWith("javascript:")) return;
      let targetUrl = rawUrl;
      if (/^doi:\s*/i.test(targetUrl)) targetUrl = "https://doi.org/" + targetUrl.replace(/^doi:\s*/i, "");
      if (/^https?:\/\//i.test(targetUrl)) {
        event.preventDefault();
        void hostCall("open-external-url", { url: targetUrl })
          .catch(error => toast(error.message || "无法打开官网", "error"));
      }
    });
    els["open-token-guide-button"].addEventListener("click", openTokenGuide);
    els["close-mineru-token-link-dialog"]?.addEventListener("click", () => els["mineru-token-link-dialog"]?.close());
    els["mineru-token-link-guide"]?.addEventListener("click", () => {
      els["mineru-token-link-dialog"]?.close("guide");
      els["open-token-guide-button"]?.click();
    });
    els["mineru-token-link-direct"]?.addEventListener("click", () => {
      els["mineru-token-link-dialog"]?.close("direct");
      void hostCall("open-external-url", { url: "https://mineru.net/apiManage/token" })
        .catch(error => toast(error.message || "无法打开MinerU创建官网", "error"));
    });
    els["open-feedback-button"]?.addEventListener("click", () => {
      void hostCall("open-feedback")
        .then(() => toast("已复制运行环境信息到剪贴板，可在表单中直接粘贴 (Ctrl+V)", "success"))
        .catch(error => toast(error.message || "无法打开反馈页面", "error"));
    });
    els["open-web-mode-info-button"]?.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      if (!els["web-mode-info-dialog"]?.open) els["web-mode-info-dialog"]?.showModal();
    });
    els["close-web-mode-info-button"]?.addEventListener("click", () => els["web-mode-info-dialog"]?.close());
    els["dismiss-web-mode-info-button"]?.addEventListener("click", () => els["web-mode-info-dialog"]?.close());
    els["open-ai-websites-button"]?.addEventListener("click", () => {
      if (!els["ai-websites-dialog"]?.open) els["ai-websites-dialog"]?.showModal();
    });
    els["close-ai-websites-button"]?.addEventListener("click", () => els["ai-websites-dialog"]?.close());
    els["dismiss-ai-websites-button"]?.addEventListener("click", () => els["ai-websites-dialog"]?.close());
    bindLanguagePicker(els["setting-target-language"], els["setting-target-language-picker"]);
    bindLanguagePicker(els["setting-machine-source-language"], els["setting-machine-source-language-picker"]);
    window.addEventListener("focus", () => { void reconcileOperationState(); });
    window.addEventListener("beforeprint", restoreLayoutImagesForPrintEvent);
    window.addEventListener("afterprint", resumeLayoutImageMemoryManagement);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) void reconcileOperationState();
    });
    setInterval(() => {
      if (state.running.size && !document.hidden) void reconcileOperationState();
    }, 3000);
    updateCleanReaderButton(false);
    const recommendedTranslationModeForLongPDF = async () => {
      const result = await hostCall("pdf-page-count");
      if (Number(result?.pageCount || 0) <= 150) return state.settings?.translationMode || "full_context";
      const dialog = els["long-document-translation-dialog"];
      const choice = await new Promise(resolve => {
        const onClose = () => {
          dialog.removeEventListener("close", onClose);
          resolve(dialog.returnValue);
        };
        dialog.addEventListener("close", onClose);
        dialog.showModal();
      });
      if (choice !== "yes") return state.settings?.translationMode || "full_context";
      const settings = await hostCall("save-settings", { translationMode: "chunked" });
      state.settings = mergePromptLibraryDraft(settings);
      return "chunked";
    };
    const startTranslation = async () => {
      if (state.data?.layout?.canRegenerateNativePDF && !state.data.layout.nativePDF) {
        return runAction("regenerate-native-pdf", { targetLanguage: state.data.layout.meta?.targetLanguage }, { success: "译文 PDF 已生成" });
      }
      if (settingsAutoSavedRevision < settingsAutoSaveRevision) {
        try { await flushSettingsAutoSave(false); }
        catch (error) { toast(error?.message || "无法保存翻译设置", "error"); return; }
      }
      const translationMode = await recommendedTranslationModeForLongPDF();
      let translateImages = state.settings?.translateImages;
      if (state.mode === "layout" && translateImages) {
        const ready = await ensureImageOCRReady({ mode: "translation" });
        if (!ready.proceed) return;
        translateImages = ready.translateImages;
      }
      // Parsing is an implementation prerequisite, not a separate reading
      // action. The visible control remains one unambiguous "翻译" button.
      if (!state.data?.parsed?.markdown) {
        const parsed = await runAction("parse");
        if (!parsed) return;
      }
      if (state.mode === "layout") {
        // Checkpoint events publish partial translations while a run is in
        // progress. A later click after a failed run must resume that
        // checkpoint, not mistake it for a finished version and erase it.
        const force = Boolean(
          state.data?.layout?.meta?.complete
          && (Object.keys(state.data?.layout?.translations || {}).length || state.data?.layout?.model?.tableTranslationHash || state.data?.layout?.model?.imageTranslationHash)
          && (state.data?.parsed?.meta?.parseProvider !== "babeldoc" || state.data?.layout?.nativePDF)
        );
        if (force && !window.confirm("确认重新进行排版翻译？当前译文会继续用于阅读和导出，直到新译文完成并通过校验后自动替换。")) return;
        if (force) {
          if (state.data?.item) state.data.item.layoutPDFIdentity = "";
          state.layoutPDFGenerationKey = "";
          setStatus("正在重新翻译 · 当前仍显示上一版，完成后自动替换", null, "running");
        }
        const isWeb = state.aiMode === "web" || state.settings?.chatEngine === "deepseek_web" || state.settings?.translationProvider === "deepseek_web";
        const engine = isWeb ? "deepseek_web" : undefined;
        await runAction(
          "translate-layout",
          { mode: translationMode, force, engine, aiMode: state.aiMode, translateImages },
          { success: force ? "新版排版译文已完成" : "排版翻译完成" }
        );
        return;
      }
      const force = Boolean(state.data?.translation?.markdown);
      if (force && !window.confirm("确定重新翻译吗？\n\nLitMTrans会按照当前设置重新生成译文，现有译文会保留到新版完成。")) return;
      state.liveTranslationActive = false;
      state.liveTranslationParts = [];
      const isWeb = state.aiMode === "web" || state.settings?.chatEngine === "deepseek_web" || state.settings?.translationProvider === "deepseek_web";
      const engine = isWeb ? "deepseek_web" : undefined;
      await runAction("translate", { mode: translationMode, force, engine, aiMode: state.aiMode }, { success: force ? "重新翻译完成" : "全文翻译完成" });
    };
    els["translate-button"].addEventListener("click", () => { void startTranslation(); });
    const openManualTranslation = async ({ tablesOnly = false } = {}) => {
      if (state.mode === "layout" && !tablesOnly && state.settings?.translateImages) {
        const ready = await ensureImageOCRReady({ mode: "translation" });
        if (!ready.proceed) return;
      }
      if (!state.data?.parsed?.markdown) {
        if (!window.confirm("这篇文献尚未解析。是否立即解析？")) return;
        const parsed = await runAction("parse", {}, { success: "解析完成" });
        if (!parsed) return;
      }
      const mode = state.mode === "layout" ? "layout" : "stream";
      const result = await hostCall(tablesOnly ? "manual-table-command" : "manual-translation-command", { mode });
      manualTablesOnly = tablesOnly;
      manualTableContext = tablesOnly ? result : null;
      manualTranslationSteps = [{ command: String(result?.command || ""), response: "" }];
      manualLayoutTranslations = {};
      activeManualTranslationStep = 0;
      renderManualTranslationSteps();
      els["manual-translation-dialog"].showModal();
    };
    openTableManualTranslation = () => openManualTranslation({ tablesOnly: true });
    els["manual-translation-dialog"].addEventListener("close", () => {
      if (!manualTablesOnly) return;
      manualTablesOnly = false;
      queueLayoutPDFAttachmentsAfterFinalPublication();
    });
    const manualStepLabel = index => String(index + 1);
    const renderManualTranslationSteps = () => {
      const step = manualTranslationSteps[activeManualTranslationStep] || { command: "", response: "" };
      els["manual-translation-command"].value = step.command;
      els["manual-translation-response"].value = step.response;
      els["manual-translation-response"].placeholder = step.responseHint || "将AI的回答粘贴到这里";
      for (const id of ["manual-translation-command-tabs", "manual-translation-response-tabs"]) {
        const tabs = els[id];
        tabs.replaceChildren(...manualTranslationSteps.map((_, index) => {
          const button = document.createElement("button");
          button.type = "button";
          button.className = `manual-translation-tab${index === activeManualTranslationStep ? " active" : ""}`;
          button.textContent = manualStepLabel(index);
          button.setAttribute("aria-label", `第 ${index + 1} 轮`);
          button.setAttribute("aria-selected", String(index === activeManualTranslationStep));
          button.addEventListener("click", () => { activeManualTranslationStep = index; renderManualTranslationSteps(); });
          return button;
        }));
      }
    };
    els["manual-translate-button"].addEventListener("click", () => { void openManualTranslation(); });
    els["manual-translation-response"].addEventListener("input", () => {
      if (manualTranslationSteps[activeManualTranslationStep]) manualTranslationSteps[activeManualTranslationStep].response = els["manual-translation-response"].value;
    });
    els["copy-manual-translation-command"].addEventListener("click", async () => {
      const command = els["manual-translation-command"].value;
      try {
        await navigator.clipboard.writeText(command);
        setStatus("翻译命令已复制", null, "success");
      } catch (_) {
        els["manual-translation-command"].focus();
        els["manual-translation-command"].select();
        document.execCommand("copy");
        setStatus("翻译命令已复制", null, "success");
      }
    });
    const manualRenderButton = els["render-manual-translation"];
    manualRenderButton.addEventListener("click", async () => {
      const response = els["manual-translation-response"].value;
      if (!response.trim()) { setStatus("请先粘贴AI的回答", null, "neutral"); return; }
      const idleLabel = manualRenderButton.textContent;
      manualRenderButton.disabled = true;
      manualRenderButton.textContent = "正在渲染…";
      try {
        if (manualTablesOnly) {
          try {
            const key = tableDocumentKey();
            tableInteraction = true;
            const result = await hostCall("translate-tables", { manual: true, responses: response,
              expectedFingerprint: manualTableContext.fingerprint, targetLanguage: manualTableContext.targetLanguage });
            if (key !== tableDocumentKey()) return;
            setData(result.state);
            await rememberTableDisplay(state.settings?.translateTables !== false, true);
            manualTablesOnly = false;
            els["manual-translation-dialog"].close();
            queueLayoutPDFAttachmentsAfterFinalPublication();
          } catch (error) { toast(error.message || String(error), "error"); }
          finally { tableInteraction = false; updateOperationUI(); }
          return;
        }
        const mode = state.mode === "layout" ? "layout" : "stream";
        manualTranslationSteps[activeManualTranslationStep].response = response;
        const responses = manualTranslationSteps.map(step => step.response).filter(Boolean);
        if (mode === "layout") {
          try {
            const merged = await hostCall("manual-translation-merge-response", { mode, translations: manualLayoutTranslations, response });
            manualLayoutTranslations = merged?.translations || manualLayoutTranslations;
            setStatus(`已合并 ${Object.keys(manualLayoutTranslations).length}/${merged?.totalBlocks || "?"} 个文本块`, null, "running");
          } catch (error) {
            lastActionError = String(error?.message || error);
          }
        }
        const result = await runAction("manual-translation-import", { mode, responses: mode === "layout" ? manualLayoutTranslations : responses }, { success: "手动译文已渲染" });
        if (result) {
          els["manual-translation-dialog"].close();
          return;
        }
        try {
          const recovery = await hostCall("manual-translation-recovery-command", { mode, responses: mode === "layout" ? manualLayoutTranslations : responses });
          manualTranslationSteps.push({ command: String(recovery?.command || ""), response: "", responseHint: lastActionError || "上一轮回答未能渲染，请按左侧补救命令继续。" });
          activeManualTranslationStep = manualTranslationSteps.length - 1;
          renderManualTranslationSteps();
          setStatus(`第 ${manualTranslationSteps.length} 轮补救命令已生成`, null, "running");
        } catch (error) { toast(String(error?.message || error), "error"); }
      } finally {
        manualRenderButton.textContent = idleLabel;
        manualRenderButton.disabled = false;
      }
    });
    els["empty-parse-only-button"]?.addEventListener("click", () => {
      if (state.running.size > 0) return;
      void runAction("parse", {}, { success: "解析完成" });
    });
    els["empty-parse-button"].addEventListener("click", () => {
      if (state.running.size > 0) return;
      els["translate-button"].click();
    });
    els["reconnect-host-button"].addEventListener("click", reconnectHost);
    els["retry-source-pdf-button"].addEventListener("click", retrySourcePDF);
    els["retry-translation-pdf-button"].addEventListener("click", () => {
      translatedPDF = null;
      renderReaderView();
    });
    document.getElementById("regenerate-native-pdf-button").addEventListener("click", () => {
      void runAction("regenerate-native-pdf", { targetLanguage: state.data.layout.meta?.targetLanguage }, { success: "译文 PDF 已生成" });
    });
    els["stop-button"].addEventListener("click", async () => {
      await hostCall("stop");
      await reconcileOperationState();
      if (state.stopping.size) setStatus("正在停止…", null, "running");
      else if (state.running.size) setStatus("正在处理…", null, "running");
      else setStatus("已停止", 0, "neutral");
    });
    els["clean-reader-button"].addEventListener("click", () => {
      if (window.LitMTransBookReader?.isOpen?.()) {
        exitBookReader();
        return;
      }
      if (document.body.classList.contains("clean-reader-mode")) {
        exitCleanReader();
        return;
      }
      if (preferredFocusReaderMode() === "normal") enterCleanReader();
      else void enterBookReader();
    });
    els["clean-exit-button"]?.addEventListener("click", () => {
      exitCleanReader();
    });
    els["clean-switch-normal-button"]?.addEventListener("click", () => {
      saveFocusReaderMode("normal");
    });
    els["clean-switch-book-button"]?.addEventListener("click", () => {
      void enterBookReader();
    });
    const toggleLayoutDebugMode = enabled => {
      const active = typeof enabled === "boolean" ? enabled : !document.body.classList.contains("layout-debug");
      document.body.classList.toggle("layout-debug", active);
      if (els["debug-boxes-check"]) els["debug-boxes-check"].checked = active;
      if (state.settings) state.settings.layoutDevelopmentMode = active;
      // 调试开关仅控制标记显示，不改变已有排版结果。
      if (state.mode === "layout") publishCompactLayoutDebugLabels();
    };
    els["clean-reader-ai-button"].addEventListener("click", () => exitCleanReader({ focusChat: true }));
    document.addEventListener("keydown", event => {
      if (window.LitMTransBookReader?.isOpen?.() && !document.querySelector("dialog[open]") && window.LitMTransBookReader.handleKeydown(event)) {
        return;
      }
      if (event.key === "Escape" && document.body.classList.contains("clean-reader-mode") && !document.querySelector("dialog[open]")) {
        event.preventDefault();
        exitCleanReader();
      }
      else if ((event.ctrlKey || event.metaKey) && event.shiftKey && (event.key === "D" || event.key === "d")) {
        event.preventDefault();
        toggleLayoutDebugMode();
      }
    });
    els["export-pdf-button"].addEventListener("click", () => { void openExportDialog(); });
    els["export-dialog-close"].addEventListener("click", () => els["export-dialog"].close());
    els["export-dialog-cancel"].addEventListener("click", () => els["export-dialog"].close());
    els["export-dialog-confirm"].addEventListener("click", () => { void runSelectedExport(); });
    els["settings-button"].addEventListener("click", async () => {
      try { await openSettingsDialog(); }
      catch (error) { toast(error.message, "error"); }
    });
    els["embedded-provider-cards-button"].addEventListener("click", () => {
      renderProviderCards("chat");
      els["provider-cards-dialog"].showModal();
    });
    els["embedded-chat-provider"].addEventListener("change", () => {
      const provider = els["embedded-chat-provider"];
      const profile = state.settings?.chatProviderProfiles?.[provider.value] || {};
      const option = provider.selectedOptions[0];
      els["embedded-chat-base-url"].value = profile.baseURL || option?.dataset.baseURL || "";
      setSelectOptions(els["embedded-chat-model"], [], profile.model || option?.dataset.chatModel || "");
      els["embedded-chat-thinking-mode"].value = profile.thinkingMode || "default";
      setSelectValue(els["embedded-chat-reasoning-effort"], profile.reasoningEffort || "default");
      restoreChatReasoningPreference("embedded-chat");
      els["embedded-chat-api-key"].value = "";
      void hostCall("get-provider-api-key", { provider: provider.value }).then(result => {
        if (provider.value === result.provider) els["embedded-chat-api-key"].value = result.apiKey || "";
      }).catch(error => toast(error.message, "error"));
      updateEmbeddedChatImageSettingsVisibility();
    });
    els["embedded-chat-model"].addEventListener("change", () => {
      restoreChatReasoningPreference("embedded-chat");
      updateEmbeddedChatImageSettingsVisibility();
    });
    els["embedded-chat-api-key"].addEventListener("change", async () => {
      try {
        const result = await hostCall("save-provider-api-key", {
          provider: els["embedded-chat-provider"].value,
          apiKey: els["embedded-chat-api-key"].value.trim()
        });
        els["embedded-chat-api-key-state"].textContent = result.hasAPIKey ? "对话API密钥已保存" : "尚未配置对话API密钥";
      }
      catch (error) { toast(error.message, "error"); }
    });
    els["embedded-refresh-chat-models"].addEventListener("click", async () => {
      const button = els["embedded-refresh-chat-models"];
      try {
        button.disabled = true;
        const provider = els["embedded-chat-provider"].value;
        const baseURL = els["embedded-chat-base-url"].value.trim();
        const received = await hostCall("list-models", {
          purpose: "chat",
          provider, baseURL,
          apiKey: els["embedded-chat-api-key"].value.trim(),
          currentModel: els["embedded-chat-model"].value.trim()
        });
        if (provider !== els["embedded-chat-provider"].value || baseURL !== els["embedded-chat-base-url"].value.trim()) return;
        const models = received.map(model => typeof model === "string" ? { id: model, label: model } : model);
        const requested = els["embedded-chat-model"].value.trim();
        setSelectOptions(els["embedded-chat-model"], models, U.chooseChatModel(models.map(model => model.id), requested));
        updateEmbeddedChatImageSettingsVisibility();
        toast(`已读取 ${models.length} 个模型`, "success");
      }
      catch (error) { toast(error.message, "error"); }
      finally { button.disabled = false; }
    });
    els["save-embedded-chat-settings"].addEventListener("click", async () => {
      try {
        const settings = await hostCall("save-settings", embeddedChatSettingsPayload());
        state.settings = mergePromptLibraryDraft(settings);
        state.chatRenderMarkdown = settings.chatRenderMarkdown !== false;
        populateSettings(settings);
        populateEmbeddedChatSettings(settings);
        renderChat();
        els["chat-model-settings-dialog"].close();
        toast("对话模型设置已保存");
      }
      catch (error) { toast(error.message, "error"); }
    });
    els["translation-provider-cards-button"].addEventListener("click", () => {
      renderProviderCards("translation");
      els["provider-cards-dialog"].showModal();
    });
    els["provider-cards-button"].addEventListener("click", () => {
      renderProviderCards("chat");
      els["provider-cards-dialog"].showModal();
    });
    els["close-provider-cards"].addEventListener("click", () => els["provider-cards-dialog"].close());
    els["done-provider-cards"].addEventListener("click", () => els["provider-cards-dialog"].close());
    els["provider-card-list"].addEventListener("change", () => loadProviderCardEditor(els["provider-card-list"].value));
    els["new-provider-card"].addEventListener("click", newProviderCard);
    els["save-provider-card"].addEventListener("click", () => {
      void saveProviderCard(false).catch(error => toast(error.message, "error"));
    });
    els["apply-provider-card"].addEventListener("click", () => {
      void saveProviderCard(true).catch(error => toast(error.message, "error"));
    });
    els["delete-provider-card"].addEventListener("click", async () => {
      const card = providerCardByID(state.editingProviderCardID);
      if (!card) return toast("请先选择要删除的记忆卡片", "warning");
      if (!window.confirm(`确定删除记忆卡片“${card.name}”吗？其中保存的API密钥也会一并删除。`)) return;
      try {
        const result = await hostCall("provider-card-delete", { cardID: card.id });
        state.settings = { ...state.settings, providerCards: result.cards || [] };
        state.editingProviderCardID = "";
        renderProviderCards();
        toast(`已删除记忆卡片：${card.name}`);
      }
      catch (error) { toast(error.message, "error"); }
    });
    els["prompt-library-button"].addEventListener("click", () => {
      void flushPromptLibrarySave();
      renderPromptLibrary();
      els["prompt-library-dialog"].showModal();
      if (!selectedPrompt() && promptLibraryRows().length) els["prompt-library-title"].focus();
    });
    els["prompt-library-close"].addEventListener("click", () => els["prompt-library-dialog"].close());
    els["prompt-library-done"].addEventListener("click", () => els["prompt-library-dialog"].close());
    els["prompt-library-dialog"].addEventListener("close", () => { void flushPromptLibrarySave(); });
    els["prompt-library-new"].addEventListener("click", newPromptEntry);
    els["prompt-library-delete"].addEventListener("click", () => {
      clearTimeout(promptLibrarySaveTimer);
      promptLibrarySaveTimer = 0;
      const rows = promptLibraryRows();
      const item = selectedPrompt();
      if (!item) return toast("左侧没有可删除的条目", "warning");
      const name = item.title.trim() || "未命名条目";
      if (!window.confirm(`确定删除“${name}”吗？`)) return;
      const index = rows.indexOf(item);
      rows.splice(index, 1);
      const next = rows[index] || rows[index - 1] || null;
      promptLibrarySaveRevision += 1;
      renderPromptLibrary(next ? next.id : "");
      void persistPromptLibrary();
    });
    els["prompt-library-title"].addEventListener("input", () => {
      const item = selectedPrompt();
      if (!item) return;
      item.title = els["prompt-library-title"].value;
      const node = els["prompt-library-list"].querySelector(`.prompt-library-item[data-id="${CSS.escape(item.id)}"]`);
      if (node) {
        node.textContent = item.title.trim() || "未命名条目";
        node.title = item.title.trim() || "未命名条目";
      }
      schedulePromptLibrarySave();
    });
    els["prompt-library-content"].addEventListener("input", () => {
      const item = selectedPrompt();
      if (!item) return;
      item.content = els["prompt-library-content"].value;
      schedulePromptLibrarySave();
    });
    els["prompt-library-copy"].addEventListener("click", async () => {
      const item = selectedPrompt();
      if (!item) return toast("请先在左侧选择条目", "warning");
      const text = String(item.content || "").trim();
      if (!text) return toast("这条提示词还没有内容", "warning");
      await copyText(text, "提示词已复制");
    });
    els["stream-mode-button"].addEventListener("click", () => {
      if (state.data?.capabilities?.supportsStreamReader === false) {
        return toast("当前文献由 BabelDoc 本地解析，仅支持排版阅读", "warning");
      }
      captureModeScrollPosition();
      state.modeUserSelected = true;
      state.mode = "stream";
      const isCAJ = Boolean(state.data?.item?.isCAJ);
      if (isCAJ) state.readerView = "source";
      state.syncScroll = Boolean(state.settings?.streamSyncScroll ?? state.syncScroll);
      els["sync-scroll-check"].checked = state.syncScroll;
      renderMode();
      requestAnimationFrame(() => restoreModeScrollPosition("stream"));
      void hostCall("save-reader-mode", { mode: "stream" }).catch(() => {});
      // Offer to translate when the selected reading mode has no result yet.
      if (!isCAJ && state.data?.parsed?.markdown && !state.data?.translation?.markdown && !state.running.size) {
        if (window.confirm("当前模式暂无译文。是否立即翻译？")) els["translate-button"].click();
      }
    });
    els["layout-mode-button"].addEventListener("click", () => {
      if (!state.data?.capabilities?.canUseLayoutReader) {
        return toast("排版阅读仅支持PDF附件", "warning");
      }
      captureModeScrollPosition();
      state.modeUserSelected = true;
      state.mode = "layout";
      state.syncScroll = true;
      els["sync-scroll-check"].checked = true;
      renderMode();
      requestAnimationFrame(() => restoreModeScrollPosition("layout"));
      void hostCall("save-reader-mode", { mode: "layout" }).catch(() => {});
    });
    els["both-panes-button"].addEventListener("click", () => {
      state.readerView = "both";
      renderReaderView();
    });
    els["source-only-button"].addEventListener("click", () => {
      state.readerView = "source";
      renderReaderView();
    });
    els["translation-only-button"].addEventListener("click", () => {
      state.readerView = "translation";
      renderReaderView();
    });
    els["translation-scroll"].addEventListener("wheel", event => {
      // Keep Ctrl+wheel reserved for full-page zoom in the translated layout
      // reader. Normal wheel scrolling and every other reader view retain
      // their native behavior.
      if (!event.ctrlKey || state.mode !== "layout" || state.readerView !== "translation") return;
      if (!event.deltaY) return;
      event.preventDefault();
      changeTranslationLayoutPageZoom(event.deltaY, event);
    }, { passive: false });
    els["translate-tables-check"].addEventListener("change", () => {
      if (sentenceHighlightEnabled) clearSentenceHighlight();
      void changeTablePreference(els["translate-tables-check"].checked);
    });
    els["translate-images-check"].addEventListener("change", () => {
      if (sentenceHighlightEnabled) clearSentenceHighlight();
      void changeImagePreference(els["translate-images-check"].checked);
    });
    els["sentence-highlight-check"].addEventListener("change", updateSentenceHighlightControl);
    els["sync-scroll-check"].addEventListener("change", () => {
      if (state.mode === "layout") {
        state.syncScroll = true;
        els["sync-scroll-check"].checked = true;
        return;
      }
      state.syncScroll = els["sync-scroll-check"].checked;
      const patch = { syncScroll: state.syncScroll, streamSyncScroll: state.syncScroll };
      state.settings = { ...state.settings, ...patch };
      void hostCall("save-settings", patch).catch(() => {});
    });
    els["reader-font-input"].addEventListener("change", () => {
      const requested = Number(els["reader-font-input"].value);
      const automaticLayout = state.mode === "layout" && (!Number.isFinite(requested) || requested <= 0);
      const value = Number.isFinite(requested) && requested > 0 ? requested : (state.mode === "layout" ? 0 : 12);
      els["reader-font-input"].value = automaticLayout ? "" : value;
      const documentID = String(state.data?.item?.documentID || "");
      if (state.mode === "layout" && documentID) {
        const layoutReaderFonts = { ...(state.settings?.layoutReaderFonts || {}) };
        if (value > 0) layoutReaderFonts[documentID] = value;
        else delete layoutReaderFonts[documentID];
        state.layoutFontPt = value;
        state.detectedLayoutFontPt = 0;
        state.settings = { ...state.settings, layoutReaderFonts };
        if (value > 0) document.body.dataset.userBodyFontPt = String(value);
        else delete document.body.dataset.userBodyFontPt;
        void hostCall("save-settings", { layoutReaderFonts }).catch(error => toast(error.message, "error"));
        requestAnimationFrame(() => {
          const pages = [...els["translation-layout"].querySelectorAll(".layout-page")];
          const sourcePages = [...els["source-layout"].querySelectorAll(".layout-page")];
          void ensureLayoutFit(pages)
            .then(() => sourcePages.length ? ensureLayoutFit(sourcePages) : null)
            .then(() => reflectAutomaticLayoutFont(els["translation-layout"]));
        });
      }
      else {
        state.settings = { ...state.settings, readerFontPt: value };
        void hostCall("save-settings", { readerFontPt: value }).catch(error => toast(error.message, "error"));
      }
      document.documentElement.style.setProperty(
        "--reader-font-size",
        `${value || Number(state.settings?.readerFontPt) || 12}pt`
      );
    });
    els["supplement-ocr-button"]?.addEventListener("click", () => {
      void runAction("supplement-paddle-lines", {}, { success: "行信息补充完成" });
    });
    els["copy-source-markdown-button"]?.addEventListener("click", () => {
      if (copySourceMarkdownBusy || state.running.has("parse")) return;
      copySourceMarkdownBusy = true;
      const button = els["copy-source-markdown-button"];
      button.disabled = true;
      void (async () => {
        try {
          if (!hasParsedCurrentDocument()) {
            if (!window.confirm("这篇文献尚未解析。是否立即解析？")) return;
            const parsed = await runAction("parse");
            if (!parsed) return;
          }
          const markdown = state.data?.parsed?.markdown;
          if (!markdown) {
            toast("暂无可复制的原文Markdown", "warning");
            return;
          }
          await copyText(markdown, "已复制原文Markdown");
        }
        finally {
          copySourceMarkdownBusy = false;
          button.disabled = state.running.has("parse");
        }
      })();
    });
    els["swap-panes-button"].addEventListener("click", () => {
      state.swapped = !state.swapped;
      els["reader-split"].classList.toggle("swapped", state.swapped);
      updateReaderPageNumber();
    });
    els["debug-boxes-check"]?.addEventListener("change", () => {
      toggleLayoutDebugMode(els["debug-boxes-check"].checked);
    });
    const submitPaperAITask = async taskType => {
      const labels = { key_points: "请提炼当前论文的核心要点。", paper_mindmap: "请建立当前论文的完整知识结构图。", paper_logic_flow: "请重建当前论文的研究逻辑与证据链。" };
      const taskNameMap = { key_points: "要点提炼", paper_mindmap: "论文思维导图", paper_logic_flow: "论文思路流程" };
      const taskName = taskNameMap[taskType] || "提示词";
      const isWebEngine = state.aiMode === "web" || state.settings?.chatEngine === "deepseek_web";
      const isClipboardMode = isWebEngine && (state.settings?.webInputMode || "auto") === "clipboard";
      if (isClipboardMode) {
        const freshSettings = await hostCall("get-settings").catch(() => null);
        if (freshSettings?.clipboardTaskPrompts) state.settings = mergePromptLibraryDraft(freshSettings);
        const prompt = state.settings?.clipboardTaskPrompts?.[taskType];
        if (!prompt) {
          toast("未能加载功能提示词，请重新打开工作台后重试", "error");
          return;
        }
        if (!await copyText(prompt, `当前处于仅复制模式，已复制[${taskName}]提示词，提示词不包含原文，请右键手动注入原文`)) return;
        if (document.body.classList.contains("clean-reader-mode")) exitCleanReader();
        setAIMode("web");
        return;
      }
      // 只有 DeepSeek 自动注入模式读取图谱快照；API 模式仍按原有流程重新请求。
      if (isWebEngine) {
        const cached = await hostCall("diagram-get-cached", { taskType }, { timeout: 5000 }).catch(() => null);
        if (cached?.cached && cached.data?.diagram) {
          openDiagramViewerForTask(taskType, cached.data);
          return;
        }
      }
      if (!await ensureParsedBeforeChatSend()) return;
      if (state.running.has("chat")) {
        toast("正在生成回答，请稍候", "warning");
        return;
      }
      state.pendingTaskType = taskType;
      els["chat-input"].value = labels[taskType] || "请分析当前文献。";
      if (document.body.classList.contains("clean-reader-mode")) exitCleanReader({ focusChat: true });
      // Queue after the side rail returns to the layout so the submitted
      // request and its streaming response are visible immediately.
      requestAnimationFrame(() => els["chat-form"].requestSubmit());
    };
    els["key-points-button"].addEventListener("click", () => { void submitPaperAITask("key_points"); });
    els["paper-mindmap-button"].addEventListener("click", () => { void submitPaperAITask("paper_mindmap"); });
    els["paper-logic-flow-button"].addEventListener("click", () => { void submitPaperAITask("paper_logic_flow"); });
    els["log-toggle"].addEventListener("click", () => {
      if (els["log-drawer"].hidden) showOperationLog();
      else els["log-drawer"].hidden = true;
    });
    els["log-close"].addEventListener("click", () => { els["log-drawer"].hidden = true; });
    els["log-clear"].addEventListener("click", () => {
      state.logEntries = [];
      els["log-content"].replaceChildren();
      renderTaskMessages();
    });
    els["settings-advanced"].addEventListener("toggle", () => {
      requestAnimationFrame(() => {
        fitSettingsDialog(els["settings-dialog"]);
        syncDeepSeekWebBounds();
      });
    });
    els["copy-agent-client-config"]?.addEventListener("click", async () => {
      try {
        const isChecked = els["setting-agent-enabled"]?.checked === true;
        if (isChecked && (settingsAutoSaveTimer || settingsAutoSavePromise || !state.settings?.agent?.server?.running)) {
          await flushSettingsAutoSave(false);
        }
        const client = els["setting-agent-client"]?.value || "generic";
        let result = await hostCall("get-agent-client-config", { client }, { timeout: 5000 });
        let value = String(result?.displayText || "");
        if (!value) {
          await flushSettingsAutoSave(false);
          result = await hostCall("get-agent-client-config", { client }, { timeout: 5000 });
          value = String(result?.displayText || "");
        }
        if (!value) throw new Error("Agent MCP 服务尚未启动，请先启用后再复制配置");
        await copyText(value, "配置已复制");
      }
      catch (error) { toast(error.message || "配置复制失败", "error"); }
    });
    els["copy-agent-bootstrap"]?.addEventListener("click", async () => {
      try {
        const isChecked = els["setting-agent-enabled"]?.checked === true;
        if (isChecked && (settingsAutoSaveTimer || settingsAutoSavePromise || !state.settings?.agent?.server?.running)) {
          await flushSettingsAutoSave(false);
        }
        let result = await hostCall("get-agent-bootstrap-instruction", {}, { timeout: 5000 });
        let value = String(result?.instruction || "");
        if (!result?.ready || !value) {
          await flushSettingsAutoSave(false);
          result = await hostCall("get-agent-bootstrap-instruction", {}, { timeout: 5000 });
          value = String(result?.instruction || "");
        }
        if (!result?.ready || !value) throw new Error("请先启用连接，等待服务准备好后再复制。");
        await copyText(value, "已复制，请粘贴给智能体");
      }
      catch (error) { toast(error.message || "复制失败", "error"); }
    });
    els["setting-web-mode-advanced"].addEventListener("toggle", () => {
      requestAnimationFrame(() => fitSettingsDialog(els["settings-dialog"]));
    });
    els["close-settings-button"].addEventListener("click", () => void closeSettingsDialog());
    els["settings-dialog"].addEventListener("cancel", event => {
      event.preventDefault();
      void closeSettingsDialog();
    });
    els["settings-dialog"].addEventListener("close", () => {
      flushSettingsAutoSaveWithFeedback();
      stopAgentStatusPolling();
      els["settings-dialog"].style.height = "auto";
      els["settings-dialog"].querySelector(".modal-card")?.style.setProperty("height", "auto");
      requestAnimationFrame(() => syncDeepSeekWebBounds());
      updateAnnouncementUI();
    });

    if (els["ai-mode-api-button"]) {
      els["ai-mode-api-button"].addEventListener("click", () => setAIMode("api"));
    }
    if (els["ai-mode-web-button"]) {
      els["ai-mode-web-button"].addEventListener("click", () => setAIMode("web"));
    }
    const triggerDeepSeekContextMenu = event => {
      event.preventDefault();
      event.stopPropagation();
      const screenX = Number(event.screenX || 0);
      const screenY = Number(event.screenY || 0);
      const clientX = Number(event.clientX || 0);
      const clientY = Number(event.clientY || 0);
      const selectedText = String(window.getSelection?.()?.toString?.() || "").trim();
      void hostCall("open-deepseek-context-menu", { screenX, screenY, clientX, clientY, selectedText }).catch(() => {
        let menu = document.querySelector(".deepseek-web-context-menu");
        menu?.remove();
        menu = document.createElement("div");
        menu.className = "layout-formula-menu deepseek-web-context-menu";
        const addAction = (label, action) => {
          const item = document.createElement("button");
          item.type = "button";
          item.textContent = label;
          item.addEventListener("click", () => {
            menu.remove();
            action();
          });
          menu.appendChild(item);
        };
        addAction("原文添加至AI", () => {
          void hostCall("deepseek-web-add-paper-source")
            .catch(error => toast(`添加论文原文失败：${error.message || error}`));
        });
        addAction("图形式添加至AI", () => {
          void hostCall("deepseek-web-add-paper-pages")
            .catch(error => toast(`添加论文页面图像失败：${error.message || error}`));
        });
        addAction("粘贴", () => {
          void hostCall("deepseek-web-paste-clipboard")
            .catch(error => toast(`粘贴到DeepSeek输入框失败：${error.message || error}`));
        });
        addAction("刷新", () => {
          void hostCall("load-deepseek-web", { reload: true })
            .catch(error => toast(`DeepSeek网页加载失败：${error.message || error}`));
        });
        addAction("在浏览器中打开", () => {
          void hostCall("open-external-url", { url: "https://chat.deepseek.com" });
        });
        menu.style.left = `${Math.max(10, clientX)}px`;
        menu.style.top = `${Math.max(10, clientY)}px`;
        document.body.appendChild(menu);
        const closeMenu = (e) => {
          if (!menu.contains(e.target)) {
            menu.remove();
            document.removeEventListener("mousedown", closeMenu);
          }
        };
        setTimeout(() => document.addEventListener("mousedown", closeMenu), 0);
      });
    };

    const sidebar = document.querySelector(".ai-sidebar");
    if (sidebar) {
      sidebar.addEventListener("contextmenu", event => {
        if (state.aiMode === "web") {
          triggerDeepSeekContextMenu(event);
        }
      });
    }
    if (els["deepseek-web-container"]) {
      els["deepseek-web-container"].addEventListener("contextmenu", triggerDeepSeekContextMenu);
    }
    if (els["ai-mode-web-button"]) {
      els["ai-mode-web-button"].addEventListener("contextmenu", triggerDeepSeekContextMenu);
    }
    if (typeof ResizeObserver !== "undefined" && els["deepseek-web-frame"]) {
      const observer = new ResizeObserver(() => syncDeepSeekWebBounds());
      observer.observe(els["deepseek-web-frame"]);
    }
    window.addEventListener("resize", () => syncDeepSeekWebBounds());

    const dialogObserver = new MutationObserver(() => syncDeepSeekWebBounds());
    dialogObserver.observe(document.body, {
      attributes: true,
      subtree: true,
      attributeFilter: ["open"]
    });
    for (const dialog of document.querySelectorAll("dialog")) {
      dialog.addEventListener("close", () => {
        syncDeepSeekWebBounds();
        updateAnnouncementUI();
      });
    }

    els["clear-selection-button"].addEventListener("click", () => {
      state.selectedText = "";
      state.referenceQuotes = [];
      renderSelection();
    });
    els["chat-messages"].addEventListener("scroll", () => {
      state.chatFollowLatest = chatIsNearBottom();
    }, { passive: true });
    els["native-pdf-ask-button"].addEventListener("click", askNativePDFSelection);
    window.addEventListener("resize", renderNativePDFSelectionToolbar);
    els["chat-navigator-button"].addEventListener("click", () => {
      const popup = els["chat-navigator-popup"];
      if (!popup || popup.childElementCount < 2) return;
      popup.hidden = !popup.hidden;
    });
    els["system-messages-button"].addEventListener("click", () => {
      void showPersistentTranslationLogs();
    });
    els["close-system-messages"].addEventListener("click", () => els["system-messages-dialog"].close());
    els["welcome-guide-close"]?.addEventListener("click", () => finishStartupNotice());
    els["welcome-guide-dismiss"]?.addEventListener("click", () => finishStartupNotice());
    els["welcome-guide-settings"]?.addEventListener("click", () => finishStartupNotice({ openSettings: true }));
    els["welcome-guide-dialog"]?.addEventListener("close", event => handleStartupNoticeClosed(event.currentTarget));
    els["release-notes-close"]?.addEventListener("click", () => finishStartupNotice());
    els["release-notes-dismiss"]?.addEventListener("click", () => finishStartupNotice());
    els["release-notes-dialog"]?.addEventListener("close", event => handleStartupNoticeClosed(event.currentTarget));
    els["close-announcement-modal"]?.addEventListener("click", () => void dismissCurrentAnnouncementAlert());
    els["announcement-modal-dismiss-button"]?.addEventListener("click", () => void dismissCurrentAnnouncementAlert());
    els["announcement-modal-action-button"]?.addEventListener("click", () => void handleAnnouncementAlertAction());
    els["announcement-modal"]?.addEventListener("cancel", () => void dismissCurrentAnnouncementAlert());
    els["mark-all-announcements-read-button"]?.addEventListener("click", async () => {
      const res = await hostCall("mark-all-announcements-read").catch(() => null);
      if (!res?.success) return;
      if (state.announcements?.history) {
        for (const item of state.announcements.history) {
          item.isDismissed = true;
        }
      }
      if (state.announcements) {
        state.announcements.unreadCount = 0;
        state.announcements.pendingAlert = null;
      }
      updateAnnouncementUI();
      renderAnnouncementsList();
    });
    els["clear-chat-button"].addEventListener("click", async () => {
      if (!window.confirm("确定清空当前文献的对话记录吗？\n\n解析结果和译文不会被删除。")) return;
      try {
        state.currentSession = await hostCall("chat-clear", { sessionID: state.currentSession?.id });
        await refreshChatSessions(false);
        renderChat();
        renderPendingDocuments();
        recordSystemMessage("已清空当前文献的对话记录。");
      }
      catch (error) { toast(error.message, "error"); }
    });
    els["chat-session-select"].addEventListener("change", async () => {
      if (state.running.has("chat")) return;
      try {
        state.currentSession = await hostCall("chat-load", { sessionID: els["chat-session-select"].value });
        renderChatSessions();
        renderChat();
      }
      catch (error) { toast(error.message, "error"); }
    });
    els["remove-pending-documents-button"].addEventListener("click", () => {
      if (!state.pendingDocuments.length) return;
      state.pendingDocuments = [];
      renderPendingDocuments();
      toast("已移除本轮待发送文件。");
    });
    els["chat-document-button"].addEventListener("click", async () => {
      try {
        let result = await hostCall("chat-add-document", {});
        if (result?.retryProvider) {
          const parseProvider = await selectDocumentParser(result.message, result.retryProvider, true);
          if (!parseProvider || !await ensureParserTokenForParse({ ignoreExistingParse: true, parseProvider })) return;
          result = await hostCall("chat-add-document", { retry: true, parseProvider });
        }
        if (result?.cancelled || !result?.document) return;
        if (!state.pendingDocuments.some(item => item.id === result.document.id)) {
          state.pendingDocuments.push(result.document);
        }
        renderPendingDocuments();
        toast(`已添加文档：${result.document.name}`);
      }
      catch (error) {
        if (!error.cancelled) toast(error.message, "error");
      }
    });
    els["chat-image-input"].addEventListener("change", async () => {
      await addImageFiles(els["chat-image-input"].files, { source: "file" });
      els["chat-image-input"].value = "";
    });
    els["image-preview-image"].addEventListener("load", fitPreviewImage);
    els["image-preview-zoom-in"].addEventListener("click", () => applyPreviewScale(state.previewScale * 1.2));
    els["image-preview-zoom-out"].addEventListener("click", () => applyPreviewScale(state.previewScale / 1.2));
    els["image-preview-fit"].addEventListener("click", fitPreviewImage);
    els["table-preview-original-image"].addEventListener("load", () => {
      if (!state.previewTable) return;
      if (!els["table-preview-original"].hidden) {
        syncTablePreviewLayout();
        fitPreviewImage();
      }
    });
    els["table-preview-original-image"].addEventListener("error", () => {
      if (!state.previewTable?.originalHTML) return;
      const img = els["table-preview-original-image"];
      img.hidden = true;
      img.removeAttribute("src");
      const originalBody = els["table-preview-original-body"];
      safeSetElementHTML(originalBody, state.previewTable.originalHTML);
      originalBody.style.width = `${state.previewTable.baseWidth || 640}px`;
      originalBody.style.transform = "";
      els["table-preview-original-content"].hidden = false;
      if (!els["table-preview-original"].hidden) {
        syncTablePreviewLayout();
        fitPreviewImage();
      }
    });
    els["image-preview-compare"].addEventListener("click", () => {
      if (state.previewTable) {
        const original = els["table-preview-original"];
        original.hidden = !original.hidden;
        els["image-preview-compare"].setAttribute("aria-pressed", String(!original.hidden));
        syncTablePreviewLayout();
        fitPreviewImage();
        return;
      }
      const original = els["image-preview-original"];
      original.hidden = !original.hidden;
      els["image-preview-compare"].setAttribute("aria-pressed", String(!original.hidden));
      fitPreviewImage();
    });
    els["image-preview-reuse"].addEventListener("click", reusePreviewImage);
    els["image-preview-copy"].addEventListener("click", copyPreviewImage);
    els["image-preview-save"].addEventListener("click", savePreviewImage);
    els["table-preview-copy"].addEventListener("click", copyPreviewTable);
    els["table-preview-save-html"].addEventListener("click", savePreviewTableHTML);
    els["image-preview-close"].addEventListener("click", () => els["image-preview-dialog"].close());
    els["image-preview-dialog"].addEventListener("close", () => {
      els["image-preview-image"].removeAttribute("src");
      els["image-preview-original"].removeAttribute("src");
      els["image-preview-original"].hidden = true;
      els["table-preview-original"].hidden = true;
      els["table-preview-original-image"].removeAttribute("src");
      els["table-preview-original-image"].hidden = true;
      els["table-preview-original-content"].hidden = true;
      els["table-preview-original-body"].replaceChildren();
      els["image-preview-compare"].setAttribute("aria-pressed", "false");
      state.previewImage = null;
      state.previewTable = null;
      els["table-preview-body"].style.lineHeight = "";
      els["table-preview-body"].style.removeProperty("--table-preview-pad-y");
      els["table-preview-body"].replaceChildren();
      setPreviewTableMode(false);
      state.previewScale = 1;
    });
    const previewStage = els["image-preview-image"].closest(".image-preview-stage");
    previewStage.addEventListener("wheel", event => {
      event.preventDefault();
      applyPreviewScale(state.previewScale * (event.deltaY < 0 ? 1.12 : 1 / 1.12), event);
    }, { passive: false });
    let previewDragging = false;
    let previewStartX = 0;
    let previewStartY = 0;
    let previewStartLeft = 0;
    let previewStartTop = 0;
    previewStage.addEventListener("pointerdown", event => {
      if (event.button !== 0) return;
      previewDragging = true;
      previewStartX = event.clientX;
      previewStartY = event.clientY;
      previewStartLeft = previewStage.scrollLeft;
      previewStartTop = previewStage.scrollTop;
      previewStage.classList.add("dragging");
      previewStage.setPointerCapture?.(event.pointerId);
      event.preventDefault();
    });
    previewStage.addEventListener("pointermove", event => {
      if (!previewDragging) return;
      previewStage.scrollLeft = previewStartLeft - (event.clientX - previewStartX);
      previewStage.scrollTop = previewStartTop - (event.clientY - previewStartY);
    });
    const stopPreviewDrag = () => {
      previewDragging = false;
      previewStage.classList.remove("dragging");
    };
    previewStage.addEventListener("pointerup", stopPreviewDrag);
    previewStage.addEventListener("pointercancel", stopPreviewDrag);
    els["formula-preview-zoom-in"].addEventListener("click", () => {
      applyFormulaPreviewTransform(state.previewFormulaScale * 1.2);
    });
    els["formula-preview-zoom-out"].addEventListener("click", () => {
      applyFormulaPreviewTransform(state.previewFormulaScale / 1.2);
    });
    els["formula-preview-fit"].addEventListener("click", fitFormulaPreview);
    els["formula-preview-ask"].addEventListener("click", () => {
      if (state.previewFormulaTarget) askLayoutFormula(state.previewFormulaTarget);
      els["formula-preview-dialog"].close();
    });
    els["formula-preview-copy"].addEventListener("click", () => {
      void copyText(state.previewFormulaTeX);
    });
    els["formula-preview-close"].addEventListener("click", () => {
      els["formula-preview-dialog"].close();
    });
    els["formula-preview-dialog"].addEventListener("close", () => {
      els["formula-preview-body"].replaceChildren();
      state.previewFormulaTarget = null;
      state.previewFormulaTeX = "";
      fitFormulaPreview();
    });
    const formulaViewport = els["formula-preview-viewport"];
    formulaViewport.addEventListener("wheel", event => {
      event.preventDefault();
      applyFormulaPreviewTransform(
        state.previewFormulaScale * (event.deltaY < 0 ? 1.12 : 1 / 1.12),
        event
      );
    }, { passive: false });
    // 书页浮层保留拖动和滚轮，轻点内容外的空白才关闭。
    for (const [viewport, content] of [[formulaViewport, els["formula-preview-body"]], [previewStage, els["image-preview-image"]]]) {
      let blank;
      viewport.addEventListener("pointerdown", event => {
        blank = document.body.classList.contains("book-reader-open") && event.button === 0
          && !content.contains(event.target) ? event : null;
      });
      viewport.addEventListener("pointerup", event => {
        if (blank && Math.hypot(event.clientX - blank.clientX, event.clientY - blank.clientY) < 5) {
          viewport.closest("dialog").close();
        }
        blank = null;
      });
    }
    let formulaDragging = false;
    let formulaStartX = 0;
    let formulaStartY = 0;
    let formulaOriginX = 0;
    let formulaOriginY = 0;
    formulaViewport.addEventListener("pointerdown", event => {
      if (event.button !== 0) return;
      formulaDragging = true;
      formulaStartX = event.clientX;
      formulaStartY = event.clientY;
      formulaOriginX = state.previewFormulaX;
      formulaOriginY = state.previewFormulaY;
      formulaViewport.classList.add("dragging");
      formulaViewport.setPointerCapture?.(event.pointerId);
      event.preventDefault();
    });
    formulaViewport.addEventListener("pointermove", event => {
      if (!formulaDragging) return;
      state.previewFormulaX = formulaOriginX + event.clientX - formulaStartX;
      state.previewFormulaY = formulaOriginY + event.clientY - formulaStartY;
      applyFormulaPreviewTransform();
    });
    const stopFormulaDrag = () => {
      formulaDragging = false;
      formulaViewport.classList.remove("dragging");
    };
    formulaViewport.addEventListener("pointerup", stopFormulaDrag);
    formulaViewport.addEventListener("pointercancel", stopFormulaDrag);
    els["chat-input"].addEventListener("paste", event => {
      const itemFiles = Array.from(event.clipboardData?.items || [])
        .filter(item => item.kind === "file")
        .map(item => item.getAsFile()).filter(isImageFileCandidate);
      const directFiles = Array.from(event.clipboardData?.files || []).filter(isImageFileCandidate);
      const seen = new Set();
      const files = [...itemFiles, ...directFiles].filter(file => {
        const key = [file?.name, file?.type, file?.size, file?.lastModified].join("\u001f");
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      if (!files.length) return;
      event.preventDefault();
      void addImageFiles(files, { source: "paste" });
    });
    els["chat-form"].addEventListener("dragover", event => {
      if (Array.from(event.dataTransfer?.files || []).some(isImageFileCandidate)) {
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
      }
    });
    els["chat-form"].addEventListener("drop", event => {
      const files = Array.from(event.dataTransfer?.files || []).filter(isImageFileCandidate);
      if (!files.length) return;
      event.preventDefault();
      void addImageFiles(files, { source: "drop" });
    });
    els["chat-form"].addEventListener("submit", async event => {
      event.preventDefault();
      const text = els["chat-input"].value.trim();
      const images = state.pendingImages.map(image => ({
        name: image.name,
        mimeType: image.mimeType,
        size: image.size,
        dataURL: image.dataURL,
        source: image.source,
        originalName: image.originalName,
        capturedAt: image.capturedAt,
        width: image.width,
        height: image.height,
        originalWidth: image.originalWidth,
        originalHeight: image.originalHeight,
        optimizedForVision: image.optimizedForVision
      }));
      const documents = state.pendingDocuments.slice();
      const intent = detectDiagramIntent(text);
      const taskType = state.pendingTaskType || intent.taskType;
      // Attach the complete document, use compressed images, and preserve the
      // image/text order defined by Markdown positions.
      const documentOptions = { imageMode: "full_with_images", compressImages: true, sequentialImages: true };
      if ((!text && !images.length && !documents.length && !state.referenceQuotes.length) || state.running.has("chat")) return;
      const isWeb = state.aiMode === "web" || state.settings?.chatEngine === "deepseek_web";
      const isClipboardMode = isWeb && (state.settings?.webInputMode || "auto") === "clipboard";
      if (isClipboardMode) {
        // 引用内容随提示词一起复制；图片与文档无法写进文本提示词，在成功提示中说明。
        const quoteText = state.referenceQuotes.map((quote, index) => {
          const kind = quote.type === "formula" ? "公式" : (quote.type === "image" ? "图片" : "引用");
          const location = quote.pageLabel ? ` · 页码 ${quote.pageLabel}` : (quote.page ? ` · 第 ${quote.page} 页` : "");
          const body = String(quote.formulaTex || quote.text || "").trim();
          return body ? `[${kind} ${index + 1}${location}]\n${body}` : "";
        }).filter(Boolean).join("\n\n");
        let promptToCopy = [text, quoteText].filter(Boolean).join("\n\n");
        if (taskType && taskType !== "chat") {
          const freshSettings = await hostCall("get-settings").catch(() => null);
          if (freshSettings?.clipboardTaskPrompts) state.settings = mergePromptLibraryDraft(freshSettings);
          const taskPrompt = state.settings?.clipboardTaskPrompts?.[taskType];
          if (!taskPrompt) {
            toast("未能加载功能提示词，请重新打开工作台后重试", "error");
            return;
          }
          promptToCopy = [promptToCopy, taskPrompt].filter(Boolean).join("\n\n");
        }
        if (!promptToCopy) {
          toast("请输入提示词或问题", "warning");
          return;
        }
        const omitted = [];
        if (images.length) omitted.push("图片");
        if (documents.length) omitted.push("文档");
        const taskNameMap = { key_points: "要点提炼", paper_mindmap: "论文思维导图", paper_logic_flow: "论文思路流程", generic_mindmap: "思维导图", generic_flowchart: "流程图" };
        const taskName = taskNameMap[taskType] || "";
        const copiedMessage = taskName
          ? `当前处于仅复制模式，已复制[${taskName}]提示词，提示词不包含原文，请右键手动注入原文`
          : (omitted.length
            ? `当前处于仅复制模式，已复制提示词到剪贴板（${omitted.join("与")}需在网页中手动添加）`
            : "当前处于仅复制模式，已复制提示词到剪贴板");
        const draft = els["chat-input"].value;
        const pendingTaskType = state.pendingTaskType;
        if (!await copyText(promptToCopy, copiedMessage)) return;
        if (els["chat-input"].value === draft) {
          els["chat-input"].value = "";
          if (state.pendingTaskType === pendingTaskType) state.pendingTaskType = "";
        }
        if (state.referenceQuotes.length) {
          state.referenceQuotes = [];
          renderSelection();
        }
        if (document.body.classList.contains("clean-reader-mode")) exitCleanReader();
        setAIMode("web");
        return;
      }
      // The chat service deliberately receives the complete parsed document on
      // the first turn. Keep this check at the send boundary so selections,
      // pasted images, Ctrl+Enter and the ordinary Send button share one
      // confirmation-and-parse path, while a cancelled parse leaves the draft intact.
      if (!await ensureParsedBeforeChatSend()) return;
      state.pendingComposerSubmission = { text, images: state.pendingImages.slice(), documents };
      state.pendingTaskType = "";
      state.chatFollowLatest = true;
      els["chat-input"].value = "";
      state.reasoning = "";
      state.streamingChatText = "";
      state.streamingChatInsertIndex = -1;
      if (!isWeb) {
        state.running.add("chat");
        updateOperationUI();
        renderChat();
      }
      try {
        const result = await hostCall("chat-send", {
          ...chatContextPayload(),
          text,
          images,
          documents,
          documentOptions,
          taskType
        });
        state.pendingComposerSubmission = null;
        state.pendingImages = [];
        state.pendingDocuments = [];
        renderPendingImages();
        renderPendingDocuments();
        if (!isWeb) state.currentSession = result.session;
        state.selectedText = "";
        state.referenceQuotes = [];
        renderSelection();
        if (taskType && ["key_points", "paper_mindmap", "paper_logic_flow"].includes(taskType)) {
          const content = String(result?.message?.content || "");
          const allowMarkdown = isWeb;
          const flowchart = taskType === "paper_logic_flow"
            ? Flowchart?.parseFlowchart?.(content, { allowMarkdown })
            : null;
          const mapV2 = taskType !== "paper_logic_flow"
            ? LitMTrans.MindmapV2?.parse?.(content, { allowMarkdown })
            : null;
          if ((mapV2 && !mapV2.error) || (flowchart && !flowchart.error)) {
            const diagram = mapV2 || flowchart;
            const mode = mapV2 ? "mindmap" : "flowchart";
            const title = diagram.title || (taskType === "key_points" ? "论文核心要点" : "知识结构图");
            void hostCall("diagram-save-cached", { taskType, mode, title, diagram }, { timeout: 5000 })
              .then(result => {
                if (result?.saved) markPaperAITaskCached(taskType, true);
                if (isWeb && !result?.saved) toast("图谱已生成，但未能保存本地快照", "warning");
              })
              .catch(() => {
                if (isWeb) toast("图谱已生成，但本地快照保存失败，请稍后重试", "warning");
              });
            if (isWeb) {
              openDiagramViewerForTask(taskType, { title, mode, diagram });
            }
          }
          else if (isWeb) {
            toast(mapV2?.error || flowchart?.error || "回答缺少可绘制的标题和列表结构，请重试生成", "warning");
          }
        }
        if (!isWeb) {
          await refreshChatSessions(false);
          renderChat();
        }
      }
      catch (error) {
        if (!isWeb) {
          state.running.delete("chat");
          updateOperationUI();
          renderChat();
        }
        if (state.pendingComposerSubmission) {
          if (!els["chat-input"].value) els["chat-input"].value = state.pendingComposerSubmission.text || "";
          state.pendingImages = state.pendingComposerSubmission.images || [];
          state.pendingDocuments = state.pendingComposerSubmission.documents || [];
          state.pendingComposerSubmission = null;
          renderPendingImages();
          renderPendingDocuments();
        }
        if (!error.cancelled) toast(error.message, "error");
      }
    });
    els["chat-input"].addEventListener("keydown", event => {
      if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
        event.preventDefault();
        els["chat-form"].requestSubmit();
      }
    });
    for (const [providerID, baseID, modelID, thinkingModeID, reasoningEffortID] of [
      ["setting-provider", "setting-base-url", "setting-model", "setting-thinking-mode", "setting-reasoning-effort"],
      ["setting-chat-provider", "setting-chat-base-url", "setting-chat-model", "setting-chat-thinking-mode", "setting-chat-reasoning-effort"]
    ]) {
      els[providerID].addEventListener("change", () => {
        const chat = providerID === "setting-chat-provider";
        const profilesKey = chat ? "chatProviderProfiles" : "translationProviderProfiles";
        const previous = String(els[providerID].dataset.activeProvider || "");
        if (previous) {
          state.settings[profilesKey] = {
            ...(state.settings?.[profilesKey] || {}),
            [previous]: {
              baseURL: els[baseID].value.trim(),
              model: els[modelID].value.trim(),
              thinkingMode: els[thinkingModeID].value,
              reasoningEffort: els[reasoningEffortID].value
            }
          };
        }
        const option = els[providerID].selectedOptions[0];
        const profile = state.settings?.[profilesKey]?.[els[providerID].value] || {};
        els[baseID].value = profile.baseURL || option?.dataset.baseURL || "";
        setSelectOptions(els[modelID], !chat && isOfficialDeepSeekTranslation() ? state.settings.deepseekModelOptions || [] : [], profile.model ?? (chat ? option?.dataset.chatModel : option?.dataset.model) ?? "");
        setSelectValue(els[thinkingModeID], profile.thinkingMode || "default");
        setSelectValue(els[reasoningEffortID], profile.reasoningEffort || "default");
        if (chat) restoreChatReasoningPreference("setting-chat");
        els[providerID].dataset.activeProvider = els[providerID].value;
        const selectedProvider = els[providerID].value;
        const keyInput = els[chat ? "setting-chat-api-key" : "setting-api-key"];
        keyInput.value = "";
        void hostCall("get-provider-api-key", { provider: selectedProvider }).then(result => {
          if (els[providerID].value === selectedProvider) {
            keyInput.value = result.apiKey || "";
            if (!chat && !isWebMachineTranslationProvider(selectedProvider)
              && els["setting-chat-uses-translation-model"].checked) {
              syncChatSettingsFromTranslation();
            }
          }
        }).catch(error => toast(error.message, "error"));
        if (!chat) {
          updateWebMachineTranslationSettings({ previousProvider: previous, syncChatMode: true });
          updateDeepSeekFastLayoutControl();
          updateChatModelSectionVisibility();
        }
        updateProviderLabel(chat ? "setting-chat-" : "setting-");
        if (chat) updateChatImageSettingsVisibility();
        scheduleSettingsAutoSave(50);
      });
    }
    els["setting-chat-model"].addEventListener("change", () => {
      restoreChatReasoningPreference("setting-chat");
      updateChatImageSettingsVisibility();
      scheduleSettingsAutoSave(50);
    });
    const saveCredential = (inputID, providerID = "") => {
      const value = els[inputID].value.trim();
      if (providerID) {
        const provider = els[providerID].value;
        queueSettingsCredentialWrite("save-provider-api-key", { provider, apiKey: value }, `${inputID}:${provider}`);
      } else queueSettingsCredentialWrite(inputID === "setting-paddle-token" ? "save-paddle-token" : "save-mineru-token", { token: value }, inputID);
    };
    els["setting-api-key"].addEventListener("change", () => saveCredential("setting-api-key", "setting-provider"));
    els["setting-base-url"].addEventListener("input", () => {
      updateDeepSeekFastLayoutControl();
      scheduleSettingsAutoSave(400);
    });
    els["setting-base-url"].addEventListener("blur", () => flushSettingsAutoSaveWithFeedback());
    els["setting-deepseek-fast-layout"].addEventListener("change", () => {
      updateDeepSeekFastLayoutControl();
      scheduleSettingsAutoSave(50);
    });
    els["setting-chat-api-key"].addEventListener("change", () => saveCredential("setting-chat-api-key", "setting-chat-provider"));
    els["setting-mineru-token"].addEventListener("change", () => saveCredential("setting-mineru-token"));
    els["setting-paddle-token"].addEventListener("change", () => saveCredential("setting-paddle-token"));
    els["setting-parse-provider"].addEventListener("change", () => { updateParserFields(); scheduleSettingsAutoSave(50); });
    const refreshModels = async (purpose) => {
      const chat = purpose === "chat";
      const button = els[chat ? "refresh-chat-models-button" : "refresh-models-button"];
      try {
        button.disabled = true;
        const prefix = chat ? "setting-chat-" : "setting-";
        const provider = els[prefix + "provider"].value;
        const baseURL = els[prefix + "base-url"].value.trim();
        const modelInput = els[prefix + "model"];
        const receivedModels = await hostCall("list-models", {
          purpose, provider, baseURL,
          apiKey: els[prefix + "api-key"].value.trim(),
          currentModel: modelInput.value.trim()
        });
        if (provider !== els[prefix + "provider"].value || baseURL !== els[prefix + "base-url"].value.trim()) return;
        const modelOptions = receivedModels.map(model =>
          typeof model === "string" ? { id: model, label: model } : model
        );
        const models = modelOptions.map(model => String(model.id || "")).filter(Boolean);
        const requested = modelInput.value.trim();
        const selected = chat
          ? U.chooseChatModel(models, requested)
          : U.chooseTranslationModel(provider, models, requested);
        if (!chat && isOfficialDeepSeekTranslation()) state.settings.deepseekModelOptions = modelOptions;
        setSelectOptions(modelInput, modelOptions, selected);
        if (selected !== requested) scheduleSettingsAutoSave(50);
        probeSiliconflowModel(purpose);
        if (chat) updateChatImageSettingsVisibility();
        toast(
          requested && !models.includes(requested) && selected
            ? `上次模型“${requested}”已不可用，已改用“${selected}”`
            : `已读取 ${models.length} 个模型${selected ? ` · 当前 ${selected}` : ""}`,
          requested && !models.includes(requested) ? "warning" : "success"
        );
      }
      catch (error) { toast(error.message, "error"); }
      finally { button.disabled = false; }
    };
    const probeSiliconflowModel = (purpose) => {
      if (state.aiMode === "web" || state.settings?.chatEngine === "deepseek_web"
        || els["setting-chat-engine-web"]?.checked) return;
      const chat = purpose === "chat";
      const provider = els[chat ? "setting-chat-provider" : "setting-provider"].value;
      const model = els[chat ? "setting-chat-model" : "setting-model"].value.trim();
      if (String(provider || "").toLowerCase() !== "siliconflow" || !model) return;
      void hostCall("probe-siliconflow-thinking", {
        purpose,
        provider,
        baseURL: els[chat ? "setting-chat-base-url" : "setting-base-url"].value.trim(),
        apiKey: els[chat ? "setting-chat-api-key" : "setting-api-key"].value.trim(),
        model
      }).then(result => {
        if (result?.supported === true) toast("当前SiliconFlow模型支持思考模式", "success");
        else if (result?.supported === false) toast("当前SiliconFlow模型不支持思考模式", "warning");
      }).catch(() => {});
    };
    els["refresh-models-button"].addEventListener("click", () => refreshModels("translation"));
    els["refresh-chat-models-button"].addEventListener("click", () => refreshModels("chat"));
    els["setting-model"].addEventListener("change", () => probeSiliconflowModel("translation"));
    els["setting-chat-model"].addEventListener("change", () => probeSiliconflowModel("chat"));
    els["setting-chat-uses-translation-model"].addEventListener("change", () => {
      if (isWebMachineTranslationProvider(els["setting-provider"].value)) {
        els["setting-chat-uses-translation-model"].checked = false;
      }
      updateChatModelSectionVisibility();
      scheduleSettingsAutoSave(50);
    });
    if (els["setting-chat-engine-web"]) {
      els["setting-chat-engine-web"].addEventListener("change", () => {
        updateChatModelSectionVisibility();
        scheduleSettingsAutoSave(50);
      });
    }
    els["setting-web-input-mode-auto"].addEventListener("change", () => {
      updateWebModeAdvancedControls();
      scheduleSettingsAutoSave(50);
    });
    els["setting-web-input-mode-clipboard"].addEventListener("change", () => {
      updateWebModeAdvancedControls();
      scheduleSettingsAutoSave(50);
    });
    els["provider-card-api-key"].addEventListener("input", () => {
      const hasValue = Boolean(els["provider-card-api-key"].value.trim());
      const existing = providerCardByID(state.editingProviderCardID);
      if (hasValue) setProviderCardAPIKeyState(existing ? "待更新" : "待保存", "pending");
      else if (existing?.hasAPIKey) setProviderCardAPIKeyState("保存后删除", "delete");
      else setProviderCardAPIKeyState("未配置");
    });
    els["restore-key-points-prompt"].addEventListener("click", () => {
      els["setting-key-points-prompt"].value = state.settings?.keyPointsDefaultPrompt || "";
      scheduleSettingsAutoSave(0);
    });
    els["add-reference-button"].addEventListener("click", async () => {
      try {
        state.referencePaths = await hostCall("select-reference-files", { paths: state.referencePaths });
        renderReferencePaths();
        scheduleSettingsAutoSave(0);
      }
      catch (error) {
        toast(error.message, "error");
      }
    });
    els["remove-reference-button"].addEventListener("click", () => {
      const selected = new Set([...els["setting-reference-list"].selectedOptions].map(option => option.value));
      state.referencePaths = state.referencePaths.filter(path => !selected.has(path));
      renderReferencePaths();
      scheduleSettingsAutoSave(0);
    });
    els["clear-reference-button"].addEventListener("click", () => {
      state.referencePaths = [];
      els["custom-translation-instruction-input"].value = "";
      renderReferencePaths();
      renderCustomTranslationInstructionPreview();
      scheduleSettingsAutoSave(0);
    });
    els["edit-custom-translation-instruction"].addEventListener("click", () => {
      els["custom-translation-instruction-dialog"].showModal();
    });
    els["save-custom-translation-instruction"].addEventListener("click", () => {
      els["custom-translation-instruction-dialog"].close();
      renderCustomTranslationInstructionPreview();
      scheduleSettingsAutoSave(0);
    });
    els["edit-custom-translation-instruction-preview"].addEventListener("click", () => {
      els["custom-translation-instruction-dialog"].showModal();
    });

    // 自动保存绑定：工作台离散设置控件
    const discreteSettingIDs = [
      "setting-model", "setting-chat-model",
      "setting-thinking-mode", "setting-reasoning-effort",
      "setting-chat-thinking-mode", "setting-chat-reasoning-effort",
      "setting-chat-image-size", "setting-chat-image-quality", "setting-chat-image-format",
      "setting-web-page-image-quality", "setting-delete-web-translation-sessions",
      "setting-caj-double-click-action", "setting-show-native-reader-ask-ai", "setting-auto-update",
      "setting-target-language", "setting-machine-source-language", "setting-translation-mode",
      "setting-agent-access-mode", "setting-agent-allow-configured-services",
      "setting-agent-allow-chat-history", "setting-agent-background-provider"
    ];
    for (const id of discreteSettingIDs) {
      els[id]?.addEventListener("change", () => scheduleSettingsAutoSave(50));
    }

    const textSettingIDs = [
      "setting-chat-base-url", "setting-key-points-prompt"
    ];
    for (const id of textSettingIDs) {
      const el = els[id];
      if (el) {
        el.addEventListener("input", () => scheduleSettingsAutoSave(400));
        el.addEventListener("blur", () => flushSettingsAutoSaveWithFeedback());
      }
    }

    els["setting-agent-enabled"]?.addEventListener("change", () => {
      const checked = els["setting-agent-enabled"].checked;
      const statusEl = els["setting-agent-status"];
      const hintEl = els["setting-agent-hint"];
      if (statusEl) statusEl.textContent = checked ? "正在启动..." : "未启用";
      if (hintEl) hintEl.textContent = checked ? "正在启动服务，完成后即可复制给智能体。" : "打开后，AI助手可以帮你查找和整理Zotero文献。";
      scheduleSettingsAutoSave(0);
    });

    els["clear-document-button"].addEventListener("click", async () => {
      if (!window.confirm("确定清除这篇文献的解析结果、译文、对话记录和字号设置吗？\n\n插件生成的译文 PDF 和对照 PDF 将移入 Zotero 回收站，原始附件不会被修改。")) return;
      try {
        if (settingsAutoSavedRevision < settingsAutoSaveRevision) await flushSettingsAutoSave(false);
        setData(await hostCall("clear-document"));
        await closeSettingsDialog();
        toast("该文献条目的Litmtrans产生的数据已清除");
      }
      catch (error) { toast(error.message, "error"); }
    });
    els["check-update-button"]?.addEventListener("click", async () => {
      const button = els["check-update-button"];
      const label = els["update-status-label"];
      if (!button || !label) return;

      if (pendingUpdateInfo) {
        button.disabled = true;
        label.className = "update-status-label busy";
        label.textContent = `准备下载更新 v${pendingUpdateInfo.version}...`;
        try {
          await hostCall("apply-update", { updateInfo: pendingUpdateInfo });
          label.className = "update-status-label success";
          label.textContent = `已成功更新至 v${pendingUpdateInfo.version}！`;
          button.textContent = "检查更新";
          pendingUpdateInfo = null;
          toast("插件已成功更新并重新加载");
        } catch (error) {
          label.className = "update-status-label error";
          label.textContent = error.message || "更新失败";
          toast(error.message || "更新失败", "error");
        } finally {
          button.disabled = false;
        }
        return;
      }

      button.disabled = true;
      label.className = "update-status-label busy";
      label.textContent = "正在探测更新节点...";
      try {
        const result = await hostCall("check-for-updates");
        if (result?.hasUpdate) {
          pendingUpdateInfo = result;
          label.className = "update-status-label success";
          label.textContent = `发现可用新版本: v${result.version}`;
          button.textContent = "立即安装更新";
        } else {
          label.className = "update-status-label success";
          label.textContent = `已是最新版本 (v${result?.version || state.settings?.version || ""})`;
        }
        const freshSettings = await hostCall("get-settings").catch(() => null);
        if (freshSettings?.announcements) {
          state.announcements = freshSettings.announcements;
          updateAnnouncementUI();
          renderAnnouncementsList();
        }
      } catch (error) {
        label.className = "update-status-label error";
        label.textContent = error.message || "检查失败";
        toast(error.message || "检查更新失败", "error");
      } finally {
        button.disabled = false;
      }
    });

    bindStorageManagerEvents();

    bindScrollSync();
    bindSplitHandle();
    bindSidebarSplitHandle();
    bindLayoutInteractions();
  }

  function escapeHTML(text) {
    if (U?.escapeHTML) return U.escapeHTML(String(text ?? ""));
    return String(text ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  let currentStorageSummary = null;
  const storageTreeExpandedMap = new Map();

  function renderStorageLocation({ pending }) {
    els["storage-location"].textContent = pending;
    els["storage-migrate"].textContent = pending ? "取消迁移" : "迁移插件数据";
  }

  async function refreshStorageManager() {
    if (!els["storage-tree-container"]) return;
    els["storage-tree-container"].innerHTML = '<div class="storage-loading-hint">正在扫描磁盘占用...</div>';
    try {
      currentStorageSummary = await hostCall("get-storage-summary");
      renderStorageLocation(currentStorageSummary.storageLocation);
      renderStorageSummary();
      renderStorageTree(els["storage-search-input"]?.value || "");
    } catch (error) {
      els["storage-tree-container"].innerHTML = `<div class="storage-empty-hint error">加载存储统计失败: ${escapeHTML(error?.message || error)}</div>`;
    }
  }

  function formatStorageBytes(bytes) {
    const n = Number(bytes || 0);
    if (!n || n <= 0) return "0 B";
    const units = ["B", "KB", "MB", "GB", "TB"];
    const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
    const value = n / Math.pow(1024, i);
    return `${value >= 100 || i === 0 ? Math.round(value) : value.toFixed(1)} ${units[i]}`;
  }

  function renderStorageChart(summary) {
    const graphicEl = els["storage-donut-chart"];
    const legendEl = els["storage-chart-legend"];
    if (!graphicEl || !summary) return;

    const coreBytes = Number(summary.documentsPrimaryBytes ?? summary.documentsCoreBytes ?? 0);
    const cajBytes = Number(summary.cajActiveBytes ?? 0);
    const tempBytes = summary.tempTotalBytes || 0;
    const edgeBytes = summary.edgeLocalTotalBytes || 0;
    const localOCRBytes = summary.localOCRTotalBytes || 0;
    const babelDocBytes = summary.babelDocTotalBytes || 0;
    const runtimeBytes = summary.runtimeTotalBytes || 0;
    const orphanBytes = Number(summary.orphanedCoreBytes ?? 0);

    const segments = [
      { key: "core", label: "文献核心", bytes: coreBytes, formatted: summary.documentsCoreBytesFormatted || formatStorageBytes(coreBytes), color: "#3b82f6" },
      { key: "caj", label: "CAJ缓存", bytes: cajBytes, formatted: summary.cajTotalBytesFormatted || formatStorageBytes(cajBytes), color: "#10b981" },
      { key: "temp", label: "临时缓存", bytes: tempBytes, formatted: summary.tempTotalBytesFormatted || formatStorageBytes(tempBytes), color: "#f59e0b" }
    ];
    if (edgeBytes > 0) {
      segments.push({ key: "edge", label: "离线引擎", bytes: edgeBytes, formatted: summary.edgeLocalTotalBytesFormatted || formatStorageBytes(edgeBytes), color: "#8b5cf6" });
    }
    if (localOCRBytes > 0) {
      segments.push({ key: "local-ocr", label: "图片识别", bytes: localOCRBytes, formatted: summary.localOCRTotalBytesFormatted || formatStorageBytes(localOCRBytes), color: "#ec4899" });
    }
    if (babelDocBytes > 0) {
      segments.push({ key: "babeldoc", label: "BabelDoc 解析包", bytes: babelDocBytes, formatted: formatStorageBytes(babelDocBytes), color: "#6366f1" });
    }
    if (runtimeBytes > 0) {
      segments.push({ key: "runtime", label: "采集运行时", bytes: runtimeBytes, formatted: summary.runtimeTotalBytesFormatted || formatStorageBytes(runtimeBytes), color: "#06b6d4" });
    }
    if (orphanBytes > 0) {
      segments.push({ key: "orphan", label: "失效残留", bytes: orphanBytes, formatted: summary.orphanedTotalBytesFormatted || formatStorageBytes(orphanBytes), color: "#ef4444" });
    }

    const totalValid = segments.reduce((acc, cur) => acc + cur.bytes, 0);

    segments.forEach(s => {
      s.percent = totalValid > 0 ? (s.bytes / totalValid * 100) : 0;
      s.percentFormatted = s.percent > 0 ? (s.percent < 1 ? "<1%" : `${Math.round(s.percent)}%`) : "0%";
    });

    const radius = 34;
    const circumference = 2 * Math.PI * radius;
    let currentOffset = 0;

    let svgCircles = "";
    if (totalValid <= 0) {
      svgCircles = `<circle cx="50" cy="50" r="${radius}" fill="none" stroke="var(--line)" stroke-width="12" opacity="0.35" />`;
    } else {
      svgCircles = segments.map(seg => {
        if (seg.bytes <= 0) return "";
        const dash = (seg.percent / 100) * circumference;
        const gap = circumference - dash;
        const offset = -currentOffset;
        currentOffset += dash;
        const escapedKey = escapeHTML(seg.key);
        const escapedLabel = escapeHTML(seg.label);
        const escapedSize = escapeHTML(seg.formatted);
        const escapedPercent = escapeHTML(seg.percentFormatted);
        const titleText = escapeHTML(`${seg.label}: ${seg.formatted} (${seg.percentFormatted})`);
        return `<circle class="donut-slice" data-key="${escapedKey}" data-label="${escapedLabel}" data-size="${escapedSize}" data-percent="${escapedPercent}" cx="50" cy="50" r="${radius}" fill="none" stroke="${seg.color}" stroke-width="12" stroke-dasharray="${dash.toFixed(2)} ${gap.toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}" transform="rotate(-90 50 50)"><title>${titleText}</title></circle>`;
      }).join("");
    }

    graphicEl.innerHTML = `
      <svg class="storage-donut-svg" viewBox="0 0 100 100">
        <circle cx="50" cy="50" r="${radius}" fill="none" stroke="var(--line)" stroke-width="12" opacity="0.2" />
        ${svgCircles}
        <text class="donut-center-total" x="50" y="47" text-anchor="middle">${escapeHTML(summary.totalBytesFormatted || "0 B")}</text>
        <text class="donut-center-desc" x="50" y="58" text-anchor="middle">总占用</text>
      </svg>
    `;

    const totalEl = graphicEl.querySelector(".donut-center-total");
    const descEl = graphicEl.querySelector(".donut-center-desc");
    graphicEl.querySelectorAll(".donut-slice").forEach(slice => {
      slice.addEventListener("mouseenter", () => {
        if (totalEl) totalEl.textContent = slice.dataset.size || "";
        if (descEl) descEl.textContent = `${slice.dataset.label} ${slice.dataset.percent}`;
      });
      slice.addEventListener("mouseleave", () => {
        if (totalEl) totalEl.textContent = summary.totalBytesFormatted || "0 B";
        if (descEl) descEl.textContent = "总占用";
      });
    });

    if (legendEl) {
      legendEl.innerHTML = segments.map(seg => `
        <div class="storage-legend-item" data-key="${escapeHTML(seg.key)}" title="${escapeHTML(seg.label)}: ${escapeHTML(seg.formatted)}">
          <span class="storage-legend-dot" style="background-color: ${seg.color}"></span>
          <span class="storage-legend-label">${escapeHTML(seg.label)}</span>
          <span class="storage-legend-val">${escapeHTML(seg.percentFormatted)}</span>
        </div>
      `).join("");

      legendEl.querySelectorAll(".storage-legend-item").forEach(item => {
        const key = item.dataset.key;
        item.addEventListener("mouseenter", () => {
          const slice = graphicEl.querySelector(`.donut-slice[data-key="${key}"]`);
          if (slice) slice.classList.add("slice-active");
          const seg = segments.find(s => s.key === key);
          if (seg && totalEl && descEl) {
            totalEl.textContent = seg.formatted;
            descEl.textContent = `${seg.label} ${seg.percentFormatted}`;
          }
        });
        item.addEventListener("mouseleave", () => {
          const slice = graphicEl.querySelector(`.donut-slice[data-key="${key}"]`);
          if (slice) slice.classList.remove("slice-active");
          if (totalEl) totalEl.textContent = summary.totalBytesFormatted || "0 B";
          if (descEl) descEl.textContent = "总占用";
        });
      });
    }
  }

  function renderStorageSummary() {
    if (!currentStorageSummary) return;
    const s = currentStorageSummary;
    if (els["storage-total-bytes"]) els["storage-total-bytes"].textContent = s.totalBytesFormatted || "0 B";
    if (els["storage-root-path"]) {
      els["storage-root-path"].textContent = s.rootPath || "";
      els["storage-root-path"].title = s.rootPath || "";
    }
    if (els["storage-doc-count"]) els["storage-doc-count"].textContent = `${s.documentsCount || 0} 篇`;
    if (els["storage-doc-bytes"]) els["storage-doc-bytes"].textContent = s.documentsTotalBytesFormatted || "0 B";
    if (els["storage-caj-bytes"]) els["storage-caj-bytes"].textContent = s.cajTotalBytesFormatted || "0 B";
    if (els["storage-caj-count"]) els["storage-caj-count"].textContent = `${s.cajDocumentCount || 0} 篇含 CAJ 缓存`;
    if (els["storage-temp-bytes"]) els["storage-temp-bytes"].textContent = s.tempTotalBytesFormatted || "0 B";
    if (els["storage-temp-count"]) els["storage-temp-count"].textContent = s.babelDocDownloadBytes
      ? `含解析包下载${formatStorageBytes(s.babelDocDownloadBytes)}`
      : `${s.tempFilesCount || 0} 个临时文件`;

    if (els["storage-runtime-card"]) {
      if (s.runtimeTotalBytes > 0) {
        els["storage-runtime-card"].hidden = false;
        if (els["storage-runtime-bytes"]) els["storage-runtime-bytes"].textContent = s.runtimeTotalBytesFormatted || "0 B";
        if (els["storage-runtime-count"]) els["storage-runtime-count"].textContent = `${s.runtimeTotalFiles || 0} 个文件`;
      } else {
        els["storage-runtime-card"].hidden = true;
      }
    }

    if (els["storage-local-ocr-card"]) {
      if (s.localOCRTotalBytes > 0) {
        els["storage-local-ocr-card"].hidden = false;
        if (els["storage-local-ocr-bytes"]) els["storage-local-ocr-bytes"].textContent = s.localOCRTotalBytesFormatted || "0 B";
        if (els["storage-local-ocr-count"]) els["storage-local-ocr-count"].textContent = `${s.localOCRTotalFiles || 0} 个文件`;
      } else {
        els["storage-local-ocr-card"].hidden = true;
      }
    }

    if (els["storage-orphaned-card"]) {
      if (s.orphanedCount > 0) {
        els["storage-orphaned-card"].hidden = false;
        if (els["storage-orphaned-bytes"]) els["storage-orphaned-bytes"].textContent = s.orphanedTotalBytesFormatted || "0 B";
        if (els["storage-orphaned-count"]) els["storage-orphaned-count"].textContent = `${s.orphanedCount} 篇已删除条目`;
        if (els["storage-clean-orphaned"]) els["storage-clean-orphaned"].hidden = false;
      } else {
        els["storage-orphaned-card"].hidden = true;
        if (els["storage-clean-orphaned"]) els["storage-clean-orphaned"].hidden = true;
      }
    }

    renderStorageChart(s);
  }

  function showDeepSeekWebCacheWarningBanner(bytes, formatted) {
    const banner = els["storage-cache-warning-banner"];
    const textEl = els["storage-warning-banner-text"];
    if (!banner) return;
    const text = `页面转图缓存已累积约 ${formatted || "1.5 GB"}，建议清理以释放磁盘空间（使用时随时现场重新生成）。`;
    if (textEl) textEl.textContent = text;
    banner.hidden = false;
  }

  function getStorageIcon(name) {
    const icons = {
      library: `<svg xmlns="http://www.w3.org/2000/svg" class="tree-svg-icon tree-icon-lib" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1-2.5-2.5Z"/><path d="M6 6h10"/><path d="M6 10h10"/></svg>`,
      temp: `<svg xmlns="http://www.w3.org/2000/svg" class="tree-svg-icon tree-icon-temp" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polyline points="12 6 12 12 15 15"/></svg>`,
      edge: `<svg xmlns="http://www.w3.org/2000/svg" class="tree-svg-icon tree-icon-edge" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><path d="M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 14h3M1 9h3M1 14h3"/></svg>`,
      document: `<svg xmlns="http://www.w3.org/2000/svg" class="tree-svg-icon tree-icon-doc" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>`,
      images: `<svg xmlns="http://www.w3.org/2000/svg" class="tree-svg-icon tree-icon-img" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>`,
      model: `<svg xmlns="http://www.w3.org/2000/svg" class="tree-svg-icon tree-icon-model" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="9" y1="21" x2="9" y2="9"/></svg>`,
      translation: `<svg xmlns="http://www.w3.org/2000/svg" class="tree-svg-icon tree-icon-trans" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m5 8 6 6"/><path d="m4 14 6-6 2-3"/><path d="M2 5h12"/><path d="M7 2h1"/><path d="m22 22-5-10-5 10"/><path d="M14 18h6"/></svg>`,
      cajSource: `<svg xmlns="http://www.w3.org/2000/svg" class="tree-svg-icon tree-icon-caj" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><path d="M8 15a4 4 0 1 0 1.2-2.8"/><polyline points="8 11 8 15 12 15"/></svg>`,
      mineruResult: `<svg xmlns="http://www.w3.org/2000/svg" class="tree-svg-icon tree-icon-archive" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="21 8 21 21 3 21 3 8"/><rect x="1" y="3" width="22" height="5"/><line x1="10" y1="12" x2="14" y2="12"/></svg>`,
      chat: `<svg xmlns="http://www.w3.org/2000/svg" class="tree-svg-icon tree-icon-chat" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>`,
      deepseekWeb: `<svg xmlns="http://www.w3.org/2000/svg" class="tree-svg-icon tree-icon-layers" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/></svg>`,
      diagrams: `<svg xmlns="http://www.w3.org/2000/svg" class="tree-svg-icon tree-icon-diagrams" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="5" rx="1"/><rect x="14" y="16" width="7" height="5" rx="1"/><path d="M10 5.5h2a4 4 0 0 1 4 4v6.5"/><path d="m14 13 2 3 2-3"/></svg>`,
      logs: `<svg xmlns="http://www.w3.org/2000/svg" class="tree-svg-icon tree-icon-logs" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>`,
      runtime: `<svg xmlns="http://www.w3.org/2000/svg" class="tree-svg-icon tree-icon-runtime" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`,
      other: `<svg xmlns="http://www.w3.org/2000/svg" class="tree-svg-icon tree-icon-other" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>`
    };
    return icons[name] || icons.other;
  }

  const storageCategoryLabels = {
    images: "图片与排版素材",
    model: "版面解析与模型",
    translation: "双语译文数据",
    cajSource: "CAJ 转换与阅读缓存",
    mineruResult: "原始解析结果",
    parserHistory: "历史解析与译文",
    chat: "文献对话与附件",
    deepseekWeb: "页面转图缓存",
    diagrams: "图谱快照",
    logs: "运行日志与审计",
    other: "其他辅助文件"
  };

  function closeStorageContextMenu() {
    const menu = document.querySelector(".storage-context-menu");
    if (menu) menu.remove();
  }

  async function clearStorageEntry(entry) {
    const kind = String(entry?.kind || "");
    const category = kind === "subcategory" ? String(entry.subcategory || "") : "all";
    const title = String(entry?.title || "该条目");
    let message = "";
    if (kind === "document") {
      message = entry.isCAJ
        ? `确定删除文献《${title}》的全部插件数据吗？\n\n解析结果、译文和对话记录将被删除，自动生成的 LitMTrans 阅读附件也会移除。原 CAJ 附件和已导出的 PDF 不受影响。`
        : `确定删除文献《${title}》的所有插件数据吗？\n\nZotero 中的原 PDF 附件不会受影响。`;
    } else if (kind === "subcategory") {
      const label = storageCategoryLabels[category] || category;
      message = `确定删除文献《${String(entry.documentTitle || title)}》的【${label}】数据吗？`;
      if (category === "cajSource") {
        message += "\n\n自动生成的 LitMTrans 阅读附件也会一起移除；原 CAJ 附件、已导出的 PDF 和译文不会受影响。";
      }
    } else if (kind === "temp") {
      message = "清空临时文件和页面切图？文献、译文和会话记录会保留。";
      if (currentStorageSummary?.babelDocDownloadBytes) {
        message += `\n\n同时删除${formatStorageBytes(currentStorageSummary.babelDocDownloadBytes)}的解析包下载缓存，未完成的下载需要重新开始。`;
      }
    } else if (kind === "book-cache") {
      message = "清空书页模式生成的临时译文PDF缓存？文献、译文和会话记录会保留，下次进入书页模式将按需重新生成。";
    } else if (kind === "babeldoc") {
      message = `卸载此目录中的BabelDoc本地解析包？\n${entry.dir}\n\n已有解析结果和译文会保留。再次使用本地解析时需要重新安装。`;
    } else if (kind === "edge") {
      message = "确定删除 Edge 本地离线翻译引擎数据吗？\n\n下次使用离线翻译时会重新下载。";
    } else if (kind === "local-ocr") {
      message = "确定删除本地图片识别模型与运行时数据吗？\n\n下次使用本地图片识别时会重新下载。";
    } else if (kind === "runtime") {
      message = "确定完全删除文献检索与采集运行时吗？\n\n将清理嵌入式 Python 与 ScanSci 依赖包，释放全部空间。下次发起文献下载时将自动重新配置。";
    } else if (kind === "runtime-cache") {
      message = "确定清理文献检索运行时的安装包残留与编译缓存吗？\n\n可安全瘦身释放空间，不会影响文献下载功能。";
    } else {
      return;
    }
    if (!window.confirm(message)) return;

    let payload;
    if (kind === "document" || kind === "subcategory") {
      payload = { target: "document", documentID: entry.documentID, category };
    } else {
      payload = { target: kind };
      if (kind === "temp") payload.includeDownloads = Boolean(currentStorageSummary?.babelDocDownloadBytes);
      if (kind === "babeldoc") payload.dir = entry.dir;
    }

    const result = await hostCall("clear-storage-data", payload);
    if (result.isCurrentDoc && result.nextState) setData(result.nextState);
    const released = result.formatted && result.clearedBytes ? `，释放 ${result.formatted}` : "";
    const label = kind === "document"
      ? "该文献的所有数据"
      : kind === "subcategory"
      ? `【${storageCategoryLabels[category] || category}】数据`
      : kind === "temp"
      ? "临时缓存"
      : kind === "book-cache"
      ? "书页模式缓存"
      : kind === "edge"
      ? "Edge 本地离线翻译引擎数据"
      : kind === "local-ocr"
      ? "本地图片识别模型与运行时"
      : kind === "runtime"
      ? "文献检索与采集运行时"
      : "运行时临时缓存";
    toast(kind === "babeldoc" ? `已卸载本地解析包${released}` : `已删除${label}${released}`);
    refreshStorageManager();
  }

  function showStorageContextMenu(event, entry) {
    event.preventDefault();
    event.stopPropagation();
    closeStorageContextMenu();

    const menu = document.createElement("div");
    menu.className = "layout-formula-menu storage-context-menu";
    menu.setAttribute("role", "menu");

    const close = () => {
      menu.remove();
      document.removeEventListener("mousedown", onOutside, true);
      document.removeEventListener("keydown", onKeydown, true);
    };
    const onOutside = otherEvent => {
      if (!menu.contains(otherEvent.target)) close();
    };
    const onKeydown = keyEvent => {
      if (keyEvent.key === "Escape") {
        keyEvent.preventDefault();
        close();
      }
    };
    const addAction = (label, action, danger = false) => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      button.setAttribute("role", "menuitem");
      if (danger) button.className = "danger";
      button.addEventListener("mousedown", downEvent => downEvent.preventDefault());
      button.addEventListener("click", () => {
        close();
        void Promise.resolve(action()).catch(error => toast(error.message || `${label}失败`, "error"));
      });
      menu.appendChild(button);
    };

    if (entry.kind === "runtime") {
      addAction("打开文件夹", () => hostCall("open-storage-folder", { kind: "runtime" }));
      addAction("清理安装包与编译缓存（安全瘦身）", () => clearStorageEntry({ kind: "runtime-cache", title: "文献采集运行时缓存" }));
      addAction("彻底删除运行时", () => clearStorageEntry(entry), true);
    } else if (entry.kind === "babeldoc") {
      addAction("打开文件夹", () => hostCall("open-babeldoc-dir", { dir: entry.dir }));
      addAction("卸载本地解析包", () => clearStorageEntry(entry), true);
    } else {
      const openPayload = entry.kind === "subcategory"
        ? { kind: "subcategory", documentID: entry.documentID, subcategory: entry.subcategory }
        : entry.kind === "document"
        ? { kind: "document", documentID: entry.documentID }
        : { kind: entry.kind };
      addAction("打开文件夹", () => hostCall("open-storage-folder", openPayload));
      addAction("删除该条目的数据", () => clearStorageEntry(entry), true);
    }

    // 存储管理是模态 dialog；菜单挂到 body 会落在 dialog 的 top layer 后面。
    // dialog 自身带有 transform，因此在 dialog 内按其坐标系定位菜单。
    const menuHost = els["storage-manager-dialog"] || document.body;
    const hostRect = menuHost === document.body ? null : menuHost.getBoundingClientRect();
    const clientX = Number(event.clientX || 0);
    const clientY = Number(event.clientY || 0);
    if (hostRect) {
      menu.style.position = "absolute";
      menu.style.left = `${Math.max(8, clientX - hostRect.left)}px`;
      menu.style.top = `${Math.max(8, clientY - hostRect.top)}px`;
    } else {
      menu.style.left = `${Math.max(8, clientX)}px`;
      menu.style.top = `${Math.max(8, clientY)}px`;
    }
    menuHost.appendChild(menu);
    const bounds = menu.getBoundingClientRect();
    if (hostRect) {
      const left = Math.min(Math.max(8, clientX - hostRect.left), Math.max(8, menuHost.clientWidth - bounds.width - 8));
      const top = Math.min(Math.max(8, clientY - hostRect.top), Math.max(8, menuHost.clientHeight - bounds.height - 8));
      menu.style.left = `${left}px`;
      menu.style.top = `${top}px`;
    } else {
      const left = Math.min(Math.max(8, clientX), Math.max(8, window.innerWidth - bounds.width - 8));
      const top = Math.min(Math.max(8, clientY), Math.max(8, window.innerHeight - bounds.height - 8));
      menu.style.left = `${left}px`;
      menu.style.top = `${top}px`;
    }
    setTimeout(() => {
      document.addEventListener("mousedown", onOutside, true);
      document.addEventListener("keydown", onKeydown, true);
      menu.querySelector("button")?.focus();
    }, 0);
  }

  function renderStorageTree(query = "") {
    if (!currentStorageSummary || !els["storage-tree-container"]) return;
    const container = els["storage-tree-container"];
    container.innerHTML = "";

    const filter = String(query || "").trim().toLowerCase();
    const docs = currentStorageSummary.documents || [];
    const filteredDocs = filter
      ? docs.filter(d => (d.title && d.title.toLowerCase().includes(filter)) || (d.id && d.id.toLowerCase().includes(filter)))
      : docs;

    // 根组 1：文献库数据
    const docRootGroup = document.createElement("div");
    docRootGroup.className = "tree-root-group";

    const docRootHeader = document.createElement("div");
    docRootHeader.className = "tree-root-header";
    docRootHeader.title = `文献数据 (${filteredDocs.length} 篇)\n\n存储解析、翻译、对话以及 CAJ 转换阅读缓存。\n\n💡 提示：双击可直接在系统文件管理器中打开文献存储总目录`;
    docRootHeader.innerHTML = `
      <div class="tree-root-left">
        <span class="tree-arrow expanded">▶</span>
        <span class="tree-node-icon">${getStorageIcon("library")}</span>
        <span>文献数据 (${filteredDocs.length} 篇${filter ? " / 过滤结果" : ""})</span>
      </div>
      <div class="tree-item-right">
        <span class="tree-item-size">${escapeHTML(currentStorageSummary.documentsTotalBytesFormatted || "0 B")}</span>
      </div>
    `;

    const docRootBody = document.createElement("div");
    docRootBody.className = "tree-root-body";

    if (!filteredDocs.length) {
      const emptyItem = document.createElement("div");
      emptyItem.className = "storage-empty-hint";
      emptyItem.textContent = filter ? "没有匹配的文献" : "暂无已解析的文献数据";
      docRootBody.appendChild(emptyItem);
    } else {
      filteredDocs.forEach(doc => {
        const isCurrent = doc.id === currentStorageSummary.currentDocumentID;
        const isExpanded = storageTreeExpandedMap.get(doc.id) ?? false;

        const branch = document.createElement("div");
        branch.className = `tree-item-branch${isCurrent ? " is-current" : ""}${doc.isOrphan ? " is-orphan" : ""}`;

        const header = document.createElement("div");
        header.className = "tree-item-header";
        header.title = `${doc.title}\nID: #${doc.id}\n总占用: ${doc.totalBytesFormatted} (${doc.totalFiles} 个文件)${doc.isCAJ ? `\nCAJ: ${doc.caj?.format || "已转换"}${doc.caj?.pageCount ? `，${doc.caj.pageCount} 页` : ""}` : ""}\n路径: ${doc.path}\n\n💡 提示：双击可直接在系统文件管理器中打开此文献文件夹`;

        const badges = [];
        if (isCurrent) badges.push('<span class="tree-item-badge badge-current">当前打开</span>');
        if (doc.isOrphan) badges.push('<span class="tree-item-badge badge-orphan">已在Zotero中删除</span>');
        if (doc.isCAJ) badges.push(`<span class="tree-item-badge badge-caj">CAJ${doc.caj?.format ? ` · ${escapeHTML(doc.caj.format)}` : ""}</span>`);

        header.innerHTML = `
          <div class="tree-item-left">
            <span class="tree-arrow${isExpanded ? " expanded" : ""}">▶</span>
            <span class="tree-node-icon">${getStorageIcon("document")}</span>
            <span class="tree-item-title">${escapeHTML(doc.title)}</span>
            <span class="tree-item-key">#${escapeHTML(doc.id)}</span>
            ${badges.join(" ")}
          </div>
          <div class="tree-item-right">
            <span class="tree-item-size">${escapeHTML(doc.totalBytesFormatted || "0 B")}</span>
            <div class="tree-item-actions">
              <button class="tree-action-link" type="button" data-action="open-doc" data-id="${escapeHTML(doc.id)}" title="在系统文件管理器中打开此文件夹">打开</button>
              <button class="tree-action-link danger" type="button" data-action="clear-doc" data-id="${escapeHTML(doc.id)}" data-title="${escapeHTML(doc.title)}" data-caj="${doc.isCAJ ? "1" : "0"}" title="清空这篇文献的全部解析和翻译缓存">清除</button>
            </div>
          </div>
        `;

        const subList = document.createElement("div");
        subList.className = "tree-sub-list";
        subList.hidden = !isExpanded;

        (doc.categories || []).forEach(cat => {
          const subRow = document.createElement("div");
          subRow.className = "tree-sub-row";
          subRow.title = `${cat.label}（${cat.formatted}，${cat.files} 个文件）\n\n${cat.desc || ""}\n\n💡 提示：双击可直接在系统文件管理器中打开对应文件夹`;

          const cleanBtn = (cat.key === "images" || cat.key === "translation" || cat.key === "chat" || cat.key === "cajSource" || cat.key === "mineruResult" || cat.key === "parserHistory" || cat.key === "diagrams" || cat.key === "deepseekWeb")
            ? `<button class="tree-action-link danger" type="button" data-action="clear-sub" data-id="${escapeHTML(doc.id)}" data-sub="${cat.key}" title="清空此单项缓存">清空</button>`
            : "";

          subRow.innerHTML = `
            <div class="tree-sub-left">
              <span class="tree-node-icon">${getStorageIcon(cat.key)}</span>
              <span class="tree-sub-label">${escapeHTML(cat.label)}</span>
              <span class="tree-sub-files">(${cat.files} 个文件)</span>
            </div>
            <div class="tree-sub-right">
              <span class="tree-sub-size">${escapeHTML(cat.formatted || "0 B")}</span>
              ${cleanBtn}
            </div>
          `;

          // 双击子项直接打开对应文件夹
          subRow.addEventListener("dblclick", (e) => {
            if (e.target.closest("button")) return;
            e.stopPropagation();
            hostCall("open-storage-folder", {
              kind: "subcategory",
              documentID: doc.id,
              subcategory: cat.key
            }).catch(err => toast(err.message, "error"));
          });

          subRow.addEventListener("contextmenu", (e) => {
            if (e.target.closest("button")) return;
            showStorageContextMenu(e, {
              kind: "subcategory",
              documentID: doc.id,
              documentTitle: doc.title,
              title: cat.label,
              subcategory: cat.key
            });
          });

          subList.appendChild(subRow);
        });

        // 单击切换展开/折叠
        header.addEventListener("click", (e) => {
          if (e.target.closest(".tree-item-actions")) return;
          const willExpand = subList.hidden;
          subList.hidden = !willExpand;
          const arrow = header.querySelector(".tree-arrow");
          if (arrow) arrow.classList.toggle("expanded", willExpand);
          storageTreeExpandedMap.set(doc.id, willExpand);
        });

        // 双击文献条目直接打开文献所在文件夹
        header.addEventListener("dblclick", (e) => {
          if (e.target.closest(".tree-item-actions")) return;
          e.stopPropagation();
          hostCall("open-storage-folder", {
            kind: "document",
            documentID: doc.id
          }).catch(err => toast(err.message, "error"));
        });

        header.addEventListener("contextmenu", (e) => {
          if (e.target.closest("button")) return;
          showStorageContextMenu(e, {
            kind: "document",
            documentID: doc.id,
            title: doc.title,
            isCAJ: Boolean(doc.isCAJ)
          });
        });

        branch.appendChild(header);
        branch.appendChild(subList);
        docRootBody.appendChild(branch);
      });
    }

    docRootHeader.addEventListener("click", (e) => {
      if (e.target.closest("button")) return;
      const willExpand = docRootBody.hidden;
      docRootBody.hidden = !willExpand;
      const arrow = docRootHeader.querySelector(".tree-arrow");
      if (arrow) arrow.classList.toggle("expanded", willExpand);
    });

    docRootHeader.addEventListener("dblclick", (e) => {
      if (e.target.closest("button")) return;
      e.stopPropagation();
      hostCall("open-storage-folder", { kind: "documentsRoot" }).catch(err => toast(err.message, "error"));
    });

    docRootGroup.appendChild(docRootHeader);
    docRootGroup.appendChild(docRootBody);
    container.appendChild(docRootGroup);

    // 根组 2：临时与运行时缓存
    const tempGroup = document.createElement("div");
    tempGroup.className = "tree-root-group";
    const tempHeader = document.createElement("div");
    tempHeader.className = "tree-root-header";
    tempHeader.title = "临时PDF、书页模式缓存、解压文件、页面切图及解析包下载缓存";
    tempHeader.innerHTML = `
      <div class="tree-root-left">
        <span class="tree-node-icon">${getStorageIcon("temp")}</span>
        <span>临时缓存</span>
      </div>
      <div class="tree-item-right">
        <span class="tree-item-size">${escapeHTML(currentStorageSummary.tempTotalBytesFormatted || "0 B")}</span>
        <div class="tree-item-actions">
          <button class="tree-action-link" type="button" data-action="open-temp" title="打开临时目录">打开</button>
          <button class="tree-action-link danger" type="button" data-action="clean-temp" title="清空临时缓存">清空</button>
        </div>
      </div>
    `;

    tempHeader.addEventListener("dblclick", (e) => {
      if (e.target.closest("button")) return;
      e.stopPropagation();
      hostCall("open-storage-folder", { kind: "temp" }).catch(err => toast(err.message, "error"));
    });

    tempHeader.addEventListener("contextmenu", (e) => {
      if (e.target.closest("button")) return;
      showStorageContextMenu(e, { kind: "temp", title: "临时与运行时缓存" });
    });

    tempGroup.appendChild(tempHeader);
    if (Number(currentStorageSummary.bookCacheBytes || 0) > 0) {
      const tempSubList = document.createElement("div");
      tempSubList.className = "tree-sub-list";
      const bookRow = document.createElement("div");
      bookRow.className = "tree-sub-row";
      const count = Number(currentStorageSummary.bookCacheFiles || 0);
      bookRow.title = `书页模式临时分页PDF（${count} 个文件，可随时重新生成）`;
      bookRow.innerHTML = `
        <div class="tree-sub-left">
          <span class="tree-node-icon">${getStorageIcon("temp")}</span>
          <span class="tree-sub-label">书页模式缓存</span>
          <span class="tree-sub-files">(${count} 个文件)</span>
        </div>
        <div class="tree-sub-right">
          <span class="tree-sub-size">${escapeHTML(currentStorageSummary.bookCacheBytesFormatted || "0 B")}</span>
          <button class="tree-action-link danger" type="button" data-action="clean-book-cache" title="清空书页模式临时PDF缓存">清空</button>
        </div>
      `;
      tempSubList.appendChild(bookRow);
      tempGroup.appendChild(tempSubList);
    }
    container.appendChild(tempGroup);

    const packages = currentStorageSummary.babelDocPackages || [];
    for (const pkg of packages) {
      const group = document.createElement("div");
      group.className = "tree-root-group";
      group.title = pkg.dir;
      group.dataset.dir = pkg.dir;
      group.addEventListener("contextmenu", e => {
        if (e.target.closest("button")) return;
        showStorageContextMenu(e, { kind: "babeldoc", dir: pkg.dir });
      });
      group.addEventListener("dblclick", e => {
        if (e.target.closest("button")) return;
        e.stopPropagation();
        hostCall("open-babeldoc-dir", { dir: pkg.dir }).catch(err => toast(err.message, "error"));
      });
      const suffix = packages.length > 1 ? (pkg.current ? "（当前）" : "（未使用）") : "";
      group.innerHTML = `
        <div class="tree-root-header">
          <div class="tree-root-left">
            <span class="tree-node-icon">${getStorageIcon("model")}</span>
            <span>BabelDoc本地解析包${suffix}</span>
          </div>
          <div class="tree-item-right">
            <span class="tree-item-size">${escapeHTML(pkg.formatted)}</span>
            <div class="tree-item-actions">
              <button class="tree-action-link" type="button" data-action="open-babeldoc">打开</button>
              <button class="tree-action-link danger" type="button" data-action="clear-babeldoc">卸载</button>
            </div>
          </div>
        </div>`;
      container.appendChild(group);
    }

    // 根组 3：离线引擎模型
    if (currentStorageSummary.edgeLocalTotalBytes > 0) {
      const edgeGroup = document.createElement("div");
      edgeGroup.className = "tree-root-group";
      const edgeHeader = document.createElement("div");
      edgeHeader.className = "tree-root-header";
      edgeHeader.title = `Edge 本地离线翻译引擎数据 (${currentStorageSummary.edgeLocalTotalBytesFormatted})\n\n本地离线神经网络翻译模型权重、分词器与运行时文件。\n\n💡 提示：双击可直接在系统文件管理器中打开此目录`;
      edgeHeader.innerHTML = `
        <div class="tree-root-left">
          <span class="tree-node-icon">${getStorageIcon("edge")}</span>
          <span>Edge 本地离线翻译引擎数据</span>
        </div>
        <div class="tree-item-right">
          <span class="tree-item-size">${escapeHTML(currentStorageSummary.edgeLocalTotalBytesFormatted || "0 B")}</span>
          <div class="tree-item-actions">
            <button class="tree-action-link" type="button" data-action="open-edge" title="打开离线引擎目录">打开</button>
          </div>
        </div>
      `;

      edgeHeader.addEventListener("dblclick", (e) => {
        if (e.target.closest("button")) return;
        e.stopPropagation();
        hostCall("open-storage-folder", { kind: "edge" }).catch(err => toast(err.message, "error"));
      });

      edgeHeader.addEventListener("contextmenu", (e) => {
        if (e.target.closest("button")) return;
        showStorageContextMenu(e, { kind: "edge", title: "Edge 本地离线翻译引擎数据" });
      });

      edgeGroup.appendChild(edgeHeader);
      container.appendChild(edgeGroup);
    }

    // 根组 3.5：本地图片识别模型与运行时
    if (currentStorageSummary.localOCRTotalBytes > 0) {
      const localOCRGroup = document.createElement("div");
      localOCRGroup.className = "tree-root-group";
      const localOCRHeader = document.createElement("div");
      localOCRHeader.className = "tree-root-header";
      localOCRHeader.title = `本地图片识别模型与运行时 (${currentStorageSummary.localOCRTotalBytesFormatted})\n\nPP-OCRv6 tiny 模型权重与 ONNX Runtime WASM 运行时文件。\n\n💡 提示：双击可直接在系统文件管理器中打开此目录`;
      localOCRHeader.innerHTML = `
        <div class="tree-root-left">
          <span class="tree-node-icon">${getStorageIcon("images")}</span>
          <span>本地图片识别模型与运行时</span>
        </div>
        <div class="tree-item-right">
          <span class="tree-item-size">${escapeHTML(currentStorageSummary.localOCRTotalBytesFormatted || "0 B")}</span>
          <div class="tree-item-actions">
            <button class="tree-action-link" type="button" data-action="open-local-ocr" title="打开本地图片识别目录">打开</button>
            <button class="tree-action-link danger" type="button" data-action="clear-local-ocr" title="删除本地图片识别模型与运行时">清空</button>
          </div>
        </div>
      `;

      localOCRHeader.addEventListener("dblclick", (e) => {
        if (e.target.closest("button")) return;
        e.stopPropagation();
        hostCall("open-storage-folder", { kind: "local-ocr" }).catch(err => toast(err.message, "error"));
      });

      localOCRHeader.addEventListener("contextmenu", (e) => {
        if (e.target.closest("button")) return;
        showStorageContextMenu(e, { kind: "local-ocr", title: "本地图片识别模型与运行时" });
      });

      localOCRGroup.appendChild(localOCRHeader);
      container.appendChild(localOCRGroup);
    }

    // 根组 4：文献检索与采集运行时 (ScanSci)
    if (currentStorageSummary.runtimeTotalBytes > 0) {
      const runtimeGroup = document.createElement("div");
      runtimeGroup.className = "tree-root-group";
      const runtimeHeader = document.createElement("div");
      runtimeHeader.className = "tree-root-header";
      runtimeHeader.title = `文献检索与采集运行时 (${currentStorageSummary.runtimeTotalBytesFormatted})\n\n包含 ScanSci-PDF 文献下载微服务、嵌入式 Python 及科学计算依赖环境。\n\n💡 提示：双击可直接在系统文件管理器中打开此目录；右键可清理安装包与编译缓存（瘦身）或完全卸载。`;
      runtimeHeader.innerHTML = `
        <div class="tree-root-left">
          <span class="tree-node-icon">${getStorageIcon("runtime")}</span>
          <span>文献检索与采集运行时 (ScanSci)</span>
        </div>
        <div class="tree-item-right">
          <span class="tree-item-size">${escapeHTML(currentStorageSummary.runtimeTotalBytesFormatted || "0 B")}</span>
          <div class="tree-item-actions">
            <button class="tree-action-link" type="button" data-action="clean-runtime-cache" title="清理安装包残留与编译缓存">瘦身</button>
            <button class="tree-action-link" type="button" data-action="open-runtime" title="打开运行时目录">打开</button>
          </div>
        </div>
      `;

      runtimeHeader.addEventListener("dblclick", (e) => {
        if (e.target.closest("button")) return;
        e.stopPropagation();
        hostCall("open-storage-folder", { kind: "runtime" }).catch(err => toast(err.message, "error"));
      });

      runtimeHeader.addEventListener("contextmenu", (e) => {
        if (e.target.closest("button")) return;
        showStorageContextMenu(e, { kind: "runtime", title: "文献检索与采集运行时 (ScanSci)" });
      });

      runtimeGroup.appendChild(runtimeHeader);
      container.appendChild(runtimeGroup);
    }
  }

  function bindStorageManagerEvents() {
    if (els["open-storage-manager-button"]) {
      els["open-storage-manager-button"].addEventListener("click", () => {
        if (els["storage-manager-dialog"]) {
          els["storage-manager-dialog"].showModal();
          refreshStorageManager();
        }
      });
    }

    if (els["close-storage-manager"]) {
      els["close-storage-manager"].addEventListener("click", () => {
        els["storage-manager-dialog"]?.close();
      });
    }

    if (els["done-storage-manager"]) {
      els["done-storage-manager"].addEventListener("click", () => {
        els["storage-manager-dialog"]?.close();
      });
    }

    if (els["storage-refresh"]) {
      els["storage-refresh"].addEventListener("click", () => {
        refreshStorageManager();
      });
    }

    if (els["storage-warning-clean-button"]) {
      els["storage-warning-clean-button"].addEventListener("click", async () => {
        try {
          const res = await hostCall("clear-storage-data", { target: "temp" });
          toast(`已清空页面转图与临时缓存，释放了 ${res.formatted || "0 B"}`);
          if (els["storage-cache-warning-banner"]) els["storage-cache-warning-banner"].hidden = true;
          refreshStorageManager();
        } catch (err) { toast(err.message, "error"); }
      });
    }

    if (els["storage-warning-dismiss-button"]) {
      els["storage-warning-dismiss-button"].addEventListener("click", async () => {
        try {
          await hostCall("dismiss-deepseek-web-cache-alert");
          if (els["storage-cache-warning-banner"]) els["storage-cache-warning-banner"].hidden = true;
          toast("已设为3天内不再提示转图缓存预警");
        } catch (_) {
          if (els["storage-cache-warning-banner"]) els["storage-cache-warning-banner"].hidden = true;
        }
      });
    }

    if (els["storage-warning-close-button"]) {
      els["storage-warning-close-button"].addEventListener("click", () => {
        if (els["storage-cache-warning-banner"]) els["storage-cache-warning-banner"].hidden = true;
      });
    }

    els["storage-migrate"]?.addEventListener("click", async () => {
      const btn = els["storage-migrate"];
      const prevLabel = btn.textContent;
      btn.disabled = true;
      btn.textContent = "处理中...";
      try { renderStorageLocation(await hostCall("migrate-storage")); }
      catch (error) {
        els["storage-location"].textContent = error.message;
        btn.textContent = prevLabel;
      } finally {
        btn.disabled = false;
      }
    });

    if (els["storage-open-root"]) {
      els["storage-open-root"].addEventListener("click", async () => {
        try {
          await hostCall("open-storage-folder", { kind: "root" });
        } catch (err) { toast(err.message, "error"); }
      });
    }

    if (els["storage-clean-temp"]) {
      els["storage-clean-temp"].addEventListener("click", async () => {
        try { await clearStorageEntry({ kind: "temp" }); } catch (err) { toast(err.message, "error"); }
      });
    }

    if (els["storage-clean-orphaned"]) {
      els["storage-clean-orphaned"].addEventListener("click", async () => {
        if (!window.confirm("确定清理所有已在 Zotero 文献库中彻底删除的失效文献残留吗？\n此操作不可撤销。")) return;
        try {
          const res = await hostCall("clear-storage-data", { target: "orphaned" });
          toast(`已清理 ${res.clearedCount || 0} 篇失效文献，释放了 ${res.formatted || "0 B"}`);
          refreshStorageManager();
        } catch (err) { toast(err.message, "error"); }
      });
    }

    if (els["storage-expand-all"]) {
      els["storage-expand-all"].addEventListener("click", () => {
        (currentStorageSummary?.documents || []).forEach(d => storageTreeExpandedMap.set(d.id, true));
        renderStorageTree(els["storage-search-input"]?.value || "");
      });
    }

    if (els["storage-collapse-all"]) {
      els["storage-collapse-all"].addEventListener("click", () => {
        storageTreeExpandedMap.clear();
        renderStorageTree(els["storage-search-input"]?.value || "");
      });
    }

    if (els["storage-search-input"]) {
      els["storage-search-input"].addEventListener("input", () => {
        renderStorageTree(els["storage-search-input"].value);
      });
    }

    if (els["storage-tree-container"]) {
      els["storage-tree-container"].addEventListener("click", async (e) => {
        const btn = e.target.closest("button[data-action]");
        if (!btn) return;
        e.stopPropagation();

        const action = btn.dataset.action;
        const docID = btn.dataset.id;
        const docTitle = btn.dataset.title;
        const sub = btn.dataset.sub;
        const isCAJ = btn.dataset.caj === "1"
          || Boolean(currentStorageSummary?.documents?.find(doc => doc.id === docID)?.isCAJ);

        if (action === "open-doc") {
          try {
            await hostCall("open-storage-folder", { kind: "document", documentID: docID });
          } catch (err) { toast(err.message, "error"); }
        } else if (action === "open-temp") {
          try {
            await hostCall("open-storage-folder", { kind: "temp" });
          } catch (err) { toast(err.message, "error"); }
        } else if (action === "open-babeldoc" || action === "clear-babeldoc") {
          const dir = btn.closest(".tree-root-group").dataset.dir;
          try {
            if (action === "open-babeldoc") await hostCall("open-babeldoc-dir", { dir });
            else await clearStorageEntry({ kind: "babeldoc", dir });
          } catch (err) { toast(err.message, "error"); }
        } else if (action === "open-edge") {
          try {
            await hostCall("open-storage-folder", { kind: "edge" });
          } catch (err) { toast(err.message, "error"); }
        } else if (action === "open-local-ocr") {
          try {
            await hostCall("open-storage-folder", { kind: "local-ocr" });
          } catch (err) { toast(err.message, "error"); }
        } else if (action === "clear-local-ocr") {
          try {
            await clearStorageEntry({ kind: "local-ocr", title: "本地图片识别模型与运行时" });
          } catch (err) { toast(err.message, "error"); }
        } else if (action === "open-runtime") {
          try {
            await hostCall("open-storage-folder", { kind: "runtime" });
          } catch (err) { toast(err.message, "error"); }
        } else if (action === "clean-runtime-cache") {
          try {
            const res = await hostCall("clear-storage-data", { target: "runtime-cache" });
            toast(`已清理运行时安装包与临时缓存${res.formatted && res.clearedBytes ? `，释放了 ${res.formatted}` : ""}`);
            refreshStorageManager();
          } catch (err) { toast(err.message, "error"); }
        } else if (action === "clean-temp") {
          try { await clearStorageEntry({ kind: "temp" }); } catch (err) { toast(err.message, "error"); }
        } else if (action === "clean-book-cache") {
          try { await clearStorageEntry({ kind: "book-cache" }); } catch (err) { toast(err.message, "error"); }
        } else if (action === "clear-doc") {
          const confirmMsg = isCAJ
            ? `确定清除文献《${docTitle || docID}》的全部插件缓存和字号设置吗？\n\n自动生成的 LitMTrans 阅读附件、译文 PDF 和对照 PDF 将移入 Zotero 回收站。原 CAJ 附件和导出到其他文件夹的文件不受影响。`
            : `确定清除文献《${docTitle || docID}》的所有解析、图片、译文、对话记录和字号设置吗？\n\n插件生成的译文 PDF 和对照 PDF 将移入 Zotero 回收站，原始 PDF 附件不会被修改。`;
          if (!window.confirm(confirmMsg)) return;
          try {
            const res = await hostCall("clear-storage-data", { target: "document", documentID: docID, category: "all" });
            if (res.isCurrentDoc && res.nextState) {
              setData(res.nextState);
            }
            toast(`已清除该文献的所有数据${res.formatted && res.clearedBytes ? `，释放 ${res.formatted}` : ""}`);
            refreshStorageManager();
          } catch (err) { toast(err.message, "error"); }
        } else if (action === "clear-sub") {
          const subNames = {
            images: "图片与排版素材",
            translation: "双语译文数据",
            chat: "对话与附件记录",
            cajSource: "CAJ 转换与阅读缓存",
            mineruResult: "原始解析结果",
            parserHistory: "历史解析与译文"
          };
          const label = subNames[sub] || sub;
          const confirmMsg = sub === "cajSource"
            ? `确定清空这篇文献的【CAJ 转换与阅读缓存】吗？\n\n自动生成的 LitMTrans 阅读附件也会一起移除；原 CAJ 附件、已导出的 PDF 和译文不会受影响。下次打开时会自动重建。`
            : sub === "mineruResult"
            ? `确定清空这篇文献的【原始解析结果】吗？\n\n清空后将释放该项占用的磁盘空间，且完全不影响当前已生成的排版与双语译文阅读效果。`
            : sub === "parserHistory"
            ? `确定删除这篇文献的历史解析与译文备份吗？\n\n当前正文、译文及Zotero中的PDF附件不受影响；删除后无法从这些备份找回旧版本。`
            : `确定清空这篇文献的【${label}】缓存吗？`;
          if (!window.confirm(confirmMsg)) return;
          try {
            const res = await hostCall("clear-storage-data", { target: "document", documentID: docID, category: sub });
            if (res.isCurrentDoc && res.nextState) {
              setData(res.nextState);
            }
            const released = res.formatted && res.clearedBytes ? `，释放 ${res.formatted}` : "";
            const readerNote = res.readerAttachmentRemoved ? "，并移除了自动阅读附件" : "";
            toast(`已清空文献的【${label}】数据${released}${readerNote}`);
            refreshStorageManager();
          } catch (err) { toast(err.message, "error"); }
        }
      });
    }
  }

  async function waitForHost() {
    for (let attempt = 0; attempt < 120; attempt++) {
      if (hostFunction()) {
        await startHost();
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    setStatus("LitMTrans未能正常启动，请关闭此标签页后重试", 0, "error");
    els["reconnect-host-button"].hidden = false;
  }

  document.addEventListener("DOMContentLoaded", () => {
    cacheElements();
    bindEvents();
    LitMTrans.DiagramViewer?.init?.();
    syncSplitHandleOrientation();
    window.addEventListener("resize", () => {
      syncWorkbenchViewport();
      syncSplitHandleOrientation();
      scheduleSourcePDFFit(true);
    });
    void waitForHost();
  }, { once: true });
  // Limit fitting to the pages scheduled by the reader.
  let activeFitPages = null;
  // This namespace invalidates incompatible browser-side fit caches.
  const fitCacheVersion = 'layout-fit-v68-maintitle-symmetry';
  // A narrow transition may back off without changing the shared body font.
  const ALLOW_INHERITED_BODY_FONT_BACKOFF = true;
  let bodyIterationInspectionRound = 0;

  // Retain the first collision for the optional layout inspection view.
  function isBodyIterationNode(node) {
    return Boolean(node && node.matches && node.matches(
      '.layout-flow-stream[data-style-kind="body_text"][data-flow-kind="text"]:not([data-body-inherited="1"])'
    ));
  }

  function bodyIterationNodes(nodes) {
    return (nodes || []).filter(isBodyIterationNode);
  }

  // Show fitting diagnostics only in the inspection view.
  function setDiagnosticTitle(node, text) {
    if (!node) return;
    node.title = document.body.classList.contains('layout-debug') ? (text || '') : '';
  }

  function publishCompactLayoutDebugLabels() {
    if (!document.body.classList.contains('layout-debug')) return;
    const names = { body_text: '正文', text: '段落', title: '标题', abstract: '摘要',
      ref_text: '参考文献', page_header: '页眉', page_footer: '页脚', page_number: '页码', page_footnote: '页脚', header: '页眉', footer: '页脚',
      image: '图片', image_body: '图片', chart: '图表', table: '表格', table_body: '表格',
      image_caption: '图注', table_caption: '表注', caption: '图表注', code: '代码' };
    for (const node of scopedNodes('.layout-flow-stream, .layout-block')) {
      const kind = node.dataset.bodyStyleInherited === '1' ? 'body_text' : node.dataset.flowKind === 'ref_text' ? 'ref_text' : node.dataset.styleKind || node.dataset.blockKind || 'text';
      const type = node.dataset.sidebarInfo === '1' ? '侧栏信息' : node.dataset.textRegion === 'author-contributions' ? '作者贡献' : node.dataset.textRegion === 'supporting-information' ? '支持信息' : node.classList.contains('layout-formula') ? '公式' : names[kind] || '段落';
      const metrics = measureTextBand(node);
      const scale = Number(node.dataset.layoutFontScale || 1) || 1;
      const fontPt = parseFloat(getComputedStyle(node).fontSize) / scale * .75;
      const fontText = metrics.hasText && Number.isFinite(fontPt) ? String(Number(fontPt.toFixed(1))) : '—';
      const occupancy = metrics.hasText && node.clientHeight > 0
        ? `${Math.round(Math.max(0, metrics.lastBottom) / node.clientHeight * 100)}%` : '—';
      node.dataset.debugLabel = `${type}，${fontText}，${occupancy}`;
      setDiagnosticTitle(node, `${node.dataset.debugLabel}（字号：pt；占用率：文字末行到框顶的高度／块高度）\n${node.dataset.bodyStyleInheritance || ''}\n${node.dataset.fitDebug || ''}`);
      alignImageOCRDebugBoxes(node);
    }
  }

  function alignImageOCRDebugBoxes(node) {
    const boxes = [...node.querySelectorAll('.layout-image-ocr-debug-box')];
    if (!boxes.length) return;
    const image = node.querySelector('img:not(.layout-image-cleaned)');
    const paint = () => {
      const boxW = node.clientWidth, boxH = node.clientHeight;
      const nw = image?.naturalWidth || 0, nh = image?.naturalHeight || 0;
      const scale = boxW > 0 && boxH > 0 && nw > 0 && nh > 0 ? Math.min(boxW / nw, boxH / nh) : 0;
      const dispW = scale ? nw * scale : boxW, dispH = scale ? nh * scale : boxH;
      const offsetX = scale ? (boxW - dispW) / 2 : 0, offsetY = scale ? (boxH - dispH) / 2 : 0;
      for (const boxNode of boxes) {
        let box;
        try { box = JSON.parse(boxNode.dataset.box || 'null'); } catch (_) { box = null; }
        if (!Array.isArray(box) || box.length !== 4) continue;
        boxNode.style.left = `${offsetX + box[0] * dispW}px`;
        boxNode.style.top = `${offsetY + box[1] * dispH}px`;
        boxNode.style.width = `${Math.max(2, (box[2] - box[0]) * dispW)}px`;
        boxNode.style.height = `${Math.max(2, (box[3] - box[1]) * dispH)}px`;
        if (boxNode.dataset.debugTitle) boxNode.title = boxNode.dataset.debugTitle;
      }
    };
    if (!image || image.complete) paint();
    else if (!node._litmtransOCRDebugWaiting) {
      node._litmtransOCRDebugWaiting = true;
      image.addEventListener('load', () => { node._litmtransOCRDebugWaiting = false; paint(); }, { once: true });
    }
  }

  function resetBodyIterationInspection(nodes) {
    for (const node of bodyIterationNodes(nodes)) {
      node.classList.remove('body-iteration-collision');
      node.dataset.bodyIterationCollisionRound = '';
      node.dataset.bodyIterationCollisionPhase = '';
      node.dataset.bodyIterationLastRound = '0';
    }
  }

  function beginBodyIterationProbe(nodes, phase) {
    const bodyNodes = bodyIterationNodes(nodes);
    if (!bodyNodes.length) return null;
    const round = ++bodyIterationInspectionRound;
    for (const node of bodyNodes) {
      node.dataset.bodyIterationLastRound = String(round);
    }
    return { round, phase };
  }

  function recordBodyIterationCollision(collision, probe) {
    if (!probe || !collision || !isBodyIterationNode(collision.source)) return;
    const source = collision.source;
    if (!source.dataset.bodyIterationCollisionRound) {
      source.dataset.bodyIterationCollisionRound = String(probe.round);
      source.dataset.bodyIterationCollisionPhase = probe.phase;
    }
    source.classList.add('body-iteration-collision');
  }

  function publishBodyIterationInspection(nodes) {
    const bodyNodes = bodyIterationNodes(nodes);
    const globalLimiter = bodyNodes.find((node) => node.dataset.bodyIterationCollisionRound);
    const globalLimiterRound = globalLimiter ? globalLimiter.dataset.bodyIterationCollisionRound : '';
    const globalLimiterPhase = globalLimiter ? globalLimiter.dataset.bodyIterationCollisionPhase : '';
    for (const node of bodyNodes) {
      const fontSize = layoutControlFontSize(node, 0);
      const lineRatio = parseFloat(node.style.lineHeight || node.dataset.lineRatio || '0') || 0;
      const collisionRound = node.dataset.bodyIterationCollisionRound;
      const lastRound = node.dataset.bodyIterationLastRound || '0';
      const globalText = globalLimiterRound
        ? `全文已收敛 R${lastRound} · 全局限制 R${globalLimiterRound}（${globalLimiterPhase || 'probe'}）`
        : `全文已收敛 R${lastRound} · 未发现碰撞`;
      const localText = collisionRound ? '当前框为限制源' : '当前框无碰撞';
      node.dataset.fitLabel = `正文迭代 · ${globalText} · ${localText} · 字号 ${fontSize.toFixed(2)}px · 行距 ${lineRatio.toFixed(3)}`;
      node.dataset.fitDebug = node.dataset.fitLabel;
      setDiagnosticTitle(node, node.dataset.fitLabel);
    }
  }

  function publishCachedBodyIterationInspection() {
    const nodes = Array.from(document.querySelectorAll(
      '.layout-flow-stream[data-style-kind="body_text"][data-flow-kind="text"]:not([data-body-inherited="1"])'
    ));
    const bodyNodes = bodyIterationNodes(nodes);
    const globalLimiter = bodyNodes.find((node) => node.dataset.bodyIterationCollisionRound);
    const globalText = globalLimiter
      ? `全文已收敛（完整缓存） · 全局限制 R${globalLimiter.dataset.bodyIterationCollisionRound || '?'}（${globalLimiter.dataset.bodyIterationCollisionPhase || 'probe'}）`
      : '全文已收敛（完整缓存）';
    for (const node of bodyNodes) {
      const fontSize = layoutControlFontSize(node, 0);
      const lineRatio = parseFloat(node.style.lineHeight || node.dataset.lineRatio || '0') || 0;
      const localText = node === globalLimiter ? '当前框为限制源' : '当前框无碰撞';
      const label = `正文迭代 · ${globalText} · ${localText} · 字号 ${fontSize.toFixed(2)}px · 行距 ${lineRatio.toFixed(3)}`;
      node.dataset.fitLabel = label;
      node.dataset.fitDebug = label;
      setDiagnosticTitle(node, label);
    }
  }

  function scopedNodes(selector) {
    const nodes = Array.from(document.querySelectorAll(selector));
    if (!activeFitPages) return nodes;
    return nodes.filter((node) => activeFitPages.has(node.closest('.layout-page-wrap')));
  }

  function fitCacheKey() {
    const fingerprint = document.body ? document.body.dataset.layoutCacheKey : '';
    const scope = document.body ? document.body.dataset.layoutCacheScope : '';
    if (!fingerprint || !scope) return '';
    return `${fitCacheVersion}:${scope}:${fingerprint}`;
  }

  function fitCacheNodes() {
    return Array.from(document.querySelectorAll('.layout-flow-stream, .layout-block'));
  }

  function restoreFitCache() {
    const key = fitCacheKey();
    if (!key) return false;
    try {
      const warm = window.__mineruInitialFitCache;
      const payload = warm && warm.key === key
        ? warm.payload
        : JSON.parse(localStorage.getItem(key) || 'null');
      const nodes = fitCacheNodes();
      if (!payload || payload.complete !== true || payload.count !== nodes.length || !Array.isArray(payload.styles)) return false;
      for (let index = 0; index < nodes.length; index += 1) {
        const value = payload.styles[index];
        if (!value) continue;
        const node = nodes[index];
        if (value.f) node.style.fontSize = value.f;
        if (value.l) node.style.lineHeight = value.l;
        if (value.a !== undefined) node.style.textAlign = value.a;
        if (value.o) node.dataset.originalLines = value.o;
        if (value.n === '1' && value.w) {
          node.style.width = value.w;
          node.style.whiteSpace = 'nowrap';
          node.dataset.shortTitleNoWrap = '1';
        }
      }
      const inspection = payload.bodyInspection || {};
      const cachedRound = String(inspection.lastRound || '0');
      for (const node of bodyIterationNodes(nodes)) node.dataset.bodyIterationLastRound = cachedRound;
      const limiterIndex = Number(inspection.limiterIndex);
      const limiter = Number.isInteger(limiterIndex) ? nodes[limiterIndex] : null;
      if (isBodyIterationNode(limiter)) {
        limiter.dataset.bodyIterationCollisionRound = String(inspection.limiterRound || '?');
        limiter.dataset.bodyIterationCollisionPhase = String(inspection.limiterPhase || 'probe');
        limiter.classList.add('body-iteration-collision');
      }
      document.body.dataset.layoutFitCached = '1';
      publishCachedBodyIterationInspection();
      return true;
    } catch (_error) {
      return false;
    }
  }

  function saveFitCache() {
    const key = fitCacheKey();
    if (!key) return;
    try {
      const nodes = fitCacheNodes();
      const styles = nodes.map((node) => ({
        f: node.style.fontSize || '',
        l: node.style.lineHeight || '',
        a: node.style.textAlign || '',
        o: node.dataset.originalLines || '',
        n: node.dataset.shortTitleNoWrap === '1' ? '1' : '',
        w: node.dataset.shortTitleNoWrap === '1' ? (node.style.width || '') : '',
      }));
      const bodyNodes = bodyIterationNodes(nodes);
      const limiter = bodyNodes.find((node) => node.dataset.bodyIterationCollisionRound);
      const bodyInspection = {
        lastRound: Math.max(0, ...bodyNodes.map((node) => Number(node.dataset.bodyIterationLastRound || 0))),
        limiterIndex: limiter ? nodes.indexOf(limiter) : -1,
        limiterRound: limiter ? String(limiter.dataset.bodyIterationCollisionRound || '') : '',
        limiterPhase: limiter ? String(limiter.dataset.bodyIterationCollisionPhase || '') : '',
      };
      const scope = document.body ? document.body.dataset.layoutCacheScope : '';
      const stalePrefix = scope ? `${fitCacheVersion}:${scope}:` : '';
      if (stalePrefix) {
        const staleKeys = [];
        for (let index = 0; index < localStorage.length; index += 1) {
          const candidate = localStorage.key(index) || '';
          if (candidate !== key && candidate.startsWith(stalePrefix)) staleKeys.push(candidate);
        }
        for (const staleKey of staleKeys) localStorage.removeItem(staleKey);
      }
      localStorage.setItem(key, JSON.stringify({ complete: true, count: nodes.length, styles, bodyInspection }));
    } catch (_error) {
      // localStorage may be unavailable for file URLs or over quota.
    }
  }

  function singleLineTextInkBand(node, context) {
    const hostRect = node.getBoundingClientRect();
    const height = parseFloat(getComputedStyle(node).height);
    if (!(height > 0 && hostRect.height > 0)) return null;
    const scaleY = hostRect.height / height;
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    let top = Infinity;
    let bottom = -Infinity;
    let text;
    while ((text = walker.nextNode())) {
      if (!text.textContent.trim()) continue;
      const parent = text.parentElement;
      if (parent.closest('.layout-line-debug-box, .layout-collision-debug-layer, [aria-hidden="true"]')) continue;
      const style = getComputedStyle(parent);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      context.textBaseline = 'alphabetic';
      const metrics = context.measureText(text.textContent);
      if (!Number.isFinite(metrics.actualBoundingBoxAscent) || !Number.isFinite(metrics.actualBoundingBoxDescent)) return null;
      // Range 包含字体度量留白；用真实基线与 Canvas 墨迹范围定位笔画上下缘。
      const marker = document.createElement('span');
      marker.style.cssText = 'display:inline-block;width:0;height:0;margin:0;padding:0;border:0;vertical-align:baseline;';
      parent.insertBefore(marker, text);
      const baseline = (marker.getBoundingClientRect().top - hostRect.top) / scaleY;
      marker.remove();
      top = Math.min(top, baseline - metrics.actualBoundingBoxAscent);
      bottom = Math.max(bottom, baseline + metrics.actualBoundingBoxDescent);
    }
    return Number.isFinite(top) && bottom > top ? { top, bottom, height } : null;
  }

  function fitSingleLineTextInk(pages) {
    const selector = '.layout-flow-stream.debug-text[data-style-kind="text"][data-flow-kind="text"][data-original-lines="single"]';
    const context = document.createElement('canvas').getContext('2d');
    if (!context) return;
    for (const page of pages || []) {
      if (page.closest('#source-layout')) continue;
      for (const node of page.querySelectorAll(selector)) {
        if (node.dataset.textFontBeforeReduction !== undefined) continue;
        if (node.matches('.from-list, .toc-stream, [data-body-inherited="1"], [data-body-style-inherited="1"]')
            || node.dataset.textRegion) continue;
        const paragraphs = node.querySelectorAll(':scope > .flow-para');
        // 仅处理可按单行字形测量的文本；公式及显式换行保留原有行为。
        if (paragraphs.length !== 1 || node.querySelector('br, img, svg, canvas, table, .katex, mjx-container')) continue;
        const paragraph = paragraphs[0];
        const original = { fontSize: node.style.fontSize, lineHeight: node.style.lineHeight, top: paragraph.style.top };
        let fontSize = parseFloat(getComputedStyle(node).fontSize);
        if (!(fontSize > 0)) continue;
        node.style.lineHeight = '1';
        paragraph.style.top = '0px';
        let band = singleLineTextInkBand(node, context);
        for (let attempt = 0; band && band.bottom - band.top > band.height + .01 && attempt < 3; attempt++) {
          fontSize *= Math.max(.01, band.height - .01) / (band.bottom - band.top);
          node.style.fontSize = `${fontSize.toFixed(3)}px`;
          band = singleLineTextInkBand(node, context);
        }
        if (!band || band.bottom - band.top > band.height + .01) {
          node.style.fontSize = original.fontSize;
          node.style.lineHeight = original.lineHeight;
          paragraph.style.top = original.top;
          continue;
        }
        // 只向上贴齐墨迹，字号只缩不放；不改变单行借宽与水平居中规则。
        paragraph.style.top = `${(-band.top).toFixed(3)}px`;
      }
    }
  }

  function measureTextBand(el) {
    const hostRect = el.getBoundingClientRect();
    const scaleY = hostRect.height > 0 && el.offsetHeight > 0 ? hostRect.height / el.offsetHeight : 1;
    const walker = document.createTreeWalker(
      el,
      NodeFilter.SHOW_TEXT,
      {
        acceptNode(node) {
          if (!node.textContent || !node.textContent.trim()) return NodeFilter.FILTER_REJECT;
          const parent = node.parentElement;
          if (!parent) return NodeFilter.FILTER_REJECT;
          if (parent.closest(
            '.mjx-assistive-mml, .katex-mathml, .layout-line-debug-box, .layout-collision-debug-layer'
          )) return NodeFilter.FILTER_REJECT;
          // KaTeX marks its visible HTML glyph tree aria-hidden because the
          // sibling MathML tree owns accessibility. Reject ordinary hidden
          // UI text, but keep that visible glyph tree measurable.
          if (parent.closest('[aria-hidden="true"]') && !parent.closest('.katex-html')) {
            return NodeFilter.FILTER_REJECT;
          }
          const style = getComputedStyle(parent);
          return style.display !== 'none' && style.visibility !== 'hidden'
            ? NodeFilter.FILTER_ACCEPT
            : NodeFilter.FILTER_REJECT;
        }
      }
    );
    const range = document.createRange();
    let firstTop = null;
    let lastBottom = 0;
    let hasText = false;
    let node;
    while ((node = walker.nextNode())) {
      range.selectNodeContents(node);
      const rects = Array.from(range.getClientRects()).filter((rect) => rect.width > 0.5 && rect.height > 0.5);
      for (const rect of rects) {
        const top = (rect.top - hostRect.top) / scaleY;
        const bottom = (rect.bottom - hostRect.top) / scaleY;
        if (firstTop === null || top < firstTop) firstTop = top;
        if (bottom > lastBottom) lastBottom = bottom;
        hasText = true;
      }
    }
    return {
      hasText,
      firstTop: firstTop ?? 0,
      lastBottom,
    };
  }

  // Layout fitting uses source PDF coordinates. The reader composes the page
  // at a canonical width of 920px, so DOM offsets and Range rectangles are
  // larger by this factor. Convert
  // all collision geometry back to source-page units before applying the
  // original fitter's fixed 1px/1.5px tolerances.
  function layoutPageCoordinateScale(page) {
    const sourceWidth = Number(page?.dataset?.sourceWidth || 0);
    const renderedWidth = Number(page?.offsetWidth || 0);
    return sourceWidth > 0 && renderedWidth > 0
      ? renderedWidth / sourceWidth
      : 1;
  }

  function layoutPageSourceSize(page) {
    const coordinateScale = layoutPageCoordinateScale(page);
    const sourceWidth = Number(page?.dataset?.sourceWidth || 0);
    const sourceHeight = Number(page?.dataset?.sourceHeight || 0);
    return {
      width: sourceWidth > 0 ? sourceWidth : Number(page?.offsetWidth || 0) / coordinateScale,
      height: sourceHeight > 0 ? sourceHeight : Number(page?.offsetHeight || 0) / coordinateScale,
    };
  }

  function textRectsInPage(el) {
    const page = el.closest('.layout-page');
    if (!page) return [];
    const pageRect = page.getBoundingClientRect();
    const scaleX = page.offsetWidth > 0 ? pageRect.width / page.offsetWidth : 1;
    const scaleY = page.offsetHeight > 0 ? pageRect.height / page.offsetHeight : 1;
    const coordinateScale = layoutPageCoordinateScale(page);
    const walker = document.createTreeWalker(
      el,
      NodeFilter.SHOW_TEXT,
      {
        acceptNode(node) {
          if (!node.textContent || !node.textContent.trim()) return NodeFilter.FILTER_REJECT;
          const parent = node.parentElement;
          if (!parent) return NodeFilter.FILTER_REJECT;
          if (parent.closest(
            '.mjx-assistive-mml, .katex-mathml, .layout-line-debug-box, .layout-collision-debug-layer'
          )) return NodeFilter.FILTER_REJECT;
          if (parent.closest('[aria-hidden="true"]') && !parent.closest('.katex-html')) {
            return NodeFilter.FILTER_REJECT;
          }
          const style = getComputedStyle(parent);
          return style.display !== 'none' && style.visibility !== 'hidden'
            ? NodeFilter.FILTER_ACCEPT
            : NodeFilter.FILTER_REJECT;
        }
      }
    );
    const range = document.createRange();
    const rects = [];
    let node;
    while ((node = walker.nextNode())) {
      range.selectNodeContents(node);
      for (const rect of Array.from(range.getClientRects())) {
        if (rect.width <= 0.5 || rect.height <= 0.5) continue;
        rects.push({
          left: (rect.left - pageRect.left) / scaleX / coordinateScale,
          top: (rect.top - pageRect.top) / scaleY / coordinateScale,
          right: (rect.right - pageRect.left) / scaleX / coordinateScale,
          bottom: (rect.bottom - pageRect.top) / scaleY / coordinateScale,
        });
      }
    }
    return rects;
  }

  function viewportRectInPage(page, rect) {
    const pageRect = page.getBoundingClientRect();
    const scaleX = page.offsetWidth > 0 ? pageRect.width / page.offsetWidth : 1;
    const scaleY = page.offsetHeight > 0 ? pageRect.height / page.offsetHeight : 1;
    const coordinateScale = layoutPageCoordinateScale(page);
    return {
      left: (rect.left - pageRect.left) / scaleX / coordinateScale,
      top: (rect.top - pageRect.top) / scaleY / coordinateScale,
      right: (rect.right - pageRect.left) / scaleX / coordinateScale,
      bottom: (rect.bottom - pageRect.top) / scaleY / coordinateScale,
    };
  }

  // 正文专用的内容几何：文字取每个可见行的 Range rect；公式取 MathJax
  // 完成排版后的容器；图片和表格取实际元素的渲染矩形。没有可测内容时回退到块框。
  function renderedContentRectsInPage(el) {
    const page = el && el.closest ? el.closest('.layout-page') : null;
    if (!page) return [];
    const rects = textRectsInPage(el);
    const visualNodes = el.querySelectorAll
      ? el.querySelectorAll('mjx-container, img, table, svg, canvas')
      : [];
    const seen = new Set();
    for (const node of visualNodes) {
      if (!node || seen.has(node)) continue;
      seen.add(node);
      const style = getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      const rect = node.getBoundingClientRect();
      if (rect.width <= 0.5 || rect.height <= 0.5) continue;
      rects.push(viewportRectInPage(page, rect));
    }
    return rects.length ? rects : [elementBoxInPage(el)];
  }

  function elementBoxInPage(el) {
    const page = el.closest('.layout-page');
    const coordinateScale = layoutPageCoordinateScale(page);
    return {
      left: el.offsetLeft / coordinateScale,
      top: el.offsetTop / coordinateScale,
      right: (el.offsetLeft + el.offsetWidth) / coordinateScale,
      bottom: (el.offsetTop + el.offsetHeight) / coordinateScale,
    };
  }

  function singleLineTextExceedsPage(node, tolerance = 1.5) {
    const page = node.closest('.layout-page');
    if (!page) return false;
    const pageWidth = layoutPageSourceSize(page).width;
    if (pageWidth <= 0) return false;
    const textRects = textRectsInPage(node);
    if (!textRects.length) return false;
    return textRects.some((rect) => rect.left < -tolerance || rect.right > pageWidth + tolerance);
  }

  function demoteFalseSingleLineText(pages = null) {
    const selector = [
      '.layout-flow-stream.debug-text[data-flow-kind="text"][data-original-lines="single"]',
      '.layout-block.type-text[data-original-lines="single"]',
    ].join(', ');
    const nodes = Array.isArray(pages)
      ? pages.flatMap(page => [...page.querySelectorAll(selector)])
      : scopedNodes(selector);
    for (const node of nodes) {
      if (!singleLineTextExceedsPage(node)) continue;
      node.dataset.originalLines = 'multi';
      node.dataset.singleLineAlign = 'left';
      node.dataset.fitLabel = node.dataset.fitLabel || 'DEMOTED single->multi';
      node.dataset.fitDebug = [
        'single line exceeded page bounds',
        `self=${blockDebugName(node)}`,
      ].join(' ');
      setDiagnosticTitle(node, node.dataset.fitDebug);
    }
  }

  function rectsOverlap(a, b, padding) {
    return a.left < b.right - padding &&
      a.right > b.left + padding &&
      a.top < b.bottom - padding &&
      a.bottom > b.top + padding;
  }

  // Conservative broad-phase envelope for rendered text rectangles. All
  // candidates still reach the exact per-rectangle test below, so this can
  // only avoid unnecessary work; it cannot hide a real glyph collision.
  function rectUnion(rects) {
    if (!rects || !rects.length) return null;
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    for (const rect of rects) {
      if (!rect) continue;
      left = Math.min(left, rect.left);
      top = Math.min(top, rect.top);
      right = Math.max(right, rect.right);
      bottom = Math.max(bottom, rect.bottom);
    }
    return Number.isFinite(left) ? { left, top, right, bottom } : null;
  }

  function horizontalBoxesOverlap(a, b, padding = 0) {
    return a.left < b.right - padding && a.right > b.left + padding;
  }

  function blockDebugName(el) {
    if (!el) return 'unknown';
    const role = el.dataset.styleKind || el.dataset.flowKind || '';
    const classes = Array.from(el.classList || []).filter((name) => (
      name.startsWith('debug-') || name.startsWith('type-') || name === 'from-list' || name === 'refs'
    ));
    const box = elementBoxInPage(el);
    const text = (el.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 42);
    return [
      role || 'block',
      classes.join('.'),
      `@${Math.round(box.left)},${Math.round(box.top)},${Math.round(box.right - box.left)}x${Math.round(box.bottom - box.top)}`,
      text
    ].filter(Boolean).join(' ');
  }

  function textCollisionDetails(nodes, options = {}) {
    const nodeSet = new Set(nodes);
    // 仅在本次只读检测内复用块框，下一轮调字号或行距后重新测量。
    const pageBlocks = new Map();
    const renderedRectCache = new Map();
    const includeGroupPeers = Boolean(options.includeGroupPeers);
    const ignoreTopOverflow = Boolean(options.ignoreTopOverflow);
    const checkAllTextForCollisions = Boolean(options.checkAllTextForCollisions);
    const avoidPageOverflow = Boolean(options.avoidPageOverflow);
    const bodyColumnIndependentFit = Boolean(options.bodyColumnIndependentFit);
    for (const node of nodes) {
      const page = node.closest('.layout-page');
      if (!page) continue;
      const own = elementBoxInPage(node);
      const sharedEdgeTolerance = Number.isFinite(options.sharedEdgeTolerance)
        ? options.sharedEdgeTolerance
        : 0;
      const sharedHorizontalEdgeTolerance = Number.isFinite(options.sharedHorizontalEdgeTolerance)
        ? options.sharedHorizontalEdgeTolerance
        : 0;
      const ignoreNodeTopOverflow = ignoreTopOverflow || (
        Boolean(options.ignoreBodyTopOverflow) && node.dataset.styleKind === 'body_text'
      );
      const sourceIsBodyText = node.dataset.styleKind === 'body_text';
      // 每个文本源都逐行检测自身实际文字。区别仅在障碍物：正文迭代以实际
      // 内容为障碍；其它文本迭代以布局边框为障碍。
      const allSourceRects = textRectsInPage(node);
      if (options.boundNodeBox) {
        // 使用与文字相同的小数坐标，避免 offset 取整把贴框文字误判为越界。
        const bounds = isPaddlePageFurniture(node)
          ? viewportRectInPage(page, node.getBoundingClientRect()) : own;
        // Gecko 小字号的 Range 字体度量与 KaTeX 标号可高出行框，不能据此在起始字号终止迭代。
        const topTolerance = isPaddlePageFurniture(node) ? 1.5 : .01;
        const rect = allSourceRects.find(rect => rect.left < bounds.left - .01 || rect.top < bounds.top - topTolerance
          || rect.right > bounds.right + .01 || rect.bottom > bounds.bottom + .01);
        if (rect) return { source: node, blocker: null, rect, sourceName: blockDebugName(node), blockerName: 'block-boundary' };
      }
      if (options.boundNodeBottom && node.dataset.styleKind !== 'body_text' && node.dataset.bodyStyleInherited !== '1'
          && (isOrdinaryMultilineText(node) || node.dataset.textRegion)
          && allSourceRects.some(rect => rect.bottom > own.bottom + .01)) {
        return { source: node, blocker: null, rect: allSourceRects.find(rect => rect.bottom > own.bottom + .01),
          sourceName: blockDebugName(node), blockerName: 'block-bottom' };
      }
      const sourceRects = allSourceRects.filter((rect) => {
        return checkAllTextForCollisions || rect.bottom > own.bottom + 1 ||
          (!ignoreNodeTopOverflow && rect.top < own.top - 1) ||
          rect.left < own.left - 1 ||
          rect.right > own.right + 1;
      });
      if (!sourceRects.length) continue;
      if (!pageBlocks.has(page)) {
        pageBlocks.set(page, Array.from(page.querySelectorAll('.layout-flow-stream, .layout-block'))
          .filter(element => includeGroupPeers || !nodeSet.has(element))
          .map(element => ({ element, box: element === node ? own : elementBoxInPage(element) })));
      }
      const barriers = [];
      for (const { element, box } of pageBlocks.get(page)) {
        if (element === node) continue;
        // 先按原始框筛掉独立的邻栏，再测量同列障碍物的实际内容。
        if (bodyColumnIndependentFit && sourceIsBodyText && !horizontalBoxesOverlap(own, box, 1.5)) continue;
        let contentGeometry;
        if (options.bodyTextCollisionGeometry && sourceIsBodyText) {
          contentGeometry = renderedRectCache.get(element);
          if (!contentGeometry) {
            const rects = renderedContentRectsInPage(element);
            contentGeometry = { rects, bounds: rectUnion(rects) || box };
            renderedRectCache.set(element, contentGeometry);
          }
        } else {
          contentGeometry = { rects: [box], bounds: box };
        }
        barriers.push({ element, box, contentRects: contentGeometry.rects, contentBounds: contentGeometry.bounds });
      }
      const pageSize = avoidPageOverflow && layoutPageSourceSize(page);
      for (const rect of sourceRects) {
        if (avoidPageOverflow && (
          rect.left < -1.5 || rect.top < -1.5 ||
          rect.right > pageSize.width + 1.5 || rect.bottom > pageSize.height + 1.5
        )) {
          return {
            source: node,
            blocker: null,
            rect,
            sourceName: blockDebugName(node),
            blockerName: 'page-boundary',
          };
        }
        const hit = barriers.find((barrier) => {
          if (!rectsOverlap(rect, barrier.contentBounds, 1.5)) return false;
          const contentHit = barrier.contentRects.some((contentRect) => rectsOverlap(rect, contentRect, 1.5));
          if (!contentHit) return false;
          // Adjacent source bboxes can overlap by a rounding pixel. Ignore only
          // that upper shared edge for body text; horizontal and lower-edge
          // collisions from the same first line are still enforced.
          if (ignoreNodeTopOverflow && rect.top < own.top && barrier.box.bottom <= own.top + 1.5) {
            return false;
          }
          // Inline math and justified CJK glyphs can overhang a column edge by
          // a few pixels even though the line box itself remains in-column.
          // Treat only a shallow overhang across an exactly shared vertical
          // edge as optical ink; any deeper intrusion remains a collision.
          const sharesRightEdge = Math.abs(own.right - barrier.box.left) <= 1.5;
          const sharesLeftEdge = Math.abs(own.left - barrier.box.right) <= 1.5;
          if (sharedEdgeTolerance > 0 && (
            (sharesRightEdge && rect.right <= own.right + sharedEdgeTolerance) ||
            (sharesLeftEdge && rect.left >= own.left - sharedEdgeTolerance)
          )) {
            return false;
          }
          const sharesBottomEdge = Math.abs(own.bottom - barrier.box.top) <= 1.5;
          const sharesTopEdge = Math.abs(own.top - barrier.box.bottom) <= 1.5;
          if (sharedHorizontalEdgeTolerance > 0 && (
            (sharesBottomEdge && rect.bottom <= own.bottom + sharedHorizontalEdgeTolerance) ||
            (sharesTopEdge && rect.top >= own.top - sharedHorizontalEdgeTolerance)
          )) {
            return false;
          }
          return true;
        });
        if (hit) {
          return {
            source: node,
            blocker: hit.element,
            rect,
            sourceName: blockDebugName(node),
            blockerName: blockDebugName(hit.element),
          };
        }
      }
    }
    return null;
  }

  function applyGroup(nodes, fontSize, lineRatio) {
    for (const node of nodes) {
      if (!node || !node.style) continue;
      const coordinateScale = Number(node.dataset.layoutFontScale || 1);
      node.style.fontSize = `${(fontSize * coordinateScale).toFixed(2)}px`;
      node.style.lineHeight = lineRatio.toFixed(3);
    }
  }

  function layoutControlFontSize(node, fallback = 8) {
    const rendered = parseFloat(node?.style?.fontSize || '');
    const coordinateScale = Number(node?.dataset?.layoutFontScale || 1);
    return Number.isFinite(rendered) && rendered > 0
      ? rendered / Math.max(.0001, coordinateScale)
      : (parseFloat(node?.dataset?.baseFont || String(fallback)) || fallback);
  }

  function measureGroup(nodes) {
    let overflow = false;
    let allReachedBand = true;
    let maxBottomGap = 0;
    let details = [];
    for (const node of nodes) {
      if (!node || !node.style) continue;
      const pageHeight = parseFloat(node.dataset.pageHeight || "792");
      const fitBandRatio = parseFloat(node.dataset.fitBandRatio || "");
      const band = Number.isFinite(fitBandRatio)
        ? Math.max(1.0, node.clientHeight * fitBandRatio)
        : pageHeight * 0.02;
      const metrics = measureTextBand(node);
      const coordinateScale = layoutPageCoordinateScale(node.closest('.layout-page'));
      const overflowTolerance = 1.5 * coordinateScale;
      const bottomGap = Math.max(0, node.clientHeight - metrics.lastBottom);
      const overflowAmount = Math.max(
        0,
        metrics.lastBottom - node.clientHeight - overflowTolerance,
        node.dataset.styleKind === 'body_text' ? 0 : -metrics.firstTop - overflowTolerance
      );
      maxBottomGap = Math.max(maxBottomGap, bottomGap);
      if (overflowAmount > 0.5) {
        overflow = true;
      }
      if (!metrics.hasText || bottomGap > band) {
        allReachedBand = false;
      }
      details.push({
        node,
        hasText: metrics.hasText,
        bottomGap,
        band,
        overflowAmount,
        reachedBand: metrics.hasText && bottomGap <= band,
      });
    }
    return { overflow, allReachedBand, maxBottomGap, details };
  }

  function measureAt(nodes, fontSize, lineRatio) {
    applyGroup(nodes, fontSize, lineRatio);
    return measureGroup(nodes);
  }

  function wouldCollideWithBlocks(nodes, options) {
    if (!options.avoidBlockOverlap) return false;
    return Boolean(textCollisionDetails(nodes, options));
  }

  function clearFitMarks(nodes) {
    for (const node of nodes) {
      if (!node || !node.classList) continue;
      node.classList.remove('fit-limiter');
      node.classList.remove('fit-blocker');
      node.dataset.fitLabel = '';
      node.dataset.fitDebug = '';
      setDiagnosticTitle(node, '');
    }
  }

  function ensureCollisionDebugLayer(page) {
    let layer = page.querySelector(':scope > .layout-collision-debug-layer');
    if (layer) return layer;
    layer = document.createElement('div');
    layer.className = 'layout-collision-debug-layer';
    layer.setAttribute('aria-hidden', 'true');
    page.appendChild(layer);
    return layer;
  }

  function clearCollisionDebugLayer(page) {
    const layer = page && page.querySelector(':scope > .layout-collision-debug-layer');
    if (layer) layer.replaceChildren();
  }

  function clearAllCollisionDebugLayers() {
    for (const page of document.querySelectorAll('.layout-page')) {
      clearCollisionDebugLayer(page);
    }
  }

  function drawCollisionDebug(collision) {
    if (!collision || !collision.source || !collision.blocker) return;
    if (!document.body.classList.contains('layout-debug')) return;
    const page = collision.source.closest('.layout-page');
    if (!page) return;
    const layer = ensureCollisionDebugLayer(page);
    const rect = collision.rect;
    const blockerBox = elementBoxInPage(collision.blocker);
    const sourceBox = elementBoxInPage(collision.source);
    const coordinateScale = layoutPageCoordinateScale(page);
    const hitBox = document.createElement('div');
    hitBox.className = 'layout-collision-debug-box';
    hitBox.dataset.debugLabel = 'TEXT HIT';
    hitBox.style.left = `${(rect.left * coordinateScale).toFixed(2)}px`;
    hitBox.style.top = `${(rect.top * coordinateScale).toFixed(2)}px`;
    hitBox.style.width = `${Math.max(1, (rect.right - rect.left) * coordinateScale).toFixed(2)}px`;
    hitBox.style.height = `${Math.max(1, (rect.bottom - rect.top) * coordinateScale).toFixed(2)}px`;
    hitBox.title = `text overflow hit blocker\nsource=${collision.sourceName}\nblocker=${collision.blockerName}`;
    layer.appendChild(hitBox);
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.classList.add('layout-collision-debug-line');
    svg.setAttribute('viewBox', `0 0 ${Math.max(1, page.offsetWidth)} ${Math.max(1, page.offsetHeight)}`);
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    line.setAttribute('x1', (((sourceBox.left + sourceBox.right) / 2) * coordinateScale).toFixed(2));
    line.setAttribute('y1', (((sourceBox.top + sourceBox.bottom) / 2) * coordinateScale).toFixed(2));
    line.setAttribute('x2', (((blockerBox.left + blockerBox.right) / 2) * coordinateScale).toFixed(2));
    line.setAttribute('y2', (((blockerBox.top + blockerBox.bottom) / 2) * coordinateScale).toFixed(2));
    line.setAttribute('stroke', 'rgba(185, 28, 28, 0.95)');
    line.setAttribute('stroke-width', '2');
    line.setAttribute('stroke-dasharray', '5 3');
    svg.appendChild(line);
    layer.appendChild(svg);
  }

  function markLimiter(nodes, fontSize, lineRatio, options, stopReason) {
    const finalState = measureAt(nodes, fontSize, lineRatio);
    const collision = options.avoidBlockOverlap ? textCollisionDetails(nodes, options) : null;
    const nextFontState = fontSize + options.step <= options.maxFont
      ? measureAt(nodes, fontSize + options.step, lineRatio)
      : null;
    const nextLineState = lineRatio + options.lineStep <= options.maxLineRatio
      ? measureAt(nodes, fontSize, lineRatio + options.lineStep)
      : null;
    applyGroup(nodes, fontSize, lineRatio);
    const fontLimiters = new Set(
      (nextFontState?.details || [])
        .filter((detail) => detail.overflowAmount > 0.5)
        .map((detail) => detail.node)
    );
    const lineLimiters = new Set(
      (nextLineState?.details || [])
        .filter((detail) => detail.overflowAmount > 0.5)
        .map((detail) => detail.node)
    );
    const candidates = finalState.details
      .slice()
      .sort((a, b) => {
        const aNextOverflow = (fontLimiters.has(a.node) ? 1 : 0) + (lineLimiters.has(a.node) ? 1 : 0);
        const bNextOverflow = (fontLimiters.has(b.node) ? 1 : 0) + (lineLimiters.has(b.node) ? 1 : 0);
        if (aNextOverflow !== bNextOverflow) return bNextOverflow - aNextOverflow;
        return a.bottomGap - b.bottomGap;
      });
    const limiter = candidates.find((detail) => fontLimiters.has(detail.node) || lineLimiters.has(detail.node))
      || (collision ? candidates.find((detail) => detail.node === collision.source) : null)
      || candidates.find((detail) => !detail.reachedBand)
      || candidates[0];
    for (const detail of finalState.details) {
      const gap = detail.bottomGap.toFixed(1);
      const band = detail.band.toFixed(1);
      const overflow = detail.overflowAmount.toFixed(1);
      const isLimiter = limiter && detail.node === limiter.node;
      if (detail.node.classList) detail.node.classList.toggle('fit-limiter', isLimiter);
      const labelPrefix = options.labelPrefix || 'LIMIT';
      const labelReason = collision && isLimiter ? `${labelPrefix} ${stopReason} hit` : `${labelPrefix} ${stopReason} gap ${gap}`;
      detail.node.dataset.fitLabel = (isLimiter || options.markAll) ? labelReason : '';
      detail.node.dataset.fitDebug = [
        `font=${fontSize.toFixed(2)}`,
        `line=${lineRatio.toFixed(3)}`,
        `gap=${gap}`,
        `band=${band}`,
        `overflow=${overflow}`,
        `stop=${stopReason}`,
        `self=${blockDebugName(detail.node)}`,
        collision ? `collisionSource=${collision.sourceName}` : '',
        collision ? `collisionBlocker=${collision.blockerName}` : '',
        `nextFontOverflow=${nextFontState ? fontLimiters.has(detail.node) : 'max'}`,
        `nextLineOverflow=${nextLineState ? lineLimiters.has(detail.node) : 'max'}`
      ].filter(Boolean).join(' ');
      setDiagnosticTitle(detail.node, detail.node.dataset.fitDebug);
    }
    if (collision && collision.blocker && document.body.classList.contains('layout-debug')) {
      collision.blocker.classList.add('fit-blocker');
      collision.blocker.dataset.fitLabel = 'BLOCKER';
      collision.blocker.dataset.fitDebug = [
        'collision blocker',
        `source=${collision.sourceName}`,
        `blocker=${collision.blockerName}`,
      ].join(' ');
      setDiagnosticTitle(collision.blocker, collision.blocker.dataset.fitDebug);
      drawCollisionDebug(collision);
    }
  }

  function tuneGroup(selector, options) {
    const nodes = scopedNodes(selector);
    if (!nodes.length) return;
    tuneNodes(nodes, options);
    if (options.continueUnderfilledNodes) {
      continueUnderfilledNodes(nodes, options);
    }
  }

  // Short single-column transitions inherit the shared body font, then back
  // off locally during the final collision audit if necessary.
  function syncInheritedBodyFontToBodyGroup() {
    const bodyNodes = scopedNodes(
      '.layout-flow-stream[data-style-kind="body_text"][data-flow-kind="text"]:not([data-body-inherited="1"])'
    );
    const inheritedNodes = scopedNodes(
      '.layout-flow-stream[data-style-kind="body_text"][data-flow-kind="text"][data-body-inherited="1"]'
    );
    if (!bodyNodes.length || !inheritedNodes.length) return;
    const fontSize = Math.min(...bodyNodes
      .map((node) => layoutControlFontSize(node, 0))
      .filter((value) => Number.isFinite(value) && value > 0));
    if (!Number.isFinite(fontSize) || fontSize <= 0) return;
    for (const node of inheritedNodes) {
      const minLineRatio = node.dataset.equationDense === '1' ? 1.02 : 1.1;
      const page = node.closest?.('.layout-page');
      const donor = (page && (
        bodyNodes.find((body) => body.closest?.('.layout-page') === page && !body.classList?.contains('equation-dense'))
        || bodyNodes.find((body) => body.closest?.('.layout-page') === page)
      )) || bodyNodes.find((body) => !body.classList?.contains('equation-dense')) || bodyNodes[0];
      const donorRatio = parseFloat(donor?.style?.lineHeight || donor?.dataset?.lineRatio || '');
      const fallbackRatio = parseFloat(node.style.lineHeight || node.dataset.lineRatio || '1.1') || 1.1;
      const lineRatio = Math.max(minLineRatio, Number.isFinite(donorRatio) && donorRatio > 0 ? donorRatio : fallbackRatio);
      applyGroup([node], fontSize, lineRatio);
    }
  }

  function tuneEach(selector, options) {
    const nodes = scopedNodes(selector);
    for (const node of nodes) {
      const nodeOptions = typeof options.minLineRatio === 'function'
        ? { ...options, minLineRatio: options.minLineRatio(node) } : options;
      const result = tuneNodes([node], nodeOptions);
      options.onFitted?.(node, result);
    }
  }

  function isPaddlePageFurniture(node) {
    return node.dataset.parseProvider === 'paddle'
      && node.matches('.type-page_header, .type-header, .type-page_footer, .type-footer, .type-page_footnote, .type-footnote, .type-page_number');
  }

  function pageFurnitureMinLineRatio(node) {
    // Paddle 的页边文字框贴近字形，双倍行高会占去字号增长空间。
    return isPaddlePageFurniture(node) ? 1.4 : 2;
  }

  function isOrdinaryMultilineText(node) {
    return node.matches('.layout-flow-stream.debug-text[data-flow-kind="text"][data-original-lines="multi"], .layout-block.type-text[data-original-lines="multi"], .layout-block.type-abstract')
      && !node.matches('.layout-title, .layout-caption')
      && node.dataset.styleKind !== 'body_text'
      && node.dataset.blockKind !== 'body_text'
      && node.dataset.bodyStyleInherited !== '1';
  }

  function proseFitMinLineRatio(node) {
    // 独立摘要与普通多行文本先保留行距；交叉命中的正文、列表仍沿用原规则。
    return node.dataset.fromList !== '1' && node.dataset.bodyStyleInherited !== '1'
      && (shouldAdjustAbstractFont(node) || isOrdinaryMultilineText(node)) ? 1.3 : 1.1;
  }

  function stoppedAtNextLowerBlock(node, result) {
    const collision = result?.collision;
    if (!isOrdinaryMultilineText(node) || result?.stopReason !== 'block-overlap'
        || collision?.source !== node || !collision.blocker) return false;
    const page = node.closest('.layout-page');
    if (!page || collision.blocker.closest('.layout-page') !== page) return false;
    const own = elementBoxInPage(node);
    const blocker = elementBoxInPage(collision.blocker);
    if (blocker.top < own.bottom - 1.5 || !horizontalBoxesOverlap(own, blocker, 1.5)
        || !collision.rect || collision.rect.bottom <= own.bottom) return false;
    // 只接受同列下方紧邻块，排除侧边、上方和页面边界限制。
    return !Array.from(page.querySelectorAll('.layout-flow-stream, .layout-block')).some(peer => {
      if (peer === node || peer === collision.blocker) return false;
      const box = elementBoxInPage(peer);
      return box.top >= own.bottom - 1.5 && box.top < blocker.top - 1.5
        && horizontalBoxesOverlap(own, box, 1.5);
    });
  }

  function applyFinalTextClearance(fittedTexts) {
    const nodes = new Set([...fittedTexts.keys(), ...scopedNodes('[data-abstract-body="1"]')]);
    for (const node of nodes) {
      const abstract = shouldAdjustAbstractFont(node);
      const fittedFont = fittedTexts.get(node);
      const font = layoutControlFontSize(node);
      // 后续安全修正已缩小时不再追加；摘要与普通段落最多共同减小一次。
      const ordinary = isOrdinaryMultilineText(node) && Number.isFinite(fittedFont)
        && font >= fittedFont - 0.001;
      if (!abstract && !ordinary) continue;
      const scale = Number(node.dataset.layoutFontScale || 1);
      node.style.fontSize = `${(Math.max(abstract ? 0.1 : 4.8, font - 0.5) * scale).toFixed(2)}px`;
    }
  }

  function applyFinalBodyStyle(node, font, lineRatio, alignment, boundBottom = false, options = {}) {
    const originalStyle = { fontSize: node.style.fontSize, lineHeight: node.style.lineHeight, textAlign: node.style.textAlign };
    const minLineRatio = node.dataset.equationDense === '1' ? 1.02 : 1.1;
    const minFont = Number.isFinite(options.minFont) ? options.minFont : 4.8;
    lineRatio = Math.max(minLineRatio, lineRatio);
    const requestedLineRatio = lineRatio;
    const scale = Number(node.dataset.layoutFontScale || 1);
    let currentFont = font;
    node.style.fontSize = `${(currentFont * scale).toFixed(2)}px`;
    node.style.lineHeight = String(lineRatio);
    if (alignment !== undefined) node.style.textAlign = alignment;
    const page = node.closest('.layout-page');
    let failureReason = '';
    const collisionOptions = {
      checkAllTextForCollisions: true, avoidPageOverflow: true, includeGroupPeers: true,
      ...(options.ignoreTopOverflow ? { ignoreTopOverflow: true } : {}),
      ...(Number.isFinite(options.sharedHorizontalEdgeTolerance)
        ? { sharedHorizontalEdgeTolerance: options.sharedHorizontalEdgeTolerance } : {})
    };
    const hasCollision = () => {
      const detail = textCollisionDetails([node], collisionOptions);
      if (detail) { failureReason = `碰到 ${detail.blockerName}`; return true; }
      const rects = textRectsInPage(node);
      if (boundBottom && rects.some(rect => rect.bottom > elementBoxInPage(node).bottom + .01)) {
        failureReason = '文字超出框底'; return true;
      }
      const peer = Array.from(page.querySelectorAll('.layout-flow-stream, .layout-block')).find(peer =>
        peer !== node && renderedContentRectsInPage(peer).some(other => rects.some(rect => rectsOverlap(rect, other, 1.5))));
      failureReason = peer ? `碰到 ${blockDebugName(peer)}` : '';
      return Boolean(peer);
    };
    // 最后继承正文样式；碰撞时先压缩行距，仍无法避让时按需逐级缩小字号，否则整体恢复。
    let collision = hasCollision();
    while (collision && lineRatio > minLineRatio + .001) {
      lineRatio = Math.max(minLineRatio, Number((lineRatio - .025).toFixed(3)));
      node.style.lineHeight = String(lineRatio);
      collision = hasCollision();
    }
    if (collision && options.allowFontBackoff) {
      while (collision && currentFont > minFont + .001) {
        currentFont = Math.max(minFont, Number((currentFont - .25).toFixed(3)));
        node.style.fontSize = `${(currentFont * scale).toFixed(2)}px`;
        collision = hasCollision();
      }
    }
    if (collision) Object.assign(node.style, originalStyle);
    if (node.dataset.textRegion) {
      const compressed = lineRatio < requestedLineRatio - .001;
      node.dataset.bodyStyleInheritance = collision
        ? `正文样式继承失败：${failureReason}；保留框内拟合结果`
        : `正文样式继承成功：${(currentFont * .75).toFixed(1)} pt，行距 ${lineRatio.toFixed(3)}${compressed ? '（已压缩行距以避让）' : ''}`;
      node.classList.toggle('fit-limiter', collision || compressed);
      if (!collision) node.dataset.fitDebug = `font=${currentFont.toFixed(2)} line=${lineRatio.toFixed(3)} inheritedBody=1 lineCompressed=${compressed}`;
    }
    return !collision;
  }

  function inheritFinalDualColumnBodyFont(pages = null) {
    if (document.body.classList.contains('layout-source-strict-fit')) return;
    const selector = '.layout-flow-stream[data-body-font-candidate="1"]';
    const candidates = pages ? pages.flatMap(page => Array.from(page.querySelectorAll(selector))) : scopedNodes(selector);
    for (const node of candidates) {
      if (!isOrdinaryMultilineText(node) || node.dataset.abstractBody === '1') continue;
      const pane = node.closest('#source-layout, #translation-layout');
      const bodyNodes = Array.from(pane?.querySelectorAll('.layout-flow-stream[data-style-kind="body_text"][data-flow-kind="text"]:not([data-body-inherited="1"])') || []);
      const fonts = bodyNodes.map(body => /pt$/i.test(body.style?.fontSize || '')
        ? parseFloat(body.style.fontSize) * 4 / 3 / Number(body.dataset.layoutFontScale || 1)
        : layoutControlFontSize(body, 0)).filter(font => Number.isFinite(font) && font > 0);
      if (!fonts.length || fonts.some(font => Math.abs(font - fonts[0]) > .01)) continue;
      const page = node.closest('.layout-page');
      const own = elementBoxInPage(node);
      const neighbors = bodyNodes.filter(body => body.closest('.layout-page') === page && !body.classList.contains('equation-dense'));
      const donor = neighbors.sort((a, b) => {
        const overlap = body => {
          const box = elementBoxInPage(body);
          return Math.max(0, Math.min(own.bottom, box.bottom) - Math.max(own.top, box.top));
        };
        return overlap(b) - overlap(a);
      })[0];
      if (!donor) continue;
      let lineRatio = parseFloat(donor.style.lineHeight || donor.dataset.lineRatio || '');
      if (!Number.isFinite(lineRatio) || lineRatio <= 0) continue;
      if (applyFinalBodyStyle(node, fonts[0], lineRatio, window.getComputedStyle(donor).textAlign)) node.dataset.bodyStyleInherited = '1';
    }
  }

  function inheritFinalSingleColumnBodyFont(pages = null) {
    if (document.body.classList.contains('layout-source-strict-fit')) return;
    const selector = '.layout-flow-stream[data-single-column-body-candidate="1"]';
    const candidates = pages ? pages.flatMap(page => Array.from(page.querySelectorAll(selector))) : scopedNodes(selector);
    for (const node of candidates) {
      if (node.dataset.styleKind === 'body_text' || node.dataset.bodyStyleInherited === '1'
        || node.dataset.abstractBody === '1' || node.dataset.textRegion) continue;
      const pane = node.closest('#translation-layout');
      if (!pane) continue;
      const allBodies = Array.from(pane.querySelectorAll('.layout-flow-stream[data-style-kind="body_text"][data-flow-kind="text"]:not([data-body-inherited="1"])'));
      const mainBodies = allBodies.filter(body => body.dataset.offsetBodyRole);
      const bodies = mainBodies.length ? mainBodies : allBodies;
      const fonts = bodies.map(body => /pt$/i.test(body.style?.fontSize || '')
        ? parseFloat(body.style.fontSize) * 4 / 3 / Number(body.dataset.layoutFontScale || 1)
        : layoutControlFontSize(body, 0)).filter(font => Number.isFinite(font) && font > 0);
      if (!fonts.length || fonts.some(font => Math.abs(font - fonts[0]) > .01)) continue;
      const page = node.closest('.layout-page');
      const own = elementBoxInPage(node);
      const samePage = bodies.filter(body => body.closest('.layout-page') === page && !body.classList?.contains('equation-dense'));
      const pool = samePage.length ? samePage : bodies.filter(body => body.closest('.layout-page') === page);
      const donor = (pool.length ? pool : bodies).slice().sort((a, b) => {
        const dist = body => {
          const box = elementBoxInPage(body);
          return Math.max(0, own.top - box.bottom, box.top - own.bottom);
        };
        return dist(a) - dist(b);
      })[0];
      if (!donor) continue;
      const lineRatio = parseFloat(donor.style.lineHeight || donor.dataset.lineRatio || '');
      if (!Number.isFinite(lineRatio) || lineRatio <= 0) continue;
      const alignment = node.dataset.originalLines === 'single' ? undefined : window.getComputedStyle(donor).textAlign;
      if (applyFinalBodyStyle(node, fonts[0], lineRatio, alignment, false, {
        allowFontBackoff: true, ignoreTopOverflow: true, sharedHorizontalEdgeTolerance: 3.0
      })) node.dataset.bodyStyleInherited = '1';
    }
  }

  function inheritFinalTextRegionBodyFont(pages) {
    for (const node of pages.flatMap(page => Array.from(page.querySelectorAll('[data-text-region]')))) {
      const pane = node.closest('#translation-layout');
      const selector = '.layout-flow-stream[data-style-kind="body_text"][data-flow-kind="text"]:not([data-body-inherited="1"])';
      const allBodies = Array.from(pane?.querySelectorAll(selector) || []);
      const mainBodies = allBodies.filter(body => body.dataset.offsetBodyRole);
      const bodies = mainBodies.length ? mainBodies : allBodies;
      const fonts = bodies.map(body => /pt$/i.test(body.style.fontSize) ? parseFloat(body.style.fontSize) * 4 / 3 / Number(body.dataset.layoutFontScale || 1) : layoutControlFontSize(body, 0));
      if (!fonts.length || fonts.some(font => !(font > 0) || Math.abs(font - fonts[0]) > .01)) {
        node.dataset.bodyStyleInheritance = '正文样式继承跳过：没有统一正文基准';
        continue;
      }
      const donor = bodies.find(body => body.closest('.layout-page') === node.closest('.layout-page')) || bodies[0];
      const lineRatio = parseFloat(donor.style.lineHeight || donor.dataset.lineRatio || '1.22');
      // 独立区域只借用正文样式，不加入统一正文组；继承失败保留已经完成的框内拟合。
      applyFinalBodyStyle(node, fonts[0], lineRatio, window.getComputedStyle(donor).textAlign, true);
    }
  }

  function titleFrameFill(node) {
    const own = elementBoxInPage(node);
    const ownWidth = Math.max(1, own.right - own.left);
    const ownHeight = Math.max(1, own.bottom - own.top);
    const ink = rectUnion(textRectsInPage(node));
    if (!ink) return { area: 0, width: 0, height: 0 };
    const usedWidth = Math.max(0, Math.min(own.right, ink.right) - Math.max(own.left, ink.left));
    const usedHeight = Math.max(0, Math.min(own.bottom, ink.bottom) - Math.max(own.top, ink.top));
    const width = Math.min(1, usedWidth / ownWidth);
    const height = Math.min(1, usedHeight / ownHeight);
    return { area: width * height, width, height };
  }

  function expandUnderfilledTitles(selector, options) {
    const areaThreshold = Number.isFinite(options.titleFillAreaThreshold)
      ? options.titleFillAreaThreshold
      : 0.42;
    const dimensionThreshold = Number.isFinite(options.titleFillDimensionThreshold)
      ? options.titleFillDimensionThreshold
      : 0.72;
    for (const node of scopedNodes(selector)) {
      const initialFill = titleFrameFill(node);
      if (initialFill.area >= areaThreshold || (
        initialFill.width >= dimensionThreshold && initialFill.height >= dimensionThreshold
      )) continue;
      let fontSize = layoutControlFontSize(node);
      const lineRatio = parseFloat(node.style.lineHeight || node.dataset.lineRatio || '1.12') || 1.12;
      for (let safety = 0; safety < 136 && fontSize + options.step <= options.maxFont; safety += 1) {
        const nextFont = fontSize + options.step;
        applyGroup([node], nextFont, lineRatio);
        if (textCollisionDetails([node], options)) {
          applyGroup([node], fontSize, lineRatio);
          break;
        }
        fontSize = nextFont;
        const fill = titleFrameFill(node);
        if (fill.area >= areaThreshold || (
          fill.width >= dimensionThreshold && fill.height >= dimensionThreshold
        )) break;
      }
    }
  }

  function clusterTitleFontSizes(titles, maxDifference) {
    const nodes = titles
      .filter((node) => node && node.style)
      .map((node) => ({ node, fontSize: layoutControlFontSize(node, 0) }))
      .filter((entry) => entry.fontSize > 0)
      .sort((left, right) => left.fontSize - right.fontSize);
    const clusters = [];
    let cluster = [];
    let clusterMinimum = 0;
    const applyCluster = () => {
      if (cluster.length) clusters.push(cluster.map(entry => entry.node));
      if (cluster.length < 2) return;
      for (const entry of cluster) {
        applyGroup([entry.node], clusterMinimum, parseFloat(entry.node.style.lineHeight || entry.node.dataset.lineRatio || '1.12') || 1.12);
      }
    };
    for (const entry of nodes) {
      if (!cluster.length || entry.fontSize - clusterMinimum <= maxDifference + 0.001) {
        cluster.push(entry);
        if (cluster.length === 1) clusterMinimum = entry.fontSize;
        continue;
      }
      applyCluster();
      cluster = [entry];
      clusterMinimum = entry.fontSize;
    }
    applyCluster();
    return clusters;
  }

  function clusterLayoutReaderTitles(titles) {
    if (!usesOnlineLayoutTypography()) {
      clusterTitleFontSizes(titles, 1.0);
      return [];
    }
    const translatedTitles = titles.filter(node => node.closest('#translation-layout'));
    clusterTitleFontSizes(titles.filter(node => !node.closest('#translation-layout')), 1.0);
    const sectionTitles = translatedTitles.filter(node => !node.classList.contains('main-title'));
    return clusterTitleFontSizes(sectionTitles, 2.0); // 1.5pt
  }

  function shrinkTitleClusters(clusters) {
    const withinTitleBand = node => {
      const box = elementBoxInPage(node);
      const bottom = box.top + 1.3 * (box.bottom - box.top);
      return textRectsInPage(node).every(rect => rect.bottom <= bottom + .01);
    };
    for (const cluster of clusters) {
      if (cluster.every(withinTitleBand)) continue;
      const fontSize = layoutControlFontSize(cluster[0]);
      const lineRatios = cluster.map(node => Number(node.style.lineHeight));
      const applySize = size => cluster.forEach((node, index) => applyGroup([node], size, lineRatios[index]));
      let fits = false;
      for (let candidateSize = fontSize - .25; candidateSize > 0; candidateSize -= .25) {
        applySize(candidateSize);
        fits = cluster.every(withinTitleBand) && !textCollisionDetails(cluster, {
          avoidPageOverflow: true,
          checkAllTextForCollisions: true,
          includeGroupPeers: true,
        });
        if (fits) break;
      }
      if (!fits) applySize(fontSize);
    }
  }

  function fitArticleTitlesWithinFrames(pages) {
    for (const page of pages) {
      if (!page.closest('#translation-layout')) continue;
      for (const node of page.querySelectorAll('.layout-block.type-title.main-title')) {
        const box = viewportRectInPage(page, node.getBoundingClientRect());
        const lineRatio = parseFloat(node.style.lineHeight || node.dataset.baseLineRatio) || 1.12;
        let size = layoutControlFontSize(node);
        let rects = renderedContentRectsInPage(node);
        while (size > .25) {
          const topOverflow = box.top - Math.min(box.top, ...rects.map(rect => rect.top));
          if (topOverflow > .01) {
            // 混排字体的字形可能伸出首行顶部，补足半行距再检查四边。
            applyGroup([node], size, lineRatio + 2 * (topOverflow + .1) / size);
            rects = renderedContentRectsInPage(node);
          }
          if (rects.every(rect => rect.left >= box.left - .01 && rect.top >= box.top - .01 &&
            rect.right <= box.right + .01 && rect.bottom <= box.bottom + .01)) break;
          size = Math.max(.25, size - .25);
          applyGroup([node], size, lineRatio);
          rects = renderedContentRectsInPage(node);
        }
      }
    }
  }

  function renderedTextLineCount(node, topTolerance = 1.5) {
    const tops = [];
    const rects = textRectsInPage(node).sort((left, right) => (
      left.top - right.top || left.left - right.left
    ));
    for (const rect of rects) {
      if (!tops.some((top) => Math.abs(top - rect.top) <= topTolerance)) {
        tops.push(rect.top);
      }
    }
    return tops.length;
  }

  // Keep a short translated title on one line only when a bounded width
  // extension is collision-free. Use rendered lines, not MinerU's label.
  function keepShortTitlesOnOneLine(selector, options = {}) {
    const maxCharacters = Number.isFinite(options.maxCharacters) ? options.maxCharacters : 12;
    const maxBorrowPx = Number.isFinite(options.maxBorrowPx) ? options.maxBorrowPx : 18;
    const maxWidthRatio = Number.isFinite(options.maxWidthRatio) ? options.maxWidthRatio : 1.35;
    for (const node of scopedNodes(selector)) {
      const text = (node.innerText || '').replace(/\s+/g, ' ').trim();
      if (Array.from(text).length < 2 || Array.from(text).length > maxCharacters) continue;
      if (renderedTextLineCount(node) <= 1) continue;

      const originalWidth = node.style.width;
      const originalWhiteSpace = node.style.whiteSpace;
      const page = node.closest('.layout-page');
      const coordinateScale = layoutPageCoordinateScale(page);
      const own = elementBoxInPage(node);
      const ownWidth = Math.max(1, own.right - own.left);
      node.style.whiteSpace = 'nowrap';

      const nowrapRects = textRectsInPage(node);
      const ink = rectUnion(nowrapRects);
      if (!ink || renderedTextLineCount(node) !== 1) {
        node.style.width = originalWidth;
        node.style.whiteSpace = originalWhiteSpace;
        continue;
      }
      const requiredWidth = Math.max(ownWidth, ink.right - own.left + 0.75);
      const borrowedWidth = requiredWidth - ownWidth;
      if (ink.left < own.left - 1.5 || borrowedWidth > maxBorrowPx || requiredWidth / ownWidth > maxWidthRatio) {
        node.style.width = originalWidth;
        node.style.whiteSpace = originalWhiteSpace;
        continue;
      }

      node.style.width = `${(requiredWidth * coordinateScale).toFixed(2)}px`;
      const collision = textCollisionDetails([node], {
        avoidBlockOverlap: true,
        avoidPageOverflow: true,
        checkAllTextForCollisions: true,
      });
      if (collision) {
        node.style.width = originalWidth;
        node.style.whiteSpace = originalWhiteSpace;
        continue;
      }
      node.dataset.shortTitleNoWrap = '1';
    }
  }

  // Monotone collision-constrained growth: find the largest value in
  // [start, max] (stepped by `step`) at which `collides(value)` is still false.
  // Chromium line breaks are only weakly monotone, so recheck the tick above
  // the bisected boundary. `collides` leaves the node at the probed value.
  function gallopingGrow(start, max, step, collides) {
    if (start >= max) return { value: start, probes: 0 };
    const ticks = Math.floor((max - start) / step + 1e-6);
    if (ticks <= 0) return { value: start, probes: 0 };
    const at = (t) => Math.min(max, start + t * step);
    let probes = 0;
    let lastOk = 0;
    let firstBad = -1;
    let jump = 1;
    while (lastOk + jump <= ticks) {
      const t = lastOk + jump;
      probes += 1;
      if (collides(at(t))) { firstBad = t; break; }
      lastOk = t;
      jump *= 2;
    }
    // A doubling jump can pass the final tick (for example 1, 3, 7, 15 on a
    // 23-tick search).  Probe that endpoint before declaring max feasible;
    // otherwise a collision in the unvisited tail can be accepted as max.
    if (firstBad === -1 && lastOk < ticks) {
      probes += 1;
      if (collides(at(ticks))) firstBad = ticks;
      else lastOk = ticks;
    }
    if (firstBad === -1) {
      return { value: at(ticks), probes, lastProbed: at(ticks) };
    }
    let lo = lastOk;
    let hi = firstBad;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      probes += 1;
      if (collides(at(mid))) hi = mid; else lo = mid;
    }
    let best = lo;
    for (let t = lo + 1; t <= Math.min(ticks, lo + 1); t += 1) {
      probes += 1;
      if (collides(at(t))) break;
      best = t;
    }
    return { value: at(best), probes, lastProbed: at(Math.min(ticks, best + 1)) };
  }

  function tuneNodes(nodes, options) {
    if (!nodes.length) return null;
    clearFitMarks(nodes);
    const baseFont = Math.max(...nodes.map((node) => parseFloat(node.dataset.baseFont || "8")));
    const baseLineRatio = Math.max(...nodes.map((node) => parseFloat(node.dataset.lineRatio || "1.1")));
    let fontSize = baseFont;
    let lineRatio = baseLineRatio;
    const minFont = Number.isFinite(options.minFont) ? options.minFont : Math.max(4.8, fontSize * 0.55);
    const minLineRatio = Number.isFinite(options.minLineRatio) ? options.minLineRatio : 1.0;
    lineRatio = Math.max(minLineRatio, lineRatio);
    if (options.coupleFontAndLine) {
      lineRatio = Math.max(minLineRatio, Math.min(options.maxLineRatio, lineRatio));
    }
    if (options.startFromMinimum) {
      fontSize = minFont;
      lineRatio = minLineRatio;
    }
    let stopReason = 'unknown';
    let lastCollision = null;
    applyGroup(nodes, fontSize, lineRatio);
    let safety = 0;
    while (safety < 120 && (!options.allowOverflow || options.enforceInitialCollisionBackoff)) {
      safety += 1;
      // measureGroup forces a synchronous reflow and a full glyph walk per node.
      // Its result here is consumed only through state.overflow, which cannot
      // block when overflow is allowed. Skip the measurement in that case so a
      // grow loop that permits overflow no longer pays for an unused reflow.
      const state = !options.allowOverflow ? measureGroup(nodes) : null;
      const initialProbe = beginBodyIterationProbe(nodes, 'initial-backoff');
      const collision = options.enforceInitialCollisionBackoff
        ? wouldCollideWithBlocks(nodes, options)
        : null;
      recordBodyIterationCollision(collision, initialProbe);
      const blockingOverflow = Boolean(state && state.overflow) && !options.allowOverflow;
      if (!blockingOverflow && !collision) break;
      let changed = false;
      if (!options.coupleFontAndLine && lineRatio > minLineRatio) {
        lineRatio = Math.max(minLineRatio, lineRatio - options.lineStep);
        changed = true;
      } else if (fontSize > minFont) {
        fontSize = Math.max(minFont, fontSize - options.step);
        changed = true;
      }
      applyGroup(nodes, fontSize, lineRatio);
      if (!changed) {
        stopReason = collision ? 'min-block-overlap' : 'min-overflow';
        break;
      }
    }
    safety = 0;
    // The current-state measurement is read only for overflow (inert when
    // overflow is allowed) and for the fill-stop test (inert when the group
    // never stops on fill, e.g. overflow-first body/title/generic text). Skip
    // it whenever neither consumer can act on it.
    const needFillState = options.stopWhenFilled !== false;
    // Purely collision-constrained growth (generic per-node text): the stop
    // condition is a monotone "first colliding tick", with no overflow or fill
    // early-out that would need per-tick measurement. Bracket-and-bisect that
    // boundary instead of probing every tick. Restricted to SINGLE-node groups
    // with a wide remaining range and no initial-backoff anchor (titles); those
    // collide just above baseFont and are better served by the linear scan.
    // window.__gallopDisabled forces the linear path for controlled comparison.
    const remainingTicks = (options.maxFont - fontSize) / options.step;
    const monotoneFontSearch = (typeof window === 'undefined' || window.__gallopDisabled !== true) &&
      options.allowOverflow && !needFillState &&
      options.avoidBlockOverlap && !options.coupleFontAndLine &&
      !options.enforceInitialCollisionBackoff &&
      nodes.length === 1 && remainingTicks >= 8;
    if (monotoneFontSearch && fontSize < options.maxFont) {
      const grown = gallopingGrow(fontSize, options.maxFont, options.step, (value) => {
        applyGroup(nodes, value, lineRatio);
        beginBodyIterationProbe(nodes, 'font-grow');
        return Boolean(textCollisionDetails(nodes, options));
      });
      fontSize = grown.value;
      applyGroup(nodes, fontSize, lineRatio);
      stopReason = fontSize >= options.maxFont - 1e-6 ? 'max-font' : 'block-overlap';
    } else {
      while (safety < 80) {
        safety += 1;
        const state = (!options.allowOverflow || needFillState) ? measureGroup(nodes) : null;
        if (state && state.overflow && !options.allowOverflow) {
          stopReason = 'overflow';
          break;
        }
        if (needFillState && state && state.allReachedBand) {
          stopReason = 'filled';
          break;
        }
        const nextFont = fontSize + options.step;
        if (nextFont > options.maxFont) {
          stopReason = 'max-font';
          break;
        }
        applyGroup(nodes, nextFont, lineRatio);
        const nextState = !options.allowOverflow ? measureGroup(nodes) : null;
        const fontProbe = beginBodyIterationProbe(nodes, 'font-grow');
        const collision = options.avoidBlockOverlap ? textCollisionDetails(nodes, options) : null;
        recordBodyIterationCollision(collision, fontProbe);
        if (collision) {
          applyGroup(nodes, fontSize, lineRatio);
          stopReason = 'block-overlap';
          lastCollision = collision;
          break;
        }
        if (nextState && nextState.overflow && !options.allowOverflow) {
          applyGroup(nodes, fontSize, lineRatio);
          stopReason = 'font-overflow';
          break;
        }
        fontSize = nextFont;
      }
    }
    safety = 0;
    while (!options.coupleFontAndLine && safety < 80 && !(options.skipLineExpansionAfterFontCollision && stopReason === 'block-overlap')) {
      safety += 1;
      const state = (!options.allowOverflow || needFillState) ? measureGroup(nodes) : null;
      if ((state && state.overflow && !options.allowOverflow) || (needFillState && state && state.allReachedBand)) {
        stopReason = state && state.overflow && !options.allowOverflow ? 'overflow' : 'filled';
        break;
      }
      const nextRatio = lineRatio + options.lineStep;
      if (nextRatio > options.maxLineRatio) {
        stopReason = 'max-line';
        break;
      }
      applyGroup(nodes, fontSize, nextRatio);
      const nextState = !options.allowOverflow ? measureGroup(nodes) : null;
      const lineProbe = beginBodyIterationProbe(nodes, 'line-grow');
      const collision = options.avoidBlockOverlap ? textCollisionDetails(nodes, options) : null;
      recordBodyIterationCollision(collision, lineProbe);
      if (collision) {
        applyGroup(nodes, fontSize, lineRatio);
        stopReason = 'block-overlap';
        lastCollision = collision;
        break;
      }
      if (nextState && nextState.overflow && !options.allowOverflow) {
        applyGroup(nodes, fontSize, lineRatio);
        stopReason = 'line-overflow';
        break;
      }
      lineRatio = nextRatio;
    }
    if (options.showLimiter) {
      markLimiter(nodes, fontSize, lineRatio, options, stopReason);
    }
    return { fontSize, lineRatio, stopReason, collision: lastCollision };
  }

  // 正文二次迭代必须始终保持统一字号：所有正文同步增大字号，
  // 发生碰撞时只压缩碰撞源的行距；如果行距降到下限仍无法消除碰撞，
  // 则撤销本轮所有正文的字号增长并结束二次迭代，绝不单独缩小某个正文块。
  function continueUnderfilledNodes(nodes, options) {
    const targetFill = Number.isFinite(options.minTextFillRatio)
      ? options.minTextFillRatio
      : 0.85;
    const bodyNodes = (nodes || []).filter((node) => node && node.style);
    const fillRatio = (node) => {
      const metrics = measureTextBand(node);
      if (!metrics.hasText || node.clientHeight <= 0) return 0;
      return Math.min(1, Math.max(0, metrics.lastBottom) / node.clientHeight);
    };
    if (!bodyNodes.length || !bodyNodes.some((node) => fillRatio(node) < targetFill)) return;

    const minLineRatio = Number.isFinite(options.collisionMinLineRatio)
      ? options.collisionMinLineRatio
      : 1.1;

    const snapshotStyles = () => bodyNodes.map((node) => ({
      node,
      fontSize: layoutControlFontSize(node),
      lineRatio: parseFloat(node.style.lineHeight || node.dataset.lineRatio || '1.1') || 1.1,
    }));

    const restoreStyles = (snapshots) => {
      for (const snapshot of snapshots) {
        applyGroup([snapshot.node], snapshot.fontSize, snapshot.lineRatio);
      }
    };

    const markUniformFontStop = (source, collision, restoredFont) => {
      if (!document.body.classList.contains('layout-debug') || !source || !source.classList) return;
      source.classList.add('fit-limiter');
      source.dataset.fitLabel = 'STOP 统一字号';
      source.dataset.fitDebug = [
        '正文统一字号二次迭代停止',
        'reason=line-backoff-exhausted',
        `font=${restoredFont.toFixed(2)}`,
        `line=${parseFloat(source.style.lineHeight || '0').toFixed(3)}`,
        `fill=${(fillRatio(source) * 100).toFixed(1)}%`,
        collision ? `blocker=${collision.blockerName}` : '',
        `self=${blockDebugName(source)}`,
      ].filter(Boolean).join(' ');
      setDiagnosticTitle(source, source.dataset.fitDebug);
    };

    const recoverCollisionByLineRatio = (source, initialCollision) => {
      let collision = initialCollision;
      const fontSize = layoutControlFontSize(source);
      let lineRatio = parseFloat(source.style.lineHeight || source.dataset.lineRatio || '1.1') || 1.1;
      const sourceMinLineRatio = source.dataset.equationDense === '1' ? 1.02 : minLineRatio;

      // 普通正文保留 1.1 倍行高，公式间短正文沿用紧凑下限；禁止单独缩小正文字号。
      for (let safety = 0; collision && safety < 80 && lineRatio > sourceMinLineRatio + 0.001; safety += 1) {
        lineRatio = Math.max(sourceMinLineRatio, lineRatio - options.lineStep);
        applyGroup([source], fontSize, lineRatio);
        const recoveryProbe = beginBodyIterationProbe([source], 'collision-line-backoff');
        collision = textCollisionDetails([source], options);
        recordBodyIterationCollision(collision, recoveryProbe);
      }
      return { collision, fontSize, lineRatio };
    };

    for (let safety = 0; safety < 320; safety += 1) {
      if (!bodyNodes.some((node) => fillRatio(node) < targetFill)) return;

      const snapshots = snapshotStyles();
      const currentFont = Math.min(...snapshots.map((snapshot) => snapshot.fontSize));
      const nextFont = currentFont + options.step;
      if (!Number.isFinite(nextFont) || nextFont > options.maxFont + 0.0001) return;

      // 每个正文块保留自己的行距，但所有正文统一应用同一个候选字号。
      for (const snapshot of snapshots) {
        applyGroup([snapshot.node], nextFont, snapshot.lineRatio);
      }

      const sharedProbe = beginBodyIterationProbe(bodyNodes, 'shared-font-grow');
      let collision = options.avoidBlockOverlap ? textCollisionDetails(bodyNodes, options) : null;
      recordBodyIterationCollision(collision, sharedProbe);

      while (collision) {
        const initialCollision = collision;
        const source = collision.source;
        const recovery = recoverCollisionByLineRatio(source, collision);

        if (initialCollision.blocker && document.body.classList.contains('layout-debug')) {
          drawCollisionDebug(initialCollision);
        }

        if (recovery.collision) {
          // 行距已经降到可读下限仍发生碰撞：撤销整组本轮增长并终止，保持正文统一字号。
          restoreStyles(snapshots);
          markUniformFontStop(source, recovery.collision, currentFont);
          return;
        }

        const retryProbe = beginBodyIterationProbe(bodyNodes, 'shared-recheck');
        collision = options.avoidBlockOverlap
          ? textCollisionDetails(bodyNodes, options)
          : null;
        recordBodyIterationCollision(collision, retryProbe);
      }
    }
  }

  function clampTranslatedOverflow() {
    if (!document.body.classList.contains('layout-translated')) return;
    for (const node of scopedNodes('.layout-flow-stream[data-flow-kind="ref_text"]')) {
      if (!node || !node.style) continue;
      let fontSize = layoutControlFontSize(node);
      let lineRatio = parseFloat(node.style.lineHeight || node.dataset.lineRatio || "1.1") || 1.1;
      const isRef = node.dataset.flowKind === "ref_text";
      const minFont = isRef ? 4.8 : 5.0;
      const minLineRatio = 1.1;
      lineRatio = Math.max(minLineRatio, lineRatio);
      applyGroup([node], fontSize, lineRatio);
      for (let i = 0; i < 120 && node.scrollHeight > node.clientHeight + 1 && (fontSize > minFont || lineRatio > minLineRatio); i += 1) {
        if (lineRatio > minLineRatio) {
          lineRatio = Math.max(minLineRatio, lineRatio - 0.025);
        } else {
          fontSize = Math.max(minFont, fontSize - 0.25);
        }
        applyGroup([node], fontSize, lineRatio);
      }
      node.dataset.baseFont = fontSize.toFixed(2);
      node.dataset.lineRatio = lineRatio.toFixed(3);
    }
  }

  // A translated code block owns a fixed source frame. Let its text become
  // denser before exposing an internal scrollbar; never let the pre silently
  // clip the tail of the translation while the following blocks keep their
  // original positions.
  function clampTranslatedCodeOverflow() {
    const nodes = scopedNodes('#translation-layout .layout-block.type-code');
    let changed = false;
    for (const node of nodes) {
      if (!node || !node.style) continue;
      const code = node.querySelector(':scope > .layout-code') || node.querySelector('.layout-code');
      if (!code) continue;
      const minFont = 7.0;
      const minLineRatio = 1.05;
      const requestedFont = layoutControlFontSize(node, 10);
      const requestedLineRatio = parseFloat(node.style.lineHeight || node.dataset.lineRatio || '1.18') || 1.18;
      let fontSize = Math.max(minFont, requestedFont);
      let lineRatio = Math.max(minLineRatio, requestedLineRatio);
      if (fontSize !== requestedFont || lineRatio !== requestedLineRatio) changed = true;
      code.style.overflow = 'hidden';
      applyGroup([node], fontSize, lineRatio);
      for (let i = 0; i < 160 && code.scrollHeight > code.clientHeight + 1
        && (lineRatio > minLineRatio + 0.001 || fontSize > minFont + 0.001); i += 1) {
        if (lineRatio > minLineRatio + 0.001) {
          lineRatio = Math.max(minLineRatio, lineRatio - 0.025);
        } else {
          fontSize = Math.max(minFont, fontSize - 0.25);
        }
        applyGroup([node], fontSize, lineRatio);
        changed = true;
      }
      if (code.scrollHeight > code.clientHeight + 1) {
        // The fallback is explicit and local to the code frame, so it cannot
        // cover or push any content below the positioned block.
        code.style.overflow = 'auto';
        node.dataset.codeFit = 'scroll';
      } else {
        node.dataset.codeFit = 'fit';
      }
      node.dataset.baseFont = fontSize.toFixed(2);
      node.dataset.lineRatio = lineRatio.toFixed(3);
    }
    return changed;
  }

  // All groups are tuned independently, so perform one final glyph-level
  // audit after every style mutation. Unlike the iteration probes, this checks
  // every visible glyph against every layout box, including cross-group cases
  // such as body text beside references. Only a detected source is backed off.
  function enforceFinalTextCollisionSafety(pages = null) {
    const pageSet = pages ? new Set(pages) : null;
    const nodes = scopedNodes(
      '.layout-flow-stream[data-flow-kind="text"], .layout-flow-stream[data-flow-kind="ref_text"]'
    ).filter((node) => node && node.style && (!pageSet || pageSet.has(node.closest('.layout-page'))));
    const exhausted = new Set();
    const repairCounts = new Map();
    // Covers the full 42px-to-4.8px backoff range with a small margin.
    const MAX_FINAL_COLLISION_REPAIRS_PER_NODE = 192;
    const options = {
      avoidBlockOverlap: true,
      boundNodeBottom: true,
      avoidPageOverflow: true,
      includeGroupPeers: true,
      checkAllTextForCollisions: true,
      ignoreTopOverflow: false,
      ignoreBodyTopOverflow: true,
      bodyColumnIndependentFit: true,
      bodyTextCollisionGeometry: true,
      sharedEdgeTolerance: 4.0,
      sharedHorizontalEdgeTolerance: 3.0,
    };
    // The legacy loop restarted from node zero after every backoff.  That is
    // quadratic. Recheck the changed source, then continue in source order.
    let scanIndex = 0;
    while (scanIndex < nodes.length) {
      const candidate = nodes[scanIndex];
      if (!candidate || exhausted.has(candidate)) {
        scanIndex += 1;
        continue;
      }
      const finalProbe = beginBodyIterationProbe([candidate], 'final-safety-audit');
      const collision = textCollisionDetails([candidate], options);
      recordBodyIterationCollision(collision, finalProbe);
      if (!collision) {
        scanIndex += 1;
        continue;
      }
      const source = collision.source;
      const repairs = (repairCounts.get(source) || 0) + 1;
      repairCounts.set(source, repairs);
      if (repairs > MAX_FINAL_COLLISION_REPAIRS_PER_NODE) {
        // The fallback is deliberately local. The rest of the paper still
        // receives an exact audit, and an exceptional source cannot freeze
        // Zotero by repeatedly restarting the entire document scan.
        exhausted.add(source);
        if (document.body.classList.contains('layout-debug') && source.classList) {
          source.classList.add('fit-limiter');
          source.dataset.fitLabel = 'FINAL collision guard';
          source.dataset.fitDebug = `final collision repair limit=${MAX_FINAL_COLLISION_REPAIRS_PER_NODE} self=${blockDebugName(source)}`;
          setDiagnosticTitle(source, source.dataset.fitDebug);
        }
        scanIndex += 1;
        continue;
      }
      let fontSize = layoutControlFontSize(source);
      let lineRatio = parseFloat(source.style.lineHeight || source.dataset.lineRatio || '1.1') || 1.1;
      const minFont = source.dataset.flowKind === 'ref_text' ? 4.8 : 4.8;
      // Short single-column transitions inherit the body baseline but must
      // never constrain its document-wide fit. They can still back off here
      // if a translated sentence genuinely cannot fit its source band.
      const isInheritedBodyText = source.dataset.styleKind === 'body_text'
        && source.dataset.bodyInherited === '1';
      const isBodyText = source.dataset.styleKind === 'body_text'
        && (!isInheritedBodyText || !ALLOW_INHERITED_BODY_FONT_BACKOFF);
      const minLineRatio = source.dataset.equationDense === '1' ? 1.02 : 1.1;
      const ownBox = elementBoxInPage(source);
      const firstLineTopCollision = !isBodyText
        && collision.rect
        && collision.rect.top < ownBox.top - 1;
      // Increase leading when first-line ink crosses the source box's top edge.
      if (firstLineTopCollision && lineRatio < 1.85 - 0.001) {
        lineRatio = Math.min(1.85, lineRatio + 0.025);
      } else if (lineRatio > minLineRatio + 0.001) {
        lineRatio = Math.max(minLineRatio, lineRatio - 0.025);
      } else if (ALLOW_INHERITED_BODY_FONT_BACKOFF && isInheritedBodyText && fontSize > minFont + 0.001) {
        // 先压缩行距至可读下限，仍碰撞时再局部回退字号，避免短段无故明显小于正文。
        fontSize = Math.max(minFont, fontSize - 0.25);
      } else if (isBodyText) {
        // 最终安全检查同样禁止单独缩小正文。行距到底仍冲突时放弃处理该正文块，
        // 避免最后一道检查重新破坏二次迭代已经保证的统一字号。
        exhausted.add(source);
        scanIndex += 1;
        continue;
      } else if (fontSize > minFont + 0.001) {
        fontSize = Math.max(minFont, fontSize - 0.25);
      } else {
        exhausted.add(source);
        scanIndex += 1;
        continue;
      }
      applyGroup([source], fontSize, lineRatio);
      // Only this source moved, so it is the sole node that needs another
      // glyph-level probe before the audit advances to the next source.
      if (document.body.classList.contains('layout-debug') && source.classList) {
        source.classList.add('fit-limiter');
        source.dataset.fitLabel = 'FINAL collision backoff';
        source.dataset.fitDebug = [
          'final glyph collision backoff',
          `font=${fontSize.toFixed(2)}`,
          `line=${lineRatio.toFixed(3)}`,
          `blocker=${collision.blockerName}`,
          `self=${blockDebugName(source)}`,
        ].join(' ');
        setDiagnosticTitle(source, source.dataset.fitDebug);
      }
    }
  }

  function refreshLayoutPageScales(pageWraps = null) {
    const wraps = pageWraps || [...document.querySelectorAll('.layout-page-wrap')];
    for (const wrap of wraps) {
      const page = wrap?.querySelector?.('.layout-page');
      page?._litmtransRefreshLayoutScale?.(false);
    }
  }

  // This is the only text-fitting rule set used by the Zotero reader. The
  // surrounding scaling and scheduling code adapts it to the Zotero host.
  function runLayoutParityEngine(pageWraps = null, persist = false) {
    activeFitPages = pageWraps ? new Set(pageWraps) : null;
    try {
      const debugMode = document.body.classList.contains('layout-debug');
      const strictSourceFit = document.body.classList.contains('layout-source-strict-fit');
      // Both parsed-source and translated reading views should start compact,
      // then fill until actual glyphs collide. The explicit strict-source view
      // remains an opt-in no-overflow inspection mode.
      const collisionFirstTextFit = !strictSourceFit;
      for (const node of scopedNodes('.layout-flow-stream[data-body-font-candidate="1"], .layout-flow-stream[data-single-column-body-candidate="1"]')) {
        node.style.textAlign = '';
        delete node.dataset.bodyStyleInherited;
      }
      const fittedTexts = new Map();
      const rememberLowerBlockStop = (node, result) => {
        if (stoppedAtNextLowerBlock(node, result)) fittedTexts.set(node, result.fontSize);
      };
      clearAllCollisionDebugLayers();
      tuneEach('.layout-block.type-page_header, .layout-block.type-header, .layout-block.type-page_footer, .layout-block.type-footer, .layout-block.type-page_footnote, .layout-block.type-page_number', {
        step: .25, minFont: 2.5, maxFont: 20, minLineRatio: pageFurnitureMinLineRatio, maxLineRatio: 2, lineStep: .025,
        startFromMinimum: true, coupleFontAndLine: true, allowOverflow: true, stopWhenFilled: false,
        boundNodeBox: true, avoidBlockOverlap: true, avoidPageOverflow: true, showLimiter: debugMode
      });

      // Apply the page scale before measuring glyphs. Geometry helpers convert
      // the result back to source coordinates, so view scaling does not alter
      // fixed tolerances.
      refreshLayoutPageScales(pageWraps);
      resetBodyIterationInspection(scopedNodes(
        '.layout-flow-stream[data-style-kind="body_text"][data-flow-kind="text"]:not([data-body-inherited="1"])'
      ));
      demoteFalseSingleLineText();
      const titleFitOptions = {
        step: 0.25,
        minFont: 6.0,
        maxFont: 28.0,
        lineStep: 0.025,
        minLineRatio: 1.05,
        maxLineRatio: 1.35,
        // MinerU title boxes commonly describe the source ink band and are
        // only 10-12px tall.  Let translated headings extend beyond that box;
        // their actual glyphs are still checked against every other block's
        // bbox and against the page boundary below.
        allowOverflow: true,
        stopWhenFilled: false,
        avoidBlockOverlap: true,
        avoidPageOverflow: true,
        checkAllTextForCollisions: true,
        enforceInitialCollisionBackoff: true,
        showLimiter: debugMode
      };
      // Article titles retain their own scale.  Every other heading shares one
      // document-wide font/line-height pair, limited by the first heading that
      // reaches another block.  Group peers remain barriers so adjacent
      // section/subsection headings cannot overlap each other.
      tuneEach('.layout-block.type-title.main-title', titleFitOptions);
      tuneGroup('.layout-block.type-title:not(.main-title)', {
        ...titleFitOptions,
        includeGroupPeers: true
      });
      expandUnderfilledTitles('.layout-block.type-title:not(.main-title)', {
        ...titleFitOptions,
        maxFont: 42.0,
        titleFillAreaThreshold: 0.42,
        titleFillDimensionThreshold: 0.72
      });
      const titleClusters = clusterLayoutReaderTitles(scopedNodes('.layout-block.type-title'));
      keepShortTitlesOnOneLine('.layout-block.type-title:not(.main-title)', {
        maxCharacters: 12,
        maxBorrowPx: 18,
        maxWidthRatio: 1.35,
      });
      // 先收敛参考文献，避免其初始溢出误压邻近日期块及全篇正文的统一字号。
      tuneGroup('.layout-flow-stream[data-flow-kind="ref_text"]', {
        step: 0.25,
        minFont: 4.8,
        maxFont: 12,
        lineStep: 0.025,
        minLineRatio: 1.1,
        maxLineRatio: 1.65,
        allowOverflow: false,
        avoidBlockOverlap: true,
        showLimiter: debugMode
      });
      const bodyFitOptions = {
        step: 0.5,
        minFont: collisionFirstTextFit ? 4.8 : undefined,
        minLineRatio: 1.1,
        maxFont: 13,
        lineStep: 0.04,
        maxLineRatio: 1.45,
        // 以原始可读字号作为统一基线。后续二次迭代只允许整组正文同步增大字号，
        // 避免从最小字号起步时被邻近表格或题注不必要地压缩正文。
        allowOverflow: !strictSourceFit,
        avoidBlockOverlap: true,
        avoidPageOverflow: collisionFirstTextFit,
        includeGroupPeers: collisionFirstTextFit,
        // 两栏正文由各自的框宽决定换行；相邻栏的文字不再成为全篇字号上限。
        // 同列上下块、重叠源框及页面边界仍照常保护。
        bodyColumnIndependentFit: true,
        // 只有正文按逐行实际文字检测；其余文本类型保持按布局边框判定。
        bodyTextCollisionGeometry: true,
        // 首轮统一字号本身也可能碰撞，因此先对整组字号做全局安全回退，
        // 再进入“统一字号、局部调行距”的正文二次迭代。
        enforceInitialCollisionBackoff: collisionFirstTextFit,
        // 标题与正文的边界经常完全相邻，首行字形顶部允许少量光学悬出；
        // 正文向下增长，因此仍严格保护底边和左右边界。
        ignoreTopOverflow: collisionFirstTextFit,
        sharedEdgeTolerance: 4.0,
        sharedHorizontalEdgeTolerance: 3.0,
        // 对未填满正文执行二次迭代，但所有正文始终共享同一个字号。
        continueUnderfilledNodes: collisionFirstTextFit,
        minTextFillRatio: 0.85,
        collisionMinLineRatio: 1.1,
        // 首轮共享增长只改字号；二次迭代发生碰撞时，仅允许碰撞源局部降低行距，
        // 禁止任何正文块单独降低字号。
        coupleFontAndLine: true,
        // 首轮字体碰撞后不再对整组放大行距，正文二次迭代会单独处理碰撞源行距。
        skipLineExpansionAfterFontCollision: true,
        showLimiter: debugMode
      };
      tuneGroup('.layout-flow-stream[data-style-kind="body_text"][data-flow-kind="text"]:not([data-body-inherited="1"]):not([data-offset-body-promoted="1"])', bodyFitOptions);
      // 主栏复用正文统一拟合；左侧已有块先按原规则完成拟合，不加入主栏组。
      tuneGroup('.layout-flow-stream[data-offset-body-role][data-style-kind="body_text"][data-flow-kind="text"]', bodyFitOptions);
      syncInheritedBodyFontToBodyGroup();
      tuneGroup('.layout-flow-stream[data-from-list="1"][data-flow-kind="text"]', {
        step: 0.35,
        minFont: collisionFirstTextFit ? 4.8 : undefined,
        minLineRatio: 1.1,
        maxFont: 13,
        lineStep: 0.035,
        maxLineRatio: 1.85,
        allowOverflow: !strictSourceFit,
        avoidBlockOverlap: true,
        avoidPageOverflow: collisionFirstTextFit,
        includeGroupPeers: collisionFirstTextFit,
        ignoreTopOverflow: collisionFirstTextFit,
        startFromMinimum: collisionFirstTextFit,
        stopWhenFilled: !collisionFirstTextFit,
        showLimiter: debugMode
      });
      // A recognized contents stream owns its row grid, indentation and page
      // column.  Treating it as generic multi-line prose lets the fitter
      // change its fixed 8.2px/1.22 baseline and can clip a dense directory.
      tuneEach('.layout-flow-stream.debug-text[data-flow-kind="text"][data-original-lines="multi"], .layout-flow-stream[data-abstract-body="1"]:not([data-style-kind="body_text"]):not([data-original-lines="multi"])', {
        onFitted: rememberLowerBlockStop,
        boundNodeBottom: true,
        step: 0.35,
        minFont: collisionFirstTextFit ? 4.8 : undefined,
        minLineRatio: proseFitMinLineRatio,
        maxFont: 13,
        lineStep: 0.035,
        maxLineRatio: 1.85,
        allowOverflow: !strictSourceFit,
        avoidBlockOverlap: true,
        avoidPageOverflow: collisionFirstTextFit,
        ignoreTopOverflow: collisionFirstTextFit,
        startFromMinimum: collisionFirstTextFit,
        stopWhenFilled: !collisionFirstTextFit,
        showLimiter: debugMode
      });
      tuneEach('.layout-block.type-text[data-original-lines="multi"], .layout-block.type-text[data-abstract-body="1"], .layout-block.type-abstract', {
        onFitted: rememberLowerBlockStop,
        boundNodeBottom: true,
        step: 0.35,
        minFont: collisionFirstTextFit ? 4.8 : undefined,
        minLineRatio: proseFitMinLineRatio,
        maxFont: 13,
        lineStep: 0.035,
        maxLineRatio: 1.85,
        allowOverflow: !strictSourceFit,
        avoidBlockOverlap: true,
        avoidPageOverflow: collisionFirstTextFit,
        ignoreTopOverflow: collisionFirstTextFit,
        startFromMinimum: collisionFirstTextFit,
        stopWhenFilled: !collisionFirstTextFit,
        showLimiter: debugMode
      });
      const tuneCaptionGroup = (selector) => tuneGroup(selector, {
        step: 0.25,
        minFont: 5.2,
        maxFont: 10.5,
        lineStep: 0.025,
        minLineRatio: 1.1,
        maxLineRatio: 1.55,
        allowOverflow: false,
        avoidBlockOverlap: true,
        markAll: true,
        labelPrefix: 'CAP',
        showLimiter: debugMode
      });
      tuneCaptionGroup('.layout-block.type-table_caption');
      tuneCaptionGroup('.layout-block.type-table_footnote');
      tuneCaptionGroup('.layout-block.type-chart_caption');
      tuneCaptionGroup('.layout-block.type-image_caption');
      tuneCaptionGroup('.layout-block.type-image_footnote');
      clampTranslatedOverflow();
      clampTranslatedCodeOverflow();
      enforceFinalTextCollisionSafety();
      applyFinalTextClearance(fittedTexts);
      publishBodyIterationInspection(scopedNodes(
        '.layout-flow-stream[data-style-kind="body_text"][data-flow-kind="text"]:not([data-body-inherited="1"])'
      ));
      if (persist) saveFitCache();
      return titleClusters;
    } catch (error) {
      if (!document.body.classList.contains('layout-debug')) return;
      for (const node of document.querySelectorAll('.layout-flow-stream')) {
        node.classList.add('fit-limiter');
        node.dataset.fitLabel = 'ERROR';
        node.dataset.fitDebug = String(error && error.message ? error.message : error);
        setDiagnosticTitle(node, node.dataset.fitDebug);
      }
    } finally {
      publishCompactLayoutDebugLabels();
      activeFitPages = null;
    }

  }

  // Route the inspection hook through the same fitter used by rendering and
  // ResizeObserver. A second set of font calculations on window resize could
  // overwrite a just-computed single- or dual-pane fit.
  window.__mineruRunLayoutFill = () => {
    const pages = [...document.querySelectorAll('#translation-layout .layout-page')];
    return ensureLayoutFit(pages);
  };
})();
