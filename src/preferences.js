var LitMTransControllerPreferences = {
  settings: null,
  referencePaths: [],
  pendingUpdateInfo: null,
  agentStatusTimer: null,
  agentStatusRefreshing: false,

  $(id) { return document.getElementById(`litmtrans-pref-${id}`); },

  controller() {
    // Preference panes run in their own Zotero window. The controller lives
    // on the main Zotero window in several supported host versions.
    const mainWindow = Zotero?.getMainWindow?.() || null;
    return mainWindow?.LitMTransController
      || Zotero?.LitMTransController
      || mainWindow?.Zotero?.LitMTransController
      || window.opener?.Zotero?.LitMTransController
      || null;
  },

  renderStorageLocation({ path, pending }) {
    this.$("storage-location").textContent = pending || path;
    this.$("storage-migrate").textContent = pending ? "取消迁移" : "迁移插件数据";
  },

  option(value, label = value) {
    const option = document.createElementNS("http://www.w3.org/1999/xhtml", "option");
    option.value = String(value || "");
    option.textContent = String(label || value || "");
    return option;
  },

  setSelectOptions(select, values, selected = "") {
    const wanted = String(selected || "").trim();
    const rows = (values || []).map(value => typeof value === "string" ? { id: value, label: value } : value)
      .filter(value => String(value?.id || "").trim());
    if (wanted && !rows.some(row => row.id === wanted)) rows.push({ id: wanted, label: wanted });
    select.replaceChildren(...rows.map(value => this.option(value.id, value.label || value.id)));
    select.value = wanted;
  },

  setSelectValue(select, value) {
    const wanted = String(value || "").trim();
    if (wanted && ![...select.options].some(option => option.value === wanted)) select.appendChild(this.option(wanted));
    select.value = wanted;
  },

  bindLanguagePicker(inputID, pickerID) {
    const input = this.$(inputID);
    const picker = this.$(pickerID);
    picker.addEventListener("change", () => {
      const selected = String(picker.value || "").trim();
      if (!selected) return;
      input.value = selected;
      picker.selectedIndex = 0;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
      input.focus();
    });
  },

  isWebMachineTranslationProvider(value) {
    const id = String(value || "").trim().toLowerCase();
    return id === "free_machine"
      || id === "google_free"
      || id === "bing_free"
      || id === "machine_translate"
      || id === "edge_local"
      || id.endsWith("_web");
  },

  isEdgeLocalTranslationProvider(value) {
    return String(value || "").trim().toLowerCase() === "edge_local";
  },

  isOfficialDeepSeekTranslation() {
    return String(this.$("provider")?.value || "").trim().toLowerCase() === "deepseek"
      && /(?:^|:\/\/)api\.deepseek\.com(?:[/:]|$)/i.test(String(this.$("base-url")?.value || "").trim());
  },

  updateProviderLabel(prefix = "") {
    const provider = String(this.$(`${prefix}provider`)?.value || "").trim().toLowerCase();
    const label = this.$(`${prefix}provider-label`);
    if (!label) return;
    label.replaceChildren("服务商");
    if (this.isWebMachineTranslationProvider(provider) && !this.isEdgeLocalTranslationProvider(provider)) {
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
    const link = document.createElementNS("http://www.w3.org/1999/xhtml", "a");
    link.href = href;
    link.dataset.externalUrl = link.href;
    link.textContent = text;
    label.append("（", link, "）");
  },

  updateDeepSeekFastLayoutControl() {
    const group = this.$("deepseek-fast-layout-group");
    const available = this.isOfficialDeepSeekTranslation();
    group.hidden = !available;
  },

  syncChatSettingsFromTranslation() {
    const provider = this.$("provider").value || "oneapi";
    const chatProvider = this.$("chat-provider");
    chatProvider.value = provider;
    chatProvider.dataset.activeProvider = provider;
    this.$("chat-base-url").value = this.$("base-url").value;
    this.setSelectOptions(this.$("chat-model"), [], this.$("model").value);
    this.$("chat-thinking-mode").value = this.$("thinking-mode").value;
    this.setSelectValue(this.$("chat-reasoning-effort"), this.$("reasoning-effort").value);
    this.$("chat-api-key").value = this.$("api-key").value;
    this.updateProviderLabel("chat-");
  },

  updateTranslationContextControls(disabled) {
    const hint = this.$("reference-list-empty-hint");
    if (hint) {
      hint.textContent = disabled
        ? "免费或本地机器翻译不使用参考文件和自定义翻译要求；切换回模型服务后可继续使用。"
        : "可添加同领域、同目标语言的文献作为参考。模型会参考其中的术语和行文风格，但始终以当前文献的原意为准。支持PDF、Office文档、Markdown、文本和图片。";
    }
    for (const id of [
      "reference-list", "add-reference", "edit-custom-translation-instruction",
      "remove-reference", "clear-reference", "custom-translation-instruction"
    ]) {
      const node = this.$(id);
      if (node) node.disabled = disabled;
    }
  },

  updateWebMachineTranslationSettings({ previousProvider = null, syncChatMode = false } = {}) {
    const provider = this.$("provider").value || "";
    const enabled = this.isWebMachineTranslationProvider(provider);
    const edgeLocal = this.isEdgeLocalTranslationProvider(provider);
    const baseURL = this.$("base-url");
    const model = this.$("model");
    const key = this.$("api-key");
    const refresh = this.$("refresh-models");
    const thinkingMode = this.$("thinking-mode");
    const reasoningEffort = this.$("reasoning-effort");
    for (const input of [baseURL, model, key, refresh, thinkingMode, reasoningEffort]) if (input) input.disabled = enabled;
    this.$("machine-source-language-group").hidden = !edgeLocal;
    this.updateTranslationContextControls(enabled);
    if (enabled) {
      baseURL.value = "";
      baseURL.placeholder = `${edgeLocal ? "Edge本地翻译" : "联网翻译"}不需要API地址`;
      key.value = "";
      key.placeholder = `${edgeLocal ? "Edge本地翻译" : "联网翻译"}不需要API密钥`;
      model.replaceChildren();
      const option = this.option("", `${edgeLocal ? "Edge本地翻译" : "联网翻译"}不需要模型`);
      model.appendChild(option);
      model.value = "";
      if (thinkingMode) thinkingMode.value = "default";
      if (reasoningEffort) this.setSelectValue(reasoningEffort, "default");
    }
    else {
      baseURL.placeholder = "https://api.example.com/v1";
      key.placeholder = "未配置";
    }
    if (syncChatMode) {
      const wasWeb = this.isWebMachineTranslationProvider(previousProvider);
      if (enabled) this.$("chat-uses-translation-model").checked = false;
      else if (wasWeb) {
        this.$("chat-uses-translation-model").checked = true;
        this.syncChatSettingsFromTranslation();
      }
    }
  },

  async init() {
    const root = document.getElementById("litmtrans-preferences-root");
    if (!root) return;
    if (root.dataset.initialized === "true") {
      await this.flushAutoSave(true);
      return this.load();
    }
    root.dataset.initialized = "true";
    this.bind();
    root.addEventListener("showing", () => {
      void this.flushAutoSave(true).then(() => this.load())
        .catch(error => this.message(error.message || String(error), true));
    });
    window.addEventListener("unload", () => this.stopAgentStatusPolling(), { once: true });
    await this.load();
  },

  populateProviders(settings) {
    for (const [id, chat] of [["provider", false], ["chat-provider", true]]) {
      const select = this.$(id);
      select.replaceChildren(...(settings.providers || []).filter(spec => spec.webDriver !== true && (!chat || spec.supportsChat !== false)).map(spec => {
        const option = this.option(spec.id, spec.name);
        option.dataset.baseURL = spec.defaultBaseURL || "";
        option.dataset.model = spec.defaultModel || "";
        option.dataset.chatModel = spec.chatDefaultModel || "";
        return option;
      }));
    }
  },

  async load() {
    const controller = this.controller();
    if (!controller) return this.message("LitMTrans设置暂时无法加载，请关闭设置窗口后重试。", true);
    try {
      const settings = this.settings = controller.getSettings();
      this.renderStorageLocation(controller.storageLocation());
      document.getElementById("litmtrans-pref-advanced").open = false;
      this.populateProviders(settings);
      this.$("provider").value = settings.translationProvider || settings.provider || "deepseek";
      this.$("provider").dataset.activeProvider = this.$("provider").value;
      this.$("base-url").value = settings.translationBaseURL || settings.baseURL || "";
      this.setSelectOptions(this.$("model"), this.isOfficialDeepSeekTranslation() ? settings.deepseekModelOptions : [], settings.translationModel || settings.model || "");
      this.$("thinking-mode").value = settings.translationThinkingMode || settings.thinkingMode || "default";
      this.setSelectValue(this.$("reasoning-effort"), settings.translationReasoningEffort || settings.reasoningEffort || "default");
      this.$("deepseek-fast-layout").checked = Boolean(settings.deepseekFastLayoutTranslation);
      this.$("api-key").value = settings.apiKey || "";
      this.$("chat-uses-translation-model").checked = settings.chatUsesTranslationModel !== false;
      this.$("chat-provider").value = settings.chatProvider || "deepseek";
      this.$("chat-provider").dataset.activeProvider = this.$("chat-provider").value;
      this.$("chat-base-url").value = settings.chatBaseURL || "";
      this.setSelectOptions(this.$("chat-model"), [], settings.chatModel || "");
      this.$("chat-thinking-mode").value = settings.chatThinkingMode || "default";
      this.setSelectValue(this.$("chat-reasoning-effort"), settings.chatReasoningEffort || "default");
      this.$("chat-api-key").value = settings.chatAPIKey || "";
      this.$("chat-engine-web").checked = (settings.chatEngine || "deepseek_web") === "deepseek_web";
      const pageImageQuality = settings.webPageImageQuality;
      this.$("web-page-image-quality").value = (pageImageQuality && pageImageQuality !== "none") ? pageImageQuality : "high";
      this.$("web-input-mode-auto").checked = (settings.webInputMode || "auto") === "auto";
      this.$("web-input-mode-clipboard").checked = settings.webInputMode === "clipboard";
      this.$("delete-web-translation-sessions").checked = settings.deleteWebTranslationSessions !== false;
      document.getElementById("litmtrans-pref-web-mode-advanced").open = false;
      this.$("target-language").value = settings.targetLanguage || "简体中文";
      this.$("machine-source-language").value = settings.machineSourceLanguage || "英文";
      this.$("translation-mode").value = settings.translationMode || "full_context";
      this.$("custom-translation-instruction").value = settings.customTranslationInstruction || "";
      this.updateCustomTranslationInstruction();
      this.referencePaths = Array.isArray(settings.translationReferencePaths) ? [...settings.translationReferencePaths] : [];
      this.renderReferencePaths();
      this.$("mineru-token").value = settings.mineruToken || "";
      this.$("paddle-token").value = settings.paddleToken || "";
      const parseProvider = this.$("parse-provider");
      const localParser = parseProvider.querySelector('option[value="babeldoc"]');
      localParser.hidden = localParser.disabled = settings.babelDocStatus?.platformSupported === false;
      parseProvider.value = settings.parseProvider || "mineru";
      this.updateParserFields();
      this.$("mineru-model").value = "vlm";
      if (this.$("caj-double-click-action")) this.$("caj-double-click-action").value = settings.cajDoubleClickAction || "ask";
      this.$("show-native-reader-ask-ai").checked = settings.showNativeReaderAskAI !== false;
      if (this.$("auto-update")) this.$("auto-update").checked = settings.autoUpdate !== false;
      this.$("key-points-prompt").value = settings.effectiveKeyPointsPrompt || settings.keyPointsDefaultPrompt || "";
      const agent = settings.agent || {};
      this.$("agent-enabled").checked = agent.enabled === true;
      this.$("agent-access-mode").value = ["read", "full", "developer"].includes(agent.mode) ? agent.mode : "full";
      this.$("agent-allow-configured-services").checked = agent.allowConfiguredServices !== false;
      this.$("agent-allow-chat-history").checked = agent.allowChatHistory !== false;
      if (this.$("agent-background-provider")) this.$("agent-background-provider").value = ["auto", "deepseek", "oneapi", "openai", "anthropic", "openai_compatible", "gemini", "siliconflow", "zai", "openrouter"].includes(agent.backgroundProvider) ? agent.backgroundProvider : "auto";
      const agentStatus = this.$("agent-status");
      const viewModel = window.LitMTrans?.AgentSettingsViewModel;
      if (agentStatus) agentStatus.textContent = viewModel?.statusText?.(agent) || (agent.enabled ? "等待智能体连接" : "未启用");
      const agentHint = this.$("agent-hint");
      if (agentHint) agentHint.textContent = viewModel?.statusHint?.(agent) || "打开后，AI助手可以帮你查找和整理Zotero文献。";
      this.updateWebMachineTranslationSettings();
      this.updateDeepSeekFastLayoutControl();
      this.updateProviderLabel();
      this.updateProviderLabel("chat-");
      this.updateChatModelSectionVisibility();
      if (this.$("update-status") && this.$("check-update")) {
        if (settings?.availableUpdate?.hasUpdate) {
          this.pendingUpdateInfo = settings.availableUpdate;
          this.$("update-status").className = "litmtrans-update-status success";
          this.$("update-status").textContent = `发现可用新版本: v${settings.availableUpdate.version}`;
          this.$("check-update").textContent = "立即安装更新";
        } else if (!this.pendingUpdateInfo) {
          this.$("update-status").textContent = "";
          this.$("check-update").textContent = "检查更新";
        }
      }
      this.autoSaveBaseline = this.payload();
      this.autoSavedRevision = this.autoSaveRevision;
      this.message("");
      this.startAgentStatusPolling();
    }
    catch (error) { this.message(error.message || String(error), true); }
  },

  async refreshAgentStatus() {
    if (this.agentStatusRefreshing) return;
    const controller = this.controller();
    if (!controller?.getAgentStatusSnapshot) return;
    this.agentStatusRefreshing = true;
    try {
      const current = await controller.getAgentStatusSnapshot();
      const agentStatus = this.$("agent-status");
      const agentHint = this.$("agent-hint");
      const viewModel = window.LitMTrans?.AgentSettingsViewModel;
      if (agentStatus) agentStatus.textContent = viewModel?.statusText?.(current) || (current.enabled ? "等待智能体连接" : "未启用");
      if (agentHint) agentHint.textContent = viewModel?.statusHint?.(current) || "打开后，AI助手可以帮你查找和整理Zotero文献。";
    }
    catch (_) {}
    finally { this.agentStatusRefreshing = false; }
  },

  startAgentStatusPolling() {
    if (this.agentStatusTimer) return;
    this.agentStatusTimer = window.setInterval(() => void this.refreshAgentStatus(), 2500);
  },

  stopAgentStatusPolling() {
    if (this.agentStatusTimer) window.clearInterval(this.agentStatusTimer);
    this.agentStatusTimer = null;
  },

  updateChatModelSectionVisibility() {
    const isWebEngine = Boolean(this.$("chat-engine-web")?.checked);
    const modelForm = document.getElementById("litmtrans-pref-model-form-container");
    if (modelForm) modelForm.hidden = isWebEngine;
    this.updateWebModeAdvancedControls(isWebEngine);
    const sharedToggle = this.$("chat-uses-translation-model");
    if (sharedToggle) {
      sharedToggle.disabled = isWebEngine || this.isWebMachineTranslationProvider(this.$("provider").value);
    }
    const shared = !isWebEngine && Boolean(sharedToggle?.checked);
    const chatGroup = document.getElementById("litmtrans-pref-chat-model-group");
    if (chatGroup) chatGroup.hidden = isWebEngine || shared;
    const modelHeading = document.getElementById("litmtrans-pref-model-heading");
    if (modelHeading) modelHeading.textContent = isWebEngine ? "模型设置" : "翻译模型设置";
    document.querySelector(".litmtrans-pref-board")?.classList.toggle("litmtrans-shared-chat-model", shared);
    const formContainer = this.$("chat-form-container");
    if (formContainer) formContainer.hidden = Boolean(isWebEngine || shared);
  },

  openWebModeInfo() {
    const overlay = this.$("web-mode-info");
    if (!overlay) return;
    overlay.hidden = false;
    this.$("close-web-mode-info")?.focus();
  },

  closeWebModeInfo() {
    const overlay = this.$("web-mode-info");
    if (!overlay) return;
    overlay.hidden = true;
    this.$("chat-engine-web")?.focus();
  },

  openMineruTokenLinkInfo() {
    const overlay = this.$("mineru-token-link-info");
    if (!overlay) return;
    overlay.hidden = false;
    this.$("close-mineru-token-link-info")?.focus();
  },

  closeMineruTokenLinkInfo() {
    const overlay = this.$("mineru-token-link-info");
    if (!overlay) return;
    overlay.hidden = true;
    this.$("mineru-token")?.focus();
  },

  updateWebModeAdvancedControls(isWebEngine = Boolean(this.$("chat-engine-web")?.checked)) {
    const advanced = document.getElementById("litmtrans-pref-web-mode-advanced");
    if (advanced) advanced.hidden = !isWebEngine;
    const pageImagesGroup = document.getElementById("litmtrans-pref-web-page-images-group");
    if (pageImagesGroup) pageImagesGroup.hidden = !isWebEngine;
  },

  updateCustomTranslationInstruction(forceOpen = false) {
    const input = this.$("custom-translation-instruction");
    const group = document.getElementById("litmtrans-pref-custom-translation-instruction-group");
    const button = this.$("edit-custom-translation-instruction");
    const hasInstruction = Boolean(input.value.trim());
    group.hidden = !forceOpen && !hasInstruction;
    button.textContent = hasInstruction ? "编辑翻译要求" : "添加自定义翻译指令";
  },

  updateParserFields() {
    const provider = this.$("parse-provider").value;
    this.$("mineru-fields").hidden = provider !== "mineru";
    this.$("paddle-fields").hidden = provider !== "paddle";
  },

  payload() {
    const translationProvider = this.$("provider").value;
    const chatProvider = this.$("chat-provider").value;
    const sharedChatModel = !this.isWebMachineTranslationProvider(translationProvider)
      && this.$("chat-uses-translation-model").checked;
    return {
      translationProvider, translationBaseURL: this.$("base-url").value.trim(), translationModel: this.$("model").value.trim(),
      translationThinkingMode: this.$("thinking-mode").value, translationReasoningEffort: this.$("reasoning-effort").value,
      deepseekFastLayoutTranslation: this.isOfficialDeepSeekTranslation()
        ? this.$("deepseek-fast-layout").checked
        : Boolean(this.settings?.deepseekFastLayoutTranslation),
      translationProviderProfiles: { ...(this.settings?.translationProviderProfiles || {}), [translationProvider]: { baseURL: this.$("base-url").value.trim(), model: this.$("model").value.trim(), thinkingMode: this.$("thinking-mode").value, reasoningEffort: this.$("reasoning-effort").value } },
      chatUsesTranslationModel: sharedChatModel,
      chatEngine: this.$("chat-engine-web").checked ? "deepseek_web" : "api",
      webPageImageQuality: this.$("web-page-image-quality").value,
      webInputMode: this.$("web-input-mode-auto").checked ? "auto" : "clipboard",
      deleteWebTranslationSessions: this.$("delete-web-translation-sessions").checked,
      chatProvider, chatBaseURL: this.$("chat-base-url").value.trim(), chatModel: this.$("chat-model").value.trim(),
      chatThinkingMode: this.$("chat-thinking-mode").value, chatReasoningEffort: this.$("chat-reasoning-effort").value,
      chatProviderProfiles: { ...(this.settings?.chatProviderProfiles || {}), [chatProvider]: { baseURL: this.$("chat-base-url").value.trim(), model: this.$("chat-model").value.trim(), thinkingMode: this.$("chat-thinking-mode").value, reasoningEffort: this.$("chat-reasoning-effort").value } },
      parseProvider: this.$("parse-provider").value,
      mineruModel: "vlm", targetLanguage: this.$("target-language").value.trim(), machineSourceLanguage: this.$("machine-source-language").value.trim(), translationMode: this.$("translation-mode").value,
      translationReferencePaths: [...this.referencePaths], customTranslationInstruction: this.$("custom-translation-instruction").value.trim(),
      cajDoubleClickAction: this.$("caj-double-click-action") ? this.$("caj-double-click-action").value : "ask",
      showNativeReaderAskAI: this.$("show-native-reader-ask-ai").checked,
      autoUpdate: this.$("auto-update") ? this.$("auto-update").checked : true,
      keyPointsPrompt: this.$("key-points-prompt").value.trim() === String(this.settings?.keyPointsDefaultPrompt || "").trim() ? "" : this.$("key-points-prompt").value,
      agentEnabled: this.$("agent-enabled")?.checked === true,
      agentAccessMode: ["read", "full", "developer"].includes(this.$("agent-access-mode")?.value) ? this.$("agent-access-mode").value : "full",
      agentAllowConfiguredServices: this.$("agent-access-mode")?.value === "developer" ? this.$("agent-allow-configured-services")?.checked !== false : true,
      agentAllowChatHistory: this.$("agent-access-mode")?.value === "developer" ? this.$("agent-allow-chat-history")?.checked !== false : true,
      agentBackgroundProvider: this.$("agent-access-mode")?.value === "developer" ? (this.$("agent-background-provider")?.value || "auto") : "auto"
    };
  },

  autoSaveTimer: null,
  autoSaveBaseline: null,
  autoSaveRevision: 0,
  autoSavedRevision: 0,

  changedPayload(payload) {
    const baseline = this.autoSaveBaseline || {};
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
  },

  flushAutoSaveWithFeedback() {
    void this.flushAutoSave(true).catch(error => this.message(error.message || String(error), true));
  },

  scheduleAutoSave(delay = 400) {
    this.autoSaveRevision += 1;
    if (this.autoSaveTimer) {
      clearTimeout(this.autoSaveTimer);
      this.autoSaveTimer = null;
    }
    if (delay <= 0) {
      this.flushAutoSaveWithFeedback();
      return;
    }
    this.autoSaveTimer = setTimeout(() => {
      this.autoSaveTimer = null;
      this.flushAutoSaveWithFeedback();
    }, delay);
  },

  async flushAutoSave(silent = true) {
    if (this.autoSaveTimer) {
      clearTimeout(this.autoSaveTimer);
      this.autoSaveTimer = null;
    }
    while (this.autoSavedRevision < this.autoSaveRevision) {
      const revision = this.autoSaveRevision;
      let savedSettings;
      const payload = this.payload();
      const changed = this.changedPayload(payload);
      if (!Object.keys(changed).length) {
        this.autoSavedRevision = revision;
        return this.settings;
      }
      try {
        savedSettings = this.controller().saveSettings(changed);
      } catch (error) {
        if (revision !== this.autoSaveRevision) {
          if (this.autoSaveTimer) return;
          continue;
        }
        throw error;
      }
      if (revision !== this.autoSaveRevision) {
        if (this.autoSaveTimer) return;
        continue;
      }
      this.settings = savedSettings;
      this.autoSaveBaseline = payload;
      this.autoSavedRevision = revision;
      if (savedSettings?.agent) {
        const viewModel = window.LitMTrans?.AgentSettingsViewModel;
        const agentStatus = this.$("agent-status");
        const agentHint = this.$("agent-hint");
        if (agentStatus) agentStatus.textContent = viewModel?.statusText?.(savedSettings.agent) || (savedSettings.agent.enabled ? "等待智能体连接" : "未启用");
        if (agentHint) agentHint.textContent = viewModel?.statusHint?.(savedSettings.agent) || "打开后，AI助手可以帮你查找和整理Zotero文献。";
      }
      if (silent) {
        this.message("已自动保存", false);
      } else {
        this.message("设置已保存", false);
      }
      return savedSettings;
    }
    return this.settings;
  },

  async copyAgentClientConfig() {
    try {
      const isChecked = this.$("agent-enabled")?.checked === true;
      if (isChecked && (!this.settings?.agent?.server?.running || this.autoSaveRevision !== this.autoSavedRevision)) {
        await this.flushAutoSave(true);
      }
      const client = this.$("agent-client")?.value || "generic";
      const result = await this.controller().getAgentClientConfig(client);
      const value = String(result?.displayText || "");
      if (!value) throw new Error("Agent MCP 服务尚未启动，请先启用后再复制配置");
      if (this.controller().writeClipboardText) this.controller().writeClipboardText(value);
      else await navigator.clipboard?.writeText?.(value);
      this.message("配置已复制");
    }
    catch (error) { this.message(error.message || "配置复制失败", true); }
  },

  async copyAgentBootstrap() {
    try {
      const isChecked = this.$("agent-enabled")?.checked === true;
      if (isChecked && (!this.settings?.agent?.server?.running || this.autoSaveRevision !== this.autoSavedRevision)) {
        await this.flushAutoSave(true);
      }
      let result = await this.controller().getAgentBootstrapInstruction("");
      let value = String(result?.instruction || "");
      if (!result?.ready || !value) {
        await this.flushAutoSave(true);
        result = await this.controller().getAgentBootstrapInstruction("");
        value = String(result?.instruction || "");
      }
      if (!result?.ready || !value) throw new Error("请先启用连接，等待服务准备好后再复制。");
      if (this.controller().writeClipboardText) this.controller().writeClipboardText(value);
      else await navigator.clipboard?.writeText?.(value);
      this.message("已复制，请粘贴给智能体");
    }
    catch (error) { this.message(error.message || "复制失败", true); }
  },

  async refreshModels(purpose) {
    const chat = purpose === "chat";
    const button = this.$(chat ? "refresh-chat-models" : "refresh-models");
    try {
      button.disabled = true;
      const prefix = chat ? "chat-" : "";
      const provider = this.$(`${prefix}provider`).value;
      const baseURL = this.$(`${prefix}base-url`).value.trim();
      const input = this.$(chat ? "chat-model" : "model");
      const models = await this.controller().listModels({
        purpose, provider, baseURL, apiKey: this.$(`${prefix}api-key`).value.trim(), currentModel: input.value
      });
      if (provider !== this.$(`${prefix}provider`).value || baseURL !== this.$(`${prefix}base-url`).value.trim()) return;
      const current = input.value;
      const selected = this.controller().chooseListedModel(provider, models, current, purpose);
      if (!chat && this.isOfficialDeepSeekTranslation()) this.settings.deepseekModelOptions = models;
      this.setSelectOptions(input, models, selected);
      if (selected !== current) this.scheduleAutoSave(50);
      this.message(`模型列表已更新，共${models.length}个`);
    }
    catch (error) { this.message(error.message || String(error), true); }
    finally { button.disabled = false; }
  },

  renderReferencePaths() {
    const list = this.$("reference-list");
    list.replaceChildren(...this.referencePaths.map(path => {
      const option = this.option(path, String(path).replace(/\\/g, "/").split("/").pop() || path); option.title = path; return option;
    }));
    list.dataset.hasItems = this.referencePaths.length ? "true" : "false";
  },
  messageTimer: null,

  message(text, error = false) {
    if (this.messageTimer) {
      clearTimeout(this.messageTimer);
      this.messageTimer = null;
    }
    const node = this.$("message");
    if (!node) return;
    const content = String(text || "").trim();
    node.textContent = content;
    node.classList.toggle("error", Boolean(error));
    node.classList.toggle("visible", Boolean(content));
    if (content) {
      this.messageTimer = setTimeout(() => {
        if (node.textContent === content) {
          node.textContent = "";
          node.classList.remove("visible", "error");
        }
        this.messageTimer = null;
      }, error ? 6000 : 3500);
    }
  },
  providerChanged(prefix) {
    const chat = prefix === "chat-";
    const provider = this.$(`${prefix}provider`);
    const profilesKey = chat ? "chatProviderProfiles" : "translationProviderProfiles";
    const previous = String(provider.dataset.activeProvider || "");
    if (previous && this.settings) {
      const model = this.$(`${prefix}model`);
      this.settings[profilesKey] = {
        ...(this.settings[profilesKey] || {}),
        [previous]: {
          baseURL: this.$(`${prefix}base-url`).value.trim(),
          model: model.value.trim(),
          thinkingMode: this.$(`${prefix}thinking-mode`).value,
          reasoningEffort: this.$(`${prefix}reasoning-effort`).value
        }
      };
    }
    const profile = this.settings?.[profilesKey]?.[provider.value] || {};
    const selected = provider.selectedOptions[0];
    this.$(`${prefix}base-url`).value = profile.baseURL || selected?.dataset.baseURL || "";
    this.setSelectOptions(this.$(`${prefix}model`), !chat && this.isOfficialDeepSeekTranslation() ? this.settings.deepseekModelOptions : [], profile.model || (chat ? selected?.dataset.chatModel : selected?.dataset.model) || "");
    this.$(`${prefix}thinking-mode`).value = profile.thinkingMode || "default";
    this.setSelectValue(this.$(`${prefix}reasoning-effort`), profile.reasoningEffort || "default");
    provider.dataset.activeProvider = provider.value;
    this.$(`${prefix}api-key`).value = this.controller().getProviderAPIKey(provider.value).apiKey || "";
    if (!chat) {
      this.updateWebMachineTranslationSettings({ previousProvider: previous, syncChatMode: true });
      this.updateDeepSeekFastLayoutControl();
      this.updateChatModelSectionVisibility();
    }
    this.updateProviderLabel(prefix);
    if (!chat && !this.isWebMachineTranslationProvider(provider.value) && this.$("chat-uses-translation-model").checked) {
      this.syncChatSettingsFromTranslation();
    }
    if (chat && !this.isWebMachineTranslationProvider(provider.value)) this.updateChatModelSectionVisibility();
  },

  bind() {
    document.addEventListener("click", event => {
      const link = event.target?.closest?.("a");
      if (!link) return;
      if (link.dataset.mineruTokenLink === "true") {
        event.preventDefault();
        this.openMineruTokenLinkInfo();
        return;
      }
      const rawUrl = link.dataset.externalUrl || link.getAttribute("href") || link.href;
      if (!rawUrl || rawUrl.startsWith("#") || rawUrl.startsWith("javascript:")) return;
      let targetUrl = rawUrl;
      if (/^doi:\s*/i.test(targetUrl)) targetUrl = "https://doi.org/" + targetUrl.replace(/^doi:\s*/i, "");
      if (/^https?:\/\//i.test(targetUrl)) {
        event.preventDefault();
        try { this.controller().openExternalURL(targetUrl); }
        catch (error) { this.message(error.message || "无法打开官网", true); }
      }
    });
    this.bindLanguagePicker("target-language", "target-language-picker");
    this.bindLanguagePicker("machine-source-language", "machine-source-language-picker");
    this.$("open-token-guide").addEventListener("click", async () => {
      try { await this.controller().openTokenGuide(); }
      catch (error) { this.message(error.message || "无法打开令牌创建指南", true); }
    });
    this.$("storage-migrate").addEventListener("click", async () => {
      const btn = this.$("storage-migrate");
      const prevLabel = btn.textContent;
      btn.disabled = true;
      btn.textContent = "处理中...";
      try { this.renderStorageLocation(await this.controller().scheduleStorageMigration(window)); }
      catch (error) {
        this.message(error.message, true);
        btn.textContent = prevLabel;
      } finally {
        btn.disabled = false;
      }
    });
    this.$("open-feedback")?.addEventListener("click", async () => {
      try {
        await this.controller().openFeedback();
        this.message("已复制运行环境信息到剪贴板，可在表单中直接粘贴 (Ctrl+V)", false);
      }
      catch (error) { this.message(error.message || "无法打开反馈页面", true); }
    });
    this.$("copy-agent-bootstrap")?.addEventListener("click", () => this.copyAgentBootstrap());
    this.$("copy-agent-client-config")?.addEventListener("click", () => this.copyAgentClientConfig());
    this.$("refresh-models").addEventListener("click", () => this.refreshModels("translation"));
    this.$("refresh-chat-models").addEventListener("click", () => this.refreshModels("chat"));
    this.$("chat-uses-translation-model").addEventListener("change", () => {
      if (this.isWebMachineTranslationProvider(this.$("provider").value)) {
        this.$("chat-uses-translation-model").checked = false;
      }
      this.updateChatModelSectionVisibility();
      this.scheduleAutoSave(50);
    });
    this.$("chat-engine-web").addEventListener("change", () => {
      this.updateChatModelSectionVisibility();
      this.scheduleAutoSave(50);
    });
    this.$("open-web-mode-info")?.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      this.openWebModeInfo();
    });
    this.$("close-web-mode-info")?.addEventListener("click", () => this.closeWebModeInfo());
    this.$("dismiss-web-mode-info")?.addEventListener("click", () => this.closeWebModeInfo());
    this.$("web-mode-info")?.addEventListener("click", event => {
      if (event.target === this.$("web-mode-info")) this.closeWebModeInfo();
    });
    this.$("close-mineru-token-link-info")?.addEventListener("click", () => this.closeMineruTokenLinkInfo());
    this.$("mineru-token-link-guide")?.addEventListener("click", () => {
      this.closeMineruTokenLinkInfo();
      this.$("open-token-guide")?.click();
    });
    this.$("mineru-token-link-direct")?.addEventListener("click", () => {
      this.closeMineruTokenLinkInfo();
      try { this.controller().openExternalURL("https://mineru.net/apiManage/token"); }
      catch (error) { this.message(error.message || "无法打开MinerU创建官网", true); }
    });
    this.$("mineru-token-link-info")?.addEventListener("click", event => {
      if (event.target === this.$("mineru-token-link-info")) this.closeMineruTokenLinkInfo();
    });
    document.addEventListener("keydown", event => {
      if (event.key !== "Escape") return;
      if (!this.$("web-mode-info")?.hidden) this.closeWebModeInfo();
      if (!this.$("mineru-token-link-info")?.hidden) this.closeMineruTokenLinkInfo();
    });
    this.$("web-input-mode-auto").addEventListener("change", () => {
      this.updateWebModeAdvancedControls();
      this.scheduleAutoSave(50);
    });
    this.$("web-input-mode-clipboard").addEventListener("change", () => {
      this.updateWebModeAdvancedControls();
      this.scheduleAutoSave(50);
    });
    this.$("provider").addEventListener("change", () => {
      this.providerChanged("");
      this.scheduleAutoSave(50);
    });
    this.$("base-url").addEventListener("input", () => {
      this.updateDeepSeekFastLayoutControl();
      this.scheduleAutoSave(400);
    });
    this.$("base-url").addEventListener("blur", () => this.flushAutoSaveWithFeedback());
    this.$("deepseek-fast-layout").addEventListener("change", () => {
      this.updateDeepSeekFastLayoutControl();
      this.scheduleAutoSave(50);
    });
    this.$("chat-provider").addEventListener("change", () => {
      this.providerChanged("chat-");
      this.scheduleAutoSave(50);
    });
    for (const [id, provider] of [["api-key", "provider"], ["chat-api-key", "chat-provider"]]) this.$(id).addEventListener("change", () => this.controller().saveProviderAPIKey(this.$(provider).value, this.$(id).value.trim()));
    this.$("parse-provider").addEventListener("change", () => { this.updateParserFields(); this.scheduleAutoSave(50); });
    this.$("paddle-token").addEventListener("change", () => this.controller().savePaddleToken(this.$("paddle-token").value.trim()));
    this.$("mineru-token").addEventListener("change", () => this.controller().saveMinerUToken(this.$("mineru-token").value.trim()));
    this.$("restore-key-points-prompt").addEventListener("click", () => {
      this.$("key-points-prompt").value = this.settings?.keyPointsDefaultPrompt || "";
      this.scheduleAutoSave(0);
    });
    this.$("add-reference").addEventListener("click", async () => {
      try {
        this.referencePaths = await this.controller().selectReferenceFiles(window, this.referencePaths);
        this.renderReferencePaths();
        this.scheduleAutoSave(0);
      } catch (error) { this.message(error.message || String(error), true); }
    });
    this.$("remove-reference").addEventListener("click", () => {
      const selected = new Set([...this.$("reference-list").selectedOptions].map(option => option.value));
      this.referencePaths = this.referencePaths.filter(path => !selected.has(path));
      this.renderReferencePaths();
      this.scheduleAutoSave(0);
    });
    this.$("edit-custom-translation-instruction").addEventListener("click", () => { this.updateCustomTranslationInstruction(true); this.$("custom-translation-instruction").focus(); });
    this.$("custom-translation-instruction").addEventListener("input", () => {
      this.updateCustomTranslationInstruction(true);
      this.scheduleAutoSave(400);
    });
    this.$("custom-translation-instruction").addEventListener("blur", () => this.flushAutoSaveWithFeedback());
    this.$("clear-reference").addEventListener("click", () => {
      this.referencePaths = [];
      this.$("custom-translation-instruction").value = "";
      this.renderReferencePaths();
      this.updateCustomTranslationInstruction();
      this.scheduleAutoSave(0);
    });

    // 自动保存绑定：各类离散开关与下拉选项
    const discreteControls = [
      "model", "chat-model",
      "target-language", "machine-source-language", "translation-mode",
      "thinking-mode", "reasoning-effort", "show-reasoning",
      "delete-web-translation-sessions",
      "chat-thinking-mode", "chat-reasoning-effort", "chat-show-reasoning",
      "web-page-image-quality",
      "caj-double-click-action", "show-native-reader-ask-ai", "auto-update",
      "agent-access-mode", "agent-allow-configured-services",
      "agent-allow-chat-history", "agent-background-provider"
    ];
    for (const id of discreteControls) {
      this.$(id)?.addEventListener("change", () => this.scheduleAutoSave(50));
    }

    const textControls = ["chat-base-url", "key-points-prompt"];
    for (const id of textControls) {
      const el = this.$(id);
      if (el) {
        el.addEventListener("input", () => this.scheduleAutoSave(400));
        el.addEventListener("blur", () => this.flushAutoSaveWithFeedback());
      }
    }

    this.$("agent-enabled")?.addEventListener("change", () => {
      const checked = this.$("agent-enabled").checked;
      const agentStatus = this.$("agent-status");
      const agentHint = this.$("agent-hint");
      if (agentStatus) agentStatus.textContent = checked ? "正在启动..." : "未启用";
      if (agentHint) agentHint.textContent = checked ? "正在启动服务，完成后即可复制给智能体。" : "打开后，AI助手可以帮你查找和整理Zotero文献。";
      this.scheduleAutoSave(0);
    });

    window.addEventListener("pagehide", () => this.flushAutoSaveWithFeedback());
    this.$("check-update")?.addEventListener("click", async () => {
      const button = this.$("check-update");
      const status = this.$("update-status");
      if (!button || !status) return;

      if (this.pendingUpdateInfo) {
        button.disabled = true;
        status.className = "litmtrans-update-status busy";
        status.textContent = `准备下载更新 v${this.pendingUpdateInfo.version}...`;
        try {
          await this.controller().applyUpdate(
            { updateInfo: this.pendingUpdateInfo },
            p => { if (p?.message) status.textContent = p.message; }
          );
          status.className = "litmtrans-update-status success";
          status.textContent = `已成功更新至 v${this.pendingUpdateInfo.version}！`;
          button.textContent = "检查更新";
          this.pendingUpdateInfo = null;
        } catch (error) {
          status.className = "litmtrans-update-status error";
          status.textContent = error.message || "更新失败";
        } finally {
          button.disabled = false;
        }
        return;
      }

      button.disabled = true;
      status.className = "litmtrans-update-status busy";
      status.textContent = "正在探测更新节点...";
      try {
        const result = await this.controller().checkForUpdates({
          manual: true,
          onProgress: p => { if (p?.message) status.textContent = p.message; }
        });
        if (result?.hasUpdate) {
          this.pendingUpdateInfo = result;
          status.className = "litmtrans-update-status success";
          status.textContent = `发现可用新版本: v${result.version}`;
          button.textContent = "立即安装更新";
        } else {
          status.className = "litmtrans-update-status success";
          status.textContent = `已是最新版本 (v${result?.version || ""})`;
        }
      } catch (error) {
        status.className = "litmtrans-update-status error";
        status.textContent = error.message || "检查失败";
      } finally {
        button.disabled = false;
      }
    });
  }
};

// Zotero loads registered preference scripts before it inserts the pane
// fragment. Listen in the capture phase so the sandbox receives the synthetic
// non-bubbling load event that Zotero dispatches on the imported root node.
// An inline `onload` cannot reliably resolve variables from the pane sandbox.
const initializeLitMTransPreferences = event => {
  if (event.target?.id !== "litmtrans-preferences-root") return;
  const initialization = LitMTransControllerPreferences.init();
  if (typeof event.waitUntil === "function") event.waitUntil(initialization);
  else void initialization;
};
document.addEventListener("load", initializeLitMTransPreferences, true);
