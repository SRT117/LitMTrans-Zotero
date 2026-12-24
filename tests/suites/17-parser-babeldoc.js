"use strict";

const http = require("http");
const { spawnSync } = require("child_process");

module.exports = function createSuite(env) {
  const {
    assert,
    MemoryStorage,
    Storage,
    BabelDocAdapter,
    BabelDocService,
    ParserModel,
    DocumentParserService,
    LayoutTranslationService,
    DocumentPipeline,
    Updater,
    Controller,
    Agent,
    U,
    context,
    nodeCrypto,
    zlib,
    crc32,
    zipU16,
    zipU32
  } = env;

  class BabelDocTestStorage extends MemoryStorage {
    constructor(root = "/litmtrans-profile") {
      super();
      this.root = root;
      this.serial = 0;
    }

    documentID(item) {
      return typeof item === "string" ? item : `${item.libraryID}-${item.key}`;
    }

    documentDir(item) {
      return this.path(this.documentID(item));
    }

    temporaryDir(label) {
      return this.path("temporary", `${label}-${++this.serial}`);
    }

    async ensureDocument(item) {
      return { id: this.documentID(item), dir: this.documentDir(item) };
    }

    async getDocumentMeta(id) {
      return this.readJSON(this.path(id, "document.json"), null);
    }

    async setDocumentMeta(id, patch) {
      await this.writeJSON(this.path(id, "document.json"), { ...(await this.getDocumentMeta(id)), ...patch });
    }

    async writeJSON(file, value) {
      await super.writeJSON(file, value);
      await super.writeText(file, JSON.stringify(value));
    }

    async sourceIdentity() {
      return "source-v1";
    }

    defaultBabelDocParserDir() {
      return Storage.prototype.defaultBabelDocParserDir.call(this);
    }

    babelDocParserDir() {
      return Storage.prototype.babelDocParserDir.call(this);
    }

    getBabelDocConfig() {
      return Storage.prototype.getBabelDocConfig.call(this);
    }

    async getBabelDocStatus(...args) {
      return Storage.prototype.getBabelDocStatus.call(this, ...args);
    }

    async moveDir(srcDir, dstDir) {
      await this.copyTree(srcDir, dstDir);
      await this.remove(srcDir, true);
    }
  }

  function buildMultiEntryZip(entries) {
    const locals = [];
    const centrals = [];
    let offset = 0;
    for (const [name, content] of entries) {
      const data = Buffer.isBuffer(content) ? content : Buffer.from(String(content), "utf8");
      const nameBuf = Buffer.from(name, "utf8");
      const compressed = zlib.deflateRawSync(data);
      const crc = crc32(data);

      const local = Buffer.concat([
        zipU32(0x04034b50), zipU16(20), zipU16(0), zipU16(8), zipU16(0), zipU16(0),
        zipU32(crc), zipU32(compressed.length), zipU32(data.length),
        zipU16(nameBuf.length), zipU16(0),
        nameBuf, compressed
      ]);
      locals.push(local);

      const central = Buffer.concat([
        zipU32(0x02014b50), zipU16(20), zipU16(20), zipU16(0), zipU16(8), zipU16(0), zipU16(0),
        zipU32(crc), zipU32(compressed.length), zipU32(data.length),
        zipU16(nameBuf.length), zipU16(0), zipU16(0), zipU16(0), zipU16(0), zipU32(0), zipU32(offset),
        nameBuf
      ]);
      centrals.push(central);
      offset += local.length;
    }
    const cdBuf = Buffer.concat(centrals);
    const eocd = Buffer.concat([
      zipU32(0x06054b50), zipU16(0), zipU16(0),
      zipU16(entries.length), zipU16(entries.length),
      zipU32(cdBuf.length), zipU32(offset), zipU16(0)
    ]);
    return Buffer.concat([...locals, cdBuf, eocd]);
  }

  async function testBabelDocAdapterAndLayoutNonMerging() {
    const storage = new BabelDocTestStorage();
    const docID = "1-BabelDoc1";
    const rawResult = {
      schema: "litmtrans-babeldoc-raw-v1",
      provider: "babeldoc",
      model: "babeldoc-0.6.2-doclayout-yolo",
      source: { fileName: "sample.pdf", pageCount: 1 },
      pages: [
        {
          pageIdx: 0,
          pageNumber: 1,
          width: 595,
          height: 842,
          blocks: [
            { id: "p001-b0001", role: "header", bbox: [40, 20, 300, 35], text: "Journal Vol 1", order: 0 },
            { id: "p001-b0002", role: "heading", bbox: [40, 60, 500, 90], text: "1. Introduction", style: { fontSize: 18 }, order: 1 },
            { id: "p001-b0003", role: "abstract", bbox: [40, 100, 500, 150], text: "Abstract text here.", order: 2 },
            { id: "p001-b0004", role: "paragraph", bbox: [40, 160, 270, 187], text: "Body paragraph with α in left column.",
              nativeText: "Body paragraph with [v1] in left column.", placeholderHints: { "[v1]": "α" },
              lines: [{ bbox: [52, 160, 265, 172], text: "Body paragraph" }, { bbox: [40, 175, 190, 187], text: "in left column." }],
              style: { fontSize: 11 }, order: 3 },
            { id: "p001-b0005", role: "caption", semanticRole: "table_caption", bbox: [40, 280, 500, 295], referenceBox: [40, 300, 500, 345], text: "Table 1. Properties.", order: 4 },
            { id: "p001-b0006", role: "table_text", semanticRole: "table_text", translatable: true, bbox: [45, 305, 130, 320], text: "Sample A", order: 5 },
            { id: "p001-b0007", role: "table_text", semanticRole: "table_text", translatable: false, bbox: [180, 305, 220, 320], text: "1.43", order: 6 },
            { id: "p001-b0008", role: "footnote", semanticRole: "table_footnote", bbox: [45, 330, 300, 345], text: "Note: ambient temperature.", order: 7 },
            { id: "p001-b0009", role: "formula", bbox: [60, 360, 240, 410], text: "", asset: "images/p001-eq-001.png", equationNumber: "1", order: 8 },
            { id: "p001-b0010", role: "formula_label", bbox: [250, 378, 270, 392], text: "(1)", order: 9 },
            { id: "p001-b0011", role: "figure", bbox: [310, 160, 540, 320], text: "", asset: "images/p001-fig-001.png", order: 10,
              figureLabels: [{ text: "Temperature", bbox: [.2, .8, .6, .9] }] },
            { id: "p001-b0012", role: "aside", bbox: [10, 400, 25, 500], text: "SIDEBAR NOISE", order: 11 },
            { id: "p001-b0013", role: "paragraph", translatable: true, bbox: [50, 430, 55, 440], text: ",", order: 12 },
            { id: "p001-b0014", role: "paragraph", translatable: true, bbox: [50, 449, 65, 460], text: "2026", order: 13 },
            { id: "p001-b0015", role: "paragraph", translatable: true, bbox: [190, 175, 195, 187], text: "f", fragmentOf: "p001-b0004", order: 14 }
          ]
        }
      ]
    };

    const parsedDoc = BabelDocAdapter.toParsedDocument(rawResult);
    assert.equal(parsedDoc.meta.parseProvider, "babeldoc");
    assert.equal(parsedDoc.meta.capabilities.supportsStreamReader, false);
    assert.equal(parsedDoc.pages[0].blocks.some(b => b.role === "aside"), false);

    const projected = ParserModel.projectLayout(parsedDoc);
    const eqBlock = projected.pdf_info[0].preproc_blocks.find(b => b.parser.semanticRole === "formula");
    assert.equal(eqBlock.type, "interline_equation");
    assert.equal(eqBlock.image_path, "images/p001-eq-001.png");
    assert.equal(eqBlock.blocks, undefined, "cropped formula image fallback must sit on the equation block itself");

    await storage.setDocumentMeta(docID, { parseProvider: "babeldoc", parseModel: parsedDoc.model, capabilities: parsedDoc.meta.capabilities });
    await storage.writeJSON(storage.path(docID, "layout.json"), projected);
    await storage.writeJSON(storage.path(docID, "parser-source", "babeldoc", "babeldoc-result.json"), rawResult);
    await storage.writeJSON(storage.path(docID, "asset-map.json"), {
      "images/p001-eq-001.png": "images/p001-eq-001.png",
      "images/p001-fig-001.png": "images/p001-fig-001.png"
    });
    await storage.writeJSON(storage.path(docID, "layout-revision.json"), {
      version: 1,
      sourceFingerprint: U.hashString(JSON.stringify(projected)),
      assetMapHash: U.hashString(JSON.stringify({
        "images/p001-eq-001.png": "images/p001-eq-001.png",
        "images/p001-fig-001.png": "images/p001-fig-001.png"
      }))
    });

    const layoutService = new LayoutTranslationService(storage, {
      getSettings: () => ({ targetLanguage: "简体中文", translateTables: true, translateImages: true })
    });
    storage.writeTextAtomically = (file, text) => storage.writeJSON(file, JSON.parse(text));
    layoutService.imageService = new context.LitMTrans.ImageTranslationService(storage, null);

    const records = await layoutService.extractRecords(docID);
    const recordIDs = new Set(records.map(r => r.id));
    assert(recordIDs.has("p001-b0002"), "heading should be translatable");
    assert(recordIDs.has("p001-b0003"), "abstract should be translatable");
    assert(recordIDs.has("p001-b0004"), "body paragraph should be translatable");
    assert(recordIDs.has("p001-b0006"), "text table_text cell should be translatable");
    assert(!recordIDs.has("p001-b0007"), "numeric-only table_text cell should not waste translation tokens");
    assert(!recordIDs.has("p001-b0010"), "formula_label should remain untranslated");
    assert(!recordIDs.has("p001-b0013"), "isolated punctuation must not enter translation or retry requests");
    assert(!recordIDs.has("p001-b0014") && !recordIDs.has("p001-b0015"));
    const requestBlock = layoutService.compactBabelDOCRequest(records).blocks.find(block => block.id === "p001-b0004");
    assert.equal(requestBlock.placeholder_hints["[v1]"], "α");
    assert(requestBlock.text.includes("[v1]"));

    const previousParser = context.DOMParser;
    context.DOMParser = require("linkedom").DOMParser;
    let manual;
    try {
      manual = await layoutService.manualTranslationInput(docID, { targetLanguage: "简体中文", translateTables: true, translateImages: true });
    } finally {
      context.DOMParser = previousParser;
    }
    assert.equal(manual.tablePlan.records.length, 0, "babeldoc documents must disable HTML table translation plans");
    assert.equal(manual.imagePlan.records.length, 0, "without local OCR results, keep the source image");
    const tablesOff = await layoutService.extractRecords(docID, null, null, { translateTables: false });
    assert(!tablesOff.some(record => record.semanticRole === "table_text"));
    assert.equal(context.LitMTrans.LayoutImages.resolveImageOCRMode("babeldoc"), "local");
    await storage.writeJSON(layoutService.paths(docID, "简体中文").images, {
      version: 1,
      sourceFingerprint: U.hashString(JSON.stringify(projected)),
      targetLanguage: "简体中文",
      images: [{ page: 0, bbox: [310, 160, 540, 320],
        lines: [{ text: "Temperature", bbox: [.2, .8, .6, .9] }],
        cells: [{ index: 0, translate: true, text: "Temperature", tokens: [] }],
        translations: { 0: "温度" }
      }]
    });

    const translations = {
      "p001-b0002": "1. 引言",
      "p001-b0003": "摘要文本。",
      "p001-b0004": "左栏正文。",
      "p001-b0005": "表1. 性质。",
      "p001-b0006": "样品 A",
      "p001-b0008": "注：常温条件。"
    };
    const model = await layoutService.buildModel(docID, translations, {});
    const page = model.pages[0];
    const blockByID = new Map(page.blocks.map(b => [b.id, b]));
    const body = blockByID.get("p001-b0004");
    assert.equal(body.lineCount, 2);
    assert.equal(body.fontSize, 11);
    assert.equal(body.text, "Body paragraph with α in left column.");
    assert.deepEqual(page.restoration.ocrBoxes, [[52, 160, 265, 172], [40, 175, 190, 187]]);
    assert.equal(page.restoration.absoluteBlocks.find(b => b.id === "p001-b0002").fontSize, 18);
    assert.equal(page.restoration.streams.find(s => s.items.some(i => i.id === body.id)).fontSize, 11);
    assert.equal(blockByID.get("p001-b0006")?.translatedText, "样品 A", "table_text must stay an independent block");
    assert.equal(blockByID.get("p001-b0007")?.text, "1.43", "numeric table cell must remain rendered in place");
    assert.equal(blockByID.get("p001-b0009")?.kind, "image", "formula with crop fallback must render as image");
    assert.equal(blockByID.get("p001-b0009")?.equationNumber, "1");
    assert.deepEqual(blockByID.get("p001-b0005")?.referenceBox, [40, 300, 500, 345]);
    assert(String(blockByID.get("p001-b0009")?.imageURL || "").includes("p001-eq-001.png"));
    assert.equal(blockByID.get("p001-b0011-asset")?.kind, "image", "figure asset block must render as image");
    assert(String(blockByID.get("p001-b0011-asset")?.imageURL || "").includes("p001-fig-001.png"));
    assert.equal(blockByID.get("p001-b0011-asset")?.translatedImageLabels?.[0]?.text, "温度");
  }

  async function testBabelDocPackageHTTPInstallCustomDirAndRollback() {
    const storage = new BabelDocTestStorage("/profile");
    const customDir = "/custom/my-babeldoc-dir";
    const entries = [
      ["package-manifest.json", JSON.stringify({ schema: "litmtrans-babeldoc-parser-v1", version: "1.2.0", arch: "any" })],
      ["worker/parse_pdf.py", "print('ok')"],
      ["assets/models/doclayout_yolo_docstructbench_imgsz1024.onnx", "ONNX"],
      ["assets/cmap/Identity-H.json", "{}"],
      ["assets/tiktoken/fb374d41", "TOKEN"]
    ];
    const zipBuffer = buildMultiEntryZip(entries);
    const validSha = nodeCrypto.createHash("sha256").update(zipBuffer).digest("hex");

    const runtimeEntries = [
      ["python/bin/python3.13", "fake-python"],
      ["python-runtime.json", JSON.stringify({ target: "macos-arm64", version: "0.6.4", python: "python/bin/python3.13" })]
    ];
    const runtimeZip = buildMultiEntryZip(runtimeEntries);
    const runtimeSha = nodeCrypto.createHash("sha256").update(runtimeZip).digest("hex");
    const requests = [];
    const server = http.createServer((req, res) => {
      requests.push(req.url);
      if (req.url === "/runtime.zip") return res.end(runtimeZip);
      if (req.url === "/pkg.zip") {
        res.writeHead(200, { "Content-Type": "application/zip", "Content-Length": zipBuffer.length });
        res.end(zipBuffer);
      } else {
        res.writeHead(404);
        res.end();
      }
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;

    const oldDirPref = U.getPref("babelDocParserDir", "");
    const fileContract = "@mozilla.org/file/local;1";
    context.Cc[fileContract] = { createInstance: () => ({ initWithPath() {} }) };
    try {
      let checkCalls = 0;
      const service = new BabelDocService(storage, {
        os: "Darwin",
        arch: "arm64",
        extractZip: async (_zipPath, destDir) => {
          for (const [name, data] of _zipPath.endsWith(runtimeSha + ".zip") ? runtimeEntries : entries) {
            const target = context.PathUtils.join(destDir, name);
            if (name.endsWith(".json")) await storage.writeJSON(target, JSON.parse(data));
            else await storage.writeText(target, data);
          }
          // 确保目录检查通过
          await storage.writeText(context.PathUtils.join(destDir, "assets", "cmap", ".ready"), "1");
          await storage.writeText(context.PathUtils.join(destDir, "assets", "tiktoken", ".ready"), "1");
        },
        moveDir: (src, dst) => storage.moveDir(src, dst),
        spawn: async (_cmd, args) => {
          if (args.includes("--check")) {
            checkCalls++;
            return { exitCode: 0, stdout: JSON.stringify({ ok: true, babeldocVersion: "0.6.4" }), stderr: "" };
          }
          return { exitCode: 1, stdout: "", stderr: "unexpected" };
        }
      });

      const builtin = storage.getBabelDocConfig();
      assert.equal(Object.keys(builtin.offline.runtimes).length, 5);
      const offline = { runtimes: { "macos-arm64": {
        url: `http://127.0.0.1:${port}/runtime.zip`, sha256: runtimeSha, size: runtimeZip.length
      } } };
      storage.getBabelDocConfig = () => ({ ...builtin, offline: null });
      await assert.rejects(service.installPackage(), /运行时/);
      assert.deepEqual(requests, []);
      storage.getBabelDocConfig = () => ({ ...builtin, offline });
      const initialStatus = await service.getStatus();
      assert.equal(initialStatus.ready, false);

      const events = [];
      const installed = await service.installPackage({
        targetDir: customDir,
        url: `http://127.0.0.1:${port}/pkg.zip`,
        expectedSha256: validSha,
        expectedSize: zipBuffer.length
      }, event => events.push(event));

      assert.deepEqual(requests, ["/pkg.zip", "/runtime.zip"]);
      assert.equal(installed.ready, true);
      assert.equal(installed.dir, customDir);
      assert.equal(installed.isCustomDir, true);
      assert.equal(checkCalls, 1);
      assert.equal(U.getPref("babelDocParserDir", ""), customDir);
      assert(events.some(e => e.phase === "babeldoc-install" && e.progress === 100));

      // 二次复用：无需重新下载，getStatus 直接就绪
      const reused = await service.getStatus();
      assert.equal(reused.ready, true);
      assert.equal(reused.dir, customDir);

      // SHA-256 错误必须拒绝且不影响已有安装目录
      await assert.rejects(
        service.installPackage({
          targetDir: customDir,
          url: `http://127.0.0.1:${port}/pkg.zip`,
          expectedSha256: "0".repeat(64)
        }),
        /SHA-256 校验失败/
      );
      assert.equal((await service.getStatus()).ready, true);

      const parent = "/custom/documents";
      const note = parent + "/已有文献.txt";
      const zipPath = parent + "/parser.zip";
      await storage.writeText(note, "保留");
      await storage.writeBytes(zipPath, zipBuffer);
      await assert.rejects(service.installPackage({ targetDir: parent, zipPath }), /SHA-256/);
      assert.equal(checkCalls, 1);
      storage.getBabelDocConfig = () => ({ offline, sha256: validSha });
      const imported = await service.installPackage({ targetDir: parent, zipPath });
      assert.equal(imported.dir, parent + "/babeldoc-parser");
      assert.equal(imported.ready, true);
      assert.equal(await storage.readText(note), "保留");
      assert.equal(await storage.exists(zipPath), true);
      const controller = Object.assign(Object.create(Controller.prototype), {
        babeldoc: service, storage, getSettings: () => ({}),
        selectDirectoryExportPath: async () => parent
      });
      assert.equal((await controller.selectBabelDocDir()).ready, true);
      assert.equal(storage.babelDocParserDir(), imported.dir);
      controller.selectDirectoryExportPath = async () => "";
      assert.equal((await controller.selectBabelDocDir()).cancelled, true);
      assert.equal(storage.babelDocParserDir(), imported.dir);
      await storage.writeText("/other/babeldoc-parser/notes.txt", "保留");
      await assert.rejects(service.installPackage({ targetDir: "/other", zipPath }), /占用/);
      assert.equal(await storage.readText("/other/babeldoc-parser/notes.txt"), "保留");

      U.setPref("babelDocParserDir", "");
      storage.getBabelDocConfig = () => ({ offline, version: "1.0.0", sha256: validSha, size: zipBuffer.length,
        downloadURLs: [`http://127.0.0.1:${port}/pkg.zip`] });
      const autoInstalled = await service.ensureInstalled();
      assert.equal(autoInstalled.dir, storage.defaultBabelDocParserDir());
      assert.equal(autoInstalled.ready, true);
      const oldFile = autoInstalled.dir + "/old-model.bin";
      await storage.writeText(oldFile, "旧版文件");
      await service.installPackage();
      assert.equal(await storage.exists(oldFile), false);
      assert.equal((await service.getStatus()).ready, true);

      await storage.remove(autoInstalled.dir, true);
      const blocked = new DOMException("目录不可用", "NoModificationAllowedError");
      service.deps.moveDir = async (src, dst) => {
        if (dst === autoInstalled.dir) throw blocked;
        await storage.moveDir(src, dst);
      };
      const recovered = await service.ensureInstalled();
      assert.notEqual(recovered.dir, autoInstalled.dir);
      assert.equal(recovered.ready, true);
      assert.equal((await service.ensureInstalled()).dir, recovered.dir);
      const parser = new DocumentParserService(storage, {}, {}, null, service);
      await assert.rejects(parser.withServiceHint("babeldoc", null, null, async () => { throw blocked; }),
        error => error === blocked);
    } finally {
      delete context.Cc[fileContract];
      U.setPref("babelDocParserDir", oldDirPref);
      await new Promise(resolve => server.close(resolve));
    }
  }

  async function testDocumentLevelCapabilityGatingAndHistoricalDocs() {
    const storage = new BabelDocTestStorage("/profile");
    const docBabelDoc = "1-NEWBabelDoc";
    const docMinerU = "1-OLDMINERU";

    await storage.setDocumentMeta(docBabelDoc, { parseProvider: "babeldoc", parseModel: "babeldoc-0.6.2-doclayout-yolo" });
    await storage.writeText(storage.path(docBabelDoc, "full.cleaned.md"), "# Heading\n\nContent.");
    await storage.writeJSON(storage.path(docBabelDoc, "layout.json"), { parser_schema: "litmtrans-document-v1", pdf_info: [] });

    await storage.setDocumentMeta(docMinerU, { parseProvider: "mineru", parseModel: "vlm" });
    await storage.writeText(storage.path(docMinerU, "full.cleaned.md"), "# Old Heading\n\n$$\nx=1\n$$");
    await storage.writeJSON(storage.path(docMinerU, "layout.json"), { pdf_info: [] });

    const parser = new DocumentParserService(storage, {}, {}, {});
    const layout = new LayoutTranslationService(storage, { getSettings: () => ({ targetLanguage: "简体中文" }) });
    const pipeline = new DocumentPipeline({
      storage,
      parser,
      translation: { load: async () => ({ markdown: "" }), translate: async () => { throw new Error("unexpected stream translate"); } },
      layout,
      chat: { listSessions: async () => [], loadSession: async () => ({ messages: [] }) },
      getSettings: () => ({ targetLanguage: "简体中文", parseProvider: "babeldoc" })
    });

    const oldProvider = U.getPref("parseProvider", "mineru");
    U.setPref("parseProvider", "babeldoc");
    try {
      const snapBabelDoc = await pipeline.snapshot({ documentID: docBabelDoc, filePath: "/paper1.pdf" });
      assert.equal(snapBabelDoc.capabilities.parseProvider, "babeldoc");
      assert.equal(snapBabelDoc.capabilities.supportsStreamReader, false);
      assert.equal(snapBabelDoc.capabilities.supportsTableHTML, false);
      assert.equal(snapBabelDoc.capabilities.supportsImageTranslation, true);
      assert.equal(snapBabelDoc.capabilities.supportsTableTranslation, true);
      assert.equal(snapBabelDoc.capabilities.supportsFormulaTeX, false);

      // 历史 MinerU 文档即使在全局切换为 babeldoc 后，仍然完整保留流式/表格/图片/TeX 能力
      const snapMinerU = await pipeline.snapshot({ documentID: docMinerU, filePath: "/paper2.pdf" });
      assert.equal(snapMinerU.capabilities.parseProvider, "mineru");
      assert.equal(snapMinerU.capabilities.supportsStreamReader, true);
      assert.equal(snapMinerU.capabilities.supportsTableHTML, true);
      assert.equal(snapMinerU.capabilities.supportsImageTranslation, true);
      assert.equal(snapMinerU.capabilities.supportsFormulaTeX, true);

      await assert.rejects(
        pipeline.translateStream({ documentID: docBabelDoc, filePath: "/paper1.pdf" }),
        /不支持流式翻译/
      );
    } finally {
      U.setPref("parseProvider", oldProvider);
    }
  }

  async function testUpdaterControllerAndAgentSupportBabelDoc() {
    const validSha = "b94a424795f5f1606b6764b1927c560e63c4813f6a0f2b507eb4963e4be50a76";
    const baseURL = "https://gitcode.com/SRT117/LitMTrans-Zotero-data/releases/download/babeldoc-parser-v1";
    const runtime = { url: `${baseURL}/litmtrans-babeldoc-python-windows-x64.zip`, size: 243248546, sha256: validSha };
    const models = Updater.normalizeParserModels({
      revision: 6,
      babelDocParser: {
        version: "1.2.0",
        minPluginVersion: "2.1.9",
        fileName: "litmtrans-babeldoc-parser-assets-v1.zip",
        size: 223988119,
        sha256: validSha,
        urls: [`${baseURL}/litmtrans-babeldoc-parser-assets-v1.zip`],
        offline: { runtimes: { "windows-x64": runtime } }
      }
    });
    assert.equal(models.babelDocParser.fileName, "litmtrans-babeldoc-parser-assets-v1.zip");
    assert.equal(models.babelDocParser.size, 223988119);
    assert.equal(models.babelDocParser.offline.runtimes["windows-x64"].url, runtime.url);

    const normalizedReady = Agent.Contracts.safeSettings({
      getSettings: () => ({ parseProvider: "babeldoc", babelDocReady: true }),
      secrets: {}
    });
    assert.equal(normalizedReady.parseProvider, "babeldoc");
    assert.equal(normalizedReady.parserConfigured, true);

    const normalizedUnready = Agent.Contracts.safeSettings({
      getSettings: () => ({ parseProvider: "babeldoc", babelDocReady: false }),
      secrets: {}
    });
    assert.equal(normalizedUnready.parserConfigured, false);

    const facade = new Agent.AgentFacade({
      storage: new BabelDocTestStorage(),
      getSettings: () => ({ parseProvider: "babeldoc" }),
      secrets: {}
    });
    assert.deepEqual(facade.parserProfile({}), {
      provider: "babeldoc",
      model: "babeldoc-0.6.4-doclayout-yolo"
    });
    assert.equal(normalizedReady.parseModel, facade.parserProfile({}).model);
    facade.collectBatchItems = async () => [
      { key: "A", litmtrans: { parsed: false } },
      { key: "B", litmtrans: { parsed: true, parseProvider: "mineru" } },
      { key: "C", litmtrans: { parsed: true, parseProvider: "babeldoc", layoutTranslation: true } }
    ];
    const resolve = Agent.resolveBackgroundAIProfile;
    try {
      Agent.resolveBackgroundAIProfile = () => ({ available: true, provider: "test", model: "test" });
      const batch = await facade.planBatchExternal({ translateMissing: true });
      assert.deepEqual([...batch.translateKinds.values()], ["layout_translation", "stream_translation"]);
      await assert.rejects(facade.planBatchExternal({ translateMissing: true, translationKind: "stream" }), /BabelDoc/);
    } finally { Agent.resolveBackgroundAIProfile = resolve; }

    const parserOpts = new DocumentParserService(new BabelDocTestStorage(), {}, {}, {}).options({ parseProvider: "babeldoc" });
    assert.equal(parserOpts.parseProvider, "babeldoc");
    assert.equal(parserOpts.parseModel, "babeldoc-0.6.4-doclayout-yolo");

    const fakeCtrl = { version: "2.1.9" };
    const oldCat = U.getPref("babelDocCatalog", "");
    const oldRev = U.getPref("babelDocCatalogRevision", 0);
    const oldDig = U.getPref("babelDocCatalogBuiltinDigest", "");
    try {
      const synced = Controller.prototype.syncPaddleModel.call(fakeCtrl, {
        revision: 99,
        babelDocParser: models.babelDocParser
      });
      assert.equal(synced, true);
      const saved = JSON.parse(U.getPref("babelDocCatalog", "{}"));
      assert.equal(saved.sha256, validSha);
      assert.deepEqual(saved.offline.runtimes["windows-x64"], runtime);
    } finally {
      U.setPref("babelDocCatalog", oldCat);
      U.setPref("babelDocCatalogRevision", oldRev);
      U.setPref("babelDocCatalogBuiltinDigest", oldDig);
    }
  }

  async function testBabelDocSingleDownloadResumesInterruptedStream() {
    const storage = new BabelDocTestStorage();
    const archive = Buffer.from("first-part-and-rest-of-zip");
    const offset = 10;
    const calls = [];
    const saved = { fetch: context.fetch, Cc: context.Cc, Ci: context.Ci,
      setInterval: context.setInterval, clearInterval: context.clearInterval };
    let responseMode = "interrupted";
    context.Ci = {};
    context.Cc = {
      "@mozilla.org/file/local;1": { createInstance: () => ({ initWithPath(path) { this.path = path; } }) },
      "@mozilla.org/network/file-output-stream;1": { createInstance: () => ({
        init(file, flags) {
          this.path = file.path;
          if (!(flags & 0x10)) storage.bytes.set(this.path, new Uint8Array());
        },
        close() {}
      }) },
      "@mozilla.org/binaryoutputstream;1": { createInstance: () => ({
        setOutputStream(stream) { this.stream = stream; },
        writeByteArray(bytes) {
          const previous = storage.bytes.get(this.stream.path) || new Uint8Array();
          storage.bytes.set(this.stream.path, new Uint8Array(Buffer.concat([previous, bytes])));
        },
        close() {}
      }) }
    };
    context.fetch = async (_url, options) => {
      const range = options.headers?.Range || options.headers?.range || null;
      calls.push(range);
      const mode = responseMode;
      const status = mode === "resume" || mode === "wrong-range" ? 206 : 200;
      const bytes = status === 206 ? archive.subarray(offset) : mode === "interrupted" ? archive.subarray(0, offset) : archive;
      let read = 0;
      return {
        ok: true, status,
        headers: { get(name) {
          if (name.toLowerCase() === "content-range" && status === 206) return `bytes ${mode === "wrong-range" ? offset - 1 : offset}-${archive.length - 1}/${archive.length}`;
          if (name.toLowerCase() === "content-length") return String(status === 206 ? bytes.length : archive.length);
          return null;
        } },
        body: { getReader: () => ({ async read() {
          if (read++ === 0) return { done: false, value: new Uint8Array(bytes) };
          if (mode === "interrupted") throw new Error("connection interrupted");
          return { done: true };
        } }) }
      };
    };
    try {
      const service = new BabelDocService(storage);
      const options = { expectedSize: archive.length, resume: true };
      await assert.rejects(service.downloadToFile(["https://example.test/archive.zip"], "/archive", options));
      assert.deepEqual(Buffer.from(await storage.readBytes("/archive")), archive.subarray(0, offset));
      responseMode = "resume";
      await service.downloadToFile(["https://example.test/archive.zip"], "/archive", options);
      assert.deepEqual(calls, [null, `bytes=${offset}-`]);
      assert.deepEqual(Buffer.from(await storage.readBytes("/archive")), archive);

      await storage.writeBytes("/archive", archive.subarray(0, offset));
      responseMode = "wrong-range";
      await assert.rejects(service.downloadToFile(["https://example.test/archive.zip"], "/archive", options));
      assert.deepEqual(Buffer.from(await storage.readBytes("/archive")), archive.subarray(0, offset));
      responseMode = "full";
      await service.downloadToFile(["https://example.test/archive.zip"], "/archive", options);
      assert.equal(calls.at(-1), `bytes=${offset}-`);
      assert.deepEqual(Buffer.from(await storage.readBytes("/archive")), archive);

      const fetchPart = context.fetch;
      const sources = [];
      context.fetch = (url, options) => {
        sources.push(new URL(url).hostname);
        responseMode = sources.length === 1 ? "interrupted" : "resume";
        return fetchPart(url, options);
      };
      const asset = { url: storage.getBabelDocConfig().urls[0], size: archive.length,
        sha256: nodeCrypto.createHash("sha256").update(archive).digest("hex") };
      service.deps.sha256File = async path => nodeCrypto.createHash("sha256").update(await storage.readBytes(path)).digest("hex");
      await service.downloadOfflineArchive(asset, "/cache");
      assert.deepEqual(sources, ["gitcode.com", "github.com"]);
      assert.deepEqual(calls.slice(-2), [null, `bytes=${offset}-`]);

      // 用虚拟时间模拟低速，测速期间原下载又写入了一段。
      let now = 0, tick;
      context.Date = { now: () => now };
      context.setInterval = fn => { tick = fn; return 1; };
      context.clearInterval = () => { tick = null; };
      const data = Buffer.alloc(2 * 1048576, 7);
      const github = "https://github.com/SRT117/LitMTrans-Zotero/releases/download/babeldoc-parser-v1/test.zip";
      const requests = [];
      let read = 0, cancelled = false, probing;
      context.fetch = async (url, { headers }) => {
        requests.push([new URL(url).hostname, headers?.Range]);
        if (!headers) return { ok: true, status: 200, body: { getReader: () => ({
          async cancel() { cancelled = true; },
          async read() {
            if (read++ === 0) return { value: data.subarray(0, 100) };
            if (read === 2) {
              for (let i = 0; i < 2; i++) { now += 5000; await tick(); }
              assert.equal(requests.length, 1);
              now += 5000;
              probing = tick();
              return { value: data.subarray(100, 200) };
            }
            await probing;
            return { done: true };
          }
        }) } };
        if (headers.Range === "bytes=100-1048675") return { status: 206,
          headers: { get: () => "bytes 100-1048675/2097152" },
          async arrayBuffer() { now += 1000; return data.subarray(100, 1048676); } };
        let sent = false;
        return { ok: true, status: 206, headers: { get: () => "bytes 200-2097151/2097152" },
          body: { getReader: () => ({ async read() {
            if (sent) return { done: true };
            sent = true;
            return { value: data.subarray(200) };
          } }) } };
      };
      const sha256 = nodeCrypto.createHash("sha256").update(data).digest("hex");
      await service.downloadOfflineArchive({ url: github, size: data.length, sha256 }, "/cache");
      assert.equal(cancelled, true);
      assert.deepEqual(requests, [["gitcode.com", undefined], ["github.com", "bytes=100-1048675"], ["github.com", "bytes=200-"]]);
      let switched = false;
      context.fetch = async () => { throw new Error("GitHub unavailable"); };
      const stop = service.watchGitCodeSpeed(github, data.length, () => 100, () => { switched = true; });
      for (let i = 0; i < 3; i++) { now += 5000; await tick(); }
      assert.equal(switched, false);
      stop();
    } finally {
      delete context.Date;
      Object.assign(context, saved);
    }
  }

  async function testBabelDocTranslationUsesLocalImageOCR() {
    const workbench = env.fs.readFileSync(env.path.join(env.root, "src/workbench.js"), "utf8");
    const start = workbench.indexOf("  async function ensureImageOCRReady(");
    const end = workbench.indexOf("\n  }", start) + 4;
    const state = { settings: { parseProvider: "babeldoc", translateImages: true }, data: {} };
    const calls = [];
    const check = env.vm.runInNewContext(`(${workbench.slice(start, end)})`, {
      state, hostCall: async (method, payload) => { calls.push([method, payload.parseProvider]); return { ready: true }; }
    });
    assert.equal((await check({ mode: "translation" })).proceed, true);
    state.settings.parseProvider = "mineru";
    state.data.capabilities = { supportsImageTranslation: false };
    assert.equal((await check({ mode: "translation" })).translateImages, false);
    assert.deepEqual(calls, [["image-ocr-readiness", "babeldoc"]]);
    state.settings.parseProvider = "babeldoc";
    state.data = { parsed: { hasLayout: true, meta: { parseProvider: "paddle" } } };
    await check({ mode: "translation" });
    assert.deepEqual(calls[1], ["image-ocr-readiness", "paddle"]);
  }

  async function testBabelDocUsesExistingMachineFormulaProtection() {
    const service = new context.LitMTrans.WebMachineTranslationService();
    for (const provider of ["edge_local", "free_machine"]) {
      const calls = [];
      const record = BabelDocAdapter.machineTranslationInput({
        id: "p001-b0001", babeldocPlaceholders: true, text: "The estimate [v1] stays below [v2]."
      });
      const result = await service.translateRecords([record], {
        provider, targetLanguage: "简体中文",
        translator: {
          currentProvider: provider,
          async translate(text) {
            calls.push(text);
            return text.replace("The estimate", "估计值").replace("stays below", "始终低于");
          }
        }
      });
      assert.equal(calls.length, 1, "the whole paragraph should go through the existing machine service");
      assert(!/\[v\d+\]/.test(calls[0]));
      const translated = BabelDocAdapter.machineTranslationOutput(result[record.id]);
      assert.equal(translated.replace(/\s+/g, ""), "估计值[v1]始终低于[v2].");
    }
    const record = BabelDocAdapter.machineTranslationInput({
      id: "p001-b0001", babeldoc: true, babeldocPlaceholders: true, text: "The estimate [v1] stays below [v2]."
    });
    let recovered = 0;
    const result = await service.translateRecords([record], {
      provider: "edge_local", targetLanguage: "简体中文",
      translator: {
        currentProvider: "edge_local",
        async translate(text) {
          const markers = text.match(/ZXQH[\da-f]{12}HQXZ/gi);
          return `估计值${markers[1]}始终低于${markers[1]}。`;
        },
        async translateByProtectedSegmentsAfterError(text) {
          recovered++;
          return text.replace("The estimate", "估计值").replace("stays below", "始终低于");
        }
      }
    });
    assert.equal(recovered, 1);
    assert.equal(BabelDocAdapter.machineTranslationOutput(result[record.id]).replace(/\s+/g, ""), "估计值[v1]始终低于[v2].");
  }

  async function testNativePDFAndMediaUseExistingReaderData() {
    const storage = new BabelDocTestStorage();
    storage.resourceURL = U.resourceURL;
    const service = new BabelDocService(storage);
    const meta = { complete: true, sourceFingerprint: "sample", targetLanguage: "简体中文" };
    const translations = { p001: "译文" };
    const parts = service.nativePDFDirectory(meta, translations).split("/");
    const resultPath = storage.path("1-SAMPLE", ...parts, "native-result.json");
    await storage.writeJSON(resultPath, { ok: true, pages: [{ name: "page-1.png" }] });
    await storage.writeText(storage.path("1-SAMPLE", ...parts, "translated.pdf"), "%PDF");
    const native = await service.loadNativePDF("1-SAMPLE", meta, translations);
    assert.equal(native.pageCount, 1);
    assert(native.url.endsWith("/translated.pdf"));
    await storage.writeJSON(resultPath, { ok: true, pageCount: 2, figures: { figure: "figures/1.png" } });
    const published = await service.loadNativePDF("1-SAMPLE", meta, translations);
    assert.equal(published.pageCount, 2);
    assert(published.figureURLs.figure.endsWith("/figures/1.png"));

    const workbench = env.fs.readFileSync(env.path.join(env.root, "src/workbench.js"), "utf8");
    const start = workbench.indexOf("  function nativePDFMediaAt(");
    const end = workbench.indexOf("  async function highlightNativePDFPair(", start);
    const state = { readerView: "both", data: { layout: { nativePDF: published, model: { pages: [{ index: 1, width: 100, height: 100, blocks: [
      { id: "formula", type: "interline_equation", imageURL: "formula.png", bbox: [15, 20, 40, 30] },
      { id: "figure", type: "image_body", imageURL: "figure.png", bbox: [40, 40, 90, 90] }
    ] }] } } } };
    const previews = [];
    const openMedia = env.vm.runInNewContext(`${workbench.slice(start, end)}\nopenBabelDocMedia`, {
      state, SentenceHighlight: context.LitMTrans.SentenceHighlight,
      inferImageMimeType: () => "image/png", openImagePreview: preview => previews.push(preview)
    });
    assert.equal(openMedia({ pane: "translation", page: 1, point: { x: .3, y: .25 } }), true);
    assert.equal(previews.at(-1).url, "formula.png");
    assert.equal(previews.at(-1).quote.pane, "translation");
    assert.equal(openMedia({ pane: "source", page: 1, point: { x: .6, y: .6 } }), true);
    assert.equal(previews.at(-1).url, "figure.png");
    assert(!previews.at(-1).displayURL);
    assert.equal(openMedia({ pane: "translation", page: 1, point: { x: .6, y: .6 } }), true);
    assert.equal(previews.at(-1).displayURL, published.figureURLs.figure);
    assert.equal(openMedia({ pane: "translation", page: 1, point: { x: .05, y: .05 } }), false);
  }

  async function testBabelDocCompactAIResponseRestoresOriginalIDs() {
    let request;
    const service = new LayoutTranslationService(new MemoryStorage(), { async complete(messages) {
      request = JSON.parse(messages.at(-1).content.split("\nInput blocks JSON:\n").at(-1)).blocks;
      return { text: JSON.stringify({ translations: [
        { id: "first", parts: ["实验温度", "对照组", "对照组"] },
        { id: "formula", text: "数值为 [v1]" },
        { id: "another-page", text: "对照组" }
      ] }) };
    } });
    const group = [
      { id: "first", page: 1, type: "text", semanticRole: "table_text", text: "Experiment temperature", babeldoc: true, table_position: [1, 1, 1] },
      { id: "second", page: 1, type: "text", semanticRole: "table_text", text: "Control group", babeldoc: true, sourceBBox: [0, 0, 24, 12], table_position: [1, 1, 2] },
      { id: "duplicate", page: 1, type: "text", semanticRole: "table_text", text: "Control group", babeldoc: true, sourceBBox: [0, 0, 24, 12], table_position: [1, 1, 2] },
      { id: "other-cell", page: 1, type: "text", semanticRole: "table_text", text: "Control group", babeldoc: true, sourceBBox: [30, 0, 54, 12], table_position: [1, 1, 3] },
      { id: "formula", page: 1, type: "text", text: "Value is [v1]", babeldoc: true, babeldocPlaceholders: true },
      { id: "another-page", page: 2, type: "text", semanticRole: "table_text", text: "Control group", babeldoc: true }
    ];
    const result = await service.translateGroup(group, "", "", "1-SAMPLE", "sample",
      { targetLanguage: "简体中文", deferLayoutRetry: true }, 0, 1);
    assert.equal(request.length, 3);
    assert.deepEqual(request[0].parts, ["Experiment temperature", "Control group", "Control group"]);
    assert.equal(request[1].text, "Value is [v1]");
    assert.equal(request[2].id, "another-page");
    assert.equal(result.translations.second, "对照组");
    assert.equal(result.translations.duplicate, "对照组");
    assert.equal(result.translations.formula, "数值为 [v1]");
    const paragraphs = ["Conceptualization", "Formal analysis"].map((text, i) => ({
      id: String(i), page: 1, type: "text", semanticRole: "paragraph", text, babeldoc: true
    }));
    assert.equal(service.compactBabelDOCRequest(paragraphs).blocks.length, 2);
  }

  function testBabelDocRecoversValidTextFromMalformedGeminiRows() {
    assert(!BabelDocAdapter.hasTranslationText("https://doi.org/10.1371/journal.pone.0280001.g004"));
    assert(!BabelDocAdapter.hasTranslationText("name@example.org"));
    assert(BabelDocAdapter.hasTranslationText("Data are available at https://example.org/data"));
    assert(BabelDocAdapter.isPublisherCover(["Citation: Journal of Applied Physics; doi: 10.1063/example", "Articles you may be interested in Other papers"]));
    const service = new LayoutTranslationService(new MemoryStorage());
    const records = ["p001-b0001", "p001-b0002", "p001-b0003", "p001-b0004"].map(id => ({
      id, type: "text", text: "Source text", babeldoc: true
    }));
    const result = service.parseTranslationResponse(
      '{"translations":[{"id":"p001-b0001","page":1,"type":"text","text":"首段[v1]",placeholder_hints":{"[v1]":"(1)"}},' +
      '{"id":"p001-b0002","parts":["第二段","第三段"]},{"id":"p001-b0004","text":"末段"}]}',
      records, { sanitizeUnsafe: true, compact: new Map([["p001-b0002", records.slice(1, 3)]]) }
    );
    assert.deepEqual(Object.values(result.translations), ["首段[v1]", "第二段", "第三段", "末段"]);
  }

  async function testBabelDocReadsLegacyDevelopmentData() {
    const storage = new BabelDocTestStorage();
    const id = "1-LEGACY";
    await storage.writeJSON(storage.path(id, "document.json"), { parseProvider: "pdf2zh" });
    assert.equal((await Storage.prototype.getDocumentMeta.call(storage, id)).parseProvider, "babeldoc");
    assert.equal((await storage.readJSON(storage.path(id, "document.json"))).parseProvider, "pdf2zh");

    await storage.writeJSON(storage.path(id, "parser-source", "pdf2zh", "pdf2zh-result.json"), { pages: [] });
    assert(Array.isArray((await BabelDocAdapter.readRawResult(storage, id)).pages));
    const legacyDir = "/profile/pdf2zh-parser";
    await storage.writeJSON(legacyDir + "/package-manifest.json", { schema: "litmtrans-pdf2zh-parser-v1" });
    assert.equal(await Storage.prototype.findBabelDocParserDir.call(storage, "/profile"), legacyDir);
  }

  async function testBabelDocRegeneratesCachedTranslationAfterFailure() {
    const storage = new MemoryStorage();
    storage.writeTextAtomically = (path, value) => storage.writeJSON(path, JSON.parse(value));
    const documentID = "1-SAMPLE";
    const metaPath = storage.path(documentID, "layout-translation", "meta.json");
    const original = { meta: { complete: true, sourceFingerprint: "parse", targetLanguage: "English" },
      translations: { body: "Cached body" }, formulaReplacements: {} };
    let failed = true;
    const native = {
      async renderNativePDF(_context, meta, translations) {
        assert.equal(meta.nativeTables, false);
        assert.equal(translations.body, "Cached body");
        if (failed) throw new Error("PDF rendering failed");
      },
      async loadNativePDF() { return { pageCount: 1 }; }
    };
    const pipeline = new DocumentPipeline({
      storage, parser: { babeldoc: native, loadParsed: async () => ({ meta: { parseProvider: "babeldoc" } }) },
      layout: { paths: () => ({ meta: metaPath }), loadTranslations: async () => original,
        ensureRevision: async () => ({ sourceFingerprint: "parse" }) },
      getSettings: () => ({ targetLanguage: "English", translateTables: true })
    });
    const context = { documentID, filePath: "sample.pdf" };
    await assert.rejects(pipeline.publishNativeLayout(context, original, native, null, null, { translateTables: false }), /PDF rendering failed/);
    assert(await storage.exists(pipeline.nativeRenderPath(documentID, "English")));
    failed = false;
    const result = await pipeline.regenerateNativePDF(context, "English");
    assert.equal(result.nativePDF.pageCount, 1);
    assert.equal(await storage.exists(pipeline.nativeRenderPath(documentID, "English")), false);
  }

  async function testBabelDocKeepsBibliographyEntriesInOriginalLayout() {
    const row = (id, role, text) => ({ id, role, text, bbox: [10, 10, 80, 26] });
    const raw = { pages: [
      { blocks: [row("body", "paragraph", "This article has a DOI."), row("heading", "heading", "References"),
        row("entry-1", "paragraph", "1. A. Journal. doi:10.1000/abc")] },
      { blocks: [row("entry-2", "paragraph", "2. B. Journal."), row("appendix", "heading", "Appendix A"),
        row("appendix-text", "paragraph", "Back to body text.")] }
    ] };
    const projected = BabelDocAdapter.toParsedDocument(raw);
    const blocks = projected.pages.flatMap(page => page.blocks);
    assert.deepEqual(Array.from(BabelDocAdapter.bibliographyBlockIDs(raw)), ["entry-1", "entry-2"]);
    assert(blocks.filter(block => block.type === "ref_text").every(block => !block.translatable));
    assert(blocks.find(block => block.id === "heading").translatable);
    assert(blocks.find(block => block.id === "appendix-text").translatable);
    const markdown = "Body cites [1].\n\n## References\n\n1. A. Journal.\n\n## Appendix A\n\nMore content.";
    assert.equal(BabelDocAdapter.withoutBibliographyContext(markdown),
      "Body cites [1].\n\n## References\n## Appendix A\n\nMore content.");
  }

  function testBabelDocWorkerPreventsWhiteStrokeOcclusion() {
    assert(BabelDocService.nativeRenderVersion >= 8, "nativeRenderVersion must bump for white-stroke occlusion fix");
    const workerPath = env.path.join(env.root, "src/babeldoc-worker.py");
    const script = [
      "import importlib.util, types",
      "spec = importlib.util.spec_from_file_location('bw', r'''" + workerPath + "''')",
      "m = importlib.util.module_from_spec(spec)",
      "spec.loader.exec_module(m)",
      "NS = types.SimpleNamespace",
      "box = lambda x, y, x2, y2: NS(x=x, y=y, x2=x2, y2=y2)",
      "f_curve = NS(render_order=105)",
      "para = NS(render_order=100, xobj_id=None, box=box(60, 470, 440, 482), pdf_paragraph_composition=[",
      "  NS(pdf_line=None, pdf_same_style_characters=NS(pdf_character=[NS(render_order=100), NS(render_order=180)]), pdf_character=None, pdf_formula=None),",
      "  NS(pdf_line=None, pdf_same_style_characters=None, pdf_character=None, pdf_formula=NS(pdf_character=[NS(render_order=190)], pdf_curve=[f_curve], pdf_form=[])),",
      "])",
      "mx = m.paragraph_max_render_order(para)",
      "assert mx == 190, mx",
      "m.sync_paragraph_render_order(para, mx)",
      "assert para.render_order == 190 and f_curve.render_order == 190",
      "mk_curve = lambda ro, b, inst, **kw: NS(render_order=ro, box=b, xobj_id=kw.get('xobj_id'), passthrough_paint=kw.get('passthrough_paint'), stroke_path=kw.get('stroke_path', True), fill_background=kw.get('fill_background', False), ctm=kw.get('ctm'), graphic_state=NS(passthrough_per_char_instruction=inst))",
      "c_white = mk_curve(195, box(100, 464, 150, 466), '/GS1 gs 0 g 1 G 12 w', ctm=[1, 0, 0, 1, 0, 0])",
      "c_white_pt = mk_curve(200, box(120, 472, 160, 474), '1 1 1 RG 8 w S', passthrough_paint=True, stroke_path=False)",
      "c_black = mk_curve(205, box(100, 472, 150, 474), '0 G 12 w')",
      "c_fill = mk_curve(210, box(100, 472, 150, 474), '1 g 1 G 12 w', fill_background=True)",
      "c_other_xobj = mk_curve(215, box(100, 472, 150, 474), '0 0 0 0 K 10 w', xobj_id=2)",
      "assert m.is_pure_white_stroke_curve(c_white) == (True, 12.0)",
      "assert m.is_pure_white_stroke_curve(c_white_pt) == (True, 8.0)",
      "assert m.is_pure_white_stroke_curve(c_black)[0] is False",
      "assert m.is_pure_white_stroke_curve(c_fill)[0] is False",
      "page = NS(pdf_curve=[c_white, c_white_pt, c_black, c_fill, c_other_xobj])",
      "adjusted = m.lower_occluding_white_strokes(page, [para])",
      "assert adjusted == 2, adjusted",
      "assert c_white.render_order == 189 and c_white_pt.render_order == 189",
      "assert c_black.render_order == 205 and c_fill.render_order == 210 and c_other_xobj.render_order == 215",
      "print('OK')",
    ].join("\n");
    const python = process.platform === "win32" ? "python" : "python3";
    const result = spawnSync(python, ["-B", "-c", script], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr || result.stdout || "python check failed");
    assert(String(result.stdout || "").includes("OK"));
  }

  return {
    testBabelDocWorkerPreventsWhiteStrokeOcclusion,
    testBabelDocKeepsBibliographyEntriesInOriginalLayout,
    testBabelDocRegeneratesCachedTranslationAfterFailure,
    testBabelDocCompactAIResponseRestoresOriginalIDs,
    testBabelDocRecoversValidTextFromMalformedGeminiRows,
    testBabelDocReadsLegacyDevelopmentData,
    testNativePDFAndMediaUseExistingReaderData,
    testBabelDocUsesExistingMachineFormulaProtection,
    testBabelDocTranslationUsesLocalImageOCR,
    testBabelDocAdapterAndLayoutNonMerging,
    testBabelDocPackageHTTPInstallCustomDirAndRollback,
    testBabelDocSingleDownloadResumesInterruptedStream,
    testDocumentLevelCapabilityGatingAndHistoricalDocs,
    testUpdaterControllerAndAgentSupportBabelDoc
  };
};
