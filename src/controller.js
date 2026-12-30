(function (global) {
  "use strict";

  const LitMTrans = global.LitMTrans = global.LitMTrans || {};
  const U = LitMTrans.Utils;
  const SentenceHighlight = LitMTrans.SentenceHighlight;
  const PDFLinks = LitMTrans.PDFLinks;
  const COMPARISON_MARGIN = 12;
  const COMPARISON_GUTTER = 10;
  const DEFAULT_CHAT_ENGINE = LitMTrans.Constants?.DEFAULT_CHAT_ENGINE || "deepseek_web";
  const CAJ_CACHE_VERSION = 5;
  // 与 src/workbench.js 中的导出版本常量保持一致，避免 BabelDoc 后台挂载重复生成。
  const LAYOUT_PDF_EXPORT_REVISION = 36;
  const NATIVE_PDF_EXPORT_REVISION = 2;
  const DIAGRAM_CACHE_TASK_TYPES = LitMTrans.DiagramCache.TASK_TYPES;
  const DIAGRAM_CACHE_MAX_CHARS = LitMTrans.DiagramCache.MAX_CHARS;
  LitMTrans.FEEDBACK_FORM_URL = "https://acnndsd03tis.feishu.cn/share/base/form/shrcn3I4qD4YIyhM6H1KAEQ59zb";

  function webEngineSelected(payload = {}) {
    if (payload.forceAPI === true) return false;
    return U.getPref("chatEngine", DEFAULT_CHAT_ENGINE) === "deepseek_web"
      || payload.engine === "deepseek_web"
      || payload.aiMode === "web";
  }

  function diagramCacheTaskType(value) {
    return LitMTrans.DiagramCache.taskType(value);
  }

  function diagramCacheMode(value, taskType) {
    return LitMTrans.DiagramCache.mode(value, taskType);
  }

  function isDiagramCacheShape(diagram, mode) {
    return LitMTrans.DiagramCache.validate(diagram, mode);
  }

  function localize(zh, en) {
    const locale = String(Zotero.locale || "").toLowerCase();
    return locale.startsWith("zh") ? zh : en;
  }

  function filePickerClass() {
    if (typeof Zotero.FilePicker === "function") return Zotero.FilePicker;
    try {
      return ChromeUtils.importESModule("chrome://zotero/content/modules/filePicker.mjs").FilePicker;
    }
    catch (_) { return null; }
  }

  function filePickerPath(picker) {
    const file = picker.file;
    const path = typeof file === "string" ? file : String(file?.path || "");
    if (!path) throw new Error(localize("未能读取文件路径，请重试", "Unable to read the file path. Please retry."));
    return path;
  }

  function initNativeFilePicker(picker, target, title, mode) {
    const platformVersion = parseInt(Services.appinfo?.platformVersion || "128", 10);
    picker.init(platformVersion >= 128 ? target.browsingContext || target : target, title, mode);
  }

  function displayTitle(item, attachment) {
    const parent = attachment?.parentID ? Zotero.Items.get(attachment.parentID) : null;
    return String(parent?.getField?.("title") || item?.getField?.("title") || attachment?.getField?.("title") || attachment?.attachmentFilename || localize("未命名文献", "Untitled document"));
  }

  function safeChatRelativePath(value) {
    const path = String(value || "").replace(/\\/g, "/");
    if (!path || path.startsWith("/") || /^[A-Za-z]:(?:\/|$)/.test(path)) return false;
    return path.split("/").every(part => part && part !== "." && part !== ".." && !part.includes("\0"));
  }

  // Evidence links always remain available. Exact text is preferred, while a
  // visibly approximate nearest match lets the reader make the final judgment.
  function evidenceTextKey(value) {
    return String(value || "").normalize("NFKC").replace(/-\s*\n\s*/g, "").replace(/\s+/g, " ").trim();
  }

  function fuzzyEvidenceKey(value) {
    return evidenceTextKey(value).toLocaleLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");
  }

  function evidenceNgrams(value, size = 3) {
    const text = fuzzyEvidenceKey(value);
    const grams = new Set();
    for (let index = 0; index <= text.length - size; index++) grams.add(text.slice(index, index + size));
    return { text, grams };
  }

  function quoteCoverageScore(source, candidate) {
    const expectedText = fuzzyEvidenceKey(source), actualText = fuzzyEvidenceKey(candidate);
    if (!expectedText || !actualText) return 0;
    if (actualText.includes(expectedText)) return 1;
    const size = Math.min(3, expectedText.length);
    const expected = evidenceNgrams(expectedText, size); const actual = evidenceNgrams(actualText, size);
    if (!expected.grams.size || !actual.grams.size) return 0;
    let overlap = 0;
    for (const gram of expected.grams) if (actual.grams.has(gram)) overlap++;
    return overlap / expected.grams.size;
  }

  function evidenceQuoteSegments(value) {
    return String(value || "").split(/(?:\.{3,}|…+|⋯+)/u).map(fuzzyEvidenceKey).filter(part => part.length >= 2);
  }

  function findEvidenceSegmentRanges(pageText, quote) {
    const source = fuzzyEvidenceKey(pageText); const segments = evidenceQuoteSegments(quote);
    if (!source || !segments.length) return [];
    const ranges = []; let cursor = 0;
    for (const segment of segments) {
      const start = source.indexOf(segment, cursor);
      if (start < 0) return [];
      ranges.push({ start, end: start + segment.length }); cursor = start + segment.length;
    }
    return ranges;
  }

  function pdfTextHighlightRects(pageView, quote, pdfWindow) {
    const spans = Array.from(pageView?.div?.querySelectorAll?.(".textLayer span") || []).filter(span => String(span.textContent || "").trim());
    if (!spans.length || !quote) return [];
    let rawPage = ""; const rawMap = [];
    for (const span of spans) {
      const raw = String(span.textContent || "");
      if (rawPage && !/\s$/.test(rawPage)) { rawPage += " "; rawMap.push(null); }
      for (let offset = 0; offset < raw.length;) {
        const point = raw.codePointAt(offset); const character = String.fromCodePoint(point); const nextOffset = offset + character.length;
        for (let index = 0; index < character.length; index++) { rawPage += character[index]; rawMap.push({ span, start: offset, end: nextOffset }); }
        offset = nextOffset;
      }
    }
    let normalized = ""; const normalizedMap = [];
    for (let index = 0; index < rawPage.length;) {
      const point = rawPage.codePointAt(index); const character = String.fromCodePoint(point); const nextIndex = index + character.length;
      const clean = character.normalize("NFKC").toLocaleLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");
      for (const output of clean) { normalized += output; normalizedMap.push({ ...rawMap[index], rawIndex: index }); }
      index = nextIndex;
    }
    const sentenceRanges = []; const sentencePattern = /[^.!?。！？]+(?:[.!?。！？]+|$)/gu; let sentenceMatch;
    while ((sentenceMatch = sentencePattern.exec(rawPage))) {
      let start = sentenceMatch.index, end = sentenceMatch.index + sentenceMatch[0].length;
      while (start < end && /\s/.test(rawPage[start])) start++;
      while (end > start && /\s/.test(rawPage[end - 1])) end--;
      if (end > start) sentenceRanges.push({ start, end, text: rawPage.slice(start, end) });
    }
    const fragmentRanges = findEvidenceSegmentRanges(normalized, quote);
    let selectedSentence = null;
    if (fragmentRanges.length) {
      const rawStart = normalizedMap[fragmentRanges[0].start]?.rawIndex;
      const rawEnd = normalizedMap[fragmentRanges.at(-1).end - 1]?.rawIndex;
      const firstSentence = sentenceRanges.find(range => rawStart >= range.start && rawStart < range.end);
      const lastSentence = sentenceRanges.find(range => rawEnd >= range.start && rawEnd < range.end);
      if (firstSentence && lastSentence) selectedSentence = { start: firstSentence.start, end: lastSentence.end };
    }
    if (!selectedSentence && sentenceRanges.length) {
      const segments = evidenceQuoteSegments(quote);
      selectedSentence = sentenceRanges.map(range => {
        const segmentScore = segments.length ? segments.reduce((sum, segment) => sum + quoteCoverageScore(segment, range.text), 0) / segments.length : 0;
        return { ...range, score: Math.max(quoteCoverageScore(quote, range.text), segmentScore) };
      }).sort((left, right) => right.score - left.score)[0];
    }
    if (!selectedSentence) return [];
    let first = selectedSentence.start, last = selectedSentence.end - 1;
    while (first <= last && !rawMap[first]) first++;
    while (last >= first && !rawMap[last]) last--;
    const firstCharacter = rawMap[first], lastCharacter = rawMap[last];
    if (!firstCharacter || !lastCharacter) return [];
    const pageRect = pageView.div.getBoundingClientRect(); if (!pageRect.width || !pageRect.height) return [];
    const rects = [];
    try {
      const range = pdfWindow.document.createRange();
      range.setStart(firstCharacter.span.firstChild || firstCharacter.span, firstCharacter.start); range.setEnd(lastCharacter.span.firstChild || lastCharacter.span, lastCharacter.end);
      for (const rect of range.getClientRects()) {
        if (!rect.width || !rect.height) continue;
        rects.push({ x: (rect.left - pageRect.left) / pageRect.width, y: (rect.top - pageRect.top) / pageRect.height, width: rect.width / pageRect.width, height: rect.height / pageRect.height });
      }
    }
    catch (_) {}
    return rects;
  }

  function evidenceBlockLocation(block, approximate = false, confidence = 1, highlightText = "") {
    const bbox = Array.isArray(block.bbox) ? block.bbox.map(Number) : [];
    const base = { page: block.page, blockID: String(block.id || ""), approximate, confidence, highlightText: String(highlightText || "") };
    if (bbox.length < 4 || !bbox.every(Number.isFinite) || !block.pageWidth || !block.pageHeight) return base;
    return { ...base, highlightRects: [{ x: bbox[0] / block.pageWidth, y: bbox[1] / block.pageHeight, width: (bbox[2] - bbox[0]) / block.pageWidth, height: (bbox[3] - bbox[1]) / block.pageHeight }] };
  }

  function compiledEvidenceMatches(compiled, evidence) {
    const model = compiled?.model || compiled || {};
    const blocks = (Array.isArray(model.pages) ? model.pages : []).flatMap(page => Array.isArray(page?.blocks) ? page.blocks.map(block => ({ ...block, page: Number(block.page || page.index || 1), pageWidth: Number(page.width || 0), pageHeight: Number(page.height || 0) })) : []);
    const type = String(evidence?.type || (evidence?.quote ? "quote" : ""));
    const source = type === "quote" ? evidenceTextKey(evidence.quote) : (type === "formula" ? evidenceTextKey(evidence.tex) : evidenceTextKey(evidence.ref));
    if (!source) return null;
    const candidates = blocks.filter(block => {
      if (type === "formula") return (block.formulaItems || []).some(item => evidenceTextKey(item?.tex) === source);
      if (type === "image") return evidenceTextKey(block.imagePath).endsWith(source) || evidenceTextKey(block.imagePath).includes(source);
      return evidenceTextKey(block.text).includes(source) || findEvidenceSegmentRanges(block.text, evidence?.quote).length > 0;
    });
    if (candidates.length === 1) {
      const omitted = type === "quote" && !evidenceTextKey(candidates[0].text).includes(source);
      return evidenceBlockLocation(candidates[0], omitted, 1, type === "quote" ? evidence.quote : "");
    }
    if (type !== "quote") return null;

    // Always expose the closest quote block. The UI explicitly labels this as
    // an approximate match so readers can judge it against the highlighted sentence.
    const ranked = blocks
      .filter(block => evidenceTextKey(block.text))
      .map(block => ({ block, score: quoteCoverageScore(source, block.text) }))
      .sort((left, right) => right.score - left.score);
    const best = ranked[0];
    if (!best) return null;
    return evidenceBlockLocation(best.block, true, Math.round(best.score * 1000) / 1000, evidence.quote);
  }

  class Controller {
    constructor({ id, version, rootURI }) {
      this.id = id;
      this.version = version;
      this.rootURI = rootURI;
      this.storage = new LitMTrans.Storage();
      this.secrets = new LitMTrans.Secrets();
      this.llm = new LitMTrans.LLMService(this.secrets);
      if (LitMTrans.DeepSeekWeb?.Provider) {
        this.deepSeekWebProvider = new LitMTrans.DeepSeekWeb.Provider(this);
        this.llm.setWebProvider(this.deepSeekWebProvider);
      }
      this.webMachine = new LitMTrans.WebMachineTranslationService({
        edgeDownloadConsent: (sourceLanguage, targetLanguage) => this.confirmEdgeModelDownload(sourceLanguage, targetLanguage)
      });
      this.mineru = new LitMTrans.MinerUService(this.storage, this.secrets);
      this.babeldoc = LitMTrans.BabelDocService ? new LitMTrans.BabelDocService(this.storage) : null;
      this._babelDocStatus = null;
      this.parser = new LitMTrans.DocumentParserService(this.storage, this.secrets, this.mineru, null, this.babeldoc);
      this.translation = new LitMTrans.TranslationService(this.storage, this.llm, this.parser, this.webMachine);
      this.layout = new LitMTrans.LayoutTranslationService(this.storage, this.llm, this.webMachine);
      this.layout.imageService = new LitMTrans.ImageTranslationService(this.storage, this.parser.paddle, this.mineru, {
        localOCRConsent: info => this.confirmLocalOCRReadiness(info),
        switchToPaddle: () => this.switchParseProviderToPaddle()
      });
      if (LitMTrans.DeepSeekWeb?.PDFPageRenderer) {
        this.layout.lineService = new LitMTrans.PaddleLineService(this.storage, this.parser.paddle,
          new LitMTrans.DeepSeekWeb.PDFPageRenderer(this));
      }
      this.chat = new LitMTrans.ChatService(this.storage, this.llm, this.translation, this.parser);
      this.pipeline = new LitMTrans.DocumentPipeline({
        storage: this.storage,
        parser: this.parser,
        translation: this.translation,
        layout: this.layout,
        chat: this.chat,
        getSettings: () => this.getSettings()
      });
      this.windows = new Set();
      this.windowBindings = new WeakMap();
      this.tabs = new Map();
      this.operations = new Map();
      this.operationTasks = new Map();
      this.operationStopping = new Map();
      this.diagramCacheLocks = new Map();
      this.readerHandlers = [];
      this.itemPaneSectionID = null;
      this.itemNotifierID = null;
      this.tabFocusNotifierID = null;
      this.diagnosticTimer = null;
      this.diagnosticBusy = false;
      this._initialized = false;
      this.availableUpdate = null;
      this.updateNoticePanel = null;
      this.updateNoticeWindow = null;
      this.notifiedUpdateVersions = new Set();
      this.announcements = [];
      this.batchState = null;
      this.batchItemControllers = new Map();
      this.batchListeners = new Set();
      this.batchDialog = null;
      this.batchIndicatorWindow = null;
      const AgentBackend = LitMTrans.Agent?.AgentBackend || LitMTrans.AgentBackend;
      this.agent = AgentBackend ? new AgentBackend(this) : null;
    }

    log(message) {
      if (U.getPref("debug", false)) Zotero.debug(`[LitMTrans] ${message}`);
    }

    getDismissedAnnouncementIds() {
      try {
        const raw = U.getPref("dismissedAnnouncementIds", "[]");
        const list = JSON.parse(raw);
        return new Set(Array.isArray(list) ? list.map(String) : []);
      } catch (_) {
        return new Set();
      }
    }

    dismissAnnouncement(id, broadcast = true) {
      if (!id) return false;
      try {
        const set = this.getDismissedAnnouncementIds();
        set.add(String(id));
        U.setPref("dismissedAnnouncementIds", JSON.stringify([...set].slice(-200)));
        if (broadcast) this.broadcastAnnouncements();
        return true;
      } catch (_) {
        return false;
      }
    }

    dismissAnnouncements(ids) {
      if (!Array.isArray(ids) || !ids.length) return true;
      try {
        const set = this.getDismissedAnnouncementIds();
        let changed = false;
        for (const id of ids) {
          if (id) {
            set.add(String(id));
            changed = true;
          }
        }
        if (changed) {
          U.setPref("dismissedAnnouncementIds", JSON.stringify([...set].slice(-200)));
          this.broadcastAnnouncements();
        }
        return true;
      } catch (_) {
        return false;
      }
    }

    getAnnouncementHistory() {
      try {
        const raw = U.getPref("announcementHistory", "[]");
        const list = JSON.parse(raw);
        return Array.isArray(list) ? list : [];
      } catch (_) {
        return [];
      }
    }

    saveAnnouncementHistory(list) {
      try {
        const dismissed = this.getDismissedAnnouncementIds();
        const items = Array.isArray(list) ? list : [];
        if (items.length > 30) {
          // Keep all applicable unread alerts, then fill up to 30 with most recent items
          const unreadAlerts = items.filter(it => {
            if (!it || it.level !== "alert" || dismissed.has(String(it.id))) return false;
            return !LitMTrans.Updater?.isAnnouncementApplicable
              || LitMTrans.Updater.isAnnouncementApplicable(it, this.version, new Set());
          });
          const unreadAlertRefs = new Set(unreadAlerts);
          const others = items.filter(it => !unreadAlertRefs.has(it));
          const remainingSlots = Math.max(0, 30 - unreadAlerts.length);
          const finalItems = [...unreadAlerts, ...others.slice(0, remainingSlots)];
          finalItems.sort((a, b) => {
            const tA = Date.parse(a.date || a.expireAt || 0) || 0;
            const tB = Date.parse(b.date || b.expireAt || 0) || 0;
            return tB - tA;
          });
          U.setPref("announcementHistory", JSON.stringify(finalItems));
          return;
        }
        U.setPref("announcementHistory", JSON.stringify(items));
      } catch (_) {}
    }

    mergeAnnouncements(incoming) {
      if (!Array.isArray(incoming)) return;
      const map = new Map();
      for (const item of incoming) {
        if (item && item.id) {
          map.set(item.id, item);
        }
      }
      const merged = [...map.values()];
      merged.sort((a, b) => {
        const tA = Date.parse(a.date || a.expireAt || 0) || 0;
        const tB = Date.parse(b.date || b.expireAt || 0) || 0;
        return tB - tA;
      });
      this.saveAnnouncementHistory(merged);
      this.broadcastAnnouncements();
    }

    broadcastAnnouncements() {
      const data = this.getAnnouncementsForWorkbench();
      if (this.tabs instanceof Map) {
        for (const runtime of this.tabs.values()) {
          try { this.emit(runtime, { type: "announcements-updated", announcements: data }); } catch (_) {}
        }
      }
    }

    getAnnouncementsForWorkbench() {
      const history = this.getAnnouncementHistory().filter(item => item && item.id && (
        !LitMTrans.Updater?.isAnnouncementApplicable
        || LitMTrans.Updater.isAnnouncementApplicable(item, this.version, new Set())
      ));
      const dismissed = this.getDismissedAnnouncementIds();
      let pendingAlert = null;
      let unreadCount = 0;

      for (const item of history) {
        const isDismissed = dismissed.has(item.id);
        const isApplicable = LitMTrans.Updater?.isAnnouncementApplicable
          ? LitMTrans.Updater.isAnnouncementApplicable(item, this.version, new Set())
          : true;

        if (!isDismissed && isApplicable) {
          unreadCount++;
          if (!pendingAlert && item.level === "alert") {
            pendingAlert = item;
          }
        }
      }

      return {
        pendingAlert,
        unreadCount,
        history: history.map(item => {
          const isApplicable = LitMTrans.Updater?.isAnnouncementApplicable
            ? LitMTrans.Updater.isAnnouncementApplicable(item, this.version, new Set())
            : true;
          return {
            ...item,
            isDismissed: dismissed.has(item.id),
            isApplicable
          };
        })
      };
    }

    async hasExistingUserState() {
      if (this.secrets.getMinerUToken() || this.secrets.getPaddleToken?.()) return true;
      const providers = Object.values(LitMTrans.Constants?.PROVIDERS || {});
      if (providers.some(provider => this.secrets.getLLMKey(provider.id))) return true;

      try {
        for (const child of await this.storage.list(this.storage.documentsRoot)) {
          if ((await this.storage.stat(child))?.type === "directory") return true;
        }
      }
      catch (_) {}

      const generatedPrefs = new Set([
        "agentPort",
        "agentPortPinned",
        "agentTestNetworkStub",
        "agentTestShutdownProbe",
        "announcementHistory",
        "deepseekWebCacheAlertDismissedUntil",
        "deepseekWebCacheBytes",
        "deepseekWebCacheBytesInitialized",
        "dismissedAnnouncementIds",
        "lastUpdateCheckTime",
        "paddleModelCatalogRevision",
        "paddleOCRModelCatalogRevision",
        "nonMultimodalModelMarks",
        "promptLibraryInitialized",
        "siliconflowThinkingCapabilities",
        "startupNoticeVersion"
      ]);
      try {
        const branchName = LitMTrans.Constants?.PREF_BRANCH || "extensions.litmtrans.";
        const branch = Services.prefs.getBranch(branchName);
        const names = branch.getChildList("");
        return names.some(name => {
          if (generatedPrefs.has(name) || String(name).startsWith("migration.")) return false;
          if (name === "promptLibrary") {
            const raw = U.getPref("promptLibrary", "");
            const defaults = JSON.stringify(LitMTrans.Constants?.DEFAULT_PROMPT_LIBRARY || []);
            if (!raw || raw === defaults) return false;
          }
          return Services.prefs.prefHasUserValue(`${branchName}${name}`);
        });
      }
      catch (_) {
        return false;
      }
    }

    async getStartupNotice() {
      const version = String(this.version || "").trim();
      const previousVersion = String(U.getPref("startupNoticeVersion", "") || "").trim();
      if (!version) return null;
      if (previousVersion) {
        const compare = LitMTrans.Updater?.compareVersions;
        if (typeof compare === "function" && compare(version, previousVersion) <= 0) return null;
        if (typeof compare !== "function" && version === previousVersion) return null;
      }

      const guide = LitMTrans.StartupContent?.welcome || {
        title: "欢迎使用LitMTrans",
        paragraphs: [],
        calloutTitle: "开始使用",
        calloutText: "新用户只需先配置免费的MinerU令牌；默认网页模式无需配置API。"
      };
      if (!previousVersion && !await this.hasExistingUserState()) {
        return {
          type: "welcome",
          version,
          title: String(guide.title || "欢迎使用LitMTrans"),
          paragraphs: Array.isArray(guide.paragraphs) ? guide.paragraphs.map(String) : [],
          calloutTitle: String(guide.calloutTitle || "开始使用"),
          calloutText: String(guide.calloutText || "")
        };
      }

      const compare = LitMTrans.Updater?.compareVersions || ((a, b) =>
        String(a).localeCompare(String(b), undefined, { numeric: true }));
      const versions = Object.keys(LitMTrans.ReleaseNotes || {})
        .filter(noteVersion => compare(noteVersion, version) <= 0
          && (!previousVersion || compare(noteVersion, previousVersion) > 0))
        .sort((a, b) => compare(b, a));
      const sections = versions.map(noteVersion => {
        const notes = LitMTrans.ReleaseNotes[noteVersion];
        const entries = (Array.isArray(notes.entries) ? notes.entries : [])
          .map(item => typeof item === "string"
            ? item.trim()
            : { title: String(item?.title || "").trim(), detail: String(item?.detail || "").trim() })
          .filter(item => typeof item === "string" ? item : item.title || item.detail);
        return { version: noteVersion, entries };
      }).filter(section => section.entries.length);

      return {
        type: "update",
        version,
        title: `LitMTrans ${version}`,
        sections: sections.length ? sections : [{ version, entries: ["本版本暂无额外更新说明。"] }]
      };
    }

    markStartupNoticeSeen(version = "") {
      const currentVersion = String(this.version || "").trim();
      if (!currentVersion || String(version || "").trim() !== currentVersion) return false;
      U.setPref("startupNoticeVersion", currentVersion);
      return true;
    }

    async diagramDocumentID(attachmentID) {
      const attachment = await this.resolveAttachment(attachmentID);
      return this.storage.documentID(attachment);
    }

    async diagramSourceFingerprint(documentID) {
      let markdown = await this.storage.readText(this.storage.path(documentID, "full.cleaned.md"), "");
      if (!markdown) markdown = await this.storage.readText(this.storage.path(documentID, "full.md"), "");
      return markdown ? U.hashString(markdown) : "";
    }

    async withDiagramCacheLock(filePath, operation) {
      const previous = this.diagramCacheLocks.get(filePath) || Promise.resolve();
      const current = previous.catch(() => {}).then(operation);
      this.diagramCacheLocks.set(filePath, current);
      try {
        return await current;
      }
      finally {
        if (this.diagramCacheLocks.get(filePath) === current) this.diagramCacheLocks.delete(filePath);
      }
    }

    closeUpdateNotice() {
      const panel = this.updateNoticePanel;
      this.updateNoticePanel = null;
      this.updateNoticeWindow = null;
      if (!panel) return;
      try { panel.hidePopup(); } catch (_) {}
      try { panel.remove(); } catch (_) {}
    }

    showAvailableUpdateNotice(win = null) {
      const update = this.availableUpdate;
      if (this._cajShuttingDown || !U.getPref("autoUpdate", true) || !update?.hasUpdate || !update.version) return false;
      if (this.notifiedUpdateVersions?.has(update.version)) return false;
      const target = win?.document ? win
        : [...(this.windows || [])][0] || Zotero.getMainWindow?.()
          || (typeof Services !== "undefined" ? Services.wm?.getMostRecentWindow("navigator:browser") : null);
      const doc = target?.document;
      if (!doc?.createXULElement || !doc.documentElement) return false;
      let panel = null;
      try {
        this.closeUpdateNotice();
        panel = doc.createXULElement("panel");
        panel.id = "litmtrans-update-notice";
        panel.setAttribute("type", "arrow");
        panel.setAttribute("noautohide", "true");
        panel.setAttribute("role", "region");
        panel.style.cssText = "max-width: min(440px, calc(100vw - 32px));";

        const box = doc.createXULElement("vbox");
        box.style.cssText = "padding: 12px; gap: 9px;";
        const title = doc.createXULElement("label");
        title.setAttribute("value", "LitMTrans 有可用更新");
        title.style.cssText = "font-weight: 600;";
        const description = doc.createXULElement("description");
        description.textContent = `发现新版本 v${update.version}，可以立即安装，或稍后再更新。`;
        description.style.cssText = "max-width: 405px; white-space: pre-wrap;";
        const status = doc.createXULElement("description");
        status.style.cssText = "max-width: 405px; white-space: pre-wrap;";
        const buttons = doc.createXULElement("hbox");
        buttons.style.cssText = "gap: 8px; justify-content: flex-end;";
        const later = doc.createXULElement("button");
        later.setAttribute("label", "稍后");
        later.addEventListener("command", () => this.closeUpdateNotice());
        const install = doc.createXULElement("button");
        install.setAttribute("label", "立即安装");
        install.addEventListener("command", async () => {
          if (install.disabled || this._cajShuttingDown) return;
          const activeWork = [...(this.operations?.values() || [])].some(tasks => tasks?.size > 0);
          if (activeWork) {
            status.textContent = "有文献任务正在运行，请在任务结束后安装更新。";
            return;
          }
          install.disabled = true;
          later.disabled = true;
          status.textContent = "正在下载并校验更新包...";
          try {
            await this.applyUpdate({ updateInfo: update }, progress => {
              if (progress?.message) status.textContent = progress.message;
            });
            this.availableUpdate = null;
            this.closeUpdateNotice();
          }
          catch (error) {
            status.textContent = `更新失败：${error?.message || error}。可重试或稍后更新。`;
            install.disabled = false;
            later.disabled = false;
          }
        });
        buttons.append(later, install);
        box.append(title, description, status, buttons);
        panel.appendChild(box);
        panel.addEventListener("popuphidden", () => {
          if (this.updateNoticePanel === panel) {
            this.updateNoticePanel = null;
            this.updateNoticeWindow = null;
          }
          panel.remove();
        }, { once: true });
        doc.documentElement.appendChild(panel);
        const x = Number(target.screenX || 0) + Math.max(16, Number(target.outerWidth || 520) - 455);
        const y = Number(target.screenY || 0) + Math.max(24, Number(target.outerHeight || 300) - 230);
        panel.openPopupAtScreen(x, y, false);
        this.updateNoticePanel = panel;
        this.updateNoticeWindow = target;
        this.notifiedUpdateVersions ||= new Set();
        this.notifiedUpdateVersions.add(update.version);
        return true;
      }
      catch (error) {
        try { panel?.remove(); } catch (_) {}
        this.log(`Unable to display update notice: ${error?.message || error}`);
        return false;
      }
    }

    scheduleAutoUpdateCheck() {
      if (this.autoUpdateStartupTimer) {
        clearTimeout(this.autoUpdateStartupTimer);
        this.autoUpdateStartupTimer = null;
      }
      if (this.autoUpdateRetryTimer) {
        clearTimeout(this.autoUpdateRetryTimer);
        this.autoUpdateRetryTimer = null;
      }
      if (this.autoUpdateRetryTimer) {
        clearTimeout(this.autoUpdateRetryTimer);
        this.autoUpdateRetryTimer = null;
      }
      if (this.autoUpdateTimer) {
        clearInterval(this.autoUpdateTimer);
        this.autoUpdateTimer = null;
      }

      let checking = false;
      const runCheckIfDue = async (startup = false) => {
        if (checking || this._cajShuttingDown) return;
        const lastCheck = Number(U.getPref("lastUpdateCheckTime", "0")) || 0;
        const oneDayMs = 24 * 60 * 60 * 1000;
        // Every Zotero startup must compare plugin versions; the daily interval
        // applies only while Zotero stays open.
        const needsInitialManifestSync = this._startupManifestSynced !== true;
        const updateDue = U.getPref("autoUpdate", true) && (startup || Date.now() - lastCheck >= oneDayMs);
        const babelDocDue = this.babeldoc?.platformSupported()
          && !U.getPref("babelDocUpdateDisabled", false)
          && Date.now() - (this._lastManifestCheckAt || 0) >= oneDayMs;
        if (!startup && !updateDue && !needsInitialManifestSync && !babelDocDue) return;

        checking = true;
        try {
          // 启动时始终同步公告与模型目录；版本检查到期时复用同一次清单请求。
          await this.checkForUpdates({ announcementsOnly: !updateDue });
        }
        catch (error) {
          this.log(`公告或更新检查失败：${error?.message || error}`);
          // 启动期若遇网络刚恢复前的瞬时失败，排一次 2 分钟后台补同步（不阻塞任何解析或识别任务）
          if (startup && this._startupManifestSynced !== true && !this._cajShuttingDown && !this.autoUpdateRetryTimer) {
            this.autoUpdateRetryTimer = setTimeout(() => {
              this.autoUpdateRetryTimer = null;
              void runCheckIfDue(false);
            }, 120000);
          }
        }
        finally { checking = false; }
      };

      this.autoUpdateStartupTimer = setTimeout(() => {
        this.autoUpdateStartupTimer = null;
        void runCheckIfDue(true);
      }, 15000);
      this.autoUpdateTimer = setInterval(() => { void runCheckIfDue(); }, 6 * 60 * 60 * 1000);
    }

    async checkForUpdates({ manual = false, onProgress = null, runtime = null, announcementsOnly = false } = {}) {
      if (!LitMTrans.Updater) throw new Error("更新模块未就绪");
      const progressHandler = manual ? (p => {
        if (typeof onProgress === "function") onProgress(p);
        if (runtime) this.emit(runtime, { type: "update-progress", ...p });
      }) : null;
      const result = announcementsOnly
        ? await LitMTrans.Updater.fetchUpdateManifest()
        : await LitMTrans.Updater.checkUpdate(this.version, progressHandler);
      if (this._cajShuttingDown) return result;
      this._startupManifestSynced = true;
      this._lastManifestCheckAt = Date.now();
      if (this.autoUpdateRetryTimer) {
        clearTimeout(this.autoUpdateRetryTimer);
        this.autoUpdateRetryTimer = null;
      }
      this.syncPaddleModel(result?.parserModels);
      if (!announcementsOnly) U.setPref("lastUpdateCheckTime", String(Date.now()));
      if (!announcementsOnly) {
        this.availableUpdate = result?.hasUpdate ? result : null;
        if (!result?.hasUpdate) this.closeUpdateNotice();
        if (result?.hasUpdate && !manual && U.getPref("autoUpdate", true)) {
          this.showAvailableUpdateNotice();
        }
      }
      if (Array.isArray(result?.announcements)) {
        this.announcements = result.announcements;
        this.mergeAnnouncements(result.announcements);
      }
      void this.checkBabelDocUpdate().catch(error => this.log(`BabelDoc更新检查失败：${error?.message || error}`));
      return result;
    }

    async checkBabelDocUpdate() {
      if (!this.babeldoc || this._checkingBabelDocUpdate || U.getPref("babelDocUpdateDisabled", false)
          || Date.now() < Number(U.getPref("babelDocUpdateSnoozeUntil", "0"))) return;
      this._checkingBabelDocUpdate = true;
      try {
        const status = await this.refreshBabelDocStatus();
        if (this._cajShuttingDown || !status?.platformSupported || !status.ready || this.babeldoc.installation
            || LitMTrans.Updater.compareVersions(status.availableVersion, status.version) <= 0) return;
        const win = Zotero.getMainWindow?.();
        if (!win) return;
        const prompt = Services.prompt;
        const flags = prompt.BUTTON_TITLE_IS_STRING * (prompt.BUTTON_POS_0 + prompt.BUTTON_POS_1 + prompt.BUTTON_POS_2)
          + prompt.BUTTON_POS_1_DEFAULT;
        const choice = prompt.confirmEx(win, "BabelDoc本地解析包更新",
          `发现新版本${status.availableVersion}，是否更新？`, flags,
          "立即更新", "7天后提醒", "不再提醒", null, {});
        if (choice === 2) U.setPref("babelDocUpdateDisabled", true);
        else if (choice !== 0) U.setPref("babelDocUpdateSnoozeUntil", String(Date.now() + 7 * 86400000));
        else {
          try {
            await this.installBabelDocPackage();
          } catch (error) {
            if (!this._cajShuttingDown) this.alert(`BabelDoc更新失败：${error?.message || error}`, win);
          }
        }
      } finally {
        this._checkingBabelDocUpdate = false;
      }
    }

    syncPaddleModel(catalog) {
      const models = LitMTrans.Updater?.normalizeParserModels(catalog);
      if (!models || !this.version) return false;
      let changed = false;
      for (const [role, pref, revision, fallback] of [
        ["paddle", "paddleModel", "paddleModelCatalogRevision", "PaddleOCR-VL-1.8"],
        ["paddleOCR", "paddleOCRModel", "paddleOCRModelCatalogRevision", "PP-OCRv6"]
      ]) {
        const entry = models[role];
        if (!entry || LitMTrans.Updater.compareVersions(this.version, entry.minPluginVersion) < 0
          || models.revision < Number(U.getPref(revision, 0))) continue;
        if (U.getPref(pref, fallback) !== entry.model) { U.setPref(pref, entry.model); changed = true; }
        U.setPref(revision, models.revision);
      }
      const builtinRevision = Number(LitMTrans.Storage?.LOCAL_OCR_BUILTIN_REVISION || 0);
      const builtinDigest = String(LitMTrans.Storage?.LOCAL_OCR_DEFAULTS_DIGEST || "");
      const minAcceptedRevision = Math.max(Number(U.getPref("localOCRCatalogRevision", 0)), builtinRevision);
      if (models.localOCR && LitMTrans.Updater.compareVersions(this.version, models.localOCR.minPluginVersion || "0") >= 0
        && models.revision >= minAcceptedRevision) {
        const serialized = JSON.stringify(models.localOCR);
        if (U.getPref("localOCRCatalog", "") !== serialized) {
          U.setPref("localOCRCatalog", serialized);
          changed = true;
        }
        U.setPref("localOCRCatalogRevision", models.revision);
        U.setPref("localOCRCatalogDefaultsDigest", builtinDigest);
      }
      const babelDocRevision = Number(LitMTrans.Storage?.BABELDOC_PARSER_BUILTIN_REVISION || 0);
      const babelDocDigest = String(LitMTrans.Storage?.BABELDOC_PARSER_DEFAULTS_DIGEST || "");
      const minAcceptedBabelDocRevision = Math.max(Number(U.getPref("babelDocCatalogRevision", 0)), babelDocRevision);
      if (models.babelDocParser && LitMTrans.Updater.compareVersions(this.version, models.babelDocParser.minPluginVersion || "0") >= 0
        && models.revision >= minAcceptedBabelDocRevision) {
        const serialized = JSON.stringify(models.babelDocParser);
        if (U.getPref("babelDocCatalog", "") !== serialized) {
          U.setPref("babelDocCatalog", serialized);
          changed = true;
        }
        U.setPref("babelDocCatalogRevision", models.revision);
        U.setPref("babelDocCatalogBuiltinDigest", babelDocDigest);
      }
      return changed;
    }

    async applyUpdate(payload = {}, onProgress = null, runtime = null) {
      if (!LitMTrans.Updater) throw new Error("更新模块未就绪");
      const updateInfo = payload.updateInfo || this.availableUpdate;
      if (!updateInfo || !updateInfo.version) throw new Error("缺少待更新版本信息");
      const progressHandler = p => {
        if (typeof onProgress === "function") onProgress(p);
        if (runtime) this.emit(runtime, { type: "update-progress", ...p });
      };
      return await LitMTrans.Updater.applyUpdate(updateInfo, progressHandler);
    }

    async init() {
      this._cajShuttingDown = false;
      if (this._initialized) return;
      await this.storage.init();
      await this.refreshBabelDocStatus().catch(error => this.log(String(error)));
      try { await this.agent?.init?.(); }
      catch (error) { this.log(`Agent backend 初始化失败: ${error?.message || error}`); }
      this.registerItemDeletionObserver();
      // Item-pane section labels are resolved in the shared Zotero window.
      // Insert the plugin Fluent resource before registering that section.
      const enumerator = Services.wm.getEnumerator("navigator:browser");
      while (enumerator.hasMoreElements()) this.ensureWindowLocalization(enumerator.getNext());
      this.registerReaderIntegrations();
      this.registerItemPaneSection();
      await this.startDeveloperDiagnostics();
      this.scheduleAutoUpdateCheck();
      this._initialized = true;
    }

    async shutdown() {
      this._cajShuttingDown = true;
      this.stopBatchTranslation();
      try { this.batchDialog?.close?.(); } catch (_) {}
      this.batchDialog = null;
      this.closeUpdateNotice();
      try { await this.agent?.shutdown?.(); }
      catch (error) { this.log(`Agent backend 关闭失败: ${error?.message || error}`); }
      for (const cancel of this._cajWorkerTasks || []) cancel();
      if (this.itemNotifierID !== null) {
        try { Zotero.Notifier.unregisterObserver(this.itemNotifierID); } catch (_) {}
        this.itemNotifierID = null;
      }
      if (this.tabFocusNotifierID !== null) {
        try { Zotero.Notifier.unregisterObserver(this.tabFocusNotifierID); } catch (_) {}
        this.tabFocusNotifierID = null;
      }
      for (const [type, handler] of this.readerHandlers) {
        try { Zotero.Reader.unregisterEventListener(type, handler); } catch (_) {}
      }
      this.readerHandlers = [];
      for (const dispose of [...(this.readerComparisonBindings?.values() || [])]) dispose();
      if (this.itemPaneSectionID) {
        try { Zotero.ItemPaneManager.unregisterSection(this.itemPaneSectionID); } catch (_) {}
      }
      this.itemPaneSectionID = null;
      for (const win of [...this.windows]) this.removeFromWindow(win);
      for (const tabID of [...this.tabs.keys()]) this.cleanupTab(tabID);
      for (const operationMap of this.operations.values()) {
        for (const controller of operationMap.values()) controller.abort("插件已停止");
      }
      const pendingOperations = [...this.operationTasks.values()]
        .flatMap(tasks => [...tasks.values()]);
      if (pendingOperations.length) {
        const pending = Promise.allSettled(pendingOperations);
        let timeout = null;
        await Promise.race([
          pending,
          new Promise(resolve => { timeout = setTimeout(resolve, 5000); })
        ]);
        if (timeout) clearTimeout(timeout);
      }
      this.operations.clear();
      this.operationTasks.clear();
      this.operationStopping.clear();
      if (this.diagnosticTimer) {
        clearInterval(this.diagnosticTimer);
        this.diagnosticTimer = null;
      }
      if (this.autoUpdateTimer) {
        clearInterval(this.autoUpdateTimer);
        this.autoUpdateTimer = null;
      }
      if (this.autoUpdateStartupTimer) {
        clearTimeout(this.autoUpdateStartupTimer);
        this.autoUpdateStartupTimer = null;
      }
      if (this.autoUpdateRetryTimer) {
        clearTimeout(this.autoUpdateRetryTimer);
        this.autoUpdateRetryTimer = null;
      }
      await this.webMachine?.shutdown?.();
      this.storage.shutdown();
      this._initialized = false;
    }

    loadDeepSeekWeb(runtime, reload = false) {
      const doc = runtime.browser?.contentDocument;
      let browser = runtime.deepSeekBrowser;
      if (!browser) {
        const slot = doc?.getElementById("deepseek-web-frame");
        if (!slot) throw new Error("网页容器尚未就绪，请重试。");
        browser = slot.firstElementChild;
        if (!browser) {
          const createDoc = runtime.window?.document || doc;
          browser = createDoc.createXULElement("browser");
          browser.setAttribute("type", "content");
          browser.setAttribute("remote", "true");
          browser.setAttribute("maychangeremoteness", "true");
          browser.setAttribute("disableglobalhistory", "true");
          browser.style.cssText = "display:flex;flex:1;min-width:0;min-height:0;width:100%;height:100%";
          slot.appendChild(browser);
        }
        runtime.deepSeekBrowser = browser;
      }
      if (!browser) throw new Error("网页容器尚未就绪，请重试。");
      this.ensureDeepSeekDriver(runtime);
      if (!runtime.deepSeekContextMenuWarmupBound && typeof browser?.addEventListener === "function") {
        runtime.deepSeekContextMenuWarmupBound = true;
        browser.addEventListener("load", () => {
          setTimeout(() => {
            try {
              const url = String(browser.currentURI?.spec || "");
              if (/^https:\/\/chat\.deepseek\.com\//.test(url)) {
                this.ensureDeepSeekDriver(runtime)?.getActor?.();
              }
            } catch (_) {}
          }, 0);
        }, true);
      }
      if (reload || !browser.getAttribute("data-deepseek-loaded")) {
        // 提前建立 frameloader，避免 loadURI 与远程度/进程建立竞态，
        // 导致页面停留在 about:blank 的空白面板（Zotero 7 上更易触发）。
        void this.appendDeepSeekProbe(`[探针7-网页] loadDeepSeekWeb: reload=${reload}, browser存在=${Boolean(browser)}, isRemoteBrowser=${browser.isRemoteBrowser}, remoteType=${browser.remoteType || "-"}`);
        try { void browser.frameLoader; } catch (_) {}
        browser.loadURI(Services.io.newURI("https://chat.deepseek.com/"), { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
        browser.setAttribute("data-deepseek-loaded", "true");
        this.traceDeepSeekLoadState(runtime);
      }
      return { opened: true };
    }

    appendDeepSeekProbe(message) {
      // 探针7落盘：白屏场景下工作台面板无 emit 可见，直接写 profile 日志文件取证
      try {
        const logDir = PathUtils.join(this.storage.root, "logs");
        IOUtils.makeDirectory(logDir, { createAncestors: true, ignoreExisting: true }).then(() => {
          const line = `${new Date().toISOString()} ${String(message)}\n`;
          return IOUtils.writeUTF8(PathUtils.join(logDir, "deepseek-web-probe.log"), line, { append: true });
        }).catch(() => {});
      } catch (_) {}
    }

    traceDeepSeekLoadState(runtime) {
      // 探针7：留痕内嵌网页加载进度（进程建立 → 导航 → 文档就绪），供跨版本白屏定位
      const browser = runtime?.deepSeekBrowser;
      if (!browser) return;
      const snap = label => {
        let readyState = "", url = "";
        try { readyState = browser.contentDocument?.readyState || ""; } catch (_) {}
        try { url = String(browser.currentURI?.spec || ""); } catch (_) {}
        const line = `[探针7-网页] ${label}: remote=${browser.isRemoteBrowser}, remoteType=${browser.remoteType || "-"}, url=${url || "-"}, readyState=${readyState || "-"}`;
        try {
          Zotero.debug?.(`[LitMTrans-Probe] ${line}`);
        } catch (_) {}
        this.appendDeepSeekProbe(line);
      };
      snap("loadURI后0s");
      setTimeout(() => snap("loadURI后2s"), 2000);
      setTimeout(() => {
        snap("loadURI后5s");
        let url = "";
        try { url = String(browser.currentURI?.spec || ""); } catch (_) {}
        if (!/^https:\/\/chat\.deepseek\.com\//.test(url)) {
          // 首次导航丢失（frameloader 竟态）时自愈重试一次
          this.appendDeepSeekProbe("[探针7-网页] 首次导航未达 DeepSeek，已自动重试加载");
          try {
            browser.loadURI(Services.io.newURI("https://chat.deepseek.com/"), { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
          } catch (_) {}
        }
      }, 5000);
    }

    setDeepSeekWebBounds(runtime, bounds = {}) {
      const browser = runtime.deepSeekBrowser;
      if (!browser) return { ok: false };
      const placementParent = runtime.deepSeekStack || runtime.container;
      let mask = runtime.deepSeekMask;
      if (!mask && runtime.window && placementParent) {
        mask = runtime.window.document.createXULElement("box");
        mask.setAttribute("hidden", "true");
        mask.style.cssText = "background:rgba(0,0,0,0.42);pointer-events:auto;";
        placementParent.appendChild(mask);
        runtime.deepSeekMask = mask;
      }
      const visible = Boolean(bounds.visible);
      if (!visible) {
        browser.setAttribute("hidden", "true");
        browser.style.display = "none";
        if (mask) {
          mask.setAttribute("hidden", "true");
          mask.style.display = "none";
        }
        return { ok: true, visible: false };
      }
      const left = Math.max(0, Math.round(Number(bounds.left) || 0));
      const top = Math.max(0, Math.round(Number(bounds.top) || 0));
      const width = Math.max(0, Math.round(Number(bounds.width) || 0));
      const height = Math.max(0, Math.round(Number(bounds.height) || 0));
      // v10 上 CSS absolute 定位正常；Z7 等版本存在 absolute 被忽略的运行时差异。
      // 写入标准样式后实测 rect，偏差超过 2px 时用 transform 补偿实测偏移，全版本自适应
      const applyBounds = (node, targetLeft, targetTop, targetWidth, targetHeight) => {
        node.removeAttribute("hidden");
        node.style.position = "absolute";
        node.style.left = `${targetLeft}px`;
        node.style.top = `${targetTop}px`;
        node.style.width = `${targetWidth}px`;
        node.style.height = `${targetHeight}px`;
        try {
          // 先清空上次补偿，实测布局引擎的实际落点后再计算偏差。
          // rect 是主窗口视口坐标，target 是 workbench 页面视口坐标，
          // 必须借 stack/container 的实测 rect 把两者换算到同一参照系
          node.style.transform = "";
          const ref = (runtime.deepSeekStack || runtime.container)?.getBoundingClientRect();
          const r = node.getBoundingClientRect();
          if (!ref) return;
          const dx = (ref.left + targetLeft) - r.left;
          const dy = (ref.top + targetTop) - r.top;
          if (Math.abs(dx) > 2 || Math.abs(dy) > 2) {
            node.style.transform = `translate(${Math.round(dx)}px, ${Math.round(dy)}px)`;
          }
        } catch (_) {}
      };
      applyBounds(browser, left, top, width, height);
      // 远程 browser 位于原生层，HTML dialog 无法可靠地盖住它。模态界面
      // 打开时让它留在原位但变暗且不可交互，既维持侧栏结构也不会抢焦点。
      if (Boolean(bounds.dimmed)) {
        browser.style.opacity = "0.38";
        browser.style.pointerEvents = "none";
        if (mask) {
          mask.setAttribute("hidden", "true");
          mask.style.display = "none";
        }
        return { ok: true, visible: true, dimmed: true, left, top, width, height };
      }
      browser.style.opacity = "";
      browser.style.pointerEvents = "";
      browser.style.display = "flex";

      const dimmed = false;
      if (mask) {
        if (dimmed) {
          applyBounds(mask, left, top, width, height);
          mask.style.display = "block";
          if (!mask.getAttribute("data-bound-click")) {
            mask.setAttribute("data-bound-click", "true");
            mask.addEventListener("click", () => {
              this.sendToPage(runtime, { type: "event", payload: { type: "close-active-dialog" } });
            });
          }
        } else {
          mask.setAttribute("hidden", "true");
          mask.style.display = "none";
        }
      }
      try {
        const rect = browser.getBoundingClientRect();
        const line = `[探针7-网页] bounds: visible=${visible}, left=${left}, top=${top}, width=${width}, height=${height}, rect=${Math.round(rect.width)}x${Math.round(rect.height)}@${Math.round(rect.left)},${Math.round(rect.top)}, transform=${browser.style.transform || "-"}, remote=${browser.isRemoteBrowser}, remoteType=${browser.remoteType || "-"}, display=${browser.style.display || "-"}`;
        Zotero.debug?.(`[LitMTrans-Probe] ${line}`);
        this.appendDeepSeekProbe(line);
        const cs = runtime.window?.getComputedStyle?.(browser);
        if (cs) {
          const csLine = `[探针7-网页] computed: position=${cs.position}, left=${cs.left}, top=${cs.top}, width=${cs.width}, height=${cs.height}`;
          Zotero.debug?.(`[LitMTrans-Probe] ${csLine}`);
          this.appendDeepSeekProbe(csLine);
        }
        if (runtime.deepSeekStack || runtime.container) {
          const fmtRect = r => `${Math.round(r.width)}x${Math.round(r.height)}@${Math.round(r.left)},${Math.round(r.top)}`;
          const parts = [];
          if (runtime.deepSeekStack) parts.push(`stack=${fmtRect(runtime.deepSeekStack.getBoundingClientRect())}`);
          if (runtime.container) parts.push(`container=${fmtRect(runtime.container.getBoundingClientRect())}`);
          const prLine = `[探针7-网页] parents: ${parts.join(", ")}`;
          this.appendDeepSeekProbe(prLine);
        }
      } catch (_) {}
      return { ok: true, visible: true, dimmed, left, top, width, height };
    }

    ensureDeepSeekWebVisible(runtime) {
      if (!runtime) return;
      this.sendToPage(runtime, { type: "event", payload: { type: "ensure-ai-mode", mode: "web" } });
    }

    ensureDeepSeekDriver(runtime) {
      if (!runtime?.deepSeekBrowser) return null;
      if (runtime.deepSeekDriver) return runtime.deepSeekDriver;
      if (!LitMTrans.DeepSeekWeb?.DeepSeekWebDriver) return null;
      try {
        const driver = new LitMTrans.DeepSeekWeb.DeepSeekWebDriver(runtime.deepSeekBrowser);
        runtime.deepSeekDriver = driver;
        return driver;
      } catch (_) {
        return null;
      }
    }

    populateDeepSeekContextMenu(runtime, popup, payload = {}) {
      if (!popup) return;
      const hostWindow = runtime.browser?.ownerGlobal || runtime.window || Zotero.getMainWindow();
      if (!hostWindow?.document) return;

      while (popup.firstChild) {
        popup.removeChild(popup.firstChild);
      }

      const selectedText = String(payload?.selectedText || "").trim();
      if (selectedText) {
        const copyItem = hostWindow.document.createXULElement("menuitem");
        copyItem.setAttribute("label", "复制");
        copyItem.addEventListener("command", () => {
          try {
            this.writeClipboardText(selectedText);
          } catch (_) {}
        });
        popup.appendChild(copyItem);
        popup.appendChild(hostWindow.document.createXULElement("menuseparator"));
      }

      const addPaperSourceItem = hostWindow.document.createXULElement("menuitem");
      addPaperSourceItem.setAttribute("label", "原文添加至AI");
      addPaperSourceItem.addEventListener("command", () => {
        void this.addPaperSourceToAI(runtime);
      });
      popup.appendChild(addPaperSourceItem);

      const addPaperPagesItem = hostWindow.document.createXULElement("menuitem");
      addPaperPagesItem.setAttribute("label", "图形式添加至AI");
      addPaperPagesItem.addEventListener("command", () => {
        void this.addPaperPagesToAI(runtime);
      });
      popup.appendChild(addPaperPagesItem);

      const pasteItem = hostWindow.document.createXULElement("menuitem");
      pasteItem.setAttribute("label", "粘贴");
      pasteItem.addEventListener("command", () => {
        void this.pasteClipboardToAI(runtime).catch(() => {});
      });
      popup.appendChild(pasteItem);
      popup.appendChild(hostWindow.document.createXULElement("menuseparator"));

      const reloadItem = hostWindow.document.createXULElement("menuitem");
      reloadItem.setAttribute("label", "刷新");
      reloadItem.addEventListener("command", () => {
        void this.loadDeepSeekWeb(runtime, true);
      });
      popup.appendChild(reloadItem);

      const openExternalItem = hostWindow.document.createXULElement("menuitem");
      openExternalItem.setAttribute("label", "在浏览器中打开");
      openExternalItem.addEventListener("command", () => {
        void this.openExternalURL("https://chat.deepseek.com/");
      });
      popup.appendChild(openExternalItem);
    }

    openDeepSeekContextMenu(runtime, payload = {}) {
      if (!runtime) return { ok: false };
      // content 各 frame 与工作台回退通路会重复上报同一位置右键，坐标窗口内去重。
      const now = Date.now();
      const sx = Number(payload?.screenX || 0);
      const sy = Number(payload?.screenY || 0);
      const last = this._deepSeekMenuDedupe;
      if (last && (now - last.time < 300) && Math.abs(sx - last.screenX) <= 8 && Math.abs(sy - last.screenY) <= 8) {
        // 后到通路可能带有先到通路缺失的选中文字（工作台侧拿不到网页内选区），
        // 用它重新填充菜单，保证「复制」项不因触发顺序而丢失。
        const lateText = String(payload?.selectedText || "").trim();
        const opened = runtime.deepSeekNativePopup;
        if (lateText && opened?.isConnected) {
          runtime.deepSeekMenuPayload = payload;
          this.populateDeepSeekContextMenu(runtime, opened, payload);
        }
        return { ok: true, deduped: true };
      }
      this._deepSeekMenuDedupe = { time: now, screenX: sx, screenY: sy };
      const hostWindow = runtime.browser?.ownerGlobal || runtime.window || Zotero.getMainWindow();
      if (!hostWindow?.document) return { ok: false };

      const doc = hostWindow.document;
      let popup = runtime.deepSeekNativePopup;
      if (!popup || !popup.isConnected) {
        let popupset = runtime.popupset;
        if (!popupset || !popupset.isConnected) {
          popupset = doc.getElementById("mainPopupSet");
          if (!popupset || !popupset.isConnected) {
            popupset = doc.createXULElement("popupset");
            try {
              (runtime.container || doc.documentElement || doc.body).appendChild(popupset);
              runtime.popupset = popupset;
            } catch (_) {}
          }
        }
        popup = doc.createXULElement("menupopup");
        popup.className = "litmtrans-deepseek-context-menu";
        popupset.appendChild(popup);
        runtime.deepSeekNativePopup = popup;
      }

      // 记录本次右键的 payload，popupshowing 重新填充时复用同一份，
      // 否则打开菜单会同步触发 popupshowing 并用空 payload 把「复制」项清掉。
      runtime.deepSeekMenuPayload = payload;
      this.populateDeepSeekContextMenu(runtime, popup, payload);

      const clientX = Number(payload?.clientX || 0);
      const clientY = Number(payload?.clientY || 0);
      const screenX = Number(payload?.screenX || 0);
      const screenY = Number(payload?.screenY || 0);

      const doOpen = () => {
        try {
          if (Number.isFinite(screenX) && Number.isFinite(screenY) && screenX > 0 && screenY > 0) {
            popup.openPopupAtScreen(Math.round(screenX), Math.round(screenY), true);
            return;
          }
          const browserNode = runtime.deepSeekBrowser || runtime.browser;
          const rect = browserNode?.getBoundingClientRect?.();
          if (rect) {
            const relX = (clientX > 0) ? clientX : 20;
            const relY = (clientY > 0) ? clientY : 20;
            if (hostWindow.windowUtils?.toScreenRectInCSSUnits) {
              const pt = hostWindow.windowUtils.toScreenRectInCSSUnits(
                rect.left + relX,
                rect.top + relY,
                0, 0
              );
              popup.openPopupAtScreen(pt.x, pt.y, true);
              return;
            }
            const calcX = (hostWindow.screenX || 0) + rect.left + relX;
            const calcY = (hostWindow.screenY || 0) + rect.top + relY;
            popup.openPopupAtScreen(Math.round(calcX), Math.round(calcY), true);
            return;
          }
          if (browserNode) {
            popup.openPopup(browserNode, "after_start", 10, 10, true, false);
          }
        } catch (_) {}
      };

      if (typeof hostWindow.setTimeout === "function") {
        hostWindow.setTimeout(doOpen, 0);
      } else {
        doOpen();
      }

      return { ok: true };
    }

    async appendPaperSourceToDeepSeek(runtime) {
      const context = await this.attachmentContext(runtime.attachmentID);
      const snapshot = await this.pipeline.snapshot(context);
      let markdown = String(snapshot?.parsed?.markdown || "").trim();
      // 未解析时先询问用户，确认后触发解析，解析成功自动继续添加
      if (!markdown) {
        const win = runtime.window || runtime.browser?.ownerGlobal || Zotero.getMainWindow();
        const flags = Services.prompt.BUTTON_POS_0 * Services.prompt.BUTTON_TITLE_IS_STRING
          + Services.prompt.BUTTON_POS_1 * Services.prompt.BUTTON_TITLE_IS_STRING;
        const choice = Services.prompt.confirmEx(
          win,
          "原文添加至AI",
          "该论文尚未解析，是否先解析原文？",
          flags,
          "解析并添加",
          "取消",
          null, null, {}
        );
        if (choice !== 0) return { cancelled: true };
        this.sendToPage(runtime, {
          type: "event",
          payload: { type: "toast", message: "开始解析论文原文...", level: "info" }
        });
        await this.withOperation(runtime, "parse", async (signal, emit) => {
          const parseContext = await this.attachmentContext(runtime.attachmentID);
          await this.pipeline.parse(parseContext, {}, emit, signal);
          this.emit(runtime, { type: "document-state", state: await this.stateForAttachment(runtime.attachmentID) });
        });
        markdown = String((await this.pipeline.snapshot(context))?.parsed?.markdown || "").trim();
        if (!markdown) throw new Error("解析未能产出原文，请调整解析设置后重试。");
      }
      await this.loadDeepSeekWeb(runtime, false);
      const driver = this.ensureDeepSeekDriver(runtime);
      if (!driver) throw new Error("DeepSeek网页尚未就绪，请稍后重试。");
      const name = `${U.safeStem(context.title || context.attachment.attachmentFilename || "paper", 100)}.md`;
      try {
        await driver.attachFiles([{
          name,
          type: "text/markdown",
          base64: U.encodeBytesBase64(new TextEncoder().encode(markdown))
        }]);
        return { attached: true };
      } catch (error) {
        // 保险丝：若页面上实际上已存在已完成的附件卡片且不在上传中，说明上传已就绪，绝不执行全文回退粘贴
        try {
          const checkReady = await driver.execute("wait-attachments-ready", { timeout: 1000 }, 2000);
          if (checkReady?.ready || (checkReady?.attachmentCount > 0 && !checkReady?.uploading)) {
            this.log("检测到 DeepSeek 页面已存在附件卡片，忽略等待异常，取消全文回退粘贴。");
            return { attached: true };
          }
        } catch (_) {}
        this.log(`上传论文原文附件失败，改为粘贴文本: ${error?.message || error}`);
        return driver.pasteDraft(markdown);
      }
    }

    // 图形式添加：与要点提炼同一管线，把PDF页面渲染为图片后上传到DeepSeek
    async appendPaperPagesToDeepSeek(runtime, options = {}) {
      const context = await this.attachmentContext(runtime.attachmentID);
      const webSettings = this.getSettings?.() || {};
      const rawQuality = String(webSettings.webPageImageQuality || "high").trim().toLowerCase();
      const quality = ["low", "medium", "high"].includes(rawQuality) ? rawQuality : "high";
      options.emit?.({ type: "progress", phase: "deepseek-pages", message: "正在准备 DeepSeek 网页…", progress: 5 });
      await this.loadDeepSeekWeb(runtime, false);
      U.throwIfAborted(options.signal);
      const driver = this.ensureDeepSeekDriver(runtime);
      if (!driver) throw new Error("DeepSeek网页尚未就绪，请稍后重试。");
      const pageResult = await this.deepSeekWebProvider.pageRenderer.renderAndCachePages(runtime, context.documentID, {
        maxImages: 49,
        quality,
        signal: options.signal,
        emit: options.emit
      });
      if (pageResult.error) throw new Error(pageResult.error);
      const imagePaths = pageResult.images || [];
      if (!imagePaths.length) throw new Error("未能生成页面图像，请确认文献已在预览中打开。");
      options.emit?.({
        type: "progress",
        phase: "deepseek-pages",
        message: pageResult.cached
          ? `已读取页面图缓存，正在上传 ${imagePaths.length} 张图像…`
          : `页面图像生成完成，正在上传 ${imagePaths.length} 张图像…`,
        progress: 80
      });
      await driver.attachFiles(imagePaths, options.signal, {
        emit: options.emit,
        waitIndefinitely: true
      });
      if (pageResult.downgraded && pageResult.message) {
        this.sendToPage(runtime, {
          type: "event",
          payload: { type: "toast", message: pageResult.message, level: "warning" }
        });
      }
      return { attached: imagePaths.length };
    }

    async addPaperSourceToAI(runtime) {
      try {
        const result = await this.appendPaperSourceToDeepSeek(runtime);
        return result;
      } catch (error) {
        this.log(`添加论文原文到DeepSeek失败: ${error?.message || error}`);
        this.sendToPage(runtime, {
          type: "event",
          payload: { type: "toast", message: `添加论文原文失败：${error?.message || error}`, level: "error" }
        });
        throw error;
      }
    }

    async addPaperPagesToAI(runtime) {
      try {
        const result = await this.withOperation(runtime, "deepseek-pages", async (signal, emit) => {
          const attached = await this.appendPaperPagesToDeepSeek(runtime, { signal, emit });
          emit({
            type: "progress",
            phase: "deepseek-pages",
            message: `页面图像已添加至 DeepSeek（共 ${attached?.attached || 0} 张）`,
            progress: 100
          });
          emit({ type: "toast", message: `页面图像已添加至 DeepSeek（共 ${attached?.attached || 0} 张）`, level: "success" });
          return attached;
        });
        return result;
      } catch (error) {
        this.log(`添加论文页面图像到DeepSeek失败: ${error?.message || error}`);
        this.sendToPage(runtime, {
          type: "event",
          payload: { type: "toast", message: `添加论文页面图像失败：${error?.message || error}`, level: "error" }
        });
        throw error;
      }
    }

    async pasteClipboardToAI(runtime) {
      const text = String(this.readClipboardText() || "");
      if (!text) {
        this.sendToPage(runtime, {
          type: "event",
          payload: { type: "toast", message: "剪贴板没有可粘贴的文字", level: "info" }
        });
        return { pasted: false, empty: true };
      }
      this.sendToPage(runtime, {
        type: "event",
        payload: { type: "toast", message: "正在粘贴到DeepSeek输入框...", level: "info" }
      });
      try {
        await this.loadDeepSeekWeb(runtime, false);
        const driver = this.ensureDeepSeekDriver(runtime);
        if (!driver) throw new Error("DeepSeek网页尚未就绪，请稍后重试。");
        const result = await driver.pasteDraft(text, "无法将剪贴板内容粘贴到DeepSeek输入框。");
        this.sendToPage(runtime, {
          type: "event",
          payload: { type: "toast", message: "已粘贴到DeepSeek输入框", level: "success" }
        });
        return { pasted: true, result };
      } catch (error) {
        this.log(`粘贴剪贴板内容到DeepSeek失败: ${error?.message || error}`);
        this.sendToPage(runtime, {
          type: "event",
          payload: { type: "toast", message: `粘贴到DeepSeek输入框失败：${error?.message || error}`, level: "error" }
        });
        throw error;
      }
    }

    registerItemDeletionObserver() {
      if (this.itemNotifierID !== null || typeof Zotero.Notifier?.registerObserver !== "function") return false;
      const observer = {
        notify: (event, type, ids) => {
          // A normal Zotero delete first moves an item to the trash; `delete`
          // is emitted when it is later erased permanently. Both must clear
          // this plugin's independently stored document data.
          if (!["trash", "delete"].includes(event) || type !== "item") return;
          void this.clearCachesForDeletedItems(ids, event).catch(error => Zotero.logError(error));
        }
      };
      try {
        this.itemNotifierID = Zotero.Notifier.registerObserver(observer, ["item"], this.id);
        return true;
      }
      catch (error) {
        this.log(`Item deletion observer is unavailable: ${error}`);
        return false;
      }
    }

    async clearCachesForDeletedItems(itemIDs, event = "delete") {
      const deleted = new Set((Array.isArray(itemIDs) ? itemIDs : [itemIDs])
        .map(value => Number(value))
        .filter(Number.isFinite));
      if (!deleted.size) return [];
      for (const itemID of deleted) {
        this.stopOperations(this.tabIDForAttachment(itemID));
        this.cleanupTab(this.tabIDForAttachment(itemID));
      }
      const relatedRecords = await this.storage.findDocumentRecordsForItemIDs?.([...deleted]) || [];
      const relatedDocumentIDs = new Set(relatedRecords.map(record => record?.documentID).filter(Boolean));
      for (const itemID of deleted) {
        try {
          const item = Zotero.Items.get(itemID);
          if (item) relatedDocumentIDs.add(this.storage.documentID(item));
        }
        catch (_) {}
      }
      for (const documentID of relatedDocumentIDs) {
        try {
          await this.removeCAJReaderAttachment(documentID, { required: false });
        }
        catch (error) {
          Zotero.logError?.(error);
        }
      }
      const cleared = await this.storage.clearDocumentsForDeletedItemIDs([...deleted]);
      const clearedDocumentIDs = Array.isArray(cleared) ? cleared : (cleared?.clearedDocumentIDs || []);
      const index = this.agent?.facade?.literature?.index;
      for (const documentID of clearedDocumentIDs) {
        try {
          const record = relatedRecords.find(row => String(row?.documentID || "") === String(documentID)) || null;
          const parentDeleted = Boolean(record?.parentItemID && deleted.has(Number(record.parentItemID)));
          if (event === "delete" && parentDeleted) await index?.removeDocument?.(documentID);
          else await index?.removeDocumentStatus?.(documentID, { documentID });
        }
        catch (error) { Zotero.logError?.(error); }
      }
      if (clearedDocumentIDs.length) this.log(`Cleared ${clearedDocumentIDs.length} document cache(s) for deleted Zotero item(s)`);
      return cleared;
    }

    developerDiagnosticsPaths() {
      const directory = PathUtils.join(this.storage.root, "dev-diagnostics");
      return {
        directory,
        marker: PathUtils.join(directory, "enabled"),
        command: PathUtils.join(directory, "command.json"),
        latest: PathUtils.join(directory, "latest.json")
      };
    }

    async startDeveloperDiagnostics() {
      const paths = this.developerDiagnosticsPaths();
      if (!await this.storage.exists(paths.marker)) return false;
      await this.storage.ensureDir(paths.directory);
      this.diagnosticTimer = setInterval(() => {
        void this.pollDeveloperDiagnostics();
      }, 400);
      void this.pollDeveloperDiagnostics();
      this.log(`隔离检查模式已启用：${paths.directory}`);
      return true;
    }

    async pollDeveloperDiagnostics() {
      if (this.diagnosticBusy) return;
      const paths = this.developerDiagnosticsPaths();
      const command = await this.storage.readJSON(paths.command, null);
      if (!command?.id || !command?.operation) return;
      this.diagnosticBusy = true;
      await this.storage.remove(paths.command, false);
      let result;
      try {
        const payload = await this.runDeveloperDiagnostic(command);
        result = {
          id: String(command.id),
          operation: String(command.operation),
          ok: true,
          completedAt: new Date().toISOString(),
          ...payload
        };
      }
      catch (error) {
        const normalized = U.normalizeError(error);
        result = {
          id: String(command.id),
          operation: String(command.operation),
          ok: false,
          completedAt: new Date().toISOString(),
          error: {
            name: String(normalized.name || "Error"),
            message: String(normalized.message || "检查失败")
          }
        };
      }
      try {
        await this.storage.writeJSON(
          PathUtils.join(paths.directory, `result.${String(command.id).replace(/[^A-Za-z0-9_-]+/g, "")}.json`),
          result
        );
        await this.storage.writeJSON(paths.latest, result);
      }
      finally {
        this.diagnosticBusy = false;
      }
    }

    async runDeveloperDiagnostic(command) {
      const operation = String(command.operation || "");
      if (operation === "snapshot") return this.developerDiagnosticSnapshot();
      if (operation === "paddle-lines-probe") {
        const key = String(command.sourceAttachmentKey || "XMNRNTLL");
        if (!/^[A-Z0-9]{8}$/.test(key)) throw new Error("附件key无效");
        const documentID = `1-${key}`;
        const paths = [["layout.json"], ["parsed-document.v1.json"], ["layout-translation", "translations.简体中文.json"], ["compiled-model.json"]];
        const before = await Promise.all(paths.map(parts => this.storage.readText(this.storage.path(documentID, ...parts), "")));
        const events = [], start = Date.now();
        Services.scriptloader.loadSubScriptWithOptions(`${this.rootURI}src/paddle-lines.js`, { target: global, ignoreCache: true });
        Services.scriptloader.loadSubScriptWithOptions(`${this.rootURI}src/deepseek-web/pdf-pages.js`, { target: global, ignoreCache: true });
        this.layout.lineService = new LitMTrans.PaddleLineService(this.storage, this.parser.paddle,
          new LitMTrans.DeepSeekWeb.PDFPageRenderer(this));
        const input = await this.layout.loadLayout(documentID);
        const checked = await this.layout.lineService.ensure(documentID, input, null, event => events.push(event));
        if (!checked?.complete) throw new Error("行信息补充未完成");
        const model = await this.layout.buildModel(documentID, null, null, null, null, event => {
          if (event.type === "log" || event.type === "progress") events.push(event);
        });
        const elapsedMs = Date.now() - start;
        const geometry = await this.storage.readJSON(this.storage.path(documentID, "line-geometry.v1.json"), null);
        const after = await Promise.all(paths.map(parts => this.storage.readText(this.storage.path(documentID, ...parts), "")));
        const cachedAt = Date.now();
        await this.layout.buildModel(documentID);
        const cachedMs = Date.now() - cachedAt;
        let preview = null;
        if (command.printPDF) {
          const meta = await this.storage.getDocumentMeta(documentID);
          const attachment = await Zotero.Items.getAsync(meta.itemID);
          const tabID = await this.openWorkbench(attachment), runtime = this.tabs.get(tabID);
          let page;
          for (let attempt = 0; attempt < 200; attempt++) {
            page = runtime.browser.contentWindow?.wrappedJSObject || runtime.browser.contentWindow;
            if (runtime.bridgeInstalled && page?.__LitMTrans_DIAGNOSTIC_THEME_STATE__?.().ready) break;
            await U.sleep(100);
          }
          page.__LitMTrans_DIAGNOSTIC_READER_MODE__("layout");
          for (let attempt = 0; attempt < 200; attempt++) {
            if (page.document.querySelector("#translation-layout .flow-para")
              && !page.__LitMTrans_DIAGNOSTIC_THEME_STATE__().fitPending) break;
            await U.sleep(100);
          }
          preview = await page.__LitMTrans_DIAGNOSTIC_EXPORT__("layout", "light");
        }
        return { documentID, elapsedMs, cachedMs, preview,
          originalsPreserved: before.every((value, i) => value === after[i]), geometryComplete: geometry?.complete,
          timings: geometry?.timings, events, pages: model.pages.map((page, i) => ({
            page: page.index, sources: [...new Set(Object.values(geometry?.pages?.[i]?.blocks || {}).map(value => value.source))],
            blocks: Object.fromEntries(Object.entries(geometry?.pages?.[i]?.blocks || {}).map(([id, value]) => [id, value.lines.length])),
            indents: page.restoration.streams.flatMap(stream => stream.items.flatMap(item => item.paragraphs?.map(p => p.indent) || [item.indent || 0]))
          })) };
      }
      if (operation === "reader-theme-probe") return this.runReaderThemeProbe(command);
      if (operation === "reader-theme-fresh-probe") return this.runFreshReaderThemeProbe(command);
      if (operation === "multimodal-probe") return this.runMultimodalProbe(command);
      if (operation === "document-multimodal-probe") return this.runDocumentMultimodalProbe(command);
      if (operation === "document-streaming-probe") {
        return this.runDocumentMultimodalProbe({ ...command, stream: true });
      }
      if (operation === "chat-roundtrip-probe") return this.runChatRoundtripProbe(command);
      if (operation === "provider-cache-probe") return this.runProviderCacheProbe(command);
      if (operation === "gemini-transport-probe") return this.runGeminiTransportProbe();
      if (operation === "edge-local-probe") return this.runEdgeLocalProbe();
      if (operation === "edge-document-probe") return this.runEdgeDocumentProbe(command);
      if (operation === "caj-probe") return this.runCAJProbe(command);
      if (operation === "caj-reader-probe") return this.runCAJReaderProbe(command);
      if (operation === "caj-storage-probe") return this.runCAJStorageProbe(command);
      if (operation === "babeldoc-audit") return this.runBabelDocAudit(command);
      if (operation === "babeldoc-probe") {
        if (command.babelDocRepair) {
          const item = Zotero.Items.getByLibraryAndKey(Zotero.Libraries.userLibraryID, command.sourceAttachmentKey);
          await item?.loadAllData();
          if (!item?.isPDFAttachment?.()) throw new Error("缺少测试PDF附件");
          const context = { documentID: this.storage.documentID(item), filePath: await item.getFilePathAsync() };
          const result = await this.pipeline.regenerateNativePDF(context, "简体中文");
          const summary = await this.storage.readJSON(PathUtils.join(result.nativePDF.root, "native-result.json"), {});
          const images = command.babelDocMedia ? await this.captureBabelDocThemeImages(item) : null;
          return { passed: Boolean(summary.ok), ...summary, root: result.nativePDF.root, ...(images && { images }) };
        }
        if (command.babelDocMedia) return this.runBabelDocMediaProbe(command.sourceAttachmentKey);
        return command.sourceAttachmentKey ? this.runBabelDocReaderProbe(command.sourceAttachmentKey) : this.runBabelDocProbe(command);
      }
      throw new Error(`不支持的检查操作：${operation}`);
    }

    async runFreshReaderThemeProbe(command = {}) {
      if (!String(Zotero.Profile.dir).includes(".zotero-dev")) throw new Error("仅允许隔离测试库");
      const items = await Zotero.Items.getAll(Zotero.Libraries.userLibraryID, false, false);
      const source = items.find(item => item.isAttachment() && item.key === (command.sourceAttachmentKey || "56M6NLCX"));
      if (!source) throw new Error("隔离库中未找到目标文献");
      await source.loadAllData();
      const sourceContext = await this.attachmentContext(source.id);
      const cached = await this.pipeline.snapshot(sourceContext);
      if (!cached.parsed?.hasLayout || !cached.layout?.meta?.complete) throw new Error("缺少已有解析和译文文件");
      const attachment = await Zotero.Attachments.importFromFile({ file: await source.getFilePathAsync(), libraryID: source.libraryID });
      await attachment.loadAllData();
      const parseMethod = this.pipeline.parse;
      const translateMethod = this.pipeline.translateLayout;
      const generatedMethod = this.createGeneratedPDFAttachment;
      const replayItems = [attachment];
      let completed = false;
      this.createGeneratedPDFAttachment = async (context, ...args) => {
        const item = await generatedMethod.call(this, context, ...args);
        if (context.attachment.id === attachment.id) replayItems.push(item);
        return item;
      };
      this.pipeline.parse = async (context, ...args) => {
        if (context.attachment.id !== attachment.id) return parseMethod.call(this.pipeline, context, ...args);
        for (const name of ["images", "assets", "mineru-result", "full.md", "full.cleaned.md", "layout.json", "model.json", "content-list.json", "asset-map.json", "image-map.json"]) {
          const from = this.storage.path(sourceContext.documentID, name);
          const to = this.storage.path(context.documentID, name);
          if (!await this.storage.exists(from)) continue;
          if (["images", "assets", "mineru-result"].includes(name)) await this.storage.copyTree(from, to);
          else await this.storage.copyFile(from, to);
        }
        return this.pipeline.parser.loadParsed(context.documentID);
      };
      this.pipeline.translateLayout = async (context, payload, emit) => {
        if (context.attachment.id !== attachment.id) throw new Error("离线复现不调用翻译服务");
        await this.storage.copyTree(this.storage.path(sourceContext.documentID, "layout-translation"), this.storage.path(context.documentID, "layout-translation"));
        const result = (await this.pipeline.snapshot(context)).layout;
        emit?.({ type: "layout-translation", translations: result.translations, model: result.model, complete: true });
        return result;
      };
      const appearanceKey = "browser.theme.toolbar-theme";
      const appearance = Zotero.Prefs.get(appearanceKey, true);
      Zotero.Prefs.set(appearanceKey, 0, true);
      try {
        const tabID = await this.openWorkbench(attachment);
        const runtime = this.tabs.get(tabID);
        let page;
        for (let attempt = 0; attempt < 300; attempt++) {
          page = runtime.browser.contentWindow?.wrappedJSObject || runtime.browser.contentWindow;
          if (page?.__LitMTrans_DIAGNOSTIC_THEME_STATE__?.().ready && runtime.pdfPreviewCleanup) break;
          await Zotero.Promise.delay(100);
        }
        const progressPath = PathUtils.join(this.developerDiagnosticsPaths().directory, "fresh-reader-theme-progress.json");
        const samples = [];
        page.document.getElementById("translate-button").click();
        for (let attempt = 0; attempt < 1800; attempt++) {
          const sample = page.__LitMTrans_DIAGNOSTIC_THEME_STATE__();
          sample.originalTheme = this.pdfReaderTheme(runtime);
          if (attempt % 10 === 0) {
            samples.push(sample);
            await this.storage.writeJSON(progressPath, { attachmentID: attachment.id, sample });
          }
          if (sample.complete && !sample.running.length && !sample.fitPending && !sample.printSnapshot && attempt > 10) {
            await Zotero.Promise.delay(500);
            completed = true;
            return { attachmentID: attachment.id, sourceAttachmentID: source.id, samples, final: page.__LitMTrans_DIAGNOSTIC_THEME_STATE__() };
          }
          if (sample.error && !sample.running.length && attempt > 10) throw new Error(sample.error);
          await Zotero.Promise.delay(500);
        }
        throw new Error("首次翻译等待超时");
      }
      finally {
        this.pipeline.parse = parseMethod;
        this.pipeline.translateLayout = translateMethod;
        this.createGeneratedPDFAttachment = generatedMethod;
        Zotero.Prefs.set(appearanceKey, appearance, true);
        if (completed) {
          const replayDirectories = replayItems.map(item => this.storage.path(this.storage.documentID(item)));
          const runtime = this.tabs.get(this.tabIDForAttachment(attachment.id));
          if (runtime) runtime.window.Zotero_Tabs.close(runtime.tabID);
          await Zotero.Items.erase(replayItems.map(item => item.id));
          for (const directory of replayDirectories) await this.storage.remove(directory, true);
        }
      }
    }

    async runReaderThemeProbe(command = {}) {
      const items = await Zotero.Items.getAll(Zotero.Libraries.userLibraryID, false, false);
      let attachment;
      for (const item of items) {
        if (!item.isAttachment() || item.attachmentContentType !== "application/pdf") continue;
        if (command.printPDF) {
          const data = await this.stateForAttachment(item.id);
          if (!data.layout?.meta?.complete || !data.layout?.model?.pages?.length) continue;
        }
        attachment = item;
        break;
      }
      if (!attachment) throw new Error("隔离测试库中没有 PDF 附件");
      const alreadyOpen = this.tabs.has(this.tabIDForAttachment(attachment.id));
      const getState = this.stateForAttachment;
      this.stateForAttachment = async (...args) => {
        const data = await getState.apply(this, args);
        return Number(args[0]) === attachment.id ? { ...data, item: { ...data.item, readerMode: "stream" } } : data;
      };
      let tabID;
      try { tabID = await this.openWorkbench(attachment); }
      catch (error) { this.stateForAttachment = getState; throw error; }
      const runtime = this.tabs.get(tabID);
      let view = null;
      let originalTheme;
      let originalScheme;
      let probe = null;
      let originalUseDarkMode;
      try {
        let page;
        for (let attempt = 0; attempt < 200; attempt++) {
          page = runtime.browser.contentWindow?.wrappedJSObject || runtime.browser.contentWindow;
          const button = page?.document?.getElementById("layout-mode-button");
          if (button && runtime.bridgeInstalled && page.document.documentElement.dataset.readerTheme) break;
          await Zotero.Promise.delay(100);
        }
        this.stateForAttachment = getState;
        if (runtime.pdfPreview || page.__LitMTrans_DIAGNOSTIC_READER_MODE__() !== "stream") throw new Error("未在流式首次打开状态完成主题同步");
        const initialTheme = {
          paper: page.document.documentElement.style.getPropertyValue("--reader-paper"),
          ink: page.document.documentElement.style.getPropertyValue("--reader-ink")
        };
        page.__LitMTrans_DIAGNOSTIC_READER_MODE__("layout");
        for (let attempt = 0; attempt < 600; attempt++) {
          view = runtime.pdfPreview?._internalReader?._primaryView;
          if (view?._iframeWindow?.PDFViewerApplication?.pdfViewer && runtime.pdfPreviewCleanup) break;
          await Zotero.Promise.delay(100);
        }
        if (!view || !runtime.pdfPreviewCleanup) throw new Error("原始 PDF 未完成加载");
        originalTheme = view._darkTheme;
        originalScheme = view._forcedColorScheme !== undefined
          ? view._forcedColorScheme : view._iframeWindow.document.documentElement.dataset.colorScheme || null;
        originalUseDarkMode = view._useDarkMode;
        const doc = page.document;
        probe = doc.createElement("div");
        probe.className = "layout-page";
        const text = doc.createElement("span");
        text.className = "layout-block";
        text.textContent = "阅读主题验证";
        probe.appendChild(text);
        doc.getElementById("translation-layout").appendChild(probe);
        const records = [];
        const modern = typeof view.setDarkTheme === "function";
        const themes = modern ? [
          { id: "dark", background: "#2E3440", foreground: "#D8DEE9" },
          { id: "sepia", background: "#F4ECD8", foreground: "#5B4636" }
        ] : [
          { id: "content-dark-on", background: "#000000", foreground: "#ffffff", enabled: true },
          { id: "content-dark-off", background: "#ffffff", foreground: "#121212", enabled: false }
        ];
        for (const theme of themes) {
          if (modern) view.setDarkTheme(Components.utils.cloneInto(theme, view._iframeWindow));
          else view.setUseDarkMode(theme.enabled);
          view.setColorScheme("dark");
          await Zotero.Promise.delay(250);
          const reader = this.pdfReaderTheme(runtime);
          const paper = page.getComputedStyle(probe).backgroundColor;
          const ink = page.getComputedStyle(text).color;
          const expected = color => {
            const value = Number.parseInt(color.slice(1), 16);
            return `rgb(${value >> 16}, ${(value >> 8) & 255}, ${value & 255})`;
          };
          if (reader?.background !== theme.background || paper !== expected(theme.background) || ink !== expected(theme.foreground)) {
            throw new Error(`阅读主题未同步: ${JSON.stringify({ reader, paper, ink })}`);
          }
          let republishedPaper = null;
          const data = await this.stateForAttachment(attachment.id);
          if (data.layout?.model?.pages?.length) {
            // 模拟首次发布沿用白色初始化主题，验证新页面会主动同步原文颜色。
            this.emit(runtime, { type: "document-state", state: {
              ...data, developerDiagnosticsEnabled: true,
              readerTheme: { background: "#ffffff", foreground: "#121212" }
            } });
            await Zotero.Promise.delay(250);
            const livePage = doc.querySelector("#translation-layout .layout-page");
            republishedPaper = livePage ? page.getComputedStyle(livePage).backgroundColor : null;
            if (republishedPaper !== expected(theme.background)) throw new Error(`重新排版主题未同步: ${republishedPaper}`);
            doc.getElementById("translation-layout").appendChild(probe);
          }
          records.push({ theme: theme.id, paper, ink, republishedPaper });
        }
        probe.remove();
        probe = null;
        const pdfs = [];
        if (command.printPDF) {
          if (modern) view.setDarkTheme(Components.utils.cloneInto({
            id: "dark", background: "#2E3440", foreground: "#D8DEE9"
          }, view._iframeWindow));
          else view.setUseDarkMode(true);
          view.setColorScheme("dark");
          await Zotero.Promise.delay(250);
          for (const label of ["dark", "light"]) {
            view.setColorScheme(label);
            await Zotero.Promise.delay(250);
            for (const variant of ["layout", "stream-source"]) {
              const result = await page.__LitMTrans_DIAGNOSTIC_EXPORT__(variant, label);
              pdfs.push({ variant, label, ...result });
            }
          }
        }
        return { profile: "isolated-development", pdfLoaded: true, streamFirstOpen: true, initialTheme, records, pdfs };
      }
      finally {
        probe?.remove();
        this.stateForAttachment = getState;
        if (view && originalTheme !== undefined) {
          view.setDarkTheme(originalTheme);
        }
        if (view && typeof originalUseDarkMode === "boolean") view.setUseDarkMode(originalUseDarkMode);
        if (view) view.setColorScheme(originalScheme);
        if (!alreadyOpen) {
          try { runtime.window.Zotero_Tabs.close(tabID); } catch (_) { this.cleanupTab(tabID); }
        }
      }
    }

    async runCAJProbe(command) {
      const directory = String(command.directory || "").trim();
      if (!directory || !await this.storage.exists(directory)) throw new Error("CAJ 样本目录不存在");
      const paths = (await this.storage.list(directory))
        .filter(path => /\.caj$/i.test(String(path)))
        .sort((left, right) => String(left).localeCompare(String(right), "zh-CN"));
      if (!paths.length) throw new Error("CAJ 样本目录中没有 .caj 文件");
      const files = [];
      for (const sourcePath of paths) {
        const bytes = await this.storage.readBytes(sourcePath);
        const format = LitMTrans.CAJConverter.detectFormat(bytes);
        const pdf = format === "HN" || format === "C8"
          ? await this.convertWithNativeBackend(sourcePath, format)
          : await LitMTrans.CAJConverter.convertToPDF(bytes);
        const normalizedPDF = this.normalizeCAJBytes(pdf);
        const parsed = await PDFLib.PDFDocument.load(normalizedPDF, {
          throwOnInvalidObject: true,
          updateMetadata: false
        });
        const pageCount = parsed.getPageCount();
        if (!pageCount) throw new Error(`${PathUtils.filename(sourcePath)} 转换后没有页面`);
        files.push({
          name: PathUtils.filename(sourcePath),
          format,
          sourceBytes: bytes.byteLength || bytes.length || 0,
          pdfBytes: normalizedPDF.byteLength || normalizedPDF.length || 0,
          pageCount
        });
      }
      return { passed: true, directory, fileCount: files.length, files };
    }

    async runCAJReaderProbe(command) {
      const directory = String(command.directory || "").trim();
      if (!directory || !await this.storage.exists(directory)) throw new Error("CAJ 样本目录不存在");
      const sourcePaths = (await this.storage.list(directory))
        .filter(path => /\.caj$/i.test(String(path)))
        .sort((left, right) => String(left).localeCompare(String(right), "zh-CN"));
      if (!sourcePaths.length) throw new Error("CAJ 样本目录中没有 .caj 文件");
      const mainWindow = Zotero.getMainWindow?.();
      if (!mainWindow?.Zotero_Tabs?.add) throw new Error("无法创建隔离的 Zotero 工作台标签页");
      const createdIDs = [];
      const files = [];
      const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
      for (const sourcePath of sourcePaths) {
        let sourceAttachment = null;
        let readerAttachment = null;
        let tabID = "";
        try {
          sourceAttachment = await Zotero.Attachments.linkFromFile({
            file: U.createLocalFile(sourcePath),
            title: PathUtils.filename(sourcePath),
            contentType: "application/octet-stream",
            libraryID: Zotero.Libraries.userLibraryID
          });
          createdIDs.push(sourceAttachment.id);
          const pdfPath = await this.cachedPDFForCAJ(sourceAttachment);
          readerAttachment = await this.ensureCAJReaderAttachment(sourceAttachment, pdfPath);
          if (!readerAttachment.isPDFAttachment?.()) throw new Error("转换附件未被 Zotero 识别为 PDF");
          createdIDs.push(readerAttachment.id);
          const readerPath = await readerAttachment.getFilePathAsync?.() || readerAttachment.getFilePath?.();
          if (this.normalizeCAJPath(readerPath) !== this.normalizeCAJPath(pdfPath)) {
            throw new Error("Reader 附件未指向缓存 PDF");
          }
          tabID = await this.openWorkbench(sourceAttachment, { window: mainWindow });
          const runtime = this.tabs.get(tabID);
          const deadline = Date.now() + 90000;
          while (Date.now() < deadline) {
            const pdfWindow = runtime?.pdfPreview?._internalReader?._primaryView?._iframeWindow;
            const viewer = pdfWindow?.PDFViewerApplication?.pdfViewer;
            if (viewer && Number(viewer.pagesCount || 0) > 0) break;
            await wait(250);
          }
          const pdfWindow = runtime?.pdfPreview?._internalReader?._primaryView?._iframeWindow;
          const viewer = pdfWindow?.PDFViewerApplication?.pdfViewer;
          const pageCount = Number(viewer?.pagesCount || 0);
          if (!viewer || pageCount <= 0) throw new Error("LitMTrans 工作台未创建 PDF.js 页面");
          files.push({
            name: PathUtils.filename(sourcePath),
            readerAttachmentID: readerAttachment.id,
            pageCount
          });
        }
        finally {
          if (tabID) {
            try { mainWindow.Zotero_Tabs.close(tabID); } catch (_) { this.cleanupTab(tabID); }
          }
          for (const id of createdIDs.splice(-2).reverse()) {
            try { await Zotero.Items.trashTx(id); } catch (_) {}
          }
        }
      }
      return { passed: files.length === sourcePaths.length, directory, fileCount: files.length, files };
    }

    async runCAJStorageProbe(command) {
      const directory = String(command.directory || "").trim();
      if (!directory || !await this.storage.exists(directory)) throw new Error("CAJ 样本目录不存在");
      const sourcePath = (await this.storage.list(directory))
        .filter(path => /\.caj$/i.test(String(path)))
        .sort((left, right) => String(left).localeCompare(String(right), "zh-CN"))[0];
      if (!sourcePath) throw new Error("CAJ 样本目录中没有 .caj 文件");

      const createdIDs = [];
      let sourceAttachment = null;
      let readerAttachment = null;
      try {
        sourceAttachment = await Zotero.Attachments.linkFromFile({
          file: U.createLocalFile(sourcePath),
          title: PathUtils.filename(sourcePath),
          contentType: "application/octet-stream",
          libraryID: Zotero.Libraries.userLibraryID
        });
        createdIDs.push(sourceAttachment.id);

        const pdfPath = await this.cachedPDFForCAJ(sourceAttachment);
        readerAttachment = await this.ensureCAJReaderAttachment(sourceAttachment, pdfPath);
        createdIDs.push(readerAttachment.id);
        const documentID = this.storage.documentID(sourceAttachment);
        const summary = await this.storage.getStorageSummary();
        const document = summary.documents.find(row => row.id === documentID);
        const cajCategory = document?.categories?.find(row => row.key === "cajSource");
        if (!document?.isCAJ || !cajCategory?.files || !document.caj?.cacheValidated) {
          throw new Error("存储管理器未识别 CAJ 转换缓存");
        }

        const cleared = await this.clearStorageData({
          target: "document",
          documentID,
          category: "cajSource"
        }, sourceAttachment.id);
        if (await this.storage.exists(pdfPath)) throw new Error("CAJ 缓存清理后 source.pdf 仍存在");
        const deletedReader = Zotero.Items.get(readerAttachment.id);
        if (deletedReader && !deletedReader.deleted) throw new Error("CAJ 自动阅读附件未同步清理");

        const rebuiltPath = await this.cachedPDFForCAJ(sourceAttachment);
        const rebuiltReader = await this.ensureCAJReaderAttachment(sourceAttachment, rebuiltPath);
        createdIDs.push(rebuiltReader.id);
        if (!(await this.storage.exists(rebuiltPath)) || !rebuiltReader.isPDFAttachment?.()) {
          throw new Error("CAJ 缓存清理后无法重建阅读附件");
        }
        return {
          passed: true,
          name: PathUtils.filename(sourcePath),
          format: String(document.caj.format || ""),
          pageCount: Number(document.caj.pageCount || 0),
          cachedBytes: cajCategory.bytes,
          clearedBytes: Number(cleared.clearedBytes || 0),
          readerAttachmentRemoved: Boolean(cleared.readerAttachmentRemoved),
          rebuiltReaderAttachmentID: rebuiltReader.id
        };
      }
      finally {
        if (sourceAttachment) {
          try { await this.storage.clearDocument(sourceAttachment); }
          catch (_) {}
        }
        for (const id of createdIDs.reverse()) {
          try { await Zotero.Items.trashTx(id); }
          catch (_) {}
        }
      }
    }

    async runEdgeDocumentProbe(command) {
      const documentID = String(command.documentID || "");
      if (!/^\d+-[A-Z0-9]+$/.test(documentID)) throw new Error("文档 ID 无效");
      const source = await this.storage.readText(PathUtils.join(this.storage.documentsRoot, documentID, "full.cleaned.md"), "");
      if (!source.trim()) throw new Error("文献全文不存在");
      const directory = PathUtils.join(this.developerDiagnosticsPaths().directory, `edge-document-${command.id}`);
      await this.storage.ensureDir(directory);
      await this.storage.writeText(PathUtils.join(directory, "source.md"), source);
      const calls = [], messages = [];
      const translator = new LitMTrans.EdgeLocalTranslator("简体中文", "英文", {
        downloadConsent: async () => true,
        log: message => messages.push(String(message))
      });
      const translate = translator.translate.bind(translator);
      translator.translate = async (text, signal) => {
        const row = { source: text, startedAt: new Date().toISOString() };
        calls.push(row);
        try { row.translation = await translate(text, signal); return row.translation; }
        catch (error) { row.error = U.normalizeError(error); throw error; }
        finally { await this.storage.writeJSON(PathUtils.join(directory, "calls.json"), calls); }
      };
      try {
        if (command.mode === "layout") {
          const storage = new LitMTrans.Storage();
          storage.root = directory;
          storage.documentsRoot = PathUtils.join(directory, "documents");
          await storage.ensureDir(storage.path(documentID));
          for (const name of ["layout.json", "model.json", "asset-map.json", "image-map.json", "document.json", "layout-revision.json"]) {
            const input = this.storage.path(documentID, name);
            if (await this.storage.exists(input)) await storage.copyFile(input, storage.path(documentID, name));
          }
          const webMachine = {
            translateRecords: (records, options) => this.webMachine.translateRecords(records, { ...options, translator })
          };
          const layout = new LitMTrans.LayoutTranslationService(storage, this.llm, webMachine);
          const records = await layout.extractRecords(documentID);
          await storage.writeJSON(PathUtils.join(directory, "records.json"), records);
          const result = await layout.translateWebMachine(documentID, {
            provider: "edge_local", machineSourceLanguage: "英文", targetLanguage: "简体中文", force: true
          }, event => { if (event.type === "log") messages.push(event.message); });
          await storage.writeJSON(PathUtils.join(directory, "translations.json"), result.translations);
          await storage.writeJSON(PathUtils.join(directory, "render-model.json"), result.model);
          return { passed: true, mode: "layout", documentID, directory, records: records.length,
            translatedRecords: Object.keys(result.translations).length, calls: calls.length, cached: result.cached };
        }
        const output = await this.webMachine.translateMarkdown(source, {
          provider: "edge_local", sourceLanguage: "英文", targetLanguage: "简体中文", translator,
          log: message => messages.push(String(message))
        });
        await this.storage.writeText(PathUtils.join(directory, "translation.md"), output);
        return { passed: true, documentID, directory, sourceChars: source.length, translationChars: output.length,
          calls: calls.length, addedColonCalls: calls.filter(row => !/[:：]/u.test(row.source) && /[:：]/u.test(row.translation || "")).length };
      }
      finally {
        await translator.close();
        await this.storage.writeJSON(PathUtils.join(directory, "messages.json"), messages);
      }
    }

    async runEdgeLocalProbe() {
      const source = "This is a local translation test for an academic paper.";
      const messages = [];
      const options = {
        provider: "edge_local",
        targetLanguage: "简体中文",
        sourceLanguage: "英文",
        log: message => messages.push(String(message)),
        edgeDownloadConsent: async () => true
      };
      const translator = new LitMTrans.EdgeLocalTranslator("简体中文", "英文", {
        log: options.log,
        downloadConsent: async () => true
      });
      try {
        const translation = await translator.translate(source);
        const punctuationCases = [];
        for (const text of [
          "Abstract", "Introduction", "Results and discussion", "Conclusion",
          "The model improves translation accuracy.",
          "The results are shown in Figure 2.",
          "We propose a new method for image classification.",
          "Note: the model uses two parameters.",
          "The ratio is 1:2.",
          "The measured value is $x^2$ in Eq. (16).",
          "The measured value is ZXQH0123456789ABHQXZ in Eq. (16).",
          "The following equation defines the loss:",
          "Figure 2. Comparison of the proposed method and the baseline.",
          "Accuracy\nThe model improves prediction accuracy."
        ]) {
          try {
            const output = await translator.translate(text);
            punctuationCases.push({ source: text, translation: output,
              addedColon: !/[:：]/u.test(text) && /[:：]/u.test(output),
              repeatedPunctuation: /[:：]{2,}|[。.!！?？]{3,}/u.test(output) });
          }
          catch (error) {
            punctuationCases.push({ source: text, error: U.normalizeError(error) });
          }
        }
        await translator.endJob();
        const streamSource = "# ABSTRACT\n\nThe model uses $x^2$ in Eq. (16).";
        const streamTranslation = await this.webMachine.translateMarkdown(streamSource, options);
        const layoutSource = [{ id: "edge-layout-probe", text: "FIGURE 2. The measured value is $x^2$ in Eq. (16)." }];
        const layoutTranslations = await this.webMachine.translateRecords(layoutSource, options);
        const layoutTranslation = layoutTranslations["edge-layout-probe"] || "";
        return {
          passed: Boolean(
            translation && translation !== source && /[\u3400-\u9fff]/u.test(translation)
            && /[\u3400-\u9fff]/u.test(streamTranslation)
            && streamTranslation.includes("$x^2$") && streamTranslation.includes("(16)")
            && /[\u3400-\u9fff]/u.test(layoutTranslation)
            && layoutTranslation.includes("$x^2$") && layoutTranslation.includes("(16)")
          ),
          source,
          translation,
          streamSource,
          streamTranslation,
          layoutSource: layoutSource[0].text,
          layoutTranslation,
          punctuationCases,
          punctuationQualityPassed: !punctuationCases.some(row => row.error || row.addedColon || row.repeatedPunctuation)
            && !/[:：]/u.test(streamTranslation) && !/[:：]/u.test(layoutTranslation),
          messages
        };
      }
      finally {
        await translator.close();
      }
    }

    async runGeminiTransportProbe() {
      const config = await this.llm.ensureConfiguredModel(
        this.llm.resolveConfig({ purpose: "chat", engine: "api", aiMode: "api" })
      );
      if (String(config.provider || "") !== "gemini" || !config.apiKey) {
      throw new Error("Gemini传输检查需要先配置Gemini对话模型和API密钥");
      }
      const base = String(config.baseURL || "https://generativelanguage.googleapis.com/v1beta")
        .replace(/\/+$/, "")
        .replace(/\/(?:v1|v1beta)$/i, "");
      const payload = {
        model: String(config.model || ""),
        input: "Reply with exactly OK.",
        store: false,
        stream: false,
        generation_config: { thinking_level: "minimal", max_output_tokens: 16 }
      };
      const variants = [
        { name: "v1beta-minimal", url: `${base}/v1beta/interactions` },
        { name: "v1-minimal", url: `${base}/v1/interactions` }
      ];
      const attempts = [];
      for (const variant of variants) {
        const startedAt = Date.now();
        try {
          const result = await LitMTrans.HTTP.requestJSON("POST", variant.url, {
            token: "",
            headers: {
              "x-goog-api-key": config.apiKey,
              "Content-Type": "application/json"
            },
            json: payload,
            timeout: 20000
          });
          const text = String(LitMTrans.PortedCore?.extractGeminiInteractionText?.(result) || "").trim();
          attempts.push({
            name: variant.name,
            ok: true,
            elapsedMs: Date.now() - startedAt,
            responseChars: text.length,
            responsePreview: text.slice(0, 80)
          });
          return {
            provider: "gemini",
            model: String(config.model || ""),
            attempts,
            passed: true
          };
        }
        catch (error) {
          attempts.push({
            name: variant.name,
            ok: false,
            elapsedMs: Date.now() - startedAt,
            error: U.normalizeError(error)
          });
        }
      }
      return {
        provider: "gemini",
        model: String(config.model || ""),
        attempts,
        passed: false
      };
    }

    async runBabelDocMediaProbe(key) {
      const item = Zotero.Items.getByLibraryAndKey(Zotero.Libraries.userLibraryID, key);
      if (!item?.isPDFAttachment?.()) throw new Error("缺少测试PDF附件");
      const { documentID } = await this.attachmentContext(item.id);
      const layout = await this.layout.loadLayout(documentID);
      const figures = LitMTrans.LayoutImages.extract(layout).slice(0, 3);
      const assets = await this.storage.readJSON(this.storage.path(documentID, "asset-map.json"), {});
      const images = await this.layout.imageService.collectLocalFigures(documentID, figures, assets, null);
      const recognized = images.map(image => image.lines?.length || 0);
      if (!recognized.some(Boolean) || images.some(image => image.ocrFailed)) throw new Error("BabelDoc 图片未通过本地识别检查");
      const cache = await this.layout.loadTranslations(documentID);
      const available = Object.keys(cache.translations).length;
      return { passed: true, figures: images.length, recognized, cachedBodyBlocks: available };
    }

    async runBabelDocReaderProbe(key) {
      const item = Zotero.Items.getByLibraryAndKey(Zotero.Libraries.userLibraryID, key);
      if (!item?.isPDFAttachment?.()) throw new Error("缺少测试PDF附件");
      const tabID = await this.openWorkbench(item);
      const runtime = this.tabs.get(tabID);
      const context = await this.attachmentContext(item.id);
      const snapshot = await this.pipeline.snapshot(context);
      if (!snapshot.layout.nativePDF) throw new Error("测试文献缺少BabelDOC译文PDF");
      let view, pdfViewer, pdfPage;
      for (let i = 0; i < 300; i++) {
        view = runtime.translationReader?.pdfPreview?._internalReader?._primaryView?._iframeWindow;
        pdfViewer = view?.PDFViewerApplication?.pdfViewer;
        pdfPage = pdfViewer?.getPageView(0)?.pdfPage;
        if (pdfPage && runtime.pdfPreview?._internalReader?._primaryView?._iframeWindow) break;
        await U.sleep(150);
      }
      if (!pdfPage) throw new Error("译文PDF未在Zotero阅读器加载");
      const pageText = (await pdfPage.getTextContent()).items.map(item => item.str || "").join(" ").trim();
      if (!pageText) throw new Error("译文PDF没有可读取的文字层");
      const workbench = runtime.browser.contentDocument;
      const selectionToolbar = workbench.getElementById("native-pdf-selection-toolbar");
      const layer = Array.from(view.document.querySelectorAll(".textLayer span")).find(span => span.textContent.trim());
      if (layer) {
        const selection = view.getSelection();
        const range = view.document.createRange();
        range.selectNodeContents(layer);
        selection.removeAllRanges();
        selection.addRange(range);
        for (let i = 0; i < 15 && selectionToolbar.hidden; i++) await U.sleep(50);
        selection.removeAllRanges();
      }
      const nativeSelection = Boolean(layer && !selectionToolbar.hidden);
      const emit = payload => this.sendToPage(runtime, { type: "event", payload });
      if (!nativeSelection) {
        emit({ type: "native-pdf-selection", pane: "translation", page: 1, text: pageText.slice(0, 15), x: 100, y: 100 });
        await U.sleep(50);
        if (selectionToolbar.hidden) throw new Error("译文PDF选文未接入AI工具栏");
      }
      emit({ type: "native-pdf-selection", pane: "translation" });

      const media = {};
      for (const [kind, matches] of [["figure", block => ["image", "image_body"].includes(block.type)], ["formula", block => block.type === "interline_equation"]]) {
        const page = snapshot.layout.model?.pages?.find(page => page.blocks.some(block => block.imageURL && matches(block)));
        if (!page) continue;
        const block = page.blocks.find(block => block.imageURL && matches(block));
        const point = { x: (block.bbox[0] + block.bbox[2]) / (2 * page.width), y: (block.bbox[1] + block.bbox[3]) / (2 * page.height) };
        for (const pane of ["source", "translation"]) {
          await this.dispatch(runtime, "reader-preview-jump", { pane, page: page.index, syncScroll: true, pageRatio: point.y });
          emit({ type: "native-pdf-sentence-click", pane, page: page.index, point });
          const dialog = workbench.getElementById("image-preview-dialog");
          await U.sleep(50);
          if (!dialog.open) throw new Error(`${pane} PDF ${kind}未打开预览`);
          dialog.close();
          media[`${pane}-${kind}`] = true;
        }
      }
      const SH = LitMTrans.SentenceHighlight;
      const highlights = {};
      const references = {};
      const referenceEvents = [];
      const referencePointAttempts = [];
      const abstract = snapshot.layout.model?.pages?.[0]?.blocks.find(block => block.text?.includes("The chemokine SDF-1"));
      if (abstract?.translatedText) {
        const source = abstract.text;
        const translation = abstract.translatedText.replace(/<\/?(?:sup|sub|strong|em|b|i)>/gi, "");
        const pairs = SH.pairs(SH.nativeSentenceText(source), SH.nativeSentenceText(translation));
        let lastSourcePoint;
        for (const pane of ["source", "translation"]) {
          await this.dispatch(runtime, "reader-preview-jump", { pane, page: 1 });
          const reader = pane === "translation" ? runtime.translationReader : runtime;
          const win = reader.pdfPreview?._internalReader?._primaryView?._iframeWindow;
          const page = win?.PDFViewerApplication?.pdfViewer?.getPageView(0)?.div;
          for (let i = 0; i < 40 && !page?.querySelector(".textLayer span"); i++) await U.sleep(75);
          const index = SH.pdfTextIndex(page?.querySelector(".textLayer"));
          const pageBox = SH.pdfPageBox(page);
          const view = win?.PDFViewerApplication?.pdfViewer?.getPageView(0);
          const content = await view?.pdfPage?.getTextContent();
          const contentIndex = SH.pdfContentIndex(content?.items || [], view?.viewport);
          const match = phrase => SH.pdfMatches(index, phrase, null, pageBox, true)[0]
            || SH.pdfMatches(contentIndex, phrase, null, pageBox, true)[0];
          highlights[pane] = pairs.slice(-2).map(pair => {
            const phrase = pane === "source" ? source.slice(pair.sourceStart, pair.sourceEnd) : translation.slice(pair.start, pair.end);
            const rect = match(phrase)?.[0];
            if (rect && pane === "source") lastSourcePoint = { x: (rect[0] + rect[2]) / 2, y: (rect[1] + rect[3]) / 2 };
            return Boolean(rect);
          });
          if (pane === "source") {
            const intro = snapshot.layout.model.pages[0].blocks.find(block => block.text?.includes("WNTs, FGFs"));
            const phrase = intro?.text.match(/depends on.+?\[[\d, ]+\]/)?.[0];
            highlights.citation = Boolean(phrase && match(phrase));
          }
        }
        if (lastSourcePoint) {
          const checkbox = workbench.getElementById("sentence-highlight-check");
          if (!checkbox.checked) checkbox.click();
          emit({ type: "native-pdf-sentence-click", pane: "source", page: 1, point: lastSourcePoint });
          await U.sleep(250);
          const hasHighlight = reader => Boolean(reader.pdfPreview?._internalReader?._primaryView?._iframeWindow
            ?.document.querySelector(".litmtrans-sentence-highlight"));
          highlights.paired = hasHighlight(runtime) && hasHighlight(runtime.translationReader);
        }
      }
      const checks = abstract?.translatedText ? [["figure", "source", "1"], ["table", "translation", "1"]] : [];
      const citation = SH.pdfBibliography(snapshot.layout.model.pages).get("11");
      if (citation) checks.push(["citation", "translation", "11"]);
      for (const [kind, pane, number] of checks) {
        const reader = pane === "source" ? runtime : runtime.translationReader;
        const pdf = reader.pdfPreview._internalReader._primaryView._iframeWindow;
        const viewer = pdf.PDFViewerApplication.pdfViewer;
        const card = workbench.getElementById("layout-link-preview");
        const container = pdf.document.getElementById("viewerContainer");
        const observed = event => {
          if (event.detail?.reference) referenceEvents.push([pane, event.detail.reference.kind, event.detail.reference.number]);
        };
        workbench.addEventListener("litmtrans-native-reference", observed, false, true);
        references[kind] = false;
        const candidatePages = snapshot.layout.model.pages.filter(page => page.blocks.some(block =>
          block.type !== "ref_text" && SH.pdfReferenceLinks(block.text).some(ref => ref.kind === kind && ref.number === number)));
        for (const { index } of candidatePages) {
          await this.dispatch(runtime, "reader-preview-jump", { pane, page: index, syncScroll: true, pageRatio: 0 });
          const page = viewer.getPageView(index - 1)?.div;
          const selector = `[data-reference="${kind}:${number}"]`;
          let link;
          for (let i = 0; i < 30 && !link; i++) {
            reader.refreshNativePDFReferences?.();
            link = page?.querySelector(selector);
            if (!link) await U.sleep(75);
          }
          if (!link) {
            referencePointAttempts.push([kind, index, "no-link"]);
            continue;
          }
          const before = link.getBoundingClientRect();
          const viewport = container.getBoundingClientRect();
          container.scrollTop += (before.top + before.bottom - viewport.top - viewport.bottom) / 2;
          await U.sleep(100);
          link = null;
          for (let i = 0; i < 30 && !link; i++) {
            reader.refreshNativePDFReferences?.();
            link = Array.from(page.querySelectorAll(selector)).find(candidate => {
              const rect = candidate.getBoundingClientRect();
              const hit = pdf.document.elementFromPoint((rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2);
              return hit === candidate;
            });
            if (!link) await U.sleep(75);
          }
          if (!link) {
            referencePointAttempts.push([kind, index, "no-visible-link"]);
            continue;
          }
          const box = link.getBoundingClientRect();
          const target = pdf.document.elementFromPoint((box.left + box.right) / 2, (box.top + box.bottom) / 2);
          referencePointAttempts.push([kind, index, target?.dataset.reference || target?.localName || "offscreen"]);
          const linkStyle = pdf.getComputedStyle(link);
          if (target !== link || link.localName !== "button" || link.getAttribute("href") !== null
              || link.childElementCount || linkStyle.backgroundColor !== "rgba(0, 0, 0, 0)"
              || linkStyle.borderBottomWidth !== "0px") continue;
          const showsReference = () => !card.hidden
            && (kind === "citation" ? [...card.querySelectorAll(".layout-link-preview-citation")]
              .some(entry => entry.textContent === citation)
              : Boolean(card.querySelector("img")?.src) || Boolean(card.querySelector("td")?.textContent));
          link.dispatchEvent(new pdf.MouseEvent("mouseenter"));
          for (let i = 0; i < 40 && !showsReference(); i++) await U.sleep(75);
          const hover = showsReference();
          link.dispatchEvent(new pdf.MouseEvent("mouseleave"));
          await U.sleep(210);
          link.dispatchEvent(new pdf.MouseEvent("click", { bubbles: true, cancelable: true }));
          for (let i = 0; i < 40 && !showsReference(); i++) await U.sleep(75);
          references[kind] = hover && showsReference();
          link.dispatchEvent(new pdf.MouseEvent("mouseleave"));
          await U.sleep(210);
          if (references[kind]) break;
        }
        workbench.removeEventListener("litmtrans-native-reference", observed);
      }
      const pageCount = pdfViewer.pagesCount;
      const originalAttachmentLookup = this.nativeTranslationAttachment;
      let cacheReload;
      try {
        this.nativeTranslationAttachment = lookupContext => lookupContext.documentID === context.documentID
          ? null : originalAttachmentLookup.call(this, lookupContext);
        await this.dispatch(runtime, "close-translated-pdf-preview", {});
        cacheReload = await this.dispatch(runtime, "initialize-pdf-preview", {
          pane: "translation", nativeRevision: snapshot.layout.nativePDF.revision
        });
      } finally {
        this.nativeTranslationAttachment = originalAttachmentLookup;
      }
      if (!cacheReload?.available || cacheReload.translationAttachmentID) throw new Error("未创建附件时无法在同一工作台打开译文PDF");
      const cachedView = runtime.translationReader?.pdfPreview?._internalReader?._primaryView?._iframeWindow;
      const cachedViewer = cachedView?.PDFViewerApplication?.pdfViewer;
      for (let i = 0; i < 40 && !cachedViewer?.getPageView(0)?.pdfPage; i++) await U.sleep(75);
      if (cachedViewer?.pagesCount !== pageCount || !cachedViewer.getPageView(0)?.pdfPage) {
        throw new Error("缓存译文未加载真实PDF页面");
      }
      return { passed: Object.values(references).every(Boolean),
        pageCount, textSelection: true, nativeSelection, media, highlights, references,
        referenceEvents, referencePointAttempts, referenceKeys: [...(runtime.nativePDFReferenceKeys || [])], cacheReload: true };
    }

    async captureBabelDocThemeImages(item) {
      if (!String(Zotero.Profile.dir).includes(".zotero-dev")) throw new Error("仅允许隔离测试库");
      const runtime = this.tabs.get(await this.openWorkbench(item));
      const reader = () => runtime.translationReader?.pdfPreview?._internalReader?._primaryView;
      for (let i = 0; i < 150 && !reader()?._iframeWindow?.PDFViewerApplication?.pdfDocument; i++) await U.sleep(100);
      const view = reader();
      const pdfWindow = view?._iframeWindow;
      if (typeof view?.setDarkTheme !== "function") throw new Error("当前测试阅读器不能切换PDF主题");
      const previousTheme = view._darkTheme;
      const previousScheme = view._forcedColorScheme ?? null;
      const target = { pdfPreview: runtime.translationReader.pdfPreview };
      const data = await this.stateForAttachment(item.id);
      const page = data.layout.model.pages.find(candidate => candidate.index === 4);
      const figure = page?.blocks.find(block => block.imageURL && ["image", "image_body"].includes(block.type));
      if (!figure) throw new Error("测试PDF第4页缺少图片");
      const bbox = figure.bbox.map((value, index) => value / (index % 2 ? page.height : page.width));
      const renderer = this.deepSeekWebProvider.pageRenderer;
      const screenshots = [];
      try {
        for (const theme of [
          { id: "light", background: "#FFFFFF", foreground: "#121212" },
          { id: "dark", background: "#2E3440", foreground: "#D8DEE9" },
          { id: "sepia", background: "#F4ECD8", foreground: "#5B4636" }
        ]) {
          view.setDarkTheme(Components.utils.cloneInto(theme, pdfWindow));
          view.setColorScheme("dark");
          await U.sleep(200);
          const rendered = await renderer.renderPage(target, page.index, { scale: 1.5, bbox, returnDataURL: true });
          const bytes = Uint8Array.from(pdfWindow.atob(rendered.dataURL.split(",")[1]), character => character.charCodeAt(0));
          const path = PathUtils.join(this.developerDiagnosticsPaths().directory, `babeldoc-figure-${theme.id}.png`);
          await this.storage.writeBytes(path, bytes);
          screenshots.push({ theme: theme.id, path });
        }
      } finally {
        if (previousTheme) view.setDarkTheme(previousTheme);
        view.setColorScheme(previousScheme);
      }
      return screenshots;
    }

    async runBabelDocAudit({ sourceAttachmentKey, babelDocTranslation, babelDocRecheck, translationProvider }) {
      const profile = Zotero.Profile.dir;
      const versionRoot = PathUtils.parent(profile);
      const compat = PathUtils.parent(versionRoot);
      if (PathUtils.filename(compat) !== "compat" || PathUtils.filename(PathUtils.parent(compat)) !== ".zotero-dev") {
        throw new Error("仅允许隔离测试库");
      }
      const keys = [...new Set(String(sourceAttachmentKey || "").split(",").filter(key => /^[A-Z0-9]{8}$/.test(key)))];
      if (!keys.length) throw new Error("缺少测试PDF附件");
      const major = String(Zotero.version).split(".")[0];
      if (babelDocTranslation && major !== "10") throw new Error("翻译对照使用Zotero 10隔离测试库");
      const configs = [];
      if (babelDocTranslation) {
        if (!translationProvider || translationProvider === "edge_local") configs.push({ provider: "edge_local" });
        if (!translationProvider || translationProvider === "gemini") {
          const config = this.llm.resolveConfig({ purpose: "chat", engine: "api", aiMode: "api" });
          if (config.provider !== "gemini" || config.model !== "gemini-3.5-flash-lite") {
            throw new Error("当前配置的对话模型不是Gemini 3.5 Flash Lite");
          }
          configs.push(config);
        }
        if (!configs.length) throw new Error("请选择Edge或Gemini");
      }
      const directory = PathUtils.join(PathUtils.parent(compat), "babeldoc-corpus", major);
      const originalDir = U.getPref("babelDocParserDir", "");
      const results = [];
      try {
        U.setPref("babelDocParserDir", PathUtils.join(compat, "10.0", "profile", "litmtrans", "babeldoc-parser"));
        for (const key of keys) {
          const root = PathUtils.join(directory, key);
          await this.storage.ensureDir(root);
          const summary = { key, version: Zotero.version, ok: false };
          try {
            const item = Zotero.Items.getByLibraryAndKey(Zotero.Libraries.userLibraryID, key);
            await item?.loadAllData?.();
            const filePath = await item?.getFilePathAsync?.();
            if (!filePath || !item.isPDFAttachment?.()) throw new Error("找不到测试PDF附件");
            summary.source = filePath;
            if (babelDocTranslation) {
              const output = PathUtils.join(root, babelDocRecheck ? "translation-recheck" : "translation-check");
              await this.storage.ensureDir(output);
              const scratch = { id: item.id, libraryID: 99, key };
              const documentID = this.storage.documentID(scratch);
              await this.parser.parse(scratch, filePath, { parseProvider: "babeldoc", force: true });
              const body = await this.layout.extractRecords(documentID, null, null, { translateTables: true });
              await this.storage.writeJSON(PathUtils.join(output, "body.json"), body);
              summary.runs = [];
              for (const config of configs) {
                const run = { provider: config.provider, model: config.model || "", ok: false };
                const events = [];
                try {
                  const result = await this.pipeline.translateLayout({ documentID, filePath }, {
                    engine: "api", aiMode: "api", provider: config.provider, baseURL: config.baseURL, model: config.model,
                    targetLanguage: "简体中文", mode: "full_context", translateTables: true, translateImages: false, force: true
                  }, event => {
                    if (!["layout-translation", "reasoning"].includes(event.type)) events.push(event);
                  });
                  if (!result.nativePDF?.pageCount) throw new Error("未生成原生译文PDF");
                  const native = await this.storage.readJSON(PathUtils.join(result.nativePDF.root, "native-result.json"), {});
                  await IOUtils.copy(PathUtils.join(result.nativePDF.root, "translated.pdf"), PathUtils.join(output, config.provider + ".pdf"));
                  await this.storage.writeJSON(PathUtils.join(output, config.provider + ".json"), {
                    translations: result.translations, native
                  });
                  Object.assign(run, { ok: true, pages: result.nativePDF.pageCount, missing: native.missingBlocks || [],
                    translated: Object.keys(result.translations).length,
                    unchanged: body.filter(record => !result.translations[record.id] || result.translations[record.id] === record.text).map(record => record.id) });
                } catch (error) {
                  run.error = String(error?.message || error);
                }
                await this.storage.writeJSON(PathUtils.join(output, config.provider + "-events.json"), events);
                await this.storage.writeJSON(PathUtils.join(output, config.provider + "-run.json"), run);
                summary.runs.push(run);
              }
              summary.ok = summary.runs.every(run => run.ok);
              await this.storage.writeJSON(PathUtils.join(output, "audit.json"), summary);
              results.push(summary);
              continue;
            }
            const result = await this.babeldoc.prepare(filePath, root);
            const layout = Object.create(this.layout);
            layout.storage = Object.assign(Object.create(this.storage), {
              path: (_id, ...parts) => PathUtils.join(root, ...parts)
            });
            const body = await layout.extractRecords(key, null, null, { translateTables: true });
            const { blocks, duplicates } = layout.compactBabelDOCRequest(body);
            await this.storage.writeJSON(PathUtils.join(root, "translation-input.json"), {
              body, aiBlocks: blocks, duplicates: Object.fromEntries(duplicates)
            });
            Object.assign(summary, { ok: true, pages: result.document.pages.length, records: body.length });
          } catch (error) {
            summary.code = error?.code || "";
            summary.error = String(error?.message || error);
          }
          await this.storage.writeJSON(PathUtils.join(root, babelDocTranslation ? "translation-error.json" : "audit.json"), summary);
          results.push(summary);
        }
      } finally {
        U.setPref("babelDocParserDir", originalDir);
      }
      return { passed: results.some(row => row.ok), results };
    }

    async runBabelDocProbe(command = {}) {
      if (!String(Zotero.Profile.dir).includes(".zotero-dev")) {
        throw new Error("仅允许隔离测试库");
      }
      const oldProvider = U.getPref("parseProvider", "mineru");
      const oldDir = U.getPref("babelDocParserDir", "");
      const oldUrl = U.getPref("babelDocParserPackageURL", "");
      const createdDocIDs = [];
      const docIDFor = row => `99-${row.key}`;

      try {
        const customInstallDir = String(command.customInstallDir || "").trim();
        const packageURL = String(command.packageURL || "").trim();
        const installEvents = [];
        if (packageURL && customInstallDir) {
          await this.babeldoc.installPackage({
            targetDir: customInstallDir,
            url: packageURL,
            expectedSha256: String(command.packageSha256 || "").trim(),
            expectedSize: Number(command.packageSize || 0)
          }, event => {
            if (!event) return;
            if (event.progress === 100 || installEvents.length < 10) {
              installEvents.push({
                phase: String(event.phase || ""),
                progress: Number(event.progress || 0),
                message: String(event.message || "")
              });
            }
          });
        }

        const installStatus = await this.babeldoc.getStatus();
        if (!installStatus.ready) {
          throw new Error(`babeldoc 安装后未就绪：${JSON.stringify(installStatus)}`);
        }
        if (customInstallDir && installStatus.dir !== customInstallDir) {
          throw new Error(`babeldoc 自定义目录未生效：expected=${customInstallDir}, actual=${installStatus.dir}`);
        }
        if (customInstallDir && !installStatus.isCustomDir) {
          throw new Error("babeldoc 安装后 isCustomDir 应为 true");
        }
        const reuseStatus = await this.babeldoc.getStatus();
        if (!reuseStatus.ready || reuseStatus.dir !== installStatus.dir) {
          throw new Error("babeldoc 二次状态复用检查失败");
        }

        let pdfPaths = Array.isArray(command.pdfPaths)
          ? command.pdfPaths.map(item => String(item || "").trim()).filter(Boolean)
          : [];
        if (!pdfPaths.length) {
          const allItems = await Zotero.Items.getAll(Zotero.Libraries.userLibraryID, false, false);
          for (const item of allItems) {
            if (!item.isAttachment?.() || !item.isPDFAttachment?.()) continue;
            const path = await item.getFilePathAsync?.();
            if (path && await this.storage.exists(path)) pdfPaths.push(path);
            if (pdfPaths.length >= 2) break;
          }
        }
        if (!pdfPaths.length) {
          throw new Error("隔离测试库中没有可用于 E2E 检查的本地 PDF 文件");
        }

        U.setPref("parseProvider", "babeldoc");
        const parsedSummaries = [];
        let firstDocID = "";
        let firstPdfPath = "";

        for (let index = 0; index < pdfPaths.length; index++) {
          const pdfPath = pdfPaths[index];
          if (!await this.storage.exists(pdfPath)) {
            throw new Error(`测试 PDF 不存在：${pdfPath}`);
          }
          const scratchItem = { id: 990001 + index, libraryID: 99, key: `E2EPDF${index + 1}` };
          const documentID = docIDFor(scratchItem);
          createdDocIDs.push(documentID);
          if (!firstDocID) {
            firstDocID = documentID;
            firstPdfPath = pdfPath;
          }

          await this.parser.parse(scratchItem, pdfPath, { parseProvider: "babeldoc", force: true });
          const docDir = this.storage.path(documentID);
          const parsedDoc = await this.storage.readJSON(PathUtils.join(docDir, "parsed-document.v1.json"), null);
          const docBlocks = (parsedDoc?.pages || []).flatMap(page => page.blocks || []);
          const tableTextBlocks = docBlocks.filter(block => block.semanticRole === "table_text" || block.role === "table_text");
          const formulaImageBlocks = docBlocks.filter(block => block.role === "formula" && block.asset);
          const figureBlocks = docBlocks.filter(block => block.role === "figure" && block.asset);
          const snap = await this.pipeline.snapshot({ documentID, filePath: pdfPath });

          if (snap.capabilities?.parseProvider !== "babeldoc"
            || snap.capabilities?.supportsStreamReader !== false
            || snap.capabilities?.supportsTableHTML !== false
            || snap.capabilities?.supportsFormulaTeX !== false) {
            throw new Error(`babeldoc 文档能力门控校验失败：${JSON.stringify(snap.capabilities)}`);
          }

          let streamRejected = false;
          try {
            await this.pipeline.translateStream({ documentID, filePath: pdfPath }, {});
          } catch (streamError) {
            if (/不支持流式翻译/.test(String(streamError?.message || streamError))) {
              streamRejected = true;
            } else {
              throw streamError;
            }
          }
          if (!streamRejected) {
            throw new Error(`babeldoc 文档 (${documentID}) 未阻止流式翻译`);
          }

          parsedSummaries.push({
            documentID,
            fileName: PathUtils.filename(pdfPath),
            pageCount: Number(parsedDoc?.pages?.length || 0),
            blockCount: docBlocks.length,
            figureCount: figureBlocks.length,
            formulaImageCount: formulaImageBlocks.length,
            tableTextCount: tableTextBlocks.length,
            translatableTableTextCount: tableTextBlocks.filter(block => block.translatable !== false).length,
            markdownChars: String(snap.parsed?.markdown || "").length,
            streamRejected,
            capabilities: snap.capabilities
          });
        }

        const histItem = { id: 990099, libraryID: 99, key: "E2EHIST1" };
        const histDocID = docIDFor(histItem);
        createdDocIDs.push(histDocID);
        await this.storage.ensureDocument(histItem);
        await this.storage.setDocumentMeta(histDocID, { parseProvider: "mineru", parseModel: "vlm" });
        await this.storage.writeText(this.storage.path(histDocID, "full.cleaned.md"), "# Historical MinerU Paper\n\n$$\nx=1\n$$");
        await this.storage.writeJSON(this.storage.path(histDocID, "layout.json"), { pdf_info: [] });
        const histSnap = await this.pipeline.snapshot({ documentID: histDocID, filePath: firstPdfPath });
        if (histSnap.capabilities?.parseProvider !== "mineru"
          || histSnap.capabilities?.supportsStreamReader !== true
          || histSnap.capabilities?.supportsTableHTML !== true
          || histSnap.capabilities?.supportsImageTranslation !== true
          || histSnap.capabilities?.supportsFormulaTeX !== true) {
          throw new Error(`历史 MinerU 文档能力被误拦截：${JSON.stringify(histSnap.capabilities)}`);
        }

        const provider = ["edge_local", "free_machine"].includes(command.translationProvider)
          ? command.translationProvider : "gemini";
        const geminiBaseURL = "https://generativelanguage.googleapis.com/v1beta";
        let availableModels = [];
        let selectedModel = "";
        if (provider === "gemini") {
          if (!this.secrets.has(this.secrets.llmKeyName("gemini"))) throw new Error("隔离测试 profile 未保存 Gemini API 密钥");
          availableModels = await this.llm.listModels({ provider, baseURL: geminiBaseURL, purpose: "translation" });
          if (!availableModels.length) throw new Error("未获取到可用的 Gemini 模型列表");
          const modelPriority = [
            "gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-3.8-flash", "gemini-3.5-flash",
            "gemini-2.5-flash-lite", "gemini-2.5-flash"
          ];
          for (const candidate of modelPriority) {
            selectedModel = availableModels.find(id => id.toLowerCase() === candidate)
              || availableModels.find(id => id.toLowerCase().includes(candidate));
            if (selectedModel) break;
          }
          selectedModel ||= availableModels.find(id => /flash-lite/i.test(id))
            || availableModels.find(id => /flash/i.test(id))
            || availableModels[0];
        }

        const records = await this.layout.extractRecords(firstDocID);
        const translated = await this.pipeline.translateLayout({ documentID: firstDocID, filePath: firstPdfPath }, {
          engine: "api",
          provider,
          baseURL: provider === "gemini" ? geminiBaseURL : undefined,
          model: selectedModel,
          targetLanguage: "简体中文",
          mode: "full_context",
          force: true
        });
        const translationsMap = translated?.translations || {};
        const translatedCount = Object.keys(translationsMap).length;
        if (!translatedCount) {
          throw new Error("排版翻译未返回任何块译文");
        }
        if (translated.meta?.provider !== provider || !records.some(record => translationsMap[record.id] && translationsMap[record.id] !== record.text)) {
          throw new Error("所选翻译服务未产生可用译文");
        }
        if (!translated.nativePDF?.pageCount) throw new Error("BabelDOC 未生成原生排版 PDF");

        const compiledPages = translated?.model?.pages || [];
        const compiledBlocks = compiledPages.flatMap(page => page.blocks || []);
        const renderedImageBlocks = compiledBlocks.filter(block => block.kind === "image" && String(block.imageURL || "").trim());

        const sampleParagraphs = records
          .filter(record => record.semanticRole !== "table_text" && translationsMap[record.id])
          .slice(0, 2)
          .map(record => ({
            id: record.id,
            role: record.semanticRole || record.type,
            sourcePreview: String(record.text || "").slice(0, 90),
            translatedPreview: String(translationsMap[record.id] || "").slice(0, 90)
          }));
        const sampleTableCells = records
          .filter(record => record.semanticRole === "table_text" && translationsMap[record.id])
          .slice(0, 2)
          .map(record => ({
            id: record.id,
            role: record.semanticRole,
            sourcePreview: String(record.text || "").slice(0, 90),
            translatedPreview: String(translationsMap[record.id] || "").slice(0, 90)
          }));

        return {
          passed: true,
          install: {
            ready: installStatus.ready,
            dir: installStatus.dir,
            isCustomDir: installStatus.isCustomDir,
            reusedReady: reuseStatus.ready,
            eventCount: installEvents.length
          },
          parsedDocuments: parsedSummaries,
          historicalMinerUPreserved: histSnap.capabilities,
          translation: {
            provider,
            selectedModel,
            availableFlashModels: availableModels.filter(id => /flash/i.test(id)).slice(0, 10),
            mode: String(translated?.meta?.translationMode || "full_context"),
            totalRecords: records.length,
            translatedCount,
            compiledPageCount: compiledPages.length,
            nativePageCount: translated.nativePDF.pageCount,
            renderedImageBlockCount: renderedImageBlocks.length,
            sampleParagraphs,
            sampleTableCells
          }
        };
      }
      finally {
        U.setPref("parseProvider", oldProvider);
        U.setPref("babelDocParserDir", oldDir);
        U.setPref("babelDocParserPackageURL", oldUrl);
        for (const docID of createdDocIDs) {
          await this.storage.remove(this.storage.path(docID), true).catch(() => {});
        }
      }
    }

    async developerDiagnosticSnapshot() {
      const documents = [];
      for (const directory of await this.storage.list(this.storage.documentsRoot)) {
        const documentID = PathUtils.filename(directory);
        const meta = await this.storage.readJSON(PathUtils.join(directory, "document.json"), null);
        const chat = await this.storage.readJSON(PathUtils.join(directory, "chat", "session.document-chat.json"), null);
        const imageMap = await this.storage.readJSON(PathUtils.join(directory, "image-map.json"), []);
        const sourceReady = Boolean(String(await this.storage.readText(PathUtils.join(directory, "full.cleaned.md"), "")).trim());
        const transportParts = sourceReady
          ? await this.chat.currentDocumentMessageParts(documentID, "transport check snapshot", null, {})
          : [];
        const transportText = (Array.isArray(transportParts) ? transportParts : [])
          .filter(part => part?.type === "text")
          .map(part => String(part.text || ""))
          .join("");
        const imageDiagnostics = sourceReady
          ? await this.chat.diagnoseCurrentDocumentImages(documentID, null, {})
          : [];
        documents.push({
          documentID,
          title: String(meta?.title || meta?.fileName || ""),
          sourceReady,
          imageCount: Array.isArray(imageMap) ? imageMap.filter(row => !row?.warning).length : 0,
          transportImageCount: (Array.isArray(transportParts) ? transportParts : [])
            .filter(part => part?.type === "image_url" && String(part?.image_url?.url || "").startsWith("data:image/"))
            .length,
          transportReadFailures: (transportText.match(/\[提示：读取图片失败/g) || []).length,
          imageDiagnostics,
          chatMessageCount: Array.isArray(chat?.messages) ? chat.messages.length : 0,
          chatModel: String(chat?.sessionModel || "")
        });
      }
      const settings = this.llm.getSettings("chat");
      return {
        profile: "isolated-development",
        provider: String(settings.provider || ""),
        model: String(settings.model || ""),
        baseURL: String(settings.baseURL || ""),
        hasAPIKey: Boolean(settings.hasAPIKey),
        documents
      };
    }

    diagnosticPayloadSummary(config, messages) {
      if (!LitMTrans.PortedCore?.buildGeminiInteractionRequest || String(config.provider || "") !== "gemini") {
        return {
          protocol: String(config.protocol || "chat_completions"),
          messageCount: messages.length,
          imageCount: messages.reduce((count, message) => count + (
            Array.isArray(message.content)
              ? message.content.filter(part => part?.type === "image_url").length
              : 0
          ), 0)
        };
      }
      const payload = LitMTrans.PortedCore.buildGeminiInteractionRequest(config, messages, { stream: false });
      const content = (Array.isArray(payload.input) ? payload.input : [])
        .flatMap(step => Array.isArray(step?.content) ? step.content : [step]);
      const images = content.filter(part => part?.type === "image");
      return {
        protocol: "gemini-interactions",
        model: String(payload.model || ""),
        inputStepCount: Array.isArray(payload.input) ? payload.input.length : 0,
        imageCount: images.length,
        imageParts: images.map(part => ({
          type: String(part.type || ""),
          mimeType: String(part.mime_type || ""),
          dataChars: String(part.data || "").length,
          hasURI: Boolean(part.uri)
        }))
      };
    }

    async runMultimodalProbe(command) {
      const paths = this.developerDiagnosticsPaths();
      const imageName = String(command.imageFileName || "multimodal-probe.png")
        .replace(/[^A-Za-z0-9._-]+/g, "");
      const imagePath = PathUtils.join(paths.directory, imageName);
      if (!await this.storage.exists(imagePath)) {
        throw new Error(`检查图片不存在：${imageName}`);
      }
      const bytes = await this.storage.readBytes(imagePath);
      if (!bytes?.length) throw new Error("测试图片为空");
      let binary = "";
      const chunkSize = 0x8000;
      for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
      }
      const dataURL = `data:image/png;base64,${U.base64Encode(binary)}`;
      const expectedToken = String(command.expectedToken || "LitMTrans-7391").trim();
      const messages = [{
        role: "user",
        content: [
          {
            type: "text",
            text: (
              "This is an automated multimodal transport check. Read the attached image itself. " +
              `Return only the exact large verification code visible in the image. The expected format begins with LitMTrans-.`
            )
          },
          { type: "image_url", image_url: { url: dataURL } }
        ]
      }];
      const config = await this.llm.ensureConfiguredModel(
        this.llm.resolveConfig({ purpose: "chat", engine: "api", aiMode: "api" })
      );
      if (!config.apiKey) throw new Error("隔离测试 profile 尚未配置聊天API密钥");
      const request = this.diagnosticPayloadSummary(config, messages);
      if (Number(request.imageCount || 0) !== 1) {
        throw new Error("图片请求内容不符合预期");
      }
      const startedAt = Date.now();
      const response = await this.llm.complete(messages, {
        purpose: "chat",
        engine: "api",
        aiMode: "api",
        stream: false,
        temperature: 0,
        timeout: 90000
      });
      const text = String(response?.text || "").trim();
      return {
        provider: String(config.provider || ""),
        model: String(config.model || ""),
        baseURL: String(config.baseURL || ""),
        apiKeyPresent: true,
        image: {
          fileName: imageName,
          mimeType: "image/png",
          byteLength: bytes.length,
          fingerprint: U.hashString(dataURL)
        },
        request,
        response: {
          text,
          model: String(response?.model || ""),
          elapsedMs: Date.now() - startedAt
        },
        expectedToken,
        passed: text.toUpperCase().includes(expectedToken.toUpperCase())
      };
    }

    async runDocumentMultimodalProbe(command) {
      const requestedDocumentID = String(command.documentID || "");
      const documentDirectories = await this.storage.list(this.storage.documentsRoot);
      const firstDocumentDirectory = documentDirectories[0] || "";
      const documentID = requestedDocumentID || (
        firstDocumentDirectory ? PathUtils.filename(firstDocumentDirectory) : ""
      );
      if (!documentID) throw new Error("隔离测试库没有可供检查的文献数据");
      const question = (
        "Automated document-image transport check. Inspect the first real image embedded in the supplied paper, not its Markdown placeholder or caption. " +
        "Return only a comma-separated subset of these exact English labels that are visibly present in that first image: " +
        "MOON, LIGHTNING, RETINA, X-RAY, RECLINING PERSON."
      );
      const content = await this.chat.currentDocumentMessageParts(documentID, question, null, {});
      const imageCount = (Array.isArray(content) ? content : [])
        .filter(part => part?.type === "image_url" && String(part?.image_url?.url || "").startsWith("data:image/"))
        .length;
      const transportText = (Array.isArray(content) ? content : [])
        .filter(part => part?.type === "text")
        .map(part => String(part.text || ""))
        .join("");
      const readFailures = (transportText.match(/\[提示：读取图片失败/g) || []).length;
      if (!imageCount || readFailures) {
        throw new Error(`文献图片传输构建失败：imageCount=${imageCount}, readFailures=${readFailures}`);
      }
      const messages = [{ role: "user", content }];
      const config = await this.llm.ensureConfiguredModel(
        this.llm.resolveConfig({ purpose: "chat", engine: "api", aiMode: "api" })
      );
      if (!config.apiKey) throw new Error("隔离测试 profile 尚未配置聊天API密钥");
      const request = this.diagnosticPayloadSummary(config, messages);
      const startedAt = Date.now();
      const stream = command.stream === true;
      let streamedText = "";
      let streamedReasoning = "";
      let textDeltaCount = 0;
      let reasoningDeltaCount = 0;
      const response = await this.llm.complete(messages, {
        purpose: "chat",
        engine: "api",
        aiMode: "api",
        stream,
        temperature: 0,
        timeout: 120000,
        onText: delta => {
          streamedText += String(delta || "");
          textDeltaCount += 1;
        },
        onReasoning: delta => {
          streamedReasoning += String(delta || "");
          reasoningDeltaCount += 1;
        }
      });
      const text = String(response?.text || "").trim();
      const normalized = text.toUpperCase();
      const expectedLabels = ["MOON", "LIGHTNING", "RETINA", "X-RAY", "RECLINING PERSON"];
      const matchedLabels = expectedLabels.filter(label => normalized.includes(label));
      return {
        documentID,
        provider: String(config.provider || ""),
        model: String(config.model || ""),
        imageCount,
        readFailures,
        stream,
        request,
        response: {
          text,
          streamedText: streamedText.trim(),
          streamedReasoning: streamedReasoning.trim(),
          textDeltaCount,
          reasoningDeltaCount,
          model: String(response?.model || ""),
          elapsedMs: Date.now() - startedAt
        },
        matchedLabels,
        passed: Number(request.imageCount || 0) === imageCount && matchedLabels.length >= 3
      };
    }

    async runChatRoundtripProbe(command) {
      const requestedDocumentID = String(command.documentID || "");
      const documentDirectories = await this.storage.list(this.storage.documentsRoot);
      const firstDocumentDirectory = documentDirectories[0] || "";
      const documentID = requestedDocumentID || (
        firstDocumentDirectory ? PathUtils.filename(firstDocumentDirectory) : ""
      );
      if (!documentID) throw new Error("隔离测试库没有可供检查的文献数据");
      const sessionID = this.chat.documentSessionID();
      const sessionPath = this.chat.sessionPath(documentID, sessionID);
      const hadSession = await this.storage.exists(sessionPath);
      const originalSession = hadSession ? await this.storage.readText(sessionPath, "") : "";
      const events = [];
      const startedAt = Date.now();
      try {
        const result = await this.chat.send(
          documentID,
          sessionID,
          "请只回复“PDF引用链路正常”。",
          {
            contextMode: "source",
            responseLanguage: "简体中文",
            referenceQuotes: [{
              type: "text",
              text: "This is an automated native Zotero PDF selection transport check.",
              title: "Zotero PDF选文",
              origin: "zotero-reader",
              readerMode: "zotero-reader",
              pane: "source",
              page: 1,
              nativePageIndex: 0
            }],
            images: [],
            documents: [],
            documentOptions: {
              imageMode: "full_with_images",
              compressImages: true,
              sequentialImages: true
            }
          },
          event => {
            events.push({
              type: String(event?.type || ""),
              deltaChars: String(event?.delta || "").length,
              message: String(event?.message || "").slice(0, 240)
            });
          },
          null
        );
        const text = String(result?.message?.content || "").trim();
        return {
          documentID,
          elapsedMs: Date.now() - startedAt,
          responseText: text,
          eventCount: events.length,
          eventTypes: events.map(event => event.type),
          events,
          passed: text.includes("PDF引用链路正常")
        };
      }
      finally {
        if (hadSession) await this.storage.writeText(sessionPath, originalSession);
        else await this.storage.remove(sessionPath, false);
      }
    }

    diagnosticUsage(usage) {
      const source = usage && typeof usage === "object" ? usage : {};
      const prompt = source.prompt_tokens_details && typeof source.prompt_tokens_details === "object"
        ? source.prompt_tokens_details : {};
      const completion = source.completion_tokens_details && typeof source.completion_tokens_details === "object"
        ? source.completion_tokens_details : {};
      const number = value => Number.isFinite(Number(value)) ? Number(value) : 0;
      return {
        promptTokens: number(source.prompt_tokens),
        completionTokens: number(source.completion_tokens),
        totalTokens: number(source.total_tokens),
        reasoningTokens: number(completion.reasoning_tokens),
        cachedTokens: number(prompt.cached_tokens ?? source.cached_input_tokens ?? source.prompt_cache_hit_tokens),
        cacheWriteTokens: number(prompt.cache_write_tokens ?? source.cache_write_tokens),
        promptCacheHitTokens: number(source.prompt_cache_hit_tokens),
        promptCacheMissTokens: number(source.prompt_cache_miss_tokens),
        cacheDiscount: number(source.cache_discount)
      };
    }

    diagnosticError(error) {
      const normalized = U.normalizeError(error);
      return {
        name: String(normalized?.name || "Error"),
        message: String(normalized?.message || "请求失败")
          .replace(/(?:api[_ -]?key|authorization|bearer)\s*[:=]\s*[^\s,;]+/ig, "$1=[已隐藏]")
          .replace(/[A-Za-z]:\\[^\r\n]+/g, "[本地路径已隐藏]")
          .slice(0, 500)
      };
    }

    async runProviderCacheProbe(command) {
      const requestedDocumentID = String(command.documentID || "1-5YJXBVAU");
      if (!await this.storage.exists(this.storage.path(requestedDocumentID, "full.cleaned.md"))) {
        throw new Error(`找不到用于缓存检查的论文正文：${requestedDocumentID}`);
      }
      const chatSettings = this.llm.getStoredSettings("chat");
      const translationSettings = this.llm.getStoredSettings("translation");
      const profiles = new Map();
      const requestedProviders = new Set((Array.isArray(command.providers) ? command.providers : [])
        .map(value => U.providerSpec(String(value || "")).id).filter(Boolean));
      for (const settings of [chatSettings, translationSettings]) {
        for (const [providerKey, profile] of Object.entries(settings.providerProfiles || {})) {
          const provider = U.providerSpec(providerKey).id;
          const model = String(profile?.model || "").trim();
          if (!provider || !model || profiles.has(provider)) continue;
          profiles.set(provider, { provider, model, baseURL: String(profile?.baseURL || "").trim() });
        }
        if (settings.provider && settings.model && !profiles.has(settings.provider)) {
          profiles.set(settings.provider, {
            provider: settings.provider,
            model: String(settings.model),
            baseURL: String(settings.baseURL || "")
          });
        }
      }
      const system = (
        "You are the document assistant embedded in Zotero. Answer only from the supplied paper. " +
        "Be concise, preserve scientific terminology and units, and answer in Simplified Chinese."
      );
      const paperParts = await this.chat.currentDocumentMessageParts(
        requestedDocumentID,
        "",
        null,
        { imageMode: "full_no_images", compressImages: true, sequentialImages: true }
      );
      if (!Array.isArray(paperParts) || !paperParts.length) throw new Error("论文正文未准备好");
      // This text-model probe follows ChatService's non-multimodal fallback:
      // preserve the exact document text and cache order, omit image payloads.
      const paperTextParts = paperParts.filter(part => part?.type === "text");
      const questions = ["请提炼本文要点。", "测试api连通性", "缓存命中测试"];
      const results = [];
      for (const profile of profiles.values()) {
        if (requestedProviders.size && !requestedProviders.has(profile.provider)) continue;
        const base = {
          purpose: "chat",
          engine: "api",
          aiMode: "api",
          provider: profile.provider,
          baseURL: profile.baseURL,
          model: profile.model,
          temperature: 0,
          stream: true,
          maxTokens: Math.max(16, Math.min(1024, Number(command.maxTokens) || 64)),
          timeout: 120000,
          // A fresh key makes turn 1 a genuine cold start; turns 2 and 3
          // remain sticky within this one probe run.
          promptCacheKey: `ltm-${U.hashString([
            String(command.id || U.randomID("run")), requestedDocumentID, profile.provider, profile.model
          ].join("|"))}`
        };
        const item = {
          provider: profile.provider,
          model: profile.model,
          baseURL: profile.baseURL.replace(/^https?:\/\/([^/]+).*$/i, "$1"),
          apiKeyPresent: this.secrets.has(this.secrets.llmKeyName(profile.provider)),
          smallRequest: null,
          paperRequests: []
        };
        if (!item.apiKeyPresent) {
          item.skipped = "未保存该服务商的API密钥";
          results.push(item);
          continue;
        }
        try {
          const small = await this.llm.complete([
            { role: "system", content: "Reply with exactly OK." },
            { role: "user", content: "ping" }
          ], base);
          item.smallRequest = {
            ok: true,
            model: String(small?.model || profile.model),
            usage: this.diagnosticUsage(small?.usage),
            responseChars: String(small?.text || "").trim().length
          };
        }
        catch (error) {
          item.smallRequest = { ok: false, error: this.diagnosticError(error) };
          results.push(item);
          continue;
        }
        const messages = [{ role: "system", content: system }, {
          role: "user",
          content: [...paperTextParts, { type: "text", text: `\n\n===== 用户问题 =====\n${questions[0]}` }]
        }];
        for (let index = 0; index < questions.length; index++) {
          if (index > 0) messages.push({ role: "user", content: questions[index] });
          const startedAt = Date.now();
          try {
            const response = await this.llm.complete(messages, base);
            const answer = String(response?.text || "").trim();
            item.paperRequests.push({
              turn: index + 1,
              request: questions[index],
              ok: true,
              model: String(response?.model || profile.model),
              elapsedMs: Date.now() - startedAt,
              responseChars: answer.length,
              usage: this.diagnosticUsage(response?.usage)
            });
            messages.push({ role: "assistant", content: answer || "[模型未返回正文]" });
          }
          catch (error) {
            item.paperRequests.push({
              turn: index + 1,
              request: questions[index],
              ok: false,
              elapsedMs: Date.now() - startedAt,
              error: this.diagnosticError(error)
            });
            break;
          }
        }
        results.push(item);
      }
      return {
        documentID: requestedDocumentID,
        paperTitle: "Spontaneous Raman Scattering from Shocked Water",
        requestMode: "真实论文AI上下文；全文无图；同一服务商/模型连续对话；固定会话缓存键",
        results
      };
    }

    activeMainWindow() {
      // Zotero 11的getMainWindow可能跳过只有阅读器的前台窗口。
      return Services.wm.getMostRecentWindow("navigator:browser") || Zotero.getMainWindow?.();
    }

    addToAllWindows() {
      const enumerator = Services.wm.getEnumerator("navigator:browser");
      while (enumerator.hasMoreElements()) this.addToWindow(enumerator.getNext());
    }

    detachWindowItemBindings(win, state) {
      if (!state) return;
      try { state.observer?.disconnect?.(); } catch (_) {}
      state.observer = null;
      try {
        if (state.itemMenu && state.itemMenuRefresh) {
          state.itemMenu.removeEventListener("popupshowing", state.itemMenuRefresh);
        }
      }
      catch (_) {}
      try { state.menuItem?.remove?.(); } catch (_) {}
      try { state.batchMenuItem?.remove?.(); } catch (_) {}
      try {
        if (state.collectionMenu && state.collectionMenuRefresh) {
          state.collectionMenu.removeEventListener("popupshowing", state.collectionMenuRefresh);
        }
      }
      catch (_) {}
      try { state.collectionBatchMenuItem?.remove?.(); } catch (_) {}
      try {
        if (state.onDblClick) {
          win.document.removeEventListener("dblclick", state.onDblClick, true);
        }
      }
      catch (_) {}
      state.itemMenu = null;
      state.itemMenuRefresh = null;
      state.menuItem = null;
      state.batchMenuItem = null;
      state.collectionMenu = null;
      state.collectionMenuRefresh = null;
      state.collectionBatchMenuItem = null;
      state.onDblClick = null;
      state.ensureScheduled = false;
      if (this.windowBindings.get(win) === state) this.windowBindings.delete(win);
    }

    bindWindowItemInteractions(win) {
      if (!win?.document) return;
      let state = this.windowBindings.get(win);
      if (state) {
        state.ensure?.();
        return;
      }
      state = {
        itemMenu: null,
        itemMenuRefresh: null,
        menuItem: null,
        batchMenuItem: null,
        collectionMenu: null,
        collectionMenuRefresh: null,
        collectionBatchMenuItem: null,
        onDblClick: null,
        observer: null,
        ensureScheduled: false,
        ensure: null
      };
      this.windowBindings.set(win, state);

      const schedule = () => {
        if (state.ensureScheduled || this.windowBindings.get(win) !== state || !this.windows.has(win)) return;
        state.ensureScheduled = true;
        const timer = win.setTimeout || global.setTimeout;
        timer(() => {
          state.ensureScheduled = false;
          if (this.windowBindings.get(win) === state && this.windows.has(win)) state.ensure?.();
        }, 0);
      };

      const ensure = () => {
        if (this.windowBindings.get(win) !== state || !this.windows.has(win)) return;
        const doc = win.document;
        const itemMenu = doc.getElementById("zotero-itemmenu");
        if (itemMenu !== state.itemMenu) {
          if (state.itemMenu && state.itemMenuRefresh) {
            try { state.itemMenu.removeEventListener("popupshowing", state.itemMenuRefresh); } catch (_) {}
          }
          try { state.menuItem?.remove?.(); } catch (_) {}
          try { state.batchMenuItem?.remove?.(); } catch (_) {}
          state.itemMenu = itemMenu || null;
          state.itemMenuRefresh = null;
          state.menuItem = null;
          state.batchMenuItem = null;
        }

        // 兼容旧版本已注入的 CAJ 菜单项，确保更新后不再残留。
        try { itemMenu?.querySelector('[id="litmtrans-convert-caj-menuitem"]')?.remove?.(); } catch (_) {}

        const menuBindingsStale = itemMenu && state.itemMenu === itemMenu
          && (!state.menuItem || state.menuItem.parentNode !== itemMenu
            || !state.batchMenuItem || state.batchMenuItem.parentNode !== itemMenu);
        if (menuBindingsStale) {
          try {
            if (state.itemMenuRefresh) itemMenu.removeEventListener("popupshowing", state.itemMenuRefresh);
          }
          catch (_) {}
          try { state.menuItem?.remove?.(); } catch (_) {}
          try { state.batchMenuItem?.remove?.(); } catch (_) {}
          state.itemMenuRefresh = null;
          state.menuItem = null;
          state.batchMenuItem = null;
        }

        if (itemMenu && !state.menuItem) {
          const menuItem = itemMenu.querySelector('[id="litmtrans-item-menuitem"]') || doc.createXULElement("menuitem");
          menuItem.id = "litmtrans-item-menuitem";
          menuItem.setAttribute("label", localize("用LitMtrans打开", "Open with LitMtrans"));
          menuItem.setAttribute("class", "menuitem-iconic");
          menuItem.setAttribute("image", this.rootURI + "assets/icon.ico");
          if (!menuItem._litmtransCommandAttached) {
            menuItem.addEventListener("command", () => this.openFromCurrentSelection(win));
            menuItem._litmtransCommandAttached = true;
          }
          if (!menuItem.parentNode) itemMenu.appendChild(menuItem);

          const batchMenuItem = itemMenu.querySelector('[id="litmtrans-batch-translate-menuitem"]') || doc.createXULElement("menuitem");
          batchMenuItem.id = "litmtrans-batch-translate-menuitem";
          batchMenuItem.setAttribute("label", localize("批量翻译…", "Batch Translate…"));
          batchMenuItem.setAttribute("class", "menuitem-iconic");
          batchMenuItem.setAttribute("image", this.rootURI + "assets/icon.ico");
          if (!batchMenuItem._litmtransCommandAttached) {
            batchMenuItem.addEventListener("command", () => this.openBatchFromSelection(win));
            batchMenuItem._litmtransCommandAttached = true;
          }
          if (!batchMenuItem.parentNode) itemMenu.appendChild(batchMenuItem);

          const refresh = () => {
            try {
              const selected = win.ZoteroPane?.getSelectedItems?.() || [];
              const candidates = selected.filter(item => this.itemCouldHaveAttachment(item));
              menuItem.hidden = candidates.length === 0;
              if (this.batchState?.running) {
                const done = this.batchState.completed + this.batchState.skipped + this.batchState.failed;
                batchMenuItem.hidden = false;
                batchMenuItem.setAttribute("label", localize(
                  `查看批量翻译进度（${done}/${this.batchState.total}）…`,
                  `Batch Translation Progress (${done}/${this.batchState.total})…`
                ));
              }
              else {
                batchMenuItem.hidden = candidates.length === 0;
                batchMenuItem.setAttribute("label", candidates.length > 1
                  ? localize(`批量翻译（${candidates.length}篇）…`, `Batch Translate (${candidates.length})…`)
                  : localize("批量翻译…", "Batch Translate…"));
              }
            }
            catch (error) {
              // 菜单刷新失败不能中断 Zotero 原生菜单。
              menuItem.hidden = true;
              batchMenuItem.hidden = true;
              this.log(`Item menu refresh error: ${error}`);
            }
          };
          state.menuItem = menuItem;
          state.batchMenuItem = batchMenuItem;
          state.itemMenuRefresh = refresh;
          itemMenu.addEventListener("popupshowing", refresh);
        }

        const collectionMenu = doc.getElementById("zotero-collectionmenu");
        if (state.collectionMenu !== collectionMenu) {
          if (state.collectionMenu && state.collectionMenuRefresh) {
            try { state.collectionMenu.removeEventListener("popupshowing", state.collectionMenuRefresh); } catch (_) {}
          }
          try { state.collectionBatchMenuItem?.remove?.(); } catch (_) {}
          state.collectionMenu = collectionMenu || null;
          state.collectionMenuRefresh = null;
          state.collectionBatchMenuItem = null;
        }
        const collectionStale = collectionMenu && state.collectionMenu === collectionMenu
          && (!state.collectionBatchMenuItem || state.collectionBatchMenuItem.parentNode !== collectionMenu);
        if (collectionStale) {
          try {
            if (state.collectionMenuRefresh) collectionMenu.removeEventListener("popupshowing", state.collectionMenuRefresh);
          }
          catch (_) {}
          try { state.collectionBatchMenuItem?.remove?.(); } catch (_) {}
          state.collectionMenuRefresh = null;
          state.collectionBatchMenuItem = null;
        }
        if (collectionMenu && !state.collectionBatchMenuItem) {
          const collectionItem = collectionMenu.querySelector('[id="litmtrans-collection-batch-translate-menuitem"]') || doc.createXULElement("menuitem");
          collectionItem.id = "litmtrans-collection-batch-translate-menuitem";
          collectionItem.setAttribute("label", localize("批量翻译此分类…", "Batch Translate Collection…"));
          collectionItem.setAttribute("class", "menuitem-iconic");
          collectionItem.setAttribute("image", this.rootURI + "assets/icon.ico");
          if (!collectionItem._litmtransCommandAttached) {
            collectionItem.addEventListener("command", () => this.openBatchFromCollection(win));
            collectionItem._litmtransCommandAttached = true;
          }
          if (!collectionItem.parentNode) collectionMenu.appendChild(collectionItem);

          const refreshCollection = () => {
            try {
              const collection = win.ZoteroPane?.getSelectedCollection?.() || null;
              if (this.batchState?.running) {
                const done = this.batchState.completed + this.batchState.skipped + this.batchState.failed;
                collectionItem.hidden = false;
                collectionItem.setAttribute("label", localize(
                  `查看批量翻译进度（${done}/${this.batchState.total}）…`,
                  `Batch Translation Progress (${done}/${this.batchState.total})…`
                ));
              }
              else {
                collectionItem.hidden = !collection;
                collectionItem.setAttribute("label", localize("批量翻译此分类…", "Batch Translate Collection…"));
              }
            }
            catch (error) {
              collectionItem.hidden = true;
              this.log(`Collection menu refresh error: ${error}`);
            }
          };
          state.collectionBatchMenuItem = collectionItem;
          state.collectionMenuRefresh = refreshCollection;
          collectionMenu.addEventListener("popupshowing", refreshCollection);
        }
      };
      // Zotero 11会为每个文库标签创建带独立ID的条目树。
      state.onDblClick = async event => {
        if (event.button !== 0 || !event.target.closest?.("#zotero-items-tree, .zotero-items-tree")) return;
        try {
          // 未配置时每次询问；已有用户选择仍由首选项中的值决定。
          const action = U.getPref("cajDoubleClickAction", "ask");
          if (action === "default" || action === "external") return;
          const selected = win.ZoteroPane?.getSelectedItems?.() || [];
          if (selected.length !== 1) return;
          const cajAttachment = this.getCAJAttachment(selected[0]);
          if (!cajAttachment) return;

          if (action === "litmtrans") {
            event.preventDefault();
            event.stopPropagation();
            await this.openFromCurrentSelection(win);
            return;
          }

          if (action === "ask") {
            const prompts = Services.prompt;
            const checkState = { value: false };
            const flags = (prompts.BUTTON_POS_0 * prompts.BUTTON_TITLE_IS_STRING) +
                          (prompts.BUTTON_POS_1 * prompts.BUTTON_TITLE_IS_STRING);
            const button0Title = localize("使用 LitMTrans 打开", "Open in LitMTrans");
            const button1Title = localize("默认 / 外部或其他插件处理", "Default / Other Plugins");
            const checkMsg = localize("记住我的选择，不再提示", "Remember my choice and do not ask again");
            const dialogTitle = localize("打开 CAJ 文献", "Open CAJ Document");
            const dialogText = localize("检测到此文献为 CAJ 格式。您希望如何打开？", "This item is a CAJ document. How would you like to open it?");
            const buttonPressed = prompts.confirmEx(win, dialogTitle, dialogText, flags, button0Title, button1Title, null, checkMsg, checkState);
            if (checkState.value) U.setPref("cajDoubleClickAction", buttonPressed === 0 ? "litmtrans" : "default");
            if (buttonPressed !== 1) {
              event.preventDefault();
              event.stopPropagation();
            }
            if (buttonPressed === 0) {
              event.stopPropagation();
              await this.openFromCurrentSelection(win);
            }
          }
        }
        catch (error) { this.log(`Double click handler error: ${error}`); }
      };
      win.document.addEventListener("dblclick", state.onDblClick, true);
      state.ensure = ensure;

      try {
        const Observer = win.MutationObserver || global.MutationObserver;
        if (Observer && win.document.documentElement) {
          state.observer = new Observer(schedule);
          state.observer.observe(win.document.documentElement, { childList: true, subtree: true });
        }
      }
      catch (error) { this.log(`Unable to observe Zotero item pane: ${error}`); }
      ensure();
    }

    ensureWindowLocalization(win) {
      try {
        win?.MozXULElement?.insertFTLIfNeeded?.("litmtrans.ftl");
      }
      catch (error) {
        this.log(`Unable to register Fluent resource: ${error}`);
      }
    }

    addToWindow(win) {
      if (!win) return;
      // Preference panes execute in a separate window/sandbox. Expose the
      // controller explicitly on every main Zotero window so they can use the
      // same authoritative settings service rather than an empty local copy.
      try { win.LitMTransController = this; }
      catch (_) {}
      if (this.windows.has(win)) return;
      this.ensureWindowLocalization(win);
      this.windows.add(win);
      const doc = win.document;
      try {
        const toolsPopup = doc.getElementById("menu_ToolsPopup") || doc.getElementById("menu_toolsPopup");
        if (toolsPopup && !doc.getElementById("litmtrans-tools-menuitem")) {
          const item = doc.createXULElement("menuitem");
          item.id = "litmtrans-tools-menuitem";
          item.setAttribute("label", localize("打开LitMTrans", "Open LitMTrans"));
          item.setAttribute("class", "menuitem-iconic");
          item.setAttribute("image", this.rootURI + "assets/icon.ico");
          item.addEventListener("command", () => this.openFromCurrentSelection(win));
          toolsPopup.appendChild(item);
          const recent = doc.createXULElement("menuitem");
          recent.id = "litmtrans-batch-recent";
          recent.hidden = true;
          recent.addEventListener("command", () => this.openBatchTranslateDialog(win));
          toolsPopup.appendChild(recent);
        }
        if (this.batchState) this.updateBatchIndicator(win);
      }
      catch (error) { Zotero.logError(error); }

      this.bindWindowItemInteractions(win);
      // Handle a successful check that finished before this window existed.
      this.showAvailableUpdateNotice(win);
    }

    removeFromWindow(win) {
      if (!win) return;
      try { if (win.LitMTransController === this) delete win.LitMTransController; }
      catch (_) {}
      this.windows.delete(win);
      if (this.batchIndicatorWindow === win) {
        this.batchIndicatorWindow = this.batchState?.running ? this.windows.values().next().value : null;
        if (this.batchIndicatorWindow) this.updateBatchIndicator(this.batchIndicatorWindow);
      }
      if (this.updateNoticeWindow === win) this.closeUpdateNotice();
      const doc = win.document;
      try { doc.getElementById("litmtrans-tools-menuitem")?.remove(); } catch (_) {}
      try { doc.documentElement?.removeAttribute("data-litmtrans-focus-chrome"); } catch (_) {}
      try { doc.getElementById("litmtrans-focus-chrome-style")?.remove(); } catch (_) {}
      doc.getElementById("litmtrans-batch-recent")?.remove();
      doc.getElementById("litmtrans-batch-indicator")?.remove();
      try { doc.querySelector('link[href="litmtrans.ftl"]')?.remove(); } catch (_) {}
      try {
        const state = this.windowBindings.get(win);
        this.detachWindowItemBindings(win, state);
      }
      catch (_) {}
      try {
        const item = doc.getElementById("litmtrans-item-menuitem");
        if (item?._litmtransRefresh) doc.getElementById("zotero-itemmenu")?.removeEventListener("popupshowing", item._litmtransRefresh);
        item?.remove();
      }
      catch (_) {}
      try { doc.getElementById("litmtrans-batch-translate-menuitem")?.remove(); } catch (_) {}
      try { doc.getElementById("litmtrans-collection-batch-translate-menuitem")?.remove(); } catch (_) {}
      try {
        const convertItem = doc.getElementById("litmtrans-convert-caj-menuitem");
        convertItem?.remove();
      }
      catch (_) {}
      for (const [tabID, runtime] of [...this.tabs]) {
        if (runtime.window === win) this.cleanupTab(tabID);
      }
    }

    hasCAJAttachment(item) {
      if (!item) return false;
      try {
        if (item.isAttachment?.()) {
          const fn = item.attachmentFilename || item.getFilePath?.() || "";
          return LitMTrans.CAJConverter?.isCAJExtension(fn);
        }
        const ids = item.getAttachments?.() || [];
        for (const id of ids) {
          const att = Zotero.Items.get(id);
          if (att) {
            const fn = att.attachmentFilename || att.getFilePath?.() || "";
            if (LitMTrans.CAJConverter?.isCAJExtension(fn)) return true;
          }
        }
        return false;
      }
      catch (_) { return false; }
    }

    getCAJAttachment(item) {
      if (!item) return null;
      try {
        if (item.isAttachment?.()) {
          const fn = item.attachmentFilename || item.getFilePath?.() || "";
          if (LitMTrans.CAJConverter?.isCAJExtension(fn)) return item;
          const title = String(item.getField?.("title") || "");
          if (!title.includes("（LitMTrans）")) return null;
          item = item.parentID ? Zotero.Items.get(item.parentID) : null;
          if (!item) return null;
        }
        const ids = item.getAttachments?.() || [];
        for (const id of ids) {
          const att = Zotero.Items.get(id);
          if (att) {
            const fn = att.attachmentFilename || att.getFilePath?.() || "";
            if (LitMTrans.CAJConverter?.isCAJExtension(fn)) return att;
          }
        }
        return null;
      }
      catch (_) { return null; }
    }

    async findCAJSourceAttachmentForGeneratedPDF(item) {
      if (!item?.isAttachment?.()
        || String(item.attachmentContentType || "").toLowerCase() !== "application/pdf") return null;
      const attachmentID = Number(item.id || 0);
      if (!attachmentID) return null;
      try {
        const parent = item.parentID ? Zotero.Items.get(item.parentID) : null;
        if (parent && !this.getCAJAttachment(parent)) return null;
        for (const directory of await this.storage.list(this.storage.documentsRoot)) {
          const sourceMeta = await this.storage.readJSON(
            PathUtils.join(directory, "caj-source", "source.meta.json"),
            null
          );
          if (Number(sourceMeta?.generatedAttachmentID || 0) !== attachmentID
            && Number(sourceMeta?.exportAttachmentID || 0) !== attachmentID) continue;
          const documentID = PathUtils.filename(directory);
          const source = this.storage.resolveDocumentItem(
            documentID,
            await this.storage.getDocumentMeta(documentID)
          );
          if (source && this.hasCAJAttachment(source)) return source;
        }
      }
      catch (_) {}
      return null;
    }

    async createCAJPreview(context, frame) {
      // Reader 的正常数据通道使用 zotero://attachment/... URL。把百 MB 级
      // Uint8Array 跨进程 clone 给 reader.html 会同时占用多份内存，HN 文献
      // 因此很容易在 PDF.js 尚未启动前就空白。将缓存文件注册为链接附件，
      // 让 Zotero 10 自己按文件路径加载，工作台仍然保留原 CAJ 的文档 ID。
      const readerAttachment = await this.ensureCAJReaderAttachment(context.attachment, context.filePath);
      return Zotero.Reader.openPreview(readerAttachment.id, frame);
    }

    normalizeCAJBytes(value) {
      // IOUtils may return a typed array from a privileged compartment;
      // pdf-lib validates the typed-array constructor from its own realm.
      return value instanceof global.Uint8Array
        ? value
        : global.Uint8Array.from(value || []);
    }

    async validateCachedCAJPDF(pdfPath) {
      const stat = await this.storage.stat(pdfPath);
      if (!stat || Number(stat.size || 0) < 32) throw new Error("缓存 PDF 文件不完整");
      const bytes = this.normalizeCAJBytes(await this.storage.readBytes(pdfPath));
      if (bytes[0] !== 0x25 || bytes[1] !== 0x50 || bytes[2] !== 0x44 || bytes[3] !== 0x46) {
        throw new Error("缓存文件不是有效 PDF");
      }
      const parsed = await PDFLib.PDFDocument.load(bytes, {
        throwOnInvalidObject: true,
        updateMetadata: false
      });
      const pageCount = parsed.getPageCount();
      if (!pageCount) throw new Error("缓存 PDF 没有可用页面");
      return { pageCount, size: Number(stat.size || bytes.length) };
    }

    normalizeCAJPath(value) {
      const path = String(value || "").replace(/[\\/]+/g, "/").replace(/\/+$/, "");
      return Zotero.isWin ? path.toLowerCase() : path;
    }

    async findCAJReaderAttachment(attachment, pdfPath, meta = {}) {
      const candidateIDs = [];
      const rememberedID = Number(meta?.generatedAttachmentID || 0);
      if (rememberedID > 0) candidateIDs.push(rememberedID);
      const parent = attachment.parentID ? Zotero.Items.get(attachment.parentID) : null;
      for (const id of parent?.getAttachments?.() || []) candidateIDs.push(id);
      const targetPath = this.normalizeCAJPath(pdfPath);
      const seen = new Set();
      for (const id of candidateIDs) {
        const candidateID = Number(id);
        if (!candidateID || seen.has(candidateID) || candidateID === Number(attachment.id)) continue;
        seen.add(candidateID);
        const candidate = Zotero.Items.get(candidateID);
        if (!candidate || candidate.deleted) continue;
        if (candidate.libraryID !== attachment.libraryID) continue;
        if (String(candidate.attachmentContentType || "").toLowerCase() !== "application/pdf") continue;
        try {
          const candidatePath = await candidate.getFilePathAsync?.() || candidate.getFilePath?.();
          const importedCache = candidateID === rememberedID
            && candidate.key === meta.generatedAttachmentKey
            && meta.readerAttachmentMode === "imported-cache"
            && meta.readerIdentity === meta.identity
            && meta.readerVersion === meta.version;
          if (!importedCache && this.normalizeCAJPath(candidatePath) !== targetPath) continue;
          if (!(await this.storage.exists(candidatePath))) continue;
          return candidate;
        }
        catch (_) {}
      }
      return null;
    }

    async removeCAJReaderAttachment(documentID, options = {}) {
      const metaPath = this.storage.path(documentID, "caj-source", "source.meta.json");
      const meta = await this.storage.readJSON(metaPath, null);
      const generatedID = Number(meta?.generatedAttachmentID || 0);
      if (!generatedID) return { removed: false, stale: false };

      let attachment = null;
      try { attachment = await Zotero.Items.getAsync?.(generatedID); }
      catch (_) {}
      if (!attachment) {
        try { attachment = Zotero.Items.get(generatedID); }
        catch (_) {}
      }
      if (!attachment || attachment.deleted) return { removed: false, stale: true };

      const mode = String(meta?.readerAttachmentMode || "");
      const title = String(attachment.getField?.("title") || "");
      const source = this.storage.parseDocumentID(documentID);
      const isGenerated = (['linked-cache', 'imported-cache'].includes(mode) || title.includes("（LitMTrans）"))
        && String(attachment.attachmentContentType || "").toLowerCase() === "application/pdf"
        && (!source || attachment.libraryID === source.libraryID)
        && (!meta.generatedAttachmentKey || attachment.key === meta.generatedAttachmentKey)
        && Number(attachment.id) === generatedID;
      if (!isGenerated) {
        if (options.required) throw new Error("CAJ 阅读附件关联信息异常，已停止清理以避免误删 Zotero 附件");
        return { removed: false, stale: false };
      }
      if (typeof Zotero.Items.trashTx !== "function") {
        if (options.required) throw new Error("当前 Zotero 无法安全移除 CAJ 自动阅读附件，已保留缓存");
        return { removed: false, stale: false };
      }
      await Zotero.Items.trashTx(generatedID);
      return { removed: true, attachmentID: generatedID, mode };
    }

    async ensureCAJReaderAttachment(attachment, pdfPath = null) {
      this._cajReaderAttachments ||= new Map();
      const key = this.storage.documentID(attachment);
      if (this._cajReaderAttachments.has(key)) return this._cajReaderAttachments.get(key);
      const task = (async () => {
        const path = pdfPath || await this.cachedPDFForCAJ(attachment);
        const metaPath = this.storage.path(attachment, "caj-source", "source.meta.json");
        const meta = await this.storage.readJSON(metaPath) || {};
        const existing = await this.findCAJReaderAttachment(attachment, path, meta);
        if (existing) {
          const linkedMode = existing.attachmentLinkMode === Zotero.Attachments?.LINK_MODE_LINKED_FILE
            ? "linked-cache"
            : "imported-cache";
          const sourceFileName = String(meta.sourceFileName || attachment.attachmentFilename || "document.caj");
          if (Number(meta.generatedAttachmentID) !== Number(existing.id)
            || meta.readerAttachmentMode !== linkedMode
            || meta.sourceFileName !== sourceFileName) {
            await this.storage.writeJSON(metaPath, {
              ...meta,
              generatedAttachmentID: existing.id,
              generatedAttachmentKey: existing.key,
              readerAttachmentMode: linkedMode,
              sourceFileName
            });
          }
          return existing;
        }

        if (meta.readerAttachmentMode === "imported-cache" && meta.generatedAttachmentID) {
          await this.removeCAJReaderAttachment(key, { required: true });
        }

        const filename = String(attachment.attachmentFilename || "document.caj");
        const stem = U.safeStem(filename.replace(/\.caj$/i, "") || "document", 90);
        const title = `${stem}.pdf（LitMTrans）`;
        const options = {
          file: U.createLocalFile(path),
          title,
          contentType: "application/pdf",
          libraryID: attachment.libraryID
        };
        if (attachment.parentID) options.parentItemID = attachment.parentID;
        else options.collections = attachment.getCollections?.() || [];

        // 链接到稳定的插件缓存，避免再次复制大型 HN PDF；Zotero 10 的
        // Reader 对链接附件和导入附件使用同一 zotero://attachment 通道。
        const createLinked = Zotero.Attachments?.linkFromFile;
        let readerAttachment;
        let readerAttachmentMode = "imported-cache";
        if (typeof createLinked === "function") {
          try {
            readerAttachment = await createLinked.call(Zotero.Attachments, options);
            readerAttachmentMode = "linked-cache";
          }
          catch (error) {
            // 群组库不允许链接附件；此时只把缓存复制到 Zotero 存储，
            // 保证阅读功能仍可用，并把原因留在日志而不打断用户。
            Zotero.logError?.(error);
          }
        }
        if (!readerAttachment) readerAttachment = await Zotero.Attachments.importFromFile(options);
        readerAttachment.setField("title", title);
        await readerAttachment.saveTx();
        await this.storage.writeJSON(metaPath, {
          ...meta,
          generatedAttachmentID: readerAttachment.id,
          generatedAttachmentKey: readerAttachment.key,
          readerAttachmentMode,
          readerIdentity: meta.identity,
          readerVersion: meta.version,
          sourceFileName: String(meta.sourceFileName || attachment.attachmentFilename || "document.caj")
        });
        return readerAttachment;
      })();
      this._cajReaderAttachments.set(key, task);
      try { return await task; }
      finally { this._cajReaderAttachments.delete(key); }
    }

    async persistCAJDocumentMeta(attachment, sourceFileName, patch = {}) {
      await this.storage.setDocumentMeta(attachment, {
        documentID: this.storage.documentID(attachment),
        itemID: attachment.id,
        libraryID: attachment.libraryID,
        itemKey: attachment.key,
        parentItemID: attachment.parentID || null,
        parentItemKey: attachment.parentKey || "",
        sourceFileName,
        isCAJ: true,
        ...patch
      });
    }

    async cachedPDFForCAJ(attachment) {
      const sourcePath = await this.attachmentPath(attachment);
      const sourceFileName = String(attachment.attachmentFilename || PathUtils.filename(sourcePath) || "document.caj");
      const identity = await this.storage.sourceIdentity(attachment, sourcePath);
      const pdfPath = this.storage.path(attachment, "caj-source", "source.pdf");
      const metaPath = this.storage.path(attachment, "caj-source", "source.meta.json");
      const meta = await this.storage.readJSON(metaPath);
      const cachedStat = meta?.identity === identity && meta?.version === CAJ_CACHE_VERSION
        ? await this.storage.stat(pdfPath)
        : null;
      if (cachedStat && Number(cachedStat.size || 0) > 0) {
        if (meta.cacheValidated && Number(meta.pageCount) > 0
          && (!meta.outputBytes || Number(meta.outputBytes) === Number(cachedStat.size))) {
          if (meta.sourceFileName !== sourceFileName) {
            await this.storage.writeJSON(metaPath, { ...meta, sourceFileName });
          }
          await this.persistCAJDocumentMeta(attachment, sourceFileName, {
            sourceIdentity: identity,
            cajFormat: meta.format || "",
            cajPageCount: Number(meta.pageCount || 0),
            cajCacheValidated: true
          });
          return pdfPath;
        }
        try {
          const cached = await this.validateCachedCAJPDF(pdfPath);
          await this.storage.writeJSON(metaPath, {
            ...meta,
            cacheValidated: true,
            pageCount: cached.pageCount,
            outputBytes: cached.size,
            sourceFileName
          });
          await this.persistCAJDocumentMeta(attachment, sourceFileName, {
            sourceIdentity: identity,
            cajFormat: meta.format || "",
            cajPageCount: cached.pageCount,
            cajCacheValidated: true
          });
          return pdfPath;
        }
        catch (_) {
          // 旧版本可能在转换中断前写入了元数据；下面会原子地重建缓存。
        }
      }
      this._cajConversions ||= new Map();
      const key = this.storage.documentID(attachment);
      if (this._cajConversions.has(key)) return this._cajConversions.get(key);
      const task = (async () => {
        const progress = new Zotero.ProgressWindow({ closeOnClick: false });
        progress.changeHeadline("正在准备 CAJ");
        progress.show();
        const row = new progress.ItemProgress("attachment", sourceFileName);
        const stage = new progress.ItemProgress("", "正在读取文件");
        const started = Date.now();
        let message = "正在读取文件";
        const update = event => {
          message = event.message;
          stage.setText(`${message} · 已用 ${Math.floor((Date.now() - started) / 1000)} 秒`);
          if (event.total > 0) row.setProgress(Math.min(95, Math.round(event.completed / event.total * 90)));
        };
        const timer = setInterval(() => update({ message }), 1000);
        try {
          const result = await this.convertCAJInWorker(sourcePath, update);
          const normalizedPDF = result.pdf;
          const { pageCount, format } = result;
          update({ message: "正在保存 PDF" });
          await this.storage.ensureDir(PathUtils.parent(pdfPath));
          await IOUtils.write(pdfPath, normalizedPDF, { tmpPath: pdfPath + ".tmp" });
          await this.storage.writeJSON(metaPath, {
            ...(meta && typeof meta === "object" ? meta : {}),
            identity,
            version: CAJ_CACHE_VERSION,
            format,
            pageCount,
            outputBytes: normalizedPDF.byteLength || normalizedPDF.length || 0,
            cacheValidated: true,
            sourceFileName
          });
          await this.persistCAJDocumentMeta(attachment, sourceFileName, {
            sourceIdentity: identity,
            cajFormat: format,
            cajPageCount: pageCount,
            cajCacheValidated: true
          });
          row.setProgress(100);
          stage.setText(`已准备 ${pageCount} 页`);
          progress.startCloseTimer(1800);
          return pdfPath;
        }
        catch (error) {
          row.setError();
          stage.setText(`准备失败：${error?.message || error}`);
          progress.startCloseTimer(8000);
          throw error;
        }
        finally { clearInterval(timer); }
      })();
      this._cajConversions.set(key, task);
      try { return await task; }
      finally { this._cajConversions.delete(key); }
    }

    // HN/C8 格式交给随插件分发的 WebAssembly 转换模块（caj2pdf-core 编译产物，全平台可用）
    async convertWithNativeBackend(sourcePath, format) {
      return (await this.convertCAJInWorker(sourcePath)).pdf;
    }

    async convertCAJInWorker(sourcePath, onProgress = () => {}) {
      const previous = this._cajWorkerQueue || Promise.resolve();
      let release;
      this._cajWorkerQueue = new Promise(resolve => { release = resolve; });
      onProgress({ message: "等待转换" });
      try {
        await previous;
        if (this._cajShuttingDown) throw new Error("插件已停止");
        onProgress({ message: "正在读取文件" });
        const bytes = this.normalizeCAJBytes(await this.storage.readBytes(sourcePath));
        const format = LitMTrans.CAJConverter.detectFormat(bytes);
        const module = format === "HN" || format === "C8" ? await this.loadNativeCAJModule() : null;
        const font = format === "HN" || format === "C8" ? await this.loadNativeCAJFont() : null;
        if ((format === "HN" || format === "C8") && !module) {
          throw new Error(`CAJ 转换组件加载失败：${this._cajWasmError?.message || "请重启 Zotero 后重试"}`);
        }
        if ((format === "HN" || format === "C8") && !font?.bytes?.length) {
          throw new Error(`CAJ 文字渲染组件加载失败：${this._cajFontError?.message || "内置思源宋体读取失败，请重新安装插件"}`);
        }
        if (this._cajShuttingDown) throw new Error("插件已停止");
        const WorkerClass = global.ChromeWorker || Zotero.getMainWindow()?.ChromeWorker;
        if (!WorkerClass) throw new Error("当前 Zotero 无法启动 CAJ 后台转换线程");
        return await new Promise((resolve, reject) => {
          const worker = new WorkerClass("chrome://litmtrans/content/src/caj-worker.js");
          this._cajWorkerTasks ||= new Set();
          const finish = (error, result) => {
            worker.terminate();
            this._cajWorkerTasks.delete(cancel);
            if (error) reject(error);
            else resolve(result);
          };
          const cancel = () => finish(new Error("插件已停止"));
          this._cajWorkerTasks.add(cancel);
          worker.onmessage = ({ data }) => {
            if (data.type === "progress") onProgress(data);
            else if (data.type === "error") finish(new Error(data.message));
            else if (data.type === "result") finish(null, { ...data, pdf: new Uint8Array(data.pdf) });
          };
          worker.onerror = event => {
            event.preventDefault?.();
            finish(new Error(event.message || "CAJ 后台转换失败"));
          };
          try {
            // 每份文献使用独立线程，完成即释放 WASM 的高水位内存。
            const source = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
              ? bytes.buffer
              : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
            worker.postMessage({ source, wasm: module?.bytes, font: font?.bytes }, [source]);
          }
          catch (error) { finish(error); }
        });
      }
      finally { release(); }
    }

    // 加载随插件分发的 WebAssembly 转换模块并缓存
    async loadNativeCAJModule() {
      if (this._cajWasmModule) return this._cajWasmModule;
      if (this._cajWasmLoading) return this._cajWasmLoading;
      this._cajWasmLoading = (async () => {
        try {
          const { NetUtil } = ChromeUtils.importESModule("resource://gre/modules/NetUtil.sys.mjs");
          const channel = NetUtil.newChannel({
            uri: this.rootURI + "native/caj2pdf/caj2pdf.wasm",
            loadUsingSystemPrincipal: true
          });
          const bytes = await new Promise((resolve, reject) => {
            NetUtil.asyncFetch(channel, (input, status) => {
              if (!Components.isSuccessCode(status)) {
                reject(new Error(`无法读取 CAJ 转换组件（${status}）`));
                return;
              }
              const stream = Cc["@mozilla.org/binaryinputstream;1"].createInstance(Ci.nsIBinaryInputStream);
              try {
                stream.setInputStream(input);
                resolve(Uint8Array.from(stream.readByteArray(stream.available())));
              }
              catch (error) { reject(error); }
              finally { stream.close(); }
            });
          });
          this._cajWasmModule = { bytes };
        }
        catch (error) {
          this._cajWasmError = error;
          this._cajWasmModule = null;
          Zotero.logError?.(new Error(`LitMTrans CAJ wasm 加载失败：${error?.message || error}`));
        }
        return this._cajWasmModule;
      })();
      try { return await this._cajWasmLoading; }
      finally { this._cajWasmLoading = null; }
    }

    // 加载包内思源宋体并缓存，用于 HN/C8 转换时向 WASM 提供字体渲染数据
    async loadNativeCAJFont() {
      if (this._cajFontModule) return this._cajFontModule;
      if (this._cajFontLoading) return this._cajFontLoading;
      this._cajFontLoading = (async () => {
        try {
          const { NetUtil } = ChromeUtils.importESModule("resource://gre/modules/NetUtil.sys.mjs");
          const channel = NetUtil.newChannel({
            uri: this.rootURI + "assets/fonts/SourceHanSerifCN-Regular.ttf",
            loadUsingSystemPrincipal: true
          });
          const bytes = await new Promise((resolve, reject) => {
            NetUtil.asyncFetch(channel, (input, status) => {
              if (!Components.isSuccessCode(status)) {
                reject(new Error(`无法读取思源宋体字体文件（${status}）`));
                return;
              }
              const stream = Cc["@mozilla.org/binaryinputstream;1"].createInstance(Ci.nsIBinaryInputStream);
              try {
                stream.setInputStream(input);
                resolve(Uint8Array.from(stream.readByteArray(stream.available())));
              }
              catch (error) { reject(error); }
              finally { stream.close(); }
            });
          });
          this._cajFontModule = { bytes };
        }
        catch (error) {
          this._cajFontError = error;
          this._cajFontModule = null;
          Zotero.logError?.(new Error(`LitMTrans CAJ 字体加载失败：${error?.message || error}`));
        }
        return this._cajFontModule;
      })();
      try { return await this._cajFontLoading; }
      finally { this._cajFontLoading = null; }
    }

    async convertSelectedCAJToPDF(win) {
      const items = win?.ZoteroPane?.getSelectedItems?.() || [];
      if (!items.length) {
        this.alert(localize("请先选择包含 CAJ 附件的文献条目", "Please select an item with a CAJ attachment first"), win);
        return;
      }
      let cajAttachment = null;
      for (const item of items) {
        cajAttachment = this.getCAJAttachment(item);
        if (cajAttachment) break;
      }
      if (!cajAttachment) {
        this.alert(localize("所选条目未找到 CAJ 格式附件", "No CAJ attachment found in the selected item"), win);
        return;
      }
      try {
        const baseCaj = U.safeStem(
          (cajAttachment.attachmentFilename || "document.caj").replace(/\.caj$/i, "") || "document",
          120
        );
        const pdfPath = await this.cachedPDFForCAJ(cajAttachment);
        const title = `${baseCaj}.pdf`;
        const sourcePath = await this.attachmentPath(cajAttachment);
        const sourceIdentity = await this.storage.sourceIdentity(cajAttachment, sourcePath);
        const metaPath = this.storage.path(cajAttachment, "caj-source", "source.meta.json");
        const meta = await this.storage.readJSON(metaPath) || {};
        let outputAttachment = null;
        let created = false;
        if (meta.exportIdentity === sourceIdentity && Number(meta.exportAttachmentID) > 0) {
          const remembered = Zotero.Items.get(Number(meta.exportAttachmentID));
          if (remembered && !remembered.deleted
            && String(remembered.getField?.("title") || "") === title
            && String(remembered.attachmentContentType || "").toLowerCase() === "application/pdf") {
            try {
              const rememberedPath = await remembered.getFilePathAsync?.() || remembered.getFilePath?.();
              if (rememberedPath && await this.storage.exists(rememberedPath)) outputAttachment = remembered;
            }
            catch (_) {}
          }
        }
        if (!outputAttachment) {
          const options = { file: U.createLocalFile(pdfPath), libraryID: cajAttachment.libraryID };
          if (cajAttachment.parentID) options.parentItemID = cajAttachment.parentID;
          else options.collections = cajAttachment.getCollections();
          outputAttachment = await Zotero.Attachments.importFromFile(options);
          outputAttachment.setField("title", title);
          await outputAttachment.saveTx();
          created = true;
          await this.storage.writeJSON(metaPath, {
            ...meta,
            exportAttachmentID: outputAttachment.id,
            exportAttachmentKey: outputAttachment.key,
            exportIdentity: sourceIdentity
          });
        }
        const message = created
          ? localize(`已将 CAJ 转换为 PDF 并添加至条目：\n${title}`, `Converted the CAJ file to PDF and added it to the item:\n${title}`)
          : localize(`该文献已经有对应的 PDF 附件：\n${title}\n未重复创建。`, `A matching PDF attachment already exists:\n${title}\nNo duplicate was created.`);
        this.alert(message, win);
      }
      catch (error) {
        this.alert(localize(`CAJ 转换失败：${error.message || error}`, `CAJ conversion failed: ${error.message || error}`), win);
      }
    }

    itemCouldHaveAttachment(item) {
      if (!item) return false;
      try {
        return Boolean(item.isAttachment?.() || item.isRegularItem?.() || item.isDocument?.());
      }
      catch (_) { return false; }
    }

    async resolveAttachment(itemOrID) {
      let item = typeof itemOrID === "number" || typeof itemOrID === "string" ? Zotero.Items.get(Number(itemOrID)) : itemOrID;
      if (!item) throw new Error(localize("未找到所选条目", "The selected item could not be found"));
      if (item.isAttachment?.()) return item;

      try {
        const best = await item.getBestAttachment?.();
        if (best) return typeof best === "number" ? Zotero.Items.get(best) : best;
      }
      catch (_) {}

      const ids = item.getAttachments?.() || [];
      const attachments = ids.map(id => Zotero.Items.get(id)).filter(Boolean);
      const preferred = attachments.find(att => String(att.attachmentContentType || "").toLowerCase() === "application/pdf")
        || attachments.find(att => LitMTrans.Constants.SUPPORTED_INPUT_EXTENSIONS.has(U.extension(att.attachmentFilename || "")))
        || attachments[0];
      if (!preferred) throw new Error(localize("这个条目没有可用于翻译的附件", "This item has no attachment available for translation"));
      return preferred;
    }

    async attachmentPath(attachment) {
      const path = await attachment.getFilePathAsync?.() || attachment.getFilePath?.();
      if (!path) throw new Error(localize("附件尚未下载，请先在Zotero中下载", "Download the attachment in Zotero first"));
      if (!(await this.storage.exists(path))) throw new Error(localize("附件文件不存在，请先在Zotero中重新下载", "The attachment file is missing. Download it again in Zotero."));
      return path;
    }

    async selectReferenceFiles(win = null, currentPaths = []) {
      const target = win?.document ? win : Zotero.getMainWindow?.() || Services.wm.getMostRecentWindow("navigator:browser");
      let selected = [];
      const FilePicker = filePickerClass();
      if (FilePicker) {
        const picker = new FilePicker();
        picker.init(target, localize("选择翻译参考语料", "Select translation reference documents"), picker.modeOpenMultiple);
        picker.appendFilter(
          localize("支持的参考文件", "Supported reference files"),
          "*.pdf; *.doc; *.docx; *.ppt; *.pptx; *.xls; *.xlsx; *.html; *.htm; *.png; *.jpg; *.jpeg; *.webp; *.md; *.markdown; *.txt"
        );
        picker.appendFilters(picker.filterAll);
        const result = await picker.show();
        if (result === picker.returnOK) {
          selected = Array.isArray(picker.files) ? picker.files : [];
        }
      }
      else {
        const picker = Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
        initNativeFilePicker(picker, target, localize("选择翻译参考语料", "Select translation reference documents"), Ci.nsIFilePicker.modeOpenMultiple);
        picker.appendFilter(
          localize("支持的参考文件", "Supported reference files"),
          "*.pdf; *.doc; *.docx; *.ppt; *.pptx; *.xls; *.xlsx; *.html; *.htm; *.png; *.jpg; *.jpeg; *.webp; *.md; *.markdown; *.txt"
        );
        picker.appendFilters(Ci.nsIFilePicker.filterAll);
        const result = await new Promise(resolve => picker.open(resolve));
        if (result === Ci.nsIFilePicker.returnOK) {
          const files = picker.files;
          while (files?.hasMoreElements?.()) {
            selected.push(files.getNext().QueryInterface(Ci.nsIFile).path);
          }
        }
      }
      const normalized = selected.map(file => typeof file === "string" ? file : file?.path).filter(Boolean);
      return [...new Set([...(Array.isArray(currentPaths) ? currentPaths : []), ...normalized].map(String))];
    }

    async selectChatDocumentFile(win = null) {
      const target = win?.document ? win : Zotero.getMainWindow?.() || Services.wm.getMostRecentWindow("navigator:browser");
      const FilePicker = filePickerClass();
      if (FilePicker) {
        const picker = new FilePicker();
        picker.init(target, localize("添加本轮对话文档", "Attach a document to this turn"), picker.modeOpen);
        picker.appendFilter(
          localize("支持的文档", "Supported documents"),
          "*.pdf; *.doc; *.docx; *.ppt; *.pptx; *.xls; *.xlsx; *.html; *.htm; *.png; *.jpg; *.jpeg; *.jp2; *.webp; *.gif; *.bmp; *.md; *.markdown; *.txt; *.text; *.log; *.csv; *.tsv; *.json; *.jsonl; *.xml; *.yaml; *.yml; *.toml; *.ini; *.cfg; *.conf; *.py; *.m; *.r; *.js; *.ts; *.jsx; *.tsx; *.css; *.scss; *.less; *.java; *.c; *.h; *.cpp; *.hpp; *.cc; *.cs; *.go; *.rs; *.php; *.rb; *.swift; *.kt; *.kts; *.sh; *.bash; *.bat; *.ps1; *.sql"
        );
        picker.appendFilters(picker.filterAll);
        const result = await picker.show();
        if (result !== picker.returnOK) return "";
        return filePickerPath(picker);
      }
      const picker = Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
      initNativeFilePicker(picker, target, localize("添加本轮对话文档", "Attach a document to this turn"), Ci.nsIFilePicker.modeOpen);
      picker.appendFilter(
        localize("支持的文档", "Supported documents"),
        "*.pdf; *.doc; *.docx; *.ppt; *.pptx; *.xls; *.xlsx; *.html; *.htm; *.png; *.jpg; *.jpeg; *.jp2; *.webp; *.gif; *.bmp; *.md; *.markdown; *.txt; *.text; *.log; *.csv; *.tsv; *.json; *.jsonl; *.xml; *.yaml; *.yml; *.toml; *.ini; *.cfg; *.conf; *.py; *.m; *.r; *.js; *.ts; *.jsx; *.tsx; *.css; *.scss; *.less; *.java; *.c; *.h; *.cpp; *.hpp; *.cc; *.cs; *.go; *.rs; *.php; *.rb; *.swift; *.kt; *.kts; *.sh; *.bash; *.bat; *.ps1; *.sql"
      );
      picker.appendFilters(Ci.nsIFilePicker.filterAll);
      const result = await new Promise(resolve => picker.open(resolve));
      return result === Ci.nsIFilePicker.returnOK ? filePickerPath(picker) : "";
    }

    async selectPDFExportPath(win, defaultName) {
      const target = win?.document ? win : Zotero.getMainWindow?.() || Services.wm.getMostRecentWindow("navigator:browser");
      const safeName = `${U.safeStem(String(defaultName || "document").replace(/\.pdf$/i, ""), 100)}.pdf`;
      const FilePicker = filePickerClass();
      if (FilePicker) {
        const picker = new FilePicker();
        picker.init(target, localize("导出PDF", "Export PDF"), picker.modeSave);
        picker.appendFilter("PDF", "*.pdf");
        picker.defaultString = safeName;
        const result = await picker.show();
        if (result !== picker.returnOK && result !== picker.returnReplace) return "";
        const path = filePickerPath(picker);
        return /\.pdf$/i.test(path) ? path : `${path}.pdf`;
      }
      const picker = Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
      initNativeFilePicker(picker, target, localize("导出PDF", "Export PDF"), Ci.nsIFilePicker.modeSave);
      picker.appendFilter("PDF", "*.pdf");
      picker.defaultString = safeName;
      const result = await new Promise(resolve => picker.open(resolve));
      if (result !== Ci.nsIFilePicker.returnOK && result !== Ci.nsIFilePicker.returnReplace) return "";
      const path = filePickerPath(picker);
      return /\.pdf$/i.test(path) ? path : `${path}.pdf`;
    }

    async selectMarkdownExportPath(win, defaultName) {
      const target = win?.document ? win : Zotero.getMainWindow?.() || Services.wm.getMostRecentWindow("navigator:browser");
      const safeName = `${U.safeStem(String(defaultName || "document").replace(/\.(?:md|markdown)$/i, ""), 100)}.md`;
      const FilePicker = filePickerClass();
      if (FilePicker) {
        const picker = new FilePicker();
        picker.init(target, localize("导出Markdown", "Export Markdown"), picker.modeSave);
        picker.appendFilter("Markdown", "*.md; *.markdown");
        picker.defaultString = safeName;
        const result = await picker.show();
        if (result !== picker.returnOK && result !== picker.returnReplace) return "";
        const path = filePickerPath(picker);
        return /\.(?:md|markdown)$/i.test(path) ? path : `${path}.md`;
      }
      const picker = Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
      initNativeFilePicker(picker, target, localize("导出Markdown", "Export Markdown"), Ci.nsIFilePicker.modeSave);
      picker.appendFilter("Markdown", "*.md; *.markdown");
      picker.defaultString = safeName;
      const result = await new Promise(resolve => picker.open(resolve));
      if (result !== Ci.nsIFilePicker.returnOK && result !== Ci.nsIFilePicker.returnReplace) return "";
      const path = filePickerPath(picker);
      return /\.(?:md|markdown)$/i.test(path) ? path : `${path}.md`;
    }

    async selectCAJExportPath(win, defaultName) {
      const target = win?.document ? win : Zotero.getMainWindow?.() || Services.wm.getMostRecentWindow("navigator:browser");
      const safeName = `${U.safeStem(String(defaultName || "document").replace(/\.caj$/i, ""), 100)}.caj`;
      const FilePicker = filePickerClass();
      if (FilePicker) {
        const picker = new FilePicker();
        picker.init(target, localize("导出CAJ", "Export CAJ"), picker.modeSave);
        picker.appendFilter("CAJ", "*.caj");
        picker.defaultString = safeName;
        const result = await picker.show();
        if (result !== picker.returnOK && result !== picker.returnReplace) return "";
        const path = filePickerPath(picker);
        return /\.caj$/i.test(path) ? path : `${path}.caj`;
      }
      const picker = Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
      initNativeFilePicker(picker, target, localize("导出CAJ", "Export CAJ"), Ci.nsIFilePicker.modeSave);
      picker.appendFilter("CAJ", "*.caj");
      picker.defaultString = safeName;
      const result = await new Promise(resolve => picker.open(resolve));
      if (result !== Ci.nsIFilePicker.returnOK && result !== Ci.nsIFilePicker.returnReplace) return "";
      const path = filePickerPath(picker);
      return /\.caj$/i.test(path) ? path : `${path}.caj`;
    }

    selectDirectoryExportPath(win, title) {
      return Controller.selectDirectoryExportPath(win, title);
    }

    static async selectDirectoryExportPath(win, title) {
      const target = win?.document ? win : Zotero.getMainWindow?.() || Services.wm.getMostRecentWindow("navigator:browser");
      const FilePicker = filePickerClass();
      if (FilePicker) {
        const picker = new FilePicker();
        picker.init(target, localize(title, title), picker.modeGetFolder);
        const result = await picker.show();
        return result === picker.returnOK ? filePickerPath(picker) : "";
      }
      const picker = Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
      initNativeFilePicker(picker, target, localize(title, title), Ci.nsIFilePicker.modeGetFolder);
      const result = await new Promise(resolve => picker.open(resolve));
      return result === Ci.nsIFilePicker.returnOK ? filePickerPath(picker) : "";
    }

    decodeImageDataURL(dataURL, win = null) {
      return U.decodeImageDataURL(dataURL, win);
    }

    async selectImageExportPath(win, defaultName, mimeType) {
      const target = win?.document ? win : Zotero.getMainWindow?.() || Services.wm.getMostRecentWindow("navigator:browser");
      const extensions = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif", "image/bmp": "bmp", "image/jp2": "jp2", "image/svg+xml": "svg" };
      const extension = extensions[mimeType] || "png";
      const stem = U.safeStem(String(defaultName || "generated_image").replace(/\.[^.]+$/, ""), 100);
      const FilePicker = filePickerClass();
      if (FilePicker) {
        const picker = new FilePicker();
        picker.init(target, localize("图片另存为", "Save image as"), picker.modeSave);
        picker.appendFilter(`${extension.toUpperCase()} image`, `*.${extension}`);
        picker.appendFilters(picker.filterAll);
        picker.defaultString = `${stem}.${extension}`;
        const result = await picker.show();
        if (result !== picker.returnOK && result !== picker.returnReplace) return "";
        const path = filePickerPath(picker);
        return new RegExp(`\\.${extension}$`, "i").test(path) ? path : `${path}.${extension}`;
      }
      const picker = Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
      initNativeFilePicker(picker, target, localize("图片另存为", "Save image as"), Ci.nsIFilePicker.modeSave);
      picker.appendFilter(`${extension.toUpperCase()} image`, `*.${extension}`);
      picker.appendFilters(Ci.nsIFilePicker.filterAll);
      picker.defaultString = `${stem}.${extension}`;
      const result = await new Promise(resolve => picker.open(resolve));
      if (result !== Ci.nsIFilePicker.returnOK && result !== Ci.nsIFilePicker.returnReplace) return "";
      const path = filePickerPath(picker);
      return new RegExp(`\\.${extension}$`, "i").test(path) ? path : `${path}.${extension}`;
    }

    async saveTableHTML(runtime, payload) {
      const directory = await this.selectDirectoryExportPath(runtime.window, "导出表格");
      if (!directory) return { cancelled: true };
      const base = U.safeStem(String(payload.name || "table"), 100);
      let index = 0, paths;
      do {
        const stem = base + (index ? "-" + index : "");
        paths = [PathUtils.join(directory, stem + "-original.html"), PathUtils.join(directory, stem + "-translation.html")];
        index++;
      } while ((await Promise.all(paths.map(path => this.storage.exists(path)))).some(Boolean));
      await this.storage.writeText(paths[0], String(payload.originalHTML || ""));
      await this.storage.writeText(paths[1], String(payload.translatedHTML || ""));
      const opened = await this.openExportLocation(directory, true);
      return { cancelled: false, paths, opened };
    }

    writeClipboardTable(payload) {
      const transferable = Cc["@mozilla.org/widget/transferable;1"].createInstance(Ci.nsITransferable);
      transferable.init(null);
      for (const [flavor, value] of [["text/html", payload.html], ["text/unicode", payload.text]]) {
        const text = Cc["@mozilla.org/supports-string;1"].createInstance(Ci.nsISupportsString);
        text.data = String(value || "");
        transferable.addDataFlavor(flavor);
        transferable.setTransferData(flavor, text);
      }
      Services.clipboard.setData(transferable, null, Services.clipboard.kGlobalClipboard);
      return { copied: true };
    }

    async saveImageData(runtime, payload) {
      const decoded = this.decodeImageDataURL(payload.dataURL, runtime.window);
      const path = await this.selectImageExportPath(runtime.window, payload.name, decoded.mimeType);
      if (!path) return { cancelled: true };
      await this.storage.writeBytes(path, decoded.bytes);
      const opened = await this.openExportLocation(path);
      return { cancelled: false, path, size: decoded.bytes.length, opened };
    }

    copyImageData(runtime, payload) {
      const decoded = this.decodeImageDataURL(payload.dataURL, runtime.window);
      const transferable = Cc["@mozilla.org/widget/transferable;1"].createInstance(Ci.nsITransferable);
      transferable.init(null);

      if (decoded.mimeType === "image/svg+xml") {
        const text = new TextDecoder().decode(decoded.bytes);
        const str = Cc["@mozilla.org/supports-string;1"].createInstance(Ci.nsISupportsString);
        str.data = text;
        transferable.addDataFlavor("image/svg+xml");
        transferable.setTransferData("image/svg+xml", str);
        transferable.addDataFlavor("text/unicode");
        transferable.setTransferData("text/unicode", str);
        Services.clipboard.setData(transferable, null, Services.clipboard.kGlobalClipboard);
        return { copied: true };
      }

      const imageTools = Cc["@mozilla.org/image/tools;1"].getService(Ci.imgITools);
      const buffer = decoded.bytes.buffer.slice(
        decoded.bytes.byteOffset,
        decoded.bytes.byteOffset + decoded.bytes.byteLength
      );
      const image = imageTools.decodeImageFromArrayBuffer(buffer, decoded.mimeType);
      transferable.addDataFlavor("application/x-moz-nativeimage");
      transferable.setTransferData("application/x-moz-nativeimage", image);
      Services.clipboard.setData(transferable, null, Services.clipboard.kGlobalClipboard);
      return { copied: true };
    }

    readClipboardText() {
      try {
        const transferable = Cc["@mozilla.org/widget/transferable;1"].createInstance(Ci.nsITransferable);
        transferable.init(null);
        // 同时注册纯文本与Unicode类型，优先读取标准纯文本
        const flavors = ["text/plain", "text/unicode"];
        for (const flavor of flavors) {
          try {
            transferable.addDataFlavor(flavor);
          }
          catch (_) {}
        }
        try {
          Services.clipboard.getData(transferable, Services.clipboard.kGlobalClipboard);
        }
        catch (_) {
          return "";
        }
        for (const flavor of flavors) {
          const value = {};
          try {
            transferable.getTransferData(flavor, value);
          }
          catch (_) {
            continue;
          }
          if (!value.value) continue;
          try {
            const data = value.value.QueryInterface(Ci.nsISupportsString)?.data;
            if (typeof data === "string" && data.length > 0) return data;
          }
          catch (_) {}
          try {
            const data = value.value.QueryInterface(Ci.nsISupportsCString)?.data;
            if (typeof data === "string" && data.length > 0) return data;
          }
          catch (_) {}
        }
      }
      catch (_) {}
      return "";
    }

    writeClipboardText(value) {
      try {
        const stringValue = String(value || "");
        const text = Cc["@mozilla.org/supports-string;1"].createInstance(Ci.nsISupportsString);
        text.data = stringValue;
        const transferable = Cc["@mozilla.org/widget/transferable;1"].createInstance(Ci.nsITransferable);
        transferable.init(null);
        for (const flavor of ["text/plain", "text/unicode"]) {
          try {
            transferable.addDataFlavor(flavor);
            transferable.setTransferData(flavor, text);
          }
          catch (_) {}
        }
        Services.clipboard.setData(transferable, null, Services.clipboard.kGlobalClipboard);
        return { copied: true };
      }
      catch (error) {
        return { copied: false, error: String(error?.message || error) };
      }
    }

    openWithDefaultApplication(filePath) {
      const file = U.createLocalFile(filePath);
      try {
        file.launch();
      }
      catch (_) {
        const service = Cc["@mozilla.org/uriloader/external-protocol-service;1"]
          .getService(Ci.nsIExternalProtocolService);
        service.loadURI(Services.io.newFileURI(file));
      }
    }

    async openExportLocation(path, isDirectory = false) {
      try {
        if (isDirectory) Zotero.launchFile(path);
        else await Zotero.File.reveal(path);
        return true;
      }
      catch (error) {
        Zotero.debug(`无法打开导出文件夹：${error?.message || error}`);
        return false;
      }
    }

    async openTokenGuide() {
      const resourceURL = this.rootURI + "assets/docs/token-guide.pdf";
      const guideDir = PathUtils.join(this.storage.root, "guides");
      const guidePath = PathUtils.join(guideDir, "令牌创建指南.pdf");
      const { NetUtil } = ChromeUtils.importESModule("resource://gre/modules/NetUtil.sys.mjs");
      const channel = NetUtil.newChannel({
        uri: resourceURL,
        loadUsingSystemPrincipal: true
      });
      const bytes = await new Promise((resolve, reject) => {
        NetUtil.asyncFetch(channel, (input, status) => {
          if (!Components.isSuccessCode(status)) {
            reject(new Error(`无法读取内置指南（${status}）`));
            return;
          }
          try {
            const stream = Cc["@mozilla.org/binaryinputstream;1"].createInstance(Ci.nsIBinaryInputStream);
            stream.setInputStream(input);
            resolve(Uint8Array.from(stream.readByteArray(stream.available())));
            stream.close();
          }
          catch (error) { reject(error); }
        });
      });
      await IOUtils.makeDirectory(guideDir, { createAncestors: true, ignoreExisting: true });
      await IOUtils.write(guidePath, bytes, { mode: "overwrite" });
      this.openWithDefaultApplication(guidePath);
      return { opened: true };
    }

    buildDiagnosticReport() {
      const zoteroVersion = Zotero.version || "未知版本";
      const pluginVersion = this.version || "2.0.0";
      const os = Services.appinfo?.OS || (Zotero.isWin ? "Windows" : (Zotero.isMac ? "macOS" : "Linux"));
      const arch = Services.appinfo?.XPCOMABI || "";

      return [
        "【LitMTrans 运行环境与诊断信息】",
        `- 插件版本: v${pluginVersion}`,
        `- Zotero版本: ${zoteroVersion} (${os} ${arch})`
      ].join("\n");
    }

    async openFeedback() {
      const report = this.buildDiagnosticReport();
      try {
        this.writeClipboardText(report);
      }
      catch (error) {
        Zotero.logError(error);
      }
      this.openExternalURL(LitMTrans.FEEDBACK_FORM_URL);
      return { opened: true, copied: true, report };
    }

    openExternalURL(value) {
      let raw = String(value || "").trim();
      if (!raw) throw new Error("官网地址无效");
      if (/^doi:\s*/i.test(raw)) raw = "https://doi.org/" + raw.replace(/^doi:\s*/i, "");
      let uri;
      try { uri = Services.io.newURI(raw); }
      catch (_) { throw new Error("官网地址无效"); }
      if (!uri.schemeIs("http") && !uri.schemeIs("https")) throw new Error("只允许打开 HTTP(S) 官网地址");

      if (typeof Zotero?.launchURL === "function") {
        Zotero.launchURL(uri.spec);
        return { opened: true };
      }

      try {
        const service = Cc["@mozilla.org/uriloader/external-protocol-service;1"]
          ?.getService(Ci.nsIExternalProtocolService);
        if (service && Ci.nsIHandlerInfo) {
          const handler = service.getProtocolHandlerInfo("http");
          handler.preferredAction = Ci.nsIHandlerInfo.useSystemDefault;
          handler.launchWithURI(uri, null);
          return { opened: true };
        }
      }
      catch (_) {
        const service = Cc["@mozilla.org/uriloader/external-protocol-service;1"]
          ?.getService(Ci.nsIExternalProtocolService);
        service?.loadURI(uri, null);
      }
      return { opened: true };
    }


    async printWorkbenchPDF(runtime, payload = {}) {
      const release = this.storage?.beginActivity?.();
      try {
        const context = await this.attachmentContext(runtime.attachmentID);
        const pane = payload.pane === "source" ? "source" : "translation";
        const layout = Boolean(payload.layout);
        const suffix = pane === "source" ? (layout ? "排版原文" : "原文") : (layout ? "排版译文" : "译文");
        const defaultName = `${U.safeStem(context.title || context.attachment.attachmentFilename || "document", 90)}-${suffix}.pdf`;
        const providedPath = String(payload.path || "");
        const outPath = providedPath || await this.selectPDFExportPath(runtime.window, defaultName);
        if (!outPath) return { cancelled: true };
        if (await this.isOriginalAttachmentPath(context, outPath)) {
          throw new Error("导出路径不能覆盖原始附件");
        }
        const native = this.babeldoc && layout && pane === "translation" ? await this.getNativeLayoutPDF(context) : null;
        if (native) return this.exportNativeLayoutPDF(native, "translated.pdf", outPath);
        const browsingContext = runtime.browser?.browsingContext;
        if (!browsingContext?.print) throw new Error("当前Zotero版本不支持浏览上下文PDF打印");

        const service = Cc["@mozilla.org/gfx/printsettings-service;1"].getService(Ci.nsIPrintSettingsService);
        const settings = service.createNewPrintSettings();
        settings.printerName = "Mozilla Save to PDF";
        settings.outputDestination = Ci.nsIPrintSettings.kOutputDestinationFile;
        settings.outputFormat = Ci.nsIPrintSettings.kOutputFormatPDF;
        settings.toFileName = outPath;
        settings.printSilent = true;
        settings.printBGColors = true;
        settings.printBGImages = true;
        settings.printSelectionOnly = false;
        settings.numCopies = 1;
        settings.headerStrLeft = "";
        settings.headerStrCenter = "";
        settings.headerStrRight = "";
        settings.footerStrLeft = "";
        settings.footerStrCenter = "";
        settings.footerStrRight = "";
        const layoutPaper = payload.layout ? payload.layoutPaper : null;
        const paperWidth = Number(layoutPaper?.width || 0);
        const paperHeight = Number(layoutPaper?.height || 0);
        if (paperWidth > 0 && paperHeight > 0) {
          // The workbench supplies the paint-scaled sheet in CSS pixels. Using
          // that exact physical size prevents the backend from falling back to
          // its saved Letter paper (the source of right/bottom blank space).
          // `paperWidth`/`paperHeight` are always expressed in inches by the
          // native settings object.  Do not assign optional metadata such as
          // `paperName`/`paperSizeUnit`: Zotero 9 exposes this object as a
          // non-extensible WrappedNative and rejects unknown expandos.
          settings.paperWidth = paperWidth / 96;
          settings.paperHeight = paperHeight / 96;
        }
        await browsingContext.print(settings);

        let lastSize = 0;
        let stableChecks = 0;
        for (let attempt = 0; attempt < 240; attempt++) {
          const stat = await this.storage.stat(outPath);
          if (stat && Number(stat.size || 0) > 1024) {
            const size = Number(stat.size || 0);
            // `browsingContext.print()` can resolve once the PDF writer has
            // created its first bytes, while Gecko is still reading the DOM for
            // later pages. Do not let the workbench remove its print-only DOM
            // and styles until the file has stayed unchanged for a short window.
            // Otherwise the first page is a layout snapshot and the remainder
            // can unexpectedly become the live application chrome.
            stableChecks = size === lastSize ? stableChecks + 1 : 0;
            lastSize = size;
            if (stableChecks < 12) {
              await new Promise(resolve => setTimeout(resolve, 100));
              continue;
            }
            const expectedPages = Math.max(0, Number(payload.expectedPages || 0));
            // 页数翻倍也可能包含完整的重复文档，不能据此隔页丢弃真实内容。
            if (expectedPages) {
              const bytes = global.Uint8Array.from(await this.storage.readBytes(outPath));
              const printedPDF = await PDFLib.PDFDocument.load(bytes, { ignoreEncryption: true });
              if (printedPDF.getPageCount() !== expectedPages) {
                throw new Error(`排版PDF页数异常：预期 ${expectedPages} 页，实际 ${printedPDF.getPageCount()} 页`);
              }
            }
            // 文件写入稳定后打开导出位置；后台生成附件不打开文件夹。
            const opened = !providedPath && await this.openExportLocation(outPath);
            return { cancelled: false, path: outPath, size, opened };
          }
          await new Promise(resolve => setTimeout(resolve, 100));
        }
        throw new Error("PDF打印已结束，但没有生成有效文件");
      }
      finally { release?.(); }
    }

    isGeneratedExportAttachment(item) {
      try {
        const title = String(item?.getField?.("title") || "");
        return title.includes("（LitMTrans）")
          || /(?:^|[-_])译文(?:对照版)?[-_]/.test(title);
      }
      catch (_) { return false; }
    }

    sameFilePath(left, right) {
      const normalize = value => String(value || "")
        .normalize("NFC")
        .replace(/\\/g, "/")
        .replace(/\/+$/, "")
        .toLocaleLowerCase();
      return Boolean(left && right && normalize(left) === normalize(right));
    }

    async originalAttachmentPaths(context) {
      const paths = new Set(context?.filePath ? [context.filePath] : []);
      const candidates = [];
      const seenItems = new Set();
      const addItem = item => {
        if (!item || this.isGeneratedExportAttachment(item)) return;
        const id = Number(item.id || 0);
        if (id && seenItems.has(id)) return;
        if (id) seenItems.add(id);
        candidates.push(item);
      };
      addItem(context?.attachment);
      const parent = context?.parent?.isRegularItem?.()
        ? context.parent
        : (context?.attachment?.parentID ? Zotero.Items.get(context.attachment.parentID) : null);
      for (const id of parent?.getAttachments?.() || []) addItem(Zotero.Items.get(id));

      for (const attachment of candidates) {
        try {
          const path = await this.attachmentPath(attachment);
          paths.add(path);
        }
        catch (_) {}
      }
      return Array.from(paths);
    }

    async isOriginalAttachmentPath(context, targetPath) {
      if (!targetPath) return false;
      const paths = await this.originalAttachmentPaths(context);
      return paths.some(path => this.sameFilePath(path, targetPath));
    }

    async exportAttachmentForKind(context, kind) {
      const expectedExtension = kind === "caj" ? ".caj" : ".pdf";
      const candidates = [];
      const seen = new Set();
      const add = item => {
        if (!item || this.isGeneratedExportAttachment(item)) return;
        const id = Number(item.id || 0);
        if (id && seen.has(id)) return;
        if (id) seen.add(id);
        candidates.push(item);
      };
      add(context?.attachment);
      const parent = context?.parent?.isRegularItem?.()
        ? context.parent
        : (context?.attachment?.parentID ? Zotero.Items.get(context.attachment.parentID) : null);
      for (const id of parent?.getAttachments?.() || []) add(Zotero.Items.get(id));

      for (const attachment of candidates) {
        try {
          const path = await this.attachmentPath(attachment);
          if (U.extension(path).toLowerCase() !== expectedExtension) continue;
          return { attachment, path };
        }
        catch (_) {}
      }
      return null;
    }

    async documentImageFiles(documentID) {
      const imageRoot = this.storage.path(documentID, "images");
      const files = await this.storage.walk(imageRoot);
      return files
        .filter(path => /\.(?:png|jpe?g|jp2|webp|gif|bmp|svg)$/i.test(String(path)))
        .sort((left, right) => String(left).localeCompare(String(right), undefined, { numeric: true }));
    }

    async nextAvailableExportFilePath(outputDir, fileName, reserved = new Set()) {
      let safeName = String(fileName || "").replace(/\\/g, "/").split("/").pop();
      safeName = safeName
        .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
        .replace(/[. ]+$/g, "");
      if (!safeName) safeName = "image.png";
      const extension = /\.[^.]+$/.test(safeName) ? safeName.slice(safeName.lastIndexOf(".")) : "";
      const base = (extension ? safeName.slice(0, -extension.length) : safeName) || "image";
      const keyFor = name => (Zotero.isWin || Zotero.isMac) ? name.normalize("NFC").toLowerCase() : name;
      for (let serial = 1; serial < 1000; serial++) {
        const candidate = serial === 1 ? `${base}${extension}` : `${base}-${serial}${extension}`;
        const key = keyFor(candidate);
        if (reserved.has(key)) continue;
        const path = PathUtils.join(outputDir, candidate);
        if (await this.storage.exists(path)) continue;
        return { path, name: candidate, key };
      }
      throw new Error("无法为导出图片找到不冲突的文件名");
    }

    async nextAvailableExportDirectory(parentDir, baseName) {
      const base = U.safeStem(baseName, 90, "assets");
      for (let serial = 1; serial < 1000; serial++) {
        const name = serial === 1 ? base : `${base}-${serial}`;
        const path = PathUtils.join(parentDir, name);
        if (!await this.storage.exists(path)) return { path, name };
      }
      throw new Error("无法为导出图片找到不冲突的资源目录");
    }

    parseMarkdownImageTarget(value) {
      let target = String(value || "").trim();
      const wrapped = target.startsWith("<") && target.endsWith(">");
      if (wrapped) target = target.slice(1, -1).trim();
      if (!target || /^(?:data:|[a-z][a-z0-9+.-]*:|\/\/)/i.test(target)) return null;
      const suffixMatch = target.match(/([?#].*)$/s);
      const suffix = suffixMatch ? suffixMatch[1] : "";
      let pathPart = suffix ? target.slice(0, -suffix.length) : target;
      try { pathPart = decodeURIComponent(pathPart); }
      catch (_) {}
      pathPart = pathPart.replace(/\\/g, "/").replace(/^\.\//, "");
      const segments = pathPart.split("/");
      if (!segments.length || !["images", "assets"].includes(segments[0].toLocaleLowerCase())) return null;
      if (segments.some(segment => !segment || segment === "." || segment === ".." || segment.includes("\0"))) return null;
      return { relative: segments.join("/"), suffix, wrapped };
    }

    encodeMarkdownAssetPath(relativePath) {
      return String(relativePath || "")
        .split("/")
        .map(segment => encodeURIComponent(segment))
        .join("/");
    }

    async exportMarkdownImageBundle(markdown, documentID, outputPath) {
      const sourceMarkdown = String(markdown || "");
      const documentRoot = this.storage.documentDir(documentID);
      const references = new Map();
      const replacements = [];
      const collect = (token, start, end) => {
        const parsed = this.parseMarkdownImageTarget(token);
        if (!parsed) return;
        let reference = references.get(parsed.relative);
        if (!reference) {
          reference = {
            ...parsed,
            sourcePath: PathUtils.join(documentRoot, ...parsed.relative.split("/")),
            available: false
          };
          references.set(parsed.relative, reference);
        }
        replacements.push({ start, end, token, reference });
      };

      const markdownPattern = /!\[[^\]]*\]\(\s*(<[^>]+>|[^\s)]+)(?:\s+["'][^"']*["'])?\s*\)/gs;
      for (const match of sourceMarkdown.matchAll(markdownPattern)) {
        const token = String(match[1] || "");
        const delimiter = match[0].match(/\]\(\s*/);
        const offset = delimiter ? delimiter.index + delimiter[0].length : -1;
        if (offset >= 0) collect(token, match.index + offset, match.index + offset + token.length);
      }
      const htmlPattern = /<img\b[^>]*\bsrc\s*=\s*(["'])(.*?)\1[^>]*>/gis;
      for (const match of sourceMarkdown.matchAll(htmlPattern)) {
        const token = String(match[2] || "");
        const attribute = match[0].match(/\bsrc\s*=\s*["']/i);
        const offset = attribute ? attribute.index + attribute[0].length : -1;
        if (offset >= 0) collect(token, match.index + offset, match.index + offset + token.length);
      }

      const available = [];
      let missingCount = 0;
      for (const reference of references.values()) {
        if (await this.storage.exists(reference.sourcePath)) {
          reference.available = true;
          available.push(reference);
        }
        else missingCount++;
      }
      if (!available.length) return { markdown: sourceMarkdown, assetDirectory: "", assetCount: 0, missingCount };

      const outputParent = PathUtils.parent(outputPath);
      const outputStem = PathUtils.filename(outputPath).replace(/\.(?:md|markdown)$/i, "");
      const directory = await this.nextAvailableExportDirectory(outputParent, `${outputStem}-assets`);
      try {
        await this.storage.ensureDir(directory.path);
        for (const reference of available) {
          await this.storage.copyFile(
            reference.sourcePath,
            PathUtils.join(directory.path, ...reference.relative.split("/"))
          );
        }
      }
      catch (error) {
        await this.storage.remove(directory.path, true);
        throw error;
      }

      const replacementText = replacement => {
        const relative = `${this.encodeMarkdownAssetPath(directory.name + "/" + replacement.reference.relative)}${replacement.reference.suffix}`;
        if (replacement.reference.wrapped || /\s/.test(relative)) return `<${relative}>`;
        return relative;
      };
      let bundled = sourceMarkdown;
      for (const replacement of replacements.sort((left, right) => right.start - left.start)) {
        if (!replacement.reference.available) continue;
        const replacementValue = replacementText(replacement);
        bundled = bundled.slice(0, replacement.start) + replacementValue + bundled.slice(replacement.end);
      }
      return {
        markdown: bundled,
        assetDirectory: directory.path,
        assetCount: available.length,
        missingCount
      };
    }

    async streamMarkdownForExport(documentID, pane) {
      const parsed = await this.parser.loadParsed(documentID);
      if (pane === "source") return String(parsed?.markdown || "");
      const loaded = await this.translation.load(documentID);
      const sourceFingerprint = parsed?.markdown ? U.hashString(parsed.markdown) : "";
      if (loaded?.meta?.sourceFingerprint && sourceFingerprint
        && loaded.meta.sourceFingerprint !== sourceFingerprint) return "";
      return String(loaded?.markdown || "");
    }

    async exportStreamMarkdown(runtime, payload = {}) {
      const context = await this.attachmentContext(runtime.attachmentID, false);
      const pane = payload.pane === "source" ? "source" : "translation";
      const markdown = await this.streamMarkdownForExport(context.documentID, pane);
      if (!markdown.trim()) throw new Error(`当前没有可导出的${pane === "source" ? "原文" : "译文"}`);
      const suffix = pane === "source" ? "流式原文" : "流式译文";
      const defaultName = `${U.safeStem(context.title || PathUtils.filename(context.filePath) || "document", 90)}-${suffix}.md`;
      const outputPath = await this.selectMarkdownExportPath(runtime.window, defaultName);
      if (!outputPath) return { cancelled: true };
      const bundle = await this.exportMarkdownImageBundle(markdown, context.documentID, outputPath);
      try {
        await this.storage.writeText(outputPath, bundle.markdown);
      }
      catch (error) {
        if (bundle.assetDirectory) await this.storage.remove(bundle.assetDirectory, true);
        throw error;
      }
      const opened = await this.openExportLocation(outputPath);
      return {
        cancelled: false,
        path: outputPath,
        size: bundle.markdown.length,
        assetDirectory: bundle.assetDirectory,
        assetCount: bundle.assetCount,
        missingCount: bundle.missingCount,
        opened
      };
    }

    async exportDocumentImages(runtime) {
      const context = await this.attachmentContext(runtime.attachmentID, false);
      const files = await this.documentImageFiles(context.documentID);
      if (!files.length) throw new Error("当前文献没有可导出的图片");
      const defaultName = `${U.safeStem(context.title || "document", 90)}-图片`;
      const outputDir = await this.selectDirectoryExportPath(runtime.window, "选择文献图片导出文件夹");
      if (!outputDir) return { cancelled: true };
      const reserved = new Set();
      const copied = [];
      try {
        for (const sourcePath of files) {
          const selected = await this.nextAvailableExportFilePath(
            outputDir,
            PathUtils.filename(sourcePath),
            reserved
          );
          reserved.add(selected.key);
          copied.push(selected.path);
          await this.storage.copyFile(sourcePath, selected.path);
        }
      }
      catch (error) {
        await Promise.all(copied.map(path => this.storage.remove(path, false)));
        throw error;
      }
      const opened = await this.openExportLocation(outputDir, true);
      return { cancelled: false, path: outputDir, files: copied, count: copied.length, defaultName, opened };
    }

    async exportOriginalFile(runtime, payload = {}) {
      const context = await this.attachmentContext(runtime.attachmentID, false);
      const kind = payload.kind === "caj" ? "caj" : "pdf";
      const source = await this.exportAttachmentForKind(context, kind);
      if (!source) throw new Error(`当前文献没有可导出的原始${kind === "caj" ? "CAJ" : "PDF"}文件`);
      const defaultName = PathUtils.filename(source.path) || `document.${kind}`;
      const outputPath = kind === "pdf"
        ? await this.selectPDFExportPath(runtime.window, defaultName)
        : await this.selectCAJExportPath(runtime.window, defaultName);
      if (!outputPath) return { cancelled: true };
      if (await this.isOriginalAttachmentPath(context, outputPath)) throw new Error("导出路径不能覆盖原始附件");
      await this.storage.copyFile(source.path, outputPath);
      const stat = await this.storage.stat(outputPath);
      const opened = await this.openExportLocation(outputPath);
      return { cancelled: false, path: outputPath, size: Number(stat?.size || 0), opened };
    }

    async exportCapabilities(runtime) {
      const context = await this.attachmentContext(runtime.attachmentID, false);
      const parsed = await this.parser.loadParsed(context.documentID);
      const [originalPDF, originalCAJ, translation, images] = await Promise.all([
        this.exportAttachmentForKind(context, "pdf"),
        this.exportAttachmentForKind(context, "caj"),
        this.translation.load(context.documentID),
        this.documentImageFiles(context.documentID)
      ]);
      const sourceFingerprint = parsed?.markdown ? U.hashString(parsed.markdown) : "";
      const translationReady = Boolean(translation?.markdown)
        && !(translation?.meta?.sourceFingerprint && sourceFingerprint
          && translation.meta.sourceFingerprint !== sourceFingerprint);
      return {
        originalPDF: Boolean(originalPDF),
        originalCAJ: Boolean(originalCAJ),
        pdfPages: Boolean(originalPDF || originalCAJ),
        streamSource: Boolean(parsed?.markdown),
        streamTranslation: translationReady,
        imageCount: images.length,
        title: context.title,
        fileName: PathUtils.filename(context.filePath)
      };
    }

    async getNativeLayoutPDF(context, targetLanguage = null) {
      if (!this.babeldoc || (await this.storage.getDocumentMeta(context.documentID))?.parseProvider !== "babeldoc") return null;
      const { meta, translations } = await this.layout.loadTranslations(context.documentID, targetLanguage);
      if (meta?.sourceFingerprint !== (await this.layout.ensureRevision(context.documentID)).sourceFingerprint) return null;
      return this.pipeline.loadNativeLayoutArtifact(context.documentID, meta, translations);
    }

    async nativeTranslationAttachment(context, native) {
      const registry = await this.storage.readJSON(this.storage.path(context.documentID, "generated-pdfs.json"), []);
      const suffix = `:babeldoc-${U.hashString(native.root)}`;
      for (const entry of (Array.isArray(registry) ? registry : [])) {
        if (!entry.layoutIdentity?.endsWith(suffix) || !entry.translationKey) continue;
        const item = Zotero.Items.getByLibraryAndKey(context.attachment.libraryID, entry.translationKey);
        if (item && !item.deleted && item.id !== context.attachment.id && item.parentID === context.attachment.parentID
          && item.isPDFAttachment?.() && await item.fileExists()) return item;
      }
      return null;
    }

    async exportNativeLayoutPDF(native, filename, outputPath) {
      await this.storage.copyFile(PathUtils.join(native.root, filename), outputPath);
      const stat = await this.storage.stat(outputPath);
      const opened = await this.openExportLocation(outputPath);
      return { cancelled: false, path: outputPath, size: Number(stat?.size || 0), opened };
    }

    async exportLayoutComparisonPDF(runtime, payload = {}) {
      const release = this.storage?.beginActivity?.();
      try {
        const context = await this.attachmentContext(runtime.attachmentID);
        const original = await this.exportAttachmentForKind(context, "pdf");
        const sourcePath = original?.path || context.filePath;
        if (!sourcePath || !await this.storage.exists(sourcePath)) throw new Error("当前文献没有可用于生成对照版的PDF原文");
        const defaultName = `${U.safeStem(context.title || "document", 90)}-排版对照版.pdf`;
        const outputPath = await this.selectPDFExportPath(runtime.window, defaultName);
        if (!outputPath) return { cancelled: true };
        if (await this.isOriginalAttachmentPath(context, outputPath)) throw new Error("导出路径不能覆盖原始附件");
        const native = this.babeldoc ? await this.getNativeLayoutPDF(context, payload.targetLanguage) : null;
        const staging = native ? null : this.storage.temporaryDir("compare");
        const translationPath = native ? PathUtils.join(native.root, "translated.pdf") : PathUtils.join(staging, "translation.pdf");
        try {
          if (native) {
            await this.storage.copyFile(PathUtils.join(native.root, "bilingual.pdf"), outputPath);
          } else {
            await this.storage.ensureDir(staging);
            await this.printWorkbenchPDF(runtime, {
              pane: "translation",
              layout: true,
              path: translationPath,
              expectedPages: payload.expectedPages,
              layoutPaper: payload.layoutPaper
            });
            await this.createLayoutComparisonPDF(sourcePath, translationPath, outputPath);
          }
          try {
            await this.addLayoutAttachmentLinks({ ...context, filePath: sourcePath }, translationPath, outputPath, native,
              { ...payload, comparisonOnly: true });
          } catch (error) {
            this.log("对照PDF导航写入已部分跳过：" + (error?.message || error));
          }
          const stat = await this.storage.stat(outputPath);
          const opened = await this.openExportLocation(outputPath);
          return { cancelled: false, path: outputPath, size: Number(stat?.size || 0), opened };
        }
        finally {
          if (staging) await this.storage.remove(staging, true);
        }
      }
      finally { release?.(); }
    }

    async exportPDFPages(runtime, payload = {}, signal = null, emit = null) {
      const release = this.storage?.beginActivity?.();
      try {
        const context = await this.attachmentContext(runtime.attachmentID);
        const outputDir = await this.selectDirectoryExportPath(runtime.window, "选择文献页面图导出文件夹");
        if (!outputDir) return { cancelled: true };
        const renderer = this.deepSeekWebProvider?.pageRenderer;
        if (!renderer?.renderPagesToDirectory) throw new Error("当前环境没有可用的PDF页面渲染器");
        const result = await renderer.renderPagesToDirectory(runtime, outputDir, {
          stem: U.safeStem(context.title || PathUtils.filename(context.filePath) || "document", 90),
          signal,
          emit
        });
        const opened = await this.openExportLocation(outputDir, true);
        return { cancelled: false, path: outputDir, ...result, opened };
      }
      finally { release?.(); }
    }

    async createGeneratedPDFAttachment(context, filePath, title) {
      const parent = context.parent?.isRegularItem?.() ? context.parent : null;
      const parentItemID = parent?.id || false;
      const attachment = await Zotero.Attachments.importFromFile({
        file: U.createLocalFile(filePath),
        parentItemID,
        libraryID: context.attachment.libraryID,
        title
      });
      return attachment;
    }

    async removeGeneratedPDFAttachments(documentID) {
      const registry = await this.storage.readJSON(this.storage.path(documentID, "generated-pdfs.json"), []);
      if (!Array.isArray(registry)) throw new Error("生成的 PDF 关联记录异常，已停止清理");
      const keys = [...new Set(registry.flatMap(entry => [entry?.translationKey, entry?.comparisonKey]).filter(Boolean))];
      const source = this.storage.parseDocumentID(documentID);
      if (!source) throw new Error("无法确认原文献身份，已停止清理生成的 PDF");
      const original = Zotero.Items.getByLibraryAndKey(source.libraryID, source.key);
      const ids = [];
      for (const key of keys) {
        const item = Zotero.Items.getByLibraryAndKey(source.libraryID, key);
        if (!item || item.deleted) continue;
        // 仅信任生成记录，且禁止记录指向原文或其他条目的附件。
        if (item.key === source.key || item.libraryID !== source.libraryID || !item.isAttachment()
          || String(item.attachmentContentType || "").toLowerCase() !== "application/pdf"
          || (original && (item.parentID || false) !== (original.parentID || false))) {
          throw new Error("生成的 PDF 关联信息异常，已停止清理以避免误删附件");
        }
        ids.push(item.id);
      }
      // 旧版没有关联记录，按当前文献的完整生成标题识别各语言的残留 PDF。
      const parent = original?.parentID ? Zotero.Items.get(original.parentID) : null;
      if (parent?.isRegularItem?.()) {
        const stem = U.safeStem(displayTitle(parent, original), 90);
        const suffixes = [`-译文-${stem}`, `-译文对照版-${stem}`];
        for (const id of parent.getAttachments()) {
          const item = Zotero.Items.get(id);
          if (!item || item.deleted || item.key === source.key || item.libraryID !== source.libraryID
            || item.parentID !== parent.id || !item.isAttachment()
            || String(item.attachmentContentType || "").toLowerCase() !== "application/pdf") continue;
          const title = String(item.getField("title") || "");
          if (suffixes.some(suffix => title.endsWith(suffix) && title.length > suffix.length
            && U.safeStem(title.slice(0, -suffix.length), 32, "目标语言") === title.slice(0, -suffix.length))) ids.push(item.id);
        }
      }
      const uniqueIDs = [...new Set(ids)];
      if (uniqueIDs.length) await Zotero.Items.trashTx(uniqueIDs);
      return uniqueIDs;
    }

    async createLayoutComparisonPDF(sourcePath, translationPath, outputPath) {
      // IOUtils can return a Uint8Array from a different privileged realm.
      // pdf-lib validates the array using its own realm and otherwise can
      // interpret the foreign value as a numeric length (NaN). This mirrors
      // the proven normalization used by MinerU's long-PDF splitter.
      const normalizePDFBytes = value => value instanceof global.Uint8Array
        ? value
        : global.Uint8Array.from(value || []);
      const sourceBytes = normalizePDFBytes(await this.storage.readBytes(sourcePath));
      const translationBytes = normalizePDFBytes(await this.storage.readBytes(translationPath));
      const source = await PDFLib.PDFDocument.load(sourceBytes, { ignoreEncryption: true });
      const translation = await PDFLib.PDFDocument.load(translationBytes, { ignoreEncryption: true });
      const output = await PDFLib.PDFDocument.create();
      const count = Math.max(source.getPageCount(), translation.getPageCount());
      if (!count) throw new Error("无法生成空的排版译文对照版PDF");
      const margin = COMPARISON_MARGIN;
      const gutter = COMPARISON_GUTTER;
      for (let index = 0; index < count; index++) {
        const sourcePage = index < source.getPageCount() ? await output.embedPage(source.getPage(index)) : null;
        const translatedPage = index < translation.getPageCount() ? await output.embedPage(translation.getPage(index)) : null;
        const candidates = [sourcePage, translatedPage].filter(Boolean);
        const height = Math.max(...candidates.map(page => page.height));
        const halfWidth = Math.max(...candidates.map(page => page.width)) + margin * 2;
        const page = output.addPage([halfWidth * 2 + gutter, height + margin * 2]);
        const draw = (embedded, x) => {
          if (!embedded) return;
          // 译文的统一打印纸张可能多出底部留白；两侧使用相同物理比例并顶对齐。
          page.drawPage(embedded, {
            x: x + margin,
            y: margin + height - embedded.height,
            width: embedded.width,
            height: embedded.height
          });
        };
        draw(sourcePage, 0);
        draw(translatedPage, halfWidth + gutter);
      }
      await this.storage.writeBytes(outputPath, await output.save());
      return outputPath;
    }

    async addLayoutAttachmentLinks(context, translationPath, comparisonPath, native,
      { targetLanguage, pdfLinks, pdfPositions, comparisonOnly = false } = {}) {
      const read = async path => global.Uint8Array.from(await this.storage.readBytes(path));
      const translationBytes = await read(translationPath);
      const sourceBytes = await read(context.filePath);
      const pdfOptions = { ignoreEncryption: true, updateMetadata: false };
      const translation = await PDFLib.PDFDocument.load(translationBytes, pdfOptions);
      const translatedPages = translation.getPages();
      let pages = [];
      try {
        const { translations, formulaReplacements, meta } = await this.layout.loadTranslations(context.documentID, targetLanguage);
        const model = await this.layout.buildBaseModel(context.documentID, translations, formulaReplacements, meta);
        pages = model?.pages || [];
      } catch (error) {
        this.log("PDF书签识别已跳过：" + (error?.message || error));
      }
      const { sections, media, destinations } = PDFLinks.comparisonNavigation(pages, pdfPositions,
        native ? [] : translatedPages.map(page => page.getSize()));
      const mediaByID = new Map(media.filter(item => item.block.id).map(item => [item.block.id, item.target]));
      let original;
      let matchedLinks = [];
      try {
        const Renderer = LitMTrans.DeepSeekWeb.PDFPageRenderer;
        const lib = (this._pdfPageRenderer ||= new Renderer(this)).loadOwnPDFJS();
        if (!lib) throw new Error("无法加载 PDF.js");
        original = await PDFLinks.withDocument(lib, sourceBytes, PDFLinks.readOriginal);
        matchedLinks = await PDFLinks.withDocument(lib, translationBytes,
          doc => PDFLinks.readTranslation(doc, PDFLinks.focusOriginalMedia(original.links, media, true, destinations),
            native ? pages : [], media));
      } catch (error) {
        this.log("PDF链接识别已部分跳过：" + (error?.message || error));
      }

      const translationLinks = [...(pdfLinks || []).map(link => {
        const target = mediaByID.get(link.target?.id);
        return !link.target?.region && target?.region ? { ...link, target } : link;
      }), ...matchedLinks];
      const translatedLinkStyle = { underline: Boolean(native) };
      if (!comparisonOnly && translationLinks.length) {
        PDFLinks.addLinks(translation, translationLinks, PDFLinks.pageFrame, translatedLinkStyle);
        await this.storage.writeBytes(translationPath, await translation.save(), { atomic: true });
      }
      if (!sections.length && !translationLinks.length && !original?.links.length) return;
      const comparison = await PDFLib.PDFDocument.load(await read(comparisonPath), pdfOptions);
      const source = await PDFLib.PDFDocument.load(sourceBytes, pdfOptions);
      const sourcePages = source.getPages();
      const countsMatch = !native || (sourcePages.length === translatedPages.length && comparison.getPageCount() === translation.getPageCount());
      if (!countsMatch) return;

      const comparisonFrame = translated => (page, index) => {
        const originalPage = sourcePages[index], translatedPage = translatedPages[index];
        const pane = translated ? translatedPage : originalPage;
        if (!pane) return null;
        const mapPoint = translated ? PDFLinks.pageFrame(pane) : original?.frames[index];
        if (!mapPoint) return null;
        const height = pane.getHeight();
        if (native) {
          const crop = pane.getCropBox();
          const rotated = pane.getRotation().angle % 180 !== 0;
          const displayWidth = rotated ? crop.height : crop.width;
          const displayHeight = rotated ? crop.width : crop.height;
          return (x, y) => [(translated ? page.getWidth() - displayWidth : 0) + x * displayWidth,
            (page.getHeight() + displayHeight) / 2 - y * displayHeight];
        }
        const inset = translated ? page.getWidth() / 2 + COMPARISON_GUTTER / 2 + COMPARISON_MARGIN : COMPARISON_MARGIN;
        const offsetY = page.getHeight() - COMPARISON_MARGIN - height;
        return (x, y) => {
          const [left, bottom] = mapPoint(x, y);
          return [inset + left, offsetY + bottom];
        };
      };
      PDFLinks.addLinks(comparison, PDFLinks.focusOriginalMedia(original?.links || [], media),
        comparisonFrame(false), { avoidOverlap: false });
      PDFLinks.addLinks(comparison, translationLinks, comparisonFrame(true), translatedLinkStyle);
      PDFLinks.addOutline(comparison, sections, comparisonFrame(true));
      await this.storage.writeBytes(comparisonPath, await comparison.save(), { atomic: true });
    }

    async createLayoutPDFAttachments(runtime, payload = {}) {
      this.layoutPDFTasks ||= new Map();
      const key = Number(runtime.attachmentID);
      const previous = this.layoutPDFTasks.get(key);
      const task = (async () => {
        if (previous) await previous.catch(() => {});
        return this.generateLayoutPDFAttachments(runtime, payload);
      })();
      this.layoutPDFTasks.set(key, task);
      try { return await task; }
      finally { if (this.layoutPDFTasks.get(key) === task) this.layoutPDFTasks.delete(key); }
    }

    generatedPDFHasUserContent(item) {
      return Boolean((item?.isFileAttachment?.() !== false && item?.getAnnotations?.().length) || item?.getNotes?.().length
        || String(item?.getNote?.() || "").trim());
    }

    async layoutPDFAttachmentState(context, language) {
      const registryPath = this.storage.path(context.documentID, "generated-pdfs.json");
      const savedRegistry = await this.storage.readJSON(registryPath, []);
      const registry = Array.isArray(savedRegistry) ? savedRegistry : [];
      const stem = U.safeStem(context.title || context.attachment.attachmentFilename || "document", 90);
      const targetLanguage = U.safeStem(
        U.normalizeLanguageName(language || this.getSettings().targetLanguage, "简体中文"),
        32,
        "目标语言"
      );
      const translationTitle = `${targetLanguage}-译文-${stem}`;
      const comparisonTitle = `${targetLanguage}-译文对照版-${stem}`;
      const titles = new Set([translationTitle, comparisonTitle]);
      const sameTitleIDs = (context.parent?.isRegularItem?.() ? context.parent.getAttachments?.() || [] : [])
        .map(id => Zotero.Items.get(id))
        .filter(item => item && !item.deleted && item.id !== context.attachment.id
          && item.libraryID === context.attachment.libraryID && item.parentID === context.parent.id
          && item.isAttachment?.() && String(item.attachmentContentType || "").toLowerCase() === "application/pdf"
          && titles.has(item.getField("title")))
        .map(item => item.id);
      const pdfTitles = new Map(sameTitleIDs.map(id => [id, Zotero.Items.get(id).getField("title")]));
      for (const entry of registry) {
        if (entry.targetLanguage !== targetLanguage) continue;
        for (const [key, title] of [["translationKey", translationTitle], ["comparisonKey", comparisonTitle]]) {
          if (!entry[key]) continue;
          const item = Zotero.Items.getByLibraryAndKey(context.attachment.libraryID, entry[key]);
          if (item && !item.deleted && item.id !== context.attachment.id) pdfTitles.set(item.id, title);
        }
      }
      const priorIDs = [...pdfTitles.keys()];
      const hasPair = new Set(pdfTitles.values()).size === 2;
      return { registryPath, registry, targetLanguage, translationTitle, comparisonTitle, sameTitleIDs, priorIDs, hasPair };
    }

    async generateLayoutPDFAttachments(runtime, payload = {}) {
      const release = this.storage?.beginActivity?.();
      try {
        const context = await this.attachmentContext(runtime.attachmentID);
        if (U.extension(context.filePath) !== ".pdf") throw new Error("排版译文PDF附件仅支持PDF原文");
        const layoutPDFIdentity = String(payload.layoutIdentity || "");
        if (!layoutPDFIdentity) throw new Error("缺少已完成排版译文的版本标识");
        const documentMeta = await this.storage.getDocumentMeta(context.documentID);
        const parseRevisionID = LitMTrans.ParserLineage.parseRevisionID(context.documentID, documentMeta);
        if (payload.parseRevisionID && payload.parseRevisionID !== parseRevisionID) throw new Error("解析结果已变化，请刷新文献后重新导出");
        const { registryPath, registry, targetLanguage, translationTitle, comparisonTitle, sameTitleIDs, priorIDs }
          = await this.layoutPDFAttachmentState(context, payload.targetLanguage);
        const replaceExisting = payload.replaceExisting === true;
        const candidates = new Set([
          ...sameTitleIDs.map(id => Zotero.Items.get(id)),
          ...registry.flatMap(entry => [entry.translationKey, entry.comparisonKey].filter(Boolean)
            .map(key => Zotero.Items.getByLibraryAndKey(context.attachment.libraryID, key)))
        ].filter(item => item && !item.deleted));
        await Promise.all([...candidates].map(async item => {
          await item.loadDataType?.("childItems");
          await item.loadDataType?.("note");
        }));
        const force = Boolean(payload.force);
        const existing = !force && registry.find(entry => entry.targetLanguage === targetLanguage
          && entry.parseRevisionID === parseRevisionID && entry.layoutIdentity === layoutPDFIdentity);
        if (existing) {
          const translation = Zotero.Items.getByLibraryAndKey(context.attachment.libraryID, existing.translationKey);
          const comparison = Zotero.Items.getByLibraryAndKey(context.attachment.libraryID, existing.comparisonKey);
          if (translation && !translation.deleted && comparison && !comparison.deleted) {
            const duplicateIDs = sameTitleIDs.filter(id => id !== translation.id && id !== comparison.id
              && !this.generatedPDFHasUserContent(Zotero.Items.get(id)));
            if (replaceExisting && duplicateIDs.length) await Zotero.Items.trashTx(duplicateIDs);
            await this.storage.setDocumentMeta(context.documentID, { layoutPDFIdentity, tablePDFPending: false, imagePDFPending: false });
            return { translationAttachmentID: translation.id, comparisonAttachmentID: comparison.id,
              translationTitle, comparisonTitle, cached: true };
          }
        }
        if (priorIDs.length && !replaceExisting) return { cancelled: true };
        const staging = this.storage.temporaryDir("layoutpdf");
        const translationPath = PathUtils.join(staging, `${translationTitle}.pdf`);
        const comparisonPath = PathUtils.join(staging, `${comparisonTitle}.pdf`);
        try {
          await this.storage.ensureDir(staging);
          const native = documentMeta?.parseProvider === "babeldoc" ? await this.getNativeLayoutPDF(context, targetLanguage) : null;
          if (native) {
            await this.storage.copyFile(PathUtils.join(native.root, "translated.pdf"), translationPath);
            await this.storage.copyFile(PathUtils.join(native.root, "bilingual.pdf"), comparisonPath);
          } else {
            await this.printWorkbenchPDF(runtime, {
              pane: "translation",
              layout: true,
              path: translationPath,
              expectedPages: payload.expectedPages,
              layoutPaper: payload.layoutPaper
            });
            await this.createLayoutComparisonPDF(context.filePath, translationPath, comparisonPath);
          }
          try {
            await this.addLayoutAttachmentLinks(context, translationPath, comparisonPath, native, { ...payload, targetLanguage });
          } catch (error) {
            this.log("PDF附件链接写入已部分跳过：" + (error?.message || error));
          }
          const belongsToLanguage = entry => entry.targetLanguage === targetLanguage;
          // 兼容没有归属记录的旧版附件；同名 PDF 与已登记附件在新结果保存后一起替换。
          const existingIDs = priorIDs.filter(id => !this.generatedPDFHasUserContent(Zotero.Items.get(id)));
          if (existingIDs.length && typeof Zotero.Items.trashTx !== "function") throw new Error("无法替换已有的排版PDF附件");
          const createdIDs = [];
          let registryWritten = false;
          let translationAttachment, comparisonAttachment;
          try {
            translationAttachment = await this.createGeneratedPDFAttachment(context, translationPath, translationTitle);
            createdIDs.push(translationAttachment.id);
            comparisonAttachment = await this.createGeneratedPDFAttachment(context, comparisonPath, comparisonTitle);
            createdIDs.push(comparisonAttachment.id);
            await this.storage.writeJSON(registryPath, [
              ...registry.filter(entry => !belongsToLanguage(entry) || [entry.translationKey, entry.comparisonKey].some(key =>
                key && this.generatedPDFHasUserContent(Zotero.Items.getByLibraryAndKey(context.attachment.libraryID, key)))),
              { parseRevisionID, targetLanguage, provider: documentMeta?.parseProvider || "mineru",
                model: documentMeta?.parseModel || "vlm", layoutIdentity: layoutPDFIdentity,
                translationKey: translationAttachment.key, comparisonKey: comparisonAttachment.key }
            ]);
            registryWritten = true;
            // 两份新附件均保存成功后，以同一事务移走旧附件。
            if (existingIDs.length) await Zotero.Items.trashTx(existingIDs);
          }
          catch (error) {
            if (registryWritten) {
              try { await this.storage.writeJSON(registryPath, registry); }
              catch (restoreError) { this.log?.(`PDF归属记录恢复失败：${restoreError}`); }
            }
            // 仅清理本次未完成的新附件；由Zotero同时清理附件记录与存储文件。
            if (createdIDs.length) {
              try { await Zotero.Items.erase(createdIDs); }
              catch (cleanupError) { throw new Error(`${error.message || error}；新附件清理失败：${cleanupError.message || cleanupError}`); }
            }
            throw error;
          }
          await this.storage.setDocumentMeta(context.documentID, { layoutPDFIdentity, tablePDFPending: false, imagePDFPending: false });
          return {
            translationAttachmentID: translationAttachment.id,
            comparisonAttachmentID: comparisonAttachment.id,
            translationTitle,
            comparisonTitle
          };
        }
        finally {
          await this.storage.remove(staging, true);
        }
      }
      finally { release?.(); }
    }

    async openFromCurrentSelection(win) {
      try {
        const item = win?.ZoteroPane?.getSelectedItems?.()[0];
        if (!item) throw new Error(localize("请先选择一个带有附件的条目", "Select an item with an attachment first"));
        return await this.openWorkbench(item, { window: win });
      }
      catch (error) {
        this.alert(error.message, win);
      }
    }

    alert(message, win = null) {
      const target = win || Zotero.getMainWindow?.() || Services.wm.getMostRecentWindow("navigator:browser");
      try {
        const doc = target?.document;
        if (!doc?.createXULElement || !doc.documentElement) throw new Error("当前Zotero窗口无法显示提示");
        const panel = doc.createXULElement("panel");
        panel.setAttribute("type", "arrow");
        panel.setAttribute("noautohide", "true");
        panel.setAttribute("role", "alertdialog");
        panel.style.cssText = "max-width: min(560px, calc(100vw - 32px));";

        const box = doc.createXULElement("vbox");
        box.setAttribute("flex", "1");
        box.style.cssText = "padding: 14px; gap: 10px;";
        const title = doc.createXULElement("label");
        title.setAttribute("value", "LitMTrans");
        title.style.cssText = "font-weight: 600;";
        const text = doc.createXULElement("description");
        text.textContent = String(message || "");
        text.style.cssText = "white-space: pre-wrap; max-width: 520px;";
        const button = doc.createXULElement("button");
        button.setAttribute("label", localize("确定", "OK"));
        button.addEventListener("command", () => panel.hidePopup());
        panel.addEventListener("popuphidden", () => panel.remove(), { once: true });
        box.append(title, text, button);
        panel.appendChild(box);
        doc.documentElement.appendChild(panel);
        panel.openPopupAtScreen(target.screenX + Math.max(24, (target.outerWidth - 360) / 2), target.screenY + Math.max(24, (target.outerHeight - 180) / 2), false);
        button.focus();
        return;
      }
      catch (error) {
        // Never fall back to the native prompt service: its Windows dialog
        // plays the system notification sound. Logging keeps this failure visible
        // without reintroducing an audible notification path.
        Zotero.logError?.(new Error(`LitMTrans notification: ${String(message || "")}`));
        this.log(`Unable to show silent notification: ${error}`);
      }
    }

    switchParseProviderToPaddle() {
      U.setPref("parseProvider", "paddle");
      const settings = this.getSettings();
      this.log("已自动切换解析服务为 PaddleOCR");
      return settings;
    }

    async refreshBabelDocStatus(customDir = "") {
      if (!this.babeldoc) return null;
      const status = await this.babeldoc.getStatus(customDir);
      if (status.dir === this.storage.babelDocParserDir()) this._babelDocStatus = status;
      return status;
    }

    async selectBabelDocDir(win = null, previewOnly = false) {
      const selected = await this.selectDirectoryExportPath(win, "选择BabelDoc 本地解析包保存目录");
      if (!selected) {
        return { cancelled: true, ...(await this.refreshBabelDocStatus() || {}) };
      }
      const dir = await this.babeldoc.resolveInstallDir(selected);
      if (!previewOnly) this.babeldoc.setInstallDir(dir);
      const status = await this.refreshBabelDocStatus(dir);
      return { cancelled: false, ...(status || {}), settings: this.getSettings() };
    }

    async selectBabelDocZipFile(win = null) {
      const target = win?.document ? win : Zotero.getMainWindow?.() || Services.wm.getMostRecentWindow("navigator:browser");
      const FilePicker = filePickerClass();
      if (FilePicker) {
        const picker = new FilePicker();
        picker.init(target, localize("选择BabelDoc 本地解析包压缩文件 (.zip)", "Select BabelDoc parser package (.zip)"), picker.modeOpen);
        picker.appendFilter("ZIP Archive", "*.zip");
        const result = await picker.show();
        return result === picker.returnOK ? { cancelled: false, path: filePickerPath(picker) } : { cancelled: true, path: "" };
      }
      const picker = Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
      initNativeFilePicker(picker, target, localize("选择BabelDoc 本地解析包压缩文件 (.zip)", "Select BabelDoc parser package (.zip)"), Ci.nsIFilePicker.modeOpen);
      picker.appendFilter("ZIP Archive", "*.zip");
      const result = await new Promise(resolve => picker.open(resolve));
      return result === Ci.nsIFilePicker.returnOK && picker.file?.path
        ? { cancelled: false, path: String(picker.file.path) }
        : { cancelled: true, path: "" };
    }

    async installBabelDocPackage(payload = {}, emit = null, signal = null) {
      if (!this.babeldoc) throw new Error("BabelDoc 本地解析模块未就绪");
      const { targetDir, zipPath } = payload;
      const status = await this.babeldoc.installPackage({ targetDir, zipPath }, emit, signal);
      this._babelDocStatus = status;
      return { ok: true, status, settings: this.getSettings() };
    }

    openBabelDocDir(dir = "") {
      const target = String(dir || this.storage.babelDocParserDir?.() || "").trim();
      if (!target) return { opened: false };
      return { opened: this.storage.openFolder(target) };
    }

    async getImageOCRReadiness(parseProvider = U.getPref("parseProvider", "mineru") || "mineru") {
      const mode = LitMTrans.LayoutImages.resolveImageOCRMode(parseProvider);
      if (mode !== "local") {
        return { parseProvider, mode, ready: true, totalBytes: 0, missingBytes: 0 };
      }
      const status = await this.storage.getLocalOCRStatus();
      return { parseProvider, mode, ...status };
    }

    async confirmLocalOCRReadiness({ parseProvider } = {}) {
      const win = this.activeMainWindow() || [...this.windows][0] || null;
      const doc = win?.document;
      if (!doc?.createXULElement || !doc.documentElement) return "cancel";
      return new Promise(resolve => {
        const panel = doc.createXULElement("panel");
        panel.setAttribute("type", "arrow");
        panel.setAttribute("noautohide", "true");
        panel.setAttribute("role", "alertdialog");
        panel.style.cssText = "max-width: min(580px, calc(100vw - 32px));";
        const box = doc.createXULElement("vbox");
        box.style.cssText = "padding: 14px; gap: 10px;";
        const title = doc.createXULElement("label");
        title.setAttribute("value", "准备本地图片文字识别");
        title.style.cssText = "font-weight: 600;";
        const description = doc.createXULElement("description");
        description.textContent = parseProvider === "babeldoc"
          ? "翻译 BabelDoc 图中文字需要下载本地图片识别模型（约36MB）。"
          : "当前解析服务为MinerU，启用“翻译图片”需要下载本地图片识别模型（约36MB），或直接切换为Paddle解析服务进行云端识别。";
        description.style.cssText = "white-space: pre-wrap; max-width: 540px;";
        const buttons = doc.createXULElement("hbox");
        buttons.style.cssText = "gap: 8px; justify-content: flex-end;";
        const cancel = doc.createXULElement("button");
        cancel.setAttribute("label", "暂不识别");
        const toPaddle = doc.createXULElement("button");
        toPaddle.setAttribute("label", "切换为Paddle");
        const download = doc.createXULElement("button");
        download.setAttribute("label", "下载本地模型");
        let answered = false;
        const finish = answer => {
          if (answered) return;
          answered = true;
          resolve(answer);
          try { panel.hidePopup(); } catch (_) { panel.remove(); }
        };
        cancel.addEventListener("command", () => finish("cancel"));
        toPaddle.addEventListener("command", () => finish("paddle"));
        download.addEventListener("command", () => finish("download"));
        panel.addEventListener("popuphidden", () => {
          panel.remove();
          if (!answered) {
            answered = true;
            resolve("cancel");
          }
        });
        buttons.append(cancel);
        if (parseProvider !== "babeldoc") buttons.append(toPaddle);
        buttons.append(download);
        box.append(title, description, buttons);
        panel.append(box);
        doc.documentElement.append(panel);
        panel.openPopup(doc.documentElement, "after_start", 16, 16, false, false);
      });
    }

    async confirmEdgeModelDownload(sourceLanguage, targetLanguage) {
      const win = this.activeMainWindow() || [...this.windows][0] || null;
      const doc = win?.document;
      if (!doc?.createXULElement || !doc.documentElement) return false;
      return new Promise(resolve => {
        const panel = doc.createXULElement("panel");
        panel.setAttribute("type", "arrow");
        panel.setAttribute("noautohide", "true");
        panel.setAttribute("role", "alertdialog");
        panel.style.cssText = "max-width: min(580px, calc(100vw - 32px));";
        const box = doc.createXULElement("vbox");
        box.style.cssText = "padding: 14px; gap: 10px;";
        const title = doc.createXULElement("label");
        title.setAttribute("value", "下载Edge本地翻译模型");
        title.style.cssText = "font-weight: 600;";
        const description = doc.createXULElement("description");
        description.textContent = `Edge本地翻译需要下载${String(sourceLanguage || "源语言")}→${String(targetLanguage || "目标语言")}的本地翻译模型。\n\n模型仅保存在当前隔离Zotero配置中，下载完成后可离线使用。是否现在下载？`;
        description.style.cssText = "white-space: pre-wrap; max-width: 540px;";
        const buttons = doc.createXULElement("hbox");
        buttons.style.cssText = "gap: 8px; justify-content: flex-end;";
        const decline = doc.createXULElement("button");
        decline.setAttribute("label", localize("暂不下载", "Not now"));
        const approve = doc.createXULElement("button");
        approve.setAttribute("label", localize("下载", "Download"));
        let answered = false;
        const finish = answer => {
          if (answered) return;
          answered = true;
          resolve(Boolean(answer));
          try { panel.hidePopup(); } catch (_) { panel.remove(); }
        };
        decline.addEventListener("command", () => finish(false));
        approve.addEventListener("command", () => finish(true));
        panel.addEventListener("popuphidden", () => {
          panel.remove();
          if (!answered) finish(false);
        }, { once: true });
        buttons.append(decline, approve);
        box.append(title, description, buttons);
        panel.appendChild(box);
        doc.documentElement.appendChild(panel);
        panel.openPopupAtScreen(win.screenX + Math.max(24, (win.outerWidth - 420) / 2), win.screenY + Math.max(24, (win.outerHeight - 220) / 2), false);
        approve.focus();
      });
    }

    openWorkbenchSafely(itemOrID, options = {}) {
      void this.openWorkbench(itemOrID, options).catch(error => {
        Zotero.logError(error);
        this.alert(error.message, options.window);
      });
    }

    registerReaderIntegrations() {
      const register = (type, handler) => {
        try {
          if (typeof Zotero.Reader?.registerEventListener !== "function") return false;
          Zotero.Reader.registerEventListener(type, handler, this.id);
          this.readerHandlers.push([type, handler]);
          return true;
        }
        catch (error) {
          this.log(`Reader integration ${type} is unavailable: ${error}`);
          return false;
        }
      };

      register("renderToolbar", event => {
        const { reader, doc, append } = event;
        this.ensureReaderComparisonDarkSupport(reader);
        // Zotero may ask an add-on to render the same Reader toolbar again
        // after a tab refresh or a development reload.  The callback is
        // append-only, so guard the document rather than creating a duplicate
        // workbench entry point on every notification.
        if (doc.getElementById("litmtrans-reader-toolbar-button")) return;
        const button = doc.createElement("button");
        button.id = "litmtrans-reader-toolbar-button";
        button.type = "button";
        button.className = "toolbar-button";
        button.title = localize("打开LitMTrans，阅读原文与译文并进行文献对话", "Open LitMTrans to read, translate, and discuss the document");
        button.setAttribute("aria-label", button.title);
        // This SVG trace is loaded with the privileged plugin scripts before
        // this callback runs, so Reader needs no runtime resource request.
        button.innerHTML = LitMTrans.readerToolbarIconSVG || "▤";
        const svg = button.firstElementChild;
        if (svg?.tagName?.toLowerCase() === "svg") {
          svg.setAttribute("width", "19");
          svg.setAttribute("height", "19");
          svg.setAttribute("style", "display:block");
        }
        else {
          button.style.color = "#9b0e18";
          button.style.fontSize = "19px";
          button.style.fontWeight = "700";
        }
        button.style.cssText = "display:inline-flex;align-items:center;justify-content:center;min-width:28px;width:28px;height:28px;padding:0;white-space:nowrap";
        button.addEventListener("click", () => {
          const itemID = this.readerItemID(reader, event.params);
          if (itemID) this.openWorkbenchSafely(itemID, { window: reader._window || Zotero.getMainWindow?.() });
        });
        append(button);
      });

      register("renderTextSelectionPopup", event => {
        if (!Boolean(U.getPref("showNativeReaderAskAI", true))) return;
        const text = String(event.params?.annotation?.text || event.params?.text || "").trim();
        if (!text) return;
        const { reader, doc, append } = event;
        const button = doc.createElement("button");
        button.type = "button";
        button.className = "toolbar-button";
        button.title = localize("把选中文本发送到当前文献对话", "Send the selected text to the document conversation");
        button.setAttribute("aria-label", button.title);
        button.innerHTML = LitMTrans.readerToolbarIconSVG || "";
        const svg = button.querySelector("svg");
        if (svg) {
          svg.setAttribute("width", "16");
          svg.setAttribute("height", "16");
          svg.setAttribute("aria-hidden", "true");
          svg.style.cssText = "display:block;flex:0 0 16px";
        }
        const label = doc.createElement("span");
        label.textContent = localize("询问AI", "Ask AI");
        label.style.cssText = "display:block;white-space:nowrap;line-height:1.2";
        button.appendChild(label);
        button.style.cssText = "display:inline-flex;align-items:center;justify-content:center;gap:5px;min-width:max-content;width:auto;max-width:none;height:30px;padding:4px 9px;white-space:nowrap;overflow:visible";
        button.addEventListener("click", () => {
          const pane = reader._litmtransPane === "translation" ? "translation" : "source";
          const itemID = pane === "translation" ? reader._runtime?.attachmentID : this.readerItemID(reader, event.params);
          const annotation = event.params?.annotation || {};
          const rawPageLabel = String(annotation.pageLabel || "").trim();
          let annotationPosition = annotation.position;
          if (typeof annotationPosition === "string") {
            try { annotationPosition = JSON.parse(annotationPosition); }
            catch (_) { annotationPosition = null; }
          }
          const rawPageIndex = Number(
            annotation.pageIndex
            ?? annotationPosition?.pageIndex
            ?? event.params?.pageIndex
          );
          const numericPageLabel = Number(rawPageLabel);
          const physicalPage = Number.isFinite(rawPageIndex)
            ? rawPageIndex + 1
            : (Number.isFinite(numericPageLabel) && numericPageLabel > 0 ? numericPageLabel : 0);
          // The external Reader event can be wrapped differently between
          // Zotero releases. Geometry is an enhancement only: it must never
          // prevent the Ask AI action from opening the LitMTrans task.
          let pdfRects = [];
          let pdfRawRects = [];
          try {
            pdfRawRects = Array.from(annotationPosition?.rects || [])
              .map(rect => Array.from(rect || []).slice(0, 4).map(Number))
              .filter(rect => rect.length === 4 && rect.every(Number.isFinite));
            const pdfView = reader?._internalReader?._primaryView;
            const pdfWindow = pdfView?._iframeWindow;
            const pageView = pdfWindow?.PDFViewerApplication?.pdfViewer?.getPageView?.(
              Number.isFinite(rawPageIndex) ? Math.max(0, Math.trunc(rawPageIndex)) : 0
            );
            const viewport = pageView?.viewport;
            pdfRects = (Array.isArray(annotationPosition?.rects) ? annotationPosition.rects : [])
              .map(rect => Array.isArray(rect) ? rect.map(Number) : [])
              .filter(rect => rect.length >= 4 && rect.slice(0, 4).every(Number.isFinite))
              .map(rect => {
                const converted = viewport?.convertToViewportRectangle?.(rect.slice(0, 4));
                if (!Array.isArray(converted) || !viewport?.width || !viewport?.height) return null;
                const left = Math.min(converted[0], converted[2]);
                const top = Math.min(converted[1], converted[3]);
                return {
                  x: Math.max(0, Math.min(1, left / viewport.width)),
                  y: Math.max(0, Math.min(1, top / viewport.height)),
                  width: Math.max(.001, Math.min(1, Math.abs(converted[2] - converted[0]) / viewport.width)),
                  height: Math.max(.001, Math.min(1, Math.abs(converted[3] - converted[1]) / viewport.height))
                };
              })
              .filter(Boolean);
          }
          catch (error) {
            this.log(`无法读取Zotero PDF选区坐标，将仅按页码定位：${error}`);
          }
          if (itemID) this.openWorkbenchSafely(itemID, {
            window: reader._window || Zotero.getMainWindow?.(),
            quote: {
              type: "text",
              text,
              pane,
              readerMode: "zotero-reader",
              origin: "zotero-reader",
              page: physicalPage,
              pageLabel: rawPageLabel || (physicalPage ? String(physicalPage) : ""),
              nativePageIndex: Number.isFinite(rawPageIndex) ? Math.max(0, Math.trunc(rawPageIndex)) : null,
              nativePDFRevision: reader._litmtransPDFRevision || "",
              pdfRects,
              pdfRawRects,
              pdfReaderView: "both",
              title: localize("Zotero阅读器选文", "Zotero Reader selection")
            }
          });
        });
        append(button);
      });

      register("createViewContextMenu", event => {
        try {
          if (this.isWorkbenchReader(event?.reader)) return;
          const itemID = this.readerItemID(event?.reader, event?.params);
          if (!itemID) return;
          event.append({
            label: localize("在LitMTrans中打开", "Open in LitMTrans"),
            onCommand: () => this.openWorkbenchSafely(itemID, { window: event?.reader?._window || Zotero.getMainWindow?.() })
          });
        } catch (error) {
          this.log(`createViewContextMenu error: ${error?.message || error}`);
        }
      });

      const existingReaders = Array.isArray(Zotero.Reader?._readers) ? Zotero.Reader._readers : [];
      for (const reader of existingReaders) {
        this.ensureReaderComparisonDarkSupport(reader);
      }
    }

    async generatedPDFReaderKind(itemID) {
      return (await this.generatedPDFOrigin(Zotero.Items.get(itemID)))?.kind || false;
    }

    async generatedPDFOrigin(item) {
      if (!item || item.deleted || !item.isAttachment?.()
        || String(item.attachmentContentType || "").toLowerCase() !== "application/pdf") return false;
      const parent = item.parentID ? Zotero.Items.get(item.parentID) : null;
      const sources = parent?.getAttachments
        ? parent.getAttachments().map(id => Zotero.Items.get(id))
        : (await this.storage.list(this.storage.documentsRoot)).map(directory => {
          const source = this.storage.parseDocumentID(PathUtils.filename(directory));
          return source && source.libraryID === item.libraryID
            ? Zotero.Items.getByLibraryAndKey(source.libraryID, source.key) : null;
        });
      for (const source of sources) {
        if (!source || source.deleted || source.id === item.id || !source.isAttachment?.()
          || source.libraryID !== item.libraryID || (source.parentID || false) !== (item.parentID || false)) continue;
        const registry = await this.storage.readJSON(this.storage.path(this.storage.documentID(source), "generated-pdfs.json"), []);
        if (!Array.isArray(registry)) continue;
        if (registry.some(entry => entry?.comparisonKey === item.key)) return { source, kind: "comparison" };
        if (registry.some(entry => entry?.translationKey === item.key)) return { source, kind: "translation" };
      }
      return false;
    }

    async ensureReaderComparisonDarkSupport(reader) {
      if (!reader || this.isWorkbenchReader(reader) || this._cajShuttingDown) return;
      this.readerComparisonBindings ||= new Map();
      if (this.readerComparisonBindings.has(reader)) return;
      const cleanups = [];
      let disposed = false;
      const dispose = () => {
        if (disposed) return;
        disposed = true;
        for (const cleanup of cleanups.splice(0).reverse()) {
          try { cleanup(); } catch (_) {}
        }
        if (this.readerComparisonBindings.get(reader) === dispose) this.readerComparisonBindings.delete(reader);
      };
      this.readerComparisonBindings.set(reader, dispose);
      try {
        const itemID = this.readerItemID(reader);
        const kind = await this.generatedPDFReaderKind(itemID);
        if (!kind) { dispose(); return; }
        await reader._waitForReader?.();
        await reader._initPromise;
        if (disposed || this._cajShuttingDown || this.readerItemID(reader) !== itemID) { dispose(); return; }
        const active = () => !disposed && !this._cajShuttingDown && this.readerItemID(reader) === itemID;
        const attached = new WeakSet();
        const attachWindow = win => {
          if (!win || attached.has(win) || !active()) return;
          const cleanup = this.patchReaderViewerWindow(win, active, kind);
          if (cleanup) { attached.add(win); cleanups.push(cleanup); }
        };
        for (const view of [reader._internalReader?._primaryView, reader._internalReader?._secondaryView]) {
          if (!view) continue;
          attachWindow(view._iframeWindow);
          if (view._iframe) {
            const onLoad = () => attachWindow(view._iframe.contentWindow);
            view._iframe.addEventListener("load", onLoad);
            cleanups.push(() => view._iframe.removeEventListener("load", onLoad));
          }
        }
        const outer = reader._iframeWindow;
        if (outer?.addEventListener) {
          outer.addEventListener("unload", dispose, { once: true });
          cleanups.push(() => outer.removeEventListener("unload", dispose));
        }
      } catch (error) {
        dispose();
        this.log("对照PDF暗色适配已跳过：" + (error?.message || error));
      }
    }

    patchReaderViewerWindow(win, active, kind) {
      win = win?.wrappedJSObject || win;
      const app = win?.PDFViewerApplication;
      const bus = app?.eventBus;
      if (!bus?._on || !bus?._off || typeof active !== "function") return null;
      try {
        // 像素循环在阅读器窗口内执行，避免逐像素穿过插件与窗口之间的包装。
        if (typeof Services !== "undefined") {
          Services.scriptloader.loadSubScriptWithOptions(`${this.rootURI}src/reader-image-theme.js`, { target: win });
        }
      } catch (error) { this.log(`阅读器图片着色模块未载入，沿用插件处理：${error?.message || error}`); }
      let disposed = false;
      const tasks = new Set();
      const taskCleanups = new Set();
      const pageHooks = new Map();
      const canvasCleanups = new Map();
      const hookPages = () => {
        for (const page of app.pdfViewer?._pages || []) {
          const original = page._getRenderingContext;
          if (typeof original !== "function" || pageHooks.has(page)) continue;
          const wrapped = Cu.exportFunction(function(...args) {
            const options = Cu.waiveXrays(original.call(this, ...args));
            if (!disposed && options.canvas && !options.transform?.[4] && !options.transform?.[5]) {
              canvasCleanups.get(page)?.();
              canvasCleanups.delete(page);
              if (active() && !(kind === "comparison" && options.viewport?.rotation)) {
                const restore = controller.patchReaderPageContext(win, options.canvas, active, kind);
                if (restore) canvasCleanups.set(page, restore);
              }
            }
            return options;
          }, win, { allowCrossOriginArguments: true });
          page._getRenderingContext = wrapped;
          pageHooks.set(page, () => {
            if (page._getRenderingContext === wrapped) page._getRenderingContext = original;
          });
        }
      };
      const controller = this;
      const onRender = event => {
        event = Cu.waiveXrays(event);
        // 仅接入完整页面的显示任务，不处理打印、缩略图和局部放大画布。
        if (disposed || !active() || event.source?.pageView) return;
        const task = event.source?.renderTask;
        if (!task || tasks.has(task)) return;
        const restore = canvasCleanups.get(event.source);
        if (restore) {
          canvasCleanups.delete(event.source);
          const cleanup = () => {
            restore();
            tasks.delete(task);
            taskCleanups.delete(cleanup);
          };
          tasks.add(task);
          taskCleanups.add(cleanup);
          const complete = Cu.exportFunction(cleanup, win, { allowCrossOriginArguments: true });
          void task.promise.then(complete, complete);
          return;
        }
        if (!task._internalRenderTask || (kind === "comparison" && event.source?.viewport?.rotation)) return;
        const original = task.onContinue;
        const blenderCleanups = new Map();
        const controller = this;
        const wrapped = Cu.exportFunction(function(...args) {
          try {
            const blender = task._internalRenderTask?.gfx?.blender;
            if (!disposed && active() && blender && !blenderCleanups.has(blender)) {
              const cleanup = controller.patchReaderComparisonBlender(win, blender, () => !disposed && active(), task._internalRenderTask.gfx, kind);
              blenderCleanups.set(blender, cleanup);
            }
          } catch (error) { controller.log("对照PDF页面适配已跳过：" + (error?.message || error)); }
          if (typeof original === "function") return original.call(this, ...args);
          return args[0]();
        }, win, { allowCrossOriginArguments: true });
        const cleanup = () => {
          if (task.onContinue === wrapped) task.onContinue = original;
          for (const restore of blenderCleanups.values()) restore?.();
          tasks.delete(task);
          taskCleanups.delete(cleanup);
        };
        task.onContinue = wrapped;
        tasks.add(task);
        taskCleanups.add(cleanup);
        const complete = Cu.exportFunction(cleanup, win, { allowCrossOriginArguments: true });
        void task.promise.then(complete, complete);
      };
      const dispose = () => {
        if (disposed) return;
        disposed = true;
        bus._off("pagerender", renderListener);
        bus._off("pagesinit", initListener);
        win.removeEventListener?.("unload", dispose);
        for (const cleanup of [...taskCleanups]) cleanup();
        for (const cleanup of canvasCleanups.values()) cleanup();
        for (const cleanup of pageHooks.values()) cleanup();
      };
      const renderListener = Cu.exportFunction(onRender, win, { allowCrossOriginArguments: true });
      const initListener = Cu.exportFunction(hookPages, win);
      bus._on("pagerender", renderListener);
      bus._on("pagesinit", initListener);
      hookPages();
      win.addEventListener?.("unload", dispose, { once: true });
      for (const page of app.pdfViewer?._pages || []) onRender({ source: page });
      // 已打开的对照附件只重绘一次；普通附件根本不会安装此监听。
      if (win.theme?.background && (app.pdfViewer?._pages || []).some(page => page.canvas)) {
        try {
          for (const page of app.pdfViewer._pages) page.reset?.();
          app.pdfViewer.update?.();
        } catch (_) {}
      }
      return dispose;
    }

    patchReaderPageContext(win, canvas, active, kind) {
      const ctx = Cu.waiveXrays(canvas.getContext("2d"));
      if (!ctx || !win.theme || Object.hasOwn(ctx, "drawImage")) return null;
      const nativeDraw = ctx.drawImage;
      const pageWidth = ctx.canvas.width, pageHeight = ctx.canvas.height;
      const comparison = kind === "comparison";
      let draw = nativeDraw;
      // Zotero 9初始化Blender时会为当前画布安装drawImage。保留其原调用链，只接管译文图片。
      const adapter = Object.assign(Object.create({
        get forceInversion() { return !!win.theme?.invertImages; },
        // 在插件端展开参数，避免让阅读器读取跨窗口数组。
        customDrawImage: args => draw.call(ctx, ...args)
      }), {
        ctx, pageWidth, pageHeight,
        origDrawImage: (...args) => nativeDraw.call(ctx, ...args),
        deleteCachedImage: () => ctx.fillRect(0, 0, 0, 0)
      });
      const translationBox = comparison
        ? { x: pageWidth / 2, y: 0, w: pageWidth / 2, h: pageHeight } : null;
      const restore = this.patchReaderComparisonBlender(win, adapter, active, null, kind, translationBox);
      if (!restore) return null;
      const wrapped = Cu.exportFunction((...args) => adapter.customDrawImage(args), win, { allowCrossOriginArguments: true });
      const get = Cu.exportFunction(() => draw === nativeDraw ? nativeDraw : wrapped, win);
      const set = Cu.exportFunction(value => { draw = value; }, win, { allowCrossOriginArguments: true });
      Object.defineProperty(ctx, "drawImage", { configurable: true, get, set });
      return () => {
        restore();
        if (Object.getOwnPropertyDescriptor(ctx, "drawImage")?.get !== get) return;
        delete ctx.drawImage;
        if (draw !== nativeDraw) ctx.drawImage = draw;
      };
    }

    patchReaderComparisonBlender(win, blender, active, graphics = null, kind = "comparison", translationBox = null) {
      const ctx = blender.ctx;
      const formBeginID = win.pdfjsLib?.OPS?.paintFormXObjectBegin;
      const formEndID = win.pdfjsLib?.OPS?.paintFormXObjectEnd;
      const constructPathID = win.pdfjsLib?.OPS?.constructPath;
      const fillID = win.pdfjsLib?.OPS?.fill;
      if (!ctx || typeof blender.customDrawImage !== "function" || typeof blender.origDrawImage !== "function"
        || typeof blender.deleteCachedImage !== "function"
        || Object.prototype.hasOwnProperty.call(blender, "customDrawImage")) return null;
      if (graphics && (typeof graphics.paintFormXObjectBegin !== "function" || typeof graphics.paintFormXObjectEnd !== "function"
        || !Array.isArray(graphics.baseTransformStack)
        || !Number.isInteger(formBeginID) || !Number.isInteger(formEndID)
        || graphics[formBeginID] !== graphics.paintFormXObjectBegin || graphics[formEndID] !== graphics.paintFormXObjectEnd
        || Object.prototype.hasOwnProperty.call(graphics, formBeginID) || Object.prototype.hasOwnProperty.call(graphics, formEndID)
        || Object.prototype.hasOwnProperty.call(graphics, "paintFormXObjectBegin")
        || Object.prototype.hasOwnProperty.call(graphics, "paintFormXObjectEnd"))) return null;
      const original = blender.customDrawImage;
      const parseColorRGB = str => {
        if (!str || typeof str !== "string") return null;
        if (str.startsWith("#")) {
          const hex = str.slice(1);
          const full = hex.length === 3 ? [...hex].map(c => c + c).join("") : hex;
          return [0, 2, 4].map(i => parseInt(full.slice(i, i + 2), 16));
        }
        const match = str.match(/\d+/g);
        return match && match.length >= 3 ? match.slice(0, 3).map(Number) : null;
      };

      const themeImage = (img, bgRGB, fgRGB, cacheKey, background) => {
        // PDF.js会用同一张临时画布依次绘制不同图片。
        const cacheable = typeof img.getContext !== "function";
        if (cacheable && img._litmtransPaperTheme && img._litmtransPaperThemeKey === cacheKey) return img._litmtransPaperTheme;
        const w = img.naturalWidth || img.width || 0;
        const h = img.naturalHeight || img.height || 0;
        if (!(w > 0 && h > 0)) return img;
        const off = win.document.createElement("canvas");
        off.width = w;
        off.height = h;
        const offCtx = off.getContext("2d");
        if (!offCtx) return img;
        offCtx.drawImage(img, 0, 0);
        const idata = offCtx.getImageData(0, 0, w, h);
        const recolor = win.LitMTransReaderImageTheme?.recolor || global.LitMTransReaderImageTheme.recolor;
        if (!recolor(idata.data, ...bgRGB, ...fgRGB, background)) return img;
        offCtx.putImageData(idata, 0, 0);
        if (cacheable) {
          try {
            img._litmtransPaperTheme = off;
            img._litmtransPaperThemeKey = cacheKey;
          } catch (_) {}
        }
        return off;
      };

      const prepareImage = args => {
        const bgRGB = parseColorRGB(win.theme?.background);
        const fgRGB = parseColorRGB(win.theme?.foreground);
        const pageW = blender.pageWidth, pageH = blender.pageHeight;
        const tfm = ctx.getTransform();
        if (!bgRGB?.every(Number.isFinite) || !fgRGB?.every(Number.isFinite)
          || !(pageW > 0 && pageH > 0) || Math.abs(tfm.b) > .001 || Math.abs(tfm.c) > .001) return null;
        let dx, dy, dw, dh;
        if (args.length === 3) [dx, dy, dw, dh] = [args[1], args[2], args[0].naturalWidth || args[0].width, args[0].naturalHeight || args[0].height];
        else if (args.length === 5) [dx, dy, dw, dh] = args.slice(1);
        // PDF.js缩小位图时，源矩形可能保留小数，画布尺寸则取整。
        else if (args.length === 9 && args[1] === 0 && args[2] === 0
          && Math.abs(args[3] - (args[0].naturalWidth || args[0].width)) < 1
          && Math.abs(args[4] - (args[0].naturalHeight || args[0].height)) < 1) [dx, dy, dw, dh] = args.slice(5);
        else return null;
        const x = Math.min(tfm.a * dx + tfm.e, tfm.a * (dx + dw) + tfm.e);
        const y = Math.min(tfm.d * dy + tfm.f, tfm.d * (dy + dh) + tfm.f);
        const w = Math.abs(tfm.a * dw), h = Math.abs(tfm.d * dh);
        if (!(w > 0 && h > 0) || ctx.globalAlpha !== 1 || ctx.globalCompositeOperation !== "source-over") return null;
        if (kind === "comparison" && graphics && !backgroundBounds) return null;
        const background = kind === "translation"
          ? x >= -1 && x <= 1 && y >= -1 && y <= 1 && w >= pageW * .95 && h >= pageH * .95
          : x >= pageW * .50 && x <= pageW * .60 && y >= 0 && y <= pageH * .08
          && w >= pageW * .30 && w < pageW * .50 && x + w >= pageW * .90 && x + w <= pageW * 1.01
          && h >= pageH * .70 && y + h <= pageH * 1.01;
        const box = backgroundBounds;
        // 局部图片必须完全落在本页已确认的译文底图内，左侧原文和未知图像保留宿主处理。
        if (!background && !(box && x >= box.x - 1 && y >= box.y - 1
          && x + w <= box.x + box.w + 1 && y + h <= box.y + box.h + 1)) return null;
        if (bgRGB.every(value => value === 255)) return null;
        const cacheKey = [win.theme.background, win.theme.foreground, background].join(":");
        const image = themeImage(args[0], bgRGB, fgRGB, cacheKey, background);
        return image !== args[0] ? { image, x, y, w, h, background } : null;
      };
      let enabled = true;
      let backgroundBounds = kind === "translation"
        ? { x: 0, y: 0, w: blender.pageWidth, h: blender.pageHeight } : translationBox;
      let beginListener = null, endListener = null;
      let pathListener = null;
      if (graphics && kind === "comparison") {
        const originalBegin = graphics.paintFormXObjectBegin;
        const originalEnd = graphics.paintFormXObjectEnd;
        beginListener = Cu.exportFunction(function(...args) {
          const result = originalBegin.call(this, ...args);
          if (!enabled || !active() || graphics.baseTransformStack.length !== 1) return result;
          backgroundBounds = null;
          const bbox = Cu.waiveXrays(args[args.length - 1]);
          const t = ctx.getTransform(), pageW = blender.pageWidth, pageH = blender.pageHeight;
          if (bbox?.length !== 4 || Math.abs(t.b) > .001 || Math.abs(t.c) > .001) return result;
          const x = Math.min(t.a * bbox[0] + t.e, t.a * bbox[2] + t.e);
          const y = Math.min(t.d * bbox[1] + t.f, t.d * bbox[3] + t.f);
          const w = Math.abs(t.a * (bbox[2] - bbox[0])), h = Math.abs(t.d * (bbox[3] - bbox[1]));
          // 生成器嵌入的顶层译文子页提供可信边界，兼容没有整页位图的旧附件。
          if (x >= pageW * .50 && x <= pageW * .60 && y >= 0 && y <= pageH * .08
            && w >= pageW * .30 && w < pageW * .50 && x + w >= pageW * .90 && x + w <= pageW * 1.01
            && h >= pageH * .70 && y + h <= pageH * 1.01) backgroundBounds = { x, y, w, h };
          return result;
        }, win, { allowCrossOriginArguments: true });
        endListener = Cu.exportFunction(function(...args) {
          const result = originalEnd.call(this, ...args);
          if (enabled && graphics.baseTransformStack.length === 0) backgroundBounds = null;
          return result;
        }, win, { allowCrossOriginArguments: true });
        graphics[formBeginID] = beginListener;
        graphics[formEndID] = endListener;
        const originalPath = graphics[constructPathID];
        if (Number.isInteger(constructPathID) && Number.isInteger(fillID)
          && typeof originalPath === "function" && [3, 4].includes(originalPath.length)
          && originalPath === graphics.constructPath && typeof blender.origFillStyle === "function"
          && !Object.prototype.hasOwnProperty.call(graphics, constructPathID)
          && !Object.prototype.hasOwnProperty.call(graphics, "constructPath")) {
          pathListener = Cu.exportFunction(function(...args) {
            let paper = null;
            try {
              const offset = originalPath.length - 3;
              const bounds = Cu.waiveXrays(args[offset + 2]);
              const box = backgroundBounds, current = graphics.current;
              const source = parseColorRGB(current?.fillColor), displayed = parseColorRGB(ctx.fillStyle);
              const bg = parseColorRGB(win.theme?.background);
              if (enabled && active() && box && graphics.ctx === ctx && args[offset] === fillID && bounds?.length === 4
                && !current?.patternFill && current?.fillAlpha === 1 && graphics.pendingClip == null
                && !blender.forceInversion && ctx.globalAlpha === 1 && ctx.globalCompositeOperation === "source-over"
                && source?.every(value => value === 255) && displayed?.every(value => value === 255)
                && bg?.every(Number.isFinite) && !bg.every(value => value === 255)) {
                const t = ctx.getTransform();
                if (Math.abs(t.b) < .001 && Math.abs(t.c) < .001) {
                  const edges = [Math.min(t.a * bounds[0] + t.e, t.a * bounds[2] + t.e),
                    Math.min(t.d * bounds[1] + t.f, t.d * bounds[3] + t.f),
                    Math.max(t.a * bounds[0] + t.e, t.a * bounds[2] + t.e),
                    Math.max(t.d * bounds[1] + t.f, t.d * bounds[3] + t.f)];
                  const expected = [box.x, box.y, box.x + box.w, box.y + box.h];
                  if (edges.every((value, index) => Math.abs(value - expected[index]) <= .75)) paper = win.theme.background;
                }
              }
            } catch (_) {}
            if (!paper) return originalPath.call(this, ...args);
            const previousStyle = ctx.fillStyle;
            // 仅纠正与译文子页四边重合的白色底板，沿用原路径绘制以保留裁剪和抗锯齿。
            blender.origFillStyle(paper);
            try { return originalPath.call(this, ...args); }
            finally { blender.origFillStyle(previousStyle); }
          }, win, { allowCrossOriginArguments: true });
          graphics[constructPathID] = pathListener;
        }
      }
      const wrapped = function(args) {
        args = Cu.waiveXrays(args);
        const fallback = () => original.call(this, args);
        if (!enabled || !active() || blender.forceInversion || ctx !== blender.ctx || !args?.[0]) return fallback();
        let prepared;
        try { prepared = prepareImage(args); } catch (_) {}
        if (!prepared) return fallback();
        blender.hasBackgrounds = true;
        blender.deleteCachedImage();
        if (prepared.background) backgroundBounds = prepared;
        return blender.origDrawImage(prepared.image, ...args.slice(1));
      };
      const drawListener = Cu.exportFunction(wrapped, win, { allowCrossOriginArguments: true });
      blender.customDrawImage = drawListener;
      let textListener = null;
      const originalText = blender.getTextStyle;
      if (typeof originalText === "function" && typeof blender.background?.deltaE === "function"
        && Number.isFinite(blender.foreground?.lightness)
        && !Object.prototype.hasOwnProperty.call(blender, "getTextStyle")) {
        textListener = Cu.exportFunction(function(color, textBg, minContrast = 30) {
          color = Cu.waiveXrays(color);
          textBg = Cu.waiveXrays(textBg);
          const result = originalText.call(this, color, textBg, minContrast);
          if (!enabled || !active() || !backgroundBounds || !blender.dark) return result;
          const t = ctx.getTransform();
          const box = backgroundBounds;
          if (t.e < box.x || t.e > box.x + box.w || t.f < box.y || t.f > box.y + box.h) return result;
          // 沿用宿主的色差与对比阈值，只纠正已确认暗底上恢复出来的低对比文字。
          if (blender.background.deltaE(textBg) <= 2.3 && Math.abs(result.lightness - textBg.lightness) < minContrast) {
            return blender.foreground;
          }
          return result;
        }, win, { allowCrossOriginArguments: true });
        blender.getTextStyle = textListener;
      }
      return () => {
        enabled = false;
        if (blender.customDrawImage === drawListener) delete blender.customDrawImage;
        if (textListener && blender.getTextStyle === textListener) delete blender.getTextStyle;
        if (beginListener && graphics[formBeginID] === beginListener) delete graphics[formBeginID];
        if (endListener && graphics[formEndID] === endListener) delete graphics[formEndID];
        if (pathListener && graphics[constructPathID] === pathListener) delete graphics[constructPathID];
      };
    }

    isWorkbenchReader(reader) {
      if (!reader) return false;
      try {
        if (reader._isLitMTransWorkbench || reader._runtime) return true;
        try {
          if (reader._internalReader?._isLitMTransWorkbench || reader._internalReader?._runtime) return true;
        } catch (_) {}
        if (this.tabs instanceof Map) {
          for (const runtime of this.tabs.values()) {
            if (!runtime) continue;
            if (runtime.pdfPreview === reader) return true;
            try {
              if (runtime.pdfPreview?._internalReader === reader) return true;
            } catch (_) {}
            try {
              if (reader._preview && runtime.pdfPreview === reader._preview) return true;
            } catch (_) {}
          }
        }
      } catch (_) {}
      return false;
    }

    isRuntimeWebMode(runtime) {
      if (!runtime) return false;
      try {
        if (runtime.aiMode === "web") return true;
        if (runtime.aiMode === "api") return false;
      } catch (_) {}
      try {
        if (runtime.deepSeekBrowser && !runtime.deepSeekBrowser.hidden && runtime.deepSeekBrowser.getAttribute("hidden") !== "true") {
          return true;
        }
      } catch (_) {}
      try {
        const doc = runtime.browser?.contentDocument;
        if (doc) {
          const webContainer = doc.getElementById?.("deepseek-web-container");
          if (webContainer && !webContainer.hidden) return true;
          const webBtn = doc.getElementById?.("ai-mode-web-button");
          if (webBtn?.classList?.contains?.("active")) return true;
        }
      } catch (_) {}
      try {
        return U.getPref("chatEngine", DEFAULT_CHAT_ENGINE) === "deepseek_web";
      } catch (_) {
        return false;
      }
    }

    readerItemID(reader, params = {}) {
      return Number(params?.itemID || reader?.itemID || reader?._item?.id || reader?._itemID || 0) || null;
    }

    registerItemPaneSection() {
      try {
        this.itemPaneSectionID = Zotero.ItemPaneManager.registerSection({
          paneID: "litmtrans-section",
          pluginID: this.id,
          header: {
            l10nID: "litmtrans-item-pane-header",
            icon: this.rootURI + "assets/icon.ico"
          },
          onRender: ({ body, item, setEnabled, setSectionSummary }) => {
            while (body.firstChild) body.firstChild.remove();
            const renderToken = U.randomID("item-pane");
            body._litmtransRenderToken = renderToken;
            setEnabled(Boolean(item && this.itemCouldHaveAttachment(item)));
            if (!item || !this.itemCouldHaveAttachment(item)) return;
            const doc = body.ownerDocument;
            const wrap = doc.createElement("div");
            wrap.style.cssText = "display:grid;gap:8px;padding:8px 2px;font:message-box";
            const status = doc.createElement("div");
            status.textContent = localize("正在读取状态…", "Loading status…");
            status.style.cssText = "color:var(--fill-secondary);line-height:1.45";
            const button = doc.createElement("button");
            button.type = "button";
            button.textContent = localize("打开LitMTrans", "Open LitMTrans");
            button.style.cssText = "min-height:32px;text-align:center";
            button.addEventListener("click", () => this.openWorkbenchSafely(item, { window: doc.defaultView }));
            wrap.append(status, button);
            body.appendChild(wrap);
            void (async () => {
              try {
                const attachment = await this.workbenchAttachment(item);
                const documentID = this.storage.documentID(attachment);
                const parsed = await this.parser.loadParsed(documentID);
                const [stream, layout] = await Promise.all([
                  this.translation.load(documentID),
                  this.layout.loadTranslations(documentID)
                ]);
                const states = [
                  parsed.markdown ? localize("已解析", "Parsed") : localize("未解析", "Not parsed"),
                  stream.markdown ? localize("有流式译文", "Streaming translation ready") : localize("无流式译文", "No streaming translation"),
                  (Object.keys(layout.translations || {}).length || layout.meta?.translatedTables) ? localize("有排版译文", "Layout translation ready") : localize("无排版译文", "No layout translation")
                ];
                if (body._litmtransRenderToken !== renderToken || !status.isConnected) return;
                status.textContent = states.join(" · ");
                setSectionSummary(states[0]);
              }
              catch (error) {
                if (body._litmtransRenderToken !== renderToken || !status.isConnected) return;
                status.textContent = error.message;
                setSectionSummary(localize("不可用", "Unavailable"));
              }
            })();
          }
        });
      }
      catch (error) {
        Zotero.logError(error);
      }
    }

    tabIDForAttachment(attachmentID) {
      return `litmtrans-${Number(attachmentID)}`;
    }

    async cachedParentPDF(item, preferred, options) {
      const sources = item.getAttachments().map(id => Zotero.Items.get(id))
        .filter(att => att && !att.deleted && att.attachmentContentType === "application/pdf"
          && !this.isGeneratedExportAttachment(att));
      if (!sources.length || (sources.length === 1 && sources[0].id === preferred.id)) return preferred;

      // 只读检查当前目标语言的缓存。同级优先保留Zotero选中的原文。
      const language = options.targetLanguage || this.getSettings().targetLanguage;
      const scores = await Promise.all(sources.map(async source => {
        const id = this.storage.documentID(source);
        if (!(await this.storage.stat(this.storage.path(id, "full.cleaned.md")))?.size) return 0;
        const [stream, layout] = await Promise.all([
          this.storage.stat(this.translation.paths(id, language).final),
          this.storage.stat(this.layout.paths(id, language).translations)
        ]);
        const hasStream = stream?.size > 0;
        const hasLayout = layout?.size > 2;
        if ((options.mode === "stream" && hasStream) || (options.mode === "layout" && hasLayout)) return 3;
        return hasStream || hasLayout ? 2 : 1;
      }));
      const best = Math.max(...scores);
      if (!best || sources.some((source, i) => source.id === preferred.id && scores[i] === best)) return preferred;
      return sources[scores.indexOf(best)];
    }

    async workbenchAttachment(item, options = {}) {
      const caj = this.getCAJAttachment(item);
      if (caj) return caj;
      const pdf = await this.resolveAttachment(item);
      const cajSource = await this.findCAJSourceAttachmentForGeneratedPDF(pdf);
      if (cajSource) return cajSource;
      if (!pdf.parentID && !this.isGeneratedExportAttachment(pdf)) return pdf;
      const origin = await this.generatedPDFOrigin(pdf);
      if (item.isRegularItem?.()) return this.cachedParentPDF(item, origin?.source || pdf, options);
      if (origin) return origin.source;

      // 老版本没有归属记录时，仅对成对挂载且原文唯一的条目回到已有解析缓存。
      const title = String(pdf.getField?.("title") || "");
      const match = title.match(/^(.+?)-译文(对照版)?-(.+)$/);
      if (!match || !pdf.parentID || pdf.attachmentContentType !== "application/pdf") return pdf;
      const siblingTitle = match[1] + (match[2] ? "-译文-" : "-译文对照版-") + match[3];
      const siblings = Zotero.Items.get(pdf.parentID).getAttachments().map(id => Zotero.Items.get(id))
        .filter(att => att && !att.deleted && att.attachmentContentType === "application/pdf");
      if (!siblings.some(att => att.getField("title") === siblingTitle)) return pdf;
      const sources = siblings.filter(att => !this.isGeneratedExportAttachment(att));
      if (sources.length === 1 && await this.storage.exists(
        this.storage.path(this.storage.documentID(sources[0]), "full.cleaned.md"))) return sources[0];
      return pdf;
    }

    async openWorkbench(itemOrID, options = {}) {
      const rawItem = typeof itemOrID === "number" || typeof itemOrID === "string"
        ? Zotero.Items.get(Number(itemOrID))
        : itemOrID;
      const attachment = await this.workbenchAttachment(rawItem);
      const win = options.window?.Zotero_Tabs?.add ? options.window : this.activeMainWindow();
      if (!win?.Zotero_Tabs?.add) throw new Error(localize("当前Zotero窗口无法打开LitMTrans标签页", "This Zotero window cannot open a LitMTrans tab"));
      const tabID = this.tabIDForAttachment(attachment.id);
      if (this.tabs.has(tabID)) {
        const runtime = this.tabs.get(tabID);
        runtime.pendingOpen = { quote: options.quote || null, prompt: String(options.prompt || "") };
        runtime.window?.Zotero_Tabs?.select(tabID);
        try { runtime.window?.focus?.(); } catch (_) {}
        this.sendToPage(runtime, { type: "open-context", payload: runtime.pendingOpen });
        return tabID;
      }

      if (this.hasCAJAttachment(attachment)) {
        const pdfPath = await this.cachedPDFForCAJ(attachment);
        await this.ensureCAJReaderAttachment(attachment, pdfPath);
        if (this.tabs.has(tabID)) return this.openWorkbench(attachment, options);
      }

      const parentItem = attachment.parentID ? Zotero.Items.get(attachment.parentID) : attachment;
      const result = win.Zotero_Tabs.add({
        id: tabID,
        type: "litmtrans",
        title: `${localize("LitMTrans：", "LitMTrans: ")}${displayTitle(parentItem, attachment)}`,
        data: {
          // Zotero Reader locates an already-open PDF tab through data.itemID.
          // A workbench is not a Reader tab; using that shared key lets
          // Reader.open() mistake this custom tab for the PDF and rewrite its
          // title/state when a native-reader citation is opened.
          litmtransAttachmentID: attachment.id,
          kind: "litmtrans",
          icon: "litmtrans",
          iconURI: this.rootURI + "assets/icon.ico"
        },
        select: true,
        onClose: () => this.cleanupTab(tabID)
      });
      const container = result?.container;
      if (!container) throw new Error(localize("无法打开LitMTrans", "Unable to open LitMTrans"));
      // Custom tabs are appended as <tab-content> children of Zotero's deck.
      // Unlike the built-in Reader, they do not automatically make the deck's
      // intermediate hbox consume the remaining window height. Size that
      // entire parent chain before attaching the browser.
      const deck = container.parentElement;
      const deckRow = deck?.parentElement;
      for (const node of [deckRow, deck, container]) {
        if (!node) continue;
        node.setAttribute("flex", "1");
        node.style.minHeight = "0";
        node.style.height = "100%";
      }
      container.setAttribute("flex", "1");
      container.style.display = "flex";
      container.style.flex = "1 1 auto";
      container.style.alignSelf = "stretch";
      // Z7 的 XUL 布局引擎忽略 CSS absolute 定位（left/top/height 失效导致白屏），
      // 改用 XUL <stack> 容器 + left/top/width/height 属性定位（FF 全版本成熟机制）
      const stack = win.document.createXULElement("stack");
      stack.setAttribute("flex", "1");
      stack.style.width = "100%";
      stack.style.height = "100%";
      stack.style.minWidth = "0";
      stack.style.position = "relative";
      container.appendChild(stack);

      const browser = win.document.createXULElement("browser");
      browser.setAttribute("flex", "1");
      browser.setAttribute("type", "content");
      browser.setAttribute("transparent", "true");
      browser.setAttribute("maychangeremoteness", "true");
      browser.style.width = "100%";
      browser.style.height = "100%";
      browser.style.minHeight = "100%";
      stack.appendChild(browser);

      const deepSeekBrowser = win.document.createXULElement("browser");
      deepSeekBrowser.setAttribute("type", "content");
      deepSeekBrowser.setAttribute("remote", "true");
      deepSeekBrowser.setAttribute("maychangeremoteness", "true");
      deepSeekBrowser.setAttribute("disableglobalhistory", "true");
      deepSeekBrowser.setAttribute("hidden", "true");
      deepSeekBrowser.style.cssText = "background:#ffffff;border:none;box-sizing:border-box;";
      stack.appendChild(deepSeekBrowser);

      const deepSeekMask = win.document.createXULElement("box");
      deepSeekMask.setAttribute("hidden", "true");
      deepSeekMask.style.cssText = "background:rgba(0,0,0,0.42);pointer-events:auto;";
      stack.appendChild(deepSeekMask);

      const popupset = win.document.createXULElement("popupset");
      container.appendChild(popupset);

      const popupID = `litmtrans-deepseek-context-menu-${String(tabID).replace(/[^a-zA-Z0-9_-]/g, "_")}`;
      const nativePopup = win.document.createXULElement("menupopup");
      nativePopup.id = popupID;
      nativePopup.className = "litmtrans-deepseek-context-menu";
      popupset.appendChild(nativePopup);

      const documentID = `${attachment.libraryID}-${attachment.key}`;
      const itemTitle = String(parentItem?.getField("title") || attachment.getField("title") || "");
      const prefChatEngine = U.getPref("chatEngine", DEFAULT_CHAT_ENGINE);
      const runtime = {
        tabID,
        attachmentID: attachment.id,
        documentID,
        itemTitle,
        window: win,
        container,
        deepSeekStack: stack,
        popupset,
        deepSeekNativePopup: nativePopup,
        browser,
        deepSeekBrowser,
        deepSeekMask,
        bridgeInstalled: false,
        bridgeInstalling: false,
        hostReadySent: false,
        closed: false,
        aiMode: prefChatEngine === "deepseek_web" ? "web" : "api",
        pdfPreviewInitializationTask: null,
        pdfPreviewInitializationTasks: new Set(),
        pendingOpen: { quote: options.quote || null, prompt: String(options.prompt || "") }
      };
      this.tabs.set(tabID, runtime);
      // 打开菜单会同步触发 popupshowing：必须复用本次右键的 payload 重新填充，
      // 否则空 payload 会把按选中文字生成的「复制」项抹掉；菜单关闭后清掉。
      nativePopup.addEventListener("popupshowing", () => {
        this.populateDeepSeekContextMenu(runtime, nativePopup, runtime.deepSeekMenuPayload || {});
      });
      nativePopup.addEventListener("popuphidden", () => {
        runtime.deepSeekMenuPayload = null;
      });
      deepSeekBrowser.addEventListener("contextmenu", event => {
        event.preventDefault();
        event.stopPropagation();
        this.openDeepSeekContextMenu(runtime, {
          screenX: event.screenX,
          screenY: event.screenY,
          clientX: event.clientX,
          clientY: event.clientY
        });
      });
      browser.addEventListener("load", event => {
        if (event.target === browser.contentDocument) this.installBridge(runtime);
      }, true);
      browser.setAttribute("src", `chrome://litmtrans/content/src/workbench.xhtml?itemID=${attachment.id}&tabID=${encodeURIComponent(tabID)}&v=${encodeURIComponent(this.version)}`);
      win.Zotero_Tabs.select(tabID);
      return tabID;
    }

    ensureTabFocusObserver() {
      if (this.tabFocusNotifierID !== null || typeof Zotero.Notifier?.registerObserver !== "function") return;
      this.tabFocusNotifierID = Zotero.Notifier.registerObserver({
        notify: event => {
          if (event !== "select" && event !== "close") return;
          for (const win of this.windows) this.syncFocusChrome(win);
        }
      }, ["tab"], `${this.id}-focus-chrome`);
    }

    syncFocusChrome(win) {
      const doc = win?.document;
      const root = doc?.documentElement;
      if (!root) return;
      const selectedID = win.Zotero_Tabs?.selectedID;
      const runtime = selectedID ? this.tabs.get(selectedID) : null;
      const hide = Boolean(runtime && !runtime.closed && runtime._focusChromeActive);
      if (hide) {
        if (!doc.getElementById("litmtrans-focus-chrome-style")) {
          const style = doc.createElementNS("http://www.w3.org/1999/xhtml", "style");
          style.id = "litmtrans-focus-chrome-style";
          style.textContent = ":root[data-litmtrans-focus-chrome=\"true\"] #titlebar, :root[data-litmtrans-focus-chrome=\"true\"] #zotero-title-bar { display: none !important; }";
          root.appendChild(style);
        }
        root.setAttribute("data-litmtrans-focus-chrome", "true");
      } else {
        root.removeAttribute("data-litmtrans-focus-chrome");
      }
    }

    detachFocusFullscreenListener(runtime) {
      if (!runtime?._focusFullscreenListener) return;
      try { runtime.window?.removeEventListener?.("fullscreen", runtime._focusFullscreenListener); } catch (_) {}
      runtime._focusFullscreenListener = null;
    }

    cleanupTab(tabID) {
      const runtime = this.tabs.get(tabID);
      if (!runtime) return;
      runtime._focusChromeActive = false;
      this.detachFocusFullscreenListener(runtime);
      if (runtime._preFocusFullScreen === false && runtime.window?.fullScreen) {
        try { runtime.window.fullScreen = false; } catch (_) {}
      }
      runtime._preFocusFullScreen = undefined;
      this.syncFocusChrome(runtime.window);
      this.stopOperations(tabID);
      runtime.closed = true;
      for (const task of runtime.pdfPreviewInitializationTasks || []) {
        try { task.cancel?.(); } catch (_) {}
      }
      try { runtime.pdfPreviewCleanup?.(); } catch (_) {}
      try { runtime.readerThemeCleanup?.(); } catch (_) {}
      try { runtime.pdfPreview?.uninit?.(); } catch (_) {}
      this.destroyBookPDFCaches(runtime);
      this.closeTranslatedPDFReader(runtime);
      try { runtime.deepSeekNativePopup?.remove?.(); } catch (_) {}
      try { runtime.popupset?.remove?.(); } catch (_) {}
      try { runtime.deepSeekMask?.remove?.(); } catch (_) {}
      try { runtime.deepSeekBrowser?.remove?.(); } catch (_) {}
      try { runtime.browser?.remove(); } catch (_) {}
      this.tabs.delete(tabID);
    }

    installBridge(runtime) {
      if (runtime.bridgeInstalling) return false;
      const contentWindow = runtime.browser?.contentWindow;
      if (!contentWindow) return;
      runtime.bridgeInstalling = true;
      const target = contentWindow.wrappedJSObject || contentWindow;
      const hostCall = (method, payloadJSON, requestID) => {
        let payload = {};
        try { payload = payloadJSON ? JSON.parse(String(payloadJSON)) : {}; }
        catch (_) {}
        void this.handleBridgeCall(runtime, String(method || ""), payload, String(requestID || ""));
      };
      let injected = false;
      try {
        Cu.exportFunction(hostCall, target, { defineAs: "__LitMTrans_HOST_CALL__", allowCrossOriginArguments: true });
        injected = typeof target.__LitMTrans_HOST_CALL__ === "function";
      }
      catch (error) {
        this.log(`LitMTrans bridge exportFunction 失败: ${error}`);
      }
      if (!injected) {
        try {
          target.__LitMTrans_HOST_CALL__ = hostCall;
          injected = typeof target.__LitMTrans_HOST_CALL__ === "function";
        }
        catch (error) {
          this.log(`LitMTrans bridge fallback 注入失败: ${error}`);
        }
      }
      runtime.bridgeInstalled = injected;
      runtime.bridgeInstalling = false;
      if (!injected) {
        this.log("LitMTrans bridge 未建立：页面不可见 __LitMTrans_HOST_CALL__");
        return false;
      }
      try {
        runtime.readerThemeCleanup?.();
        runtime.readerThemeCleanup = this.observeWorkbenchReaderTheme(runtime);
      }
      catch (error) { this.log(`监听阅读主题失败: ${error}`); }
      const readySent = this.sendToPage(runtime, { type: "host-ready", payload: { version: this.version } });
      runtime.hostReadySent = readySent;
      if (!readySent) {
        this.log("LitMTrans bridge 已注入，但 host-ready 未送达页面");
      }
      if (runtime.pendingOpen?.quote || runtime.pendingOpen?.prompt) {
        const contextSent = this.sendToPage(runtime, { type: "open-context", payload: runtime.pendingOpen });
        if (!contextSent) this.log("LitMTrans bridge 已注入，但 open-context 未送达页面");
      }
      return true;
    }

    sendToPage(runtime, message) {
      if (!runtime?.browser?.contentWindow) return false;
      const target = runtime.browser.contentWindow.wrappedJSObject || runtime.browser.contentWindow;
      try {
        const receiver = target.__LitMTrans_RECEIVE__;
        if (typeof receiver !== "function") return false;
        receiver(JSON.stringify(U.clonePlain(message)));
        return true;
      }
      catch (error) {
        this.log(`Page message failed: ${error}`);
        return false;
      }
    }

    pdfReaderTheme(runtime) {
      const view = runtime.pdfPreview?._internalReader?._primaryView;
      const pdfWindow = view?._iframeWindow;
      const color = (value, fallback) => /^#(?:[\da-f]{3}|[\da-f]{6}|[\da-f]{8})$/i.test(String(value || "")) ? String(value) : fallback;
      const white = { background: "#ffffff", foreground: "#121212" };
      if (pdfWindow?.document) {
        const contentWindow = pdfWindow.wrappedJSObject || pdfWindow;
        if ("theme" in contentWindow) {
          return {
            background: color(contentWindow.theme?.background, white.background),
            foreground: color(contentWindow.theme?.foreground, white.foreground),
            ...(contentWindow.theme?.invertImages ? { invertImages: true } : {})
          };
        }
        // Zotero 7 通过内容开关和页面滤镜实现深色，不提供 theme 对象。
        const scheme = pdfWindow.document.documentElement?.dataset?.colorScheme;
        const dark = scheme ? scheme === "dark" : Boolean(pdfWindow.matchMedia?.("(prefers-color-scheme: dark)").matches);
        const enabled = typeof view._useDarkMode === "boolean" ? view._useDarkMode : Zotero.Prefs.get("reader.contentDarkMode") !== false;
        return dark && enabled ? { background: "#000000", foreground: "#ffffff" } : white;
      }
      // 流式首次打开不创建 PDF 预览，直接从 Zotero 的阅读首选项解析主题。
      const win = runtime.browser?.contentWindow || runtime.window;
      const dark = Boolean(win?.matchMedia?.("(prefers-color-scheme: dark)").matches);
      const darkTheme = Zotero.Prefs.get("reader.darkTheme");
      if (darkTheme === undefined) {
        return dark && Zotero.Prefs.get("reader.contentDarkMode") !== false
          ? { background: "#000000", foreground: "#ffffff" } : white;
      }
      const id = Zotero.Prefs.get(dark ? "reader.darkTheme" : "reader.lightTheme") || (dark ? "dark" : "light");
      const themes = [
        { id: "dark", background: "#2E3440", foreground: "#D8DEE9" },
        { id: "black", background: "#000000", foreground: "#FFFFFF", invertImages: true },
        { id: "snow", background: "#ECEFF4", foreground: "#3B4252" },
        { id: "sepia", background: "#F4ECD8", foreground: "#5B4636" },
        ...(Zotero.SyncedSettings?.get(Zotero.Libraries?.userLibraryID, "readerCustomThemes") || [])
      ];
      const theme = themes.find(theme => theme.id === id);
      return {
        background: color(theme?.background, white.background),
        foreground: color(theme?.foreground, white.foreground),
        ...(theme?.invertImages ? { invertImages: true } : {})
      };
    }

    observeWorkbenchReaderTheme(runtime) {
      const tokens = [];
      const media = runtime.browser?.contentWindow?.matchMedia?.("(prefers-color-scheme: dark)");
      const update = () => {
        try {
          this.emit(runtime, { type: "reader-theme", attachmentID: runtime.attachmentID, theme: this.pdfReaderTheme(runtime) });
        }
        catch (error) { this.log(`同步阅读主题失败: ${error}`); }
      };
      for (const key of ["reader.contentDarkMode", "reader.lightTheme", "reader.darkTheme"]) {
        try { tokens.push(Zotero.Prefs.registerObserver(key, () => setTimeout(update, 0))); } catch (_) {}
      }
      let notifier = null;
      try {
        notifier = Zotero.Notifier.registerObserver({ notify: (_event, _type, ids) => {
          if (!ids?.includes(`${Zotero.Libraries.userLibraryID}/readerCustomThemes`)) return;
          try {
            const preview = runtime.pdfPreview;
            if (preview?._internalReader?.setCustomThemes) {
              const themes = Zotero.SyncedSettings.get(Zotero.Libraries.userLibraryID, "readerCustomThemes") || [];
              preview._internalReader.setCustomThemes(Components.utils.cloneInto(themes, preview._iframeWindow));
            }
            update();
          }
          catch (error) { this.log(`更新 PDF 自定义主题失败: ${error}`); }
        } }, ["setting"], "litmtrans-reader-theme");
      } catch (_) {}
      media?.addEventListener("change", update);
      return () => {
        for (const token of tokens) Zotero.Prefs.unregisterObserver(token);
        if (notifier !== null) Zotero.Notifier.unregisterObserver(notifier);
        media?.removeEventListener("change", update);
      };
    }

    observePDFReaderTheme(runtime, attachmentID) {
      let observer = null;
      let lastTheme = "";
      const emitTheme = () => {
        try {
          const theme = this.pdfReaderTheme(runtime);
          const identity = JSON.stringify(theme);
          if (!theme || identity === lastTheme) return;
          const document = runtime.pdfPreview?._internalReader?._primaryView?._iframeWindow?.document;
          if (document) SentenceHighlight.retheme(document, theme);
          if (this.sendToPage(runtime, { type: "event", payload: { type: "reader-theme", attachmentID, theme } })) {
            lastTheme = identity;
          }
        }
        catch (error) { this.log(`读取 PDF 阅读主题失败: ${error}`); }
      };
      emitTheme();
      try {
        const pdfWindow = runtime.pdfPreview?._internalReader?._primaryView?._iframeWindow;
        if (pdfWindow?.document) {
          observer = new pdfWindow.MutationObserver(emitTheme);
          // 内容窗口不能直接读取特权沙箱的参数对象，需克隆到目标窗口。
          const options = Components.utils.cloneInto({
            attributes: true, attributeFilter: ["style", "data-color-scheme"]
          }, pdfWindow);
          observer.observe(pdfWindow.document.documentElement, options);
          if (pdfWindow.document.body) observer.observe(pdfWindow.document.body, Components.utils.cloneInto({
            attributes: true, attributeFilter: ["class"]
          }, pdfWindow));
        }
      }
      catch (error) {
        try { observer?.disconnect(); } catch (_) {}
        observer = null;
        this.log(`监听 PDF 阅读主题失败: ${error}`);
      }
      return () => { observer?.disconnect(); };
    }

    emit(runtime, event) {
      this.sendToPage(runtime, { type: "event", payload: event });
    }

    notifyDeepSeekWebCacheWarning(payload = {}) {
      const event = {
        type: "deepseek-web-cache-warning",
        bytes: Number(payload?.bytes || 0),
        formatted: String(payload?.formatted || "1.5 GB")
      };
      for (const runtime of this.runtimes.values()) {
        try { this.emit(runtime, event); } catch (_) {}
      }
    }

    async handleBridgeCall(runtime, method, payload, requestID) {
      try {
        const result = await this.dispatch(runtime, method, payload || {});
        this.sendToPage(runtime, { type: "response", requestID, ok: true, payload: U.clonePlain(result) });
      }
      catch (error) {
        const normalized = U.normalizeError(error);
        if (!normalized.cancelled) Zotero.logError(error);
        this.sendToPage(runtime, { type: "response", requestID, ok: false, error: normalized });
      }
    }

    operationMap(tabID) {
      if (!this.operations.has(tabID)) this.operations.set(tabID, new Map());
      return this.operations.get(tabID);
    }

    activeOperationMap(tabID) {
      return this.operations.get(tabID) || new Map();
    }

    operationTaskMap(tabID) {
      if (!this.operationTasks.has(tabID)) this.operationTasks.set(tabID, new Map());
      return this.operationTasks.get(tabID);
    }

    stoppingOperationSet(tabID) {
      if (!this.operationStopping.has(tabID)) this.operationStopping.set(tabID, new Set());
      return this.operationStopping.get(tabID);
    }

    assertOperationAvailable(runtime, key) {
      const map = this.activeOperationMap(runtime.tabID);
      const activeKeys = [...map.keys()].filter(active => active !== key);
      for (const target of this.tabs?.values?.() || []) {
        if (target !== runtime && Number(target.attachmentID) === Number(runtime.attachmentID)) {
          activeKeys.push(...this.activeOperationMap(target.tabID).keys());
        }
      }
      const exclusive = new Set(["parse", "document"]);
      let conflict = "";
      if (exclusive.has(key)) conflict = activeKeys[0] || "";
      else if (key === "chat") conflict = activeKeys.find(active => exclusive.has(active)) || "";
      else if (["translate", "layout", "manual-translation"].includes(key)) {
        conflict = activeKeys.find(active => exclusive.has(active) || ["translate", "layout", "manual-translation"].includes(active)) || "";
      }
      if (conflict) throw new Error("另一项任务正在进行，请等待完成或先停止当前任务");
    }

    beginOperation(runtime, key) {
      this.assertOperationAvailable(runtime, key);
      const map = this.operationMap(runtime.tabID);
      if (map.has(key)) throw new Error("上一项任务正在停止，请稍候再试");
      const controller = U.newAbortController(runtime.window);
      map.set(key, controller);
      this.emit(runtime, { type: "operation", operation: key, running: true });
      return controller;
    }

    finishOperation(runtime, key, controller) {
      const map = this.operations.get(runtime.tabID);
      if (!map || map.get(key) !== controller) return;
      map.delete(key);
      if (!map.size) this.operations.delete(runtime.tabID);
      const tasks = this.operationTasks.get(runtime.tabID);
      tasks?.delete(key);
      if (tasks && !tasks.size) this.operationTasks.delete(runtime.tabID);
      const stopping = this.operationStopping.get(runtime.tabID);
      stopping?.delete(key);
      if (stopping && !stopping.size) this.operationStopping.delete(runtime.tabID);
      this.emit(runtime, { type: "operation", operation: key, running: false });
    }

    stopOperations(tabID, key = "") {
      const map = this.operations.get(tabID);
      if (!map) return;
      const runtime = this.tabs.get(tabID);
      if (key) {
        const controller = map.get(key);
        if (controller) {
          controller.abort("用户已停止操作");
          this.stoppingOperationSet(tabID).add(key);
          if (runtime) this.emit(runtime, { type: "operation", operation: key, running: true, stopping: true });
        }
      }
      else {
        for (const [operation, controller] of map.entries()) {
          controller.abort("用户已停止操作");
          this.stoppingOperationSet(tabID).add(operation);
          if (runtime) this.emit(runtime, { type: "operation", operation, running: true, stopping: true });
        }
      }
    }

    async withOperation(runtime, key, task) {
      const release = this.storage?.beginActivity?.();
      let controller;
      try { controller = this.beginOperation(runtime, key); }
      catch (error) { release?.(); throw error; }
      const operationTask = (async () => {
        try {
          return await task(controller.signal, event => this.emit(runtime, event));
        }
        finally {
          this.finishOperation(runtime, key, controller);
          release?.();
        }
      })();
      if (this.operations.get(runtime.tabID)?.get(key) === controller) {
        this.operationTaskMap(runtime.tabID).set(key, operationTask);
      }
      return operationTask;
    }

    async attachmentContext(attachmentID, prepareCAJ = true) {
      const attachment = await this.resolveAttachment(attachmentID);
      const filePath = this.hasCAJAttachment(attachment)
        ? (prepareCAJ ? await this.cachedPDFForCAJ(attachment) : this.storage.path(attachment, "caj-source", "source.pdf"))
        : await this.attachmentPath(attachment);
      const parent = attachment.parentID ? Zotero.Items.get(attachment.parentID) : attachment;
      return {
        attachment,
        parent,
        filePath,
        documentID: this.storage.documentID(attachment),
        title: displayTitle(parent, attachment)
      };
    }

    async loadBookPDFDocument(runtime, filePath, cacheKey = "_bookPDFCache") {
      if (!filePath || !await IOUtils.exists(filePath)) return null;
      if (runtime[cacheKey]?.filePath === filePath && runtime[cacheKey].promise) {
        try {
          const cached = await runtime[cacheKey].promise;
          if (cached?.numPages > 0) return cached;
        } catch (_) {}
      }
      const renderer = this.deepSeekWebProvider?.pageRenderer
        || this.layout?.lineService?.renderer
        || (LitMTrans.DeepSeekWeb?.PDFPageRenderer ? (this._pdfPageRenderer ||= new LitMTrans.DeepSeekWeb.PDFPageRenderer(this)) : null);
      const lib = renderer?.loadOwnPDFJS?.();
      if (!lib) return null;
      const promise = (async () => {
        const bytes = await IOUtils.read(filePath);
        const doc = await lib.getDocument({
          data: bytes,
          disableFontFace: true,
          standardFontDataUrl: "resource://zotero/reader/pdf/web/standard_fonts/",
          cMapUrl: "resource://zotero/reader/pdf/web/cmaps/",
          cMapPacked: true
        }).promise;
        return doc?.numPages > 0 ? doc : null;
      })();
      runtime[cacheKey] = { filePath, promise };
      const doc = await promise;
      if (!doc && runtime[cacheKey]?.promise === promise) runtime[cacheKey] = null;
      return doc;
    }

    async bookSentenceIndex(runtime, readerState, translatedPane, page, withLinks = false) {
      const target = translatedPane && runtime._bookTranslationTarget;
      const pdfWindow = readerState.pdfPreview?._internalReader?._primaryView?._iframeWindow;
      const cw = pdfWindow ? (pdfWindow.wrappedJSObject || pdfWindow) : null;
      let doc = cw?.PDFViewerApplication?.pdfDocument || pdfWindow?.PDFViewerApplication?.pdfDocument;
      let useIframe = Boolean(doc && cw?.eval && (!target || target.kind === "preview"));
      if (target?.kind === "file") {
        useIframe = false;
        doc = await this.loadBookPDFDocument(runtime, target.filePath);
      } else if (target?.kind === "attachment" || (!translatedPane && !doc)) {
        useIframe = false;
        const context = await this.attachmentContext(target?.attachmentID || runtime.attachmentID);
        doc = await this.loadBookPDFDocument(runtime, context.filePath, translatedPane ? "_bookPDFCache" : "_bookSourcePDFCache");
      }
      if (!doc) return null;
      const cache = readerState.bookSentenceCache ||= new WeakMap();
      const cached = cache.get(doc);
      if (cached?.page === page && (!withLinks || cached.index.links)) return cached.index;

      // 同一段提取逻辑也在PDF预览的独立窗口执行。
      const readLinks = async (pdfPage, viewport) => {
        const annotations = await pdfPage.getAnnotations({ intent: "display" });
        return annotations.filter(a => a.subtype === "Link" && (a.url || a.dest)).map(a => {
          const [x, y, r, b] = viewport.convertToViewportRectangle(a.rect);
          return { url: a.url || "", rect: [Math.min(x, r) / viewport.width, Math.min(y, b) / viewport.height,
            Math.max(x, r) / viewport.width, Math.max(y, b) / viewport.height] };
        });
      };
      let links;

      let index = null;
      const pageNum = Math.trunc(Number(page));
      if (useIframe) {
        // 预览 iframe 处于独立 Realm，直接在同域提取文本与视口坐标并序列化回传，避开 Xray 拦截。
        const raw = await cw.eval(`(async () => {
          const d = window.PDFViewerApplication && window.PDFViewerApplication.pdfDocument;
          if (!d || ${pageNum} < 1 || ${pageNum} > d.numPages) return "";
          const p = await d.getPage(${pageNum});
          const vp = p.getViewport({ scale: 1 });
          const tc = await p.getTextContent();
          const items = [];
          for (const it of tc.items) {
            if (it.str && it.transform) {
              const pt = it.width && it.height ? vp.convertToViewportPoint(it.transform[4], it.transform[5]) : null;
              items.push({ str: it.str, transform: pt ? [0, 0, 0, 0, pt[0], pt[1]] : [0, 0, 0, 0, 0, 0], width: it.width || 0, height: it.height || 0, hasEOL: Boolean(it.hasEOL) });
            } else if (it.hasEOL) {
              items.push({ str: "", hasEOL: true });
            }
          }
          const links = ${withLinks} ? await (${readLinks})(p, vp).catch(() => []) : null;
          return JSON.stringify({ width: vp.width, height: vp.height, scale: vp.scale, items, links });
        })()`);
        if (typeof raw === "string" && raw) {
          const data = JSON.parse(raw);
          links = data.links;
          const viewport = {
            width: data.width,
            height: data.height,
            scale: data.scale,
            convertToViewportPoint: (x, y) => [x, y]
          };
          index = SentenceHighlight.pdfContentIndex(data.items, viewport, true);
        }
      } else {
        const pdfPage = await doc.getPage(pageNum);
        const content = await pdfPage.getTextContent();
        const viewport = pdfPage.getViewport({ scale: 1 });
        index = SentenceHighlight.pdfContentIndex(content.items, viewport, true);
        if (withLinks) links = await readLinks(pdfPage, viewport).catch(() => []);
      }
      if (index && links) index.links = links;
      if (index) cache.set(doc, { page, index });
      return index;
    }

    async renderBookPDFFromFile(runtime, filePath, pageNumber, maxWidth, cacheKey = "_bookPDFCache") {
      const doc = await this.loadBookPDFDocument(runtime, filePath, cacheKey);
      if (!doc) return null;
      const total = Number(doc.numPages || 0);
      const page = await doc.getPage(Math.max(1, Math.min(total, pageNumber)));
      const scale = LitMTrans.DeepSeekWeb.bookPageScale(page, maxWidth);
      const viewport = page.getViewport({ scale });
      const canvas = runtime.window.document.createElement("canvas");
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport }).promise;
      const dataURL = await LitMTrans.DeepSeekWeb.bookPagePNG(canvas);
      const width = canvas.width, height = canvas.height;
      canvas.width = 1; canvas.height = 1;
      return { available: true, dataURL, width, height };
    }

    async pdfPageCount(attachmentID) {
      const context = await this.attachmentContext(attachmentID);
      if (U.extension(context.filePath) !== ".pdf") return { pageCount: 0 };
      try {
        if (this.hasCAJAttachment(context.attachment)) {
          const meta = await this.storage.readJSON(this.storage.path(context.documentID, "caj-source", "source.meta.json"));
          if (meta?.cacheValidated && Number(meta.pageCount) > 0) return { pageCount: Number(meta.pageCount) };
        }
        const pdf = await PDFLib.PDFDocument.load(this.normalizeCAJBytes(await this.storage.readBytes(context.filePath)), {
          ignoreEncryption: true
        });
        return { pageCount: pdf.getPageCount() };
      }
      catch (error) {
        // A page-count advisory must never prevent a user from translating a
        // PDF that the existing MinerU path can still process.
        Zotero.logError?.(error);
        return { pageCount: 0 };
      }
    }

    async stateForAttachment(attachmentID, prepareCAJ = true) {
      const context = await this.attachmentContext(attachmentID, prepareCAJ);
      const snapshot = await this.pipeline.snapshot(context, event => {
        for (const runtime of this.tabs.values()) {
          if (Number(runtime.attachmentID) === Number(attachmentID)) this.emit(runtime, event);
        }
      });
      const contentType = U.extension(context.filePath) === ".pdf" ? "application/pdf" : String(context.attachment.attachmentContentType || "").toLowerCase();
      const documentMeta = snapshot?.parsed?.meta || await this.storage.getDocumentMeta(context.documentID);
      const isBabelDocDoc = String(documentMeta?.parseProvider || "").trim().toLowerCase() === "babeldoc";
      const readerMode = !isBabelDocDoc && documentMeta?.readerMode === "stream" ? "stream" : "layout";
      const isCAJ = this.hasCAJAttachment(context.attachment);
      return {
        pluginVersion: this.version,
        item: {
          attachmentID: context.attachment.id,
          parentItemID: context.parent?.id || null,
          title: context.title,
          attachmentTitle: String(context.attachment.getField?.("title") || context.attachment.attachmentFilename || ""),
          fileName: String(context.attachment.attachmentFilename || PathUtils.filename(context.filePath)),
          contentType,
          isCAJ,
          documentID: context.documentID,
          // New documents intentionally start in layout mode. A document-level
          // value is kept alongside its translation artifacts, rather than in
          // the global preferences shared by every paper.
          readerMode,
          layoutPDFIdentity: String(documentMeta?.layoutPDFIdentity || ""),
          tablePDFPending: Boolean(documentMeta?.tablePDFPending),
          layoutTableDisplay: documentMeta?.layoutTableDisplay,
          imagePDFPending: Boolean(documentMeta?.imagePDFPending),
          layoutImageDisplay: documentMeta?.layoutImageDisplay
        },
        ...snapshot,
        settings: this.getSettings()
      };
    }

    closeTranslatedPDFReader(runtime) {
      const reader = runtime.translationReader;
      if (!reader) return;
      try { reader.pdfPreviewInitializationTask?.cancel?.(); } catch (_) {}
      try { reader.pdfPreviewCleanup?.(); } catch (_) {}
      try { reader.pdfPreview?.uninit?.(); } catch (_) {}
      reader.pdfPreview = null;
      reader.pdfPreviewAttachmentID = null;
    }

    setNativePDFReferences(runtime, data) {
      const pages = data.capabilities?.parseProvider === "babeldoc" ? data.layout?.model?.pages || [] : [];
      runtime.nativePDFReferences = data.capabilities?.parseProvider === "babeldoc";
      runtime.nativePDFReferenceKeys = SentenceHighlight.pdfReferenceKeys(pages);
      runtime.nativePDFBibliographyBoxes = new Map(pages.map(page => [page.index, []]));
      for (const { page, block } of SentenceHighlight.pdfBibliographyBlocks(pages)) {
        if (block.bbox) runtime.nativePDFBibliographyBoxes.get(page.index)
          .push(block.bbox.map((value, index) => value / (index % 2 ? page.height : page.width)));
      }
      runtime.refreshNativePDFReferences?.();
      runtime.translationReader?.refreshNativePDFReferences?.();
    }

    fitWorkbenchPDF(runtime, viewer) {
      viewer.scrollMode = 0;
      viewer.spreadMode = 0;
      const split = runtime.browser?.contentDocument?.getElementById("reader-split");
      if (split?.dataset.readerView === "both") {
        // 双栏与排版译文各留6px，避免PDF.js按默认的40px预留宽度缩放。
        const page = viewer.getPageView(viewer.currentPageNumber - 1);
        const width = viewer.container.clientWidth - 12;
        if (width > 0 && page?.width > 0) viewer.currentScale = width / page.width * page.scale;
        return;
      }
      viewer.currentScaleValue = "page-width";
    }

    async dispatch(runtime, method, payload) {
      const attachmentID = runtime.attachmentID;
      const translatedPane = payload?.pane === "translation";
      const readerState = translatedPane ? (runtime.translationReader ||= {}) : runtime;
      switch (method) {
        case "save-layout-cache": {
          const documentID = runtime.documentID;
          if (documentID && payload.key && payload.data) {
            const dir = PathUtils.join(this.storage.documentsRoot, documentID, "fit");
            await this.storage.ensureDir(dir);
            await this.storage.writeJSON(
              PathUtils.join(dir, `${U.hashString(payload.key)}.json`),
              payload.data
            );
          }
          return;
        }

        case "load-layout-cache": {
          const documentID = runtime.documentID;
          if (documentID && payload.key) {
            const file = PathUtils.join(this.storage.documentsRoot, documentID, "fit", `${U.hashString(payload.key)}.json`);
            if (await this.storage.exists(file)) {
              return await this.storage.readJSON(file, null);
            }
          }
          return null;
        }

        case "operation-state":
          return {
            operations: [...this.activeOperationMap(runtime.tabID).keys()],
            stopping: [...(this.operationStopping.get(runtime.tabID) || [])]
          };

        case "bridge-handshake":
          return { ready: true, pluginVersion: this.version, tabID: runtime.tabID };

        case "pdf-page-count":
          return this.pdfPageCount(attachmentID);

        case "reader-theme":
          return this.pdfReaderTheme(runtime);

        case "initialize":
        case "refresh": {
          const data = await this.stateForAttachment(attachmentID);
          this.setNativePDFReferences(runtime, data);
          return { ...data, readerTheme: this.pdfReaderTheme(runtime), developerDiagnosticsEnabled: Boolean(this.diagnosticTimer) };
        }

        case "viewport": {
          const rect = runtime.browser?.getBoundingClientRect?.() || runtime.container?.getBoundingClientRect?.();
          return {
            width: Math.max(0, Math.round(Number(rect?.width || 0))),
            height: Math.max(0, Math.round(Number(rect?.height || 0)))
          };
        }

        case "fit-pdf-preview": {
          if (!readerState.pdfPreview || (!translatedPane && Number(readerState.pdfPreviewAttachmentID) !== attachmentID)) return { available: false };
          const pdfWindow = readerState.pdfPreview._internalReader?._primaryView?._iframeWindow;
          const viewer = pdfWindow?.PDFViewerApplication?.pdfViewer;
          if (!viewer) return { available: false };
          const container = pdfWindow.document.getElementById("viewerContainer");
          for (let attempt = 0; attempt < 20; attempt++) {
            if (Number(container?.clientWidth || 0) > 0 && Number(container?.clientHeight || 0) > 0) break;
            await Zotero.Promise.delay(50);
          }
          if (!Number(container?.clientWidth || 0) || !Number(container?.clientHeight || 0)) return { available: false };
          this.fitWorkbenchPDF(runtime, viewer);
          try { viewer.update?.(); } catch (_) {}
          const firstPageWidth = viewer.getPageView(0)?.div?.clientWidth || 0;
          return { available: true, scale: viewer.currentScale, scaleValue: viewer.currentScaleValue, firstPageWidth };
        }

        case "render-pdf-page-background": {
          const pageNumber = Math.max(1, Math.trunc(Number(payload?.pageNumber || 1)));
          const scale = Math.max(1, Math.min(4, Number(payload?.scale || 2)));
          if (payload?.nativeReference && runtime.nativePDFReferences && payload.bbox?.length === 4) {
            try {
              const pdfWindow = readerState.pdfPreview?._internalReader?._primaryView?._iframeWindow;
              const application = pdfWindow?.PDFViewerApplication;
              const pageView = application?.pdfViewer?.getPageView(pageNumber - 1);
              let canvas = pageView?.div?.querySelector(".canvasWrapper canvas");
              if (!canvas?.width) {
                const pdfPage = await application?.pdfDocument?.getPage(pageNumber);
                if (pdfPage) {
                  const viewport = pdfPage.getViewport({ scale });
                  canvas = pdfWindow.document.createElement("canvas");
                  canvas.width = Math.ceil(viewport.width);
                  canvas.height = Math.ceil(viewport.height);
                  await pdfPage.render({ canvas, canvasContext: canvas.getContext("2d"), viewport }).promise;
                }
              }
              if (canvas?.width) {
                const [left, top, right, bottom] = payload.bbox;
                const crop = pdfWindow.document.createElement("canvas");
                crop.width = Math.ceil((right - left) * canvas.width);
                crop.height = Math.ceil((bottom - top) * canvas.height);
                const context = crop.getContext("2d");
                context.fillStyle = "#fff";
                context.fillRect(0, 0, crop.width, crop.height);
                context.drawImage(canvas, left * canvas.width, top * canvas.height,
                  (right - left) * canvas.width, (bottom - top) * canvas.height, 0, 0, crop.width, crop.height);
                return { available: true, dataURL: crop.toDataURL("image/png"), width: crop.width, height: crop.height };
              }
            } catch (error) {
              this.log(`无法从当前PDF阅读器裁剪引用：${error?.message || error}`);
            }
          }
          const renderer = this.deepSeekWebProvider?.pageRenderer
            || this.layout?.lineService?.renderer
            || (LitMTrans.DeepSeekWeb?.PDFPageRenderer ? (this._pdfPageRenderer ||= new LitMTrans.DeepSeekWeb.PDFPageRenderer(this)) : null);
          if (!renderer || typeof renderer.renderPage !== "function") return { available: false };
          try {
            const displayTheme = payload?.displayTheme;
            const themeKey = value => JSON.stringify([value?.background, value?.foreground, Boolean(value?.invertImages)]);
            if (displayTheme && (themeKey(displayTheme) !== themeKey(this.pdfReaderTheme(runtime))
              || !renderer.getPreviewIframeContext?.(runtime)?.cw?.theme)) return { available: false };
            const target = translatedPane ? { pdfPreview: readerState.pdfPreview } : runtime;
            if (translatedPane && !renderer.getPreviewIframeContext(target)) return { available: false };
            const rendered = await renderer.renderPage(target, pageNumber, { scale, bbox: payload.bbox, nativeColors: !displayTheme, returnDataURL: true });
            if (displayTheme && themeKey(displayTheme) !== themeKey(this.pdfReaderTheme(runtime))) return { available: false };
            const dataURL = rendered?.dataURL || (rendered?.data ? `data:${rendered.mime || "image/png"};base64,${rendered.data}` : "");
            if (!dataURL) return { available: false };
            return {
              available: true,
              dataURL,
              width: Number(rendered.width || 0),
              height: Number(rendered.height || 0),
              via: rendered.via || ""
            };
          } catch (_) {
            return { available: false };
          }
        }

        case "book-reader-info": {
          const context = await this.attachmentContext(attachmentID);
          const sourceDoc = runtime?.pdfPreview?._internalReader?._primaryView?._iframeWindow?.PDFViewerApplication?.pdfDocument;
          let sourcePageCount = Number(sourceDoc?.numPages || 0);
          if (!sourcePageCount) sourcePageCount = Number((await this.pdfPageCount(attachmentID))?.pageCount || 0);

          const resolveTrans = async () => {
            const previewDoc = runtime.translationReader?.pdfPreview?._internalReader?._primaryView?._iframeWindow?.PDFViewerApplication?.pdfDocument;
            if (Number(previewDoc?.numPages || 0) > 0) {
              return { kind: "preview", pageCount: Number(previewDoc.numPages) };
            }
            if (runtime._bookTranslationFile && !runtime._bookTranslationIsStream
              && runtime._bookTranslationIdentity === payload.layoutIdentity && await this.storage.exists(runtime._bookTranslationFile)) {
              const doc = await this.loadBookPDFDocument(runtime, runtime._bookTranslationFile);
              if (Number(doc?.numPages || 0) > 0) {
                return { kind: "file", filePath: runtime._bookTranslationFile, pageCount: Number(doc.numPages) };
              }
            }
            try {
              const native = await this.getNativeLayoutPDF(context);
              const nativePath = native?.root ? PathUtils.join(native.root, "translated.pdf") : "";
              if (nativePath && await this.storage.exists(nativePath)) {
                const doc = await this.loadBookPDFDocument(runtime, nativePath);
                if (Number(doc?.numPages || 0) > 0) {
                  return { kind: "file", filePath: nativePath, pageCount: Number(doc.numPages) };
                }
              }
            } catch (_) {}
            try {
              const attState = await this.layoutPDFAttachmentState(context);
              const candidateKeys = (attState.registry || [])
                .filter(entry => entry.targetLanguage === attState.targetLanguage && entry.translationKey)
                .map(entry => entry.translationKey);
              for (const key of candidateKeys.reverse()) {
                const item = Zotero.Items.getByLibraryAndKey(context.attachment.libraryID, key);
                if (item && !item.deleted && item.isPDFAttachment?.() && await item.fileExists()) {
                  const count = Number((await this.pdfPageCount(item.id))?.pageCount || 0);
                  if (count > 0) return { kind: "attachment", attachmentID: item.id, pageCount: count };
                }
              }
              for (const id of attState.sameTitleIDs || []) {
                const item = Zotero.Items.get(id);
                if (item && !item.deleted && item.getField("title") === attState.translationTitle && await item.fileExists()) {
                  const count = Number((await this.pdfPageCount(item.id))?.pageCount || 0);
                  if (count > 0) return { kind: "attachment", attachmentID: item.id, pageCount: count };
                }
              }
            } catch (_) {}
            return null;
          };

          const isStream = Boolean(payload?.isStream);
          let trans = null;
          if (isStream) {
            if (runtime._bookTranslationIsStream && runtime._bookTranslationFile && await this.storage.exists(runtime._bookTranslationFile)) {
              const doc = await this.loadBookPDFDocument(runtime, runtime._bookTranslationFile);
              if (Number(doc?.numPages || 0) > 0) {
                trans = { kind: "file", filePath: runtime._bookTranslationFile, pageCount: Number(doc.numPages) };
                runtime._bookTranslationTarget = trans;
              }
            }
          } else {
            trans = await resolveTrans();
            runtime._bookTranslationTarget = trans;
          }
          return {
            sourceAvailable: sourcePageCount > 0,
            sourcePageCount,
            translationAvailable: Boolean(trans && trans.pageCount > 0),
            translationPageCount: Number(trans?.pageCount || 0),
            translationSource: trans?.kind || "",
            translationIdentity: runtime._bookTranslationIdentity || "",
            translationIsStream: Boolean(isStream && trans?.kind === "file")
          };
        }

        case "prepare-book-translation-pdf": {
          const context = await this.attachmentContext(attachmentID);
          const isStream = Boolean(payload?.isStream);
          const identity = String(payload?.layoutIdentity || "");
          const tmpDir = this.storage.tempRoot;
          await this.storage.ensureDir(tmpDir);
          const prefix = isStream ? "book-stream" : "book-trans";
          const outPath = PathUtils.join(tmpDir, `${prefix}-${U.safeStem(context.documentID, 64)}.pdf`);
          if (identity && runtime._bookTranslationIdentity === identity && runtime._bookTranslationFile === outPath
            && await this.storage.exists(outPath)) {
            const cachedDoc = await this.loadBookPDFDocument(runtime, outPath);
            if (Number(cachedDoc?.numPages || 0) > 0) {
              runtime._bookTranslationTarget = { kind: "file", filePath: outPath, pageCount: Number(cachedDoc.numPages) };
              runtime._bookTranslationIsStream = isStream;
              return { available: true, pageCount: Number(cachedDoc.numPages), path: outPath, isStream };
            }
          }
          const printed = await this.printWorkbenchPDF(runtime, {
            pane: "translation",
            layout: !isStream,
            path: outPath,
            expectedPages: isStream ? 0 : payload?.expectedPages,
            layoutPaper: isStream ? null : payload?.layoutPaper
          });
          if (printed?.cancelled || !printed?.path) return { available: false };
          runtime._bookTranslationFile = printed.path;
          runtime._bookTranslationIdentity = identity;
          runtime._bookTranslationIsStream = isStream;
          this.destroyBookPDFCaches(runtime, ["_bookPDFCache"]);
          const doc = await this.loadBookPDFDocument(runtime, printed.path);
          const pageCount = Number(doc?.numPages || 0);
          runtime._bookTranslationTarget = pageCount > 0 ? { kind: "file", filePath: printed.path, pageCount } : null;
          return { available: pageCount > 0, pageCount, path: printed.path, isStream };
        }

        case "book-page-references": {
          const index = await this.bookSentenceIndex(runtime, readerState, translatedPane, payload.page, true);
          if (!index) return [];
          const refs = SentenceHighlight.bookReferences(index.text).map(ref => ({
            ...ref, rects: index.rects(ref.start, ref.end)
          }));
          for (const { url, rect } of index.links) {
            if (url) {
              refs.push({ kind: "url", url, rects: [rect] });
              continue;
            }
            // 出版商常用内部链接标注无方括号的上标引用。
            const label = PDFLinks.anchorText(index, rect);
            if (/^\d+(?:[,–-]\d+)*$/.test(label)) {
              const numbers = label.split(/[,–-]/);
              refs.push({ kind: "citation", number: numbers[0], numbers, rects: [rect] });
            }
          }
          return refs;
        }

        case "render-book-page": {
          const pageNumber = Math.max(1, Math.trunc(Number(payload?.pageNumber || 1)));
          const maxWidth = Math.max(512, Math.min(3072, Math.round(Number(payload?.maxWidth || 1024))));
          const options = { bookWidth: maxWidth, scale: maxWidth / 612, nativeColors: true, returnDataURL: true };
          const renderer = this.deepSeekWebProvider?.pageRenderer
            || this.layout?.lineService?.renderer
            || (LitMTrans.DeepSeekWeb?.PDFPageRenderer ? (this._pdfPageRenderer ||= new LitMTrans.DeepSeekWeb.PDFPageRenderer(this)) : null);
          try {
            if (translatedPane) {
              const transTarget = runtime._bookTranslationTarget;
              if (transTarget?.kind === "file" && transTarget.filePath) {
                const rendered = await this.renderBookPDFFromFile(runtime, transTarget.filePath, pageNumber, maxWidth, "_bookPDFCache");
                if (rendered) return rendered;
              }
              if (transTarget?.kind === "attachment" && transTarget.attachmentID && renderer) {
                const target = { attachmentID: transTarget.attachmentID };
                const rendered = await renderer.renderPage(target, pageNumber, options);
                const dataURL = rendered?.dataURL || (rendered?.data ? `data:${rendered.mime || "image/png"};base64,${rendered.data}` : "");
                if (dataURL) return { available: true, dataURL, width: Number(rendered.width || 0), height: Number(rendered.height || 0) };
              }
              if (!readerState.pdfPreview) return { available: false };
            }
            if (renderer && typeof renderer.renderPage === "function") {
              try {
                const target = translatedPane ? { pdfPreview: readerState.pdfPreview } : runtime;
                const rendered = await renderer.renderPage(target, pageNumber, options);
                const dataURL = rendered?.dataURL || (rendered?.data ? `data:${rendered.mime || "image/png"};base64,${rendered.data}` : "");
                if (dataURL) return { available: true, dataURL, width: Number(rendered.width || 0), height: Number(rendered.height || 0) };
              } catch (_) {}
            }
            // 流式模式下预览 iframe 可能隐藏或未就绪，直接从原文附件文件自加载渲染兜底
            if (!translatedPane) {
              const context = await this.attachmentContext(attachmentID);
              if (context?.filePath) {
                const rendered = await this.renderBookPDFFromFile(runtime, context.filePath, pageNumber, maxWidth, "_bookSourcePDFCache");
                if (rendered) return rendered;
              }
            }
            return { available: false };
          } catch (error) {
            this.log?.(`[书页模式] 渲染第 ${pageNumber} 页失败：${error?.message || error}`);
            return { available: false };
          }
        }

        case "initialize-pdf-preview": {
          const activeTask = readerState.pdfPreviewInitializationTask;
          if (activeTask && !activeTask.done) {
            return translatedPane && activeTask.result ? activeTask.result : { available: false, initializing: true };
          }
          const task = {
            done: false,
            cancelled: false,
            timedOut: false,
            openStarted: false,
            openSettled: true,
            cleanupRequested: false,
            cleanupDone: false,
            preview: null,
            cancel: null
          };
          const tasks = runtime.pdfPreviewInitializationTasks || (runtime.pdfPreviewInitializationTasks = new Set());
          tasks.add(task);
          readerState.pdfPreviewInitializationTask = task;
          const runtimeIsActive = () => this.tabs.get(runtime.tabID) === runtime && !runtime.closed;
          const finishTask = () => {
            if (task.openStarted && !task.openSettled) return;
            task.done = true;
            tasks.delete(task);
            if (readerState.pdfPreviewInitializationTask === task) readerState.pdfPreviewInitializationTask = null;
          };
          let cleanupPreview = () => {};
          task.cancel = () => {
            task.cancelled = true;
            cleanupPreview();
          };
          const ensureTaskActive = () => {
            if (task.cancelled || !runtimeIsActive()) {
              task.cancelled = true;
              cleanupPreview();
              throw new Error("PDF阅读器初始化已取消");
            }
          };
          const initializePreview = async () => {
          const context = await this.attachmentContext(attachmentID);
          const attachment = context.attachment;
          if (U.extension(context.filePath) !== ".pdf") return { available: false };
          const native = translatedPane
            ? await this.babeldoc?.loadNativeArtifact(context.documentID, payload.nativeRevision)
              || await this.getNativeLayoutPDF(context, payload.targetLanguage)
            : null;
          if (translatedPane && !native) return { available: false };
          const translatedAttachment = native ? await this.nativeTranslationAttachment(context, native) : null;
          const cacheOnly = Boolean(native && !translatedAttachment);
          const previewKey = native ? `${native.url}:${translatedAttachment?.id || 0}` : attachmentID;
          ensureTaskActive();
          if (readerState.pdfPreview && readerState.pdfPreviewAttachmentID === previewKey) {
            return { available: true, theme: this.pdfReaderTheme(runtime), translationAttachmentID: translatedAttachment?.id || 0 };
          }
          if (readerState.pdfPreview) {
            try { readerState.pdfPreviewCleanup?.(); } catch (_) {}
            try { readerState.pdfPreview.uninit?.(); } catch (_) {}
            readerState.pdfPreview = null;
            readerState.pdfPreviewAttachmentID = 0;
          }
          const frame = runtime.browser?.contentDocument?.getElementById(translatedPane ? "translation-pdf" : "source-pdf");
          if (!frame) throw new Error("PDF阅读器尚未准备好，请稍后重试");
          await new Promise((resolve, reject) => {
            let timer = null;
            const finish = callback => value => {
              if (timer) clearTimeout(timer);
              frame.removeEventListener("load", onLoad);
              callback(value);
            };
            const onLoad = finish(resolve);
            frame.addEventListener("load", onLoad, { once: true });
            timer = setTimeout(() => finish(reject)(new Error("Zotero PDF阅读器页面加载超时")), 15000);
            try { frame.setAttribute("src", "resource://zotero/reader/reader.html"); }
            catch (error) { finish(reject)(error); }
          });
          const preview = this.hasCAJAttachment(attachment)
            ? await this.createCAJPreview(context, frame)
            : await Zotero.Reader.openPreview(translatedAttachment?.id || attachmentID, frame);
          if (cacheOnly) {
            preview._getData = async () => ({ buf: await IOUtils.read(PathUtils.join(native.root, "translated.pdf")) });
            preview._setState = () => {};
          }
          preview._isLitMTransWorkbench = true;
          preview._runtime = runtime;
          preview._litmtransPane = translatedPane ? "translation" : "source";
          if (preview._internalReader) {
            preview._internalReader._isLitMTransWorkbench = true;
            preview._internalReader._runtime = runtime;
            preview._internalReader._litmtransPane = preview._litmtransPane;
            preview._internalReader._litmtransPDFRevision = native?.revision || "";
          }
          // ReaderPreview 面向缩略图，默认 _getState() 会返回 { scale: "page-height" }，
          // 并在 _open() 及阅读器 resize 时强制使用 page-height。
          // 这里是完整阅读窗格，必须在 _open() 前覆写 _getState 与 updatePDFAttr，
          // 并向 _open() 传入初始 state: { scale: "page-width" }。
          preview._getState = async () => ({
            pageIndex: 0,
            scale: "page-width",
            scrollMode: 0,
            spreadMode: 0
          });
          const nativeUpdatePDFAttr = preview.updatePDFAttr;
          const fitPDFToWidth = () => {
            try {
              const viewer = preview._internalReader?._primaryView?._iframeWindow?.PDFViewerApplication?.pdfViewer;
              if (viewer) this.fitWorkbenchPDF(runtime, viewer);
            } catch (_) {}
          };
          try {
            Object.defineProperty(preview, "updatePDFAttr", {
              configurable: true,
              enumerable: true,
              writable: true,
              value: fitPDFToWidth
            });
          }
          catch (_) {
            preview.updatePDFAttr = fitPDFToWidth;
          }
          // Zotero's ReaderPreview explicitly starts PDF.js with
          // `textLayerMode: 0`. That is ideal for an inert thumbnail, but it
          // removes the DOM text layer altogether: the original PDF remains
          // visible while selection, annotation, and the reader context menu
          // all stop working. Keep its embeddable lifecycle, but make the
          // reader created inside this workbench a full interactive reader.
          const readerHost = frame.contentWindow?.wrappedJSObject || frame.contentWindow;
          const createReader = readerHost?.createReader;
          if (typeof createReader === "function") {
            const createInteractiveReader = options => {
              try {
                options.preview = false;
                if (cacheOnly) {
                  options.annotations.length = 0;
                  options.showAnnotations = false;
                }
              } catch (_) {}
              return createReader.call(readerHost, options);
            };
            try {
              Cu.exportFunction(createInteractiveReader, readerHost, {
                defineAs: "createReader",
                allowCrossOriginArguments: true
              });
            }
            catch (_) {
              try { readerHost.createReader = createInteractiveReader; } catch (_) {}
            }
          }
          if (cacheOnly) preview._isReadOnly = () => true;
          else if (!translatedPane) preview._isReadOnly = () => false;
          // ReaderPreview has no host window or popupset, so its inherited
          // context-menu callback quietly fails even after text selection is
          // restored. Give this embedded reader a popup host and translate its
          // nested iframe coordinates into the Zotero window's screen space.
          const controller = this;
          const hostWindow = runtime.browser?.ownerGlobal || Zotero.getMainWindow();
          const popupset = hostWindow.document.createXULElement("popupset");
          hostWindow.document.documentElement.appendChild(popupset);
          preview._window = hostWindow;
          preview._popupset = popupset;
          preview._openContextMenu = async ({ x, y, itemGroups }) => {
            try {
              if (!hostWindow) return;
              const targetPopupset = popupset;
              if (!targetPopupset) return;

              const popup = hostWindow.document.createXULElement("menupopup");
              targetPopupset.appendChild(popup);
              const done = Zotero.Promise.defer();
              popup.addEventListener("popuphidden", event => {
                if (event.target !== popup) return;
                try { popup.remove(); } catch (_) {}
                done.resolve();
              });

              const openInLitMTransLabel = localize("在LitMTrans中打开", "Open in LitMTrans");
              const isOpenInLitMTrans = (it) => {
                const label = String(it?.label || "").trim();
                return label === openInLitMTransLabel || label === "在LitMTrans中打开" || label === "Open in LitMTrans";
              };

              let filteredGroups = [];
              try {
                filteredGroups = (itemGroups || [])
                  .map(group => (group || []).filter(item => !isOpenInLitMTrans(item)))
                  .filter(group => group.length > 0);
              } catch (_) {
                filteredGroups = itemGroups || [];
              }

              let isWeb = false;
              try {
                isWeb = controller.isRuntimeWebMode(runtime);
              } catch (_) {}

              if (isWeb && !translatedPane) {
                filteredGroups.push([
                  {
                    label: "原文添加至AI",
                    onCommand: () => {
                      void controller.addPaperSourceToAI(runtime);
                    }
                  },
                  {
                    label: "图形式添加至AI",
                    onCommand: () => {
                      void controller.addPaperPagesToAI(runtime);
                    }
                  }
                ]);
              }

              // 嵌入的原始PDF属于Zotero Reader子文档，右键事件不会冒泡到
              // 工作台。把请求转回工作台，复用解析版排版原文的完整导出链路。
              filteredGroups.push([{
                label: translatedPane ? "导出排版译文为PDF" : "导出排版原文为PDF",
                onCommand: () => {
                  const sent = controller.sendToPage(runtime, {
                    type: "event",
                    payload: { type: "export-reader-pdf", pane: translatedPane ? "translation" : "source" }
                  });
                  if (!sent) controller.log("排版原文导出请求未送达工作台");
                }
              }]);

              for (const [groupIndex, group] of filteredGroups.entries()) {
                for (const item of group || []) {
                  if (item.groups) {
                    const menu = hostWindow.document.createXULElement("menu");
                    menu.setAttribute("label", item.label || "");
                    const submenu = hostWindow.document.createXULElement("menupopup");
                    menu.appendChild(submenu);
                    for (const nestedGroup of item.groups || []) {
                      for (const nestedItem of nestedGroup || []) {
                        const nested = hostWindow.document.createXULElement("menuitem");
                        nested.setAttribute("label", nestedItem.label || "");
                        if (nestedItem.disabled) nested.setAttribute("disabled", "true");
                        nested.addEventListener("command", () => nestedItem.onCommand?.());
                        submenu.appendChild(nested);
                      }
                    }
                    popup.appendChild(menu);
                    continue;
                  }
                  const menuitem = hostWindow.document.createXULElement("menuitem");
                  menuitem.setAttribute("label", item.label || "");
                  if (item.disabled) menuitem.setAttribute("disabled", "true");
                  if (item.color) {
                    menuitem.className = "menuitem-iconic";
                    try {
                      menuitem.setAttribute("image", preview._getColorIcon(item.color, item.checked));
                    } catch (_) {}
                  }
                  else if (item.checked) {
                    menuitem.setAttribute("type", "checkbox");
                    menuitem.setAttribute("checked", "true");
                  }
                  menuitem.addEventListener("command", () => item.onCommand?.());
                  popup.appendChild(menuitem);
                }
                if (groupIndex < filteredGroups.length - 1) {
                  popup.appendChild(hostWindow.document.createXULElement("menuseparator"));
                }
              }

              let screenX = 0;
              let screenY = 0;
              try {
                const outerRect = runtime.browser?.getBoundingClientRect?.() || { x: 0, y: 0 };
                const frameRect = frame.getBoundingClientRect();
                const screenPoint = hostWindow.windowUtils.toScreenRectInCSSUnits(
                  Number(outerRect.x || 0) + frameRect.x + Number(x || 0),
                  Number(outerRect.y || 0) + frameRect.y + Number(y || 0),
                  0, 0
                );
                screenX = screenPoint.x;
                screenY = screenPoint.y;
              } catch (_) {
                screenX = Number(x || 0);
                screenY = Number(y || 0);
              }

              setTimeout(() => {
                try {
                  popup.openPopupAtScreen(screenX, screenY, true);
                } catch (e) {
                  popup.remove();
                  controller.log(`popup.openPopupAtScreen error: ${e?.message || e}`);
                  done.resolve();
                }
              });

              return done.promise;
            } catch (err) {
              controller.log(`preview._openContextMenu error: ${err?.message || err}`);
            }
          };
          task.preview = preview;
          cleanupPreview = () => {
            task.cleanupRequested = true;
            if (task.openStarted && !task.openSettled) return;
            if (task.cleanupDone) return;
            task.cleanupDone = true;
            if (readerState.pdfPreview === preview) {
              try { readerState.pdfPreviewCleanup?.(); } catch (_) {}
              readerState.pdfPreview = null;
              readerState.pdfPreviewAttachmentID = 0;
            }
            try { popupset.remove(); } catch (_) {}
            try { preview.uninit?.(); } catch (_) {}
            finishTask();
          };
          ensureTaskActive();
          task.openStarted = true;
          task.openSettled = false;
          const initialReaderState = {
            pageIndex: 0,
            scale: "page-width",
            scrollMode: 0,
            spreadMode: 0
          };
          const openPromise = Promise.resolve().then(() => preview._open({
            state: initialReaderState
          }));
          openPromise.then(
            () => {
              task.openSettled = true;
              try {
                if (preview._internalReader) {
                  preview._internalReader._isLitMTransWorkbench = true;
                  preview._internalReader._runtime = runtime;
                  preview._internalReader._litmtransPane = preview._litmtransPane;
                  preview._internalReader._litmtransPDFRevision = native?.revision || "";
                }
              } catch (_) {}
              if (task.cleanupRequested || task.cancelled || task.timedOut || !runtimeIsActive()) cleanupPreview();
            },
            () => {
              task.openSettled = true;
              cleanupPreview();
            }
          );
          let openTimer = null;
          const opened = await Promise.race([
            openPromise,
            new Promise((_, reject) => {
              openTimer = setTimeout(() => {
                task.timedOut = true;
                reject(new Error("Zotero PDF阅读器初始化超时"));
              }, 45000);
            })
          ]).catch(error => {
            // 超时只会结束等待，不能取消 Zotero 内部的 _open()。等它迟到完成
            // 或失败后再清理，避免旧实例与下一次重试并行存活。
            cleanupPreview();
            throw error;
          }).finally(() => {
            if (openTimer) clearTimeout(openTimer);
          });
          if (!opened) {
            cleanupPreview();
            throw new Error("无法打开Zotero PDF阅读器");
          }
          ensureTaskActive();
          // ReaderPreview is intended for compact, single-page previews. Its
          // defaults deliberately hide the viewer scroller and force page
          // mode, which is unsuitable for the workbench's reading pane.
          const pdfWindow = preview._internalReader?._primaryView?._iframeWindow;
          const pdfViewer = pdfWindow?.PDFViewerApplication?.pdfViewer;
          if (!pdfWindow || !pdfViewer) {
            cleanupPreview();
            throw new Error("Zotero PDF阅读器未能加载此页面");
          }
          pdfWindow.removeEventListener("resize", preview.updatePDFAttr);
          pdfWindow.removeEventListener("resize", nativeUpdatePDFAttr);
          // The selection toolbar (including our “Ask AI” section) belongs
          // to the outer reader.html document, rather than PDF.js's nested
          // iframe. ReaderPreview hides that outer UI by default, so restore
          // it there and hide only its redundant top toolbar.
          const readerWindow = preview._iframeWindow || frame.contentWindow;
          const readerStyle = readerWindow?.document?.createElement?.("style");
          if (readerStyle) {
            readerStyle.id = "litmtrans-interactive-reader-ui";
            readerStyle.textContent = `
              #split-view, .split-view { top: 0 !important; inset-inline-start: 0 !important; }
              #reader-ui { display: block !important; height: 100% !important; }
              #reader-ui > div > div:first-child { display: none !important; }
              #reader-ui > div > div:nth-child(2), #reader-ui .sidebar, #reader-ui .sidebar-resizer { display: none !important; }
            `;
            readerWindow.document.head.appendChild(readerStyle);
          }
          const style = pdfWindow.document.createElement("style");
          style.id = "litmtrans-scrollable-original-pdf";
          style.textContent = `
            #mainContainer { margin-inline-start: -1px; }
            #viewerContainer { overflow: auto !important; }
            .pdfViewer { padding-bottom: 24px !important; }
            .litmtrans-reference-layer { display: contents; }
            .litmtrans-reference-tint {
              display: none; position: absolute; z-index: 1; pointer-events: none;
              background: #1767bf; mix-blend-mode: screen;
            }
            :root[data-litmtrans-reference-white] .litmtrans-reference-tint { display: block; }
            .litmtrans-reference-link {
              position: absolute; z-index: 20; display: block; pointer-events: auto; cursor: pointer;
              appearance: none; margin: 0; padding: 0; border: 0; background: transparent; color: #3b82f6;
            }
            .litmtrans-reference-link[data-reference-marker] { box-shadow: inset 0 -1px currentColor; }
            :root[data-litmtrans-reference-white] .litmtrans-reference-link[data-tinted] { box-shadow: none; }
            .litmtrans-reference-link:hover,
            :root[data-litmtrans-reference-white] .litmtrans-reference-link[data-tinted]:hover { box-shadow: 0 1px currentColor; }
            .litmtrans-reference-link:focus-visible { outline: 1px solid currentColor; outline-offset: 1px; }
          `;
          pdfWindow.document.head.appendChild(style);
          fitPDFToWidth();
          pdfWindow.addEventListener("resize", fitPDFToWidth, { passive: true });
          ensureTaskActive();
          readerState.pdfPreview = preview;
          readerState.pdfPreviewAttachmentID = previewKey;
          const stopReaderTheme = translatedPane ? null : this.observePDFReaderTheme(runtime, attachmentID);
          const pane = translatedPane ? "translation" : "source";
          const eventBus = pdfWindow.PDFViewerApplication?.eventBus;
          // Zotero恢复阅读位置时可能再次写入page-width，等本次定位完成再校正双栏宽度。
          const restoreSplitWidth = ({ presetValue }) => {
            if (presetValue !== "page-width") return;
            Promise.resolve().then(() => {
              if (pdfViewer.currentScaleValue === "page-width"
                  && frame.ownerDocument.getElementById("reader-split")?.dataset.readerView === "both") {
                fitPDFToWidth();
              }
            });
          };
          if (eventBus?.on) {
            eventBus.on("scalechanging", restoreSplitWidth);
            eventBus.on("pagesloaded", fitPDFToWidth);
            eventBus.on("pagesinit", fitPDFToWidth);
          }
          const viewerContainer = pdfWindow.document.getElementById("viewerContainer");
          const anchorRatio = .35;
          let locationFrame = 0;
          let lastEmittedLocation = null;
          const pageContentBox = pageView => {
            const div = pageView?.div;
            if (!div) return null;
            const rect = div.getBoundingClientRect?.();
            if (!rect || !(rect.height > 0)) return null;
            const borderTop = Number(div.clientTop || 0);
            const contentHeight = Number(div.clientHeight || 0) > 0 ? Number(div.clientHeight) : rect.height;
            return {
              top: rect.top + borderTop,
              bottom: rect.top + borderTop + contentHeight,
              height: contentHeight
            };
          };
          const zoomOriginalPDF = event => {
            if (!event.ctrlKey || !event.deltaY) return;
            // Keep the source PDF's Ctrl+wheel behavior inside the embedded
            // Reader. This changes only PDF.js's viewport scale; the Zotero
            // attachment and every translated-layout datum remain untouched.
            event.preventDefault();
            event.stopPropagation();
            const current = Number(pdfViewer.currentScale || 1);
            const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12;
            pdfViewer.currentScaleValue = String(Math.max(.5, Math.min(4, current * factor)));
          };
          const emitLocation = event => {
            if (locationFrame) return;
            const fromPageChanging = Boolean(event?.pageNumber);
            locationFrame = pdfWindow.requestAnimationFrame(() => {
              locationFrame = 0;
              const currentTop = Number(viewerContainer?.scrollTop || 0);
              const suppression = readerState.pdfSyncSuppression;
              if (suppression && Date.now() < suppression.until) {
                if (fromPageChanging || suppression.targetTop == null || Math.abs(currentTop - suppression.targetTop) <= 4) {
                  return;
                }
              }
              const hintPage = Math.max(1, Number(event?.pageNumber || pdfViewer.currentPageNumber || 1));
              const pagesCount = Math.max(hintPage, Number(pdfViewer.pagesCount || hintPage));
              const viewerRect = viewerContainer?.getBoundingClientRect?.();
              const focusY = (viewerRect?.top || 0) + Number(viewerContainer?.clientHeight || 0) * anchorRatio;
              // 根据锚点线实际命中的页面计算页码与页内比例，避免 currentPageNumber 跨页滞后导致比率被钳位在 0/1。
              let page = hintPage;
              let bestBox = pageContentBox(pdfViewer.getPageView?.(hintPage - 1));
              const candidates = [];
              for (let candidate = Math.max(1, hintPage - 2); candidate <= Math.min(pagesCount, hintPage + 2); candidate++) {
                const box = pageContentBox(pdfViewer.getPageView?.(candidate - 1));
                if (box) candidates.push({ page: candidate, box });
              }
              if (candidates.length) {
                const containing = candidates.find(item => item.box.top <= focusY && item.box.bottom >= focusY);
                if (containing) {
                  page = containing.page;
                  bestBox = containing.box;
                } else {
                  let chosen = candidates[0];
                  let bestDistance = Infinity;
                  for (const item of candidates) {
                    const distance = focusY < item.box.top
                      ? item.box.top - focusY
                      : (focusY > item.box.bottom ? focusY - item.box.bottom : 0);
                    if (distance < bestDistance) {
                      bestDistance = distance;
                      chosen = item;
                    }
                  }
                  page = chosen.page;
                  bestBox = chosen.box;
                }
              }
              const rawRatio = bestBox ? (focusY - bestBox.top) / Math.max(1, bestBox.height) : 0;
              const pageRatio = Math.max(-0.15, Math.min(1.15, rawRatio));
              if (lastEmittedLocation
                  && lastEmittedLocation.page === page
                  && Math.abs(lastEmittedLocation.scrollTop - currentTop) < 0.5
                  && Math.abs(lastEmittedLocation.pageRatio - pageRatio) < 0.0005) {
                return;
              }
              lastEmittedLocation = { page, scrollTop: currentTop, pageRatio };
              this.sendToPage(runtime, { type: "event", payload: { type: "reader-location", pane, page, pageRatio, anchorRatio } });
            });
          };
          const readerScroll = () => emitLocation();
          const readerUserScroll = event => {
            if (event?.ctrlKey) return;
            readerState.pdfSyncSuppression = null;
            lastEmittedLocation = null;
            this.sendToPage(runtime, { type: "event", payload: { type: "reader-user-scroll", pane } });
          };
          let selectionFrame = 0;
          const emitSelection = () => {
            if (selectionFrame) return;
            selectionFrame = pdfWindow.requestAnimationFrame(() => {
              selectionFrame = 0;
              const selection = pdfWindow.getSelection?.();
              const text = String(selection?.toString?.() || "").replace(/\s+/g, " ").trim();
              if (!text || selection.isCollapsed || !selection.rangeCount) {
                this.sendToPage(runtime, { type: "event", payload: { type: "native-pdf-selection", pane } });
                return;
              }
              const rangeRect = selection.getRangeAt(0).getBoundingClientRect?.();
              const pdfFrame = preview._internalReader?._primaryView?._iframe;
              const outerRect = frame.getBoundingClientRect();
              const pdfRect = pdfFrame?.getBoundingClientRect?.();
              const page = Math.max(1, Number(selection.anchorNode?.parentElement?.closest(".page[data-page-number]")?.dataset.pageNumber || pdfViewer.currentPageNumber || 1));
              const pageRect = pdfViewer.getPageView?.(page - 1)?.div?.getBoundingClientRect?.();
              const pdfRects = pageRect?.width && pageRect?.height
                ? Array.from(selection.getRangeAt(0).getClientRects?.() || [])
                  .map(rect => ({
                    x: (rect.left - pageRect.left) / pageRect.width,
                    y: (rect.top - pageRect.top) / pageRect.height,
                    width: rect.width / pageRect.width,
                    height: rect.height / pageRect.height
                  }))
                  .filter(rect => rect.width > 0 && rect.height > 0 && rect.x < 1 && rect.y < 1 && rect.x + rect.width > 0 && rect.y + rect.height > 0)
                  .map(rect => ({
                    x: Math.max(0, rect.x), y: Math.max(0, rect.y),
                    width: Math.min(1, rect.width), height: Math.min(1, rect.height)
                  }))
                : [];
              this.sendToPage(runtime, {
                type: "event",
                payload: {
                  type: "native-pdf-selection",
                  pane,
                  text,
                  page,
                  pdfRects,
                  x: outerRect.x + Number(pdfRect?.x || 0) + Number(rangeRect?.left || 0) + Number(rangeRect?.width || 0) / 2,
                  y: outerRect.y + Number(pdfRect?.y || 0) + Number(rangeRect?.bottom || 0)
                }
              });
            });
          };
          const emitSentenceClick = event => {
            if (event.button !== 0 || event.detail !== 1 || event.ctrlKey
                || event.metaKey || event.shiftKey || event.altKey || event.target.closest?.("button, input, .litmtrans-reference-link")
                || pdfWindow.getSelection()?.isCollapsed === false) return;
            const page = event.target.closest?.(".page[data-page-number]");
            if (!page) return;
            const link = event.target.closest?.("a");
            if (link && !link.closest(".linkAnnotation") && !link.classList.contains("internalLink")) return;
            const box = SentenceHighlight.pdfPageBox(page);
            this.sendToPage(runtime, { type: "event", payload: {
              type: "native-pdf-sentence-click", pane, page: Number(page.dataset.pageNumber),
              point: { x: (event.clientX - box.left) / box.width, y: (event.clientY - box.top) / box.height }
            } });
          };
          const referencePages = new WeakMap();
          let referenceReaderClosed = false;
          const sendReference = (ref, link) => {
            let reference = null;
            if (ref) {
              const rect = link.getBoundingClientRect();
              const outer = frame.getBoundingClientRect();
              const inner = preview._internalReader?._primaryView?._iframe?.getBoundingClientRect();
              const left = outer.left + (inner?.left || 0), top = outer.top + (inner?.top || 0);
              reference = { kind: ref.kind, number: ref.number, numbers: ref.numbers, anchor: {
                left: left + rect.left, right: left + rect.right, top: top + rect.top, bottom: top + rect.bottom
              } };
            }
            this.sendToPage(runtime, { type: "event", payload: { type: "native-pdf-reference-hover", pane, reference } });
          };
          const renderReferenceLinks = async pageView => {
            const pdfPage = pageView?.pdfPage;
            const page = pageView?.div;
            const keys = runtime.nativePDFReferenceKeys;
            if (!runtime.nativePDFReferences || !keys?.size || !pdfPage || !page || referenceReaderClosed) return;
            const key = [...keys].join("|");
            const textLayer = page.querySelector(".textLayer")?.firstChild?.parentElement;
            const previous = referencePages.get(page);
            if (previous?.key === key && previous.textLayer === textLayer
                && (previous.pending || previous.layer?.isConnected)) return;
            previous?.layer?.remove();
            const entry = { key, textLayer, pending: true };
            referencePages.set(page, entry);
            try {
              const content = await pdfPage.getTextContent();
              if (referenceReaderClosed || referencePages.get(page) !== entry || !runtime.nativePDFReferences) return;
              const index = SentenceHighlight.pdfContentIndex(content.items, pageView.viewport, true);
              if (!index) return;
              const layer = pdfWindow.document.createElement("div");
              layer.className = "litmtrans-reference-layer";
              const bibliography = runtime.nativePDFBibliographyBoxes.get(Number(page.dataset.pageNumber)) || [];
              const eligible = ref => (ref.numbers || [ref.number]).every(number => keys.has(`${ref.kind}:${number}`));
              let measuredRects = false;
              let text = index.text;
              let refs = SentenceHighlight.pdfReferenceLinks(text).filter(eligible);
              let rectsFor = ref => index.rects(ref.start, ref.end);
              if (textLayer) {
                const { nodes, text: layerText } = SentenceHighlight.textOffsets(textLayer);
                const measured = SentenceHighlight.pdfReferenceLinks(layerText).filter(eligible);
                const signature = values => values.map(ref => [ref.kind, ...(ref.numbers || [ref.number])].join(":")).join("|");
                if (measured.length && signature(measured) === signature(refs)) {
                  measuredRects = true;
                  text = layerText;
                  refs = measured;
                  rectsFor = ref => {
                    const range = SentenceHighlight.textRange(nodes, ref.start, ref.end);
                    const box = SentenceHighlight.pdfPageBox(page);
                    return Array.from(range?.getClientRects() || [], rect => [
                      (rect.left - box.left) / box.width, (rect.top - box.top) / box.height,
                      (rect.right - box.left) / box.width, (rect.bottom - box.top) / box.height
                    ]).filter(rect => rect[0] < rect[2] && rect[1] < rect[3]);
                  };
                }
              }
              for (const ref of refs) {
                for (const [segment, [left, top, right, bottom]] of rectsFor(ref).entries()) {
                  if (ref.kind === "citation" && bibliography.some(box =>
                    SentenceHighlight.contains(box, { x: (left + right) / 2, y: (top + bottom) / 2 }, .002))) continue;
                  const link = pdfWindow.document.createElement("button");
                  link.className = "litmtrans-reference-link";
                  link.dataset.reference = `${ref.kind}:${ref.number}`;
                  link.type = "button";
                  link.tabIndex = segment === 0 ? 0 : -1;
                  link.setAttribute("aria-label", text.slice(ref.start, ref.end));
                  const position = `left:${left * 100}%;top:${top * 100}%;width:${(right - left) * 100}%;height:${(bottom - top) * 100}%`;
                  link.style.cssText = position;
                  if (translatedPane) {
                    link.dataset.referenceMarker = "";
                    // 白底上只给精确定位的字形着色。滤色保留白纸和原字形像素位置。
                    if (measuredRects) {
                      const tint = pdfWindow.document.createElement("span");
                      tint.className = "litmtrans-reference-tint";
                      tint.setAttribute("aria-hidden", "true");
                      tint.style.cssText = position;
                      layer.appendChild(tint);
                      link.dataset.tinted = "";
                    }
                  }
                  const show = () => sendReference(ref, link);
                  const hide = () => sendReference(null);
                  link.addEventListener("mouseenter", show, false, true);
                  link.addEventListener("mouseleave", hide, false, true);
                  link.addEventListener("focus", show);
                  link.addEventListener("blur", hide);
                  link.addEventListener("click", event => {
                    event.preventDefault();
                    event.stopPropagation();
                    show();
                  }, false, true);
                  layer.appendChild(link);
                }
              }
              entry.layer = layer;
              page.appendChild(layer);
            } finally {
              entry.pending = false;
            }
          };
          const loadRenderedReferencePage = event => {
            if (translatedPane) {
              const paper = this.pdfReaderTheme(readerState).background.toLowerCase();
              pdfWindow.document.documentElement.toggleAttribute("data-litmtrans-reference-white", /^#(?:fff|ffffff|ffffffff)$/.test(paper));
            }
            const pageView = pdfViewer.getPageView((event?.pageNumber || pdfViewer.currentPageNumber || 1) - 1);
            void renderReferenceLinks(pageView).catch(error => this.log(`建立PDF引用链接失败：${error?.message || error}`));
          };
          readerState.refreshNativePDFReferences = () => {
            if (!runtime.nativePDFReferenceKeys?.size) {
              for (const layer of pdfWindow.document.querySelectorAll(".litmtrans-reference-layer")) layer.remove();
              return;
            }
            for (const visible of pdfViewer._getVisiblePages?.().views || []) {
              loadRenderedReferencePage({ pageNumber: visible.id });
            }
            loadRenderedReferencePage();
          };
          readerState.refreshNativePDFReferences();
          const reportPageNumber = () => {
            this.sendToPage(runtime, { type: "event", payload: {
              type: "reader-page-number", pane, attachmentID,
              page: pdfViewer.currentPageNumber, total: pdfViewer.pagesCount
            } });
          };
          reportPageNumber();
          if (eventBus?.on) {
            eventBus.on("pagechanging", reportPageNumber);
            eventBus.on("pagesloaded", reportPageNumber);
            eventBus.on("pagechanging", emitLocation);
            eventBus.on("pagerendered", loadRenderedReferencePage);
            eventBus.on("textlayerrendered", loadRenderedReferencePage);
          }
          if (viewerContainer) {
            viewerContainer.addEventListener("scroll", readerScroll, { passive: true });
            viewerContainer.addEventListener("wheel", readerUserScroll, { passive: true });
            viewerContainer.addEventListener("pointerdown", readerUserScroll, { passive: true });
            viewerContainer.addEventListener("touchstart", readerUserScroll, { passive: true });
            pdfWindow.document.addEventListener("click", emitSentenceClick, true);
            pdfWindow.document.addEventListener("keydown", readerUserScroll, { passive: true });
            pdfWindow.document.addEventListener("selectionchange", emitSelection);
            // Capture before PDF.js handles the wheel event so it cannot
            // escape the iframe as an application/browser zoom gesture.
            viewerContainer.addEventListener("wheel", zoomOriginalPDF, { capture: true, passive: false });
          }
          {
            readerState.pdfPreviewCleanup = () => {
              try { stopReaderTheme?.(); } catch (_) {}
              try { eventBus?.off?.("scalechanging", restoreSplitWidth); } catch (_) {}
              try { eventBus?.off?.("pagesloaded", fitPDFToWidth); } catch (_) {}
              try { eventBus?.off?.("pagesinit", fitPDFToWidth); } catch (_) {}
              eventBus?.off?.("pagechanging", reportPageNumber);
              eventBus?.off?.("pagesloaded", reportPageNumber);
              try { eventBus?.off?.("pagechanging", emitLocation); } catch (_) {}
              try { eventBus?.off?.("pagerendered", loadRenderedReferencePage); } catch (_) {}
              try { eventBus?.off?.("textlayerrendered", loadRenderedReferencePage); } catch (_) {}
              try { viewerContainer?.removeEventListener("scroll", readerScroll); } catch (_) {}
              try { viewerContainer?.removeEventListener("wheel", readerUserScroll); } catch (_) {}
              try { viewerContainer?.removeEventListener("pointerdown", readerUserScroll); } catch (_) {}
              try { viewerContainer?.removeEventListener("touchstart", readerUserScroll); } catch (_) {}
              pdfWindow.document.removeEventListener("click", emitSentenceClick, true);
              referenceReaderClosed = true;
              readerState.refreshNativePDFReferences = null;
              for (const layer of pdfWindow.document.querySelectorAll(".litmtrans-reference-layer")) layer.remove();
              SentenceHighlight.clear(pdfWindow.document);
              try { pdfWindow.document.removeEventListener("keydown", readerUserScroll); } catch (_) {}
              try { pdfWindow.document.removeEventListener("selectionchange", emitSelection); } catch (_) {}
              try { viewerContainer?.removeEventListener("wheel", zoomOriginalPDF, true); } catch (_) {}
              try { pdfWindow.removeEventListener("resize", fitPDFToWidth); } catch (_) {}
              try { if (locationFrame) pdfWindow.cancelAnimationFrame(locationFrame); } catch (_) {}
              try { if (selectionFrame) pdfWindow.cancelAnimationFrame(selectionFrame); } catch (_) {}
              try { readerStyle?.remove(); } catch (_) {}
              try { popupset?.remove(); } catch (_) {}
              readerState.pdfSyncSuppression = null;
              readerState.pdfPreviewCleanup = null;
            };
          }
          return { available: true, page: Number(pdfViewer.currentPageNumber || 1), theme: this.pdfReaderTheme(runtime),
            translationAttachmentID: translatedAttachment?.id || 0 };
          };
          try {
            task.result = initializePreview();
            return await task.result;
          }
          catch (error) {
            cleanupPreview();
            if (task.timedOut) {
              return { available: false, initializing: true, retryable: false, reopenRequired: true };
            }
            throw error;
          }
          finally {
            if (!task.openStarted || task.openSettled) finishTask();
          }
        }

        case "reader-preview-location": {
          const pdfWindow = readerState.pdfPreview?._internalReader?._primaryView?._iframeWindow;
          const pdfViewer = pdfWindow?.PDFViewerApplication?.pdfViewer;
          if (!pdfViewer) return { available: false, page: 0 };
          return { available: true, page: Math.max(1, Number(pdfViewer.currentPageNumber || 1)) };
        }

        case "close-translated-pdf-preview": {
          this.closeTranslatedPDFReader(runtime);
          return null;
        }

        case "reader-sentence-highlight": {
          const book = payload.book;
          const pdfWindow = readerState.pdfPreview?._internalReader?._primaryView?._iframeWindow;
          const request = readerState.pdfSentenceRequest = (readerState.pdfSentenceRequest || 0) + 1;
          if ("enabled" in payload) readerState.pdfSentenceHighlightEnabled = Boolean(payload.enabled);
          if (!book && !pdfWindow) return null;
          const pageView = !book && payload.page && pdfWindow.PDFViewerApplication?.pdfViewer?.getPageView?.(payload.page - 1);
          const page = pageView?.div;
          if (!book && (!page || !readerState.pdfSentenceHighlightEnabled)) {
            SentenceHighlight.clear(pdfWindow.document);
            return null;
          }
          // 书页点击使用PDF归一化坐标，避免受后台预览文字层的缩放和挂载状态影响。
          const pageBox = book ? null : SentenceHighlight.pdfPageBox(page);
          const textIndex = book
            ? await this.bookSentenceIndex(runtime, readerState, translatedPane, payload.page)
            : SentenceHighlight.pdfTextIndex(page.querySelector(".textLayer"));
          if (book && (!textIndex || request !== readerState.pdfSentenceRequest)) return null;
          const point = payload.point;
          const candidates = payload.candidates;
          const matchesFor = (index, text, box, region = false) => {
            const allowFuzzy = !region;
            const matches = SentenceHighlight.pdfMatches(index, text, box, pageBox, payload.native, allowFuzzy);
            if (matches.length || !payload.native || !translatedPane) return matches;
            if (box) {
              const expanded = [box[0] - .03, box[1] - .04, box[2] + .03, box[3] + .06];
              const nearby = SentenceHighlight.pdfMatches(index, text, expanded, pageBox, true, allowFuzzy);
              if (nearby.length) return nearby;
            }
            const wide = SentenceHighlight.pdfMatches(index, text, null, pageBox, true, allowFuzzy);
            return wide.length === 1 ? wide : [];
          };
          let contentIndex;
          let hit = null;
          let fallback = null;
          const paragraphMatches = new Map();
          const contentParagraphMatches = new Map();
          for (const [index, candidate] of candidates.entries()) {
            if (payload.targetIndex !== undefined && payload.targetIndex !== index) continue;
            const { text, box, allowFallback, occurrence, region, paragraphIndex } = candidate;
            if (paragraphIndex !== undefined && !paragraphMatches.has(candidate)) {
              const paragraph = candidates.filter(item => item.paragraphIndex === paragraphIndex);
              const matches = SentenceHighlight.pdfParagraphMatches(textIndex, paragraph, pageBox, payload.native);
              paragraph.forEach((item, i) => paragraphMatches.set(item, matches[i]));
            }
            let matches = paragraphMatches.has(candidate)
              ? paragraphMatches.get(candidate)
              : matchesFor(textIndex, text, box, region);
            if (!matches.length && paragraphMatches.has(candidate) && payload.native && translatedPane) {
              matches = matchesFor(textIndex, text, box, region);
            }
            if (!matches.length && pageView?.pdfPage) {
              if (contentIndex === undefined) {
                const content = await pageView.pdfPage.getTextContent();
                if (request !== readerState.pdfSentenceRequest) return null;
                contentIndex = SentenceHighlight.pdfContentIndex(content.items, pageView.viewport, true);
              }
              if (paragraphIndex !== undefined && !contentParagraphMatches.has(candidate)) {
                const paragraph = candidates.filter(item => item.paragraphIndex === paragraphIndex);
                const contentMatches = SentenceHighlight.pdfParagraphMatches(contentIndex, paragraph, pageBox, payload.native);
                paragraph.forEach((item, i) => contentParagraphMatches.set(item, contentMatches[i]));
              }
              matches = contentParagraphMatches.has(candidate)
                ? contentParagraphMatches.get(candidate)
                : matchesFor(contentIndex, text, box, region);
              if (!matches.length && contentParagraphMatches.has(candidate) && payload.native && translatedPane) {
                matches = matchesFor(contentIndex, text, box, region);
              }
            }
            const rects = point
              ? (allowFallback || occurrence !== undefined || matches.length === 1)
                && matches.find(match => match.some(rect => SentenceHighlight.contains(rect, point, .003)))
              : (matches.length === 1 && (paragraphIndex !== undefined || occurrence === undefined)
                ? matches[0] : matches[occurrence]);
            if (rects) {
              hit = { index, rects, region };
              break;
            }
            if (!fallback && allowFallback && (!point || (!matches.length && SentenceHighlight.contains(box, point)))) {
              const fallbackRects = SentenceHighlight.pdfBoxRects(textIndex, box, pageBox);
              const contentFallbackRects = !fallbackRects.length && contentIndex
                ? SentenceHighlight.pdfBoxRects(contentIndex, box, pageBox) : [];
              const lineRects = fallbackRects.length ? fallbackRects : contentFallbackRects;
              fallback = lineRects.length
                ? { index, rects: lineRects, region: true }
                : { index, rects: [box], region: true, boxFallback: true };
            }
          }
          hit ||= fallback;
          if (book) return hit;
          if (!hit) {
            SentenceHighlight.clear(pdfWindow.document);
            return null;
          }
          SentenceHighlight.paint(page, hit.rects, {
            theme: this.pdfReaderTheme(runtime),
            region: hit.region,
            boxFallback: Boolean(hit.boxFallback)
          });
          if (!point) {
            const viewer = pdfWindow.document.getElementById("viewerContainer");
            const viewport = viewer.getBoundingClientRect();
            const y = pageBox.top + hit.rects[0][1] * pageBox.height;
            if (y < viewport.top || y >= viewport.bottom) {
              viewer.scrollTop += y - viewport.top - viewer.clientHeight * .35;
              readerState.pdfSyncSuppression = { until: Date.now() + 260, targetTop: viewer.scrollTop };
            }
          }
          return { index: hit.index };
        }

        case "reader-preview-jump": {
          const pdfWindow = readerState.pdfPreview?._internalReader?._primaryView?._iframeWindow;
          const pdfViewer = pdfWindow?.PDFViewerApplication?.pdfViewer;
          if (!pdfViewer) throw new Error("Zotero PDF阅读器尚未准备好");
          const page = Math.max(1, Math.min(Number(pdfViewer.pagesCount || Infinity), Math.trunc(Number(payload.page || 1))));
          const pageRatio = Math.max(-0.15, Math.min(1.15, Number(payload.pageRatio || 0)));
          const anchorRatio = Math.max(0, Math.min(1, Number(payload.anchorRatio ?? .5)));
          const pageContentMetrics = div => {
            if (!div) return null;
            const clientHeight = Number(div.clientHeight || 0);
            const height = clientHeight > 0 ? clientHeight : Number(div.offsetHeight || 0);
            if (!(height > 0)) return null;
            return {
              top: Number(div.offsetTop || 0) + Number(div.clientTop || 0),
              height
            };
          };
          if (payload.syncScroll) {
            const viewerContainer = pdfWindow.document.getElementById("viewerContainer");
            const pageView = pdfViewer.getPageView?.(page - 1);
            const metrics = pageContentMetrics(pageView?.div);
            if (viewerContainer && metrics) {
              const top = metrics.top + metrics.height * pageRatio - viewerContainer.clientHeight * anchorRatio;
              const range = Math.max(0, viewerContainer.scrollHeight - viewerContainer.clientHeight);
              const target = Math.max(0, Math.min(range, top));
              readerState.pdfSyncSuppression = {
                until: Date.now() + 260,
                targetTop: target
              };
              if (Math.abs(viewerContainer.scrollTop - target) > 0.5) viewerContainer.scrollTop = target;
              return { available: true, page, pageRatio, anchorRatio };
            }
          }
          const highlightText = String(payload.highlightText || "");
          const highlightRects = (Array.isArray(payload.highlightRects) ? payload.highlightRects : [])
            .map(rect => ({ x: Number(rect?.x), y: Number(rect?.y), width: Number(rect?.width), height: Number(rect?.height) }))
            .filter(rect => [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) && rect.width > 0 && rect.height > 0);
          const highlightRawRects = (Array.isArray(payload.highlightRawRects) ? payload.highlightRawRects : [])
            .map(rect => Array.isArray(rect) ? rect.slice(0, 4).map(Number) : [])
            .filter(rect => rect.length === 4 && rect.every(Number.isFinite));
          if (typeof pdfViewer.scrollPageIntoView === "function") {
            pdfViewer.scrollPageIntoView({ pageNumber: page });
          }
          else {
            pdfViewer.currentPageNumber = page;
          }
          // scrollPageIntoView only reaches the page boundary. Match the
          // translation pane's viewport anchor after PDF.js has materialised
          // the target view, so long pages stay aligned within the page too.
          pdfWindow.requestAnimationFrame(() => {
            const viewerContainer = pdfWindow.document.getElementById("viewerContainer");
            const pageView = pdfViewer.getPageView?.(page - 1);
            const metrics = pageContentMetrics(pageView?.div);
            if (!viewerContainer || !metrics) return;
            const top = metrics.top + metrics.height * pageRatio - viewerContainer.clientHeight * anchorRatio;
            const range = Math.max(0, viewerContainer.scrollHeight - viewerContainer.clientHeight);
            const target = Math.max(0, Math.min(range, top));
            readerState.pdfSyncSuppression = {
              until: Date.now() + 260,
              targetTop: target
            };
            viewerContainer.scrollTop = target;
            const drawHighlight = (attempt = 0) => {
              pdfWindow.document.getElementById("litmtrans-pdf-reference-focus")?.remove();
              const pageViewport = pageView?.viewport;
              const convertedRawRects = highlightRawRects.map(rect => {
                const converted = pageViewport?.convertToViewportRectangle?.(rect);
                if (!Array.isArray(converted) || !pageViewport?.width || !pageViewport?.height) return null;
                const left = Math.min(converted[0], converted[2]);
                const top = Math.min(converted[1], converted[3]);
                return { x: left / pageViewport.width, y: top / pageViewport.height, width: Math.abs(converted[2] - converted[0]) / pageViewport.width, height: Math.abs(converted[3] - converted[1]) / pageViewport.height };
              }).filter(Boolean);
              const sentenceRects = pdfTextHighlightRects(pageView, highlightText, pdfWindow);
              if (highlightText && !sentenceRects.length && attempt < 5) {
                pdfWindow.setTimeout(() => drawHighlight(attempt + 1), 120 * (attempt + 1)); return;
              }
              const allHighlightRects = sentenceRects.length ? sentenceRects : (highlightRects.length ? highlightRects : convertedRawRects);
              if (!allHighlightRects.length || !pageView?.div) return;
              if (sentenceRects.length) {
                const firstRect = sentenceRects[0]; const lastRect = sentenceRects.at(-1);
                const centerY = (Math.max(0, firstRect.y) + Math.max(0, lastRect.y + lastRect.height)) / 2;
                const sentenceTop = pageView.div.offsetTop + centerY * pageView.div.offsetHeight - viewerContainer.clientHeight * .5;
                viewerContainer.scrollTop = Math.max(0, Math.min(range, sentenceTop));
              }
              const overlay = pdfWindow.document.createElement("div");
              overlay.id = "litmtrans-pdf-reference-focus";
              overlay.style.cssText = "position:absolute;inset:0;z-index:20;pointer-events:none";
              for (const rect of allHighlightRects) {
                const mark = pdfWindow.document.createElement("span");
                mark.style.cssText = `position:absolute;left:${Math.max(0, rect.x) * 100}%;top:${Math.max(0, rect.y) * 100}%;width:${Math.min(1, rect.width) * 100}%;height:${Math.min(1, rect.height) * 100}%;box-sizing:border-box;border:2px solid #d89400;background:rgba(255,193,7,.28);border-radius:2px`;
                overlay.appendChild(mark);
              }
              pageView.div.appendChild(overlay);
              pdfWindow.setTimeout(() => overlay.remove(), 4200);
            };
            pdfWindow.requestAnimationFrame(() => drawHighlight());
          });
          return { available: true, page, pageRatio, anchorRatio };
        }

        case "reveal-native-reference": {
          const attachment = await this.resolveAttachment(attachmentID);
          if (!attachment.isPDFAttachment?.() && !this.hasCAJAttachment(attachment)) {
            throw new Error("这条引用来自PDF，但当前附件不是PDF文件");
          }
          const nativePageIndex = Number(payload.nativePageIndex);
          const fallbackPage = Number(payload.page);
          const pageIndex = Number.isFinite(nativePageIndex)
            ? Math.max(0, Math.trunc(nativePageIndex))
            : Math.max(0, Math.trunc(Number.isFinite(fallbackPage) && fallbackPage > 0 ? fallbackPage - 1 : 0));
          if (this.hasCAJAttachment(attachment)) {
            return this.dispatch(runtime, "reader-preview-jump", { page: pageIndex + 1 });
          }
          await Zotero.Reader.open(attachment.id, { pageIndex }, { window: runtime.window });
          return { opened: true, pageIndex, page: pageIndex + 1 };
        }

        case "parse":
          return this.withOperation(runtime, "parse", async (signal, emit) => {
            const context = await this.attachmentContext(attachmentID);
            const result = await this.pipeline.parse(context, payload, emit, signal);
            const state = await this.stateForAttachment(attachmentID);
            this.setNativePDFReferences(runtime, state);
            return { ...result, state };
          });

        case "translate":
          return this.withOperation(runtime, "translate", async (signal, emit) => {
            const context = await this.attachmentContext(attachmentID);
            const prefTransProvider = U.getPref("translationProvider", "");
            const isWeb = !payload.forceAPI && (webEngineSelected(payload) || prefTransProvider === "deepseek_web");
            const engine = isWeb ? "deepseek_web" : (payload.engine || undefined);
            const probeMsg = `[探针2-控制器] translate: doc=${context.documentID}, engine=${engine}, aiMode=${payload.aiMode}, hasRuntime=${Boolean(runtime)}, hasBrowser=${Boolean(runtime?.deepSeekBrowser)}`;
            emit?.({ type: "log", message: probeMsg });
            try { Zotero.debug?.(`[LitMTrans-Probe] ${probeMsg}`); } catch (_) {}
            return this.pipeline.translateStream(context, { ...payload, engine, aiMode: isWeb ? "web" : payload.aiMode, runtime }, emit, signal);
          });

        case "supplement-paddle-lines":
          return this.withOperation(runtime, "layout-lines", async (signal, emit) => {
            const context = await this.attachmentContext(attachmentID);
            const meta = await this.storage.getDocumentMeta(context.documentID);
            if (meta?.parseProvider !== "paddle") throw new Error("当前文献未使用Paddle解析");
            const layout = await this.layout.loadLayout(context.documentID);
            const result = await this.layout.lineService.ensure(context.documentID, layout, signal, emit, { forceOCR: true });
            if (!result?.complete) throw new Error("文字识别未完成，请稍后重试");
            return { state: await this.stateForAttachment(attachmentID) };
          });

        case "table-translation-status":
        case "image-translation-status": {
          const context = await this.attachmentContext(attachmentID);
          const images = method === "image-translation-status";
          const input = images ? await this.layout.imageTranslationInput(context.documentID, { includeMarkdown: false })
            : await this.layout.tableTranslationInput(context.documentID, { includeMarkdown: false });
          const meta = await this.storage.getDocumentMeta(context.documentID);
          const registry = await this.storage.readJSON(this.storage.path(context.documentID, "generated-pdfs.json"), []);
          let hasPDF = (Array.isArray(registry) ? registry : []).some(entry =>
            entry.targetLanguage === input.settings.targetLanguage && [entry.translationKey, entry.comparisonKey].some(key => {
              const item = key && Zotero.Items.getByLibraryAndKey(context.attachment.libraryID, key);
              return item && !item.deleted;
            }));
          if (!hasPDF && context.parent?.isRegularItem?.()) {
            const stem = U.safeStem(context.title || context.attachment.attachmentFilename || "document", 90);
            const language = U.safeStem(U.normalizeLanguageName(input.settings.targetLanguage, "简体中文"), 32, "目标语言");
            const titles = new Set([`${language}-译文-${stem}`, `${language}-译文对照版-${stem}`]);
            hasPDF = (context.parent.getAttachments?.() || []).some(id => {
              const item = Zotero.Items.get(id);
              return item && !item.deleted && item.id !== context.attachment.id && item.isAttachment?.()
                && item.attachmentContentType === "application/pdf" && titles.has(item.getField("title"));
            });
          }
          return { total: images ? input.total : input.plan.tables.length,
            missing: input.missing.length + (images && input.needsOCR ? input.total : 0), available: Object.keys(input.cached).length > 0,
            hasPDF, previousDisplay: images ? meta?.layoutImageDisplay : meta?.layoutTableDisplay, targetLanguage: input.settings.targetLanguage };
        }

        case "set-image-display": {
          const context = await this.attachmentContext(attachmentID), enabled = Boolean(payload.enabled);
          const meta = await this.storage.setDocumentMeta(context.documentID, { layoutImageDisplay: enabled,
            ...(payload.hasPDF === false ? { imagePDFPending: false } : payload.changed ? { imagePDFPending: true } : {}) });
          return { enabled, imagePDFPending: Boolean(meta.imagePDFPending) };
        }

        case "set-image-preference": {
          const enabled = Boolean(payload.enabled);
          U.setPref("translateImages", enabled);
          for (const target of this.tabs.values()) if (target !== runtime) this.emit(target, { type: "image-preference", enabled });
          return { enabled };
        }

        case "image-ocr-readiness":
          return this.getImageOCRReadiness(payload?.parseProvider);

        case "prepare-local-ocr":
          return this.withOperation(runtime, "local-ocr", async (signal, emit) => {
            await this.layout.imageService.ensureLocalModels(signal, emit);
            return this.getImageOCRReadiness();
          });

        case "translate-images": {
          return this.withOperation(runtime, "layout", async (signal, emit) => {
            const context = await this.attachmentContext(attachmentID);
            const isWeb = webEngineSelected(payload) || U.getPref("translationProvider", "") === "deepseek_web";
            const result = await this.layout.translateImagesOnly(context.documentID, {
              ...payload, engine: isWeb ? "deepseek_web" : "api", aiMode: isWeb ? "web" : "api", runtime
            }, event => { if (event.type !== "layout-raw-delta") emit(event); }, signal);
            return { ...result, state: await this.stateForAttachment(attachmentID) };
          });
        }

        case "update-native-media":
          return this.withOperation(runtime, "layout", async (signal, emit) => {
            const context = await this.attachmentContext(attachmentID);
            if ((await this.storage.getDocumentMeta(context.documentID))?.parseProvider !== "babeldoc") return null;
            const isWeb = webEngineSelected(payload) || U.getPref("translationProvider", "") === "deepseek_web";
            const result = await this.pipeline.updateNativeMedia(context, {
              ...payload, engine: isWeb ? "deepseek_web" : "api", aiMode: isWeb ? "web" : "api", runtime
            }, event => { if (event.type !== "layout-raw-delta") emit(event); }, signal);
            return result ? await this.stateForAttachment(attachmentID) : null;
          });

        case "regenerate-native-pdf":
          return this.withOperation(runtime, "layout", async (signal, emit) => {
            const context = await this.attachmentContext(attachmentID);
            await this.pipeline.regenerateNativePDF(context, payload.targetLanguage, emit, signal);
            return { state: await this.stateForAttachment(attachmentID) };
          });

        case "set-table-display": {
          const context = await this.attachmentContext(attachmentID);
          const enabled = Boolean(payload.enabled);
          const meta = await this.storage.setDocumentMeta(context.documentID, {
            layoutTableDisplay: enabled,
            ...(payload.hasPDF === false ? { tablePDFPending: false }
              : payload.changed ? { tablePDFPending: true } : {})
          });
          return { enabled, tablePDFPending: Boolean(meta.tablePDFPending) };
        }

        case "set-table-preference": {
          const enabled = Boolean(payload.enabled);
          U.setPref("translateTables", enabled);
          for (const target of this.tabs.values()) {
            if (target !== runtime) this.emit(target, { type: "table-preference", enabled });
          }
          return { enabled };
        }

        case "translate-tables": {
          return this.withOperation(runtime, "layout", async (signal, emit) => {
            const context = await this.attachmentContext(attachmentID);
            const isWeb = webEngineSelected(payload) || U.getPref("translationProvider", "") === "deepseek_web";
            const result = await this.layout.translateTablesOnly(context.documentID, {
              ...payload, engine: isWeb ? "deepseek_web" : "api", aiMode: isWeb ? "web" : "api", runtime
            }, event => { if (event.type !== "layout-raw-delta") emit(event); }, signal);
            return { ...result, state: await this.stateForAttachment(attachmentID) };
          });
        }

        case "manual-table-command": {
          const context = await this.attachmentContext(attachmentID);
          const input = await this.layout.tableTranslationInput(context.documentID, { manual: true });
          if (!input.markdown.trim()) throw new Error("缺少文献全文，无法为表格翻译提供上下文");
          return { fingerprint: input.fingerprint, targetLanguage: input.settings.targetLanguage,
            command: `请将目标表格单元格翻译为${input.settings.targetLanguage}。全文仅供上下文参考，不输出正文译文。翻译自然语言表头与短语，纯符号、变量、单位、数值、化学缩写与保护标记原样保留。保留每个表格 id、从 1 开始的单元格编号和保护标记，只返回 JSON：{"request":"${input.plan.records.requestCode}","translations":[{"id":"T1","cells":[[1,"译文"]]}]}。\n\n全文 Markdown：\n${input.markdown}\n\nInput blocks JSON:\n${this.layout.formatRequestBlocks(input.missing, input.plan.records.requestCode)}` };
        }

        case "translate-layout":
          return this.withOperation(runtime, "layout", async (signal, emit) => {
            const context = await this.attachmentContext(attachmentID);
            const prefTransProvider = U.getPref("translationProvider", "");
            const isWeb = !payload.forceAPI && (webEngineSelected(payload) || prefTransProvider === "deepseek_web");
            const engine = isWeb ? "deepseek_web" : (payload.engine || undefined);
            const probeMsg = `[探针2-控制器] translate-layout: doc=${context.documentID}, engine=${engine}, aiMode=${payload.aiMode}, hasRuntime=${Boolean(runtime)}, hasBrowser=${Boolean(runtime?.deepSeekBrowser)}`;
            emit?.({ type: "log", message: probeMsg });
            try { Zotero.debug?.(`[LitMTrans-Probe] ${probeMsg}`); } catch (_) {}
            return this.pipeline.translateLayout(context, { ...payload, engine, aiMode: isWeb ? "web" : payload.aiMode, runtime }, emit, signal);
          });

        case "manual-translation-command": {
          const context = await this.attachmentContext(attachmentID);
          return { command: await this.pipeline.manualTranslationCommand(context, payload.mode === "layout" ? "layout" : "stream") };
        }

        case "manual-translation-import":
          return this.withOperation(runtime, "manual-translation", async (signal, emit) => {
            const context = await this.attachmentContext(attachmentID);
            const result = await this.pipeline.importManualTranslation(context, payload.mode === "layout" ? "layout" : "stream", payload.responses, emit, signal);
            return { ...result, state: await this.stateForAttachment(attachmentID) };
          });

        case "manual-translation-merge-response": {
          const context = await this.attachmentContext(attachmentID);
          return this.pipeline.mergeManualTranslationResponse(context, payload.mode === "layout" ? "layout" : "stream", payload.translations, payload.response);
        }

        case "manual-translation-recovery-command": {
          const context = await this.attachmentContext(attachmentID);
          return { command: await this.pipeline.manualTranslationRecoveryCommand(context, payload.mode === "layout" ? "layout" : "stream", payload.responses) };
        }

        case "save-reader-mode": {
          const mode = payload.mode === "stream" ? "stream" : "layout";
          const context = await this.attachmentContext(attachmentID);
          await this.storage.setDocumentMeta(context.documentID, { readerMode: mode });
          return { readerMode: mode };
        }

        case "layout-pdf-attachment-status": {
          const context = await this.attachmentContext(attachmentID);
          const { priorIDs } = await this.layoutPDFAttachmentState(context, payload.targetLanguage);
          return { hasExisting: priorIDs.length > 0 };
        }

        case "create-layout-pdf-attachments":
          return this.createLayoutPDFAttachments(runtime, payload);

        case "headless-export-done":
          if (typeof runtime.onHeadlessExportDone === "function") runtime.onHeadlessExportDone(payload);
          return { ok: true };

        case "translation-logs": {
          const context = await this.attachmentContext(attachmentID);
          return this.storage.readProcessLog(context.documentID, payload.limit);
        }

        case "diagram-resolve-evidence": {
          const context = await this.attachmentContext(attachmentID);
          const evidence = payload.evidence && typeof payload.evidence === "object" ? payload.evidence : null;
          if (!evidence) return { resolved: false };
          const compiled = await this.storage.readJSON(this.storage.path(context.documentID, "compiled-model.json"), null);
          const match = compiledEvidenceMatches(compiled, evidence);
          return match ? { resolved: true, ...match } : { resolved: false };
        }

        case "diagram-get-cached": {
          const documentID = await this.diagramDocumentID(attachmentID);
          const taskType = diagramCacheTaskType(payload.taskType);
          if (!taskType) return { cached: false };
          const filePath = this.storage.path(documentID, "diagrams", `${taskType}.json`);
          return this.withDiagramCacheLock(filePath, async () => {
            const data = await this.storage.readJSON(filePath, null);
            const normalized = LitMTrans.DiagramCache.normalize(data, taskType);
            const mode = String(normalized?.mode || "");
            const sourceFingerprint = await this.diagramSourceFingerprint(documentID);
            const serialized = normalized?.diagram ? JSON.stringify(normalized.diagram) : "";
            if (
              !normalized
              || !sourceFingerprint
              || normalized.sourceFingerprint !== sourceFingerprint
              || diagramCacheMode(mode, taskType) !== mode
              || !isDiagramCacheShape(normalized.diagram, mode)
              || serialized.length > DIAGRAM_CACHE_MAX_CHARS
            ) return { cached: false };
            return { cached: true, data: normalized };
          });
        }

        case "diagram-save-cached": {
          const documentID = await this.diagramDocumentID(attachmentID);
          const taskType = diagramCacheTaskType(payload.taskType);
          const mode = diagramCacheMode(payload.mode, taskType);
          if (!taskType || !mode || !isDiagramCacheShape(payload.diagram, mode)) return { saved: false };
          const serialized = JSON.stringify(payload.diagram);
          if (serialized.length > DIAGRAM_CACHE_MAX_CHARS) return { saved: false };
          const filePath = this.storage.path(documentID, "diagrams", `${taskType}.json`);
          return this.withDiagramCacheLock(filePath, async () => {
            const sourceFingerprint = await this.diagramSourceFingerprint(documentID);
            if (!sourceFingerprint) return { saved: false };
            const data = LitMTrans.DiagramCache.build({ taskType, mode, title: payload.title, sourceFingerprint, diagram: payload.diagram });
            if (!data) return { saved: false };
            await this.storage.writeJSON(filePath, data);
            return { saved: true };
          });
        }

        case "diagram-clear-cached": {
          const documentID = await this.diagramDocumentID(attachmentID);
          const taskType = diagramCacheTaskType(payload.taskType);
          if (!taskType) return { cleared: false };
          const filePath = this.storage.path(documentID, "diagrams", `${taskType}.json`);
          return this.withDiagramCacheLock(filePath, async () => ({
            cleared: await this.storage.removeFile(filePath)
          }));
        }

        case "chat-send":
          return this.withOperation(runtime, "chat", async (signal, emit) => {
            const context = await this.attachmentContext(attachmentID);
            const engine = webEngineSelected(payload) ? "deepseek_web" : "api";
            const targetSessionID = engine === "deepseek_web"
              ? this.chat.documentSessionID("web")
              : (payload.sessionID || this.chat.documentSessionID());
            return this.chat.send(context.documentID, targetSessionID, payload.text, {
              contextMode: payload.contextMode,
              selectedText: payload.selectedText,
              referenceQuotes: Array.isArray(payload.referenceQuotes) ? payload.referenceQuotes : [],
              responseLanguage: payload.responseLanguage,
              images: Array.isArray(payload.images) ? payload.images : [],
              documents: Array.isArray(payload.documents) ? payload.documents : [],
              documentOptions: payload.documentOptions,
              taskType: String(payload.taskType || ""),
              mindmap: Boolean(payload.mindmap),
              flowchart: Boolean(payload.flowchart),
              engine,
              aiMode: engine === "deepseek_web" ? "web" : "api",
              runtime
            }, emit, signal);
          });

        case "chat-resend":
          return this.withOperation(runtime, "chat", async (signal, emit) => {
            const context = await this.attachmentContext(attachmentID);
            const engine = webEngineSelected(payload) ? "deepseek_web" : "api";
            const targetSessionID = engine === "deepseek_web"
              ? this.chat.documentSessionID("web")
              : (payload.sessionID || this.chat.documentSessionID());
            return this.chat.resend(context.documentID, targetSessionID, payload.messageID, {
              contextMode: payload.contextMode,
              selectedText: payload.selectedText,
              referenceQuotes: Array.isArray(payload.referenceQuotes) ? payload.referenceQuotes : [],
              responseLanguage: payload.responseLanguage,
              engine,
              aiMode: engine === "deepseek_web" ? "web" : "api",
              runtime
            }, emit, signal);
          });

        case "chat-edit-message": {
          const context = await this.attachmentContext(attachmentID);
          const session = await this.chat.loadSession(context.documentID, payload.sessionID);
          const message = session.messages.find(row => row.id === payload.messageID);
          if (message?.role === "user") {
            return this.withOperation(runtime, "chat", async (signal, emit) => {
              const engine = webEngineSelected(payload) ? "deepseek_web" : "api";
              const targetSessionID = engine === "deepseek_web"
                ? this.chat.documentSessionID("web")
                : (payload.sessionID || this.chat.documentSessionID());
              return this.chat.editMessage(context.documentID, targetSessionID, payload.messageID, payload.text, {
                contextMode: payload.contextMode,
                selectedText: payload.selectedText,
                referenceQuotes: Array.isArray(payload.referenceQuotes) ? payload.referenceQuotes : [],
                responseLanguage: payload.responseLanguage,
                engine,
                aiMode: engine === "deepseek_web" ? "web" : "api",
                runtime
              }, emit, signal);
            });
          }
          return this.chat.editMessage(
            context.documentID,
            payload.sessionID,
            payload.messageID,
            payload.text
          );
        }

        case "chat-delete-turn": {
          const context = await this.attachmentContext(attachmentID);
          return this.chat.deleteTurn(context.documentID, payload.sessionID, payload.messageID);
        }

        case "chat-add-document": {
          const filePath = payload.retry ? runtime.chatDocumentRetryPath : await this.selectChatDocumentFile(runtime.window);
          runtime.chatDocumentRetryPath = null;
          if (!filePath) return { cancelled: true };
          return this.withOperation(runtime, "document", async (signal, emit) => {
            const context = await this.attachmentContext(attachmentID);
            const provider = payload.parseProvider || (await this.storage.getDocumentMeta(context.documentID))?.parseProvider
              || this.getSettings().parseProvider || "mineru";
            try {
              const document = await this.chat.prepareDocument(context.documentID, filePath, { parseProvider: provider }, emit, signal);
              return { cancelled: false, document };
            } catch (error) {
              if (payload.retry || error.cancelled || signal.aborted || U.extension(filePath) !== ".pdf") throw error;
              runtime.chatDocumentRetryPath = filePath;
              return { retryProvider: provider, message: error.message || String(error) };
            }
          });
        }

        case "chat-open-document": {
          const relativePath = String(payload.relativePath || "").replace(/\\/g, "/");
          if (!relativePath.startsWith("chat/documents/") || !safeChatRelativePath(relativePath)) {
            throw new Error("文档原始文件路径无效");
          }
          const context = await this.attachmentContext(attachmentID);
          const fullPath = this.storage.path(context.documentID, ...relativePath.split("/"));
          if (!await this.storage.exists(fullPath)) throw new Error("未找到这条消息对应的原始文档副本");
          this.openWithDefaultApplication(fullPath);
          return { opened: true };
        }

        case "provider-card-save":
          return this.saveProviderCard(payload);

        case "provider-card-get-api-key":
          return this.getProviderCardAPIKey(payload.cardID);

        case "provider-card-apply":
          return this.applyProviderCard(payload.cardID, payload.purpose);

        case "provider-card-delete":
          return this.deleteProviderCard(payload.cardID);

        case "chat-list": {
          const context = await this.attachmentContext(attachmentID);
          return this.chat.listSessions(context.documentID);
        }
        case "chat-load": {
          const context = await this.attachmentContext(attachmentID);
          return this.chat.loadSession(context.documentID, payload.sessionID);
        }
        case "chat-clear": {
          const context = await this.attachmentContext(attachmentID);
          return this.chat.clearSession(context.documentID, payload.sessionID);
        }

        case "get-settings":
          await this.refreshBabelDocStatus?.().catch(() => {});
          return this.getSettings();
        case "get-agent-status":
          return this.getAgentStatusSnapshot();
        case "get-agent-client-config":
          return this.getAgentClientConfig(payload.client);
        case "get-agent-bootstrap-instruction":
          return this.getAgentBootstrapInstruction(payload.client);
        case "get-startup-notice":
          return this.getStartupNotice();
        case "mark-startup-notice-seen":
          return this.markStartupNoticeSeen(payload.version);
        case "clipboard-read-text":
          return { text: this.readClipboardText() };
        case "clipboard-write-table":
          return this.writeClipboardTable(payload);
        case "save-table-html":
          return this.saveTableHTML(runtime, payload);
        case "clipboard-write-text":
          return this.writeClipboardText(payload.text);
        case "get-provider-api-key":
          return this.getProviderAPIKey(payload.provider);
        case "save-provider-api-key":
          return this.saveProviderAPIKey(payload.provider, payload.apiKey);
        case "save-paddle-token":
          return this.savePaddleToken(payload.token);
        case "save-mineru-token":
          return this.saveMinerUToken(payload.token);
        case "get-babeldoc-status":
          return this.refreshBabelDocStatus(payload?.dir || "");
        case "select-babeldoc-dir":
          return this.selectBabelDocDir(runtime?.window, Boolean(payload?.previewOnly));
        case "open-babeldoc-dir":
          return this.openBabelDocDir(payload?.dir || "");
        case "install-babeldoc-package":
          return this.withOperation(runtime, "babeldoc-install", (signal, emit) =>
            this.installBabelDocPackage(payload || {}, emit, signal));
        case "import-babeldoc-package": {
          let zipPath = String(payload?.zipPath || "").trim();
          if (!zipPath) {
            const picked = await this.selectBabelDocZipFile(runtime?.window);
            if (picked.cancelled || !picked.path) return { cancelled: true };
            zipPath = picked.path;
          }
          return this.withOperation(runtime, "babeldoc-install", (signal, emit) =>
            this.installBabelDocPackage({ ...(payload || {}), zipPath }, emit, signal));
        }
        case "save-settings":
          return this.saveSettings(payload);
        case "check-for-updates":
          return this.checkForUpdates({ manual: true, runtime });
        case "apply-update":
          return this.applyUpdate(payload, null, runtime);
        case "dismiss-announcement":
          return { success: this.dismissAnnouncement(payload.id) };
        case "mark-all-announcements-read": {
          const history = this.getAnnouncementHistory();
          const ids = history.map(item => item?.id).filter(Boolean);
          const success = this.dismissAnnouncements(ids);
          return { success };
        }
        case "save-prompt-library":
          return this.savePromptLibrary(payload.library);
        case "list-models":
          return this.withOperation(runtime, "models", (signal) => this.listModels(payload, signal));
        case "probe-siliconflow-thinking":
          return this.withOperation(runtime, "models", (signal) => this.probeSiliconflowThinking(payload, signal));
        case "select-reference-files":
          return this.selectReferenceFiles(runtime.window, payload.paths);

        case "stop":
          this.stopOperations(runtime.tabID, String(payload.operation || ""));
          return { stopped: true };

        case "clear-translation": {
          if (this.activeOperationMap(runtime.tabID).size) throw new Error("请先停止当前任务，再清除译文缓存");
          const context = await this.attachmentContext(attachmentID);
          await this.pipeline.clearTranslation(context, payload.kind);
          return this.stateForAttachment(attachmentID);
        }

        case "clear-document": {
          if (this.activeOperationMap(runtime.tabID).size) throw new Error("请先停止当前任务，再清除文档缓存");
          const attachment = await this.resolveAttachment(attachmentID);
          const result = await this.clearStorageData({ target: "document", documentID: this.storage.documentID(attachment), category: "all" }, attachmentID);
          return result.nextState;
        }

        case "migrate-storage":
          return this.scheduleStorageMigration(runtime.window);

        case "get-storage-summary":
          return this.getStorageSummary(attachmentID);

        case "open-storage-folder":
          return this.openStorageFolder(payload);

        case "clear-storage-data":
          return this.clearStorageData(payload, attachmentID);

        case "open-native-pdf":
          await Zotero.Reader.open(attachmentID, undefined, { window: runtime.window });
          return { opened: true };

        case "open-preferences":
          this.openPreferences(runtime.window);
          return { opened: true };

        case "load-deepseek-web":
          runtime.aiMode = "web";
          return this.loadDeepSeekWeb(runtime, Boolean(payload.reload));

        case "deepseek-web-reference": {
          await this.loadDeepSeekWeb(runtime, false);
          const driver = this.ensureDeepSeekDriver(runtime);
          if (!driver) throw new Error("DeepSeek网页尚未就绪，请稍后重试。");
          if (payload.image) {
            const decoded = this.decodeImageDataURL(payload.image.dataURL, runtime.window);
            const extension = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif", "image/bmp": "bmp", "image/jp2": "jp2", "image/svg+xml": "svg" }[decoded.mimeType];
            const name = `${U.safeStem(String(payload.image.name || "reference-image").replace(/\.(?:png|jpe?g|webp|gif|bmp|jp2|svg)$/i, ""), 100)}.${extension}`;
            try {
              await driver.attachFiles([{ name, type: decoded.mimeType, base64: U.encodeBytesBase64(decoded.bytes) }], null);
            } catch (error) {
              this.sendToPage(runtime, {
                type: "event",
                payload: { type: "toast", message: `图片未能添加到输入框（${error?.message || error}），已继续添加文本引用。`, level: "warning" }
              });
            }
          }
          const quote = payload.quote;
          const text = String(quote?.formulaTex || quote?.text || "").trim();
          const page = quote?.pageLabel || quote?.page;
          return driver.appendDraft(text ? `[${quote?.type === "formula" ? "公式引用" : "文献引用"}${page ? ` · 第 ${page} 页` : ""}]\n${text}` : "");
        }

        case "deepseek-web-add-paper-source":
          return this.addPaperSourceToAI(runtime);

        case "deepseek-web-add-paper-pages":
          return this.addPaperPagesToAI(runtime);

        case "deepseek-web-paste-clipboard":
          return this.pasteClipboardToAI(runtime);

        case "set-focus-fullscreen": {
          const win = runtime.window;
          if (!win) return { ok: false };
          const active = Boolean(payload?.active);
          runtime._focusChromeActive = active;
          if (active) {
            this.ensureTabFocusObserver();
            if (typeof runtime._preFocusFullScreen !== "boolean") {
              runtime._preFocusFullScreen = Boolean(win.fullScreen);
            }
            // 用户通过系统原生按钮（如 macOS 全屏绿灯）退出全屏时，同步恢复顶栏避免残留隐藏
            if (!runtime._focusFullscreenListener && typeof win.addEventListener === "function") {
              runtime._focusFullscreenListener = () => {
                if (!win.fullScreen && runtime._focusChromeActive) {
                  runtime._focusChromeActive = false;
                  this.syncFocusChrome(win);
                }
              };
              win.addEventListener("fullscreen", runtime._focusFullscreenListener);
            }
            this.syncFocusChrome(win);
            if (!win.fullScreen) win.fullScreen = true;
          } else {
            this.detachFocusFullscreenListener(runtime);
            const restore = runtime._preFocusFullScreen;
            runtime._preFocusFullScreen = undefined;
            if (restore === false && win.fullScreen) win.fullScreen = false;
            this.syncFocusChrome(win);
          }
          return { ok: true, fullScreen: Boolean(win.fullScreen) };
        }

        case "set-deepseek-web-bounds":
          return this.setDeepSeekWebBounds(runtime, payload);

        case "open-deepseek-context-menu":
          return this.openDeepSeekContextMenu(runtime, payload);

        case "save-chat-engine": {
          const engine = payload?.chatEngine === "deepseek_web" ? "deepseek_web" : "api";
          U.setPref("chatEngine", engine);
          runtime.aiMode = engine === "deepseek_web" ? "web" : "api";
          return { chatEngine: engine };
        }

        case "open-external-url":
          return this.openExternalURL(payload.url);

        case "open-token-guide":
          return this.openTokenGuide();

        case "open-feedback":
          return this.openFeedback();

        case "diagnostic-print-pdf": {
          if (!await this.storage.exists(this.developerDiagnosticsPaths().marker)) throw new Error("隔离诊断未启用");
          if (!["layout", "frozen", "stream", "stream-source"].includes(payload.kind)) throw new Error("未知的导出诊断类型");
          const directory = PathUtils.join(this.storage.root, "dev-diagnostics", "reader-theme-pdfs");
          await this.storage.ensureDir(directory);
          const label = payload.label === "light" ? "light" : "dark";
          const path = PathUtils.join(directory, `${payload.kind}-${label}.pdf`);
          const result = await this.printWorkbenchPDF(runtime, { ...payload, path });
          if (payload.kind === "layout") {
            const context = await this.attachmentContext(attachmentID);
            const comparisonPath = PathUtils.join(directory, `comparison-${label}.pdf`);
            await this.createLayoutComparisonPDF(context.filePath, path, comparisonPath);
            return { ...result, comparisonPath };
          }
          return result;
        }

        case "export-pdf":
          return this.withOperation(runtime, "export", async () => this.printWorkbenchPDF(runtime, payload));

        case "export-capabilities":
          return this.exportCapabilities(runtime);

        case "export-stream-markdown":
          return this.withOperation(runtime, "export", async () => this.exportStreamMarkdown(runtime, payload));

        case "export-original-file":
          return this.withOperation(runtime, "export", async () => this.exportOriginalFile(runtime, payload));

        case "export-document-images":
          return this.withOperation(runtime, "export", async () => this.exportDocumentImages(runtime, payload));

        case "export-layout-comparison-pdf":
          return this.withOperation(runtime, "export", async () => this.exportLayoutComparisonPDF(runtime, payload));

        case "export-pdf-pages":
          return this.withOperation(runtime, "export", (signal, emit) => this.exportPDFPages(runtime, payload, signal, emit));

        case "save-image":
          return this.saveImageData(runtime, payload);

        case "copy-image":
          return this.copyImageData(runtime, payload);

        case "dismiss-deepseek-web-cache-alert":
          this.storage.dismissDeepSeekWebCacheAlert(payload?.cooldownMs);
          return { success: true };

        default:
          throw new Error(`不支持的操作：${method}`);
      }
    }

    getLayoutReaderFonts() {
      const rulesVersion = LitMTrans.Constants.LAYOUT_READER_FONT_RULES_VERSION;
      if (Number(U.getPref("layoutReaderFontRulesVersion", 0)) !== rulesVersion) {
        U.setPref("layoutReaderFonts", "{}");
        U.setPref("layoutReaderFontRulesVersion", rulesVersion);
        return {};
      }
      let layoutReaderFonts = {};
      try {
        const raw = U.getPref("layoutReaderFonts", "{}");
        layoutReaderFonts = typeof raw === "string" ? JSON.parse(raw || "{}") : raw;
      }
      catch (_) {}
      if (!layoutReaderFonts || typeof layoutReaderFonts !== "object" || Array.isArray(layoutReaderFonts)) layoutReaderFonts = {};
      return layoutReaderFonts;
    }

    getSettings() {
      const translation = this.llm.getSettings("translation");
      // Keep the saved chat profile observable in both UI entry points. When
      // sharing is enabled, runtime chat requests still resolve to translation.
      const chat = this.llm.getStoredSettings("chat");
      const chatUsesTranslationModel = !U.isWebMachineProvider(translation.provider)
        && Boolean(U.getPref("chatUsesTranslationModel", true));
      const layoutReaderFonts = this.getLayoutReaderFonts();
      return {
        ...translation,
        translationProvider: translation.provider,
        translationBaseURL: translation.baseURL,
        translationModel: translation.model,
        deepseekModelOptions: this.llm.deepseekModelOptions,
        translationThinkingMode: translation.thinkingMode,
        translationReasoningEffort: translation.reasoningEffort,
        translationProviderProfiles: translation.providerProfiles || {},
        chatProvider: chat.provider,
        chatBaseURL: chat.baseURL,
        chatModel: chat.model,
        chatThinkingMode: chat.thinkingMode,
        chatReasoningEffort: chat.reasoningEffort,
        chatUsesTranslationModel,
        chatEngine: U.getPref("chatEngine", DEFAULT_CHAT_ENGINE),
        translationShowReasoning: translation.showReasoning,
        chatShowReasoning: chat.showReasoning,
        translationReasoningPreferences: translation.reasoningPreferences,
        chatReasoningPreferences: chat.reasoningPreferences,
        chatProviderProfiles: chat.providerProfiles || {},
        keyPointsDefaultPrompt: LitMTrans.ChatInternals.DEFAULT_KEY_POINTS_PROMPT,
        effectiveKeyPointsPrompt: String(translation.keyPointsPrompt || LitMTrans.ChatInternals.DEFAULT_KEY_POINTS_PROMPT),
        clipboardTaskPrompts: Object.fromEntries(
          ["key_points", "paper_mindmap", "paper_logic_flow", "generic_mindmap", "generic_flowchart"]
            .map(taskType => [taskType, LitMTrans.ChatInternals.clipboardTaskPrompt(taskType, translation)])
        ),
        providerCards: this.providerCards(),
        apiKey: this.secrets.getLLMKey(translation.provider),
        chatAPIKey: this.secrets.getLLMKey(chat.provider),
        mineruToken: this.secrets.getMinerUToken(),
        paddleToken: this.secrets.getPaddleToken?.() || "",
        parseProvider: this.parser.preferredProvider(),
        paddleModel: U.getPref("paddleModel", "PaddleOCR-VL-1.8"),
        babelDocParserDir: this.storage.babelDocParserDir?.() || "",
        babelDocDefaultDir: this.storage.defaultBabelDocParserDir?.() || "",
        babelDocParserPackageURL: U.getPref("babelDocParserPackageURL", ""),
        babelDocReady: Boolean(this._babelDocStatus?.ready),
        babelDocStatus: this._babelDocStatus || {
          ready: false,
          installed: false,
          platformSupported: this.babeldoc ? this.babeldoc.platformSupported() : true,
          dir: this.storage.babelDocParserDir?.() || "",
          defaultDir: this.storage.defaultBabelDocParserDir?.() || "",
          packageSize: this.storage.getBabelDocConfig?.().size || 0,
          packageFileName: this.storage.getBabelDocConfig?.().fileName || ""
        },
        cajDoubleClickAction: ["ask", "litmtrans"].includes(U.getPref("cajDoubleClickAction", "ask")) ? U.getPref("cajDoubleClickAction", "ask") : "default",
        showNativeReaderAskAI: Boolean(U.getPref("showNativeReaderAskAI", true)),
        autoUpdate: Boolean(U.getPref("autoUpdate", true)),
        availableUpdate: this.availableUpdate || null,
        announcements: this.getAnnouncementsForWorkbench(),
        agent: this.agent?.settingsSnapshot?.() || {
          enabled: Boolean(U.getPref("agentEnabled", true)),
          mode: String(U.getPref("agentAccessMode", "full") || "full"),
          allowConfiguredServices: Boolean(U.getPref("agentAllowConfiguredServices", true)),
          allowChatHistory: Boolean(U.getPref("agentAllowChatHistory", true)),
          backgroundProvider: String(U.getPref("agentBackgroundProvider", "auto") || "auto"),
          server: { running: false, url: "" }
        },
        layoutReaderFonts,
        promptLibrary: this.promptLibrary(),
        hasChatAPIKey: chat.hasAPIKey,
        providers: Object.values(LitMTrans.Constants.PROVIDERS).map(spec => ({
          id: spec.id,
          name: spec.name,
          defaultBaseURL: spec.defaultBaseURL,
          defaultModel: spec.defaultModel,
          chatDefaultModel: ["deepseek", "openai", "anthropic"].includes(spec.id) ? spec.defaultModel : "",
          supportsImages: spec.supportsImages !== false,
          supportsChat: spec.supportsChat !== false && !U.isWebMachineProvider(spec.id),
          webDriver: spec.webDriver === true
        }))
      };
    }

    async getAgentClientConfig(client) {
      if (!this.agent?.facade) throw new Error("LitMTrans智能体尚未初始化");
      if (!this.agent?.server?.socket && Boolean(U.getPref("agentEnabled", true))) {
        try { await this.agent?.applySettings?.(); } catch (_) {}
      }
      return this.agent.facade.invoke("get_client_config", { client });
    }

    async getAgentStatusSnapshot() {
      return this.agent?.settingsSnapshot?.() || {
        enabled: Boolean(U.getPref("agentEnabled", true)),
        mode: String(U.getPref("agentAccessMode", "full") || "full"),
        server: { running: false, url: "" },
        connection: { connected: false, clientName: "", clients: [] }
      };
    }

    async getAgentBootstrapInstruction(_client = "") {
      let snapshot = this.agent?.settingsSnapshot?.() || {};
      let endpoint = String(snapshot.server?.url || "").trim();
      if (!endpoint && Boolean(U.getPref("agentEnabled", true))) {
        try {
          await this.agent?.applySettings?.();
          snapshot = this.agent?.settingsSnapshot?.() || {};
          endpoint = String(snapshot.server?.url || "").trim();
        } catch (_) {}
      }
      if (!endpoint) return { ready: false, endpoint: "", instruction: "请先启用智能体连接，等待服务准备好后再复制。" };
      const tools = this.agent?.facade?.visibleTools?.() || [];
      return {
        ready: true,
        endpoint,
        serverName: "zotero-litmtrans",
        instruction: LitMTrans.Agent.buildAgentBootstrapInstruction(endpoint, "zotero-litmtrans", { toolCount: tools.length })
      };
    }

    savePromptLibrary(library) {
      const rows = (Array.isArray(library) ? library : []).map(item => ({
        id: String(item?.id || "").replace(/[^A-Za-z0-9_-]+/g, "") || U.randomID("prompt"),
        title: String(item?.title || "").trim().slice(0, 80),
        content: String(item?.content || "")
      })).filter(item => item.id && (item.title || item.content));
      U.setPref("promptLibrary", JSON.stringify(rows));
      U.setPref("promptLibraryInitialized", true);
      return this.promptLibrary();
    }

    promptLibrary() {
      const isInitialized = Boolean(U.getPref("promptLibraryInitialized", false));
      if (!isInitialized) {
        const rawExisting = U.getPref("promptLibrary", null);
        if (rawExisting === null) {
          const defaults = (LitMTrans.Constants.DEFAULT_PROMPT_LIBRARY || []).map(item => ({ ...item }));
          U.setPref("promptLibrary", JSON.stringify(defaults));
          U.setPref("promptLibraryInitialized", true);
          return defaults;
        }
        U.setPref("promptLibraryInitialized", true);
      }
      let rows = [];
      try {
        const raw = U.getPref("promptLibrary", "[]");
        rows = Array.isArray(raw) ? raw : JSON.parse(String(raw || "[]"));
      }
      catch (_) {}
      if (!Array.isArray(rows)) rows = [];
      return rows.map(item => ({
        id: String(item?.id || ""),
        title: String(item?.title || "").trim().slice(0, 80),
        content: String(item?.content || "")
      })).filter(item => item.id && (item.title || item.content));
    }

    getProviderAPIKey(providerID) {
      const provider = U.providerSpec(String(providerID || "oneapi")).id;
      return {
        provider,
        apiKey: this.secrets.getLLMKey(provider),
        hasAPIKey: this.secrets.has(this.secrets.llmKeyName(provider))
      };
    }

    saveProviderAPIKey(providerID, value) {
      const provider = U.providerSpec(String(providerID || "oneapi")).id;
      const apiKey = String(value || "").trim();
      if (apiKey) this.secrets.setLLMKey(provider, apiKey);
      else this.secrets.removeLLMKey(provider);
      return { provider, hasAPIKey: Boolean(apiKey) };
    }

    savePaddleToken(value) {
      const token = String(value || "").trim();
      if (token && !this.secrets.setPaddleToken(token)) throw new Error("Paddle访问令牌保存失败");
      if (!token) this.secrets.removePaddleToken();
      return { hasToken: Boolean(token) };
    }

    saveMinerUToken(value) {
      const token = String(value || "").trim();
      if (token) this.secrets.setMinerUToken(token);
      else this.secrets.removeMinerUToken();
      return { hasToken: Boolean(token) };
    }

    providerCards() {
      let rows = [];
      try {
        const raw = U.getPref("providerCards", "[]");
        rows = Array.isArray(raw) ? raw : JSON.parse(String(raw || "[]"));
      }
      catch (_) {}
      return (Array.isArray(rows) ? rows : []).map(card => ({
        id: String(card?.id || "").replace(/[^A-Za-z0-9_-]+/g, ""),
        name: String(card?.name || "").trim().slice(0, 80),
        provider: String(card?.provider || "oneapi").toLowerCase(),
        baseURL: String(card?.baseURL || "").trim(),
        hasAPIKey: this.secrets.has(`provider-card:${String(card?.id || "").replace(/[^A-Za-z0-9_-]+/g, "")}`)
      })).filter(card => card.id && card.name);
    }

    writeProviderCards(cards) {
      const rows = (Array.isArray(cards) ? cards : []).map(card => ({
        id: card.id,
        name: card.name,
        provider: card.provider,
        baseURL: card.baseURL
      }));
      U.setPref("providerCards", JSON.stringify(rows));
      return this.providerCards();
    }

    getProviderCardAPIKey(cardID) {
      const card = this.providerCards().find(item => item.id === String(cardID || ""));
      if (!card) throw new Error("未找到这张记忆卡片");
      const apiKey = this.secrets.get(`provider-card:${card.id}`);
      return { cardID: card.id, apiKey, hasAPIKey: Boolean(apiKey) };
    }

    saveProviderCard(values = {}) {
      const name = String(values.name || "").trim().slice(0, 80);
      if (!name) throw new Error("请填写记忆卡片名称");
      const cards = this.providerCards();
      const requestedID = String(values.cardID || "").replace(/[^A-Za-z0-9_-]+/g, "");
      let card = cards.find(item => item.id === requestedID)
        || cards.find(item => item.name.trim().toLowerCase() === name.toLowerCase());
      if (!card) {
        card = {
          id: U.randomID("provider-card").replace(/[^A-Za-z0-9_-]+/g, ""),
          name,
          provider: "oneapi",
          baseURL: "",
          hasAPIKey: false
        };
        cards.push(card);
      }
      card.name = name;
      card.provider = String(values.provider || card.provider || "oneapi").toLowerCase();
      card.baseURL = U.normalizeBaseURL(values.baseURL || card.baseURL, card.provider);
      if (typeof values.apiKey === "string") {
        const apiKey = values.apiKey.trim();
        if (apiKey) this.secrets.set(`provider-card:${card.id}`, apiKey);
        else this.secrets.remove(`provider-card:${card.id}`);
      }
      const saved = this.writeProviderCards(cards).find(item => item.id === card.id);
      return { card: saved, cards: this.providerCards() };
    }

    applyProviderCard(cardID, requestedPurpose = "chat") {
      const card = this.providerCards().find(item => item.id === String(cardID || ""));
      if (!card) throw new Error("未找到这张记忆卡片");
      const apiKey = this.secrets.get(`provider-card:${card.id}`);
      // Provider cards are shared reusable connection profiles.  Keep the
      // model selection purpose-specific: a card changes only the model
      // settings panel from which it was applied.
      const purpose = requestedPurpose === "translation" ? "translation" : "chat";
      const current = this.llm.getSettings(purpose);
      if (purpose === "translation") {
        // Route translation-card changes through the controller policy so a
        // web-machine -> LLM transition also restores shared chat settings.
        this.saveSettings({
          translationProvider: card.provider,
          translationBaseURL: card.baseURL,
          translationModel: current.providerProfiles?.[card.provider]?.model ?? "",
          translationThinkingMode: current.thinkingMode,
          translationReasoningEffort: current.reasoningEffort,
          translationProviderProfiles: current.providerProfiles,
          apiKey
        });
      }
      else {
        this.llm.saveSettings({
          purpose,
          provider: card.provider,
          baseURL: card.baseURL,
          model: current.providerProfiles?.[card.provider]?.model ?? "",
          apiKey
        }, purpose);
      }
      return { card, purpose, settings: this.getSettings() };
    }

    deleteProviderCard(cardID) {
      const id = String(cardID || "");
      const cards = this.providerCards();
      const card = cards.find(item => item.id === id);
      if (!card) throw new Error("未找到这张记忆卡片");
      this.secrets.remove(`provider-card:${id}`);
      return { deleted: card, cards: this.writeProviderCards(cards.filter(item => item.id !== id)) };
    }

    saveSettings(values = {}) {
      const previousMedia = { translateTables: U.getPref("translateTables", true), translateImages: U.getPref("translateImages", false) };
      if (Object.prototype.hasOwnProperty.call(values, "parseProvider")) {
        if (!["mineru", "paddle", "babeldoc"].includes(values.parseProvider)) throw new Error("不支持所选文献解析服务");
        U.setPref("parseProvider", values.parseProvider);
      }
      if (Object.prototype.hasOwnProperty.call(values, "babelDocParserDir") && this.babeldoc) {
        this.babeldoc.setInstallDir(values.babelDocParserDir);
        this._babelDocStatus = null;
      }
      if (Object.prototype.hasOwnProperty.call(values, "babelDocParserPackageURL")) {
        U.setPref("babelDocParserPackageURL", String(values.babelDocParserPackageURL || "").trim());
      }
      if (Object.prototype.hasOwnProperty.call(values, "paddleModel")) {
        const model = String(values.paddleModel || "").trim();
        if (!model || /[\r\n]/.test(model)) throw new Error("Paddle模型名称无效");
        U.setPref("paddleModel", model);
      }
      const requestedTranslationProvider = values?.translationProvider
        ?? values?.provider
        ?? this.llm.getSettings("translation").provider;
      const currentTranslation = this.llm.getSettings("translation");
      const currentChat = this.llm.getStoredSettings("chat");
      const nextTranslationProvider = U.providerSpec(requestedTranslationProvider).id;
      const wasWebMachine = U.isWebMachineProvider(currentTranslation.provider);
      const isWebMachine = U.isWebMachineProvider(nextTranslationProvider);
      let shareChatModel = Object.prototype.hasOwnProperty.call(values || {}, "chatUsesTranslationModel")
        ? values.chatUsesTranslationModel === true
        : Boolean(U.getPref("chatUsesTranslationModel", true));
      // Web machine translation cannot be a chat backend.  Leaving the old
      // default sharing flag untouched would make chat resolve the empty
      // machine-translation endpoint and fail before the first request.
      if (isWebMachine) shareChatModel = false;
      // Returning from web translation is an explicit mode transition: the
      // translation model becomes the authoritative chat model again.
      else if (wasWebMachine && !isWebMachine) shareChatModel = true;
      U.setPref("chatUsesTranslationModel", shareChatModel);
      if (Object.prototype.hasOwnProperty.call(values || {}, "chatEngine")) {
        U.setPref("chatEngine", values.chatEngine === "deepseek_web" ? "deepseek_web" : "api");
      }
      if (Object.prototype.hasOwnProperty.call(values || {}, "webInputMode")) {
        U.setPref("webInputMode", values.webInputMode === "clipboard" ? "clipboard" : "auto");
      }
      if (Object.prototype.hasOwnProperty.call(values || {}, "cajDoubleClickAction")) {
        U.setPref("cajDoubleClickAction", ["ask", "litmtrans"].includes(values.cajDoubleClickAction) ? values.cajDoubleClickAction : "default");
      }
      if (Object.prototype.hasOwnProperty.call(values || {}, "showNativeReaderAskAI")) {
        U.setPref("showNativeReaderAskAI", values.showNativeReaderAskAI === true);
      }
      if (Object.prototype.hasOwnProperty.call(values || {}, "autoUpdate")) {
        U.setPref("autoUpdate", values.autoUpdate === true);
      }
      if (Object.prototype.hasOwnProperty.call(values || {}, "agentEnabled")) {
        U.setPref("agentEnabled", values.agentEnabled === true);
      }
      if (Object.prototype.hasOwnProperty.call(values || {}, "agentAccessMode")) {
        const mode = ["read", "full", "developer"].includes(String(values.agentAccessMode)) ? String(values.agentAccessMode) : "full";
        U.setPref("agentAccessMode", mode);
      }
      if (Object.prototype.hasOwnProperty.call(values || {}, "agentAllowConfiguredServices")) {
        U.setPref("agentAllowConfiguredServices", values.agentAllowConfiguredServices === true);
      }
      if (Object.prototype.hasOwnProperty.call(values || {}, "agentAllowChatHistory")) {
        U.setPref("agentAllowChatHistory", values.agentAllowChatHistory === true);
      }
      if (Object.prototype.hasOwnProperty.call(values || {}, "agentBackgroundProvider")) {
        const provider = String(values.agentBackgroundProvider || "auto").trim().toLowerCase();
        const allowed = new Set(["auto", "deepseek", "oneapi", "openai", "anthropic", "openai_compatible", "gemini", "siliconflow", "zai", "openrouter"]);
        U.setPref("agentBackgroundProvider", allowed.has(provider) ? provider : "auto");
      }
      if (Object.prototype.hasOwnProperty.call(values || {}, "agentPort")) {
        const port = Math.max(0, Math.min(65535, Number(values.agentPort) || 0));
        U.setPref("agentPort", port);
      }
      if (values && values.layoutReaderFonts && typeof values.layoutReaderFonts === "object" && !Array.isArray(values.layoutReaderFonts)) {
        const fonts = {};
        for (const [documentID, value] of Object.entries(values.layoutReaderFonts)) {
          const id = String(documentID || "").trim();
          const font = Number(value);
          if (id && Number.isFinite(font) && font > 0) fonts[id] = font;
        }
        U.setPref("layoutReaderFonts", JSON.stringify(fonts));
        U.setPref("layoutReaderFontRulesVersion", LitMTrans.Constants.LAYOUT_READER_FONT_RULES_VERSION);
      }
      const translationValues = {
        ...values,
        purpose: "translation",
        provider: values.translationProvider ?? values.provider,
        baseURL: values.translationBaseURL ?? values.baseURL,
        model: values.translationModel ?? values.model,
        thinkingMode: values.translationThinkingMode ?? values.thinkingMode,
        reasoningEffort: values.translationReasoningEffort ?? values.reasoningEffort,
        showReasoning: values.translationShowReasoning ?? values.showReasoning
      };
      const translation = this.llm.saveSettings(translationValues, "translation");
      const hasChatValues = [
        "chatProvider", "chatBaseURL", "chatModel", "chatThinkingMode",
        "chatReasoningEffort", "chatProviderProfiles", "chatAPIKey", "clearChatAPIKey",
        "chatShowReasoning", "chatReasoningPreferences"
      ].some(key => Object.prototype.hasOwnProperty.call(values, key));
      const requestedChatProvider = U.providerSpec(values?.chatProvider ?? currentChat.provider).id;
      const currentChatProvider = U.providerSpec(currentChat.provider).id;
      const useCurrentChatFallback = U.isWebMachineProvider(requestedChatProvider);
      const chatProvider = useCurrentChatFallback
        ? (U.isWebMachineProvider(currentChatProvider) ? "oneapi" : currentChatProvider)
        : requestedChatProvider;
      const chatProfileSource = useCurrentChatFallback
        ? (currentChat.providerProfiles || {})
        : (values.chatProviderProfiles || currentChat.providerProfiles || {});
      const chatProfile = chatProfileSource[chatProvider] || {};
      const shouldPersistChat = shareChatModel
        || hasChatValues
        || isWebMachine
        || (wasWebMachine && !isWebMachine);
      if (shouldPersistChat) {
        // Always retain two profiles. In shared mode, copy the newly saved
        // translation profile into chat; in independent mode, retain the chat
        // profile provided by the form. Disabling sharing therefore restores
        // the last independently saved chat configuration instead of cloning
        // the translation form at toggle time.
        const chatValues = shareChatModel ? {
          purpose: "chat",
          provider: translation.provider,
          baseURL: translation.baseURL,
          model: translation.model,
          thinkingMode: translation.thinkingMode,
          reasoningEffort: translation.reasoningEffort,
          showReasoning: translation.showReasoning,
          providerProfiles: translation.providerProfiles,
          apiKey: this.secrets.getLLMKey(translation.provider),
          chatUsesTranslationModel: true,
          webInputMode: values.webInputMode ?? translation.webInputMode
        } : {
          purpose: "chat",
          provider: chatProvider,
          baseURL: useCurrentChatFallback ? currentChat.baseURL : (values.chatBaseURL ?? currentChat.baseURL ?? chatProfile.baseURL),
          model: useCurrentChatFallback ? currentChat.model : (values.chatModel ?? currentChat.model ?? chatProfile.model),
          thinkingMode: useCurrentChatFallback ? currentChat.thinkingMode : (values.chatThinkingMode ?? currentChat.thinkingMode ?? chatProfile.thinkingMode),
          reasoningEffort: useCurrentChatFallback ? currentChat.reasoningEffort : (values.chatReasoningEffort ?? currentChat.reasoningEffort ?? chatProfile.reasoningEffort),
          showReasoning: useCurrentChatFallback ? currentChat.showReasoning : (values.chatShowReasoning ?? currentChat.showReasoning),
          reasoningPreferences: values.chatReasoningPreferences,
          providerProfiles: chatProfileSource,
          apiKey: useCurrentChatFallback ? this.secrets.getLLMKey(chatProvider) : values.chatAPIKey,
          clearAPIKey: values.clearChatAPIKey,
          chatUsesTranslationModel: false,
          webInputMode: values.webInputMode ?? translation.webInputMode
        };
        this.llm.saveSettings(chatValues, "chat");
      }
      void this.agent?.applySettings?.();
      for (const [key, type, fallback] of [["translateTables", "table-preference", true], ["translateImages", "image-preference", false]]) {
        if (Object.prototype.hasOwnProperty.call(values, key) && Boolean(previousMedia[key]) !== Boolean(U.getPref(key, fallback))) {
          for (const target of this.tabs.values()) this.emit(target, { type, enabled: Boolean(U.getPref(key, fallback)) });
        }
      }
      return {
        ...translation,
        ...this.getSettings(),
        providers: Object.values(LitMTrans.Constants.PROVIDERS).map(spec => ({
          id: spec.id,
          name: spec.name,
          defaultBaseURL: spec.defaultBaseURL,
          defaultModel: spec.defaultModel,
          chatDefaultModel: ["deepseek", "openai", "anthropic"].includes(spec.id) ? spec.defaultModel : "",
          supportsImages: spec.supportsImages !== false,
          supportsChat: spec.supportsChat !== false && !U.isWebMachineProvider(spec.id),
          webDriver: spec.webDriver === true
        }))
      };
    }

    chooseListedModel(provider, models, current, purpose = "translation") {
      const ids = models.map(model => typeof model === "string" ? model : model.id);
      return purpose === "chat" ? U.chooseChatModel(ids, current) : U.chooseTranslationModel(provider, ids, current);
    }

    async listModels(values = {}, signal = null) {
      const models = await this.llm.listModels({
        ...values,
        details: values.purpose !== "chat"
      }, signal);
      if (!models.length) throw new Error("服务未返回可用模型");
      return models;
    }

    probeSiliconflowThinking(values = {}, signal = null) {
      return this.llm.probeSiliconflowThinking(values, signal);
    }

    openPreferences(win = null) {
      const target = win || Zotero.getMainWindow?.() || Services.wm.getMostRecentWindow("navigator:browser");
      try {
        if (target?.ZoteroPane?.openPreferences) {
          target.ZoteroPane.openPreferences("litmtrans-preferences");
          return;
        }
      }
      catch (_) {}
      target?.openDialog?.("chrome://zotero/content/preferences/preferences.xhtml", "zotero-prefs", "chrome,titlebar,toolbar,centerscreen,resizable", "litmtrans-preferences");
    }

    storageLocation() {
      const pending = U.getPref("pendingStorageParent", "");
      return {
        path: this.storage.root,
        pending: pending ? `重启Zotero后迁移到${PathUtils.join(pending, "litmtrans")}` : ""
      };
    }

    async scheduleStorageMigration(win) {
      const pending = U.getPref("pendingStorageParent", "");
      if (pending) {
        if (Services.prompt.confirm(win, "数据迁移", `${this.storageLocation().pending}。\n是否取消本次迁移？`)) {
          U.setPref("pendingStorageParent", "");
        }
      } else {
        const parent = await this.selectDirectoryExportPath(win, "选择插件数据保存位置");
        if (!parent) return this.storageLocation();
        const target = await this.storage.checkDestination(parent);
        let summary;
        const scanning = new Zotero.ProgressWindow({ closeOnClick: false });
        scanning.changeHeadline("LitMTrans 数据迁移");
        scanning.addDescription("正在统计待迁移数据，请稍候...");
        scanning.show();
        try {
          summary = await this.storage.getStorageSummary();
        } finally {
          scanning.close();
        }
        const fmt = bytes => this.storage.formatBytes(bytes);
        const totalBytes = Number(summary.totalBytes || 0);
        const babelDocBytes = Number(summary.babelDocTotalBytes || 0);
        const edgeBytes = Number(summary.edgeLocalTotalBytes || 0);
        const documentsBytes = Number(summary.documentsTotalBytes || 0);
        const otherBytes = Math.max(0, totalBytes - babelDocBytes - edgeBytes - documentsBytes);
        const sourceParent = PathUtils.parent(this.storage.root);
        const targetParent = PathUtils.parent(target.root);
        const message = [
          `待迁移的数据共 ${fmt(totalBytes)}，其中本地解析包 ${fmt(babelDocBytes)}、翻译引擎 ${fmt(edgeBytes)}、文献数据 ${fmt(documentsBytes)}、其他文件 ${fmt(otherBytes)}。`,
          `将从 ${sourceParent} 迁移到 ${targetParent}，重启Zotero后自动迁移。`,
          "迁移成功后会清理旧数据，Zotero原始附件不受影响。是否继续？"
        ].join("\n\n");
        if (Services.prompt.confirm(win, "迁移插件数据", message)) {
          U.setPref("pendingStorageParent", parent);
          Services.prefs.savePrefFile(null);
          const flags = Services.prompt.BUTTON_POS_0 * Services.prompt.BUTTON_TITLE_IS_STRING
            + Services.prompt.BUTTON_POS_1 * Services.prompt.BUTTON_TITLE_IS_STRING;
          const choice = Services.prompt.confirmEx(
            win,
            "已预约数据迁移",
            `已预约迁移到：\n${targetParent}\n\n重启 Zotero 后将自动开始迁移。是否立即重启 Zotero？`,
            flags,
            "立即重启",
            "稍后重启",
            null,
            null,
            {}
          );
          if (choice === 0) {
            Services.startup.quit(Ci.nsIAppStartup.eAttemptQuit | Ci.nsIAppStartup.eRestart);
          }
          return this.storageLocation();
        }
      }
      Services.prefs.savePrefFile(null);
      return this.storageLocation();
    }

    async getStorageSummary(currentAttachmentID = null) {
      const summary = await this.storage.getStorageSummary();
      let currentDocumentID = "";
      if (currentAttachmentID) {
        try {
          const item = await Zotero.Items.getAsync(currentAttachmentID);
          if (item) currentDocumentID = this.storage.documentID(item);
        } catch (_) {}
      }
      return { ...summary, currentDocumentID, storageLocation: this.storageLocation() };
    }

    openStorageFolder(payload = {}) {
      let targetPath = this.storage.root;
      if (payload?.kind === "temp") {
        targetPath = this.storage.tempRoot;
      } else if (payload?.kind === "edge") {
        targetPath = PathUtils.join(this.storage.root, "edge-local-translation");
      } else if (payload?.kind === "local-ocr") {
        targetPath = PathUtils.join(this.storage.root, "local-ocr");
      } else if (payload?.kind === "runtime") {
        targetPath = PathUtils.join(this.storage.root, "runtime");
      } else if (payload?.kind === "documentsRoot") {
        targetPath = this.storage.documentsRoot;
      } else if (payload?.kind === "document" && payload?.documentID) {
        targetPath = this.storage.documentDir(payload.documentID);
      } else if (payload?.kind === "subcategory" && payload?.documentID) {
        const docDir = this.storage.documentDir(payload.documentID);
        const subMap = {
          images: "images",
          assets: "assets",
          translation: "translation",
          cajSource: "caj-source",
          mineruResult: "mineru-result",
          parserHistory: "parser-history",
          chat: "chat",
          deepseekWeb: "deepseek-web",
          diagrams: "diagrams",
          logs: "logs"
        };
        const sub = subMap[payload?.subcategory];
        if (sub) {
          targetPath = PathUtils.join(docDir, sub);
        } else {
          targetPath = docDir;
        }
      } else if (payload?.path) {
        targetPath = payload.path;
      }
      const opened = this.storage.openFolder(targetPath);
      return { opened };
    }

    destroyBookPDFCaches(runtime, keys = ["_bookPDFCache", "_bookSourcePDFCache"]) {
      if (!runtime) return;
      for (const key of keys) {
        const entry = runtime[key];
        runtime[key] = null;
        if (entry?.promise) {
          void Promise.resolve(entry.promise).then(doc => doc?.destroy?.()).catch(() => {});
        }
      }
    }

    resetBookTranslationCaches() {
      for (const runtime of this.tabs.values()) {
        runtime._bookTranslationFile = null;
        runtime._bookTranslationIdentity = "";
        runtime._bookTranslationIsStream = false;
        runtime._bookTranslationTarget = null;
        this.destroyBookPDFCaches(runtime, ["_bookPDFCache"]);
      }
    }

    async clearStorageData(payload = {}, currentAttachmentID = null) {
      const target = String(payload?.target || "");
      if (target === "temp") {
        const res = await this.storage.clearTempFiles(payload.includeDownloads === true);
        this.resetBookTranslationCaches();
        return { success: true, ...res };
      }
      if (target === "book-cache") {
        const res = await this.storage.clearBookCacheFiles();
        this.resetBookTranslationCaches();
        return { success: true, ...res };
      }
      if (target === "babeldoc") {
        try {
          return { success: true, ...await this.storage.uninstallBabelDoc(payload.dir) };
        } finally {
          await this.refreshBabelDocStatus();
        }
      }
      if (target === "edge") {
        const res = await this.storage.clearEdgeLocalFiles();
        return { success: true, ...res };
      }
      if (target === "local-ocr") {
        const res = await this.storage.clearLocalOCRFiles();
        return { success: true, ...res };
      }
      if (target === "runtime-cache") {
        const res = await this.storage.clearRuntimeCache();
        return { success: true, ...res };
      }
      if (target === "runtime") {
        try {
          if (this.agent?.facade?.acquisition) {
            await this.agent.facade.acquisition.shutdown();
          }
        } catch (_) {}
        const res = await this.storage.clearRuntime();
        try {
          const runtime = this.agent?.facade?.acquisition?.runtime;
          if (runtime) {
            runtime.invalidateHealth?.("runtime-deleted");
            if (runtime.state && typeof runtime.state === "object") {
              runtime.state.status = "uninstalled";
              runtime.state.version = "";
              runtime.state.executable = "";
              runtime.state.healthResult = null;
              runtime.state.healthCheckedAt = 0;
              runtime.state.lastHealthCheck = "";
            }
          }
        } catch (_) {}
        return { success: true, ...res };
      }
      if (target === "orphaned") {
        const summary = await this.storage.getStorageSummary();
        let readerAttachmentsRemoved = 0;
        let clearedBytes = 0;
        const clearedDocumentIDs = [];
        for (const document of summary.documents || []) {
          if (!document.isOrphan) continue;
          const result = await this.clearStorageData({ target: "document", documentID: document.id, category: "all" });
          if (result.readerAttachmentRemoved) readerAttachmentsRemoved++;
          clearedBytes += Number(result.clearedBytes || 0);
          if (result.cleared) clearedDocumentIDs.push(document.id);
        }
        return { success: true, clearedBytes, clearedCount: clearedDocumentIDs.length,
          clearedDocumentIDs, formatted: this.storage.formatBytes(clearedBytes), readerAttachmentsRemoved };
      }
      if (target === "document") {
        const docID = String(payload?.documentID || "");
        if (!docID) throw new Error("未指定要清理的文献ID");
        const subcategory = String(payload?.category || "all");

        // 安全互斥检测：若任何标签页正在对该文献进行操作，则禁止清除
        for (const [tabID, opMap] of this.operations.entries()) {
          if (opMap && opMap.size > 0) {
            const tabAttachment = this.tabs.get(tabID)?.attachmentID;
            if (tabAttachment) {
              const tabItem = await Zotero.Items.getAsync(tabAttachment).catch(() => null);
              if (tabItem && this.storage.documentID(tabItem) === docID) {
                throw new Error("该文献当前有任务正在运行，请先停止后再清理缓存");
              }
            }
          }
        }

        let readerAttachmentRemoved = false;
        if (subcategory === "all" || subcategory === "cajSource") {
          if (this._cajConversions?.has(docID) || this._cajReaderAttachments?.has(docID)) {
            throw new Error("正在准备 CAJ 阅读缓存，请稍后再清理");
          }
          for (const runtime of this.tabs.values()) {
            const item = Zotero.Items.get(runtime.attachmentID);
            if (!item || this.storage.documentID(item) !== docID || !this.hasCAJAttachment(item)) continue;
            if (runtime.pdfPreviewInitializationTasks?.size) throw new Error("阅读器正在加载，请稍后再清理");
          }
          const result = await this.removeCAJReaderAttachment(docID, { required: true });
          readerAttachmentRemoved = Boolean(result.removed);
          for (const runtime of this.tabs.values()) {
            const item = Zotero.Items.get(runtime.attachmentID);
            if (!item || this.storage.documentID(item) !== docID || !this.hasCAJAttachment(item)) continue;
            try { runtime.pdfPreviewCleanup?.(); } catch (_) {}
            try { runtime.pdfPreview?.uninit?.(); } catch (_) {}
            runtime.pdfPreview = null;
            runtime.pdfPreviewAttachmentID = null;
            this.emit(runtime, { type: "caj-cache-cleared" });
          }
        }
        const clearResult = await this.storage.clearDocumentSubcategory(docID, subcategory,
          subcategory === "all" || subcategory === "translation" ? async () => {
            for (const runtime of this.tabs.values()) {
              if (!runtime.translationReader) continue;
              const item = Zotero.Items.get(runtime.attachmentID);
              if (item && this.storage.documentID(item) === docID) this.closeTranslatedPDFReader(runtime);
            }
            if (subcategory === "all") await this.removeGeneratedPDFAttachments(docID);
          } : null);
        if (subcategory === "all") {
          const fonts = this.getLayoutReaderFonts();
          delete fonts[docID];
          U.setPref("layoutReaderFonts", JSON.stringify(fonts));
        }
        if (subcategory === "cajSource" && clearResult.cleared) {
          await this.storage.setDocumentMeta(docID, {
            isCAJ: true,
            cajCacheValidated: false,
            cajPageCount: 0,
            cajFormat: ""
          });
        }

        let isCurrentDoc = false;
        if (currentAttachmentID) {
          try {
            const currentItem = await Zotero.Items.getAsync(currentAttachmentID);
            if (currentItem && this.storage.documentID(currentItem) === docID) {
              isCurrentDoc = true;
            }
          } catch (_) {}
        }

        let nextState = null;
        let isCurrentCAJ = false;
        if (isCurrentDoc) {
          try {
            const currentItem = await Zotero.Items.getAsync(currentAttachmentID);
            isCurrentCAJ = Boolean(currentItem && this.hasCAJAttachment(currentItem));
          }
          catch (_) {}
        }
        if (isCurrentDoc && (subcategory === "all" || subcategory === "translation")) {
          nextState = await this.stateForAttachment(currentAttachmentID, !(isCurrentCAJ && subcategory === "all"));
        }
        return {
          success: true,
          ...clearResult,
          isCurrentDoc,
          isCurrentCAJ,
          readerAttachmentRemoved,
          nextState
        };
      }
      throw new Error(`未知的清理目标: ${target}`);
    }

    openBatchFromSelection(win) {
      const selected = win?.ZoteroPane?.getSelectedItems?.() || [];
      const itemIDs = selected.filter(item => this.itemCouldHaveAttachment(item)).map(item => Number(item.id)).filter(Boolean);
      if (!itemIDs.length && !this.batchState?.running) {
        this.alert(localize("请先选择至少一个包含附件的条目", "Select at least one item with an attachment first"), win);
        return;
      }
      this.openBatchTranslateDialog(win, { source: "items", itemIDs });
    }

    openBatchFromCollection(win) {
      const collection = win?.ZoteroPane?.getSelectedCollection?.() || null;
      if (!collection && !this.batchState?.running) {
        this.alert(localize("请先选择一个分类", "Select a collection first"), win);
        return;
      }
      this.openBatchTranslateDialog(win, {
        source: "collection",
        collectionID: Number(collection?.id || 0),
        collectionName: String(collection?.name || "")
      });
    }

    openBatchTranslateDialog(win, target = null) {
      const hostWin = win || this.activeMainWindow() || Zotero.getMainWindow?.() || Services.wm.getMostRecentWindow("navigator:browser");
      try {
        if (this.batchDialog && !this.batchDialog.closed) {
          if (!target || this.batchState?.running) {
            if (!target) this.batchDialog.dispatchEvent(new this.batchDialog.Event("litmtrans-show-batch"));
            this.batchDialog.focus();
            return this.batchDialog;
          }
          // 非运行态重新右键新选文献或分类时，关闭旧窗口以新目标重开
          try { this.batchDialog.close(); } catch (_) {}
          this.batchDialog = null;
        }
      }
      catch (_) { this.batchDialog = null; }
      const dialog = hostWin.openDialog(
        "chrome://litmtrans/content/src/batch-translate.xhtml",
        "litmtrans-batch-translate",
        "chrome,titlebar,centerscreen,resizable,dialog=no",
        { controller: this, target, initialState: !target || this.batchState?.running ? this.getBatchSnapshot() : null }
      );
      this.batchDialog = dialog;
      this.hideBatchIndicator();
      return dialog;
    }

    batchTranslationProfile(provider, stored = this.llm.getStoredSettings("translation")) {
      const spec = U.providerSpec(provider);
      const profile = stored.provider === provider ? stored : stored.providerProfiles?.[provider];
      return {
        baseURL: U.normalizeBaseURL(profile?.baseURL || spec.defaultBaseURL, provider),
        model: profile?.model || spec.defaultModel || ""
      };
    }

    saveBatchTranslationOptions(options, credentials) {
      const { parseProvider, provider, mode, includeSubcollections } = options;
      const stored = this.llm.getStoredSettings("translation");
      if (!U.providerSpec(provider).webMachine) {
        const current = this.batchTranslationProfile(provider, stored);
        const baseURL = U.normalizeBaseURL(options.baseURL, provider);
        const model = options.model.trim();
        const key = credentials.apiKey.trim();
        if (baseURL !== current.baseURL && !key && this.secrets.getLLMKey(provider)) {
          throw new Error("API地址已更改，请填写新地址对应的密钥。");
        }
        if (key && !this.secrets.setLLMKey(provider, key)) throw new Error("API密钥保存失败");
        if (baseURL !== current.baseURL || model !== current.model) {
          // 只更新所选服务的配置，不切换工作台当前使用的服务。
          const profiles = stored.providerProfiles;
          profiles[provider] = { ...profiles[provider], baseURL, model };
          U.setPref("translationProviderProfiles", JSON.stringify(profiles));
          if (stored.provider === provider) {
            U.setPref("translationBaseURL", baseURL);
            U.setPref("translationModel", model);
            U.setPref("baseURL", baseURL);
            U.setPref("model", model);
          }
        }
      }
      const token = credentials.token.trim();
      if (token && parseProvider === "mineru" && !this.secrets.setMinerUToken(token)) throw new Error("MinerU访问令牌保存失败");
      if (token && parseProvider === "paddle" && !this.secrets.setPaddleToken(token)) throw new Error("Paddle访问令牌保存失败");
      for (const name of ["targetLanguage", "machineSourceLanguage", "translationMode", "deepseekFastLayoutTranslation"]) {
        if (options[name] !== stored[name]) U.setPref(name, options[name]);
      }
      U.setPref("batchTranslationOptions", JSON.stringify({ independent: true, parseProvider, provider, mode, includeSubcollections }));
    }

    readBatchTranslationOptions() {
      try { return JSON.parse(U.getPref("batchTranslationOptions", "{}")); }
      catch (_) { return {}; }
    }

    batchAPIKey(provider, baseURL) {
      return U.normalizeBaseURL(baseURL, provider) === this.batchTranslationProfile(provider).baseURL
        ? this.secrets.getLLMKey(provider) : "";
    }

    batchFastLayout(provider, baseURL) {
      return LitMTrans.LLMInternals.isOfficialDeepSeekProvider(provider, baseURL);
    }

    getBatchTranslationOptions() {
      const saved = this.readBatchTranslationOptions();
      const translation = this.llm.getStoredSettings("translation");
      const currentSettings = this.getSettings();
      const mineruConfigured = Boolean(this.secrets.getMinerUToken());
      const paddleConfigured = Boolean(this.secrets.getPaddleToken?.());
      const babeldocSupported = this.babeldoc ? this.babeldoc.platformSupported() !== false : false;
      const babeldocReady = Boolean(this._babelDocStatus?.ready);
      const edgeSupported = Services.appinfo.OS === "WINNT";
      const catalog = babeldocSupported && !babeldocReady ? this.storage.getBabelDocConfig() : null;
      const bytes = catalog && catalog.size + catalog.offline.runtimes[this.babeldoc.runtimePlatform().target].size;
      const size = bytes ? `（共约${Math.ceil(bytes / 1048576)} MB）` : "";
      const keyURLs = {
        deepseek: "https://platform.deepseek.com/api_keys",
        openai: "https://platform.openai.com/api-keys",
        anthropic: "https://console.anthropic.com/settings/keys",
        gemini: "https://aistudio.google.com/api-keys",
        openrouter: "https://openrouter.ai/workspaces/default/keys",
        zai: "https://open.bigmodel.cn/apikey/platform",
        siliconflow: "https://cloud.siliconflow.cn/account/ak"
      };

      const parsers = [
        {
          id: "mineru",
          name: "MinerU",
          url: "https://mineru.net/apiManage/token",
          ready: mineruConfigured,
          disabled: false
        },
        {
          id: "paddle",
          name: "PaddleOCR",
          url: "https://aistudio.baidu.com/account/accessToken",
          ready: paddleConfigured,
          disabled: false
        },
        {
          id: "babeldoc",
          name: "BabelDoc（本地解析，仅支持排版翻译）",
          ready: babeldocSupported,
          disabled: !babeldocSupported,
          hint: !babeldocSupported
            ? "当前系统不支持BabelDoc本地运行时"
            : (babeldocReady ? "" : `首次解析时将自动下载并安装资源包和运行包${size}，请保持联网。`)
        }
      ];

      const providers = Object.values(LitMTrans.Constants.PROVIDERS || {}).map(spec => {
        const id = spec.id;
        const isWebDriver = spec.webDriver === true;
        const isMachine = spec.webMachine === true;
        const { baseURL, model } = isMachine || isWebDriver
          ? { baseURL: "", model: "" } : this.batchTranslationProfile(id, translation);
        const hasAPIKey = isMachine || isWebDriver ? false : Boolean(this.secrets.getLLMKey(id));
        const unavailableEdge = id === "edge_local" && !edgeSupported;
        const disabled = isWebDriver || unavailableEdge;
        const ready = !disabled && (isMachine || Boolean(hasAPIKey && baseURL));
        return {
          id,
          name: isWebDriver ? `${spec.name}（批量不可用）`
            : unavailableEdge ? "Edge本地翻译（仅Windows）" : spec.name,
          url: keyURLs[id],
          rawName: spec.name,
          isMachine,
          disabled,
          ready,
          hasAPIKey,
          baseURL,
          model,
          hint: id === "edge_local" ? "缺少语言模型时，Edge会在翻译前自动下载，请保持联网。" : ""
        };
      });

      let defaultParseProvider = this.parser.preferredProvider();
      if (!parsers.some(p => p.id === defaultParseProvider && p.ready)) {
        defaultParseProvider = parsers.find(p => p.ready)?.id || "mineru";
      }

      const globalProvider = String(translation.provider || "").trim().toLowerCase();
      // 出厂设置也开启网页模式，只有明确选择或实际使用过才按网页用户处理。
      const hasChoice = name => Services.prefs.prefHasUserValue(LitMTrans.Constants.PREF_BRANCH + name);
      const webMode = currentSettings.chatEngine === "deepseek_web" || globalProvider === "deepseek_web";
      const webUser = webMode && (hasChoice("chatEngine") || globalProvider === "deepseek_web"
        || U.getPref("webTranslationUsed", false) || U.getPref("deepseekWebCacheBytes", 0) > 0
        || providers.some(p => p.hasAPIKey));
      const selected = providers.find(p => p.id === globalProvider && !p.disabled);
      const hasProvider = selected && (selected.ready || globalProvider !== "deepseek"
        || hasChoice("translationProvider") || currentSettings.chatEngine === "api");
      const defaultProvider = webUser ? "deepseek" : hasProvider ? globalProvider
        : edgeSupported ? "edge_local" : "deepseek";

      // 旧窗口仅打开再关闭也会写入默认值，不能据此认定用户选择了免费机翻。
      if (!saved.independent) {
        if (!parsers.some(p => p.id === saved.parseProvider && p.ready)) delete saved.parseProvider;
        if (webUser || saved.provider === "free_machine" || !providers.some(p => p.id === saved.provider && p.ready)) {
          delete saved.provider;
        }
      }

      return {
        parsers,
        providers,
        saved,
        defaultParseProvider,
        defaultProvider,
        webUser,
        machineSourceLanguage: translation.machineSourceLanguage || "英文",
        defaultMode: currentSettings.layoutReadingMode ? "layout" : "stream",
        deepseekFastLayoutTranslation: translation.deepseekFastLayoutTranslation,
        translationMode: translation.translationMode || "full_context",
        targetLanguage: currentSettings.targetLanguage || "简体中文"
      };
    }

    async listBatchModels(provider, baseURL, key) {
      const spec = U.providerSpec(provider);
      if (spec.webDriver || spec.webMachine) return [];
      const resolvedBaseURL = U.normalizeBaseURL(baseURL || spec.defaultBaseURL || "", spec.id);
      const apiKey = key || this.batchAPIKey(spec.id, resolvedBaseURL);
      if (!apiKey || !resolvedBaseURL) throw new Error("请填写API地址和密钥");
      return this.llm.listModels({ purpose: "translation", provider: spec.id, baseURL: resolvedBaseURL, apiKey });
    }

    async exportLayoutPDFAttachmentsHeadless(attachmentID, options = {}, signal = null) {
      const targetLanguage = options.targetLanguage || this.getSettings().targetLanguage;
      const context = await this.attachmentContext(attachmentID);
      if (U.extension(context.filePath) !== ".pdf") {
        throw new Error("排版译文PDF附件仅支持PDF原文");
      }
      const { priorIDs, hasPair } = await this.layoutPDFAttachmentState(context, targetLanguage);
      if (hasPair && !options.replaceExisting) return { skipped: true, reason: "已有译文与对照PDF附件" };
      const replaceExisting = Boolean(options.replaceExisting || priorIDs.length);

      const documentMeta = await this.storage.getDocumentMeta(context.documentID);
      if (documentMeta?.parseProvider === "babeldoc" && this.babeldoc) {
        const native = await this.getNativeLayoutPDF(context, targetLanguage);
        if (native) {
          const { meta } = await this.layout.loadTranslations(context.documentID, targetLanguage);
          const parseRevisionID = LitMTrans.ParserLineage.parseRevisionID(context.documentID, documentMeta);
          const baseIdentity = String(meta?.identity || meta?.sourceFingerprint || "");
          const layoutIdentity = `${parseRevisionID}:${baseIdentity}:pdf-${LAYOUT_PDF_EXPORT_REVISION}:native-${NATIVE_PDF_EXPORT_REVISION}:babeldoc-${U.hashString(native.root)}`;
          return this.createLayoutPDFAttachments({ attachmentID: context.attachment.id }, {
            layoutIdentity,
            parseRevisionID,
            targetLanguage,
            replaceExisting
          });
        }
      }

      const win = this.activeMainWindow() || Zotero.getMainWindow?.() || Services.wm.getMostRecentWindow("navigator:browser");
      const doc = win?.document;
      if (!doc?.documentElement || typeof doc.createXULElement !== "function") {
        throw new Error("当前Zotero窗口不支持后台生成排版PDF");
      }

      const tabID = `litmtrans-export-${Number(attachmentID)}-${U.randomID("pdf").slice(0, 8)}`;
      const host = doc.createElementNS("http://www.w3.org/1999/xhtml", "div");
      host.style.cssText = "position:fixed;left:-10000px;top:0;width:1200px;height:900px;overflow:hidden;opacity:0;pointer-events:none;z-index:-1;";
      const browser = doc.createXULElement("browser");
      browser.setAttribute("type", "content");
      browser.setAttribute("transparent", "true");
      browser.setAttribute("maychangeremoteness", "true");
      browser.setAttribute("width", "1200");
      browser.setAttribute("height", "900");
      // 保持离屏但具备真实视口尺寸，避免 Gecko 跳过 layout/paint。
      browser.style.cssText = "width:1200px;height:900px;border:none;visibility:visible;display:block;";
      host.appendChild(browser);

      let settled = false;
      let finish = null;
      let timeoutID = null;
      const runtime = {
        tabID,
        attachmentID: Number(attachmentID),
        documentID: context.documentID,
        window: win,
        browser,
        bridgeInstalled: false,
        bridgeInstalling: false,
        headlessExport: true,
        closed: false,
        onHeadlessExportDone: payload => finish?.(payload)
      };

      const done = new Promise((resolve, reject) => {
        finish = payload => {
          if (settled) return;
          settled = true;
          if (payload?.ok) resolve(payload.result || { ok: true });
          else reject(new Error(payload?.error || "后台生成排版PDF失败"));
        };
        const onAbort = () => finish({ ok: false, error: "用户已停止批量翻译" });
        if (signal) {
          if (signal.aborted) {
            onAbort();
            return;
          }
          signal.addEventListener("abort", onAbort, { once: true });
          runtime._cleanupAbort = () => signal.removeEventListener("abort", onAbort);
        }
        timeoutID = (win.setTimeout || global.setTimeout)(() => {
          finish({ ok: false, error: "后台生成排版PDF超时" });
        }, 180000);
      });

      try {
        browser.addEventListener("load", event => {
          if (event.target === browser.contentDocument && !runtime.closed) this.installBridge(runtime);
        }, true);
        doc.documentElement.appendChild(host);
        const query = [
          `itemID=${encodeURIComponent(String(attachmentID))}`,
          `tabID=${encodeURIComponent(tabID)}`,
          "headlessExport=1",
          `replaceExisting=${replaceExisting ? "1" : "0"}`,
          `targetLanguage=${encodeURIComponent(String(targetLanguage || ""))}`,
          `v=${encodeURIComponent(String(this.version || ""))}`
        ].join("&");
        browser.setAttribute("src", `chrome://litmtrans/content/src/workbench.xhtml?${query}`);
        return await done;
      }
      finally {
        runtime.closed = true;
        if (timeoutID !== null) {
          try { (win.clearTimeout || global.clearTimeout)(timeoutID); } catch (_) {}
        }
        try { runtime._cleanupAbort?.(); } catch (_) {}
        try { runtime.readerThemeCleanup?.(); } catch (_) {}
        try { host.remove(); } catch (_) {}
      }
    }

    async collectBatchCandidates(target = {}, options = {}) {
      const rawItems = [];
      if (target?.source === "collection" && target.collectionID) {
        const rootCollection = Zotero.Collections.get(Number(target.collectionID));
        if (!rootCollection) throw new Error("未找到所选分类");
        const includeSubcollections = Boolean(options.includeSubcollections);
        const visited = new Set();
        const collectCollection = async collection => {
          if (!collection || visited.has(collection.id)) return;
          visited.add(collection.id);
          const childIDs = await collection.getChildItems?.(false) || [];
          for (const id of Array.isArray(childIDs) ? childIDs : []) {
            const item = typeof id === "number" ? Zotero.Items.get(id) : id;
            if (item && !item.deleted && this.itemCouldHaveAttachment(item)) rawItems.push(item);
          }
          if (includeSubcollections) {
            const subIDs = collection.getChildCollections?.(true) || [];
            for (const subID of Array.isArray(subIDs) ? subIDs : []) {
              const sub = typeof subID === "number" ? Zotero.Collections.get(subID) : subID;
              if (sub) await collectCollection(sub);
            }
          }
        };
        await collectCollection(rootCollection);
      }
      else {
        for (const itemID of Array.isArray(target?.itemIDs) ? target.itemIDs : []) {
          const item = Zotero.Items.get(Number(itemID));
          if (item && !item.deleted && this.itemCouldHaveAttachment(item)) rawItems.push(item);
        }
      }

      const seenDocIDs = new Set();
      const entries = [];
      const skipped = [];

      for (const item of rawItems) {
        const label = displayTitle(item);
        let attachment = null;
        try {
          attachment = await this.workbenchAttachment(item, options);
        }
        catch (error) {
          skipped.push({ itemID: item.id, title: label, reason: error?.message || "无可用附件" });
          continue;
        }
        if (!attachment || attachment.deleted) {
          skipped.push({ itemID: item.id, title: label, reason: "无可用附件" });
          continue;
        }
        const documentID = this.storage.documentID(attachment);
        if (seenDocIDs.has(documentID)) continue;
        seenDocIDs.add(documentID);

        let filePath = "";
        let missingFileReason = "";
        try {
          filePath = await this.attachmentPath(attachment);
        }
        catch (error) {
          missingFileReason = error?.message || "附件尚未下载";
        }
        if (missingFileReason) {
          skipped.push({ itemID: item.id, attachmentID: attachment.id, documentID, title: label, reason: missingFileReason });
          continue;
        }
        const ext = U.extension(filePath);
        const isCAJ = Boolean(LitMTrans.CAJConverter?.isCAJExtension?.(ext));
        const entry = { itemID: item.id, attachmentID: attachment.id, documentID, title: label, filePath, ext, isCAJ };
        if (!isCAJ && options.mode) {
          try {
            const { mode, targetLanguage } = options;
            if (mode === "stream" && (await this.storage.getDocumentMeta(documentID))?.parseProvider === "babeldoc") {
              skipped.push({ ...entry, reason: "BabelDoc解析文献不支持流式翻译" });
              continue;
            }
            if (await this.batchTranslationComplete(documentID, null, mode, targetLanguage)) {
              if (mode === "layout") {
                const context = await this.attachmentContext(attachment.id);
                entry.pdfOnly = !(await this.layoutPDFAttachmentState(context, targetLanguage)).hasPair;
              }
              if (!entry.pdfOnly) {
                skipped.push({ ...entry, translated: true, reason: mode === "layout" ? "已有排版译文和PDF附件" : "已有流式译文" });
                continue;
              }
            }
          }
          catch (error) {
            this.log(`检查批量译文状态失败：${documentID} ${error}`);
          }
        }
        entries.push(entry);
      }

      return {
        rawCount: rawItems.length,
        entries,
        skipped
      };
    }

    getBatchSnapshot() {
      if (!this.batchState) return null;
      return {
        ...this.batchState,
        items: (this.batchState.items || []).map(row => ({ ...row }))
      };
    }

    subscribeBatchState(listener) {
      if (typeof listener !== "function") return () => {};
      this.batchListeners.add(listener);
      return () => this.batchListeners.delete(listener);
    }

    onBatchDialogClosed(dialog) {
      if (this.batchDialog !== dialog) return;
      this.batchDialog = null;
      if (!this.batchState?.running || this._cajShuttingDown) return;
      const win = this.windows.has(dialog.opener) ? dialog.opener : this.activeMainWindow();
      if (!win) return;
      this.batchIndicatorWindow = win;
      this.updateBatchIndicator(win);
    }

    hideBatchIndicator() {
      this.batchIndicatorWindow?.document.getElementById("litmtrans-batch-indicator")?.remove();
      this.batchIndicatorWindow = null;
    }

    createBatchIndicator(win) {
      const doc = win.document;
      const html = tag => doc.createElementNS("http://www.w3.org/1999/xhtml", tag);
      const card = html("div");
      card.id = "litmtrans-batch-indicator";
      const style = html("style");
      style.textContent = `
        #litmtrans-batch-indicator {
          position:fixed; right:18px; bottom:18px; z-index:2147483646;
          width:min(268px, 90vw); display:flex; align-items:flex-start;
          background:var(--material-background, Canvas); color:var(--fill-primary, CanvasText);
          border:1px solid var(--material-border, rgba(128,128,128,.25)); border-inline-start:3px solid #168477;
          border-radius:4px; font-family:Inter,"Segoe UI Variable Text","Segoe UI","Microsoft YaHei UI","Noto Sans CJK SC",Arial,sans-serif;
          box-shadow:0 4px 18px rgba(0,0,0,.18); overflow:hidden; -moz-window-dragging:no-drag;
        }
        #litmtrans-batch-indicator button {
          appearance:none; background:transparent; color:inherit; border:0; margin:0;
          font:inherit; cursor:pointer; min-width:0; padding:0;
        }
        #litmtrans-batch-indicator button:hover { background:var(--fill-quinary, rgba(128,128,128,.12)); }
        #litmtrans-batch-indicator button:first-of-type {
          flex:1; height:auto; max-height:none; padding:12px 10px 12px 14px; text-align:left;
          display:grid; gap:6px; line-height:1.4;
          grid-template-columns:minmax(0,1fr) auto; font-size:13px;
        }
        #litmtrans-batch-indicator button:last-of-type {
          margin:5px 5px 0 0; width:26px; height:26px; border-radius:5px; font-size:18px;
        }
        #litmtrans-batch-indicator span { font-variant-numeric:tabular-nums; }
        #litmtrans-batch-indicator progress { grid-column:1/-1; width:100%; height:4px; accent-color:currentColor; }
        #litmtrans-batch-indicator small {
          grid-column:1/-1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;
          color:var(--fill-secondary, inherit); font-size:12px;
        }`;
      const open = html("button");
      open.append(html("strong"), html("span"), html("progress"), html("small"));
      open.addEventListener("click", () => this.openBatchTranslateDialog(win));
      const hide = html("button");
      hide.textContent = "×";
      hide.title = localize("隐藏进度", "Hide progress");
      hide.setAttribute("aria-label", hide.title);
      hide.addEventListener("click", () => this.hideBatchIndicator());
      card.append(style, open, hide);
      doc.documentElement.appendChild(card);
      return card;
    }

    updateBatchIndicator(win, updateMenu = true) {
      const doc = win.document;
      const batch = this.batchState;
      const recent = doc.getElementById("litmtrans-batch-recent");
      if (recent && updateMenu) {
        recent.hidden = false;
        recent.setAttribute("label", batch.running
          ? localize("查看批量翻译进度…", "Batch Translation Progress…")
          : localize("最近一次批量翻译结果…", "Last Batch Translation Results…"));
      }
      if (win !== this.batchIndicatorWindow) return;
      const card = doc.getElementById("litmtrans-batch-indicator") || this.createBatchIndicator(win);
      const open = card.querySelector("button");
      const [title, count, bar, detail] = open.children;
      const stopped = batch.items.filter(row => row.status === "cancelled").length;
      const done = batch.completed + batch.skipped + batch.failed + stopped;
      count.textContent = `${done}/${batch.total}`;
      bar.max = batch.total;
      bar.value = done;
      if (batch.running) {
        title.textContent = localize("批量翻译", "Batch translation");
        const active = batch.items.find(row => ["converting", "parsing", "translating", "exporting"].includes(row.status));
        detail.textContent = batch.cancelled ? localize("正在停止…", "Stopping…")
          : active?.status === "parsing" && active.installProgress != null
            ? localize(`安装解析包 ${active.installProgress}% · ${active.message}`, `Installing parser ${active.installProgress}% · ${active.message}`)
          : active?.message || localize("等待处理", "Waiting");
      }
      else {
        title.textContent = batch.cancelled ? localize("批量翻译已停止", "Translation stopped")
          : batch.failed ? localize("批量翻译有失败项", "Some translations failed")
          : localize("批量翻译完成", "Translation complete");
        detail.textContent = localize(`成功${batch.completed} · 跳过${batch.skipped} · 失败${batch.failed}`,
          `${batch.completed} succeeded · ${batch.skipped} skipped · ${batch.failed} failed`)
          + (stopped ? localize(` · 停止${stopped}`, ` · ${stopped} stopped`) : "");
        if (!batch.failed) win.setTimeout(() => {
          if (this.batchState === batch && this.batchIndicatorWindow === win) this.hideBatchIndicator();
        }, 8000);
      }
      open.title = detail.textContent;
    }

    emitBatchState(updateMenus = true) {
      for (const win of this.windows) {
        if (!updateMenus && win !== this.batchIndicatorWindow) continue;
        try { this.updateBatchIndicator(win, updateMenus); } catch (error) { this.log(String(error)); }
      }
      if (!this.batchListeners.size) return;
      const snapshot = this.getBatchSnapshot();
      for (const listener of [...this.batchListeners]) {
        try { listener(snapshot); } catch (_) {}
      }
    }

    stopBatchItem(documentID) {
      this.batchItemControllers.get(documentID)?.abort("用户已停止此篇翻译");
    }

    stopBatchTranslation() {
      if (!this.batchState?.running) return;
      this.batchState.cancelled = true;
      for (const controller of this.batchItemControllers.values()) controller.abort("用户已停止批量翻译");
    }

    async batchTranslationComplete(documentID, parsed, mode, targetLanguage) {
      // 预览和执行共用只读检查，避免打开批量窗口时触发缓存修复。
      const path = name => this.storage.path(documentID, name);
      if (mode === "stream") {
        const paths = this.translation.paths(documentID, targetLanguage);
        const markdown = await this.storage.readText(paths.final, "");
        if (!markdown.trim()) return false;
        const meta = await this.storage.readJSON(paths.meta, null);
        if (meta?.complete === false) return false;
        const source = parsed?.markdown ?? await this.storage.readText(path("full.cleaned.md"), "");
        return Boolean(source.trim() && (!meta?.sourceFingerprint || meta.sourceFingerprint === U.hashString(source)));
      }
      const paths = this.layout.paths(documentID, targetLanguage);
      const meta = await this.storage.readJSON(paths.meta, null);
      if (!meta?.complete) return false;
      const translations = await this.storage.readJSON(paths.translations, {});
      if (!(Object.keys(translations).length || meta.translatedTables)) return false;
      if (!parsed && (!await this.storage.exists(path("layout.json")) || !await this.storage.exists(path("full.cleaned.md")))) return false;
      if (!meta.sourceFingerprint) return true;
      const revision = parsed?.layoutRevision || await this.layout.loadRevision(documentID);
      const fingerprint = revision?.sourceFingerprint || U.hashString(await this.storage.readText(path("layout.json"), ""));
      return meta.sourceFingerprint === fingerprint;
    }

    async startBatchTranslation(config = {}) {
      if (this.batchState?.running) throw new Error("已有批量翻译任务正在运行，请先等待结束或停止当前任务");
      const parseProvider = String(config.parseProvider || "mineru").trim().toLowerCase();
      if (!["mineru", "paddle", "babeldoc"].includes(parseProvider)) throw new Error("不支持所选解析服务");
      const providerSpec = U.providerSpec(config.provider);
      if (providerSpec.webDriver) throw new Error("为防止账号被风控，批量翻译不支持网页模式");
      if (providerSpec.id === "edge_local" && Services.appinfo.OS !== "WINNT") throw new Error("Edge本地翻译仅支持Windows");
      const provider = providerSpec.id;
      const isMachine = Boolean(providerSpec.webMachine);
      const mode = config.mode === "stream" ? "stream" : "layout";
      if (parseProvider === "babeldoc" && mode === "stream") {
        throw new Error("BabelDoc本地解析仅支持排版翻译");
      }

      if (parseProvider === "mineru" && !this.secrets.getMinerUToken()) throw new Error("尚未配置MinerU访问令牌");
      if (parseProvider === "paddle" && !this.secrets.getPaddleToken?.()) throw new Error("尚未配置Paddle访问令牌");
      if (parseProvider === "babeldoc" && (!this.babeldoc || this.babeldoc.platformSupported() === false)) {
        throw new Error("当前系统不支持BabelDoc本地运行时");
      }

      let baseURL = "";
      let model = "";
      let apiKey = "";
      if (!isMachine) {
        const profile = this.batchTranslationProfile(provider);
        baseURL = U.normalizeBaseURL(config.baseURL || profile.baseURL, provider);
        if (baseURL !== profile.baseURL) {
          throw new Error("任务的API地址与当前配置不匹配。请重新打开批量翻译，确认地址和密钥后再开始。");
        }
        model = String(config.model || profile.model).trim();
        apiKey = this.secrets.getLLMKey(provider);
        if (!apiKey) throw new Error(`尚未配置${providerSpec.name}API密钥`);
        if (!baseURL) throw new Error("尚未配置API地址");
        if (!model) throw new Error("请先选择翻译模型");
      }

      const entries = Array.isArray(config.entries) ? config.entries : [];
      if (!entries.length) throw new Error("没有可处理的文献");

      const skipParsed = config.skipParsed !== false;
      const skipTranslated = config.skipTranslated !== false;
      const generatePDF = mode === "layout" && config.generatePDF !== false;
      const targetLanguage = config.targetLanguage || this.getSettings().targetLanguage;
      const items = entries.map(entry => ({
        itemID: entry.itemID,
        attachmentID: entry.attachmentID,
        documentID: entry.documentID,
        title: entry.title,
        isCAJ: Boolean(entry.isCAJ),
        status: "queued",
        message: "等待处理"
      }));

      for (const row of items) this.batchItemControllers.set(row.documentID, U.newAbortController());
      this.hideBatchIndicator();
      this.batchState = {
        id: U.randomID("batch"),
        running: true,
        cancelled: false,
        config: { parseProvider, provider, baseURL, model, mode, skipParsed, skipTranslated, generatePDF, targetLanguage,
          machineSourceLanguage: config.machineSourceLanguage,
          translationMode: config.translationMode,
          deepseekFastLayoutTranslation: config.deepseekFastLayoutTranslation },
        total: items.length,
        completed: 0,
        skipped: 0,
        failed: 0,
        startedAt: new Date().toISOString(),
        finishedAt: "",
        items
      };
      this.emitBatchState();

      const createSemaphore = limit => {
        let active = 0;
        const waiters = new Set();
        return async (signal, fn) => {
          U.throwIfAborted(signal);
          if (active >= limit) await new Promise(resolve => {
            const wake = () => {
              waiters.delete(wake);
              signal.removeEventListener("abort", wake);
              resolve();
            };
            waiters.add(wake);
            signal.addEventListener("abort", wake);
          });
          U.throwIfAborted(signal);
          active += 1;
          try { return await fn(); }
          finally {
            active -= 1;
            waiters.values().next().value?.();
          }
        };
      };

      const withCAJSlot = createSemaphore(1);
      const withParseSlot = createSemaphore(parseProvider === "babeldoc" ? 1 : 2);
      const withTranslateSlot = createSemaphore(isMachine ? 1 : 2);
      const withPDFSlot = createSemaphore(1);
      const releaseActivity = this.storage?.beginActivity?.();

      const updateRow = (row, patch) => {
        Object.assign(row, patch);
        this.batchState.completed = items.filter(it => it.status === "completed").length;
        this.batchState.skipped = items.filter(it => it.status === "skipped").length;
        this.batchState.failed = items.filter(it => it.status === "failed").length;
        this.emitBatchState(["completed", "failed", "skipped", "cancelled"].includes(patch.status));
      };

      const processOne = async row => {
        const { signal } = this.batchItemControllers.get(row.documentID);
        signal.addEventListener("abort", () => updateRow(row, { status: "stopping", message: "" }), { once: true });
        try {
          U.throwIfAborted(signal);
          let workingAttachmentID = row.attachmentID;
          if (row.isCAJ) {
            await withCAJSlot(signal, async () => {
              updateRow(row, { status: "converting", message: "正在转换CAJ为PDF…" });
              const cajAttachment = Zotero.Items.get(Number(row.attachmentID));
              if (!cajAttachment || cajAttachment.deleted) throw new Error("未找到原CAJ附件");
              const pdfAttachment = await this.ensureCAJReaderAttachment(cajAttachment);
              if (!pdfAttachment) throw new Error("CAJ转换为PDF失败");
              workingAttachmentID = pdfAttachment.id;
            });
          }

          U.throwIfAborted(signal);

          const context = await this.attachmentContext(workingAttachmentID);
          let parsed = await this.parser.loadParsed(context.documentID);
          U.throwIfAborted(signal);
          const alreadyParsed = !!parsed.markdown?.trim() && (mode === "stream" || parsed.hasLayout);
          if (skipParsed && alreadyParsed) {
            if (mode === "stream" && parsed.meta?.parseProvider === "babeldoc") {
              updateRow(row, { status: "skipped", message: "已跳过：BabelDoc解析文献不支持流式翻译" });
              return;
            }
          }
          else {
            await withParseSlot(signal, async () => {
              updateRow(row, { status: "parsing", message: "正在解析…" });
              const parseRes = await this.pipeline.parse(context, {
                force: !skipParsed,
                parseProvider
              }, event => {
                if (event?.message && row.status === "parsing") {
                  updateRow(row, {
                    message: String(event.message).slice(0, 100),
                    installProgress: event.phase === "babeldoc-install" ? event.progress : null
                  });
                }
              }, signal);
              if (parseProvider === "babeldoc") void this.refreshBabelDocStatus().catch(() => {});
              parsed = parseRes.result;
              this.agent?.facade?.corpus?.markStale?.();
              try {
                await this.agent?.facade?.literature?.updateDocumentStatus?.(context.documentID, {
                  hasAttachment: true, parsed: true, parseStale: false
                }, { item: context.parent, attachmentKey: context.attachment?.key });
              } catch (_) {}
            });
          }

          U.throwIfAborted(signal);

          const alreadyTranslated = skipTranslated && await this.batchTranslationComplete(
            context.documentID, parsed, mode, targetLanguage
          );
          if (!alreadyTranslated) {
            await withTranslateSlot(signal, async () => {
              updateRow(row, { status: "translating", message: mode === "layout" ? "正在排版翻译…" : "正在流式翻译…" });
              const translatePayload = {
                force: !skipTranslated,
                mode: config.translationMode,
                machineSourceLanguage: config.machineSourceLanguage,
                edgeDownloadConsent: provider === "edge_local" ? () => true : undefined,
                deepseekFastLayoutTranslation: config.deepseekFastLayoutTranslation,
                targetLanguage,
                engine: "api",
                aiMode: "api",
                provider,
                baseURL: isMachine ? undefined : baseURL,
                model: isMachine ? undefined : model,
                apiKey: isMachine ? undefined : apiKey
              };
              const emitProgress = event => {
                const edgeDownload = provider === "edge_local" && event?.type === "log" && event.message?.includes("Edge本地翻译语言模型");
                if ((event?.type === "progress" || edgeDownload) && event.message && row.status === "translating") {
                  updateRow(row, { message: String(event.message).slice(0, 80) });
                }
              };
              if (mode === "layout") {
                await this.pipeline.translateLayout(context, translatePayload, emitProgress, signal);
              }
              else {
                await this.pipeline.translateStream(context, translatePayload, emitProgress, signal);
              }
              this.agent?.facade?.corpus?.markStale?.();
              try {
                await this.agent?.facade?.literature?.updateDocumentStatus?.(context.documentID, mode === "layout"
                  ? { hasAttachment: true, layoutTranslation: true, layoutTranslationStale: false }
                  : { hasAttachment: true, streamTranslation: true, streamTranslationStale: false },
                { item: context.parent, attachmentKey: context.attachment?.key });
              } catch (_) {}
            });
          }

          U.throwIfAborted(signal);

          if (generatePDF && mode === "layout") {
            const pdfRes = await withPDFSlot(signal, async () => {
              updateRow(row, { status: "exporting", message: "正在生成并挂载译文与对照PDF…" });
              return this.exportLayoutPDFAttachmentsHeadless(workingAttachmentID, {
                targetLanguage, replaceExisting: !alreadyTranslated
              }, signal);
            });
            if (pdfRes.skipped) {
              updateRow(row, { status: "skipped", message: "已跳过：" + pdfRes.reason });
              return;
            }
            updateRow(row, { status: "completed", message: "完成（已挂载译文PDF与对照PDF）" });
            return;
          }

          if (alreadyTranslated) {
            updateRow(row, { status: "skipped", message: "已跳过：已有译文" });
            return;
          }
          updateRow(row, { status: "completed", message: "完成" });
        }
        catch (error) {
          if (signal.aborted || error?.cancelled || error?.name === "CancelledError") {
            updateRow(row, { status: "cancelled", message: "已停止" });
          }
          else {
            updateRow(row, { status: "failed", message: String(error?.message || error).slice(0, 140) });
          }
        }
        finally {
          this.batchItemControllers.delete(row.documentID);
        }
      };

      void Promise.all(items.map(row => processOne(row))).finally(() => {
        releaseActivity?.();
        if (this.batchState) {
          this.batchState.running = false;
          this.batchState.cancelled ||= items.every(row => row.status === "cancelled");
          this.batchState.finishedAt = new Date().toISOString();
          this.emitBatchState();
        }
      });

      return this.getBatchSnapshot();
    }

    async retryFailedBatchItems() {
      if (!this.batchState || this.batchState.running) return null;
      const failedIDs = new Set((this.batchState.items || []).filter(it => it.status === "failed" || it.status === "cancelled").map(it => it.documentID));
      const failedEntries = (this.batchState.items || []).filter(it => failedIDs.has(it.documentID));
      if (!failedEntries.length) return null;
      return this.startBatchTranslation({ ...this.batchState.config, entries: failedEntries });
    }
  }

  LitMTrans.createController = options => new Controller(options);
  LitMTrans.Controller = Controller;
  LitMTrans.ControllerInternals = { compiledEvidenceMatches, quoteCoverageScore, findEvidenceSegmentRanges, pdfTextHighlightRects, webEngineSelected };
})(this);
