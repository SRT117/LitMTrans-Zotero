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

function testLayoutReferencePreviewsAndFigureLinks() {
  const { parseHTML } = require('linkedom');
  const { document, Node } = parseHTML('<html><body></body></html>');
  const workbench = fs.readFileSync(path.join(root, 'src', 'workbench.js'), 'utf8');
  const source = workbench.slice(workbench.indexOf('  function linkifyLayoutDocument('), workbench.indexOf('  function buildLayoutDocument('));
  const sandbox = { document, Node, NodeFilter: { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 } };
  vm.runInNewContext(source + '\nthis.linkify = linkifyLayoutDocument; this.figures = linkifyLayoutFigures; this.previews = setLayoutReferencePreviews;', sandbox);
  document.body.innerHTML = `<div class="layout-block type-body_text">参见[1–2]、图1、表2和Fig. 3。图9未找到。图1(a)保留。</div>
    <div class="layout-block type-ref_text">[1] First reference. 2024.</div>
    <div class="layout-block type-ref_text">[2] Second reference. 2025.</div>
    <div class="layout-block layout-caption type-image_caption">图1 拉伸试验结果</div>
    <div class="layout-block layout-caption type-table_caption">表2 试验参数</div>
    <div class="layout-block layout-caption type-image_caption">Fig. 3. Stress curve</div>`;
  sandbox.linkify(document.body, 'translation');
  sandbox.figures(document.body, 'translation');
  sandbox.previews(document.body);
  const links = [...document.querySelector('.type-body_text').querySelectorAll('a')];
  assert.deepEqual(links.map(link => link.textContent), ['1–2', '图1', '表2', 'Fig. 3']);
  assert.equal(links[0].title, '[1] First reference. 2024.\n\n[2] Second reference. 2025.');
  assert.equal(links[1].title, '图1 拉伸试验结果');
  assert.equal(links[2].title, '表2 试验参数');
  assert.equal(links[3].title, 'Fig. 3. Stress curve');
  for (const link of links) assert(document.getElementById(link.dataset.layoutReferenceTarget));
  assert.equal(document.querySelector('.layout-caption a'), null);
  document.body.innerHTML = '<div class="layout-block">图1 和 Table 2</div><div class="type-image_caption">图1 A</div><div class="type-image_caption">图1 B</div>';
  sandbox.figures(document.body, 'source');
  assert.equal(document.querySelector('a'), null, '重复或缺失的目标不能猜测链接');
}

function testExtendedLayoutAndStreamHyperlinks() {
  const { parseHTML } = require('linkedom');
  const { document, Node } = parseHTML('<html><body></body></html>');
  const workbench = fs.readFileSync(path.join(root, 'src', 'workbench.js'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'src', 'workbench.css'), 'utf8');
  const source = workbench.slice(workbench.indexOf('  function linkifyLayoutDocument('), workbench.indexOf('  function buildLayoutDocument('));
  const sandbox = { document, Node, NodeFilter: { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 } };
  vm.runInNewContext(
    source + '\nthis.linkify = linkifyLayoutDocument; this.figures = linkifyLayoutFigures; this.sections = linkifyLayoutSections; this.equations = linkifyLayoutEquations; this.stream = linkifyStreamDocument; this.previews = setLayoutReferencePreviews;',
    sandbox
  );

  document.body.innerHTML = `
    <div class="layout-block type-title">1. 引言</div>
    <div class="layout-block type-title">2. 方法</div>
    <div class="layout-block type-title">IV. 结果分析</div>
    <div class="layout-flow-stream"><div class="flow-para">
      Qi,<sup>1</sup> 为作者标号不应链接。
      详见 He等人 (2025)、（Huang et al., 2009; Washburn et al., 2008）、（Ben Moussa 等，2017）、Albergo &amp; Vanden-Eijnden (2022)、Chen (2018) 与 Chen et al. (2018)。
      结构见 Sections 1, 2, IV 与第四节；图见 FIG. 1、图 5、列于表一中（注意表一般不应链接）。公式见式 (1) 与等式 (2)。链接见（https://example.com/paper）。
    </div></div>
    <div class="layout-flow-stream"><div class="flow-para" data-style-kind="body_text">正文上标<sup data-layout-citation="1">1</sup>应链接。</div></div>
    <div class="layout-block type-text">FIG. 1. 实验装置。</div>
    <div class="layout-block layout-caption type-image_caption">Figure 5 shows the pressure history.</div>
    <div class="layout-block layout-caption type-chart_caption">图 5. 压力历史曲线。</div>
    <div class="layout-block layout-caption type-table_caption">TABLE I. 参数列表 (Huang et al., 2009)。</div>
    <div class="layout-block layout-formula" data-formula-tex="a = b \\tag{1}"><span class="layout-equation-number">(1)</span></div>
    <div class="layout-block layout-formula" data-formula-tex="c = d \\tag{2}"><span class="layout-equation-number">(2)</span></div>
    <div class="layout-flow-stream refs">
      <div class="flow-ref">[1] Numbered reference. 2020.</div>
      <div class="flow-ref">He, Y., Wang, L., Li, Z., 2025. Pulsating mode. Fuel 310, 112.</div>
      <div class="flow-ref">Huang, Z., Washburn, E.B., 2009. Kinetics. Proc. 32, 100-108.</div>
      <div class="flow-ref">Washburn, E.B., Trivedi, J.N., Catoire, L., 2008. Combustion study. Sci. 180, 1502.</div>
      <div class="flow-ref">Ben Moussa, A., Smith, K., 2017. Particle study. Shock Waves 27, 50-60.</div>
      <div class="flow-ref">Michael S Albergo and Eric Vanden-Eijnden. Flow matching. arXiv:2209.15571, 2022.</div>
      <div class="flow-ref">Ricky T. Q. Chen. torchdiffeq, 2018. URL https://github.com/rtqichen/torchdiffeq.</div>
      <div class="flow-ref">Ricky T. Q. Chen, Yulia Rubanova, Jesse Bettencourt, and David K Duvenaud. Neural ODEs. NeurIPS, 2018.</div>
    </div>
  `;
  // 模拟由 layoutPartHTML 为正文上标打标后交给 linkifyLayoutDocument。
  document.querySelectorAll('.flow-para[data-style-kind="body_text"] sup').forEach(s => { s.dataset.layoutCitation = '1'; });
  const firstPara = document.querySelector('.flow-para');
  firstPara.previousElementSibling;
  sandbox.linkify(document.body, 'translation');
  sandbox.figures(document.body, 'translation');
  sandbox.sections(document.body, 'translation');
  sandbox.equations(document.body, 'translation');
  sandbox.previews(document.body);

  const byText = text => [...document.querySelectorAll('a')].find(a => a.textContent === text);
  assert(!document.querySelector('.flow-para sup:not([data-layout-citation]) a'), '作者/单位上标在非正文块中不得误链接');
  assert(byText('He等人 (2025)'), '中文“等人”引文与非末尾年份应成功链接');
  assert(byText('Huang et al., 2009') && byText('Washburn et al., 2008'), '分号并列引文应分别链接且不吞并外侧右括号');
  assert(byText('Ben Moussa 等，2017'), '带空格复姓与中文逗号引文应链接');
  assert(byText('Albergo & Vanden-Eijnden (2022)'), 'First-Last 文献与双作者 & 引文应链接');
  assert.notEqual(byText('Chen (2018)')?.getAttribute('href'), byText('Chen et al. (2018)')?.getAttribute('href'), '同第一作者同年单作与多作应精确消歧');
  assert(byText('Sections 1') && byText('2') && byText('IV') && byText('第四节'), '多节并列与中文大写数字节号应链接');
  assert(byText('FIG. 1') && byText('图 5') && byText('表一'), '错分类的独立图注应恢复，伪 caption 不得覆盖真图注，罗马/中文表号应互通');
  assert(!byText('表一般'), '中文普通词语不得误识别为表格引用');
  assert.equal(byText('式 (1)')?.title, 'a = b \\tag{1}', '公式悬停预览应显示干净的 TeX 而非重复 DOM 文本');
  assert(byText('等式 (2)'), '中文“等式 (N)”引用应链接');
  assert.equal(byText('https://example.com/paper')?.getAttribute('href'), 'https://example.com/paper', '全角右括号不得混入 URL');

  // 流式模式端到端链接检查
  document.body.innerHTML = `
    <h2>1. 引言</h2>
    <p>参见第1节、图 1、式 (1) 与 Chen (2018)，文献 [1]。</p>
    <figure class="litmtrans-figure"><figcaption>图 1. 流式图注。</figcaption></figure>
    <span class="litmtrans-math-display" title="x = y \\tag{1}">x = y</span>
    <h2>References</h2>
    <ol><li>Ricky T. Q. Chen. torchdiffeq, 2018.</li></ol>
  `;
  sandbox.stream(document.body, 'stream-translation');
  const streamTexts = [...document.querySelectorAll('p a')].map(a => a.textContent);
  assert.deepEqual(streamTexts, ['第1节', '图 1', '式 (1)', 'Chen (2018)', '1']);

  assert(css.includes('--reader-link: color-mix(in srgb, var(--reader-ink) 25%, #3b82f6);')
    && css.includes('--layout-link: var(--reader-link);'),
  '阅读主题下各阅读模式使用同一蓝色链接色');
  assert(css.includes('[data-themed-background-ink="1"] a { color: color-mix(in srgb, var(--layout-background-ink, var(--reader-ink)) 25%, #3b82f6) !important; }'), '融合背景适配下超链接不得被正文前景色覆盖');
  assert(css.includes('.markdown-body a.litmtrans-link'), '流式阅读区链接应应用显式链接颜色');
  assert(workbench.includes('if (event.target?.closest?.("a[href], a[data-layout-reference-target]")'), '布局交互捕获阶段不得拦截普通超链接点击');
}

function testPDFReaderThemeCrossWindowAndFailureIsolation() {
  const controller = Object.create(context.LitMTrans.Controller.prototype);
  const events = [];
  const logs = [];
  const clones = new WeakSet();
  let notify;
  let failObserve = false;
  let disconnected = 0;
  const pdfWindow = {
    document: { documentElement: {}, querySelector: () => null },
    wrappedJSObject: { theme: { background: "#2E3440", foreground: "#D8DEE9" } },
    MutationObserver: class {
      constructor(callback) { notify = callback; }
      observe(root, options) {
        assert(clones.has(options), "内容窗口必须收到本窗口的参数对象");
        assert.equal(root, pdfWindow.document.documentElement);
        assert.equal(options.attributes, true);
        if (failObserve) throw new Error("observer unavailable");
      }
      disconnect() { disconnected++; }
    }
  };
  const runtime = { pdfPreview: { _internalReader: { _primaryView: { _iframeWindow: pdfWindow } } } };
  controller.sendToPage = (_, message) => { events.push(message.payload); return true; };
  controller.log = message => logs.push(message);
  const previousComponents = context.Components;
  context.Components = { utils: { cloneInto(value, target) {
    assert.equal(target, pdfWindow);
    const clone = JSON.parse(JSON.stringify(value));
    clones.add(clone);
    return clone;
  } } };
  try {
    const cleanup = controller.observePDFReaderTheme(runtime, 42);
    assert.equal(events.length, 1);
    assert.equal(events[0].theme.background, "#2E3440");
    notify();
    assert.equal(events.length, 1);
    pdfWindow.wrappedJSObject.theme = { background: "#F4ECD8", foreground: "#5B4636" };
    notify();
    assert.equal(events[1].theme.background, "#F4ECD8");
    assert.equal(events[1].attachmentID, 42);
    cleanup();
    assert.equal(disconnected, 1);
    failObserve = true;
    assert.doesNotThrow(() => controller.observePDFReaderTheme(runtime, 42)());
    assert.equal(events.length, 3, "监听失败仍应同步初始颜色");
    assert.equal(disconnected, 2);
    assert(logs.some(message => message.includes("observer unavailable")));
  }
  finally { context.Components = previousComponents; }
}

function testReaderThemeWithoutPreviewAndLegacyContentSwitch() {
  const controller = Object.create(context.LitMTrans.Controller.prototype);
  const keys = ["reader.darkTheme", "reader.lightTheme", "reader.contentDarkMode"];
  const saved = keys.map(key => [key, prefValues.has(key), prefValues.get(key)]);
  const runtime = { window: { matchMedia: () => ({ matches: true }) } };
  try {
    keys.forEach(key => prefValues.delete(key));
    assert.equal(controller.pdfReaderTheme(runtime).background, "#000000");
    prefValues.set("reader.contentDarkMode", false);
    assert.equal(controller.pdfReaderTheme(runtime).background, "#ffffff");
    prefValues.set("reader.darkTheme", "sepia");
    assert.equal(controller.pdfReaderTheme(runtime).background, "#F4ECD8");
    const view = { _useDarkMode: false, _iframeWindow: {
      document: { documentElement: { dataset: { colorScheme: "dark" } } }
    } };
    runtime.pdfPreview = { _internalReader: { _primaryView: view } };
    assert.equal(controller.pdfReaderTheme(runtime).background, "#ffffff");
    view._useDarkMode = true;
    assert.equal(controller.pdfReaderTheme(runtime).background, "#000000");
    view._iframeWindow.document.documentElement.dataset.colorScheme = "light";
    assert.equal(controller.pdfReaderTheme(runtime).background, "#ffffff");
  }
  finally {
    for (const [key, existed, value] of saved) {
      if (existed) prefValues.set(key, value); else prefValues.delete(key);
    }
  }
}

function testCustomReaderThemeNotificationUpdatesPreviewBeforeEmission() {
  const controller = Object.create(context.LitMTrans.Controller.prototype);
  const saved = {
    Components: context.Components, Notifier: context.Zotero.Notifier,
    SyncedSettings: context.Zotero.SyncedSettings, Libraries: context.Zotero.Libraries
  };
  let notify;
  let themes = [{ id: "custom1", background: "#123456", foreground: "#abcdef" }];
  let refreshes = 0;
  const pdfWindow = { document: {}, theme: { background: "#000000", foreground: "#ffffff" } };
  const readerWindow = {};
  const runtime = { attachmentID: 42, pdfPreview: {
    _iframeWindow: readerWindow,
    _internalReader: {
      _primaryView: { _iframeWindow: pdfWindow },
      setCustomThemes(value) { refreshes++; pdfWindow.theme = value[0] || null; }
    }
  } };
  const events = [];
  controller.emit = (_, event) => events.push(event);
  controller.log = message => { throw new Error(message); };
  context.Components = { utils: { cloneInto(value, target) {
    assert.equal(target, readerWindow);
    return JSON.parse(JSON.stringify(value));
  } } };
  context.Zotero.Libraries = { userLibraryID: 1 };
  context.Zotero.SyncedSettings = { get: () => themes };
  context.Zotero.Notifier = {
    registerObserver(observer) { notify = observer.notify; return 1; },
    unregisterObserver() {}
  };
  try {
    const cleanup = controller.observeWorkbenchReaderTheme(runtime);
    notify("modify", "setting", ["1/unrelated"]);
    assert.equal(refreshes, 0);
    notify("modify", "setting", ["1/readerCustomThemes"]);
    assert.equal(events[0].theme.background, "#123456");
    themes = [{ ...themes[0], background: "#654321" }];
    notify("modify", "setting", ["1/readerCustomThemes"]);
    assert.equal(events[1].theme.background, "#654321");
    themes = [];
    notify("delete", "setting", ["1/readerCustomThemes"]);
    assert.equal(events[2].theme.background, "#ffffff");
    assert.equal(refreshes, 3);
    cleanup();
  }
  finally {
    context.Components = saved.Components;
    for (const key of ["Notifier", "SyncedSettings", "Libraries"]) context.Zotero[key] = saved[key];
  }
}

async function testReaderThemeDiagnosticRestoresAutomaticScheme() {
  const controller = Object.create(context.LitMTrans.Controller.prototype);
  const saved = { Items: context.Zotero.Items, Libraries: context.Zotero.Libraries,
    Promise: context.Zotero.Promise, Components: context.Components };
  const attachment = { id: 42, isAttachment: () => true, attachmentContentType: "application/pdf" };
  const pdfWindow = { document: { documentElement: { dataset: { colorScheme: "dark" } } },
    PDFViewerApplication: { pdfViewer: {} }, theme: { background: "#2E3440", foreground: "#D8DEE9" } };
  const view = { _forcedColorScheme: null, _darkTheme: pdfWindow.theme, _iframeWindow: pdfWindow,
    setDarkTheme(theme) { this._darkTheme = pdfWindow.theme = theme; },
    setColorScheme(scheme) { this._forcedColorScheme = scheme; pdfWindow.document.documentElement.dataset.colorScheme = scheme || "dark"; }
  };
  const runtime = { bridgeInstalled: true };
  let mode = "stream";
  const page = { document: {
    documentElement: { dataset: { readerTheme: "true" }, style: { getPropertyValue: () => "#000000" } },
    getElementById: () => ({ appendChild() {} }),
    createElement: () => ({ appendChild() {}, remove() {} })
  },
    __LitMTrans_DIAGNOSTIC_READER_MODE__(next) {
      if (next === "layout") {
        mode = next;
        runtime.pdfPreview = { _internalReader: { _primaryView: view } };
        runtime.pdfPreviewCleanup = () => {};
      }
      return mode;
    },
    getComputedStyle() {
      const rgb = color => { const value = parseInt(color.slice(1), 16); return `rgb(${value >> 16}, ${(value >> 8) & 255}, ${value & 255})`; };
      return { backgroundColor: rgb(pdfWindow.theme.background), color: rgb(pdfWindow.theme.foreground) };
    }
  };
  runtime.browser = { contentWindow: page };
  controller.tabs = new Map([["test", runtime]]);
  controller.tabIDForAttachment = () => "test";
  controller.openWorkbench = async () => "test";
  const getState = controller.stateForAttachment = async () => ({});
  context.Zotero.Items = { getAll: async () => [attachment] };
  context.Zotero.Libraries = { userLibraryID: 1 };
  context.Zotero.Promise = { delay: async () => {} };
  context.Components = { utils: { cloneInto: value => JSON.parse(JSON.stringify(value)) } };
  try {
    const result = await controller.runReaderThemeProbe();
    assert.equal(result.streamFirstOpen, true);
    assert.equal(view._forcedColorScheme, null, "诊断应保留自动主题，而非固定当前系统配色");
    assert.equal(view._darkTheme.background, "#2E3440");
    assert.equal(controller.stateForAttachment, getState);
  }
  finally {
    context.Components = saved.Components;
    for (const key of ["Items", "Libraries", "Promise"]) context.Zotero[key] = saved[key];
  }
}

async function testLayoutPublicationRefreshesReaderTheme() {
  const source = fs.readFileSync(path.join(root, "src", "workbench.js"), "utf8");
  const functions = source.slice(source.indexOf("  function applyReaderTheme("), source.indexOf("  function ensureSourcePDF("));
  const render = source.slice(source.indexOf("  function renderLayoutPanes("), source.indexOf("  function layoutPageAtViewportAnchor("));
  const colors = new Map();
  let reply;
  let calls = 0;
  const sandbox = {
    state: { data: { item: { attachmentID: 42 }, layout: { model: { pages: [{}] } } } },
    document: { body: { dataset: {} }, documentElement: { dataset: {}, style: { setProperty: (key, value) => colors.set(key, value) } } },
    CSS: { supports: () => true },
    SentenceHighlight: { retheme() {} },
    els: { "translation-layout": {}, "translation-scroll": {} },
    renderLayoutPane() {}, renderMode() {},
    hostCall(method) {
      assert.equal(method, "reader-theme");
      calls++;
      return new Promise(resolve => { reply = resolve; });
    }
  };
  vm.createContext(sandbox);
  vm.runInContext(functions + render, sandbox);
  let publicationTheme;
  const syncTheme = sandbox.syncReaderTheme;
  sandbox.syncReaderTheme = () => (publicationTheme = syncTheme());
  sandbox.applyReaderTheme({ background: "#ffffff", foreground: "#121212" });
  sandbox.renderLayoutPanes();
  assert.equal(calls, 1);
  reply({ background: "#2E3440", foreground: "#D8DEE9" });
  await publicationTheme;
  assert.equal(colors.get("--reader-paper"), "#2E3440", "新排版页应获取原文当前主题");
  sandbox.document.body.dataset.printSnapshot = "layout-paint";
  sandbox.applyReaderTheme({ background: "#ffffff", foreground: "#121212" });
  assert.equal(colors.get("--reader-paper"), "#2E3440", "打印的临时浅色事件不能覆盖屏幕主题");
  delete sandbox.document.body.dataset.printSnapshot;
  const afterPrint = sandbox.syncReaderTheme();
  reply({ background: "#F4ECD8", foreground: "#5B4636" });
  await afterPrint;
  assert.equal(colors.get("--reader-paper"), "#F4ECD8", "打印后应同步期间选定的新主题");
  const pendingTheme = sandbox.syncReaderTheme();
  sandbox.state.data.item.attachmentID = 43;
  reply({ background: "#F4ECD8", foreground: "#5B4636" });
  await pendingTheme;
  assert.equal(colors.get("--reader-paper"), "#F4ECD8", "迟到的主题不能覆盖另一篇文献");
  sandbox.hostCall = () => Promise.reject(new Error("bridge unavailable"));
  await sandbox.syncReaderTheme();
  assert.equal(colors.get("--reader-paper"), "#F4ECD8");
}

function testExclusions() {
  const contentRoot = path.join(root, "src");
  const files = [];
  const walk = dir => {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      const stat = fs.statSync(full);
      if (stat.isDirectory()) walk(full);
      else if (/\.(?:js|xhtml|css)$/i.test(name)) files.push(full);
    }
  };
  walk(contentRoot);
  const combined = files.map(file => fs.readFileSync(file, "utf8")).join("\n").toLowerCase();
  // The web translator is a supported, separately audited service.  Keep
  // only the removed local-engine and export stacks out of the package.
  for (const forbidden of ["mtranserver", "youdao_direct", "pandoc", "python-docx", "export_fidelity.lua"]) {
    assert(!combined.includes(forbidden), `forbidden excluded feature leaked into plugin: ${forbidden}`);
  }
  assert(!combined.includes("cdn.jsdelivr.net"));
  assert(!combined.includes("unpkg.com"));
}

function testWorkbenchChatRecoveryAndFormulaPreview() {
  const controller = fs.readFileSync(path.join(root, "src", "controller.js"), "utf8");
  const workbench = fs.readFileSync(path.join(root, "src", "workbench.js"), "utf8");
  const xhtml = fs.readFileSync(path.join(root, "src", "workbench.xhtml"), "utf8");
  const css = fs.readFileSync(path.join(root, "src", "workbench.css"), "utf8");
  const deepSeekDriver = fs.readFileSync(path.join(root, "src", "deepseek-web", "driver.js"), "utf8");
  const deepSeekPages = fs.readFileSync(path.join(root, "src", "deepseek-web", "pdf-pages.js"), "utf8");

  assert(controller.includes('case "operation-state"'), "workbench must be able to reconcile lost operation events");
  assert(controller.includes('case "pdf-page-count"'), "workbench must be able to check the source PDF page count before translating");
  assert(workbench.includes('els["retry-source-pdf-button"].hidden = !sourcePDFFailed || sourcePDFRetryBlocked;'), "failed source PDFs must expose the retry action when retrying is safe");
  assert(workbench.includes("summary.documentsPrimaryBytes ??") && workbench.includes("summary.orphanedCoreBytes ??"), "storage chart segments must use non-overlapping document totals");
  assert(deepSeekDriver.includes("while (true)")
    && deepSeekDriver.includes("网络较慢，DeepSeek仍在上传或解析附件，请继续等待…")
    && deepSeekDriver.includes("if (options.throwOnTimeout === true)"),
  "observed attachment uploads must keep waiting by default on slow networks");
  assert(deepSeekDriver.includes('"DEEPSEEK_ATTACHMENT_REJECTED"')
    && deepSeekDriver.includes('"DEEPSEEK_ATTACHMENT_TIMEOUT"'),
  "attachment rejection and readiness timeout must remain distinct outcomes");
  assert(deepSeekPages.includes("adjustDeepSeekWebPagesCacheBytes?.(-stats.bytes)"), "obsolete page-image profiles must be deducted from the cache ledger");
  assert(controller.includes('this.withOperation(runtime, "deepseek-pages"')
    && controller.includes('`页面图像生成完成，正在上传 ${imagePaths.length} 张图像…`')
    && controller.includes("waitIndefinitely: true")
    && deepSeekPages.includes('message: `正在生成页面图像 ${i + 1}/${strategy.groups.length}…`'),
  "manual page-image attachment must expose persistent generation and upload progress after cache cleanup");
  assert(controller.includes('pdf.getPageCount()'), "source PDF page count must come from the original PDF");
  assert(workbench.includes('recommendedTranslationModeForLongPDF'), "workbench must offer a long-PDF translation-mode recommendation");
  assert(xhtml.includes('当前所译文档超过150页'), "long-PDF recommendation text must be present in the workbench dialog");
  assert(css.includes('.long-document-translation-body strong'), "the recommended chunked mode must be visually emphasized");
  assert(xhtml.includes('id="mineru-token-dialog"'), "missing MinerU credentials must have an in-workbench prompt");
  assert(xhtml.includes('data-external-url="https://mineru.net/apiManage/token"'), "the MinerU credential prompt must expose the token website link");
  assert(workbench.includes('ensureParserTokenForParse({ ignoreExistingParse: Boolean(payload.force), parseProvider: payload.parseProvider })'), "forced parsing must check readiness of the selected parser even with cached results");
  assert(workbench.includes('await hostCall(paddle ? "save-paddle-token" : "save-mineru-token", { token });'), "the credential prompt must persist the token before continuing parsing");
  assert(workbench.includes('hostCall("operation-state", {}, { timeout: 5000 })'));
  assert(workbench.includes('state.running.delete("chat")'), "terminal chat events must release a stale chat lock");
  assert(
    workbench.includes("chatFollowLatest: true")
      && workbench.includes('els["chat-messages"].addEventListener("scroll", () => {')
      && workbench.includes("state.chatFollowLatest = chatIsNearBottom();")
      && workbench.includes("if (!state.chatFollowLatest) return;")
      && workbench.includes("scrollChatToLatest();")
      && !workbench.includes("if (atBottom || hasStreamingTurn)"),
    "streaming chat must pause bottom-following while the user reads history and resume after they return to the bottom"
  );
  assert(
    workbench.includes('if (!isChatReasoning) {\n        appendReasoningLog(event);\n        return;\n      }'),
    "translation and layout reasoning must go to the process log without entering the shared AI chat transcript"
  );
  assert(workbench.includes('function appendReasoningLog(event)'), "process log must render streamed translation reasoning");
  assert(
    workbench.includes("state.data?.layout?.meta?.complete\n          && (Object.keys(state.data?.layout?.translations || {}).length || state.data?.layout?.model?.tableTranslationHash || state.data?.layout?.model?.imageTranslationHash)"),
    "a partial layout checkpoint must resume instead of being treated as a forced retranslation"
  );
  assert(xhtml.includes('id="formula-preview-dialog"'));
  assert(xhtml.includes('id="formula-preview-ask"'));
  assert(xhtml.includes('id="formula-preview-copy"'));
  assert(workbench.includes("Markdown.renderTeX(equation.body || previewTex, true)"), "formula preview must render the equation body without its tag");
  assert(workbench.includes("function formulaTeXWithoutTag(value)"), "formula preview must have a tag-free TeX copy path");
  assert(workbench.includes("state.previewFormulaTeX = previewTex"), "formula preview copy state must exclude the equation tag");
  assert(workbench.includes("copyText(formulaTeXWithoutTag(layoutFormulaTeX(formula)))"), "context-menu TeX copy must exclude the equation tag");
  assert(!xhtml.includes('id="formula-preview-number"'), "formula preview must not render an equation number");
  assert(!workbench.includes("formulaPreviewNumber(equation.number)"), "formula preview must not render an equation number");
  assert(!css.includes(".formula-preview-number"), "formula preview must not reserve space for an equation number");
  assert(workbench.includes("event.clipboardData?.items"), "image paste must read clipboard items");
  assert(workbench.includes("event.clipboardData?.files"), "image paste must also read direct clipboard files");
  assert(workbench.includes('addImageFiles(files, { source: "paste" })'), "pasted images must retain their source identity");
  assert(workbench.includes("async function prepareComposerImage(file, mimeType, source)"), "small pasted images must pass through vision preparation");
  assert(workbench.includes('name.className = "pending-image-name"'), "pending pasted images must display their unique filename");
  assert(workbench.includes("function bindEditableContextMenu()"), "editable controls must provide a mouse context menu in Zotero's embedded browser");
  assert(workbench.includes('addAction("粘贴"'), "the editable-control context menu must expose paste");
  assert(workbench.includes('hostCall("clipboard-read-text")'), "mouse paste must read text from Zotero's host clipboard");
  assert(workbench.includes('(control.closest("dialog[open]") || document.body).appendChild(menu);'),
    "an editable-control menu inside a modal dialog must remain in the browser top layer");
  assert(workbench.includes('hostCall("deepseek-web-paste-clipboard")'), "the web context menu must expose clipboard paste");
  assert(controller.includes('case "clipboard-read-text"'), "the host must expose clipboard text to the editable-control context menu");
  assert(controller.includes('setAttribute("label", "粘贴")') && controller.includes('case "deepseek-web-paste-clipboard"'),
    "the native web context menu must expose a working clipboard paste action");
  assert(controller.includes('"text/plain"') && controller.includes('"text/unicode"'), "clipboard text transfer must support standard plain text and unicode flavors");
  assert(workbench.includes("navigator?.clipboard?.readText"), "context menu paste must provide fallback clipboard reading");
  const diagramViewer = fs.readFileSync(path.join(root, "src", "diagram-viewer.js"), "utf8");
  assert(diagramViewer.includes("dialog.show();") && !diagramViewer.includes("dialog.showModal();"), "the diagram viewer must remain modeless so evidence jumps can be inspected in the reader");
  assert(diagramViewer.includes("function bindWindowDrag()") && diagramViewer.includes('header.setPointerCapture?.(event.pointerId)'), "the diagram viewer title bar must support bounded pointer dragging");
  assert(css.includes(".pending-image-name"), "the pending-image filename must remain visible in the composer");
  assert(/function renderLayoutTranslatedText\(text[,)]/.test(workbench), "layout translations must have a dedicated inline-TeX rendering path");
  assert(workbench.includes("Markdown.normalizeEscapedTeXDelimiters(source)"), "persisted layout translations must normalize complete doubly escaped TeX before rendering");
  const blockRenderer = workbench.slice(workbench.indexOf('  function layoutBlockHTML('), workbench.indexOf('  function placeLayoutNode('));
  const partRenderer = workbench.slice(workbench.indexOf('  function layoutPartHTML('), workbench.indexOf('  function markLayoutCitationSupers('));
  assert(/useTranslation\s*\? renderLayoutTranslatedText\(translated[,)]/.test(blockRenderer), "translated layout blocks must repair bare TeX before rendering");
  assert(/useTranslation && translated\s*\? renderLayoutTranslatedText\(restoreLayoutDOIWraps\(translated, part.text\)[,)]/.test(partRenderer), "translated layout fragments must repair bare TeX after recovering DOI wraps");
  assert(workbench.includes("function layoutTranslationPageState(page, useTranslation)"));
  assert(
    workbench.includes("const showAwaitingOverlay = Boolean(useTranslation && hasTranslatableBlocks && !hasPageTranslation);"),
    "only pages with requested-but-missing translations may show the awaiting overlay"
  );
  assert(workbench.includes("if (!showAwaitingOverlay) {"), "reference-only pages must retain their source layout in the translation pane");
  assert(workbench.includes("async function waitForLayoutFitToSettle(pageNodes)"), "layout reveal must wait for the ResizeObserver-driven fit to settle");
  assert(workbench.includes("await nextLayoutPaint();\n    await nextLayoutPaint();")
    && workbench.includes("if (!visiblePages.length) return false;")
    && workbench.includes("await ensureLayoutFit(pageNodes);"),
  "the layout mask must survive the observer turn and remain when no visible measurement occurred");
  assert(workbench.includes("container.dataset.layoutRenderVersion !== version"), "a stale layout fit must not reveal a newer pane");
  assert(workbench.includes("layoutPublicationRevision: 0"), "the workbench must track final layout publication events");
  assert(workbench.includes("state.layoutPublicationRevision += 1;"), "a final layout event must mark its model as published");
  assert(workbench.includes("if (state.layoutPublicationRevision === publicationRevision) renderLayoutPanes();"), "the bridge result must rebuild layout only when its final event was lost");
  assert(workbench.includes("await refreshState({ preserveLayout: true });"), "post-translation state refresh must not remount an already published layout");
  const closeStart = workbench.indexOf("  async function closeSettingsDialog() {");
  const closeEnd = workbench.indexOf("  async function initialize()", closeStart);
  assert(closeStart >= 0 && closeEnd > closeStart, "settings close must have an explicit save guard");
  const closeSettingsHandler = workbench.slice(closeStart, closeEnd);
  assert(closeSettingsHandler.includes("await flushSettingsAutoSave(false)"), "settings must flush pending changes before closing");
  assert(!closeSettingsHandler.includes("renderLayoutPanes()"), "closing settings must not rebuild an already fitted layout");
}

function testSilentNotifications() {
  const controller = fs.readFileSync(path.join(root, "src", "controller.js"), "utf8");
  assert(controller.includes('doc.createXULElement("panel")'), "plugin errors must use a custom, non-native notification panel");
  assert(controller.includes('panel.setAttribute("noautohide", "true")'), "silent notification panel must remain actionable");
  assert(!controller.includes("prompt.alert("), "plugin must not invoke the native prompt alert, which plays system sounds");
}

function testWorkbenchStreamScrollUsesExclusiveImageTier() {
  const workbench = fs.readFileSync(path.join(root, "src", "workbench.js"), "utf8");
  assert(
    workbench.includes("const sharedImageKeys = new Set(U.sharedImageAnchorKeys("),
    "stream scroll sync must establish image correspondence across both panes"
  );
  assert(
    workbench.includes("const key = U.imageAnchorKey(source);"),
    "stream scroll sync must derive image anchors from resource identity instead of pane ordinal"
  );
  assert(
    workbench.includes("new MutationObserver(() => invalidate(source)).observe(source, {"),
    "streaming Markdown replacement must invalidate cached image identities"
  );
  assert(
    workbench.includes('{ syncAnchors: true, imageLoading: "eager", parseProvider }'),
    "both stream panes must load image geometry before it is used as the primary anchor tier"
  );
  assert(
    workbench.includes('const pageNodes = state.mode === "layout"'),
    "hidden layout-reader pages must never replace visible stream-reader anchors"
  );
  assert(
    workbench.includes("queueSync(lastUserPair.source, lastUserPair.target);"),
    "an image load must repeat the newest user-driven mapping after geometry changes"
  );
  assert(
    workbench.includes('mode: "image",') && workbench.includes('mode: "fallback",'),
    "stream scroll sync must keep image and legacy anchor tiers separate"
  );
  assert(
    !/fallbackAnchors\.push\(\{\s*key:\s*`image:/.test(workbench),
    "image anchors must not be mixed back into the legacy interpolation tier"
  );
}

function testConciseStructuredOperationMessages() {
  const workbenchCode = fs.readFileSync(path.join(root, "src", "workbench.js"), "utf8");
  const workbenchMarkup = fs.readFileSync(path.join(root, "src", "workbench.xhtml"), "utf8");
  assert(
    workbenchCode.includes("function translationConfigurationField(message)")
      && workbenchCode.includes('["translate", "translate-layout"].includes(method)')
      && workbenchCode.includes("await openSettingsDialog(configurationField);")
      && workbenchCode.includes("field?.focus();"),
    "missing translation-model configuration must open settings and focus the field the user needs to complete"
  );
  assert(
    workbenchCode.includes('previous.rawText = (previous.rawText || "") + String(event.delta || "");')
      && workbenchCode.includes("function updateReasoningText(node, text)")
      && workbenchCode.includes("const followLatest = node.scrollHeight - node.scrollTop - node.clientHeight < 36;")
      && workbenchCode.includes("if (followLatest) node.scrollTop = node.scrollHeight;")
      && workbenchCode.includes("updateReasoningText(previous.reasoningNode, previous.rawText);")
      && workbenchCode.includes("updateReasoningText(previous.messageReasoningNode, previous.rawText);"),
    "the task panel must keep showing live model reasoning so long requests do not appear stalled"
  );
  assert(
    workbenchCode.includes('const key = `reasoning:${scope}:${group}`;'),
    "reasoning activity must still be deduplicated by scope and group"
  );
  assert(
    workbenchCode.includes('const visibleTypes = new Set(["started", "completed", "warning", "error"]);'),
    "the message center must exclude raw reasoning history while the live task panel displays it"
  );
  assert(
    workbenchCode.includes('badge.textContent = ({ success: "完成", warning: "提醒", error: "错误", info: "信息" })[kind];'),
    "message-center entries must have plain-language categories"
  );
  assert(
    workbenchCode.includes('if (key && previous?.key === key && previous.kind === kind && previous.textNode)')
      && workbenchCode.includes('previous.textNode.textContent = text;'),
    "changing progress for one phase must update its current row instead of flooding the task panel"
  );
  assert(
    workbenchCode.includes("item.node?.remove();")
      && workbenchCode.includes("item.messageNode?.remove();"),
    "trimming operation history must remove stale rows from both progress views"
  );
  assert(
    !workbenchMarkup.includes("实时显示处理步骤和模型思考"),
    "the task-panel heading must not contain explanatory implementation copy"
  );
  assert(
    workbenchMarkup.includes('id="task-messages-list"')
      && workbenchMarkup.includes("<h3>任务进度</h3>")
      && workbenchMarkup.includes("<h3>结果与提醒</h3>")
      && !workbenchMarkup.includes("过程详情请查看“任务进度”"),
    "the message dialog itself must expose both live task progress and durable notices"
  );
  assert(
    workbenchCode.includes("function renderTaskMessages()")
      && workbenchCode.includes("updateReasoningText(previous.messageReasoningNode, previous.rawText);"),
    "the message dialog must keep live task progress and reasoning current while it is open"
  );
  assert(
    workbenchCode.includes("const SHOW_DEVELOPMENT_PROBES_IN_USER_UI = false;")
      && workbenchCode.includes("function isDevelopmentProbeMessage(message)")
      && workbenchCode.includes("state.logEntries.filter(row => !isDevelopmentProbeMessage(row.text))")
      && workbenchCode.includes("state.systemMessages.filter(item => !isDevelopmentProbeMessage(item.text))"),
    "development probes must remain recorded but stay hidden from user-facing message lists"
  );
  assert(
    !workbenchCode.includes('addLog(error.stack || message, "error")')
      && !workbenchCode.includes('addLog(`${notice}\\n${error.stack || message}`, "error")'),
    "user-facing task messages must not include JavaScript stack traces"
  );
}

function testDirectExternalLinkOpening() {
  const controllerCode = fs.readFileSync(path.join(root, "src", "controller.js"), "utf8");
  const preferencesCode = fs.readFileSync(path.join(root, "src", "preferences.js"), "utf8");
  const workbenchCode = fs.readFileSync(path.join(root, "src", "workbench.js"), "utf8");

  assert(controllerCode.includes("typeof Zotero?.launchURL === \"function\""), "controller must prefer Zotero.launchURL for direct browser launch");
  assert(preferencesCode.includes('event.target?.closest?.("a")'), "preferences must intercept link clicks directly");
  assert(workbenchCode.includes('event.target?.closest?.("a")'), "workbench must intercept link clicks directly");

  const controller = new context.LitMTrans.Controller({ rootURI: "chrome://litmtrans/" });
  context.Zotero.lastLaunchedURL = null;

  controller.openExternalURL("https://mineru.net/apiManage/token");
  assert.strictEqual(context.Zotero.lastLaunchedURL, "https://mineru.net/apiManage/token", "HTTP(S) URLs must be launched through Zotero.launchURL");

  controller.openExternalURL("doi:10.1000/182");
  assert.strictEqual(context.Zotero.lastLaunchedURL, "https://doi.org/10.1000/182", "DOI URLs must be resolved to HTTPS and launched directly");

  controller.openExternalURL("https://open.bigmodel.cn/apikey/platform");
  assert.strictEqual(context.Zotero.lastLaunchedURL, "https://open.bigmodel.cn/apikey/platform", "Z.ai key platform URL must be launched through Zotero.launchURL");

  assert(workbenchCode.includes("https://open.bigmodel.cn/apikey/platform"), "workbench must include Z.ai key platform link");
  assert(preferencesCode.includes("https://open.bigmodel.cn/apikey/platform"), "preferences must include Z.ai key platform link");
  assert(workbenchCode.includes("（外网google，国内自动切换bing，bing较慢）"), "workbench must include free machine translation label hint");
  assert(preferencesCode.includes("（外网google，国内自动切换bing，bing较慢）"), "preferences must include free machine translation label hint");
  assert(workbenchCode.includes("[baseURL, model, key, refresh, thinkingMode, reasoningEffort]"), "workbench must disable reasoning controls on web machine translation");
  assert(preferencesCode.includes("[baseURL, model, key, refresh, thinkingMode, reasoningEffort]"), "preferences must disable reasoning controls on web machine translation");

  assert.throws(() => controller.openExternalURL("javascript:alert(1)"), /只允许打开 HTTP\(S\) 官网地址/);
  assert.throws(() => controller.openExternalURL(""), /官网地址无效/);
}

function testAPIProviderDropdownsExcludeWebDriver() {
  const controller = fs.readFileSync(path.join(root, "src", "controller.js"), "utf8");
  const workbench = fs.readFileSync(path.join(root, "src", "workbench.js"), "utf8");
  const preferences = fs.readFileSync(path.join(root, "src", "preferences.js"), "utf8");

  assert(controller.includes("webDriver: spec.webDriver === true"), "settings must identify web-driver providers separately from API providers");
  assert(workbench.includes("if (provider.webDriver === true) continue;"), "workbench API provider lists must exclude web-driver providers");
  assert(workbench.includes("spec.webDriver !== true && spec.supportsChat !== false"), "embedded chat provider list must exclude web-driver providers");
  assert(workbench.includes("provider.webDriver !== true"), "provider cards must exclude web-driver providers");
  assert(preferences.includes("spec.webDriver !== true && (!chat || spec.supportsChat !== false)"), "Zotero Preferences provider lists must exclude web-driver providers");
}

async function testStartupNoticeContracts() {
  const bootstrap = fs.readFileSync(path.join(root, "src", "bootstrap.js"), "utf8");
  const controllerSource = fs.readFileSync(path.join(root, "src", "controller.js"), "utf8");
  const workbench = fs.readFileSync(path.join(root, "src", "workbench.js"), "utf8");
  const workbenchXHTML = fs.readFileSync(path.join(root, "src", "workbench.xhtml"), "utf8");
  const workbenchStyles = fs.readFileSync(path.join(root, "src", "workbench.css"), "utf8");
  const prefs = fs.readFileSync(path.join(root, "src", "prefs.js"), "utf8");

  assert(bootstrap.includes('"src/release-notes.js"'), "startup content must be bundled for offline use");
  assert(controllerSource.includes('case "get-startup-notice":'), "controller must expose the startup notice snapshot");
  assert(controllerSource.includes('case "mark-startup-notice-seen":'), "controller must acknowledge startup notices only after the UI displays them");
  assert(workbench.includes('hostCall("get-startup-notice")'), "workbench must request the startup notice before rendering the document");
  assert(workbench.includes('hostCall("mark-startup-notice-seen"'), "workbench must acknowledge a startup notice after showModal succeeds");
  assert(workbench.includes("startupNoticeGateClosed"), "startup notices must wait before online alert modals can open");
  assert(workbench.includes('tutorialButton.textContent = "查看新手教程"'), "welcome guide must expose a prominent beginner tutorial entry");
  assert(workbench.includes('tutorialButton.addEventListener("click", openTokenGuide);'), "beginner tutorial entry must keep the notice open while opening the guide");
  assert(workbench.includes('hostCall("open-token-guide")'), "beginner tutorial entry must reuse the token guide action");
  assert(workbenchStyles.includes(".startup-notice-tutorial"), "beginner tutorial entry must have dedicated emphasis styling");
  assert(workbench.includes("responsiveDefaultWidth") && workbench.includes("按工作区实测宽度重新计算默认值"), "responsive sidebar width must follow the actual viewport");
  assert(workbenchStyles.includes(":root { --sidebar-width: 0px; }"), "stacked small-screen layout must release the desktop sidebar width");
  assert(workbenchXHTML.includes('id="welcome-guide-dialog"') && workbenchXHTML.includes('id="release-notes-dialog"'), "workbench must expose welcome and release-note dialogs");
  assert(prefs.includes('pref("extensions.litmtrans.startupNoticeVersion", "");'), "startup notice version must persist in the profile");

  const snapshot = new Map(prefValues);
  try {
    prefValues.clear();
    const controller = context.LitMTrans.createController({ id: "litmtrans@local", version: "2.0.0", rootURI: "file:///plugin/" });
    const welcome = await controller.getStartupNotice();
    assert.equal(welcome.type, "welcome", "a clean profile must receive the welcome guide");
    assert.notEqual(prefValues.get("extensions.litmtrans.startupNoticeVersion"), "2.0.0", "reading the notice must not mark it as displayed");
    assert.equal(controller.markStartupNoticeSeen("2.0.0"), true);
    assert.equal(prefValues.get("extensions.litmtrans.startupNoticeVersion"), "2.0.0");
    assert.equal(await controller.getStartupNotice(), null, "the same version must not reopen after the UI acknowledges it");

    // 运行时内部自动生成的配置不应误判为老用户已有状态
    prefValues.clear();
    prefValues.set("extensions.litmtrans.agentPort", 45123);
    prefValues.set("extensions.litmtrans.deepseekWebCacheBytesInitialized", true);
    prefValues.set("extensions.litmtrans.promptLibraryInitialized", true);
    const welcomeWithRuntimePrefs = await controller.getStartupNotice();
    assert.equal(welcomeWithRuntimePrefs.type, "welcome", "a clean profile with runtime generated prefs must still receive the welcome guide");

    prefValues.clear();
    prefValues.set("extensions.litmtrans.targetLanguage", "繁体中文");
    const update = await controller.getStartupNotice();
    assert.equal(update.type, "update", "an existing profile must receive release notes");
    assert(update.sections[0].entries.some(entry => String(entry).includes("首次使用指南")), "release notes must come from the bundled version entry");

    const nextController = context.LitMTrans.createController({ id: "litmtrans@local", version: "2.1.1", rootURI: "file:///plugin/" });
    const unknownHistory = await nextController.getStartupNotice();
    assert.deepEqual(unknownHistory.sections.map(section => section.version), ["2.1.1", "2.1.0", "2.0.0"], "existing profiles without a notice record must receive retained history");
    prefValues.set("extensions.litmtrans.startupNoticeVersion", "2.0.0");
    const skipped = await nextController.getStartupNotice();
    assert.deepEqual(skipped.sections.map(section => section.version), ["2.1.1", "2.1.0"], "skipped releases must appear newest first");
    assert.equal(nextController.markStartupNoticeSeen("2.1.1"), true);
    assert.equal(await nextController.getStartupNotice(), null, "acknowledged release notes must not reopen");

    prefValues.set("extensions.litmtrans.startupNoticeVersion", "2.1.0");
    const direct = await nextController.getStartupNotice();
    assert.deepEqual(direct.sections.map(section => section.version), ["2.1.1"], "direct upgrades should show only the new release");
  }
  finally {
    prefValues.clear();
    for (const [key, value] of snapshot) prefValues.set(key, value);
  }
}

function testPDFPreviewLifecycle() {
  const controller = fs.readFileSync(path.join(root, "src", "controller.js"), "utf8");
  const workbench = fs.readFileSync(path.join(root, "src", "workbench.js"), "utf8");
  const workbenchXHTML = fs.readFileSync(path.join(root, "src", "workbench.xhtml"), "utf8");
  const styles = fs.readFileSync(path.join(root, "src", "workbench.css"), "utf8");

  assert(controller.includes('case "fit-pdf-preview":'), "controller must expose a post-layout PDF fitting action");
  assert(controller.includes('Object.defineProperty(preview, "updatePDFAttr"'), "embedded PDF preview must disable thumbnail-only page-height rewrites");
  assert(controller.indexOf('Object.defineProperty(preview, "updatePDFAttr"') < controller.indexOf("preview._open("), "PDF preview policy must be disabled before ReaderPreview opens");
  assert(controller.includes('viewer.currentScaleValue = "page-width"'), "PDF fitting action must use PDF.js native page-width scaling");
  assert(controller.includes("pdfWindow.addEventListener(\"resize\", fitPDFToWidth"), "PDF preview must preserve page-width on nested reader resize");
  assert(controller.includes("pdfPreviewInitializationTask"), "PDF preview initialization must be runtime-scoped");
  assert(controller.includes("pdfPreviewInitializationTasks"), "all pending PDF preview tasks must remain discoverable for tab cleanup");
  assert(controller.includes("task.cancelled"), "late PDF preview initialization must honor cancellation");
  assert(controller.includes("ensureTaskActive"), "PDF preview must not publish after its runtime is invalid");
  assert(controller.includes("runtime.bridgeInstalled = injected"), "bridge status must reflect actual injection success");
  assert(controller.includes("runtime.hostReadySent = readySent"), "bridge startup must record host-ready delivery");
  assert(controller.includes('case "bridge-handshake":'), "controller must expose a bridge handshake operation");
  assert(workbench.includes("function scheduleSourcePDFFit"), "workbench must fit PDF after the preview becomes visible");
  assert(workbench.includes("sourcePDFFailedAttachmentID"), "failed PDF initialization must remain latched instead of immediately retrying");
  assert(workbench.includes("retrySourcePDF"), "failed PDF initialization must expose an explicit retry path");
  assert(workbench.includes("sourcePDFRetryBlocked"), "hung PDF initialization must require reopening instead of offering an endless retry");
  assert(workbenchXHTML.includes('id="retry-source-pdf-button"'), "workbench must expose an explicit PDF retry control");
  assert(workbench.includes("if (initializePromise) return initializePromise"), "workbench initialization must deduplicate host-ready and polling entry points");
  assert(workbench.includes("function verifyHostBridge"), "workbench must verify a page-to-host request/response before initialization");
  assert(workbench.includes("await verifyHostBridge()"), "workbench startup must wait for a successful bridge handshake");
  assert(workbench.includes("function reconnectHost"), "bridge handshake failure must expose a bounded explicit reconnect path");
  assert(workbenchXHTML.includes('id="reconnect-host-button"'), "workbench must expose a bridge reconnect control");
  assert(workbench.includes('classList.toggle("is-initializing", preparingPDF)'), "PDF preview must retain a layout box during initialization");
  assert(styles.includes(".source-pdf.is-initializing") && styles.includes("opacity: 0"), "initializing PDF preview must remain laid out behind the placeholder");
}

function testPDFExportUsesCompletePaneSources() {
  const controller = fs.readFileSync(path.join(root, "src", "controller.js"), "utf8");
  const workbench = fs.readFileSync(path.join(root, "src", "workbench.js"), "utf8");
  const styles = fs.readFileSync(path.join(root, "src", "workbench.css"), "utf8");
  const pdfPages = fs.readFileSync(path.join(root, "src", "deepseek-web", "pdf-pages.js"), "utf8");

  assert(workbench.includes("function hasCurrentExportContent(layout, pane)"), "export availability must be decided per pane and reading mode");
  assert(workbench.includes("function withStreamPrintRoot(pane, callback)"), "stream exports must build an isolated print root");
  assert(workbench.includes('String(state.data?.translation?.markdown || "")'), "stream translation export must use the persisted full Markdown");
  assert(workbench.includes('String(state.data?.parsed?.markdown || "")'), "stream source export must use the parsed full Markdown");
  assert(workbench.includes("text-align:justify;"), "stream PDF print styles must preserve the reader's justified paragraphs");
  assert(workbench.includes('kind: "stream-source-markdown"') && workbench.includes('kind: "stream-translation-markdown"'), "stream source and translation must each expose Markdown export");
  assert(workbench.includes('hostCall("export-stream-markdown", { pane: target })'), "stream Markdown export must use the host file picker path");
  assert(workbench.includes('meta: "Markdown + 图片"'), "stream Markdown export must advertise its bundled image resources");
  assert(workbench.includes('label: "排版对照版（当前字体）"') && workbench.includes('label: "原始文件"') && workbench.includes('label: "文献转图片"'), "export option names must keep file types in the metadata line instead of the title");
  assert(workbench.includes('document.body.dataset.printSnapshot = "stream"'), "stream export must mark its dedicated print snapshot");
  assert(workbench.includes('hostCall("export-pdf", { pane, layout: true, expectedPages, layoutPaper })'), "layout translation export must retain the complete fitted-page path");
  assert(workbench.includes('return state.readerView === "source" ? "source" : "translation";'), "the toolbar must follow the explicitly selected pane");
  assert(workbench.includes('state.running.size > 0 || exportBusy || !hasCurrentExportContent(state.mode === "layout", paneName)'), "context-menu export must disable unavailable or busy pane targets");
  assert(workbench.includes("async function ensureSourceLayoutExportPane()"), "layout source export must prepare the parsed source layout");
  assert(workbench.includes("renderLayoutPane(container, els[\"source-scroll\"], model, false)"), "layout source export must render source blocks instead of copying the PDF");
  assert(workbench.includes("withLayoutPaintPrintRoot((expectedPages, layoutPaper) =>"), "layout source export must use the complete fitted-page print path");
  assert(styles.includes(".document-pane .markdown-body > p { text-align: justify;"), "the reader must keep the canonical paragraph alignment rule");
  assert(controller.includes('async exportStreamMarkdown(runtime, payload = {})') && controller.includes('case "export-stream-markdown":'), "controller must provide a persisted stream Markdown export command");
  assert(controller.includes("async exportMarkdownImageBundle(markdown, documentID, outputPath)") && controller.includes("assetDirectory"), "stream Markdown export must bundle referenced local images beside the Markdown file");
  assert(controller.includes("PathUtils.filename(sourcePath)") && controller.includes("nextAvailableExportFilePath"), "standalone document image export must preserve source Markdown filenames with collision handling");
  assert(controller.includes('match(/\\]\\(\\s*/)') && controller.includes('match(/\\bsrc\\s*=\\s*["\']/i)'), "Markdown image export must locate the URL after the link delimiter instead of using an ambiguous first indexOf");
  assert(controller.includes("isGeneratedExportAttachment(item)") && controller.includes('title.includes("（LitMTrans）")'), "generated PDF attachments must be distinguishable from original files");
  assert(pdfPages.includes("addPNGResolution") && pdfPages.includes('pngChunk("pHYs"'), "PDF page images must carry explicit 300 DPI PNG metadata");
  assert(pdfPages.includes("await Promise.all(images.map(path => this.storage.remove(path, false)))"), "failed page-image exports must clean up partial output");
  assert(!controller.includes("copiedSource"), "layout source export must not silently copy the original PDF");
  assert(controller.includes('"导出排版原文为PDF"') && controller.includes('"导出排版译文为PDF"')
    && controller.includes('type: "export-reader-pdf"'), "both embedded readers must route PDF export back to the workbench");
}

function testDeepSeekWebSidebarIntegration() {
  const prefs = fs.readFileSync(path.join(root, "src", "prefs.js"), "utf8");
  const controller = fs.readFileSync(path.join(root, "src", "controller.js"), "utf8");
  const preferencesXHTML = fs.readFileSync(path.join(root, "src", "preferences.xhtml"), "utf8");
  const preferencesJS = fs.readFileSync(path.join(root, "src", "preferences.js"), "utf8");
  const workbenchXHTML = fs.readFileSync(path.join(root, "src", "workbench.xhtml"), "utf8");
  const workbenchJS = fs.readFileSync(path.join(root, "src", "workbench.js"), "utf8");
  const workbenchCSS = fs.readFileSync(path.join(root, "src", "workbench.css"), "utf8");
  const chat = fs.readFileSync(path.join(root, "src", "chat.js"), "utf8");
  const pdfPages = fs.readFileSync(path.join(root, "src", "deepseek-web", "pdf-pages.js"), "utf8");
  const deepSeekProvider = fs.readFileSync(path.join(root, "src", "deepseek-web", "provider.js"), "utf8");

  const host = new context.LitMTrans.Controller({ rootURI: "chrome://litmtrans/" });
  let created = 0, navigations = 0;
  const attributes = {};
  const slot = { firstElementChild: null, appendChild(node) { this.firstElementChild = node; } };
  const doc = {
    getElementById(id) { return id === "deepseek-web-frame" ? slot : null; },
    createXULElement(name) {
      assert.strictEqual(name, "browser"); created++;
      return { style: {}, addProgressListener() {}, loadURI() { navigations++; }, setAttribute(key, value) { attributes[key] = value; },
        getAttribute(key) { return attributes[key]; } };
    }
  };
  const runtime = { browser: { contentDocument: doc } };
  context.ChromeUtils = { generateQI() { return () => {}; } };
  context.Ci.nsIWebProgress = { NOTIFY_STATE_NETWORK: 1 };
  context.Services.scriptSecurityManager = { getSystemPrincipal() { return {}; } };
  host.loadDeepSeekWeb(runtime);
  host.loadDeepSeekWeb(runtime);
  assert.strictEqual(created, 1, "switching modes must preserve the existing website session");
  assert.strictEqual(navigations, 1, "switching modes must not restart navigation");
  assert.strictEqual(attributes.type, "content", "website must use an isolated content browser");
  host.loadDeepSeekWeb(runtime, true);
  clearTimeout(runtime.deepSeekLoadTimer);
  assert.strictEqual(navigations, 2, "explicit reload must navigate again");
  assert.throws(() => host.loadDeepSeekWeb({}), /网页容器尚未就绪/);
  assert(prefs.includes('pref("extensions.litmtrans.chatEngine", "deepseek_web");'), "prefs must define chatEngine with default web mode");
  assert(prefs.includes('pref("extensions.litmtrans.webPageImageQuality", "high");')
    && prefs.includes('pref("extensions.litmtrans.webInputMode", "auto");')
    && prefs.includes('pref("extensions.litmtrans.deleteWebTranslationSessions", true);'),
  "web mode preferences must have stable defaults");
  assert(!workbenchXHTML.includes('<option value="none">不发送</option>')
    && !preferencesXHTML.includes('<html:option value="none">不发送</html:option>'),
  "web mode image quality must not offer none option");
  assert(pdfPages.includes('String(value || "high").trim().toLowerCase()')
    && pdfPages.includes("PAGE_IMAGE_PROFILES[quality] || PAGE_IMAGE_PROFILES.high"),
  "PDF page rendering must default and fall back to high quality");
  assert(!deepSeekProvider.includes('pageImageQuality === "none"')
    && deepSeekProvider.includes('["low", "medium", "high"].includes(rawPageImageQuality)'),
  "web provider must normalize legacy or invalid page image quality instead of disabling uploads");
  assert(!controller.includes("setResponseHeader"), "web sidebar must not rewrite global response headers");
  assert(!workbenchCSS.includes(".embedded-ai-topbar:has(#chat-navigator-button[hidden])"), "mode tabs must remain visible without chat history");
  assert(controller.includes('case "save-chat-engine":'), "controller must handle save-chat-engine bridge action");
  assert(preferencesXHTML.includes('id="litmtrans-pref-chat-engine-web" type="checkbox" checked="checked"'), "preferences must provide a checked DeepSeek web checkbox");
  assert(preferencesXHTML.includes("要点提炼等自动注入提示词") && workbenchXHTML.includes("要点提炼等自动注入提示词")
    && !preferencesXHTML.includes("自动注入图片与提示词") && !workbenchXHTML.includes("自动注入图片与提示词"),
  "web auto mode must describe prompt injection without promising automatic page images");
  assert(preferencesJS.includes('this.$("chat-engine-web").checked')
    && preferencesJS.includes('pageImagesGroup.hidden = !isWebEngine;')
    && preferencesJS.includes('webPageImageQuality: this.$("web-page-image-quality").value')
    && preferencesJS.includes('webInputMode: this.$("web-input-mode-auto").checked ? "auto" : "clipboard"')
    && preferencesJS.includes('deleteWebTranslationSessions: this.$("delete-web-translation-sessions").checked'),
  "preferences.js must load, persist, and independently expose web mode settings");
  assert(workbenchXHTML.includes('id="ai-mode-web-button"') && workbenchXHTML.includes('id="ai-mode-api-button"') && workbenchXHTML.includes('id="setting-chat-engine-web" type="checkbox" checked="checked"'), "workbench must provide dual-mode tabs and a checked web default");
  assert(workbenchXHTML.includes('id="deepseek-web-container"') && workbenchXHTML.includes('id="deepseek-web-frame"'), "workbench must provide deepseek web container and frame");
  assert(workbenchJS.includes("function setAIMode") && workbenchJS.includes("function sendToDeepSeekWeb"), "workbench.js must provide mode switcher and bridge sender");
  assert(workbenchJS.includes('pageImagesGroup.hidden = !isWebEngine;')
    && workbenchJS.includes('webPageImageQuality: els["setting-web-page-image-quality"].value')
    && workbenchJS.includes('webInputMode: els["setting-web-input-mode-auto"].checked ? "auto" : "clipboard"')
    && workbenchJS.includes('deleteWebTranslationSessions: els["setting-delete-web-translation-sessions"].checked'),
  "workbench.js must load, persist, and independently expose web mode settings");
  assert(workbenchCSS.includes('.settings-modal .modal-card { height: 100%; grid-template-rows: auto minmax(0, 1fr) auto; }')
    && workbenchCSS.includes('.settings-modal .settings-grid { max-height: none; }'),
  "settings dialog must keep its footer outside the scrolling content area");
  assert(chat.includes('taskType: session.messages[userIndex]?.taskType || options.taskType || "chat"'),
    "web chat completion must preserve the selected task type");
  assert(deepSeekProvider.includes('new Set(["key_points", "paper_mindmap", "paper_logic_flow"])')
    && deepSeekProvider.includes("当前任务仅注入文献文本，跳过论文页面图像"),
  "paper insight tasks must skip automatic PDF page image uploads");
  assert(workbenchCSS.includes(".deepseek-web-container") && workbenchCSS.includes(".deepseek-web-frame"), "workbench.css must style the web container");
}

function testPromptLibraryPresetAndReordering() {
  const workbenchJS = fs.readFileSync(path.join(root, "src", "workbench.js"), "utf8");
  const workbenchCSS = fs.readFileSync(path.join(root, "src", "workbench.css"), "utf8");

  // 1. Constants 契约
  const defaults = context.LitMTrans?.Constants?.DEFAULT_PROMPT_LIBRARY;
  assert(Array.isArray(defaults), "DEFAULT_PROMPT_LIBRARY must be an array");
  assert.equal(defaults.length, 6, "Must provide exactly 6 mature academic preset prompts");
  for (const item of defaults) {
    assert(item.id && item.title && item.content, "Each preset prompt must have id, title, and content");
  }

  // 2. 旧数据迁移、首次预设与删除不恢复测试
  const controller = new context.LitMTrans.Controller({ rootURI: "chrome://litmtrans/" });
  const legacyLibrary = [{ id: "legacy-prompt", title: "旧提示词", content: "保留这条" }];
  prefValues.set("extensions.litmtrans.promptLibrary", JSON.stringify(legacyLibrary));
  prefValues.delete("extensions.litmtrans.promptLibraryInitialized");
  assert.deepEqual(controller.promptLibrary(), legacyLibrary, "Existing prompt library must survive first-run migration");
  assert.equal(prefValues.get("extensions.litmtrans.promptLibraryInitialized"), true, "Migration must mark the prompt library initialized");

  prefValues.delete("extensions.litmtrans.promptLibrary");
  prefValues.delete("extensions.litmtrans.promptLibraryInitialized");

  // 首次读取：自动填充默认预设
  const firstLoad = controller.promptLibrary();
  assert.equal(firstLoad.length, 6, "First-run promptLibrary() must return the 6 default preset prompts");
  assert.equal(prefValues.get("extensions.litmtrans.promptLibraryInitialized"), true, "promptLibraryInitialized flag must be set");

  // 用户调整顺序并保存
  const reordered = [firstLoad[1], firstLoad[0], ...firstLoad.slice(2)];
  controller.savePromptLibrary(reordered);
  const loadedReordered = controller.promptLibrary();
  assert.equal(loadedReordered[0].id, firstLoad[1].id, "First item should now be previous second item");
  assert.equal(loadedReordered[1].id, firstLoad[0].id, "Second item should now be previous first item");

  // 用户将所有条目清空：绝不自动恢复默认
  controller.savePromptLibrary([]);
  const cleared = controller.promptLibrary();
  assert.deepEqual(cleared, [], "Empty library must be preserved and not restored when user deleted all items");

  // 3. UI 交互契约
  assert(workbenchJS.includes("button.draggable = true"), "workbench prompt-library-item must be draggable");
  assert(workbenchJS.includes('button.addEventListener("dragstart"'), "workbench must bind dragstart event");
  assert(workbenchJS.includes('button.addEventListener("dragover"'), "workbench must bind dragover event");
  assert(workbenchJS.includes('button.addEventListener("drop"'), "workbench must bind drop event");
  assert(workbenchJS.includes("currentRows.splice"), "drop event must reorder rows using splice");
  assert(workbenchJS.includes("schedulePromptLibrarySave()"), "drop event must schedule automatic persistence");
  assert(workbenchJS.includes("promptLibrarySavePromise"), "prompt-library saves must serialize in-flight requests");
  assert(workbenchJS.includes("promptLibrarySaveRevision"), "prompt-library saves must track local revisions");
  assert(workbenchJS.includes("revision !== promptLibrarySaveRevision"), "stale prompt-library responses must not overwrite newer edits");
  assert(workbenchJS.includes("function mergePromptLibraryDraft"), "settings snapshots must preserve pending prompt-library edits");

  assert(workbenchCSS.includes("cursor: grab"), "prompt-library-item must have grab cursor");
  assert(workbenchCSS.includes(".prompt-library-item.dragging"), "prompt-library-item must have dragging style");
  assert(workbenchCSS.includes(".prompt-library-item.drag-over-before"), "prompt-library-item must have drag-over-before indicator");
  assert(workbenchCSS.includes(".prompt-library-item.drag-over-after"), "prompt-library-item must have drag-over-after indicator");
}

function testDiagramCacheAndPromptModeContracts() {
  const chat = fs.readFileSync(path.join(root, "src", "chat.js"), "utf8");
  const controller = fs.readFileSync(path.join(root, "src", "controller.js"), "utf8");
  const workbench = fs.readFileSync(path.join(root, "src", "workbench.js"), "utf8");

  assert(chat.includes("MINDMAP_V2_FORMAT_INSTRUCTION") && chat.includes("FLOWCHART_V2_FORMAT_INSTRUCTION")
    && chat.includes("WEB_MINDMAP_FORMAT_INSTRUCTION") && chat.includes("WEB_FLOWCHART_FORMAT_INSTRUCTION"), "API and web diagram protocols must remain separate");
  assert(chat.includes("MERMAID_MINDMAP_INSTRUCTION") && chat.includes("clipboardTaskPrompt"), "clipboard mode must have a separate Mermaid prompt path");
  assert(chat.includes("Research Gap") && chat.includes("vs. Baseline/SOTA") && chat.includes("核心机理，禁止单纯堆砌组件或模块名称"),
    "DEFAULT_KEY_POINTS_PROMPT must incorporate research gap, baseline comparison, and mechanism rules");
  assert(controller.includes("DIAGRAM_CACHE_TASK_TYPES")
    && controller.includes("sourceFingerprint")
    && controller.includes("withDiagramCacheLock"), "diagram cache commands must be scoped, source-bound, and serialized");
  assert(workbench.includes('hostCall("diagram-get-cached", { taskType }, { timeout: 5000 })')
    && workbench.includes("清空[${taskName}]数据失败"), "diagram cache UI must have bounded reads and visible clear failures");
  assert(!workbench.includes('if (renderAssistantMarkdown && message.taskType) {\n      if (flowchart'), "rendering historical chat messages must not rewrite diagram caches with unknown provenance");
}

async function testCAJFontContractAndWorkerGuard() {
  const fontPath = path.join(root, "assets", "fonts", "SourceHanSerifCN-Regular.ttf");
  assert(fs.existsSync(fontPath), "SourceHanSerifCN-Regular.ttf must exist in assets/fonts");
  const fontStat = fs.statSync(fontPath);
  assert(fontStat.size > 10 * 1024 * 1024, "Font file must be the complete unsubsetted font (> 10MB)");

  const wasmPath = path.join(root, "native", "dist", "caj2pdf", "caj2pdf.wasm");
  assert(fs.existsSync(wasmPath), "caj2pdf.wasm must exist in native/dist/caj2pdf");
  const wasmStat = fs.statSync(wasmPath);
  assert(wasmStat.size < 1.5 * 1024 * 1024, "caj2pdf.wasm must be decoupled from font and stay < 1.5MB");

  const wasmBytes = fs.readFileSync(wasmPath);
  const wasmModule = await WebAssembly.compile(wasmBytes);
  const exportsList = WebAssembly.Module.exports(wasmModule).map(e => e.name);
  assert(exportsList.includes("ltm_alloc_font"), "caj2pdf.wasm must export ltm_alloc_font");
  assert(exportsList.includes("ltm_init_font"), "caj2pdf.wasm must export ltm_init_font");
  assert(exportsList.includes("ltm_alloc"), "caj2pdf.wasm must export ltm_alloc");
  assert(exportsList.includes("ltm_convert"), "caj2pdf.wasm must export ltm_convert");

  const controller = fs.readFileSync(path.join(root, "src", "controller.js"), "utf8");
  assert(controller.includes("loadNativeCAJFont"), "controller must implement loadNativeCAJFont");
  assert(controller.includes("!font?.bytes?.length"), "controller must assert font presence for HN/C8");

  const worker = fs.readFileSync(path.join(root, "src", "caj-worker.js"), "utf8");
  assert(worker.includes("缺少 CAJ 文字渲染字体数据，已停止转换"), "worker must guard against missing font");
  assert(worker.includes("CAJ 字体初始化失败，无法渲染文字页"), "worker must guard against failed font initialization");
  assert(worker.includes("data.font = null"), "worker must release font buffer reference after initialization");
}

async function testUpdaterContractsAndSafety() {
  const updaterCode = fs.readFileSync(path.join(root, "src", "updater.js"), "utf8");
  const prefsCode = fs.readFileSync(path.join(root, "src", "prefs.js"), "utf8");
  const controllerCode = fs.readFileSync(path.join(root, "src", "controller.js"), "utf8");

  assert(updaterCode.includes("releases/latest/download/update.json"), "updater must target official update.json manifest");
  assert(!updaterCode.includes("@main/manifest.json"), "updater must not use unreleased main branch manifest.json");

  assert(prefsCode.includes('pref("extensions.litmtrans.lastUpdateCheckTime", "0");'), "lastUpdateCheckTime must be string pref");
  assert(controllerCode.includes('U.setPref("lastUpdateCheckTime", String(Date.now()));'), "controller must save timestamp as string");

  assert(updaterCode.includes("computeSha256") && updaterCode.includes("actualHash !== expectedHash"), "updater must enforce SHA-256 integrity check");
  assert(updaterCode.includes("/^[a-f0-9]{64}$/.test(expectedHash)"), "updater must validate 64-hex SHA-256 format strictly");
  assert(updaterCode.includes("fetchBytesWithFullTimeout"), "updater must enforce body-covering download timeout");
  assert(updaterCode.includes("onDownloadFailed") && updaterCode.includes("onInstallCancelled") && updaterCode.includes("install.cancel()"), "updater must handle full install lifecycle");
  assert(updaterCode.includes("candidateId !== ADDON_ID"), "updater must verify addon id before installing");
  assert(updaterCode.includes("fetchBytesWithFullTimeout(url, downloadTimeout, onProgress)"), "download must pass onProgress callback");
  assert(controllerCode.includes("this.autoUpdateTimer = setInterval"), "controller must establish periodic auto-update check interval");

  const workbenchCode = fs.readFileSync(path.join(root, "src", "workbench.js"), "utf8");
  assert(workbenchCode.includes('if (type === "update-progress")'), "workbench must handle update-progress events");

  const sandbox = { module: {}, exports: {}, require, LitMTrans: {}, TextEncoder };
  vm.runInNewContext(updaterCode, sandbox);
  const computeSha256 = sandbox.LitMTrans.computeSha256;
  assert(typeof computeSha256 === "function", "computeSha256 must be exposed");

  const testBytes = new TextEncoder().encode("LitMTrans-Security-Test");
  const digest = await computeSha256(testBytes);
  const expected = nodeCrypto.createHash("sha256").update(testBytes).digest("hex").toLowerCase();
  assert(digest === expected, `SHA-256 digest mismatch: ${digest} vs ${expected}`);

  // 验证非法哈希格式被严格拦截
  assert(!/^[a-f0-9]{64}$/.test(""), "empty hash must fail");
  assert(!/^[a-f0-9]{64}$/.test("xyz123"), "invalid characters must fail");
  assert(/^[a-f0-9]{64}$/.test(expected), "valid 64-char hex hash must pass");
}

async function testDeepSeekWebDriverSessionActionAndRetryContracts() {
  const driverSource = fs.readFileSync(path.join(root, "src", "deepseek-web", "driver.js"), "utf8");
  const childSource = fs.readFileSync(path.join(root, "src", "deepseek-web", "DeepSeekActorChild.sys.mjs"), "utf8");

  // 1. 确保已彻底清除未公开私有 API 相关调用
  assert(!driverSource.includes("forceAPI"), "driver.js must not contain forceAPI");
  assert(!driverSource.includes("sessionAPI"), "driver.js must not call sessionAPI");
  assert(!childSource.includes("sessionAPI"), "DeepSeekActorChild must not define or call sessionAPI");
  assert(!childSource.includes("/api/v0/chat_session"), "DeepSeekActorChild must not call private chat_session endpoints");

  // 2. 检查 mayRetryAfterNavigation 判定逻辑：delete 和 rename 等有副作用操作绝不自动重试
  assert(
    driverSource.includes('action === "session-action" && ["list", "select"].includes(payload?.subAction)'),
    "driver.js must restrict session-action retry to read-only list/select and forbid retry on mutating delete/rename"
  );

  // 3. 检查 deleteCurrentSession 的安全契约：导航必须位于 try 块内，且 finally 必须重置回根页面
  assert(
    driverSource.includes("try {\n        const currentURL =")
      && driverSource.includes("finally {\n        try { await this.navigate(rootURL); } catch (_) {}"),
    "deleteCurrentSession must wrap target navigation in try and guarantee reset to rootURL in finally"
  );
  assert(
    driverSource.includes('execute("session-action", { subAction: "delete", expectedURL: targetURL }, 20000)'),
    "deleteCurrentSession must execute delete with adequate timeout margin (20000ms)"
  );
  // 4. 确保低配设备长文本轮询放宽了超时并容忍短暂 IPC 卡顿，同时 Actor 对未变化的思考/正文启用序列化缓存
  assert(
    driverSource.includes("consecutivePollErrors")
      && driverSource.includes("lastActivityAt")
      && childSource.includes("cachedDomToMarkdown"),
    "DeepSeekWebDriver must tolerate transient polling stalls and cache unchanged DOM snapshots"
  );
  // 5. 运行时验证：即使 is-generating 连续超时，已读到的 get-assistant-text 增量也必须先交给 onText
  const driverCtx = {
    ChromeUtils: { importESModule: () => ({ setTimeout, clearTimeout }) },
    LitMTrans: {
      Utils: { throwIfAborted() {}, sleep: async () => {} },
      DeepSeekWeb: { createStreamDispatcher: () => ({}) }
    }
  };
  vm.runInNewContext(driverSource, driverCtx);
  const Driver = driverCtx.LitMTrans.DeepSeekWeb.DeepSeekWebDriver;
  const driver = new Driver({ currentURI: { spec: "https://chat.deepseek.com/a/chat/s/test-1" } });
  driver.ensureReady = async () => true;
  driver.stop = async () => {};
  let textPolls = 0;
  driver.execute = async action => {
    if (action === "get-assistant-text") {
      textPolls++;
      if (textPolls === 1) return { text: "", reasoning: "", count: 0, messageKey: "", url: "https://chat.deepseek.com/a/chat/s/test-1" };
      return { text: '{"translations":[{"id":"I1","cells":[[1,"速度"]]}]}', reasoning: "", count: 1, messageKey: "m1", url: "https://chat.deepseek.com/a/chat/s/test-1" };
    }
    if (action === "submit") return { ok: true };
    if (action === "is-generating") throw new Error("DeepSeek网页通信超时 (is-generating)");
    return {};
  };
  let streamed = "";
  await assert.rejects(
    () => driver.submitMessage("prompt", { onText: delta => { streamed += delta; } }),
    /DeepSeek网页通信超时 \(is-generating\)/
  );
  assert.equal(streamed, '{"translations":[{"id":"I1","cells":[[1,"速度"]]}]}',
    "is-generating 超时前已读到的快照内容必须先通过 onText 传给上层抢救");
}

async function testAnnouncementSystemContracts() {
  const updaterCode = fs.readFileSync(path.join(root, "src", "updater.js"), "utf8");
  const controllerCode = fs.readFileSync(path.join(root, "src", "controller.js"), "utf8");
  const workbenchXhtml = fs.readFileSync(path.join(root, "src", "workbench.xhtml"), "utf8");
  const workbenchJs = fs.readFileSync(path.join(root, "src", "workbench.js"), "utf8");

  // 1. 结构与 UI 契约断言
  assert(workbenchXhtml.includes('id="announcement-modal"'), "workbench.xhtml must declare announcement-modal dialog");
  assert(workbenchXhtml.includes('id="announcements-list"'), "workbench.xhtml must declare announcements-list container");
  assert(workbenchXhtml.includes('id="system-messages-badge"'), "workbench.xhtml must declare system-messages-badge element");
  assert(workbenchJs.includes('"announcement-modal"'), "workbench.js must register announcement-modal element");
  assert(workbenchJs.includes('renderAnnouncementsList'), "workbench.js must implement renderAnnouncementsList");
  assert(workbenchJs.includes('updateAnnouncementUI'), "workbench.js must implement updateAnnouncementUI");
  assert(workbenchJs.includes('shownAlertNoticeIds'), "workbench.js must track shown announcements per ID rather than single boolean");
  assert(workbenchJs.includes('type === "announcements-updated"'), "workbench.js must handle announcements-updated host event");
  assert(workbenchJs.includes('els["announcement-modal"]?.addEventListener("cancel"'), "workbench.js must handle Esc cancel on announcement-modal");
  assert(workbenchJs.includes('if (currentAlertAnnouncement || modal?.open) return;'), "workbench.js must not replace an already open announcement modal");

  // 2. Controller 契约与广播断言
  assert(controllerCode.includes('getDismissedAnnouncementIds'), "controller must implement getDismissedAnnouncementIds");
  assert(controllerCode.includes('dismissAnnouncement'), "controller must implement dismissAnnouncement");
  assert(controllerCode.includes('dismissAnnouncements'), "controller must implement dismissAnnouncements for batch updates");
  assert(controllerCode.includes('broadcastAnnouncements'), "controller must broadcast announcements to open workbenches");
  assert(controllerCode.includes('getAnnouncementsForWorkbench'), "controller must implement getAnnouncementsForWorkbench");
  assert(controllerCode.includes('case "dismiss-announcement":'), "controller must handle dismiss-announcement action");
  assert(controllerCode.includes('case "mark-all-announcements-read":'), "controller must handle mark-all-announcements-read action");

  // 3. 安全性断言：绝不能对远程公告字段使用 innerHTML
  assert(!workbenchJs.includes('.innerHTML = alertItem.message'), "must not inject alertItem.message with innerHTML");
  assert(!workbenchJs.includes('.innerHTML = item.message'), "must not inject item.message with innerHTML");
  assert(workbenchJs.includes('els["announcement-modal-message"].textContent = alertItem.message'), "modal message must be set using textContent");
  assert(workbenchJs.includes('msg.textContent = item.message'), "list message must be set using textContent");

  // 4. 状态机断言：更新失败不得标记已读，支持 dismiss 动作
  assert(
    workbenchJs.includes('const success = await triggerPluginUpdate()') &&
    workbenchJs.includes('if (success && item.id)') &&
    workbenchJs.includes('if (res?.success && state.announcements?.history)'),
    "workbench.js modal must only dismiss announcement when update succeeds"
  );
  assert(
    workbenchJs.includes('const updateSuccess = await triggerPluginUpdate()') &&
    workbenchJs.includes('if (updateSuccess && !item.isDismissed)'),
    "workbench.js list must only dismiss announcement when update succeeds"
  );
  assert(
    workbenchJs.includes('const opened = await hostCall("open-external-url", { url: item.action.url })') &&
    workbenchJs.includes('if (!opened?.opened || item.isDismissed) return;'),
    "workbench.js list URL action must dismiss only after the external URL opens"
  );
  assert(
    workbenchJs.includes('item.action.type === "dismiss"'),
    "workbench.js must support action.type: dismiss"
  );

  // 5. CI / CD Release 流程契约断言
  const releaseWorkflow = fs.readFileSync(path.join(root, ".github", "workflows", "release.yml"), "utf8");
  assert(releaseWorkflow.includes("--announcements"), "release.yml must pass --announcements to create-update-manifest");

  // 5. 运行环境沙箱内验证 normalizeAnnouncements 与 isAnnouncementApplicable 算法
  const sandbox = { module: {}, exports: {}, require, LitMTrans: {}, TextEncoder };
  vm.runInNewContext(updaterCode, sandbox);
  const Updater = sandbox.LitMTrans.Updater;
  assert(typeof Updater.normalizeAnnouncements === "function", "normalizeAnnouncements must be exposed on Updater");
  assert(typeof Updater.isAnnouncementApplicable === "function", "isAnnouncementApplicable must be exposed on Updater");

  // 验证非法数据过滤与清洗，以及无效 expireAt 防御（NaN 日期必须被丢弃）
  const rawList = [
    null,
    {},
    { id: "valid-1", title: "MinerU 4.0 升级预警", message: "协议已升级", level: "alert", targetMaxVersion: "2.1.0" },
    { id: "invalid-missing-msg", title: "测试" },
    { id: "invalid-expire", title: "坏日期", message: "测试", expireAt: "not-a-valid-date" },
    { id: "valid-2", title: "普通公告", message: "日常说明", level: "unknown_level", expireAt: "2020-01-01T00:00:00Z" }
  ];
  const normalized = Updater.normalizeAnnouncements(rawList);
  assert.equal(normalized.length, 2, "Only valid announcements with valid date should be preserved");
  assert.equal(normalized[0].level, "alert", "Level alert should be preserved");
  assert.equal(normalized[1].level, "info", "Unknown level should default to info");
  assert.equal(normalized[0].cancelText, "我知道了", "Default cancelText should be provided");

  // 验证版本号与时效判定
  const item1 = normalized[0]; // targetMaxVersion: 2.1.0
  const item2 = normalized[1]; // expireAt: 2020-01-01 (已过期)

  assert(Updater.isAnnouncementApplicable(item1, "2.0.0"), "Should apply to version 2.0.0 (<= 2.1.0)");
  assert(Updater.isAnnouncementApplicable(item1, "2.1.0"), "Should apply to version 2.1.0 (<= 2.1.0)");
  assert(!Updater.isAnnouncementApplicable(item1, "2.2.0"), "Should NOT apply to version 2.2.0 (> 2.1.0)");

  // 验证已忽略/已读过滤
  const dismissed = new Set(["valid-1"]);
  assert(!Updater.isAnnouncementApplicable(item1, "2.0.0", dismissed), "Should NOT apply if id is already dismissed");

  // 验证过期过滤
  assert(!Updater.isAnnouncementApplicable(item2, "2.0.0"), "Expired announcement should not be applicable");

  // 6. 验证 create-update-manifest.mjs 的 fail-closed 逻辑
  const manifestScript = fs.readFileSync(path.join(root, "scripts", "create-update-manifest.mjs"), "utf8");
  assert(!manifestScript.includes("console.warn"), "create-update-manifest.mjs must NOT fail-open with console.warn");
  assert(manifestScript.includes("throw new Error"), "create-update-manifest.mjs must throw on invalid announcements");
  assert(manifestScript.includes("ANNOUNCEMENT_LEVELS"), "manifest generation must validate announcement levels");
  assert(manifestScript.includes("ANNOUNCEMENT_ACTION_TYPES"), "manifest generation must validate action types");
  assert(manifestScript.includes("validateHttpUrl"), "manifest generation must validate announcement URLs");
  assert(manifestScript.includes("ids.has(id)"), "manifest generation must reject duplicate announcement IDs");
  assert(manifestScript.includes("compareVersionBounds"), "manifest generation must validate announcement version bounds");
}


async function testDomesticUpdaterPriorityAndMainWindowNotice() {
  const updaterCode = fs.readFileSync(path.join(root, "src", "updater.js"), "utf8");
  const controllerCode = fs.readFileSync(path.join(root, "src", "controller.js"), "utf8");
  assert(!updaterCode.includes("ghproxy.net"), "proxy must be completely removed");
  assert(controllerCode.includes("showAvailableUpdateNotice"), "startup update must have an actionable main-window notice");
  assert(controllerCode.includes("startup || Date.now() - lastCheck"), "each startup must bypass the daily version cooldown");
  const visited = [];
  let failGitee = false;
  const sandbox = { LitMTrans: {}, fetch: async url => {
    visited.push(url);
    if (failGitee && url.startsWith("https://gitee.com/")) throw new Error("offline");
    return { ok: true, json: async () => ({
      addons: { "litmtrans@srt117.github.io": { updates: [{
        version: url.startsWith("https://gitee.com/") ? "2.1.5" : "2.1.6",
        update_hash: `sha256:${"a".repeat(64)}`,
        update_link: "https://github.com/SRT117/LitMTrans-Zotero/releases/download/v2.1.5/litmtrans.xpi"
      }] } },
      announcements: []
    }) };
  }};
  vm.runInNewContext(updaterCode, sandbox);
  const updater = sandbox.LitMTrans.Updater;
  assert.equal((await updater.fetchUpdateManifest()).version, "2.1.5");
  assert.equal(visited.length, 1, "healthy Gitee must avoid any GitHub request");
  failGitee = true;
  assert.equal((await updater.fetchUpdateManifest()).version, "2.1.6");
  assert(visited[1].startsWith("https://gitee.com/") && visited[2].startsWith("https://github.com/"),
    "fallback must run only after a failed Gitee request");

  const prefs = new Map([["autoUpdate", true]]);
  const ui = { nodes: [], shown: 0, removed: 0 };
  function makeNode() {
    const listeners = {};
    const node = {
      style: {}, children: [], disabled: false,
      setAttribute(key, value) { this[key] = value; },
      addEventListener(key, callback) { listeners[key] = callback; },
      append(...items) { this.children.push(...items); },
      appendChild(item) { this.children.push(item); },
      remove() { ui.removed++; },
      hidePopup() {},
      openPopupAtScreen() { ui.shown++; },
      fire(key) { listeners[key]?.(); }
    };
    ui.nodes.push(node);
    return node;
  }
  const doc = { createXULElement: makeNode, documentElement: { appendChild() {} } };
  const win = { document: doc, screenX: 0, screenY: 0, outerWidth: 1200, outerHeight: 800 };
  const local = {
    LitMTrans: { DiagramCache: { TASK_TYPES: [], MAX_CHARS: 10000 }, Utils: { getPref: (key, fallback) => prefs.has(key) ? prefs.get(key) : fallback } },
    Zotero: { getMainWindow: () => win },
    Services: { wm: { getMostRecentWindow: () => win } }
  };
  vm.runInNewContext(controllerCode, local);
  const ctl = Object.create(local.LitMTrans.Controller.prototype);
  ctl.availableUpdate = { hasUpdate: true, version: "2.1.5" };
  ctl.notifiedUpdateVersions = new Set();
  ctl.windows = new Set([win]);
  ctl.operations = new Map();
  assert.equal(ctl.showAvailableUpdateNotice(), true);
  assert.equal(ui.shown, 1);
  assert.equal(ctl.showAvailableUpdateNotice(), false, "same version must not interrupt twice");
  const box = ctl.updateNoticePanel.children[0];
  const buttons = box.children[3];
  assert.equal(buttons.children[0].label, "稍后");
  assert.equal(buttons.children[1].label, "立即安装");
  buttons.children[0].fire("command");
  assert.equal(ctl.updateNoticePanel, null, "later must dismiss without installing");
  prefs.set("autoUpdate", false);
  ctl.availableUpdate.version = "2.1.6";
  assert.equal(ctl.showAvailableUpdateNotice(), false, "user opt-out must suppress notices");
}

async function testPaddleModelCatalogSync() {
  const values = new Map([["paddleModel", "PaddleOCR-VL-1.6"]]);
  const catalog = (revision, model, extra = {}) => ({ revision, paddle: {
    model, minPluginVersion: "2.1.3", apiProtocol: "aistudio-jobs-v2", resultSchema: "paddle-layout-blocks-v1", ...extra
  } });
  let catalogs = [catalog(2, "PaddleOCR-VL-1.7"), catalog(1, "PaddleOCR-VL-1.6")];
  let fail = false;
  const sandbox = {
    LitMTrans: {
      Utils: { getPref: (key, fallback) => values.has(key) ? values.get(key) : fallback, setPref: (key, value) => values.set(key, value) },
      DiagramCache: { TASK_TYPES: [], MAX_CHARS: 10000 }
    },
    fetch: async url => {
      if (fail) throw new Error("离线");
      const index = url.startsWith("https://gitee.com/") ? 0 : url.startsWith("https://github.com/") ? 1 : 2;
      return { ok: true, json: async () => ({
        addons: { "litmtrans@srt117.github.io": { updates: [{ version: index === 0 ? "2.1.1" : "2.2.0", update_hash: `sha256:${"a".repeat(64)}` }] } },
        announcements: [], parserModels: catalogs[index]
      }) };
    }
  };
  vm.createContext(sandbox);
  for (const file of ["updater.js", "controller.js", "parser.js"]) {
    vm.runInContext(fs.readFileSync(path.join(root, "src", file), "utf8"), sandbox);
  }
  const controller = Object.create(sandbox.LitMTrans.Controller.prototype);
  controller.version = "2.1.3";
  controller.tabs = new Map();
  const parser = Object.create(sandbox.LitMTrans.DocumentParserService.prototype);
  const runningOptions = parser.options({ parseProvider: "paddle" });
  const result = await controller.checkForUpdates({ announcementsOnly: true });
  assert.equal(result.version, "2.1.1", "Gitee must be authoritative while available");
  assert.equal(values.get("paddleModel"), "PaddleOCR-VL-1.7", "primary Gitee catalog must apply its revision");
  assert.equal(values.get("paddleModelCatalogRevision"), 2);
  assert.equal(parser.options({ parseProvider: "paddle" }).parseModel, "PaddleOCR-VL-1.7", "new parsing tasks must use the synced model");
  assert.equal(runningOptions.parseModel, "PaddleOCR-VL-1.6", "existing task options must remain fixed");
  assert.equal(values.has("parseProvider"), false, "model sync must not switch the user's parser provider");

  catalogs = [catalog(1, "PaddleOCR-VL-1.6"), null];
  await controller.checkForUpdates();
  assert.equal(values.get("paddleModel"), "PaddleOCR-VL-1.7", "stale mirrors must not roll back the model");
  catalogs = [catalog(3, "PaddleOCR-VL-1.8", { minPluginVersion: "9.0.0" }), null];
  await controller.checkForUpdates();
  assert.equal(values.get("paddleModelCatalogRevision"), 2, "incompatible plugin requirements must not consume a revision");
  for (const invalid of [catalog(3, ""), catalog(3, "PaddleOCR-VL-1.8\r\n"), catalog(3, "PaddleOCR-VL-1.8\n"), catalog(3, "PP-OCRv6"),
    catalog(3, "PaddleOCR-VL-1.8", { resultSchema: "unknown" }), catalog(3, "PaddleOCR-VL-1.8", { minPluginVersion: "oops" })]) {
    catalogs = [invalid, null];
    await controller.checkForUpdates();
    assert.equal(values.get("paddleModel"), "PaddleOCR-VL-1.7", "invalid or incompatible models must not change settings");
  }
  catalogs = [catalog(3, "PaddleOCR-VL-1.8"), null];
  await controller.checkForUpdates();
  assert.equal(values.get("paddleModel"), "PaddleOCR-VL-1.8", "regular update checks must also propagate the catalog");
  values.set("paddleModel", "accidentally-edited");
  await controller.checkForUpdates({ announcementsOnly: true });
  assert.equal(values.get("paddleModel"), "PaddleOCR-VL-1.8", "same-revision catalog must restore an altered local model name");
  fail = true;
  await assert.rejects(() => controller.checkForUpdates(), /所有节点均不可达/);
  assert.equal(values.get("paddleModel"), "PaddleOCR-VL-1.8", "offline checks must preserve the last valid model");
}

async function testPaddleModelCatalogPublication() {
  const { spawnSync } = require("node:child_process");
  const temporary = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "litmtrans-catalog-"));
  try {
    const xpi = path.join(temporary, "fixture.xpi");
    const output = path.join(temporary, "update.json");
    fs.writeFileSync(xpi, "manifest-generation-fixture");
    const args = ["scripts/create-update-manifest.mjs", "--repository", "SRT117/LitMTrans-Zotero", "--tag", "v2.1.3", "--xpi", xpi, "--out", output];
    const generated = spawnSync(process.execPath, args, { cwd: root, encoding: "utf8" });
    assert.equal(generated.status, 0, generated.stderr);
    const expected = JSON.parse(fs.readFileSync(path.join(root, "docs/parser-models.json"), "utf8"));
    assert.deepEqual(JSON.parse(fs.readFileSync(output, "utf8")).parserModels, expected,
      "release manifest generation must automatically include the maintained model catalog");
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, "update.json"), "utf8")).parserModels, expected,
      "root update manifest must match the published catalog source");
    const invalid = path.join(temporary, "invalid.json");
    fs.writeFileSync(invalid, JSON.stringify({ ...expected, revision: 0 }));
    const rejected = spawnSync(process.execPath, [...args, "--parser-models", invalid], { cwd: root, encoding: "utf8" });
    assert.notEqual(rejected.status, 0, "invalid catalog must block manifest generation");
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

async function testAnnouncementStartupScheduling() {
  const values = new Map();
  const timers = new Map();
  let timerID = 0;
  let fetches = 0;
  let fail = false;
  const logs = [];
  const now = Date.now();
  const notice = { id: "startup-notice", title: "服务提示", message: "解析排队", level: "alert" };
  const sandbox = {
    LitMTrans: {
      Utils: { getPref: (key, fallback) => values.has(key) ? values.get(key) : fallback, setPref: (key, value) => values.set(key, value) },
      DiagramCache: { TASK_TYPES: [], MAX_CHARS: 10000 }
    },
    Zotero: { debug: message => logs.push(message) },
    setTimeout: (callback, delay) => { const id = ++timerID; timers.set(id, { callback, delay }); return id; },
    clearTimeout: id => timers.delete(id),
    setInterval: (callback, delay) => { const id = ++timerID; timers.set(id, { callback, delay }); return id; },
    clearInterval: id => timers.delete(id),
    fetch: async () => {
      fetches++;
      if (fail) throw new Error("离线");
      return { ok: true, json: async () => ({
        addons: { "litmtrans@srt117.github.io": { updates: [{ version: "2.2.0", update_hash: `sha256:${"a".repeat(64)}`, update_link: "https://example.com/plugin.xpi" }] } },
        announcements: [notice]
      }) };
    }
  };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, "src", "updater.js"), "utf8"), sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, "src", "controller.js"), "utf8"), sandbox);
  const controller = Object.create(sandbox.LitMTrans.Controller.prototype);
  controller.version = "2.1.1";
  controller.availableUpdate = null;
  controller.tabs = new Map();
  const start = async () => {
    controller.scheduleAutoUpdateCheck();
    const id = controller.autoUpdateStartupTimer;
    assert.equal(timers.get(id).delay, 15000);
    const callback = timers.get(id).callback;
    timers.delete(id);
    callback();
    await new Promise(resolve => setImmediate(resolve));
  };

  values.set("lastUpdateCheckTime", String(now));
  await start();
  assert.equal(fetches, 1, "startup must compare versions using Gitee even within the daily interval");
  assert(Number(values.get("lastUpdateCheckTime")) >= now, "successful startup version checks must record their time");
  assert.equal(controller.availableUpdate?.version, "2.2.0", "startup must recognize an available version");
  assert.equal(controller.getAnnouncementsForWorkbench().pendingAlert.id, notice.id);
  assert.equal(logs.length, 0, "normal startup fetch must not append diagnostic logs");
  controller.dismissAnnouncement(notice.id);
  await start();
  assert.equal(controller.getAnnouncementsForWorkbench().pendingAlert, null, "read announcements must stay read across startup fetches");

  controller.mergeAnnouncements([
    notice,
    { ...notice, id: "expired-notice", expireAt: "2020-01-01T00:00:00Z" },
    { ...notice, id: "old-version-notice", targetMaxVersion: "1.0.0" }
  ]);
  assert.deepEqual(Array.from(controller.getAnnouncementsForWorkbench().history, item => item.id), [notice.id],
    "message center must hide expired and inapplicable cached announcements");
  controller.mergeAnnouncements([{ ...notice, id: "replacement-notice" }]);
  assert.deepEqual(Array.from(controller.getAnnouncementsForWorkbench().history, item => item.id), ["replacement-notice"],
    "successful sync must remove withdrawn announcements");
  controller.mergeAnnouncements([]);
  assert.equal(controller.getAnnouncementsForWorkbench().history.length, 0, "empty remote list must clear cached announcements");
  await start();
  assert.equal(controller.getAnnouncementsForWorkbench().history[0].isDismissed, true,
    "withdrawal and reappearance must preserve the read state for the same ID");

  values.set("autoUpdate", false);
  values.set("lastUpdateCheckTime", "0");
  await start();
  assert.equal(fetches, 4, "disabling version updates must not suppress startup announcements");
  assert.equal(values.get("lastUpdateCheckTime"), "0");
  assert.equal(controller.availableUpdate?.version, "2.2.0");
  timers.get(controller.autoUpdateTimer).callback();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fetches, 4, "periodic version checks must respect the auto-update setting");

  values.set("autoUpdate", true);
  fail = true;
  await start();
  assert.equal(values.get("lastUpdateCheckTime"), "0", "failed automatic checks must not consume the daily interval");
  assert.equal(controller.getAnnouncementsForWorkbench().history[0].id, notice.id,
    "failed fetch must preserve the last successful announcement list");
  assert.equal(logs.length, 0, "failed checks must remain quiet outside debug mode");
  await assert.rejects(() => controller.checkForUpdates({ manual: true }), /所有节点均不可达/);
  assert.equal(values.get("lastUpdateCheckTime"), "0", "failed manual checks must not postpone automatic retries");
  fail = false;
  const beforeRetry = fetches;
  await start();
  assert.equal(fetches, beforeRetry + 1, "due version and announcement checks must share one Gitee request");
  assert(Number(values.get("lastUpdateCheckTime")) >= now);
  assert.equal(controller.availableUpdate.version, "2.2.0");

  controller.scheduleAutoUpdateCheck();
  const oldStartup = controller.autoUpdateStartupTimer;
  const oldInterval = controller.autoUpdateTimer;
  controller.scheduleAutoUpdateCheck();
  assert(!timers.has(oldStartup) && !timers.has(oldInterval), "rescheduling must clear both old timers");
  assert.equal(timers.size, 2, "startup scheduling must not leak timers");

  // 启动同步失败后，即便关闭自动更新或距上次检查未满一天，也应在重试/周期触发时补同步模型目录
  const retryValues = new Map([["autoUpdate", false], ["lastUpdateCheckTime", String(now)]]);
  const retryTimers = new Map();
  let retryTimerID = 0;
  let retryFetches = 0;
  let retryFail = true;
  const retrySandbox = {
    LitMTrans: {
      Utils: { getPref: (key, fallback) => retryValues.has(key) ? retryValues.get(key) : fallback, setPref: (key, value) => retryValues.set(key, value) },
      DiagramCache: { TASK_TYPES: [], MAX_CHARS: 10000 }
    },
    Zotero: { debug: () => {} },
    setTimeout: (callback, delay) => { const id = ++retryTimerID; retryTimers.set(id, { callback, delay }); return id; },
    clearTimeout: id => retryTimers.delete(id),
    setInterval: (callback, delay) => { const id = ++retryTimerID; retryTimers.set(id, { callback, delay }); return id; },
    clearInterval: id => retryTimers.delete(id),
    fetch: async () => {
      retryFetches++;
      if (retryFail) throw new Error("离线");
      return { ok: true, json: async () => ({
        addons: { "litmtrans@srt117.github.io": { updates: [{ version: "2.2.0", update_hash: `sha256:${"a".repeat(64)}`, update_link: "https://example.com/plugin.xpi" }] } },
        announcements: [],
        parserModels: {
          revision: 9,
          paddle: { model: "PaddleOCR-VL-2.0", minPluginVersion: "2.1.3", apiProtocol: "aistudio-jobs-v2", resultSchema: "paddle-layout-blocks-v1" }
        }
      }) };
    }
  };
  vm.createContext(retrySandbox);
  vm.runInContext(fs.readFileSync(path.join(root, "src", "updater.js"), "utf8"), retrySandbox);
  vm.runInContext(fs.readFileSync(path.join(root, "src", "controller.js"), "utf8"), retrySandbox);
  const retryController = Object.create(retrySandbox.LitMTrans.Controller.prototype);
  retryController.version = "2.1.6";
  retryController.tabs = new Map();
  retryController.scheduleAutoUpdateCheck();
  const bootId = retryController.autoUpdateStartupTimer;
  const bootCb = retryTimers.get(bootId).callback;
  retryTimers.delete(bootId);
  bootCb();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(retryFetches, 2, "failed startup manifest check tries Gitee then GitHub fallback");
  assert(retryController.autoUpdateRetryTimer && retryTimers.get(retryController.autoUpdateRetryTimer).delay === 120000,
    "failed startup sync must schedule a non-blocking short retry");
  // 若短重试仍失败，交由周期定时器继续补同步，直到拿到一次成功清单
  const shortId = retryController.autoUpdateRetryTimer;
  const shortCb = retryTimers.get(shortId).callback;
  retryTimers.delete(shortId);
  shortCb();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(retryFetches, 4);
  retryFail = false;
  retryTimers.get(retryController.autoUpdateTimer).callback();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(retryFetches, 5);
  assert.equal(retryValues.get("paddleModel"), "PaddleOCR-VL-2.0", "recovered retry must sync remote model even when autoUpdate=false");
  // 成功同步后再次触发周期检查且 autoUpdate=false，不得多余拉取
  retryTimers.get(retryController.autoUpdateTimer).callback();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(retryFetches, 5, "once initial sync succeeds, autoUpdate=false must stay quiet");
}

async function testSettingsAutoSaveIsolationAndFailure() {
  const workbench = fs.readFileSync(path.join(root, "src", "workbench.js"), "utf8");
  const start = workbench.indexOf("  let settingsAutoSaveTimer = null;");
  const end = workbench.indexOf("  async function initialize()", start);
  assert(start >= 0 && end > start, "workbench auto-save implementation must be available");
  const form = { agentEnabled: false, autoUpdate: true, chatEngine: "api", translationProviderProfiles: { oneapi: { model: "old" } } };
  const server = { ...form };
  const calls = [];
  const state = { settings: { ...server }, aiMode: "api" };
  let fail = false;
  let modeChanges = 0;
  let closed = 0;
  const errors = [];
  const sandbox = {
    state, els: { "settings-dialog": { open: true, close: () => { closed++; } } }, window: {}, document: { activeElement: null }, setTimeout, clearTimeout,
    settingsPayload: () => JSON.parse(JSON.stringify(form)),
    mergePromptLibraryDraft: value => value,
    setAIMode: mode => { state.aiMode = mode; modeChanges++; },
    renderMode: () => {},
    toast: message => errors.push(message),
    hostCall: async (method, patch) => {
      if (method === "save-mineru-token") {
        if (fail) throw new Error("credential save failed");
        return { hasToken: Boolean(patch.token) };
      }
      assert.equal(method, "save-settings");
      if (fail) throw new Error("save failed");
      calls.push(patch);
      Object.assign(server, patch);
      return { ...server };
    }
  };
  const autoSave = vm.runInNewContext(`${workbench.slice(start, end)}\n({
    baseline: value => { settingsAutoSaveBaseline = value; },
    dirty: () => { settingsAutoSaveRevision++; },
    flush: flushSettingsAutoSave,
    close: closeSettingsDialog,
    credential: queueSettingsCredentialWrite
  })`, sandbox);
  autoSave.baseline(JSON.parse(JSON.stringify(form)));
  await autoSave.flush();
  assert.equal(calls.length, 0, "closing an unchanged settings dialog must not write stale settings");
  server.autoUpdate = false;
  form.agentEnabled = true;
  autoSave.dirty();
  await autoSave.flush();
  assert.deepEqual(Object.keys(calls[0]), ["agentEnabled"], "auto-save must write only the changed field");
  assert.equal(server.autoUpdate, false, "another pane's preference change must survive workbench auto-save");
  form.chatEngine = "deepseek_web";
  autoSave.dirty();
  await autoSave.flush();
  assert.equal(state.aiMode, "web", "a saved chat mode must immediately update the active workbench");
  assert.equal(modeChanges, 1);
  form.translationProviderProfiles.oneapi.model = "new";
  autoSave.dirty();
  await autoSave.flush();
  assert.deepEqual(Object.keys(calls.at(-1)), ["translationProviderProfiles"]);
  assert.deepEqual(Object.keys(calls.at(-1).translationProviderProfiles), ["oneapi"]);
  form.agentEnabled = false;
  autoSave.dirty();
  fail = true;
  await assert.rejects(autoSave.flush(false), /save failed/, "failed saves must reject instead of reporting success");
  await Promise.all([autoSave.close(), autoSave.close()]);
  assert.equal(closed, 0, "the settings dialog must remain open when its final save fails");
  assert.equal(errors.at(-1), "save failed");
  assert.equal(errors.length, 1, "repeated close attempts must show one save error");
  fail = false;
  await autoSave.close();
  assert.equal(closed, 1, "closing must succeed once pending changes are saved");
  fail = true;
  autoSave.credential("save-mineru-token", { token: "saved-on-close" }, "setting-mineru-token");
  await autoSave.close();
  assert.equal(closed, 1, "an unfinished credential write must also keep settings open on failure");
  fail = false;
  await autoSave.close();
  assert.equal(closed, 2, "closing retries a failed credential write");

  const preferences = fs.readFileSync(path.join(root, "src", "preferences.js"), "utf8");
  const pane = vm.runInNewContext(`${preferences}\nLitMTransControllerPreferences`, {
    document: { addEventListener() {} }, setTimeout, clearTimeout
  });
  const paneForm = { agentEnabled: false, chatEngine: "api", autoUpdate: true };
  const paneServer = { ...paneForm };
  const paneCalls = [];
  const messages = [];
  pane.payload = () => ({ ...paneForm });
  pane.$ = () => null;
  pane.message = (message, error) => messages.push({ message, error });
  pane.controller = () => ({ saveSettings(patch) {
    if (fail) throw new Error("save failed");
    paneCalls.push(patch);
    Object.assign(paneServer, patch);
    return { ...paneServer };
  } });
  pane.settings = { ...paneServer };
  pane.autoSaveBaseline = { ...paneForm };
  await pane.flushAutoSave();
  assert.equal(paneCalls.length, 0);
  fail = false;
  paneServer.autoUpdate = false;
  paneForm.chatEngine = "deepseek_web";
  pane.autoSaveRevision++;
  await pane.flushAutoSave();
  assert.deepEqual(Object.keys(paneCalls[0]), ["chatEngine"]);
  assert.equal(paneServer.autoUpdate, false);
  paneForm.agentEnabled = true;
  fail = true;
  pane.autoSaveRevision++;
  pane.flushAutoSaveWithFeedback();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(messages.at(-1).message, "save failed");
  assert.equal(messages.at(-1).error, true);
  const settingsMarkup = fs.readFileSync(path.join(root, "src", "workbench.xhtml"), "utf8")
    .split('<dialog id="settings-dialog"')[1].split('<dialog id="custom-translation-instruction-dialog"')[0];
  assert(!settingsMarkup.includes('>取消</button>') && !settingsMarkup.includes('>保存</button>'));
  assert(settingsMarkup.includes('id="close-settings-button"'));
  assert(!fs.readFileSync(path.join(root, "src", "preferences.xhtml"), "utf8").includes('id="litmtrans-pref-save"'));
}

function testFigureAndTableLinkHoverPreviews() {
  const { parseHTML } = require('linkedom');
  const { document, Node } = parseHTML('<html><body></body></html>');
  const workbench = fs.readFileSync(path.join(root, 'src', 'workbench.js'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'src', 'workbench.css'), 'utf8');
  const linkifySource = workbench.slice(workbench.indexOf('  function linkifyLayoutDocument('), workbench.indexOf('  function buildLayoutDocument('));
  const previewSource = workbench.slice(workbench.indexOf('  function parseLayoutBlockBox('), workbench.indexOf('  function bindLayoutInteractions('));
  const state = { settings: { translateTables: true, translateImages: false } };
  const sandbox = {
    document,
    Node,
    NodeFilter: { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
    state,
    translatedImagePreviewDataURL: host => host._mockTranslatedURL || ''
  };
  vm.runInNewContext(
    linkifySource + '\n' + previewSource
    + '\nthis.figures = linkifyLayoutFigures; this.equations = linkifyLayoutEquations; this.stream = linkifyStreamDocument; this.resolve = resolveLinkPreviewPayload;',
    sandbox
  );

  document.body.innerHTML = `
    <div class="layout-page">
      <div class="layout-flow-stream" style="left:5%;top:5%;width:40%;height:15%">
        <div class="flow-para">参见图3、表5和式 (1)。</div>
      </div>
      <div class="layout-block type-image_body layout-image" style="left:52%;top:8%;width:40%;height:26%">
        <div class="layout-image-translation">
          <img src="resource://doc/fig3-orig.png" />
          <span class="layout-image-label" hidden="hidden">压力/MPa</span>
        </div>
      </div>
      <div class="layout-block layout-caption type-image_caption" style="left:52%;top:35%;width:40%;height:5%">图3. 压力变化曲线。</div>
      <div class="layout-block layout-caption type-table_caption" style="left:5%;top:46%;width:40%;height:5%">表5. 反应产物。</div>
      <div class="layout-block type-table_body layout-table layout-table-translation-host" style="left:5%;top:52%;width:40%;height:20%">
        <div class="layout-table-original" hidden="hidden"><img src="resource://doc/table5-orig.png" /></div>
        <div class="layout-translated-table"><table><tr><th>编号</th><th>产物</th></tr><tr><td>1</td><td>水</td></tr></table></div>
      </div>
      <div class="layout-block layout-formula" data-formula-tex="a = b \\tag{1}" style="left:5%;top:80%;width:40%;height:6%"><span class="layout-equation-number">(1)</span></div>
    </div>
  `;
  sandbox.figures(document.body, 'translation');
  sandbox.equations(document.body, 'translation');
  const figHost = document.querySelector('.layout-image-translation');
  figHost._mockTranslatedURL = 'data:image/png;base64,TRANSLATED_FIG3';

  const links = [...document.querySelectorAll('.flow-para a')];
  assert.equal(links[0].dataset.layoutReferenceKind, 'figure');
  assert.equal(links[1].dataset.layoutReferenceKind, 'table');
  assert.equal(links[2].dataset.layoutReferenceKind, 'equation');

  // 翻译图片关闭 -> 显示原图；翻译表格开启 -> 显示译文表
  const figOriginal = sandbox.resolve(links[0]);
  assert.equal(figOriginal.kind, 'figure');
  assert.equal(figOriginal.imageURL, 'resource://doc/fig3-orig.png');
  assert.equal(figOriginal.caption, '图3. 压力变化曲线。');

  const tableTranslated = sandbox.resolve(links[1]);
  assert.equal(tableTranslated.kind, 'table');
  assert(tableTranslated.table.textContent.includes('产物'));

  // 切换为：翻译图片开启 + 翻译表格关闭
  state.settings.translateImages = true;
  state.settings.translateTables = false;
  const figTranslated = sandbox.resolve(links[0]);
  assert.equal(figTranslated.imageURL, 'data:image/png;base64,TRANSLATED_FIG3');

  const tableOriginal = sandbox.resolve(links[1]);
  assert.equal(tableOriginal.imageURL, 'resource://doc/table5-orig.png');
  assert.equal(tableOriginal.table, undefined);

  const singleEq = sandbox.resolve(links[2]);
  assert.equal(singleEq.kind, 'equation');
  assert.deepEqual(singleEq.equations, [{ tex: 'a = b', number: '(1)' }]);

  // 公式范围与独立标号块测试（如 式(1)-(3)、Eqs. (4) and (5)）
  document.body.innerHTML = `
    <div class="layout-page">
      <div class="layout-flow-stream" style="left:5%;top:5%;width:45%;height:15%">
        <div class="flow-para">由式(1)-(3)与Eqs. (4) and (5)可知。</div>
      </div>
      <div class="layout-block layout-formula" data-formula-tex="a = 1 \\tag{1}" style="left:5%;top:24%;width:40%;height:5%"><span class="layout-equation-number">(1)</span></div>
      <div class="layout-block layout-formula" data-formula-tex="b = 2 \\tag{2}" style="left:5%;top:31%;width:40%;height:5%"><span class="layout-equation-number">(2)</span></div>
      <div class="layout-block layout-formula" data-formula-tex="c = 3 \\tag{3}" style="left:5%;top:38%;width:40%;height:5%"><span class="layout-equation-number">(3)</span></div>
      <div class="layout-block layout-formula" data-formula-tex="\\frac{D\\rho}{Dt} = -\\rho \\nabla \\cdot \\boldsymbol{v}" style="left:10%;top:48%;width:30%;height:6%"></div>
      <div class="layout-block type-formula_number" style="left:45%;top:49%;width:5%;height:4%">(4)</div>
      <div class="layout-block layout-formula" data-formula-tex="e = 5 \\tag{5}" style="left:5%;top:58%;width:40%;height:5%"><span class="layout-equation-number">(5)</span></div>
    </div>
  `;
  sandbox.equations(document.body, 'translation');
  const eqLinks = [...document.querySelectorAll('.flow-para a')];
  assert.deepEqual(eqLinks.map(a => a.textContent), ['式(1)-(3)', 'Eqs. (4)', '(5)']);
  const rangePreview = sandbox.resolve(eqLinks[0]);
  assert.equal(rangePreview.kind, 'equation');
  assert.deepEqual(rangePreview.equations, [
    { tex: 'a = 1', number: '(1)' },
    { tex: 'b = 2', number: '(2)' },
    { tex: 'c = 3', number: '(3)' }
  ]);
  const pairedPreview = sandbox.resolve(eqLinks[1]);
  assert.deepEqual(pairedPreview.equations, [
    { tex: '\\frac{D\\rho}{Dt} = -\\rho \\nabla \\cdot \\boldsymbol{v}', number: '(4)' }
  ]);

  // 独立“表1”窄标题 + 续行标题块 + 居中表格（以及 .type-table 区块）不应被续行阻断
  document.body.innerHTML = `
    <div class="layout-page">
      <div class="layout-flow-stream" style="left:5%;top:5%;width:40%;height:10%">
        <div class="flow-para">参数如表1所示。</div>
      </div>
      <div class="layout-block layout-caption type-table_caption" style="left:6%;top:20%;width:8%;height:3%">表1</div>
      <div class="layout-block layout-caption type-table_caption" style="left:6%;top:24%;width:38%;height:4%">TNT状态方程的一些材料参数。</div>
      <div class="layout-block type-table layout-table-translation-host" style="left:22%;top:30%;width:60%;height:18%">
        <div class="layout-table-original" hidden="hidden"><img src="resource://doc/t1-orig.png" /></div>
        <div class="layout-translated-table"><table><tr><th>参数</th><th>数值</th></tr><tr><td>A</td><td>371</td></tr></table></div>
      </div>
    </div>
  `;
  sandbox.figures(document.body, 'translation');
  const splitTableLink = document.querySelector('.flow-para a');
  state.settings.translateTables = true;
  const splitTablePayload = sandbox.resolve(splitTableLink);
  assert.equal(splitTablePayload.kind, 'table');
  assert(splitTablePayload.table.textContent.includes('371'));
  assert.equal(splitTablePayload.caption, '表1 TNT状态方程的一些材料参数。');

  // 流式阅读模式图/表匹配
  document.body.innerHTML = `
    <div id="translation-content">
      <p>见图 1 与表 2。</p>
      <figure class="litmtrans-figure"><img src="resource://doc/stream-fig1.png" /><figcaption>图 1. 流式图。</figcaption></figure>
      <p class="caption-like">表 2. 流式表。</p>
      <div class="litmtrans-table-wrap"><table><tr><th>列</th></tr><tr><td>值</td></tr></table></div>
    </div>
  `;
  sandbox.stream(document.body, 'stream-translation');
  const streamLinks = [...document.querySelectorAll('p a')];
  const streamFig = sandbox.resolve(streamLinks[0]);
  assert.equal(streamFig.imageURL, 'resource://doc/stream-fig1.png');
  const streamTable = sandbox.resolve(streamLinks[1]);
  assert(streamTable.table.textContent.includes('值'));

  assert(css.includes('.layout-link-preview') && css.includes('.layout-link-preview-table-wrap'));
}

function testLayoutSyncScrollAlignmentAndCoalescing() {
  const workbench = fs.readFileSync(path.join(root, "src", "workbench.js"), "utf8");
  const controller = fs.readFileSync(path.join(root, "src", "controller.js"), "utf8");
  const slice = workbench.slice(
    workbench.indexOf("  function layoutPageAtViewportAnchor("),
    workbench.indexOf("  function renderMode(")
  );
  const wraps = [
    { dataset: { page: "1" }, offsetTop: 6, offsetHeight: 800 },
    { dataset: { page: "2" }, offsetTop: 816, offsetHeight: 800 }
  ];
  let queryCount = 0;
  const scroll = {
    scrollTop: 0,
    scrollHeight: 1628,
    clientHeight: 600,
    clientWidth: 500,
    querySelectorAll(selector) {
      assert.equal(selector, ".layout-page-wrap");
      queryCount++;
      return wraps;
    }
  };
  for (const wrap of wraps) wrap.offsetParent = scroll;
  const sandbox = {
    state: { mode: "layout", layoutPageZoom: 1 },
    performance: { now: () => 1000 }
  };
  vm.runInNewContext(slice, sandbox);

  // 焦点线落在第 1 页与第 2 页间隙前半段（600 * 0.35 + 600 = 810，第 1 页底 806、第 2 页顶 816）
  scroll.scrollTop = 599;
  const firstHalfGap = sandbox.layoutPageAtViewportAnchor(scroll, 0.35);
  assert.equal(firstHalfGap.page, 1);
  assert(firstHalfGap.pageRatio > 1, "缝隙前半段应保留超出 1 的平滑偏移，不能卡死在 1");

  // 焦点线跨过缝隙中点 811 进入后半段
  scroll.scrollTop = 603;
  const secondHalfGap = sandbox.layoutPageAtViewportAnchor(scroll, 0.35);
  assert.equal(secondHalfGap.page, 2);
  assert(secondHalfGap.pageRatio < 0, "缝隙后半段应保留负向平滑偏移，不能突变或卡死在 0");

  // 对齐同一锚点应回到完全一致的 scrollTop，且命中缓存不再重复 querySelectorAll
  assert.equal(sandbox.alignLayoutPagePosition(scroll, secondHalfGap.page, secondHalfGap.pageRatio, 0.35), true);
  assert(Math.abs(scroll.scrollTop - 603) < 0.01);
  assert.equal(queryCount, 1, "连续滚动定位应复用缓存页坐标，避免热路径查询与回流");

  assert(controller.includes("readerState.pdfSyncSuppression"), "两侧 PDF 预览跳转均须设置程序化滚动抑制");
  assert(!controller.includes("performance.now("), "controller.js 运行在 Zotero 特权上下文，不能依赖 DOM 全局 performance.now()");
  assert(workbench.includes("readerJumpInFlight") && workbench.includes("pendingReaderJump"), "排版模式跳转须合并在途 IPC，避免滚动队列积压");
}

  return {
    testLayoutReferencePreviewsAndFigureLinks,
    testExtendedLayoutAndStreamHyperlinks,
    testFigureAndTableLinkHoverPreviews,
    testPDFReaderThemeCrossWindowAndFailureIsolation,
    testReaderThemeWithoutPreviewAndLegacyContentSwitch,
    testCustomReaderThemeNotificationUpdatesPreviewBeforeEmission,
    testReaderThemeDiagnosticRestoresAutomaticScheme,
    testLayoutPublicationRefreshesReaderTheme,
    testExclusions,
    testWorkbenchChatRecoveryAndFormulaPreview,
    testSilentNotifications,
    testWorkbenchStreamScrollUsesExclusiveImageTier,
    testConciseStructuredOperationMessages,
    testDirectExternalLinkOpening,
    testAPIProviderDropdownsExcludeWebDriver,
    testStartupNoticeContracts,
    testPDFPreviewLifecycle,
    testPDFExportUsesCompletePaneSources,
    testDeepSeekWebSidebarIntegration,
    testPromptLibraryPresetAndReordering,
    testDiagramCacheAndPromptModeContracts,
    testCAJFontContractAndWorkerGuard,
    testUpdaterContractsAndSafety,
    testDeepSeekWebDriverSessionActionAndRetryContracts,
    testAnnouncementSystemContracts,
    testAnnouncementStartupScheduling,
    testDomesticUpdaterPriorityAndMainWindowNotice,
    testPaddleModelCatalogSync,
    testPaddleModelCatalogPublication,
    testSettingsAutoSaveIsolationAndFailure,
    testLayoutSyncScrollAlignmentAndCoalescing,
  };
};
