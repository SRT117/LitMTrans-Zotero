(function (global) {
  "use strict";

  const LitMTrans = global.LitMTrans;
  const SH = LitMTrans.SentenceHighlight;
  const clamp = value => Math.max(0, Math.min(1, value));
  const isWebLink = url => /^(?:https?:\/\/|mailto:|tel:|ftp:\/\/)/i.test(url || "");

  function viewportPoint(viewport, x, y) {
    const [left, top] = viewport.convertToViewportPoint(x, y);
    return [clamp(left / viewport.width), clamp(top / viewport.height)];
  }

  function viewportRect(viewport, [x1, y1, x2, y2]) {
    const [a, b] = viewportPoint(viewport, x1, y1);
    const [c, d] = viewportPoint(viewport, x2, y2);
    return [Math.min(a, c), Math.min(b, d), Math.max(a, c), Math.max(b, d)];
  }

  function center(rect) {
    return { x: (rect[0] + rect[2]) / 2, y: (rect[1] + rect[3]) / 2 };
  }

  function cover(a, b) {
    return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
  }

  function captionKind(type) {
    return type === "table_caption" ? "table" : ["image_caption", "chart_caption"].includes(type) ? "figure" : "";
  }

  function mediaBox(caption, kind, blocks) {
    if (caption.referenceBox) return caption.referenceBox;
    const [left, top, right, bottom] = caption.bbox;
    const mediaTypes = kind === "table" ? ["table", "table_body"] : ["image", "image_body", "chart", "chart_body"];
    const candidates = blocks.flatMap(block => {
      if (!mediaTypes.includes(block.type) || !block.bbox || !(block.imageURL || block.kind === "table")) return [];
      const [x1, y1, x2, y2] = block.bbox;
      const overlap = Math.min(right, x2) - Math.max(left, x1);
      const horizontalGap = Math.max(0, left - x2, x1 - right);
      const verticalGap = Math.max(0, top - y2, y1 - bottom);
      if (!(overlap > 0 && verticalGap <= 26) && !(horizontalGap <= 14 && Math.min(bottom, y2) > Math.max(top, y1))) return [];
      const mediaAbove = (y1 + y2) < (top + bottom);
      return [{ box: block.bbox, score: verticalGap + horizontalGap + (mediaAbove === (kind === "figure") ? 0 : 3) }];
    }).sort((a, b) => a.score - b.score);
    if (candidates.length > 1 && candidates[0].score === candidates[1].score) return null;
    return candidates[0]?.box;
  }

  function outlineText(text) {
    return String(text || "").replace(/<\/?(?:sup|sub|strong|em|b|i|span)(?:\s[^>]*)?>/gi, "")
      .replace(/\s+/g, " ").trim();
  }

  function comparisonNavigation(pages, fitted = [], sheets = []) {
    const positions = new Map(fitted.map(item => [item.id, item]));
    const sections = [], media = [], path = [], destinations = new Map();
    for (const [page, entry] of pages.entries()) {
      const normalize = (box, size = entry) => box.map((value, i) => value / (i % 2 ? size.height : size.width));
      for (const block of entry.blocks) {
        const actual = positions.get(block.id);
        if (actual?.point && block.bbox && ["title", "page_footnote", "footnote"].includes(block.type)) {
          if (!destinations.has(page)) destinations.set(page, []);
          destinations.get(page).push({ box: normalize(block.bbox), point: actual.point });
        }
        const kind = captionKind(block.type) || actual?.kind;
        if (!block.bbox || (block.type !== "title" && !kind)) continue;
        const source = outlineText(block.text);
        const translation = outlineText(block.translatedText);
        if (!source && !translation) continue;
        const short = text => text.length > 100 ? text.slice(0, 97).trimEnd() + "…" : text;
        const labels = [...new Set([translation, source].filter(Boolean))];
        const title = labels.map(short).join(" · ");
        const box = normalize(block.bbox);
        const target = { page, point: actual?.point || normalize(block.bbox, sheets[page]).slice(0, 2) };
        if (kind) {
          const body = mediaBox(block, kind, entry.blocks);
          const bounds = body ? cover(block.bbox, body) : null;
          if (actual?.region || bounds) target.region = actual?.region || normalize(bounds, sheets[page]);
          const label = SH.pdfReferences(source)[0];
          media.push({ kind, title, labels, target, block, number: label?.kind === kind && label.start < 4 ? label.number : "",
            original: { page, point: box.slice(0, 2), region: bounds ? normalize(bounds) : null } });
          continue;
        }
        const section = source.match(/^(?:Appendix\s+)?([1-9]\d*(?:\.\d+)*|[A-Z](?:\.\d+)+)(?=[.)：:\s])/i)?.[1];
        const level = section ? section.split(".").length : 1;
        while (path.length && path.at(-1).level >= level) path.pop();
        const item = { title, labels, target, children: [] };
        (path.at(-1)?.item.children || sections).push(item);
        path.push({ level, item });
      }
    }
    const groups = [["figure", "插图 · Figures"], ["table", "表格 · Tables"]].flatMap(([kind, title]) => {
      const children = media.filter(item => item.kind === kind);
      return children.length ? [{ title, target: children[0].target, children }] : [];
    });
    if (groups.length) sections.push({ title: "图表索引 · Figures and Tables", target: groups[0].target, children: groups });
    return { sections, media, destinations };
  }

  function focusOriginalMedia(links, media, translated = false, destinations = null) {
    return links.map(link => {
      if (!link.target || !link.label || (!translated && link.target.region)) return link;
      const candidates = destinations?.get(link.target.page);
      if (translated && candidates && !link.target.region && link.target.point) {
        const [x, y] = link.target.point;
        const hits = candidates.filter(item => SH.contains(item.box, { x, y }, .002));
        if (hits.length === 1) return { ...link, target: { ...link.target, point: hits[0].point } };
      }
      const ref = SH.pdfReferences(link.label)[0];
      if (!ref) return link;
      const { page } = link.target;
      const matches = media.filter(item => item.original.region && item.kind === ref.kind
        && item.number === ref.number && item.original.page === page);
      return matches.length === 1 ? { ...link, target: translated ? matches[0].target : matches[0].original } : link;
    });
  }

  function anchorText(index, rect) {
    return index.fragments.flatMap(({ start, end, rect: box }) => {
      const left = Math.max(rect[0], box[0]), right = Math.min(rect[2], box[2]);
      if (right <= left || center(box).y < rect[1] || center(box).y > rect[3]) return [];
      const scale = (end - start) / (box[2] - box[0]);
      return index.text.slice(start + Math.round((left - box[0]) * scale), start + Math.round((right - box[0]) * scale));
    }).join(" ").trim();
  }

  async function withDocument(lib, bytes, read) {
    const task = lib.getDocument({
      data: global.Uint8Array.from(bytes),
      disableFontFace: true,
      isEvalSupported: false,
      standardFontDataUrl: "resource://zotero/reader/pdf/web/standard_fonts/",
      cMapUrl: "resource://zotero/reader/pdf/web/cmaps/",
      cMapPacked: true
    });
    try { return await read(await task.promise); }
    finally { await task.destroy(); }
  }

  async function readOriginal(doc) {
    const pageAt = index => doc.getPage(index + 1);
    const destinations = new Map();
    const resolveDestination = async raw => {
      const dest = typeof raw === "string" ? await doc.getDestination(raw) : raw;
      if (!Array.isArray(dest) || !dest[1]) return null;
      const page = Number.isInteger(dest[0]) ? dest[0] : await doc.getPageIndex(dest[0]);
      const targetPage = await pageAt(page);
      const viewport = targetPage.getViewport({ scale: 1 });
      const [left, , , top] = targetPage.view;
      const mode = dest[1].name;
      const x = (mode === "XYZ" || mode === "FitR" || mode === "FitV" || mode === "FitBV") ? dest[2] : left;
      const y = mode === "XYZ" ? dest[3] : mode === "FitR" ? dest[5]
        : (mode === "FitH" || mode === "FitBH") ? dest[2] : top;
      const target = { page, point: viewportPoint(viewport, x ?? left, y ?? top) };
      if (mode === "FitR" && dest.slice(2, 6).every(Number.isFinite)) {
        target.region = viewportRect(viewport, dest.slice(2, 6));
      }
      return target;
    };
    const links = [];
    const frames = [];
    for (let page = 0; page < doc.numPages; page++) {
      const pdfPage = await pageAt(page);
      const viewport = pdfPage.getViewport({ scale: 1 });
      frames.push((x, y) => viewport.convertToPdfPoint(x * viewport.width, y * viewport.height));
      const annotations = (await pdfPage.getAnnotations()).filter(annot => annot.subtype === "Link" && (annot.dest || isWebLink(annot.url)));
      if (!annotations.length) continue;
      const content = await pdfPage.getTextContent().catch(() => null);
      const index = content && SH.pdfContentIndex(content.items, viewport, true);
      for (const annot of annotations) {
        const rect = viewportRect(viewport, annot.rect);
        const link = { page, rect, label: index ? anchorText(index, rect) : "" };
        if (isWebLink(annot.url)) {
          links.push({ ...link, uri: annot.url });
        } else {
          const key = typeof annot.dest === "string" ? annot.dest : JSON.stringify(annot.dest);
          if (!destinations.has(key)) destinations.set(key, resolveDestination(annot.dest).catch(() => null));
          const target = await destinations.get(key);
          if (target) links.push({ ...link, target });
        }
      }
    }
    return { links, frames };
  }

  function nativeTargets(pages, media) {
    const keys = SH.pdfReferenceKeys(pages);
    const bibliography = new Set(SH.pdfBibliographyBlocks(pages).map(({ block }) => block));
    const targets = new Map();
    const mediaByBlock = new Map(media.map(item => [item.block, item]));
    let lastReference = 0;
    for (const [pageIndex, page] of pages.entries()) {
      for (const block of page.blocks) {
        if (!block.bbox) continue;
        const box = block.bbox.map((value, index) => value / (index % 2 ? page.height : page.width));
        const put = (key, point, marker, region) => {
          if (!keys.has(key) && !region) return;
          targets.set(key, targets.has(key) ? null : { page: pageIndex, point, marker, box, region });
        };
        if (block.type === "interline_equation") {
          put(`equation:${block.equationNumber}`, box.slice(0, 2));
        } else if (mediaByBlock.has(block)) {
          const { kind, number, target } = mediaByBlock.get(block);
          if (number) put(`${kind}:${number}`, target.point, null, target.region);
        } else if (bibliography.has(block)) {
          for (const marker of SH.pdfBibliographyMarkers(block.text, lastReference)) {
            put(`citation:${marker.number}`, box.slice(0, 2), marker.label);
            lastReference = marker.number;
          }
        }
      }
    }
    return { targets, bibliography };
  }

  async function readTranslation(doc, original, nativePages = [], media = []) {
    const { targets, bibliography } = nativeTargets(nativePages, media);
    const byPage = new Map();
    for (const link of original) {
      if (!link.label) continue;
      if (!byPage.has(link.page)) byPage.set(link.page, []);
      byPage.get(link.page).push(link);
    }
    const result = [];
    const citations = new Map();
    for (const target of targets.values()) {
      if (!target?.marker) continue;
      if (!citations.has(target.page)) citations.set(target.page, []);
      citations.get(target.page).push(target);
    }
    for (let page = 0; page < doc.numPages; page++) {
      if (!byPage.has(page) && !nativePages.length) continue;
      const pdfPage = await doc.getPage(page + 1);
      const viewport = pdfPage.getViewport({ scale: 1 });
      const index = SH.pdfContentIndex((await pdfPage.getTextContent()).items, viewport, true);
      for (const target of citations.get(page) || []) {
        const markerRects = Array.from(index.text.matchAll(/\[\d+\]|【\d+】|\d+[.)](?=\s+\p{Lu})/gu))
          .filter(match => match[0] === target.marker)
          .flatMap(match => index.rects(match.index, match.index + match[0].length))
          .filter(rect => SH.contains(target.box, center(rect), .02));
        if (markerRects.length === 1) target.point = markerRects[0].slice(0, 2);
      }
      const model = nativePages[page];
      const bibliographyBoxes = (model?.blocks || []).filter(block => bibliography.has(block) && block.bbox)
        .map(block => block.bbox.map((value, i) => value / (i % 2 ? model.height : model.width)));
      for (const ref of targets.size ? SH.pdfReferenceLinks(index.text) : []) {
        const key = number => `${ref.kind}:${number}`;
        const target = targets.get(key(ref.number));
        if (!target || !(ref.numbers || [ref.number]).every(number => targets.get(key(number)))) continue;
        for (const rect of index.rects(ref.start, ref.end)) {
          const point = center(rect);
          if (ref.kind === "citation" && bibliographyBoxes.some(box => SH.contains(box, point, .002))) continue;
          if (target.page === page && SH.contains(target.box, point, .002)) continue;
          result.push({ page, rect, target });
        }
      }
      for (const link of byPage.get(page) || []) {
        const [left, top, right, bottom] = link.rect;
        const local = SH.pdfMatches(index, link.label, [left - .04, top - .035, right + .04, bottom + .035]);
        const matches = !local.length && link.label.replace(/[^\p{L}\p{N}]/gu, "").length >= 6
          ? SH.pdfMatches(index, link.label) : local;
        if (matches.length === 1) {
          for (const rect of matches[0]) result.push({ ...link, rect });
        }
      }
    }
    return result;
  }

  function pageFrame(page) {
    const { x, y, width, height } = page.getCropBox();
    const angle = (page.getRotation().angle + 360) % 360;
    return (left, top) => {
      if (angle === 90) return [x + top * width, y + left * height];
      if (angle === 180) return [x + (1 - left) * width, y + top * height];
      if (angle === 270) return [x + (1 - top) * width, y + (1 - left) * height];
      return [x + left * width, y + (1 - top) * height];
    };
  }

  function destination(pages, frames, target) {
    const frame = frames[target.page];
    if (!frame) return null;
    const { PDFName } = global.PDFLib;
    const ref = pages[target.page].ref;
    if (target.region?.every(Number.isFinite)) {
      const [left, top, right, bottom] = target.region;
      const [a, b] = frame(clamp(left), clamp(top));
      const [c, d] = frame(clamp(right), clamp(bottom));
      if (Math.abs(a - c) >= 1 && Math.abs(b - d) >= 1) {
        return [ref, PDFName.of("FitR"), Math.min(a, c), Math.min(b, d), Math.max(a, c), Math.max(b, d)];
      }
    }
    return [ref, PDFName.of("XYZ"), ...frame(...target.point.map(clamp)), null];
  }

  function bookmarkLabel(text) {
    const value = outlineText(text).normalize("NFKC").toLowerCase();
    const prefix = value.match(/^(?:(\d+(?:\.\d+)*)(?:[.)、:]\s*|\s+)|([ivx]+)[.)、:]\s+)/);
    const compact = str => str.replace(/[^\p{L}\p{N}]+/gu, "");
    return { full: compact(value), heading: compact(value.slice(prefix?.[0].length || 0)), number: prefix?.[1] || prefix?.[2] || "" };
  }

  function bookmarkLabelsMatch(a, b) {
    return Boolean(a.full) && (a.full === b.full || (a.heading && a.heading === b.heading && (!a.number || !b.number)));
  }

  function bookmarkDestinations(pdf) {
    const { PDFArray, PDFDict, PDFName } = global.PDFLib;
    const key = value => PDFName.of(value);
    const destinations = new Map();
    const legacy = pdf.catalog.lookupMaybe(key("Dests"), PDFDict);
    for (const [name, dest] of legacy?.entries() || []) destinations.set(name.decodeText(), dest);
    const visit = node => {
      if (!node) return;
      const entries = node.lookupMaybe(key("Names"), PDFArray);
      for (let i = 0; i + 1 < (entries?.size() || 0); i += 2) {
        const name = entries.lookup(i);
        if (name?.decodeText) destinations.set(name.decodeText(), entries.get(i + 1));
      }
      const children = node.lookupMaybe(key("Kids"), PDFArray);
      for (let i = 0; i < (children?.size() || 0); i++) visit(children.lookupMaybe(i, PDFDict));
    };
    visit(pdf.catalog.lookupMaybe(key("Names"), PDFDict)?.lookupMaybe(key("Dests"), PDFDict));
    return destinations;
  }

  function addOutline(pdf, items, frameAt = pageFrame) {
    if (!items.length) return;
    const { PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber, PDFRef, PDFString } = global.PDFLib;
    const { context } = pdf;
    const pages = pdf.getPages();
    const frames = pages.map(frameAt);
    const outlineKey = PDFName.of("Outlines");
    const existingRef = pdf.catalog.get(outlineKey);
    const existing = pdf.catalog.lookupMaybe(outlineKey, PDFDict);
    const root = existing || context.obj({ Type: "Outlines" });
    const rootRef = existing && existingRef instanceof PDFRef ? existingRef : context.register(root);
    const set = (dict, key, value) => dict.set(PDFName.of(key), value);
    const firstKey = PDFName.of("First"), lastKey = PDFName.of("Last"), nextKey = PDFName.of("Next");
    const countKey = PDFName.of("Count"), titleKey = PDFName.of("Title"), destKey = PDFName.of("Dest");
    const pageIndices = new Map(pages.map((page, index) => [page.ref, index]));
    const byPage = new Map();
    const seen = new Set(), reused = new Set();
    const named = existing ? bookmarkDestinations(pdf) : new Map();
    const collect = parent => {
      for (let ref = parent.get(firstKey); ref && !seen.has(ref);) {
        seen.add(ref);
        const dict = context.lookupMaybe(ref, PDFDict);
        if (!dict) break;
        const label = dict.lookupMaybe(titleKey, PDFString, PDFHexString)?.decodeText();
        let dest = dict.lookup(destKey);
        if (!dest) {
          const action = dict.lookupMaybe(PDFName.of("A"), PDFDict);
          if (action?.get(PDFName.of("S")) === PDFName.of("GoTo")) dest = action.lookup(PDFName.of("D"));
        }
        if (dest?.decodeText) dest = context.lookup(named.get(dest.decodeText()));
        if (dest instanceof PDFDict) dest = dest.lookup(PDFName.of("D"));
        const page = dest instanceof PDFArray ? pageIndices.get(dest.get(0)) : undefined;
        if (label && page !== undefined && ref instanceof PDFRef) {
          if (!byPage.has(page)) byPage.set(page, []);
          const labels = [label, ...label.split(/\s+·\s+/)].map(bookmarkLabel);
          byPage.get(page).push({ dict, ref, labels });
        }
        collect(dict);
        ref = dict.get(nextKey);
      }
    };
    if (existing) collect(root);
    const grow = (parent, amount, hadChildren) => {
      const count = parent.lookupMaybe(countKey, PDFNumber)?.asNumber();
      if (parent === root) {
        if (!hadChildren || count !== undefined) set(parent, "Count", context.obj((count || 0) + amount));
      } else if (count > 0) {
        set(parent, "Count", context.obj(count + amount));
        const ancestor = parent.lookupMaybe(PDFName.of("Parent"), PDFDict);
        if (ancestor) grow(ancestor, amount, true);
      } else if (!hadChildren || count !== undefined) {
        set(parent, "Count", context.obj((count || 0) - amount));
      }
    };
    const append = (parent, parentRef, rows) => {
      const pending = rows.flatMap(row => {
        const aliases = row.labels || row.title.split(/\s+·\s+/);
        const labels = [row.title, ...aliases].map(bookmarkLabel);
        const matches = (byPage.get(row.target.page) || []).filter(item =>
          item.labels.some(a => labels.some(b => bookmarkLabelsMatch(a, b))));
        if (!matches.length) return [row];
        const match = matches.length === 1 ? matches[0] : matches.find(item => item.labels[0].full === labels[0].full);
        if (match && !reused.has(match)) {
          reused.add(match);
          if (labels[0].full !== match.labels[0].full && aliases.length > 1
              && !labels.slice(1).every(a => match.labels.some(b => bookmarkLabelsMatch(a, b)))) {
            set(match.dict, "Title", PDFHexString.fromText(row.title));
          }
          if (row.children?.length) append(match.dict, match.ref, row.children);
        } else if (row.children?.length) {
          append(parent, parentRef, row.children);
        }
        return [];
      });
      const previousRef = parent.get(lastKey);
      const previous = previousRef ? parent.lookupMaybe(lastKey, PDFDict) : null;
      if (parent.has(firstKey) && (!previous || !(previousRef instanceof PDFRef))) return;
      const entries = pending.flatMap(row => {
        const dest = destination(pages, frames, row.target);
        if (!dest) return [];
        const dict = context.obj({ Title: PDFHexString.fromText(row.title), Parent: parentRef, Dest: dest });
        return [{ dict, ref: context.register(dict), children: row.children }];
      });
      if (!entries.length) return;
      if (previous) {
        set(previous, "Next", entries[0].ref);
        set(entries[0].dict, "Prev", previousRef);
      } else {
        set(parent, "First", entries[0].ref);
      }
      set(parent, "Last", entries.at(-1).ref);
      grow(parent, entries.length, Boolean(previous));
      for (const [i, entry] of entries.entries()) {
        if (i > 0) set(entry.dict, "Prev", entries[i - 1].ref);
        if (i + 1 < entries.length) set(entry.dict, "Next", entries[i + 1].ref);
        if (entry.children?.length) append(entry.dict, entry.ref, entry.children);
      }
    };
    append(root, rootRef, items);
    if (root.has(PDFName.of("First"))) pdf.catalog.set(outlineKey, rootRef);
  }

  function addLinks(pdf, links, frameAt = pageFrame, { avoidOverlap = true, underline = false } = {}) {
    const { PDFHexString, rgb } = global.PDFLib;
    const pages = pdf.getPages();
    const frames = pages.map(frameAt);
    const accepted = new Map();
    for (const { page, rect, target, uri } of links) {
      if (!frames[page] || !rect.every(Number.isFinite) || (!isWebLink(uri) && !frames[target?.page])) continue;
      const [a, b] = frames[page](clamp(rect[0]), clamp(rect[1]));
      const [c, d] = frames[page](clamp(rect[2]), clamp(rect[3]));
      const box = [Math.min(a, c), Math.min(b, d), Math.max(a, c), Math.max(b, d)];
      if (box[2] - box[0] < .25 || box[3] - box[1] < .25) continue;
      const prior = accepted.get(page) || [];
      if (avoidOverlap && prior.some(old => {
        const width = Math.min(old[2], box[2]) - Math.max(old[0], box[0]);
        const height = Math.min(old[3], box[3]) - Math.max(old[1], box[1]);
        const area = Math.min((box[2] - box[0]) * (box[3] - box[1]), (old[2] - old[0]) * (old[3] - old[1]));
        return width > 0 && height > 0 && width * height >= .5 * area;
      })) continue;
      prior.push(box);
      accepted.set(page, prior);
      const action = isWebLink(uri)
        ? { A: { S: "URI", URI: PDFHexString.of(Array.from(uri.replace(/[^!-~]+/g, encodeURIComponent),
          char => char.charCodeAt(0).toString(16)).join("")) } }
        : { Dest: destination(pages, frames, target) };
      const link = pdf.context.obj({ Type: "Annot", Subtype: "Link", P: pages[page].ref, Rect: box, Border: [0, 0, 0], ...action });
      pages[page].node.addAnnot(pdf.context.register(link));
      if (underline) {
        // 原生译文的字形已经写入PDF，把蓝线画进页面才能在不同阅读器中显示。
        const [startX, startY] = frames[page](clamp(rect[0]), clamp(rect[3]));
        const [endX, endY] = frames[page](clamp(rect[2]), clamp(rect[3]));
        pages[page].drawLine({
          start: { x: startX, y: startY },
          end: { x: endX, y: endY },
          thickness: .55,
          color: rgb(.04, .34, .73)
        });
      }
    }
  }

  LitMTrans.PDFLinks = { anchorText, comparisonNavigation, focusOriginalMedia, withDocument, readOriginal, readTranslation, addLinks, addOutline, pageFrame };
})(this);
