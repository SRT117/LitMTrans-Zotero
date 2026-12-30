(function (global) {
  "use strict";

  const LitMTrans = global.LitMTrans = global.LitMTrans || {};
  const U = LitMTrans.Utils;
  const P = LitMTrans.ParserModel;

  const SCHEMA = P?.SCHEMA || "litmtrans-document-v1";
  const DEFAULT_MODEL = "babeldoc-0.6.4-doclayout-yolo";
  const RUNTIME_VERSION = "0.6.4";
  const SCAN_OVERLAY_VERSION = 3;
  const PACKAGE_SOURCES = [
    "https://gitcode.com/SRT117/LitMTrans-Zotero-data/releases/download/",
    "https://github.com/SRT117/LitMTrans-Zotero/releases/download/"
  ];
  const BABELDOC_CAPABILITIES = Object.freeze({
    supportsStreamReader: false,
    supportsTableHTML: false,
    supportsTableTranslation: true,
    supportsImageTranslation: true,
    supportsFormulaTeX: false
  });

  function normalizeBBox(bbox) {
    if (!Array.isArray(bbox) || bbox.length < 4) return null;
    const nums = bbox.slice(0, 4).map(Number);
    if (!nums.every(Number.isFinite) || nums[2] <= nums[0] || nums[3] <= nums[1]) return null;
    return nums;
  }

  function normalizeAssetPath(asset) {
    const clean = String(asset || "").replace(/\\/g, "/").replace(/^\.\//, "").trim();
    return clean;
  }

  function parentDirOf(targetPath) {
    if (typeof PathUtils !== "undefined" && typeof PathUtils.parent === "function") {
      try {
        const parent = PathUtils.parent(targetPath);
        if (parent) return parent;
      } catch (_) {}
    }
    const normalized = String(targetPath || "").replace(/[\\/]+$/, "");
    const idx = Math.max(normalized.lastIndexOf("/"), normalized.lastIndexOf("\\"));
    return idx > 0 ? normalized.slice(0, idx) : "";
  }

  function joinPath(base, ...parts) {
    if (typeof PathUtils !== "undefined" && typeof PathUtils.join === "function") {
      return PathUtils.join(base, ...parts);
    }
    const sep = String(base || "").includes("\\") ? "\\" : "/";
    return [String(base || "").replace(/[\\/]+$/, ""), ...parts.map(p => String(p || "").replace(/^[\\/]+|[\\/]+$/g, ""))]
      .filter(Boolean)
      .join(sep);
  }

  function fileNameOf(targetPath) {
    if (typeof PathUtils !== "undefined" && typeof PathUtils.filename === "function") {
      try { return PathUtils.filename(targetPath); } catch (_) {}
    }
    return String(targetPath || "").split(/[\\/]/).pop() || "";
  }

  function createNSFile(filePath) {
    const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
    file.initWithPath(filePath);
    return file;
  }

  function safeRelativeZipEntry(entryName) {
    const clean = String(entryName || "").replace(/\\/g, "/").replace(/^\/+/, "");
    if (!clean || clean.includes("\0") || /^[A-Za-z]:/.test(clean)) {
      throw new Error(`压缩包包含非法路径: ${entryName}`);
    }
    const segments = clean.split("/").filter(Boolean);
    if (segments.some(seg => seg === "." || seg === "..")) {
      throw new Error(`压缩包包含越界路径: ${entryName}`);
    }
    return segments;
  }

  function mapBlockSpec(block) {
    const role = String(block?.role || "paragraph").trim().toLowerCase();
    const semRole = String(block?.semanticRole || "").trim().toLowerCase();
    const asset = normalizeAssetPath(block?.asset);

    if (role === "aside") return null;
    if (role === "heading") return { role: "heading", type: "title", translatable: true, text: String(block?.text || ""), asset: "" };
    if (role === "abstract") return { role: "abstract", type: "text", translatable: true, text: String(block?.text || ""), asset: "" };
    if (role === "table_text") {
      return {
        role: "table_text",
        type: "text",
        semanticRole: "table_text",
        translatable: block?.translatable !== false,
        text: String(block?.text || ""),
        asset: ""
      };
    }
    if (role === "caption") {
      const capType = semRole === "table_caption" ? "table_caption" : "image_caption";
      return { role: "caption", type: capType, semanticRole: semRole || capType, translatable: true, text: String(block?.text || ""), asset: "" };
    }
    if (role === "footnote") {
      return { role: "footnote", type: "table_footnote", semanticRole: semRole || "table_footnote", translatable: true, text: String(block?.text || ""), asset: "" };
    }
    if (role === "formula_label") {
      return { role: "formula_label", type: "text", semanticRole: "formula_caption", translatable: false, text: String(block?.text || ""), asset: "" };
    }
    if (role === "formula") {
      return { role: "formula", type: "interline_equation", translatable: false, text: "", asset };
    }
    if (role === "figure") {
      return { role: "figure", type: "image", translatable: false, text: "", asset };
    }
    if (role === "header") {
      return { role: "header", type: "page_header", semanticRole: "header", translatable: false, text: String(block?.text || ""), asset: "" };
    }
    if (role === "footer") {
      return { role: "footer", type: "page_footer", semanticRole: "footer", translatable: false, text: String(block?.text || ""), asset: "" };
    }
    return { role: "paragraph", type: "text", translatable: block?.translatable !== false, text: String(block?.text || ""), asset: "" };
  }

  class BabelDocAdapter {
    static async readRawResult(storage, documentID) {
      return storage.readJSON(storage.path(documentID, "parser-source", "babeldoc", "babeldoc-result.json"), null);
    }

    static hasTranslationText(text) {
      const prose = String(text || "").replace(/\[v\d+\]|\(cid:\d+\)|https?:\/\/\S+|\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/gi, "");
      return /\p{L}/u.test(prose);
    }

    static isPublisherCover(lines) {
      const patterns = [
        [/^open access$/i, /^to cite this article\b/i, /^view the article online\b/i],
        [/^research article\s*\|/i, /^articles you may be interested in$/i],
        [/^citation:.*\bdoi:\s*10\.1063\//i, /^articles you may be interested in\b/i],
        [/^this copy is for your personal, non-commercial use only\.$/i, /permission to repu/i, /www\.sciencemag\.org/i]
      ];
      return patterns.some(group => group.every(pattern => lines.some(line => pattern.test(line))));
    }

    static publisherCoverBlockIDs(raw) {
      const first = raw?.pages?.[0]?.blocks || [];
      return new Set(raw?.pages?.length > 1
        && this.isPublisherCover(first.map(block => block.text?.trim() || ""))
        ? first.map(block => block.id) : []);
    }

    static bibliographyHeading(text) {
      const heading = String(text || "").trim().replace(/^(?:\d+(?:\.\d+)*[.)]?\s+)|[：:]$/g, "");
      if (/^(?:references|bibliography|literature cited|参考文献)$/i.test(heading)) return "start";
      if (/^(?:supporting information|supplement(?:ary|al)? (?:materials?|information)|appendix\b|acknowledg|附录|补充材料|致谢)/i.test(heading)) return "end";
      return "";
    }

    static bibliographyBlockIDs(raw) {
      const ids = new Set();
      let inBibliography = false;
      for (const page of raw?.pages || []) {
        for (const block of page.blocks) {
          const heading = block.role === "heading" ? this.bibliographyHeading(block.text) : "";
          if (heading === "start") {
            inBibliography = true;
            continue;
          }
          if (heading === "end") {
            inBibliography = false;
          }
          if (inBibliography && block.role === "paragraph") ids.add(block.id);
        }
      }
      return ids;
    }

    static withoutBibliographyContext(markdown) {
      let inBibliography = false;
      const lines = markdown.split("\n");
      const secondPage = lines.findIndex(line => /^【第\s*2\s*页/.test(line));
      const body = secondPage > 0 && this.isPublisherCover(lines.slice(0, secondPage)
        .map(line => line.trim().replace(/^#{1,6}\s+/, "")))
        ? lines.slice(secondPage) : lines;
      return body.filter(line => {
        const heading = line.match(/^#{1,6}\s+(.+?)\s*$/);
        const section = heading ? this.bibliographyHeading(heading[1]) : "";
        if (section === "start") {
          inBibliography = true;
          return true;
        }
        if (section === "end") inBibliography = false;
        return !inBibliography;
      }).join("\n");
    }

    static machineTranslationInput(record) {
      return { ...record, text: record.text.replace(/\[v\d+\]/g, "`$&`") };
    }

    static machineTranslationOutput(text) {
      return String(text).replace(/`(\[v\d+\])`/g, "$1");
    }

    static toParsedDocument(rawResult, options = {}) {
      const pages = Array.isArray(rawResult?.pages) ? rawResult.pages : [];
      if (!pages.length) {
        throw new Error("BabelDoc 解析结果缺少有效页面");
      }
      const model = String(options.model || rawResult.model || DEFAULT_MODEL);
      const seenIDs = new Set();
      const bibliography = BabelDocAdapter.bibliographyBlockIDs(rawResult);
      const cover = BabelDocAdapter.publisherCoverBlockIDs(rawResult);

      const normalizedPages = pages.map((page, pageIndex) => {
        const width = Math.max(1, Number(page?.width || page?.page_size?.[0] || 595));
        const height = Math.max(1, Number(page?.height || page?.page_size?.[1] || 842));
        const rawBlocks = Array.isArray(page?.blocks) ? page.blocks : [];
        const blocks = [];

        rawBlocks.forEach((rawBlock, index) => {
          const bbox = normalizeBBox(rawBlock?.bbox);
          if (!bbox) return;
          const spec = bibliography.has(rawBlock.id)
            ? { role: "reference", type: "ref_text", semanticRole: "reference", translatable: false, text: String(rawBlock.text || "") }
            : mapBlockSpec(rawBlock);
          if (!spec) return;
          if ((spec.role === "figure" || spec.role === "formula") && !spec.asset) return;
          if (!spec.asset && !spec.text.trim()) return;

          let id = String(rawBlock?.id || `p${String(pageIndex + 1).padStart(3, "0")}-b${String(index + 1).padStart(4, "0")}`);
          while (seenIDs.has(id)) id = `${id}-dup`;
          seenIDs.add(id);

          const sequence = Number.isFinite(Number(rawBlock?.sequence))
            ? Number(rawBlock.sequence)
            : (Number.isFinite(Number(rawBlock?.order)) ? Number(rawBlock.order) : index);

          const normalized = {
            id,
            role: spec.role,
            type: spec.type,
            bbox,
            text: spec.text,
            translatable: spec.translatable && !rawBlock.fragmentOf && !cover.has(id)
              && BabelDocAdapter.hasTranslationText(rawBlock.requestText ?? spec.text),
            sequence,
            source: {
              provider: "babeldoc",
              label: String(rawBlock?.sourceLabel || rawBlock?.source?.label || "")
            }
          };
          if (spec.asset) normalized.asset = spec.asset;
          if (spec.role === "formula" && rawBlock.equationNumber) normalized.equationNumber = rawBlock.equationNumber;
          if (spec.type === "table_caption" && rawBlock.referenceBox) normalized.referenceBox = normalizeBBox(rawBlock.referenceBox);
          if (spec.semanticRole) normalized.semanticRole = spec.semanticRole;
          if (spec.role === "figure" && Array.isArray(rawBlock.figureLabels)) {
            const labels = rawBlock.figureLabels.flatMap(label => {
              const bbox = normalizeBBox(label?.bbox);
              return bbox && bbox.every(v => v >= 0 && v <= 1) && typeof label.text === "string" && label.text.trim()
                ? [{ bbox, text: label.text.trim() }] : [];
            });
            if (labels.length) normalized.figureLabels = labels;
          }
          if (spec.text) {
            // 行框只用于排版，段落文本还可能包含行外的公式和字符。
            const lineBoxes = Array.isArray(rawBlock.lines)
              ? rawBlock.lines.map(line => normalizeBBox(line?.bbox)).filter(Boolean) : [];
            if (lineBoxes.length) normalized.sourceLineBoxes = lineBoxes;
            const size = rawBlock.style?.fontSize;
            if (Number.isFinite(size) && size > 0) normalized.sourceFontSize = size;
          }
          blocks.push(normalized);
        });

        blocks.sort((a, b) => a.sequence - b.sequence || a.id.localeCompare(b.id));
        return {
          pageIdx: pageIndex,
          pageNumber: Number(page?.pageNumber || pageIndex + 1),
          width,
          height,
          blocks
        };
      });

      const doc = {
        schema: SCHEMA,
        version: 1,
        provider: "babeldoc",
        model,
        apiProtocol: "local-babeldoc-v1",
        source: {
          fileName: String(options.fileName || rawResult?.source?.fileName || ""),
          pageCount: normalizedPages.length
        },
        meta: {
          parseProvider: "babeldoc",
          model,
          babeldocVersion: String(rawResult?.babeldocVersion || "0.6.2"),
          layoutModel: String(rawResult?.layoutModel || "doclayout_yolo_docstructbench_imgsz1024"),
          scannedPages: rawResult?.scannedPages || [],
          capabilities: { ...BABELDOC_CAPABILITIES }
        },
        pages: normalizedPages
      };
      return doc;
    }
  }

  class BabelDocService {
    static defaultModel = DEFAULT_MODEL;
    static nativeRenderVersion = 9;
    constructor(storage, deps = {}) {
      this.storage = storage;
      this.deps = deps;
    }

    runtimePlatform() {
      const descriptor = LitMTrans.Agent.PlatformDescriptor;
      const platform = descriptor.detect({ os: this.deps.os, arch: this.deps.arch });
      // Zotero 的 GNU/Linux 构建可能只在 XPCOM ABI 中记录 gcc3。
      return platform.os === "linux" && platform.abi === "unknown"
        ? descriptor.forTarget(`linux-${platform.arch}-gnu`) : platform;
    }

    platformSupported() {
      return Boolean(this.storage.getBabelDocConfig().offline?.runtimes?.[this.runtimePlatform().target]);
    }

    async getStatus(customDir = "") {
      const base = await this.storage.getBabelDocStatus(customDir, this.runtimePlatform().target, RUNTIME_VERSION);
      return {
        ...base,
        platformSupported: this.platformSupported(),
        model: DEFAULT_MODEL
      };
    }

    async ensureInstalled(emit, signal) {
      if (!this.platformSupported()) {
        throw new Error("当前系统没有可用的BabelDoc本地运行时，请改用MinerU或PaddleOCR");
      }
      U.throwIfAborted(signal);
      if (this.installation) {
        try {
          return await this.installation;
        } catch (error) {
          const previous = await this.getStatus();
          if (previous.ready) return previous;
          throw error;
        }
      }
      const status = await this.getStatus();
      return status.ready ? status : this.installPackage({}, emit, signal);
    }

    async withRuntime(emit, signal, task) {
      await this.ensureInstalled(emit, signal);
      if (this.installation) await this.ensureInstalled(emit, signal);
      U.throwIfAborted(signal);
      const release = this.storage.beginActivity?.();
      const job = this.getStatus().then(task);
      (this.runtimeJobs ||= new Set()).add(job);
      try {
        return await job;
      } finally {
        this.runtimeJobs.delete(job);
        release?.();
      }
    }

    setInstallDir(dir = "") {
      const cleaned = String(dir || "").trim();
      const defaultDir = this.storage.defaultBabelDocParserDir?.() || "";
      U.setPref("babelDocParserDir", cleaned && cleaned !== defaultDir ? cleaned : "");
      return this.storage.babelDocParserDir();
    }

    async spawnCommand(command, args, options = {}) {
      if (typeof this.deps.spawn === "function") {
        return this.deps.spawn(command, args, options);
      }
      if (typeof ChromeUtils === "undefined" || !ChromeUtils.importESModule) {
        throw new Error("当前运行环境不支持启动本地解析子进程");
      }
      const { Subprocess } = ChromeUtils.importESModule("resource://gre/modules/Subprocess.sys.mjs");
      const signal = options.signal || null;
      U.throwIfAborted(signal);

      const proc = await Subprocess.call({
        command,
        arguments: args,
        workdir: options.cwd || undefined,
        environment: { TMPDIR: this.storage.tempRoot, TEMP: this.storage.tempRoot, TMP: this.storage.tempRoot, ...options.environment },
        environmentAppend: true,
        stdout: "pipe",
        stderr: "pipe"
      });

      const onAbort = () => {
        try { proc.kill(); } catch (_) {}
      };
      signal?.addEventListener?.("abort", onAbort, { once: true });
      if (signal?.aborted) onAbort();

      const readAll = async pipe => {
        if (!pipe) return "";
        const chunks = [];
        try {
          while (true) {
            const chunk = await pipe.readString();
            if (!chunk) break;
            chunks.push(chunk);
          }
        } catch (_) {}
        return chunks.join("");
      };

      try {
        const [stdout, stderr, waitResult] = await Promise.all([
          readAll(proc.stdout),
          readAll(proc.stderr),
          proc.wait()
        ]);
        U.throwIfAborted(signal);
        return {
          exitCode: Number(waitResult?.exitCode ?? waitResult ?? 0),
          stdout,
          stderr
        };
      } finally {
        signal?.removeEventListener?.("abort", onAbort);
      }
    }

    nativePDFDirectory(meta, translations) {
      if (!meta?.complete || !Object.keys(translations || {}).length) return "";
      const version = U.hashString(JSON.stringify([meta.sourceFingerprint, meta.targetLanguage, translations,
        ...(meta.nativeMedia ? [meta.nativeMedia, meta.nativeTables] : []),
        ...(meta.nativeRenderVersion ? [meta.nativeRenderVersion] : [])]));
      return `layout-translation/babeldoc-v1-${version}`;
    }

    async loadNativePDF(documentID, meta, translations) {
      const relative = this.nativePDFDirectory(meta, translations);
      if (!relative) return null;
      const native = await this.loadNativeArtifact(documentID, relative.split("/").pop());
      if (!native) return null;
      const summary = await this.storage.readJSON(joinPath(native.root, "native-result.json"), {});
      if (summary.scanOverlayVersion === SCAN_OVERLAY_VERSION) return native;
      const key = `${documentID}:${native.revision}`;
      this.scanCompatibilityJobs ||= new Map();
      if (!this.scanCompatibilityJobs.has(key)) {
        const job = this.adaptScannedNativePDF(documentID, native, meta, translations)
          .catch(() => native).finally(() => this.scanCompatibilityJobs.delete(key));
        this.scanCompatibilityJobs.set(key, job);
      }
      return this.scanCompatibilityJobs.get(key);
    }

    nativeTranslationPages(raw, meta, translations) {
      const bibliography = BabelDocAdapter.bibliographyBlockIDs(raw);
      const cover = BabelDocAdapter.publisherCoverBlockIDs(raw);
      return raw.pages.map(page => ({ pageIdx: page.pageIdx,
        fragments: page.blocks.filter(block => block.fragmentOf && translations[block.fragmentOf])
          .map(({ id, fragmentOf, bbox, text }) => ({ id, fragmentOf, bbox, text })),
        blocks: page.blocks
          .filter(block => !bibliography.has(block.id) && !cover.has(block.id) && !block.fragmentOf && (meta.nativeTables !== false || block.role !== "table_text")
            && block.text && typeof translations[block.id] === "string" && translations[block.id].trim())
          .map(block => ({ id: block.id, text: block.text, bbox: block.bbox, role: block.role, order: block.order,
            lines: block.role === "paragraph" ? block.lines?.map(line => line.bbox) : undefined,
            table: block.role === "table_text", translation: translations[block.id] })) }));
    }

    async adaptScannedNativePDF(documentID, native, meta, translations) {
      const revision = `babeldoc-v1-${U.hashString(`scan-overlay-v${SCAN_OVERLAY_VERSION}:${native.revision}`)}`;
      const output = this.storage.path(documentID, "layout-translation", revision);
      const cached = await this.storage.readJSON(joinPath(output, "native-result.json"), null);
      if (cached?.scanOverlayVersion === SCAN_OVERLAY_VERSION) return cached.scanOverlays ? await this.loadNativeArtifact(documentID, revision) || native : native;
      const status = await this.getStatus();
      if (!status.ready) return native;
      const raw = await BabelDocAdapter.readRawResult(this.storage, documentID);
      if (!raw?.pages?.length) return native;
      const staging = this.storage.temporaryDir("babeldoc-scan");
      await this.storage.ensureDir(staging);
      try {
        const input = joinPath(staging, "translations.json");
        const worker = joinPath(staging, "babeldoc-worker.py");
        await this.storage.writeJSON(input, { pages: this.nativeTranslationPages(raw, meta, translations) });
        await this.storage.writeText(worker, await Zotero.File.getContentsFromURLAsync("chrome://litmtrans/content/src/babeldoc-worker.py", { successCodes: [0, 200] }));
        const result = await this.spawnCommand(status.pythonPath, ["-I", "-B", worker, "--repair-native", native.root,
          "--native-translation", input, "--output-dir", staging, "--assets-dir", status.assetsDir], { cwd: status.dir });
        if (result.exitCode !== 0) return native;
        const summary = await this.storage.readJSON(joinPath(staging, "native-result.json"), null);
        if (summary?.scanOverlayVersion !== SCAN_OVERLAY_VERSION) return native;
        if (summary.scanOverlays && await this.storage.exists(joinPath(native.root, "figures"))) {
          await this.storage.copyTree(joinPath(native.root, "figures"), joinPath(staging, "figures"));
        }
        await this.storage.remove(input, false);
        await this.storage.remove(worker, false);
        await this.moveDirectory(staging, output);
        return summary.scanOverlays ? await this.loadNativeArtifact(documentID, revision) || native : native;
      } finally {
        await this.storage.remove(staging, true).catch(() => {});
      }
    }

    async loadNativeArtifact(documentID, version) {
      if (!/^babeldoc-v1-[a-z0-9]+$/.test(version || "")) return null;
      const relative = `layout-translation/${version}`;
      const root = this.storage.path(documentID, ...relative.split("/"));
      const result = await this.storage.readJSON(joinPath(root, "native-result.json"), null);
      const pageCount = Number(result?.pageCount || result?.pages?.length || 0);
      if (!result?.ok || !pageCount || !await this.storage.exists(joinPath(root, "translated.pdf"))) return null;
      return {
        root,
        pageCount,
        revision: version,
        url: this.storage.resourceURL(documentID, `${relative}/translated.pdf`),
        figureURLs: Object.fromEntries(Object.entries(result.figures || {}).map(([id, path]) =>
          [id, this.storage.resourceURL(documentID, `${relative}/${path}`)]))
      };
    }

    async renderNativePDF(context, meta, translations, emit, signal, figures = []) {
      const relative = this.nativePDFDirectory(meta, translations);
      if (!relative || await this.loadNativePDF(context.documentID, meta, translations)) return;
      return this.withRuntime(emit, signal, status =>
        this.renderWithRuntime(status, relative, context, meta, translations, emit, signal, figures));
    }

    async renderWithRuntime(status, relative, context, meta, translations, emit, signal, figures) {
      const raw = await BabelDocAdapter.readRawResult(this.storage, context.documentID);
      if (!raw?.pages?.length) throw new Error("缺少 BabelDOC 原始版面数据");
      const languages = { 简体中文: "zh-CN", 繁体中文: "zh-TW", 英文: "en", 日文: "ja", 韩文: "ko",
        德文: "de", 法文: "fr", 西班牙文: "es", 意大利文: "it", 葡萄牙文: "pt", 俄文: "ru" };
      const targetLanguage = languages[U.normalizeLanguageName(meta.targetLanguage)] || meta.targetLanguage;
      const pages = this.nativeTranslationPages(raw, meta, translations);
      const output = this.storage.path(context.documentID, ...relative.split("/"));
      const staging = this.storage.temporaryDir("babeldoc");
      await this.storage.ensureDir(staging);
      try {
        emit?.({ type: "status", phase: "babeldoc-native-layout", message: "BabelDOC 正在排版并生成 PDF…" });
        const inputPath = joinPath(staging, "translations.json");
        const workerPath = joinPath(staging, "babeldoc-worker.py");
        const worker = await Zotero.File.getContentsFromURLAsync("chrome://litmtrans/content/src/babeldoc-worker.py", { successCodes: [0, 200] });
        await this.storage.writeText(workerPath, worker);
        const baseCache = raw.pages.some(page => page.blocks.some(block => block.role === "table_text" || block.role === "figure"))
          ? this.storage.path(context.documentID, "layout-translation", "babeldoc-body.zip") : null;
        const pageLayouts = this.storage.path(context.documentID, "parser-source", "babeldoc", "page-layouts.json");
        await this.storage.writeJSON(inputPath, { pages, figures, targetLanguage, baseCache, pageLayouts, renderVersion: meta.nativeRenderVersion });
        const result = await this.spawnCommand(status.pythonPath, ["-I", "-B", workerPath, "--input", context.filePath,
          "--output-dir", staging, "--assets-dir", status.assetsDir, "--native-translation", inputPath], { cwd: status.dir, signal });
        U.throwIfAborted(signal);
        if (result.exitCode !== 0) {
          const lastLine = String(result.stderr || result.stdout || "").trim().split(/\r?\n/).pop();
          let failure;
          try { failure = JSON.parse(lastLine); } catch (_) {}
          throw new Error(failure?.error || "BabelDOC 排版失败，已保留译文");
        }
        await this.storage.remove(inputPath, false);
        await this.storage.remove(workerPath, false);
        await this.moveDirectory(staging, output);
        const summary = await this.storage.readJSON(joinPath(output, "native-result.json"), null);
        if (summary?.missingBlocks?.length) {
          emit?.({ type: "warning", message: `${summary.missingBlocks.length}个译文块未能安全回填，相关位置已保留原文。` });
        }
      } finally {
        await this.storage.remove(staging, true).catch(() => {});
      }
    }

    async verifyRuntime({ dir, pythonPath, workerPath, assetsDir }, signal = null) {
      for (const required of [pythonPath, workerPath, joinPath(assetsDir, "models", "doclayout_yolo_docstructbench_imgsz1024.onnx")]) {
        if (!await this.storage.exists(required)) {
          throw new Error(`解析包文件不完整，缺少：${fileNameOf(required)}`);
        }
      }
      const result = await this.spawnCommand(pythonPath, ["-I", "-B", workerPath, "--check", "--assets-dir", assetsDir], {
        cwd: dir,
        signal
      });
      if (result.exitCode !== 0) {
        throw new Error(`本地解析环境自检失败（退出码 ${result.exitCode}）：${String(result.stderr || result.stdout || "").trim()}`);
      }
      const lines = String(result.stdout || "").trim().split(/\r?\n/).filter(Boolean);
      const lastLine = lines[lines.length - 1] || "";
      let parsed;
      try { parsed = JSON.parse(lastLine); } catch (_) {}
      if (!parsed?.ok || parsed.babeldocVersion !== RUNTIME_VERSION) {
        throw new Error(`本地解析环境未就绪：${lastLine || result.stderr || "未知响应"}`);
      }
      return parsed;
    }

    async sha256File(filePath) {
      if (typeof this.deps.sha256File === "function") {
        return String(await this.deps.sha256File(filePath)).trim().toLowerCase();
      }
      if (typeof Cc !== "undefined" && typeof Ci !== "undefined" && Cc["@mozilla.org/security/hash;1"]) {
        const file = createNSFile(filePath);
        const fstream = Cc["@mozilla.org/network/file-input-stream;1"].createInstance(Ci.nsIFileInputStream);
        fstream.init(file, 0x01, 0o444, 0);
        const hasher = Cc["@mozilla.org/security/hash;1"].createInstance(Ci.nsICryptoHash);
        try {
          hasher.init(Ci.nsICryptoHash.SHA256);
          hasher.updateFromStream(fstream, -1);
          const binary = hasher.finish(false);
          let hex = "";
          for (let i = 0; i < binary.length; i++) {
            hex += binary.charCodeAt(i).toString(16).padStart(2, "0");
          }
          return hex;
        } finally {
          try { fstream.close(); } catch (_) {}
        }
      }
      if (typeof this.storage.readBytes === "function") {
        const bytes = await this.storage.readBytes(filePath);
        return U.sha256Bytes(bytes);
      }
      throw new Error("无法校验安装包 SHA-256");
    }

    watchGitCodeSpeed(githubURL, total, loaded, switchSource) {
      const threshold = 500 * 1024;
      const sample = 1024 * 1024;
      let lastTime = Date.now(), lastBytes = loaded(), slowSeconds = 0;
      let probe;
      const timer = setInterval(async () => {
        const now = Date.now(), bytes = loaded();
        const seconds = (now - lastTime) / 1000;
        const speed = (bytes - lastBytes) / seconds;
        lastTime = now;
        lastBytes = bytes;
        slowSeconds = speed < threshold ? slowSeconds + seconds : 0;
        if (slowSeconds < 15 || total - bytes <= sample) return;

        // 每个包只测速一次，测速期间GitCode继续写入。
        clearInterval(timer);
        probe = U.newAbortController();
        const timeout = setTimeout(() => probe.abort(), 6000);
        try {
          const response = await fetch(githubURL, {
            signal: probe.signal, headers: { Range: `bytes=${bytes}-${bytes + sample - 1}` }
          });
          if (response.status !== 206 || response.headers.get("content-range") !== `bytes ${bytes}-${bytes + sample - 1}/${total}`) return;
          if ((await response.arrayBuffer()).byteLength !== sample || probe.signal.aborted) return;
          const elapsed = Math.max(1, Date.now() - now) / 1000;
          const currentSpeed = (loaded() - bytes) / elapsed;
          if (currentSpeed < threshold && sample / elapsed >= 1.5 * Math.max(speed, currentSpeed)) switchSource();
        } catch (_) {
          // 探测失败不影响原下载。
        } finally {
          clearTimeout(timeout);
          probe.abort();
        }
      }, 5000);
      return () => {
        clearInterval(timer);
        probe?.abort();
      };
    }

    async downloadToFile(urls, destPath, { expectedSize = 0, emit = null, signal = null, resume = false } = {}) {
      if (typeof this.deps.downloadToFile === "function") {
        return this.deps.downloadToFile(urls, destPath, { expectedSize, emit, signal, resume });
      }
      const candidates = (Array.isArray(urls) ? urls : [urls]).map(u => String(u || "").trim()).filter(Boolean);
      if (!candidates.length) throw new Error("未配置有效的解析包下载地址");

      let lastError = null;
      let switching = false;
      for (const [index, url] of candidates.entries()) {
        U.throwIfAborted(signal);
        try {
          emit?.({ type: "status", phase: "babeldoc-install", progress: 2, message: "正在连接下载通道..." });
          const offset = resume ? (await this.storage.stat(destPath))?.size || 0 : 0;
          const response = await fetch(url, offset ? { signal, headers: { Range: `bytes=${offset}-` } } : { signal });
          if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}`);
          if (switching && index === 1 && offset && response.status !== 206) {
            await response.body?.cancel();
            throw new Error("镜像未支持断点续传");
          }
          const append = offset > 0 && response.status === 206;
          if (resume && response.status === 206 && (!append
            || response.headers.get("content-range") !== `bytes ${offset}-${expectedSize - 1}/${expectedSize}`)) {
            await response.body?.cancel();
            throw new Error("解析包下载的断点位置不匹配");
          }

          const headerLength = Number(response.headers?.get?.("content-length") || 0);
          const totalBytes = resume ? expectedSize : headerLength || Number(expectedSize || 0);
          const canStreamNative = Boolean(
            response.body?.getReader
            && typeof Cc !== "undefined" && typeof Ci !== "undefined"
            && Cc["@mozilla.org/network/file-output-stream;1"]
            && Cc["@mozilla.org/binaryoutputstream;1"]
          );

          await this.storage.ensureDir(parentDirOf(destPath));
          let loadedBytes = append ? offset : 0;

          if (canStreamNative) {
            const reader = response.body.getReader();
            const file = createNSFile(destPath);
            const fos = Cc["@mozilla.org/network/file-output-stream;1"].createInstance(Ci.nsIFileOutputStream);
            fos.init(file, 0x02 | 0x08 | (append ? 0x10 : 0x20), 0o644, 0);
            const bos = Cc["@mozilla.org/binaryoutputstream;1"].createInstance(Ci.nsIBinaryOutputStream);
            bos.setOutputStream(fos);
            let lastReportAt = 0;
            const stopWatching = resume && index === 0 && url.startsWith(PACKAGE_SOURCES[0]) && candidates[1]?.startsWith(PACKAGE_SOURCES[1])
              ? this.watchGitCodeSpeed(candidates[1], totalBytes, () => loadedBytes, () => {
                switching = true;
                candidates.push(url); // 镜像续传失败时回到GitCode。
                void reader.cancel().catch(() => {});
              }) : null;
            try {
              while (true) {
                U.throwIfAborted(signal);
                const { done, value } = await reader.read();
                if (done) break;
                const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
                if (chunk.byteLength) {
                  bos.writeByteArray(chunk, chunk.byteLength);
                  loadedBytes += chunk.byteLength;
                }
                const now = Date.now();
                if (now - lastReportAt >= 250) {
                  lastReportAt = now;
                  const pct = totalBytes > 0 ? Math.min(78, Math.max(3, Math.round(loadedBytes * 78 / totalBytes))) : 25;
                  emit?.({
                    type: "status",
                    phase: "babeldoc-install",
                    progress: pct,
                    loadedBytes,
                    totalBytes,
                    message: totalBytes > 0
                      ? `正在下载解析包 (${(loadedBytes / 1048576).toFixed(1)} / ${(totalBytes / 1048576).toFixed(1)} MB)`
                      : `正在下载解析包 (${(loadedBytes / 1048576).toFixed(1)} MB)`
                  });
                }
              }
            } finally {
              stopWatching?.();
              try { bos.close(); } catch (_) {}
              try { fos.close(); } catch (_) {}
            }
            if (switching && index === 0 && loadedBytes < expectedSize) continue;
          } else {
            const buf = new Uint8Array(await response.arrayBuffer());
            loadedBytes = buf.byteLength;
            if (append) {
              await IOUtils.write(destPath, buf, { mode: "append" });
              loadedBytes += offset;
            } else if (typeof this.storage.writeBytes === "function") {
              await this.storage.writeBytes(destPath, buf);
            } else {
              await IOUtils.write(destPath, buf);
            }
            emit?.({
              type: "status",
              phase: "babeldoc-install",
              progress: 78,
              loadedBytes,
              totalBytes: totalBytes || loadedBytes,
              message: `下载完成 (${(loadedBytes / 1048576).toFixed(1)} MB)`
            });
          }
          if (resume && loadedBytes !== expectedSize) {
            if (loadedBytes > expectedSize) await this.storage.remove(destPath, false);
            throw new Error("解析包下载大小不匹配");
          }
          return loadedBytes;
        } catch (error) {
          if (!resume) await this.storage.removeFile?.(destPath).catch(() => {});
          U.throwIfAborted(signal);
          lastError = error;
        }
      }
      throw new Error(`解析包下载失败（${lastError?.message || "下载源不可用"}），请检查网络后重试`);
    }

    async downloadOfflineArchive(asset, cache, emit, signal) {
      U.throwIfAborted(signal);
      const cached = joinPath(cache, `${asset.sha256}.zip`);
      const size = (await this.storage.stat(cached))?.size || 0;
      if (size > asset.size) await this.storage.remove(cached, false);
      if (size !== asset.size) {
        const primary = PACKAGE_SOURCES.find(base => asset.url.startsWith(base));
        const urls = primary ? PACKAGE_SOURCES.map(base => base + asset.url.slice(primary.length)) : [asset.url];
        await this.downloadToFile(urls, cached, { expectedSize: asset.size, emit, signal, resume: true });
      }
      if (await this.sha256File(cached) !== asset.sha256) {
        await this.storage.remove(cached, false);
        throw new Error("解析包SHA-256校验失败，请重试下载");
      }
      return cached;
    }

    async extractZipSafe(zipFilePath, destDir) {
      if (typeof this.deps.extractZip === "function") {
        return this.deps.extractZip(zipFilePath, destDir);
      }
      if (typeof Cc === "undefined" || typeof Ci === "undefined" || !Cc["@mozilla.org/libjar/zip-reader;1"]) {
        throw new Error("当前运行环境缺少 ZIP 解压组件");
      }
      const reader = Cc["@mozilla.org/libjar/zip-reader;1"].createInstance(Ci.nsIZipReader);
      const archiveFile = createNSFile(zipFilePath);
      reader.open(archiveFile);
      try {
        await this.storage.ensureDir(destDir);
        const ensuredDirs = new Set([destDir]);
        const enumerator = reader.findEntries(null);
        let extractedCount = 0;
        while (enumerator.hasMore()) {
          const entryName = enumerator.getNext();
          const entry = reader.getEntry(entryName);
          if (!entry || entry.isDirectory || String(entryName).endsWith("/")) continue;
          const segments = safeRelativeZipEntry(entryName);
          if (!segments.length) continue;
          const outPath = joinPath(destDir, ...segments);
          const parent = parentDirOf(outPath);
          if (parent && !ensuredDirs.has(parent)) {
            await this.storage.ensureDir(parent);
            ensuredDirs.add(parent);
          }
          if (outPath.length >= 260) {
            // nsIZipReader.extract 无法创建超出 Windows MAX_PATH 的目标文件。
            const input = Cc["@mozilla.org/binaryinputstream;1"].createInstance(Ci.nsIBinaryInputStream);
            input.setInputStream(reader.getInputStream(entryName));
            try {
              await this.storage.writeBytes(outPath, new Uint8Array(input.readByteArray(entry.realSize)));
            } finally {
              input.close();
            }
          } else {
            try {
              const output = createNSFile(outPath);
              reader.extract(entryName, output);
              if (global.Services?.appinfo?.OS === "WINNT") output.permissions = 0o644;
            } catch (error) {
              throw new Error(`无法解压解析包文件 ${entryName}: ${error?.message || error}`);
            }
          }
          if (++extractedCount % 500 === 0) {
            await new Promise(resolve => setTimeout(resolve, 0));
          }
        }
      } finally {
        try { reader.close(); } catch (_) {}
      }
    }

    async moveDirectory(srcDir, dstDir) {
      if (typeof this.deps.moveDir === "function") {
        return this.deps.moveDir(srcDir, dstDir);
      }
      if (typeof IOUtils !== "undefined" && typeof IOUtils.move === "function") {
        await IOUtils.move(srcDir, dstDir);
        return;
      }
      if (typeof this.storage.copyTree === "function") {
        await this.storage.copyTree(srcDir, dstDir);
        await this.storage.remove(srcDir, true);
        return;
      }
      throw new Error("无法移动解析包目录");
    }

    async isPackageDir(dir) {
      const manifest = await this.storage.readJSON(joinPath(dir, "package-manifest.json"), null);
      return LitMTrans.Storage.isBabelDocPackageManifest(manifest);
    }

    async resolveInstallDir(selected) {
      const dir = String(selected || "").trim();
      if (!dir || !parentDirOf(dir) || /^[A-Za-z]:[\\/]?$/.test(dir)) {
        throw new Error("请选择有效的本地解析包保存目录");
      }
      if (!await this.storage.exists(dir) || await this.isPackageDir(dir)) return dir;
      const child = joinPath(dir, "babeldoc-parser");
      if (await this.storage.exists(child) && !await this.isPackageDir(child)) {
        throw new Error("所选目录中的 babeldoc-parser 已被其他文件占用，请选择其他保存目录");
      }
      return child;
    }

    async installPackage(options = {}, emit = null, signal = null) {
      if (this.installation) return this.installation;
      const release = this.storage.beginActivity?.();
      this.installation = this.installPackageFiles(options, emit, signal);
      try {
        return await this.installation;
      } finally {
        this.installation = null;
        release?.();
      }
    }

    async installPackageFiles(options, emit, signal) {
      U.throwIfAborted(signal);
      const config = this.storage.getBabelDocConfig();
      const runtimePackage = config.offline?.runtimes?.[this.runtimePlatform().target];
      if (!runtimePackage) throw new Error("下载通道尚未提供当前平台的BabelDoc运行时");
      const report = (label, start, end) => event => emit?.({
        ...event, progress: start + Math.round(event.progress * (end - start) / 100),
        message: `${label}：${event.message}`
      });
      const assetsProgress = report("资源包（1/2）", 0, 50);
      const runtimeProgress = report("运行包（2/2）", 50, 100);
      let targetDir = await this.resolveInstallDir(options.targetDir || this.storage.babelDocParserDir());

      const parentDir = parentDirOf(targetDir);
      if (!parentDir) throw new Error("无法解析目标安装目录的父路径");
      await this.storage.ensureDir(parentDir);

      const suffix = U.randomID("").replace(/[^A-Za-z0-9]/g, "").slice(0, 12);
      const tempZipPath = options.zipPath ? "" : joinPath(parentDir, `.babeldoc-pkg-${suffix}.zip`);
      let archivePath = options.zipPath ? String(options.zipPath).trim() : tempZipPath;
      const stagingDir = joinPath(parentDir, `.bd-${suffix}`);
      const backupDir = joinPath(parentDir, `.babeldoc-backup-${suffix}`);
      const cache = joinPath(parentDir, ".babeldoc-downloads", config.sha256);
      const expectedSha = String(options.expectedSha256 || config.sha256).trim().toLowerCase();
      const resumeAssets = !options.zipPath && !options.url && !options.urls && expectedSha === config.sha256;
      let movedBackup = false;

      try {
        if (resumeAssets) {
          archivePath = await this.downloadOfflineArchive({
            url: config.downloadURLs?.[0] || config.urls[0], size: config.size, sha256: config.sha256
          }, cache, assetsProgress, signal);
        } else if (!options.zipPath) {
          const urls = options.urls || (options.url ? [options.url] : config.downloadURLs);
          await this.downloadToFile(urls, archivePath, {
            expectedSize: options.expectedSize ?? config.size,
            emit: assetsProgress,
            signal
          });
        } else if (!await this.storage.exists(archivePath)) {
          throw new Error("指定的本地解析包压缩文件不存在");
        }

        if (!resumeAssets) {
          emit?.({ type: "status", phase: "babeldoc-install", progress: 41, message: "正在校验解析包完整性 (SHA-256)..." });
          if (await this.sha256File(archivePath) !== expectedSha) {
            throw new Error("解析包 SHA-256 校验失败，文件可能已损坏或版本不匹配");
          }
        }

        U.throwIfAborted(signal);
        emit?.({ type: "status", phase: "babeldoc-install", progress: 43, message: "正在解压解析包到目标目录..." });
        await this.extractZipSafe(archivePath, stagingDir);

        const pkgManifest = await this.storage.readJSON(joinPath(stagingDir, "package-manifest.json"), null);
        if (!LitMTrans.Storage.isBabelDocPackageManifest(pkgManifest) || pkgManifest.arch !== "any") {
          throw new Error("压缩包不是有效的 LitMTrans BabelDoc 本地解析包");
        }
        const downloadedRuntime = await this.downloadOfflineArchive(runtimePackage, cache, runtimeProgress, signal);
        U.throwIfAborted(signal);
        emit?.({ type: "status", phase: "babeldoc-install", progress: 90, message: "正在解压BabelDoc运行包..." });
        await this.extractZipSafe(downloadedRuntime, stagingDir);
        const staged = await this.getStatus(stagingDir);
        if (!staged.ready) throw new Error(`解析包文件不完整，缺少${staged.missingFiles.join("、")}`);
        if (this.runtimePlatform().os !== "windows" && typeof Cc !== "undefined") {
          createNSFile(staged.pythonPath).permissions = 0o755;
        }

        if (!options.skipVerify) {
          emit?.({ type: "status", phase: "babeldoc-install", progress: 93, message: "正在校验本地 Python 与版面模型..." });
          await this.verifyRuntime(staged, signal);
        }

        if (this.runtimeJobs?.size) await Promise.allSettled([...this.runtimeJobs]);
        U.throwIfAborted(signal);
        emit?.({ type: "status", phase: "babeldoc-install", progress: 97, message: "正在切换并激活解析目录..." });
        if (await this.storage.exists(targetDir)) {
          if (!await this.isPackageDir(targetDir)) throw new Error("本地解析包的安装目录已被其他文件占用");
          await this.moveDirectory(targetDir, backupDir);
          movedBackup = true;
        }
        try {
          await this.moveDirectory(stagingDir, targetDir);
        } catch (swapError) {
          // 首装时失效的目录链接也会占用默认路径，保留原路径并复用已自检的文件。
          if (!movedBackup && !options.targetDir && targetDir === this.storage.defaultBabelDocParserDir()
            && swapError.name === "NoModificationAllowedError") {
            targetDir = joinPath(parentDir, `babeldoc-parser-${suffix}`);
            await this.moveDirectory(stagingDir, targetDir);
          } else {
            if (movedBackup && !await this.storage.exists(targetDir)) {
              await this.moveDirectory(backupDir, targetDir).catch(() => {});
            }
            throw swapError;
          }
        }

        if (movedBackup) {
          await this.storage.remove(backupDir, true).catch(() => {});
          movedBackup = false;
        }

        if (options.persistDir !== false) {
          this.setInstallDir(targetDir);
        }

        const status = await this.getStatus(targetDir);
        await LitMTrans.Storage.babelDocDownloads(this.storage, Infinity, options.zipPath, parentDir).catch(() => {});
        emit?.({ type: "status", phase: "babeldoc-install", progress: 100, message: "BabelDoc 本地解析包安装完成" });
        return status;
      } finally {
        if (tempZipPath) await this.storage.remove(tempZipPath, false).catch(() => {});
        await this.storage.remove(stagingDir, true).catch(() => {});
        if (!movedBackup) await this.storage.remove(backupDir, true).catch(() => {});
      }
    }

    async prepare(filePath, root, options = {}, emit = null, signal = null, taskPath = "") {
      if (U.extension(filePath) !== ".pdf") {
        throw new Error("BabelDoc 本地解析仅支持带文字层的 PDF。请在设置中改用 MinerU，或先转换为带文字层的 PDF。");
      }
      return this.withRuntime(emit, signal, status =>
        this.prepareWithRuntime(status, filePath, root, options, emit, signal, taskPath));
    }

    async prepareWithRuntime(status, filePath, root, options, emit, signal, taskPath) {
      await this.storage.ensureDir(root);
      const statusFile = joinPath(root, ".babeldoc-status.json");
      const taskBase = {
        identity: String(options.sourceIdentity || ""),
        provider: "babeldoc",
        model: DEFAULT_MODEL
      };
      if (taskPath) {
        await this.storage.writeJSON(taskPath, { ...taskBase, state: "running" });
      }

      emit?.({ type: "progress", phase: "babeldoc-start", progress: 5, message: "正在启动BabelDoc 本地解析..." });

      let lastProgress = 5;
      let lastMessage = "";
      let pollTimer = null;
      const pollStatus = async () => {
        try {
          const progressData = await this.storage.readJSON(statusFile, null);
          if (!progressData || typeof progressData.progress !== "number") return;
          if (["done", "error"].includes(progressData.stage)) return;
          const pct = Math.max(lastProgress, Math.min(92, Math.round(10 + progressData.progress * 80)));
          const msg = String(progressData.message || "").trim();
          if (pct > lastProgress || (msg && msg !== lastMessage)) {
            lastProgress = pct;
            if (msg) lastMessage = msg;
            emit?.({ type: "progress", phase: "babeldoc-parse", progress: pct, message: msg || "正在本地解析文献..." });
          }
        } catch (_) {}
      };
      pollTimer = setInterval(() => { void pollStatus(); }, 400);

      try {
        const workerPath = joinPath(root, "babeldoc-worker.py");
        const worker = await Zotero.File.getContentsFromURLAsync("chrome://litmtrans/content/src/babeldoc-worker.py", { successCodes: [0, 200] });
        if (!worker?.trim()) throw new Error("插件缺少本地解析脚本，请重新安装插件");
        await this.storage.writeText(workerPath, worker);
        U.throwIfAborted(signal);
        const result = await this.spawnCommand(
          status.pythonPath,
          [
          "-I", "-B",
            workerPath,
            "--input",
            filePath,
            "--output-dir",
            root,
            "--assets-dir",
            status.assetsDir,
            "--status-file",
            statusFile
          ],
          { cwd: status.dir, signal }
        );
        if (result.exitCode !== 0) {
          const detail = String(result.stderr || result.stdout || "").trim().split(/\r?\n/).pop();
          let failure;
          try { failure = JSON.parse(detail); } catch (_) {}
          const error = new Error(failure?.error || `BabelDoc 本地解析失败（退出码 ${result.exitCode}）：${detail || "未知错误"}`);
          if (failure?.code) error.code = failure.code;
          throw error;
        }

        U.throwIfAborted(signal);
        emit?.({ type: "progress", phase: "babeldoc-finalize", progress: 95, message: "正在整理版面与图片资源..." });

        const rawResult = await this.storage.readJSON(joinPath(root, "babeldoc-result.json"), null);
        if (!rawResult || !Array.isArray(rawResult.pages)) {
          throw new Error("本地解析未生成有效的结构化输出 (babeldoc-result.json)");
        }
        if (rawResult.scannedPages?.length) {
          emit?.({ type: "warning", message: `这份 PDF 有 ${rawResult.scannedPages.length} 页扫描内容未完整提取。如需翻译或提问这些页面，请在设置中改用 MinerU 或 PaddleOCR 后重新解析。` });
        }

        const document = BabelDocAdapter.toParsedDocument(rawResult, {
          fileName: fileNameOf(filePath),
          model: DEFAULT_MODEL
        });
        const layout = P.projectLayout(document);
        const markdown = await this.storage.readText(joinPath(root, "full.cleaned.md"), "");
        const rawImageMap = await this.storage.readJSON(joinPath(root, "image-map.json"), {});
        const imageMap = Array.isArray(rawImageMap)
          ? rawImageMap
          : Object.entries(rawImageMap || {}).map(([path, info]) => ({
            ...info, path, cleanTarget: path, originalTarget: path, id: fileNameOf(path).replace(/\.[^.]+$/, "")
          }));
        const rawAssetMap = await this.storage.readJSON(joinPath(root, "asset-map.json"), {});

        await this.storage.writeJSON(joinPath(root, "parser-source", "babeldoc", "babeldoc-result.json"), rawResult);
        await this.storage.writeJSON(joinPath(root, "parsed-document.v1.json"), document);
        await this.storage.writeJSON(joinPath(root, "layout.json"), layout);
        await this.storage.writeJSON(joinPath(root, "asset-map.json"), rawAssetMap);
        await this.storage.writeJSON(joinPath(root, "image-map.json"), imageMap);
        await this.storage.writeText(joinPath(root, "full.md"), markdown);
        await this.storage.writeText(joinPath(root, "full.cleaned.md"), markdown);

        const task = { ...taskBase, state: "done" };
        if (taskPath) await this.storage.writeJSON(taskPath, task);
        return {
          markdown,
          assetMap: rawAssetMap,
          imageMap,
          document,
          task,
          model: document.model
        };
      } finally {
        if (pollTimer) clearInterval(pollTimer);
        await this.storage.removeFile?.(statusFile).catch(() => {});
      }
    }
  }

  LitMTrans.BabelDocAdapter = BabelDocAdapter;
  LitMTrans.BabelDocService = BabelDocService;
})(this);
