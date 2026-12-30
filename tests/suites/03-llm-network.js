"use strict";

module.exports = function createSuite(env) {
  const {
    assert, fs, path, root, prefValues, context, zlib, nodeCrypto, vm,
    crc32, zipU16, zipU32, zipU64, oneEntryZip, oneEntryZip64,
    MemoryStorage, withResolvedChatModel,
    U, M, H, LLMService, LLMInternals,
    TranslationService, TranslationInternals,
    WebMachineTranslationService, WebMachineTranslation,
    EdgeLocalTranslation, LayoutTranslationService, LayoutHelpers,
    MinerUService, MinerUInternals, Mindmap, MindmapV2, Flowchart,
    ChatService, ChatInternals, ControllerInternals, DocumentPipeline
  } = env;

function testOpenRouterModelPricing() {
  const priced = LLMInternals.translationModelOptions("openrouter", [{
    id: "example/paid-model",
    name: "Paid model",
    pricing: { prompt: "0.0000006", completion: "0.0000025" }
  }]);
  assert.equal(
    priced[0].priceText,
    "输入 $0.6 / 输出 $2.5（每百万 Tokens）",
    "OpenRouter's per-token pricing must be displayed in the conventional per-million-token unit"
  );
  assert.equal(LLMInternals.formatOpenRouterPricePerMillion("0.000000125"), "0.125");
  assert.equal(LLMInternals.formatOpenRouterPricePerMillion("not-a-price"), "");
  const free = LLMInternals.translationModelOptions("openrouter", [{
    id: "example/free-model:free",
    pricing: { prompt: "0e-7", completion: "0" }
  }]);
  assert.equal(free[0].priceText, "免费", "free OpenRouter models must retain their free label");
}

function testHTTPParsing() {
  const parts = H.extractStreamParts({
    choices: [{ delta: { content: "answer", reasoning_content: "thought" } }],
    usage: { total_tokens: 3 }
  });
  assert.equal(parts.text, "answer");
  assert.equal(parts.reasoning, "thought");
  assert.equal(parts.usage.total_tokens, 3);
  const gatewayReasoning = H.extractStreamParts({
    reasoning_delta: "event-level thought",
    choices: [{ delta: { reasoning_details: { analysis: "analysis" } } }]
  });
  assert.equal(gatewayReasoning.reasoning, "analysis", "a choice-level reasoning delta must not be duplicated by an alias");
  const duplicatedOpenRouterShape = H.extractStreamParts({
    choices: [{ delta: {
      reasoning: "same public thought",
      reasoning_details: [{ type: "reasoning.text", text: "same public thought" }]
    }}]
  });
  assert.equal(duplicatedOpenRouterShape.reasoning, "same public thought", "equivalent OpenRouter reasoning fields must be treated as alternatives");
  assert.equal(H.extractStreamParts({ type: "message.delta", delta: { text: "compat text" } }).text, "compat text");
  assert.equal(H.extractStreamParts({ type: "content.delta", delta: "legacy text" }).text, "legacy text");
  assert.equal(H.extractStreamParts({ type: "content_block_delta", delta: { type: "text_delta", text: "anthropic text" } }).text, "anthropic text");
  assert.equal(H.extractStreamParts({ type: "content_block_delta", delta: { type: "thinking_delta", thinking: "anthropic thought" } }).reasoning, "anthropic thought");
  assert.equal(H.extractStreamParts({ output: [{ type: "reasoning", content: [{ type: "summary_text", text: "response thought" }] }] }).reasoning, "response thought");
  assert.equal(H.extractStreamParts({ content: "answer", reasoning_content: "top-level thought" }).reasoning, "top-level thought");
  assert.equal(H.extractOpenAIText({ output: [
    { type: "reasoning", content: [{ type: "summary_text", text: "hidden thought" }] },
    { type: "message", content: [{ type: "output_text", text: "visible answer" }] }
  ] }), "visible answer");
  assert.equal(H.extractOpenAIText({ choices: [{ message: { content: "ok" } }] }), "ok");
  assert.equal(
    H.geminiUsageToOpenAI({ promptTokenCount: 8000, candidatesTokenCount: 40, cachedContentTokenCount: 7600 }).prompt_tokens_details.cached_tokens,
    7600,
    "Gemini cachedContentTokenCount must reach the per-turn cache diagnostics"
  );
}

function testCacheFriendlyChatMessageOrdering() {
  const messages = [
    { role: "system", content: "fixed system" },
    { role: "user", content: "fixed document\n\nquestion" }
  ];
  ChatInternals.appendDynamicContextToLatestUser(messages, "selected excerpt that changes per turn");
  assert.equal(messages.length, 2, "dynamic selection context must not become an early system message");
  assert(messages[1].content.endsWith("selected excerpt that changes per turn"));
  assert(messages[0].content === "fixed system", "the cacheable system prefix must remain byte-stable");
}

function testReasoningRequestConstruction() {
  const deepseekPayload = { model: "deepseek-reasoner", messages: [], stream: true };
  const deepseekConfig = {
    provider: "deepseek",
    baseURL: "https://api.deepseek.com",
    model: "deepseek-reasoner",
    thinkingMode: "enabled",
    reasoningEffort: "medium"
  };
  LLMInternals.applyReasoningPayload(deepseekPayload, deepseekConfig);
  assert.deepEqual(deepseekPayload.thinking, { type: "enabled" });
  assert.equal(deepseekPayload.reasoning_effort, "high");
  assert.equal(LLMInternals.shouldSendTemperature(deepseekConfig), false);

  const oneAPIPayload = { model: "gpt-5.6", messages: [], stream: true };
  LLMInternals.applyReasoningPayload(oneAPIPayload, {
    provider: "oneapi",
    baseURL: "https://gateway.invalid/v1",
    model: "gpt-5.6",
    thinkingMode: "disabled",
    reasoningEffort: "default"
  });
  assert.equal(oneAPIPayload.reasoning_effort, "none");

  const geminiPayload = { model: "gemini-3.5-flash", messages: [], stream: true };
  LLMInternals.applyReasoningPayload(geminiPayload, {
    provider: "gemini",
    baseURL: "https://generativelanguage.googleapis.com/v1beta/openai",
    model: "gemini-3.5-flash",
    thinkingMode: "disabled",
    reasoningEffort: "default"
  });
  assert.equal(geminiPayload.reasoning_effort, "minimal");

  const geminiFlashPayload = { model: "gemini-2.5-flash", messages: [], stream: true };
  LLMInternals.applyReasoningPayload(geminiFlashPayload, {
    provider: "gemini",
    baseURL: "https://generativelanguage.googleapis.com/v1beta/openai",
    model: "gemini-2.5-flash",
    thinkingMode: "disabled",
    reasoningEffort: "default"
  });
  assert.equal(geminiFlashPayload.reasoning_effort, "none");
  assert.equal(LLMInternals.normalizeGeminiModelID("models/gemini-2.5-flash"), "gemini-2.5-flash");
  assert.equal(LLMInternals.normalizeGeminiReasoningEffort("xhigh"), "high");
  assert.equal(LLMInternals.normalizeGeminiReasoningEffort("max"), "high");
  assert.equal(LLMInternals.normalizeReasoningEffort("oneapi", "max", "gpt-5.6"), "xhigh");
  const siliconConfig = { provider: "siliconflow", baseURL: "https://api.siliconflow.cn/v1", model: "deepseek-ai/DeepSeek-V4-Flash", thinkingMode: "enabled", reasoningEffort: "high" };
  const siliconPayload = LLMInternals.applyReasoningPayload({}, siliconConfig);
  assert.equal(siliconPayload.enable_thinking, undefined, "SiliconFlow must not send thinking before capability detection");
  LLMInternals.markSiliconflowThinkingCapability(siliconConfig.baseURL, siliconConfig.model, true);
  assert.deepEqual(LLMInternals.applyReasoningPayload({}, siliconConfig), { enable_thinking: true, thinking_budget: 8192 });
  assert.deepEqual(LLMInternals.applyReasoningPayload({}, { ...siliconConfig, thinkingMode: "default", reasoningEffort: "default" }), {});
  assert.deepEqual(LLMInternals.applyReasoningPayload({}, { ...siliconConfig, thinkingMode: "enabled", reasoningEffort: "low" }), { enable_thinking: true, thinking_budget: 2048 });
  LLMInternals.markSiliconflowThinkingCapability(siliconConfig.baseURL, siliconConfig.model, false);
  assert.equal(LLMInternals.siliconflowThinkingCapability(siliconConfig.baseURL, siliconConfig.model), false);
  assert.equal(LLMInternals.siliconflowThinkingCapability(siliconConfig.baseURL, "never-probed"), null);
  const siliconKey = LLMInternals.siliconflowCapabilityKey(siliconConfig.baseURL, siliconConfig.model);
  context.LitMTrans.Utils.setPref("siliconflowThinkingCapabilities", JSON.stringify({
    [siliconKey]: { supported: true, checkedAt: Date.now() - 8 * 24 * 60 * 60 * 1000 }
  }));
  assert.equal(
    LLMInternals.siliconflowThinkingCapability(siliconConfig.baseURL, siliconConfig.model),
    null,
    "expired SiliconFlow capability probes must be discarded"
  );
  context.LitMTrans.Utils.setPref("siliconflowThinkingCapabilities", JSON.stringify({ [siliconKey]: true }));
  assert.equal(
    LLMInternals.siliconflowThinkingCapability(siliconConfig.baseURL, siliconConfig.model),
    null,
    "legacy bare-boolean capability records must be re-probed"
  );
  const sanitized = LLMInternals.sanitizeContentForAPI([
    { type: "text", text: "来源: C:\\Users\\Alice\\paper.pdf" },
    { type: "image_url", image_url: { url: "data:image/png;base64,AA==", extra: "drop" } },
    { type: "tool_result", content: "must not leak" }
  ]);
  assert.deepEqual(sanitized, [
    { type: "text", text: "来源: [本地路径已隐藏]" },
    { type: "image_url", image_url: { url: "data:image/png;base64,AA==" } }
  ]);

  const geminiDefaultPayload = { model: "gemini-2.5-flash", messages: [], stream: true };
  LLMInternals.applyReasoningPayload(geminiDefaultPayload, {
    provider: "gemini",
    baseURL: "https://generativelanguage.googleapis.com/v1beta/openai",
    model: "gemini-2.5-flash",
    thinkingMode: "default",
    reasoningEffort: "default"
  });
  assert.equal(geminiDefaultPayload.reasoning_effort, "medium");
  assert.equal(
    LLMInternals.geminiOpenAIChatURL("https://generativelanguage.googleapis.com/v1beta"),
    "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    "Gemini chat must retain the Python project's OpenAI-compatible transport"
  );

  const geminiThoughtPayload = { model: "gemini-3.1-flash-lite", messages: [], stream: true };
  LLMInternals.applyReasoningPayload(geminiThoughtPayload, {
    provider: "gemini",
    baseURL: "https://generativelanguage.googleapis.com/v1beta/openai",
    model: "gemini-3.1-flash-lite",
    thinkingMode: "default",
    reasoningEffort: "default",
    showReasoning: true
  });
  assert.equal(geminiThoughtPayload.reasoning_effort, undefined);
  assert.deepEqual(geminiThoughtPayload.extra_body, {
    google: { thinking_config: { thinking_level: "medium", include_thoughts: true } }
  });
}

async function testIndependentTranslationAndChatSettings() {
  assert.equal(LLMInternals.requestTimeout({}), 300000, "an omitted timeout must retain the transport default");
  assert.equal(LLMInternals.requestTimeout({ timeout: 0 }), 0, "an explicit zero timeout must disable the wall-clock deadline");
  assert.equal(LLMInternals.requestTimeout({ timeout: null }), 0, "an explicit null timeout must disable the wall-clock deadline");
  const secrets = {
    has: () => false,
    hasMinerUToken: false,
    llmKeyName: provider => `llm:${provider}`,
    getLLMKey: () => "",
    setLLMKey() {},
    removeLLMKey() {},
    setMinerUToken() {},
    removeMinerUToken() {}
  };
  const llm = new LLMService(secrets);
  const defaults = llm.getSettings();
  assert.equal(llm.getSettings("chat").chatUsesTranslationModel, true, "chat must share the translation model by default");
  assert.equal(defaults.sourceLanguage, "自动识别", "LLM translation must infer the source language");
  assert.equal(defaults.chunkChars, 135000, "chunked fallback must use the Python default boundary");
  assert.equal(defaults.layoutChunkChars, 135000, "layout translation must cap each JSON group at the shared character boundary");
  assert.equal(defaults.layoutChunkBlocks, 160, "layout translation must cap the number of id mappings per group");
  llm.saveSettings({
    webPageImageQuality: "high",
    webInputMode: "clipboard",
    deleteWebTranslationSessions: false
  }, "translation");
  const savedWebSettings = llm.getSettings("translation");
  assert.equal(savedWebSettings.webPageImageQuality, "high", "web page image quality must persist independently of input mode");
  assert.equal(savedWebSettings.webInputMode, "clipboard", "web input mode must persist");
  assert.equal(savedWebSettings.deleteWebTranslationSessions, false, "web translation session cleanup preference must persist");
  llm.saveSettings({ webPageImageQuality: "none" }, "translation");
  const legacyNoneWebSettings = llm.getSettings("translation");
  assert.equal(legacyNoneWebSettings.webPageImageQuality, "high", "legacy none page image quality must migrate to high");
  llm.saveSettings({
    webPageImageQuality: "invalid",
    webInputMode: "invalid",
    deleteWebTranslationSessions: "false"
  }, "translation");
  const normalizedWebSettings = llm.getSettings("translation");
  assert.equal(normalizedWebSettings.webPageImageQuality, "high", "invalid web page image quality must fall back to high");
  assert.equal(normalizedWebSettings.webInputMode, "auto", "invalid web input mode must fall back to auto");
  assert.equal(normalizedWebSettings.deleteWebTranslationSessions, false, "string false must remain false when restoring web settings");
  llm.saveSettings({ sourceLanguage: "日文", chunkChars: 20000, layoutChunkChars: 60000, layoutChunkBlocks: 20 }, "translation");
  const fixedTranslationDefaults = llm.getSettings("translation");
  assert.equal(fixedTranslationDefaults.sourceLanguage, "自动识别", "source-language preferences must not affect LLM translation");
  assert.equal(fixedTranslationDefaults.chunkChars, 135000, "chunk boundaries must remain internal");
  assert.equal(fixedTranslationDefaults.layoutChunkChars, 135000, "layout character grouping must remain internal");
  assert.equal(fixedTranslationDefaults.layoutChunkBlocks, 160, "layout block grouping must remain internal");
  llm.saveSettings({ customTranslationInstruction: "统一保留缩写" }, "translation");
  assert.equal(llm.getSettings("translation").customTranslationInstruction, "统一保留缩写");
  assert(new TranslationService({}, llm).baseSystemPrompt(llm.getSettings("translation")).includes("统一保留缩写"), "custom translation instructions must be sent with translation prompts");
  llm.saveSettings({ readerFontPt: 36.25 }, "translation");
  assert.equal(llm.getSettings("translation").readerFontPt, 12, "reader font size must remain the built-in default");
  assert.equal(context.LitMTransPort.normalizeSettings({ readerFontPt: 3.25 }).readerFontPt, 3.25, "core settings must preserve positive reader font sizes below the former lower bound");
  llm.saveSettings({
    provider: "deepseek",
    baseURL: "https://api.deepseek.com",
    model: "deepseek-reasoner",
    thinkingMode: "enabled",
    reasoningEffort: "max"
  }, "translation");
  llm.saveSettings({
    provider: "openrouter",
    baseURL: "https://openrouter.ai/api",
    model: "chat-model",
    thinkingMode: "disabled",
    reasoningEffort: "default"
  }, "chat");
  const translation = llm.getSettings("translation");
  const chat = llm.getSettings("chat");
  assert.equal(translation.provider, "deepseek");
  assert.equal(translation.model, "deepseek-reasoner");
  assert.equal(translation.thinkingMode, "enabled", "translation thinking mode must persist");
  assert.equal(translation.reasoningEffort, "max", "translation reasoning effort must persist");
  llm.saveSettings({
    provider: "deepseek", baseURL: "https://api.deepseek.com", model: "translation-fast-model",
    thinkingMode: "disabled", reasoningEffort: "low"
  }, "translation");
  llm.saveSettings({ provider: "deepseek", baseURL: "https://api.deepseek.com", model: "deepseek-reasoner" }, "translation");
  const restoredTranslationReasoningModel = llm.getSettings("translation");
  assert.equal(restoredTranslationReasoningModel.thinkingMode, "enabled", "translation reasoning mode must be restored per model");
  assert.equal(restoredTranslationReasoningModel.reasoningEffort, "max", "translation reasoning effort must be restored per model");
  assert.equal(chat.provider, "openrouter");
  assert.equal(chat.baseURL, "https://openrouter.ai/api/v1");
  assert.equal(chat.model, "chat-model");
  assert.equal(chat.thinkingMode, "disabled");
  assert.equal(chat.chatUsesTranslationModel, false, "saving a dedicated chat profile must disable model sharing");
  // Python stores reasoning controls per provider/model, not globally. A
  // fast chat model and a reasoning model must recover their own visibility.
  llm.saveSettings({
    provider: "oneapi", baseURL: "https://gateway.invalid/v1", model: "reasoning-model",
    thinkingMode: "enabled", reasoningEffort: "high", showReasoning: true
  }, "chat");
  llm.saveSettings({
    provider: "oneapi", baseURL: "https://gateway.invalid/v1", model: "fast-model",
    thinkingMode: "disabled", reasoningEffort: "default", showReasoning: false
  }, "chat");
  llm.saveSettings({
    provider: "oneapi", baseURL: "https://gateway.invalid/v1", model: "reasoning-model"
  }, "chat");
  const restoredReasoningModel = llm.getSettings("chat");
  assert.equal(restoredReasoningModel.thinkingMode, "enabled");
  assert.equal(restoredReasoningModel.reasoningEffort, "high");
  assert.equal(restoredReasoningModel.showReasoning, true);
  const previousChatEngine = prefValues.get("extensions.litmtrans.chatEngine");
  prefValues.set("extensions.litmtrans.chatEngine", "api");
  await assert.rejects(
    () => llm.ensureConfiguredModel({ purpose: "translation", model: "" }),
    /尚未选择翻译模型/
  );
  if (previousChatEngine === undefined) prefValues.delete("extensions.litmtrans.chatEngine");
  else prefValues.set("extensions.litmtrans.chatEngine", previousChatEngine);
  assert.equal(typeof ChatInternals.DEFAULT_KEY_POINTS_PROMPT, "string");
  assert(ChatInternals.DEFAULT_KEY_POINTS_PROMPT.trim().length > 0, "default key-points prompt must stay non-empty");
}

async function testExplicitAPIRoutePropagation() {
  const prefNames = [
    "extensions.litmtrans.chatEngine",
    "extensions.litmtrans.chatUsesTranslationModel",
    "extensions.litmtrans.chatProvider",
    "extensions.litmtrans.chatBaseURL",
    "extensions.litmtrans.chatModel"
  ];
  const snapshot = new Map(prefNames.map(name => [name, prefValues.get(name)]));
  const restorePreferences = () => {
    for (const [name, value] of snapshot) {
      if (value === undefined) prefValues.delete(name);
      else prefValues.set(name, value);
    }
  };
  try {
    prefValues.set("extensions.litmtrans.chatEngine", "deepseek_web");
    prefValues.set("extensions.litmtrans.chatUsesTranslationModel", false);
    prefValues.set("extensions.litmtrans.chatProvider", "oneapi");
    prefValues.set("extensions.litmtrans.chatBaseURL", "https://gateway.invalid/v1");
    prefValues.set("extensions.litmtrans.chatModel", "route-model");
    const secrets = {
      has: () => true,
      llmKeyName: provider => `llm:${provider}`,
      getLLMKey: () => "test-key"
    };
    const configuredLLM = new LLMService(secrets);
    assert.equal(
      configuredLLM.resolveConfig({ purpose: "chat" }).provider,
      "deepseek_web",
      "the global web default must remain active when no route is explicit"
    );
    const explicitAPIConfig = configuredLLM.resolveConfig({ purpose: "chat", engine: "api", aiMode: "api" });
    assert.equal(explicitAPIConfig.provider, "oneapi", "an explicit API route must override the global web default");
    assert.equal(explicitAPIConfig.model, "route-model");
    const ensuredAPIConfig = await configuredLLM.ensureConfiguredModel(explicitAPIConfig);
    assert.equal(ensuredAPIConfig.provider, "oneapi", "ensureConfiguredModel must not reapply the global web default");
    assert.equal(ensuredAPIConfig.model, "route-model");

    let chatResolveOptions = null;
    let completionOptions = null;
    const originalResolveConfig = configuredLLM.resolveConfig.bind(configuredLLM);
    configuredLLM.resolveConfig = options => {
      chatResolveOptions = { ...options };
      return originalResolveConfig(options);
    };
    configuredLLM.complete = async (_messages, options) => {
      completionOptions = { ...options };
      options.onText?.("回答");
      return { text: "回答", reasoning: "", model: "route-model" };
    };
    const chat = new ChatService(new MemoryStorage(), configuredLLM, { load: async () => ({ markdown: "" }) });
    chat.attachCurrentDocumentToFirstTurn = async (_documentID, session) => session;
    chat.buildContext = async () => "";
    chat.historyMessagesForAPI = async () => [{ role: "user", content: "问题" }];
    chat.resolveAssistantImageCitations = async () => [];
    chat.saveSession = async (_documentID, session) => session;
    await chat.generateReply(
      "doc",
      { id: "document-chat", apiCacheSessionID: "cache", messages: [{ id: "user-1", role: "user", content: "问题" }] },
      0,
      { engine: "api", aiMode: "api" }
    );
    assert.equal(chatResolveOptions.engine, "api", "chat model resolution must retain the already-selected API route");
    assert.equal(chatResolveOptions.aiMode, "api");
    assert.equal(completionOptions.engine, "api");
    assert.equal(completionOptions.aiMode, "api");

    const createCaptureLLM = () => {
      const calls = [];
      return {
        calls,
        getSettings: () => ({
          provider: "oneapi",
          baseURL: "https://gateway.invalid/v1",
          model: "route-model",
          apiKey: "test-key",
          targetLanguage: "简体中文"
        }),
        isWebEngineActive: options => options.engine === "deepseek_web" || options.aiMode === "web",
        resolveConfig: options => {
          calls.push({ ...options });
          throw new Error("route capture");
        },
        ensureConfiguredModel: async config => config
      };
    };
    const translationLLM = createCaptureLLM();
    await assert.rejects(
      () => new TranslationService({}, translationLLM).translate("doc", "source", { engine: "api", aiMode: "api" }),
      /route capture/
    );
    assert.equal(translationLLM.calls[0].engine, "api", "stream translation must retain the API route while resolving its model");
    assert.equal(translationLLM.calls[0].aiMode, "api");

    const layoutLLM = createCaptureLLM();
    await assert.rejects(
      () => new LayoutTranslationService({}, layoutLLM).translate("doc", { engine: "api", aiMode: "api" }),
      /route capture/
    );
    assert.equal(layoutLLM.calls[0].engine, "api", "layout translation must retain the API route while resolving its model");
    assert.equal(layoutLLM.calls[0].aiMode, "api");

    const controller = new context.LitMTrans.Controller({ rootURI: "chrome://litmtrans/" });
    let diagnosticRoute = null;
    controller.llm = {
      resolveConfig: options => {
        diagnosticRoute = { ...options };
        return {
          provider: "gemini",
          baseURL: "https://generativelanguage.googleapis.com/v1beta",
          model: "gemini-test",
          apiKey: "test-key"
        };
      },
      ensureConfiguredModel: async config => config
    };
    const originalRequestJSON = H.requestJSON;
    H.requestJSON = async () => { throw new Error("offline diagnostic"); };
    try {
      await controller.runGeminiTransportProbe();
    }
    finally {
      H.requestJSON = originalRequestJSON;
    }
    assert.equal(diagnosticRoute.engine, "api", "API diagnostics must not inherit the global web default");
    assert.equal(diagnosticRoute.aiMode, "api");
  }
  finally {
    restorePreferences();
  }
}

async function testChatImageRoutePropagation() {
  let imageOptions = null;
  const llm = {
    getSettings: () => ({
      provider: "oneapi",
      model: "gpt-image-test",
      chatImageSize: "1024x1024",
      chatImageQuality: "high",
      chatImageFormat: "png"
    }),
    generateImage: async (_prompt, options) => {
      imageOptions = { ...options };
      return { text: "图片已生成", images: [] };
    }
  };
  const chat = new ChatService(new MemoryStorage(), llm, null);
  chat.historyMessagesForAPI = async () => [{ role: "user", content: "画一张图" }];
  chat.imageInputsForTurn = async () => ({ images: [], label: "" });
  chat.persistGeneratedImages = async () => [];
  chat.saveSession = async (_documentID, session) => session;
  await chat.generateImageReply(
    "doc",
    { id: "document-chat", messages: [{ id: "user-1", role: "user", content: "画一张图" }] },
    0,
    { engine: "api", aiMode: "api" }
  );
  assert.equal(imageOptions.engine, "api", "image generation must retain the explicit API engine");
  assert.equal(imageOptions.aiMode, "api", "image generation must retain the explicit API mode");
}

async function testOpenAIResponses() {
  const llm = new LLMService({ llmKeyName: id => id, has: () => true, getLLMKey: () => "test" });
  const original = context.fetch;
  const options = {
    provider: "openai", baseURL: U.providerSpec("openai").defaultBaseURL, model: "gpt-6-luna",
    engine: "api", purpose: "layout", thinkingMode: "enabled", reasoningEffort: "high", showReasoning: true
  };
  const messages = [{ role: "user", content: [
    { type: "text", text: "translate" }, { type: "image_url", image_url: { url: "data:image/png;base64,AA==" } }
  ] }];
  const response = {
    object: "response", model: options.model,
    output: [{ type: "reasoning", summary: [{ type: "summary_text", text: "摘要" }] },
      { type: "message", content: [{ type: "output_text", text: "正文" }] }],
    usage: { input_tokens: 15, output_tokens: 12, output_tokens_details: { reasoning_tokens: 8 } }
  };
  try {
    context.fetch = async (url, request) => {
      assert.equal(url, "https://api.openai.com/v1/responses");
      const body = JSON.parse(request.body);
      assert.equal(body.input[0].content[1].type, "input_image");
      assert.equal(body.messages, undefined);
      if (!body.stream) {
        assert.deepEqual(body.reasoning, { effort: "none" });
        return new Response(JSON.stringify({ ...response, output: response.output.slice(1),
          usage: { output_tokens: 4, output_tokens_details: { reasoning_tokens: 0 } } }));
      }
      assert.deepEqual(body.reasoning, { effort: "high", summary: "auto" });
      const events = [{ type: "response.reasoning_summary_text.delta", delta: "摘要" },
        { type: "response.output_text.delta", delta: "正文" }, { type: "response.completed", response }];
      return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(""),
        { headers: { "content-type": "text/event-stream" } });
    };
    const logs = [];
    const result = await llm.complete(messages, { ...options, emit: event => logs.push(event.message) });
    assert.equal(result.text, "正文");
    assert.equal(result.reasoning, "摘要");
    assert.equal(result.usage.completion_tokens_details.reasoning_tokens, 8);
    assert.match(logs.at(-1), /8 Token/);
    const direct = await llm.complete(messages, { ...options, stream: false, thinkingMode: "disabled" });
    assert.equal(direct.text, "正文");
    assert.equal(direct.reasoning, "");
    assert.equal(direct.usage.completion_tokens_details.reasoning_tokens, 0);
  } finally {
    context.fetch = original;
  }
}

async function testHTTPStreaming() {
  const originalFetch = context.fetch;
  const encoder = new TextEncoder();
  const chunks = [
    encoder.encode('data: {"choices":[{"delta":{"content":"A"}}]}\n'),
    encoder.encode('data: {"choices":[{"delta":{"content":"<thought>reason"}}]}\n'),
    encoder.encode('data: {"choices":[{"delta":{"content":"ing</thought>B"}}]}\n'),
    encoder.encode('data: [DONE]\n')
  ];
  let index = 0;
  context.fetch = async () => ({
    ok: true,
    status: 200,
    statusText: 'OK',
    headers: { get: name => String(name).toLowerCase() === 'content-type' ? 'text/event-stream' : '' },
    body: {
      getReader() {
        return {
          async read() {
            if (index >= chunks.length) return { done: true, value: undefined };
            return { done: false, value: chunks[index++] };
          },
          async cancel() {}
        };
      }
    }
  });
  try {
    let streamed = '';
    let reasoning = '';
    const result = await H.streamOpenAI('https://example.invalid/chat/completions', { stream: true }, {
      token: 'x',
      onText: delta => { streamed += delta; },
      onReasoning: delta => { reasoning += delta; }
    });
    assert.equal(streamed, 'AB');
    assert.equal(result.text, 'AB');
    assert.equal(reasoning, 'reasoning');
    assert.equal(result.reasoning, 'reasoning');

    let cancelled = false;
    context.fetch = async () => ({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: { get: name => String(name).toLowerCase() === 'content-type' ? 'text/event-stream' : '' },
      body: {
        getReader() {
          return {
            read() { return new Promise(() => {}); },
            async cancel() { cancelled = true; }
          };
        }
      }
    });
    await assert.rejects(
      () => H.streamOpenAI('https://example.invalid/chat/completions', { stream: true }, {
        token: 'x',
        timeout: 1000,
        firstEventTimeout: 10
      }),
      error => error?.name === 'StreamTimeoutError' && error?.timeout === true
    );
    assert.equal(cancelled, true, 'a stalled stream reader must be cancelled after the first-event deadline');
  }
  finally {
    context.fetch = originalFetch;
  }
}

async function testGeminiQuotaCooldownUsesRetryAfter() {
  assert.equal(H.retryAfterMilliseconds({ get: () => "2" }, 0), 2000);
  assert.equal(
    H.retryAfterMilliseconds({ get: () => "Thu, 01 Jan 1970 00:00:03 GMT" }, 1000),
    2000
  );
  const llm = new LLMService({
    has: () => true,
    llmKeyName: provider => `llm:${provider}`,
    getLLMKey: () => "test-key"
  });
  llm.resolveConfig = () => ({
    provider: "gemini",
    baseURL: "https://generativelanguage.googleapis.com/v1beta/openai",
    model: "gemini-test",
    apiKey: "test-key"
  });
  let now = 1000;
  const waits = [];
  const notices = [];
  llm.rateLimitNow = () => now;
  llm.rateLimitSleep = async milliseconds => {
    waits.push(milliseconds);
    now += milliseconds;
  };
  let calls = 0;
  llm.completeOnce = async () => {
    calls++;
    if (calls === 1) throw new H.HTTPError("HTTP 429: RESOURCE_EXHAUSTED", 429, "", 2500);
    return { text: "恢复成功", reasoning: "", usage: null };
  };
  const previousChatEngine = prefValues.get("extensions.litmtrans.chatEngine");
  prefValues.set("extensions.litmtrans.chatEngine", "api");
  const result = await llm.complete([], {
    onRateLimitWait: event => notices.push(event)
  });
  if (previousChatEngine === undefined) prefValues.delete("extensions.litmtrans.chatEngine");
  else prefValues.set("extensions.litmtrans.chatEngine", previousChatEngine);
  assert.equal(result.text, "恢复成功");
  assert.equal(calls, 2);
  assert.deepEqual(waits, [2500], "Gemini retries must respect Retry-After instead of imposing a proactive RPM limit");
  assert.equal(notices.length, 1);
  assert.equal(notices[0].waitMs, 2500);
}

async function testDeepSeekGlobalConcurrencyLimit() {
  const llm = new LLMService({
    getLLMKey: () => "test-key"
  });
  llm.resolveConfig = () => ({
    provider: "deepseek",
    baseURL: "https://api.deepseek.com",
    model: "deepseek-chat",
    apiKey: "test-key"
  });
  const originalStreamOpenAI = H.streamOpenAI;
  let active = 0;
  let maximumActive = 0;
  H.streamOpenAI = async () => {
    active++;
    maximumActive = Math.max(maximumActive, active);
    await new Promise(resolve => setTimeout(resolve, 1));
    active--;
    return { text: "ok", reasoning: "", usage: null };
  };
  const previousChatEngine = prefValues.get("extensions.litmtrans.chatEngine");
  prefValues.set("extensions.litmtrans.chatEngine", "api");
  try {
    const requestCount = LLMInternals.DEEPSEEK_CONCURRENCY_LIMIT + 5;
    const results = await Promise.all(
      Array.from({ length: requestCount }, () => llm.complete([], { stream: true }))
    );
    assert.equal(results.length, requestCount);
    assert(maximumActive > 3 && maximumActive <= LLMInternals.DEEPSEEK_CONCURRENCY_LIMIT,
      `expected the shared DeepSeek limiter to allow up to 500 requests without exceeding it, got ${maximumActive}`);
  }
  finally {
    H.streamOpenAI = originalStreamOpenAI;
    if (previousChatEngine === undefined) prefValues.delete("extensions.litmtrans.chatEngine");
    else prefValues.set("extensions.litmtrans.chatEngine", previousChatEngine);
  }
}

async function testPresignedUploadHeaders() {
  const originalFetch = context.fetch;
  let received = null;
  context.fetch = async (_url, options) => {
    received = options;
    return { ok: true, status: 200, statusText: "OK", headers: { get: () => "" } };
  };
  try {
    await H.uploadBytes("https://oss.example.invalid/presigned", new Uint8Array([1, 2, 3]));
    assert.equal(received.method, "PUT");
    assert.equal(received.headers["Content-Type"], undefined, "presigned MinerU upload must not add Content-Type");
    assert.equal(received.headers["User-Agent"], "LitMTrans/2.0.0");
  }
  finally {
    context.fetch = originalFetch;
  }
}

async function testRequestAuditExcludesSecrets() {
  const storage = new MemoryStorage();
  U.setPref("requestAudit", true);
  const path = await context.LitMTrans.Storage.prototype.writeRequestAudit.call(
    storage,
    "doc",
    "流式-全文连续翻译-第1轮",
    {
      provider: "oneapi",
      baseURL: "https://gateway.invalid/v1",
      model: "test-model",
      apiKey: "must-not-appear",
      promptCacheKey: "cache-key"
    },
    [
      { role: "system", content: "system prompt" },
      { role: "user", content: "full source text" }
    ],
    300
  );
  const saved = await storage.readText(path, "");
  assert(saved.includes("system prompt"));
  assert(saved.includes("full source text"));
  assert(saved.includes("请求缓存标识: cache-key"));
  assert(!saved.includes("must-not-appear"));
  U.setPref("requestAudit", false);
}

async function testImageGenerationRequest() {
  const secrets = {
    has: () => true,
    hasMinerUToken: false,
    llmKeyName: provider => `llm:${provider}`,
    getLLMKey: () => "test-key",
    setLLMKey() {}, removeLLMKey() {}, setMinerUToken() {}, removeMinerUToken() {}
  };
  const llm = new LLMService(secrets);
  llm.saveSettings({
    provider: "oneapi", baseURL: "https://gateway.invalid/v1", model: "gpt-image-test",
    showReasoning: false
  }, "chat");
  const originalRequestJSON = H.requestJSON;
  let request = null;
  H.requestJSON = async (method, url, options) => {
    request = { method, url, options };
    return { data: [{ b64_json: "iVBORw0KGgo=" }], revised_prompt: "revised" };
  };
  try {
    const result = await llm.generateImage("draw a figure", {
      engine: "api", provider: "oneapi", baseURL: "https://gateway.invalid/v1", model: "gpt-image-test", apiKey: "test-key",
      imageSize: "1024x1024", imageQuality: "high", imageFormat: "png"
    });
    assert.equal(request.method, "POST");
    assert.equal(request.url, "https://gateway.invalid/v1/images/generations");
    assert.deepEqual(request.options.json, {
      model: "gpt-image-test", prompt: "draw a figure", size: "1024x1024", quality: "high", output_format: "png"
    });
    assert.equal(result.images.length, 1);
    assert.equal(result.images[0].mimeType, "image/png");
    assert(result.text.includes("revised"));
  }
  finally {
    H.requestJSON = originalRequestJSON;
  }
}

function testProviderCardsApplyToSelectedPurpose() {
  const controller = context.LitMTrans.createController({
    id: "litmtrans@local",
    version: "1.0.0",
    rootURI: "file:///plugin/"
  });
  const secrets = new Map();
  controller.secrets = {
    has: key => secrets.has(key),
    get: key => secrets.get(key) || "",
    set: (key, value) => secrets.set(key, value),
    remove: key => secrets.delete(key),
    llmKeyName: provider => `llm:${provider}`,
    getLLMKey: provider => secrets.get(`llm:${provider}`) || "",
    setLLMKey: (provider, value) => secrets.set(`llm:${provider}`, value),
    removeLLMKey: provider => secrets.delete(`llm:${provider}`),
    getMinerUToken: () => "",
    hasMinerUToken: () => false
  };
  controller.llm = new LLMService(controller.secrets);
  const previousCards = context.LitMTrans.Utils.getPref("providerCards", "[]");
  try {
    controller.writeProviderCards([]);
    const saved = controller.saveProviderCard({
      name: "翻译线路",
      provider: "deepseek",
      baseURL: "https://api.deepseek.com",
      apiKey: "card-key"
    });
    assert.deepEqual(controller.getProviderCardAPIKey(saved.card.id), {
      cardID: saved.card.id,
      apiKey: "card-key",
      hasAPIKey: true
    }, "a memory card editor must receive the real saved key for an unambiguous masked display");
    controller.llm.saveSettings({ provider: "deepseek", model: "remembered-translation-model" }, "translation");
    controller.llm.saveSettings({ provider: "oneapi", model: "translate-model" }, "translation");
    controller.llm.saveSettings({ provider: "openrouter", model: "chat-model" }, "chat");
    const applied = controller.applyProviderCard(saved.card.id, "translation");
    assert.equal(applied.purpose, "translation");
    assert.equal(controller.llm.getSettings("translation").provider, "deepseek");
    assert.equal(controller.llm.getSettings("translation").baseURL, "https://api.deepseek.com");
    assert.equal(controller.llm.getSettings("translation").model, "remembered-translation-model", "a card must retain that provider's remembered translation model");
    assert.equal(controller.llm.getSettings("chat").provider, "openrouter", "applying to translation must not alter a dedicated chat model");
    assert.equal(controller.llm.getSettings("translation").hasAPIKey, true);
    const cleared = controller.saveProviderCard({
      cardID: saved.card.id,
      name: "翻译线路",
      provider: "deepseek",
      baseURL: "https://api.deepseek.com",
      apiKey: ""
    });
    assert.equal(cleared.card.hasAPIKey, false, "clearing a visible memory-card key must delete it instead of silently retaining it");
    assert.equal(controller.getProviderCardAPIKey(saved.card.id).apiKey, "");
  }
  finally {
    context.LitMTrans.Utils.setPref("providerCards", previousCards);
  }
}

function testGeminiRequestHeadersDoNotImpersonateGoogleSDK() {
  const llm = new LLMService(new MemoryStorage(), {
    getLLMKey: () => "test-key"
  });
  const headers = llm.requestHeaders({
    provider: "gemini",
    baseURL: "https://generativelanguage.googleapis.com/v1beta",
    apiKey: "test-key"
  });
  assert.equal(headers["x-goog-api-key"], "test-key");
  assert.equal(
    headers["x-goog-api-client"],
    undefined,
    "the plugin must not send an invented Google SDK identification header"
  );
}

function testOneAPIRequestHeadersKeepCacheSessionStable() {
  const llm = new LLMService(new MemoryStorage(), {
    getLLMKey: () => "test-key"
  });
  const headers = llm.requestHeaders({
    provider: "oneapi",
    baseURL: "https://gateway.invalid/v1",
    apiKey: "test-key",
    promptCacheKey: "4b8e51bf-91ea-4a2d-b6c8-100000000001"
  });
  assert.equal(headers["session-id"], "4b8e51bf-91ea-4a2d-b6c8-100000000001");
  assert.equal(headers["thread-id"], headers["session-id"]);
  assert.equal(headers["x-client-request-id"], headers["session-id"]);

  const compatibleHeaders = llm.requestHeaders({
    provider: "openai_compatible",
    baseURL: "https://gateway.invalid/v1",
    apiKey: "test-key",
    promptCacheKey: "4b8e51bf-91ea-4a2d-b6c8-100000000002"
  });
  assert.equal(compatibleHeaders["session-id"], "4b8e51bf-91ea-4a2d-b6c8-100000000002");

  const openRouterKey = "4b8e51bf-91ea-4a2d-b6c8-100000000003";
  const openRouterHeaders = llm.requestHeaders({
    provider: "openrouter", baseURL: "https://openrouter.ai/api/v1", apiKey: "test-key", promptCacheKey: openRouterKey
  });
  assert.equal(openRouterHeaders["x-session-id"], openRouterKey, "OpenRouter must receive its documented sticky-routing session header");
  assert.equal(openRouterHeaders["session-id"], undefined, "OpenRouter must not receive gateway-specific cache headers");
  const openRouterPayload = { model: "deepseek/deepseek-v4-flash-0731", messages: [], stream: true };
  assert.equal(LLMInternals.applyPromptCacheSession(openRouterPayload, { provider: "openrouter", promptCacheKey: openRouterKey }), true);
  assert.equal(openRouterPayload.session_id, openRouterKey);
  assert.deepEqual(openRouterPayload.stream_options, { include_usage: true });
  const anthropicPayload = { messages: [{ role: "system", content: "stable" }, { role: "user", content: "question" }] };
  assert.equal(LLMInternals.applyOpenRouterCacheStrategy(anthropicPayload, { provider: "openrouter", model: "anthropic/claude-sonnet-4" }), "anthropic-auto");
  assert.deepEqual(anthropicPayload.cache_control, { type: "ephemeral" });
  const qwenPayload = { messages: [{ role: "system", content: "stable" }, { role: "user", content: "question" }] };
  assert.equal(LLMInternals.applyOpenRouterCacheStrategy(qwenPayload, { provider: "openrouter", model: "qwen/qwen3-coder-plus" }), "explicit-breakpoint");
  assert.deepEqual(qwenPayload.messages[0].content[0].cache_control, { type: "ephemeral" }, "explicit-cache models must mark the stable prompt prefix");

  const anthropicNonePayload = { messages: [{ role: "system", content: "stable" }, { role: "user", content: "single-pass" }] };
  assert.equal(LLMInternals.applyOpenRouterCacheStrategy(anthropicNonePayload, { provider: "openrouter", model: "anthropic/claude-haiku-5.5" }, "none"), "none");
  assert.equal(anthropicNonePayload.cache_control, undefined, "single-pass none policy must omit top-level cache_control");

  const anthropicExplicitPayload = {
    messages: [
      { role: "system", content: "stable" },
      { role: "user", content: [{ type: "text", text: "shared prefix", cacheBreakpoint: true }, { type: "text", text: "group 1" }] }
    ]
  };
  assert.equal(LLMInternals.applyOpenRouterCacheStrategy(anthropicExplicitPayload, { provider: "openrouter", model: "anthropic/claude-haiku-5.5" }, "explicit"), "explicit-marked");
  assert.equal(anthropicExplicitPayload.cache_control, undefined, "explicit policy must not add top-level cache_control");
  assert.deepEqual(anthropicExplicitPayload.messages[1].content[0].cache_control, { type: "ephemeral" });
  assert.equal(anthropicExplicitPayload.messages[1].content[0].cacheBreakpoint, undefined);
  assert.equal(anthropicExplicitPayload.messages[1].content[1].cache_control, undefined);

  const openaiNone = LLMInternals.responsesPayload(
    { model: "gpt-6-luna", messages: [{ role: "user", content: "single" }], stream: true },
    { promptCacheKey: "k1" },
    "none"
  );
  assert.deepEqual(openaiNone.prompt_cache_options, { mode: "explicit" });
  const openaiExplicit = LLMInternals.responsesPayload(
    {
      model: "gpt-6-luna",
      messages: [{ role: "user", content: [{ type: "text", text: "shared", cacheBreakpoint: true }, { type: "text", text: "blk" }] }],
      stream: true
    },
    { promptCacheKey: "k1" },
    "explicit"
  );
  assert.deepEqual(openaiExplicit.prompt_cache_options, { mode: "explicit" });
  assert.deepEqual(openaiExplicit.input[0].content[0].prompt_cache_breakpoint, { mode: "explicit" });
  assert.equal(openaiExplicit.input[0].content[1].prompt_cache_breakpoint, undefined);

  // Older OpenAI models must skip prompt_cache_options / prompt_cache_breakpoint
  const openaiLegacy = LLMInternals.responsesPayload(
    {
      model: "gpt-4o",
      messages: [
        { role: "user", content: [{ type: "text", text: "shared", cacheBreakpoint: true }, { type: "text", text: "blk" }] },
        { role: "assistant", content: [{ type: "text", text: "prev answer" }, { type: "image_url", image_url: { url: "data:image/png;base64,QUJD" } }] }
      ],
      stream: true
    },
    { promptCacheKey: "k1" },
    "explicit"
  );
  assert.equal(openaiLegacy.prompt_cache_options, undefined, "older OpenAI models must not send prompt_cache_options");
  assert.equal(openaiLegacy.input[0].content[0].prompt_cache_breakpoint, undefined);
  assert.deepEqual(openaiLegacy.input[1].content, [{ type: "output_text", text: "prev answer" }], "assistant array content must use output_text and omit input_image");

  assert.equal(
    LLMInternals.formatUsageLog(
      {
        input_tokens: 7485,
        output_tokens: 120,
        input_tokens_details: { cached_tokens: 0, cache_write_tokens: 7451 },
        output_tokens_details: { reasoning_tokens: 107 }
      },
      "gpt-6-luna",
      "openai"
    ),
    "gpt-6-luna · 输入7485 · 缓存命中0 · 缓存写入7451 · 输出120 · 推理107 Token"
  );
}

async function testAnthropicMessagesProtocol() {
  const llm = new LLMService({
    has: () => true,
    llmKeyName: provider => `llm:${provider}`,
    getLLMKey: () => "sk-ant-test"
  });
  const headers = llm.requestHeaders({
    provider: "anthropic",
    baseURL: "https://api.anthropic.com/v1",
    apiKey: "sk-ant-test"
  });
  assert.equal(headers["x-api-key"], "sk-ant-test");
  assert.equal(headers["anthropic-version"], "2023-06-01");

  const explicitBody = LLMInternals.anthropicPayload(
    {
      model: "claude-sonnet-4-6",
      messages: [
        { role: "system", content: "You are a translator." },
        {
          role: "user",
          content: [
            { type: "text", text: "shared context", cacheBreakpoint: true },
            { type: "text", text: "group 1 blocks" }
          ]
        },
        {
          role: "user",
          content: [{ type: "image_url", image_url: { url: "data:image/png;base64,QUJD" } }]
        }
      ],
      temperature: 0.2,
      stream: true
    },
    { provider: "anthropic", thinkingMode: "enabled", reasoningEffort: "high" },
    "explicit"
  );
  assert.equal(explicitBody.cache_control, undefined, "explicit policy must not set top-level cache_control");
  assert.deepEqual(explicitBody.system, [{ type: "text", text: "You are a translator." }]);
  assert.equal(explicitBody.messages.length, 1, "consecutive user messages must merge for Anthropic");
  assert.deepEqual(explicitBody.messages[0].content[0].cache_control, { type: "ephemeral" });
  assert.equal(explicitBody.messages[0].content[1].cache_control, undefined);
  assert.deepEqual(explicitBody.messages[0].content[2], {
    type: "image",
    source: { type: "base64", media_type: "image/png", data: "QUJD" }
  });
  assert.deepEqual(explicitBody.thinking, { type: "adaptive" });
  assert.deepEqual(explicitBody.output_config, { effort: "high" });
  assert.equal(explicitBody.temperature, undefined, "thinking mode must omit temperature");

  const legacyAnthropicBody = LLMInternals.anthropicPayload(
    { model: "claude-sonnet-4-5", messages: [{ role: "user", content: "hello" }], stream: true },
    { provider: "anthropic", thinkingMode: "enabled", reasoningEffort: "high" },
    "none"
  );
  assert.deepEqual(legacyAnthropicBody.thinking, { type: "enabled", budget_tokens: 8192 });
  assert.equal(legacyAnthropicBody.output_config, undefined);
  assert.ok(legacyAnthropicBody.max_tokens > 8192);

  const noneBody = LLMInternals.anthropicPayload(
    { model: "claude-haiku-4-5", messages: [{ role: "user", content: "hello" }], stream: false },
    { provider: "anthropic", thinkingMode: "disabled" },
    "none"
  );
  assert.equal(noneBody.cache_control, undefined);
  assert.equal(noneBody.messages[0].content[0].cache_control, undefined);
  assert.equal(noneBody.thinking, undefined);

  const autoBody = LLMInternals.anthropicPayload(
    { model: "claude-sonnet-4-6", messages: [{ role: "user", content: "hello" }], stream: true },
    { provider: "anthropic", thinkingMode: "disabled" },
    "auto"
  );
  assert.deepEqual(autoBody.cache_control, { type: "ephemeral" });

  // Verify non-streaming Anthropic JSON parsing
  const nonStreamRes = {
    type: "message",
    model: "claude-sonnet-4-6",
    content: [
      { type: "thinking", thinking: "Step 1" },
      { type: "text", text: "译文内容" }
    ],
    usage: {
      input_tokens: 100,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 3000,
      output_tokens: 50
    }
  };
  assert.equal(H.extractOpenAIText(nonStreamRes), "译文内容");
  const parsedNonStream = H.extractStreamParts(nonStreamRes);
  assert.equal(parsedNonStream.reasoning, "Step 1");
  assert.equal(parsedNonStream.usage.prompt_tokens, 3100);
  assert.equal(parsedNonStream.usage.total_tokens, 3150);
  assert.equal(parsedNonStream.usage.prompt_tokens_details.cached_tokens, 3000);
  assert.equal(parsedNonStream.usage.prompt_tokens_details.cache_write_tokens, 0);

  // Verify Anthropic SSE stream parsing + cross-event usage merge + x-api-key auth
  const originalFetch = context.fetch;
  const encoder = new TextEncoder();
  const sseChunks = [
    encoder.encode(
      'event: message_start\ndata: {"type":"message_start","message":{"model":"claude-sonnet-4-6","usage":{"input_tokens":50,"cache_creation_input_tokens":0,"cache_read_input_tokens":2000}}}\n\n' +
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"分析术语"}}\n\n'
    ),
    encoder.encode(
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"最终译文"}}\n\n' +
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":42}}\n\n' +
      'event: message_stop\ndata: {"type":"message_stop"}\n\n'
    )
  ];
  let capturedURL = "";
  let capturedHeaders = null;
  let capturedBody = null;
  let chunkIndex = 0;
  context.fetch = async (url, init) => {
    capturedURL = String(url);
    capturedHeaders = init.headers;
    capturedBody = JSON.parse(init.body);
    return {
      ok: true,
      status: 200,
      statusText: "OK",
      headers: { get: name => String(name).toLowerCase() === "content-type" ? "text/event-stream" : "" },
      body: {
        getReader() {
          return {
            async read() {
              if (chunkIndex >= sseChunks.length) return { done: true, value: undefined };
              return { done: false, value: sseChunks[chunkIndex++] };
            },
            async cancel() {}
          };
        }
      }
    };
  };
  const emittedLogs = [];
  try {
    const res = await llm.complete(
      [
        { role: "system", content: "sys" },
        { role: "user", content: [{ type: "text", text: "prefix", cacheBreakpoint: true }, { type: "text", text: "blk" }] }
      ],
      {
        purpose: "layout",
        engine: "api",
        aiMode: "api",
        provider: "anthropic",
        baseURL: "https://api.anthropic.com/v1",
        model: "claude-sonnet-4-6",
        apiKey: "sk-ant-test",
        cachePolicy: "explicit",
        responseFormat: "json_object",
        emit: ev => { if (ev?.type === "log") emittedLogs.push(ev.message); }
      }
    );
    assert.equal(capturedURL, "https://api.anthropic.com/v1/messages");
    assert.equal(capturedHeaders["x-api-key"], "sk-ant-test");
    assert.equal(capturedHeaders["anthropic-version"], "2023-06-01");
    assert.equal(capturedHeaders.Authorization, undefined, "Anthropic must not send Bearer Authorization header");
    assert.equal(capturedBody.response_format, undefined);
    assert.equal(res.text, "最终译文");
    assert.equal(res.reasoning, "分析术语");
    assert.equal(res.model, "claude-sonnet-4-6");
    assert.equal(res.usage.prompt_tokens, 2050);
    assert.equal(res.usage.completion_tokens, 42);
    assert.equal(res.usage.total_tokens, 2092);
    assert.equal(res.usage.prompt_tokens_details.cached_tokens, 2000);
    assert.equal(res.usage.prompt_tokens_details.cache_write_tokens, 0);
    assert.ok(emittedLogs.some(msg => msg.includes("输入2050") && msg.includes("缓存命中2000") && msg.includes("输出42")));
  }
  finally {
    context.fetch = originalFetch;
  }
}

  return {
    testOpenRouterModelPricing,
    testHTTPParsing,
    testCacheFriendlyChatMessageOrdering,
    testReasoningRequestConstruction,
    testIndependentTranslationAndChatSettings,
    testExplicitAPIRoutePropagation,
    testChatImageRoutePropagation,
    testHTTPStreaming,
    testOpenAIResponses,
    testGeminiQuotaCooldownUsesRetryAfter,
    testDeepSeekGlobalConcurrencyLimit,
    testPresignedUploadHeaders,
    testRequestAuditExcludesSecrets,
    testImageGenerationRequest,
    testProviderCardsApplyToSelectedPurpose,
    testGeminiRequestHeadersDoNotImpersonateGoogleSDK,
    testOneAPIRequestHeadersKeepCacheSessionStable,
    testAnthropicMessagesProtocol,
  };
};
