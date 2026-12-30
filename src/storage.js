(function (global) {
  "use strict";

  const LitMTrans = global.LitMTrans = global.LitMTrans || {};
  const U = LitMTrans.Utils;

  const PAGE_CACHE_ALERT_THRESHOLD_BYTES = 1.5 * 1024 * 1024 * 1024; // 1.5 GB
  const PAGE_CACHE_ALERT_COOLDOWN_MS = 3 * 24 * 60 * 60 * 1000; // 3 天
  // 与当前内置镜像清单对应的基线版本号；每次在代码中更新 LOCAL_OCR_DEFAULTS 时应同步递增
  const LOCAL_OCR_BUILTIN_REVISION = 3;
  const LOCAL_OCR_DEFAULTS = Object.freeze({
    version: "v1",
    files: {
      "ort-wasm-simd-threaded.jsep.mjs": {
        size: 47250,
        sha256: "7838b4b2e77d6f1a739cd0de800e7f18a089328b365e6af4d416a88a94fd7fd3",
        urls: [
          "https://gitee.com/SRT117/LitMTrans-Zotero/releases/download/local-ocr-v1/ort-wasm-simd-threaded.jsep.mjs",
          "https://registry.npmmirror.com/onnxruntime-web/1.31.1/files/dist/ort-wasm-simd-threaded.jsep.mjs",
          "https://github.com/SRT117/LitMTrans-Zotero/releases/download/local-ocr-v1/ort-wasm-simd-threaded.jsep.mjs"
        ]
      },
      "ort-wasm-simd-threaded.jsep.wasm": {
        size: 29520971,
        sha256: "5ab8361783822d02a57d1e97cf2514bceb451a628f2b29ae0d7b6e618201ff8f",
        urls: [
          "https://gitee.com/SRT117/LitMTrans-Zotero/releases/download/local-ocr-v1/ort-wasm-simd-threaded.jsep.wasm",
          "https://registry.npmmirror.com/onnxruntime-web/1.31.1/files/dist/ort-wasm-simd-threaded.jsep.wasm",
          "https://github.com/SRT117/LitMTrans-Zotero/releases/download/local-ocr-v1/ort-wasm-simd-threaded.jsep.wasm"
        ]
      },
      "PP-OCRv6_tiny_det_onnx_infer.tar": {
        size: 1792000,
        sha256: "ff6ab415b0a6e0c488550f2fb5d5046f1719848df220b2dc21b56402a65bc05d",
        urls: [
          "https://gitee.com/SRT117/LitMTrans-Zotero/releases/download/local-ocr-v1/PP-OCRv6_tiny_det_onnx_infer.tar",
          "https://paddle-model-ecology.bj.bcebos.com/paddlex/official_inference_model/paddle3.0.0/PP-OCRv6_tiny_det_onnx_infer.tar",
          "https://github.com/SRT117/LitMTrans-Zotero/releases/download/local-ocr-v1/PP-OCRv6_tiny_det_onnx_infer.tar"
        ]
      },
      "PP-OCRv6_tiny_rec_onnx_infer.tar": {
        size: 4526080,
        sha256: "1e13b22717b1edd89d4cde4fda272b6c17d5b505c97c2baea99da1a3a2d54b29",
        urls: [
          "https://gitee.com/SRT117/LitMTrans-Zotero/releases/download/local-ocr-v1/PP-OCRv6_tiny_rec_onnx_infer.tar",
          "https://paddle-model-ecology.bj.bcebos.com/paddlex/official_inference_model/paddle3.0.0/PP-OCRv6_tiny_rec_onnx_infer.tar",
          "https://github.com/SRT117/LitMTrans-Zotero/releases/download/local-ocr-v1/PP-OCRv6_tiny_rec_onnx_infer.tar"
        ]
      }
    }
  });
  const LOCAL_OCR_DEFAULTS_DIGEST = (() => {
    const text = JSON.stringify(LOCAL_OCR_DEFAULTS);
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    return `fnv1a-${(hash >>> 0).toString(16).padStart(8, "0")}`;
  })();

  const BABELDOC_PARSER_BUILTIN_REVISION = 5;
  const BABELDOC_PARSER_DEFAULTS = Object.freeze({
    "version": "1.2.0",
    "fileName": "litmtrans-babeldoc-parser-assets-v1.zip",
    "size": 223990751,
    "sha256": "040759226e1f519e3c9f829288b927c13b1d1542abd6e092eef8eab06ee3ce0c",
    "urls": [
      "https://gitcode.com/SRT117/LitMTrans-Zotero-data/releases/download/babeldoc-parser-v1/litmtrans-babeldoc-parser-assets-v1.zip"
    ],
    "offline": {
      "runtimes": {
        "windows-x64": {
          "url": "https://gitcode.com/SRT117/LitMTrans-Zotero-data/releases/download/babeldoc-parser-v1/litmtrans-babeldoc-python-windows-x64.zip",
          "size": 243248546,
          "sha256": "205b65a745c7270c851d43c56597e9ee48e4beace0ed9ab8cec498b6d8b2ca8f"
        },
        "macos-x64": {
          "url": "https://gitcode.com/SRT117/LitMTrans-Zotero-data/releases/download/babeldoc-parser-v1/litmtrans-babeldoc-python-macos-x64.zip",
          "size": 248830343,
          "sha256": "61e1d6b789fc24dda786e5101cce7ccd9e8bba270588fcacab632cab6035187b"
        },
        "macos-arm64": {
          "url": "https://gitcode.com/SRT117/LitMTrans-Zotero-data/releases/download/babeldoc-parser-v1/litmtrans-babeldoc-python-macos-arm64.zip",
          "size": 233825240,
          "sha256": "2c651c86633afa8503a311943eef9d736ba0f8b421db3c94b13b086e05d6a99e"
        },
        "linux-x64-gnu": {
          "url": "https://gitcode.com/SRT117/LitMTrans-Zotero-data/releases/download/babeldoc-parser-v1/litmtrans-babeldoc-python-linux-x64-gnu.zip",
          "size": 342424863,
          "sha256": "e08db28c3139b16ac69b62bb16919572b23a74edd6c35164a60f31eb68e56fed"
        },
        "linux-arm64-gnu": {
          "url": "https://gitcode.com/SRT117/LitMTrans-Zotero-data/releases/download/babeldoc-parser-v1/litmtrans-babeldoc-python-linux-arm64-gnu.zip",
          "size": 292200893,
          "sha256": "a52f4031709f35e05d25c4ca115c05ad682f45b8372a5c85b5c42117469a4804"
        }
      }
    }
  });

  const BABELDOC_PARSER_DEFAULTS_DIGEST = (() => {
    const text = JSON.stringify(BABELDOC_PARSER_DEFAULTS);
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    return `fnv1a-${(hash >>> 0).toString(16).padStart(8, "0")}`;
  })();

  function classifyDocumentRootFile(name) {
    if (name === "document.json" || name === "generated-pdfs.json" || name === "parser-publication.json") return "metadata";
    if (name === "asset-map.json" || name === "image-map.json") return "images";
    if (name === "mineru-task.json" || name === "paddle-task.json" || name === "paddle-line-task.json" || name === "babeldoc-task.json" || name === "babeldoc-result.json") return "mineruResult";
    if (name.endsWith(".json") || name.endsWith(".md")) return "model";
    return "other";
  }

  const BABELDOC_PACKAGE_FILES = ["python", "assets", "worker", "licenses", "python-runtime.json", "THIRD_PARTY_NOTICES.md", "package-manifest.json"];

  function storagePath(path) {
    const value = String(path || "").replace(/\\/g, "/").replace(/\/+$/, "");
    return Zotero.isWin ? value.toLowerCase() : value;
  }

  async function copyVerified(from, to, onProgress = null) {
    const rootInfo = await IOUtils.stat(from);
    if (rootInfo.type !== "directory") {
      await IOUtils.copy(from, to, { noOverwrite: true });
      const destInfo = await IOUtils.stat(to);
      if (destInfo.type !== rootInfo.type || destInfo.size !== rootInfo.size) {
        throw new Error("复制校验失败：" + from);
      }
      if (onProgress) onProgress(rootInfo.size || 0);
      return;
    }
    const dirs = [to];
    const files = [];
    const stack = [[from, to]];
    while (stack.length) {
      const [srcDir, destDir] = stack.pop();
      for (const child of await IOUtils.getChildren(srcDir)) {
        const destChild = PathUtils.join(destDir, PathUtils.filename(child));
        const info = await IOUtils.stat(child);
        if (info.type === "directory") {
          dirs.push(destChild);
          stack.push([child, destChild]);
        } else {
          files.push([child, destChild, info.size || 0]);
        }
      }
    }
    for (const dir of dirs) {
      await IOUtils.makeDirectory(dir, { createAncestors: true, ignoreExisting: true });
    }
    // 批量复制并逐项核对大小，同时回调实时进度。
    for (let i = 0; i < files.length; i += 16) {
      await Promise.all(files.slice(i, i + 16).map(async ([source, dest, size]) => {
        await IOUtils.copy(source, dest, { noOverwrite: true });
        const destInfo = await IOUtils.stat(dest);
        if (destInfo.type === "directory" || destInfo.size !== size) {
          throw new Error("复制校验失败：" + source);
        }
        if (onProgress) onProgress(size);
      }));
    }
  }

  class Storage {
    static parent() {
      return U.getPref?.("storageParent", "") || Zotero.Profile.dir;
    }

    constructor(parent = Storage.parent()) {
      this.root = PathUtils.join(parent, "litmtrans");
      this.legacyRoot = PathUtils.join(Zotero.Profile.dir, "ai-literature-translator");
      this.documentsRoot = PathUtils.join(this.root, "documents");
      // ZIP extraction can create deeply nested MinerU asset paths. Keep the
      // transient workspace outside the document hierarchy so Windows path
      // limits do not depend on the user's profile/project location.
      this.tempRoot = PathUtils.join(parent, "litmtrans-tmp");
      this.runtimeRoot = PathUtils.join(this.root, "runtime");
      this._resourceRegistered = false;
      this._appendQueues = new Map();
    }

    async checkDestination(parent) {
      const target = new Storage(parent);
      for (const source of [this.root, this.tempRoot, this.babelDocParserDir()]) {
        if ((storagePath(parent) + "/").startsWith(storagePath(source) + "/")) throw new Error("请在原数据目录和解析包目录之外选择文件夹。");
      }
      for (const path of [target.root, target.tempRoot]) {
        if (await IOUtils.exists(path)) throw new Error(`目录已存在，请另选文件夹以免覆盖数据：${path}`);
      }
      return target;
    }

    async relinkCAJ(target) {
      const links = [];
      for (const dir of await IOUtils.getChildren(target.documentsRoot)) {
        const id = PathUtils.filename(dir);
        const source = this.parseDocumentID(id);
        if (!source) continue;
        const meta = await target.readJSON(target.path(id, "caj-source", "source.meta.json"));
        if (meta?.readerAttachmentMode !== "linked-cache" || !meta.generatedAttachmentID) continue;
        const item = await Zotero.Items.getAsync(meta.generatedAttachmentID);
        if (!item || item.deleted || item.libraryID !== source.libraryID || item.key !== meta.generatedAttachmentKey
          || item.attachmentLinkMode !== Zotero.Attachments.LINK_MODE_LINKED_FILE) continue;
        const oldPath = this.path(id, "caj-source", "source.pdf");
        const newPath = target.path(id, "caj-source", "source.pdf");
        if (storagePath(item.getFilePath()) !== storagePath(oldPath) || !await IOUtils.exists(newPath)) continue;
        links.push({ item, newPath });
      }
      if (!links.length) return;
      await Zotero.DB.executeTransaction(async () => {
        for (const { item, newPath } of links) {
          item.attachmentPath = newPath;
          await item.save({ skipDateModifiedUpdate: true, skipSyncedUpdate: true });
        }
      });
    }

    async switchLocation(target, parser) {
      const parent = PathUtils.parent(target.root);
      const oldParent = U.getPref("storageParent", "");
      const configured = U.getPref("babelDocParserDir", "");
      try {
        U.setPref("babelDocParserDir", parser);
        U.setPref("storageParent", parent);
        Services.prefs.savePrefFile(null);
        // savePrefFile可能异步写盘，确认新路径已保存再改附件和清理旧目录。
        const path = PathUtils.join(Zotero.Profile.dir, "prefs.js");
        const expected = 'user_pref("extensions.litmtrans.storageParent", ' + JSON.stringify(parent) + ');';
        const deadline = Date.now() + 5000;
        while (!(await IOUtils.readUTF8(path)).includes(expected)) {
          if (Date.now() >= deadline) throw new Error("未能保存数据目录，请检查Zotero配置目录的可用空间和写入权限。");
          await U.sleep(100);
        }
        await this.relinkCAJ(target);
      } catch (error) {
        U.setPref("storageParent", oldParent);
        U.setPref("babelDocParserDir", configured);
        Services.prefs.savePrefFile(null);
        throw error;
      }
    }

    relocatedParser(target) {
      const parser = this.babelDocParserDir();
      return storagePath(parser).startsWith(storagePath(this.root) + "/")
        ? target.root + parser.slice(this.root.length) : parser;
    }

    async recoverLocation(selected) {
      const parent = PathUtils.filename(selected).toLowerCase() === "litmtrans" ? PathUtils.parent(selected) : selected;
      const target = new Storage(parent);
      if ((await target.stat(target.documentsRoot))?.type !== "directory") {
        throw new Error("未找到已有数据，请选择包含documents的litmtrans文件夹。");
      }
      const parser = this.relocatedParser(target);
      await this.switchLocation(target, parser === target.defaultBabelDocParserDir() ? "" : parser);
      return target;
    }

    async migrateTo(parent, onProgress = null) {
      const target = await this.checkDestination(parent);
      const parser = this.babelDocParserDir();
      const cleanup = [this.root, this.tempRoot];
      const created = [];
      const warnings = [];
      const report = typeof onProgress === "function" ? onProgress : null;
      let totalBytes = 0;
      let copiedBytes = 0;
      let lastReportAt = 0;
      const emitProgress = (label, percent, force = false) => {
        if (!report) return;
        const now = Date.now();
        if (!force && now - lastReportAt < 100) return;
        lastReportAt = now;
        try { report({ label, percent: Math.max(0, Math.min(100, Math.round(percent))) }); }
        catch (_) {}
      };
      const addBytes = delta => {
        copiedBytes += delta;
        const ratio = totalBytes > 0 ? Math.min(1, copiedBytes / totalBytes) : 0;
        const text = totalBytes > 0
          ? `正在复制并校验：${this.formatBytes(copiedBytes)} / ${this.formatBytes(totalBytes)}`
          : "正在复制并校验文件...";
        emitProgress(text, 5 + ratio * 85);
      };
      try {
        emitProgress("正在统计待迁移文件...", 2, true);
        if (report) {
          const calcSize = async p => {
            if (!await IOUtils.exists(p)) return 0;
            const info = await IOUtils.stat(p);
            if (info.type !== "directory") return info.size || 0;
            let sum = 0;
            const stack = [p];
            while (stack.length) {
              const dir = stack.pop();
              for (const child of await IOUtils.getChildren(dir)) {
                const st = await IOUtils.stat(child);
                if (st.type === "directory") stack.push(child);
                else sum += st.size || 0;
              }
            }
            return sum;
          };
          totalBytes += await calcSize(this.root);
          totalBytes += await calcSize(this.tempRoot);
        }
        // 启动时尚无服务写入，跨盘直接复制到目标盘，不在原盘创建副本。
        for (const [from, to] of [[this.root, target.root], [this.tempRoot, target.tempRoot]]) {
          await IOUtils.makeDirectory(to, { ignoreExisting: false });
          created.push(to);
          if (from === this.tempRoot && !await IOUtils.exists(from)) continue;
          for (const child of await IOUtils.getChildren(from)) {
            await copyVerified(child, PathUtils.join(to, PathUtils.filename(child)), addBytes);
          }
        }
        let newParser = this.relocatedParser(target);
        if (newParser === parser && !Storage.isBabelDocPackageManifest(await this.readJSON(PathUtils.join(parser, "package-manifest.json")))) {
          warnings.push("未能读取自选BabelDoc解析包，已保留原路径：" + parser);
        } else if (newParser === parser) {
          newParser = await IOUtils.exists(target.defaultBabelDocParserDir())
            ? PathUtils.join(target.root, "babeldoc-custom") : target.defaultBabelDocParserDir();
          await IOUtils.makeDirectory(newParser, { ignoreExisting: false });
          emitProgress("正在迁移自选 BabelDoc 解析包...", 91, true);
          // 自选目录可能混有其他文件，只迁移解析包自身的内容。
          for (const name of BABELDOC_PACKAGE_FILES) {
            const source = PathUtils.join(parser, name);
            if (!await IOUtils.exists(source)) continue;
            await copyVerified(source, PathUtils.join(newParser, name));
            cleanup.push(source);
          }
          for await (const file of Storage.babelDocArchives(this, PathUtils.parent(parser))) {
            const output = PathUtils.join(target.root, ".babeldoc-downloads", PathUtils.filename(PathUtils.parent(file)));
            await this.ensureDir(output);
            const destination = PathUtils.join(output, PathUtils.filename(file));
            if (await IOUtils.exists(destination)) continue;
            await copyVerified(file, destination);
            cleanup.push(file);
          }
        }
        emitProgress("正在切换数据目录并更新附件链接...", 94, true);
        await this.switchLocation(target, newParser === target.defaultBabelDocParserDir() ? "" : newParser);
      } catch (error) {
        for (const path of created) await IOUtils.remove(path, { recursive: true, ignoreAbsent: true }).catch(() => {});
        throw error;
      }
      emitProgress("正在清理旧数据...", 97, true);
      const remaining = [];
      for (const path of cleanup) {
        try { await IOUtils.remove(path, { recursive: true, ignoreAbsent: true }); }
        catch (_) { remaining.push(path); }
      }
      if (remaining.length) warnings.push("以下旧文件未能清理：\n" + remaining.join("\n"));
      emitProgress("迁移完成", 100, true);
      return warnings;
    }

    beginActivity() {
      if (this._cacheCleanup) throw new Error("正在清理缓存，请稍后重试任务");
      this._cacheActivities = (this._cacheActivities || 0) + 1;
      return () => { this._cacheActivities--; };
    }

    async assertDocumentCleanupAllowed(itemOrID) {
      if (await this.exists(PathUtils.join(this.documentDir(itemOrID), "parser-publication.json"))) {
        throw new Error("文献正在解析或恢复，请完成后再清理缓存");
      }
    }

    async init() {
      if (!U.getPref?.("storageParent", "")) await this.migrateLegacyRoot();
      await this.ensureDir(this.root);
      await this.ensureDir(this.documentsRoot);
      await this.ensureDir(this.tempRoot);
      await Storage.babelDocDownloads(this, Date.now() - 7 * 86400000).catch(() => {});
      const handler = Services.io.getProtocolHandler("resource").QueryInterface(Ci.nsIResProtocolHandler);
      handler.setSubstitution(
        "litmtrans-data",
        Services.io.newFileURI(U.createLocalFile(this.documentsRoot))
      );
      // Keep serialized resource URLs from earlier builds readable.
      handler.setSubstitution(
        "ai-literature-translator-data",
        Services.io.newFileURI(U.createLocalFile(this.documentsRoot))
      );
      this._resourceRegistered = true;
    }

    async migrateLegacyRoot() {
      if (!await this.exists(this.legacyRoot)) return;
      if (!await this.exists(this.root)) {
        try {
          await IOUtils.move(this.legacyRoot, this.root, { noOverwrite: true });
          return;
        }
        catch (_) {
          // Fall through to a non-destructive merge if a host or filesystem
          // prevents moving the directory as a unit.
        }
      }
      await this.mergeMissingTree(this.legacyRoot, this.root);
    }

    async mergeMissingTree(source, destination) {
      const info = await this.stat(source);
      if (!info) return;
      if (info.type !== "directory") {
        if (!await this.exists(destination)) await this.copyFile(source, destination);
        return;
      }
      await this.ensureDir(destination);
      for (const child of await this.list(source)) {
        await this.mergeMissingTree(child, PathUtils.join(destination, PathUtils.filename(child)));
      }
    }

    shutdown() {
      if (!this._resourceRegistered) return;
      try {
        const handler = Services.io.getProtocolHandler("resource").QueryInterface(Ci.nsIResProtocolHandler);
        handler.setSubstitution("litmtrans-data", null);
        handler.setSubstitution("ai-literature-translator-data", null);
      }
      catch (_) {}
      this._resourceRegistered = false;
    }

    async exists(path) {
      try {
        return await IOUtils.exists(path);
      }
      catch (_) {
        return false;
      }
    }

    async ensureDir(path) {
      await IOUtils.makeDirectory(path, { createAncestors: true, ignoreExisting: true });
      return path;
    }

    async readText(path, fallback = "") {
      try {
        if (!(await this.exists(path))) return fallback;
        return await IOUtils.readUTF8(path);
      }
      catch (_) {
        return fallback;
      }
    }

    async writeText(path, text) {
      await this.ensureDir(PathUtils.parent(path));
      await IOUtils.writeUTF8(path, String(text ?? ""), { mode: "overwrite" });
      return path;
    }

    async appendText(path, text) {
      const key = String(path || "");
      // Reasoning arrives as small streaming deltas. Serialize appends for a
      // file so concurrent layout groups cannot interleave or overwrite them.
      const previous = this._appendQueues.get(key) || Promise.resolve();
      const task = previous.catch(() => {}).then(async () => {
        await this.ensureDir(PathUtils.parent(path));
        // IOUtils append mode does not create a missing file. The first
        // record must therefore establish it before later queued appends.
        const mode = await this.exists(path) ? "append" : "overwrite";
        await IOUtils.writeUTF8(path, String(text ?? ""), { mode });
        return path;
      });
      this._appendQueues.set(key, task);
      try {
        return await task;
      }
      finally {
        if (this._appendQueues.get(key) === task) this._appendQueues.delete(key);
      }
    }

    async readJSON(path, fallback = null) {
      try {
        const text = await this.readText(path, "");
        if (!text) return fallback;
        return JSON.parse(text);
      }
      catch (_) {
        return fallback;
      }
    }

    async writeJSON(path, value) {
      return this.writeText(path, JSON.stringify(value, null, 2));
    }

    async writeTextAtomically(path, text) {
      const root = this.temporaryDir("repair");
      const staged = PathUtils.join(root, "cache.txt");
      try {
        await this.writeText(staged, text);
        await this.publishFilesAtomically([{ source: staged, destination: path }]);
      }
      finally { await this.remove(root, true); }
    }

    async removeFile(path) {
      try {
        await IOUtils.remove(path, { ignoreAbsent: true });
        return true;
      }
      catch (_) {
        return false;
      }
    }

    async readBytes(path) {
      return IOUtils.read(path);
    }

    async writeBytes(path, bytes, { atomic = false } = {}) {
      await this.ensureDir(PathUtils.parent(path));
      const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      const options = { mode: "overwrite" };
      if (atomic) options.tmpPath = `${path}.${U.randomID("pdf")}.tmp`;
      try { await IOUtils.write(path, data, options); }
      finally { if (options.tmpPath) await this.removeFile(options.tmpPath); }
      return path;
    }

    async copyFile(source, destination) {
      const bytes = await this.readBytes(source);
      return this.writeBytes(destination, bytes);
    }

    async copyTree(source, destination) {
      const info = await this.stat(source);
      if (!info) throw new Error(`Source path does not exist: ${source}`);
      if (info.type !== "directory") return this.copyFile(source, destination);
      await this.ensureDir(destination);
      for (const child of await this.list(source)) {
        await this.copyTree(child, PathUtils.join(destination, PathUtils.filename(child)));
      }
      return destination;
    }

    async publishFilesAtomically(files) {
      const rows = (Array.isArray(files) ? files : [])
        .filter(row => row?.source && row?.destination);
      const backups = [];
      const published = [];
      try {
        for (const row of rows) {
          const existed = await this.exists(row.destination);
          backups.push({
            destination: row.destination,
            existed,
            bytes: existed ? await this.readBytes(row.destination) : null
          });
        }
        for (const row of rows) {
          await this.ensureDir(PathUtils.parent(row.destination));
          await IOUtils.move(row.source, row.destination, { noOverwrite: false });
          published.push(row.destination);
        }
      }
      catch (error) {
        for (let index = backups.length - 1; index >= 0; index--) {
          const backup = backups[index];
          try {
            if (backup.existed) await this.writeBytes(backup.destination, backup.bytes);
            else if (published.includes(backup.destination)) await this.remove(backup.destination, false);
          }
          catch (_) {}
        }
        throw error;
      }
      return rows.map(row => row.destination);
    }

    async publishEntriesAtomically(entries, rollbackRoot) {
      const rows = (Array.isArray(entries) ? entries : [])
        .filter(row => row?.source && row?.destination);
      if (!rows.length) return [];
      if (!rollbackRoot) throw new Error("Atomic entry publication requires a rollback directory");
      await this.remove(rollbackRoot, true);
      await this.ensureDir(rollbackRoot);
      const backups = [];
      const published = [];
      let rollbackClean = true;
      try {
        // Move the current generation out of the way first. Files and whole
        // directories stay recoverable without loading large MinerU assets
        // into memory.
        for (let index = 0; index < rows.length; index++) {
          const row = rows[index];
          if (!await this.exists(row.destination)) continue;
          const backup = PathUtils.join(
            rollbackRoot,
            `${String(index).padStart(3, "0")}-${PathUtils.filename(row.destination)}`
          );
          await IOUtils.move(row.destination, backup, { noOverwrite: true });
          backups.push({ destination: row.destination, backup });
        }
        // Missing staging entries intentionally mean that an optional artifact
        // (for example layout.json) is absent in the new parse generation.
        for (const row of rows) {
          if (!await this.exists(row.source)) continue;
          await this.ensureDir(PathUtils.parent(row.destination));
          await IOUtils.move(row.source, row.destination, { noOverwrite: true });
          published.push(row.destination);
        }
      }
      catch (error) {
        for (const destination of [...published].reverse()) {
          try { await IOUtils.remove(destination, { recursive: true, ignoreAbsent: true }); }
          catch (_) { rollbackClean = false; }
        }
        for (const record of [...backups].reverse()) {
          try {
            if (await this.exists(record.backup)) {
              await IOUtils.move(record.backup, record.destination, { noOverwrite: true });
            }
          }
          catch (_) { rollbackClean = false; }
        }
        throw error;
      }
      finally {
        if (rollbackClean) await this.remove(rollbackRoot, true);
      }
      return published;
    }

    async remove(path, recursive = false) {
      try {
        await IOUtils.remove(path, { recursive, ignoreAbsent: true });
      }
      catch (_) {}
    }

    async stat(path) {
      try {
        return await IOUtils.stat(path);
      }
      catch (_) {
        return null;
      }
    }

    async list(path) {
      try {
        return await IOUtils.getChildren(path);
      }
      catch (_) {
        return [];
      }
    }

    async walk(root) {
      const output = [];
      const visit = async (path) => {
        const entries = await this.list(path);
        for (const entry of entries) {
          const info = await this.stat(entry);
          if (!info) continue;
          if (info.type === "directory") await visit(entry);
          else output.push(entry);
        }
      };
      if (await this.exists(root)) await visit(root);
      return output;
    }

    documentID(item) {
      const libraryID = Number(item?.libraryID || 0);
      const key = String(item?.key || item?.id || "unknown");
      return `${libraryID}-${key}`;
    }

    parseDocumentID(documentID) {
      const match = String(documentID || "").match(/^(\d+)-([A-Za-z0-9]+)$/);
      if (!match) return null;
      return { libraryID: Number(match[1]), key: match[2] };
    }

    resolveDocumentItem(documentID, meta = {}) {
      const itemID = Number(meta?.itemID || 0);
      if (itemID) {
        try {
          const item = Zotero.Items.get(itemID);
          if (item && !item.deleted) return item;
        }
        catch (_) {}
      }
      const parsed = this.parseDocumentID(documentID);
      if (!parsed) return null;
      try {
        const item = Zotero.Items.getByLibraryAndKey?.(parsed.libraryID, parsed.key);
        if (typeof item === "number") {
          const resolved = Zotero.Items.get(item);
          return resolved && !resolved.deleted ? resolved : null;
        }
        return item && !item.deleted ? item : null;
      }
      catch (_) {
        return null;
      }
    }

    documentDir(itemOrID) {
      const id = typeof itemOrID === "string" ? itemOrID : this.documentID(itemOrID);
      return PathUtils.join(this.documentsRoot, id);
    }

    path(itemOrID, ...parts) {
      return PathUtils.join(this.documentDir(itemOrID), ...parts);
    }

    temporaryDir(label = "run") {
      const safeLabel = String(label || "run").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 8) || "run";
      const suffix = U.randomID("").replace(/[^A-Za-z0-9]/g, "").slice(-10);
      if (this._cacheCleanup) throw new Error("正在清理缓存，请稍后重试任务");
      const path = PathUtils.join(this.tempRoot, `${safeLabel}-${suffix}`);
      return path;
    }

    resourceURL(itemOrID, relativePath = "") {
      const id = typeof itemOrID === "string" ? itemOrID : this.documentID(itemOrID);
      return U.resourceURL(id, relativePath);
    }

    async sourceIdentity(item, filePath) {
      const stat = await this.stat(filePath);
      const payload = [
        item?.libraryID || 0,
        item?.key || item?.id || "",
        filePath,
        stat?.size || 0,
        stat?.lastModified || 0
      ].join("|");
      return U.hashString(payload);
    }

    async ensureDocument(item) {
      const id = this.documentID(item);
      const dir = this.documentDir(id);
      await this.ensureDir(dir);
      await this.ensureDir(PathUtils.join(dir, "images"));
      await this.ensureDir(PathUtils.join(dir, "translation"));
      await this.ensureDir(PathUtils.join(dir, "layout-translation"));
      await this.ensureDir(PathUtils.join(dir, "chat"));
      return { id, dir };
    }

    async getDocumentMeta(itemOrID) {
      return this.readJSON(this.path(itemOrID, "document.json"), null);
    }

    async setDocumentMeta(itemOrID, patch) {
      const current = await this.getDocumentMeta(itemOrID) || {};
      const next = { ...current, ...patch, updatedAt: new Date().toISOString() };
      await this.writeJSON(this.path(itemOrID, "document.json"), next);
      return next;
    }

    async clearDocument(itemOrID) {
      await Storage.prototype.assertDocumentCleanupAllowed.call(this, itemOrID);
      const pageStats = await this.deepSeekWebPagesStatsAtDocumentDir?.(this.documentDir(itemOrID)) || { bytes: 0 };
      await this.remove(this.documentDir(itemOrID), true);
      if (pageStats.bytes > 0) this.adjustDeepSeekWebPagesCacheBytes?.(-pageStats.bytes);
    }

    // Zotero's item-deletion notification is delivered after the item may no
    // longer be retrievable.  Match persisted identity metadata instead of
    // asking Zotero.Items for a deleted attachment or its parent.
    async clearDocumentsForDeletedItemIDs(itemIDs) {
      const deleted = new Set((Array.isArray(itemIDs) ? itemIDs : [itemIDs])
        .map(value => Number(value))
        .filter(Number.isFinite));
      if (!deleted.size) return [];
      const cleared = [];
      for (const directory of await this.list(this.documentsRoot)) {
        const meta = await this.readJSON(PathUtils.join(directory, "document.json"), null);
        if (!meta) continue;
        const identities = [meta.itemID, meta.parentItemID]
          .map(value => Number(value))
          .filter(Number.isFinite);
        if (!identities.some(id => deleted.has(id))) continue;
        if (await this.exists(PathUtils.join(directory, "parser-publication.json"))) continue;
        const pageStats = await this.deepSeekWebPagesStatsAtDocumentDir?.(directory) || { bytes: 0 };
        await this.remove(directory, true);
        if (pageStats.bytes > 0) this.adjustDeepSeekWebPagesCacheBytes?.(-pageStats.bytes);
        cleared.push(PathUtils.filename(directory));
      }
      return cleared;
    }

    async findDocumentIDsForItemIDs(itemIDs) {
      return (await this.findDocumentRecordsForItemIDs(itemIDs)).map(record => record.documentID);
    }

    async findDocumentRecordsForItemIDs(itemIDs) {
      const deleted = new Set((Array.isArray(itemIDs) ? itemIDs : [itemIDs])
        .map(value => Number(value))
        .filter(Number.isFinite));
      if (!deleted.size || !await this.exists(this.documentsRoot)) return [];
      const matches = [];
      for (const directory of await this.list(this.documentsRoot)) {
        const info = await this.stat(directory);
        if (!info || info.type !== "directory") continue;
        const meta = await this.readJSON(PathUtils.join(directory, "document.json"), null);
        const identities = [meta?.itemID, meta?.parentItemID]
          .map(value => Number(value))
          .filter(Number.isFinite);
        const matchedItemIDs = identities.filter(id => deleted.has(id));
        if (matchedItemIDs.length) matches.push({
          documentID: PathUtils.filename(directory),
          itemID: Number(meta?.itemID || 0) || null,
          parentItemID: Number(meta?.parentItemID || 0) || null,
          matchedItemIDs
        });
      }
      return matches;
    }

    async clearTranslation(itemOrID, kind = "all") {
      await Storage.prototype.assertDocumentCleanupAllowed.call(this, itemOrID);
      if (kind === "all" || kind === "stream") {
        await this.remove(this.path(itemOrID, "translation"), true);
        await this.ensureDir(this.path(itemOrID, "translation"));
      }
      if (kind === "all" || kind === "layout") {
        await this.remove(this.path(itemOrID, "layout-translation"), true);
        await this.ensureDir(this.path(itemOrID, "layout-translation"));
      }
    }

    processLogPath(itemOrID) {
      return this.path(itemOrID, "logs", "translation-events.jsonl");
    }

    async appendProcessLog(itemOrID, entry) {
      const record = {
        at: new Date().toISOString(),
        ...entry
      };
      await this.appendText(this.processLogPath(itemOrID), JSON.stringify(record) + "\n");
      return record;
    }

    async readProcessLog(itemOrID, limit = 300) {
      const text = await this.readText(this.processLogPath(itemOrID), "");
      const maximum = Math.max(1, Math.min(2000, Number(limit) || 300));
      const records = text.split(/\r?\n/)
        .filter(Boolean)
        .map(line => {
          try { return JSON.parse(line); }
          catch (_) { return null; }
        })
        .filter(Boolean);
      // Older builds wrote one record per streamed token. Present contiguous
      // fragments as a single normal reasoning message when reading them.
      const merged = [];
      for (const record of records) {
        const previous = merged.at(-1);
        if (
          record.type === "reasoning" &&
          previous?.type === "reasoning" &&
          previous.mode === record.mode &&
          previous.scope === record.scope &&
          previous.group === record.group
        ) {
          previous.text = String(previous.text || "") + String(record.text || "");
          previous.at = record.at || previous.at;
        }
        else merged.push(record);
      }
      return merged.slice(-maximum);
    }

    async writeRequestAudit(itemOrID, requestKind, config, messages, timeoutSeconds) {
      if (!U.getPref("requestAudit", false)) return null;
      const directory = this.path(itemOrID, "AI请求审计");
      await this.ensureDir(directory);
      const now = new Date();
      const stamp = now.toISOString().replace(/[-:TZ.]/g, "").slice(0, 17);
      const safeKind = U.safeStem(String(requestKind || "翻译请求"), 80, "翻译请求");
      const path = PathUtils.join(directory, `${safeKind}-${stamp}-${U.randomID("audit").slice(-8)}.txt`);
      const body = [
        "LitMTrans请求记录（不含API密钥）",
        `时间: ${now.toISOString()}`,
        `请求类型: ${requestKind}`,
        `提供商: ${config?.provider || ""}`,
        `模型: ${config?.model || ""}`,
        `接口地址: ${config?.baseURL || ""}`,
        `请求缓存标识: ${config?.promptCacheKey || ""}`,
        `超时秒数: ${Number(timeoutSeconds) || 0}`,
        `消息数: ${Array.isArray(messages) ? messages.length : 0}`,
        ""
      ];
      for (let index = 0; index < (messages || []).length; index++) {
        const message = messages[index] || {};
        body.push(`===== MESSAGE ${index + 1} | role=${String(message.role || "")} =====`);
        body.push(typeof message.content === "string" ? message.content : JSON.stringify(message.content, null, 2));
        body.push("");
      }
      await this.writeText(path, body.join("\n"));
      return path;
    }

    formatBytes(bytes) {
      const n = Number(bytes) || 0;
      if (n <= 0) return "0 B";
      const units = ["B", "KB", "MB", "GB", "TB"];
      const i = Math.min(Math.floor(Math.log(n) / Math.log(1024)), units.length - 1);
      const val = n / Math.pow(1024, i);
      return `${val < 10 && i > 0 ? val.toFixed(1) : Math.round(val)} ${units[i]}`;
    }

    async dirStats(dirPath) {
      let bytes = 0;
      let files = 0;
      const visit = async (current) => {
        const entries = await this.list(current);
        for (const entry of entries) {
          const info = await this.stat(entry);
          if (!info) continue;
          if (info.type === "directory") {
            await visit(entry);
          } else {
            bytes += Number(info.size || 0);
            files++;
          }
        }
      };
      if (await this.exists(dirPath)) {
        await visit(dirPath);
      }
      return { bytes, files, formatted: this.formatBytes(bytes) };
    }

    async deepSeekWebPagesStatsAtDocumentDir(docDir) {
      const webDir = PathUtils.join(docDir, "deepseek-web");
      let bytes = 0;
      let files = 0;
      if (!await this.exists(webDir)) return { bytes, files };
      for (const entry of await this.list(webDir)) {
        const name = PathUtils.filename(entry);
        const info = await this.stat(entry);
        if (!info) continue;
        if (info.type === "directory" && name.startsWith("pages-")) {
          const stats = await this.dirStats(entry);
          bytes += stats.bytes;
          files += stats.files;
        } else if (info.type !== "directory" && (name.startsWith("pages-") || name.endsWith(".jpg") || name.endsWith(".jpeg") || name.endsWith(".png"))) {
          bytes += Number(info.size || 0);
          files++;
        }
      }
      return { bytes, files };
    }

    static async *babelDocArchives(storage, parent) {
      for (const dir of await storage.list(PathUtils.join(parent, ".babeldoc-downloads"))) {
        if (!/^[a-f0-9]{64}$/i.test(PathUtils.filename(dir))) continue;
        for (const path of await storage.list(dir)) {
          if (/^[a-f0-9]{64}\.zip$/i.test(PathUtils.filename(path))) yield path;
        }
      }
    }

    static async babelDocDownloads(storage, removeBefore = 0, exclude = "", installParent = "") {
      let bytes = 0, files = 0;
      const parents = new Set([storage.root, PathUtils.parent(storage.babelDocParserDir()), installParent].filter(Boolean));
      for (const parent of parents) {
        for await (const path of Storage.babelDocArchives(storage, parent)) {
          if (path === exclude) continue;
          const info = await storage.stat(path);
          if (!info || info.type === "directory") continue;
          if (removeBefore) {
            if (removeBefore !== Infinity && !(info.lastModified < removeBefore)) continue;
            await storage.remove(path, false);
            if (await storage.exists(path)) continue;
          }
          bytes += info.size;
          files++;
        }
      }
      return { bytes, files };
    }

    async uninstallBabelDoc(dir) {
      if (![this.defaultBabelDocParserDir(), this.babelDocParserDir()].includes(dir)) throw new Error("安装目录已变更，请刷新后重试");
      const manifest = PathUtils.join(dir, "package-manifest.json");
      if (!Storage.isBabelDocPackageManifest(await this.readJSON(manifest, null))) throw new Error("未找到本地解析包");
      const before = await this.dirStats(dir);
      for (const name of BABELDOC_PACKAGE_FILES) {
        await IOUtils.remove(PathUtils.join(dir, name), { recursive: true, ignoreAbsent: true });
      }
      const remaining = await this.dirStats(dir);
      if (!remaining.files) await this.remove(dir, false);
      const clearedBytes = before.bytes - remaining.bytes;
      return { clearedBytes, formatted: this.formatBytes(clearedBytes) };
    }

    async getStorageSummary() {
      const documents = [];
      let documentsTotalBytes = 0;
      let deepseekWebTotalBytes = 0;
      let deepseekWebTotalFiles = 0;
      let cajTotalBytes = 0;
      let cajDocumentCount = 0;
      let orphanedCount = 0;
      let orphanedTotalBytes = 0;
      let orphanedDeepSeekWebBytes = 0;
      let orphanedCajBytes = 0;

      if (await this.exists(this.documentsRoot)) {
        const docDirs = await this.list(this.documentsRoot);
        for (const docDir of docDirs) {
          const info = await this.stat(docDir);
          if (!info || info.type !== "directory") continue;
          const documentID = PathUtils.filename(docDir);
          const meta = await this.readJSON(PathUtils.join(docDir, "document.json"), null);
          const cajMeta = await this.readJSON(PathUtils.join(docDir, "caj-source", "source.meta.json"), null);

          // 递归分类分析该文献内部各子目录与文件
          const categories = {
            images: {
              bytes: 0,
              files: 0,
              label: "图片与排版素材",
              key: "images",
              desc: "从 PDF 中高保真提取的图表图像、公式切片以及排版视图渲染所需的图片资源。"
            },
            model: {
              bytes: 0,
              files: 0,
              label: "版面解析与模型",
              key: "model",
              desc: "解析服务识别的几何版面坐标、段落分栏流、阅读顺序以及编译渲染模型与全文。"
            },
            translation: {
              bytes: 0,
              files: 0,
              label: "双语译文数据",
              key: "translation",
              desc: "流式和排版译文、翻译状态，以及 BabelDOC 生成的 PDF 和页面预览缓存。"
            },
            cajSource: {
              bytes: 0,
              files: 0,
              label: "CAJ 转换与阅读缓存",
              key: "cajSource",
              desc: "CAJ 转换后的 PDF、页数校验信息以及 Zotero 阅读附件关联数据。清除后下次打开会自动重建，不影响原 CAJ 附件和已导出的 PDF。"
            },
            mineruResult: {
              bytes: 0,
              files: 0,
              label: "原始解析结果",
              key: "mineruResult",
              desc: "解析服务返回的原始数据、下载解压包与原页资源。"
            },
            parserHistory: {
              bytes: 0, files: 0, label: "历史解析与译文", key: "parserHistory",
              desc: "重新解析前保存的历史正文、图表和译文；清理不影响当前版本及Zotero中的PDF附件。"
            },
            chat: {
              bytes: 0,
              files: 0,
              label: "文献对话与附件",
              key: "chat",
              desc: "针对本文献进行的 AI 深度问答历史记录、提问上下文与临时交互数据。"
            },
            deepseekWeb: {
              bytes: 0,
              files: 0,
              label: "页面转图缓存",
              key: "deepseekWeb",
              desc: "用于 DeepSeek 网页端视觉多模态交互时切分的页面高清截图缓存。"
            },
            diagrams: {
              bytes: 0,
              files: 0,
              label: "图谱快照",
              key: "diagrams",
              desc: "DeepSeek 网页模式生成的思维导图与研究流程快照，可清空后重新生成。"
            },
            logs: {
              bytes: 0,
              files: 0,
              label: "运行日志与审计",
              key: "logs",
              desc: "文献处理流水日志、错误排查记录以及向大模型发起请求的审计明细。"
            },
            other: {
              bytes: 0,
              files: 0,
              label: "其他辅助文件",
              key: "other",
              desc: "文献目录下的其他辅助或临时未分类文件。"
            }
          };

          let docTotalBytes = 0;
          let docTotalFiles = 0;
          let latestMtime = info.lastModified || 0;

          const entries = await this.list(docDir);
          for (const entry of entries) {
            const entryInfo = await this.stat(entry);
            if (!entryInfo) continue;
            if (entryInfo.lastModified && entryInfo.lastModified > latestMtime) {
              latestMtime = entryInfo.lastModified;
            }
            const name = PathUtils.filename(entry);

            if (entryInfo.type === "directory") {
              const subStats = await this.dirStats(entry);
              docTotalBytes += subStats.bytes;
              docTotalFiles += subStats.files;

              if (name === "images" || name === "assets") {
                categories.images.bytes += subStats.bytes;
                categories.images.files += subStats.files;
              } else if (name === "translation" || name === "layout-translation") {
                categories.translation.bytes += subStats.bytes;
                categories.translation.files += subStats.files;
              } else if (name === "caj-source") {
                categories.cajSource.bytes += subStats.bytes;
                categories.cajSource.files += subStats.files;
              } else if (name === "parser-source" && meta?.parseProvider === "babeldoc") {
                categories.model.bytes += subStats.bytes;
                categories.model.files += subStats.files;
              } else if (name === "mineru-result" || name === "parser-source") {
                categories.mineruResult.bytes += subStats.bytes;
                categories.mineruResult.files += subStats.files;
              } else if (name === "parser-history") {
                categories.parserHistory.bytes += subStats.bytes;
                categories.parserHistory.files += subStats.files;
              } else if (name === "chat") {
                categories.chat.bytes += subStats.bytes;
                categories.chat.files += subStats.files;
              } else if (name === "deepseek-web") {
                const subEntries = await this.list(entry);
                let pagesBytes = 0;
                let pagesFiles = 0;
                let metaBytes = 0;
                let metaFiles = 0;
                for (const sub of subEntries) {
                  const sName = PathUtils.filename(sub);
                  const sInfo = await this.stat(sub);
                  if (!sInfo) continue;
                  if (sInfo.type === "directory" && sName.startsWith("pages-")) {
                    const ps = await this.dirStats(sub);
                    pagesBytes += ps.bytes;
                    pagesFiles += ps.files;
                  } else if (sInfo.type !== "directory") {
                    const fSize = Number(sInfo.size || 0);
                    if (sName.startsWith("pages-") || sName.endsWith(".jpg") || sName.endsWith(".jpeg") || sName.endsWith(".png")) {
                      pagesBytes += fSize;
                      pagesFiles++;
                    } else {
                      metaBytes += fSize;
                      metaFiles++;
                    }
                  } else {
                    const otherStats = await this.dirStats(sub);
                    metaBytes += otherStats.bytes;
                    metaFiles += otherStats.files;
                  }
                }
                categories.deepseekWeb.bytes += pagesBytes;
                categories.deepseekWeb.files += pagesFiles;
                if (metaFiles > 0) {
                  categories.chat.bytes += metaBytes;
                  categories.chat.files += metaFiles;
                }
              } else if (name === "diagrams") {
                categories.diagrams.bytes += subStats.bytes;
                categories.diagrams.files += subStats.files;
              } else if (name === "logs" || name === "AI请求审计") {
                categories.logs.bytes += subStats.bytes;
                categories.logs.files += subStats.files;
              } else {
                categories.other.bytes += subStats.bytes;
                categories.other.files += subStats.files;
              }
            } else {
              const size = Number(entryInfo.size || 0);
              docTotalBytes += size;
              docTotalFiles++;

              const category = classifyDocumentRootFile(name);
              if (category === "images") {
                categories.images.bytes += size;
                categories.images.files++;
              } else if (category === "mineruResult") {
                categories.mineruResult.bytes += size;
                categories.mineruResult.files++;
              } else if (category === "model") {
                categories.model.bytes += size;
                categories.model.files++;
              } else if (category === "other") {
                categories.other.bytes += size;
                categories.other.files++;
              }
            }
          }

          // 格式化各子项
          const formattedCategories = Object.values(categories).map(cat => ({
            ...cat,
            formatted: this.formatBytes(cat.bytes)
          })).filter(cat => cat.bytes > 0 || cat.files > 0);

          const hasCAJData = Boolean(meta?.isCAJ || categories.cajSource.files > 0 || cajMeta?.format);
          if (categories.cajSource.files > 0 || cajMeta?.format) {
            cajTotalBytes += categories.cajSource.bytes;
            cajDocumentCount++;
          }

          // 精准提取文献名称与检查条目在 Zotero 中是否存在
          let isOrphan = false;
          let zoteroItemTitle = "";
          try {
            const itemID = Number(meta?.itemID || 0);
            const parentItemID = Number(meta?.parentItemID || 0);
            if (itemID) {
              const item = Zotero.Items.get(itemID);
              if (item && !item.deleted) {
                if (item.isAttachment()) {
                  const pId = item.parentItemID || parentItemID;
                  if (pId) {
                    const parent = Zotero.Items.get(pId);
                    if (parent) {
                      zoteroItemTitle = parent.getField?.("title") || parent.getDisplayTitle?.() || "";
                    }
                  }
                }
                if (!zoteroItemTitle) {
                  const titleField = item.getField?.("title");
                  if (titleField && titleField.toLowerCase() !== "pdf") {
                    zoteroItemTitle = titleField;
                  } else {
                    const disp = item.getDisplayTitle?.() || "";
                    if (disp && disp.toLowerCase() !== "pdf") {
                      zoteroItemTitle = disp;
                    }
                  }
                }
              } else if (!hasCAJData && parentItemID) {
                const parent = Zotero.Items.get(parentItemID);
                if (parent) {
                  zoteroItemTitle = parent.getField?.("title") || parent.getDisplayTitle?.() || "";
                } else {
                  isOrphan = true;
                }
              } else {
                isOrphan = true;
              }
            } else {
              const item = this.resolveDocumentItem(documentID, meta);
              if (item) {
                if (item.isAttachment?.()) {
                  const parent = item.parentID ? Zotero.Items.get(item.parentID) : null;
                  zoteroItemTitle = parent?.getField?.("title") || parent?.getDisplayTitle?.() || "";
                }
                if (!zoteroItemTitle) {
                  const titleField = item.getField?.("title");
                  if (titleField && titleField.toLowerCase() !== "pdf") zoteroItemTitle = titleField;
                }
              } else if (this.parseDocumentID(documentID)) {
                // CAJ 缓存可能只写入 source.meta.json，还没有完成首次解析；
                // 这时仍按目录 ID 判断是否已经脱离 Zotero 文献库。
                isOrphan = true;
              }
            }
          } catch (_) {}

          let finalTitle = meta?.title || zoteroItemTitle;
          if (!finalTitle || finalTitle.trim().toLowerCase() === "pdf") {
            const sourceFileName = meta?.sourceFileName || cajMeta?.sourceFileName;
            if (sourceFileName) {
              finalTitle = sourceFileName.replace(/\.[^/.]+$/, "");
            }
          }
          if (!finalTitle || finalTitle.trim().toLowerCase() === "pdf") {
            finalTitle = `文献 #${documentID}`;
          }

          deepseekWebTotalBytes += categories.deepseekWeb.bytes;
          deepseekWebTotalFiles += categories.deepseekWeb.files;

          if (isOrphan && !await this.exists(PathUtils.join(docDir, "parser-publication.json"))) {
            orphanedCount++;
            orphanedTotalBytes += docTotalBytes;
            orphanedDeepSeekWebBytes += categories.deepseekWeb.bytes;
            orphanedCajBytes += categories.cajSource.bytes;
          }
          documentsTotalBytes += docTotalBytes;

          documents.push({
            id: documentID,
            title: finalTitle,
            isCAJ: hasCAJData,
            caj: hasCAJData ? {
              format: String(cajMeta?.format || meta?.cajFormat || ""),
              pageCount: Number(cajMeta?.pageCount || meta?.cajPageCount || 0),
              sourceFileName: String(cajMeta?.sourceFileName || meta?.sourceFileName || ""),
              cacheValidated: Boolean(cajMeta?.cacheValidated || meta?.cajCacheValidated),
              readerAttachmentID: Number(cajMeta?.generatedAttachmentID || 0),
              readerAttachmentMode: String(cajMeta?.readerAttachmentMode || "")
            } : null,
            pageCount: meta?.pageCount || 0,
            updatedAt: meta?.updatedAt || (latestMtime ? new Date(latestMtime).toISOString() : ""),
            isOrphan,
            totalBytes: docTotalBytes,
            totalFiles: docTotalFiles,
            totalBytesFormatted: this.formatBytes(docTotalBytes),
            path: docDir,
            categories: formattedCategories
          });
        }
      }

      // 按体积降序排序
      documents.sort((a, b) => b.totalBytes - a.totalBytes);

      // 临时缓存统计：包含全局导出临时目录（含书页模式临时PDF）+ 所有文献的页面切片缓存（可随时现场重新生成）
      const tempStats = await this.dirStats(this.tempRoot);
      let bookCacheBytes = 0;
      let bookCacheFiles = 0;
      if (await this.exists(this.tempRoot)) {
        for (const entry of await this.list(this.tempRoot)) {
          const name = PathUtils.filename(entry);
          if (!/^book-(?:trans|stream)-.*\.pdf$/i.test(name)) continue;
          const st = await this.stat(entry);
          if (st && st.type !== "directory") {
            bookCacheBytes += Number(st.size || 0);
            bookCacheFiles += 1;
          }
        }
      }
      const downloads = await Storage.babelDocDownloads(this);
      const tempTotalBytes = tempStats.bytes + deepseekWebTotalBytes + downloads.bytes;
      const tempFilesCount = tempStats.files + deepseekWebTotalFiles + downloads.files;

      // 离线引擎统计
      const edgeLocalDir = PathUtils.join(this.root, "edge-local-translation");
      const edgeStats = await this.dirStats(edgeLocalDir);

      // 本地图片识别模型与运行时统计
      const localOCRDir = PathUtils.join(this.root, "local-ocr");
      const localOCRStats = await this.dirStats(localOCRDir);

      const babelDocPackages = [];
      let babelDocBytes = 0;
      for (const dir of new Set([this.defaultBabelDocParserDir(), this.babelDocParserDir()])) {
        const manifest = await this.readJSON(PathUtils.join(dir, "package-manifest.json"), null);
        if (!Storage.isBabelDocPackageManifest(manifest)) continue;
        const { bytes, formatted } = await this.dirStats(dir);
        babelDocBytes += bytes;
        babelDocPackages.push({ dir, formatted, current: dir === this.babelDocParserDir() });
      }

      // 文献采集与下载运行时统计 (ScanSci + 嵌入式 Python)
      const runtimeDir = PathUtils.join(this.root, "runtime");
      const runtimeStats = await this.dirStats(runtimeDir);

      const totalBytes = documentsTotalBytes + tempStats.bytes + downloads.bytes + edgeStats.bytes + localOCRStats.bytes + babelDocBytes + runtimeStats.bytes;
      const documentsCoreBytes = Math.max(0, documentsTotalBytes - deepseekWebTotalBytes);
      const orphanedCoreBytes = Math.max(0, orphanedTotalBytes - orphanedDeepSeekWebBytes);
      const cajActiveBytes = Math.max(0, cajTotalBytes - orphanedCajBytes);
      const documentsPrimaryBytes = Math.max(0, documentsCoreBytes - orphanedCoreBytes - cajActiveBytes);

      // 零开销校准页面切图累计缓存大小
      this.setDeepSeekWebPagesCacheBytes?.(deepseekWebTotalBytes);
      U.setPref("deepseekWebCacheBytesInitialized", true);

      return {
        rootPath: this.root,
        tempPath: this.tempRoot,
        runtimePath: runtimeDir,
        totalBytes,
        totalBytesFormatted: this.formatBytes(totalBytes),
        documentsTotalBytes,
        documentsTotalBytesFormatted: this.formatBytes(documentsTotalBytes),
        documentsCoreBytes,
        documentsCoreBytesFormatted: this.formatBytes(documentsCoreBytes),
        documentsPrimaryBytes,
        documentsPrimaryBytesFormatted: this.formatBytes(documentsPrimaryBytes),
        cajTotalBytes,
        cajTotalBytesFormatted: this.formatBytes(cajTotalBytes),
        cajActiveBytes,
        cajActiveBytesFormatted: this.formatBytes(cajActiveBytes),
        cajDocumentCount,
        documentsCount: documents.length,
        tempTotalBytes,
        tempTotalBytesFormatted: this.formatBytes(tempTotalBytes),
        tempFilesCount,
        tempGlobalBytes: tempStats.bytes,
        tempGlobalBytesFormatted: tempStats.formatted,
        bookCacheBytes,
        bookCacheBytesFormatted: this.formatBytes(bookCacheBytes),
        bookCacheFiles,
        tempPagesBytes: deepseekWebTotalBytes,
        tempPagesBytesFormatted: this.formatBytes(deepseekWebTotalBytes),
        orphanedCount,
        orphanedTotalBytes,
        orphanedTotalBytesFormatted: this.formatBytes(orphanedTotalBytes),
        orphanedCoreBytes,
        orphanedCoreBytesFormatted: this.formatBytes(orphanedCoreBytes),
        edgeLocalTotalBytes: edgeStats.bytes,
        edgeLocalTotalBytesFormatted: edgeStats.formatted,
        localOCRTotalBytes: localOCRStats.bytes,
        localOCRTotalBytesFormatted: localOCRStats.formatted,
        localOCRTotalFiles: localOCRStats.files,
        babelDocPackages,
        babelDocDownloadBytes: downloads.bytes,
        babelDocTotalBytes: babelDocBytes,
        runtimeTotalBytes: runtimeStats.bytes,
        runtimeTotalBytesFormatted: runtimeStats.formatted,
        runtimeTotalFiles: runtimeStats.files,
        documents
      };
    }

    async clearBookCacheFiles() {
      let clearedBytes = 0;
      let clearedFiles = 0;
      if (await this.exists(this.tempRoot)) {
        for (const entry of await this.list(this.tempRoot)) {
          const name = PathUtils.filename(entry);
          if (!/^book-(?:trans|stream)-.*\.pdf$/i.test(name)) continue;
          const st = await this.stat(entry);
          if (!st || st.type === "directory") continue;
          clearedBytes += Number(st.size || 0);
          clearedFiles += 1;
          await this.removeFile(entry);
        }
      }
      return {
        clearedBytes,
        clearedFiles,
        formatted: this.formatBytes(clearedBytes)
      };
    }

    async clearTempFiles(includeDownloads = false) {
      let clearedBytes = 0;
      let clearedFiles = 0;

      // 1. 清理全局临时目录
      if (await this.exists(this.tempRoot)) {
        const stats = await this.dirStats(this.tempRoot);
        clearedBytes += stats.bytes;
        clearedFiles += stats.files;
        await this.remove(this.tempRoot, true);
        await this.ensureDir(this.tempRoot);
      }

      // 2. 清理所有文献下的页面切图缓存 (deepseek-web/pages-*)，严格保留 session.json 会话元数据
      if (await this.exists(this.documentsRoot)) {
        const docDirs = await this.list(this.documentsRoot);
        for (const docDir of docDirs) {
          const webDir = PathUtils.join(docDir, "deepseek-web");
          if (!await this.exists(webDir)) continue;
          const subEntries = await this.list(webDir);
          for (const sub of subEntries) {
            const sName = PathUtils.filename(sub);
            const sInfo = await this.stat(sub);
            if (!sInfo) continue;
            if (sInfo.type === "directory" && sName.startsWith("pages-")) {
              const ps = await this.dirStats(sub);
              clearedBytes += ps.bytes;
              clearedFiles += ps.files;
              await this.remove(sub, true);
            } else if (sInfo.type !== "directory" && (sName.startsWith("pages-") || sName.endsWith(".jpg") || sName.endsWith(".jpeg") || sName.endsWith(".png"))) {
              clearedBytes += Number(sInfo.size || 0);
              clearedFiles++;
              await this.remove(sub, false);
            }
          }
        }
      }

      if (includeDownloads) {
        const downloads = await Storage.babelDocDownloads(this, Infinity);
        clearedBytes += downloads.bytes;
        clearedFiles += downloads.files;
      }

      // 清零页面切图记账值
      this.setDeepSeekWebPagesCacheBytes?.(0);
      U.setPref("deepseekWebCacheBytesInitialized", true);

      return { clearedBytes, clearedFiles, formatted: this.formatBytes(clearedBytes) };
    }

    async clearEdgeLocalFiles() {
      const edgeRoot = PathUtils.join(this.root, "edge-local-translation");
      const stats = await this.dirStats(edgeRoot);
      await this.remove(edgeRoot, true);
      await this.ensureDir(edgeRoot);
      return {
        clearedBytes: stats.bytes,
        clearedFiles: stats.files,
        formatted: stats.formatted
      };
    }

    getLocalOCRConfig() {
      const defaults = LOCAL_OCR_DEFAULTS;
      let override = null;
      try {
        const raw = U.getPref?.("localOCRCatalog", "");
        if (raw) override = JSON.parse(raw);
      } catch (_) {}
      const overrideRevision = Number(U.getPref?.("localOCRCatalogRevision", 0)) || 0;
      const overrideDigest = String(U.getPref?.("localOCRCatalogDefaultsDigest", "") || "");
      // 旧版本插件遗留或滞后的缓存不得覆盖当前代码自带的更新镜像清单
      const allowOverride = Boolean(override)
        && overrideRevision >= LOCAL_OCR_BUILTIN_REVISION
        && overrideDigest === LOCAL_OCR_DEFAULTS_DIGEST;
      const activeOverride = allowOverride ? override : null;
      const version = /^v?\d+(?:\.\d+)*$/.test(String(activeOverride?.version || ""))
        ? String(activeOverride.version)
        : defaults.version;
      const assets = {};
      for (const [name, fallback] of Object.entries(defaults.files)) {
        const remote = activeOverride?.files?.[name];
        const urls = Array.isArray(remote?.urls)
          ? remote.urls.map(url => String(url || "").trim()).filter(url => /^https:\/\//i.test(url))
          : [];
        const validRemote = remote && Number.isSafeInteger(remote.size) && remote.size > 0
          && /^[a-f0-9]{64}$/.test(String(remote.sha256 || "")) && urls.length;
        assets[name] = validRemote ? { size: remote.size, sha256: remote.sha256, urls } : fallback;
      }
      return {
        version,
        root: PathUtils.join(this.root, "local-ocr", version),
        assets
      };
    }

    localOCRDir() {
      return this.getLocalOCRConfig().root;
    }

    async getLocalOCRStatus() {
      const config = this.getLocalOCRConfig();
      let totalBytes = 0;
      let missingBytes = 0;
      const missingFiles = [];
      for (const [name, entry] of Object.entries(config.assets)) {
        totalBytes += entry.size;
        const path = PathUtils.join(config.root, name);
        const info = await this.stat(path);
        if (!info || info.type === "directory" || Number(info.size) !== entry.size) {
          missingBytes += entry.size;
          missingFiles.push(name);
        }
      }
      return {
        ready: missingFiles.length === 0,
        version: config.version,
        root: config.root,
        totalBytes,
        missingBytes,
        missingFiles
      };
    }

    async hasLocalOCRModels() {
      return (await this.getLocalOCRStatus()).ready;
    }

    defaultBabelDocParserDir() {
      return PathUtils.join(this.root, "babeldoc-parser");
    }

    static isBabelDocPackageManifest(manifest) {
      return manifest?.schema === "litmtrans-babeldoc-parser-v1";
    }

    babelDocParserDir() {
      const configured = String(U.getPref?.("babelDocParserDir", "") || "").trim();
      return configured || this.defaultBabelDocParserDir();
    }

    getBabelDocConfig() {
      const defaults = BABELDOC_PARSER_DEFAULTS;
      let override = null;
      try {
        const raw = U.getPref?.("babelDocCatalog", "");
        if (raw) override = JSON.parse(raw);
      } catch (_) {}
      const overrideRevision = Number(U.getPref?.("babelDocCatalogRevision", 0)) || 0;
      const overrideDigest = String(U.getPref?.("babelDocCatalogBuiltinDigest", "") || "");
      const allowOverride = Boolean(override)
        && overrideRevision >= BABELDOC_PARSER_BUILTIN_REVISION
        && overrideDigest === BABELDOC_PARSER_DEFAULTS_DIGEST;
      const remote = allowOverride ? override : null;
      const remoteUrls = Array.isArray(remote?.urls)
        ? remote.urls.map(url => String(url || "").trim()).filter(url => /^https:\/\//i.test(url))
        : [];
      const validRemote = remote?.offline?.runtimes && Number.isSafeInteger(remote.size) && remote.size > 0
        && /^[a-f0-9]{64}$/.test(String(remote.sha256 || "")) && remoteUrls.length;
      const base = validRemote
        ? {
          version: String(remote.version || defaults.version),
          fileName: String(remote.fileName || defaults.fileName),
          size: remote.size,
          sha256: String(remote.sha256).toLowerCase(),
          urls: remoteUrls,
          offline: remote.offline
        }
        : defaults;
      return { ...base, downloadURLs: [...base.urls] };
    }

    async getBabelDocStatus(customDir = "", target = "", runtimeVersion = "") {
      const config = this.getBabelDocConfig();
      const defaultDir = this.defaultBabelDocParserDir();
      const dir = String(customDir || this.babelDocParserDir() || defaultDir).trim() || defaultDir;
      const manifestPath = PathUtils.join(dir, "package-manifest.json");
      const runtime = await this.readJSON(PathUtils.join(dir, "python-runtime.json"), null);
      const relativePython = String(runtime?.python || "");
      const validRuntime = runtime?.target === target && runtime?.version === runtimeVersion
        && /^python\/(?:bin\/python3\.13|python\.exe)$/.test(relativePython);
      const pythonPath = validRuntime ? PathUtils.join(dir, ...relativePython.split("/")) : "";
      const workerPath = PathUtils.join(dir, "worker", "parse_pdf.py");
      const assetsDir = PathUtils.join(dir, "assets");
      const onnxPath = PathUtils.join(assetsDir, "models", "doclayout_yolo_docstructbench_imgsz1024.onnx");
      const cmapDir = PathUtils.join(assetsDir, "cmap");
      const tiktokenDir = PathUtils.join(assetsDir, "tiktoken");

      const checks = [
        ["package-manifest.json", manifestPath, "file"],
        ["本地Python运行时", pythonPath, "file"],
        ["worker/parse_pdf.py", workerPath, "file"],
        ["assets/models/doclayout_yolo_docstructbench_imgsz1024.onnx", onnxPath, "file"],
        ["assets/cmap", cmapDir, "dir"],
        ["assets/tiktoken", tiktokenDir, "dir"]
      ];
      const missingFiles = [];
      for (const [label, target, kind] of checks) {
        const exists = target && await this.exists(target);
        if (!exists) {
          missingFiles.push(label);
          continue;
        }
        if (typeof this.stat === "function") {
          const st = await this.stat(target).catch(() => null);
          if (kind === "dir" && st && st.type !== "directory") missingFiles.push(label);
          if (kind === "file" && st && st.type === "directory") missingFiles.push(label);
        }
      }
      const manifest = await this.readJSON(manifestPath, null);
      const manifestValid = Storage.isBabelDocPackageManifest(manifest);
      const installed = await this.exists(dir) && (Boolean(manifest) || missingFiles.length < checks.length);
      const ready = Boolean(manifestValid && missingFiles.length === 0);
      return {
        installed,
        ready,
        dir,
        defaultDir,
        isCustomDir: dir !== defaultDir,
        version: String(manifest?.version || config.version || ""),
        availableVersion: config.version,
        babeldocVersion: String(runtime?.version || manifest?.babeldocVersion || ""),
        missingFiles,
        packageSize: config.size,
        packageFileName: config.fileName,
        sha256: config.sha256,
        downloadURLs: config.downloadURLs,
        pythonPath,
        workerPath,
        assetsDir
      };
    }

    async clearLocalOCRFiles() {
      const localOCRRoot = PathUtils.join(this.root, "local-ocr");
      const stats = await this.dirStats(localOCRRoot);
      await this.remove(localOCRRoot, true);
      return {
        clearedBytes: stats.bytes,
        clearedFiles: stats.files,
        formatted: stats.formatted
      };
    }

    async clearRuntimeCache() {
      const runtimeDir = PathUtils.join(this.root, "runtime");
      let clearedBytes = 0;
      let clearedFiles = 0;
      if (!await this.exists(runtimeDir)) {
        return { clearedBytes: 0, clearedFiles: 0, formatted: this.formatBytes(0) };
      }

      const cleanDir = async (dirPath, depth = 0) => {
        if (!await this.exists(dirPath)) return;
        const entries = await this.list(dirPath);
        for (const entry of entries) {
          const info = await this.stat(entry);
          if (!info) continue;
          const name = PathUtils.filename(entry);
          if (info.type === "directory") {
            if (name === "__pycache__") {
              const stats = await this.dirStats(entry);
              clearedBytes += stats.bytes;
              clearedFiles += stats.files;
              await this.remove(entry, true);
            } else if (depth < 8) {
              await cleanDir(entry, depth + 1);
            }
          } else {
            // 严格白名单判定：只清理确认为安装包的文件与字节码文件，严禁误伤 Python 核心库
            const isPythonStandardLib = /^python\d+\.zip$/i.test(name) || dirPath.endsWith("python");
            const isKnownInstallationArchive = depth <= 2 && !isPythonStandardLib && (
              name === "python-embed.zip" ||
              /^pip-.*\.whl$/i.test(name) ||
              /^scansci-.*\.whl$/i.test(name)
            );
            const isBytecode = name.endsWith(".pyc");
            if (isKnownInstallationArchive || isBytecode) {
              clearedBytes += Number(info.size || 0);
              clearedFiles++;
              await this.remove(entry, false);
            }
          }
        }
      };

      await cleanDir(runtimeDir, 0);
      return { clearedBytes, clearedFiles, formatted: this.formatBytes(clearedBytes) };
    }

    async clearRuntime() {
      const runtimeDir = PathUtils.join(this.root, "runtime");
      let clearedBytes = 0;
      let clearedFiles = 0;
      if (await this.exists(runtimeDir)) {
        const stats = await this.dirStats(runtimeDir);
        clearedBytes = stats.bytes;
        clearedFiles = stats.files;
        await this.remove(runtimeDir, true);
      }
      return { clearedBytes, clearedFiles, formatted: this.formatBytes(clearedBytes) };
    }

    async clearOrphanedDocuments() {
      let clearedBytes = 0;
      let clearedCount = 0;
      const clearedDocumentIDs = [];
      if (!await this.exists(this.documentsRoot)) {
        return { clearedBytes, clearedCount, clearedDocumentIDs, formatted: "0 B" };
      }
      const docDirs = await this.list(this.documentsRoot);
      for (const docDir of docDirs) {
        const documentID = PathUtils.filename(docDir);
        const meta = await this.readJSON(PathUtils.join(docDir, "document.json"), null);
        let isOrphan = false;
        try {
          const itemID = Number(meta?.itemID || 0);
          const parentItemID = Number(meta?.parentItemID || 0);
          if (itemID) {
            const item = Zotero.Items.get(itemID);
            if (!item || item.deleted) {
              const parent = parentItemID ? Zotero.Items.get(parentItemID) : null;
              if (!parent || meta?.isCAJ) isOrphan = true;
            }
          } else if (this.parseDocumentID(documentID) && !this.resolveDocumentItem(documentID, meta)) {
            isOrphan = true;
          }
        } catch (_) {}
        if (isOrphan) {
          const stats = await this.dirStats(docDir);
          const pageStats = await this.deepSeekWebPagesStatsAtDocumentDir?.(docDir) || { bytes: 0 };
          clearedBytes += stats.bytes;
          clearedCount++;
          clearedDocumentIDs.push(documentID);
          await this.remove(docDir, true);
          if (pageStats.bytes > 0) this.adjustDeepSeekWebPagesCacheBytes?.(-pageStats.bytes);
        }
      }
      return { clearedBytes, clearedCount, clearedDocumentIDs, formatted: this.formatBytes(clearedBytes) };
    }

    async clearDocumentSubcategory(documentID, subcategory, beforeRemove = null) {
      const docDir = this.documentDir(documentID);
      await Storage.prototype.assertDocumentCleanupAllowed.call(this, documentID);
      if (!await this.exists(docDir)) {
        if ((!subcategory || subcategory === "all") && beforeRemove) await beforeRemove();
        return { cleared: false };
      }

      const measure = async targets => {
        let bytes = 0;
        let files = 0;
        const seen = new Set();
        for (const target of targets) {
          const path = String(target || "");
          if (!path || seen.has(path)) continue;
          seen.add(path);
          const info = await this.stat(path);
          if (!info) continue;
          if (info.type === "directory") {
            const stats = await this.dirStats(path);
            bytes += stats.bytes;
            files += stats.files;
          } else {
            bytes += Number(info.size || 0);
            files++;
          }
        }
        return { bytes, files };
      };

      let targets = [];
      if (!subcategory || subcategory === "all") {
        targets = [docDir];
      } else if (subcategory === "images") {
        targets = [
          PathUtils.join(docDir, "images"),
          PathUtils.join(docDir, "assets"),
          PathUtils.join(docDir, "asset-map.json"),
          PathUtils.join(docDir, "image-map.json")
        ];
      } else if (subcategory === "translation") {
        targets = [
          PathUtils.join(docDir, "translation"),
          PathUtils.join(docDir, "layout-translation")
        ];
      } else if (subcategory === "cajSource") {
        targets = [PathUtils.join(docDir, "caj-source")];
      } else if (subcategory === "mineruResult") {
        targets = [PathUtils.join(docDir, "mineru-result"), PathUtils.join(docDir, "mineru-task.json"), PathUtils.join(docDir, "paddle-task.json"), PathUtils.join(docDir, "paddle-line-task.json"), PathUtils.join(docDir, "babeldoc-task.json"), PathUtils.join(docDir, "babeldoc-result.json")];
        // BabelDoc回填译文仍需原始版面。
        const meta = await this.readJSON(PathUtils.join(docDir, "document.json"), null);
        if (meta?.parseProvider !== "babeldoc") targets.push(PathUtils.join(docDir, "parser-source"));
      } else if (subcategory === "parserHistory") {
        if (await this.exists(PathUtils.join(docDir, "parser-publication.json"))) throw new Error("文献正在解析或恢复，请完成后再清理历史");
        targets = [PathUtils.join(docDir, "parser-history")];
      } else if (subcategory === "chat") {
        targets = [PathUtils.join(docDir, "chat")];
      } else if (subcategory === "deepseekWeb") {
        const webDir = PathUtils.join(docDir, "deepseek-web");
        if (await this.exists(webDir)) {
          const subEntries = await this.list(webDir);
          for (const sub of subEntries) {
            const sName = PathUtils.filename(sub);
            const sInfo = await this.stat(sub);
            if (!sInfo) continue;
            if (sInfo.type === "directory" && sName.startsWith("pages-")) {
              targets.push(sub);
            } else if (sInfo.type !== "directory" && (sName.startsWith("pages-") || sName.endsWith(".jpg") || sName.endsWith(".jpeg") || sName.endsWith(".png"))) {
              targets.push(sub);
            }
          }
        }
      } else if (subcategory === "diagrams") {
        targets = [PathUtils.join(docDir, "diagrams")];
      } else if (subcategory === "logs") {
        targets = [PathUtils.join(docDir, "logs"), PathUtils.join(docDir, "AI请求审计")];
      } else if (subcategory === "model" || subcategory === "other") {
        if (subcategory === "other") targets.push(PathUtils.join(docDir, "reference-context", "parsed"));
        const entries = await this.list(docDir);
        for (const entry of entries) {
          const info = await this.stat(entry);
          if (!info || info.type === "directory") continue;
          const name = PathUtils.filename(entry);
          const category = classifyDocumentRootFile(name);
          if (category === subcategory) targets.push(entry);
        }
      }
      const before = await measure(targets);
      const pageStatsBefore = (!subcategory || subcategory === "all")
        ? await this.deepSeekWebPagesStatsAtDocumentDir(docDir)
        : null;

      if (beforeRemove) await beforeRemove();
      if (!subcategory || subcategory === "all") {
        await this.remove(docDir, true);
      } else if (subcategory === "images") {
        await this.remove(PathUtils.join(docDir, "images"), true);
        await this.remove(PathUtils.join(docDir, "assets"), true);
        await this.remove(PathUtils.join(docDir, "asset-map.json"), false);
        await this.remove(PathUtils.join(docDir, "image-map.json"), false);
      } else if (subcategory === "translation") {
        await this.remove(PathUtils.join(docDir, "translation"), true);
        await this.remove(PathUtils.join(docDir, "layout-translation"), true);
        await this.ensureDir(PathUtils.join(docDir, "translation"));
        await this.ensureDir(PathUtils.join(docDir, "layout-translation"));
      } else if (subcategory === "cajSource") {
        await this.remove(PathUtils.join(docDir, "caj-source"), true);
      } else if (subcategory === "mineruResult") {
        for (const target of targets) await this.remove(target, true);
      } else if (subcategory === "parserHistory") {
        await this.remove(PathUtils.join(docDir, "parser-history"), true);
      } else if (subcategory === "chat") {
        await this.remove(PathUtils.join(docDir, "chat"), true);
      } else if (subcategory === "deepseekWeb") {
        for (const target of targets) {
          const info = await this.stat(target);
          if (info?.type === "directory") {
            await this.remove(target, true);
          } else if (info) {
            await this.remove(target, false);
          }
        }
      } else if (subcategory === "diagrams") {
        await this.remove(PathUtils.join(docDir, "diagrams"), true);
      } else if (subcategory === "logs") {
        await this.remove(PathUtils.join(docDir, "logs"), true);
        await this.remove(PathUtils.join(docDir, "AI请求审计"), true);
      } else if (subcategory === "model" || subcategory === "other") {
        for (const target of targets) {
          if (PathUtils.filename(target) !== "document.json") await this.remove(target, (await this.stat(target))?.type === "directory");
        }
      }

      if (subcategory === "deepseekWeb" && before.bytes > 0 && typeof this.getDeepSeekWebPagesCacheBytes === "function") {
        this.adjustDeepSeekWebPagesCacheBytes?.(-before.bytes);
      } else if ((!subcategory || subcategory === "all") && pageStatsBefore?.bytes > 0) {
        this.adjustDeepSeekWebPagesCacheBytes?.(-pageStatsBefore.bytes);
      }

      return {
        cleared: true,
        clearedBytes: before.bytes,
        clearedFiles: before.files,
        formatted: this.formatBytes(before.bytes)
      };
    }

    openFolder(targetPath) {
      const path = String(targetPath || this.root).trim();
      let file = U.createLocalFile(path);
      try {
        if (!file.exists()) {
          const parentDir = PathUtils.parent(path);
          if (parentDir) file = U.createLocalFile(parentDir);
        }
      } catch (_) {}

      try {
        if (file.isDirectory()) {
          file.launch();
          return true;
        }
      } catch (_) {}
      try {
        if (typeof file.reveal === "function") {
          file.reveal();
          return true;
        }
      } catch (_) {}
      try {
        file.launch();
        return true;
      } catch (_) {
        const service = Cc["@mozilla.org/uriloader/external-protocol-service;1"]
          .getService(Ci.nsIExternalProtocolService);
        service.loadURI(Services.io.newFileURI(file));
        return true;
      }
    }

    getDeepSeekWebPagesCacheBytes() {
      return Number(U.getPref("deepseekWebCacheBytes", 0)) || 0;
    }

    setDeepSeekWebPagesCacheBytes(bytes) {
      const val = Math.max(0, Number(bytes) || 0);
      U.setPref("deepseekWebCacheBytes", val);
      return val;
    }

    recordDeepSeekWebPagesWritten(bytesWritten) {
      return this.adjustDeepSeekWebPagesCacheBytes(Math.max(0, Number(bytesWritten) || 0));
    }

    adjustDeepSeekWebPagesCacheBytes(delta) {
      const current = this.getDeepSeekWebPagesCacheBytes();
      return this.setDeepSeekWebPagesCacheBytes(Math.max(0, current + (Number(delta) || 0)));
    }

    async ensureDeepSeekWebPagesCacheBytesInitialized() {
      if (U.getPref("deepseekWebCacheBytesInitialized", false)) {
        return this.getDeepSeekWebPagesCacheBytes();
      }
      let total = 0;
      if (await this.exists(this.documentsRoot)) {
        for (const docDir of await this.list(this.documentsRoot)) {
          const info = await this.stat(docDir);
          if (!info || info.type !== "directory") continue;
          total += (await this.deepSeekWebPagesStatsAtDocumentDir(docDir)).bytes;
        }
      }
      this.setDeepSeekWebPagesCacheBytes(total);
      U.setPref("deepseekWebCacheBytesInitialized", true);
      return total;
    }

    dismissDeepSeekWebCacheAlert(cooldownMs = PAGE_CACHE_ALERT_COOLDOWN_MS) {
      const until = Date.now() + Math.max(0, Number(cooldownMs) || PAGE_CACHE_ALERT_COOLDOWN_MS);
      U.setPref("deepseekWebCacheAlertDismissedUntil", until);
    }

    shouldAlertDeepSeekWebCache(currentBytes = null) {
      const bytes = currentBytes !== null ? Number(currentBytes) : this.getDeepSeekWebPagesCacheBytes();
      if (bytes < PAGE_CACHE_ALERT_THRESHOLD_BYTES) return false;
      const dismissedUntil = Number(U.getPref("deepseekWebCacheAlertDismissedUntil", 0)) || 0;
      return Date.now() > dismissedUntil;
    }
  }

  // 同步占用清理锁，避免检查后到删除前有新任务进入；所有入口共用此边界。
  for (const name of ["clearDocument", "clearTranslation", "clearDocumentSubcategory", "clearTempFiles", "clearBookCacheFiles", "uninstallBabelDoc",
    "clearDocumentsForDeletedItemIDs", "clearOrphanedDocuments", "clearEdgeLocalFiles", "clearRuntimeCache", "clearRuntime"]) {
    const clear = Storage.prototype[name];
    Storage.prototype[name] = async function (...args) {
      if (this._cacheCleanup || this._cacheActivities) {
        throw new Error("有任务正在运行或缓存正在清理，请完成后再清理缓存");
      }
      this._cacheCleanup = true;
      try { return await clear.apply(this, args); }
      finally { this._cacheCleanup = false; }
    };
  }

  Storage.LOCAL_OCR_BUILTIN_REVISION = LOCAL_OCR_BUILTIN_REVISION;
  Storage.LOCAL_OCR_DEFAULTS_DIGEST = LOCAL_OCR_DEFAULTS_DIGEST;
  Storage.BABELDOC_PARSER_BUILTIN_REVISION = BABELDOC_PARSER_BUILTIN_REVISION;
  Storage.BABELDOC_PARSER_DEFAULTS_DIGEST = BABELDOC_PARSER_DEFAULTS_DIGEST;
  LitMTrans.Storage = Storage;
})(this);
