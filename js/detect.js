// Structure detection: axis segments, graphs (axis frame + ticks + tick labels), legends,
// text roles, panels (regions anchored by a panel letter) and text converted to outlines.
import { boxUnion, boxContains, boxContainsPoint, boxCenter, boxW, boxH, median, hash, boxIntersect, boxArea, mm2pt } from "./geom.js";
import { nodeText, textBBox } from "./text-merge.js";
import { measureLine } from "./fonts.js";

export const ROLES = ["panel_letter", "axis_title", "tick_label", "legend", "annotation", "graph_title", "schematic"];
export const ROLE_LABELS = {
  panel_letter: "Panel letter",
  axis_title: "Axis title",
  tick_label: "Tick label",
  legend: "Legend / group label",
  annotation: "Annotation",
  graph_title: "Graph title",
  schematic: "Model / schematic text",
};
export const REVIEW_THRESHOLD = 0.6;

const NUMERIC = /^[-−–+]?(\d+([.,]\d+)?|[.,]\d+)(\s?[x×]\s?10\S*)?([eE][-+]?\d+)?\s?%?$/;
const ANNOT = /^(\*{1,4}|#{1,3}|ns|n\.s\.?|[pP]\s*[<=>≤≥]\s*[\d.,eE\-−×^ ]+|[nN]\s*=\s*\d+.*|[pP]\s*=\s*.+)$/;
// Statistics such as "r = 0.93", "R² = 0.8", "rs = -0.4" (subscripts are merged into the text).
const STAT = /^([rR][a-z]{0,3}|R2|R²|ρ|τ)\s*[=<>≈]\s*[-−]?[\d.]+/;
const isAnnot = (txt) => txt.split("\n").every((l) => ANNOT.test(l.trim()) || STAT.test(l.trim()));

// ---------- Segments ----------

function subpaths(d) {
  const out = [];
  let cur = null;
  d.forEach((c, i) => {
    if (c[0] === "M") {
      cur = { start: i, cmds: [c] };
      out.push(cur);
    } else if (cur) cur.cmds.push(c);
  });
  return out;
}

// Straight horizontal / vertical segments of every path (stroked lines and thin filled rects).
export function findSegments(objects) {
  const segs = [];
  for (const o of objects) {
    if (o.type !== "path") continue;
    if (o.stroke && o.stroke.alpha > 0) {
      for (const sp of subpaths(o.d)) {
        if (sp.cmds.some((c) => c[0] === "C")) continue;
        const pts = sp.cmds.filter((c) => c[0] !== "Z").map((c) => [c[1], c[2]]);
        const standalone = pts.length === 2;
        // A side of a closed shape (a bar, a box) is never a tick, even where it stands on the axis.
        // Prism draws bar outlines open, as "∩" (up, across, down) with the base on the axis: also a shape.
        const eq = (a, b) => Math.abs(a - b) < 0.05;
        const bar = pts.length === 4 && ((eq(pts[0][1], pts[3][1]) && eq(pts[1][1], pts[2][1]) && eq(pts[0][0], pts[1][0]) && eq(pts[2][0], pts[3][0])) ||
          (eq(pts[0][0], pts[3][0]) && eq(pts[1][0], pts[2][0]) && eq(pts[0][1], pts[1][1]) && eq(pts[2][1], pts[3][1])));
        const closed = bar || (pts.length >= 4 && (sp.cmds.some((c) => c[0] === "Z") || Math.hypot(pts[0][0] - pts.at(-1)[0], pts[0][1] - pts.at(-1)[1]) < 0.05));
        for (let i = 1; i < pts.length; i++) {
          const [x1, y1] = pts[i - 1], [x2, y2] = pts[i];
          const dx = Math.abs(x2 - x1), dy = Math.abs(y2 - y1);
          const len = Math.hypot(dx, dy);
          if (len < 0.3) continue;
          const orient = dy < 0.02 * len + 0.05 ? "h" : dx < 0.02 * len + 0.05 ? "v" : null;
          if (!orient) continue;
          segs.push({ obj: o.id, kind: "stroke", standalone, closed, cmd: sp.start, orient, x1: Math.min(x1, x2), x2: Math.max(x1, x2), y1: Math.min(y1, y2), y2: Math.max(y1, y2), len, width: o.stroke.width, color: o.stroke.color });
        }
      }
    } else if (o.fill && !o.stroke) {
      const sps = subpaths(o.d);
      if (sps.length !== 1) continue;
      const pts = sps[0].cmds.filter((c) => c[0] !== "Z");
      if (pts.some((c) => c[0] === "C") || pts.length < 4 || pts.length > 5) continue;
      const [x0, y0, x1, y1] = o.bbox;
      const w = x1 - x0, h = y1 - y0;
      if (Math.min(w, h) > 1.2 || Math.max(w, h) < 3 * Math.min(w, h)) continue;
      if (w >= h) segs.push({ obj: o.id, kind: "rect", standalone: true, cmd: 0, orient: "h", x1: x0, x2: x1, y1: (y0 + y1) / 2, y2: (y0 + y1) / 2, len: w, width: h, color: o.fill.color });
      else segs.push({ obj: o.id, kind: "rect", standalone: true, cmd: 0, orient: "v", x1: (x0 + x1) / 2, x2: (x0 + x1) / 2, y1: y0, y2: y1, len: h, width: w, color: o.fill.color });
    }
  }
  return segs;
}

// ---------- Graphs ----------

const MIN_AXIS = 18; // pt (~6 mm)
const MAX_TICK = 14; // pt (~5 mm)

export function detectGraphs(fig, texts) {
  const segs = findSegments(fig.objects);
  const hs = segs.filter((s) => s.orient === "h" && s.len >= MIN_AXIS);
  const vs = segs.filter((s) => s.orient === "v" && s.len >= MIN_AXIS);
  const shortH = segs.filter((s) => s.orient === "h" && s.len <= MAX_TICK && !s.closed);
  const shortV = segs.filter((s) => s.orient === "v" && s.len <= MAX_TICK && !s.closed);
  const numeric = texts.filter((t) => NUMERIC.test(nodeText(t).trim()) && t.angle === 0);

  const cands = [];
  for (const v of vs) {
    for (const h of hs) {
      const dx = h.x1 - v.x1; // x-axis start relative to y-axis
      const dy = h.y1 - v.y2; // x-axis relative to y-axis bottom
      if (dx < -6 || dx > 14 || dy < -6 || dy > 14) continue;
      if (h.x2 - v.x1 < MIN_AXIS) continue;
      const yTicks = shortH.filter((s) => (Math.abs(s.x2 - v.x1) < 1 || Math.abs(s.x1 - v.x1) < 1) && s.y1 >= v.y1 - 1 && s.y1 <= v.y2 + 1 && s.obj !== h.obj);
      const xTicks = shortV.filter((s) => (Math.abs(s.y1 - h.y1) < 1 || Math.abs(s.y2 - h.y1) < 1) && s.x1 >= h.x1 - 1 && s.x1 <= h.x2 + 1 && s.obj !== v.obj);
      const yLabels = numeric.filter((t) => t.bbox[2] <= v.x1 + 1 && t.bbox[2] >= v.x1 - 30 && boxCenter(t.bbox)[1] >= v.y1 - 6 && boxCenter(t.bbox)[1] <= v.y2 + 6);
      const xLabels = numeric.filter((t) => t.bbox[1] >= h.y1 - 1 && t.bbox[1] <= h.y1 + 22 && boxCenter(t.bbox)[0] >= h.x1 - 6 && boxCenter(t.bbox)[0] <= h.x2 + 6);
      const score = yTicks.length + xTicks.length + 0.5 * (yLabels.length + xLabels.length) - (Math.abs(dx) + Math.abs(dy)) / 20;
      if (yTicks.length + xTicks.length + yLabels.length + xLabels.length < 2) continue;
      cands.push({ v, h, yTicks, xTicks, score });
    }
  }
  cands.sort((a, b) => b.score - a.score);
  const usedSeg = new Set();
  const graphs = [];
  for (const c of cands) {
    if (usedSeg.has(c.v) || usedSeg.has(c.h)) continue;
    const box = [c.v.x1, c.v.y1, c.h.x2, c.h.y1];
    if (graphs.some((g) => boxIntersect(g.axisBox, box) && boxArea(boxIntersect(g.axisBox, box)) > 0.3 * boxArea(box))) continue;
    usedSeg.add(c.v);
    usedSeg.add(c.h);
    const dedupe = (ticks, key) => {
      const out = [];
      for (const t of ticks.sort((a, b) => a[key] - b[key])) if (!out.some((o) => Math.abs(o[key] - t[key]) < 0.5)) out.push(t);
      return out;
    };
    // A line that touches an axis but points the other way from the real ticks, drawn thinner/thicker or in
    // another colour than the axis, is data (e.g. an error bar ending on the x axis), not a tick.
    const realTicks = (ticks, isOut, axis) => {
      const nOut = ticks.filter(isOut).length;
      if (nOut === 0 || nOut === ticks.length) return ticks;
      const majOut = nOut >= ticks.length / 2;
      return ticks.filter((t) => isOut(t) === majOut || (Math.abs(t.width - axis.width) <= 0.1 && t.color === axis.color));
    };
    const rawY = realTicks(c.yTicks, (t) => t.x1 < c.v.x1 - 0.2, c.v);
    const rawX = realTicks(c.xTicks, (t) => t.y2 > c.h.y1 + 0.2, c.h);
    const yTicks = dedupe(rawY, "y1").filter((t) => !usedSeg.has(t));
    const xTicks = dedupe(rawX, "x1").filter((t) => !usedSeg.has(t));
    yTicks.forEach((t) => usedSeg.add(t));
    xTicks.forEach((t) => usedSeg.add(t));
    const outY = yTicks.filter((t) => t.x1 < c.v.x1 - 0.2).length;
    const outX = xTicks.filter((t) => t.y2 > c.h.y1 + 0.2).length;
    // Minor ticks (log axes): on one axis, ticks clearly shorter than its longest ones. The tick length is the major one.
    const minorOf = (ticks) => {
      const max = Math.max(0, ...ticks.map((t) => t.len));
      return new Set(ticks.filter((t) => t.len < 0.75 * max && ticks.some((u) => u.len >= 0.95 * max)).map((t) => t));
    };
    const minorX = minorOf(xTicks), minorY = minorOf(yTicks);
    const tickLens = [...yTicks.filter((t) => !minorY.has(t)), ...xTicks.filter((t) => !minorX.has(t))].map((t) => t.len);
    graphs.push({
      axisBox: box,
      xAxis: { obj: c.h.obj, cmd: c.h.cmd, y: c.h.y1, x0: c.h.x1, x1: c.h.x2, width: c.h.width },
      yAxis: { obj: c.v.obj, cmd: c.v.cmd, x: c.v.x1, y0: c.v.y1, y1: c.v.y2, width: c.v.width },
      ticks: {
        x: xTicks.map((t) => ({ obj: t.obj, cmd: t.cmd, kind: t.kind, standalone: t.standalone, at: t.x1, out: t.y2 > c.h.y1 + 0.2, len: t.len, ...(minorX.has(t) ? { minor: true } : {}) })),
        y: yTicks.map((t) => ({ obj: t.obj, cmd: t.cmd, kind: t.kind, standalone: t.standalone, at: t.y1, out: t.x1 < c.v.x1 - 0.2, len: t.len, ...(minorY.has(t) ? { minor: true } : {}) })),
        length: tickLens.length ? median(tickLens) : 0,
        dir: outX + outY >= (xTicks.length + yTicks.length) / 2 ? "out" : "in",
      },
    });
  }
  // Stable IDs and reading order.
  graphs.sort((a, b) => (Math.abs(a.axisBox[1] - b.axisBox[1]) > 20 ? a.axisBox[1] - b.axisBox[1] : a.axisBox[0] - b.axisBox[0]));
  // IDs come from the axis objects' IDs, so they survive resizing and re-detection.
  graphs.forEach((g, i) => {
    g.id = "g" + hash(`${g.xAxis.obj}|${g.xAxis.cmd}|${g.yAxis.obj}|${g.yAxis.cmd}`).slice(0, 5);
    g.index = i + 1;
  });
  return { graphs, segments: segs };
}

// ---------- Legends and swatches ----------

function findMarker(t, objects, size) {
  const tb = t.bbox;
  const cy = (tb[1] + tb[3]) / 2;
  let best = null;
  for (const o of objects) {
    if (o.type !== "path" && !o.marker) continue;
    const b = o.bbox;
    const w = b[2] - b[0], h = b[3] - b[1];
    if (w > 3.5 * size || h > 1.6 * size) continue;
    if (w < 0.8 && h < 0.8) continue;
    const ocy = (b[1] + b[3]) / 2;
    if (Math.abs(ocy - cy) > 0.45 * size) continue;
    const gap = tb[0] - b[2];
    if (gap < -0.2 || gap > 1.6 * size) continue;
    const color = o.marker ? o.lines[0].runs[0].color : o.fill && o.fill.alpha > 0 && !/^#f{6}$/i.test(o.fill.color) ? o.fill.color : o.stroke ? o.stroke.color : o.fill?.color;
    if (!best || gap < best.gap) best = { obj: o.id, gap, color };
  }
  return best;
}

// Split multi-line blocks whose lines each have their own marker (legend entries).
export function splitLegendBlocks(fig) {
  const out = [];
  for (const o of fig.objects) {
    if (o.type !== "text" || o.lines.length < 2 || o.angle !== 0) {
      out.push(o);
      continue;
    }
    const parts = o.lines.map((l) => ({ ...o, lines: [l], anchor: o.anchor }));
    parts.forEach((p) => (p.bbox = textBBox(p)));
    const size = Math.max(...o.lines[0].runs.map((r) => r.size));
    const marked = parts.filter((p) => findMarker(p, fig.objects, size));
    if (marked.length >= 2 && marked.length === parts.length) {
      parts.forEach((p, i) => {
        p.id = `${o.id}_${i + 1}`;
        Object.defineProperty(p, "srcFonts", { value: o.srcFonts, enumerable: false, writable: true });
        out.push(p);
      });
    } else out.push(o);
  }
  fig.objects = out;
}

// ---------- Outlined text ----------

export function detectOutlines(fig) {
  const found = [];
  const texts = fig.objects.filter((o) => o.type === "text");
  const candidates = fig.objects.filter((o) => o.type === "path" && o.fill && !o.stroke && o.d.some((c) => c[0] === "C"));
  const isTextLike = (b) => texts.some((t) => boxIntersect(t.bbox, b));
  // Single compound path containing several glyph-like subpaths in a row.
  for (const o of candidates) {
    const sps = subpaths(o.d);
    if (sps.length < 3) continue;
    const h = boxH(o.bbox), w = boxW(o.bbox);
    if (h < 2 || h > 30 || w < 1.5 * h) continue;
    const boxes = sps.map((sp) => {
      const xs = sp.cmds.flatMap((c) => c.filter((_, i) => i % 2 === 1)), ys = sp.cmds.flatMap((c) => c.filter((_, i) => i > 0 && i % 2 === 0));
      return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    });
    const sizes = boxes.map((b) => Math.round(boxW(b) * 4) + "x" + Math.round(boxH(b) * 4));
    if (new Set(sizes).size <= 1) continue; // identical shapes: markers, not glyphs
    if (!isTextLike(o.bbox)) found.push({ objs: [o.id], bbox: o.bbox });
  }
  // Rows of separate glyph-like paths.
  const small = candidates.filter((o) => boxH(o.bbox) >= 2 && boxH(o.bbox) <= 20 && boxW(o.bbox) <= 2 * boxH(o.bbox) && !found.some((f) => f.objs.includes(o.id)));
  small.sort((a, b) => a.bbox[3] - b.bbox[3] || a.bbox[0] - b.bbox[0]);
  const used = new Set();
  for (const s of small) {
    if (used.has(s)) continue;
    const row = [s];
    for (;;) {
      const last = row[row.length - 1];
      const h = boxH(last.bbox);
      const next = small.find((o) => !used.has(o) && !row.includes(o) && Math.abs(o.bbox[3] - last.bbox[3]) < 0.25 * h + 0.3 && o.bbox[0] >= last.bbox[0] && o.bbox[0] - last.bbox[2] < 0.6 * h);
      if (!next) break;
      row.push(next);
    }
    if (row.length >= 3) {
      const shapes = new Set(row.map((o) => Math.round(boxW(o.bbox) * 4) + "x" + Math.round(boxH(o.bbox) * 4)));
      if (shapes.size >= 2) {
        row.forEach((o) => used.add(o));
        found.push({ objs: row.map((o) => o.id), bbox: row.reduce((b, o) => boxUnion(b, o.bbox), null) });
      }
    }
  }
  return found;
}

// ---------- Text roles ----------

function setRole(t, role, conf, extra = {}) {
  if (t.roleOverride) return;
  if (!t.role || conf > (t.roleConfidence || 0)) {
    t.role = role;
    t.roleConfidence = Math.round(conf * 100) / 100;
    Object.assign(t, extra);
  }
}

export function setAnchor(t, anchor) {
  if (t.anchor === anchor) return;
  const rad = (t.angle * Math.PI) / 180;
  const u = [Math.cos(rad), Math.sin(rad)];
  const pos = { start: 0, middle: 0.5, end: 1 };
  for (const l of t.lines) {
    const w = l.w ?? measureLine(l);
    const delta = (pos[anchor] - pos[t.anchor]) * w;
    l.x += u[0] * delta;
    l.y += u[1] * delta;
  }
  t.anchor = anchor;
}

export function assignRoles(fig, graphs) {
  // Marker glyphs are swatches: they follow their label into the legend group.
  for (const m of fig.objects) if (m.marker) setRole(m, "legend", 0.8, {});
  const texts = fig.objects.filter((o) => o.type === "text" && !o.marker);
  const sizes = texts.map((t) => maxSize(t));
  const medSize = median(sizes) || 7;
  for (const t of texts) {
    if (!t.roleOverride) {
      delete t.role;
      delete t.roleConfidence;
    }
    delete t.graph;
    delete t.axis;
  }
  const labelColors = [];
  const insideGraph = (b) => graphs.some((g) => boxContains(g.axisBox, b, 1));

  // Panel letters first, so a bold letter near an axis is not taken for an axis label.
  for (const t of texts) {
    const txt = nodeText(t).trim();
    if (!/^[A-Za-z]$/.test(txt) || t.angle !== 0 || insideGraph(t.bbox)) continue;
    const s = maxSize(t);
    const bold = t.lines[0].runs.every((r) => r.bold);
    let conf = 0.45 + (bold ? 0.25 : 0) + (s >= medSize * 1.05 ? 0.2 : s >= medSize ? 0.1 : 0);
    // Something lies below or to the right of the letter (it anchors a region).
    const anchors = fig.objects.some((o) => o !== t && o.bbox[1] >= t.bbox[1] - 2 && o.bbox[0] >= t.bbox[0] - 2 && o.bbox[0] - t.bbox[2] < 80 && o.bbox[1] - t.bbox[3] < 60);
    if (anchors) conf += 0.1;
    if (conf >= 0.75) setRole(t, "panel_letter", Math.min(conf, 0.98));
  }

  for (const g of graphs) {
    const [x0, y0, x1, y1] = g.axisBox;
    const tl = g.ticks.length || 3;
    g.members = { axes: [], data: [], tickLabels: [], axisTitles: [], legend: [], annotations: [], title: [] };
    for (const t of texts) {
      if (t.role === "panel_letter") continue;
      const s = maxSize(t);
      const b = t.bbox;
      const [cx, cy] = boxCenter(b);
      const txt = nodeText(t).trim();
      const horizontal = t.angle === 0;
      const vertical = Math.abs(Math.abs(t.angle) - 90) < 2;
      const numeric = NUMERIC.test(txt);
      // y tick labels: right edge just left of the y axis, vertically within the axis.
      if (horizontal && b[2] <= g.yAxis.x + 1.5 && b[2] >= g.yAxis.x - tl - 1.2 * s - 8 && cy >= y0 - s && cy <= y1 + s) {
        const near = g.ticks.y.some((k) => Math.abs(k.at - (cy + 0.0 * s)) < 0.8 * s) ? 0.2 : 0;
        setRole(t, "tick_label", (numeric ? 0.75 : 0.55) + near, { graph: g.id, axis: "y" });
        continue;
      }
      // x tick labels: just below the x axis (horizontal or rotated).
      // Text with a row of other text between it and the axis is a title, however close it sits.
      const rowAbove = () => texts.some((u) => u !== t && u.role !== "panel_letter" && u.bbox[1] >= g.xAxis.y - 1 && u.bbox[3] <= b[1] + 0.5 && u.bbox[0] >= x0 - 2 * s && u.bbox[2] <= x1 + 2 * s);
      if (b[1] >= g.xAxis.y - 1 && b[1] <= g.xAxis.y + tl + 0.6 * s + 6 && cx >= x0 - 2 * s && cx <= x1 + 2 * s && (horizontal || Math.abs(t.angle) <= 90) && txt.length <= 40 && !rowAbove()) {
        const near = g.ticks.x.some((k) => Math.abs(k.at - cx) < 0.6 * s + boxW(b) / 2 && horizontal) ? 0.15 : 0;
        setRole(t, "tick_label", (numeric ? 0.8 : 0.65) + near, { graph: g.id, axis: "x" });
        continue;
      }
      // y axis title: rotated, left of tick labels, centered on the axis.
      if (vertical && b[2] <= g.yAxis.x && b[2] >= g.yAxis.x - tl - 60 && cy >= y0 - 0.3 * (y1 - y0) && cy <= y1 + 0.3 * (y1 - y0)) {
        setRole(t, "axis_title", 0.85, { graph: g.id, axis: "y" });
        continue;
      }
      // x axis title: horizontal, below x tick labels, near the axis center.
      if (horizontal && b[1] > g.xAxis.y + 2 && b[1] <= g.xAxis.y + tl + 2.8 * s + 14 && cx >= x0 - 0.2 * (x1 - x0) && cx <= x1 + 0.2 * (x1 - x0) && !numeric) {
        setRole(t, "axis_title", Math.abs(cx - (x0 + x1) / 2) < 0.25 * (x1 - x0) ? 0.8 : 0.6, { graph: g.id, axis: "x" });
        continue;
      }
      // Legend entries: marker immediately to the left, inside or right/top of the graph.
      const marker = horizontal && !isAnnot(txt) && findMarker(t, fig.objects, s);
      if (marker && cx >= x0 - 10 && cx <= x1 + 120 && cy >= y0 - 40 && cy <= y1 + 10 && nearestGraph(graphs, cx, cy) === g) {
        setRole(t, "legend", 0.8, { graph: g.id, swatch: marker.obj });
        labelColors.push({ label: txt, color: marker.color, objs: [marker.obj], text: t.id, graph: g.id });
        continue;
      }
      // Annotations inside or just above the axis box.
      if (cx >= x0 - 2 && cx <= x1 + 2 && cy >= y0 - 3 * s && cy <= y1) {
        if (isAnnot(txt)) setRole(t, "annotation", 0.9, { graph: g.id });
        else if (horizontal && b[3] <= y0 + 0.3 * s && b[3] >= y0 - 3 * s && Math.abs(cx - (x0 + x1) / 2) < 0.2 * (x1 - x0)) setRole(t, "graph_title", 0.75, { graph: g.id });
        else setRole(t, "annotation", 0.5, { graph: g.id });
        continue;
      }
      // Graph title: centered above the axis box.
      // Not when a panel letter sits between them: the text then belongs to the panel above.
      const letterBetween = texts.some((u) => u.role === "panel_letter" && u.bbox[1] >= b[3] - 1 && u.bbox[3] <= y0 + 1 && u.bbox[0] >= x0 - 60 && u.bbox[0] <= x1);
      if (horizontal && !letterBetween && b[3] <= y0 && b[3] >= y0 - 4 * s - 6 && Math.abs(cx - (x0 + x1) / 2) < 0.25 * (x1 - x0)) {
        setRole(t, "graph_title", 0.7, { graph: g.id });
      }
    }
  }

  // Bars above categorical tick labels give the color of group labels.
  for (const g of graphs) {
    const cat = texts.filter((t) => t.graph === g.id && t.role === "tick_label" && t.axis === "x" && !NUMERIC.test(nodeText(t).trim()));
    for (const t of cat) {
      const cx = boxCenter(t.bbox)[0];
      const bars = fig.objects.filter((o) => o.type === "path" && o.fill && o.fill.alpha > 0 && boxW(o.bbox) > 3 && boxH(o.bbox) > 2 && boxW(o.bbox) < 0.6 * boxW(g.axisBox) &&
        o.bbox[0] <= cx && o.bbox[2] >= cx && o.bbox[3] <= g.xAxis.y + 1 && o.bbox[3] >= g.xAxis.y - 2 && o.bbox[1] >= g.axisBox[1] - 2);
      if (bars.length) {
        const bar = bars.sort((a, b) => boxArea(b.bbox) - boxArea(a.bbox))[0];
        labelColors.push({ label: nodeText(t).trim(), color: bar.fill.color, objs: [bar.id], text: t.id, graph: g.id, via: "bar" });
      }
    }
  }

  // Remaining text: weak panel letters, annotations, legends without graphs, schematic text.
  for (const t of texts) {
    if (t.role && t.roleConfidence >= 0.6) continue;
    const txt = nodeText(t).trim();
    const s = maxSize(t);
    if (/^[A-Za-z]$/.test(txt) && t.angle === 0 && !insideGraph(t.bbox) && !t.graph) {
      setRole(t, "panel_letter", 0.5);
      continue;
    }
    if (isAnnot(txt)) {
      setRole(t, "annotation", 0.7);
      continue;
    }
    // Outside graphs, a swatch must stand alone (an arrowhead touching its line is not one).
    const marker = t.angle === 0 && findMarker(t, fig.objects, s);
    const mb = marker && fig.objects.find((x) => x.id === marker.obj).bbox;
    const near = mb && [mb[0] - 0.3, mb[1] - 0.3, mb[2] + 0.3, mb[3] + 0.3];
    const standalone = marker && !fig.objects.some((o) => o.type === "path" && o.id !== marker.obj && boxIntersect(o.bbox, near) && !boxContains(o.bbox, t.bbox, 1));
    if (standalone) {
      setRole(t, "legend", 0.7, { swatch: marker.obj });
      labelColors.push({ label: txt, color: marker.color, objs: [marker.obj], text: t.id });
      continue;
    }
    const inShape = fig.objects.some((o) => o.type === "path" && (o.fill || o.stroke) && o.d.some((c) => c[0] === "Z" || c[0] === "C") && boxContains(o.bbox, t.bbox, 1) && boxArea(o.bbox) < 0.25 * fig.page.w * fig.page.h);
    if (!t.graph) setRole(t, "schematic", inShape ? 0.85 : 0.6);
    else if (!t.role) setRole(t, "annotation", 0.4);
  }
  for (const t of texts) {
    if (t.roleOverride) {
      t.role = t.roleOverride;
      t.roleConfidence = 1;
    }
    t.needsReview = (t.roleConfidence || 0) < REVIEW_THRESHOLD;
  }
  return labelColors;
}

// Graph whose axis box is closest to a point (0 inside).
function nearestGraph(graphs, x, y) {
  let best = null, bd = Infinity;
  for (const g of graphs) {
    const [x0, y0, x1, y1] = g.axisBox;
    const d = Math.hypot(Math.max(x0 - x, 0, x - x1), Math.max(y0 - y, 0, y - y1));
    if (d < bd) (bd = d), (best = g);
  }
  return best;
}

export function maxSize(t) {
  return Math.max(...t.lines.flatMap((l) => l.runs.map((r) => r.size)));
}

// ---------- Graph members ----------

export function assignGraphMembers(fig, graphs, segments) {
  const tickObjs = new Set();
  for (const g of graphs) {
    const axes = new Set([g.xAxis.obj, g.yAxis.obj, ...g.ticks.x.map((t) => t.obj), ...g.ticks.y.map((t) => t.obj)]);
    axes.forEach((id) => tickObjs.add(id));
    g.members.axes = [...axes];
  }
  for (const g of graphs) {
    const box = g.axisBox;
    const grow = [box[0] - 2, box[1] - 2, box[2] + 2, box[3] + 2];
    for (const o of fig.objects) {
      if (o.type === "text") {
        if (o.graph !== g.id) continue;
        const key = { tick_label: "tickLabels", axis_title: "axisTitles", legend: "legend", annotation: "annotations", graph_title: "title" }[o.role];
        if (key) g.members[key].push(o.id);
        continue;
      }
      if (tickObjs.has(o.id)) continue;
      // Paths and images inside the axis box are data; small marks above it (brackets) too.
      if (boxContains(grow, o.bbox, 0.5)) {
        g.members.data.push(o.id);
        o.graph = g.id;
      } else if (o.type === "path" && boxContains([box[0], box[1] - 30, box[2], box[3]], o.bbox, 1) && boxH(o.bbox) < 15) {
        g.members.annotations.push(o.id);
        o.graph = g.id;
      }
    }
    for (const id of [...g.members.legend]) {
      const t = fig.objects.find((o) => o.id === id);
      if (t?.swatch && !g.members.data.includes(t.swatch)) g.members.legend.push(t.swatch);
    }
    for (const id of g.members.axes) {
      const o = fig.objects.find((x) => x.id === id);
      if (o) o.graph = g.id;
    }
    const all = Object.values(g.members).flat();
    g.bbox = all.reduce((b, id) => boxUnion(b, fig.objects.find((o) => o.id === id)?.bbox), null) || box;
  }
  void segments;
}

// ---------- Panels ----------

// The figure legend pasted under the panels ("Figure 1. …"): a wide paragraph, not part of any panel.
const CAPTION_START = /^\s*(supplementary\s+|extended\s+data\s+)?(figure|fig\.?)\s*S?\d+/i;
export function isCaption(fig, o) {
  if (o.type !== "text") return false;
  const w = boxW(o.bbox), h = boxH(o.bbox);
  if (w < 0.5 * fig.page.w) return false;
  return CAPTION_START.test(nodeText(o)) || h > 0.15 * fig.page.h;
}

export function detectPanels(fig, graphs) {
  const letters = fig.objects.filter((o) => o.type === "text" && o.role === "panel_letter");
  const rowTol = 15;
  const rowOf = (l) => {
    const ys = letters.map((x) => x.bbox[1]).sort((a, b) => a - b);
    let rep = ys[0];
    for (const y of ys) {
      if (y - rep > rowTol && y <= l.bbox[1] + 0.01) rep = y;
    }
    return rep;
  };
  const panels = letters.map((l) => ({ letter: nodeText(l).trim().toUpperCase(), raw: nodeText(l).trim(), textId: l.id, row: rowOf(l), members: [l.id] }));
  panels.sort((a, b) => a.row - b.row || fig.objects.find((o) => o.id === a.textId).bbox[0] - fig.objects.find((o) => o.id === b.textId).bbox[0]);
  const letterBox = (p) => fig.objects.find((o) => o.id === p.textId).bbox;

  const owner = (cx, cy) => {
    const cands = panels.filter((p) => {
      const b = letterBox(p);
      return b[0] - 6 <= cx && b[1] - 6 <= cy;
    });
    if (!cands.length) {
      // Fall back to the nearest letter.
      let best = null, bd = Infinity;
      for (const p of panels) {
        const b = letterBox(p);
        const d = Math.hypot(b[0] - cx, b[1] - cy);
        if (d < bd) (bd = d), (best = p);
      }
      return best;
    }
    const maxRow = Math.max(...cands.map((p) => p.row));
    return cands.filter((p) => p.row === maxRow).sort((a, b) => letterBox(b)[0] - letterBox(a)[0])[0];
  };

  if (panels.length) {
    const graphOwner = new Map();
    for (const g of graphs) {
      const p = owner(...boxCenter(g.axisBox));
      g.panel = p?.letter;
      graphOwner.set(g.id, p);
    }
    for (const o of fig.objects) {
      if (o.role === "panel_letter") continue;
      if (isCaption(fig, o)) {
        o.caption = true; // the figure legend belongs to no panel
        continue;
      }
      const p = o.graph ? graphOwner.get(o.graph) : owner(...boxCenter(o.bbox));
      if (p) {
        p.members.push(o.id);
        o.panel = p.letter;
      }
    }
  }
  for (const p of panels) {
    p.id = "panel_" + p.letter;
    p.bbox = p.members.reduce((b, id) => boxUnion(b, fig.objects.find((o) => o.id === id)?.bbox), null);
    const content = p.members.filter((id) => id !== p.textId).reduce((b, id) => boxUnion(b, fig.objects.find((o) => o.id === id)?.bbox), null);
    p.contentBox = content || p.bbox;
  }
  return panels;
}

// ---------- Orchestration ----------

export function analyzeFigure(fig) {
  splitLegendBlocks(fig);
  for (const o of fig.objects) {
    delete o.graph;
    delete o.panel;
  }
  const texts = fig.objects.filter((o) => o.type === "text");
  const { graphs, segments } = detectGraphs(fig, texts);
  const labelColors = assignRoles(fig, graphs);
  assignGraphMembers(fig, graphs, segments);
  const panels = detectPanels(fig, graphs);
  graphs.forEach((g) => (g.name = `${g.panel ? "Panel " + g.panel + " / " : ""}Graph ${g.index}`));
  fig.graphs = graphs;
  fig.panels = panels;
  fig.labelColors = labelColors.map((lc) => ({ ...lc, panel: fig.objects.find((o) => o.id === lc.text)?.panel }));
  fig.outlines = detectOutlines(fig);
  fig.images = fig.objects.filter((o) => o.type === "image").map((o) => imageInfo(fig, o));
  return fig;
}

export function imageInfo(fig, o) {
  const m = o.matrix;
  const wPt = Math.hypot(m[0], m[1]), hPt = Math.hypot(m[2], m[3]);
  const ppi = Math.min(o.pxW / (wPt / 72), o.pxH / (hPt / 72));
  return { id: o.id, wMM: wPt / mm2pt(1), hMM: hPt / mm2pt(1), pxW: o.pxW, pxH: o.pxH, ppi: Math.round(ppi), panel: o.panel, effects: o.effects || [] };
}
