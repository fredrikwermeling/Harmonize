// Deterministic operations. Auto-fixes, accepted suggestions and AI change lists all go
// through applyOp, so every change is reproducible from the project file.
import { mm2pt, boxCenter, boxW, boxH, emptyBox, boxAdd, round } from "./geom.js";
import { measureLine } from "./fonts.js";
import { textBBox, nodeText } from "./text-merge.js";
import { setAnchor, maxSize } from "./detect.js";
import { refreshBBox, contentBBox } from "./figure.js";
import { SYMBOL_FONT } from "./fonts.js";
import { captionRuns, layoutCaption } from "./caption.js";

// Where a text keeps its position when its size changes.
const ROLE_ANCHOR = {
  panel_letter: { h: "start", v: "top" },
  axis_title: { h: "middle", v: "baseline" },
  tick_label: { h: null, v: null }, // depends on axis
  legend: { h: "start", v: "middle" },
  annotation: { h: "middle", v: "baseline" },
  graph_title: { h: "middle", v: "baseline" },
  schematic: { h: null, v: "middle" },
};
const CAP = 0.716; // Arial cap height / em

function anchorFor(t) {
  if (t.role === "tick_label") return t.axis === "y" ? { h: "end", v: "middle" } : { h: "middle", v: "top" };
  if (t.role === "axis_title" && t.axis === "x") return { h: "middle", v: "top" };
  return ROLE_ANCHOR[t.role] || { h: null, v: "baseline" };
}

function normal(t) {
  const rad = (t.angle * Math.PI) / 180;
  return [-Math.sin(rad), Math.cos(rad)];
}

// Change the size of a text while keeping its role anchor point in place.
export function resizeText(t, newSize) {
  const old = maxSize(t);
  if (!(newSize > 0) || Math.abs(old - newSize) < 0.01) return false;
  const a = anchorFor(t);
  if (a.h) setAnchor(t, a.h);
  const k = newSize / old;
  const n = normal(t);
  const vShift = a.v === "top" ? CAP * (old - newSize) : a.v === "middle" ? (CAP / 2) * (old - newSize) : 0;
  const first = t.lines[0];
  const fx = first.x, fy = first.y;
  for (const l of t.lines) {
    // Line spacing scales with the size, measured from the first line.
    l.x = fx + (l.x - fx) * k;
    l.y = fy + (l.y - fy) * k;
    l.x -= n[0] * vShift;
    l.y -= n[1] * vShift;
    for (const r of l.runs) r.size = round(r.size * k, 3);
  }
  for (const l of t.lines) l.w = measureLine(l);
  t.bbox = textBBox(t);
  return true;
}

export function restyleText(t, { family, bold, italic, color, uppercase }) {
  let changed = false;
  for (const l of t.lines) {
    for (const r of l.runs) {
      if (family && r.family !== family && !SYMBOL_FONT.test(r.family)) {
        r.family = family;
        changed = true;
      }
      if (bold !== undefined && bold !== null && r.bold !== bold) {
        r.bold = bold;
        changed = true;
      }
      if (italic !== undefined && italic !== null && r.italic !== italic) {
        r.italic = italic;
        changed = true;
      }
      if (color && r.color !== color) {
        r.color = color;
        changed = true;
      }
      if (uppercase && r.text !== r.text.toUpperCase()) {
        r.text = r.text.toUpperCase();
        changed = true;
      }
    }
  }
  if (changed) {
    for (const l of t.lines) l.w = measureLine(l);
    t.bbox = textBBox(t);
  }
  return changed;
}

// ---------- geometry transforms ----------

function mapPath(o, fn) {
  for (const c of o.d) for (let i = 1; i < c.length; i += 2) [c[i], c[i + 1]] = fn(c[i], c[i + 1]);
  refreshBBox(o);
}

function mapObject(o, fn, scale = 1) {
  if (o.type === "path") {
    mapPath(o, fn);
    if (o.stroke && scale !== 1) {
      o.stroke.width *= scale;
      if (o.stroke.dash) o.stroke.dash = o.stroke.dash.map((v) => v * scale);
    }
  } else if (o.type === "image") {
    const m = o.matrix;
    const [x0, y0] = fn(m[4], m[5]);
    const [x1, y1] = fn(m[4] + m[0], m[5] + m[1]);
    const [x2, y2] = fn(m[4] + m[2], m[5] + m[3]);
    o.matrix = [x1 - x0, y1 - y0, x2 - x0, y2 - y0, x0, y0];
    const b = emptyBox();
    for (const [x, y] of [[0, 0], [1, 0], [0, 1], [1, 1]]) boxAdd(b, o.matrix[0] * x + o.matrix[2] * y + o.matrix[4], o.matrix[1] * x + o.matrix[3] * y + o.matrix[5]);
    o.bbox = b;
  } else if (o.type === "text") {
    for (const l of o.lines) {
      [l.x, l.y] = fn(l.x, l.y);
      if (scale !== 1) {
        for (const r of l.runs) r.size = round(r.size * scale, 3);
        if (l.ws) l.ws = round(l.ws * scale, 3); // justified lines keep their width in proportion
        l.w = measureLine(l);
      }
    }
    o.bbox = textBBox(o);
  }
}

export function translateObject(o, dx, dy) {
  mapObject(o, (x, y) => [x + dx, y + dy]);
}

// Scale the whole figure so the content is `widthMM` wide, moved to the origin.
export function scaleFigure(fig, widthMM) {
  const cb = contentBBox(fig);
  const s = mm2pt(widthMM) / boxW(cb);
  const fn = (x, y) => [(x - cb[0]) * s, (y - cb[1]) * s];
  for (const o of fig.objects) mapObject(o, fn, s);
  for (const c of Object.values(fig.clips)) {
    if (c.d) for (const cmd of c.d) for (let i = 1; i < cmd.length; i += 2) [cmd[i], cmd[i + 1]] = fn(cmd[i], cmd[i + 1]);
    const [a, b] = fn(c.bbox[0], c.bbox[1]);
    const [cc, d] = fn(c.bbox[2], c.bbox[3]);
    c.bbox = [a, b, cc, d];
  }
  fig.page = { w: round(boxW(cb) * s, 3), h: round(boxH(cb) * s, 3) };
  const xf = fig.xform || { s: 1, tx: 0, ty: 0 };
  fig.xform = { s: xf.s * s, tx: (xf.tx - cb[0]) * s, ty: (xf.ty - cb[1]) * s };
  return s;
}

// Crop the page to the content (no scaling). minWidth keeps a fixed page width (journal column).
export function cropToContent(fig, minWidth = 0) {
  const cb = contentBBox(fig);
  if (Math.abs(cb[0]) < 0.01 && Math.abs(cb[1]) < 0.01 && Math.abs(Math.max(cb[2], minWidth) - fig.page.w) < 0.01 && Math.abs(cb[3] - fig.page.h) < 0.01) return false;
  for (const o of fig.objects) translateObject(o, -cb[0], -cb[1]);
  for (const c of Object.values(fig.clips)) {
    if (c.d) for (const cmd of c.d) for (let i = 1; i < cmd.length; i += 2) (cmd[i] -= cb[0]), (cmd[i + 1] -= cb[1]);
    c.bbox = [c.bbox[0] - cb[0], c.bbox[1] - cb[1], c.bbox[2] - cb[0], c.bbox[3] - cb[1]];
  }
  fig.page = { w: round(Math.max(boxW(cb), minWidth), 3), h: round(boxH(cb), 3) };
  const xf = fig.xform || { s: 1, tx: 0, ty: 0 };
  fig.xform = { s: xf.s, tx: xf.tx - cb[0], ty: xf.ty - cb[1] };
  return true;
}

// ---------- graphs ----------

function graphMemberIds(g) {
  return [...new Set(Object.values(g.members).flat())];
}

function subpathRanges(d) {
  const out = [];
  let cur = null;
  d.forEach((c, i) => {
    if (c[0] === "M") {
      if (cur) out.push(cur);
      cur = [i, i];
    } else if (cur) cur[1] = i;
  });
  if (cur) out.push(cur);
  return out;
}

// Resize a graph's axis box to w x h mm, keeping the bottom-left corner of the axis box.
// Geometry is scaled; marks smaller than 2 mm (markers, caps) are moved, not stretched;
// tick marks keep their length; text keeps its anchor relative to its axis.
export function resizeGraph(fig, g, wMM, hMM) {
  const [x0, y0, x1, y1] = g.axisBox;
  const W = mm2pt(wMM), H = mm2pt(hMM);
  const sx = W / (x1 - x0), sy = H / (y1 - y0);
  const X1 = x0 + W, Y0 = y1 - H;
  const gx = (x) => (x < x0 ? x : x > x1 ? x + (X1 - x1) : x0 + (x - x0) * sx);
  const gy = (y) => (y > y1 ? y : y < y0 ? y + (Y0 - y0) : y1 + (y - y1) * sy);
  const g2 = (x, y) => [gx(x), gy(y)];
  const small = mm2pt(2);
  const tickCmds = new Map();
  for (const t of g.ticks.x) tickCmds.set(`${t.obj}:${t.cmd}`, "x");
  for (const t of g.ticks.y) tickCmds.set(`${t.obj}:${t.cmd}`, "y");
  const objs = graphMemberIds(g).map((id) => fig.objects.find((o) => o.id === id)).filter(Boolean);
  for (const o of objs) {
    if (o.type === "text") {
      const [cx, cy] = boxCenter(o.bbox);
      const along = o.axis === "x" || (o.role === "axis_title" && o.axis === "x");
      const alongY = o.axis === "y";
      const dx = alongY ? 0 : gx(cx) - cx;
      const dy = along ? 0 : gy(cy) - cy;
      translateObject(o, dx, dy);
      continue;
    }
    if (o.type === "image") {
      mapObject(o, g2);
      continue;
    }
    for (const [a, b] of subpathRanges(o.d)) {
      const kind = tickCmds.get(`${o.id}:${a}`);
      const cmds = o.d.slice(a, b + 1);
      const pts = cmds.flatMap((c) => (c[0] === "Z" ? [] : c.slice(1).reduce((acc, v, i, arr) => (i % 2 ? acc : [...acc, [arr[i], arr[i + 1]]]), [])));
      if (!pts.length) continue;
      const bx = [Math.min(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[0]))];
      const by = [Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[1]))];
      let fn;
      if (kind === "x") {
        const d = gx((bx[0] + bx[1]) / 2) - (bx[0] + bx[1]) / 2;
        fn = (x, y) => [x + d, y];
      } else if (kind === "y") {
        const d = gy((by[0] + by[1]) / 2) - (by[0] + by[1]) / 2;
        fn = (x, y) => [x, y + d];
      } else if (bx[1] - bx[0] < small && by[1] - by[0] < small) {
        const cx = (bx[0] + bx[1]) / 2, cy = (by[0] + by[1]) / 2;
        const dx = gx(cx) - cx, dy = gy(cy) - cy;
        fn = (x, y) => [x + dx, y + dy];
      } else if (bx[1] - bx[0] < small) {
        // Vertical element (error bar, bracket leg): stretch vertically, move horizontally.
        const cx = (bx[0] + bx[1]) / 2;
        const dx = gx(cx) - cx;
        fn = (x, y) => [x + dx, gy(y)];
      } else if (by[1] - by[0] < small) {
        const cy = (by[0] + by[1]) / 2;
        const dy = gy(cy) - cy;
        fn = (x, y) => [gx(x), y + dy];
      } else fn = g2;
      for (const c of cmds) for (let i = 1; i < c.length; i += 2) [c[i], c[i + 1]] = fn(c[i], c[i + 1]);
    }
    refreshBBox(o);
  }
  // Rectangular clips belonging to the graph's objects follow the axis box.
  const clipIds = new Set(objs.flatMap((o) => o.clip || []));
  for (const id of clipIds) {
    const c = fig.clips[id];
    if (!c) continue;
    if (c.d) for (const cmd of c.d) for (let i = 1; i < cmd.length; i += 2) [cmd[i], cmd[i + 1]] = g2(cmd[i], cmd[i + 1]);
    c.bbox = [gx(c.bbox[0]), gy(c.bbox[1]), gx(c.bbox[2]), gy(c.bbox[3])];
  }
  g.axisBox = [x0, Y0, X1, y1];
  return { sx, sy };
}

// Rebuild tick marks with a given length (pt) and direction.
export function setTicks(fig, g, lenPt, dir) {
  let changed = 0, skipped = 0;
  const major = lenPt;
  const apply = (t, axis) => {
    // Minor ticks keep their proportion to the major ones.
    const lenPt = t.minor && g.ticks.length ? major * (t.len / g.ticks.length) : major;
    const o = fig.objects.find((x) => x.id === t.obj);
    if (!o || !t.standalone) return skipped++;
    const sign = dir === "out" ? 1 : -1;
    if (t.kind === "rect") {
      const b = o.bbox;
      const th = axis === "x" ? b[2] - b[0] : b[3] - b[1];
      if (axis === "x") {
        const cx = (b[0] + b[2]) / 2, y = g.xAxis.y;
        const ya = y, yb = y + sign * lenPt;
        o.d = [["M", cx - th / 2, Math.min(ya, yb)], ["L", cx + th / 2, Math.min(ya, yb)], ["L", cx + th / 2, Math.max(ya, yb)], ["L", cx - th / 2, Math.max(ya, yb)], ["Z"]];
      } else {
        const cy = (b[1] + b[3]) / 2, x = g.yAxis.x;
        const xa = x, xb = x - sign * lenPt;
        o.d = [["M", Math.min(xa, xb), cy - th / 2], ["L", Math.max(xa, xb), cy - th / 2], ["L", Math.max(xa, xb), cy + th / 2], ["L", Math.min(xa, xb), cy + th / 2], ["Z"]];
      }
    } else {
      const m = o.d[t.cmd], l = o.d[t.cmd + 1];
      if (!m || !l || l[0] !== "L") return skipped++;
      if (axis === "x") {
        const x = (m[1] + l[1]) / 2, y = g.xAxis.y;
        o.d[t.cmd] = ["M", x, y];
        o.d[t.cmd + 1] = ["L", x, y + sign * lenPt];
      } else {
        const y = (m[2] + l[2]) / 2, x = g.yAxis.x;
        o.d[t.cmd] = ["M", x, y];
        o.d[t.cmd + 1] = ["L", x - sign * lenPt, y];
      }
    }
    refreshBBox(o);
    changed++;
  };
  g.ticks.x.forEach((t) => apply(t, "x"));
  g.ticks.y.forEach((t) => apply(t, "y"));
  // Tick labels follow the change in tick extent.
  const oldOut = g.ticks.dir === "out" ? g.ticks.length : 0;
  const newOut = dir === "out" ? lenPt : 0;
  const d = newOut - oldOut;
  if (Math.abs(d) > 0.01) {
    for (const id of g.members.tickLabels) {
      const t = fig.objects.find((o) => o.id === id);
      if (!t) continue;
      if (t.axis === "x") translateObject(t, 0, d);
      else translateObject(t, -d, 0);
    }
  }
  g.ticks.length = lenPt;
  g.ticks.dir = dir;
  return { changed, skipped };
}

// ---------- label colors ----------

export function setLabelColor(fig, label, color) {
  const norm = (s) => s.trim().toLowerCase();
  let n = 0;
  for (const lc of fig.labelColors || []) {
    if (norm(lc.label) !== norm(label) || lc.color === color) continue;
    const old = lc.color;
    if (lc.via === "bar") {
      for (const id of lc.objs) {
        const o = fig.objects.find((x) => x.id === id);
        if (o?.fill) (o.fill.color = color), n++;
      }
    } else {
      // Legend swatch: recolor the swatch and every data mark of the same color in that graph.
      const g = fig.graphs.find((x) => x.id === lc.graph);
      const ids = new Set(lc.objs);
      if (g) for (const id of [...g.members.data, ...g.members.legend]) ids.add(id);
      // The label text itself when it was coloured like its group (e.g. a red "Control").
      if (lc.text) ids.add(lc.text);
      for (const id of ids) {
        const o = fig.objects.find((x) => x.id === id);
        if (!o) continue;
        if (o.type === "text") {
          // Text swatches (● typed as a character) and coloured labels.
          for (const l of o.lines) for (const r of l.runs) if (r.color === old) (r.color = color), n++;
          continue;
        }
        if (o.type !== "path") continue;
        if (o.fill?.color === old) (o.fill.color = color), n++;
        if (o.stroke?.color === old) (o.stroke.color = color), n++;
      }
    }
    lc.color = color;
  }
  return n;
}

// ---------- dispatcher ----------

export function resolveTarget(fig, id) {
  const g = fig.graphs.find((x) => x.id === id);
  if (g) return graphMemberIds(g);
  const p = fig.panels.find((x) => x.id === id);
  if (p) return p.members;
  return fig.objects.some((o) => o.id === id) ? [id] : [];
}

export function applyOp(fig, op, template) {
  const obj = op.id ? fig.objects.find((o) => o.id === op.id) : null;
  switch (op.op) {
    case "set_role": {
      obj.roleOverride = op.role;
      obj.role = op.role;
      obj.roleConfidence = 1;
      return `Role of "${nodeText(obj)}" set to ${op.role}.`;
    }
    case "set_text": {
      const first = obj.lines[0].runs[0];
      const before = nodeText(obj);
      const parts = op.text.split("\n");
      const proto = obj.lines[0];
      const n = normal(obj);
      const lh = maxSize(obj) * 1.2;
      obj.lines = parts.map((p, i) => ({ x: proto.x + n[0] * lh * i, y: proto.y + n[1] * lh * i, runs: [{ ...first, text: p, shift: null }] }));
      obj.lines.forEach((l) => (l.w = measureLine(l)));
      obj.bbox = textBBox(obj);
      return `Text "${before}" → "${op.text}".`;
    }
    case "set_caption": {
      // Rewrap the figure legend: optional new text (runs with bold/italic/shift), left edge and width in mm, justify.
      const base = obj.lines.flatMap((l) => l.runs).find((r) => !r.shift) || obj.lines[0].runs[0];
      const sup = obj.lines.flatMap((l) => l.runs).find((r) => r.shift);
      const supK = sup ? sup.size / base.size : 0.68;
      const runs = op.runs
        ? op.runs.map((r) => ({ ...base, text: r.text, bold: !!r.bold, italic: !!r.italic, shift: r.shift || null, size: r.shift ? base.size * supK : base.size }))
        : captionRuns(obj);
      layoutCaption(obj, runs, { x: mm2pt(op.x), width: mm2pt(op.width), justify: !!op.justify });
      return `Figure legend set to ${op.width} mm${op.justify ? ", justified" : ""}${op.runs ? ", text edited" : ""}.`;
    }
    case "set_style": {
      if (op.size) resizeText(obj, op.size);
      restyleText(obj, { family: op.family, bold: op.bold, italic: op.italic, color: op.color });
      return `Style of "${nodeText(obj)}" changed.`;
    }
    case "set_italic": {
      let hit = false;
      for (const l of obj.lines) {
        const runs = [];
        for (const r of l.runs) {
          const idx = r.text.indexOf(op.substring);
          if (idx < 0 || r.italic === op.italic) {
            runs.push(r);
            continue;
          }
          hit = true;
          if (idx > 0) runs.push({ ...r, text: r.text.slice(0, idx) });
          runs.push({ ...r, text: op.substring, italic: op.italic });
          const rest = r.text.slice(idx + op.substring.length);
          if (rest) runs.push({ ...r, text: rest });
        }
        l.runs = runs;
        l.w = measureLine(l);
      }
      obj.bbox = textBBox(obj);
      return hit ? `"${op.substring}" set ${op.italic ? "italic" : "roman"}.` : `"${op.substring}" not found in "${nodeText(obj)}".`;
    }
    case "set_label_color": {
      const n = setLabelColor(fig, op.label, op.color);
      return n ? `Label "${op.label}" colored ${op.color} (${n} change${n > 1 ? "s" : ""}).` : null;
    }
    case "assign_graph_size": {
      const g = fig.graphs.find((x) => x.id === op.graph);
      const std = template.graphSizes.find((s) => s.name === op.size);
      resizeGraph(fig, g, std.w, std.h);
      g.sizeAssigned = op.size;
      // Text keeps its size (your figures set the style); only a template that is enforced resets it.
      if (template.styleSource === "template") for (const id of graphMemberIds(g)) {
        const o = fig.objects.find((x) => x.id === id);
        if (o?.type === "text" && o.role && template.roles[o.role]) resizeText(o, template.roles[o.role].size);
      }
      return `${g.name} resized to ${op.size} (${std.w} × ${std.h} mm).`;
    }
    case "rename_group": {
      const g = fig.graphs.find((x) => x.id === op.id) || fig.panels.find((x) => x.id === op.id) || (fig.groups || []).find((x) => x.id === op.id);
      const before = g.name || g.id;
      g.name = op.name;
      g.renamed = true;
      return `Group "${before}" renamed to "${op.name}".`;
    }
    case "unclip": {
      // Show objects whole: drop the clips that cut into them (clips that do not touch them stay).
      let n = 0;
      for (const id of op.ids) {
        const o = fig.objects.find((x) => x.id === id);
        if (!o?.clip?.length) continue;
        const keep = o.clip.filter((c) => {
          const b = fig.clips?.[c]?.bbox;
          return b && b[0] <= o.bbox[0] && b[1] <= o.bbox[1] && b[2] >= o.bbox[2] && b[3] >= o.bbox[3];
        });
        if (keep.length !== o.clip.length) n++;
        o.clip = keep;
      }
      return `${n} object${n === 1 ? "" : "s"} shown whole (clip removed).`;
    }
    case "set_stroke_width": {
      if (!obj.stroke) return null;
      obj.stroke.width = op.width;
      return `Stroke width of ${op.id} set to ${op.width} pt.`;
    }
    case "set_color": {
      if (!obj[op.target]) obj[op.target] = op.target === "fill" ? { color: op.color, alpha: 1, evenOdd: false } : { color: op.color, alpha: 1, width: template.lines.schematic.width, cap: "Butt", join: "Miter", miter: 10 };
      else obj[op.target].color = op.color;
      return `${op.target} of ${op.id} set to ${op.color}.`;
    }
    case "move": {
      const ids = resolveTarget(fig, op.target);
      const dx = mm2pt(op.dx), dy = mm2pt(op.dy);
      for (const id of ids) {
        const o = fig.objects.find((x) => x.id === id);
        if (o) translateObject(o, dx, dy);
      }
      // Clips used only by moved objects move too.
      const moved = new Set(ids);
      const clipUsers = new Map();
      for (const o of fig.objects) for (const c of o.clip || []) clipUsers.set(c, [...(clipUsers.get(c) || []), o.id]);
      for (const [cid, users] of clipUsers) {
        if (!users.every((u) => moved.has(u))) continue;
        const c = fig.clips[cid];
        if (c.d) for (const cmd of c.d) for (let i = 1; i < cmd.length; i += 2) (cmd[i] += dx), (cmd[i + 1] += dy);
        c.bbox = [c.bbox[0] + dx, c.bbox[1] + dy, c.bbox[2] + dx, c.bbox[3] + dy];
      }
      return `Moved ${op.target} by ${round(op.dx, 2)}, ${round(op.dy, 2)} mm.`;
    }
    case "set_figure_width": {
      const s = scaleFigure(fig, op.width);
      return `Figure scaled ×${round(s, 3)} to ${op.width} mm wide.`;
    }
    case "set_ticks": {
      const g = fig.graphs.find((x) => x.id === op.graph);
      const r = setTicks(fig, g, mm2pt(op.length), op.direction);
      return `${g.name}: ${r.changed} ticks set to ${op.length} mm ${op.direction}${r.skipped ? ` (${r.skipped} could not be adjusted)` : ""}.`;
    }
  }
  throw new Error(`Unknown op ${op.op}`);
}
