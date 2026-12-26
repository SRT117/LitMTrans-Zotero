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

    $("batch-parser-hint").textContent = parser?.hint || "";
    setHidden($("batch-parser-hint"), !parser?.hint);
    setHidden($("batch-open-settings-parser"), !parser || parser.ready || parser.disabled);

    $("batch-provider-hint").textContent = provider?.hint || "";
    setHidden($("batch-provider-hint"), !provider?.hint);
    setHidden($("batch-open-settings-provider"), !provider || provider.isMachine || provider.disabled || provider.ready);

    const showModel = Boolean(provider && !provider.isMachine && !provider.disabled);
    setHidden($("batch-model-field"), !showModel);

    const isBabelDoc = parser?.id === "babeldoc";
    $("batch-mode-stream").disabled = isBabelDoc;
    if (isBabelDoc && $("batch-mode-stream").checked) {
      $("batch-mode-layout").checked = true;
    }
    const isStreamMode = selectedMode() === "stream";
    setHidden($("batch-fast-group"), isStreamMode || !provider?.supportsFastLayout);
    setHidden($("batch-mode-hint"), !isStreamMode);

    const hasEntries = candidateResult.entries.length > 0;
    const parserReady = Boolean(parser && !parser.disabled && parser.ready);
    const providerReady = Boolean(provider && !provider.disabled && provider.ready);
    const modelReady = !showModel || Boolean($("batch-model").value.trim());
    $("batch-btn-start").disabled = !(hasEntries && parserReady && providerReady && modelReady);
    fitWindowHeight();
  }

  function fitWindowHeight() {
    if (isRunningView) return;
    try {
      const root = $("batch-root");
      if (!root) return;
      const chromeOffset = Math.max(0, (window.outerHeight || 0) - (window.innerHeight || 0));
      const main = $("batch-config-view");
      const targetHeight = Math.min(560, root.scrollHeight + main.scrollHeight - main.clientHeight + chromeOffset + 2);
      if (Math.abs((window.outerHeight || 0) - targetHeight) > 8) {
        window.resizeTo(window.outerWidth || 440, targetHeight);
      }
    }
    catch (_) {}
  }

  function formOptions() {
    return {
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

  function populateOptions(current) {
    const next = controller.getBatchTranslationOptions();
    if (current && JSON.stringify(next) === JSON.stringify(options)) return;
    if (next.deepseekFastLayoutTranslation !== options?.deepseekFastLayoutTranslation) {
      $("batch-fast").checked = next.deepseekFastLayoutTranslation;
    }
    options = next;
    const saved = current || options.saved;

    const parserSelect = $("batch-parse-provider");
    parserSelect.replaceChildren(...options.parsers.map(row => option(row.id, row.name, row.disabled)));
    parserSelect.value = options.parsers.find(p => p.id === saved.parseProvider && !p.disabled)?.id || options.defaultParseProvider;

    const providerSelect = $("batch-provider");
    providerSelect.replaceChildren(...options.providers.map(row => option(row.id, row.name, row.disabled)));
    providerSelect.value = options.providers.find(p => p.id === saved.provider && !p.disabled)?.id || options.defaultProvider;
    $((saved.mode || options.defaultMode) === "stream" ? "batch-mode-stream" : "batch-mode-layout").checked = true;
    $("batch-include-subcollections").checked = saved.includeSubcollections ?? false;

    applyProviderModelDefault(saved.provider === providerSelect.value ? saved.model : "");
    updateFormState();
    void loadCandidates();
  }

  function setModels(models, selected) {
    $("batch-model").replaceChildren(...models.map(id => option(id)));
    if (selected) $("batch-model").value = selected;
  }

  function applyProviderModelDefault(savedModel) {
    const provider = selectedProvider();
    const available = provider && !provider.isMachine && !provider.disabled;
    const model = available && (savedModel || provider.model || provider.defaultModel);
    setModels(model ? [model] : [], model);
    $("batch-refresh-models").textContent = "刷新列表";
    $("batch-refresh-models").disabled = !provider?.ready;
    if (available && provider.ready) void refreshModels();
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
        includeSubcollections, mode: selectedMode(), targetLanguage: options.targetLanguage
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
    setHidden($("batch-btn-cancel"), true);
    setHidden($("batch-btn-start"), true);

    const total = Math.max(1, Number(snapshot.total || 0));
    const finished = (snapshot.completed || 0) + (snapshot.skipped || 0) + (snapshot.failed || 0)
      + (snapshot.items || []).filter(item => item.status === "cancelled").length;
    const pct = Math.round((finished / total) * 100);
    $("batch-progress-bar").style.width = `${pct}%`;

    const running = Boolean(snapshot.running);
    const hasRetryable = !running && (snapshot.items || []).some(item => item.status === "failed" || item.status === "cancelled");
    setHidden($("batch-btn-stop"), !running);
    $("batch-btn-stop").disabled = Boolean(snapshot.cancelled);
    setHidden($("batch-btn-close"), running);
    setHidden($("batch-btn-retry"), !hasRetryable);

    if (running) {
      $("batch-progress-label").textContent = `正在处理 ${finished}/${snapshot.total}`;
      $("batch-summary").textContent = "关闭窗口不会中断后台翻译任务";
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
      msg.textContent = item.message === status.textContent ? "" : item.message || "";
      msg.title = msg.textContent;
    });
  }

  async function refreshModels() {
    const provider = selectedProvider();
    if (!provider || provider.isMachine || provider.disabled) return;
    const button = $("batch-refresh-models");
    const request = ++modelRequest;
    button.disabled = true;
    button.textContent = "刷新中…";
    setError("");
    try {
      const models = await controller.listBatchModels(provider.id, provider.baseURL);
      if (request !== modelRequest || provider !== selectedProvider()) return;
      if (!models.length) throw new Error("服务未返回可用模型");
      setModels(models, controller.chooseListedModel(provider.id, models, $("batch-model").value));
      updateFormState();
    }
    catch (error) {
      if (request !== modelRequest || provider !== selectedProvider()) return;
      setError(`获取模型列表失败：${error?.message || error}`);
      fitWindowHeight();
    }
    finally {
      if (request === modelRequest && provider === selectedProvider()) {
        button.textContent = "刷新列表";
        button.disabled = false;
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
      const choices = formOptions();
      controller.saveBatchTranslationOptions(choices);
      const snapshot = await controller.startBatchTranslation({
        ...choices,
        deepseekFastLayoutTranslation: provider.supportsFastLayout && choices.mode === "layout" && $("batch-fast").checked,
        baseURL: provider.baseURL,
        targetLanguage: options?.targetLanguage,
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
    window.addEventListener("litmtrans-show-batch", () => {
      if (!isRunningView) controller.saveBatchTranslationOptions(formOptions());
      renderProgress(controller.getBatchSnapshot());
    });
    $("batch-parse-provider").addEventListener("change", () => {
      const previous = selectedMode();
      updateFormState();
      if (previous !== selectedMode()) void loadCandidates();
    });
    $("batch-provider").addEventListener("change", () => {
      setError("");
      applyProviderModelDefault();
      updateFormState();
    });
    $("batch-model").addEventListener("change", updateFormState);
    for (const id of ["batch-mode-layout", "batch-mode-stream"]) {
      $(id).addEventListener("change", () => {
        updateFormState();
        void loadCandidates();
      });
    }
    $("batch-include-subcollections").addEventListener("change", () => void loadCandidates());
    $("batch-refresh-models").addEventListener("click", () => void refreshModels());
    $("batch-open-settings-parser").addEventListener("click", () => controller?.openPreferences?.());
    $("batch-open-settings-provider").addEventListener("click", () => controller?.openPreferences?.());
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
      if (!isRunningView && options) controller.saveBatchTranslationOptions(formOptions());
      try { unsubscribe?.(); } catch (_) {}
      unsubscribe = null;
      if (controller && controller.batchDialog === window) controller.batchDialog = null;
    });
    window.addEventListener("focus", () => {
      if (!isRunningView && options) populateOptions(formOptions());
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
