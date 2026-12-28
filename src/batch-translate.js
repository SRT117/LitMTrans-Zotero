(function () {
  "use strict";

  const args = (window.arguments && window.arguments[0]) || {};
  const controller = args.controller || null;
  const target = args.target || null;
  const STATUS_LABELS = {
    queued: "等待中",
    converting: "转换CAJ",
    parsing: "解析中",
    translating: "翻译中",
    exporting: "生成PDF",
    completed: "已完成",
    skipped: "已跳过",
    failed: "失败",
    stopping: "停止中",
    cancelled: "已停止"
  };

  let options = null;
  let candidateResult = { rawCount: 0, entries: [], skipped: [] };
  let unsubscribe = null;
  let isRunningView = false;
  let modelRequest = 0;
  let candidateRequest = 0;
  let loadingModels = false;

  const $ = id => document.getElementById(id);

  function option(value, label = value, disabled = false) {
    const el = document.createElementNS("http://www.w3.org/1999/xhtml", "option");
    el.value = value;
    el.textContent = label;
    el.disabled = disabled;
    return el;
  }

  function setHidden(el, hidden) {
    if (!el) return;
    if (hidden) el.setAttribute("hidden", "hidden");
    else el.removeAttribute("hidden");
  }

  function setError(message) {
    const el = $("batch-error");
    el.textContent = message || "";
    setHidden(el, !message);
  }

  function selectedParser() {
    const id = $("batch-parse-provider").value;
    return options?.parsers?.find(row => row.id === id) || null;
  }

  function selectedProvider() {
    const id = $("batch-provider").value;
    return options?.providers?.find(row => row.id === id) || null;
  }

  function selectedMode() {
    return $("batch-mode-stream").checked ? "stream" : "layout";
  }

  function updateFormState() {
    if (!options) return;
    const parser = selectedParser();
    const provider = selectedProvider();

    setHidden($("batch-parser-url"), !parser?.url);
    setHidden($("batch-provider-url"), !provider?.url);
    $("batch-parser-hint").classList.toggle("info", Boolean(parser?.ready));
    $("batch-parser-hint").textContent = parser?.hint || "";
    setHidden($("batch-parser-hint"), !parser?.hint);
    setHidden($("batch-token-field"), !parser?.url);
    const api = provider && !provider.disabled && !provider.isMachine;
    const baseURL = $("batch-base-url").value.trim();
    const key = $("batch-key").value.trim();
    const inherited = api && !key && provider.hasAPIKey && baseURL && controller.batchAPIKey(provider.id, baseURL);
    $("batch-key").placeholder = inherited ? "已使用工作台密钥" : "请输入API密钥";
    const invalidURL = api && baseURL && !$("batch-base-url").validity.valid;
    const apiReady = Boolean(api && baseURL && !invalidURL && (key || inherited));
    setHidden($("batch-api-fields"), !api);
    setHidden($("batch-source-label"), provider?.id !== "edge_local");
    setHidden($("batch-source"), provider?.id !== "edge_local");
    $("batch-refresh-models").disabled = loadingModels || !apiReady;
    const hint = options.webUser && provider?.id === "deepseek"
      ? "批量翻译使用DeepSeek API，可能产生费用。工作台仍使用网页模式。" : provider?.hint;
    $("batch-provider-hint").classList.toggle("info", !api);
    $("batch-provider-hint").textContent = invalidURL ? "请输入完整的API地址，例如https://api.example.com/v1。" : hint || "";
    setHidden($("batch-provider-hint"), !invalidURL && !hint);

    const isBabelDoc = parser?.id === "babeldoc";
    $("batch-mode-stream").disabled = isBabelDoc;
    if (isBabelDoc && $("batch-mode-stream").checked) {
      $("batch-mode-layout").checked = true;
    }
    const isStreamMode = selectedMode() === "stream";
    setHidden($("batch-fast-group"), isStreamMode || !api || !controller.batchFastLayout(provider.id, baseURL));
    setHidden($("batch-strategy-field"), !api || (!$("batch-fast-group").hidden && $("batch-fast").checked));
    setHidden($("batch-mode-hint"), !isStreamMode);

    const hasEntries = candidateResult.entries.length > 0;
    const parserReady = parser && !parser.disabled && (parser.ready || $("batch-token").value.trim());
    const providerReady = provider && !provider.disabled && (provider.isMachine || (apiReady && $("batch-model").value.trim()));
    $("batch-btn-start").disabled = !(hasEntries && parserReady && providerReady);
    fitWindowHeight();
  }

  function fitWindowHeight() {
    if (isRunningView) return;
    try {
      const root = $("batch-root");
      if (!root) return;
      const chromeOffset = Math.max(0, (window.outerHeight || 0) - (window.innerHeight || 0));
      root.style.height = "max-content";
      const contentHeight = root.scrollHeight;
      root.style.removeProperty("height");
      const targetHeight = Math.min(700, window.screen.availHeight - 40, contentHeight + chromeOffset + 2);
      if (Math.abs((window.outerHeight || 0) - targetHeight) > 8) {
        window.resizeTo(window.outerWidth || 440, targetHeight);
      }
    }
    catch (_) {}
  }

  function formOptions() {
    return {
      targetLanguage: $("batch-target").value,
      translationMode: $("batch-strategy").value,
      machineSourceLanguage: $("batch-source").value,
      deepseekFastLayoutTranslation: $("batch-fast").checked,
      baseURL: $("batch-base-url").value.trim(),
      parseProvider: $("batch-parse-provider").value,
      provider: $("batch-provider").value,
      model: $("batch-model").value.trim(),
      mode: selectedMode(),
      includeSubcollections: $("batch-include-subcollections").checked,
      skipParsed: true,
      skipTranslated: true,
      generatePDF: selectedMode() === "layout"
    };
  }

  function populateOptions() {
    options = controller.getBatchTranslationOptions();
    const saved = options.saved;
    $("batch-fast").checked = options.deepseekFastLayoutTranslation;
    const languages = new Set(["英文", "简体中文", "繁体中文", "日文", "韩文", "德文", "法文", "西班牙文", "意大利文", "葡萄牙文", "俄文", options.machineSourceLanguage, options.targetLanguage]);
    $("batch-source").replaceChildren(...Array.from(languages, name => option(name)));
    $("batch-source").value = options.machineSourceLanguage;
    $("batch-target").replaceChildren(...Array.from(languages, name => option(name)));
    $("batch-target").value = options.targetLanguage;
    $("batch-strategy").value = options.translationMode;

    const parserSelect = $("batch-parse-provider");
    parserSelect.replaceChildren(...options.parsers.map(row => option(row.id, row.name, row.disabled)));
    parserSelect.value = options.parsers.find(p => p.id === saved.parseProvider && !p.disabled)?.id || options.defaultParseProvider;

    const providerSelect = $("batch-provider");
    providerSelect.replaceChildren(...options.providers.map(row => option(row.id, row.name, row.disabled)));
    providerSelect.value = options.providers.find(p => p.id === saved.provider && !p.disabled)?.id || options.defaultProvider;
    $((saved.mode || options.defaultMode) === "stream" ? "batch-mode-stream" : "batch-mode-layout").checked = true;
    $("batch-include-subcollections").checked = saved.includeSubcollections ?? false;

    applyParser();
    applyProvider();
    updateFormState();
    void loadCandidates();
  }

  function applyParser() {
    const parser = selectedParser();
    $("batch-token").value = parser.token || "";
    $("batch-token").placeholder = parser.ready ? "已使用工作台令牌" : "请输入访问令牌";
  }

  function resetModels() {
    ++modelRequest;
    loadingModels = false;
    $("batch-refresh-models").textContent = "获取模型";
    setHidden($("batch-model-list"), true);
    setHidden($("batch-model"), false);
  }

  function applyProvider() {
    const provider = selectedProvider();
    $("batch-base-url").value = provider.baseURL;
    $("batch-key").value = provider.apiKey || "";
    $("batch-model").value = provider.model;
    resetModels();
  }

  function refreshSharedSettings() {
    if (!options || isRunningView) return;
    const fresh = controller.getBatchTranslationOptions();
    for (const parser of options.parsers) {
      parser.ready = fresh.parsers.find(row => row.id === parser.id).ready;
    }
    applyParser();
    for (const provider of options.providers) {
      const next = fresh.providers.find(row => row.id === provider.id);
      provider.hasAPIKey = next.hasAPIKey;
      if (provider.edited || (provider.baseURL === next.baseURL && provider.model === next.model)) continue;
      Object.assign(provider, next);
      if (provider === selectedProvider()) applyProvider();
    }
    const previousTarget = $("batch-target").value;
    for (const [id, name] of [["batch-source", "machineSourceLanguage"], ["batch-target", "targetLanguage"], ["batch-strategy", "translationMode"]]) {
      const select = $(id);
      if (select.value === options[name] && fresh[name] !== options[name]) {
        if (![...select.options].some(item => item.value === fresh[name])) select.append(option(fresh[name]));
        select.value = fresh[name];
      }
      options[name] = fresh[name];
    }
    if ($("batch-fast").checked === options.deepseekFastLayoutTranslation) $("batch-fast").checked = fresh.deepseekFastLayoutTranslation;
    options.deepseekFastLayoutTranslation = fresh.deepseekFastLayoutTranslation;
    if (previousTarget !== $("batch-target").value) void loadCandidates();
    updateFormState();
  }

  function saveOptions() {
    const choices = formOptions();
    const provider = selectedProvider();
    if (!provider.isMachine && (!$("batch-base-url").validity.valid || (!choices.baseURL && $("batch-key").value.trim()))) {
      throw new Error("请填写完整的API地址。");
    }
    const token = $("batch-token").value.trim();
    const apiKey = $("batch-key").value.trim();
    controller.saveBatchTranslationOptions(choices, { token, apiKey });
    provider.edited = false;
    Object.assign(options, {
      targetLanguage: choices.targetLanguage, machineSourceLanguage: choices.machineSourceLanguage,
      translationMode: choices.translationMode, deepseekFastLayoutTranslation: choices.deepseekFastLayoutTranslation
    });
    if (token) {
      selectedParser().ready = true;
      selectedParser().token = "";
      applyParser();
    }
    if (apiKey) {
      provider.hasAPIKey = true;
      provider.apiKey = "";
      $("batch-key").value = "";
    }
    return choices;
  }

  async function loadCandidates() {
    const request = ++candidateRequest;
    setError("");
    candidateResult = { entries: [], skipped: [] };
    $("batch-btn-start").disabled = true;
    $("batch-summary").textContent = "正在检查译文…";
    setHidden($("batch-skipped-section"), true);
    const includeSubcollections = Boolean($("batch-include-subcollections").checked);
    try {
      const result = await controller.collectBatchCandidates(target, {
        includeSubcollections, mode: selectedMode(), targetLanguage: $("batch-target").value
      });
      if (request !== candidateRequest) return;
      candidateResult = result;
    }
    catch (error) {
      if (request !== candidateRequest) return;
      setError(error?.message || String(error));
    }

    const prefix = target?.source === "collection" && target.collectionName
      ? `分类“${target.collectionName}”：`
      : "";
    const skipCount = candidateResult.skipped.length;
    const cajCount = candidateResult.entries.filter(row => row.isCAJ).length;
    const cajSuffix = cajCount ? `（含${cajCount}篇CAJ，将自动转PDF）` : "";
    const pdfOnly = candidateResult.entries.filter(row => row.pdfOnly).length;
    const translated = candidateResult.skipped.filter(row => row.translated).length;
    const counts = [`待翻译${candidateResult.entries.length - pdfOnly}篇${cajSuffix}`];
    if (pdfOnly) counts.push(`${pdfOnly}篇仅需生成PDF`);
    if (translated) counts.push(`${translated}篇已有译文，已跳过`);
    if (skipCount > translated) counts.push(`另跳过${skipCount - translated}篇`);
    $("batch-summary").textContent = prefix + counts.join(" · ");
    $("batch-btn-start").textContent = pdfOnly && pdfOnly === candidateResult.entries.length ? "生成PDF" : "开始翻译";

    const skippedList = $("batch-skipped-list");
    skippedList.replaceChildren(...candidateResult.skipped.map(row => {
      const li = document.createElement("li");
      li.textContent = `${row.title}（${row.reason}）`;
      return li;
    }));
    $("batch-skipped-summary").textContent = `查看跳过的${skipCount}篇文献`;
    setHidden($("batch-skipped-section"), skipCount === 0);
    updateFormState();
  }

  function renderProgress(snapshot) {
    if (!snapshot) return;
    if (!isRunningView) {
      isRunningView = true;
      try { window.resizeTo(Math.max(window.outerWidth || 0, 560), Math.max(window.outerHeight || 0, 520)); }
      catch (_) {}
    }
    setHidden($("batch-config-view"), true);
    setHidden($("batch-progress-view"), false);
    setHidden($("batch-btn-save"), true);
    setHidden($("batch-btn-cancel"), true);
    setHidden($("batch-btn-start"), true);

    const total = Math.max(1, Number(snapshot.total || 0));
    const finished = (snapshot.completed || 0) + (snapshot.skipped || 0) + (snapshot.failed || 0)
      + (snapshot.items || []).filter(item => item.status === "cancelled").length;
    const pct = Math.round((finished / total) * 100);
    $("batch-progress-bar").style.width = `${pct}%`;

    const running = Boolean(snapshot.running);
    const installing = running && snapshot.items.find(row => row.status === "parsing" && row.installProgress != null);
    setHidden($("batch-install"), !installing);
    if (installing) {
      $("batch-install-percent").textContent = `${installing.installProgress}%`;
      $("batch-install-bar").value = installing.installProgress;
      $("batch-install-message").textContent = installing.message;
    }
    const hasRetryable = !running && (snapshot.items || []).some(item => item.status === "failed" || item.status === "cancelled");
    setHidden($("batch-btn-stop"), !running);
    $("batch-btn-stop").disabled = Boolean(snapshot.cancelled);
    setHidden($("batch-btn-close"), running);
    setHidden($("batch-btn-retry"), !hasRetryable);

    if (running) {
      $("batch-progress-label").textContent = `正在处理 ${finished}/${snapshot.total}`;
      $("batch-summary").textContent = "关闭窗口后，进度将显示在Zotero右下角";
    }
    else if (snapshot.cancelled) {
      $("batch-progress-label").textContent = `已停止（${finished}/${snapshot.total}）`;
      $("batch-summary").textContent = "可重试未完成或失败的文献";
    }
    else {
      $("batch-progress-label").textContent = `已完成（${finished}/${snapshot.total}）`;
      $("batch-summary").textContent = "批量翻译任务已结束";
    }

    const cancelledCount = (snapshot.items || []).filter(item => item.status === "cancelled").length;
    const parts = [`成功${snapshot.completed || 0}`];
    if (snapshot.skipped) parts.push(`跳过${snapshot.skipped}`);
    if (snapshot.failed) parts.push(`失败${snapshot.failed}`);
    if (cancelledCount) parts.push(`停止${cancelledCount}`);
    $("batch-progress-counts").textContent = parts.join(" · ");

    const list = $("batch-item-list");
    if (list.dataset.batchId !== snapshot.id) {
      list.dataset.batchId = snapshot.id;
      list.replaceChildren(...snapshot.items.map(item => {
        const element = tag => document.createElementNS("http://www.w3.org/1999/xhtml", tag);
        const li = element("li");
        li.className = "batch-item-row";
        const title = element("div");
        title.className = "batch-item-title";
        title.textContent = item.title;
        title.title = item.title;
        const stop = element("button");
        stop.type = "button";
        stop.className = "batch-item-stop";
        stop.textContent = "停止";
        stop.setAttribute("aria-label", `停止处理《${item.title}》`);
        stop.addEventListener("click", () => controller.stopBatchItem(item.documentID));
        const msg = element("div");
        msg.className = "batch-item-message";
        li.append(title, element("span"), stop, msg);
        return li;
      }));
    }
    snapshot.items.forEach((item, index) => {
      const [, status, stop, msg] = list.children[index].children;
      status.className = `batch-item-status status-${item.status}`;
      status.textContent = STATUS_LABELS[item.status] || item.status;
      setHidden(stop, !running || ["completed", "failed", "skipped", "cancelled", "stopping"].includes(item.status));
      msg.textContent = item === installing ? "等待解析包安装完成" : item.message === status.textContent ? "" : item.message || "";
      msg.title = msg.textContent;
    });
  }

  async function refreshModels() {
    const provider = selectedProvider();
    if (!provider || provider.isMachine || provider.disabled) return;
    const button = $("batch-refresh-models");
    const request = ++modelRequest;
    loadingModels = true;
    button.disabled = true;
    button.textContent = "刷新中…";
    setError("");
    try {
      const models = await controller.listBatchModels(provider.id, $("batch-base-url").value.trim(), $("batch-key").value.trim());
      if (request !== modelRequest || provider !== selectedProvider()) return;
      if (!models.length) throw new Error("服务未返回可用模型");
      const list = $("batch-model-list");
      list.replaceChildren(...models.map(id => option(id)), option("", "手动输入…"));
      list.value = controller.chooseListedModel(provider.id, models, $("batch-model").value) || models[0];
      if (!list.value) list.value = models[0];
      provider.model = $("batch-model").value = list.value;
      provider.edited = true;
      $("batch-btn-save").textContent = "保存设置";
      setHidden(list, false);
      setHidden($("batch-model"), true);
      updateFormState();
    }
    catch (error) {
      if (request !== modelRequest || provider !== selectedProvider()) return;
      setError(`获取模型列表失败：${error?.message || error}`);
      fitWindowHeight();
    }
    finally {
      if (request === modelRequest && provider === selectedProvider()) {
        loadingModels = false;
        button.textContent = "刷新列表";
        updateFormState();
      }
    }
  }

  async function startBatch() {
    setError("");
    const parser = selectedParser();
    const provider = selectedProvider();
    if (!parser || !provider) return;
    $("batch-btn-start").disabled = true;
    try {
      const choices = saveOptions();
      const snapshot = await controller.startBatchTranslation({
        ...choices,
        deepseekFastLayoutTranslation: !$("batch-fast-group").hidden && choices.deepseekFastLayoutTranslation,
        entries: candidateResult.entries
      });
      renderProgress(snapshot);
    }
    catch (error) {
      setError(error?.message || String(error));
      updateFormState();
    }
  }

  function bindEvents() {
    window.addEventListener("focus", refreshSharedSettings);
    $("batch-open-guide").addEventListener("click", async () => {
      try { await controller.openTokenGuide(); }
      catch (error) { setError(error.message || "无法打开令牌创建指南"); }
    });
    window.addEventListener("litmtrans-show-batch", () => {
      renderProgress(controller.getBatchSnapshot());
    });
    $("batch-config-view").addEventListener("input", () => {
      $("batch-btn-save").textContent = "保存设置";
    });
    $("batch-btn-save").addEventListener("click", () => {
      try {
        saveOptions();
        updateFormState();
        setError("");
        $("batch-btn-save").textContent = "已保存";
      }
      catch (error) { setError(error.message); }
    });
    $("batch-token").addEventListener("input", () => {
      selectedParser().token = $("batch-token").value;
      updateFormState();
    });
    for (const id of ["batch-base-url", "batch-key", "batch-model"]) {
      $(id).addEventListener("input", () => {
        const provider = selectedProvider();
        provider.edited = true;
        if (id === "batch-base-url" && provider.apiKey) {
          $("batch-key").value = "";
        }
        provider.baseURL = $("batch-base-url").value.trim();
        provider.apiKey = $("batch-key").value.trim();
        provider.model = $("batch-model").value.trim();
        if (id !== "batch-model") resetModels();
        setError("");
        updateFormState();
      });
    }
    $("batch-model-list").addEventListener("change", () => {
      const model = $("batch-model-list").value;
      if (model) selectedProvider().model = $("batch-model").value = model;
      else {
        resetModels();
        $("batch-model").select();
      }
      updateFormState();
    });
    $("batch-parse-provider").addEventListener("change", () => {
      applyParser();
      const previous = selectedMode();
      updateFormState();
      if (previous !== selectedMode()) void loadCandidates();
    });
    $("batch-provider").addEventListener("change", () => {
      setError("");
      applyProvider();
      updateFormState();
    });
    $("batch-fast").addEventListener("change", updateFormState);
    $("batch-target").addEventListener("change", () => void loadCandidates());
    for (const id of ["batch-mode-layout", "batch-mode-stream"]) {
      $(id).addEventListener("change", () => {
        updateFormState();
        void loadCandidates();
      });
    }
    $("batch-include-subcollections").addEventListener("change", () => void loadCandidates());
    $("batch-refresh-models").addEventListener("click", () => void refreshModels());
    $("batch-parser-url").addEventListener("click", () => controller.openExternalURL(selectedParser().url));
    $("batch-provider-url").addEventListener("click", () => controller.openExternalURL(selectedProvider().url));
    $("batch-btn-cancel").addEventListener("click", () => window.close());
    $("batch-btn-close").addEventListener("click", () => window.close());
    $("batch-btn-start").addEventListener("click", () => void startBatch());
    $("batch-btn-stop").addEventListener("click", () => {
      $("batch-btn-stop").disabled = true;
      controller?.stopBatchTranslation?.();
    });
    $("batch-btn-retry").addEventListener("click", async () => {
      setError("");
      try {
        const snapshot = await controller?.retryFailedBatchItems?.();
        if (snapshot) renderProgress(snapshot);
      }
      catch (error) {
        setError(error?.message || String(error));
      }
    });
    window.addEventListener("unload", () => {
      try { unsubscribe?.(); } catch (_) {}
      unsubscribe = null;
      controller.onBatchDialogClosed(window);
    });
  }

  function init() {
    if (!controller) {
      setError("无法连接LitMTrans控制器，请关闭窗口后重试。");
      return;
    }
    bindEvents();
    unsubscribe = controller.subscribeBatchState(snapshot => {
      if (isRunningView) renderProgress(snapshot);
    });
    if (args.initialState) {
      renderProgress(args.initialState);
      return;
    }
    setHidden($("batch-collection-options"), target?.source !== "collection");
    populateOptions();
  }

  document.addEventListener("DOMContentLoaded", init);
})();
