(function (global) {
  "use strict";

  const segmenter = typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "sentence" }) : null;
  const overlayClass = "litmtrans-sentence-highlight";
  const alignmentMargin = .25;

  function sentences(text) {
    const masked = text.replace(/~(\d+[a-z]?|[a-z]{2,})!/gi, "($1)")
      .replace(/(?:https?:\/\/|\bwww\.|\b10\.\d{4,9}\/)[^\s<>，。；！？]+/gi, value =>
        value.replace(/[.!?](?=.*[^.,;:!?\])}])/g, "·"))
      .replace(/\b(?:e\.g\.|i\.e\.|et\s+al\.|(?:figs?|eqs?|refs?|dr|prof|vs|no)\.(?=\s*[\p{L}\d(]))/giu,
      value => value.replace(/\./g, "·"));
    const segments = segmenter ? segmenter.segment(masked)
      : Array.from(masked.matchAll(/.+?(?:[。！？!?]+|\.(?=\s|$)|$)/gs), match => ({ index: match.index, segment: match[0] }));
    const result = Array.from(segments, ({ index, segment }) => {
      const raw = text.slice(index, index + segment.length);
      const trimmed = raw.trim();
      return { start: index + raw.indexOf(trimmed), end: index + raw.trimEnd().length, text: trimmed };
    }).filter(sentence => sentence.text);
    for (let index = 1; index < result.length; index++) {
      const previous = result[index - 1];
      const next = result[index];
      if (/[。！？.!?]\s*[(（]$/.test(previous.text) && /^\d+[)）]/.test(next.text)) {
        next.start = previous.end - 1;
        next.text = text.slice(next.start, next.end);
        previous.text = previous.text.slice(0, -1).trimEnd();
        previous.end = previous.start + previous.text.length;
      }
    }
    return result;
  }

  // 两边各只出现在一组里的同一个数字应落在同一对里。
  function numberedSentences(list) {
    const indices = new Map();
    list.forEach((sentence, index) => {
      for (const number of new Set(sentence.text.match(/\d+(?:[.,]\d+)*/g))) {
        indices.set(number, indices.has(number) ? -1 : index);
      }
    });
    return indices;
  }

  function numbersAlign(original, translated) {
    const translatedNumbers = numberedSentences(translated);
    for (const [number, index] of numberedSentences(original)) {
      const translatedIndex = translatedNumbers.get(number);
      if (index >= 0 && translatedIndex >= 0 && index !== translatedIndex) return false;
    }
    return true;
  }

  function alignedBoundaries(longer, shorter) {
    const count = shorter.length;
    const extra = longer.length - count;
    const longSizes = [0];
    for (const sentence of longer) longSizes.push(longSizes.at(-1) + normalize(sentence.text).length);
    const shortSizes = shorter.map(sentence => normalize(sentence.text).length);
    const ratio = Math.max(1, longSizes.at(-1)) / Math.max(1, shortSizes.reduce((sum, size) => sum + size, 0));
    const shortNumbers = numberedSentences(shorter);
    const anchors = [...numberedSentences(longer)].filter(([number, index]) => index >= 0 && shortNumbers.get(number) >= 0)
      .map(([number, index]) => [index, shortNumbers.get(number)]);
    const grid = value => Array.from({ length: count + 1 }, () => Array(extra + 1).fill(value));
    const forward = grid(Infinity), backward = grid(Infinity);
    // 第i行、第j列表示短侧用完i句，长侧用完i+j句。分界不能拆开共享数字。
    const allowed = Array.from({ length: count + 1 }, (_, i) => Array.from({ length: extra + 1 }, (_, j) =>
      anchors.every(([long, short]) => (long < i + j) === (short < i))));
    const cost = (i, start, end) => {
      const lengthCost = Math.abs(Math.log(
        Math.max(1, longSizes[i + 1 + end] - longSizes[i + start]) / Math.max(1, shortSizes[i]) / ratio));
      // 长度比例相近时，优先保留更多一一对应的句子。
      return lengthCost + (end > start ? alignmentMargin : 0);
    };
    forward[0][0] = 0;
    backward[count][extra] = 0;
    for (let i = 0; i < count; i++) {
      const reverse = count - 1 - i;
      for (let start = 0; start <= extra; start++) {
        for (let end = start; end <= extra; end++) {
          if (Number.isFinite(forward[i][start]) && allowed[i + 1][end]) {
            forward[i + 1][end] = Math.min(forward[i + 1][end], forward[i][start] + cost(i, start, end));
          }
          if (Number.isFinite(backward[reverse + 1][end]) && allowed[reverse][start]) {
            backward[reverse][start] = Math.min(backward[reverse][start], cost(reverse, start, end) + backward[reverse + 1][end]);
          }
        }
      }
    }
    const best = forward[count][extra];
    const boundaries = [[0, 0]];
    for (let i = 1; i < count; i++) {
      // 如果近似最优的配对对这一处分界有分歧，就把两侧留在同一组。
      const plausible = forward[i].map((score, j) => score + backward[i][j])
        .flatMap((score, j) => score < best + alignmentMargin ? [i + j] : []);
      if (plausible.length === 1) boundaries.push([plausible[0], i]);
    }
    boundaries.push([longer.length, count]);
    return boundaries;
  }

  function pairs(source, translation) {
    const original = sentences(source);
    const translated = sentences(translation);
    if (!original.length || !translated.length) return [];
    const whole = { text: source.trim(), start: 0, end: translation.length, sourceStart: 0, sourceEnd: source.length, region: true };
    const difference = Math.abs(original.length - translated.length);
    if (difference) {
      const sourceIsLonger = original.length > translated.length;
      const boundaries = sourceIsLonger ? alignedBoundaries(original, translated) : alignedBoundaries(translated, original);
      if (boundaries.length === 2 && (difference > 1 || Math.min(original.length, translated.length) > 1)) return [whole];
      const cuts = sourceIsLonger ? boundaries : boundaries.map(([long, short]) => [short, long]);
      const groups = cuts.slice(1).map(([sourceLimit, translationLimit], index) => {
        const [sourceIndex, translationIndex] = cuts[index];
        const sourceStart = original[sourceIndex].start;
        const sourceEnd = original[sourceLimit - 1].end;
        return {
          start: translated[translationIndex].start, end: translated[translationLimit - 1].end,
          sourceStart, sourceEnd, text: source.slice(sourceStart, sourceEnd)
        };
      });
      return numbersAlign(groups, groups.map(({ start, end }) => ({ text: translation.slice(start, end) }))) ? groups : [whole];
    }
    if (!numbersAlign(original, translated)) return [whole];
    return translated.map(({ start, end }, index) => ({
      start, end, text: original[index].text, sourceStart: original[index].start, sourceEnd: original[index].end
    }));
  }

  function citationSentenceText(text, citations, protectedSpans, references) {
    const masked = text.split("");
    const omit = (start, end) => masked.fill(" ", start, end);
    const overlaps = (spans, start, end) => spans.some(span => start < span.end && end > span.start);
    const year = /\b(?:18|19|20)\d{2}[a-z]?\b/gi;
    for (const { start, end, superscript } of citations) {
      if (superscript) omit(start, end);
      else for (const match of text.slice(start, end).matchAll(year)) {
        omit(start + match.index, start + match.index + match[0].length);
      }
    }

    const bracketed = /(?:\[([\d\s,;，；\-–−—]+)\]|【([\d\s,;，；\-–−—]+)】)/g;
    for (const match of text.matchAll(bracketed)) {
      const start = match.index, end = start + match[0].length;
      const prefix = text.slice(Math.max(0, start - 24), start);
      if (overlaps(protectedSpans, start, end) || /[\w)}]$/.test(prefix)
          || (/[\]】]$/.test(prefix) && masked[start - 1] !== " ")
          || /(?:\b(?:eqs?|figs?|tables?|secs?)\.?|[式图表])\s*$/i.test(prefix)) continue;
      const numbers = references?.numbers;
      const known = numbers && (match[1] || match[2]).split(/[,;，；]/).every(token => {
        const range = token.trim().match(/^(\d+)(?:\s*[-–−—]\s*(\d+))?$/);
        if (!range) return false;
        const first = Number(range[1]), last = Number(range[2] || range[1]);
        if (last < first || last - first >= numbers.size) return false;
        for (let n = first; n <= last; n++) if (!numbers.has(n)) return false;
        return true;
      });
      const linked = [...match[0].matchAll(/\d+/g)].every(token =>
        overlaps(citations, start + token.index, start + token.index + token[0].length));
      if (known || linked) omit(start, end);
    }

    const name = "\\p{Lu}[\\p{L}'’–-]+";
    const authorDate = new RegExp(`^\\s*(?:${name}(?:\\s+et\\s+al\\.|\\s+(?:&|and)\\s+${name})?|[\\p{Script=Han}]{1,8}等人?)\\s*[,，]\\s*(?:18|19|20)\\d{2}[a-z]?\\s*$`, "u");
    for (const match of text.matchAll(/\(([^()]+)\)|（([^（）]+)）/g)) {
      const start = match.index, end = start + match[0].length;
      if (overlaps(protectedSpans, start, end)) continue;
      const inside = match[1] || match[2];
      if (inside.split(/[;；]/).every(entry => authorDate.test(entry))) {
        omit(start, end);
        continue;
      }
      if (!/^\s*(?:18|19|20)\d{2}[a-z]?\s*$/i.test(inside)) continue;
      const previous = text.slice(Math.max(0, start - 48), start);
      const author = previous.match(/([\p{L}'’-]+)(\s+et\s+al\.)?\s*$/u);
      const date = inside.trim();
      if (overlaps(citations, start, end) || author?.[2]
          || (author && references?.authorYears?.has(`${author[1]}:${date}`))) omit(start, end);
    }
    return masked.join("");
  }

  function textOffsets(root, excluded = "", maskCitations = false, references) {
    const walker = root.ownerDocument.createTreeWalker(root, 5);
    const nodes = [];
    let text = "";
    const citations = [], protectedSpans = [];
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (excluded && node.parentElement?.closest(excluded)) continue;
      if (node.nodeType === 1) {
        if (node.matches("br, p, li")) text += "\n";
        continue;
      }
      const start = text.length;
      const end = start + node.data.length;
      nodes.push({ node, start });
      if (maskCitations) {
        const parent = node.parentElement;
        const sup = parent?.closest("sup");
        const linked = parent?.closest("a[data-layout-reference-target^='litmtrans-reference-']");
        const protectedText = parent?.closest(".katex, .litmtrans-math, sub, code, pre");
        const numericSup = sup && /^[\d\s,，;；\[\]【】–−—-]+$/.test(sup.textContent)
          && (sup.dataset.layoutCitation === "1" || /[.!?。！？]\s*$/.test(text));
        if (protectedText) protectedSpans.push({ start, end });
        else if (numericSup || linked) citations.push({ start, end, superscript: Boolean(sup) });
      }
      text += node.data;
    }
    return { text, nodes, sentenceText: maskCitations ? citationSentenceText(text, citations, protectedSpans, references) : text };
  }

  function textRange(nodes, start, end) {
    const first = nodes.find(({ node, start: offset }) => start < offset + node.length);
    const last = nodes.findLast(({ start: offset }) => end > offset);
    if (!first || !last || start >= end || first.start >= end) return null;
    const range = first.node.ownerDocument.createRange();
    range.setStart(first.node, Math.max(0, start - first.start));
    range.setEnd(last.node, Math.min(last.node.length, end - last.start));
    return range;
  }

  function normalize(text) {
    return text.normalize("NFKD").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  }

  const pdfCitation = /\[[\d\s,，;；\-–—]+\]|【[\d\s,，;；\-–—]+】|[⁰¹²³⁴⁵⁶⁷⁸⁹]+/gu;
  const nativeSlot = /\[v\d+\]|\(cid:\d+\)|\uFFFD/gi;
  const cjkChar = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;

  function decodeEntities(text) {
    return String(text || "")
      .replace(/&#x([0-9a-f]+);/gi, (match, code) => {
        const point = Number.parseInt(code, 16);
        return Number.isFinite(point) && point >= 0 && point <= 0x10ffff ? String.fromCodePoint(point) : match;
      })
      .replace(/&#(\d+);/g, (match, code) => {
        const point = Number(code);
        return Number.isFinite(point) && point >= 0 && point <= 0x10ffff ? String.fromCodePoint(point) : match;
      })
      .replace(/&quot;/gi, '"').replace(/&apos;/gi, "'")
      .replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&amp;/gi, "&");
  }

  function nativeSentenceText(text) {
    return text.replace(pdfCitation, value => " ".repeat(value.length))
      .replace(nativeSlot, value => " ".repeat(value.length));
  }

  function slotWeight(text) {
    const cjk = (text.match(cjkChar) || []).length;
    return text.length + cjk * 2;
  }

  function* slotPDFRanges(pageKey, parts, maxGap = 36) {
    const first = parts[0];
    let searchFrom = 0;
    while (searchFrom <= pageKey.length - first.length) {
      const start = pageKey.indexOf(first, searchFrom);
      if (start < 0) break;
      let steps = 0;
      const matchFrom = (partIndex, cursor) => {
        if (partIndex === parts.length) return cursor;
        if (++steps > 200) return -1;
        const part = parts[partIndex];
        let from = cursor;
        const limit = Math.min(pageKey.length - part.length, cursor + maxGap);
        while (from <= limit) {
          const offset = pageKey.indexOf(part, from);
          if (offset < 0 || offset > limit) break;
          const end = matchFrom(partIndex + 1, offset + part.length);
          if (end >= 0) return end;
          from = offset + 1;
        }
        return -1;
      };
      const end = matchFrom(1, start + first.length);
      if (end >= 0) {
        yield { index: start, 0: pageKey.slice(start, end) };
        searchFrom = end;
      } else {
        searchFrom = start + 1;
      }
    }
  }

  function pdfReferences(text) {
    const pattern = /(?:\b(S\d+)\s+fig(?:ure)?\b\.?|(\bfig(?:ure)?s?\.?|\btables?|\beq(?:uation)?s?\.?|图|表|方程|公式|式)\s*[(（]?\s*([SＳ]?[\d０-９]+(?:[.．-][\d０-９]+)*)[a-z]?[)）]?)/gi;
    return [...String(text || "").matchAll(pattern)].map(match => {
      const prefix = match[2] || "fig";
      const kind = /^(?:fig|图)/i.test(prefix) ? "figure" : /^(?:table|表)/i.test(prefix) ? "table" : "equation";
      return { kind, number: (match[1] || match[3]).normalize("NFKC").toUpperCase(),
        start: match.index, end: match.index + match[0].length };
    });
  }

  function pdfBibliographyBlocks(pages = []) {
    const blocks = [];
    let inBibliography = false;
    for (const page of pages || []) {
      for (const block of page.blocks) {
        if (block.type === "title") {
          inBibliography = /^(?:\d+(?:\.\d+)*[.)]?\s+)?(?:references|bibliography|literature cited|参考文献)[:：]?$/i
            .test(block.text.trim());
        } else if (block.type === "ref_text" || (inBibliography && block.type === "text")) {
          blocks.push({ page, block });
        }
      }
    }
    return blocks;
  }

  function pdfBibliographyMarkers(text, firstNumber = 0) {
    const markers = [];
    let previous = firstNumber;
    for (const marker of text.matchAll(/(^|\s)(?:\[(\d+)\]|【(\d+)】|(\d+)[.)](?=\s+\p{Lu}))(?=\s)/gu)) {
      const number = Number(marker[2] || marker[3] || marker[4]);
      if (!number || (marker[4] && number !== previous + 1)) continue;
      markers.push({ number, start: marker.index + marker[1].length, label: marker[0].slice(marker[1].length) });
      previous = number;
    }
    return markers;
  }

  function pdfBibliography(pages = []) {
    const text = pdfBibliographyBlocks(pages).map(({ block }) => block.text).join("\n");
    const entries = new Map();
    let previous;
    for (const { number, start } of pdfBibliographyMarkers(text)) {
      if (previous) entries.set(String(previous.number), text.slice(previous.start, start).replace(/\s+/g, " ").trim());
      previous = { number, start };
    }
    if (previous) entries.set(String(previous.number), text.slice(previous.start).replace(/\s+/g, " ").trim());
    return entries;
  }

  function pdfReferenceLinks(text) {
    const links = pdfReferences(text);
    const pattern = /[\[【［]\s*[\d０-９]+(?:\s*[,，;；\-–−—~～]\s*[\d０-９]+)*\s*[\]】］]/g;
    for (const match of text.matchAll(pattern)) {
      for (const token of match[0].matchAll(/[\d０-９]+(?:\s*[-–−—~～]\s*[\d０-９]+)?/g)) {
        const [first, last = first] = token[0].normalize("NFKC").split(/[-–−—~]/).map(Number);
        if (first <= 0 || last < first || last - first >= 50) continue;
        const numbers = Array.from({ length: last - first + 1 }, (_, index) => String(first + index));
        const start = match.index + token.index;
        links.push({ kind: "citation", number: numbers[0], numbers, start, end: start + token[0].length });
      }
    }
    return links;
  }

  // 书页还需定位章节、附录及罗马数字图表，保留原文偏移供PDF坐标换算。
  function bookReferences(text) {
    const refs = pdfReferenceLinks(text);
    const pattern = /\b(?:Sections?|Secs?\.?)\s+([IVXⅠ-Ⅻ]+|\d+(?:\.\d+)*)(?![a-z\d])|第\s*([IVXⅠ-Ⅻ]+|\d+(?:\.\d+)*|[一二三四五六七八九十]+)\s*[章节]|(?:\bAppendix\s+|附录\s*)([A-Z](?:\.\d+)?)(?![a-z\d])|(\btables?|\bfig(?:ure)?s?\.?|表|图)\s*([IVXⅠ-Ⅻ]+)(?![a-z\d])/gi;
    for (const m of text.matchAll(pattern)) {
      const kind = m[3] ? "appendix" : !m[4] ? "section" : /^(?:表|table)/i.test(m[4]) ? "table" : "figure";
      const number = (m[1] || m[2] || m[3] || m[5]).normalize("NFKC").toUpperCase();
      refs.push({ kind, number, start: m.index, end: m.index + m[0].length });
    }
    return refs;
  }

  function pdfReferenceKeys(pages = []) {
    const keys = new Set([...pdfBibliography(pages).keys()].map(number => `citation:${number}`));
    for (const page of pages || []) {
      const hasFigures = page.blocks.some(block => block.imageURL && ["image", "image_body", "chart_body"].includes(block.type));
      const hasTableCells = page.blocks.some(block => block.semanticRole === "table_text");
      for (const block of page.blocks) {
        const number = block.equationNumber;
        if (block.type === "interline_equation" && block.imageURL && number) keys.add(`equation:${number}`);
        const kind = block.type === "image_caption" ? "figure" : block.type === "table_caption" ? "table" : "";
        if (!kind || (kind === "figure" && !hasFigures) || (kind === "table" && !block.referenceBox && !hasTableCells)) continue;
        const lead = pdfReferences(block.text)[0];
        if (lead?.kind === kind && lead.start < 4) keys.add(`${kind}:${lead.number}`);
      }
    }
    return keys;
  }

  function pdfTextIndex(layer) {
    if (!layer) return null;
    const { text, nodes } = textOffsets(layer);
    return { ...pdfKeyOffsets(text), nodes, text };
  }

  function pdfContentIndex(items, viewport, preserveLineBreaks = false) {
    if (!viewport?.width || !viewport.height) return null;
    const boxes = [];
    let text = "";
    for (const item of items) {
      if (item.str && item.transform) {
        const start = text.length;
        text += item.str;
        if (item.width && item.height) {
          const [x, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
          const w = item.width * viewport.scale / viewport.width;
          const h = item.height * viewport.scale / viewport.height;
          boxes.push({ start, end: text.length, x: x / viewport.width, y: y / viewport.height, w, h });
        }
      }
      if (preserveLineBreaks && item.hasEOL) text += " ";
    }
    const rects = (start, end) => boxes.filter(box => start < box.end && end > box.start).map(box => {
      const scale = box.w / (box.end - box.start);
      return [
        box.x + Math.max(0, start - box.start) * scale, box.y - .85 * box.h,
        box.x + Math.min(box.end - box.start, end - box.start) * scale, box.y + .2 * box.h
      ];
    });
    const fragments = boxes.map(({ start, end, x, y, w, h }) => ({
      start, end, rect: [x, y - .85 * h, x + w, y + .2 * h]
    }));
    return { ...pdfKeyOffsets(text), text, rects, fragments };
  }

  function pdfKeyOffsets(text) {
    const offsets = [];
    let key = "";
    let offset = 0;
    for (const char of text) {
      const part = normalize(char);
      for (let i = 0; i < part.length; i++) offsets.push([offset, offset + char.length]);
      key += part;
      offset += char.length;
    }
    return { key, offsets };
  }

  function relativeRects(range, box) {
    if (!range || !box.width || !box.height) return [];
    return Array.from(range.getClientRects()).filter(rect => rect.width > 0 && rect.height > 0).map(rect => relativeRect(rect, box));
  }

  function relativeRect(rect, box) {
    return [
      (rect.left - box.left) / box.width, (rect.top - box.top) / box.height,
      (rect.right - box.left) / box.width, (rect.bottom - box.top) / box.height
    ];
  }

  function pdfPageBox(page) {
    const bounds = page.getBoundingClientRect();
    return {
      left: bounds.left + page.clientLeft, top: bounds.top + page.clientTop,
      width: page.clientWidth, height: page.clientHeight
    };
  }

  function contains(box, point, padding = 0) {
    return point.x >= box[0] - padding && point.x <= box[2] + padding
      && point.y >= box[1] - padding && point.y <= box[3] + padding;
  }

  function pdfMatches(index, text, box, pageBox, native = false, allowFuzzy = true) {
    return pdfMatchRanges(index, text, box, pageBox, native, allowFuzzy).map(match => match.rects);
  }

  function pdfMatchRanges(index, text, box, pageBox, native, allowFuzzy = true) {
    const decoded = decodeEntities(text);
    const key = normalize(decoded);
    if (!index || !key) return [];
    const exact = findPDFRanges(index, index.key, key, box, pageBox);
    if (exact.length) return exact;
    if (native && index.text) {
      const citationFree = index.citationFree ||= pdfKeyOffsets(index.text.replace(pdfCitation, value => " ".repeat(value.length)));
      const withOffsets = { ...index, offsets: citationFree.offsets };
      const pageKey = citationFree.key;
      const query = decoded.replace(pdfCitation, "");
      const parts = query.split(nativeSlot).map(normalize).filter(Boolean);
      if (parts.length === 1) {
        const citationMatches = parts[0] ? findPDFRanges(withOffsets, pageKey, parts[0], box, pageBox) : [];
        if (citationMatches.length) return citationMatches;
      } else if (parts.length > 1 && slotWeight(parts.join("")) >= (box ? 6 : 12)) {
        const matches = measurePDFRanges(withOffsets, slotPDFRanges(pageKey, parts), box, pageBox);
        if (matches.length) return matches;
      }
    }
    if (key.length >= 24) {
      // OCR 可能更换英美拼写。等长替换可以复用 PDF 字符偏移。
      const spellingKey = value => value.replace(/([iy])s(?=e|ing|ation)/g, "$1z");
      const variants = findPDFRanges(index, spellingKey(index.key), spellingKey(key), box, pageBox);
      if (variants.length === 1) return variants;
    }
    if (allowFuzzy && box) return matchPDFSentenceInBox(index, decoded, box, pageBox, native);
    return [];
  }

  function textNgrams(key) {
    const size = key.length < 12 ? 2 : 3;
    const counts = new Map();
    if (key.length < size) {
      if (key) counts.set(key, 1);
      return { counts, total: key ? 1 : 0 };
    }
    const total = key.length - size + 1;
    for (let i = 0; i < total; i++) {
      const gram = key.slice(i, i + size);
      counts.set(gram, (counts.get(gram) || 0) + 1);
    }
    return { counts, total };
  }

  function ngramDice(a, b) {
    if (!a.total || !b.total) return 0;
    let shared = 0;
    for (const [gram, count] of a.counts) {
      const other = b.counts.get(gram);
      if (other) shared += Math.min(count, other);
    }
    return (2 * shared) / (a.total + b.total);
  }

  function pdfParagraphFragments(index, box, pageBox) {
    if (!index || !box) return [];
    const fragments = index.fragments ||= (index.nodes || []).flatMap(({ node, start }) => {
      if (!node.data.trim() || typeof node.parentElement?.getBoundingClientRect !== "function") return [];
      const bounds = node.parentElement.getBoundingClientRect();
      return bounds.width && bounds.height
        ? [{ start, end: start + node.length, rect: relativeRect(bounds, pageBox) }] : [];
    });
    return fragments.filter(({ rect }) => pdfRectInBox(rect, box));
  }

  function pdfParagraphData(index, box, pageBox) {
    const inside = pdfParagraphFragments(index, box, pageBox);
    if (!inside.length) return null;
    // PDF换行保留为空格，段落外的文字不参与分句，字符位置仍可映射回原文。
    const offset = inside[0].start;
    let text = "", previous = offset;
    for (const { start, end } of inside) {
      if (start < previous) continue;
      text += " ".repeat(start - previous) + index.text.slice(start, end);
      previous = end;
    }
    return { offset, text, inside, sentences: sentences(text.replace(/[\r\n]/g, " ")) };
  }

  function pdfBoxRects(index, box, pageBox) {
    return pdfParagraphFragments(index, box, pageBox).map(fragment => fragment.rect);
  }

  function matchPDFSentenceInBox(index, text, box, pageBox, native = false) {
    const source = native ? text.replace(nativeSlot, " ") : text;
    const queryKey = normalize(source);
    if (!index || !box || slotWeight(queryKey) < 8) return [];
    const para = pdfParagraphData(index, box, pageBox);
    if (!para?.sentences.length) return [];
    const queryGrams = textNgrams(queryKey);
    const querySentCount = Math.max(1, sentences(source).length);
    const maxSpan = Math.min(para.sentences.length, querySentCount + 2);
    const scored = [];
    for (let a = 0; a < para.sentences.length; a++) {
      for (let b = a; b < Math.min(para.sentences.length, a + maxSpan); b++) {
        const spanKey = normalize(para.text.slice(para.sentences[a].start, para.sentences[b].end));
        if (!spanKey) continue;
        const lenRatio = Math.min(queryKey.length, spanKey.length) / Math.max(queryKey.length, spanKey.length);
        if (lenRatio < 0.45) continue;
        scored.push({
          a, b, score: ngramDice(queryGrams, textNgrams(spanKey)),
          start: para.offset + para.sentences[a].start,
          end: para.offset + para.sentences[b].end
        });
      }
    }
    if (!scored.length) return [];
    let best = scored[0];
    for (const item of scored) if (item.score > best.score) best = item;
    let second = 0;
    for (const item of scored) {
      if ((item.a > best.b || item.b < best.a) && item.score > second) second = item.score;
    }
    if (best.score < 0.72 || (second > 0 && best.score - second < 0.06)) return [];
    const rects = pdfRects(index, best.start, best.end, pageBox).filter(rect => pdfRectInBox(rect, box, .012));
    return rects.length ? [{ start: best.start, end: best.end, rects }] : [];
  }

  function pdfParagraphMatches(index, candidates, pageBox, native = false) {
    if (index && candidates.length > 1) {
      const { box } = candidates[0];
      const paragraph = pdfParagraphSentences(index, box, pageBox);
      if (paragraph.length === candidates.length) {
        const mapped = paragraph.map(({ start, end }) => {
          const rects = pdfRects(index, start, end, pageBox).filter(rect => pdfRectInBox(rect, box));
          return rects.length ? [rects] : [];
        });
        if (mapped.every(hits => hits.length)) return mapped;
      }
    }
    const ranges = candidates.map(({ text, box, region }) => pdfMatchRanges(index, text, box, pageBox, native, !region));
    return pdfRemainingSentence(index, candidates, ranges, pageBox);
  }

  function pdfParagraphSentences(index, box, pageBox) {
    const data = pdfParagraphData(index, box, pageBox);
    return data ? data.sentences.map(({ start, end }) => ({ start: data.offset + start, end: data.offset + end })) : [];
  }

  function pdfRemainingSentence(index, candidates, ranges, pageBox) {
    const matches = ranges.map(hits => hits.map(hit => hit.rects));
    const remaining = ranges.findIndex(hits => hits.length === 0);
    if (remaining < 0 || ranges.length < 2 || ranges.some((hits, i) => i !== remaining && hits.length !== 1)) return matches;
    const known = ranges.flat();
    if (known.some((hit, i) => i && hit.start < known[i - 1].end)) return matches;

    // 其余句子均按原文顺序匹配后，取相邻句子与段落边界之间的剩余文字。
    const from = ranges[remaining - 1]?.[0].end ?? 0;
    const to = ranges[remaining + 1]?.[0].start ?? index.text.length;
    const gap = index.text.slice(from, to);
    const start = from + gap.match(/^[\s.!?。！？]*/u)[0].length;
    const end = from + gap.trimEnd().length;
    if (start < end) {
      const box = candidates[remaining].box;
      const rects = pdfRects(index, start, end, pageBox).filter(rect => pdfRectInBox(rect, box));
      if (rects.length) matches[remaining] = [rects];
    }
    return matches;
  }

  function* exactPDFRanges(pageKey, key) {
    for (let offset = pageKey.indexOf(key); offset >= 0; offset = pageKey.indexOf(key, offset + key.length)) {
      yield { index: offset, 0: key };
    }
  }

  function findPDFRanges(index, pageKey, key, box, pageBox) {
    return measurePDFRanges(index, exactPDFRanges(pageKey, key), box, pageBox);
  }

  function pdfRects(index, start, end, pageBox) {
    return index.rects ? index.rects(start, end) : relativeRects(textRange(index.nodes, start, end), pageBox);
  }

  function pdfRectInBox(rect, box, padding = 0) {
    return contains(box, { x: (rect[0] + rect[2]) / 2, y: (rect[1] + rect[3]) / 2 }, padding);
  }

  function measurePDFRanges(index, ranges, box, pageBox) {
    const matches = [];
    for (const { index: offset, 0: matched } of ranges) {
      const start = index.offsets[offset][0];
      const end = index.offsets[offset + matched.length - 1][1];
      const rects = pdfRects(index, start, end, pageBox);
      if (rects.length && (!box || rects.every(rect => pdfRectInBox(rect, box, .012)))) matches.push({ start, end, rects });
    }
    return matches;
  }

  function clear(document) {
    document.querySelector(`.${overlayClass}`)?.remove();
  }

  function rgb(hex, fallback) {
    if (!/^#(?:[\da-f]{3}|[\da-f]{6}|[\da-f]{8})$/i.test(hex || "")) return fallback;
    const channels = hex.slice(1);
    return [0, 1, 2].map(index => Number.parseInt(channels.length === 3
      ? channels[index].repeat(2) : channels.slice(index * 2, index * 2 + 2), 16));
  }

  function luminance(channels) {
    const [r, g, b] = channels.map(value => {
      const channel = value / 255;
      return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
    });
    return .2126 * r + .7152 * g + .0722 * b;
  }

  function applyTheme(overlay, theme) {
    const paper = rgb(theme?.background, [255, 255, 255]);
    const ink = rgb(theme?.foreground, [18, 18, 18]);
    const dark = luminance(ink) > luminance(paper);
    const teal = dark ? [126, 183, 173] : [84, 140, 133];
    const direction = dark ? 1 : -1;
    const accent = paper.some((value, i) => (teal[i] - value) * direction >= 40) ? teal : ink;
    const strength = overlay.dataset.highlightLayer === "pdf" ? .28 : .16;
    const fill = paper.map((value, index) => {
      const target = value + (accent[index] - value) * strength;
      return dark ? Math.max(value, target) : Math.min(value, target);
    });
    const toColor = channels => `rgb(${channels.map(Math.round).join(",")})`;
    if (overlay.dataset.highlightLayer === "paper") {
      overlay.style.setProperty("--sentence-mark-color", toColor(fill));
      return;
    }
    // PDF 文字已绘制在画布上，混合色只调纸面，尽可能保留墨色。
    overlay.style.mixBlendMode = dark ? "screen" : "multiply";
    const blend = paper.map((value, i) => dark
      ? (fill[i] - value) * 255 / Math.max(1, 255 - value)
      : (value ? fill[i] * 255 / value : 255));
    overlay.style.setProperty("--sentence-mark-color", toColor(blend));
  }

  function retheme(document, theme) {
    const overlay = document.querySelector(`.${overlayClass}`);
    if (overlay) applyTheme(overlay, theme);
  }

  function lineRects(rects, page) {
    const lines = [];
    const scale = page.clientHeight / Math.max(1, page.clientWidth);
    for (const rect of [...rects].sort((a, b) => a[0] - b[0])) {
      const [left, top, right, bottom] = rect;
      const height = bottom - top;
      const line = lines.find(([x1, y1, x2, y2]) => {
        const lineHeight = y2 - y1;
        const overlap = Math.min(bottom, y2) - Math.max(top, y1);
        const gap = .3 * Math.min(height, lineHeight) * scale;
        return overlap >= .55 * Math.min(height, lineHeight) && Math.abs(top + bottom - y1 - y2) <= Math.max(height, lineHeight)
          && left <= x2 + gap && right >= x1 - gap;
      });
      if (line) {
        line[1] = Math.min(line[1], top);
        line[2] = Math.max(line[2], right);
        line[3] = Math.max(line[3], bottom);
      }
      else lines.push([...rect]);
    }
    return lines;
  }

  function paint(page, rects, { theme, region = false, layer = "pdf", boxFallback = false } = {}) {
    clear(page.ownerDocument);
    if (!rects.length) return;
    const overlay = page.ownerDocument.createElement("div");
    overlay.className = overlayClass;
    overlay.setAttribute("aria-hidden", "true");
    overlay.dataset.highlightScope = region ? "region" : "sentence";
    overlay.dataset.highlightLayer = layer;
    overlay.style.cssText = `position:absolute;inset:0;z-index:${layer === "paper" ? 2 : 25};pointer-events:none`;
    applyTheme(overlay, theme);
    for (const [left, top, right, bottom] of lineRects(rects, page)) {
      const height = bottom - top;
      // PDF 保留少量透明文字层偏移补偿，无文字层块框兜底不偏移，译文亮块轻微上移以贴近字面。
      const markTop = boxFallback && layer === "pdf" ? top : top + height * (layer === "pdf" ? .10 : .02);
      const markBottom = boxFallback && layer === "pdf" ? bottom : bottom + height * (layer === "pdf" ? .12 : -.16);
      const mark = page.ownerDocument.createElement("span");
      mark.style.cssText = `position:absolute;left:${left * 100}%;top:${markTop * 100}%;width:${(right - left) * 100}%;height:${(markBottom - markTop) * 100}%;background:var(--sentence-mark-color);border-radius:2px`;
      overlay.appendChild(mark);
    }
    page.appendChild(overlay);
  }

  global.LitMTrans.SentenceHighlight = { pairs, decodeEntities, nativeSentenceText, pdfReferences, pdfReferenceKeys, pdfReferenceLinks, bookReferences, pdfBibliography, pdfBibliographyBlocks, pdfBibliographyMarkers, textOffsets, textRange, relativeRects, pdfPageBox, pdfTextIndex, pdfContentIndex, pdfMatches, pdfParagraphMatches, pdfBoxRects, contains, lineRects, clear, paint, retheme };
})(this);
