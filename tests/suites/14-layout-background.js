"use strict";

module.exports = function (env) {
  const { assert, fs, path, root, vm } = env;
  const ts = require("typescript");
  const { parseHTML } = require("linkedom");
  const workbench = fs.readFileSync(path.join(root, "src/workbench.js"), "utf8");
  const ast = ts.createSourceFile("workbench.js", workbench, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const functions = new Map();
  function visit(node) {
    if (ts.isFunctionDeclaration(node)) functions.set(node.name.text, node.getText(ast));
    ts.forEachChild(node, visit);
  }
  visit(ast);
  function load(names, values = {}) {
    const sandbox = vm.createContext(values);
    vm.runInContext(names.map(name => functions.get(name)).join("\n"), sandbox);
    return sandbox;
  }
  function pixels(rgb, width = 24, height = 24) {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < data.length; i += 4) data.set([...rgb, 255], i);
    return data;
  }
  function dom() {
    const { document, window } = parseHTML('<html><body><div id="translation-layout"></div></body></html>');
    const createElement = document.createElement.bind(document);
    document.createElement = name => {
      const node = createElement(name);
      if (name === "canvas") {
        node.width = node.height = 24;
        node._pixels = pixels([255, 255, 255]);
        node.getContext = () => ({
          drawImage(source) { node._pixels = new Uint8ClampedArray(source._pixels); },
          getImageData() { return { data: new Uint8ClampedArray(node._pixels) }; },
          putImageData(value) { node._pixels = new Uint8ClampedArray(value.data); },
          clearRect() {}, fillRect() {}
        });
        node.toDataURL = () => "data:image/png;base64,native";
      }
      if (name === "img") node.decode = async () => {};
      return node;
    };
    return { document, window };
  }

  function sourceOnlyLogosReuseThePDFBackground() {
    const sandbox = load(["isBackgroundRetainedBlock", "normalizeSourceErasureBox", "registerBlockErasureItem"], {
      BG_RETAINED_FURNITURE_TYPES: new Set(["header", "footer", "page_number"])
    });
    const { document } = dom(), node = document.createElement("div"), erasures = [];
    const logo = { type: "image_body", kind: "image", bbox: [390, 35, 550, 85], sourceOnly: true };
    sandbox.registerBlockErasureItem(erasures, logo, node, { width: 600, height: 800 });
    assert.equal(erasures.length, 0, "标志原 PDF 区域不能被擦除后重画");
    assert.equal(node.dataset.bgRedundant, "1", "底图就绪后隐藏冗余图片节点");
    assert.equal(sandbox.isBackgroundRetainedBlock(logo, false), false, "原文侧保留独立渲染能力");
    const chartNode = document.createElement("div");
    sandbox.registerBlockErasureItem(erasures, { ...logo, sourceOnly: false, translatedImageLabels: [{ text: "图例" }] }, chartNode, {});
    assert.equal(erasures.length, 1, "正常译图仍走原有覆盖流程");
    assert.equal(chartNode.dataset.bgRedundant, undefined);
  }

  function coloredBackgroundsAndUncertainFallback() {
    const sandbox = load(["medianByte", "samplePerimeterColor", "sampleTableBackground", "eraseAndPatchPageBackground"]);
    for (const rgb of [[20, 60, 110], [46, 52, 64], [230, 230, 230], [255, 255, 255]]) {
      const data = pixels(rgb);
      const sample = sandbox.samplePerimeterColor(data, 24, 24, 2, 2, 20, 20);
      assert.deepEqual([sample.r, sample.g, sample.b], rgb);
      assert.equal(sample.isWhitePaper, rgb[0] === 255);
      assert.equal(sample.available, true);
    }
    const { document } = dom();
    const canvas = document.createElement("canvas");
    canvas._pixels = pixels([20, 60, 110]);
    const node = document.createElement("div");
    const page = { width: 24, height: 24 };
    const item = { boxes: [[4, 4, 18, 18]], kind: "text", node, allowDarkBg: true };
    const before = JSON.stringify(page);
    assert.equal(sandbox.eraseAndPatchPageBackground(canvas, page, [item]), true);
    assert.equal(node.dataset.onDarkBg, "1");
    assert.equal(JSON.stringify(page), before, "runtime adaptation must not mutate the cached page model");
    canvas._pixels = new Uint8ClampedArray(24 * 24 * 4);
    assert.equal(sandbox.eraseAndPatchPageBackground(canvas, page, [item]), false, "missing background samples must retain the existing renderer");
    const fills = [];
    const opaque = {
      getImageData: () => ({ data: pixels([255, 255, 255]) }),
      clearRect() { throw new Error("native PDF backgrounds must remain opaque"); },
      fillRect() { fills.push(this.fillStyle); }
    };
    assert.equal(sandbox.eraseAndPatchPageBackground({ width: 24, height: 24, getContext: () => opaque }, page, [item]), true);
    assert.deepEqual(fills, ["#ffffff"]);
  }

  async function translatedTablesUseNativeBackgroundWithoutChangingOtherMedia() {
    const sandbox = load(["medianByte", "samplePerimeterColor", "sampleTableBackground", "eraseAndPatchPageBackground", "copyLayoutCanvasPaint"]);
    const { document, window } = dom();
    sandbox.document = document;
    const W = 160, H = 100;
    const bbox = [20, 20, 140, 80];
    const pageModel = { width: W / 2, height: H / 2 };
    const modelBefore = JSON.stringify(pageModel);
    const makePixels = rgb => {
      const data = pixels([255, 255, 255], W, H);
      for (let y = 20; y < 80; y++) for (let x = 20; x < 140; x++) {
        // 模拟扫描噪声、表格线和文字，外侧白纸与表内底色不同。
        const ink = y % 15 === 0 || x % 40 === 0 || (y % 15 >= 5 && y % 15 <= 7 && x % 40 < 16);
        const noise = (x * 7 + y * 3) % 7 - 3;
        data.set([...(ink ? [10, 10, 10] : rgb.map(value => Math.max(0, Math.min(255, value + noise)))), 255], (y * W + x) * 4);
      }
      return data;
    };
    const render = (data, node, options = {}) => {
      const fills = [];
      const canvas = document.createElement("canvas");
      canvas.width = W; canvas.height = H;
      canvas.getContext = () => ({ getImageData: () => ({ data }), fillRect() { fills.push(this.fillStyle); } });
      const item = { kind: "image", boxes: [bbox.map(value => value / 2)], node, allowDarkBg: false };
      assert.equal(sandbox.eraseAndPatchPageBackground(canvas, pageModel, [item], options), true);
      return { canvas, fills };
    };
    vm.runInNewContext(fs.readFileSync(path.join(root, "src/reader-images.js"), "utf8"), { window, document, MutationObserver: class { observe() {} } });
    for (const rgb of [[178, 149, 94], [35, 49, 65], [255, 255, 255]]) {
      const page = document.createElement("div"); page.className = "layout-page has-pdf-bg";
      const host = document.createElement("div"); host.className = "layout-block layout-image layout-table-translation-host";
      host.innerHTML = '<div class="layout-table-original" hidden><img src="table.png"></div><div class="layout-translated-table"><table><tr><td>译文</td></tr></table></div>';
      const originalMarkup = host.innerHTML;
      const data = makePixels(rgb), before = new Uint8ClampedArray(data);
      const { canvas, fills } = render(data, host);
      const sampled = host.dataset.pdfBackgroundRgb.split(",").map(Number);
      assert(sampled.every((value, index) => Math.abs(value - rgb[index]) <= 3));
      assert.equal(fills[0], `rgb(${sampled[0]}, ${sampled[1]}, ${sampled[2]})`);
      assert.equal(host.dataset.onDarkBg, rgb[0] === 35 ? "1" : undefined);
      assert.equal(host.innerHTML, originalMarkup, "background adaptation must not change table content or original-image fallback");
      assert.deepEqual(data, before, "sampling must not modify the source pixels");
      const displayBackgrounds = [], displayRetainedImages = [];
      const screen = render(data, host, { displayBackgrounds, displayRetainedImages });
      assert.deepEqual(screen.fills, fills, "screen and PDF backgrounds must use the same native table color");
      assert.equal(displayRetainedImages.length, 0);
      assert.deepEqual(Array.from(displayBackgrounds[0].rgb), sampled);
      canvas.className = "layout-page-bg"; canvas._litmtransBgVersion = 1;
      page.append(canvas, host); document.getElementById("translation-layout").append(page);
      window.LitMTrans.ReaderImages.setTheme({ background: "#2E3440", foreground: "#D8DEE9" });
      await window.LitMTrans.ReaderImages.paintBackground(canvas);
      assert(host.style.getPropertyValue("--layout-background-ink"), "themed tables must participate in contrast adaptation");
      const clone = page.cloneNode(true);
      await sandbox.copyLayoutCanvasPaint(page, clone);
      assert.equal(clone.classList.contains("has-themed-pdf-bg"), false);
      assert.equal(clone.querySelector(".layout-table-translation-host").dataset.pdfBackgroundRgb, host.dataset.pdfBackgroundRgb);
      assert.equal(clone.querySelector(".layout-table-translation-host").dataset.onDarkBg, host.dataset.onDarkBg);
      assert.equal(clone.querySelectorAll(".reader-background-overlay").length, 0);
      page.remove();
    }
    const host = document.createElement("div"); host.className = "layout-table-translation-host";
    const mixed = pixels([255, 255, 255], W, H);
    for (let y = 20; y < 80; y++) for (let x = 20; x < 80; x++) mixed.set([20, 60, 110, 255], (y * W + x) * 4);
    assert.equal(sandbox.sampleTableBackground(mixed, W, H, ...bbox), null);
    host.dataset.onDarkBg = "1";
    for (const data of [mixed, new Uint8ClampedArray(W * H * 4)]) {
      assert.deepEqual(render(data, host).fills, ["rgb(255, 255, 255)"]);
      assert.equal(host.dataset.onDarkBg, undefined, "uncertain samples must clear stale dark-background styling");
    }
    assert.equal(sandbox.sampleTableBackground(mixed, W, H, -20, -20, -1, -1), null);
    assert.equal(sandbox.sampleTableBackground(mixed, W, H, 20, 20, 22, 22), null);
    const image = document.createElement("div"); image.className = "layout-image";
    assert.deepEqual(render(makePixels([178, 149, 94]), image).fills, ["#ffffff"], "ordinary media must retain the existing erasure behavior");
    assert.equal(image.dataset.pdfBackgroundRgb, undefined);
    assert.equal(JSON.stringify(pageModel), modelBefore, "existing layout caches must remain unchanged");
  }

  async function nativePDFRenderingSkipsWindowTheme() {
    const sandbox = vm.createContext({ LitMTrans: { Utils: {} } });
    vm.runInContext(fs.readFileSync(path.join(root, "src/deepseek-web/pdf-pages.js"), "utf8"), sandbox);
    const renderer = new sandbox.LitMTrans.DeepSeekWeb.PDFPageRenderer({ storage: {} });
    const calls = [];
    const { document } = dom();
    const page = { getViewport: () => ({ width: 24, height: 24 }), render: options => {
      calls.push({ skipBlender: options.canvasContext.skipBlender, pageColors: options.pageColors });
      return { promise: Promise.resolve() };
    } };
    const pdfDocument = { numPages: 1, getPage: async () => page };
    const iframe = vm.createContext({ window: { theme: { background: "#2E3440" }, PDFViewerApplication: { pdfDocument } }, document });
    renderer.getPreviewIframeContext = () => ({ pdfDocument, cw: { eval: code => vm.runInContext(code, iframe) } });
    await renderer.renderPage({}, 1, { nativeColors: true, returnDataURL: true });
    renderer.getPreviewIframeContext = () => null;
    renderer.loadSelfDocument = async () => pdfDocument;
    await renderer.renderPage({ window: { document } }, 1, { nativeColors: true, returnDataURL: true });
    await renderer.renderPage({ window: { document } }, 1, { returnDataURL: true });
    assert.deepEqual(calls, [
      { skipBlender: true, pageColors: undefined },
      { skipBlender: true, pageColors: undefined },
      { skipBlender: undefined, pageColors: undefined }
    ], "native background rendering must bypass Blender in both realms without changing other rendering callers");
  }

  function screenThemeNeverChangesNativePixels() {
    const { document, window } = dom();
    vm.runInNewContext(fs.readFileSync(path.join(root, "src/reader-images.js"), "utf8"), {
      window, document, MutationObserver: class { observe() {} }
    });
    const page = document.createElement("div");
    page.className = "layout-page has-pdf-bg";
    const canvas = document.createElement("canvas");
    canvas.className = "layout-page-bg";
    canvas._pixels = pixels([0, 0, 0]);
    page.appendChild(canvas);
    document.getElementById("translation-layout").appendChild(page);
    const native = Array.from(canvas._pixels);
    const neutralLabel = document.createElement("div");
    neutralLabel.dataset.onDarkBg = "1";
    neutralLabel.dataset.pdfBackgroundRgb = "0,0,0";
    const blueLabel = document.createElement("div");
    blueLabel.dataset.onDarkBg = "1";
    blueLabel.dataset.pdfBackgroundRgb = "53,36,184";
    page.append(neutralLabel, blueLabel);
    const images = window.LitMTrans.ReaderImages;
    images.setTheme({ background: "#2E3440", foreground: "#D8DEE9" });
    assert.deepEqual(Array.from(page.querySelector(".reader-background-overlay")._pixels.slice(0, 3)), [216, 222, 233]);
    assert.equal(neutralLabel.style.getPropertyValue("--layout-background-ink"), "#2E3440");
    assert.equal(blueLabel.style.getPropertyValue("--layout-background-ink"), "#D8DEE9");
    images.setTheme({ background: "#000000", foreground: "#FFFFFF" });
    assert.equal(page.querySelectorAll(".reader-background-overlay").length, 1);
    assert.deepEqual(Array.from(page.querySelector(".reader-background-overlay")._pixels.slice(0, 3)), [255, 255, 255]);
    assert.deepEqual(Array.from(canvas._pixels), native);
    images.setTheme({ background: "#ffffff", foreground: "#121212" });
    assert.equal(page.querySelectorAll(".reader-background-overlay").length, 0);
    assert.equal(page.classList.contains("has-themed-pdf-bg"), false);
  }

  async function printSnapshotUsesNativeCompressedBackground() {
    const { document } = dom();
    const source = document.createElement("div");
    source.className = "layout-page has-pdf-bg has-themed-pdf-bg";
    const canvas = document.createElement("canvas");
    canvas.className = "layout-page-bg reader-color-background";
    source.appendChild(canvas);
    for (const name of ["reader-background-overlay", "reader-image-overlay"]) {
      const overlay = document.createElement("canvas");
      overlay.className = name;
      overlay.toDataURL = () => { throw new Error("screen pixels must never enter print output"); };
      source.appendChild(overlay);
    }
    const clone = source.cloneNode(true);
    const sandbox = load(["copyLayoutCanvasPaint"], { document });
    await sandbox.copyLayoutCanvasPaint(source, clone);
    assert.equal(clone.querySelectorAll("canvas").length, 0);
    assert.equal(clone.querySelector("img.layout-page-bg").src, "data:image/png;base64,native");
    assert.equal(clone.classList.contains("has-themed-pdf-bg"), false);
    assert.equal(source.querySelectorAll("canvas").length, 3);
  }

  async function offscreenCanvasesAreReleasedAndStaleLoadsCannotPublish() {
    const { document, window } = dom();
    const container = document.getElementById("translation-layout");
    const wrap = document.createElement("section");
    wrap.className = "layout-page-wrap";
    const page = document.createElement("div");
    page.className = "layout-page";
    const canvas = document.createElement("canvas");
    canvas.className = "layout-page-bg";
    page._litmtransPageModel = { index: 1, width: 24, height: 24 };
    page.appendChild(canvas); wrap.appendChild(page); container.appendChild(wrap);
    let notify, release;
    let pending = new Promise(resolve => release = resolve);
    const sandbox = load(["renderLayoutPageBackground", "installLayoutBackgroundManager"], {
      window, state: { data: { item: { attachmentID: 1 } } }, els: { "translation-layout": container },
      IntersectionObserver: class { constructor(callback) { notify = callback; } observe() {} disconnect() {} },
      fetchLayoutPageBackgroundImage: () => pending,
      eraseAndPatchPageBackground: () => true
    });
    sandbox.installLayoutBackgroundManager(container, null);
    notify([{ target: wrap, isIntersecting: true }]);
    const oldTask = page._litmtransBgPromise;
    notify([{ target: wrap, isIntersecting: false }]);
    release({ naturalWidth: 24, naturalHeight: 24, _pixels: pixels([255, 255, 255]) });
    assert.equal(await oldTask, false);
    assert.equal(page.classList.contains("has-pdf-bg"), false);
    assert.equal(canvas.width, 1);
    pending = Promise.resolve({ naturalWidth: 24, naturalHeight: 24, _pixels: pixels([255, 255, 255]) });
    const manager = container._litmtransBgManager;
    manager.prepareForPrint();
    page._litmtransBgPromise = Promise.resolve(false).finally(() => { page._litmtransBgPromise = null; });
    await manager.preparePageForPrint(page);
    assert.equal(page.classList.contains("has-pdf-bg"), true);
    manager.releasePageAfterPrint(page);
    assert.equal(canvas.width, 1);
    manager.resume(); manager.disconnect();
  }

  async function concurrentPrintSnapshotsAreSerialized() {
    let active = 0, maximum = 0;
    const order = [];
    const run = async (kind, callback) => {
      active++; maximum = Math.max(maximum, active); order.push(kind);
      try { await Promise.resolve(); return await callback(); }
      finally { active--; }
    };
    const sandbox = load(["withReaderPrintSnapshot", "withLayoutPaintPrintRoot", "withFrozenLayoutPrintRoot", "withStreamPrintRoot"], {
      readerPrintSnapshotTask: Promise.resolve(),
      buildLayoutPaintPrintRoot: (callback, pane) => run(pane || "translation", callback),
      buildFrozenLayoutPrintRoot: callback => run("frozen", callback),
      buildStreamPrintRoot: (pane, callback) => run(pane, callback)
    });
    const results = await Promise.allSettled([
      sandbox.withLayoutPaintPrintRoot(() => 1, "source"),
      sandbox.withFrozenLayoutPrintRoot(() => { throw new Error("controlled print failure"); }),
      sandbox.withStreamPrintRoot("stream", () => 3)
    ]);
    assert.equal(maximum, 1, "different export entrypoints must never mount two print roots together");
    assert.deepEqual(order, ["source", "frozen", "stream"]);
    assert.equal(results[1].status, "rejected");
    assert.equal(results[2].value, 3, "a failed print must release the snapshot lock");
  }

  async function comparisonUsesOneScaleAndTopAlignment() {
    const draws = [], sizes = [];
    const sourcePages = [{ width: 595, height: 842 }, { width: 612, height: 809.972 }];
    const translatedPages = [{ width: 612, height: 842 }, { width: 612, height: 842 }];
    const document = pages => ({ getPageCount: () => pages.length, getPage: index => pages[index] });
    const PDFLib = { PDFDocument: {
      load: async bytes => document(bytes[0] === 1 ? sourcePages : translatedPages),
      create: async () => ({ embedPage: async page => page, save: async () => new Uint8Array([3]),
        addPage: size => { const rows = []; draws.push(rows); sizes.push(size); return { drawPage: (page, options) => rows.push({ page, ...options }) }; }
      })
    } };
    const method = env.context.LitMTrans.Controller.prototype.createLayoutComparisonPDF;
    const create = vm.runInNewContext(`({${method}}).createLayoutComparisonPDF`, {
      PDFLib, global: { Uint8Array }, COMPARISON_MARGIN: 12, COMPARISON_GUTTER: 10
    });
    await create.call({ storage: { readBytes: async name => new Uint8Array([name === "source" ? 1 : 2]), writeBytes: async () => {} } }, "source", "translation", "output");
    for (const rows of draws) for (const row of rows) {
      assert.equal(row.width, row.page.width);
      assert.equal(row.height, row.page.height, "the shorter source page must not be enlarged to the common print sheet");
    }
    const [left, right] = draws[1];
    assert(Math.abs((left.y + 20) - (right.y + 52.028)) < .001, "corresponding footer positions must align despite bottom print padding");
    assert.equal(sizes[1][1], 866);
  }

  async function pdfLinksKeepReadableURIAndDestinationPage() {
    const sandbox = vm.createContext({ LitMTrans: {} });
    for (const file of ["assets/vendor/pdf-lib/pdf-lib.min.js", "src/pdf-links.js"]) {
      vm.runInContext(fs.readFileSync(path.join(root, file), "utf8"), sandbox);
    }
    const result = await vm.runInContext(`(async () => {
      const { PDFDocument, PDFName, PDFDict, PDFArray, PDFHexString, PDFRawStream, decodePDFRawStream } = PDFLib;
      const pdf = await PDFDocument.create();
      const first = pdf.addPage([400, 500]), second = pdf.addPage([400, 450]);
      LitMTrans.PDFLinks.addLinks(pdf, [
        { page: 0, rect: [.1, .2, .3, .23], uri: "https://example.com/%E5%9B%BE" },
        { page: 0, rect: [.1, .25, .2, .28], target: { page: 1, point: [.2, .3] } }
      ], LitMTrans.PDFLinks.pageFrame, { underline: true });
      const reread = await PDFDocument.load(await pdf.save());
      const annotations = reread.getPage(0).node.Annots();
      const external = annotations.lookup(0, PDFDict).lookup(PDFName.of("A"), PDFDict).lookup(PDFName.of("URI"), PDFHexString);
      const dest = annotations.lookup(1, PDFDict).lookup(PDFName.of("Dest"), PDFArray);
      const contents = reread.getPage(0).node.Contents().asArray().map(ref =>
        String.fromCharCode(...decodePDFRawStream(reread.context.lookup(ref, PDFRawStream)).decode()));
      return { bytes: [...external.asBytes()], page: dest.get(0).toString(), expectedPage: second.ref.toString(), contents };
    })()`, sandbox);
    assert.equal(Buffer.from(result.bytes).toString("ascii"), "https://example.com/%E5%9B%BE");
    assert.equal(result.page, result.expectedPage);
    assert(result.contents.some(stream => stream.includes("0.04 0.34 0.73 RG")),
      "native link styling must be drawn in the page content");
  }

  async function comparisonOutlinesAndLinksFitTheIntendedMedia() {
    const sandbox = vm.createContext({ LitMTrans: {} });
    for (const file of ["assets/vendor/pdf-lib/pdf-lib.min.js", "src/sentence-highlight.js", "src/pdf-links.js"]) {
      vm.runInContext(fs.readFileSync(path.join(root, file), "utf8"), sandbox);
    }
    const result = await vm.runInContext(`(async () => {
      const { PDFDocument, PDFName, PDFDict, PDFArray, PDFHexString } = PDFLib;
      const pdf = await PDFDocument.create();
      pdf.addPage([800, 500]);
      pdf.addPage([800, 500]);
      const links = LitMTrans.PDFLinks;
      const { sections, media } = links.comparisonNavigation([
        { width: 400, height: 500, blocks: [
          { type: "title", text: "1 Results", translatedText: "1 结果", bbox: [40, 55, 230, 70] },
          { type: "title", text: "1.1 Validation", translatedText: "1.1 验证", bbox: [40, 85, 230, 100] }
        ] },
        { width: 400, height: 500, blocks: [
          { type: "image_body", imageURL: "figure.png", bbox: [40, 100, 360, 275] },
          { id: "fig1", type: "image_caption", text: "Figure 1. Layout", translatedText: "图1. 排版", bbox: [60, 280, 330, 300] },
          { type: "table_caption", text: "Table 2. Results", translatedText: "表2. 结果", bbox: [50, 320, 350, 340],
            referenceBox: [50, 345, 350, 440] }
        ] }
      ], [{ id: "fig1", point: [.15, .59], region: [.1, .22, .9, .62] }]);
      const frame = offset => () => (x, y) => [offset + x * 400, (1 - y) * 500];
      const original = { page: 0, rect: [.1, .3, .18, .33], label: "Fig. 1", target: { page: 1, point: [0, 0] } };
      links.addLinks(pdf, links.focusOriginalMedia([original], media), frame(0));
      links.addLinks(pdf, links.focusOriginalMedia([original], media, true), frame(400));
      links.addOutline(pdf, [{ title: "Original bookmark", target: original.target,
        children: [{ title: "Original child", target: original.target }] }]);
      links.addOutline(pdf, sections, frame(400));
      const saved = await PDFDocument.load(await pdf.save());
      const lookup = (node, key, Model = PDFDict) => node.lookup(PDFName.of(key), Model);
      const label = node => lookup(node, "Title", PDFHexString).decodeText();
      const root = lookup(saved.catalog, "Outlines");
      const old = lookup(root, "First");
      const first = lookup(old, "Next");
      const index = lookup(first, "Next");
      const figures = lookup(index, "First");
      const tables = lookup(figures, "Next");
      const figure = lookup(figures, "First");
      const table = lookup(tables, "First");
      const array = dict => lookup(dict, "Dest", PDFArray).asArray().map(item => item.toString());
      const annots = saved.getPage(0).node.Annots();
      return {
        old: [label(old), label(lookup(old, "First")), label(lookup(first, "Prev"))],
        oldDest: array(old),
        visibleCount: lookup(root, "Count", PDFLib.PDFNumber).asNumber(),
        titles: [first, lookup(first, "First"), index, figure, table].map(label),
        figure: array(figure), table: array(table),
        original: array(annots.lookup(0, PDFDict)), translated: array(annots.lookup(1, PDFDict)),
        page: saved.getPage(1).ref.toString()
      };
    })()`, sandbox);
    const links = sandbox.LitMTrans.PDFLinks;
    const { destinations } = links.comparisonNavigation([{ width: 100, height: 100, blocks: [
      { id: "sec", type: "title", text: "Results", bbox: [10, 20, 70, 25] }
    ] }], [{ id: "sec", point: [.1, .32] }]);
    const link = { label: "2", target: { page: 0, point: [.1, .2] } };
    assert.deepEqual(links.focusOriginalMedia([link], [], true, destinations)[0].target.point, [.1, .32]);
    assert.equal(links.focusOriginalMedia([link], [], false, destinations)[0], link);
    assert.deepEqual(Array.from(result.old), ["Original bookmark", "Original child", "Original bookmark"]);
    assert.deepEqual(Array.from(result.oldDest), [result.page, "/XYZ", "0", "500", "null"]);
    assert.equal(result.visibleCount, 3);
    assert.deepEqual(Array.from(result.titles), [
      "1 结果 · 1 Results", "1.1 验证 · 1.1 Validation", "图表索引 · Figures and Tables",
      "图1. 排版 · Figure 1. Layout", "表2. 结果 · Table 2. Results"
    ]);
    assert.deepEqual(Array.from(result.original), [result.page, "/FitR", "40", "200", "360", "400"]);
    assert.deepEqual(Array.from(result.figure), [result.page, "/FitR", "440", "190", "760", "390"]);
    assert.deepEqual(Array.from(result.translated), Array.from(result.figure));
    assert.equal(result.table[1], "/FitR");
  }

  async function comparisonReusesMatchingNativeBookmarks() {
    const sandbox = vm.createContext({ LitMTrans: {} });
    for (const file of ["assets/vendor/pdf-lib/pdf-lib.min.js", "src/pdf-links.js"]) {
      vm.runInContext(fs.readFileSync(path.join(root, file), "utf8"), sandbox);
    }
    const result = await vm.runInContext(`(async () => {
      const { PDFDocument, PDFDict, PDFName, PDFNumber, PDFString, PDFHexString } = PDFLib;
      let pdf = await PDFDocument.create();
      const leftPage = pdf.addPage([800, 500]);
      pdf.addPage([800, 500]);
      const opening = { page: 0, point: [.05, .12] }, later = { page: 1, point: [.05, .1] };
      const key = PDFName.of;
      const lookup = (node, name) => node.lookupMaybe(key(name), PDFDict);
      const root = () => lookup(pdf.catalog, "Outlines");
      const addOutline = LitMTrans.PDFLinks.addOutline;
      addOutline(pdf, [
        { title: "Results", target: opening, children: [{ title: "1.1 Validation", target: opening }] },
        { title: "Results", target: later }
      ]);
      const existing = lookup(root(), "First");
      const child = lookup(existing, "First");
      const action = pdf.context.obj({ S: "GoTo", D: [leftPage.ref, "XYZ", 40, 440, null] });
      existing.delete(key("Dest"));
      existing.set(key("A"), action);
      existing.set(key("Count"), PDFNumber.of(1));
      root().set(key("Count"), PDFNumber.of(3));
      pdf.catalog.set(key("Names"), pdf.context.obj({ Dests: { Names: [
        PDFString.of("validation"), [leftPage.ref, "XYZ", 40, 365, null]
      ] } }));
      child.set(key("Dest"), PDFString.of("validation"));
      pdf = await PDFDocument.load(await pdf.save());
      const generated = [
        { title: "1 结果 · 1 Results", labels: ["1 结果", "1 Results"], target: { page: 0, point: [.55, .12] }, children: [
          { title: "1.1 验证 · 1.1 Validation", target: { page: 0, point: [.55, .22] } },
          { title: "1.2 敏感性 · 1.2 Sensitivity", target: { page: 0, point: [.55, .32] } }
        ] },
        { title: "图表索引 · Figures and Tables", target: later }
      ];
      addOutline(pdf, generated);
      addOutline(pdf, generated);
      pdf = await PDFDocument.load(await pdf.save());
      const readTitles = parent => {
        const rows = [];
        for (let dict = lookup(parent, "First"); dict; dict = lookup(dict, "Next")) {
          rows.push(dict.lookupMaybe(key("Title"), PDFString, PDFHexString).decodeText());
        }
        return rows;
      };
      const merged = lookup(root(), "First"), firstChild = lookup(merged, "First");
      return {
        parents: readTitles(root()), children: readTitles(merged),
        destination: lookup(merged, "A").get(key("D")).toString(),
        named: firstChild.lookup(key("Dest"), PDFString).decodeText(),
        page: leftPage.ref.toString(),
        rootCount: root().lookup(key("Count"), PDFNumber).asNumber(),
        parentCount: merged.lookup(key("Count"), PDFNumber).asNumber()
      };
    })()`, sandbox);
    assert.deepEqual(Array.from(result.parents), ["1 结果 · 1 Results", "Results", "图表索引 · Figures and Tables"]);
    assert.deepEqual(Array.from(result.children), ["1.1 验证 · 1.1 Validation", "1.2 敏感性 · 1.2 Sensitivity"]);
    assert.equal(result.destination, `[ ${result.page} /XYZ 40 440 null ]`);
    assert.equal(result.named, "validation");
    assert.equal(result.rootCount, 5);
    assert.equal(result.parentCount, 2);
  }

  async function unexpectedPageCountCannotDiscardRealPages() {
    let pageCount = 32, writes = 0, settings;
    const method = env.context.LitMTrans.Controller.prototype.printWorkbenchPDF;
    const print = vm.runInNewContext(`({${method}}).printWorkbenchPDF`, {
      global: { Uint8Array }, U: { safeStem: value => value }, setTimeout: callback => callback(),
      Cc: { "@mozilla.org/gfx/printsettings-service;1": { getService: () => ({ createNewPrintSettings: () => ({}) }) } },
      Ci: { nsIPrintSettingsService: {}, nsIPrintSettings: { kOutputDestinationFile: 1, kOutputFormatPDF: 2 } },
      PDFLib: { PDFDocument: { load: async () => ({ getPageCount: () => pageCount }) } }
    });
    const controller = {
      storage: { stat: async () => ({ size: 2000 }), readBytes: async () => [1], writeBytes: async () => writes++ },
      attachmentContext: async () => ({ title: "paper", attachment: {}, filePath: "source" }),
      isOriginalAttachmentPath: async () => false
    };
    const runtime = { browser: { browsingContext: { print: async value => { settings = value; } } } };
    await assert.rejects(print.call(controller, runtime, { path: "output", layout: true, expectedPages: 16 }), /预期 16 页，实际 32 页/);
    assert.equal(writes, 0, "a doubled document must be rejected intact instead of losing every second page");
    assert.equal(settings.numCopies, 1);
    pageCount = 16;
    assert.equal((await print.call(controller, runtime, { path: "output", layout: true, expectedPages: 16 })).cancelled, false);
  }

  async function nativeThemeBackgroundDropsObsoleteResults() {
    const { document, window } = dom();
    vm.runInNewContext(fs.readFileSync(path.join(root, "src/reader-images.js"), "utf8"), { window, document, MutationObserver: class { observe() {} } });
    const page = document.createElement("div"); page.className = "layout-page has-pdf-bg";
    const source = document.createElement("canvas"); source.className = "layout-page-bg"; source._litmtransBgVersion = 1;
    page.appendChild(source); document.getElementById("translation-layout").appendChild(page);
    const requests = [];
    source._litmtransRenderTheme = theme => new Promise(resolve => requests.push({ theme, resolve }));
    const api = window.LitMTrans.ReaderImages;
    api.setTheme({ background: "#2E3440", foreground: "#D8DEE9" });
    const first = api.paintBackground(source);
    api.setTheme({ background: "#000000", foreground: "#FFFFFF" });
    const second = api.paintBackground(source);
    const old = document.createElement("canvas"), current = document.createElement("canvas");
    current._pixels = pixels([255, 255, 255]);
    current._pixels.set([0, 0, 0, 255], 4);
    current._pixels.set([255, 0, 0, 255], 8);
    requests[1].resolve({ canvas: current, displayBackgrounds: [] }); await second;
    requests[0].resolve({ canvas: old, displayBackgrounds: [] }); await first;
    assert.equal(page.querySelector(".reader-background-overlay"), current);
    assert.equal(current._pixels[3], 0, "white image backgrounds must reveal the current paper color");
    assert.deepEqual(Array.from(current._pixels.slice(4, 8)), [255, 255, 255, 255], "neutral lines must follow the current foreground");
    assert.deepEqual(Array.from(current._pixels.slice(8, 12)), [255, 0, 0, 255], "colored data must retain its color");
    assert.equal(old.width, 1);
    assert.equal(page.querySelectorAll(".reader-background-overlay").length, 1);
    assert.deepEqual(Array.from(source._pixels.slice(0, 3)), [255, 255, 255]);
  }

  async function nativeFigureGroupsAndTableProtection() {
    const { document, window } = dom();
    const imageNode = document.createElement("div"); imageNode.className = "layout-block layout-image type-image_body";
    const image = document.createElement("img"); image.src = "figure.png"; imageNode.appendChild(image);
    const tableNode = document.createElement("div"); tableNode.className = "layout-block layout-image type-table_body layout-table-translation-host";
    const items = [
      { kind: "image", boxes: [[2, 2, 8, 8]], node: imageNode },
      { kind: "image", boxes: [[14, 2, 22, 8]], node: imageNode },
      { kind: "image", boxes: [[2, 14, 22, 22]], node: tableNode }
    ];
    let fills = 0;
    const context = { getImageData: () => ({ data: pixels([211, 211, 211]) }), fillRect: () => fills++ };
    const canvas = { width: 24, height: 24, getContext: () => context };
    const sampler = load(["medianByte", "samplePerimeterColor", "sampleTableBackground", "eraseAndPatchPageBackground"]);
    const displayRetainedImages = [];
    sampler.eraseAndPatchPageBackground(canvas, { width: 24, height: 24 }, items, {
      displayBackgrounds: [], displayRetainedImages
    });
    assert.equal(fills, 1, "display rendering must retain compound-figure pixels and gaps while still erasing replacement tables");
    assert(displayRetainedImages.every(node => node === imageNode));
    fills = 0;
    sampler.eraseAndPatchPageBackground(canvas, { width: 24, height: 24 }, items);
    assert.equal(fills, 3, "native PDF export must keep its existing image replacement path");

    vm.runInNewContext(fs.readFileSync(path.join(root, "src/reader-images.js"), "utf8"), { window, document, MutationObserver: class { observe() {} } });
    const page = document.createElement("div"); page.className = "layout-page has-pdf-bg";
    const source = document.createElement("canvas"); source.className = "layout-page-bg"; source._litmtransBgVersion = 1;
    const background = document.createElement("canvas");
    const button = document.createElement("div");
    source._litmtransRenderTheme = async () => ({ canvas: background,
      displayBackgrounds: [{ node: button, rgb: [220, 220, 220] }], displayRetainedImages: [imageNode] });
    page.append(source, imageNode, tableNode, button); document.getElementById("translation-layout").appendChild(page);
    const api = window.LitMTrans.ReaderImages;
    api.setTheme({ background: "#2E3440", foreground: "#D8DEE9" });
    await api.paintBackground(source);
    assert.equal(imageNode.dataset.pdfScreenRetained, "1");
    assert.equal(tableNode.dataset.pdfScreenRetained, undefined);
    assert.equal(image.isConnected, true);
    assert.equal(image.hasAttribute("hidden"), false, "retain original image elements for context menus and preview actions");
    assert.equal(button.dataset.themedBackgroundInk, "1");
    assert.equal(button.style.getPropertyValue("--layout-background-ink"), "#D8DEE9", "text over the fused raw background must retain contrast");
  }

  async function displayBackgroundRequestsRawFigureColors() {
    const { document } = dom();
    let request;
    const sandbox = load(["renderLayoutDisplayBackground"], {
      document, LAYOUT_BG_RENDER_SCALE: 2,
      queueLayoutBackgroundRender: callback => callback(),
      hostCall: async (_, payload) => { request = payload; return { available: true, dataURL: "native-page" }; },
      Image: class { constructor() { this.naturalWidth = this.naturalHeight = 24; this._pixels = pixels([255, 255, 255]); } async decode() {} },
      eraseAndPatchPageBackground: (_, __, ___, options) => {
        assert.equal(options.paperRGB, undefined, "screen erasure must start with native white paper before theme fusion");
        return true;
      }
    });
    const result = await sandbox.renderLayoutDisplayBackground(240, 11, { width: 24, height: 24 }, []);
    assert.equal(request.displayTheme, undefined, "do not feed Zotero-tinted figures into the legacy white-paper fusion");
    assert.deepEqual(Array.from(result.canvas._pixels.slice(0, 4)), [255, 255, 255, 255]);
  }

  function translatedImagesFollowReaderTheme() {
    const { document, window } = dom();
    vm.runInNewContext(fs.readFileSync(path.join(root, "src/reader-images.js"), "utf8"), { window, document, MutationObserver: class { observe() {} } });
    const host = document.createElement("div");host.className = "layout-image-translation";
    const original = document.createElement("img"), cleaned = document.createElement("img");
    original.src = "original.png";cleaned.src = "cleaned.png";cleaned.className = "layout-image-cleaned";
    for (const image of [original, cleaned]) {
      Object.defineProperties(image, { complete: { value: true }, naturalWidth: { value: 24 }, naturalHeight: { value: 24 } });
      image._pixels = pixels([255, 255, 255]);image._pixels.set([0, 0, 0, 255], 4);
    }
    original.style.visibility = "hidden";host.append(original, cleaned);document.getElementById("translation-layout").append(host);
    const api = window.LitMTrans.ReaderImages;
    api.setTheme({ background: "#2E3440", foreground: "#D8DEE9" });
    assert.equal(host.querySelectorAll(".reader-image-overlay").length, 1);
    assert(cleaned.classList.contains("reader-color-image"));
    assert(!original.classList.contains("reader-color-image"));
    const overlay = host.querySelector(".reader-image-overlay");
    assert.equal(overlay._pixels[3], 0, "白色背景应显示阅读主题底色");
    assert.deepEqual(Array.from(overlay._pixels.slice(4, 8)), [216, 222, 233, 255], "中性图线应使用主题文字色");
    cleaned.hidden = true;original.style.visibility = "";api.refreshImageHost(host);
    assert(original.classList.contains("reader-color-image"));
    assert(!cleaned.classList.contains("reader-color-image"));
    api.setTheme({ background: "#ffffff", foreground: "#111111" });
    assert.equal(host.querySelectorAll(".reader-image-overlay").length, 0);
    assert(!original.classList.contains("reader-color-image"));
  }

  async function translatedImageMemoryAndPrintRestore() {
    const { document, window } = dom();
    const container = document.getElementById("translation-layout"), wrap = document.createElement("div");
    wrap.className = "layout-page-wrap";
    wrap.innerHTML = '<div class="layout-page"><div class="layout-block layout-image"><div class="layout-image-translation"><img src="original.png"><span class="layout-image-label">译文</span></div></div></div>';
    container.appendChild(wrap);
    const host = wrap.querySelector(".layout-image-translation"), image = host.querySelector("img"), label = host.querySelector("span");
    Object.defineProperties(image, { complete: { value: true }, naturalWidth: { value: 24 } });
    const addCleaned = () => {
      const cleaned = document.createElement("img");cleaned.className = "layout-image-cleaned";cleaned.src = "data:image/png;base64,fixture";
      cleaned.decode = async () => { decoded++; };host.appendChild(cleaned);host._litmtransCleanedImage = cleaned;image.style.visibility = "hidden";
    };
    let decoded = 0, notify, scheduled, fits = 0;
    addCleaned();host._litmtransImageLabelFit = "cached";
    const sandbox = load(["installLayoutImageMemoryManager"], {
      window: { LitMTrans: { ReaderImages: { refreshImageHost() {} } } },
      IntersectionObserver: class { constructor(callback) { notify = callback; } observe() {} disconnect() {} },
      setTimeout: callback => { scheduled = callback;return 1; }, clearTimeout() {},
      fitLayoutImageLabels: () => { fits++;addCleaned();label.hidden = false; }
    });
    sandbox.installLayoutImageMemoryManager(container, null);
    notify([{ target: wrap, isIntersecting: false }]);scheduled();
    assert.equal(image.getAttribute("src"), null);
    assert.equal(host._litmtransCleanedImage, null, "离屏时释放额外修复图");
    assert.equal(label.hidden, true);
    notify([{ target: wrap, isIntersecting: true }]);
    image.dispatchEvent(new window.Event("load"));
    assert.equal(fits, 1, "恢复原图后重建译图");
    assert.equal(image.getAttribute("src"), "original.png");
    await container._litmtransImageMemoryManager.prepareForPrint();
    assert.equal(decoded, 1, "打印前等待修复图解码");
  }

  return { sourceOnlyLogosReuseThePDFBackground, coloredBackgroundsAndUncertainFallback, translatedTablesUseNativeBackgroundWithoutChangingOtherMedia, nativePDFRenderingSkipsWindowTheme,
    screenThemeNeverChangesNativePixels, printSnapshotUsesNativeCompressedBackground,
    offscreenCanvasesAreReleasedAndStaleLoadsCannotPublish, concurrentPrintSnapshotsAreSerialized,
    comparisonUsesOneScaleAndTopAlignment, pdfLinksKeepReadableURIAndDestinationPage,
    comparisonOutlinesAndLinksFitTheIntendedMedia, comparisonReusesMatchingNativeBookmarks, unexpectedPageCountCannotDiscardRealPages,
    nativeThemeBackgroundDropsObsoleteResults, nativeFigureGroupsAndTableProtection,
    displayBackgroundRequestsRawFigureColors, translatedImagesFollowReaderTheme, translatedImageMemoryAndPrintRestore };
};
