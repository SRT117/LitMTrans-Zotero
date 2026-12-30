var LitMTrans;
var LitMTransController;
var LitMTransChromeHandle;
var LitMTransDeepSeekActorError;
var LitMTransDeepSeekActorFile;
var LitMTransDeepSeekActorParentFile;

function shutdownAgentAcquisitionForApplicationExit() {
  recordAgentShutdownProbe("agentTestShutdownProbeQuitStarted");
  recordAgentShutdownProbe("agentTestShutdownProbeAcquisitionAvailable", Boolean(LitMTransController?.agent?.facade?.acquisition));
  try {
    const pending = LitMTransController?.agent?.facade?.acquisition?.shutdown?.();
    recordAgentShutdownProbe("agentTestShutdownProbeStopStarted", Boolean(pending));
    pending?.catch?.(error => litmtransLog(`Agent acquisition 关闭失败: ${error?.message || error}`));
  }
  catch (error) { litmtransLog(`Agent acquisition 关闭失败: ${error?.message || error}`); }
}

var LitMTransAgentShutdownObserver = {
  observe(_subject, topic) {
    if (topic !== "quit-application-granted") return;
    recordAgentShutdownProbe("agentTestShutdownProbeObserverReached");
    shutdownAgentAcquisitionForApplicationExit();
  }
};
// Explicit aliases: the bootstrap global is privileged but is not a regular
// browser Window. Do not rely on version-specific implicit Cc/Ci globals.
var Cc = Components.classes;
var Ci = Components.interfaces;
var Cu = Components.utils;

function litmtransLog(message) {
  try {
    Zotero.debug(`[LitMTrans] ${message}`);
  }
  catch (_) {}
}

function install() {
  litmtransLog("Installed");
}

async function startup({ id, version, rootURI }) {
  litmtransLog(`Starting ${version}`);
  await Zotero.initializationPromise;

  try {
    ChromeUtils.importESModule("chrome://zotero/content/actors/ActorManager.mjs");
  } catch (_) {}

  const aomStartup = Cc["@mozilla.org/addons/addon-manager-startup;1"]
    .getService(Ci.amIAddonManagerStartup);
  const manifestURI = Services.io.newURI(rootURI + "manifest.json");
  LitMTransChromeHandle = aomStartup.registerChrome(manifestURI, [
    ["content", "litmtrans", ""]
  ]);

  LitMTransDeepSeekActorError = null;
  let actorRootURI = rootURI + "src/deepseek-web/";
  let actorFileName = "DeepSeekActorChild.sys.mjs";
  let actorParentFileName = "DeepSeekActorParent.sys.mjs";
  try {
    // 开发目录与 XPI 均从原包读取同一份模块，再使用相同的沙箱可读路径加载。
    {
      const actorDirectory = PathUtils.join(Zotero.Profile.dir, "chrome", "litmtrans-deepseek");
      await IOUtils.makeDirectory(actorDirectory, { createAncestors: true });
      actorFileName = `DeepSeekActorChild-${Services.uuid.generateUUID().toString().replace(/[{}]/g, "")}.sys.mjs`;
      actorParentFileName = `DeepSeekActorParent-${Services.uuid.generateUUID().toString().replace(/[{}]/g, "")}.sys.mjs`;
      const { NetUtil } = ChromeUtils.importESModule("resource://gre/modules/NetUtil.sys.mjs");
      const childChannel = NetUtil.newChannel({
        uri: actorRootURI + "DeepSeekActorChild.sys.mjs",
        loadUsingSystemPrincipal: true
      });
      const childSource = await Zotero.File.getContentsAsync(childChannel, "UTF-8");
      const parentChannel = NetUtil.newChannel({
        uri: actorRootURI + "DeepSeekActorParent.sys.mjs",
        loadUsingSystemPrincipal: true
      });
      const parentSource = await Zotero.File.getContentsAsync(parentChannel, "UTF-8");
      LitMTransDeepSeekActorFile = PathUtils.join(actorDirectory, actorFileName);
      await IOUtils.writeUTF8(LitMTransDeepSeekActorFile, childSource);
      LitMTransDeepSeekActorParentFile = PathUtils.join(actorDirectory, actorParentFileName);
      await IOUtils.writeUTF8(LitMTransDeepSeekActorParentFile, parentSource);
      actorRootURI = PathUtils.toFileURI(actorDirectory) + "/";
    }
    const resHandler = Services.io.getProtocolHandler("resource")
      .QueryInterface(Ci.nsIResProtocolHandler);
    resHandler.setSubstitution("litmtrans-deepseek-actors", Services.io.newURI(actorRootURI));
  } catch (resErr) {
    LitMTransDeepSeekActorError = String(resErr);
    litmtransLog(`setSubstitution failed: ${resErr}`);
  }

  try {
    ChromeUtils.unregisterWindowActor("LitMTransDeepSeek");
  } catch (_) {}

  // ESM 缓存通过 UUID 唯一文件名破除，不附加非法字符 query。
  const childURI = `resource://litmtrans-deepseek-actors/${actorFileName}`;
  const parentURI = `resource://litmtrans-deepseek-actors/${actorParentFileName}`;
  litmtransLog(`Register DeepSeek actor: ${childURI}`);
  try {
    if (LitMTransDeepSeekActorError) throw new Error(LitMTransDeepSeekActorError);
    ChromeUtils.registerWindowActor("LitMTransDeepSeek", {
      child: {
        esModuleURI: childURI,
        events: {
          contextmenu: { capture: true, mozSystemGroup: true }
        }
      },
      parent: {
        esModuleURI: parentURI,
      },
      matches: [
        "https://chat.deepseek.com/*",
        "https://*.deepseek.com/*"
      ],
      allFrames: true,
    });
    litmtransLog("LitMTransDeepSeek actor registered");
  } catch (actorErr) {
    LitMTransDeepSeekActorError = String(actorErr);
    litmtransLog(`registerWindowActor failed: ${actorErr}`);
  }

  const scripts = [
    // Keep ZIP decompression independent from the host's nsIZipReader.
    // MinerU sometimes produces valid DEFLATE archives that that component
    // cannot extract on particular Firefox/Zotero builds.
    "assets/vendor/pako/pako_inflate.min.js",
    // MinerU accepts at most 200 PDF pages per upload. pdf-lib performs the
    // lossless page-copy split locally; no source document is sent elsewhere.
    "assets/vendor/pdf-lib/pdf-lib.min.js",
    "src/ported-core.js",
    "src/release-notes.js",
    "src/utils.js",
    "src/sentence-highlight.js",
    "src/pdf-links.js",
    "src/diagram-cache.js",
    "src/caj-converter.js",
    "src/storage.js",
    "src/secrets.js",
    "src/http.js",
    "assets/vendor/katex/katex.min.js",
    "src/markdown.js",
    "src/mineru.js",
    "src/parser-model.js", "src/paddle-adapter.js", "src/paddle.js", "src/paddle-lines.js", "src/babeldoc.js", "src/parser.js",
    "src/llm.js",
    "src/edge-local-translation.js",
    "src/web-machine-translation.js",
    "src/translation.js",
    "src/layout-tables.js", "src/layout-images.js", "src/layout.js",
    "src/chat.js",
    "src/pipeline.js",
    "src/icon-reader.js",
    "src/deepseek-web/stream.js",
    "src/deepseek-web/pdf-pages.js",
    "src/deepseek-web/driver.js",
    "src/deepseek-web/provider.js",
    "src/updater.js",
    "src/reader-image-theme.js",
    "src/controller.js",
    "src/agent/contracts.js",
    "src/agent/capability-policy.js",
    "src/agent/task-manager.js",
    "src/agent/background-ai.js",
    "src/agent/external-approval.js",
    "src/agent/zotero-write-coordinator.js",
    "src/agent/mcp/http-request-reader.js",
    "src/agent/item-formatter.js",
    "src/agent/collection-formatter.js",
    "src/agent/annotation-formatter.js",
    "src/agent/library-service.js",
    "src/agent/artifact-service.js",
    "src/agent/research-service.js",
    "src/agent/corpus-index.js",
    "src/agent/export-service.js",
    "src/agent/citation-service.js",
    "src/agent/import-service.js",
    "src/agent/literature/paper-card.js",
    "src/agent/literature/paper-card-index.js",
    "src/agent/literature/candidate-store.js",
    "src/agent/literature/provider-base.js",
    "src/agent/literature/openalex-provider.js",
    "src/agent/literature/semantic-scholar-provider.js",
    "src/agent/literature/crossref-provider.js",
    "src/agent/literature/arxiv-provider.js",
    "src/agent/literature/europepmc-provider.js",
    "src/agent/literature/ranking.js",
    "src/agent/literature/literature-graph.js",
    "src/agent/literature/discovery-service.js",
    "src/agent/acquisition/platform-descriptor.js",
    "src/agent/acquisition/runtime-adapters.js",
    "src/agent/acquisition/runtime-manifest.js",
    "src/agent/acquisition/managed-runtime.js",
    "src/agent/acquisition/pdf-validator.js",
    "src/agent/acquisition/existing-attachment-provider.js",
    "src/agent/acquisition/direct-oa-provider.js",
    "src/agent/acquisition/scansci-mcp-client.js",
    "src/agent/acquisition/scansci-institution.js",
    "src/agent/acquisition/scansci-provider.js",
    "src/agent/acquisition/acquisition-service.js",
    "src/agent/review-workspace.js",
    "src/agent/bootstrap-instruction.js",
    "src/agent/facade.js",
    "src/agent/mcp/tools.js",
    "src/agent/mcp/protocol.js",
    "src/agent/mcp/client-config.js",
    "src/agent/mcp/server.js"
  ];
  for (const script of scripts) {
    Services.scriptloader.loadSubScript(rootURI + script);
  }
  LitMTrans.DeepSeekWeb.actorRegistrationError = LitMTransDeepSeekActorError;

  LitMTrans.Utils.migrateLegacyPreferences();
  LitMTrans.Utils.migrateChatEngineWebDefault();
  LitMTrans.Utils.repairSharedChatModelPreference();
  let storage = new LitMTrans.Storage();
  const prefs = LitMTrans.Utils;
  const notifyStorage = message => Services.prompt.alert(null, "LitMTrans数据迁移", message);
  if (prefs.getPref("storageParent", "") && (await storage.stat(storage.documentsRoot))?.type !== "directory") {
    const win = Zotero.getMainWindow?.() || Services.wm.getMostRecentWindow(null);
    const message = `无法访问数据目录：\n${storage.root}\n\n是否重新选择已有的litmtrans文件夹？也可以取消，连接存储设备后重启Zotero。`;
    while (Services.prompt.confirm(win, "LitMTrans数据目录", message)) {
      const selected = await LitMTrans.Controller.selectDirectoryExportPath(win, "选择已有的litmtrans文件夹");
      if (!selected) return;
      try {
        prefs.setPref("pendingStorageParent", "");
        storage = await storage.recoverLocation(selected);
        break;
      } catch (error) { notifyStorage(error.message || String(error)); }
    }
    if ((await storage.stat(storage.documentsRoot))?.type !== "directory") return;
  }
  const pending = prefs.getPref("pendingStorageParent", "");
  if (pending) {
    prefs.setPref("pendingStorageParent", "");
    const progress = new Zotero.ProgressWindow({ closeOnClick: false });
    progress.changeHeadline("正在迁移LitMTrans数据，请勿退出Zotero");
    const progressItem = new progress.ItemProgress("", "正在准备迁移...");
    progressItem.setProgress(0);
    progress.show();
    try {
      const warnings = await storage.migrateTo(pending, ({ label, percent }) => {
        progressItem.setText(label);
        progressItem.setProgress(percent);
      });
      if (warnings.length) {
        notifyStorage([`已迁移到${pending}。`, ...warnings].join("\n"));
      } else {
        const done = new Zotero.ProgressWindow({ closeOnClick: true });
        done.changeHeadline("LitMTrans 数据迁移完成");
        const doneItem = new done.ItemProgress("chrome://zotero/skin/tick.png", `已迁移到 ${pending}`);
        doneItem.setProgress(100);
        done.show();
        done.startCloseTimer(10000);
      }
    } catch (error) {
      notifyStorage(`迁移失败，继续使用原目录。\n${error.message || error}`);
    } finally {
      progress.close();
    }
  }
  LitMTransController = LitMTrans.createController({ id, version, rootURI });
  Zotero.LitMTransController = LitMTransController;
  LitMTransController.syncPaddleModel({
    revision: LitMTrans.PaddleInternals.MODEL_CATALOG_REVISION,
    paddle: { model: LitMTrans.PaddleInternals.DEFAULT_MODEL, minPluginVersion: "2.1.9",
      apiProtocol: "aistudio-jobs-v2", resultSchema: "paddle-layout-blocks-v1" }
  });
  await LitMTransController.init();

  Zotero.PreferencePanes.register({
    pluginID: id,
    id: "litmtrans-preferences",
    label: "LitMTrans",
    image: rootURI + "assets/icon.ico",
    src: rootURI + "src/preferences.xhtml",
    scripts: [rootURI + "src/settings-view-model.js", rootURI + "src/preferences.js"],
    stylesheets: [rootURI + "src/preferences.css"]
  });

  LitMTransController.addToAllWindows();
  try { Services.obs.removeObserver(LitMTransAgentShutdownObserver, "quit-application-granted"); } catch (_) {}
  Services.obs.addObserver(LitMTransAgentShutdownObserver, "quit-application-granted");
}

function onMainWindowLoad({ window }) {
  LitMTransController?.addToWindow(window);
}

function onMainWindowUnload({ window }) {
  LitMTransController?.removeFromWindow(window);
  if (LitMTransController?.windows?.size) return;
  recordAgentShutdownProbe("agentTestShutdownProbeMainWindowUnloadReached");
  shutdownAgentAcquisitionForApplicationExit();
}

async function shutdown(data, reason) {
  litmtransLog("Shutting down");
  recordAgentShutdownProbe("agentTestShutdownProbeControllerShutdownStarted");
  try {
    await LitMTransController?.shutdown(reason);
    recordAgentShutdownProbe("agentTestShutdownProbeControllerShutdownCompleted");
  }
  catch (error) {
    Zotero.logError(error);
  }
  try { Services.obs.removeObserver(LitMTransAgentShutdownObserver, "quit-application-granted"); } catch (_) {}
  try {
    delete Zotero.LitMTransController;
  }
  catch (_) {}
  LitMTransController = undefined;
  LitMTrans = undefined;
  try {
    ChromeUtils.unregisterWindowActor("LitMTransDeepSeek");
  } catch (_) {}
  try {
    const resHandler = Services.io.getProtocolHandler("resource")
      .QueryInterface(Ci.nsIResProtocolHandler);
    resHandler.setSubstitution("litmtrans-deepseek-actors", null);
  } catch (_) {}
  if (LitMTransDeepSeekActorFile) {
    try {
      await IOUtils.remove(LitMTransDeepSeekActorFile, { ignoreAbsent: true });
    } catch (error) { Zotero.logError(error); }
    LitMTransDeepSeekActorFile = null;
  }
  if (LitMTransDeepSeekActorParentFile) {
    try {
      await IOUtils.remove(LitMTransDeepSeekActorParentFile, { ignoreAbsent: true });
    } catch (error) { Zotero.logError(error); }
    LitMTransDeepSeekActorParentFile = null;
  }
  if (LitMTransChromeHandle) {
    LitMTransChromeHandle.destruct();
    LitMTransChromeHandle = null;
  }
}

function recordAgentShutdownProbe(name, value = true) {
  try {
    if (LitMTrans?.Utils?.getPref?.("agentTestShutdownProbe", false)) {
      LitMTrans.Utils.setPref(name, value);
      Services.prefs.savePrefFile(null);
    }
  }
  catch (_) {}
}

function uninstall() {
  litmtransLog("Uninstalled");
}
