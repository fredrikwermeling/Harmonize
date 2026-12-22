// Rebuild text: merge glyphs into runs, lines and blocks by shared baseline, font, size and spacing.
import { emptyBox, boxAdd, round } from "./geom.js";
import { SYMBOL_FONT, measureLine } from "./fonts.js";

// Legend markers typed as text: a symbol-font glyph (Wingdings "l" = ●) or a geometric shape character.
// Wingdings codes (symbol fonts map them to U+F0xx) for common markers, as standard Unicode, so they
// render in Arial and in Illustrator on computers without Wingdings.
const WINGDINGS = { 0x6c: "\u25CF", 0x6e: "\u25A0", 0x6f: "\u25A1", 0xa1: "\u25CB", 0x9f: "\u2022", 0xa7: "\u25AA", 0x75: "\u25C6", 0x70: "\u25A0", 0xa8: "\u25A1" };
function normalizeSymbol(g) {
  // Greek letters and math signs typed in the Symbol font (TCRβ, ±, ≤) are ordinary characters in Arial.
  if (/^symbol/i.test(g.family) && /^[\u0391-\u03C9\u00B1\u00B0\u00D7\u00F7\u2264\u2265\u2260\u2248\u221E\u2192\u2190\u2191\u2193]$/.test(g.ch)) {
    Object.assign(g, { family: "Arial", postscript: "ArialMT", font: null, symbolFrom: "Symbol" });
    return;
  }
  if (!/wingding/i.test(g.family)) return;
  const c = g.ch.codePointAt(0);
  const u = WINGDINGS[c >= 0xf000 ? c - 0xf000 : c];
  if (u) Object.assign(g, { ch: u, family: "Arial", postscript: "ArialMT", font: null, symbolFrom: "Wingdings" });
}

const isMarkerGlyph = (g) => SYMBOL_FONT.test(g.family) || /^[\u25A0-\u25FF\u2022]$/.test(g.ch);

const ANGLE_TOL = 1.5; // degrees
const sameStyle = (a, b) => a.family === b.family && a.bold === b.bold && a.italic === b.italic && Math.abs(a.size - b.size) < 0.05 * Math.max(a.size, b.size) && a.color === b.color;

function normAngle(a) {
  let v = Math.round(a * 10) / 10;
  if (v <= -180) v += 360;
  if (v > 180) v -= 360;
  return v;
}

// Group glyphs into lines: same angle, same baseline, contiguous along the direction.
function buildLines(glyphs) {
  const byAngle = [];
  for (const g of glyphs) {
    if (g.ch === "\uFFFD" && g.adv === 0) continue;
    normalizeSymbol(g);
    const a = normAngle(g.angle);
    let bucket = byAngle.find((b) => Math.abs(b.angle - a) < ANGLE_TOL);
    if (!bucket) byAngle.push((bucket = { angle: a, glyphs: [] }));
    bucket.glyphs.push(g);
  }
  const lines = [];
  for (const bucket of byAngle) {
    const rad = (bucket.angle * Math.PI) / 180;
    const u = [Math.cos(rad), Math.sin(rad)];
    const n = [-u[1], u[0]];
    for (const g of bucket.glyphs) {
      g.along = g.x * u[0] + g.y * u[1];
      g.base = g.x * n[0] + g.y * n[1];
    }
    const sorted = bucket.glyphs.slice().sort((a, b) => a.base - b.base || a.along - b.along);
    // Sweep baselines.
    const rows = [];
    for (const g of sorted) {
      const row = rows[rows.length - 1];
      if (row && Math.abs(g.base - row.base) <= 0.2 * Math.max(g.size, row.size)) {
        row.glyphs.push(g);
        if (g.size > row.size) row.size = g.size;
      } else rows.push({ base: g.base, size: g.size, glyphs: [g] });
    }
    const local = splitRows(rows);
    mergeScriptRows(local);
    for (const row of local) {
      row.glyphs.sort((a, b) => a.along - b.along || a.seq - b.seq);
      let cur = null;
      for (const g of row.glyphs) {
        if (cur) {
          const prev = cur.glyphs[cur.glyphs.length - 1];
          const gap = g.along - (prev.along + prev.adv);
          const size = Math.max(prev.size, g.size);
          // Overlapping duplicates (fake bold drawn twice) are dropped.
          if (Math.abs(g.along - prev.along) < 0.05 * size && g.ch === prev.ch) {
            prev.bold = prev.bold || g.stroked;
            continue;
          }
          // Wider than two spaces: separate labels (e.g. x tick labels set as one text run).
          // A marker glyph followed by a label becomes its own text (the legend swatch).
          const markerEnd = cur.glyphs.every(isMarkerGlyph) && !isMarkerGlyph(g);
          // Numbers separated by a visible gap but no typed space are separate labels (tick labels).
          const numGap = gap > 0.22 * size && /[\d.%]/.test(prev.ch) && /[-−\d.]/.test(g.ch);
          if (markerEnd || numGap || gap > 0.6 * size || gap < -0.5 * size || Math.abs(prev.size - g.size) > 0.35 * size) {
            lines.push(cur);
            cur = null;
          } else if (gap > 0.22 * size && prev.ch !== " " && g.ch !== " ") {
            cur.glyphs.push({ ...prev, ch: " ", synthetic: true, along: prev.along + prev.adv, adv: gap, seq: prev.seq });
          }
        }
        if (!cur && g.ch === " ") continue;
        if (!cur) cur = { angle: bucket.angle, u, n, glyphs: [] };
        cur.glyphs.push(g);
      }
      if (cur) lines.push(cur);
    }
  }
  for (const l of lines) finishLine(l);
  return attachScripts(lines.filter((l) => l.text.trim().length));
}

// A baseline row spans the whole page; split it into clusters of glyphs that are near each other.
function splitRows(rows) {
  const out = [];
  for (const row of rows) {
    const gs = row.glyphs.slice().sort((a, b) => a.along - b.along);
    let cur = null;
    for (const g of gs) {
      const prev = cur && cur.glyphs[cur.glyphs.length - 1];
      if (!cur || g.along - (prev.along + prev.adv) > 1.5 * Math.max(prev.size, g.size)) {
        cur = { base: g.base, size: g.size, glyphs: [] };
        out.push(cur);
      }
      cur.glyphs.push(g);
      if (g.size > cur.size) cur.size = g.size;
    }
  }
  for (const r of out) {
    const main = r.glyphs.filter((g) => g.size > 0.85 * r.size);
    r.base = main.reduce((t, g) => t + g.base, 0) / main.length;
  }
  return out;
}

// Rows made only of small raised or lowered glyphs (super/subscripts anywhere in a line, such as
// KRN+ T cell or SUVtot) join the full-size row they sit next to.
function mergeScriptRows(rows) {
  for (let i = rows.length - 1; i >= 0; i--) {
    const frag = rows[i];
    const fragMax = Math.max(...frag.glyphs.map((g) => g.size));
    const lo = Math.min(...frag.glyphs.map((g) => g.along));
    const hi = Math.max(...frag.glyphs.map((g) => g.along + g.adv));
    const host = rows.find((h) => {
      if (h === frag || fragMax >= 0.85 * h.size) return false;
      const d = frag.base - h.base;
      if (d < -0.55 * h.size || d > 0.4 * h.size) return false;
      return h.glyphs.some((g) => g.size >= 0.85 * h.size && lo <= g.along + g.adv + 0.25 * h.size && hi >= g.along - 0.25 * h.size);
    });
    if (!host) continue;
    host.glyphs.push(...frag.glyphs);
    rows.splice(i, 1);
  }
}

function finishLine(l) {
  const gs = l.glyphs;
  l.text = gs.map((g) => g.ch).join("");
  l.size = Math.max(...gs.map((g) => g.size));
  const main = gs.filter((g) => g.size > 0.8 * l.size);
  l.base = main.reduce((s, g) => s + g.base, 0) / main.length;
  l.start = gs[0].along;
  const last = gs[gs.length - 1];
  l.end = last.along + last.adv;
  l.seq = Math.min(...gs.map((g) => g.seq));
  // Runs of identical style.
  l.runs = [];
  for (const g of gs) {
    const shift = g.size < 0.85 * l.size && Math.abs(g.base - l.base) > 0.15 * l.size ? (g.base < l.base ? "super" : "sub") : null;
    const r = l.runs[l.runs.length - 1];
    if (r && sameStyle(r, g) && r.shift === shift) r.text += g.ch;
    else l.runs.push({ text: g.ch, family: g.family, bold: g.bold, italic: g.italic, size: g.size, color: g.color, alpha: g.alpha, shift, postscript: g.postscript, font: g.font });
  }
  l.marker = gs.every(isMarkerGlyph);
  l.effects = [...new Set(gs.flatMap((g) => g.effects || []))];
  l.clipped = gs.some((g) => g.clipped);
}

// Attach small raised/lowered fragments (superscripts/subscripts drawn as separate lines) to their host line.
function attachScripts(lines) {
  const out = [];
  const used = new Set();
  const sorted = lines.slice().sort((a, b) => b.size - a.size);
  for (const frag of sorted) {
    if (used.has(frag)) continue;
    if (frag.text.length > 6) continue;
    const host = lines.find((h) => h !== frag && !used.has(h) && Math.abs(h.angle - frag.angle) < ANGLE_TOL && frag.size < 0.85 * h.size &&
      frag.start >= h.end - 0.3 * h.size && frag.start <= h.end + 0.4 * h.size && frag.base - h.base > -0.75 * h.size && frag.base - h.base < 0.4 * h.size);
    if (!host) continue;
    const shift = frag.base < host.base ? "super" : "sub";
    for (const r of frag.runs) host.runs.push({ ...r, shift });
    host.text += frag.text;
    host.end = frag.end;
    host.glyphs.push(...frag.glyphs);
    used.add(frag);
  }
  for (const l of lines) if (!used.has(l)) out.push(l);
  return out;
}

const NUMERIC = /^[-−–+]?[\d.,]+(e[-+]?\d+)?%?$/i;

// Merge consecutive lines into blocks (multi-line text in schematics and titles).
function buildBlocks(lines) {
  const blocks = [];
  const sorted = lines.slice().sort((a, b) => a.angle - b.angle || a.base - b.base || a.start - b.start);
  const taken = new Set();
  for (const l of sorted) {
    if (taken.has(l)) continue;
    const block = { lines: [l], angle: l.angle, align: "start" };
    taken.add(l);
    let last = l;
    for (;;) {
      const next = sorted.find((c) => {
        if (taken.has(c) || Math.abs(c.angle - last.angle) > ANGLE_TOL) return false;
        if (Math.abs(c.size - last.size) > 0.12 * last.size) return false;
        if (c.marker || last.marker) return false;
        const dy = c.base - last.base;
        if (dy < 0.95 * last.size || dy > 1.6 * last.size) return false;
        if (NUMERIC.test(c.text.trim()) && NUMERIC.test(last.text.trim())) return false;
        const left = Math.abs(c.start - last.start) < 0.6 * last.size;
        const center = Math.abs((c.start + c.end) / 2 - (last.start + last.end) / 2) < 0.6 * last.size;
        const right = Math.abs(c.end - last.end) < 0.6 * last.size;
        if (!(left || center || right)) return false;
        const a = left ? "start" : center ? "middle" : "end";
        if (block.lines.length > 1 && a !== block.align && !(left && center)) return false;
        if (block.lines.length === 1) block.align = left ? "start" : center ? "middle" : "end";
        return true;
      });
      if (!next) break;
      block.lines.push(next);
      taken.add(next);
      last = next;
    }
    blocks.push(block);
  }
  return blocks;
}

function lineAnchor(l, align) {
  const along = align === "middle" ? (l.start + l.end) / 2 : align === "end" ? l.end : l.start;
  return [along * l.u[0] + l.base * l.n[0], along * l.u[1] + l.base * l.n[1]];
}

export function textBBox(node) {
  const b = emptyBox();
  const rad = (node.angle * Math.PI) / 180;
  const u = [Math.cos(rad), Math.sin(rad)];
  const n = [-u[1], u[0]];
  for (const line of node.lines) {
    const w = line.w;
    const size = Math.max(...line.runs.map((r) => r.size));
    const s = node.anchor === "middle" ? -w / 2 : node.anchor === "end" ? -w : 0;
    for (const a of [s, s + w]) {
      for (const p of [-0.75 * size, 0.22 * size]) {
        boxAdd(b, line.x + a * u[0] + p * n[0], line.y + a * u[1] + p * n[1]);
      }
    }
  }
  return b;
}

export function nodeText(node) {
  return node.lines.map((l) => l.runs.map((r) => r.text).join("")).join("\n");
}

// A justified paragraph (PowerPoint / Word "Justify"): its lines but the last end at the same right edge,
// stretched by extra space between words. Keep that as word spacing (line.ws), so the text stays justified
// in the preview and in every export instead of falling back to ragged lines.
function keepJustification(node) {
  const L = node.lines;
  if (node.anchor !== "start" || L.length < 3) return;
  const body = L.slice(0, -1);
  const wMax = Math.max(...body.map((l) => l.w));
  const full = body.filter((l) => l.w > 0.99 * wMax);
  if (full.length < 2 || full.length < 0.7 * body.length) return;
  for (const l of full) {
    // Trailing spaces would take word spacing too, past the right edge.
    for (let r = l.runs[l.runs.length - 1]; r && / +$/.test(r.text); r = l.runs[l.runs.length - 1]) {
      r.text = r.text.replace(/ +$/, "");
      if (!r.text) l.runs.pop();
      else break;
    }
    const n = l.runs.reduce((k, r) => k + (r.text.match(/ /g) || []).length, 0);
    const extra = l.w - measureLine(l);
    if (n > 0 && extra > 0.02 * Math.max(...l.runs.map((r) => r.size))) l.ws = round(extra / n, 3);
  }
}

export function mergeText(glyphs) {
  const lines = buildLines(glyphs);
  const blocks = buildBlocks(lines);
  const nodes = [];
  for (const b of blocks) {
    const node = {
      type: "text",
      seq: Math.min(...b.lines.map((l) => l.seq)),
      angle: round(b.angle, 1),
      anchor: b.align,
      lines: b.lines.map((l) => {
        const [x, y] = lineAnchor(l, b.align);
        return { x, y, w: l.end - l.start, runs: l.runs.map(({ font, ...r }) => ({ ...r, text: r.text })), _fonts: l.runs.map((r) => r.font) };
      }),
      effects: [...new Set(b.lines.flatMap((l) => l.effects))],
      clipped: b.lines.some((l) => l.clipped),
    };
    // Keep the source fonts aside (not serialized) for possible reuse at export.
    const srcFonts = new Map();
    for (const l of node.lines) {
      l._fonts.forEach((f, i) => f && srcFonts.set(l.runs[i].postscript, f));
      delete l._fonts;
    }
    Object.defineProperty(node, "srcFonts", { value: srcFonts, enumerable: false, writable: true });
    keepJustification(node);
    if (b.lines[0].marker) node.marker = true;
    if (!node.effects.length) delete node.effects;
    if (!node.clipped) delete node.clipped;
    node.original = { family: node.lines[0].runs[0].family, size: round(Math.max(...node.lines.flatMap((l) => l.runs.map((r) => r.size))), 2) };
    node.bbox = textBBox(node);
    nodes.push(node);
  }
  return nodes;
}
