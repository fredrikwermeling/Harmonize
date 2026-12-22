// Figure legend (caption) layout: rewrap the legend paragraph to a width, ragged or justified, keeping
// bold / italic / superscript / subscript runs. Used by the set_caption op and the legend editor.
import { charAdvance } from "./fonts.js";
import { textBBox } from "./text-merge.js";

const STYLE = ["family", "bold", "italic", "size", "color", "alpha", "shift", "postscript"];
const same = (a, b) => STYLE.every((k) => (a[k] ?? null) === (b[k] ?? null));
const adv = (r, text = r.text) => [...text].reduce((s, ch) => s + charAdvance(ch, r.bold, r.italic), 0) * r.size;

// The legend as one run list; "\n" in a run's text marks a paragraph break. Lines wrapped in the source
// are joined with a space, or with nothing after a hyphen ("post-" + "test").
export function captionRuns(t) {
  const out = [];
  t.lines.forEach((l, i) => {
    if (i > 0) {
      const prev = out[out.length - 1];
      if (l.para) out.push({ ...prev, shift: null, text: "\n" });
      else if (prev && !/[-\s]$/.test(prev.text)) out.push({ ...prev, shift: null, text: " " });
    }
    for (const r of l.runs) out.push({ ...r });
  });
  return mergeRuns(out);
}

export function mergeRuns(runs) {
  const out = [];
  for (const r of runs) {
    if (!r.text) continue;
    const last = out[out.length - 1];
    if (last && same(last, r)) last.text += r.text;
    else out.push({ ...r });
  }
  return out;
}

function lineGap(t) {
  const ys = t.lines.map((l) => l.y);
  const d = ys.slice(1).map((y, i) => y - ys[i]).filter((v) => v > 0).sort((a, b) => a - b);
  if (d.length) return d[Math.floor(d.length / 2)];
  return 1.2 * Math.max(...t.lines[0].runs.map((r) => r.size));
}

// Rewrap: left edge x (pt), width (pt), justify (all lines but the last of each paragraph).
export function layoutCaption(t, runs, { x, width, justify }) {
  const gap = lineGap(t);
  const y0 = t.lines[0].y;
  // Tokens: words (a list of styled pieces), spaces, and paragraph breaks.
  const tokens = [];
  let word = null;
  for (const r of runs) {
    for (const part of r.text.split(/(\n|[ \t]+)/)) {
      if (!part) continue;
      if (part === "\n") {
        word = null;
        tokens.push({ br: true });
      } else if (/^[ \t]+$/.test(part)) {
        word = null;
        tokens.push({ space: true, r });
      } else {
        if (!word) tokens.push((word = { pieces: [] }));
        word.pieces.push({ ...r, text: part });
      }
    }
  }
  const words = (list) => list.filter((k) => k.pieces);
  const wWidth = (k) => k.pieces.reduce((s, p) => s + adv(p), 0);
  const base = runs.find((r) => !r.shift) || runs[0];
  const space = adv(base, " ");
  const lines = [];
  let cur = [], curW = 0;
  const flush = (last) => {
    while (cur.length && cur[cur.length - 1].space) cur.pop();
    lines.push({ items: cur, natural: curW, last });
    cur = [];
    curW = 0;
  };
  for (const k of tokens) {
    if (k.br) {
      flush(true);
      lines[lines.length - 1].para = true;
      continue;
    }
    if (k.space) {
      if (cur.length) cur.push(k);
      continue;
    }
    const w = wWidth(k);
    const spaces = cur.length && cur[cur.length - 1].space ? space : 0;
    if (cur.length && curW + spaces + w > width + 0.01) flush(false);
    if (cur.length && cur[cur.length - 1].space) curW += space;
    cur.push(k);
    curW += w;
  }
  flush(true);
  // Paragraph starts: the line after a break.
  t.lines = lines.map((L, i) => {
    const pieces = [];
    for (const k of L.items) {
      if (k.space) pieces.push({ ...k.r, shift: null, text: " " });
      else pieces.push(...k.pieces);
    }
    const n = L.items.filter((k) => k.space).length;
    const line = { x, y: y0 + i * gap, runs: mergeRuns(pieces.length ? pieces : [{ ...base, text: " " }]) };
    if (i > 0 && lines[i - 1].para) line.para = true;
    if (justify && !L.last && n > 0 && words(L.items).length > 1) line.ws = (width - L.natural) / n;
    line.w = L.natural + (line.ws || 0) * n;
    return line;
  });
  t.anchor = "start";
  t.captionLayout = { width, justify: !!justify };
  t.bbox = textBBox(t);
  return t;
}
