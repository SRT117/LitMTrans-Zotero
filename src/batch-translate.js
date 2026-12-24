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
    cancelled: "已停止"
  };

  let options = null;
  let candidateResult = { rawCount: 0, entries: [], skipped: [] };
  let unsubscribe = null;
  let isRunningView = false;

  const $ = id => document.getElementById(id);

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
    $("batch-mode-hint").textContent = isBabelDoc
      ? "BabelDoc本地解析仅支持排版翻译。"
      : (isStreamMode ? "流式翻译不生成排版译文PDF与对照PDF。" : "");
    setHidden($("batch-mode-hint"), !isBabelDoc && !isStreamMode);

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
      const targetHeight = Math.max(250, Math.min(480, Math.ceil(root.scrollHeight + chromeOffset + 2)));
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
    options = controller.getBatchTranslationOptions();
    const saved = current || options.saved;

    const parserSelect = $("batch-parse-provider");
    parserSelect.replaceChildren(...options.parsers.map(row => {
      const opt = document.createElement("option");
      opt.value = row.id;
      opt.textContent = row.name;
      if (row.disabled) opt.disabled = true;
      return opt;
    }));
    parserSelect.value = options.parsers.find(p => p.id === saved.parseProvider && !p.disabled)?.id || options.defaultParseProvider;

    const providerSelect = $("batch-provider");
    providerSelect.replaceChildren(...options.providers.map(row => {
      const opt = document.createElement("option");
      opt.value = row.id;
      opt.textContent = row.name;
      if (row.disabled) opt.disabled = true;
      return opt;
    }));
    providerSelect.value = options.providers.find(p => p.id === saved.provider && !p.disabled)?.id || options.defaultProvider;
    $((saved.mode || options.defaultMode) === "stream" ? "batch-mode-stream" : "batch-mode-layout").checked = true;
    $("batch-include-subcollections").checked = saved.includeSubcollections ?? false;

    applyProviderModelDefault();
    if (saved.provider === providerSelect.value && saved.model) $("batch-model").value = saved.model;
    updateFormState();
  }

  function applyProviderModelDefault() {
    const provider = selectedProvider();
    $("batch-model-list").replaceChildren();
    if (!provider || provider.isMachine || provider.disabled) {
      $("batch-model").value = "";
      return;
    }
    $("batch-model").value = provider.model || provider.defaultModel || "";
  }

  async function loadCandidates() {
    setError("");
    const includeSubcollections = Boolean($("batch-include-subcollections").checked);
    try {
      candidateResult = await controller.collectBatchCandidates(target, { includeSubcollections });
    }
    catch (error) {
      candidateResult = { rawCount: 0, entries: [], skipped: [] };
      setError(error?.message || String(error));
    }

    const prefix = target?.source === "collection" && target.collectionName
      ? `分类“${target.collectionName}”：`
      : "";
    const skipCount = candidateResult.skipped.length;
    const cajCount = candidateResult.entries.filter(row => row.isCAJ).length;
    const cajSuffix = cajCount ? `（含${cajCount}篇CAJ，将自动转PDF）` : "";
    $("batch-summary").textContent = skipCount
      ? `${prefix}共${candidateResult.entries.length}篇可处理${cajSuffix}，已忽略${skipCount}篇`
      : `${prefix}共${candidateResult.entries.length}篇文献可处理${cajSuffix}`;

    const skippedList = $("batch-skipped-list");
    skippedList.replaceChildren(...candidateResult.skipped.map(row => {
      const li = document.createElement("li");
      li.textContent = `${row.title}（${row.reason}）`;
      return li;
    }));
    $("batch-skipped-summary").textContent = `已忽略${skipCount}个条目`;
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
    $("batch-btn-stop").disabled = false;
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
    list.replaceChildren(...(snapshot.items || []).map(item => {
      const li = document.createElement("li");
      li.className = "batch-item-row";
      const title = document.createElement("div");
      title.className = "batch-item-title";
      title.textContent = item.title;
      title.title = item.title;
      const status = document.createElement("span");
      status.className = `batch-item-status status-${item.status}`;
      status.textContent = STATUS_LABELS[item.status] || item.status;
      const msg = document.createElement("div");
      msg.className = "batch-item-message";
      msg.textContent = item.message || "";
      msg.title = item.message || "";
      li.append(title, status, msg);
      return li;
    }));
  }

  async function refreshModels() {
    const provider = selectedProvider();
    if (!provider || provider.isMachine || provider.disabled) return;
    const button = $("batch-refresh-models");
    button.disabled = true;
    setError("");
    try {
      const models = await controller.listBatchModels(provider.id, provider.baseURL);
      $("batch-model-list").replaceChildren(...models.map(id => {
        const opt = document.createElement("option");
        opt.value = id;
        return opt;
      }));
      if (models.length && !$("batch-model").value.trim()) $("batch-model").value = models[0];
      updateFormState();
    }
    catch (error) {
      setError(`获取模型列表失败：${error?.message || error}`);
    }
    finally {
      button.disabled = false;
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
    $("batch-parse-provider").addEventListener("change", updateFormState);
    $("batch-provider").addEventListener("change", () => {
      applyProviderModelDefault();
      updateFormState();
    });
    $("batch-model").addEventListener("input", updateFormState);
    $("batch-mode-layout").addEventListener("change", updateFormState);
    $("batch-mode-stream").addEventListener("change", updateFormState);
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
    void loadCandidates();
  }

  document.addEventListener("DOMContentLoaded", init);
})();
