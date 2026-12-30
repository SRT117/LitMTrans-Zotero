"use strict";

module.exports = function(env) {
  const { assert, fs, path, root, vm } = env;
  const ts = require("typescript");
  const source = ts.createSourceFile("controller.js", fs.readFileSync(path.join(root, "src/controller.js"), "utf8"), ts.ScriptTarget.Latest, true);
  const methods = [];
  const names = new Set(["generatedPDFReaderKind", "ensureReaderComparisonDarkSupport", "patchReaderViewerWindow", "patchReaderPageContext", "patchReaderComparisonBlender", "readerItemID"]);
  for (const name of ["generatedPDFOrigin", "workbenchAttachment", "cachedParentPDF", "resolveAttachment",
    "isGeneratedExportAttachment", "openFromCurrentSelection", "collectBatchCandidates", "itemCouldHaveAttachment"]) names.add(name);
  function visit(node) {
    if (ts.isMethodDeclaration(node) && names.has(node.name.getText(source))) methods.push(node.getText(source));
    ts.forEachChild(node, visit);
  }
  visit(source);
  const imageThemeScope = {};
  vm.runInNewContext(fs.readFileSync(path.join(root, "src/reader-image-theme.js"), "utf8"), imageThemeScope);
  function controller(values = {}) {
    const Controller = vm.runInNewContext("(class {" + methods.join("\n") + "})", { global: imageThemeScope, Cu: { exportFunction: fn => fn, waiveXrays: value => value }, ...values });
    return Object.assign(new Controller(), { log() {}, isWorkbenchReader: () => false });
  }
  function fixture() {
    const image = { width: 2, height: 2, pixels: new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255, 240, 240, 240, 255, 254, 254, 254, 255]) };
    const handlers = new Map();
    const win = {
      theme: { background: "#2E3440", foreground: "#D8DEE9" },
      CanvasRenderingContext2D: class {},
      pdfjsLib: { OPS: { paintFormXObjectBegin: 74, paintFormXObjectEnd: 75, constructPath: 91, fill: 22 } },
      addEventListener() {}, removeEventListener() {},
      PDFViewerApplication: {
        pdfViewer: { _pages: [] },
        eventBus: { _on: (name, fn) => handlers.set(name, fn), _off: (name, fn) => { if (handlers.get(name) === fn) handlers.delete(name); } }
      },
      document: { createElement() {
        const canvas = { width: 0, height: 0 };
        canvas.getContext = () => ({
          drawImage(img) { canvas.pixels = new Uint8ClampedArray(img.pixels); },
          getImageData() { return { data: new Uint8ClampedArray(canvas.pixels) }; },
          putImageData(value) { canvas.pixels = new Uint8ClampedArray(value.data); }
        });
        return canvas;
      } }
    };
    class Blender {
      constructor() {
        this.dark = true;
        this.pageWidth = this.pageHeight = 1000;
        this.ctx = { fillStyle: "#ffffff", globalAlpha: 1, globalCompositeOperation: "source-over", getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }) };
        this.cachedImage = "old white background";
        this.background = { lightness: 20, deltaE: color => Math.abs(color.lightness - 20) };
        this.foreground = { lightness: 90 };
        this.fallbacks = 0;
        this.draws = [];
      }
      deleteCachedImage() { delete this.cachedImage; }
      origFillStyle(value) { this.ctx.fillStyle = value; }
      getTextStyle(color) { return color; }
      customDrawImage(args) { this.fallbacks++; this.lastFallback = args; return "original"; }
      origDrawImage(...args) { this.draws.push(args); return "drawn"; }
    }
    class Graphics {
      constructor(blender) {
        this.blender = blender; this.ctx = blender.ctx; this.baseTransformStack = [];
        this.current = { fillColor: "#ffffff", fillAlpha: 1, patternFill: false };
        this.fills = [];
      }
      paintFormXObjectBegin() { this.baseTransformStack.push(null); }
      paintFormXObjectEnd() { this.baseTransformStack.pop(); }
      constructPath(opIdx, op, data, bounds) {
        this.fills.push({ style: this.ctx.fillStyle, op, data, bounds });
        if (this.failFill) throw new Error("native fill failed");
        return "filled";
      }
    }
    Graphics.prototype[74] = Graphics.prototype.paintFormXObjectBegin;
    Graphics.prototype[75] = Graphics.prototype.paintFormXObjectEnd;
    Graphics.prototype[91] = Graphics.prototype.constructPath;
    return { image, win, handlers, Blender, Graphics, args: [image, 520, 12, 468, 976] };
  }

  async function onlyRegisteredComparisonReadersAreAttached() {
    const attachment = (id, key, parentID = 10, libraryID = 1) => ({ id, key, parentID, libraryID, attachmentContentType: "application/pdf", isAttachment: () => true });
    const items = new Map([[1, attachment(1, "SOURCE")], [2, attachment(2, "COMPARE")], [3, attachment(3, "TRANSLATE")], [4, attachment(4, "ORDINARY")], [10, { getAttachments: () => [1, 2, 3, 4] }]]);
    const c = controller({ Zotero: { Items: { get: id => items.get(id) } } });
    c.storage = { documentID: item => item.key, path: (...args) => args.join("/"), readJSON: async p => p.startsWith("SOURCE/") ? [{ comparisonKey: "COMPARE", translationKey: "TRANSLATE" }] : [] };
    assert.equal(await c.generatedPDFReaderKind(2), "comparison");
    assert.equal(await c.generatedPDFReaderKind(3), "translation");
    c.getCAJAttachment = () => null;
    c.findCAJSourceAttachmentForGeneratedPDF = async () => null;
    items.get(10).getBestAttachment = async () => items.get(2);
    assert.equal(await c.workbenchAttachment(items.get(10)), items.get(1));
    assert.equal(await c.workbenchAttachment(items.get(3)), items.get(1));
    assert.equal(await c.workbenchAttachment(items.get(4)), items.get(4));
    for (const id of [1, 4]) {
      const reader = { itemID: id, _internalReader: { _primaryView: { _iframeWindow: {} } } };
      c.patchReaderViewerWindow = () => { throw new Error("must not patch other readers"); };
      await c.ensureReaderComparisonDarkSupport(reader);
      assert.equal(c.readerComparisonBindings.size, 0);
    }
    const calls = [];
    const reader = { itemID: 2, _waitForReader: async () => {}, _internalReader: { _primaryView: { _iframeWindow: {} } } };
    c.patchReaderViewerWindow = (_, active) => { assert.equal(active(), true); calls.push("attach"); return () => calls.push("detach"); };
    await c.ensureReaderComparisonDarkSupport(reader);
    await c.ensureReaderComparisonDarkSupport(reader);
    for (const dispose of c.readerComparisonBindings.values()) dispose();
    assert.deepEqual(calls, ["attach", "detach"]);
    assert.equal(c.readerComparisonBindings.size, 0);
    items.get(1).libraryID = 2;
    assert.equal(await c.generatedPDFReaderKind(2), false);
    items.get(1).libraryID = 1;
    c.storage.readJSON = async () => [];
    c.storage.exists = async path => path === "SOURCE/full.cleaned.md";
    for (const [id, title] of [[1, "原文"], [2, "简体中文-译文对照版-论文"], [3, "简体中文-译文-论文"], [4, "附录"]]) {
      items.get(id).getField = () => title;
    }
    assert.equal(await c.workbenchAttachment(items.get(2)), items.get(2));
    items.get(4).deleted = true;
    assert.equal(await c.workbenchAttachment(items.get(2)), items.get(1));
    assert.equal(await c.generatedPDFReaderKind(2), false);
    c.storage.exists = async () => false;
    assert.equal(await c.workbenchAttachment(items.get(2)), items.get(2));
  }

  async function parentUsesCachedSourceAcrossCollections() {
    const pdf = id => ({ id, key: "PDF" + id, libraryID: 1, parentID: 10,
      attachmentContentType: "application/pdf", isAttachment: () => true });
    const parent = { id: 10, isRegularItem: () => true, getAttachments: () => [1, 2, 3],
      getBestAttachment: async () => 1 };
    const items = new Map([[1, pdf(1)], [2, pdf(2)], [3, pdf(3)], [10, parent]]);
    items.get(3).getField = () => "简体中文-译文-论文";
    const collections = new Map([[20, { id: 20, getChildItems: () => [10], getChildCollections: () => [21] }],
      [21, { id: 21, getChildItems: () => [10] }]]);
    const c = controller({ Zotero: { Items: { get: id => items.get(id) }, Collections: { get: id => collections.get(id) } },
      U: { extension: () => ".pdf" }, LitMTrans: {}, displayTitle: () => "论文" });
    const files = new Map();
    c.storage = { documentID: item => item.libraryID + "-" + item.key, path: (...args) => args.join("/"),
      stat: async path => files.get(path), readJSON: async () => [] };
    c.translation = { paths: (id, lang) => ({ final: id + "/" + lang + ".md" }) };
    c.layout = { paths: (id, lang) => ({ translations: id + "/" + lang + ".json" }) };
    c.getSettings = () => ({ targetLanguage: "zh" });
    c.getCAJAttachment = () => null;
    c.findCAJSourceAttachmentForGeneratedPDF = async () => null;
    c.attachmentPath = async item => item.key + ".pdf";
    c.openWorkbench = item => c.workbenchAttachment(item);
    const select = id => c.openFromCurrentSelection({ ZoteroPane: { getSelectedItems: () => [items.get(id)] } });
    assert.equal(await select(10), items.get(1));
    files.set("1-PDF2/full.cleaned.md", { size: 100 });
    assert.equal(await select(10), items.get(2));
    files.set("1-PDF1/full.cleaned.md", { size: 100 });
    files.set("1-PDF2/zh.json", { size: 60 });
    assert.equal(await select(10), items.get(2));
    assert.equal(await select(1), items.get(1));
    for (const collectionID of [20, 21]) {
      const batch = await c.collectBatchCandidates({ source: "collection", collectionID }, { includeSubcollections: true });
      assert.equal(batch.entries.length, 1);
      assert.equal(batch.entries[0].documentID, "1-PDF2");
    }
    files.set("1-PDF1/zh.md", { size: 40 });
    assert.equal(await select(10), items.get(1));
    assert.equal(await c.workbenchAttachment(parent, { mode: "layout" }), items.get(2));
    files.delete("1-PDF2/zh.json");
    parent.getBestAttachment = async () => 2;
    assert.equal(await select(10), items.get(1));
  }

  function backgroundDrawPreservesBookkeepingAndDrawingChain() {
    const f = fixture(), c = controller(), blender = new f.Blender();
    const prototype = Object.getOwnPropertyDescriptors(f.win.CanvasRenderingContext2D.prototype);
    const native = blender.origDrawImage;
    let pluginCalls = 0;
    blender.origDrawImage = function(...args) { pluginCalls++; return native.apply(this, args); };
    const originalPixels = Array.from(f.image.pixels);
    const restore = c.patchReaderComparisonBlender(f.win, blender, () => true);
    assert.equal(blender.customDrawImage(f.args), "drawn");
    assert.equal(blender.hasBackgrounds, true);
    assert.equal(blender.cachedImage, undefined);
    assert.deepEqual(Array.from(blender.draws[0][0].pixels.slice(0, 3)), [46, 52, 64]);
    assert.equal(pluginCalls, 1);
    assert.equal(blender.fallbacks, 0);
    assert.equal(blender.ctx.globalAlpha, 1);
    assert.equal(blender.ctx.globalCompositeOperation, "source-over");
    assert.deepEqual(Array.from(f.image.pixels), originalPixels);
    assert.deepEqual(Object.getOwnPropertyDescriptors(f.win.CanvasRenderingContext2D.prototype), prototype);
    restore();
    assert.equal(blender.customDrawImage(f.args), "original");
  }

  function privateRenderTaskRecolorsRescaledTranslationImages() {
    const f = fixture(), c = controller(), b = new f.Blender();
    const nativeImages = [], hostImages = [];
    const nativeDraw = image => nativeImages.push(image);
    const hostDraw = new Proxy(image => hostImages.push(image), {
      get(target, property, receiver) {
        if (property === "apply") throw new Error("阅读器无法读取插件窗口的参数数组");
        return Reflect.get(target, property, receiver);
      }
    });
    const canvas = { width: 1000, height: 1000, getContext: () => b.ctx };
    Object.setPrototypeOf(b.ctx, { drawImage: nativeDraw });
    b.ctx.canvas = canvas;
    b.ctx.fillRect = () => {};
    const restore = c.patchReaderPageContext(f.win, canvas, () => true, "comparison");
    b.ctx.drawImage = hostDraw;
    f.image.getContext = () => {};
    b.ctx.drawImage(f.image, 0, 0, 2, 2.5, 100, 100, 200, 200);
    b.ctx.drawImage(f.image, 0, 0, 2, 2.5, 600, 100, 200, 200);
    assert.deepEqual(hostImages, [f.image]);
    assert.deepEqual(Array.from(nativeImages[0].pixels.slice(0, 3)), [46, 52, 64]);
    f.image.pixels.set([255, 0, 0, 255]);
    b.ctx.drawImage(f.image, 0, 0, 2, 2.5, 600, 100, 200, 200);
    assert.deepEqual(Array.from(nativeImages[1].pixels.slice(0, 3)), [255, 0, 0]);
    f.win.theme.invertImages = true;
    b.ctx.drawImage(f.image, 0, 0, 2, 2.5, 600, 100, 200, 200);
    assert.deepEqual(hostImages, [f.image, f.image]);
    assert.equal(nativeImages.length, 2);
    b.ctx.drawImage = nativeDraw;
    restore();
    assert.equal(Object.hasOwn(b.ctx, "drawImage"), false);
  }

  function rotatedComparisonPagesKeepHostRendering() {
    for (const [kind, rotation, shouldAdapt] of [
      ["comparison", 0, true], ["comparison", 180, false], ["translation", 180, true]
    ]) {
      const f = fixture(), c = controller(), b = new f.Blender();
      const canvas = { width: 1000, height: 1000, getContext: () => b.ctx };
      Object.setPrototypeOf(b.ctx, { drawImage() {} });
      b.ctx.canvas = canvas;
      const viewport = { rotation };
      const page = { viewport, _getRenderingContext: () => ({ canvas, viewport }) };
      f.win.PDFViewerApplication.pdfViewer._pages = [page];
      const dispose = c.patchReaderViewerWindow(f.win, () => true, kind);
      assert.equal(page._getRenderingContext().canvas, canvas);
      assert.equal(Object.hasOwn(b.ctx, "drawImage"), shouldAdapt);
      if (!shouldAdapt) {
        const onContinue = () => {};
        page.renderTask = { onContinue, _internalRenderTask: {}, promise: Promise.resolve() };
        f.handlers.get("pagerender")({ source: page });
        assert.strictEqual(page.renderTask.onContinue, onContinue);
      }
      dispose();
      assert.equal(Object.hasOwn(b.ctx, "drawImage"), false);
    }
  }

  function uncertainImagesAndHostModesKeepOriginalBehavior() {
    for (const change of [
      f => { f.args[1] = 12; },
      f => { f.args[3] = 100; f.args[4] = 100; },
      f => { f.win.theme = { background: "#FFFFFF", foreground: "#000000" }; },
      (f, b) => { b.forceInversion = true; },
      (f, b) => { b.ctx.globalAlpha = .5; },
      (f, b) => { b.ctx.globalCompositeOperation = "multiply"; },
      f => { f.image.pixels[3] = 128; },
      f => { f.win.theme.background = "invalid"; },
      (f, b) => { b.ctx.getTransform = () => ({ a: 0, b: 1, c: -1, d: 0, e: 1000, f: 0 }); },
      f => { f.args = [f.image, 1, 0, 1, 2, 520, 12, 468, 976]; }
    ]) {
      const f = fixture(), c = controller(), b = new f.Blender();
      change(f, b);
      c.patchReaderComparisonBlender(f.win, b, () => true);
      assert.equal(b.customDrawImage(f.args), "original");
      assert.equal(b.fallbacks, 1);
      assert.strictEqual(b.lastFallback, f.args);
      assert.equal(b.draws.length, 0);
    }
    const f = fixture(), c = controller(), b = new f.Blender();
    c.patchReaderComparisonBlender(f.win, b, () => true);
    assert.equal(b.customDrawImage([f.image, 0, 0, 2, 2, 520, 12, 468, 976]), "drawn");
    f.win.theme = { background: "#000000", foreground: "#FFFFFF" };
    b.customDrawImage(f.args);
    assert.deepEqual(Array.from(b.draws.at(-1)[0].pixels.slice(0, 3)), [0, 0, 0]);
  }

  function grayscaleFastPathPreservesEveryShadeAndAlpha() {
    for (const theme of [
      { background: "#2E3440", foreground: "#D8DEE9", bg: [46, 52, 64], fg: [216, 222, 233] },
      { background: "#F4ECD8", foreground: "#5B4636", bg: [244, 236, 216], fg: [91, 70, 54] }
    ]) {
      const f = fixture(), c = controller(), b = new f.Blender();
      f.win.theme = theme;
      c.patchReaderComparisonBlender(f.win, b, () => true);
      b.customDrawImage(f.args);
      const pixels = new Uint8ClampedArray(256 * 4);
      for (let gray = 0; gray < 256; gray++) pixels.set([gray, gray, gray, gray], gray * 4);
      const image = { width: 16, height: 16, pixels };
      assert.equal(b.customDrawImage([image, 600, 300, 200, 180]), "drawn");
      const output = b.draws.at(-1)[0].pixels;
      for (let gray = 0; gray < 256; gray++) {
        const coverage = 1 - gray / 255;
        const expected = theme.fg.map((ink, channel) => Math.round(ink * coverage + theme.bg[channel] * (1 - coverage)));
        assert.deepEqual(Array.from(output.slice(gray * 4, gray * 4 + 3)), expected);
        assert.equal(output[gray * 4 + 3], gray);
        assert.deepEqual(Array.from(pixels.slice(gray * 4, gray * 4 + 4)), [gray, gray, gray, gray]);
      }
    }
  }

  function protectedPixelBufferDoesNotDisableThemeConversion() {
    const f = fixture(), c = controller(), b = new f.Blender();
    const createElement = f.win.document.createElement;
    f.win.document.createElement = function(...args) {
      const canvas = createElement.apply(this, args);
      const context = canvas.getContext();
      const getImageData = context.getImageData;
      context.getImageData = function(...values) {
        const data = getImageData.apply(this, values);
        data.data = new Proxy(data.data, { get(target, property) {
          if (property === "buffer") throw new Error("cross-window buffer is protected");
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        } });
        return data;
      };
      canvas.getContext = () => context;
      return canvas;
    };
    c.patchReaderComparisonBlender(f.win, b, () => true);
    assert.equal(b.customDrawImage(f.args), "drawn");
    assert.equal(b.fallbacks, 0);
    assert.deepEqual(Array.from(b.draws[0][0].pixels.slice(0, 3)), [46, 52, 64]);
  }

  function pixelLoopUsesTheReaderWindowTransformer() {
    const f = fixture(), c = controller(), b = new f.Blender();
    let calls = 0;
    f.win.LitMTransReaderImageTheme = { recolor(data, ...args) {
      calls++;
      assert.deepEqual(args, [46, 52, 64, 216, 222, 233, true]);
      return imageThemeScope.LitMTransReaderImageTheme.recolor(data, ...args);
    } };
    c.patchReaderComparisonBlender(f.win, b, () => true);
    assert.equal(b.customDrawImage(f.args), "drawn");
    assert.equal(calls, 1);
    assert.deepEqual(Array.from(b.draws[0][0].pixels.slice(0, 3)), [46, 52, 64]);
    b.customDrawImage(f.args);
    assert.equal(calls, 1, "reuse an already converted image");
  }

  function otherPluginHooksSurviveCleanupAndErrors() {
    const f = fixture(), c = controller(), b = new f.Blender();
    const restore = c.patchReaderComparisonBlender(f.win, b, () => true);
    const ours = b.customDrawImage;
    const otherPlugin = function(args) { return ours.call(this, args); };
    b.customDrawImage = otherPlugin;
    restore();
    assert.strictEqual(b.customDrawImage, otherPlugin);
    assert.equal(b.customDrawImage(f.args), "original");
    assert.equal(c.patchReaderComparisonBlender(f.win, b, () => true), null);
    const broken = new f.Blender();
    let calls = 0;
    const proto = Object.getPrototypeOf(broken);
    proto.customDrawImage = () => { calls++; throw new Error("original draw error"); };
    c.patchReaderComparisonBlender(f.win, broken, () => true);
    assert.throws(() => broken.customDrawImage([f.image, 12, 12, 468, 976]), /original draw error/);
    assert.equal(calls, 1);
  }

  function figuresBlendOnlyInsideConfirmedTranslationBackground() {
    for (const theme of [
      { background: "#2E3440", foreground: "#D8DEE9", paper: [46, 52, 64], ink: [216, 222, 233] },
      { background: "#F4ECD8", foreground: "#5B4636", paper: [244, 236, 216], ink: [91, 70, 54] }
    ]) {
      const f = fixture(), c = controller(), b = new f.Blender();
      f.win.theme = theme;
      b.dark = theme.background === "#2E3440";
      const photo = { width: 2, height: 2, pixels: new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255, 255, 0, 0, 255, 230, 230, 230, 255]) };
      const local = [photo, 600, 300, 200, 180];
      const original = Array.from(photo.pixels);
      const restore = c.patchReaderComparisonBlender(f.win, b, () => true);
      assert.equal(b.customDrawImage(local), "original", "right-side position alone must never authorize image conversion");
      b.customDrawImage(f.args);
      assert.equal(b.customDrawImage(local), "drawn");
      const output = b.draws.at(-1)[0].pixels;
      assert.deepEqual(Array.from(output.slice(0, 3)), theme.paper);
      assert.deepEqual(Array.from(output.slice(4, 7)), theme.ink);
      assert.deepEqual(Array.from(output.slice(8, 11)), [255, 0, 0]);
      assert.deepEqual(Array.from(photo.pixels), original);
      assert.equal(b.customDrawImage([photo, 20, 300, 200, 180]), "original");
      assert.equal(b.customDrawImage([photo, 900, 300, 200, 180]), "original", "images crossing the confirmed region must retain native behavior");
      const count = b.draws.length;
      f.win.theme = { background: "#FFFFFF", foreground: "#000000" };
      assert.equal(b.customDrawImage(local), "original");
      assert.equal(b.draws.length, count);
      restore();
    }
  }

  function legacyVectorAttachmentsUseOnlyTopLevelTranslationForm() {
    const f = fixture(), c = controller(), b = new f.Blender(), graphics = new f.Graphics(b);
    const restore = c.patchReaderComparisonBlender(f.win, b, () => true, graphics);
    const local = [f.image, 600, 300, 200, 180];
    assert.equal(b.customDrawImage(local), "original");
    graphics[74](0, null, [12, 12, 480, 988]);
    graphics[74](0, null, [520, 12, 988, 988]);
    assert.equal(b.customDrawImage(local), "original", "a nested source figure cannot authorize translation-side image handling");
    graphics[75]();
    graphics[75]();
    graphics[74](0, null, [520, 12, 988, 988]);
    assert.equal(b.customDrawImage(local), "drawn", "a registered vector translation page requires no full-page bitmap");
    graphics[75]();
    assert.equal(b.customDrawImage(local), "original", "end of the translated form must restore normal image handling");
    restore();
    assert.equal(Object.hasOwn(graphics, 74), false);
    assert.equal(Object.hasOwn(graphics, 75), false);
    graphics.paintFormXObjectBegin = () => {};
    assert.equal(c.patchReaderComparisonBlender(f.win, b, () => true, graphics), null, "retain an existing plugin's form hooks");
  }

  function textContrastChangesOnlyOverConfirmedDarkBackground() {
    const f = fixture(), c = controller(), b = new f.Blender();
    let x = 600;
    b.ctx.getTransform = () => ({ a: 1, b: 0, c: 0, d: 1, e: x, f: 100 });
    const color = { lightness: 10 };
    const restore = c.patchReaderComparisonBlender(f.win, b, () => true);
    assert.strictEqual(b.getTextStyle(color, b.background), color, "no confirmed background, no text adjustment");
    b.ctx.getTransform = () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
    b.customDrawImage(f.args);
    b.ctx.getTransform = () => ({ a: 1, b: 0, c: 0, d: 1, e: x, f: 100 });
    assert.strictEqual(b.getTextStyle(color, b.background), b.foreground);
    const whiteFigure = { lightness: 100 };
    assert.strictEqual(b.getTextStyle(color, whiteFigure), color, "preserve text on a light figure");
    x = 20;
    assert.strictEqual(b.getTextStyle(color, b.background), color, "preserve source-side text");
    x = 600;
    assert.strictEqual(b.getTextStyle(b.foreground, b.background), b.foreground);
    b.dark = false;
    assert.strictEqual(b.getTextStyle(color, b.background), color);
    b.dark = true;
    const ours = b.getTextStyle;
    const otherPlugin = function(...args) { return ours.call(this, ...args); };
    b.getTextStyle = otherPlugin;
    restore();
    assert.strictEqual(b.getTextStyle, otherPlugin);
    assert.strictEqual(b.getTextStyle(color, b.background), color);
  }

  function onlyOpaqueFullTranslationPaperFillsAreThemed() {
    const f = fixture(), c = controller(), b = new f.Blender(), g = new f.Graphics(b);
    const restore = c.patchReaderComparisonBlender(f.win, b, () => true, g);
    const bounds = [520, 12, 988, 988], path = ["native path"];
    g[91](0, 22, path, bounds);
    assert.equal(g.fills.at(-1).style, "#ffffff", "a matching rectangle without a confirmed translated form must be untouched");
    g[74](0, null, bounds);
    assert.equal(g[91](0, 22, path, bounds), "filled");
    assert.equal(g.fills.at(-1).style, "#2E3440");
    assert.strictEqual(g.fills.at(-1).data, path);
    assert.strictEqual(g.fills.at(-1).bounds, bounds);
    assert.equal(b.ctx.fillStyle, "#ffffff", "restore the caller's style after the background fill");
    assert.equal(g.current.fillColor, "#ffffff");
    f.win.theme = { background: "#F4ECD8", foreground: "#5B4636" };
    g[91](0, 22, path, bounds);
    assert.equal(g.fills.at(-1).style, "#F4ECD8");
    g.failFill = true;
    assert.throws(() => g[91](0, 22, path, bounds), /native fill failed/);
    assert.equal(b.ctx.fillStyle, "#ffffff");
    g.failFill = false;
    const ourHook = g[91];
    const pluginHook = function(...args) { return ourHook.call(this, ...args); };
    g[91] = pluginHook;
    restore();
    assert.strictEqual(g[91], pluginHook);
    g[91](0, 22, path, bounds);
    assert.equal(g.fills.at(-1).style, "#ffffff", "a later plugin hook must keep working after disposal");
  }

  function graphPathsTransparencyAndOriginalSideKeepNativeFills() {
    for (const change of [
      (f, b, g, call) => { call[3] = [600, 200, 800, 500]; },
      (f, b, g, call) => { call[1] = 20; },
      (f, b) => { b.ctx.globalAlpha = .5; },
      (f, b) => { b.ctx.globalCompositeOperation = "multiply"; },
      (f, b, g) => { g.current.fillAlpha = .5; },
      (f, b, g) => { g.current.patternFill = true; },
      (f, b, g) => { g.current.fillColor = "#000000"; },
      (f, b, g) => { g.pendingClip = 1; },
      (f, b) => { b.ctx.fillStyle = "#eeeeee"; },
      f => { f.win.theme.background = "#ffffff"; }
    ]) {
      const f = fixture(), c = controller(), b = new f.Blender(), g = new f.Graphics(b);
      const restore = c.patchReaderComparisonBlender(f.win, b, () => true, g);
      g[74](0, null, [520, 12, 988, 988]);
      const call = [0, 22, [], [520, 12, 988, 988]];
      change(f, b, g, call);
      const previous = b.ctx.fillStyle;
      g[91](...call);
      assert.equal(g.fills.at(-1).style, previous);
      assert.equal(b.ctx.fillStyle, previous);
      restore();
    }
    const f = fixture(), c = controller(), b = new f.Blender(), g = new f.Graphics(b);
    const restore = c.patchReaderComparisonBlender(f.win, b, () => true, g);
    g[74](0, null, [12, 12, 480, 988]);
    g[91](0, 22, [], [12, 12, 480, 988]);
    assert.equal(g.fills.at(-1).style, "#ffffff");
    restore();
    assert.equal(Object.hasOwn(g, 91), false);
    const pluginHook = () => "other plugin";
    g[91] = pluginHook;
    const cleanup = c.patchReaderComparisonBlender(f.win, b, () => true, g);
    assert.strictEqual(g[91], pluginHook, "an existing path hook must not be replaced");
    cleanup();
  }

  async function renderLifecyclePreservesCallbacksAndReleasesHooks() {
    const f = fixture(), c = controller(), b = new f.Blender();
    let finish, continued = 0, originalCalls = 0;
    const original = callback => { originalCalls++; callback(); };
    const graphics = new f.Graphics(b);
    const task = { onContinue: original, promise: new Promise(resolve => { finish = resolve; }), _internalRenderTask: { gfx: graphics } };
    const dispose = c.patchReaderViewerWindow(f.win, () => true);
    const event = { source: { renderTask: task } };
    f.handlers.get("pagerender")(event);
    task.onContinue(() => continued++);
    assert.equal(continued, 1);
    assert.equal(originalCalls, 1);
    graphics[74](0, null, [520, 12, 988, 988]);
    assert.equal(b.customDrawImage(f.args), "drawn");
    finish();
    await task.promise;
    assert.strictEqual(task.onContinue, original);
    assert.equal(b.customDrawImage(f.args), "original");
    const unsupported = { onContinue: original };
    f.handlers.get("pagerender")({ source: { renderTask: unsupported } });
    assert.strictEqual(unsupported.onContinue, original);
    const detail = { ...task, onContinue: original };
    f.handlers.get("pagerender")({ source: { pageView: {}, renderTask: detail } });
    assert.strictEqual(detail.onContinue, original);
    dispose();
    assert.equal(f.handlers.size, 0);
  }

  async function pendingReaderCannotAttachAfterDisposal() {
    const c = controller();
    let resolve;
    c.generatedPDFReaderKind = () => new Promise(done => { resolve = done; });
    c.patchReaderViewerWindow = () => { throw new Error("disposed reader attached"); };
    const reader = { itemID: 2, _internalReader: { _primaryView: { _iframeWindow: {} } } };
    const pending = c.ensureReaderComparisonDarkSupport(reader);
    for (const dispose of c.readerComparisonBindings.values()) dispose();
    resolve(true);
    await pending;
    assert.equal(c.readerComparisonBindings.size, 0);
  }

  function alignScientificSentencesWithoutGuessingAfterSentenceCountChanges() {
    const script = fs.readFileSync(path.join(root, "src/sentence-highlight.js"), "utf8");
    for (const intl of [Intl, {}]) {
      const scope = { LitMTrans: {}, Intl: intl };
      vm.runInNewContext(script, scope);
      const { pairs } = scope.LitMTrans.SentenceHighlight;
      const source = "See Fig. 2 for details. The ratio was 1.5.";
      const translation = "详情见图 2。比值为 1.5。";
      const aligned = pairs(source, translation);
      assert.equal(aligned.length, 2);
      assert.equal(aligned[0].text, "See Fig. 2 for details.");
      assert.equal(translation.slice(aligned[1].start, aligned[1].end), "比值为 1.5。");
      assert.equal(pairs(source, "图 2 显示比值为 1.5。")[0].text, source);
      assert.equal(pairs(source, "比值为 1.5。详情见图 2。").length, 1);

      const regimes = "The ratio was 1.5. There are three regimes. (1) The shock accelerates. (2) The shock slows. The limit is 10%.";
      const compact = "比值为 1.5。共有三个区间：（1）激波加速。（2）激波减速。上限为 10%。";
      const merged = pairs(regimes, compact);
      assert.equal(merged.length, 4);
      assert.equal(merged[1].text, "There are three regimes. (1) The shock accelerates.");
      assert.equal(compact.slice(merged[2].start, merged[2].end), "（2）激波减速。");
      const split = pairs(compact, regimes);
      assert.equal(split.length, 4);
      assert.equal(regimes.slice(split[1].start, split[1].end), merged[1].text);
      assert.equal(pairs("First. Second. Third.", "甲。乙。").length, 1);

      const opening = "The initial pressure is 100 kPa.";
      const middle = "The shock travels downstream. Its speed increases. The particles heat up. Detonation follows.";
      const closing = "The results are presented in Section 5.";
      const original = `${opening} ${middle} ${closing}`;
      const translatedMiddle = "激波向下游传播，速度增加，颗粒升温，随后发生爆震。";
      const translated = `初始压力为100 kPa。${translatedMiddle}结果见第5节。`;
      const groups = pairs(original, translated);
      assert.deepEqual(Array.from(groups, group => original.slice(group.sourceStart, group.sourceEnd)), [opening, middle, closing]);
      assert.deepEqual(Array.from(groups, group => translated.slice(group.start, group.end)),
        ["初始压力为100 kPa。", translatedMiddle, "结果见第5节。"]);

      const multipleSource = [
        "We start at 100 kPa.", "The shock heats the gas. It reaches 300 K.", "The next stage starts at 2 ms.",
        "The gas expands. Its speed reaches 600 m/s.", "The test ends at 10 ms."
      ];
      const multipleTarget = ["初始压力100 kPa。", "冲击加热气体，温度升到300 K。", "第二阶段从2 ms开始。", "气体膨胀，速度升至600 m/s。", "测试在10 ms结束。"];
      const fullSource = multipleSource.join(" "), fullTarget = multipleTarget.join("");
      for (const [left, right, leftGroups, rightGroups] of [
        [fullSource, fullTarget, multipleSource, multipleTarget],
        [fullTarget, fullSource, multipleTarget, multipleSource]
      ]) {
        const alignedGroups = pairs(left, right);
        assert.deepEqual(Array.from(alignedGroups, group => group.text), leftGroups);
        assert.deepEqual(Array.from(alignedGroups, group => right.slice(group.start, group.end)), rightGroups);
      }

      const ambiguousSource = ["Start at 100 kPa.", "Alpha is 110. Gamma grows. Theta is 120.", "End at 200 kPa."];
      const ambiguousTarget = ["初值100 kPa。", "甲值为110。乙值为120。", "终值200 kPa。"];
      const ambiguousText = ambiguousTarget.join("");
      const partial = pairs(ambiguousSource.join(" "), ambiguousText);
      assert.deepEqual(Array.from(partial, group => group.text), ambiguousSource);
      assert.deepEqual(Array.from(partial, group => ambiguousText.slice(group.start, group.end)), ambiguousTarget);
    }
  }

  function detailsTakePrecedenceOverSentenceHighlighting() {
    const { document, Event } = require("linkedom").parseHTML(`
      <div id="translation-layout">
        <div class="layout-page-wrap" data-page="1"><div class="layout-page">
          <div class="layout-table-translation-host" data-sentence-highlight-excluded><table><tr><td>1630</td></tr></table></div>
          <div class="layout-formula-target" data-sentence-highlight-excluded><span>x</span></div>
          <p class="layout-caption">表 1</p>
        </div></div>
      </div>`);
    const ast = ts.createSourceFile("workbench.js", fs.readFileSync(path.join(root, "src/workbench.js"), "utf8"), ts.ScriptTarget.Latest, true);
    const wanted = new Set(["bindLayoutInteractions", "layoutFormulaTarget", "highlightSentenceFromPDF", "layoutSourceCandidates", "sentenceSourceBox"]);
    const functions = [];
    ts.forEachChild(ast.statements[0], function visit(node) {
      if (ts.isFunctionDeclaration(node) && wanted.has(node.name?.text)) functions.push(node.getText(ast));
      ts.forEachChild(node, visit);
    });
    const events = [];
    const scope = {
      document, state: { settings: {} }, sentenceHighlightEnabled: true,
      clearSentenceHighlight: () => events.push("clear"),
      openLayoutTableViewer: () => events.push("table"), openLayoutFormulaViewer: () => events.push("formula"),
      highlightSentenceFromTranslation: () => { events.push("highlight"); return true; },
      readerPaneForTarget: () => document.getElementById("translation-layout"),
      els: { "translation-layout": document.getElementById("translation-layout") },
      layoutPageSourceSize: () => ({ width: 100, height: 100 }),
      SentenceHighlight: { contains: ([x1, y1, x2, y2], { x, y }) => x1 <= x && x <= x2 && y1 <= y && y <= y2 }
    };
    vm.runInNewContext(functions.join("\n") + "\nbindLayoutInteractions();", scope);
    const click = selector => document.querySelector(selector).dispatchEvent(Object.assign(new Event("click", { bubbles: true }), { button: 0, detail: 1 }));
    click("td");
    click(".layout-formula-target span");
    click(".layout-caption");
    assert.deepEqual(events, ["clear", "table", "clear", "formula", "highlight"]);

    document.querySelector(".layout-table-translation-host").litmtransSentenceExcludedBox = [10, 10, 30, 20];
    document.querySelector(".layout-formula-target").litmtransSentenceExcludedBox = [10, 30, 30, 40];
    events.length = 0;
    scope.highlightSentenceFromPDF(1, { x: .2, y: .15 });
    scope.highlightSentenceFromPDF(1, { x: .2, y: .35 });
    assert.deepEqual(events, ["clear", "clear"]);
  }

  function sentenceMarksFollowPaperThemesAndLineGeometry() {
    const { document } = require("linkedom").parseHTML("<div id='page'></div>");
    const scope = { LitMTrans: {} };
    vm.runInNewContext(fs.readFileSync(path.join(root, "src/sentence-highlight.js"), "utf8"), scope);
    const { paint, retheme } = scope.LitMTrans.SentenceHighlight;
    const page = document.getElementById("page");
    Object.defineProperties(page, { clientHeight: { value: 800 }, clientWidth: { value: 600 } });
    const themes = [
      { background: "#ffffff", foreground: "#121212" },
      { background: "#2e3440", foreground: "#d8dee9" },
      { background: "#000", foreground: "#fff" },
      { background: "#eceff4", foreground: "#3b4252" },
      { background: "#f4ecd8", foreground: "#5b4636" },
      { background: "#26231c", foreground: "#f5daa8" },
      { background: "#548c85", foreground: "#222222" }
    ];
    const rects = [[.10, .1, .25, .12], [.252, .101, .39, .119], [.10, .123, .32, .143]];
    paint(page, rects, { layer: "paper", theme: themes[0] });
    const overlay = page.firstElementChild;
    assert.equal(overlay.childElementCount, 2);
    assert.equal(overlay.style.zIndex, "2");
    const colors = themes.map(theme => {
      retheme(document, theme);
      assert.equal(page.firstElementChild, overlay);
      return overlay.style.getPropertyValue("--sentence-mark-color");
    });
    assert.equal(new Set(colors).size, themes.length);
    assert.notEqual(colors.at(-1), "rgb(84,140,133)", "自定义纸面接近标记色时仍应可见");

    paint(page, rects, { region: true, theme: themes[2] });
    assert.equal(page.firstElementChild.dataset.highlightScope, "region");
    assert.equal(page.firstElementChild.childElementCount, 2);
    assert.equal(page.firstElementChild.style.mixBlendMode, "screen");
    assert.notEqual(page.firstElementChild.firstElementChild.style.width, "3px");
    assert(page.firstElementChild.firstElementChild.style.width.endsWith("%"), "整段回退应与普通句子一样高亮文本行而非左侧竖线");

    paint(page, [[.1, .2, .9, .3]], { region: true, boxFallback: true, theme: themes[0] });
    assert.equal(page.firstElementChild.childElementCount, 1);
    assert(Math.abs(Number.parseFloat(page.firstElementChild.firstElementChild.style.top) - 20) < 1e-6);
    assert(Math.abs(Number.parseFloat(page.firstElementChild.firstElementChild.style.height) - 10) < 1e-6);

    paint(page, rects, { layer: "paper", theme: themes[0] });
    const translationLine = page.firstElementChild.firstElementChild;
    const translationTop = Number.parseFloat(translationLine.style.top);
    const translationHeight = Number.parseFloat(translationLine.style.height);
    assert(translationTop < 10.1 && translationTop + translationHeight < 11.8, "译文亮块应轻微上移");
    paint(page, rects, { theme: themes[0] });
    const [pdfLine, nextPDFLine] = page.firstElementChild.children;
    const pdfTop = Number.parseFloat(pdfLine.style.top);
    const pdfHeight = Number.parseFloat(pdfLine.style.height);
    assert(pdfHeight > translationHeight);
    assert(pdfTop > 10 && pdfTop < 10.3, "PDF亮块应减小下移幅度");
    assert(pdfTop + pdfHeight > 12 && pdfTop + pdfHeight < 12.4, "PDF亮块下缘应保留少量补偿");
    assert(pdfTop + pdfHeight < Number.parseFloat(nextPDFLine.style.top), "相邻行仍应分别高亮");
    assert.equal(page.firstElementChild.style.getPropertyValue("--sentence-mark-color"), "rgb(207,223,221)");

    paint(page, rects, { theme: themes[1] });
    assert.equal(page.firstElementChild.style.mixBlendMode, "screen");
    retheme(document, themes[4]);
    assert.equal(page.firstElementChild.style.mixBlendMode, "multiply");
  }

  function pdfHighlightsMatchEnglishSpellingVariantsWithinTheBlock() {
    const { document } = require("linkedom").parseHTML("<div id='layer'>We sought to characterise the expression patterns of CXCR4, SDF-1 and CXCR7 at different stages of pituitary gland development.</div>");
    const layer = document.getElementById("layer");
    document.createRange = () => ({
      setStart(node, offset) { assert.equal(node, layer.firstChild); assert.equal(offset, 0); },
      setEnd(node, offset) { assert.equal(node, layer.firstChild); assert.equal(offset, node.textContent.length - 1); },
      getClientRects() {
        return [
          { left: 90, top: 40, right: 160, bottom: 50, width: 70, height: 10 },
          { left: 20, top: 54, right: 110, bottom: 64, width: 90, height: 10 }
        ];
      }
    });
    const scope = { LitMTrans: {} };
    vm.runInNewContext(fs.readFileSync(path.join(root, "src/sentence-highlight.js"), "utf8"), scope);
    const { pdfTextIndex, pdfMatches } = scope.LitMTrans.SentenceHighlight;
    const index = pdfTextIndex(layer);
    const cachedSentence = layer.textContent.replace("characterise", "characterize");
    const pageBox = { left: 0, top: 0, width: 200, height: 200 };
    assert.equal(pdfMatches(index, cachedSentence, [.05, .17, .9, .4], pageBox)[0].length, 2);
    assert.equal(pdfMatches(index, cachedSentence, [.5, .5, .9, .9], pageBox).length, 0);
    assert.equal(pdfMatches(index, cachedSentence.replace("CXCR7", "CXCR8"), [.05, .17, .9, .4], pageBox).length, 0);

    layer.textContent = "The HESX1 cells [1, 2] contribute to normal gland development in mice.";
    const nativeIndex = pdfTextIndex(layer);
    const nativeQuery = "The HESX[v3] cells contribute to normal gland development in mice.";
    assert.equal(pdfMatches(nativeIndex, nativeQuery, null, pageBox, true)[0].length, 2);
    assert.equal(pdfMatches(nativeIndex, nativeQuery, null, pageBox).length, 0);
    assert.equal(pdfMatches(nativeIndex, nativeQuery.replace("gland", "lung"), null, pageBox, true).length, 0);
    const contentIndex = scope.LitMTrans.SentenceHighlight.pdfContentIndex([
      { str: layer.textContent, transform: [1, 0, 0, 1, 10, 50], width: 80, height: 8 }
    ], { width: 100, height: 100, scale: 1, convertToViewportPoint: (x, y) => [x, y] });
    assert.equal(pdfMatches(contentIndex, nativeQuery, null, pageBox, true)[0][0][0], .1);

    const pdfLines = [
      "The first sentence. The second sentence. Detailed understanding of the",
      "reaction mechanism and kinetics of aluminum",
      "reaction may enable design of explosives with",
      "higher aluminum content, resulting in signiﬁcantly",
      "improved energy release without blast perfor-",
      "mance degradation.",
      "The next paragraph starts here."
    ];
    const linesIndex = scope.LitMTrans.SentenceHighlight.pdfContentIndex(pdfLines.map((str, i) => ({
      str, hasEOL: true, transform: [1, 0, 0, 1, 10, 20 + i * 8], width: str.length, height: 6
    })), { width: 100, height: 100, scale: 1, convertToViewportPoint: (x, y) => [x, y] }, true);
    const paragraphBox = [.1, .1, .85, .65];
    const cachedParagraph = pdfLines.slice(0, -1).join(" ").replace("signiﬁcantly", "much more")
      .replace("may enable design", "helps design");
    const translation = "第一句。第二句。最后一句。";
    const aligned = scope.LitMTrans.SentenceHighlight.pairs(cachedParagraph, translation);
    assert.equal(aligned.length, 3);
    const candidates = aligned.map(({ text }) => ({ text, box: paragraphBox }));
    const { pdfParagraphMatches } = scope.LitMTrans.SentenceHighlight;
    const sentenceRects = pdfParagraphMatches(linesIndex, candidates, pageBox).map(matches => matches[0]);
    assert.deepEqual(Array.from(sentenceRects, rects => rects?.length), [1, 1, 6]);
    const lastSentence = sentenceRects[2];
    assert(lastSentence[0][0] > sentenceRects[1][0][2]);
    assert(lastSentence.at(-1)[2] < .3);
    const missingSecond = { ...candidates[1], text: "Another sentence." };
    const changed = pdfParagraphMatches(linesIndex, [candidates[0], missingSecond, candidates[2]], pageBox);
    assert.deepEqual(changed.map(matches => matches[0]), sentenceRects);
    const unequal = pdfParagraphMatches(linesIndex, [candidates[0], missingSecond, missingSecond, candidates[2]], pageBox);
    assert.deepEqual(Array.from(unequal, matches => matches.length), [1, 0, 0, 1]);
    const unrelated = pdfParagraphMatches(linesIndex, [candidates[0], missingSecond, missingSecond, missingSecond], pageBox);
    assert.deepEqual(Array.from(unrelated, matches => matches.length), [1, 0, 0, 0]);

    // 截图 1 场景：段落句数不等且含连字缺字母时，仍能通过框内模糊对齐命中对应原文句。
    const cavitationLines = [
      "The values of the corresponding coeﬃcients are listed in Table 2.",
      "For the cavitation in water, the Mie-Gruneisen equation of state should be combined with a cavitation model.",
      "Because the cavitation dynamics is not the focus in the present study, only a simple cut-oﬀmodel [57] is applied to describe the cavitation of water, i.e. Eq. (15)."
    ];
    const cavitationIndex = scope.LitMTrans.SentenceHighlight.pdfContentIndex(cavitationLines.map((str, i) => ({
      str, hasEOL: true, transform: [1, 0, 0, 1, 10, 20 + i * 10], width: 70, height: 6
    })), { width: 100, height: 100, scale: 1, convertToViewportPoint: (x, y) => [x, y] }, true);
    const cavitationMatches = pdfParagraphMatches(cavitationIndex, [
      { text: "The values of the corresponding coeficients are listed in Table 2.", box: paragraphBox },
      { text: "Extra split sentence fragment from broken OCR.", box: paragraphBox },
      { text: "Because the cavitation dynamics is not the focus in the present study, only a simple cut-of model [57] is applied to describe the cavitation of water, i.e. Eq. (15).", box: paragraphBox },
      { text: "Another broken OCR fragment.", box: paragraphBox }
    ], pageBox);
    assert.deepEqual(Array.from(cavitationMatches, hits => hits.length), [1, 0, 1, 0]);

    // 截图 2 场景：单句含行内公式符号 OCR 差异（ν vs v）仍可直接命中，且 pdfBoxRects 可提取框内文本行。
    const vaporIndex = scope.LitMTrans.SentenceHighlight.pdfContentIndex([
      { str: "where Pv is saturated vapor pressure which is 2300 Pa in this paper.", hasEOL: true, transform: [1, 0, 0, 1, 10, 30], width: 70, height: 6 }
    ], { width: 100, height: 100, scale: 1, convertToViewportPoint: (x, y) => [x, y] }, true);
    assert.equal(pdfMatches(vaporIndex, "where Pν is saturated vapor pressure which is 2300 Pa in this paper.", paragraphBox, pageBox).length, 1);
    assert.equal(scope.LitMTrans.SentenceHighlight.pdfBoxRects(vaporIndex, paragraphBox, pageBox).length, 1);

    // 消歧保护：同段存在两句高度相似句子时，不应猜测并误亮其中一句。
    const ambiguousIndex = scope.LitMTrans.SentenceHighlight.pdfContentIndex([
      { str: "The peak pressure measured at gauge A is close to the theoretical estimate in case X.", hasEOL: true, transform: [1, 0, 0, 1, 10, 20], width: 70, height: 6 },
      { str: "The peak pressure measured at gauge B is close to the theoretical estimate in case X.", hasEOL: true, transform: [1, 0, 0, 1, 10, 32], width: 70, height: 6 }
    ], { width: 100, height: 100, scale: 1, convertToViewportPoint: (x, y) => [x, y] }, true);
    assert.equal(pdfMatches(ambiguousIndex, "The peak pressure measured at gauge C is close to the theoretical estimate in case X.", paragraphBox, pageBox).length, 0);

    // 空白文本节点不应通过 parentElement.getBoundingClientRect() 污染 pdfBoxRects。
    const wsLayer = document.createElement("div");
    wsLayer.innerHTML = "\n  <span>Line inside box.</span>\n";
    wsLayer.getBoundingClientRect = () => ({ left: 0, top: 0, right: 200, bottom: 200, width: 200, height: 200 });
    wsLayer.querySelector("span").getBoundingClientRect = () => ({ left: 20, top: 40, right: 120, bottom: 50, width: 100, height: 10 });
    const wsRects = scope.LitMTrans.SentenceHighlight.pdfBoxRects(pdfTextIndex(wsLayer), [.05, .15, .9, .6], pageBox);
    assert.equal(wsRects.length, 1);
    assert.deepEqual(wsRects[0], [.1, .2, .6, .25]);

    // 原生模式中文句同时含槽位符与轻微差异时，以及字符数 < 8 但权重足够的中文短句，均可通过框内模糊对齐命中。
    const zhLongIndex = scope.LitMTrans.SentenceHighlight.pdfContentIndex([
      { str: "根据公式计算，其中 P_v 为饱和蒸汽压，本文取2300 Pa。", hasEOL: true, transform: [1, 0, 0, 1, 10, 42], width: 70, height: 6 }
    ], { width: 100, height: 100, scale: 1, convertToViewportPoint: (x, y) => [x, y] }, true);
    assert.equal(pdfMatches(zhLongIndex, "根据公式计算，其中 [v1] 为饱合蒸汽压，本文取2300 Pa。", paragraphBox, pageBox, true).length, 1);
    const zhShortIndex = scope.LitMTrans.SentenceHighlight.pdfContentIndex([
      { str: "水下爆炸空化模拟。", hasEOL: true, transform: [1, 0, 0, 1, 10, 30], width: 70, height: 6 }
    ], { width: 100, height: 100, scale: 1, convertToViewportPoint: (x, y) => [x, y] }, true);
    assert.equal(pdfMatches(zhShortIndex, "水下爆炸空化模。", paragraphBox, pageBox, true).length, 1);

    const abstract = [
      "Early time measurements show that this reaction changes rapidly during the experiment.",
      "Particle size effects are negligible over the measured range under these conditions.",
      "The final results were recorded for comparison."
    ];
    const abstractLayer = document.createElement("div");
    abstractLayer.innerHTML = abstract.map(text => `<span>${text}</span>`).join("<br>");
    Array.from(abstractLayer.children).filter(node => node.matches("span")).forEach((node, i) => {
      const top = 35 + i * 15;
      node.getBoundingClientRect = () => ({ left: 20, right: 140, top, bottom: top + 10, width: 120, height: 10 });
    });
    document.createRange = () => ({
      setStart(node, offset) { assert.equal(offset, 0); this.node = node; },
      setEnd(node, offset) { assert.equal(node, this.node); assert.equal(offset, node.length); },
      getClientRects() { return [this.node.parentElement.getBoundingClientRect()]; }
    });
    const abstractIndex = pdfTextIndex(abstractLayer);
    const imperfect = [abstract[0].replace("this", "thi").replace("during", "durin"),
      abstract[1].replace("effects", "efect"), abstract[2]].map(text => ({ text, box: paragraphBox }));
    const recovered = pdfParagraphMatches(abstractIndex, imperfect, pageBox);
    assert.deepEqual(Array.from(recovered, hits => hits.length), [1, 1, 1]);
    assert(recovered[0][0][0][1] < recovered[1][0][0][1]);
    const reworded = ["Initial measurements reflect the reaction rate.", "Size had little impact.", "Results were compared."]
      .map(text => ({ text, box: paragraphBox }));
    assert.deepEqual(pdfParagraphMatches(abstractIndex, reworded, pageBox), recovered);

    const references = scope.LitMTrans.SentenceHighlight.pdfReferences("See Fig. 3A, Table 1 and Eq. (2). 见图5、表１、式（2.1）和S1 Fig.");
    assert.deepEqual(Array.from(references, item => `${item.kind}:${item.number}`),
      ["figure:3", "table:1", "equation:2", "figure:5", "table:1", "equation:2.1", "figure:S1"]);
    const { pdfBibliography, pdfReferenceLinks } = scope.LitMTrans.SentenceHighlight;
    const entries = pdfBibliography([{ blocks: [
      { type: "ref_text", text: "[1] Lee E L 1980 Phys. Fluids [2] Solovev V S 2000" },
      { type: "ref_text", text: "Combust. Explo. Shock [3] Holian B L 2002" }
    ] }]);
    assert.equal(entries.get("2"), "[2] Solovev V S 2000 Combust. Explo. Shock");
    assert.equal(pdfBibliography([{ blocks: [
      { type: "title", text: "References" },
      { type: "text", text: "1. First Author 2001. 2. Second Author 2002." },
      { type: "title", text: "Appendix" },
      { type: "text", text: "3. Appendix text" }
    ] }]).get("2"), "2. Second Author 2002.");
    const text = " See [1, 2–3] and 【１１】.";
    assert.deepEqual(Array.from(pdfReferenceLinks(text), item => [text.slice(item.start, item.end), item.numbers.join(",")]),
      [["1", "1"], ["2–3", "2,3"], ["１１", "11"]]);
  }

  function sentenceAlignmentSkipsCitationSuperscriptsAndLegacyPDFPunctuation() {
    const { document } = require("linkedom").parseHTML(`<div id="source">Water has several phases.<sup>1,2</sup> See Eq. ~2! for details. The plate is poly~methylmethacrylate! ~PMMA!. The curve rises.</div>
      <div id="target">水有几种相态。<sup>1,2</sup> 详见式(2)。板材为聚甲基丙烯酸甲酯（PMMA）。曲线上升。</div>`);
    const scope = { LitMTrans: {} };
    vm.runInNewContext(fs.readFileSync(path.join(root, "src/sentence-highlight.js"), "utf8"), scope);
    const { pairs, textOffsets } = scope.LitMTrans.SentenceHighlight;
    const source = textOffsets(document.getElementById("source"), "", true);
    const target = textOffsets(document.getElementById("target"), "", true);
    assert.equal(source.text.length, source.sentenceText.length);
    assert.equal(target.text.length, target.sentenceText.length);
    const aligned = pairs(source.sentenceText, target.sentenceText);
    assert.equal(aligned.length, 4);
    assert.equal(aligned[0].text, "Water has several phases.");
    assert.equal(source.text.slice(aligned[1].sourceStart, aligned[1].sourceEnd), "See Eq. ~2! for details.");
    assert.equal(target.text.slice(aligned[1].start, aligned[1].end), "详见式(2)。");
    assert.match(aligned[2].text, /~PMMA!\.$/);
    assert.equal(aligned[3].text, "The curve rises.");
  }

  function citationLabelsDoNotOverrideScientificNumbers() {
    const { document } = require("linkedom").parseHTML(`
      <div id="source">The product was tested at 10 GPa <sup data-layout-citation="1">3</sup>. Smith (2020) reported a value of 5.</div>
      <div id="target">产物在 10 GPa 下测量。Smith 报告数值为 5（Smith，2020） [<a data-layout-reference-target="litmtrans-reference-translation-3">3</a>]。</div>
      <div id="technical">Read array[3] and Eq. [3]. It covers 1 m<sup>2</sup>. We use a <a data-layout-reference-target="litmtrans-equation-translation-2020">(2020)</a> setting.</div>`);
    const scope = { LitMTrans: {} };
    vm.runInNewContext(fs.readFileSync(path.join(root, "src/sentence-highlight.js"), "utf8"), scope);
    const { pairs, textOffsets } = scope.LitMTrans.SentenceHighlight;
    const references = { numbers: new Map([[3, "ref-3"]]), authorYears: new Map([["Smith:2020", "smith"]]) };
    const read = id => textOffsets(document.getElementById(id), "", true, references);
    const source = read("source"), target = read("target"), technical = read("technical");
    assert.equal(source.text.length, source.sentenceText.length);
    assert.equal(target.text.length, target.sentenceText.length);
    assert.match(source.sentenceText, /10 GPa\s+\. Smith\s+reported/);
    assert.doesNotMatch(target.sentenceText, /2020|\[3\]/);
    assert.match(target.sentenceText, /Smith 报告数值为 5/);
    assert.equal(technical.sentenceText, technical.text);
    assert.equal(pairs(source.sentenceText, target.sentenceText).length, 2);
    assert.equal(pairs(source.sentenceText, target.sentenceText.replace("10 GPa", "5 GPa").replace("数值为 5", "数值为 10"))[0].region, true);

    const raw = document.createElement("div");
    raw.textContent = "Known cites [3] and 【3】. Unresolved [42] and mixed [3, 42].";
    const unlinked = textOffsets(raw, "", true, references).sentenceText;
    assert.match(unlinked, /Known cites\s+and\s+\./);
    assert.match(unlinked, /\[42\] and mixed \[3, 42\]/);
    assert.equal(pairs("See https://example.test/resource?step=1. We measured 1.5 GPa.", "见链接。测得 1.5 GPa。").length, 2);
  }

  function nativePDFHighlightsMatchCidEntitiesAndShortFormulaSentences() {
    const scope = { LitMTrans: {}, Intl };
    vm.runInNewContext(fs.readFileSync(path.join(root, "src/sentence-highlight.js"), "utf8"), scope);
    const SH = scope.LitMTrans.SentenceHighlight;
    const pageBox = { left: 0, top: 0, width: 500, height: 700 };
    const mkIndex = lines => SH.pdfContentIndex(lines.map((str, i) => ({
      str, hasEOL: true, transform: [1, 0, 0, 1, 50, 100 + i * 20], width: 350, height: 12
    })), { width: 500, height: 700, scale: 1, convertToViewportPoint: (x, y) => [x, y] }, true);

    // 1. 含 (cid:N) 的原文段落（如积分号/撇号）应能直接命中原文 PDF，且不污染数字锚点。
    const sourceText = "where v · u is the inner product. Here, H = (cid:8) PbPa ρ−1 dp is the enthalpy difference at the bubble surface.";
    const translatedText = "其中 [v1] 为内积。这里，H [v2] P [v3] P dp 是气泡表面的焓差。";
    const aligned = SH.pairs(SH.nativeSentenceText(sourceText), SH.nativeSentenceText(translatedText));
    assert.equal(aligned.length, 2);
    const srcIdx = mkIndex([
      "where v · u is the inner product. Here, H = PbPa ρ−1 dp",
      "is the enthalpy difference at the bubble surface."
    ]);
    const box = [.08, .10, .85, .22];
    const secondSrc = sourceText.slice(aligned[1].sourceStart, aligned[1].sourceEnd).trim();
    assert.equal(SH.pdfMatches(srcIdx, secondSrc, box, pageBox, true).length, 1);

    // 2. 历史缓存译文含 HTML 实体（如 &amp;）与短中文公式句（<12 字符但含中文）均应命中译文 PDF。
    const trIdx = mkIndex([
      "根据 Fujikawa & Akamatsu (1980)，其中 h 是传热系数。",
      "令 F(t) = f(t − R/C)。"
    ]);
    assert.equal(SH.pdfMatches(trIdx, "根据 Fujikawa &amp; Akamatsu (1980)，其中 [v1] 是传热系数。", box, pageBox, true).length, 1);
    assert.equal(SH.pdfMatches(trIdx, "其中 [v1] 是传热系数。", null, pageBox, true).length, 1);
    assert.equal(SH.pdfMatches(trIdx, "令 F [v1] t [v2] f [v3] t [v4] R [v5] C [v6] 。", box, pageBox, true).length, 1);

    // 3. 多句段落通过 pdfParagraphMatches(..., true) 同时支持原生槽位与剩余句恢复。
    const paraIdx = mkIndex([
      "First sentence stays exact.",
      "Second sentence has Sˇimon et al. (2013) with unusual glyph order."
    ]);
    const paraMatches = SH.pdfParagraphMatches(paraIdx, [
      { text: "First sentence stays exact.", box },
      { text: "Second sentence has ˇSimon et al. (2013) with unusual glyph order.", box }
    ], pageBox, true);
    assert.deepEqual(paraMatches.map(hits => hits.length), [1, 1]);
  }

  return { onlyRegisteredComparisonReadersAreAttached, parentUsesCachedSourceAcrossCollections, backgroundDrawPreservesBookkeepingAndDrawingChain,
    privateRenderTaskRecolorsRescaledTranslationImages,
    rotatedComparisonPagesKeepHostRendering,
    uncertainImagesAndHostModesKeepOriginalBehavior, grayscaleFastPathPreservesEveryShadeAndAlpha,
    protectedPixelBufferDoesNotDisableThemeConversion, pixelLoopUsesTheReaderWindowTransformer,
    otherPluginHooksSurviveCleanupAndErrors,
    figuresBlendOnlyInsideConfirmedTranslationBackground,
    legacyVectorAttachmentsUseOnlyTopLevelTranslationForm,
    textContrastChangesOnlyOverConfirmedDarkBackground,
    onlyOpaqueFullTranslationPaperFillsAreThemed, graphPathsTransparencyAndOriginalSideKeepNativeFills,
    renderLifecyclePreservesCallbacksAndReleasesHooks, pendingReaderCannotAttachAfterDisposal,
    alignScientificSentencesWithoutGuessingAfterSentenceCountChanges, detailsTakePrecedenceOverSentenceHighlighting,
    sentenceMarksFollowPaperThemesAndLineGeometry, pdfHighlightsMatchEnglishSpellingVariantsWithinTheBlock,
    sentenceAlignmentSkipsCitationSuperscriptsAndLegacyPDFPunctuation, citationLabelsDoNotOverrideScientificNumbers,
    nativePDFHighlightsMatchCidEntitiesAndShortFormulaSentences };
};
