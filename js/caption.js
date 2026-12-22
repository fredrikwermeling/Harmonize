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

// A paragraph should not end on a line with one short word ("(F)."): bring the last word of the line above
// down to keep it company, as long as that line keeps at least two words.
function avoidRunts(lines, wWidth, space) {
  for (let i = 1; i < lines.length; i++) {
    const L = lines[i], P = lines[i - 1];
    if (!L.last || P.last) continue;
    const words = L.items.filter((k) => k.pieces);
    const prevWords = P.items.filter((k) => k.pieces);
    if (words.length !== 1 || prevWords.length < 3) continue;
    const text = (k) => k.pieces.map((q) => q.text).join("");
    const isOp = (k) => /[=<>±≤≥×]$/.test(text(k));
    // Move P's last word (and the space before it) to the start of L; an operator ("=") keeps the
    // words on both sides with it ("r(18) = 0.93").
    do {
      const w = P.items.pop();
      let sp = null;
      while (P.items.length && P.items[P.items.length - 1].space) sp = P.items.pop();
      L.items.unshift(w, sp || { space: true, r: { ...w.pieces[0], bold: false, italic: false, shift: null } });
    } while (isOp(L.items[0]) && P.items.filter((k) => k.pieces).length >= 3);
    const measure = (items) => items.filter((k) => k.pieces).reduce((t, k) => t + wWidth(k), 0) + items.filter((k) => k.space).length * space;
    P.natural = measure(P.items);
    L.natural = measure(L.items);
  }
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
  // A line never starts with an operator: "=", "<" stay with the word before ("r(18) =" / "0.93").
  const opWord = (k) => k?.pieces && /^[=<>≤≥±×]$/.test(k.pieces.map((q) => q.text).join(""));
  for (let i = 2; i < tokens.length; i++) {
    if (!opWord(tokens[i])) continue;
    const a = tokens[i - 2], sa = tokens[i - 1];
    if (!a?.pieces || !sa?.space) continue;
    tokens.splice(i - 2, 3, { pieces: [...a.pieces, { ...sa.r, shift: null, text: " " }, ...tokens[i].pieces] });
    i -= 2;
  }
  const words = (list) => list.filter((k) => k.pieces);
  const wWidth = (k) => k.pieces.reduce((s, p) => s + adv(p), 0);
  const base = runs.find((r) => !r.shift) || runs[0];
  const space = adv(base, " ");
  const wrap = (limit) => {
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
      if (cur.length && curW + spaces + w > limit + 0.01) flush(false);
      if (cur.length && cur[cur.length - 1].space) curW += space;
      cur.push(k);
      curW += w;
    }
    flush(true);
    return lines;
  };
  // Choose among wraps up to 4 % narrower than the width (still justified to the full width): no paragraph
  // ending on one word ("(F)."), and no line with gaping word spaces. Only if no wrap avoids the lone word
  // is a word moved down from the line above.
  const runt = (ls) => ls.some((L, i) => L.last && i > 0 && !ls[i - 1].last && L.items.filter((k) => k.pieces).length === 1);
  const looseness = (ls) => Math.max(0, ...ls.filter((L) => !L.last).map((L) => {
    const n = L.items.reduce((t, k) => t + (k.space ? 1 : k.pieces.reduce((u, q) => u + (q.text.match(/ /g) || []).length, 0)), 0);
    return n ? (width - L.natural) / n : 0;
  }));
  // A paragraph's last line with only a scrap of text ("test (F).") looks unfinished too, if milder.
  const short = (ls) => ls.some((L, i) => L.last && i > 0 && !ls[i - 1].last && L.natural < 0.15 * width);
  const badness = (ls) => (runt(ls) ? 1e3 : 0) + (short(ls) ? 50 : 0) + looseness(ls);
  let lines = wrap(width);
  if (justify || runt(lines) || short(lines)) {
    for (let k = 1; k <= 8; k++) {
      const alt = wrap(width * (1 - 0.005 * k));
      if (badness(alt) < badness(lines) - 0.05) lines = alt;
    }
  }
  avoidRunts(lines, wWidth, space);
  // Paragraph starts: the line after a break.
  t.lines = lines.map((L, i) => {
    const pieces = [];
    for (const k of L.items) {
      if (k.space) pieces.push({ ...k.r, shift: null, text: " " });
      else pieces.push(...k.pieces);
    }
    // Word spacing stretches every space, the ones inside "a = b" too.
    const n = pieces.reduce((t, q) => t + (q.text.match(/ /g) || []).length, 0);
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
