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

function testStackedSourceTextLineEvidence() {
  const source = fs.readFileSync(path.join(root, 'src/workbench.js'), 'utf8');
  const helper = source.slice(source.indexOf('  function hasStackedSourceTextLines('), source.indexOf('  function buildFlowStreamNode('));
  const detect = vm.runInNewContext(`${helper}\nhasStackedSourceTextLines`, { Layout: LayoutHelpers });
  // 此文献第一页三段、第二页窄栏两行的原始坐标。
  const cases = [
    [[38, 299, 544, 338], [[69.966, 300.694, 541.788, 310.821], [41.86, 313.937, 540.592, 322.506], [42.458, 327.18, 269.698, 334.97]]],
    [[38, 348, 544, 386], [[70.564, 350.55, 541.19, 359.119], [41.86, 363.014, 541.788, 370.804], [41.86, 375.478, 174.018, 384.826]]],
    [[38, 509, 544, 535], [[69.368, 509.466, 541.788, 520.372], [40.066, 522.709, 541.19, 532.836]]],
    [[44, 561, 312, 586], [[74.375, 562.6, 309.995, 572.688], [45.815, 575.016, 309.995, 585.104]]]
  ];
  const stream = bbox => ({ bbox, debugRole: 'text', styleKind: 'text', items: [{ type: 'text', originalLineCount: 1 }] });
  const page = ocrBoxes => ({ restoration: { ocrBoxes } });
  for (const [bbox, boxes] of cases) {
    const s = stream(bbox), p = page(boxes);
    const before = JSON.stringify({ s, p });
    assert(detect(s, p), 'stacked source lines must correct the paragraph-as-one-line presentation');
    assert.equal(JSON.stringify({ s, p }), before, 'cached model and geometry must remain unchanged');
  }
  const box = [40, 100, 540, 140];
  const positive = page([[45, 102, 535, 112], [45, 125, 535, 135]]);
  assert(detect(stream([36, 198, 281, 217]), page([[38, 198, 280, 208], [39, 208, 280, 217]])), "相接的 OCR 行框应识别为两行");
  for (const boxes of [
    [], [box], [[45, 102, 535, 112]],
    [[45, 102, 240, 112], [250, 102, 535, 112]],
    [[45, 102, 535, 112], [45, 142, 535, 152]],
    [[45, 102, 535, 112], [NaN, 125, 535, 135]]
  ]) assert.equal(detect(stream(box), page(boxes)), false, 'ambiguous, neighboring, fragmented or invalid boxes must retain the existing path');
  for (const change of [
    s => { s.debugRole = 'merged_body'; }, s => { s.styleKind = 'body_text'; },
    s => { s.refsOnly = true; }, s => { s.bodyInherited = true; }, s => { s.textRegion = 'abstract'; },
    s => { s.items[0].type = 'title'; }, s => { s.items[0].type = 'image_caption'; },
    s => { s.items[0].fromList = true; }, s => { s.items[0].symbolGlossary = true; },
    s => { s.items.push({ type: 'text' }); }
  ]) {
    const s = stream(box); change(s);
    assert.equal(detect(s, positive), false, 'other layout roles must retain the existing path');
  }
  assert.equal(detect(stream(box), {}), false, 'old models without OCR boxes must remain usable');
}

async function testLayout() {
  const documentID = "1-ABC";
  const payload = {
    pdf_info: [{
      page_size: [600, 800],
      preproc_blocks: [
        { type: "title", bbox: [50, 40, 550, 90], lines: [{ spans: [{ type: "text", content: "Source title" }] }] },
        { type: "text", bbox: [50, 120, 550, 220], lines: [{ spans: [
          { type: "text", content: "Body " },
          { type: "equation_inline", content: "x+y" },
          { type: "text", content: "." }
        ] }] },
        { type: "interline_equation", bbox: [180, 225, 420, 255], image_path: "images/equation.png", lines: [{ spans: [{ type: "text", content: "\\\\[E = mc^2 \\\\tag{1}\\\\]" }] }] },
        {
          type: "image", bbox: [100, 260, 500, 520], image_path: "images/figure.png", lines: [],
          blocks: [{
            type: "image_footnote", bbox: [348, 521, 559, 545],
            lines: [{ spans: [{ type: "text", content: "Open Access This article is licensed." }] }]
          }]
        }
      ],
      discarded_blocks: [
        { type: "header", bbox: [50, 12, 250, 28], lines: [{ spans: [{ type: "text", content: "Journal header" }] }] },
        { type: "footer", bbox: [50, 760, 300, 776], lines: [{ spans: [{ type: "text", content: "Journal footer 4/18" }] }] },
        { type: "footer", bbox: [580, 200, 590, 500], lines: [{ spans: [{ type: "text", content: "Side label" }] }] },
        { type: "aside_text", bbox: [580, 300, 590, 500], lines: [{ spans: [{ type: "text", content: "Watermark" }] }] }
      ]
    }]
  };
  const files = new Map([
    ["/data/1-ABC/layout.json", payload],
    ["/data/1-ABC/asset-map.json", { "images/figure.png": "assets/figure.png" }]
  ]);
  const storage = {
    path: (...parts) => path.posix.join("/data", ...parts),
    async readJSON(file, fallback) {
      const value = files.get(file);
      // Storage deserializes JSON on every read. Keep the fixture faithful so
      // layout-model normalization cannot mutate its persisted source.
      return value === undefined ? fallback : JSON.parse(JSON.stringify(value));
    },
    async writeJSON(file, value) {
      files.set(file, value);
    },
    async readText(file) { return file.endsWith("layout.json") ? JSON.stringify(payload) : ""; },
    resourceURL(id, relative) { return `resource://litmtrans-data/${id}/${relative}`; }
  };
  const llm = { getSettings: () => ({ targetLanguage: "简体中文" }) };
  const service = new LayoutTranslationService(storage, llm);
  const revision = {
    sourceFingerprint: U.hashString(JSON.stringify(payload)),
    assetMapHash: U.hashString(JSON.stringify(files.get("/data/1-ABC/asset-map.json")))
  };
  const translations = {
    p001_b0001: "译文标题",
    p001_b0002: "正文 \\(x+y\\)。",
    p001_c0003: "开放获取：本文采用知识共享许可。"
  };
  const model = await service.buildModel(documentID, translations, null, revision);
  assert(files.has("/data/1-ABC/compiled-model.json"), "compiled model must be saved to disk cache");
  let rawReadCount = 0;
  const originalReadText = storage.readText;
  storage.readText = async file => {
    if (file.endsWith("layout.json")) rawReadCount++;
    return originalReadText(file);
  };
  const cachedModel = await service.buildModel(documentID, translations, null, revision);
  assert.equal(rawReadCount, 0, "buildModel on cache hit must bypass raw layout.json reading");
  assert.equal(cachedModel.pages.length, 1);
  assert.equal(cachedModel.pages[0].blocks[0].translatedText, "译文标题");
  await service.buildModel(documentID, translations, null, { ...revision, sourceFingerprint: "changed-layout-fingerprint" });
  assert.equal(rawReadCount, 1, "a compiled model must not be reused when the current layout fingerprint differs");
  rawReadCount = 0;
  const persistedRevision = await service.ensureRevision(documentID);
  assert.equal(rawReadCount, 1, "legacy layout caches must create a durable revision manifest once");
  assert.equal(persistedRevision.sourceFingerprint, revision.sourceFingerprint);
  rawReadCount = 0;
  const reusedRevision = await service.ensureRevision(documentID);
  assert.equal(rawReadCount, 0, "a durable layout revision must avoid later layout.json reads");
  assert.equal(reusedRevision.assetMapHash, revision.assetMapHash);
  const legacyCompiled = { version: 11, model: { pages: [{ blocks: [] }] } };
  files.set("/data/1-ABC/compiled-model.json", legacyCompiled);
  rawReadCount = 0;
  await service.buildModel(documentID, translations, null, revision);
  assert.equal(rawReadCount, 1, "an older compiled model must be regenerated from the saved layout");
  assert.deepEqual(files.get("/data/1-ABC/compiled-model.json"), legacyCompiled,
    "upgrading must leave the older compiled model untouched");
  assert.equal(files.get("/data/1-ABC/compiled-model.v13.json")?.version, 13);
  rawReadCount = 0;
  await service.buildModel(documentID, translations, null, revision);
  assert.equal(rawReadCount, 0, "the upgraded sidecar must avoid repeated layout reads");
  assert.equal(model.pages.length, 1);
  assert.equal(model.pages[0].blocks[0].id, "p001_b0001");
  assert.equal(model.pages[0].blocks[0].translatedText, "译文标题");
  assert.equal(model.pages[0].blocks[2].kind, "formula", "equation blocks with an image crop must remain semantic formulas");
  assert.equal(model.pages[0].blocks[2].imageURL, "", "formula crops must not replace the TeX renderer");
  assert.equal(model.pages[0].blocks[3].imageURL, "resource://litmtrans-data/1-ABC/assets/figure.png");
  const furniture = model.pages[0].restoration.absoluteBlocks.filter(block => block.sourceOnly);
  assert.deepEqual(furniture.map(block => block.text), ["Journal header", "Journal footer 4/18"],
    "only horizontal page headers and footers must be restored, never side text");
  assert.deepEqual(furniture.map(block => block.type), ["page_header", "page_footer"]);
  assert(furniture.every(block => block.sourceHTML && !block.translatedText),
    "restored page furniture must reuse its original text without changing translation records");
  assert(model.pages[0].restoration.absoluteBlocks.some(block => block.sourceOnly),
    "page furniture must enter the blocks before body fitting");
  const restoredFormula = model.pages[0].restoration.absoluteBlocks.find(block => block.kind === "formula");
  assert(restoredFormula, "restored layout must retain the equation as a formula block");
  assert.equal(restoredFormula.imageURL, "", "restored formula must not emit an image element");
  assert.equal(restoredFormula.bbox[2], 420,
    "a TeX-tagged formula must retain MinerU's formula-ink bbox");
  assert.equal(restoredFormula.numberRight, 550,
    "a TeX-tagged formula must retain a separate local-column anchor for its number");
  const restoredImageFootnote = model.pages[0].restoration.absoluteBlocks.find(block => block.type === "image_footnote");
  assert(restoredImageFootnote, "image footnotes must remain absolute layout blocks");
  assert.equal(restoredImageFootnote.translatedText, "开放获取：本文采用知识共享许可。");
  assert.equal(restoredImageFootnote.fontSize, 7.2);
  assert.equal(restoredImageFootnote.lineHeight, 1.2);
  const pipeline = new DocumentPipeline({ storage, mineru: {}, translation: {}, layout: service, chat: {}, getSettings: () => ({}) });
  const parsed = { imageMap: [{ originalTarget: "images/figure.png", cleanTarget: "images/figure.png" }] };
  pipeline.attachImageWidths(parsed, model);
  assert.equal(parsed.imageWidths["images/figure.png"], 400 / 600 * 100, "layout image width must use source page ratio");
  model.pages[0].blocks[3].imagePath = "assets/p001-figure.png";
  const multipartParsed = { imageMap: [{ originalTarget: "images/figure.png", cleanTarget: "images/image_001.png" }] };
  pipeline.attachImageWidths(multipartParsed, model);
  assert.equal(
    multipartParsed.imageWidths["images/image_001.png"],
    400 / 600 * 100,
    "multipart layout asset prefixes must not prevent stream images from retaining their source-page width"
  );
  const records = await service.extractRecords(documentID);
  assert.equal(records.length, 3);
  assert.equal(records[1].text, "Body \\(x+y\\).", "layout translation input must retain delimiters around inline equation spans");
  assert.equal(records[2].type, "image_footnote");
  assert.equal(records[2].text, "Open Access This article is licensed.");
  assert(M.mathIntegrityIssue(records[1].text, "正文 x+y。"), "a missing inline-equation delimiter must be visible to layout validation");
  assert(records[1].formulas.includes("\\(x+y\\)"));
}

function testBodyMergeDistanceBoundary() {
  const merge = LayoutHelpers.mergeVerticalBodyItems;
  const block = (id, top, bottom, columnKey = 'column-1') => ({
    id, kind: 'text', debugRole: 'body_candidate', columnKey, side: 'right',
    bbox: [310, top, 560, bottom], text: id, originalLineCount: 8
  });
  const abstract = block('abstract', 250, 410);
  const body = block('body', 485, 535);
  const source = JSON.stringify([abstract, body]);
  const separated = merge([abstract, body], []);
  assert.equal(separated.length, 2, 'a large blank gap must separate abstract and body even without a same-column barrier');
  assert.equal(JSON.stringify([abstract, body]), source, 'merging must leave the cached source items intact');
  assert.equal(merge([abstract, block('nearby', 422, 470)], []).length, 1, 'nearby body paragraphs must still merge');
  const boundary = 410 + 1.5 / 2.54 * 72;
  assert.equal(merge([abstract, block('boundary', boundary, 510)], []).length, 1, 'a gap of exactly 1.5 cm remains supported');
  assert.equal(merge([abstract, block('distant', boundary + .01, 510)], []).length, 2, 'a gap exceeding 1.5 cm must not merge');
  const singleLine = { ...block('single', 485, 565), originalLineCount: 1 };
  assert.equal(merge([abstract, singleLine], []).length, 2, 'the single-line adjacency path must obey the same cap');
  assert.equal(merge([abstract, block('other-column', 422, 470, 'column-0')], []).length, 2, 'different columns must remain separate');
}

async function testLayoutEquationBarrier() {
  const prose = "This paragraph contains enough ordinary academic prose to be promoted as body text and to exercise the restored-column merge logic. It deliberately has multiple sentences and sufficient length for the body classifier to accept it.";
  const payload = {
    pdf_info: [{
      page_size: [600, 800],
      preproc_blocks: [
        { type: "text", bbox: [50, 500, 270, 550], lines: [{ spans: [{ type: "text", content: prose }] }] },
        { type: "interline_equation", bbox: [50, 555, 270, 585], lines: [{ spans: [{ type: "text", content: "\\\\[a=b\\\\]" }] }] },
        { type: "text", bbox: [50, 590, 270, 645], lines: [{ spans: [{ type: "text", content: `Following paragraph is separate prose, not a continuation. ${prose}` }] }] }
      ]
    }]
  };
  const storage = {
    path: (...parts) => path.posix.join("/data", ...parts),
    async readJSON(file, fallback) {
      if (file.endsWith("layout.json")) return payload;
      if (file.endsWith("asset-map.json")) return {};
      return fallback;
    },
    async readText(file) { return file.endsWith("layout.json") ? JSON.stringify(payload) : ""; },
    resourceURL() { return ""; }
  };
  const service = new LayoutTranslationService(storage, { getSettings: () => ({ targetLanguage: "简体中文" }) });
  const model = await service.buildModel("equation-barrier");
  const streams = model.pages[0].restoration.streams.filter(stream => stream.debugRole === "merged_body");
  assert.equal(streams.length, 2, "an interline equation must prevent adjacent body blocks from becoming one stream");
  const formula = model.pages[0].restoration.absoluteBlocks.find(block => block.kind === "formula");
  assert.deepEqual(formula?.bbox, [50, 555, 270, 585],
    "an untagged equation must retain its original MinerU ink bbox");
}

async function testCollapsedSourceLinesRuntimeRecovery() {
  const prose = 'The measurements describe the behavior of underwater shock waves. We compare experimental observations with numerical predictions and investigate the pressure changes near the explosive. The recorded pressure histories also establish how the waves propagate through water under different experimental conditions.';
  const block = (bbox, text = prose, type = 'text') => ({ type, bbox, lines: [{ bbox: [...bbox], spans: [{ type: 'text', content: text }] }] });
  const rowBoxes = (bbox, count) => Array.from({ length: count }, (_, i) => [bbox[0] + 3, bbox[1] + 1 + i * 13, bbox[2] - 3, bbox[1] + 11 + i * 13]);
  const payload = { pdf_info: [0, 1].map(page_idx => ({ page_idx, page_size: [600, 800], preproc_blocks: [
    block([48, 60, 552, 86], 'Department of Mechanical Engineering, Kumamoto University'),
    block([48, 120, 552, 160], 'Figure 1. Experimental apparatus.', 'image_caption'),
    block([48, 220, 552, 300]), block([48, 320, 552, 400]), block([48, 410, 552, 436])
  ] })) };
  payload.pdf_info[1].preproc_blocks[2] = block([48, 220, 300, 400]);
  payload.pdf_info[1].preproc_blocks[3] = block([48, 440, 552, 520]);
  payload.pdf_info[1].preproc_blocks[4] = block([48, 410, 300, 436]);
  const modelPages = payload.pdf_info.map(page => page.preproc_blocks.flatMap(b => rowBoxes(b.bbox, Math.floor((b.bbox[3] - b.bbox[1] - 11) / 13) + 1))
    .map(bbox => ({ type: 'ocr_text', bbox, text: '' })));
  const files = new Map([
    ['/data/recovery/layout.json', payload], ['/data/recovery/model.json', modelPages], ['/data/recovery/asset-map.json', {}]
  ]);
  const writes = [];
  const storage = {
    path: (...parts) => path.posix.join('/data', ...parts),
    readJSON: async (file, fallback) => files.has(file) ? structuredClone(files.get(file)) : fallback,
    readText: async file => files.has(file) ? JSON.stringify(files.get(file)) : '',
    exists: async file => files.has(file),
    writeJSON: async (file, value) => { writes.push(file); files.set(file, value); },
    resourceURL: () => ''
  };
  const service = new LayoutTranslationService(storage, { getSettings: () => ({ targetLanguage: '简体中文' }) });
  const translations = { p001_b0003: '实验结果与数值计算相符。', p001_b0005: '数值模拟与实验结果一致。' };
  const revision = { sourceFingerprint: U.hashString(JSON.stringify(payload)), assetMapHash: U.hashString('{}') };
  const cached = { version: 13, keywordLineBreaksVersion: 1, symbolGlossaryVersion: 1, tocRulesVersion: 1, bodyMergeVersion: 2, ...revision,
    translationsHash: U.hashString(JSON.stringify(translations) + '|{}'), geometryHash: '',
    model: { pages: payload.pdf_info.map((page, index) => ({ index: index + 1, width: 600, height: 800,
      blocks: page.preproc_blocks.map(b => ({ type: b.type, bbox: b.bbox, text: b.lines[0].spans[0].content, lineCount: 1 })),
      restoration: { ocrBoxes: modelPages[index].map(r => r.bbox) }
    })) }
  };
  files.set('/data/recovery/compiled-model.json', cached);
  const before = JSON.stringify([...files]);
  const rebuilt = await service.buildBaseModel('recovery', translations, {}, revision);
  const streams = rebuilt.pages[0].restoration.streams;
  const find = id => streams.find(s => s.items.some(i => i.id === id || i.parts?.some(part => part.id === id)));
  assert.equal(find('p001_b0003').styleKind, 'body_text', 'recovered lines must feed the existing single-column classifier');
  assert.equal(find('p001_b0005').debugRole, 'body_inherited', 'the recovered two-line first-page paragraph must inherit the proven body font');
  assert.equal(find('p001_b0001').styleKind, 'text', 'affiliations must remain independent');
  assert(rebuilt.pages[1].restoration.streams.some(s => s.debugRole === 'merged_body'
    && s.items.some(i => i.parts?.some(p => p.id === 'p002_b0003') && i.parts?.some(p => p.id === 'p002_b0005'))),
  'narrow prose and its short continuation must use their recovered rows and merge before the following full-width paragraph');
  assert(rebuilt.pages[0].restoration.absoluteBlocks.some(b => b.type === 'image_caption'), 'captions must remain separate');
  assert.equal(rebuilt.pages[0].blocks.find(b => b.id === 'p001_b0005').translatedText, translations.p001_b0005);
  assert.equal(writes.length, 0, 'reading legacy data must not rewrite any compiled or source cache');
  assert.equal(JSON.stringify([...files]), before, 'all persisted inputs must remain byte-equivalent');
  const again = await service.buildBaseModel('recovery', translations, {}, revision);
  assert.equal(JSON.stringify(again), JSON.stringify(rebuilt), 'repeated adaptation must not accumulate');
  files.delete('/data/recovery/layout.json');
  const fallback = await service.buildBaseModel('recovery', translations, {}, revision);
  assert.equal(JSON.stringify(fallback.pages), JSON.stringify(cached.model.pages),
    'missing source layout must preserve the usable compiled model');
  files.set('/data/recovery/layout.json', { pdf_info: [] });
  const unsupported = await service.buildBaseModel('recovery', translations, {}, revision);
  assert.equal(JSON.stringify(unsupported.pages), JSON.stringify(cached.model.pages),
    'unconfirmed recovery must preserve the existing model');
  assert.equal(writes.length, 0);
  const detect = LayoutHelpers.collapsedSourceTextLines;
  const wide = block([48, 220, 552, 300]);
  const boxes = rowBoxes(wide.bbox, 6);
  assert.equal(detect(wide, boxes, 600).length, 6);
  for (const change of [b => { b.lines.push(b.lines[0]); }, b => { b.type = 'image_caption'; }, b => { b.type = 'ref_text'; }, b => { b.type = 'list'; }]) {
    const b = structuredClone(wide); change(b);
    assert.equal(detect(b, boxes, 600).length, 0, 'normal multiline records and other block types must retain their original evidence');
  }
  for (const rows of [[], [wide.bbox], [[51, 221, 300, 231], [305, 221, 549, 231]],
    [[51, 221, 549, 231], [51, 301, 549, 311]]]) {
    assert.equal(detect(wide, rows, 600).length, 0, 'missing or unrelated rows must not alter body classification');
  }
}

function testTwoLineFirstLineIndent() {
  const estimate = LayoutHelpers.estimateFirstLineIndent;
  const bbox = [38, 509, 544, 535];
  const rows = [[69.368, 509.466, 541.788, 520.372], [40.066, 522.709, 541.19, 532.836]];
  assert.equal(estimate(bbox, rows, true), 29.3, 'the real two-line paragraph must recover its source first-line indent');
  assert.equal(estimate(bbox, rows), 0, 'two-line inference must be explicitly enabled for ordinary prose');
  const variants = [
    [], [rows[0]],
    [[40.066, 509.466, 541.788, 520.372], rows[1]],
    [rows[0], [100, 522.709, 481, 532.836]],
    [[100, 509.466, 481, 520.372], rows[1]],
    [rows[0], [40.066, 511, 541.19, 521]],
    [rows[0], [40.066, 522.709, 45, 525]],
    [[69.368, 503, 541.788, 514], rows[1]],
    [rows[0], [40.066, 530, 541.19, 541]],
    [[69, 509.5, 541, 512], rows[1]],
    [[69, 509.5, 541, 514], [40, 529, 541, 534]]
  ];
  for (const boxes of variants) assert.equal(estimate(bbox, boxes, true), 0,
    'missing, unindented, centered, fragmented, superscript and neighboring lines must not create an indent');
  const threeRows = [[70, 300, 542, 310], [42, 313, 542, 323], [42, 326, 270, 336]];
  assert.equal(estimate([38, 299, 544, 338], threeRows), 28, 'the existing multiline path must retain its result');
  assert.equal(estimate([38, 299, 544, 338], threeRows, true), 28);
}

function testSingleColumnBodyPromotion() {
  const textBlock = (bbox, lines = 5) => ({
    type: "text",
    bbox,
    lines: Array.from({ length: lines }, () => ({ spans: [{ type: "text", content: "prose" }] }))
  });
  const pages = [
    { page_size: [600, 800], preproc_blocks: [textBlock([48, 160, 552, 610]), textBlock([48, 615, 552, 740])] },
    { page_size: [600, 800], preproc_blocks: [textBlock([48, 60, 552, 430]), textBlock([48, 435, 552, 730])] }
  ];
  const profile = LayoutHelpers.inferSingleColumnProfile(pages);
  assert(profile, "repeated full-width source text must establish a single-column profile");
  assert.equal(profile.supportingPages.size, 2);

  const anchor = {
    kind: "text", bbox: [48, 430, 552, 700], originalLineCount: 7,
    pageIndex: 3, debugRole: "body_candidate"
  };
  const transition = {
    kind: "text", bbox: [48, 350, 230, 366], originalLineCount: 1,
    pageIndex: 3, debugRole: "text"
  };
  const frontMatter = {
    kind: "text", bbox: [48, 110, 250, 126], originalLineCount: 1,
    pageIndex: 0, debugRole: "text"
  };
  const inherited = LayoutHelpers.inheritStableSingleColumnShortItems(
    [anchor, transition, frontMatter], 600, 800, profile
  );
  assert.equal(inherited[1].debugRole, "body_inherited",
    "a later left-aligned derivation transition must inherit the body baseline");
  assert.equal(inherited[0].debugRole, "body_candidate",
    "the stable full-width anchor must retain its normal body role");
  assert.equal(inherited[2].debugRole, "text",
    "first-page metadata geometry must remain on the legacy path");
  const firstPageAnchor = { ...anchor, pageIndex: 0, bbox: [48, 220, 552, 400] };
  const recoveredShort = { ...transition, pageIndex: 0, bbox: [48, 410, 552, 436], originalLineCount: 2, sourceLinesRecovered: true };
  const firstPage = LayoutHelpers.inheritStableSingleColumnShortItems([
    firstPageAnchor, recoveredShort, { ...recoveredShort, sourceLinesRecovered: false },
    { ...recoveredShort, bbox: [48, 110, 552, 136] }, { ...recoveredShort, bbox: [48, 410, 280, 436] }
  ], 600, 800, profile);
  assert.equal(firstPage[1].debugRole, 'body_inherited');
  assert(firstPage.slice(2).every(item => item.debugRole === 'text'),
    'first-page metadata, normal short blocks and narrow panels must retain the existing protection');

  const twoColumnItems = [
    anchor,
    { kind: "text", bbox: [48, 220, 280, 620], originalLineCount: 8, pageIndex: 3, debugRole: "body_candidate" },
    { kind: "text", bbox: [320, 220, 552, 620], originalLineCount: 8, pageIndex: 3, debugRole: "body_candidate" },
    transition
  ];
  const blocked = LayoutHelpers.inheritStableSingleColumnShortItems(twoColumnItems, 600, 800, profile);
  assert.equal(blocked.at(-1).debugRole, "text",
    "parallel columns on the current page must veto the single-column short-text role");
}

function testEquationNumberAnchorUsesLocalColumns() {
  const numberRight = LayoutHelpers.equationNumberRightForBBox;
  const textBoxes = [
    { columnKey: "column-0", left: 40, right: 180, top: 180, bottom: 310 },
    { columnKey: "column-1", left: 210, right: 380, top: 180, bottom: 310 },
    { columnKey: "column-2", left: 410, right: 580, top: 180, bottom: 310 }
  ];
  const edges = { bodyBoxes: [], textBoxes };
  assert.deepEqual(
    numberRight([250, 220, 320, 246], 620, edges),
    380,
    "a numbered equation in a three-column middle lane must anchor its number at that lane's right edge"
  );
  assert.deepEqual(
    numberRight([80, 220, 170, 246], 620, edges),
    180,
    "ordinary text geometry, even when not body-fitted, must support a single-column number anchor"
  );
  assert.deepEqual(
    numberRight([100, 220, 350, 246], 620, edges),
    380,
    "a formula spanning two locally visible columns must place its number at the outer span edge"
  );
  assert.deepEqual(
    numberRight([250, 500, 320, 526], 620, edges),
    320,
    "without nearby column evidence, the number must stay at the source formula edge"
  );
  const edgesWithShortTransition = {
    "column-0": 288,
    bodyBoxes: [
      { columnKey: "column-0", left: 44, right: 288, top: 400, bottom: 450 }
    ],
    textBoxes: [
      { columnKey: "column-0", left: 54, right: 171, top: 490, bottom: 503 },
      { columnKey: "column-0", left: 44, right: 288, top: 400, bottom: 450 }
    ]
  };
  assert.deepEqual(
    numberRight([44, 513, 94, 525], 612, edgesWithShortTransition),
    288,
    "a formula vertically near an incomplete transition line must still align with the full column right edge"
  );
}

function testTocContextAndBoundaryDetection() {
  const positives = [
    ['Introduction .... 1', 'Methods .... 3', 'References .... 12'],
    ['1 Introduction .... 1', '2 Methods .... 3', '3 Results .... 5'],
    ['目录', '引言 1', '方法 3'],
    ['Contents', '1 Introduction 1', '1.1 Background 2', '2 Methods 5'],
    ['Contents', 'Preface … iv', 'Introduction … 1', 'Methods … 3']
  ];
  for (const lines of positives) {
    const parserLines = [{ spans: [{ type: 'text', content: lines.join('\n') }] }];
    const runtime = LayoutHelpers.parseTocRows(parserLines);
    assert(runtime?.filter(row => row.page).length >= 2, 'short, unnumbered or explicitly titled contents must be recognized');
    assert.equal(JSON.stringify(runtime), JSON.stringify(context.LitMTransPort.parseTocRows(parserLines)), 'typed and runtime contents detection must agree');
  }
  const translated = '引言 1\n方法 3';
  assert.equal(LayoutHelpers.parseTocTextRows(translated), null, 'page-like endings alone do not prove a contents block');
  assert.equal(LayoutHelpers.parseTocTextRows(translated, true).length, 2, 'an identified source contents block supplies context when its translation omits leaders');
  for (const lines of [
    ['1 First item', '2 Second item', '3 Third item'],
    ['Experiment A 1', 'Experiment B 2', 'Experiment C 3'],
    ['[1] Author, Title .... 1', '[2] Author, Title .... 3', '[3] Author, Title .... 5'],
    ['Introduction .... 8', 'Methods .... 3', 'Results .... 5'],
    ['1 .... 1', '2 .... 2', '3 .... 3'],
    ['Text with an ellipsis ... 1', 'This is ordinary prose.', 'Another paragraph.', 'More prose.']
  ]) {
    assert.equal(LayoutHelpers.parseTocTextRows(lines.join('\n')), null, 'ordinary lists, references, descending pages, numeric tables and sparse matches must not become contents');
  }
}

async function testLayoutCodeAndContentsRules() {
  const contents = [
    "1 Introduction ........ 1",
    "1.1 Motivation ........ 3",
    "1.2 Contributions ........ 5",
    "2 Methods ........ 9",
    "2.1 Dataset ........ 11",
    "2.2 Evaluation ........ 14",
    "3 Results ........ 18"
  ].join("\n");
  const tocLines = [{ spans: [{ type: "text", content: contents }] }];
  const rows = LayoutHelpers.parseTocRows(tocLines);
  assert.equal(rows.length, 7, "an embedded multi-line contents span must be split into logical rows");
  assert.equal(
    LayoutHelpers.layoutVisualLineCount([{ spans: [{ type: "text", content: "Keywords:\nUnderwater explosion\nShock wave\nBubble motion\nEulerian finite element formulation\nContinuous simulation" }] }]),
    6,
    "embedded span newlines must count as visual source lines"
  );
  assert.equal(LayoutHelpers.layoutVisualLineCount([{ spans: [{ type: "text", content: "Abstract" }] }]), 1);
  assert.equal(rows[1].level, 1, "numbered subsections must retain their contents indentation level");
  assert.equal(rows[6].page, "18", "contents page numbers must be retained separately from titles");
  assert.equal(
    LayoutHelpers.parseTocRows([{ spans: [{ type: "text", content: "1 First item\n2 Second item\n3 Third item\n4 Fourth item\n5 Fifth item\n6 Sixth item" }] }]),
    null,
    "an ordinary numbered list without leader/page pairs must not be classified as contents"
  );

  const codeBlock = {
    type: "code",
    guess_lang: "python",
    bbox: [50, 300, 550, 430],
    lines: [{ spans: [{ type: "text", content: "def outer():" }] }],
    blocks: [{
      type: "code_body",
      lines: [
        { spans: [{ type: "text", content: "    if ready:" }] },
        { spans: [{ type: "text", content: "        return value" }] }
      ]
    }]
  };
  assert.equal(
    LayoutHelpers.codeTextFromBlock(codeBlock),
    "def outer():\n    if ready:\n        return value",
    "code/code_body collection must preserve leading indentation"
  );
  assert.equal(
    context.LitMTransPort.codeTextFromLayoutBlock(codeBlock),
    "def outer():\n    if ready:\n        return value",
    "the typed core model must preserve the same code text"
  );
  assert.equal(context.LitMTransPort.parseTocRows(tocLines).length, 7);
  const normalizedToc = context.LitMTransPort.normalizeLayoutBlock(
    { type: "text", lines: tocLines },
    1,
    0
  );
  assert(normalizedToc.text.includes("\n1.1 Motivation"), "typed translation input must retain contents row boundaries");

  const payload = {
    pdf_info: [{
      page_size: [600, 800],
      preproc_blocks: [
        { type: "text", bbox: [45, 60, 555, 250], lines: tocLines },
        codeBlock
      ]
    }]
  };
  const storage = {
    path: (...parts) => path.posix.join("/data", ...parts),
    async readJSON(file, fallback) {
      if (file.endsWith("layout.json")) return payload;
      if (file.endsWith("asset-map.json")) return {};
      return fallback;
    },
    async readText(file) { return file.endsWith("layout.json") ? JSON.stringify(payload) : ""; },
    resourceURL() { return ""; }
  };
  const service = new LayoutTranslationService(storage, { getSettings: () => ({ targetLanguage: "简体中文" }) });
  const model = await service.buildModel("code-and-contents");
  const translationRecords = await service.extractRecords("code-and-contents");
  assert(
    translationRecords.find(record => record.type === "text")?.text.includes("\n1.1 Motivation"),
    "runtime layout translation input must retain contents row boundaries"
  );
  const tocStream = model.pages[0].restoration.streams.find(stream => stream.debugRole === "toc");
  assert(tocStream, "recognized contents must remain a dedicated stream instead of being promoted to body prose");
  assert.equal(tocStream.items[0].tocRows.length, 7);
  const renderedCode = model.pages[0].restoration.absoluteBlocks.find(block => block.kind === "code");
  assert(renderedCode, "code/code_body must be carried to the absolute layout renderer as code");
  assert.equal(renderedCode.codeLanguage, "python");
  assert(renderedCode.text.includes("\n    if ready:"), "the rendered code model must retain indentation");

  const workbenchSource = fs.readFileSync(path.join(root, "src", "workbench.js"), "utf8");
  const workbenchCSS = fs.readFileSync(path.join(root, "src", "workbench.css"), "utf8");
  assert(workbenchSource.includes('<pre class="layout-code"'), "the workbench must render code through pre/code");
  assert(workbenchSource.includes("function clampTranslatedCodeOverflow()"), "translated code blocks must have a dedicated overflow fitter");
  assert(workbenchSource.includes("code.scrollHeight > code.clientHeight + 1"), "code fitting must measure the pre container instead of silently clipping it");
  assert(workbenchSource.includes("code.style.overflow = 'auto';"), "overlong code must fall back to an internal scrollbar");
  assert(workbenchSource.includes("clampTranslatedCodeOverflow();"), "the translated code fitter must run with the layout fit pass");
  assert(workbenchSource.includes("const minFont = 7.0;"), "code fitting must preserve a readable minimum font size");
  assert(workbenchSource.includes("const minLineRatio = 1.05;"), "code fitting must preserve its configured minimum line-height");
  assert(workbenchCSS.includes("line-height: inherit;"), "code line-height must inherit the fitted parent value");
  assert(workbenchSource.includes("renderLayoutTocRows"), "the workbench must use the dedicated contents row renderer");
  assert(
    workbenchSource.includes("tuneEach('.layout-flow-stream.debug-text[data-flow-kind=\"text\"][data-original-lines=\"multi\"],"),
    "multi-line text must retain its fitting selector alongside single-line abstracts"
  );
  assert(workbenchSource.includes('litmtrans-layout-fit-runtime:snapshot-v${LAYOUT_FIT_SNAPSHOT_VERSION}:')
    && Number(workbenchSource.match(/const LAYOUT_FIT_SNAPSHOT_VERSION = (\d+);/)[1]) > 12,
    "layout fitting must invalidate snapshots that predate the current rules");
  assert(workbenchSource.includes('U.hashString(String(node.textContent || "").replace(/\\s+/g, " ").trim())'),
    "a retranslated page must not reuse a fit snapshot for different text");
  assert(workbenchSource.includes('pending = restored.size === active.length ? [] : active;'),
    "a partial cache miss must rerun the document-wide fitter over every page");
  assert(
    workbenchSource.includes("function queueLayoutPageScaleRefresh(container)")
      && workbenchSource.includes("page._litmtransRefreshLayoutScale?.(false);")
      && workbenchSource.includes("queueLayoutPageScaleRefresh(els[\"translation-layout\"]);"),
    "a completed layout and AI-rail visibility transitions must reapply the existing page scale without rebuilding or refitting text"
  );
  assert(
    workbenchSource.includes("const savedLayoutFont = Number(layoutFonts[documentID]);")
      && workbenchSource.includes("state.layoutFontPt = Number.isFinite(savedLayoutFont) && savedLayoutFont > 0")
      && workbenchSource.includes("else delete document.body.dataset.userBodyFontPt;"),
    "an absent per-document layout font must leave body typography to the automatic fitter instead of treating the stream-reader default as an override"
  );
  assert(
    workbenchSource.includes("function reflectAutomaticLayoutFont(container)")
      && workbenchSource.includes("state.detectedLayoutFontPt = Math.round(fontPt * 10) / 10;")
      && workbenchSource.includes("reflectAutomaticLayoutFont(container);"),
    "the layout font control must reflect the fitted body size before a first user adjustment becomes a per-document override"
  );
  const workbenchMarkup = fs.readFileSync(path.join(root, "src", "workbench.xhtml"), "utf8");
  assert(workbenchMarkup.includes('id="reader-font-input" type="number" step="any" value="" placeholder="自动"'),
    "layout fitting must not advertise the unrelated 12pt stream-reader default while its automatic result is pending");
  assert(workbenchSource.includes('els["reader-font-input"].value = automaticLayout ? "" : value;')
      && workbenchSource.includes("else delete layoutReaderFonts[documentID];"),
    "clearing the layout font control must restore automatic fitting instead of persisting a 12pt override");
  assert(
    workbenchSource.includes("demoteFalseSingleLineText(active);")
      && workbenchSource.includes("function demoteFalseSingleLineText(pages = null)"),
    "the active Zotero layout fit path must demote MinerU false single-line blocks before restoring a fit snapshot"
  );
  assert(workbenchSource.includes("installLayoutImageMemoryManager"), "long layout documents must unload distant images");
  assert(workbenchSource.includes('rootMargin: "1800px 0px"'), "nearby pages must be prefetched before they enter the viewport");
  assert(workbenchSource.includes("await prepareLayoutImagesForPrint();"), "PDF export must restore and await distant images");
  assert(workbenchSource.includes('window.addEventListener("beforeprint", restoreLayoutImagesForPrintEvent)'), "system printing must restore distant images");
  assert(workbenchSource.includes('window.addEventListener("afterprint", resumeLayoutImageMemoryManagement)'), "image eviction must resume after printing");
  assert(workbenchCSS.includes(".toc-leader"), "contents rows must expose a dotted leader column");
  assert(workbenchCSS.includes("content-visibility: auto"), "offscreen layout pages must avoid unnecessary paint/layout work");
  const controllerSource = fs.readFileSync(path.join(root, "src", "controller.js"), "utf8");
  assert(
    controllerSource.includes('doc.getElementById("litmtrans-reader-toolbar-button")')
      && controllerSource.includes('button.id = "litmtrans-reader-toolbar-button";'),
    "Reader toolbar rendering must deduplicate the LitMTrans entry point after host redraws"
  );
}

async function testMixedSymbolGlossaryLayout() {
  const fixture = JSON.parse(fs.readFileSync(path.join(root, "tests/fixtures/symbol-glossary.json"), "utf8"));
  const payload = { pdf_info: [{ page_size: [600, 800], preproc_blocks: [fixture.block] }] };
  const storage = new MemoryStorage();
  await storage.writeText(storage.path("glossary", "layout.json"), JSON.stringify(payload));
  const service = new LayoutTranslationService(storage, { getSettings: () => ({ targetLanguage: "简体中文" }) });
  const translations = { p001_b0001: fixture.translation };
  const revision = { sourceFingerprint: U.hashString(JSON.stringify(payload)), assetMapHash: U.hashString("{}") };
  // 旧编译缓存不应挡住结构修复，解析与译文始终复用。
  const oldCache = { version: 13, keywordLineBreaksVersion: 1, ...revision,
    translationsHash: U.hashString(JSON.stringify(translations) + "|{}"), model: { pages: [{ old: true }] } };
  await storage.writeJSON(storage.path("glossary", "compiled-model.json"), oldCache);
  const before = JSON.stringify(payload);
  const model = await service.buildBaseModel("glossary", translations, {}, revision);
  const item = model.pages[0].restoration.streams.flatMap(stream => stream.items).find(item => item.id === "p001_b0001");
  assert(item.symbolGlossary, "mixed plain-text and formula symbols with aligned definitions must remain a glossary");
  assert.equal(item.paragraphs.length, 17, "single-newline cached translations must retain all 17 entries");
  assert.equal(item.paragraphs[16].parts[0].translatedText, fixture.translation.split("\n")[16]);
  assert(item.paragraphs[15].parts[0].text.includes("double point"), "wrapped definitions must stay with their symbol");
  assert(item.paragraphs[16].parts[0].text.includes("ruple point"));
  assert.equal(JSON.stringify(payload), before);
  assert.equal(JSON.stringify(await storage.readJSON(storage.path("glossary", "compiled-model.json"))), JSON.stringify(oldCache));
  const cached = await service.buildBaseModel("glossary", translations, {}, revision);
  assert.equal(cached.pages[0].restoration.streams[0].items[0].paragraphs.length, 17);
  for (const mutate of [
    block => { block.type = "ref_text"; },
    block => { block.lines.forEach(line => { line.spans[0].type = "text"; line.spans[0].content = "Sentence"; }); },
    block => { block.lines.forEach((line, i) => { if (line.spans[1]) line.spans[1].bbox[0] += i * 10; }); }
  ]) {
    const block = JSON.parse(JSON.stringify(fixture.block));
    mutate(block);
    const paragraphs = LayoutHelpers.plainBlockText(block);
    assert(!paragraphs.includes("\n\n"), "references, ordinary prose and unaligned columns must keep their existing path");
  }
}

function testLayoutTranslationValidation() {
  assert.equal(
    LayoutHelpers.layoutLinesToHTML([
      { spans: [{ type: "text", content: "first" }] },
      { spans: [{ type: "text", content: "second" }] }
    ]),
    "first<br />second",
    "layout HTML must be valid for the XHTML workbench"
  );
  assert.equal(LayoutHelpers.safeLayoutTextToHTML("first\nsecond"), "first<br />second");
  const glossaryParagraphs = LayoutHelpers.symbolGlossaryParagraphs({
    symbolGlossary: true,
    html: "\\(a\\)alpha<br />\\(b\\)beta",
    text: "\\(a\\)alpha\n\\(b\\)beta",
    translatedText: "\\(a\\) 阿尔法\n\n\\(b\\) 贝塔"
  });
  assert.equal(glossaryParagraphs.length, 2,
    "translated nomenclature rows must remain independent layout paragraphs");
  assert.equal(glossaryParagraphs[1].parts[0].translatedText, "\\(b\\) 贝塔");
  assert(LayoutHelpers.hasUnsafeControlCharacters("bad\bTeX"));
  assert.equal(LayoutHelpers.sanitizeModelText("bad\bTeX\f"), "badTeX");
  const parser = new LayoutTranslationService(new MemoryStorage(), { getSettings: () => ({ targetLanguage: "简体中文" }) });
  const transportRecord = { id: "transport", type: "text", text: "Source \\(x\\)." };
  assert.equal(
    parser.parseTranslationResponse(
      JSON.stringify({ translations: [{ id: "transport", text: "译文\b" }], formula_replacements: [] }),
      [transportRecord],
      { sanitizeUnsafe: true }
    ).translations.transport,
    "译文",
    "control characters must be removed without discarding the translated block"
  );
  assert.equal(
    parser.parseTranslationResponse(
      JSON.stringify({ translations: [{ id: "transport", text: "译文\b控制字符" }], formula_replacements: [] }),
      [transportRecord],
      { sanitizeUnsafe: true, allowSanitized: true }
    ).translations.transport,
    "译文控制字符",
    "retry and manual parsing must sanitize unsafe control characters and keep valid model translations"
  );
  const rawFormulaResponse = '{"translations":[{"id":"transport","text":"$\\frac{1}{2}$、$\\tfrac{a}{b}$、$\\textbf{测试}$、$\\not y$、$\\rangle$"}]}';
  const parsedFormulaResponse = parser.parseTranslationResponse(
    rawFormulaResponse,
    [transportRecord],
    { sanitizeUnsafe: true }
  ).translations;
  assert(parsedFormulaResponse.transport.includes("\\frac{1}{2}"),
    "production parser must preserve \\frac");
  assert(parsedFormulaResponse.transport.includes("\\tfrac{a}{b}"),
    "production parser must preserve \\tfrac");
  assert(parsedFormulaResponse.transport.includes("\\textbf{测试}"),
    "production parser must preserve \\textbf");
  assert(parsedFormulaResponse.transport.includes("\\not y"),
    "production parser must preserve \\not");
  assert(parsedFormulaResponse.transport.includes("\\rangle"),
    "production parser must preserve \\rangle");
  const shortDamagedResponse = '{"translations":[{"id":"transport","text":"引言"}';
  assert.equal(
    parser.parseTranslationResponse(shortDamagedResponse, [transportRecord]).translations.transport,
    "引言",
    "short damaged transport responses must salvage a complete block"
  );
  assert.equal(
    LayoutHelpers.plainBlockText({
      lines: [{ spans: [
        { type: "text", content: "At " },
        { type: "equation_inline", content: "\\(R / R _ { 0 } = 6\\)" },
        { type: "text", content: ", the afterflow dominates." }
      ] }]
    }),
    "At \\(R / R _ { 0 } = 6\\), the afterflow dominates.",
    "translation records must preserve one canonical delimiter pair for inline equation spans"
  );
  assert.equal(
    LayoutHelpers.plainBlockText({
      lines: [{ spans: [
        { type: "text", content: "sample (\u0005100 lm separation)" }
      ] }]
    }),
    "sample (100 lm separation)",
    "plainBlockText must sanitize OCR control characters before sending to model"
  );
  const unchangedModelAnswer = {
    id: "unchanged-model-answer",
    type: "text",
    text: "A sufficiently long English answer may be intentionally retained by a model and must not trigger a paid retry from a language heuristic."
  };
  assert.equal(
    LayoutHelpers.recordsNeedingRetry([unchangedModelAnswer], { [unchangedModelAnswer.id]: unchangedModelAnswer.text }).length,
    0,
    "an unchanged model answer must not trigger a language-based retry"
  );

  const fragment = {
    id: "fragment",
    type: "text",
    text: "The result indicates that the proposed mechanism affects the observed pheno-"
  };
  assert(LayoutHelpers.looksOverexpanded(fragment, "海马编码与地点和事件有关的记忆。".repeat(20)));

  const chineseFragment = {
    id: "zh-fragment",
    type: "text",
    text: "实验结果表明，该方法在三个公开基准数据集上均显著优于现有最先进的基线算法。"
  };
  const normalEnglishTranslation = "Experimental results demonstrate that our proposed method significantly outperforms existing state-of-the-art baseline algorithms on three public benchmark datasets.";
  assert.equal(
    LayoutHelpers.looksOverexpanded(chineseFragment, normalEnglishTranslation, "English"),
    false,
    "valid Chinese to English translation must not be flagged as overexpanded"
  );
  assert.equal(
    LayoutHelpers.recordsNeedingRetry([chineseFragment], { [chineseFragment.id]: normalEnglishTranslation }, "English").length,
    0,
    "valid Chinese to English translation must not trigger retry"
  );
  assert.equal(
    LayoutHelpers.looksUntranslated(chineseFragment, chineseFragment.text, "English"),
    true,
    "Chinese source returned unchanged in English translation must be flagged as untranslated"
  );
  const zhToEnUntranslatedRetry = LayoutHelpers.classifyRetryRecords(
    [chineseFragment],
    { [chineseFragment.id]: chineseFragment.text },
    "English",
    true
  );
  assert.equal(zhToEnUntranslatedRetry.length, 0,
    "an unchanged nonempty answer must be accepted even when language heuristics disagree");

  assert.equal(
    LayoutHelpers.looksUntranslated(fragment, fragment.text, "简体中文"),
    true,
    "English source returned unchanged in Chinese translation must be flagged as untranslated"
  );

  const shortTechFormulaText = {
    id: "short-tech",
    type: "text",
    text: "p < 0.05"
  };
  assert.equal(
    LayoutHelpers.looksUntranslated(shortTechFormulaText, "p < 0.05", "简体中文"),
    false,
    "short technical text like 'p < 0.05' unchanged must not be flagged as untranslated in English-to-Chinese"
  );
  assert.equal(
    LayoutHelpers.recordsNeedingRetry(
      [shortTechFormulaText],
      { [shortTechFormulaText.id]: "p < 0.05" },
      "简体中文",
      true
    ).length,
    0,
    "short technical text unchanged must not trigger retry in English-to-Chinese even with enableUntranslatedCheck=true"
  );

  assert(
    LayoutHelpers.looksOverexpanded(
      chineseFragment,
      normalEnglishTranslation.repeat(10),
      "English"
    ),
    "runaway repetition in Chinese to English translation must still be caught as overexpanded"
  );

  assert.equal(
    LayoutHelpers.repairEquationReferenceTranslation("See Eqs. (3) and (4).", "见式 3 和式 4。"),
    "见式 (3) 和式 (4)。"
  );
  const formula = {
    id: "formula",
    type: "text",
    text: "The measured value is \\(x + y\\) under compression."
  };
  assert(M.mathIntegrityIssue(formula.text, "测得的数值为 \\(x+y\\)。"));
  assert.equal(
    M.mathRetryIssue(formula.text, "测得的数值为 \\(x+y\\)。"),
    "",
    "same-count formula spelling differences are review warnings, not retry triggers"
  );
  assert.equal(
    LayoutHelpers.recordsNeedingRetry(
      [formula],
      { formula: "测得的数值为 \\(x+y\\)。" },
      "简体中文"
    ).length,
    0
  );
  assert.equal(
    LayoutHelpers.recordsNeedingRetry(
      [formula],
      { formula: "测得的数值为 \\(x-z\\)。" },
      "简体中文"
    ).length,
    0,
    "same-count formula-body differences must be review warnings, not layout retries"
  );
  assert.equal(
    LayoutHelpers.recordsNeedingRetry(
      [formula],
      { formula: "测得的数值为 x+y。" },
      "简体中文"
    ).length,
    0,
    "a formula delimiter difference must not trigger automatic retranslation of nonempty content"
  );
  const variableList = {
    id: "variable-list",
    type: "text",
    text: "where \\(n_w, n_g, \\rho_w\\) and \\(p\\) denote the variables."
  };
  assert.equal(
    M.mathRetryIssue(variableList.text, "式中 \\(n_w\\)、\\(n_g\\)、\\(\\rho_w\\) 和 \\(p\\) 表示这些变量。"),
    "",
    "safe formula-list splitting must not spend another translation request"
  );
  assert.equal(
    M.mathRetryIssue(
      "After normalizing by \\(\\Delta E\\), the result contains parameter M.",
      "用 \\(\\Delta E\\) 归一化后，结果包含参数 \\(M\\)。"
    ),
    "",
    "wrapping a source-side bare variable in TeX is a safe formatting repair"
  );
  assert.equal(
    M.mathRetryIssue(
      "After normalizing by \\(\\Delta E\\), the result contains parameter M.",
      "用 \\(\\Delta E\\) 归一化后，结果包含参数 \\(Z\\)。"
    ),
    "",
    "additional TeX is audited but must not trigger another paid request"
  );
  assert.equal(
    M.mathRetryIssue("速度为 \\(u_{sw}\\)。", "速度为 \\(u_{{sw}}\\)。"),
    "",
    "redundant nested TeX braces must not trigger a paid retry"
  );
  assert.equal(
    M.mathRetryIssue("元素 \\(\\mathrm{H}\\)。", "元素 \\(H\\)。"),
    "",
    "equivalent mathrm presentation must not trigger a paid retry"
  );
  assert.equal(
    M.mathRetryIssue("参数 \\(C_p = 1; (ii)\\)。", "参数 \\(C_p = 1\\) (ii)。"),
    "",
    "an OCR list marker moved out of a formula must not trigger a paid retry"
  );
  assert(
    M.mathRetryIssue("参数 \\(x+y\\)。", "参数 \\(x+z\\)。").includes("标准化源"),
    "real formula changes must return a concrete normalized diff"
  );
}

async function testManualLayoutJSONLProtocol() {
  const records = [
    { id: "p001_b0001", page: 1, type: "text", text: "First source line with \\(x+y\\)." },
    { id: "p001_b0002", page: 1, type: "title", text: "Second source block" },
    { id: "p001_b0003", page: 1, type: "text", text: "Third source block" }
  ];
  const service = new LayoutTranslationService(
    new MemoryStorage(),
    { getSettings: () => ({ targetLanguage: "简体中文" }) }
  );
  service.extractRecords = async () => records;
  service.loadLayout = async () => ({ rawText: "manual-jsonl-source", pages: [] });
  const pipeline = new DocumentPipeline({
    storage: {},
    mineru: { loadParsed: async () => ({ hasLayout: true }) },
    translation: {},
    layout: service,
    chat: {},
    getSettings: () => ({ targetLanguage: "简体中文" })
  });

  const command = await pipeline.manualTranslationCommand({ documentID: "manual-jsonl" }, "layout");
  assert(command.includes("JSON Lines"));
  assert(command.includes('{"id":"原始id","text":"该id对应的译文"}'));
  assert(command.includes("不要添加外层对象、外层数组或 `translations` 字段"));
  assert(!command.includes('{"translations":[{"id":"...","text":"..."}]}'),
    "the manual command must no longer require one aggregate JSON document");

  const firstText = "第一行\n第二行保留 \\(x+y\\)。";
  const firstLine = JSON.stringify({ id: records[0].id, text: firstText });
  const secondLine = JSON.stringify({ id: records[1].id, text: "第二个文本块" });
  const unknownLine = JSON.stringify({ id: "unknown", text: "不应导入" });
  const truncatedResponse = [
    '模型回答：以下是“JSON Lines”记录。',
    "```text",
    firstLine,
    unknownLine,
    secondLine,
    '{"id":"p001_b0003","text":"未闭合的最后一条记录'
  ].join("\n");
  const parsed = service.parseManualTranslationResponse(truncatedResponse, records).translations;
  assert.equal(parsed[records[0].id], firstText,
    "manual JSONL must preserve escaped newlines and TeX backslashes");
  assert.equal(parsed[records[1].id], "第二个文本块");
  assert.equal(parsed[records[2].id], undefined,
    "an incomplete final record must not invalidate earlier complete records");
  assert.equal(parsed.unknown, undefined);

  const legacy = service.parseManualTranslationResponse(JSON.stringify({
    translations: records.map((record, index) => ({ id: record.id, text: `旧格式译文${index + 1}` }))
  }), records).translations;
  assert.deepEqual(Object.keys(legacy), records.map(record => record.id),
    "legacy aggregate manual answers must remain readable");

  const truncatedLegacy = [
    '{"translations":[',
    JSON.stringify({ id: records[0].id, text: "旧格式中已完成的记录" }) + ",",
    '{"id":"p001_b0002","text":"未闭合"'
  ].join("\n");
  assert.equal(
    service.parseManualTranslationResponse(truncatedLegacy, records).translations[records[0].id],
    "旧格式中已完成的记录",
    "the compatibility parser should also salvage complete rows from a truncated legacy answer"
  );

  const normalized = service.normalizeManualTranslations(records, [truncatedResponse]);
  assert.deepEqual(Object.keys(normalized), [records[0].id, records[1].id]);
  const merged = await service.mergeManualTranslationResponse(
    "manual-jsonl",
    { [records[0].id]: "先前译文" },
    JSON.stringify({ id: records[2].id, text: "第三个文本块" })
  );
  assert.equal(merged.translations[records[0].id], "先前译文");
  assert.equal(merged.translations[records[2].id], "第三个文本块");
  assert.equal(merged.parsedBlocks, 1);

  const recovery = await pipeline.manualTranslationRecoveryCommand(
    { documentID: "manual-jsonl" },
    "layout",
    normalized
  );
  assert(recovery.includes("JSON Lines"));
  assert(recovery.includes(records[2].id));
  assert(!recovery.includes(`\"id\": \"${records[0].id}\"`),
    "manual recovery must request only IDs still missing after JSONL salvage");

  const apiCalls = [];
  const apiService = new LayoutTranslationService(new MemoryStorage(), {
    async complete(messages, options) {
      apiCalls.push({ messages, options });
      return {
        text: JSON.stringify({
          translations: [{ id: records[0].id, text: "第一段来源文本保留 \\(x+y\\)。" }]
        })
      };
    }
  });
  await apiService.translateGroup(
    [records[0]], "", "", "api-unchanged", "identity",
    { targetLanguage: "简体中文" }, 0, 1, null, null
  );
  assert.equal(apiCalls.length, 1);
  assert.equal(apiCalls[0].options.responseFormat, "json_object",
    "automatic API layout translation must keep its structured JSON response mode");
  assert(String(apiCalls[0].messages[1].content).includes('{"translations":[{"id":"...","text":"..."}]}'),
    "automatic API layout translation must keep its existing aggregate response prompt");
  assert(!String(apiCalls[0].messages[1].content).includes("JSON Lines"));
}

async function testDeferredLayoutRetryPreservesTrueMissingState() {
  const storage = new MemoryStorage();
  const llm = {
    async complete() {
      return { text: JSON.stringify({ translations: [] }), reasoning: "" };
    }
  };
  const service = new LayoutTranslationService(storage, llm);
  service.parseTranslationResponse = () => ({ translations: {}, formulaReplacements: {} });
  const record = {
    id: "p001_b0001",
    page: 1,
    type: "text",
    text: "A sufficiently long English source paragraph must remain absent until document-wide validation classifies it."
  };
  const result = await service.translateGroup(
    [record],
    "",
    "",
    "deferred-missing",
    "identity",
    {
      provider: "gemini",
      baseURL: "https://example.invalid",
      model: "test",
      apiKey: "test",
      targetLanguage: "简体中文",
      deferLayoutRetry: true
    },
    0,
    1
  );
  assert.equal(result.translations[record.id], undefined);
  const classified = LayoutHelpers.classifyRetryRecords([record], result.translations);
  assert.deepEqual([...classified[0].reasons], ["missing"]);
}

function testLayoutWholePaperGrouping() {
  const service = new LayoutTranslationService({}, {});
  const records = Array.from({ length: 205 }, (_, index) => ({
    id: `p001_b${String(index + 1).padStart(4, "0")}`,
    text: `Block ${index + 1}`
  }));
  const wholePaper = service.groupRecords(records, 0, 0);
  assert.equal(wholePaper.length, 1);
  assert.equal(wholePaper[0].length, records.length);
  const grouped = service.groupRecords(records, 0, 80);
  assert.equal(grouped.length, 3);
  assert.deepEqual(grouped.flat().map(record => record.id), records.map(record => record.id));
}

async function testLayoutConcurrentGroupsAndCache() {
  const storage = new MemoryStorage();
  const records = Array.from({ length: 12 }, (_, index) => ({
    id: `p001_b${String(index + 1).padStart(4, "0")}`,
    page: 1,
    type: "text",
    text: `Source block number ${index + 1} contains enough English words for deterministic translation validation.`
  }));
  let active = 0;
  let maximumActive = 0;
  const maximumActiveByProvider = new Map();
  let requestCount = 0;
  const attemptsByID = new Map();
  const llm = {
    getSettings: () => ({
      provider: "gemini",
      baseURL: "https://example.invalid",
      model: "test-model",
      apiKey: "not-a-secret",
      targetLanguage: "简体中文",
      layoutChunkChars: 0,
      layoutChunkBlocks: 1
    }),
    resolveConfig: options => options,
    ensureConfiguredModel: async options => options
  };
  const service = new LayoutTranslationService(storage, llm);
  service.loadLayout = async () => ({ rawText: "stable-layout-source" });
  service.extractRecords = async () => records;
  service.extractFormulaContext = async () => [];
  service.buildGuide = async () => "统一术语指南";
  service.buildModel = async (_documentID, translations) => ({ translations: { ...translations } });
  service.translateGroup = async (group, _guide, _reference, _documentID, _identity, settings) => {
    requestCount++;
    for (const record of group) {
      attemptsByID.set(record.id, (attemptsByID.get(record.id) || 0) + 1);
    }
    active++;
    maximumActive = Math.max(maximumActive, active);
    const provider = String(settings.provider || "").toLowerCase();
    maximumActiveByProvider.set(
      provider,
      Math.max(maximumActiveByProvider.get(provider) || 0, active)
    );
    const ordinal = Number(group[0].id.slice(-4));
    await new Promise(resolve => setTimeout(resolve, (13 - ordinal) % 4 + 1));
    active--;
    return {
      translations: Object.fromEntries(group.map(record => {
        const recordOrdinal = Number(record.id.slice(-4));
        return [
          record.id,
          attemptsByID.get(record.id) === 1
            ? ""
            : `这是第 ${recordOrdinal} 个块的完整中文译文。`
        ];
      })),
      formulaReplacements: {}
    };
  };

  const first = await service.translate("concurrent-layout", {
    mode: "chunked",
    layoutChunkChars: 0,
    layoutChunkBlocks: 1,
    layoutConcurrency: 6
  });
  assert(maximumActive > 1 && maximumActive <= 3, `expected bounded concurrency, got ${maximumActive}`);
  assert.equal(requestCount, records.length + 1, "all first-pass findings must share one bounded layout retry request");
  assert([...attemptsByID.values()].every(count => count === 2), "the consolidated retry must repair every flagged block in one request");
  assert.deepEqual(Object.keys(first.translations), records.map(record => record.id), "out-of-order completions must merge in source-group order");
  assert.equal(first.meta.complete, true);

  const second = await service.translate("concurrent-layout", {
    mode: "chunked",
    layoutChunkChars: 0,
    layoutChunkBlocks: 1,
    layoutConcurrency: 6
  });
  assert.equal(second.cached, true, "a complete concurrent result must hit the final cache");
  assert.equal(requestCount, records.length + 1, "cache hit must not issue a new primary or repair request");

  const deepSeek = await service.translate("concurrent-layout-deepseek", {
    provider: "deepseek",
    baseURL: "https://api.deepseek.com",
    model: "deepseek-chat",
    mode: "chunked",
    layoutChunkChars: 0,
    layoutChunkBlocks: 1,
    layoutConcurrency: 999
  });
  assert(maximumActiveByProvider.get("deepseek") > 3 && maximumActiveByProvider.get("deepseek") <= 500,
    `expected DeepSeek layout concurrency to exceed the default cap and stay within 500, got ${maximumActiveByProvider.get("deepseek")}`);
  assert.equal(deepSeek.meta.concurrency, 500);
  assert.equal(LayoutHelpers.layoutConcurrencyLimit("gemini"), 3);
  assert.equal(LayoutHelpers.layoutConcurrencyLimit("deepseek"), 500);
  assert.equal(
    LayoutHelpers.layoutConcurrencyLimit("oneapi", "https://api.deepseek.com/v1"),
    500,
    "official DeepSeek URLs imported as OpenAI-compatible profiles must retain the DeepSeek cap"
  );
}

async function testDeepSeekFastLayoutWarmupConcurrencyAndTelemetry() {
  const storage = new MemoryStorage();
  const records = [
    { id: "p001_b0001", page: 1, type: "title", text: "Fast layout translation test title." },
    ...Array.from({ length: 6 }, (_, index) => ({
      id: `p001_b${String(index + 2).padStart(4, "0")}`,
      page: 1,
      type: "text",
      text: (`Source paragraph ${index + 1} provides sufficient academic context for the DeepSeek cache concurrency regression test. `.repeat(32)).trim()
    }))
  ];
  storage.text.set(storage.path("fast-layout", "full.cleaned.md"), "# Fast layout translation test title\n\n![ignored](figure.png)\n\n<img src=\"ignored.png\">\n\n" + records.map(record => record.text).join("\n\n"));
  const calls = [];
  const logs = [];
  let active = 0;
  let maximumActive = 0;
  let waits = 0;
  const llm = {
    getSettings: () => ({
      provider: "deepseek", baseURL: "https://api.deepseek.com", model: "deepseek-v4-flash",
      apiKey: "test-key", targetLanguage: "简体中文", deepseekFastLayoutTranslation: true
    }),
    resolveConfig: options => options,
    ensureConfiguredModel: async options => options
  };
  const service = new LayoutTranslationService(storage, llm);
  service.loadLayout = async () => ({ rawText: "deepseek-fast-layout-source" });
  service.extractRecords = async () => records;
  service.buildModel = async (_documentID, translations) => ({ translations: { ...translations } });
  service.waitForFastCacheSettle = async () => { waits++; };
  service.translateGroup = async (group, _guide, _reference, _documentID, _identity, settings, index) => {
    calls.push({ ids: group.map(record => record.id), settings: { ...settings }, index });
    active++;
    maximumActive = Math.max(maximumActive, active);
    await new Promise(resolve => setTimeout(resolve, index < 2 ? 2 : 12));
    active--;
    return {
      translations: Object.fromEntries(group.map(record => [record.id, `高速中文译文：${record.id}`])),
      formulaReplacements: {},
      usage: {
        prompt_tokens: 1000 + index,
        completion_tokens: 100 + index,
        prompt_cache_hit_tokens: index === 1 ? 900 : (index > 1 ? 850 : 0),
        prompt_cache_miss_tokens: index === 1 ? 100 : 150
      }
    };
  };
  const result = await service.translate("fast-layout", { mode: "full_context" }, event => {
    if (event.type === "log") logs.push(event.message);
  });
  assert.deepEqual(calls[0].ids, ["p001_b0001"], "the title request must be the first fast-layout warm-up");
  assert.equal(waits, 2, "fast layout must wait one cache-settle interval after each warm-up stage");
  assert(maximumActive > 1, "cache-hit confirmation must release the remaining fast groups concurrently");
  assert(calls.every(call => call.settings.thinkingMode === "disabled"), "fast layout must force DeepSeek thinking off");
  assert(calls.every(call => call.settings.fullMarkdownContext && !call.settings.fullMarkdownContext.includes("ignored.png")), "each initial fast request must carry the same image-free Markdown context");
  assert(logs.some(message => message.includes("正在使用 DeepSeek 快速翻译")));
  assert(logs.some(message => message.includes("快速翻译已准备就绪")));
  assert(logs.some(message => message.includes("已完成第")));
  assert.equal(result.meta.translationMode, "deepseek_fast");
  assert.equal(result.meta.fastCacheTelemetry.length, calls.length);
}

async function testDeepSeekFastLayoutStopsBeforeParallelWaveWhenProbeIsBelowThreshold() {
  const storage = new MemoryStorage();
  const records = [
    { id: "p001_b0001", page: 1, type: "title", text: "Fast layout translation test title." },
    ...Array.from({ length: 5 }, (_, index) => ({
      id: `p001_b${String(index + 2).padStart(4, "0")}`,
      page: 1,
      type: "text",
      text: (`Source paragraph ${index + 1} provides sufficient academic context for the DeepSeek cache protection regression test. `.repeat(40)).trim()
    }))
  ];
  storage.text.set(storage.path("fast-layout-cache-protection", "full.cleaned.md"), records.map(record => record.text).join("\n\n"));
  const calls = [];
  const llm = {
    getSettings: () => ({
      provider: "deepseek", baseURL: "https://api.deepseek.com", model: "deepseek-v4-flash",
      apiKey: "test-key", targetLanguage: "简体中文", deepseekFastLayoutTranslation: true
    }),
    resolveConfig: options => options,
    ensureConfiguredModel: async options => options
  };
  const service = new LayoutTranslationService(storage, llm);
  service.loadLayout = async () => ({ rawText: "deepseek-fast-layout-cache-protection-source" });
  service.extractRecords = async () => records;
  service.buildModel = async (_documentID, translations) => ({ translations: { ...translations } });
  service.waitForFastCacheSettle = async () => {};
  service.translateGroup = async (group, _guide, _reference, _documentID, _identity, _settings, index) => {
    calls.push(group.map(record => record.id));
    return {
      translations: Object.fromEntries(group.map(record => [record.id, `高速中文译文：${record.id}`])),
      formulaReplacements: {},
      usage: {
        prompt_cache_hit_tokens: index === 1 ? 49 : (index === 2 ? 59 : 0),
        prompt_cache_miss_tokens: index === 1 ? 51 : (index === 2 ? 41 : 100)
      }
    };
  };

  await assert.rejects(
    () => service.translate("fast-layout-cache-protection", { mode: "full_context" }),
    /DEEPSEEK_FAST_CACHE_PROTECTION/
  );
  assert.equal(calls.length, 3, "a below-50% second probe must send one third verification request before stopping");
  const checkpoint = await storage.readJSON(storage.path("fast-layout-cache-protection", "layout-translation", "meta.简体中文.json"), {});
  assert.equal(checkpoint.complete, false);
  assert.equal(checkpoint.completedGroups, 3);
}

async function testStaleDeepSeekFastPreferenceDoesNotAffectGemini() {
  const storage = new MemoryStorage();
  const records = [
    { id: "p001_b0001", page: 1, type: "text", text: "A source paragraph for Gemini translation." }
  ];
  const events = [];
  const calls = [];
  const llm = {
    getSettings: () => ({
      provider: "gemini",
      baseURL: "https://generativelanguage.googleapis.com/v1beta",
      model: "gemini-test",
      apiKey: "test-key",
      targetLanguage: "简体中文",
      deepseekFastLayoutTranslation: true
    }),
    resolveConfig: options => options,
    ensureConfiguredModel: async options => options
  };
  const service = new LayoutTranslationService(storage, llm);
  service.loadLayout = async () => ({ rawText: "gemini-standard-layout-source" });
  service.extractRecords = async () => records;
  service.extractFormulaContext = async () => [];
  service.buildGuide = async () => "";
  service.buildModel = async (_documentID, translations) => ({ translations: { ...translations } });
  service.translateGroup = async (group, _guide, _reference, _documentID, _identity, settings) => {
    calls.push({ ...settings });
    return {
      translations: Object.fromEntries(group.map(record => [record.id, `中文：${record.text}`])),
      formulaReplacements: {}
    };
  };

  const result = await service.translate("gemini-stale-fast-preference", { mode: "full_context" }, event => events.push(event));
  assert.equal(result.meta.translationMode, "full_context", "a remembered DeepSeek preference must not change Gemini's translation mode");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].thinkingMode, undefined, "Gemini thinking settings must not be disabled by a remembered DeepSeek preference");
  assert(!events.some(event => /DeepSeek|快速排版/.test(String(event.message || ""))),
    "Gemini translation must not show a DeepSeek fallback or fast-mode message");
}

async function testLayoutAcceptsNonemptyAnswersWithoutQualityRetries() {
  for (const web of [false, true]) {
    const storage = new MemoryStorage();
    const records = [
      { id: "a", page: 1, type: "text", text: "An English source sentence that the model chooses to keep unchanged for this particular translation." },
      { id: "b", page: 1, type: "text", text: "First distinct source paragraph." },
      { id: "c", page: 1, type: "text", text: "Second distinct source paragraph." },
      { id: "d", page: 1, type: "text", text: "The value is \\(x+y\\)." },
      { id: "e", page: 1, type: "text", text: "Text with a transport artefact." }
    ];
    const answers = { a: records[0].text, b: "模型选择的长译文。".repeat(30), c: "模型选择的长译文。".repeat(30), d: "数值为 x+y。", e: "译文\b内容" };
    let calls = 0;
    const llm = {
      getSettings: () => ({ provider: "gemini", model: "test-model", targetLanguage: "简体中文" }),
      isWebEngineActive: () => web,
      resolveConfig: options => options,
      ensureConfiguredModel: async options => options,
      complete: async () => {
        calls++;
        return { text: JSON.stringify({ translations: records.map(record => ({ id: record.id, text: answers[record.id] })) }) };
      }
    };
    const service = new LayoutTranslationService(storage, llm);
    service.loadLayout = async () => ({ rawText: "nonempty-answer-source" });
    service.extractRecords = async () => records;
    service.extractFormulaContext = async () => [];
    service.buildModel = async (_documentID, translations) => ({ translations: { ...translations } });
    const result = await service.translate("nonempty-answer", { mode: "full_context" });
    assert.equal(calls, 1, "unchanged, expanded, duplicated or formula-different answers must not trigger extra requests");
    assert.deepEqual({ ...result.translations }, { ...answers, e: "译文内容" });
    const cached = await service.translate("nonempty-answer", { mode: "full_context" });
    assert.equal(cached.cached, true, "accepted answers must remain usable from cache without heuristic retranslation");
    assert.equal(calls, 1);
    for (const payload of [{ id: "a", text: "已有译文" }, [{ id: "a", text: "已有译文" }]]) {
      assert.equal(service.parseTranslationResponse(JSON.stringify(payload), records).translations.a, "已有译文");
    }
    const missing = LayoutHelpers.classifyRetryRecords(records, { a: " ", b: "", c: "已有内容", d: "0" });
    assert.deepEqual(missing.map(item => item.record.id), ["a", "b", "e"]);
    assert(missing.every(item => item.reasons.length === 1 && item.reasons[0] === "missing"));
  }
}

async function testLayoutRetriesMissingBlocksAfterRepairOnce() {
  for (const fastMode of [false, true]) {
    for (const finishes of [false, true]) {
      const storage = new MemoryStorage();
      const records = [
        { id: "p001_b0001", page: 1, type: "text", text: "First source block." },
        { id: "p001_b0002", page: 1, type: "text", text: "Second source block." },
        { id: "p001_b0003", page: 1, type: "text", text: "Third source block." },
        { id: "p001_b0004", page: 1, type: "text", text: "The value is \\(x+1\\)." }
      ];
      const calls = [];
      const llm = {
        getSettings: () => ({
          provider: fastMode ? "deepseek" : "gemini", baseURL: "https://example.invalid", model: "test-model",
          apiKey: "test-key", targetLanguage: "简体中文", deepseekFastLayoutTranslation: fastMode
        }),
        resolveConfig: options => options,
        ensureConfiguredModel: async options => options
      };
      const service = new LayoutTranslationService(storage, llm);
      service.loadLayout = async () => ({ rawText: "missing-after-repair-source" });
      service.extractRecords = async () => records;
      service.extractFormulaContext = async () => [];
      service.buildGuide = async () => "";
      service.buildModel = async (_documentID, translations) => ({ translations: { ...translations } });
      service.fastGroupRecords = group => [group];
      service.translateGroup = async (group, _guide, _reference, _documentID, _identity, settings) => {
        calls.push(group.map(record => record.id));
        if (calls.length === 1) {
          return { translations: { p001_b0001: "第一个完整译文。", p001_b0004: "数值。" }, formulaReplacements: {} };
        }
        assert(settings.deferLayoutRetry, "document repairs must not trigger nested retries");
        return {
          translations: calls.length === 2
            ? { p001_b0002: "第二个完整译文。", p001_b0004: "数值。" }
            : finishes ? { p001_b0003: "第三个完整译文。" } : {},
          formulaReplacements: {}
        };
      };
      const result = await service.translate("missing-after-repair", { mode: "full_context" });
      assert.deepEqual(calls, [
        records.map(record => record.id),
        ["p001_b0002", "p001_b0003"],
        ["p001_b0003"]
      ], "allow one extra request for missing blocks, without repeating successful or formula-only blocks");
      assert.equal(result.translations.p001_b0001, "第一个完整译文。");
      assert.equal(result.translations.p001_b0002, "第二个完整译文。");
      assert.equal(result.translations.p001_b0003, finishes ? "第三个完整译文。" : records[2].text,
        "if the last attempt still omits a block, retain the existing source-text fallback");
    }
  }
}

async function testLayoutRetriesFailedTransportGroupOnce() {
  const storage = new MemoryStorage();
  const records = [
    { id: "p001_b0001", page: 1, type: "text", text: "First source block." },
    { id: "p001_b0002", page: 1, type: "text", text: "Second source block." }
  ];
  const attempts = [];
  const warnings = [];
  const llm = {
    getSettings: () => ({
      provider: "gemini", baseURL: "https://example.invalid", model: "test-model",
      apiKey: "not-a-secret", targetLanguage: "简体中文", layoutChunkChars: 0, layoutChunkBlocks: 1
    }),
    resolveConfig: options => options,
    ensureConfiguredModel: async options => options
  };
  const service = new LayoutTranslationService(storage, llm);
  service.loadLayout = async () => ({ rawText: "transport-retry-layout-source" });
  service.extractRecords = async () => records;
  service.extractFormulaContext = async () => [];
  service.buildGuide = async () => "";
  service.buildModel = async (_documentID, translations) => ({ translations: { ...translations } });
  service.translateGroup = async (group, _guide, _reference, _documentID, _identity, settings) => {
    attempts.push({ id: group[0].id, recovery: Boolean(settings.transportRecovery) });
    if (group[0].id === records[0].id && !settings.transportRecovery) {
      throw new Error("JSON.parse: malformed response");
    }
    return { translations: { [group[0].id]: `中文：${group[0].text}` }, formulaReplacements: {} };
  };

  const result = await service.translate("transport-retry-layout", {
    mode: "chunked", layoutChunkChars: 0, layoutChunkBlocks: 1, layoutConcurrency: 1
  }, event => {
    if (event.type === "warning") warnings.push(event.message);
  });
  assert.deepEqual(attempts, [
    { id: records[0].id, recovery: false },
    { id: records[0].id, recovery: true },
    { id: records[1].id, recovery: false }
  ], "a failed group must be retried exactly once with transport recovery enabled");
  assert.equal(result.meta.complete, true);
  assert.equal(Object.keys(result.translations).length, records.length);
  assert(warnings.some(message => message.includes("正在自动重试一次")));
}

async function testLayoutFullContextIgnoresChunkLimits() {
  const storage = new MemoryStorage();
  const records = Array.from({ length: 12 }, (_, index) => ({
    id: `p001_b${String(index + 1).padStart(4, "0")}`,
    page: 1,
    type: "text",
    text: `Source block ${index + 1} contains enough English words to require a real translation.`
  }));
  const seenGroupSizes = [];
  let guideCalls = 0;
  const llm = {
    getSettings: () => ({
      provider: "gemini",
      baseURL: "https://example.invalid",
      model: "test-model",
      apiKey: "not-a-secret",
      targetLanguage: "简体中文",
      translationMode: "full_context",
      layoutChunkChars: 1,
      layoutChunkBlocks: 1,
      layoutConcurrency: 3
    }),
    resolveConfig: options => options,
    ensureConfiguredModel: async options => options
  };
  const service = new LayoutTranslationService(storage, llm);
  service.loadLayout = async () => ({ rawText: "full-context-layout-source" });
  service.extractRecords = async () => records;
  service.extractFormulaContext = async () => [];
  service.buildGuide = async () => {
    guideCalls++;
    return "不应生成";
  };
  service.buildModel = async (_documentID, translations) => ({ translations: { ...translations } });
  service.translateGroup = async group => {
    seenGroupSizes.push(group.length);
    return {
      translations: Object.fromEntries(
        group.map((record, index) => [record.id, `这是第 ${index + 1} 个版面块的完整中文译文。`])
      ),
      formulaReplacements: {}
    };
  };

  const result = await service.translate(
    "full-context-layout",
    { mode: "full_context", layoutChunkChars: 1, layoutChunkBlocks: 1, layoutConcurrency: 3 }
  );
  assert.deepEqual(seenGroupSizes, [records.length], "layout full-context mode must send every layout block in one request");
  assert.equal(guideCalls, 0, "a one-request full-context translation must not build a chunk glossary");
  assert.equal(result.meta.translationMode, "full_context");

  const chunked = await service.translate(
    "full-context-layout",
    { mode: "chunked", layoutChunkChars: 0, layoutChunkBlocks: 1, layoutConcurrency: 3 }
  );
  assert.equal(chunked.cached, false, "switching layout strategy must not reuse the other strategy's final cache");
  assert.deepEqual(
    seenGroupSizes.slice(1),
    Array(records.length).fill(1),
    "layout chunked mode must apply its block grouping limit"
  );
  assert.equal(guideCalls, 1);
  assert.equal(chunked.meta.translationMode, "chunked");
}

async function testLayoutTargetedRetryKeepsPrimaryPrefix() {
  const storage = new MemoryStorage();
  const calls = [];
  const record = {
    id: "p001_b0001",
    page: 1,
    type: "text",
    text: "A sufficiently long English sentence that remains deliberately untranslated for retry validation and layout checking."
  };
  const llm = {
    async complete(messages, options) {
      calls.push(JSON.parse(JSON.stringify(messages)));
      const text = calls.length <= 2
        ? JSON.stringify({ translations: [{ id: record.id, text: record.text }], formula_replacements: [] })
        : JSON.stringify({ translations: [{ id: record.id, text: "这是一段用于重试验证和排版检查的完整中文译文。" }], formula_replacements: [] });
      options.onText?.(text);
      return { text };
    }
  };
  const service = new LayoutTranslationService(storage, llm);
  const result = await service.translateGroup(
    [record],
    "guide",
    "",
    "doc",
    "identity",
    { targetLanguage: "简体中文" },
    0,
    1,
    null,
    null
  );
  assert.equal(calls.length, 1, "the default must not retry an unchanged LLM answer");
  assert.equal(result.translations[record.id], record.text);

  const enabledResult = await service.translateGroup(
    [record], "guide", "", "doc", "identity",
    { targetLanguage: "简体中文", enableUntranslatedCheck: true }, 0, 1, null, null
  );
  assert.equal(calls.length, 2, "a legacy heuristic flag must not retranslate an accepted answer");
  assert.equal(enabledResult.translations[record.id], record.text);

  await service.translateGroup(
    [record], "guide", "", "doc", "identity",
    { targetLanguage: "简体中文", transportRecovery: true }, 0, 1, null, null
  );
  assert(
    String(calls.at(-1)?.[1]?.content || "").includes("Transport recovery notice"),
    "a transport-recovery retry must tell the model about malformed JSON/TeX escaping without exposing host stack traces"
  );
}

async function testLayoutFirstRetryContextPolicy() {
  const storage = new MemoryStorage();
  const calls = [];
  const sourceGroup = [
    { id: "p001_b0001", page: 1, type: "text", text: "First complete source block." },
    { id: "p001_b0002", page: 1, type: "text", text: "Second complete source block with \(x\)." }
  ];
  const llm = {
    async complete(messages) {
      calls.push(JSON.parse(JSON.stringify(messages)));
      return { text: JSON.stringify({ translations: [{ id: "p001_b0002", text: "第二个完整译文，含 \(x\)。" }] }) };
    }
  };
  const service = new LayoutTranslationService(storage, llm);
  const base = {
    targetLanguage: "简体中文",
    deferLayoutRetry: true,
    retryContextGroup: sourceGroup
  };
  await service.translateGroup(
    [sourceGroup[1]], "", "", "doc", "identity",
    { ...base, retryDetails: new Map([[sourceGroup[1].id, { reasons: ["missing"], currentTranslation: "" }]]) },
    0, 1, null, null
  );
  assert.equal(calls[0].length, 3, "the first translation-quality retry must retain its original complete group");
  assert(String(calls[0][1].content).includes(sourceGroup[0].text));

  await service.translateGroup(
    [sourceGroup[1]], "", "", "doc", "identity",
    {
      ...base,
      retryContextGroup: null,
      retryDetails: new Map([[sourceGroup[1].id, { reasons: ["formula-structure"], currentTranslation: "第二个完整译文，含 \(x\)。" }]])
    },
    0, 1, null, null
  );
  assert.equal(calls[1].length, 2, "a formula-only retry must send only the complete affected block");
  assert(!String(calls[1][1].content).includes(sourceGroup[0].text));
}

async function testLayoutFormatRetryIsSurgicalAndBounded() {
  const storage = new MemoryStorage();
  const record = {
    id: "p001_formula",
    page: 1,
    type: "text",
    text: "The value is \\(x+y\\)."
  };
  const calls = [];
  const badJSON = JSON.stringify({ translations: [{ id: record.id, text: "数值为 x+y。" }] });
  const llm = {
    async complete(messages, options) {
      calls.push({ messages: JSON.parse(JSON.stringify(messages)), options });
      return { text: badJSON };
    }
  };
  const service = new LayoutTranslationService(storage, llm);
  const result = await service.translateGroup(
    [record], "", "", "doc", "identity",
    { targetLanguage: "简体中文", enableUntranslatedCheck: false }, 0, 1, null, null
  );
  assert.equal(calls.length, 1, "formula heuristics must not trigger a paid retry for a nonempty answer");
  assert.equal(result.translations[record.id], "数值为 x+y。", "keep the model's original answer");
}

async function testCompleteReferenceCorpus() {
  assert.equal(
    TranslationInternals.compactReferenceMarkdown("Before\n\n![figure](images/a.png)\n\nAfter"),
    "Before\n\n\nAfter"
  );
  const storage = new MemoryStorage();
  await storage.writeText("/refs/reference.md", "# Reference\n\nAcademic wording and complete discourse.");
  const llm = {
    getSettings: () => ({
      provider: "deepseek",
      baseURL: "https://api.deepseek.com",
      model: "deepseek-chat",
      targetLanguage: "简体中文",
      translationReferencePaths: ["/refs/reference.md"]
    })
  };
  const service = new TranslationService(storage, llm);
  const result = await service.buildReferenceCorpus("doc", llm.getSettings(), null, null);
  assert(result.corpus.includes("Academic wording and complete discourse."));
  assert(result.corpus.includes("Full reference corpus 1: reference.md"));
  assert(!result.corpus.includes("/refs/reference.md"), "absolute reference paths must not be sent to the model");
}

function testLayoutReaderIsAvailableBeforeParsing() {
  const pipeline = fs.readFileSync(path.join(root, "src", "pipeline.js"), "utf8");
  const workbench = fs.readFileSync(path.join(root, "src", "workbench.js"), "utf8");
  const controller = fs.readFileSync(path.join(root, "src", "controller.js"), "utf8");

  assert(pipeline.includes('canUseLayoutReader = U.extension(context.filePath) === ".pdf"'));
  assert(pipeline.includes('enableUntranslatedCheck: Boolean(payload.enableUntranslatedCheck)'));
  assert(workbench.includes('data?.item?.readerMode === "stream" ? "stream" : "layout"'));
  assert(workbench.includes('hostCall("save-reader-mode", { mode: "layout" })'));
  assert(workbench.includes('hostCall("save-reader-mode", { mode: "stream" })'));
  assert(workbench.includes('els["layout-mode-button"].disabled = !caps.canUseLayoutReader'));
  assert(!workbench.includes('els["layout-mode-button"].disabled = !caps.hasLayout'));
  assert(controller.includes('options.preview = false'), "the embedded original PDF must retain PDF.js's selectable text layer");
  assert(controller.includes('preview._isReadOnly = () => false'), "the embedded original PDF must retain native annotation interactions");
  assert(controller.includes('const readerWindow = preview._iframeWindow || frame.contentWindow'), "the embedded interactive reader must restore its outer UI for the selection toolbar");
  assert(controller.includes('#reader-ui > div > div:first-child'), "the embedded interactive reader must hide only its toolbar, not its context-menu layer");
  assert(controller.includes('preview._openContextMenu = async'), "the embedded reader must provide a popup host for native PDF context menus");
  assert(controller.includes('type: "native-pdf-selection"'), "native PDF selections must be transported to the workbench Ask AI toolbar");
  assert(workbench.includes('function askNativePDFSelection()'), "the workbench must send a native-PDF selection into the document chat");
  assert(workbench.includes('if (type === "chat-usage")'), "per-turn chat usage must be recorded without opening a notification");
  assert(workbench.includes('sourcePDFAvailable && switchToReferenceMode'), "native-PDF citations must jump in the embedded source pane before falling back to Zotero");
  assert(controller.includes('id = "litmtrans-pdf-reference-focus"'), "embedded PDF citations must restore their selected-page highlight");
  assert(workbench.includes('pdfRects: selection.pdfRects'), "native-PDF selection geometry must persist with the chat reference");
  assert(controller.includes('convertToViewportRectangle'), "native Zotero PDF selections must retain their page-relative highlight geometry");
  assert(controller.includes('pdfReaderView: "both"'), "native Zotero PDF citations must return to the dual-pane workbench view");
}

function testCompletedLayoutCreatesPDFItemAttachments() {
  const controller = fs.readFileSync(path.join(root, "src", "controller.js"), "utf8");
  const workbench = fs.readFileSync(path.join(root, "src", "workbench.js"), "utf8");
  assert(controller.includes('async createLayoutComparisonPDF(sourcePath, translationPath, outputPath)'));
  assert(controller.includes('const translationTitle = `${targetLanguage}-译文-${stem}`;'), "generated translation PDFs must use the target-language prefix without a parser label");
  assert(controller.includes('const comparisonTitle = `${targetLanguage}-译文对照版-${stem}`;'), "generated comparison PDFs must use the target-language prefix without a parser label");
  assert(controller.includes('await this.createGeneratedPDFAttachment(context, translationPath, translationTitle)'));
  assert(controller.includes('await this.createGeneratedPDFAttachment(context, comparisonPath, comparisonTitle)'));
  assert(controller.includes('"generated-pdfs.json"') && !controller.includes('titles.has(Zotero.Items.get(id)?.getField?.("title"))'), "replacement must use generated ownership records instead of matching titles");
  assert(controller.includes('await Zotero.Items.trashTx(existingIDs);'), "confirmed old attachments must be moved to trash together after replacements are saved");
  assert(!controller.includes('item.trashTx()'), "attachment replacement must use Zotero.Items.trashTx(), not a nonexistent item method");
  assert(controller.includes('page.drawPage(embedded,'), "comparison PDF must draw source and translation pages together");
  assert(controller.includes('const normalizePDFBytes = value => value instanceof global.Uint8Array'), "pdf-lib inputs must be normalized into its privileged runtime realm");
  assert(controller.includes('let stableChecks = 0;'), "PDF export must wait for the asynchronous writer to finish reading print DOM");
  assert(controller.includes('if (stableChecks < 12)'), "PDF export must not clean up its print snapshot after only the first written bytes");
  assert(controller.includes('const expectedPages = Math.max(0, Number(payload.expectedPages || 0));'), "printed layout PDFs must verify their expected page count");
  assert(!controller.includes('const contentIndexes = Array.from({ length: expectedPages }, (_, index) => index * 2);'), "page counts alone must never authorize dropping alternating real PDF pages");
  assert(!controller.includes('const layoutScale = Number(payload.layoutScale || 0);'), "layout pages must be paint-scaled before printing instead of rewritten after printing");
  assert(controller.includes('const layoutPDFIdentity = String(payload.layoutIdentity || "")'), "controller must use the completed layout identity provided by the workbench");
  assert(workbench.includes('queueLayoutPDFAttachmentsAfterFinalPublication();'), "final layout event must queue PDF attachment generation");
  assert(workbench.includes('if (result?.meta?.complete === true) queueLayoutPDFAttachmentsAfterFinalPublication();'), "the first completed layout response must provide the PDF-generation fallback");
  assert(controller.includes('await this.storage.setDocumentMeta(context.documentID, { layoutPDFIdentity, tablePDFPending: false, imagePDFPending: false })'), "completed PDF exports must persist their identity and resolve pending media changes");
  assert(workbench.includes('withLayoutPaintPrintRoot((expectedPages, layoutPaper, pdfLinks, pdfPositions) =>'), "automatic PDF generation must reuse the same complete-page print root as manual export");
  assert(workbench.includes('async function waitForLayoutPDFReady()'), "PDF exports must wait for the translated layout to finish fitting");
  assert(workbench.includes('if (!await waitForLayoutPDFReady()) return null;'), "automatic attachment exports must defer while the fitting mask is active");
  assert(workbench.includes('async function withLayoutPaintPrintRoot(callback,'), "PDF export must build an isolated complete-page print root");
  assert(workbench.includes('const clone = page.cloneNode(true);'), "PDF export must retain the complete fitted page DOM");
  assert(workbench.includes('const printScale = 96 / 72;'), "source-point page coordinates must be converted to the 96dpi print canvas before printing");
  assert(workbench.includes('clone.style.transform = `scale(${printScale})`;'), "the complete page must receive one paint-only scale without rebuilding text or formulas");
  assert(workbench.includes('sheet.style.height = `${Math.max(1, printPaper.height - 1)}px`;'), "the paint container must absorb custom-paper quantization without a continuation page");
  assert(workbench.includes('contain:layout paint'), "each complete print page must contain scaled paint to prevent a blank continuation page");
  assert(workbench.includes('hostCall("export-pdf", { pane, layout: true, expectedPages, layoutPaper })'), "manual PDF export must use the same already-scaled print DOM as automatic export");
  assert(workbench.includes('document.body.dataset.printLayout = "false";'), "only stream exports may enable the legacy live-DOM print stylesheet");
  assert(workbench.includes('hostCall("create-layout-pdf-attachments", { layoutIdentity, parseRevisionID, targetLanguage, expectedPages, layoutPaper, pdfLinks, pdfPositions, replaceExisting })'), "attachment exports must carry the fitted navigation, parse origin, language and replacement consent");
  assert(!workbench.includes('page:litmtransFrozen${index}'), "frozen PDF pages must not use Gecko's named-page continuation path");
  assert(!controller.includes('page.setSize(width, height);'), "all layout pages must retain the same common print sheet instead of restoring mixed source MediaBoxes");
  assert(!controller.includes('layoutPageSizes'), "mixed per-page source sizes must not be sent into post-print PDF rewriting");
  assert(Number(workbench.match(/const LAYOUT_PDF_EXPORT_REVISION = (\d+);/)[1]) >= 23,
    "an exporter change must replace stale generated PDF attachments without rerunning translation");
  assert(controller.includes('settings.paperWidth = paperWidth / 96;'), "layout PDF printing must explicitly set the native paper width instead of falling back to Letter");
  assert(controller.includes('settings.paperHeight = paperHeight / 96;'), "layout PDF printing must explicitly set the native paper height instead of falling back to Letter");
  assert(!controller.includes('settings.paperName ='), "layout PDF printing must not add unsupported properties to Zotero's WrappedNative print settings");
  assert(workbench.includes('transform:scale(${printScale}) !important;'), "text and KaTeX must remain in one inline layout and receive the same paint transform");
  assert(!workbench.includes('hostCall("export-pdf", { pane, layout: true, expectedPages, layoutScale:'), "layout PDF export must not request post-print content scaling");
  assert(workbench.includes('retranslationCount = Number(state.data?.layout?.meta?.retranslationCount || 0)'), "layout PDF export identity must incorporate retranslation revisions");
  const layout = fs.readFileSync(path.join(root, "src", "layout.js"), "utf8");
  assert(layout.includes('retranslationCount: Number(current.meta?.retranslationCount || 0) + 1'), "forced retranslations must increment retranslationCount");
  const workbenchCSS = fs.readFileSync(path.join(root, "src", "workbench.css"), "utf8");
  assert(workbenchCSS.includes('body[data-print-pane] .toast-region,'), "print output must exclude transient completion toasts");
}

async function testWebMachineRetranslationIncrementsPDFRevision() {
  for (const provider of ["edge_local", "free_machine"]) {
    const documentID = "1-FREE-MACHINE";
    const stored = new Map();
    const paths = {
      root: "/test/free-machine",
      translations: "/test/free-machine/translations.json",
      formulaReplacements: "/test/free-machine/formula.json",
      meta: "/test/free-machine/meta.json"
    };
    let translationText = "第一版译文";
    let translationCalls = 0;
    let failTranslation = false;
    const events = [];
    const storage = {
      path: (...parts) => parts.join("/"),
      temporaryDir: () => "/test/staging",
      ensureDir: async () => {},
      readJSON: async (file, fallback) => stored.has(file) ? stored.get(file) : fallback,
      writeJSON: async (file, value) => { stored.set(file, JSON.parse(JSON.stringify(value))); },
      publishFilesAtomically: async entries => {
        for (const entry of entries) {
          assert(stored.has(entry.source), "the staged translation files must exist before publication");
          stored.set(entry.destination, stored.get(entry.source));
        }
      },
      remove: async () => {}
    };
    const service = {
      storage,
      paths: () => paths,
      webMachine: {
        translateRecords: async () => {
          translationCalls++;
          if (failTranslation) throw new Error("simulated machine translation failure");
          return { p001_b0001: translationText };
        }
      },
      loadLayout: async () => ({ rawText: "Source text" }),
      extractRecords: async () => [{ id: "p001_b0001", type: "text", text: "Source text" }],
      tableRequestPlan: () => ({ ids: new Set(), records: [], tables: [] }),
      imageRequestPlan: async () => ({ ids: new Set(), records: [], images: [] }),
      loadTranslations: async () => ({
        meta: stored.get(paths.meta) || null,
        translations: stored.get(paths.translations) || {},
        formulaReplacements: stored.get(paths.formulaReplacements) || {}
      }),
      saveTableTranslations: async () => ({ tables: [] }),
      saveImageTranslations: async () => ({ images: [] }),
      publishTranslationResult: LayoutTranslationService.prototype.publishTranslationResult,
      buildModel: async () => ({ pages: [{ blocks: [] }] })
    };
    const settings = { provider, targetLanguage: "简体中文", sourceLanguage: "en", machineSourceLanguage: "en", translateTables: false };
    const run = force => LayoutTranslationService.prototype.translateWebMachine.call(
      service, documentID, { ...settings, force }, event => events.push(event), null
    );
    const initial = await run(false);
    assert.equal(initial.meta.retranslationCount, undefined, "first-time machine translation must retain the legacy PDF identity");
    assert.equal(events.at(-1).meta.identity, initial.meta.identity, "the final publication event must carry persisted translation metadata");
    translationText = "第二版译文";
    const second = await run(true);
    assert.equal(second.meta.retranslationCount, 1, "first forced retranslation must advance the PDF export identity");
    assert.equal(stored.get(paths.meta).retranslationCount, 1, "the new revision must be persisted");
    assert.equal(events.at(-1).meta.retranslationCount, 1, "PDF generation must receive the revision in the completion event");
    translationText = "第三版译文";
    const third = await run(true);
    assert.equal(third.meta.retranslationCount, 2, "successive forced retranslations must advance monotonically");
    assert.equal(events.at(-1).meta.retranslationCount, 2);
    const cached = await run(false);
    assert.equal(cached.cached, true);
    assert.equal(cached.meta.retranslationCount, 2, "cache hits must not generate a new revision");
    assert.equal(events.at(-1).meta.retranslationCount, 2, "cached completion must still publish metadata");
    assert.equal(translationCalls, 3, "cache reuse must avoid repeated machine translation");
    failTranslation = true;
    await assert.rejects(run(true), /simulated machine translation failure/);
    assert.equal(stored.get(paths.meta).retranslationCount, 2, "a failed retranslation must preserve the last published revision");
  }
}

function testLayoutBodyLeadingIsSlightlyRelaxed() {
  const layout = fs.readFileSync(path.join(root, "src", "layout.js"), "utf8");
  assert(layout.includes('Math.min(1.28, Math.max(1.22, inferredBodyStyle[1] + .06))'),
    "translated body leading must preserve the Python render_translated_layout formula");
}

function testLayoutCapacityUsesTranslatedText() {
  const layout = fs.readFileSync(path.join(root, "src", "layout.js"), "utf8");
  assert(layout.includes("function translatedFlowPlainText(part)"));
  assert(layout.includes("Math.floor((text.length - first + full - 1) / full)"),
    "stream wrapping must preserve Python's floating-point floor expression");
  assert(layout.includes('part?.translatedText || part?.text'));
  assert(layout.includes(".map(translatedFlowPlainText)"),
    "stream capacity must measure the translation that the browser renders");
  assert.equal(
    LayoutHelpers.translatedFlowPlainText({ translatedText: "正文<sup>12</sup>与\\(x &gt; 1\\)" }),
    "正文 12 与\\(x &gt; 1\\)",
    "capacity text must match Python body_text_from_html tag spacing and entity preservation"
  );
  assert.equal(LayoutHelpers.fixedLayoutFontSize("chart_caption"), 7.6);
  assert.equal(LayoutHelpers.fixedLayoutFontSize("table_footnote"), 7.2);
  assert.equal(LayoutHelpers.fixedLayoutFontSize("image_footnote"), 7.2);
  assert(layout.includes("cached.version === 13"));
  assert(layout.includes("version: 13"));
  assert(layout.includes("String(record?.translatedText || text)"),
    "absolute title and caption estimates must see the text that is rendered");
}

function testLayoutCollisionGeometryUsesSourcePdfCoordinates() {
  const workbench = fs.readFileSync(path.join(root, "src", "workbench.js"), "utf8");
  assert(workbench.includes('node.dataset.fitBandRatio = "0.120"'),
    "caption blocks must preserve Python's frame-relative fit band");
  assert(workbench.includes('table_caption|table_footnote|chart_caption|image_caption|image_footnote'),
    "image footnotes must use the caption fit band");
  assert(workbench.includes("tuneCaptionGroup('.layout-block.type-image_footnote');"),
    "image footnotes must participate in caption collision iteration");
  assert(workbench.includes("function layoutPageCoordinateScale(page)"),
    "the canonical reader page needs an explicit source-coordinate conversion");
  assert(workbench.includes("/ scaleX / coordinateScale"));
  assert(workbench.includes("/ scaleY / coordinateScale"));
  assert(workbench.includes("const pageWidth = layoutPageSourceSize(page).width"));
  assert(workbench.includes("rect.right > pageSize.width + 1.5"));
  assert(workbench.includes("rect.bottom > pageSize.height + 1.5"));
}

function testLayoutComposesAtSourcePdfDimensions() {
  const workbench = fs.readFileSync(path.join(root, "src", "workbench.js"), "utf8");
  const css = fs.readFileSync(path.join(root, "src", "workbench.css"), "utf8");
  assert(workbench.includes('const canonicalWidth = Math.max(1, Number(page.width) || 1)'));
  assert(workbench.includes('node.dataset.layoutFontScale = "1"'));
  assert(workbench.includes('pageNode.style.setProperty("--layout-scale", "1")'));
  assert(!workbench.includes('node.dataset.layoutFontScale = String(920 /'),
    "920px must remain a display limit rather than a second layout coordinate system");
  assert(css.includes("width: var(--layout-canonical-width, 612px)"));
  assert(css.includes(".layout-line-debug-box { position: absolute; z-index: 5; display: none;"));
  assert(css.includes(".layout-debug .layout-line-debug-box { display: block; }"),
    "original MinerU line boxes must never leak into the production reader");
}

function testBundledSourceHanSerif() {
  const css = fs.readFileSync(path.join(root, "src", "workbench.css"), "utf8");
  const font = path.join(root, "assets", "fonts", "SourceHanSerifCN-Regular.ttf");
  const license = path.join(root, "assets", "fonts", "LICENSE-SourceHanSerif.txt");

  assert(fs.existsSync(font), "the reading font must be shipped with the plugin");
  assert(fs.statSync(font).size > 10_000_000, "the bundled font must not be a placeholder");
  assert(fs.existsSync(license), "the bundled font license must be shipped with the plugin");
  assert(css.includes('font-family: "LitMTrans Source Han Serif"'), "the reader must declare its bundled font face");
  assert(css.includes('url("../assets/fonts/SourceHanSerifCN-Regular.ttf")'), "the reader must load the bundled font asset");
  assert(css.includes(".layout-block .katex { font-size: 100%; }"),
    "KaTeX must use the Python MathJax root scale inside layout blocks");
  assert(css.includes('.katex:not(.katex-display) { font-size: 92%; }'),
    "translated body formulas must preserve Python's optical scale");
}

function testLayoutMultiPassTargetedRetryWithErrorFeedback() {
  const layoutCode = fs.readFileSync(path.join(root, "src", "layout.js"), "utf8");
  assert(
    layoutCode.includes('RETRY_REASON_DESCRIPTIONS'),
    "layout service must define RETRY_REASON_DESCRIPTIONS for mapping block errors"
  );
  assert(
    layoutCode.includes("retry_reasons: reasons || []"),
    "layout retry payload must include heuristic retry reasons for LLM"
  );
  assert(
    layoutCode.includes('const maxAttempts = 1;'),
    "group retry loop must issue at most one targeted repair"
  );
  assert(
    layoutCode.includes('attempt === 1 && !retryFormatOnly ? primaryMessages'),
    "only non-format first retries may retain the complete source-group context"
  );
  assert(
    layoutCode.includes("not factual conclusions; they can be false positives or false negatives"),
    "layout retry prompt must describe automated quality signals as fallible heuristics"
  );
  assert(
    layoutCode.includes('repair_mode: isFormatOnlyRetryReasons(reasons)'),
    "layout retry payload must distinguish symbol-format-only repairs"
  );
  assert(
    layoutCode.includes('const maxDocumentRetryPasses = 2;'),
    "document recovery may add only one missing-block pass after the targeted repair"
  );
}

function testLayoutFitParityForTitlesAndGlyphCollision() {
  const layoutCode = fs.readFileSync(path.join(root, "src", "layout.js"), "utf8");
  const workbenchCode = fs.readFileSync(path.join(root, "src", "workbench.js"), "utf8");
  const workbenchCSS = fs.readFileSync(path.join(root, "src", "workbench.css"), "utf8");
  assert(
    layoutCode.includes("bboxHeight(block.bbox) >= Math.max(24, pageHeight * .035)"),
    "layout model must use desktop-equivalent geometry for later article titles"
  );
  assert(workbenchCode.includes("function runLayoutParityEngine(pageWraps = null, persist = false)"),
    "the runtime reader must have one named Python-parity layout engine");
  assert(workbenchCode.includes("const MAX_CONSECUTIVE_LAYOUT_FIT_PASSES = 2;"),
    "a feedbacking page-size observer must not monopolize the Zotero UI thread with unbounded fits");
  assert(workbenchCode.includes("const observerTarget = documentRoot || wrap;")
    && workbenchCode.includes("observer.observe(observerTarget)"),
  "layout resizes must observe the reader width, not each height-mutating page wrapper");
  assert(workbenchCode.includes("const MAX_FINAL_COLLISION_REPAIRS_PER_NODE = 192;"),
    "one malformed text frame must have a local final-audit repair limit");
  assert(workbenchCode.includes("let scanIndex = 0;")
    && workbenchCode.includes("textCollisionDetails([candidate], options)")
    && workbenchCode.includes("while (scanIndex < nodes.length)"),
  "final collision safety must recheck only the source that just moved instead of rescanning every page");
  assert(!workbenchCode.includes("for (let safety = 0; safety < 3000; safety += 1)"),
    "the old 3,000-pass whole-document final collision scan must not return");
  assert(layoutCode.includes("if (isMainTitle) {\n        // A title remains the article's main title"),
    "main-title classification must not depend on whether a publisher first page exposes a body stream");
  assert(layoutCode.includes("cached.version === 13"),
    "models compiled before page furniture restoration must be rebuilt");
  assert(!workbenchCode.includes("function runPythonParityFit("),
    "the previous parity-engine name must not leave a second callable engine behind");
  assert(workbenchCode.includes("function rectUnion(rects)"),
    "the parity fitter must define the rendered-text union helper used by title recovery");
  assert(workbenchCode.includes("contentBounds: contentGeometry.bounds"),
    "the parity fitter must retain the union broad phase before exact glyph collision tests");
  assert(Number(workbenchCode.match(/const fitCacheVersion = 'layout-fit-v(\d+)/)[1]) >= 56,
    "the parity engine must invalidate styles created before final body style inheritance");
  const shortTitleRepair = workbenchCode.slice(
    workbenchCode.indexOf("function keepShortTitlesOnOneLine(selector, options = {})"),
    workbenchCode.indexOf("// Monotone collision-constrained growth")
  );
  assert(shortTitleRepair.includes("renderedTextLineCount(node) <= 1")
    && !shortTitleRepair.includes("dataset.originalLines"),
  "short-title repair must use actual rendered lines instead of MinerU's single-line label");
  assert(shortTitleRepair.includes("node.style.whiteSpace = 'nowrap';")
    && shortTitleRepair.includes("borrowedWidth > maxBorrowPx")
    && shortTitleRepair.includes("requiredWidth / ownWidth > maxWidthRatio"),
  "short-title repair must remain a tightly bounded no-wrap exception");
  assert(shortTitleRepair.includes("requiredWidth * coordinateScale")
    && shortTitleRepair.includes("textCollisionDetails([node]")
    && shortTitleRepair.includes("avoidPageOverflow: true"),
  "short-title borrowing must use Zotero page scaling and exact collision safety");
  assert(workbenchCode.includes("keepShortTitlesOnOneLine('.layout-block.type-title:not(.main-title)'"),
    "short-title borrowing must exclude article titles and ordinary text blocks");
  assert(workbenchCode.includes("fitLayoutFormulas(pages);\n    const titleClusters = runLayoutParityEngine(wraps, false);"),
    "formula boxes must converge before they become barriers for the text fitter");
  assert(workbenchCode.includes('formula.style.width = "max-content"'));
  assert(workbenchCode.includes('formula.style.maxWidth = "none"'),
    "equation fitting must measure intrinsic formula content rather than a capped wrapper");
  assert(workbenchCode.includes("const availableWidth = Math.max(1, blockRect.width - 4);"),
    "formula fitting must retain the original width-only rule");
  assert(!workbenchCode.includes("const availableHeight = Math.max(1, blockRect.height - 2);"),
    "equation numbering must not add a formula-height fitting rule");
  assert(workbenchCSS.includes(".layout-block.layout-formula { display: grid; place-items: center; overflow: visible; text-align: center; }"),
    "equation numbering must not clip formula or neighboring text frames");
  const flowRule = workbenchCSS.match(/\.layout-flow-stream\s*\{([^}]*)\}/)?.[1] || "";
  assert(/\boverflow:\s*visible;/.test(flowRule),
    "layout flow streams must expose collision-safe text that extends beyond MinerU's source bbox");
  assert(workbenchCode.includes(".mjx-assistive-mml, .katex-mathml"));
  assert(workbenchCode.includes("!parent.closest('.katex-html')"),
    "KaTeX's visible aria-hidden HTML glyphs must be measured while its hidden MathML is excluded");
  assert(workbenchCode.includes("const firstLineTopCollision = !isBodyText"));
  assert(workbenchCode.includes("lineRatio = Math.min(1.85, lineRatio + 0.025)"),
    "top-edge glyph collisions must move the first baseline down instead of farther up");
  assert(workbenchCode.includes("const overflowTolerance = 1.5 * coordinateScale"),
    "canonical-page height measurements must scale the Python source-pixel tolerance");
  assert(workbenchCode.includes("snapshot?.version !== LAYOUT_FIT_SNAPSHOT_VERSION")
    && workbenchCode.includes("snapshot.pages.length !== requested.length")
    && workbenchCode.includes("return restored;"),
    "the runtime must reject old or partial snapshots instead of mixing per-page solves");
  assert(workbenchCode.includes('if (fittedTranslation) reflectAutomaticLayoutFont(els["translation-layout"])'),
    "every automatic refit must publish its final body font to the control");
  assert(workbenchCode.includes("node.dataset.originalLines = originalLineCount > 1 ? \"multi\" : \"single\""),
    "absolute text blocks must expose Python's original-lines contract to the fitter");
  assert(layoutCode.includes("lineCount: Math.max(1, Number(block._layout_original_line_count"),
    "the restored absolute-text model must retain original line counts");
  assert(workbenchCode.includes("refreshLayoutPageScales(pageWraps);\n      resetBodyIterationInspection"),
    "the core parity engine must preserve Python's scale-before-glyph-measurement call order");
  assert(workbenchCode.includes("function continueUnderfilledNodes(nodes, options)"),
    "the runtime reader must retain Python's second body-text iteration");
  assert(workbenchCode.includes("reason=line-backoff-exhausted"),
    "a failed body-text growth round must roll back instead of shrinking one body block");
  assert(workbenchCode.includes("collisionMinLineRatio: 1.1")
    && workbenchCode.includes("const sourceMinLineRatio = source.dataset.equationDense === '1' ? 1.02 : minLineRatio;")
    && workbenchCode.includes("const minLineRatio = source.dataset.equationDense === '1' ? 1.02 : 1.1;"),
  "collision recovery must preserve readable leading except for short equation-dense body text");
  assert(workbenchCSS.includes('.layout-flow-stream.equation-dense { line-height: 1.04 !important; }'),
    "short body text between equations must retain its compact leading");
  assert(workbenchCode.includes("bodyColumnIndependentFit: true"),
    "body-text fitting must preserve Python's independent-column rule");
  assert(workbenchCode.includes("function enforceFinalTextCollisionSafety(pages = null)"),
    "the runtime reader must retain Python's final glyph-level safety audit");
  assert(workbenchCode.includes("function syncInheritedBodyFontToBodyGroup()")
    && workbenchCode.includes("syncInheritedBodyFontToBodyGroup();"),
  "single-column short transitions must inherit the final shared body font before the final audit");
  assert(workbenchCode.includes("const ALLOW_INHERITED_BODY_FONT_BACKOFF = true;")
    && workbenchCode.includes("if (ALLOW_INHERITED_BODY_FONT_BACKOFF && isInheritedBodyText"),
  "the final audit must allow only a colliding inherited transition to shrink locally");
  assert(
    workbenchCode.includes("if (firstBad === -1 && lastOk < ticks)")
      && workbenchCode.includes("if (collides(at(ticks))) firstBad = ticks;"),
    "galloping font search must probe its unvisited tail before accepting the maximum size"
  );
  assert(workbenchCode.includes("runLayoutParityEngine(wraps, false);"),
    "fitLayoutPages must route normal rendering through the sole parity engine");
  assert(workbenchCSS.includes(".layout-debug .layout-flow-stream[data-debug-label]::after"),
    "fit diagnostics must be visible only in explicit layout-debug mode");
  assert(workbenchCSS.includes(".layout-fit-pending .layout-page-wrap {\n  /* The fitter measures real Range glyph rectangles"),
    "pending layout pages must stay measurable while their paint is masked");
  assert(workbenchCSS.includes(".layout-fit-measuring .layout-page-wrap {")
    && workbenchCSS.includes("content-visibility: visible;")
    && workbenchCode.includes('root.classList.add("layout-fit-measuring")')
    && workbenchCode.includes('root.classList.remove("layout-fit-measuring")'),
    "every cold or later document-wide fit must materialize off-screen page glyphs");
  assert(!workbenchCSS.includes(".layout-fit-pending .layout-page-wrap { visibility: hidden; }"),
    "visibility:hidden must never erase glyphs from the collision fitter");
  assert(workbenchCode.includes("if (!visiblePages.length) return false;"),
    "a hidden translated pane must not be treated as a completed layout fit");
  assert(workbenchCode.includes("function scheduleLayoutPaneSettle(container, scroll, renderVersion, position = null)"),
    "translated layouts must retain a versioned settle task until visible measurement succeeds");
  assert(workbenchCode.includes('classList.contains("layout-fit-pending")'),
    "showing a previously hidden translated pane must resume its document-wide fit");
  assert(!workbenchCSS.includes("\n.layout-flow-stream[data-debug-label]::after,"),
    "fit diagnostics must never leak into ordinary reader pages");
}

function testAbstractRecognitionAndBodyProtection() {
  const source = fs.readFileSync(path.join(root, 'src/workbench.js'), 'utf8');
  const helpers = source.slice(source.indexOf('  function abstractBlockIDs(model) {'), source.indexOf('  function buildLayoutDocument('));
  const detect = vm.runInNewContext(`${helpers}\nabstractBlockIDs`);
  const block = (id, type, text) => ({ id, type, text });
  for (const text of ['Abstract This paper describes a method.', 'Abstract\nThis paper describes a method.', 'Abstract. This paper describes a method.', 'Abstract—This paper describes a method.', '摘要：本文介绍方法。', '摘要\n本文介绍方法。']) {
    assert.deepEqual(Array.from(detect({ pages: [{ blocks: [block('a', 'text', text), block('end', 'text', 'Index Terms—Methods'), block('b', 'text', 'Body')] }] })), ['a']);
  }
  for (const text of ['Abstract', '1. Abstract', 'I. ABSTRACT', '摘 要']) {
    assert.deepEqual(Array.from(detect({ pages: [{ blocks: [block('heading', 'title', text), block('a', 'text', 'Summary'), block('end', 'text', '1. Motivation'), block('b', 'text', 'Body')] }] })), ['a']);
  }
  assert.deepEqual(Array.from(detect({ pages: [
    { blocks: [block('heading', 'title', 'Abstract'), block('a', 'text', 'Summary')] },
    { blocks: [block('b', 'text', 'Body on a later page without a heading')] }
  ] })), ['a']);
  const blocks = [block('heading', 'title', 'Abstract'), block('a', 'text', 'Summary'), block('body', 'text', 'Classified body'), block('following', 'text', 'Following body')];
  assert.deepEqual(Array.from(detect({ pages: [{ blocks, restoration: { streams: [{ styleKind: 'body_text', items: [{ id: 'merged', parts: [{ id: 'body' }] }] }] } }] })), ['a']);
  assert.deepEqual(Array.from(detect({ pages: [{ blocks: [block('heading', 'title', 'Abstract'), block('body', 'body_text', 'Body'), block('following', 'text', 'Following body')] }] })), []);
  const guard = vm.runInNewContext(`${helpers}\nshouldAdjustAbstractFont`);
  assert.equal(guard({ dataset: { abstractBody: '1', styleKind: 'body_text' } }), false);
  assert.equal(guard({ dataset: { abstractBody: '1', blockKind: 'body_text' } }), false);
  assert.equal(guard({ dataset: { styleKind: 'text' } }), false);
  const nodes = [
    { dataset: { abstractBody: '1', styleKind: 'text', layoutFontScale: '1' }, style: { fontSize: '10px' } },
    { dataset: { abstractBody: '1', styleKind: 'text', layoutFontScale: '2' }, style: { fontSize: '20px' } },
    { dataset: { abstractBody: '1', styleKind: 'body_text' }, style: { fontSize: '10px' } },
    { dataset: { abstractBody: '1', blockKind: 'body_text' }, style: { fontSize: '10px' } }
  ];
  const clearanceSource = source.slice(source.indexOf('  function applyFinalTextClearance('), source.indexOf('  function titleFrameFill('));
  vm.runInNewContext(`${clearanceSource}\napplyFinalTextClearance(new Map())`, {
    shouldAdjustAbstractFont: guard, scopedNodes: () => nodes,
    isOrdinaryMultilineText: () => false,
    layoutControlFontSize: node => parseFloat(node.style.fontSize) / Number(node.dataset.layoutFontScale || 1)
  });
  assert.deepEqual(nodes.map(node => node.style.fontSize), ['9.50px', '19.00px', '10px', '10px']);
  const manualStart = source.indexOf('  function applyLayoutBodyFont(pages) {');
  const manualSource = source.slice(manualStart, source.indexOf('  function applyLayoutFitSnapshot(', manualStart));
  const manual = vm.runInNewContext(`${manualSource}\napplyLayoutBodyFont`, { state: { layoutFontPt: 9 } });
  manual([{ querySelectorAll: () => [nodes[2]] }]);
  assert.equal(nodes[2].style.fontSize, '12.00px', 'manual body font must ignore an erroneous abstract marker and convert pt to px');
}

function testFinalTextClearanceBoundaries() {
  const source = fs.readFileSync(path.join(root, 'src/workbench.js'), 'utf8');
  const helpers = source.slice(source.indexOf('  function isOrdinaryMultilineText('), source.indexOf('  function titleFrameFill('));
  let peers = [];
  const page = { querySelectorAll: () => peers };
  const makeNode = (kind, box, font = 12.5, scale = 1) => ({
    dataset: { styleKind: kind === 'body' ? 'body_text' : 'text', layoutFontScale: String(scale) },
    style: { fontSize: `${font * scale}px`, lineHeight: '1.015' }, box,
    closest: () => page,
    matches: selector => selector.startsWith('.layout-title')
      ? ['title', 'caption'].includes(kind) : ['ordinary', 'body', 'caption'].includes(kind)
  });
  const api = vm.runInNewContext(`${helpers}\n({stoppedAtNextLowerBlock, applyFinalTextClearance})`, {
    scopedNodes: () => peers.filter(n => n.dataset.abstractBody === '1'),
    shouldAdjustAbstractFont: n => n.dataset.abstractBody === '1' && n.dataset.styleKind !== 'body_text',
    elementBoxInPage: n => n.box,
    horizontalBoxesOverlap: (a, b, tolerance) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > tolerance,
    layoutControlFontSize: n => parseFloat(n.style.fontSize) / Number(n.dataset.layoutFontScale || 1)
  });
  const own = { left: 10, right: 100, top: 10, bottom: 100 };
  const lower = { left: 10, right: 100, top: 110, bottom: 130 };
  const node = makeNode('ordinary', own);
  const blocker = makeNode('title', lower);
  peers = [node, blocker];
  const result = { fontSize: 12.5, stopReason: 'block-overlap', collision: { source: node, blocker, rect: { bottom: 115 } } };
  assert.equal(api.stoppedAtNextLowerBlock(node, result), true);
  assert.equal(api.stoppedAtNextLowerBlock(node, { ...result, stopReason: 'max-font' }), false);
  assert.equal(api.stoppedAtNextLowerBlock(node, { ...result, collision: { ...result.collision, blocker: null } }), false);
  for (const box of [{ ...lower, top: 0, bottom: 8 }, { ...lower, left: 110, right: 200 }]) {
    blocker.box = box;
    assert.equal(api.stoppedAtNextLowerBlock(node, result), false);
  }
  blocker.box = lower;
  peers.push(makeNode('title', { ...lower, top: 103 }));
  assert.equal(api.stoppedAtNextLowerBlock(node, result), false, 'must stop at the nearest lower block');
  peers.pop();
  const body = makeNode('body', own), caption = makeNode('caption', own), title = makeNode('title', own);
  for (const protectedNode of [body, caption, title]) {
    assert.equal(api.stoppedAtNextLowerBlock(protectedNode, { ...result, collision: { ...result.collision, source: protectedNode } }), false);
  }
  const repaired = makeNode('ordinary', own, 12.25);
  const scaled = makeNode('ordinary', own, 12.5, 2);
  const abstract = makeNode('ordinary', own);
  abstract.dataset.abstractBody = '1';
  peers.push(abstract);
  const fitted = new Map([node, body, caption, title, repaired, scaled, abstract].map(n => [n, 12.5]));
  api.applyFinalTextClearance(fitted);
  assert.equal(node.style.fontSize, '12.00px');
  assert.equal(node.style.lineHeight, '1.015');
  assert.equal(scaled.style.fontSize, '24.00px');
  assert.equal(abstract.style.fontSize, '12.00px', 'abstract must not shrink twice');
  assert.equal(repaired.style.fontSize, '12.25px', 'final repairs must not receive another reduction');
  for (const n of [body, caption, title]) assert.equal(n.style.fontSize, '12.5px');
  api.applyFinalTextClearance(new Map([[node, 12.5]]));
  assert.equal(node.style.fontSize, '12.00px', 'ordinary clearance must not accumulate');
  assert(source.indexOf('      applyFinalTextClearance(fittedTexts);') > source.indexOf('      enforceFinalTextCollisionSafety();'));
}

function testDualColumnBodyFontCandidateProtection() {
  const source = fs.readFileSync(path.join(root, 'src/workbench.js'), 'utf8');
  const helper = source.slice(source.indexOf('  function dualColumnBodyFontCandidates('), source.indexOf('  function buildLayoutDocument('));
  const find = vm.runInNewContext(`${helper}\ndualColumnBodyFontCandidates`, { Layout: LayoutHelpers });
  const prose = 'According to the theory, researchers measured atmospheric turbulence using repeated observations. The structure function can be calculated from the wind speed fluctuation term, and these measurements provide evidence for the relationship between energy dissipation and atmospheric motion.';
  const stream = (box, styleKind = 'text') => ({ bbox: box, styleKind, debugRole: styleKind === 'text' ? 'text' : 'merged_body',
    items: [{ id: 'candidate', kind: 'text', text: prose, originalLineCount: 20 }] });
  const candidate = stream([42, 99, 290, 722]);
  const baseline = stream([302, 62, 550, 471], 'body_text');
  const model = { pages: [
    { index: 1, width: 595, height: 842, restoration: { streams: [stream([43, 340, 289, 665], 'body_text')] } },
    { index: 2, width: 595, height: 842, restoration: { streams: [candidate, baseline] } }
  ] };
  const original = JSON.stringify(model);
  assert.deepEqual([...find(model)], [candidate]);
  assert.equal(JSON.stringify(model), original, 'marking must not mutate the cached model or merge streams');
  const cases = [
    m => { m.pages[1].index = 1; },
    m => { m.pages[0].restoration.streams = []; m.pages[1].restoration.streams[1].styleKind = 'text'; },
    m => { m.pages[1].restoration.streams.pop(); },
    m => { m.pages[1].restoration.streams[0].bbox = [195, 99, 576, 722]; },
    m => { m.pages[1].restoration.streams[0].items[0].text = 'Figure 2. ' + prose; },
    m => { m.pages[1].restoration.streams[0].items[0].fromList = true; },
    m => { m.pages[1].restoration.streams[0].items[0].originalLineCount = 3; },
    m => { m.pages[1].restoration.streams[0].refsOnly = true; }
  ];
  for (const change of cases) {
    const m = JSON.parse(original); change(m);
    assert.equal(find(m).size, 0);
  }
}

function testOffsetSingleColumnBodyProfile() {
  const source = fs.readFileSync(path.join(root, 'src/workbench.js'), 'utf8');
  const helper = source.slice(source.indexOf('  function offsetSingleColumnBodyProfile('), source.indexOf('  function promoteOffsetBodyNode('));
  const find = vm.runInNewContext(`${helper}\noffsetSingleColumnBodyProfile`, { Layout: LayoutHelpers });
  const prose = 'The researchers measured atmospheric turbulence using repeated observations over several years. These measurements provide evidence for the relationship between energy dissipation and atmospheric motion and explain the observed variation across different regions.';
  const stream = (id, bbox, text = prose, lines = 8) => ({ styleKind: 'text', debugRole: 'text', bbox,
    items: [{ id, kind: 'text', text, originalLineCount: lines, fontEstimate: 9.2 }] });
  const pages = [1, 2, 3].map(index => ({ index, width: 600, height: 800, restoration: { streams: [
    stream(`long${index}`, [192, 80, 564, 260]), stream(`other${index}`, [192, 300, 564, 490]),
    stream(`short${index}`, [192, 530, 550, 560], 'These measurements were collected from the same location.', 2),
    stream(`caption${index}`, [192, 600, 564, 650], 'Figure 2. ' + prose),
    stream(`side${index}`, [32, 80, 155, 260], 'Funding: ' + prose)
  ] } }));
  const model = { pages }; const original = JSON.stringify(model);
  const profile = find(model);
  assert.equal(profile.roles.size, 6, 'recover long and short paragraphs only in the repeated main lane after page one');
  assert.equal(profile.sourceFont, 9.2);
  assert.equal(profile.roles.get(pages[1].restoration.streams[2]), 'candidate');
  assert.equal(JSON.stringify(model), original, 'runtime marking must preserve all cached roles and geometry');
  for (const type of ['centered', 'dual-column', 'one-page', 'parallel-prose']) {
    const m = JSON.parse(original);
    if (type === 'one-page') m.pages = m.pages.slice(0, 2);
    else for (const page of m.pages) for (const s of page.restoration.streams) {
      if (type === 'parallel-prose' && s.bbox[0] < 100) s.items[0].text = prose;
      if (s.bbox[0] > 100 && type === 'centered') s.bbox = [48, s.bbox[1], 552, s.bbox[3]];
      if (s.bbox[0] > 100 && type === 'dual-column') s.bbox = [310, s.bbox[1], 565, s.bbox[3]];
    }
    assert.equal(find(m), null, type);
  }
  const m = JSON.parse(original); m.pages[1].restoration.streams[0].styleKind = 'body_text';
  const result = find(m, new Set(['short2']));
  assert.equal(result.roles.get(m.pages[1].restoration.streams[0]), 'donor');
  assert.equal(result.roles.has(m.pages[1].restoration.streams[2]), false, 'abstract membership must remain excluded');
}

function testOffsetBodyUnifiedFitPromotion() {
  const source = fs.readFileSync(path.join(root, 'src/workbench.js'), 'utf8');
  const helper = source.slice(source.indexOf('  function promoteOffsetBodyNode('), source.indexOf('  function buildLayoutDocument('));
  const promote = vm.runInNewContext(`${helper}\npromoteOffsetBodyNode`, {});
  const classes = new Set(['layout-flow-stream', 'debug-text']);
  const node = { dataset: { styleKind: 'text', baseFont: '7.6' }, style: { left: '195px', width: '381px', lineHeight: '1.28' },
    classList: { remove: value => classes.delete(value), add: value => classes.add(value) } };
  promote(node, 'candidate', 9.2);
  assert.equal(node.dataset.styleKind, 'body_text');
  assert.equal(node.dataset.baseFont, '9.2');
  assert.equal(node.dataset.bodyInherited, '0', 'short prose joins the uniform body solve instead of inheriting at the end');
  assert.equal(classes.has('debug-text'), false, 'promoted body must leave ordinary paragraph fitting and final minus-0.5');
  assert.equal(node.style.left, '195px'); assert.equal(node.style.width, '381px');
  const donor = { dataset: { styleKind: 'body_text', baseFont: '9.5' }, style: { lineHeight: '1.24' } };
  promote(donor, 'donor', 9.2);
  assert.equal(donor.dataset.baseFont, '9.5'); assert.equal(donor.style.lineHeight, '1.24');
  const engine = source.slice(source.indexOf('  function runLayoutParityEngine('));
  assert(engine.includes("not([data-offset-body-promoted=\"1\"])', bodyFitOptions)"));
  assert(engine.includes("[data-offset-body-role][data-style-kind=\"body_text\"][data-flow-kind=\"text\"]', bodyFitOptions)"),
    'the offset main lane must retain the same body fitting options and edge tolerance');
  assert(!source.includes('inheritFinalOffsetBodyStyle'), 'remove the superseded final style patch');
}

function testPublishedTranslationClearsWorkbenchFontOverride() {
  const source = fs.readFileSync(path.join(root, 'src/workbench.js'), 'utf8');
  const helper = source.slice(source.indexOf('  function resetLayoutFontForTranslation('), source.indexOf('  function handleEvent('));
  const state = { mode: 'layout', data: { item: { documentID: 'target', layoutPDFIdentity: 'old-pdf' } }, layoutPDFGenerationKey: 'old-key', settings: { layoutReaderFonts: { target: 5, other: 9 } }, layoutFontPt: 5, detectedLayoutFontPt: 5 };
  const body = { dataset: { userBodyFontPt: '5' } }; const input = { value: '5' };
  const reset = vm.runInNewContext(`${helper}\nresetLayoutFontForTranslation`, { state, document: { body }, els: { 'reader-font-input': input } });
  for (const event of [
    { complete: false, resetLayoutFont: true, documentID: 'target' },
    { complete: true, cached: true, resetLayoutFont: true, documentID: 'target' },
    { complete: true, resetLayoutFont: true, documentID: 'other' },
    { complete: true, documentID: 'target' }
  ]) { reset(event); assert.equal(state.layoutFontPt, 5); assert.equal(input.value, '5'); assert.equal(state.data.item.layoutPDFIdentity, 'old-pdf'); assert.equal(state.layoutPDFGenerationKey, 'old-key'); }
  reset({ complete: true, resetLayoutFont: true, documentID: 'target' });
  assert.equal(state.layoutFontPt, 0); assert.equal(state.detectedLayoutFontPt, 0);
  assert.equal(state.data.item.layoutPDFIdentity, ''); assert.equal(state.layoutPDFGenerationKey, '', 'fresh publication must regenerate PDFs even with unchanged translation settings');
  assert.equal(state.settings.layoutReaderFonts.target, undefined); assert.equal(state.settings.layoutReaderFonts.other, 9);
  assert.equal(body.dataset.userBodyFontPt, undefined); assert.equal(input.value, '');
  const handler = source.slice(source.indexOf('    if (type === "layout-translation")'), source.indexOf('    if (type === "chat-session")'));
  assert(handler.indexOf('resetLayoutFontForTranslation(event);') < handler.indexOf('renderLayoutPanes();'), 'clear the override before publishing and fitting the new DOM');
}

function testOffsetBodyToolbarFont() {
  const source = fs.readFileSync(path.join(root, 'src/workbench.js'), 'utf8');
  const start = source.indexOf('  function reflectAutomaticLayoutFont(');
  const end = source.indexOf('\n  function ', start + 10);
  let main = { style: { fontSize: '11.75px' } };
  const legacy = { style: { fontSize: '8.75px' } };
  const container = { querySelector: selector => selector.includes('offset-body-role') ? main : legacy };
  const state = { mode: 'layout', layoutFontPt: 0 };
  const input = {}; const els = { 'translation-layout': container, 'reader-font-input': input };
  const reflect = vm.runInNewContext(`${source.slice(start, end)}\nreflectAutomaticLayoutFont`, {
    state, els, document: { documentElement: { style: { setProperty() {} } } }
  });
  reflect(container); assert.equal(input.value, '8.8', 'report the main reading lane rather than cached sidebar body metadata');
  main = null; reflect(container); assert.equal(input.value, '6.6', 'ordinary documents retain the original font-control selection');
}

function testLayoutFontMemoryFollowsRulesVersion() {
  const snapshot = new Map(prefValues);
  const constants = context.LitMTrans.Constants;
  const rulesVersion = constants.LAYOUT_READER_FONT_RULES_VERSION;
  const workbench = fs.readFileSync(path.join(root, 'src/workbench.js'), 'utf8');
  const keyHelper = workbench.slice(workbench.indexOf('  function layoutFitSnapshotKey('), workbench.indexOf('  function layoutFitPageKey('));
  const snapshotKey = vm.runInNewContext(`${keyHelper}\nlayoutFitSnapshotKey`, {
    state: { layoutFontPt: 0, data: { item: { documentID: 'target' }, layout: { model: {} } } },
    LitMTrans: context.LitMTrans
  });
  try {
    const controller = context.LitMTrans.createController({ id: 'litmtrans@local', version: '2.1.3', rootURI: 'file:///plugin/' });
    U.setPref('readerFontPt', 15);
    U.setPref('layoutReaderFonts', JSON.stringify({ target: 9, other: 8 }));
    U.clearPref('layoutReaderFontRulesVersion');
    assert.deepEqual(controller.getLayoutReaderFonts(), {}, 'unversioned legacy font memories must return to automatic fitting');
    assert.equal(U.getPref('layoutReaderFontRulesVersion'), rulesVersion);
    assert.equal(U.getPref('readerFontPt'), 15, 'stream-reader typography must not be reset');
    controller.saveSettings({ layoutReaderFonts: { target: 18, other: 8 } });
    assert.equal(U.getPref('layoutReaderFontRulesVersion'), rulesVersion);
    assert.deepEqual(controller.getLayoutReaderFonts(), { target: 18, other: 8 });
    const reopened = context.LitMTrans.createController({ id: 'litmtrans@local', version: '2.1.4', rootURI: 'file:///plugin/' });
    assert.deepEqual(reopened.getLayoutReaderFonts(), { target: 18, other: 8 }, 'a plugin update with unchanged rules must retain new user choices');
    const previousSnapshotKey = snapshotKey();
    constants.LAYOUT_READER_FONT_RULES_VERSION = rulesVersion + 1;
    assert.notEqual(snapshotKey(), previousSnapshotKey, 'rule changes must also invalidate automatic-fit snapshots');
    assert.deepEqual(reopened.getLayoutReaderFonts(), {}, 'a later layout-rule change must invalidate the previous rules font memories');
    reopened.saveSettings({ layoutReaderFonts: { target: 20 } });
    assert.deepEqual(reopened.getLayoutReaderFonts(), { target: 20 }, 'new manual choices under the new rules must persist');
  } finally {
    constants.LAYOUT_READER_FONT_RULES_VERSION = rulesVersion;
    prefValues.clear(); for (const [key, value] of snapshot) prefValues.set(key, value);
  }
}

function testSingleLineTextInkAbstractRegionBoundary() {
  const { parseHTML } = require('linkedom');
  const source = fs.readFileSync(path.join(root, 'src/workbench.js'), 'utf8');
  const helper = source.slice(source.indexOf('  function fitSingleLineTextInk('), source.indexOf('  function measureTextBand('));
  const stream = (id, extra = '', kind = 'text', lines = 'single') =>
    `<div id="${id}" class="layout-flow-stream debug-text" data-style-kind="${kind}" data-flow-kind="text" data-original-lines="${lines}" ${extra} style="font-size:16px;line-height:1.825;height:11.5px;width:321.5px"><div class="flow-para" style="white-space:nowrap;width:max-content">出版授权声明</div></div>`;
  const { document } = parseHTML(`<html><body><div id="translation-layout"><div class="layout-page">
    ${stream('license', 'data-abstract-body="1"')}
    ${stream('ordinary')}
    ${stream('body', '', 'body_text')}
    ${stream('abstract', 'data-abstract-body="1"', 'abstract')}
    ${stream('multiline', 'data-abstract-body="1"', 'text', 'multi')}
    ${stream('inherited', 'data-body-style-inherited="1"')}
    ${stream('reduced', 'data-text-font-before-reduction="16px"')}
    <div id="title" class="layout-block type-title" style="font-size:16px">标题</div>
    </div></div><div id="source-layout"><div class="layout-page">${stream('original')}</div></div></body></html>`);
  const protectedIDs = ['body', 'abstract', 'multiline', 'inherited', 'reduced', 'title', 'original'];
  const originals = protectedIDs.map(id => document.getElementById(id).outerHTML);
  const fit = vm.runInNewContext(`${helper}\nfitSingleLineTextInk`, {
    document: { createElement: () => ({ getContext: () => ({}) }) },
    getComputedStyle: node => ({ fontSize: node.style.fontSize }),
    singleLineTextInkBand(node) {
      const top = 3 + parseFloat(node.firstElementChild.style.top || '0');
      return { top, bottom: top + parseFloat(node.style.fontSize), height: 11.5 };
    }
  });
  const pages = [...document.querySelectorAll('.layout-page')];
  fit(pages);
  for (const id of ['license', 'ordinary']) {
    const node = document.getElementById(id);
    assert(parseFloat(node.style.fontSize) <= 11.5, `${id} must fit its glyph height despite an abstract-region marker`);
    assert.equal(node.style.lineHeight, '1');
    assert.equal(parseFloat(node.firstElementChild.style.top), -3);
    assert.equal(node.firstElementChild.style.whiteSpace, 'nowrap');
    assert.equal(node.firstElementChild.style.width, 'max-content');
  }
  assert.equal(document.getElementById('license').dataset.abstractBody, '1', 'fitting must not rewrite existing classification');
  protectedIDs.forEach((id, index) => assert.equal(document.getElementById(id).outerHTML, originals[index], `${id} must retain its own fitting rules`));
  const fitted = document.getElementById('license').outerHTML;
  fit(pages);
  assert.equal(document.getElementById('license').outerHTML, fitted, 'snapshot replay must not accumulate vertical shifts');
}

async function testManualBodyFontRemainsUnconstrained() {
  const source = fs.readFileSync(path.join(root, 'src/workbench.js'), 'utf8');
  const manual = source.slice(source.indexOf('  function applyLayoutBodyFont('), source.indexOf('  function applyLayoutFitSnapshot('));
  const finalize = source.slice(source.indexOf('  function finalizeLayoutTypography('), source.indexOf('  // A layout solve'));
  const solve = source.slice(source.indexOf('  async function runLayoutFit('), source.indexOf('  // The initial paint and ResizeObserver'));
  const body = { dataset: { styleKind: 'body_text' }, matches: () => false, style: { fontSize: '8px', lineHeight: '1.4',
    setProperty(_name, value, priority) { this.lineHeight = value; this.priority = priority; } } };
  const sourceBody = { dataset: {}, style: { fontSize: '8px', lineHeight: '1.4' } };
  const rootNode = { classList: { add() {}, remove() {} }, querySelectorAll: () => [layoutPage] };
  const layoutPage = { isConnected: true, clientWidth: 600, clientHeight: 800, dataset: {}, style: {},
    closest: selector => selector === '.layout-document' ? rootNode : null,
    getBoundingClientRect: () => ({ width: 600, height: 800 }), querySelectorAll: () => [body] };
  const state = { layoutFontPt: 18 };
  let automaticFits = 0;
  let released = 0;
  let fittedFont = '8px';
  const api = vm.runInNewContext(`${manual}\n${finalize}\n${solve}\n({runLayoutFit, applyLayoutBodyFont})`, {
    state, document: {}, fitLayoutTables() {}, demoteFalseSingleLineText() {}, publishCompactLayoutDebugLabels() {},
    getComputedStyle: node => ({ fontSize: node.style.fontSize, lineHeight: '14.4px' }),
    layoutFitPageKey: () => 'current', restoreLayoutFitSnapshot: async () => new Set(),
    fitLayoutPages: () => { automaticFits++; body.style.fontSize = fittedFont; body.style.lineHeight = '1.4'; },
    inheritFinalDualColumnBodyFont: () => assert.equal(body.style.fontSize, fittedFont, 'style inheritance must finish before the manual override'),
    inheritFinalSingleColumnBodyFont: () => assert.equal(body.style.fontSize, fittedFont, 'single-column style inheritance must finish before the manual override'),
    inheritFinalTextRegionBodyFont() {}, fitLayoutFormulas() {}, fitSingleLineTextInk() {}, clampTranslatedCodeOverflow: () => false,
    releaseBodyLeading: () => { released++; assert.equal(body.style.fontSize, fittedFont); },
    fitArticleTitlesWithinFrames: () => {},
    saveLayoutFitSnapshot: () => { layoutPage.dataset.layoutFitKey = 'current'; }
  });
  await api.runLayoutFit([layoutPage]);
  assert.equal(body.style.fontSize, '24.00px', 'manual enlargement must not be reduced by collision checks');
  assert.equal(body.style.lineHeight, '1.4', 'manual enlargement must not compress the automatic leading');
  await api.runLayoutFit([layoutPage]);
  assert.equal(automaticFits, 1, 'restored manual layout must skip automatic refitting');
  assert.equal(released, 1, 'restoring a completed snapshot must not repeat leading release');
  assert.equal(body.style.fontSize, '24.00px');
  delete layoutPage.dataset.layoutFitKey;
  await api.runLayoutFit([layoutPage]);
  assert.equal(body.style.fontSize, '24.00px', 'resize-driven refitting must reapply the user choice afterward');
  api.applyLayoutBodyFont([{ closest: () => ({}), querySelectorAll: () => [sourceBody] }]);
  assert.equal(sourceBody.style.fontSize, '8px', 'manual translated font must not change parsed source text');
  state.layoutFontPt = 0;
  delete layoutPage.dataset.layoutFitKey;
  await api.runLayoutFit([layoutPage]);
  assert.equal(body.style.fontSize, '8px', 'clearing the manual choice must restore automatic fitting');
  fittedFont = '10.67px'; // 8pt，按拟合字号保留两位小数。
  body.dataset.equationDense = '1';
  delete layoutPage.dataset.layoutFitKey;
  await api.runLayoutFit([layoutPage]);
  assert.equal(body.style.fontSize, '10.00px', 'automatic body text at 8pt must shrink by 0.5pt');
  assert.equal(body.style.lineHeight, '14.4px', 'shrinking must preserve the computed line height in pixels');
  assert.equal(body.style.priority, 'important', 'fixed leading must override compact equation leading');
  await api.runLayoutFit([layoutPage]);
  assert.equal(body.style.fontSize, '10.00px', 'an already fitted page must not be reduced again');
  const otherRoot = { ...rootNode, querySelectorAll: () => [otherPage] };
  const otherPage = { ...layoutPage, dataset: {}, closest: selector => selector === '.layout-document' ? otherRoot : null };
  delete layoutPage.dataset.layoutFitKey;
  const beforeBoth = automaticFits;
  await api.runLayoutFit([layoutPage, otherPage]);
  assert.equal(automaticFits - beforeBoth, 2);
  const engine = source.slice(source.indexOf('  function runLayoutParityEngine('), source.indexOf('  // Route the inspection hook'));
  assert(!engine.includes('applyLayoutBodyFont('), 'the automatic collision engine must never consume manual overrides');
  const fit = source.slice(source.indexOf('  function fitLayoutPages('), source.indexOf('  // A layout solve'));
  let expanded = false, finalAudit = false;
  const wrap = {};
  const page = { closest: () => wrap };
  vm.runInNewContext(`${fit}\nfitLayoutPages(testPages)`, {
    testPages: [page], runLayoutParityEngine() {},
    resetBodyLeadingRelease() {},
    fitLayoutFormulas: (_pages, options) => { expanded = Boolean(options?.expand); },
    enforceFinalTextCollisionSafety: checkedPages => {
      assert(expanded, 'the last text collision audit must observe fully expanded formula geometry');
      assert.equal(checkedPages[0], page, 'the final audit must stay inside the requested document');
      finalAudit = true;
    }
  });
  assert(finalAudit);
}

function testFinalTextFontReduction() {
  const { parseHTML } = require('linkedom');
  const source = fs.readFileSync(path.join(root, 'src/workbench.js'), 'utf8');
  const helper = source.slice(source.indexOf('  function usesOnlineLayoutTypography('), source.indexOf('  // A layout solve'));
  const { document } = parseHTML(`<div id="translation-layout"><div class="layout-page">
    <div id="body" class="layout-flow-stream" data-style-kind="body_text" style="font-size:12px;line-height:1.4">正文</div>
    <div id="abstract" class="layout-block layout-text type-abstract" style="font-size:12px;line-height:1.4">摘要 <span class="katex" style="font-size:90%">x</span></div>
    <div id="caption" class="layout-block layout-text type-image_caption" style="font-size:10.67px;line-height:1.4">图注</div>
    <div id="small" class="layout-flow-stream" style="font-size:10.66px;line-height:1.4">脚注</div>
    <div id="title" class="layout-block layout-text type-title" style="font-size:12px">标题</div>
    <div id="formula" class="layout-block layout-formula type-interline_equation" style="font-size:12px">独立公式</div>
    <div id="fallback" class="layout-block layout-text type-equation" style="font-size:12px">独立公式文本</div>
    <div id="number" class="layout-block layout-text type-formula_number" style="font-size:12px">(1)</div>
  </div></div><div id="source-layout"><div class="layout-page">
    <div id="original" class="layout-flow-stream" style="font-size:12px">原文</div>
  </div></div>`);
  const node = id => document.getElementById(id);
  const originalMath = node('abstract').querySelector('.katex').outerHTML;
  const meta = { parseProvider: 'babeldoc' };
  const apply = vm.runInNewContext(`${helper}\nreduceFinalLayoutTextFont`, {
    state: { layoutFontPt: 9, settings: { parseProvider: 'paddle' }, data: { parsed: { meta } } },
    getComputedStyle: node => ({ fontSize: node.style.fontSize, lineHeight: `${parseFloat(node.style.fontSize) * 1.4}px` })
  });
  const pages = [...document.querySelectorAll('.layout-page')];
  const localLayout = pages.map(page => page.outerHTML);
  apply(pages);
  assert.deepEqual(pages.map(page => page.outerHTML), localLayout, 'locally parsed text retains its typography');
  meta.parseProvider = 'paddle';
  apply(pages);
  assert.equal(node('abstract').style.fontSize, '11.33px');
  assert.equal(parseFloat(node('abstract').style.lineHeight).toFixed(2), '16.80');
  assert.equal(node('abstract').querySelector('.katex').outerHTML, originalMath, 'inline math keeps its text-relative size');
  assert.equal(node('caption').style.fontSize, '10.00px');
  assert.equal(node('small').style.fontSize, '10.66px');
  for (const id of ['body', 'title', 'formula', 'fallback', 'number', 'original']) {
    assert.equal(node(id).style.fontSize, '12px', id);
  }
}

function testPaddlePageFurnitureFrameCoordinates() {
  const source = fs.readFileSync(path.join(root, 'src/workbench.js'), 'utf8');
  const policy = source.slice(source.indexOf('  function isPaddlePageFurniture('), source.indexOf('  function isOrdinaryMultilineText('));
  const collision = source.slice(source.indexOf('  function textCollisionDetails('), source.indexOf('  function applyGroup('));
  const rect = { left: 12, top: 9.8, right: 50, bottom: 18 };
  const api = vm.runInNewContext(`${policy}\n${collision}\n({ pageFurnitureMinLineRatio, textCollisionDetails })`, {
    elementBoxInPage: () => ({ left: 10, top: 10, right: 100, bottom: 20 }),
    viewportRectInPage: () => ({ left: 10, top: 9.75, right: 100, bottom: 20 }),
    layoutPageSourceSize: () => ({ width: 100, height: 100 }),
    textRectsInPage: () => [rect], blockDebugName: () => 'test'
  });
  for (const provider of ['paddle', 'mineru', '']) {
    for (const type of ['header', 'page_header', 'footer', 'page_footer', 'page_number', 'page_footnote', 'text']) {
      const node = { dataset: { parseProvider: provider }, closest: () => ({ querySelectorAll: () => [] }), getBoundingClientRect: () => ({}),
        matches: selector => selector.split(', ').includes(`.type-${type}`) };
      const adapted = provider === 'paddle' && type !== 'text';
      assert.equal(api.pageFurnitureMinLineRatio(node), adapted ? 1.4 : 2);
      const hit = api.textCollisionDetails([node], { boundNodeBox: true });
      assert.equal(hit?.blockerName || null, adapted ? null : 'block-boundary',
        `${provider}/${type}: decimal frame alignment must remain limited to Paddle page furniture`);
      if (adapted) {
        rect.top = 8.5;
        assert.equal(api.textCollisionDetails([node], { boundNodeBox: true }), null,
          'Gecko small-font and KaTeX top metrics must not stop growth at the minimum font');
        rect.top = 8.2;
        assert.equal(api.textCollisionDetails([node], { boundNodeBox: true })?.blockerName, 'block-boundary',
          'real overflow must still stop font growth');
        rect.top = 9.8;
        rect.bottom = 20.2;
        assert.equal(api.textCollisionDetails([node], { boundNodeBox: true })?.blockerName, 'block-boundary',
          'top metric tolerance must not relax the bottom boundary');
        rect.bottom = 18;
      }
    }
  }
}

function testProseStartingLeadingBoundaries() {
  const source = fs.readFileSync(path.join(root, 'src/workbench.js'), 'utf8');
  const each = source.slice(source.indexOf('  function tuneEach('), source.indexOf('  function stoppedAtNextLowerBlock('));
  const solve = source.slice(source.indexOf('  function tuneNodes('), source.indexOf('  function continueUnderfilledNodes('));
  const abstract = source.slice(source.indexOf('  function shouldAdjustAbstractFont('), source.indexOf('  function dualColumnBodyFontCandidates('));
  const makeNode = kind => ({
    kind, dataset: { baseFont: '8', lineRatio: '1.1', styleKind: ['body', 'promoted'].includes(kind) ? 'body_text' : 'text',
      ...(kind === 'list' ? { fromList: '1' } : {}),
      ...(kind === 'abstract' ? { abstractBody: '1' } : {}),
      ...(kind === 'inherited' ? { bodyStyleInherited: '1' } : {}) },
    style: {},
    matches: selector => selector.startsWith('.layout-title') ? ['title', 'caption'].includes(kind) : true
  });
  const nodes = ['ordinary', 'abstract', 'body', 'promoted', 'list', 'inherited', 'title', 'caption'].map(makeNode);
  const probes = new Map();
  const results = new Map();
  const api = vm.runInNewContext(`${abstract}\n${each}\n${solve}\n({tuneEach, proseFitMinLineRatio})`, {
    window: { __gallopDisabled: true }, scopedNodes: () => nodes, clearFitMarks() {},
    applyGroup(group, font, leading) {
      for (const node of group) {
        if (!probes.has(node)) probes.set(node, []);
        probes.get(node).push({ font, leading });
        Object.assign(node.style, { fontSize: String(font), lineHeight: String(leading) });
      }
    },
    beginBodyIterationProbe() {}, recordBodyIterationCollision() {},
    textCollisionDetails: ([node]) => Number(node.style.fontSize) * Number(node.style.lineHeight) * 6 > 100 ? { source: node } : null
  });
  const options = { minFont: 4.8, maxFont: 13, step: .35, lineStep: .035, maxLineRatio: 1.85,
    startFromMinimum: true, allowOverflow: true, avoidBlockOverlap: true, stopWhenFilled: false,
    minLineRatio: api.proseFitMinLineRatio, onFitted: (node, result) => results.set(node.kind, result) };
  api.tuneEach('existing-selector', options);
  for (const node of nodes) {
    const expected = ['ordinary', 'abstract'].includes(node.kind) ? 1.3 : 1.1;
    assert.equal(probes.get(node)[0].leading, expected, `${node.kind} must start with its own leading policy`);
    assert(probes.get(node).every(probe => probe.leading >= expected - 1e-6));
  }
  assert(results.get('ordinary').fontSize < results.get('body').fontSize,
    'reserving leading may reduce only the independent text font, not the protected body baseline');
  assert.equal(results.get('ordinary').lineRatio, 1.3);
  assert.equal(nodes.find(node => node.kind === 'abstract').dataset.styleKind, 'text');
  const markedList = makeNode('list'); markedList.dataset.abstractBody = '1';
  const markedInherited = makeNode('inherited'); markedInherited.dataset.abstractBody = '1';
  assert.equal(api.proseFitMinLineRatio(markedList), 1.1, 'list classification must remain protected even when an abstract marker is present');
  assert.equal(api.proseFitMinLineRatio(markedInherited), 1.1, 'inherited body style must retain its own baseline');
  const protectedStyles = new Map(nodes.filter(node => !['ordinary', 'abstract'].includes(node.kind))
    .map(node => [node.kind, { ...node.style }]));
  api.tuneEach('existing-selector', { ...options, minLineRatio: 1.1 });
  for (const node of nodes.filter(node => protectedStyles.has(node.kind))) {
    assert.deepEqual(node.style, protectedStyles.get(node.kind), `${node.kind} must retain the previous numeric-option behavior`);
  }
}

function testBoundedBodyLeadingRelease() {
  const source = fs.readFileSync(path.join(root, 'src/workbench.js'), 'utf8');
  const helpers = source.slice(source.indexOf('  function resetBodyLeadingRelease('), source.indexOf('  function fitLayoutPages('));
  const ratio = node => node.dataset.equationDense === '1' && node.style.priority !== 'important'
    ? 1.04 : Number(node.style.lineHeight);
  const makeNode = (capacity = 1.6, leading = 1.1, extra = {}) => ({
    dataset: { styleKind: 'body_text', flowKind: 'text' },
    style: { fontSize: '16px', lineHeight: String(leading), priority: '',
      setProperty(name, value, priority = '') { assert.equal(name, 'line-height'); this.lineHeight = value; this.priority = priority; },
      getPropertyPriority() { return this.priority; } },
    box: { left: 0, top: 0, right: 100, bottom: capacity * 100 }, ...extra
  });
  const ample = makeNode(), partial = makeNode(1.237), full = makeNode(1.1), overflow = makeNode(1.05);
  const wider = makeNode(1.6, 1.4), empty = makeNode(1.6, 1.1, { empty: true });
  const dense = makeNode(); dense.dataset.equationDense = '1';
  const denseOverflow = makeNode(1.03); denseOverflow.dataset.equationDense = '1';
  const neighbor = makeNode(1.6, 1.1, { collisionAt: 1.245 });
  const alreadyColliding = makeNode(1.6, 1.1, { collisionAt: 1 });
  const leftOverflow = makeNode(1.6, 1.1, { ink: { left: -1 } });
  const topOverflow = makeNode(1.6, 1.1, { ink: { top: -2 } });
  const opticalTop = makeNode(1.6, 1.1, { ink: { top: -1 } });
  const rightOverflow = makeNode(1.6, 1.1, { ink: { right: 101 } });
  const inlineMath = makeNode(1.3, 1.1, { math: true });
  const caption = makeNode(); caption.dataset.styleKind = 'caption';
  const inherited = makeNode(); inherited.dataset.styleKind = 'text'; inherited.dataset.bodyStyleInherited = '1';
  const abstract = makeNode(); abstract.dataset.styleKind = 'text'; abstract.dataset.abstractBody = '1';
  const abstractFull = makeNode(1.1); abstractFull.dataset.styleKind = 'text'; abstractFull.dataset.abstractBody = '1';
  const abstractNeighbor = makeNode(1.6, 1.1, { collisionAt: 1.245 });
  abstractNeighbor.dataset.styleKind = 'text'; abstractNeighbor.dataset.abstractBody = '1';
  const absoluteAbstract = makeNode(); absoluteAbstract.dataset.styleKind = 'abstract'; absoluteAbstract.dataset.blockKind = 'abstract';
  const all = [ample, partial, full, overflow, wider, empty, dense, denseOverflow, neighbor,
    alreadyColliding, leftOverflow, topOverflow, opticalTop, rightOverflow, inlineMath, caption, inherited,
    abstract, abstractFull, abstractNeighbor, absoluteAbstract];
  const page = {
    closest: () => null,
    querySelectorAll: selector => selector.startsWith('[data-body-leading-before-release]')
      ? all.filter(node => node.dataset.bodyLeadingBeforeRelease !== undefined)
      : all.filter(node => node.dataset.styleKind === 'body_text' || node.dataset.bodyStyleInherited === '1'
        || (node.dataset.abstractBody === '1' && selector.includes('[data-abstract-body="1"]'))
        || (node.dataset.blockKind === 'abstract' && selector.includes('.layout-block.type-abstract')))
  };
  const ink = node => [{ left: 0, top: 0, right: 100, bottom: ratio(node) * 100, ...node.ink }];
  const api = vm.runInNewContext(`${helpers}\n({releaseBodyLeading, resetBodyLeadingRelease})`, {
    getComputedStyle: node => ({ fontSize: node.style.fontSize, lineHeight: String(ratio(node) * 16) }),
    elementBoxInPage: node => node.box,
    textRectsInPage: node => node.empty ? [] : ink(node),
    renderedContentRectsInPage: node => node.math ? [...ink(node), { left: 10, top: 0, right: 20, bottom: ratio(node) * 100 + 10 }] : ink(node),
    textCollisionDetails: ([node]) => ratio(node) > (node.collisionAt ?? Infinity) ? { source: node } : null
  });
  api.releaseBodyLeading([page]);
  const first = all.map(node => [node.style.fontSize, node.style.lineHeight, node.style.priority]);
  assert.equal(Number(ample.style.lineHeight), 1.35, 'spacious blocks must stop at the common target');
  assert(Number(partial.style.lineHeight) > 1.23 && Number(partial.style.lineHeight) <= 1.237);
  assert(Number(neighbor.style.lineHeight) > 1.24 && Number(neighbor.style.lineHeight) <= 1.245);
  assert(Number(inlineMath.style.lineHeight) > 1.19 && Number(inlineMath.style.lineHeight) <= 1.2,
    'visible inline formula geometry must remain inside the frame too');
  assert.equal(Number(dense.style.lineHeight), 1.35, 'equation-dense body must be eligible without a line-count gate');
  assert.equal(dense.style.priority, 'important', 'a safe release must override the compact equation CSS');
  assert.equal(Number(inherited.style.lineHeight), 1.35);
  assert.equal(Number(abstract.style.lineHeight), 1.35, 'independently identified abstract streams must share the body leading target');
  assert.equal(Number(absoluteAbstract.style.lineHeight), 1.35, 'absolute abstract blocks must also receive safe leading release');
  assert.equal(abstract.dataset.styleKind, 'text', 'abstract release must preserve classification and stay outside the shared body font group');
  assert.equal(abstract.dataset.bodyStyleInherited, undefined);
  assert(Number(abstractNeighbor.style.lineHeight) > 1.24 && Number(abstractNeighbor.style.lineHeight) <= 1.245,
    'abstract leading must still stop at neighboring content');
  assert.equal(Number(opticalTop.style.lineHeight), 1.35, 'ordinary top-edge font metrics must use the existing 1.5 source-pixel tolerance');
  assert.equal(wider.style.lineHeight, '1.4', 'already spacious leading must not decrease');
  for (const node of [full, overflow, empty, denseOverflow, alreadyColliding, leftOverflow, topOverflow, rightOverflow, caption, abstractFull]) {
    assert.equal(node.style.lineHeight, '1.1', 'ineligible or constrained blocks must preserve their exact original style');
    assert.equal(node.dataset.bodyLeadingBeforeRelease, undefined);
  }
  assert(all.every(node => node.style.fontSize === '16px'), 'leading release must never change font size');
  api.resetBodyLeadingRelease([page]);
  assert.equal(dense.style.priority, '');
  assert.equal(ratio(dense), 1.04, 'refitting must restore compact equation behavior before automatic font solving');
  assert(all.every(node => node.dataset.bodyLeadingBeforeRelease === undefined));
  api.releaseBodyLeading([page]);
  assert.deepEqual(all.map(node => [node.style.fontSize, node.style.lineHeight, node.style.priority]), first,
    'a repeated full solve must start from the same leading instead of accumulating release');
  const protectedSource = makeNode();
  api.releaseBodyLeading([{ closest: () => ({}), querySelectorAll: () => [protectedSource] }]);
  assert.equal(protectedSource.style.lineHeight, '1.1');

  const finalize = source.slice(source.indexOf('  function finalizeLayoutTypography('), source.indexOf('  // A layout solve'));
  const order = [];
  vm.runInNewContext(`${finalize}\nfinalizeLayoutTypography([])`, {
    inheritFinalDualColumnBodyFont: () => order.push('columns'),
    inheritFinalSingleColumnBodyFont: () => order.push('single-columns'),
    inheritFinalTextRegionBodyFont: () => order.push('regions'),
    releaseBodyLeading: () => order.push('leading'), applyLayoutBodyFont: () => order.push('manual')
  });
  assert.deepEqual(order, ['columns', 'single-columns', 'regions', 'leading', 'manual']);
}

function testBodyLeadingCollisionRollback() {
  const source = fs.readFileSync(path.join(root, 'src/workbench.js'), 'utf8');
  const helper = source.slice(source.indexOf('  function continueUnderfilledNodes('), source.indexOf('  function clampTranslatedOverflow('));
  let nodes = [], safeRatio = 1.08;
  const probes = [];
  const applyGroup = (group, font, ratio) => {
    for (const node of group) Object.assign(node.style, { fontSize: String(font), lineHeight: String(ratio) });
  };
  const continueFit = vm.runInNewContext(`${helper}\ncontinueUnderfilledNodes`, {
    document: { body: { classList: { contains: () => false } } },
    measureTextBand: () => ({ hasText: true, lastBottom: 50 }),
    layoutControlFontSize: node => Number(node.style.fontSize), applyGroup,
    beginBodyIterationProbe() {}, recordBodyIterationCollision() {},
    textCollisionDetails: group => {
      const hit = group.find(node => Number(node.style.fontSize) >= 11 && Number(node.style.lineHeight) > safeRatio + 1e-6);
      if (hit) probes.push(Number(hit.style.lineHeight));
      return hit ? { source: hit } : null;
    }
  });
  const reset = (dense = false) => {
    nodes = [
      { dataset: { equationDense: dense ? '1' : '0' }, style: {}, clientHeight: 100 },
      { dataset: {}, style: {}, clientHeight: 100 }
    ];
    applyGroup(nodes, 10, 1.22);
    probes.length = 0;
  };
  const options = { step: .5, lineStep: .04, maxFont: 11, collisionMinLineRatio: 1.1, avoidBlockOverlap: true };
  reset();
  continueFit(nodes, options);
  assert(nodes.every(node => Number(node.style.fontSize) === 10.5), 'a collision below the readable floor must roll back the whole font-growth round');
  assert(nodes.every(node => Number(node.style.lineHeight) === 1.22), 'failed growth must also restore each paragraph leading');
  assert(probes.every(ratio => ratio >= 1.1));

  safeRatio = 1.1;
  reset();
  continueFit(nodes, options);
  assert(nodes.every(node => Number(node.style.fontSize) === 11), 'readable collision recovery must retain a uniform body font');
  assert(nodes.every(node => Number(node.style.lineHeight) >= 1.1));

  safeRatio = 1.3;
  reset();
  applyGroup(nodes, 10, 1.4);
  continueFit(nodes, options);
  assert(nodes.every(node => Number(node.style.fontSize) === 11), 'body growth may trade some leading for readable uniform text size');
  assert(nodes.every(node => Number(node.style.lineHeight) >= 1.1 && Number(node.style.lineHeight) <= 1.3));

  safeRatio = 1.04;
  reset(true);
  nodes.pop();
  continueFit(nodes, options);
  assert.equal(Number(nodes[0].style.fontSize), 11, 'short text between equations must retain the existing compact exception');
  assert(Math.abs(Number(nodes[0].style.lineHeight) - 1.02) < 1e-6);
}

function testFinalBodyFontInheritanceCollisionRollback() {
  const source = fs.readFileSync(path.join(root, 'src/workbench.js'), 'utf8');
  const helper = source.slice(source.indexOf('  function applyFinalBodyStyle('), source.indexOf('  function titleFrameFill('));
  let fonts = [11.5, 11.5], collision = false, incoming = false, ordinary = true, strict = false;
  let safeLineRatio = null, incomingSafeLineRatio = null;
  const probedRatios = [];
  const peer = {};
  const pane = { querySelectorAll: () => fonts.map(font => ({
    style: { lineHeight: '1.2' }, dataset: {}, closest: () => page, classList: { contains: () => false },
    box: { top: 10, bottom: 100 }, ...(typeof font === 'number' ? { font } : font)
  })) };
  const page = { querySelectorAll: () => [node, peer] };
  const node = { dataset: { layoutFontScale: '2' }, style: { fontSize: '25.00px', lineHeight: '1.19', textAlign: 'left' }, box: { top: 10, bottom: 100 },
    closest: selector => selector === '.layout-page' ? page : pane };
  const inherit = vm.runInNewContext(`${helper}\ninheritFinalDualColumnBodyFont`, {
    document: { body: { classList: { contains: () => strict } } },
    scopedNodes: () => [node], isOrdinaryMultilineText: () => ordinary,
    layoutControlFontSize: body => body.font, elementBoxInPage: n => n.box,
    blockDebugName: () => 'peer',
    window: { getComputedStyle: () => ({ textAlign: 'justify' }) },
    textCollisionDetails: (_nodes, options) => {
      assert.equal(options.checkAllTextForCollisions, true);
      assert.equal(options.avoidPageOverflow, true);
      const ratio = Number(node.style.lineHeight);
      probedRatios.push(ratio);
      return collision || (safeLineRatio !== null && ratio > safeLineRatio) ? { blocker: peer } : null;
    },
    textRectsInPage: () => [{}], renderedContentRectsInPage: () => [{}],
    rectsOverlap: () => incoming || (incomingSafeLineRatio !== null && Number(node.style.lineHeight) > incomingSafeLineRatio)
  });
  inherit();
  assert.equal(node.style.fontSize, '23.00px');
  assert.equal(node.style.lineHeight, '1.2');
  assert.equal(node.style.textAlign, 'justify');
  fonts = [{ style: { fontSize: '9pt', lineHeight: '1.2' }, dataset: { layoutFontScale: '1' } }];
  inherit();
  assert.equal(node.style.fontSize, '24.00px', 'inherit the final manual body size after converting pt to source px');
  for (const direction of ['outgoing', 'incoming']) {
    safeLineRatio = direction === 'outgoing' ? 1.15 : null;
    incomingSafeLineRatio = direction === 'incoming' ? 1.15 : null;
    probedRatios.length = 0;
    inherit();
    assert.equal(node.style.fontSize, '24.00px', 'compression must retain the inherited body size');
    assert.equal(node.style.lineHeight, '1.15', 'stop at the first collision-free line ratio');
    assert.equal(node.style.textAlign, 'justify');
    assert.deepEqual(probedRatios, [1.2, 1.175, 1.15]);
  }
  safeLineRatio = 1.1; incomingSafeLineRatio = null;
  inherit();
  assert.equal(node.style.lineHeight, '1.1', 'try the readable body floor before abandoning inheritance');
  safeLineRatio = 1.075;
  Object.assign(node.style, { fontSize: '25.00px', lineHeight: '1.19', textAlign: 'left' });
  probedRatios.length = 0;
  inherit();
  assert.equal(node.style.fontSize, '25.00px', 'abandon inheritance if fitting requires excessive line compression');
  assert.equal(node.style.lineHeight, '1.19');
  assert(probedRatios.every(ratio => ratio >= 1.1));
  safeLineRatio = null;
  for (const reason of ['outgoing', 'incoming', 'missing-baseline', 'mixed-baseline', 'protected', 'abstract', 'strict-source']) {
    Object.assign(node.style, { fontSize: '25.00px', lineHeight: '1.19', textAlign: 'left' });
    collision = reason === 'outgoing'; incoming = reason === 'incoming'; strict = reason === 'strict-source';
    fonts = reason === 'missing-baseline' ? [] : reason === 'mixed-baseline' ? [11.5, 12] : [11.5, 11.5];
    ordinary = reason !== 'protected'; node.dataset.abstractBody = reason === 'abstract' ? '1' : '0';
    inherit();
    assert.equal(node.style.fontSize, '25.00px', reason);
    assert.equal(node.style.lineHeight, '1.19');
    assert.equal(node.style.textAlign, 'left', 'collision rollback must restore all inherited styles');
    assert(probedRatios.every(ratio => ratio >= 1.1), 'compression must not exceed the readable body floor');
  }
  const solve = source.slice(source.indexOf('  async function runLayoutFit('), source.indexOf('  function ensureLayoutFit('));
  assert(solve.indexOf('      finalizeLayoutTypography(pending);') > solve.indexOf('      const titleClusters = fitLayoutPages(pending);'));
  assert(solve.indexOf('      finalizeLayoutTypography(pending);') < solve.lastIndexOf('      saveLayoutFitSnapshot(active);'));
}

function testTitleTypographyUsesDocumentParseProvider() {
  const source = fs.readFileSync(path.join(root, 'src/workbench.js'), 'utf8');
  const provider = source.slice(source.indexOf('  function usesOnlineLayoutTypography('), source.indexOf('  function reduceFinalLayoutTextFont('));
  const helper = source.slice(source.indexOf('  function clusterLayoutReaderTitles('), source.indexOf('  function shrinkTitleClusters('));
  const state = { settings: { parseProvider: 'paddle' }, data: { parsed: { meta: {} }, capabilities: { parseProvider: 'babeldoc' } } };
  const title = (translated, article = false) => ({ closest: () => translated, classList: { contains: () => article } });
  const original = title(false), section = title(true), article = title(true, true);
  const titles = [original, section, article];
  let calls = [];
  const cluster = vm.runInNewContext(`${provider}\n${helper}\nclusterLayoutReaderTitles`, {
    state, clusterTitleFontSizes: (nodes, gap) => { calls.push([Array.from(nodes), gap]); return [nodes]; },
  });
  assert.equal(cluster(titles).length, 0, 'BabelDoc titles must skip the final shrink');
  assert.deepEqual(calls, [[titles, 1]]);
  for (const parseProvider of ['mineru', 'paddle']) {
    state.data.parsed.meta.parseProvider = parseProvider;
    calls = [];
    assert.deepEqual(Array.from(cluster(titles), group => Array.from(group)), [[section]]);
    assert.deepEqual(calls, [[[original], 1], [[section], 2]]);
  }
}

function testTitleClusterShrinksUntilEveryTitleFits() {
  const source = fs.readFileSync(path.join(root, 'src/workbench.js'), 'utf8');
  const helper = source.slice(source.indexOf('  function shrinkTitleClusters('), source.indexOf('  function renderedTextLineCount('));
  const title = height => ({ height, fontSize: 20, style: { lineHeight: '1.2' } });
  const tall = title(20), short = title(10), anotherCluster = title(20);
  const shrink = vm.runInNewContext(`${helper}\nshrinkTitleClusters`, {
    elementBoxInPage: node => ({ top: 10, bottom: 10 + node.height }),
    textRectsInPage: node => [{ bottom: 10 + node.fontSize }],
    layoutControlFontSize: node => node.fontSize,
    applyGroup: ([node], size) => { node.fontSize = size; },
    textCollisionDetails: ([node]) => node.fontSize === 13,
  });
  shrink([[tall, short], [anotherCluster]]);
  assert.deepEqual([tall.fontSize, short.fontSize, anotherCluster.fontSize], [12.75, 12.75, 20]);
}

function testArticleTitlesFitWithinTheirOwnFrames() {
  const source = fs.readFileSync(path.join(root, 'src/workbench.js'), 'utf8');
  const helper = source.slice(source.indexOf('  function fitArticleTitlesWithinFrames('), source.indexOf('  function renderedTextLineCount('));
  const title = rect => ({ fontSize: 16, style: { lineHeight: '1.2' }, rect,
    getBoundingClientRect: () => ({ left: 10, top: 10, right: 40, bottom: 24 }) });
  const multiline = title(size => ({ left: 12, top: 10, right: 38, bottom: 10 + size }));
  const wide = title(size => ({ left: 40 - 2 * size, top: 10, right: 40, bottom: 22 }));
  const raised = title((size, ratio) => ({ left: 10, top: 9 + size * (ratio - 1.2) / 2, right: 40, bottom: 22 }));
  const fits = title(() => ({ left: 10, top: 10, right: 40, bottom: 24 }));
  const original = title(multiline.rect);
  const fit = vm.runInNewContext(`${helper}\nfitArticleTitlesWithinFrames`, {
    viewportRectInPage: (_page, rect) => rect,
    renderedContentRectsInPage: node => [node.rect(node.fontSize, Number(node.style.lineHeight))],
    layoutControlFontSize: node => node.fontSize,
    applyGroup: ([node], size, ratio) => { node.fontSize = size; node.style.lineHeight = String(ratio); },
  });
  const page = (translated, nodes) => ({ closest: () => translated,
    querySelectorAll: selector => {
      assert.equal(selector, '.layout-block.type-title.main-title');
      return nodes;
    },
  });
  fit([page(true, [multiline, wide, raised, fits]), page(false, [original])]);
  assert.deepEqual([multiline.fontSize, wide.fontSize, raised.fontSize, fits.fontSize, original.fontSize], [14, 15, 16, 16, 16]);
  assert(raised.rect(raised.fontSize, Number(raised.style.lineHeight)).top >= 10);
}

async function testLayoutFitReopen() {
  const source = fs.readFileSync(path.join(root, 'src/workbench.js'), 'utf8');
  const helper = source.slice(source.indexOf('  function layoutFitPageKey('), source.indexOf('  function layoutFitPaneForPages('));
  const navigator = { userAgent: 'Zotero/7.0.32' };
  const keyFor = vm.runInNewContext(`${helper}\nlayoutFitPageKey`, { U, navigator, layoutFitSnapshotKey: () => 'doc' });
  const { document } = require('linkedom').parseHTML('<div class="layout-page"><div class="layout-block layout-formula">x</div></div>');
  const page = document.querySelector('.layout-page');
  const node = page.firstElementChild;
  const key = keyFor(page);
  node.classList.add('layout-fitted', 'body-iteration-collision', 'fit-limiter', 'fit-blocker', 'reader-image-host');
  assert.equal(keyFor(page), key);
  navigator.userAgent = 'Zotero/11.0';
  assert.notEqual(keyFor(page), key);
  navigator.userAgent = 'Zotero/7.0.32';
  node.textContent = 'y';
  assert.notEqual(keyFor(page), key);

  const restoreCode = source.slice(source.indexOf('  function applyLayoutFitSnapshot('), source.indexOf('  function saveLayoutFitSnapshot('));
  const snapshot = (key, fontSize) => ({ version: 1, pages: [{ key, styles: [{ fontSize }] }] });
  const restore = vm.runInNewContext(restoreCode + '\nrestoreLayoutFitSnapshot', {
    LAYOUT_FIT_SNAPSHOT_VERSION: 1, layoutFitSnapshots: new Map(),
    layoutFitPaneForPages: () => 'translation', layoutFitSnapshotKey: () => '14pt', layoutFitPageKey: () => '14pt',
    state: { data: { layout: { fitSnapshot: snapshot('auto', '12px') } } },
    hostCall: async () => snapshot('14pt', '18.67px')
  });
  assert.equal((await restore([page])).size, 1);
  assert.equal(node.style.fontSize, '18.67px');

  const files = new Map();
  const storage = { documentsRoot: '/docs', ensureDir() {}, exists: file => files.has(file),
    writeJSON: (file, value) => files.set(file, value), readJSON: file => files.get(file) };
  const runtime = { documentID: '1-ABC' };
  const dispatch = context.LitMTrans.Controller.prototype.dispatch.bind({ storage }, runtime);
  await dispatch('save-layout-cache', { key, data: { pages: [key] } });
  assert.deepEqual(await dispatch('load-layout-cache', { key }), { pages: [key] });
  runtime.documentID = '1-DEF';
  assert.equal(await dispatch('load-layout-cache', { key }), null);
}

function testInheritedBodyAlignmentSnapshot() {
  const source = fs.readFileSync(path.join(root, 'src/workbench.js'), 'utf8');
  const helper = source.slice(source.indexOf('  function applyLayoutFitSnapshot('), source.indexOf('  function restoreInjectedLayoutFitSnapshot('));
  const version = Number(source.match(/const LAYOUT_FIT_SNAPSHOT_VERSION = (\d+);/)[1]);
  const node = { dataset: {}, style: { fontSize: '10px', lineHeight: '1.1', textAlign: '' } };
  const page = { dataset: {}, querySelectorAll: () => [node] };
  const restore = vm.runInNewContext(`${helper}\napplyLayoutFitSnapshot`, { LAYOUT_FIT_SNAPSHOT_VERSION: version, layoutFitPageKey: () => 'key' });
  const snapshot = { version, pages: [{ key: 'key', styles: [{ fontSize: '12px', lineHeight: '1.2', textAlign: 'justify' }] }] };
  assert.equal(restore([page], { ...snapshot, version: 12 }).size, 0);
  assert.equal(node.style.textAlign, '');
  assert.equal(restore([page], snapshot).size, 1);
  assert.deepEqual(node.style, snapshot.pages[0].styles[0]);
  node.dataset.equationDense = '1';
  node.style.setProperty = function (_name, value, priority = '') { this.lineHeight = value; this.priority = priority; };
  snapshot.pages[0].styles[0] = { fontSize: '12px', lineHeight: '1.35', textAlign: 'justify', bodyLeadingBeforeRelease: '1.02' };
  assert.equal(restore([page], snapshot).size, 1);
  assert.equal(node.style.priority, 'important', 'restored equation text must retain its measured leading instead of falling back to compact CSS');
  assert.equal(node.dataset.bodyLeadingBeforeRelease, '1.02', 'restored layouts must remember the automatic leading for a future refit');
  const paragraph = { style: {} };
  node.querySelector = () => paragraph;
  Object.assign(snapshot.pages[0].styles[0], {
    fontSize: '11.33px', lineHeight: '16.2px', textFontBeforeReduction: '12px', textLeadingBeforeReduction: '1.35',
    singleLineTop: '-0.25px'
  });
  assert.equal(restore([page], snapshot).size, 1);
  assert.equal(node.style.lineHeight, '16.2px');
  assert.equal(node.style.priority, 'important');
  assert.equal(paragraph.style.top, '-0.25px');
  const resetHelper = source.slice(source.indexOf('  function resetBodyLeadingRelease('), source.indexOf('  function releaseBodyLeading('));
  vm.runInNewContext(`${resetHelper}\nresetBodyLeadingRelease(testPages)`, { testPages: [page] });
  assert.equal(node.style.fontSize, '12px', 'a fresh fit must start from the font before the final reduction');
  assert.equal(node.style.lineHeight, '1.02');
  assert.equal(node.style.priority, '');
  assert.equal(node.dataset.bodyLeadingBeforeRelease, undefined);
  const pruneHelper = source.slice(source.indexOf('  function pruneLegacyLayoutFitStorage('), source.indexOf('  function layoutFitSnapshotKey('));
  const throwingScope = { LAYOUT_FIT_SNAPSHOT_VERSION: version, legacyFitStorageCleaned: false };
  Object.defineProperty(throwingScope, 'localStorage', {
    get() { throw new Error('Component is not available'); }
  });
  vm.runInNewContext(`${pruneHelper}\npruneLegacyLayoutFitStorage()`, throwingScope);
  assert.equal(throwingScope.legacyFitStorageCleaned, true);
}

function testKeywordLineBreaks() {
  const text = 'Keywords: Aluminum particle\nShock speed\nEquivalence ratio\nPulsating shock\nHomogeneous reaction\nHeterogeneous reaction';
  const block = { type: 'text', lines: [{ spans: [{ type: 'text', content: text }] }] };
  assert.equal(LayoutHelpers.plainBlockText(block), text, '单个 span 内的关键词换行必须保留到翻译输入');
  assert.equal(LayoutHelpers.plainBlockText({ lines: [{ spans: [{ type: 'text', content: 'First<br />Second<br>Third' }] }] }), 'First\nSecond\nThird');
  assert(LayoutHelpers.isKeywordListText(text));
  assert(LayoutHelpers.isKeywordListText('Key words:\r\nWind\r\nLidar'));
  assert(LayoutHelpers.isKeywordListText('关键词：\n风速\n雷达'));
  assert(!LayoutHelpers.isKeywordListText('Keywords: Wind; lidar'));
  assert(!LayoutHelpers.isKeywordListText('Normal prose wraps\nonto another source line.'));
  const source = fs.readFileSync(path.join(root, 'src/workbench.js'), 'utf8');
  const helper = source.slice(source.indexOf('  const LAYOUT_PRESERVE_MODEL_LINE_BREAKS'), source.indexOf('  function renderLayoutTocRows('));
  assert(helper.includes('LAYOUT_PRESERVE_MODEL_LINE_BREAKS = false'), '默认关闭全量保留模型换行，避免正文物理折行破坏排版');
  const render = vm.runInNewContext(`${helper.replace('LAYOUT_PRESERVE_MODEL_LINE_BREAKS = false', 'LAYOUT_PRESERVE_MODEL_LINE_BREAKS = true')}\nrenderLayoutTranslatedText`, { Markdown: M, imageResolver: () => '' });
  const translated = '关键词：铝颗粒\n激波速度\n当量比\n脉动激波\n均相反应\n非均相反应';
  assert.equal((render(translated, true).match(/<br \/>/g) || []).length, 5);
  assert.equal(render('模型返回的第一行\n模型返回的第二行'), '模型返回的第一行<br />模型返回的第二行');
  assert.equal(render('第一段\r\n\r\n第二段\r第三行'), '第一段<br /><br />第二段<br />第三行', '模型返回的空行和不同换行格式均须保留');
  assert.equal(render('第一条\n第二条\n第三条', false), '第一条<br />第二条<br />第三条', '未知内容类型也须保留模型换行');
  assert(!M.renderInline('源 PDF 的物理折行\n仍由栏宽决定').includes('<br'), '通用原文渲染保持原有重排行为');
  const math = '\\[\\begin{aligned}a&=b\\\\\nc&=d\\end{aligned}\\]';
  assert.equal(render(math), M.renderInline(math), '公式内部换行不能转换为 HTML 换行');
  assert.equal(render('公式：\n' + math + '\n结束'), '公式：<br />' + M.renderInline(math) + '<br />结束');
  const legacyRender = vm.runInNewContext(`${helper}\nrenderLayoutTranslatedText`, { Markdown: M, imageResolver: () => '' });
  assert(!legacyRender('普通正文\n第二行').includes('<br'), '关闭内部开关后恢复旧的普通正文重排');
  assert.equal(legacyRender(translated, true), render(translated), '关闭开关后仍保留旧的关键词换行策略');
  assert.equal(render('关键词：铝颗粒激波速度当量比', true), '关键词：铝颗粒激波速度当量比', '旧译文没有边界时不猜测切分');
  assert(render('<script>alert(1)</script>\n激波', true).includes('&lt;script&gt;'), '保留换行仍须转义不可信 HTML');
}

function testLayoutDOIWrapBoundaries() {
  const source = fs.readFileSync(path.join(root, 'src/workbench.js'), 'utf8');
  const helper = source.slice(source.indexOf('  function restoreLayoutDOIWraps('), source.indexOf('  function layoutPartHTML('));
  const restore = vm.runInNewContext(`${helper}\nrestoreLayoutDOIWraps`, { U });
  for (const text of ['doi:10.1234/abc\nPublished online', 'https://doi.org/10.1234/abc\nPublished online\n2026']) {
    assert.equal(restore(text, text), text, 'ordinary prose following a DOI must remain separate');
    assert.equal(restore(text.replace(/\n/g, ' '), text), text.replace(/\n/g, ' '));
  }
  for (const [text, expected] of [
    ['https://doi.org/10.\n1016/j.neuron.2010.12.006 PMID: 21220100', 'https://doi.org/10.1016/j.neuron.2010.12.006 PMID: 21220100'],
    ['https://doi.org/10.1073/pnas.\n1101553108', 'https://doi.org/10.1073/pnas.1101553108'],
    ['https://doi.org/10.1158/1078-0432.CCR-07-\n4717', 'https://doi.org/10.1158/1078-0432.CCR-07-4717'],
    ['https://doi.org/10.1234/\nabc\nPublished online', 'https://doi.org/10.1234/abc\nPublished online']
  ]) {
    assert.equal(restore(text, text), expected);
    assert.equal(restore(U.escapeHTML(text.replace(/\n/g, ' ')), text, true), U.escapeHTML(expected.replace(/\n/g, ' ')));
  }
}

async function testLayoutPDFAttachmentReplacementKeepsLatest() {
  const prototype = context.LitMTrans.Controller.prototype;
  const methods = [prototype.generateLayoutPDFAttachments, prototype.layoutPDFAttachmentState].map(method => method.toString());
  const calls = [];
  let oldIDs = [1, 2, 3, 4, 5], failImport = false, failTrash = false, failRegistry = false;
  const titles = { 1: '用户改名后的译文', 2: '用户改名后的对照', 3: '原始PDF', 4: '简体中文-译文-paper', 5: '简体中文-译文-paper' };
  const itemOverrides = {};
  const originalRegistry = [
    { parseRevisionID: 'current', targetLanguage: '简体中文', translationKey: 'key-1', comparisonKey: 'key-2' },
    { parseRevisionID: 'old-paddle', targetLanguage: '简体中文', translationKey: 'key-5' }
  ];
  let registry = originalRegistry;
  const { generateLayoutPDFAttachments: create, layoutPDFAttachmentState } = vm.runInNewContext(`({ ${methods.join(',')} })`, {
    U: { extension: () => '.pdf', safeStem: value => value, normalizeLanguageName: value => value },
    PathUtils: { join: (...parts) => parts.join('/') },
    LitMTrans: context.LitMTrans,
    Zotero: {
      getMainWindow: () => ({}),
      Items: {
        get: id => ({ id, libraryID: 1, parentID: 10, isAttachment: () => true,
          attachmentContentType: 'application/pdf', getField: () => titles[id], ...itemOverrides[id] }),
        getByLibraryAndKey: (_libraryID, key) => {
          const id = Number(key.replace('key-', ''));
          return oldIDs.includes(id) ? { id, key } : null;
        },
        trashTx: async ids => { if (failTrash) throw new Error('trash failed'); calls.push(`trash:${ids.join(',')}`); },
        erase: async ids => calls.push(`erase:${ids.join(',')}`)
      }
    },
  });
  const controller = {
    layoutPDFAttachmentState,
    generatedPDFHasUserContent: context.LitMTrans.Controller.prototype.generatedPDFHasUserContent,
    attachmentContext: async () => ({ filePath: 'paper.pdf', title: 'paper', documentID: 'doc', attachment: { id: 3, libraryID: 1 }, parent: { id: 10, isRegularItem: () => true, getAttachments: () => oldIDs } }),
    getSettings: () => ({ targetLanguage: '简体中文' }),
    storage: { temporaryDir: () => 'temp', path: (...parts) => parts.join('/'),
      getDocumentMeta: async () => ({ parseRevisionID: 'current', parseProvider: 'mineru', parseModel: 'vlm' }),
      readJSON: async () => registry,
      writeJSON: async (_path, value) => { if (failRegistry) throw new Error('registry failed'); registry = value; },
      ensureDir: async () => {}, remove: async () => calls.push('cleanup'), setDocumentMeta: async () => calls.push('meta') },
    printWorkbenchPDF: async () => calls.push('print'),
    createLayoutComparisonPDF: async () => calls.push('comparison'),
    addLayoutAttachmentLinks: async () => {},
    createGeneratedPDFAttachment: async (_context, _file, title) => {
      calls.push(`import:${title}`);
      if (failImport && title.includes('对照版')) throw new Error('import failed');
      const id = title.includes('对照版') ? 12 : 11;
      return { id, key: `key-${id}` };
    }
  };
  const run = (replaceExisting = true) => create.call(controller, {}, { layoutIdentity: 'new', replaceExisting });
  assert.equal((await run(false)).cancelled, true, 'recorded attachments require consent before printing');
  assert.deepEqual(calls, []);
  const replaced = await run();
  assert.equal(replaced.translationAttachmentID, 11);
  assert.deepEqual(calls.slice(-3), ['trash:4,5,1,2', 'meta', 'cleanup']);
  assert(calls.includes('import:简体中文-译文-paper'));
  assert(calls.indexOf('import:简体中文-译文对照版-paper') < calls.indexOf('trash:4,5,1,2'), 'save both replacements before moving any old attachment');
  assert(!calls.includes('trash:3'), 'never touch the original PDF');
  assert.equal(registry.length, 1, 'same-language PDFs from all parser revisions are replaced');
  assert.equal(registry[0].translationKey, 'key-11');
  registry = originalRegistry;
  calls.length = 0; failImport = true;
  await assert.rejects(run, /import failed/);
  assert(!calls.some(call => call.startsWith('trash:') || call === 'meta'), 'a failed replacement must preserve both old attachments');
  assert(calls.includes('erase:11'), 'erase the first newly imported attachment and its storage files when the second fails');
  assert.equal(calls.at(-1), 'cleanup');
  calls.length = 0; failImport = false; failTrash = true;
  await assert.rejects(run, /trash failed/);
  assert(calls.includes('erase:11,12'), 'erase only the new pair if moving the old pair fails');
  assert(!calls.includes('meta'));
  assert.deepEqual(registry, originalRegistry);
  calls.length = 0; failTrash = false; failRegistry = true;
  await assert.rejects(run, /registry failed/);
  assert(calls.includes('erase:11,12'));
  assert(!calls.some(call => call.startsWith('trash:')), 'failed ownership publication must leave old PDFs untouched');
  failRegistry = false;
  failTrash = false;
  calls.length = 0; failImport = false; oldIDs = [3, 4, 6, 7, 8, 9, 10];
  for (const id of [3, 7, 8, 9, 10]) titles[id] = titles[4];
  titles[6] = `${titles[4]}（备份）`;
  itemOverrides[7] = { attachmentContentType: 'text/plain' };
  itemOverrides[8] = { parentID: 20 };
  itemOverrides[9] = { libraryID: 2 };
  itemOverrides[10] = { deleted: true };
  assert.equal((await run(false)).cancelled, true, 'legacy attachments also require consent before printing');
  assert.deepEqual(calls, []);
  await run();
  assert(calls.includes('trash:4'), 'replace exact-title legacy PDFs even without an ownership record');
  assert.deepEqual(calls.filter(call => call.startsWith('trash:')), ['trash:4'], 'preserve source, similar titles, non-PDFs, other parents/libraries and trashed items');
  calls.length = 0; oldIDs = [3];
  assert.equal((await run(false)).translationAttachmentID, 11, 'first generation needs no replacement consent');
  assert(!calls.some(call => call.startsWith('trash:')), 'generation without any old PDF must not remove anything');
  calls.length = 0;
  oldIDs = [1, 2, 3, 4, 5];
  titles[4] = '简体中文-译文对照版-paper';
  registry = [{ parseRevisionID: 'current', targetLanguage: '简体中文', layoutIdentity: 'new', translationKey: 'key-1', comparisonKey: 'key-2' }];
  const cached = await run();
  assert(cached.cached);
  assert.deepEqual(calls, ['trash:4,5', 'meta'], 'cached publication removes same-title legacy duplicates without printing or removing the current pair');
  calls.length = 0;
  await assert.rejects(create.call(controller, {}, { layoutIdentity: 'old', parseRevisionID: 'old-paddle' }), /解析结果已变化/);
  assert.equal(calls.length, 0);
  registry = originalRegistry;
  calls.length = 0;
  itemOverrides[4] = { getAnnotations: () => [{ id: 90 }] };
  itemOverrides[5] = { getNotes: () => [91] };
  await run();
  assert.deepEqual(calls.filter(call => call.startsWith('trash:')), ['trash:1,2'], 'annotated PDFs and attached notes must survive a table display update');
}

async function testDocumentCleanupRemovesGeneratedPDFsAndFontOnly() {
  const prototype = context.LitMTrans.Controller.prototype;
  let registry = [{ translationKey: 'ZH', comparisonKey: 'COMPARE' }, { translationKey: 'EN', comparisonKey: 'ZH' }];
  const items = new Map(['SOURCE', 'ZH', 'COMPARE', 'EN', 'UNRELATED'].map((key, index) => [key, {
    id: index + 1, key, libraryID: 1, parentID: 10,
    attachmentContentType: 'application/pdf', isAttachment: () => true, getField: () => key
  }]));
  const removed = [];
  const parent = { id: 10, isRegularItem: () => true, getField: () => 'paper',
    getAttachments: () => [...items.values()].filter(item => item.parentID === 10).map(item => item.id) };
  const legacy = { id: 6, key: 'LEGACY', libraryID: 1, parentID: 10,
    attachmentContentType: 'application/pdf', isAttachment: () => true,
    getField: () => '简体中文-译文-paper' };
  let failTrash = false;
  const globals = {
    Zotero: { Items: {
      get: id => id === 10 ? parent : [...items.values()].find(item => item.id === id),
      getByLibraryAndKey: (_library, key) => items.get(key),
      trashTx: async ids => { if (failTrash) throw new Error('trash failed'); removed.push(...ids); }
    } },
    displayTitle: () => 'paper',
    U: { safeStem: U.safeStem, setPref: (key, value) => { assert.equal(key, 'layoutReaderFonts'); savedFonts = JSON.parse(value); } }
  };
  const remove = vm.runInNewContext(`({ ${prototype.removeGeneratedPDFAttachments} }).removeGeneratedPDFAttachments`, globals);
  const clear = vm.runInNewContext(`({ ${prototype.clearStorageData} }).clearStorageData`, globals);
  let savedFonts = null, deletedCache = false, inCleanup = false;
  const controller = {
    operations: new Map(), tabs: new Map(),
    removeCAJReaderAttachment: async () => ({ removed: false }),
    getLayoutReaderFonts: () => ({ '1-SOURCE': 9, '1-OTHER': 12 }),
    storage: {
      path: (...parts) => parts.join('/'), readJSON: async () => registry,
      parseDocumentID: () => ({ libraryID: 1, key: 'SOURCE' }),
      clearDocumentSubcategory: async (_id, category, beforeRemove) => {
        inCleanup = true;
        try { if (beforeRemove) await beforeRemove(); deletedCache = true; return { cleared: true }; }
        finally { inCleanup = false; }
      }
    },
    removeGeneratedPDFAttachments: function (id) { assert(inCleanup); return remove.call(this, id); }
  };
  await clear.call(controller, { target: 'document', documentID: '1-SOURCE', category: 'all' });
  assert.deepEqual(removed, [2, 3, 4], 'remove all registered languages once, preserving source and unregistered PDFs');
  assert.deepEqual(savedFonts, { '1-OTHER': 12 }, 'reset only this document font');
  assert(deletedCache);
  removed.length = 0;
  registry = [];
  items.set('LEGACY', legacy);
  items.set('LEGACY_COMPARE', { ...legacy, id: 7, key: 'LEGACY_COMPARE', getField: () => 'English-译文对照版-paper' });
  items.set('SIMILAR', { ...legacy, id: 8, key: 'SIMILAR', getField: () => '简体中文-译文-paper（备份）' });
  items.set('NON_PDF', { ...legacy, id: 9, key: 'NON_PDF', attachmentContentType: 'text/plain' });
  items.get('SOURCE').getField = () => '简体中文-译文-paper';
  await clear.call(controller, { target: 'document', documentID: '1-SOURCE', category: 'all' });
  assert.deepEqual(removed, [6, 7], 'without a registry, remove only exact generated titles in all languages and preserve source, similar names and non-PDFs');
  registry = [{ translationKey: 'LEGACY', comparisonKey: 'LEGACY_COMPARE' }];
  removed.length = 0;
  await clear.call(controller, { target: 'document', documentID: '1-SOURCE', category: 'all' });
  assert.deepEqual(removed, [6, 7], 'registered and title-matched attachments must be removed only once');
  removed.length = 0; savedFonts = null; deletedCache = false; failTrash = true;
  await assert.rejects(clear.call(controller, { target: 'document', documentID: '1-SOURCE', category: 'all' }), /trash failed/);
  assert(!deletedCache && !savedFonts, 'retain ownership records and font when attachment cleanup fails');
  failTrash = false;
  for (const key of ['SOURCE', 'UNRELATED']) {
    if (key === 'UNRELATED') items.get(key).parentID = 20;
    registry = [{ translationKey: key }];
    await assert.rejects(clear.call(controller, { target: 'document', documentID: '1-SOURCE', category: 'all' }), /关联信息异常/);
    assert.equal(removed.length, 0, 'never remove original or attachments belonging to another item');
  }
  await clear.call(controller, { target: 'document', documentID: '1-SOURCE', category: 'translation' });
  assert.equal(savedFonts, null, 'partial cleanup must keep font and PDF attachments');
  let callbacks = 0;
  const missing = { documentDir: () => '/missing', exists: async () => false };
  const clearMissing = context.LitMTrans.Storage.prototype.clearDocumentSubcategory;
  await clearMissing.call(missing, '1-SOURCE', 'all', async () => callbacks++);
  assert.equal(callbacks, 1, 'clear residual attachments even when a previous cleanup already removed the document directory');
  await clearMissing.call(missing, '1-SOURCE', 'translation', async () => callbacks++);
  assert.equal(callbacks, 1, 'partial cleanup must not trigger attachment removal');
}

async function testMinerUReadingOrderAndLegacyFallback() {
  const storage = new MemoryStorage();
  const service = new LayoutTranslationService(storage, { getSettings: () => ({ targetLanguage: "简体中文" }) });
  const mineruPage = {
    page_size: [612, 792],
    preproc_blocks: [
      { index: 1, type: "title", bbox: [45, 423, 143, 435], lines: [{ spans: [{ type: "text", content: "INTRODUCTION" }] }] },
      { index: 2, type: "text", bbox: [45, 446, 290, 578], lines: [{ spans: [{ type: "text", content: "Left column first paragraph." }] }] },
      { index: 3, type: "text", bbox: [45, 578, 290, 675], lines: [{ spans: [{ type: "text", content: "Ends with microsec-" }] }] },
      { index: 4, type: "text", bbox: [304, 423, 549, 483], lines: [{ spans: [{ type: "text", content: "onds after detonation." }] }] },
      {
        index: 6, type: "table", bbox: [45, 80, 550, 220], lines: [],
        blocks: [
          { index: 5, type: "table_caption", bbox: [45, 60, 200, 76], lines: [{ spans: [{ type: "text", content: "Table 1" }] }] },
          { index: 6, type: "table_body", bbox: [45, 80, 550, 200], image_path: "images/t1.png", lines: [] },
          { index: 7, type: "table_footnote", bbox: [45, 202, 400, 220], lines: [{ spans: [{ type: "text", content: "Note. Footnote text." }] }] }
        ]
      }
    ]
  };
  const flat = service.flattenPage(mineruPage, 0, "doc-mineru", {});
  const translatableIDs = flat.blocks.filter(block => block.translatable).map(block => block.id);
  assert.deepEqual(translatableIDs, ["p001_b0001", "p001_b0002", "p001_b0003", "p001_b0004", "p001_c0005", "p001_c0006"],
    "MinerU 页面应遵循 index 阅读顺序，同时保持块 ID 不变");

  const legacyPage = {
    page_size: [612, 792],
    preproc_blocks: [
      { type: "text", bbox: [45, 300, 290, 360], lines: [{ spans: [{ type: "text", content: "Lower block" }] }] },
      { type: "text", bbox: [45, 100, 290, 160], lines: [{ spans: [{ type: "text", content: "Upper block" }] }] }
    ]
  };
  const legacyFlat = service.flattenPage(legacyPage, 0, "doc-legacy", {});
  assert.deepEqual(legacyFlat.blocks.map(block => block.text), ["Upper block", "Lower block"],
    "缺少 index 元数据的旧布局仍回退坐标排序");
}

async function testExtractRecordsDefersInterruptingCaptionsAndSplitChunks() {
  const storage = new MemoryStorage();
  const service = new LayoutTranslationService(storage, { getSettings: () => ({ targetLanguage: "简体中文" }) });
  const layout = {
    pages: [
      {
        page_size: [612, 792],
        preproc_blocks: [
          { index: 1, type: "text", bbox: [45, 500, 290, 650], lines: [{ spans: [{ type: "text", content: "This behavior is related" }] }] },
          {
            index: 2, type: "chart", bbox: [304, 80, 550, 260], lines: [],
            blocks: [{ index: 3, type: "chart_caption", bbox: [304, 262, 550, 290], lines: [{ spans: [{ type: "text", content: "Fig. 2 Experimental oscillograms." }] }] }]
          },
          { index: 4, type: "text", bbox: [304, 300, 550, 480], lines: [{ spans: [{ type: "text", content: "to specific features of the scheme. Moreover, the measure-" }] }] }
        ]
      },
      {
        page_size: [612, 792],
        preproc_blocks: [
          {
            index: 2, type: "table", bbox: [45, 80, 550, 240], lines: [],
            blocks: [
              { index: 1, type: "table_caption", bbox: [45, 60, 200, 76], lines: [{ spans: [{ type: "text", content: "Table 1" }] }] },
              { index: 3, type: "table_footnote", bbox: [45, 244, 480, 268], lines: [{ spans: [{ type: "text", content: "Note. Mean particle size." }] }] }
            ]
          },
          { index: 4, type: "text", bbox: [45, 280, 290, 380], lines: [{ spans: [{ type: "text", content: "ment conductors may experience deformation." }] }] },
          { index: 5, type: "title", bbox: [45, 400, 290, 420], lines: [{ spans: [{ type: "text", content: "DISCUSSION" }] }] }
        ]
      }
    ]
  };
  const records = await service.extractRecords("doc-float", layout, {});
  assert.deepEqual(records.map(record => record.id), [
    "p001_b0001", "p001_b0003", "p002_b0003", "p001_c0002", "p002_c0001", "p002_c0002", "p002_b0004"
  ], "跨栏与跨页浮动图注应后移至续写正文之后，使断句紧邻");

  // BabelDoc 浮动表格单元格（table_text）夹在跨页断句之间时，整张表格应保持单元格相对顺序整体后移。
  const babelDocID = "doc-babel-float";
  const babelRaw = {
    pages: [
      {
        blocks: [
          { id: "p001-b0001", bbox: [40, 500, 280, 620], text: "Chromogenic detection was then", nativeText: "Chromogenic detection was then" },
          { id: "p002-b0001", bbox: [40, 60, 500, 80], text: "Table 1 Summary", nativeText: "Table 1 Summary" },
          { id: "p002-b0002", bbox: [40, 90, 200, 110], text: "Column A", nativeText: "Column A", tablePosition: [0, 0, 0] },
          { id: "p002-b0003", bbox: [210, 90, 400, 110], text: "Column B", nativeText: "Column B", tablePosition: [0, 0, 1] },
          { id: "p002-b0004", bbox: [40, 260, 280, 340], text: "conducted by addition of substrate.", nativeText: "conducted by addition of substrate." }
        ]
      }
    ]
  };
  await storage.writeJSON(storage.path(babelDocID, "parser-source", "babeldoc", "babeldoc-result.json"), babelRaw);
  const babelLayout = {
    pages: [
      {
        parser_schema: "litmtrans-document-v1",
        page_size: [612, 792],
        preproc_blocks: [
          { type: "text", bbox: [40, 500, 280, 620], parser: { schema: "litmtrans-document-v1", id: "p001-b0001", readingOrder: 0, translatable: true, semanticRole: "paragraph", source: { provider: "babeldoc" } }, lines: [{ spans: [{ type: "text", content: "Chromogenic detection was then" }] }] },
          { type: "table_caption", bbox: [40, 60, 500, 80], parser: { schema: "litmtrans-document-v1", id: "p002-b0001", readingOrder: 1, translatable: true, semanticRole: "table_caption", source: { provider: "babeldoc" } }, lines: [{ spans: [{ type: "text", content: "Table 1 Summary" }] }] },
          { type: "text", bbox: [40, 90, 200, 110], parser: { schema: "litmtrans-document-v1", id: "p002-b0002", readingOrder: 2, translatable: true, semanticRole: "table_text", source: { provider: "babeldoc" } }, lines: [{ spans: [{ type: "text", content: "Column A" }] }] },
          { type: "text", bbox: [210, 90, 400, 110], parser: { schema: "litmtrans-document-v1", id: "p002-b0003", readingOrder: 3, translatable: true, semanticRole: "table_text", source: { provider: "babeldoc" } }, lines: [{ spans: [{ type: "text", content: "Column B" }] }] },
          { type: "text", bbox: [40, 260, 280, 340], parser: { schema: "litmtrans-document-v1", id: "p002-b0004", readingOrder: 4, translatable: true, semanticRole: "paragraph", source: { provider: "babeldoc" } }, lines: [{ spans: [{ type: "text", content: "conducted by addition of substrate." }] }] }
        ]
      }
    ]
  };
  const babelRecords = await service.extractRecords(babelDocID, babelLayout, {}, { translateTables: true });
  assert.deepEqual(babelRecords.map(record => record.id), [
    "p001-b0001", "p002-b0004", "p002-b0001", "p002-b0002", "p002-b0003"
  ], "BabelDoc 浮动表格单元格不应阻断跨页断句顺排，且单元格相对顺序保持不变");

  // BabelDoc 同行被错误拆分成不同类型的图注/表注碎片不得触发浮动避让。
  const inlineSplitDocID = "doc-babel-inline-caption";
  const inlineSplitRaw = {
    pages: [
      {
        blocks: [
          { id: "p001-b0001", bbox: [114.5, 241.4, 150.7, 251.0], text: "Fig. 4. QS", nativeText: "Fig. 4. QS" },
          { id: "p001-b0002", bbox: [151.2, 241.4, 326.1, 249.4], text: "P data for 15 tests. Each test shows data from two", nativeText: "P data for 15 tests. Each test shows data from two" },
          { id: "p001-b0003", bbox: [329.5, 241.4, 355.8, 249.4], text: "sensors.", nativeText: "sensors." },
          { id: "p001-b0004", bbox: [68.6, 547.8, 296.8, 558.9], text: "Figure 5 shows the measured shock particle velocity", nativeText: "Figure 5 shows the measured shock particle velocity" },
          { id: "p001-b0005", bbox: [67.0, 587.8, 255.9, 597.6], text: "TABLE I. Hugoniot parameters obtained in this expe", nativeText: "TABLE I. Hugoniot parameters obtained in this expe" },
          { id: "p001-b0006", bbox: [256.1, 587.8, 278.9, 595.9], text: "riment.", nativeText: "riment." }
        ]
      }
    ]
  };
  await storage.writeJSON(storage.path(inlineSplitDocID, "parser-source", "babeldoc", "babeldoc-result.json"), inlineSplitRaw);
  const inlineSplitLayout = {
    pages: [
      {
        parser_schema: "litmtrans-document-v1",
        page_size: [612, 792],
        preproc_blocks: [
          { type: "text", bbox: [114.5, 241.4, 150.7, 251.0], parser: { schema: "litmtrans-document-v1", id: "p001-b0001", readingOrder: 0, translatable: true, semanticRole: "paragraph", source: { provider: "babeldoc" } }, lines: [{ spans: [{ type: "text", content: "Fig. 4. QS" }] }] },
          { type: "image_caption", bbox: [151.2, 241.4, 326.1, 249.4], parser: { schema: "litmtrans-document-v1", id: "p001-b0002", readingOrder: 1, translatable: true, semanticRole: "caption", source: { provider: "babeldoc" } }, lines: [{ spans: [{ type: "text", content: "P data for 15 tests. Each test shows data from two" }] }] },
          { type: "text", bbox: [329.5, 241.4, 355.8, 249.4], parser: { schema: "litmtrans-document-v1", id: "p001-b0003", readingOrder: 2, translatable: true, semanticRole: "paragraph", source: { provider: "babeldoc" } }, lines: [{ spans: [{ type: "text", content: "sensors." }] }] },
          { type: "text", bbox: [68.6, 547.8, 296.8, 558.9], parser: { schema: "litmtrans-document-v1", id: "p001-b0004", readingOrder: 3, translatable: true, semanticRole: "paragraph", source: { provider: "babeldoc" } }, lines: [{ spans: [{ type: "text", content: "Figure 5 shows the measured shock particle velocity" }] }] },
          { type: "table_caption", bbox: [67.0, 587.8, 255.9, 597.6], parser: { schema: "litmtrans-document-v1", id: "p001-b0005", readingOrder: 4, translatable: true, semanticRole: "caption", source: { provider: "babeldoc" } }, lines: [{ spans: [{ type: "text", content: "TABLE I. Hugoniot parameters obtained in this expe" }] }] },
          { type: "text", bbox: [256.1, 587.8, 278.9, 595.9], parser: { schema: "litmtrans-document-v1", id: "p001-b0006", readingOrder: 5, translatable: true, semanticRole: "paragraph", source: { provider: "babeldoc" } }, lines: [{ spans: [{ type: "text", content: "riment." }] }] }
        ]
      }
    ]
  };
  const inlineSplitRecords = await service.extractRecords(inlineSplitDocID, inlineSplitLayout, {}, { translateTables: true });
  assert.deepEqual(inlineSplitRecords.map(record => record.id), [
    "p001-b0001", "p001-b0002", "p001-b0003", "p001-b0004", "p001-b0005", "p001-b0006"
  ], "同一水平行被错误分类拆分的图注/表注碎片应保持原序，不得误移");

  const splitChunkInput = [
    { id: "b1", type: "text", text: "Complete first paragraph." },
    { id: "b2", type: "text", text: "Split across chunk boundary with measure-" },
    { id: "b3", type: "text", text: "ment conductors remaining intact." },
    { id: "b4", type: "text", text: "Final complete paragraph." }
  ];
  const groups = service.groupRecords(splitChunkInput, 0, 2);
  assert.deepEqual(groups.map(group => group.map(record => record.id)), [["b1", "b2", "b3"], ["b4"]],
    "分块边界命中跨块断句时应延后切分以保持句意完整");
  const singleGroups = service.groupRecords(splitChunkInput, 0, 1);
  assert.equal(singleGroups.length, 4, "显式单块分块（maxBlocks=1）保持逐块切分");
}

async function testFastGroupRecordsIndependentCursorMatching() {
  const service = new LayoutTranslationService(new MemoryStorage(), {});
  const longLead = `${"Detonation conductivity measurements [v1] reveal complex behavior across the reaction zone. ".repeat(24)}This behavior is related`;
  const longContinuation = `to specific features of the measurement scheme and is caused by small current leads. ${"Experimental results confirm microsecond oxidation on particle surfaces. ".repeat(8)}`;
  const records = [
    { id: "p001_b0001", page: 1, type: "title", text: "Interaction of Aluminum with Detonation Products" },
    { id: "p001_b0002", page: 1, type: "text", text: "Abstract with [v0] placeholder that cannot exact-match cleaned Markdown." },
    { id: "p001_b0003", page: 1, type: "text", text: longLead },
    { id: "p001_b0004", page: 1, type: "text", text: longContinuation },
    { id: "p001_c0005", page: 1, type: "chart_caption", text: "Fig. 2 Experimental oscillograms obtained with different measuring cells." },
    { id: "p002_b0001", page: 2, type: "text", text: `${"The final conclusion confirms microsecond reaction kinetics on the particle surface. ".repeat(8)}` }
  ];
  const fullMarkdown = [
    "# Interaction of Aluminum with Detonation Products",
    "Abstract with x+y formula that differs from placeholder text.",
    "Fig. 2 Experimental oscillograms obtained with different measuring cells.",
    records[5].text
  ].join("\n\n");
  const groups = service.fastGroupRecords(records, fullMarkdown);
  const bodyGroups = groups.filter(group => group.every(record => record.type === "text"));
  const bodyIDs = bodyGroups.flat().map(record => record.id);
  assert.deepEqual(bodyIDs, ["p001_b0002", "p001_b0003", "p001_b0004", "p002_b0001"],
    "未精确命中全文 Markdown 的块（如 BabelDoc [v1] 占位符或 Paddle 公式块）必须保留在原阅读顺序，不得被甩至文末");
  const splitGroup = bodyGroups.find(group => group.some(record => record.id === "p001_b0003"));
  assert(splitGroup && splitGroup.some(record => record.id === "p001_b0004"),
    "fastGroupRecords 切块边界命中跨块断句时应复用 continuesSplitSentence 保持同组");

  // 验证 translateTableRecords 对 BabelDoc 压缩表格输出 parts 格式且不误开 cells，以及快速模式前缀稳定性与图片补译提示词。
  const prompts = [];
  const promptService = new LayoutTranslationService(new MemoryStorage(), {
    getSettings: () => ({ provider: "deepseek", baseURL: "https://api.deepseek.com", model: "deepseek-chat", apiKey: "k", targetLanguage: "简体中文" }),
    isWebEngineActive: () => false,
    resolveConfig: config => config,
    ensureConfiguredModel: async config => config,
    complete: async messages => {
      const userText = messages.at(-1).content;
      prompts.push(userText);
      const payload = userText.split("Input blocks JSON:\n")[1] || userText;
      if (payload.includes('"parts"')) {
        const rows = [{ id: "p001-b0002", parts: ["列 A", "列 B"] }];
        if (payload.includes("p001-b0004")) rows.push({ id: "p001-b0004", text: "公式 [v1]" });
        return { text: JSON.stringify({ translations: rows }) };
      }
      if (payload.includes("p001-b0001")) return { text: JSON.stringify({ translations: [{ id: "p001-b0001", text: "标题" }] }) };
      if (payload.includes("I1")) return { text: JSON.stringify({ translations: [{ id: "I1", cells: [[1, "无需翻译"]] }], formula_replacements: [] }) };
      return { text: JSON.stringify({ translations: [{ id: "T1", cells: [[1, "方案"], [2, "Rx, mΩ"]] }] }) };
    }
  });
  await promptService.translateTableRecords(
    [
      { id: "p001-b0002", page: 1, type: "text", semanticRole: "table_text", babeldoc: true, table_position: [0, 0, 0], text: "Column A" },
      { id: "p001-b0003", page: 1, type: "text", semanticRole: "table_text", babeldoc: true, table_position: [0, 0, 1], text: "Column B" }
    ],
    { provider: "deepseek", baseURL: "https://api.deepseek.com", model: "deepseek-chat", apiKey: "k", targetLanguage: "简体中文" },
    false, "Context markdown", "doc-table-prompt", "fp", null, null
  );
  assert(!prompts[0].includes('"cells":[[1,'), "BabelDoc 原生 table_text 补译不得混入 table_cells 的 cells 格式规范");
  assert(prompts[0].includes('- Compacted blocks with "parts"'), "BabelDoc 压缩表格补译顶部格式应明确包含 parts 结构");
  assert(prompts[0].indexOf("===== END FULL PAPER MARKDOWN =====") < prompts[0].indexOf("Table positions identify"),
    "table_position 与 parts 细则应位于全文 Markdown 之后以保护前缀缓存");

  await promptService.translateTableRecords(
    [{ id: "t1", wireID: "T1", page: 1, type: "table_cells", cells: [[0, "Scheme"], [1, "Rx, mΩ"]] }],
    { provider: "deepseek", baseURL: "https://api.deepseek.com", model: "deepseek-chat", apiKey: "k", targetLanguage: "简体中文" },
    false, "Context markdown", "doc-table-prompt", "fp", null, null
  );
  assert(prompts[1].includes('"cells":[[1,"translation"]]') && prompts[1].includes("keep pure symbols"),
    "table_cells 补译应包含统一 cells 格式与纯符号保留说明");

  // 快速模式下标题组与含占位符/压缩表格的正文组在全文 Markdown 结束前的前缀必须逐字节一致。
  const sharedFastSettings = {
    provider: "deepseek", baseURL: "https://api.deepseek.com", model: "deepseek-chat", apiKey: "k",
    targetLanguage: "简体中文", fullMarkdownContext: "FULL PAPER MARKDOWN BODY",
    hasTableTargets: false, hasImageTargets: false, hasCompactParts: true
  };
  await promptService.translateGroup(
    [{ id: "p001-b0001", page: 1, type: "title", text: "Title" }],
    "", "", "doc-fast-prefix", "id-fast", sharedFastSettings, 0, 2, null, null
  );
  await promptService.translateGroup(
    [
      { id: "p001-b0002", page: 1, type: "text", semanticRole: "table_text", babeldoc: true, table_position: [0, 0, 0], text: "Column A" },
      { id: "p001-b0003", page: 1, type: "text", semanticRole: "table_text", babeldoc: true, table_position: [0, 0, 1], text: "Column B" },
      { id: "p001-b0004", page: 1, type: "text", babeldoc: true, babeldocPlaceholders: true, text: "Formula [v1]" }
    ],
    "", "", "doc-fast-prefix", "id-fast", sharedFastSettings, 1, 2, null, null
  );
  const marker = "===== END FULL PAPER MARKDOWN =====";
  assert.equal(
    prompts[2].slice(0, prompts[2].indexOf(marker) + marker.length),
    prompts[3].slice(0, prompts[3].indexOf(marker) + marker.length),
    "快速模式各组在全文 Markdown 结束前必须共享完全一致的提示词前缀"
  );

  // 图片自动补译必须显式声明返回“无需翻译”时不保留保护标记。
  const imageRecord = { id: "img0", wireID: "I1", page: 1, type: "image_labels", cells: [[0, "⟦0⟧, μsec"]] };
  await promptService.translateGroup(
    [imageRecord], "", "", "doc-img-retry", "id-img",
    {
      ...sharedFastSettings,
      fullMarkdownContext: "",
      hasImageTargets: true,
      retryDetails: new Map([["img0", { reasons: ["missing"], details: "missing", currentTranslation: "" }]])
    },
    0, 1, null, null
  );
  assert(prompts[4].includes('return exactly "无需翻译" without its protected markers'),
    "图片自动补译提示词必须明确“无需翻译”不保留保护标记");

  // 验证补译提示词保留公式/TeX双反斜杠、BabelDoc占位符、术语指南与自定义指令，且原生表格补译漏块时会补发一次。
  const retryPrompts = [];
  let tableSuppCalls = 0;
  const retryStorage = new MemoryStorage();
  const retryDocID = "doc-retry-rules";
  const retryBabelRaw = {
    pages: [{
      blocks: [
        { id: "p001-b0001", bbox: [40, 90, 200, 110], text: "Column A", nativeText: "Column A", tablePosition: [0, 0, 0] },
        { id: "p001-b0002", bbox: [210, 90, 400, 110], text: "Value [v1]", nativeText: "Value [v1]", tablePosition: [0, 0, 1], placeholderHints: { "[v1]": "α" } }
      ]
    }]
  };
  await retryStorage.writeJSON(retryStorage.path(retryDocID, "parser-source", "babeldoc", "babeldoc-result.json"), retryBabelRaw);
  await retryStorage.writeText(retryStorage.path(retryDocID, "layout.json"), JSON.stringify({
    pdf_info: [{
      parser_schema: "litmtrans-document-v1",
      page_size: [612, 792],
      preproc_blocks: [
        { type: "text", bbox: [40, 90, 200, 110], parser: { schema: "litmtrans-document-v1", id: "p001-b0001", readingOrder: 0, translatable: true, semanticRole: "table_text", source: { provider: "babeldoc" } }, lines: [{ spans: [{ type: "text", content: "Column A" }] }] },
        { type: "text", bbox: [210, 90, 400, 110], parser: { schema: "litmtrans-document-v1", id: "p001-b0002", readingOrder: 1, translatable: true, semanticRole: "table_text", source: { provider: "babeldoc" } }, lines: [{ spans: [{ type: "text", content: "Value α" }] }] }
      ]
    }]
  }));
  await retryStorage.writeText(retryStorage.path(retryDocID, "full.cleaned.md"), "# Table Context");
  const retrySvc = new LayoutTranslationService(retryStorage, {
    getSettings: () => ({ provider: "deepseek", baseURL: "https://api.deepseek.com", model: "deepseek-chat", apiKey: "k", targetLanguage: "简体中文", customTranslationInstruction: "保持术语一致" }),
    isWebEngineActive: () => false,
    resolveConfig: config => config,
    ensureConfiguredModel: async config => config,
    complete: async messages => {
      const text = messages.at(-1).content;
      retryPrompts.push(text);
      tableSuppCalls++;
      if (tableSuppCalls === 1) return { text: JSON.stringify({ translations: [{ id: "p001-b0001", text: "列 A" }] }) };
      return { text: JSON.stringify({ translations: [{ id: "p001-b0002", text: "数值 [v1]" }], formula_replacements: [] }) };
    }
  });
  const suppResult = await retrySvc.supplementNativeTableText(
    retryDocID,
    { translations: {}, meta: { targetLanguage: "简体中文", sourceFingerprint: "fp-supp" } },
    {}, null, null
  );
  assert.equal(tableSuppCalls, 2, "BabelDoc 原生表格补译漏块时应补发一次聚焦补译");
  assert.equal(suppResult["p001-b0001"], "列 A");
  assert.equal(suppResult["p001-b0002"], "数值 [v1]");
  assert(retryPrompts[1].includes("Preserve every formula placeholder such as [v1]"), "补译提示词必须保留 BabelDoc 占位符规则");
  assert(retryPrompts[1].includes("encode every literal TeX backslash"), "补译提示词必须保留 TeX 双反斜杠转义规则");
  assert(retryPrompts[1].includes("保持术语一致"), "补译提示词应保留用户自定义翻译指令");

  // 验证首轮截断后第 1 轮补译再次截断时，第 2 轮补译仍延续补译末尾 table_cells。
  const salvageStorage = new MemoryStorage();
  const salvageDocID = "doc-double-salvage";
  await salvageStorage.writeText(salvageStorage.path(salvageDocID, "layout.json"), JSON.stringify({
    pdf_info: [{
      page_size: [612, 792],
      preproc_blocks: [
        { index: 1, type: "text", bbox: [40, 60, 280, 120], lines: [{ spans: [{ type: "text", content: "First paragraph." }] }] },
        { index: 2, type: "text", bbox: [40, 140, 280, 200], lines: [{ spans: [{ type: "text", content: "Second paragraph." }] }] },
        { index: 3, type: "text", bbox: [40, 220, 280, 280], lines: [{ spans: [{ type: "text", content: "Third paragraph." }] }] }
      ]
    }]
  }));
  let salvageAttempt = 0;
  const salvagePrompts = [];
  const salvageSvc = new LayoutTranslationService(salvageStorage, {
    getSettings: () => ({ provider: "deepseek", baseURL: "https://api.deepseek.com", model: "deepseek-chat", apiKey: "k", targetLanguage: "简体中文", translateTables: true, translateImages: false }),
    isWebEngineActive: () => false,
    resolveConfig: config => config,
    ensureConfiguredModel: async config => config,
    complete: async messages => {
      salvagePrompts.push(messages.at(-1).content);
      salvageAttempt++;
      if (salvageAttempt === 1) return { text: '{"translations":[{"id":"p001_b0001","text":"第一段。"},{"id":"p001_b0002","text":"截断' };
      if (salvageAttempt === 2) return { text: '{"translations":[{"id":"p001_b0002","text":"第二段。"},{"id":"p001_b0003","text":"再次截断' };
      return { text: JSON.stringify({ translations: [{ id: "p001_b0003", text: "第三段。" }, { id: "T1", cells: [[1, "方案"]] }], formula_replacements: [] }) };
    }
  });
  const fakeTable = { id: "tbl0_salvage", wireID: "T1", page: 1, type: "table_cells", cells: [[0, "Scheme"]], text: '[[0,"Scheme"]]' };
  salvageSvc.tableRequestPlan = () => ({ tables: [], records: [fakeTable], machine: false, ids: new Set([fakeTable.id]) });
  salvageSvc.imageRequestPlan = async () => ({ images: [], records: [], machine: false, ids: new Set() });
  salvageSvc.saveTableTranslations = async (_id, _s, _l, _p, received) => ({ tables: received[fakeTable.id] ? [{ id: fakeTable.id }] : [] });
  salvageSvc.buildModel = async () => ({ pages: [] });
  const salvageOut = await salvageSvc.translate(salvageDocID, { force: true, mode: "full_context" });
  assert.equal(salvageAttempt, 3, "两次截断抢救后应完成第 2 轮最终补译");
  assert(salvagePrompts[2].includes('"T1"'), "第 1 轮补译再次截断时，第 2 轮必须继续包含末尾 table_cells");
  assert.equal(salvageOut.meta.translatedTables, 1, "末尾 table_cells 应在第 2 轮补译中成功恢复");

  const manualHint = promptService.manualTableInstruction([{ id: "t1", wireID: "T1", type: "table_cells", cells: [[0, "Scheme"]] }]);
  assert(manualHint.includes("纯符号、变量、单位"), "手动翻译表格提示词应同步纯符号保留规则");
}

async function testManualRequestCodeLegacyCompatibilityAndMediaPrompts() {
  const storage = new MemoryStorage();
  const docID = "doc-manual-compat";
  const settings = { targetLanguage: "简体中文", translateTables: true, translateImages: false };
  const layout = {
    pdf_info: [
      {
        page_size: [612, 792],
        preproc_blocks: [
          { index: 1, type: "text", bbox: [45, 420, 290, 500], lines: [{ spans: [{ type: "text", content: "Left column prose." }] }] },
          { index: 2, type: "text", bbox: [304, 120, 549, 200], lines: [{ spans: [{ type: "text", content: "Right column prose." }] }] }
        ]
      }
    ]
  };
  await storage.writeText(storage.path(docID, "layout.json"), JSON.stringify(layout));
  const service = new LayoutTranslationService(storage, { getSettings: () => settings });
  const fakeTableRecord = { id: "tbl0_fp", wireID: "T1", page: 1, type: "table_cells", cells: [[0, "Scheme"]], text: '[[0,"Scheme"]]' };
  service.tableRequestPlan = () => ({ tables: [], records: [fakeTableRecord], machine: false, ids: new Set([fakeTableRecord.id]) });
  service.imageRequestPlan = async () => ({ images: [], records: [], machine: false, ids: new Set() });

  const { records, bodyRecords } = await service.manualTranslationInput(docID, settings);
  assert.deepEqual(bodyRecords.map(record => record.text), ["Left column prose.", "Right column prose."]);

  // 旧版 MinerU 按 bbox 排序时，右栏（y=120）会排在左栏（y=420）之前。
  const legacyOrder = [bodyRecords[1], bodyRecords[0], fakeTableRecord];
  const legacyCode = context.LitMTrans.Utils.hashString(JSON.stringify([
    docID, settings.targetLanguage, legacyOrder.map(record => [record.id, record.cells || record.text])
  ])).slice(0, 12);
  assert.notEqual(legacyCode, records.requestCode, "新规范任务码按块 ID 排序生成，与旧版坐标顺序任务码区分");

  const makeAnswer = code => [
    JSON.stringify({ request: code }),
    JSON.stringify({ id: bodyRecords[0].id, text: "左栏译文。" }),
    JSON.stringify({ id: bodyRecords[1].id, text: "右栏译文。" }),
    JSON.stringify({ id: "T1", cells: [[1, "方案"]] })
  ].join("\n");

  const fromLegacy = service.parseManualTranslationResponse(makeAnswer(legacyCode), records).translations;
  assert.equal(fromLegacy[fakeTableRecord.id], JSON.stringify([[0, "方案"]]), "升级前旧版顺序生成的合法回答任务码应被兼容导入");
  const fromCanonical = service.parseManualTranslationResponse(makeAnswer(records.requestCode), records).translations;
  assert.equal(fromCanonical[fakeTableRecord.id], JSON.stringify([[0, "方案"]]), "新版顺序无关任务码应正常导入");
  assert.throws(
    () => service.parseManualTranslationResponse(makeAnswer("wrongcode123"), records),
    /任务码/,
    "其他文档或错误任务码仍必须被严格拦截"
  );

  // 验证手动首轮与补救命令在含表格时顶部同时列出 text 与 cells 格式。
  const pipeline = new DocumentPipeline({
    storage: {},
    mineru: { loadParsed: async () => ({ hasLayout: true }) },
    layout: service,
    translation: {},
    chat: {},
    getSettings: () => settings
  });
  const cmd = await pipeline.manualTranslationCommand({ documentID: docID }, "layout");
  assert(cmd.includes('表格（table_cells）与图片（image_labels）块：{"id":"T1","cells":[[1,"译文"]]}'),
    "含表格/图片的手动首轮命令顶部应同时说明 cells 行格式");
  const recovery = await pipeline.manualTranslationRecoveryCommand({ documentID: docID }, "layout", { [bodyRecords[0].id]: "左栏译文。" });
  assert(recovery.includes('表格（table_cells）与图片（image_labels）块：{"id":"T1","cells":[[1,"译文"]]}'),
    "含缺失表格/图片的手动补救命令顶部应同时说明 cells 行格式");
}

function testInheritedBodyLeadingSyncAndBackoffOrder() {
  const source = fs.readFileSync(path.join(root, 'src/workbench.js'), 'utf8');
  const syncHelper = source.slice(source.indexOf('  function syncInheritedBodyFontToBodyGroup('), source.indexOf('  function tuneEach('));
  const page = {};
  const bodyNode = {
    dataset: { styleKind: 'body_text', bodyInherited: '0', lineRatio: '1.18' },
    style: { fontSize: '11.20px', lineHeight: '1.16' },
    classList: { contains: () => false },
    closest: selector => selector === '.layout-page' ? page : null
  };
  const inheritedNode = {
    dataset: { styleKind: 'body_text', bodyInherited: '1', equationDense: '0', lineRatio: '1.28' },
    style: { fontSize: '10.60px', lineHeight: '1.28' },
    closest: selector => selector === '.layout-page' ? page : null
  };
  const applied = [];
  const sync = vm.runInNewContext(`${syncHelper}\nsyncInheritedBodyFontToBodyGroup`, {
    scopedNodes: selector => selector.includes(':not([data-body-inherited="1"])') ? [bodyNode] : [inheritedNode],
    layoutControlFontSize: node => parseFloat(node.style.fontSize),
    applyGroup: (nodes, font, ratio) => {
      for (const n of nodes) {
        n.style.fontSize = `${font.toFixed(2)}px`;
        n.style.lineHeight = ratio.toFixed(3);
      }
      applied.push({ font, ratio });
    }
  });
  sync();
  assert.equal(applied.length, 1);
  assert.equal(inheritedNode.style.fontSize, '11.20px', 'inherited short block must receive the solved body font');
  assert.equal(inheritedNode.style.lineHeight, '1.160', 'inherited short block must align with the donor body leading instead of staying at 1.28');

  const safetyHelper = source.slice(source.indexOf('  function enforceFinalTextCollisionSafety('), source.indexOf('  function refreshLayoutPageScales('));
  const steps = [];
  const target = {
    dataset: { styleKind: 'body_text', bodyInherited: '1', flowKind: 'text', equationDense: '0', lineRatio: '1.20' },
    style: { fontSize: '11.00px', lineHeight: '1.20' },
    closest: () => page
  };
  const audit = vm.runInNewContext(`${safetyHelper}\nenforceFinalTextCollisionSafety`, {
    ALLOW_INHERITED_BODY_FONT_BACKOFF: true,
    document: { body: { classList: { contains: () => false } } },
    scopedNodes: () => [target],
    beginBodyIterationProbe: () => ({}),
    recordBodyIterationCollision() {},
    elementBoxInPage: () => ({ top: 632, bottom: 658 }),
    layoutControlFontSize: node => parseFloat(node.style.fontSize),
    applyGroup: (nodes, font, ratio) => {
      for (const n of nodes) {
        n.style.fontSize = `${font.toFixed(2)}px`;
        n.style.lineHeight = ratio.toFixed(3);
      }
      steps.push({ font: Number(font.toFixed(2)), ratio: Number(ratio.toFixed(3)) });
    },
    // Requires lineHeight <= 1.10 AND font <= 10.50 so we verify leading compresses FIRST, then font backs off.
    textCollisionDetails: () => {
      const f = parseFloat(target.style.fontSize);
      const r = parseFloat(target.style.lineHeight);
      return (r > 1.101 || f > 10.501) ? { source: target, rect: { top: 632, bottom: 662 }, blockerName: 'footer' } : null;
    }
  });
  audit();
  assert(steps.length >= 6, 'collision repair must iterate leading then font');
  assert(steps.slice(0, 4).every(step => step.font === 11), 'leading must be compressed to its floor before reducing inherited body font');
  assert.equal(steps[3].ratio, 1.1, 'leading must reach minLineRatio (1.1) before font backoff starts');
  assert.equal(target.style.lineHeight, '1.100');
  assert.equal(target.style.fontSize, '10.50px', 'font backs off only after leading hits minimum and still collides');
}

function testSingleColumnFinalBodyFontInheritance() {
  const source = fs.readFileSync(path.join(root, 'src/workbench.js'), 'utf8');
  const candidateHelper = source.slice(source.indexOf('  function isNonProseSingleColumnText('), source.indexOf('  function offsetSingleColumnBodyProfile('));
  const findCandidates = vm.runInNewContext(`${candidateHelper}\nsingleColumnBodyFontCandidates`, { Layout: LayoutHelpers });
  const bodyStream = (bbox, text = 'Long single-column body paragraph with multiple sentences. It proves the main lane.') => ({
    styleKind: 'body_text', debugRole: 'merged_body', bodyInherited: false, refsOnly: false, bbox,
    items: [{ id: 'body', kind: 'text', text, originalLineCount: 6 }]
  });
  const textStream = (id, bbox, text, lines = 1) => ({
    styleKind: 'text', debugRole: 'text', bodyInherited: false, refsOnly: false, bbox,
    items: [{ id, kind: 'text', text, originalLineCount: lines }]
  });
  const andStream = textStream('p13_and', [45, 119, 65, 130], 'and', 1);
  const respStream = textStream('p13_resp', [47, 192, 104, 203], 'respectively.', 1);
  const timestampStream = textStream('p17_ts', [69, 320, 99, 332], '1.630 ms', 1);
  const anchorlessShort = textStream('p15_short', [45, 500, 420, 526], 'These two lines appear on a figure-heavy page without a long anchor.', 2);
  const firstPageMeta = textStream('p1_meta', [45, 220, 350, 236], 'Received 28 July 2024', 1);
  const model = {
    pages: [
      { index: 1, width: 493, height: 700, restoration: { streams: [firstPageMeta, bodyStream([44, 300, 433, 600])] } },
      {
        index: 13, width: 493, height: 700,
        restoration: {
          streams: [bodyStream([44, 203, 432, 240]), andStream, respStream],
          absoluteBlocks: [
            { type: 'interline_equation', bbox: [130, 77, 346, 112] },
            { type: 'interline_equation', bbox: [57, 133, 418, 171] }
          ]
        }
      },
      {
        index: 15, width: 493, height: 700,
        restoration: { streams: [anchorlessShort], absoluteBlocks: [] }
      },
      {
        index: 17, width: 493, height: 700,
        restoration: { streams: [bodyStream([44, 420, 433, 620]), timestampStream], absoluteBlocks: [] }
      }
    ]
  };
  const candidates = findCandidates(model, new Set());
  assert(candidates.has(andStream), 'equation-adjacent "and" must be selected for post-fit body inheritance');
  assert(candidates.has(respStream), 'equation-adjacent "respectively." must be selected for post-fit body inheritance');
  assert(candidates.has(anchorlessShort), 'short prose on an anchorless single-column page must be selected');
  assert(!candidates.has(timestampStream), 'figure timestamp without equation adjacency must be excluded');
  assert(!candidates.has(firstPageMeta), 'first-page front matter must remain excluded');

  // Dual-column papers must yield zero single-column candidates.
  const dualModel = {
    pages: [
      { index: 1, width: 600, height: 800, restoration: { streams: [bodyStream([40, 100, 280, 600]), bodyStream([320, 100, 560, 600])] } },
      { index: 2, width: 600, height: 800, restoration: { streams: [bodyStream([40, 100, 280, 600]), bodyStream([320, 100, 560, 600]), textStream('p2_and', [40, 620, 65, 632], 'and', 1)], absoluteBlocks: [{ type: 'interline_equation', bbox: [60, 595, 250, 615] }] } }
    ]
  };
  assert.equal(findCandidates(dualModel, new Set()).size, 0, 'dual-column documents must never trigger single-column candidate inheritance');

  // Runtime inheritance: leading compresses first, then font backs off if still colliding; alignment preserved on single-line blocks.
  const inheritHelper = source.slice(source.indexOf('  function applyFinalBodyStyle('), source.indexOf('  function titleFrameFill('));
  const peer = { dataset: {} };
  const page = { querySelectorAll: selector => selector.includes('single-column-body-candidate') ? [singleNode, multiNode] : [singleNode, multiNode, peer] };
  const donorBody = {
    dataset: { layoutFontScale: '1' },
    style: { fontSize: '11.00px', lineHeight: '1.22' },
    classList: { contains: () => false },
    box: { top: 203, bottom: 240 },
    closest: selector => selector === '.layout-page' ? page : pane
  };
  const singleNode = {
    dataset: { styleKind: 'text', originalLines: 'single', layoutFontScale: '1', singleColumnBodyCandidate: '1' },
    style: { fontSize: '7.60px', lineHeight: '1.28', textAlign: 'left' },
    box: { top: 119, bottom: 130 },
    closest: selector => selector === '.layout-page' ? page : pane
  };
  const multiNode = {
    dataset: { styleKind: 'text', originalLines: 'multi', layoutFontScale: '1', singleColumnBodyCandidate: '1' },
    style: { fontSize: '13.00px', lineHeight: '1.35', textAlign: '' },
    box: { top: 500, bottom: 526 },
    closest: selector => selector === '.layout-page' ? page : pane
  };
  const pane = { querySelectorAll: () => [donorBody] };
  const multiTrace = [];
  const runInherit = vm.runInNewContext(`${inheritHelper}\ninheritFinalSingleColumnBodyFont`, {
    document: { body: { classList: { contains: () => false } } },
    scopedNodes: () => [singleNode, multiNode],
    layoutControlFontSize: body => parseFloat(body.style.fontSize),
    elementBoxInPage: n => n.box,
    blockDebugName: () => 'peer',
    window: { getComputedStyle: () => ({ textAlign: 'justify' }) },
    textCollisionDetails: ([n]) => {
      if (n !== multiNode) return null;
      const f = parseFloat(n.style.fontSize);
      const r = parseFloat(n.style.lineHeight);
      multiTrace.push({ f, r });
      return (r > 1.101 || f > 10.251) ? { blocker: peer, blockerName: 'peer' } : null;
    },
    textRectsInPage: () => [{}],
    renderedContentRectsInPage: () => [{}],
    rectsOverlap: () => false
  });
  runInherit([page]);
  assert.equal(singleNode.style.fontSize, '11.00px', 'single-line transition must inherit exact body font when clear');
  assert.equal(singleNode.style.lineHeight, '1.22', 'single-line transition must inherit donor body leading');
  assert.equal(singleNode.style.textAlign, 'left', 'single-line transition must preserve left alignment');
  assert.equal(singleNode.dataset.bodyStyleInherited, '1');
  assert(multiTrace.length >= 6 && multiTrace.slice(0, 5).every(step => step.f === 11), 'tight multi-line candidate must compress leading before reducing font');
  assert.equal(multiNode.style.lineHeight, '1.1');
  assert.equal(multiNode.style.fontSize, '10.25px', 'tight candidate must back off font only as much as needed to clear collision');
  assert.equal(multiNode.style.textAlign, 'justify');
  assert.equal(multiNode.dataset.bodyStyleInherited, '1');
}

function testCenteredSingleColumnBodyProfileAndInheritance() {
  const source = fs.readFileSync(path.join(root, 'src/workbench.js'), 'utf8');
  const helper = source.slice(source.indexOf('  function isNonProseSingleColumnText('), source.indexOf('  function groupedAuxiliaryTextStreams('));
  const api = vm.runInNewContext(`${helper}\n({centeredSingleColumnBodyProfile, promoteCenteredBodyNode, singleColumnBodyFontCandidates})`, { Layout: LayoutHelpers });
  const prose = 'Quantitative magnetic resonance imaging estimates physical tissue parameters with high precision across multiple scans. However, patient motion remains a major challenge that degrades reconstruction accuracy and biases parameter estimation across clinical cohorts and research studies.';
  const makeStream = (id, bbox, styleKind = 'text', text = prose, lines = 6) => ({
    styleKind, debugRole: styleKind === 'body_text' ? 'merged_body' : 'text', bodyInherited: false, refsOnly: false, bbox,
    items: [{ id, kind: 'text', text, originalLineCount: lines, fontEstimate: 8.8 }]
  });

  // 1) Centered narrow single-column (arXiv ~57% width) with zero body_text: promotes p2+ long prose, inherits p1 post-abstract + short blocks.
  const abs = makeStream('p1_abs', [158, 300, 454, 420], 'text', 'Abstract. ' + prose, 8);
  const p1Intro = makeStream('p1_intro', [131, 520, 482, 620], 'text', prose, 6);
  const p1Foot = makeStream('p1_foot', [131, 640, 482, 710], 'text', '∗Equal contribution. Listing order is random. Author notes here.', 4);
  const p2Long = makeStream('p2_long', [131, 100, 482, 240], 'text', prose, 8);
  const p2Short = makeStream('p2_short', [131, 260, 480, 290], 'text', 'Head motion is treated as rigid-body motion.', 2);
  const p3LongA = makeStream('p3_longA', [131, 100, 482, 240], 'text', prose, 8);
  const p3LongB = makeStream('p3_longB', [131, 280, 482, 420], 'text', prose, 8);
  const p3EqWord = makeStream('p3_and', [131, 470, 155, 482], 'text', 'and', 1);
  const arxivModel = {
    pages: [
      { index: 1, width: 612, height: 792, restoration: { streams: [abs, p1Intro, p1Foot], absoluteBlocks: [] } },
      { index: 2, width: 612, height: 792, restoration: { streams: [p2Long, p2Short], absoluteBlocks: [] } },
      { index: 3, width: 612, height: 792, restoration: { streams: [p3LongA, p3LongB, p3EqWord], absoluteBlocks: [{ type: 'interline_equation', bbox: [200, 440, 400, 464] }] } }
    ]
  };
  const profile = api.centeredSingleColumnBodyProfile(arxivModel, new Set(['p1_abs']));
  assert(profile, 'centered narrow single-column with zero body_text must activate fallback profile');
  assert(profile.promote.has(p2Long) && profile.promote.has(p3LongA) && profile.promote.has(p3LongB), 'p2+ centered long prose must be promoted to unified body group');
  assert(!profile.promote.has(p2Short) && !profile.promote.has(p1Intro) && !profile.promote.has(p1Foot), 'short blocks and page-1 blocks must stay out of promoted unified body group');
  assert.equal(profile.sourceFont, 8.8);

  const candidates = api.singleColumnBodyFontCandidates(arxivModel, new Set(['p1_abs']), profile);
  assert(candidates.has(p1Intro), 'page-1 post-abstract full-lane prose must inherit body style');
  assert(!candidates.has(p1Foot), 'page-1 asterisk footnote must not inherit body style');
  assert(candidates.has(p2Short), '2-line centered short paragraph must inherit body style');
  assert(candidates.has(p3EqWord), 'equation-adjacent "and" must inherit body style');

  // 2) Iron gate: NeurIPS/ICLR-style document where p3+ ALREADY has >= 50% body_text must NOT trigger centered promotion,
  //    but page-1 post-abstract + page-2 missed full-lane paragraphs still inherit safely via singleColumnBodyFontCandidates.
  const nipsP2 = makeStream('n2', [104, 100, 506, 260], 'text', prose, 8);
  const nipsP3 = makeStream('n3', [104, 100, 506, 260], 'body_text', prose, 8);
  const nipsP4 = makeStream('n4', [104, 100, 506, 260], 'body_text', prose, 8);
  const nipsP5 = makeStream('n5', [104, 100, 506, 260], 'body_text', prose, 8);
  const nipsModel = {
    pages: [
      { index: 1, width: 612, height: 792, restoration: { streams: [makeStream('n1_abs', [140, 280, 470, 410], 'text', prose, 8), makeStream('n1_intro', [104, 500, 506, 620], 'text', prose, 6)] } },
      { index: 2, width: 612, height: 792, restoration: { streams: [nipsP2] } },
      { index: 3, width: 612, height: 792, restoration: { streams: [nipsP3] } },
      { index: 4, width: 612, height: 792, restoration: { streams: [nipsP4] } },
      { index: 5, width: 612, height: 792, restoration: { streams: [nipsP5] } }
    ]
  };
  assert.equal(api.centeredSingleColumnBodyProfile(nipsModel, new Set(['n1_abs'])), null, 'existing stable body group (>=50% coverage) must never be altered');
  const nipsInherit = api.singleColumnBodyFontCandidates(nipsModel, new Set(['n1_abs']), null);
  assert(nipsInherit.has(nipsP2), 'missed page-2 full-lane paragraph must inherit stable body style');
  assert(nipsInherit.has(nipsModel.pages[0].restoration.streams[1]), 'page-1 post-abstract intro must inherit stable body style');

  // 3) Dual-column paper must NEVER activate centeredSingleColumnBodyProfile.
  const dualModel = {
    pages: [2, 3].map(index => ({
      index, width: 612, height: 792,
      restoration: { streams: [makeStream(`l${index}`, [40, 100, 290, 500]), makeStream(`r${index}`, [322, 100, 572, 500])] }
    }))
  };
  assert.equal(api.centeredSingleColumnBodyProfile(dualModel, new Set()), null, 'dual-column pages must veto centered single-column profile');

  // 4) DOM promotion helper sets body_text cleanly without touching geometry.
  const classes = new Set(['layout-flow-stream', 'debug-text']);
  const node = { dataset: { styleKind: 'text', baseFont: '7.6' }, style: { lineHeight: '1.28' },
    classList: { remove: v => classes.delete(v), add: v => classes.add(v) } };
  api.promoteCenteredBodyNode(node, 8.8);
  assert.equal(node.dataset.centeredBodyPromoted, '1');
  assert.equal(node.dataset.styleKind, 'body_text');
  assert.equal(node.dataset.bodyInherited, '0');
  assert.equal(node.dataset.baseFont, '8.8');
  assert.equal(classes.has('debug-text'), false);
  assert.equal(classes.has('debug-body_candidate'), true);
}

function testTypographyAuditPolishFixes() {
  const source = fs.readFileSync(path.join(root, 'src/workbench.js'), 'utf8');
  // #1: Safe entity decoding prevents literal &amp; / &lt; / &quot; / &#39; without reviving escaped <sup> tags.
  const decodeSrc = source.slice(source.indexOf('  function decodeCommonLayoutEntities('), source.indexOf('  function renderLayoutTranslatedText('));
  const decode = vm.runInNewContext(`${decodeSrc}\ndecodeCommonLayoutEntities`);
  assert.equal(decode('Zhang &amp; Li'), 'Zhang & Li');
  assert.equal(decode('Al (&lt;5 μm) &amp; &quot;attention&quot; &#39;test&#39;'), 'Al (<5 μm) & "attention" \'test\'');
  assert.equal(decode('double &amp;amp; encoded'), 'double & encoded');
  assert.equal(decode('literal &lt;sup&gt;1&lt;/sup&gt; stays escaped'), 'literal &lt;sup>1&lt;/sup> stays escaped');
  assert.equal(decode('real <sup>1</sup> untouched'), 'real <sup>1</sup> untouched');

  // #2: calibrateEquationNumberRight expands the matching formula erasure box and re-erases live PDF background.
  const calSrc = source.slice(source.indexOf('  function calibrateEquationNumberRight('), source.indexOf('  function fitLayoutFormulas('));
  let reerased = null;
  let repainted = false;
  const props = new Map();
  const block = { style: { left: '33.5%', width: '32.5%' } };
  const target = { style: { getPropertyValue: k => props.get(k) || '', setProperty: (k, v) => props.set(k, v) } };
  const erasureItem = { node: block, kind: 'formula', boxes: [[205, 679, 404, 708]] };
  const fakeCanvas = {};
  const page = {
    dataset: { sourceWidth: '612' },
    _litmtransErasureItems: [erasureItem],
    _litmtransPageModel: { width: 612, height: 792 },
    classList: { contains: cls => cls === 'has-pdf-bg' },
    querySelector: () => fakeCanvas
  };
  const calibrate = vm.runInNewContext(`${calSrc}\ncalibrateEquationNumberRight`, {
    eraseAndPatchPageBackground: (_canvas, _model, items) => { reerased = items; return true; },
    window: { LitMTrans: { ReaderImages: { paintBackground: () => { repainted = true; } } } }
  });
  calibrate(block, target, page, [{ anchor: 86, minLeft: 86, maxRight: 523 }]);
  assert(erasureItem.boxes[0][2] >= 529, 'formula erasure right edge must expand past calibrated equation number');
  assert.equal(reerased?.[0], erasureItem, 'already painted PDF background must immediately re-erase expanded formula number');
  assert.equal(repainted, true);

  // #3: Page-1 2-line post-abstract intro & indented list/theorem blocks inside single-column lane inherit body style.
  const scSrc = source.slice(source.indexOf('  function isNonProseSingleColumnText('), source.indexOf('  function offsetSingleColumnBodyProfile('));
  const findCandidates = vm.runInNewContext(`${scSrc}\nsingleColumnBodyFontCandidates`, { Layout: LayoutHelpers });
  const make = (id, bbox, styleKind, text, lines) => ({
    styleKind, debugRole: styleKind === 'body_text' ? 'merged_body' : 'text', bodyInherited: false, refsOnly: false, bbox,
    items: [{ id, kind: 'text', text, originalLineCount: lines }]
  });
  const p1Abs = make('p1_abs', [106, 260, 504, 420], 'text', 'We study variance estimation.', 10);
  const p1TwoLineIntro = make('p1_intro2', [86, 480, 523, 506], 'text', 'Consider the problem of estimating signals from noisy data.', 2);
  const p2Body = make('p2_b', [86, 120, 523, 280], 'body_text', 'Main body paragraph establishing the single-column lane.', 8);
  const p3Body = make('p3_b', [86, 120, 523, 280], 'body_text', 'Another main body paragraph on page three.', 8);
  const p3IndentedCont = make('p3_ind_cont', [118, 600, 523, 660], 'text', 'If we ignore logarithmic factors, the estimator achieves the minimax rate across graphs.', 4);
  const p9IndentedShort = make('p9_ind_short', [118, 480, 145, 492], 'text', 'then', 1);
  const p9IndentedRule = make('p9_ind_rule', [118, 530, 290, 542], 'text', 'can be chosen satisfying the rate', 1);
  const jmlrLike = {
    pages: [
      { index: 1, width: 612, height: 792, restoration: { streams: [p1Abs, p1TwoLineIntro], absoluteBlocks: [] } },
      { index: 2, width: 612, height: 792, restoration: { streams: [p2Body], absoluteBlocks: [] } },
      { index: 3, width: 612, height: 792, restoration: { streams: [p3Body, p3IndentedCont], absoluteBlocks: [] } },
      { index: 9, width: 612, height: 792, restoration: { streams: [p9IndentedShort, p9IndentedRule], absoluteBlocks: [{ type: 'interline_equation', bbox: [180, 445, 440, 470] }] } }
    ]
  };
  const hits = findCandidates(jmlrLike, new Set(['p1_abs']), null);
  assert(hits.has(p1TwoLineIntro), 'page-1 2-line post-abstract intro must inherit body style');
  assert(hits.has(p3IndentedCont), 'indented list continuation aligned to column right edge must inherit body style');
  assert(hits.has(p9IndentedShort), 'indented equation-adjacent transition must inherit body style');
  assert(hits.has(p9IndentedRule), 'indented 1-line theorem clause must inherit body style');

  // #5: Short URL/ORCID paragraphs force left alignment to avoid justified word gaps.
  assert(source.includes('plainPara.length <= 120 && /https?:\\/\\/\\S{16,}/i.test(plainPara)')
    && source.includes('paragraphNode.style.textAlign = "left";'),
    'short URL paragraphs must stay left-aligned');
}

  return {
    testMinerUReadingOrderAndLegacyFallback,
    testExtractRecordsDefersInterruptingCaptionsAndSplitChunks,
    testFastGroupRecordsIndependentCursorMatching,
    testManualRequestCodeLegacyCompatibilityAndMediaPrompts,
    testTocContextAndBoundaryDetection,
    testMixedSymbolGlossaryLayout,
    testDocumentCleanupRemovesGeneratedPDFsAndFontOnly,
    testKeywordLineBreaks,
    testLayoutDOIWrapBoundaries,
    testLayoutPDFAttachmentReplacementKeepsLatest,
    testLayoutFitReopen,
    testInheritedBodyAlignmentSnapshot,
    testTitleClusterShrinksUntilEveryTitleFits,
    testArticleTitlesFitWithinTheirOwnFrames,
    testTitleTypographyUsesDocumentParseProvider,
    testDualColumnBodyFontCandidateProtection,
    testInheritedBodyLeadingSyncAndBackoffOrder,
    testSingleColumnFinalBodyFontInheritance,
    testCenteredSingleColumnBodyProfileAndInheritance,
    testTypographyAuditPolishFixes,
    testOffsetSingleColumnBodyProfile,
    testOffsetBodyUnifiedFitPromotion,
    testOffsetBodyToolbarFont,
    testPublishedTranslationClearsWorkbenchFontOverride,
    testLayoutFontMemoryFollowsRulesVersion,
    testSingleLineTextInkAbstractRegionBoundary,
    testManualBodyFontRemainsUnconstrained,
    testFinalTextFontReduction,
    testBoundedBodyLeadingRelease,
    testProseStartingLeadingBoundaries,
    testPaddlePageFurnitureFrameCoordinates,
    testBodyLeadingCollisionRollback,
    testFinalBodyFontInheritanceCollisionRollback,
    testFinalTextClearanceBoundaries,
    testAbstractRecognitionAndBodyProtection,
    testStackedSourceTextLineEvidence,
    testLayout,
    testLayoutEquationBarrier,
    testBodyMergeDistanceBoundary,
    testCollapsedSourceLinesRuntimeRecovery,
    testTwoLineFirstLineIndent,
    testSingleColumnBodyPromotion,
    testEquationNumberAnchorUsesLocalColumns,
    testLayoutCodeAndContentsRules,
    testLayoutTranslationValidation,
    testManualLayoutJSONLProtocol,
    testDeferredLayoutRetryPreservesTrueMissingState,
    testLayoutWholePaperGrouping,
    testLayoutConcurrentGroupsAndCache,
    testDeepSeekFastLayoutWarmupConcurrencyAndTelemetry,
    testDeepSeekFastLayoutStopsBeforeParallelWaveWhenProbeIsBelowThreshold,
    testStaleDeepSeekFastPreferenceDoesNotAffectGemini,
    testLayoutRetriesFailedTransportGroupOnce,
    testLayoutRetriesMissingBlocksAfterRepairOnce,
    testLayoutAcceptsNonemptyAnswersWithoutQualityRetries,
    testLayoutFullContextIgnoresChunkLimits,
    testLayoutTargetedRetryKeepsPrimaryPrefix,
    testLayoutFirstRetryContextPolicy,
    testLayoutFormatRetryIsSurgicalAndBounded,
    testCompleteReferenceCorpus,
    testLayoutReaderIsAvailableBeforeParsing,
    testCompletedLayoutCreatesPDFItemAttachments,
    testWebMachineRetranslationIncrementsPDFRevision,
    testLayoutBodyLeadingIsSlightlyRelaxed,
    testLayoutCapacityUsesTranslatedText,
    testLayoutCollisionGeometryUsesSourcePdfCoordinates,
    testLayoutComposesAtSourcePdfDimensions,
    testBundledSourceHanSerif,
    testLayoutMultiPassTargetedRetryWithErrorFeedback,
    testLayoutFitParityForTitlesAndGlyphCollision,
  };
};
