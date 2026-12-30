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

function migrationFixture() {
  const { context: host, U: prefs, Storage } = require("../harness").createTestContext();
  const disk = new MemoryStorage();
  const source = new Storage();
  const target = new Storage("/new");
  const file = "translation.zh.md";
  disk.text.set(source.path("1-TEST", file), "已有译文");
  host.IOUtils = {
    exists: p => disk.exists(p),
    getChildren: p => disk.list(p),
    makeDirectory: async () => {},
    copy: (from, to) => disk.copyTree(from, to),
    remove: p => disk.remove(p, true),
    readUTF8: p => disk.readText(p),
    stat: async p => {
      const info = await disk.stat(p);
      if (!info) throw new Error("文件缺失");
      return info;
    }
  };
  host.Services.prefs.savePrefFile = () => disk.text.set("/profile/prefs.js",
    'user_pref("extensions.litmtrans.storageParent", ' + JSON.stringify(prefs.getPref("storageParent")) + ');');
  return { host, prefs, disk, source, target, file };
}

async function testMigrationPreservesOriginalOnFailure() {
  const { host, prefs, disk, source, target, file } = migrationFixture();
  const copy = host.IOUtils.copy;
  host.IOUtils.copy = async (from, to) => {
    await copy(from, to);
    disk.text.set(target.path("1-TEST", file), "短");
  };
  await assert.rejects(source.migrateTo("/new"), /校验失败/);
  host.IOUtils.copy = copy;
  host.Services.prefs.savePrefFile = () => {};
  prefs.sleep = async () => { throw new Error("配置未落盘"); };
  await assert.rejects(source.migrateTo("/new"), /配置未落盘/);
  assert.equal(await disk.readText(source.path("1-TEST", file)), "已有译文");
  assert.equal(await disk.exists(target.root), false);
  assert.equal(prefs.getPref("storageParent", ""), "");
}

async function testMigrationRelinksCAJAndKeepsOfflineParser() {
  const { host, prefs, disk, source, target, file } = migrationFixture();
  const pdf = ["1-TEST", "caj-source", "source.pdf"];
  const item = { key: "LINK", libraryID: 1, attachmentLinkMode: 2, getFilePath: () => source.path(...pdf), save: async () => {} };
  host.Zotero.Items = { getAsync: async () => item };
  host.Zotero.Attachments = { LINK_MODE_LINKED_FILE: 2 };
  host.Zotero.DB = { executeTransaction: fn => fn() };
  disk.text.set(source.path(...pdf), "PDF");
  disk.text.set(source.path("1-TEST", "caj-source", "source.meta.json"), JSON.stringify({
    readerAttachmentMode: "linked-cache", generatedAttachmentID: 22, generatedAttachmentKey: item.key
  }));
  prefs.setPref("babelDocParserDir", "/offline/parser");
  const progressEvents = [];
  const warnings = await source.migrateTo("/new", event => progressEvents.push(event));
  assert.ok(progressEvents.length >= 2);
  assert.equal(progressEvents.at(-1).percent, 100);
  assert.match(warnings.join(""), /BabelDoc/);
  assert.equal(prefs.getPref("babelDocParserDir"), "/offline/parser");
  assert.equal(item.attachmentPath, target.path(...pdf));
  assert.equal(await disk.readText(target.path("1-TEST", file)), "已有译文");
  assert.equal(await disk.exists(source.root), false);
}

function testMinerUImageAssetValidation() {
  assert.deepEqual(
    MinerUInternals.localMarkdownImageTargets(
      "![figure](images/plot.jpg)\n![again](<images/plot.jpg>)\n![inline](data:image/png;base64,AA==)\n![remote](https://example.com/a.png)"
    ),
    ["images/plot.jpg"],
    "only MinerU-relative image targets require a packaged local asset"
  );
  assert.equal(MinerUInternals.extensionFromTarget("https://example.com/figure.final.PNG?download=1#page=2"), ".png");
  assert.equal(MinerUInternals.extensionFromTarget("images/figure%20one.jpg"), ".jpg");
}

async function testMinerUAutomaticPDFSplit() {
  assert.deepEqual(
    JSON.parse(JSON.stringify(MinerUInternals.planMinerUPageRanges(400))),
    [{ start: 0, end: 200, pageCount: 200 }, { start: 200, end: 400, pageCount: 200 }],
    "a boundary search must not create an avoidable extra upload"
  );
  const pageTexts = Array.from({ length: 401 }, (_, index) => `continued page ${index + 1},`);
  pageTexts[189] = "End of a complete section.";
  pageTexts[190] = "2 Methods";
  const semantic = MinerUInternals.planMinerUPageRanges(401, pageTexts);
  assert.equal(semantic.length, 3);
  assert.equal(semantic[0].end, 190, "a nearby semantic boundary should be preferred when part count stays constant");
  assert(semantic.every(part => part.pageCount <= 200));

  const source = await context.PDFLib.PDFDocument.create();
  for (let index = 0; index < 401; index++) source.addPage();
  const storage = new MemoryStorage();
  storage.stat = async () => { throw new Error("联网翻译不得读取参考文件"); };
  const sourcePath = "/mem/source.pdf";
  await storage.writeBytes(sourcePath, await source.save());
  const service = new MinerUService(storage, { getMinerUToken: () => "test" });
  const parts = await service.prepareUploadParts(sourcePath, "/mem/staging");
  assert.deepEqual(parts.map(part => part.pageCount), [200, 200, 1]);
  const toPDFRealmBytes = vm.runInContext("(value) => Uint8Array.from(value)", context);
  for (const part of parts) {
    const pdf = await context.PDFLib.PDFDocument.load(
      toPDFRealmBytes(await storage.readBytes(part.filePath))
    );
    assert.equal(pdf.getPageCount(), part.pageCount, "every generated upload part must preserve its planned pages");
  }

  const originalLoad = context.PDFLib.PDFDocument.load;
  const loadOptions = [];
  try {
    context.PDFLib.PDFDocument.load = async (_bytes, options) => {
      loadOptions.push(options);
      return { isEncrypted: true, getPageCount: () => 3 };
    };
    const encryptedOriginal = await service.prepareUploadParts(sourcePath, "/mem/encrypted");
    assert.deepEqual(
      JSON.parse(JSON.stringify(encryptedOriginal)),
      [{ filePath: sourcePath, start: 0, end: 3, pageCount: 3, temporary: false }],
      "a passwordless permissions-encrypted PDF under the limit must upload unchanged"
    );
    assert.equal(loadOptions.at(-1).ignoreEncryption, true, "page counting must accept PDF permission encryption");

    context.PDFLib.PDFDocument.load = async () => ({ isEncrypted: true, getPageCount: () => 201 });
    await assert.rejects(
      () => service.prepareUploadParts(sourcePath, "/mem/encrypted-long"),
      /无法安全拆分此类文件/
    );
  }
  finally {
    context.PDFLib.PDFDocument.load = originalLoad;
  }

  const rebased = MinerUInternals.rebaseMinerUPayload(
    { page_idx: 0, blocks: [{ page_index: 2, image_path: "images/a.png" }] },
    200,
    { "images/a.png": "assets/p002-a.png" }
  );
  assert.equal(rebased.page_idx, 200);
  assert.equal(rebased.blocks[0].page_index, 202);
  assert.equal(rebased.blocks[0].image_path, "assets/p002-a.png");
}

async function testLegacyStorageMigration() {
  const originalIOUtils = context.IOUtils;
  const existing = new Set(["/profile/ai-literature-translator"]);
  const moves = [];
  context.IOUtils = {
    async exists(file) { return existing.has(file); },
    async move(source, destination) {
      moves.push([source, destination]);
      existing.delete(source);
      existing.add(destination);
    }
  };
  try {
    const storage = new context.LitMTrans.Storage();
    await storage.migrateLegacyRoot();
    assert.deepEqual(
      moves,
      [["/profile/ai-literature-translator", "/profile/litmtrans"]],
      "an existing cache root must move to the LitMTrans directory before use"
    );
  }
  finally {
    context.IOUtils = originalIOUtils;
  }
}

async function testAtomicPDFWritePreservesExistingFileOnError() {
  const originalIOUtils = context.IOUtils;
  const target = "/output/comparison.pdf";
  const files = new Map([[target, [1, 2, 3]]]);
  let failure = true;
  context.IOUtils = {
    async write(file, bytes, { tmpPath }) {
      assert(tmpPath && tmpPath.startsWith(target + ".") && tmpPath !== target);
      files.set(tmpPath, Array.from(bytes));
      if (failure) throw new Error("write interrupted");
      files.set(file, files.get(tmpPath));
      files.delete(tmpPath);
    },
    async remove(file) { files.delete(file); }
  };
  try {
    const storage = new context.LitMTrans.Storage();
    storage.ensureDir = async () => {};
    await assert.rejects(storage.writeBytes(target, [4, 5, 6], { atomic: true }), /write interrupted/);
    assert.deepEqual([...files], [[target, [1, 2, 3]]]);
    failure = false;
    await storage.writeBytes(target, [4, 5, 6], { atomic: true });
    assert.deepEqual([...files], [[target, [4, 5, 6]]]);
  } finally {
    context.IOUtils = originalIOUtils;
  }
}

function testLegacySecretMigration() {
  const originalLogins = context.Services.logins;
  context.Services.logins = {
    findLogins(origin, _formActionOrigin, realm) {
      if (origin === "chrome://ai-literature-translator" && realm === "AI Literature Translator") {
        return [{ username: "mineru", password: "legacy-token" }];
      }
      return [];
    }
  };
  try {
    const secrets = new context.LitMTrans.Secrets();
    let migrated = null;
    secrets.set = (name, value) => {
      migrated = { name, value };
      return true;
    };
    assert.equal(secrets.get("mineru"), "legacy-token");
    assert.deepEqual(migrated, { name: "mineru", value: "legacy-token" });
  }
  finally {
    context.Services.logins = originalLogins;
  }
}

function testPortableMinerUZipFallback() {
  const archive = MinerUInternals.readPortableZip(oneEntryZip("nested/model.json", '{"stable":true}'));
  const decoded = MinerUInternals.readPortableZipEntry(archive, "nested/model.json");
  assert.equal(Buffer.from(decoded).toString("utf8"), '{"stable":true}', "portable ZIP fallback must decode raw-DEFLATE entries");
  const zip64 = MinerUInternals.readPortableZip(oneEntryZip64("nested/zip64.json", '{"zip64":true}'));
  const decodedZip64 = MinerUInternals.readPortableZipEntry(zip64, "nested/zip64.json");
  assert.equal(Buffer.from(decodedZip64).toString("utf8"), '{"zip64":true}', "portable ZIP fallback must decode ZIP64 entries");
}

async function testDeletedZoteroItemsClearDocumentCaches() {
  const storage = {
    documentsRoot: "/profile/litmtrans/documents",
    async exists() { return false; },
    async list() { return ["/profile/litmtrans/documents/1-ATTACH", "/profile/litmtrans/documents/1-KEEP"]; },
    async readJSON(file, fallback) {
      const records = {
        "/profile/litmtrans/documents/1-ATTACH/document.json": { itemID: 41, parentItemID: 40 },
        "/profile/litmtrans/documents/1-KEEP/document.json": { itemID: 51, parentItemID: 50 }
      };
      return records[file] || fallback;
    },
    async remove(directory, recursive) {
      assert.equal(recursive, true, "deleted document cache must be removed recursively");
      removed.push(directory);
    }
  };
  const removed = [];
  const cleared = await context.LitMTrans.Storage.prototype.clearDocumentsForDeletedItemIDs.call(storage, [40]);
  assert.deepEqual(cleared, ["1-ATTACH"], "deleting a parent item must remove its attachment cache");
  assert.deepEqual(removed, ["/profile/litmtrans/documents/1-ATTACH"]);

  const controller = context.LitMTrans.createController({ id: "litmtrans@local", version: "1.0.0", rootURI: "file:///plugin/" });
  const originalNotifier = context.Zotero.Notifier;
  const registrations = [];
  const stopped = [];
  context.Zotero.Notifier = {
    registerObserver(observer, types, id) { registrations.push({ observer, types, id }); return 73; },
    unregisterObserver(id) { registrations.push({ unregistered: id }); }
  };
  controller.storage = { clearDocumentsForDeletedItemIDs: async ids => { stopped.push(`cleared:${ids.join(",")}`); return ["1-ATTACH"]; } };
  controller.stopOperations = tabID => stopped.push(`stopped:${tabID}`);
  controller.cleanupTab = tabID => stopped.push(`closed:${tabID}`);
  try {
    assert(controller.registerItemDeletionObserver(), "the controller must register an item notifier");
    registrations[0].observer.notify("trash", "item", [41]);
    await Promise.resolve();
    assert.deepEqual(stopped, ["stopped:litmtrans-41", "closed:litmtrans-41", "cleared:41"], "moving an item to the Zotero trash must clear its cache immediately");
    assert.equal(controller.itemNotifierID, 73, "the notifier registration ID must be retained for shutdown cleanup");
  }
  finally {
    context.Zotero.Notifier = originalNotifier;
  }
}

async function testDeepSeekWebPagesCacheAndClearTemp() {
  const files = new Map([
    ["/profile/litmtrans/documents/1-ATTACH/deepseek-web/session.json", JSON.stringify({ documentID: "1-ATTACH", url: "https://chat.deepseek.com/123" })],
    ["/profile/litmtrans/documents/1-ATTACH/deepseek-web/pages-v3/Page_01.jpg", "image-bytes-1"],
    ["/profile/litmtrans/documents/1-ATTACH/deepseek-web/pages-v3/Page_02.jpg", "image-bytes-2"],
    ["/profile/litmtrans/documents/1-ATTACH/document.json", JSON.stringify({ itemID: 40 })],
    ["/custom/babeldoc-parser/package-manifest.json", JSON.stringify({ schema: "litmtrans-babeldoc-parser-v1" })]
  ]);
  const cache = `/custom/.babeldoc-downloads/${"a".repeat(64)}`;
  const recent = `${cache}/${"b".repeat(64)}.zip`;
  const expired = `${cache}/${"c".repeat(64)}.zip`;
  const manual = `${cache}/manual.zip`;
  files.set(recent, "partial");
  files.set(expired, "old");
  files.set(manual, "keep");
  const removedPaths = [];
  let recordedBytes = 0;

  const mockStorage = {
    root: "/profile/litmtrans",
    documentsRoot: "/profile/litmtrans/documents",
    tempRoot: "/profile/litmtrans-tmp",
    formatBytes(bytes) { return `${bytes} B`; },
    documentDir(id) { return `/profile/litmtrans/documents/${id}`; },
    defaultBabelDocParserDir() { return "/profile/litmtrans/babeldoc-parser"; },
    babelDocParserDir() { return "/custom/babeldoc-parser"; },
    async exists(p) {
      return p === "/profile/litmtrans/documents"
        || p === "/profile/litmtrans-tmp"
        || p === "/profile/litmtrans/documents/1-ATTACH"
        || p === "/profile/litmtrans/documents/1-ATTACH/deepseek-web"
        || p === "/profile/litmtrans/documents/1-ATTACH/deepseek-web/pages-v3"
        || files.has(p);
    },
    async list(dir) {
      if (dir === "/custom/.babeldoc-downloads") return [cache];
      if (dir === cache) return [recent, expired, manual];
      if (dir === "/profile/litmtrans/documents") return ["/profile/litmtrans/documents/1-ATTACH"];
      if (dir === "/profile/litmtrans/documents/1-ATTACH") return [
        "/profile/litmtrans/documents/1-ATTACH/deepseek-web",
        "/profile/litmtrans/documents/1-ATTACH/document.json"
      ];
      if (dir === "/profile/litmtrans/documents/1-ATTACH/deepseek-web") return [
        "/profile/litmtrans/documents/1-ATTACH/deepseek-web/session.json",
        "/profile/litmtrans/documents/1-ATTACH/deepseek-web/pages-v3"
      ];
      if (dir === "/profile/litmtrans/documents/1-ATTACH/deepseek-web/pages-v3") return [
        "/profile/litmtrans/documents/1-ATTACH/deepseek-web/pages-v3/Page_01.jpg",
        "/profile/litmtrans/documents/1-ATTACH/deepseek-web/pages-v3/Page_02.jpg"
      ];
      return [];
    },
    async stat(p) {
      if (p === recent && files.has(p)) return { type: "regular", size: 7, lastModified: Date.now() };
      if (p.endsWith("pages-v3") || p.endsWith("deepseek-web") || p.endsWith("1-ATTACH") || p === "/profile/litmtrans/documents" || p === "/profile/litmtrans-tmp") {
        return { type: "directory" };
      }
      if (files.has(p)) {
        return { type: "regular", size: files.get(p).length, lastModified: 1000 };
      }
      return null;
    },
    async dirStats(p) {
      if (p === "/profile/litmtrans-tmp") return { bytes: 0, files: 0, formatted: "0 B" };
      if (p === "/custom/babeldoc-parser") return { bytes: 900, files: 2, formatted: "900 B" };
      if (p.endsWith("deepseek-web")) {
        const sessionBytes = files.get("/profile/litmtrans/documents/1-ATTACH/deepseek-web/session.json").length;
        return { bytes: 26 + sessionBytes, files: 3, formatted: `${26 + sessionBytes} B` };
      }
      if (p.endsWith("pages-v3")) return { bytes: 26, files: 2, formatted: "26 B" };
      return { bytes: 0, files: 0, formatted: "0 B" };
    },
    async readJSON(p) {
      if (files.has(p)) return JSON.parse(files.get(p));
      return null;
    },
    async remove(p, recursive) {
      removedPaths.push(p);
      files.delete(p);
    },
    async ensureDir() {},
    getDeepSeekWebPagesCacheBytes() { return recordedBytes; },
    setDeepSeekWebPagesCacheBytes(b) { recordedBytes = b; return b; },
    adjustDeepSeekWebPagesCacheBytes(delta) {
      return context.LitMTrans.Storage.prototype.adjustDeepSeekWebPagesCacheBytes.call(this, delta);
    },
    deepSeekWebPagesStatsAtDocumentDir(docDir) {
      return context.LitMTrans.Storage.prototype.deepSeekWebPagesStatsAtDocumentDir.call(this, docDir);
    }
  };

  // 1. 测试 getStorageSummary：切图汇总进 tempTotalBytes，session.json 归入 chat
  const summary = await context.LitMTrans.Storage.prototype.getStorageSummary.call(mockStorage);
  assert.equal(summary.babelDocDownloadBytes, 10);
  assert.equal(summary.tempTotalBytes, 36);
  assert.equal(summary.babelDocPackages[0].dir, "/custom/babeldoc-parser");
  assert.equal(summary.tempFilesCount, 4);
  const doc = summary.documents[0];
  const webCat = doc.categories.find(c => c.key === "deepseekWeb");
  assert(webCat && webCat.bytes === 26 && webCat.files === 2, "deepseekWeb category must reflect page images");
  const chatCat = doc.categories.find(c => c.key === "chat");
  assert(chatCat && chatCat.files >= 1, "session.json must be categorized into chat, not deepseekWeb");
  assert(!doc.categories.some(c => c.key === "model"), "document.json must not be categorized as a removable model cache");
  assert.equal(summary.babelDocTotalBytes, 900, "the installed custom parser package must be included");
  assert.equal(
    summary.documentsPrimaryBytes + summary.cajActiveBytes + summary.orphanedCoreBytes + summary.tempTotalBytes + summary.edgeLocalTotalBytes + summary.babelDocTotalBytes + (summary.runtimeTotalBytes || 0),
    summary.totalBytes,
    "storage chart partitions must add up to the displayed total without overlap"
  );

  // 2. 测试 clearTempFiles 联动清理且保护 session.json
  const clearRes = await context.LitMTrans.Storage.prototype.clearTempFiles.call(mockStorage);
  assert.equal(clearRes.clearedBytes, 26, "clearedBytes must include cleaned page images");
  assert(removedPaths.includes("/profile/litmtrans/documents/1-ATTACH/deepseek-web/pages-v3"), "pages-v3 folder must be removed");
  assert(!removedPaths.includes("/profile/litmtrans/documents/1-ATTACH/deepseek-web/session.json"), "session.json MUST NOT be removed");
  assert(!removedPaths.includes("/profile/litmtrans/documents/1-ATTACH/deepseek-web"), "entire deepseek-web directory MUST NOT be removed");
  assert(files.has("/profile/litmtrans/documents/1-ATTACH/deepseek-web/session.json"), "session.json must survive");

  assert(files.has(recent) && files.has(expired));
  await context.LitMTrans.Storage.babelDocDownloads(mockStorage, Date.now() - 7 * 86400000);
  assert(files.has(recent) && !files.has(expired));
  await context.LitMTrans.Storage.prototype.clearTempFiles.call(mockStorage, true);
  assert(!files.has(recent) && files.has(manual));
  await assert.rejects(context.LitMTrans.Storage.prototype.uninstallBabelDoc.call(mockStorage, "/custom"), /安装目录/);

  // 3. 测试 clearDocumentSubcategory("deepseekWeb") 保护 session.json
  files.set("/profile/litmtrans/documents/1-ATTACH/deepseek-web/pages-v3", "dummy");
  recordedBytes = 26;
  const subResult = await context.LitMTrans.Storage.prototype.clearDocumentSubcategory.call(mockStorage, "1-ATTACH", "deepseekWeb");
  assert(subResult.cleared, "clearDocumentSubcategory must succeed");
  assert(!removedPaths.includes("/profile/litmtrans/documents/1-ATTACH/deepseek-web/session.json"), "session.json must still not be removed by subcategory clear");
  assert.equal(recordedBytes, 0, "clearing one document's page cache must decrement the cache ledger");

  await context.LitMTrans.Storage.prototype.clearDocumentSubcategory.call(mockStorage, "1-ATTACH", "model");
  assert(files.has("/profile/litmtrans/documents/1-ATTACH/document.json"), "model cleanup must preserve document identity metadata");

  // 4. 测试 1.5GB 切图增量记账与冷却告警
  context.LitMTrans.Storage.prototype.recordDeepSeekWebPagesWritten.call(mockStorage, 1500 * 1024 * 1024);
  assert.equal(recordedBytes, 1500 * 1024 * 1024, "recording written bytes must accumulate");
  assert.equal(context.LitMTrans.Storage.prototype.shouldAlertDeepSeekWebCache.call(mockStorage, recordedBytes), false, "under 1.5GB must not alert");

  context.LitMTrans.Storage.prototype.recordDeepSeekWebPagesWritten.call(mockStorage, 100 * 1024 * 1024);
  assert.equal(recordedBytes, 1600 * 1024 * 1024, "recording written bytes must continue accumulating");
  assert.equal(context.LitMTrans.Storage.prototype.shouldAlertDeepSeekWebCache.call(mockStorage, recordedBytes), true, "1600MB must trigger alert");

  context.LitMTrans.Storage.prototype.adjustDeepSeekWebPagesCacheBytes.call(mockStorage, -200 * 1024 * 1024);
  assert.equal(recordedBytes, 1400 * 1024 * 1024, "removed page caches must be deducted from the cache ledger");
  assert.equal(context.LitMTrans.Storage.prototype.shouldAlertDeepSeekWebCache.call(mockStorage, recordedBytes), false, "removing caches below the threshold must clear the alert condition");

  context.LitMTrans.Storage.prototype.dismissDeepSeekWebCacheAlert.call(mockStorage, 3 * 86400 * 1000);
  assert.equal(context.LitMTrans.Storage.prototype.shouldAlertDeepSeekWebCache.call(mockStorage, recordedBytes), false, "dismissed alert must be silenced during cooldown");
}

  return {
    testMigrationPreservesOriginalOnFailure,
    testMigrationRelinksCAJAndKeepsOfflineParser,
    testMinerUImageAssetValidation,
    testMinerUAutomaticPDFSplit,
    testLegacyStorageMigration,
    testAtomicPDFWritePreservesExistingFileOnError,
    testLegacySecretMigration,
    testPortableMinerUZipFallback,
    testDeletedZoteroItemsClearDocumentCaches,
    testDeepSeekWebPagesCacheAndClearTemp,
  };
};
