(function (global) {
  "use strict";

  const LitMTrans = global.LitMTrans = global.LitMTrans || {};

  const ADDON_ID = "litmtrans@srt117.github.io";
  const REPO = "SRT117/LitMTrans-Zotero";
  const GITEE_UPDATE_URL = `https://gitee.com/${REPO}/raw/main/update.json`;
  const OFFICIAL_UPDATE_URL = `https://github.com/${REPO}/releases/latest/download/update.json`;

  // Gitee is authoritative for domestic users; GitHub is a fallback only.
  const UPDATE_MANIFEST_SOURCES = [
    GITEE_UPDATE_URL,
    OFFICIAL_UPDATE_URL
  ];

  function getDownloadMirrors(officialUpdateLink) {
    const rawUrl = String(officialUpdateLink || "").trim();
    if (!rawUrl) return [];

    const githubReleasePrefix = `https://github.com/${REPO}/releases/download/`;
    const giteeReleasePrefix = `https://gitee.com/${REPO}/releases/download/`;

    if (rawUrl.startsWith(giteeReleasePrefix)) {
      const githubUrl = rawUrl.replace(
        giteeReleasePrefix,
        githubReleasePrefix
      );
      return [rawUrl, githubUrl];
    }

    if (rawUrl.startsWith(githubReleasePrefix)) {
      const giteeUrl = rawUrl.replace(
        githubReleasePrefix,
        giteeReleasePrefix
      );
      return [giteeUrl, rawUrl];
    }

    if (rawUrl.startsWith("https://github.com/")) {
      return [rawUrl];
    }

    return [rawUrl];
  }

  function getAddonManager() {
    try {
      return ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs").AddonManager;
    } catch (_) {
      try {
        return ChromeUtils.import("resource://gre/modules/AddonManager.jsm").AddonManager;
      } catch (_) {
        return global.AddonManager || null;
      }
    }
  }

  function log(message) {
    try {
      if (LitMTrans.Utils?.getPref("debug", false) && typeof Zotero !== "undefined" && Zotero.debug) {
        Zotero.debug(`[LitMTrans Updater] ${message}`);
      }
    } catch (_) {}
  }

  function newTimeoutController(timeoutMs, abortReason) {
    const controller = LitMTrans.Utils?.newAbortController
      ? LitMTrans.Utils.newAbortController()
      : (typeof AbortController === "function" ? new AbortController() : null);
    let timer = null;
    if (controller && timeoutMs > 0) {
      timer = setTimeout(() => {
        try { controller.abort(abortReason); } catch (_) {}
      }, timeoutMs);
    }
    return {
      signal: controller?.signal,
      cleanup: () => { if (timer) clearTimeout(timer); }
    };
  }

  async function fetchJsonWithFullTimeout(url, timeoutMs = 8000) {
    const link = newTimeoutController(timeoutMs, "请求元数据超时");
    try {
      const res = await fetch(url, {
        signal: link.signal,
        cache: "no-store",
        headers: { "Accept": "application/json" }
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } finally {
      link.cleanup();
    }
  }

  async function fetchBytesWithFullTimeout(url, timeoutMs = 120000, onProgress = null) {
    const link = newTimeoutController(timeoutMs, "下载安装包超时（超过120秒未完成）");
    try {
      const res = await fetch(url, {
        signal: link.signal,
        cache: "no-store",
        headers: { "Accept": "application/octet-stream,*/*" }
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);

      const contentLengthHeader = res.headers.get("Content-Length");
      const totalBytes = contentLengthHeader ? parseInt(contentLengthHeader, 10) : 0;

      if (res.body && typeof res.body.getReader === "function") {
        const reader = res.body.getReader();
        const chunks = [];
        let receivedBytes = 0;
        let lastReportTime = 0;

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
          receivedBytes += value.length;

          const now = Date.now();
          if (typeof onProgress === "function" && (now - lastReportTime > 200 || receivedBytes === totalBytes)) {
            lastReportTime = now;
            let percentStr = "";
            if (totalBytes > 0) {
              const percent = Math.min(99, Math.round((receivedBytes / totalBytes) * 100));
              percentStr = ` (${percent}%)`;
            } else {
              const mb = (receivedBytes / (1024 * 1024)).toFixed(1);
              percentStr = ` (${mb} MB)`;
            }
            onProgress({
              stage: "downloading",
              message: `正在下载更新包${percentStr}...`,
              loaded: receivedBytes,
              total: totalBytes
            });
          }
        }

        const combined = new Uint8Array(receivedBytes);
        let offset = 0;
        for (const chunk of chunks) {
          combined.set(chunk, offset);
          offset += chunk.length;
        }
        return combined;
      }

      const buf = await res.arrayBuffer();
      return new Uint8Array(buf);
    } finally {
      link.cleanup();
    }
  }

  async function computeSha256(bytes) {
    if (typeof crypto !== "undefined" && crypto?.subtle?.digest) {
      const buffer = await crypto.subtle.digest("SHA-256", bytes);
      const array = Array.from(new Uint8Array(buffer));
      return array.map(b => b.toString(16).padStart(2, "0")).join("").toLowerCase();
    }
    if (typeof require === "function") {
      try {
        const { createHash } = require("node:crypto");
        return createHash("sha256").update(bytes).digest("hex").toLowerCase();
      } catch (_) {}
    }
    throw new Error("当前环境缺少 SHA-256 密码学哈希支持");
  }

  function compareVersions(v1, v2) {
    try {
      if (typeof Services !== "undefined" && Services.vc?.compare) {
        return Services.vc.compare(String(v1), String(v2));
      }
    } catch (_) {}
    return String(v1).localeCompare(String(v2), undefined, { numeric: true });
  }

  function normalizeAnnouncements(items) {
    if (!Array.isArray(items)) return [];
    const normalized = [];
    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      const id = String(item.id || "").trim();
      const title = String(item.title || "").trim();
      const message = String(item.message || "").trim();
      if (!id || !title || !message) continue;

      const level = ["alert", "warning", "info"].includes(item.level) ? item.level : "info";
      const date = typeof item.date === "string" ? item.date.trim() : "";
      const targetMaxVersion = typeof item.targetMaxVersion === "string" ? item.targetMaxVersion.trim() : "";
      const targetMinVersion = typeof item.targetMinVersion === "string" ? item.targetMinVersion.trim() : "";
      const expireAt = typeof item.expireAt === "string" ? item.expireAt.trim() : "";
      if (expireAt && Number.isNaN(Date.parse(expireAt))) {
        continue;
      }

      let action = null;
      if (item.action && typeof item.action === "object") {
        const type = ["update", "url", "dismiss"].includes(item.action.type) ? item.action.type : "update";
        const text = String(item.action.text || (type === "update" ? "立即更新" : "查看详情")).trim();
        const url = typeof item.action.url === "string" ? item.action.url.trim() : "";
        action = { type, text, url };
      }

      normalized.push({
        id,
        title,
        message,
        level,
        date,
        targetMaxVersion,
        targetMinVersion,
        expireAt,
        action,
        cancelText: String(item.cancelText || "我知道了").trim()
      });
    }
    return normalized;
  }

  function isAnnouncementApplicable(item, currentVersion, dismissedSet = new Set()) {
    if (!item || !item.id) return false;
    if (dismissedSet && typeof dismissedSet.has === "function" && dismissedSet.has(item.id)) {
      return false;
    }
    if (item.expireAt) {
      const exp = Date.parse(item.expireAt);
      if (Number.isNaN(exp) || Date.now() > exp) return false;
    }
    const current = String(currentVersion || "").trim();
    if (current) {
      if (item.targetMaxVersion && compareVersions(current, item.targetMaxVersion) > 0) {
        return false;
      }
      if (item.targetMinVersion && compareVersions(current, item.targetMinVersion) < 0) {
        return false;
      }
    }
    return true;
  }

  function normalizeLocalOCREntry(entry) {
    if (!entry || typeof entry !== "object") return null;
    const version = String(entry.version || "").trim();
    const minPluginVersion = String(entry.minPluginVersion || "0").trim();
    if (!/^v?\d+(?:\.\d+)*$/.test(version) || !/^\d+(?:\.\d+)*$/.test(minPluginVersion)) return null;
    if (!entry.files || typeof entry.files !== "object") return null;
    const files = {};
    const bannedHost = /cdn\.jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com/i;
    for (const [name, spec] of Object.entries(entry.files)) {
      if (!/^[A-Za-z0-9._-]{1,128}$/.test(name) || name.includes("..")) return null;
      const sha256 = String(spec?.sha256 || "").trim().toLowerCase();
      const urls = Array.isArray(spec?.urls)
        ? spec.urls.map(item => String(item || "").trim()).filter(url => /^https:\/\//i.test(url) && !/\s/.test(url) && !bannedHost.test(url))
        : [];
      if (!Number.isSafeInteger(spec?.size) || spec.size < 1 || !/^[a-f0-9]{64}$/.test(sha256) || !urls.length) return null;
      files[name] = { size: spec.size, sha256, urls };
    }
    return Object.keys(files).length ? { version, minPluginVersion, files } : null;
  }

  function normalizeParserModels(value) {
    if (!Number.isSafeInteger(value?.revision) || value.revision < 1) return null;
    const output = { revision: value.revision };
    for (const [key, pattern, schema] of [
      ["paddle", /^PaddleOCR-VL(?:-[A-Za-z0-9][A-Za-z0-9._-]{0,63})?$/, "paddle-layout-blocks-v1"],
      ["paddleOCR", /^PP-OCRv[0-9][A-Za-z0-9._-]{0,63}$/, "paddle-text-lines-v1"]
    ]) {
      const entry = value[key];
      if (typeof entry?.model !== "string" || !pattern.test(entry.model) || entry.model !== entry.model.trim()
        || typeof entry.minPluginVersion !== "string" || !/^\d+(?:\.\d+)*$/.test(entry.minPluginVersion)
        || entry.minPluginVersion !== entry.minPluginVersion.trim()
        || entry.apiProtocol !== "aistudio-jobs-v2" || entry.resultSchema !== schema) continue;
      output[key] = { model: entry.model, minPluginVersion: entry.minPluginVersion,
        apiProtocol: entry.apiProtocol, resultSchema: entry.resultSchema };
    }
    const localOCR = normalizeLocalOCREntry(value.localOCR);
    if (localOCR) output.localOCR = localOCR;
    const babelDocParser = normalizeBabelDocParserEntry(value.babelDocParser);
    if (babelDocParser) output.babelDocParser = babelDocParser;
    return output.paddle || output.paddleOCR || output.localOCR || output.babelDocParser ? output : null;
  }

  function normalizeBabelDocParserEntry(entry) {
    if (!entry || typeof entry !== "object") return null;
    const version = String(entry.version || "").trim();
    const minPluginVersion = String(entry.minPluginVersion || "0").trim();
    const fileName = String(entry.fileName || "").trim();
    const sha256 = String(entry.sha256 || "").trim().toLowerCase();
    const bannedHost = /cdn\.jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com/i;
    const urls = Array.isArray(entry.urls)
      ? entry.urls.map(item => String(item || "").trim()).filter(url => /^https:\/\//i.test(url) && !/\s/.test(url) && !bannedHost.test(url))
      : [];
    if (!/^v?\d+(?:\.\d+)*$/.test(version) || !/^\d+(?:\.\d+)*$/.test(minPluginVersion)
      || !/^[A-Za-z0-9._-]{1,128}\.zip$/i.test(fileName) || fileName.includes("..")
      || !Number.isSafeInteger(entry.size) || entry.size < 1 || !/^[a-f0-9]{64}$/.test(sha256) || !urls.length) {
      return null;
    }
    const output = { version, minPluginVersion, fileName, size: entry.size, sha256, urls };
    if (entry.offline) {
      const { runtimes } = entry.offline;
      const runtimeEntries = Object.entries(runtimes || {});
      if (!runtimeEntries.length || runtimeEntries.some(([, runtime]) =>
        !Number.isSafeInteger(runtime?.size) || runtime.size < 1
        || !/^[a-f0-9]{64}$/.test(runtime.sha256 || "") || !/^https:\/\/[^\s]+$/i.test(runtime.url || ""))) return null;
      output.offline = { runtimes };
    }
    return output;
  }

  const Updater = {
    stagedVersion: null,
    isUpdating: false,
    compareVersions,
    normalizeAnnouncements,
    isAnnouncementApplicable,
    normalizeParserModels,

    async fetchUpdateManifest(timeoutMs = 8000, onProgress = null) {
      if (typeof onProgress === "function") {
        onProgress({ stage: "probing", message: "正在探测可用更新通道..." });
      }

      const fetchOne = async url => {
        const controller = LitMTrans.Utils?.newAbortController
          ? LitMTrans.Utils.newAbortController()
          : (typeof AbortController === "function" ? new AbortController() : null);
        let timer = null;
        try {
          if (controller && timeoutMs > 0) {
            timer = setTimeout(() => {
              try { controller.abort("请求元数据超时"); } catch (_) {}
            }, timeoutMs);
          }
          log(`Probing update manifest from: ${url}`);
          const res = await fetch(url, {
            signal: controller?.signal,
            cache: "no-store",
            headers: { "Accept": "application/json" }
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const data = await res.json();

          const addonEntry = data?.addons?.[ADDON_ID];
          const updateItem = Array.isArray(addonEntry?.updates) ? addonEntry.updates[0] : null;
          if (updateItem && typeof updateItem.version === "string" && updateItem.version.trim()) {
            const rawHash = String(updateItem.update_hash || "").replace(/^sha256:/i, "").toLowerCase().trim();
            if (!/^[a-f0-9]{64}$/.test(rawHash)) {
              throw new Error("更新元数据中的哈希格式非法或缺失，已终止解析");
            }
            const rawAnnouncements = Array.isArray(data?.announcements)
              ? data.announcements
              : (data?.notice ? [data.notice] : (data?.announcement ? [data.announcement] : []));
            const announcements = normalizeAnnouncements(rawAnnouncements);

            log(`Manifest resolved from ${url}, version: ${updateItem.version}, announcements: ${announcements.length}`);
            return {
              version: updateItem.version.trim(),
              updateLink: String(updateItem.update_link || "").trim(),
              updateHash: rawHash,
              sourceUrl: url,
              announcements,
              parserModels: normalizeParserModels(data.parserModels),
              raw: data
            };
          }
          throw new Error("清单中未包含有效插件版本条目");
        } finally {
          if (timer) clearTimeout(timer);
        }
      };

      const errors = [];
      // Prefer the Gitee release manifest for domestic users. Only try GitHub
      // if Gitee is offline or its manifest is invalid; never wait for a slow
      // fallback when the primary channel already succeeded.
      for (const url of UPDATE_MANIFEST_SOURCES) {
        try {
          return await fetchOne(url);
        }
        catch (error) {
          errors.push(`${url}: ${error?.message || String(error)}`);
          log(`Update manifest source failed: ${url}: ${error?.message || error}`);
        }
      }
      throw new Error(`无法连接更新元数据服务器: 所有节点均不可达（${errors.join("; ")}）`);
    },

    async checkUpdate(currentVersion, onProgress = null) {
      const manifestInfo = await this.fetchUpdateManifest(8000, onProgress);
      const remoteVersion = String(manifestInfo.version || "").trim();
      const current = String(currentVersion || "").trim();
      if (!remoteVersion || !current) {
        return { hasUpdate: false, version: current, announcements: manifestInfo?.announcements || [], parserModels: manifestInfo.parserModels };
      }

      const cmp = compareVersions(remoteVersion, current);

      return {
        hasUpdate: cmp > 0,
        version: remoteVersion,
        updateLink: manifestInfo.updateLink,
        updateHash: manifestInfo.updateHash,
        announcements: manifestInfo.announcements || [],
        parserModels: manifestInfo.parserModels
      };
    },

    async downloadAndVerifyXpi({ version, updateLink, updateHash }, onProgress) {
      const mirrors = getDownloadMirrors(updateLink);
      if (!mirrors.length) throw new Error("缺少有效的安装包下载地址");

      const expectedHash = String(updateHash || "").replace(/^sha256:/i, "").toLowerCase().trim();
      if (!/^[a-f0-9]{64}$/.test(expectedHash)) {
        throw new Error("更新元数据未提供合法 SHA-256 哈希值，拒绝下载未校验的安装包");
      }
      let lastErr = null;

      for (const url of mirrors) {
        try {
          if (typeof onProgress === "function") {
            onProgress({ stage: "downloading", message: `正在加速下载更新包 (v${version})...` });
          }
          log(`Downloading XPI from: ${url}`);
          // Fail over from a slow Gitee release download instead of blocking
          // the user's update for the full generic download timeout.
          const downloadTimeout = url.startsWith("https://gitee.com/") ? 45000 : 120000;
          const bytes = await fetchBytesWithFullTimeout(url, downloadTimeout, onProgress);

          if (!bytes || bytes.byteLength < 1024) {
            lastErr = new Error("下载的文件过小或损坏");
            continue;
          }

          if (typeof onProgress === "function") {
            onProgress({ stage: "verifying", message: "正在校验安装包完整性与安全性 (SHA-256)..." });
          }
          const actualHash = await computeSha256(bytes);
          if (actualHash !== expectedHash) {
            log(`Security hash mismatch for ${url}. Expected: ${expectedHash}, Actual: ${actualHash}`);
            lastErr = new Error(`安装包校验失败：SHA-256 哈希不匹配（可能遭篡改或网络损坏）`);
            continue;
          }
          log(`SHA-256 verification passed: ${actualHash}`);

          const tempDir = typeof PathUtils !== "undefined" ? (global.Zotero?.LitMTransController?.storage?.tempRoot || PathUtils.tempDir) : (require("node:os")?.tmpdir?.() || "");
          const tempXpiPath = typeof PathUtils !== "undefined"
            ? PathUtils.join(tempDir, `litmtrans-update-${version}.xpi`)
            : `${tempDir}/litmtrans-update-${version}.xpi`;

          if (typeof IOUtils !== "undefined") {
            await IOUtils.write(tempXpiPath, bytes, { mode: "overwrite" });
          } else if (typeof require === "function") {
            require("node:fs").writeFileSync(tempXpiPath, bytes);
          }

          log(`XPI successfully written to: ${tempXpiPath}`);
          return tempXpiPath;
        } catch (err) {
          lastErr = err;
          log(`Download from ${url} failed: ${err.message || String(err)}`);
        }
      }

      throw new Error(`下载更新包失败: ${lastErr?.message || "所有镜像节点连接超时"}`);
    },

    async installXpiFile(filePath, expectedVersion = "") {
      const AddonManager = getAddonManager();
      if (!AddonManager) {
        throw new Error("当前宿主环境缺少 AddonManager 扩展管理器");
      }

      const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
      file.initWithPath(filePath);

      const install = await AddonManager.getInstallForFile(file, "application/x-xpinstall");
      if (!install) {
        throw new Error("无法初始化 XPI 安装任务");
      }

      const candidateId = String(install.addon?.id || install.existingAddon?.id || "").trim();
      if (candidateId && candidateId !== ADDON_ID) {
        throw new Error(`安装包扩展标识不匹配（期望 ${ADDON_ID}，实际为 ${candidateId}）`);
      }

      const candidateVersion = String(install.addon?.version || "").trim();
      const targetVersion = String(expectedVersion || "").trim();
      if (candidateVersion && targetVersion && candidateVersion !== targetVersion) {
        throw new Error(`安装包版本不匹配（期望 v${targetVersion}，实际为 v${candidateVersion}）`);
      }

      return new Promise((resolve, reject) => {
        let settled = false;
        let timeoutTimer = null;

        const cleanup = () => {
          if (timeoutTimer) clearTimeout(timeoutTimer);
          try { install.removeListener(listener); } catch (_) {}
        };

        const finish = (action, val) => {
          if (settled) return;
          settled = true;
          cleanup();
          action(val);
        };

        timeoutTimer = setTimeout(() => {
          try { install.cancel(); } catch (_) {}
          finish(reject, new Error("安装更新超时（30秒内未完成响应），已取消任务"));
        }, 30000);

        const listener = {
          onDownloadFailed: () => finish(reject, new Error(install.error ? `安装包读取失败代码: ${install.error}` : "安装包读取失败")),
          onInstallEnded: () => finish(resolve, true),
          onInstallFailed: () => finish(reject, new Error(install.error ? `扩展安装失败代码: ${install.error}` : "更新安装失败")),
          onInstallCancelled: () => finish(reject, new Error("更新安装已取消"))
        };

        try {
          install.addListener(listener);
          const maybePromise = install.install();
          if (maybePromise && typeof maybePromise.catch === "function") {
            maybePromise.catch(err => finish(reject, err));
          }
        } catch (err) {
          finish(reject, err);
        }
      });
    },

    async applyUpdate(updateInfo, onStatus) {
      if (this.isUpdating) {
        throw new Error("更新任务已在进行中，请稍候");
      }
      this.isUpdating = true;

      let tempXpi = null;
      try {
        tempXpi = await this.downloadAndVerifyXpi(updateInfo, onStatus);

        if (typeof onStatus === "function") {
          onStatus({ stage: "installing", message: "正在载入新版本插件...", version: updateInfo.version });
        }

        await this.installXpiFile(tempXpi, updateInfo.version);
        this.stagedVersion = updateInfo.version;

        if (typeof onStatus === "function") {
          onStatus({ stage: "installed", message: `已成功更新至 v${updateInfo.version}！`, version: updateInfo.version });
        }

        return { success: true, version: updateInfo.version };
      } finally {
        if (tempXpi && typeof IOUtils !== "undefined") {
          try { await IOUtils.remove(tempXpi, { ignoreAbsent: true }); } catch (_) {}
        }
        this.isUpdating = false;
      }
    }
  };

  LitMTrans.Updater = Updater;
  LitMTrans.computeSha256 = computeSha256;
})(this);
