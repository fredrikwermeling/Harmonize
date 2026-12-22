// Project pipeline: every figure is rebuilt from its pristine import, then auto-fixes,
// accepted decisions and checks are applied in a fixed order. Same input + same project
// file => same output.
import { analyzeFigure } from "./detect.js";
import { applyOp } from "./ops.js";
import { cropToContent } from "./ops.js";
import { CHECK_FUNCS, AUTO_ORDER, checkWidth, unitStyleOf, styleStats } from "./checks.js";
import { level, normalizeTemplate, CHECKS } from "./template.js";
import { nodeText } from "./text-merge.js";
import { median } from "./geom.js";
import { applyPptxNames } from "./pptx.js";

export function newProject(template) {
  return {
    format: "figureforge2-project",
    version: 1,
    name: "Manuscript",
    template: normalizeTemplate(template),
    colorMap: {},
    decisions: {},
    figureOrder: [],
    figureMeta: {},
    removed: [], // figures taken out of the project (not reloaded from the project folder)
    bases: new Map(), // figure id -> pristine import (not serialized)
    figures: [],
  };
}

function cloneValue(v) {
  if (Array.isArray(v)) return v.map(cloneValue);
  if (v instanceof Uint8Array) return v; // image data is shared, never modified
  if (v && typeof v === "object") {
    const out = {};
    for (const k of Object.keys(v)) out[k] = cloneValue(v[k]);
    if (v.srcFonts) Object.defineProperty(out, "srcFonts", { value: v.srcFonts, enumerable: false, writable: true });
    return out;
  }
  return v;
}

export function cloneFigure(f) {
  const c = cloneValue(f);
  c.objects.forEach((o, i) => {
    if (f.objects[i].srcFonts) Object.defineProperty(o, "srcFonts", { value: f.objects[i].srcFonts, enumerable: false, writable: true });
  });
  return c;
}

export function decisionsFor(project, figId) {
  if (!project.decisions[figId]) project.decisions[figId] = { accepted: [], rejected: [] };
  return project.decisions[figId];
}

function analyze(fig, project) {
  analyzeFigure(fig);
  applyPptxNames(fig);
  const names = project.figureMeta[fig.id]?.groupNames || {};
  for (const g of [...fig.graphs, ...fig.panels]) if (names[g.id]) g.name = names[g.id];
  for (const p of fig.panels) if (!names[p.id]) p.name = `Panel ${p.letter}`;
}

function runOps(fig, ops, template, project) {
  const msgs = [];
  for (const op of ops) {
    try {
      if (op.op === "rename_group") {
        const meta = (project.figureMeta[fig.id] ||= {});
        (meta.groupNames ||= {})[op.id] = op.name;
      }
      const m = applyOp(fig, op, template);
      if (m) msgs.push(m);
    } catch (e) {
      msgs.push(`Could not apply ${op.op}${op.id ? " to " + op.id : op.graph ? " to " + op.graph : ""}: ${e.message}`);
    }
  }
  return msgs;
}

// Process one figure up to (not including) the cross-figure checks.
export function buildFigureState(project, base) {
  const tpl = project.template;
  const fig = cloneFigure(base);
  fig.log = (base.log || []).map((l) => ({ ...l }));
  const dec = decisionsFor(project, fig.id);
  const roleOps = dec.accepted.flatMap((a) => a.ops.filter((o) => o.op === "set_role"));
  analyze(fig, project);
  runOps(fig, roleOps, tpl, project);
  analyze(fig, project);

  // 1. Figure width (scales everything), then crop the page to the content.
  if (level(tpl, "layout.width") === "auto") {
    for (const f of checkWidth(fig, tpl)) {
      runOps(fig, f.ops, tpl, project);
      fig.log.push({ kind: "auto", check: "layout.width", text: f.autoMessage || f.message });
    }
  }
  cropToContent(fig);
  analyze(fig, project);

  // 2. Auto-level style fixes in a fixed order.
  for (const id of AUTO_ORDER) {
    if (level(tpl, id) !== "auto") continue;
    for (const f of CHECK_FUNCS[id](fig, tpl, null)) {
      if (!f.ops.length) continue;
      runOps(fig, f.ops, tpl, project);
      fig.log.push({ kind: "auto", check: id, text: f.autoMessage || f.message });
    }
    if (id === "typography.panel_letter_style" || id === "lines.ticks") analyze(fig, project);
  }
  analyze(fig, project);

  // 3. Accepted suggestions and imported change lists, in the order they were accepted.
  // Width scaling changes every size, so it runs first whatever order things were accepted in.
  const scalesFirst = (a) => (a.ops.some((o) => o.op === "set_figure_width") ? 0 : 1);
  for (const a of dec.accepted.slice().sort((x, y) => scalesFirst(x) - scalesFirst(y))) {
    const ops = a.ops.filter((o) => o.op !== "set_role");
    if (!ops.length) continue;
    const msgs = runOps(fig, ops, tpl, project);
    fig.log.push({ kind: "accepted", check: a.check, source: a.source || "user", text: a.message || msgs.join(" ") });
    analyze(fig, project);
  }
  // Manuscript-wide label colors.
  const global = Object.entries(project.colorMap || {});
  if (global.length) {
    for (const [label, color] of global) applyOp(fig, { op: "set_label_color", figure: fig.id, label, color }, tpl);
  }
  // Final page: content at the origin; a fixed column width stays fixed.
  const fixedWidth = fig.log.some((l) => l.check === "layout.width") || dec.accepted.some((a) => a.ops.some((o) => o.op === "set_figure_width"));
  fig.fixedWidth = fixedWidth;
  if (cropToContent(fig, fixedWidth ? fig.page.w : 0)) analyze(fig, project);
  return fig;
}

// Facts across all figures that per-figure checks compare against.
export function manuscriptContext(project, figures) {
  const tpl = project.template;
  const ctx = { colorMap: { ...(project.colorMap || {}) }, majorityColor: {}, terminology: {}, unitStyle: null, letterOffset: null, styles: styleStats(figures) };
  const colorCounts = {};
  for (const f of figures) for (const lc of f.labelColors || []) {
    const k = lc.label.toLowerCase();
    colorCounts[k] ||= {};
    colorCounts[k][lc.color] = (colorCounts[k][lc.color] || 0) + 1;
  }
  for (const [k, c] of Object.entries(colorCounts)) ctx.majorityColor[k] = Object.entries(c).sort((a, b) => b[1] - a[1])[0][0];

  const styles = {};
  for (const f of figures) for (const t of f.objects) {
    if (t.type !== "text" || t.role !== "axis_title") continue;
    const u = unitStyleOf(nodeText(t));
    if (u && u.style !== "comma") styles[u.style] = (styles[u.style] || 0) + 1;
  }
  const st = Object.entries(styles).sort((a, b) => b[1] - a[1] || (a[0] === "paren" ? -1 : 1));
  if (st.length > 1) ctx.unitStyle = st[0][0];

  // Terminology: within each synonym group, the variant used most becomes canonical.
  const labels = figures.flatMap((f) => f.objects.filter((o) => o.type === "text" && ["legend", "tick_label", "graph_title", "schematic"].includes(o.role)).map((o) => nodeText(o).trim()));
  for (const group of tpl.terminology || []) {
    const counts = group.map((v) => labels.filter((l) => l === v).length);
    const used = group.filter((v, i) => counts[i] > 0);
    if (used.length < 2) continue;
    const canon = group[counts.indexOf(Math.max(...counts))];
    for (const v of used) if (v !== canon) ctx.terminology[v.toLowerCase()] = canon;
  }

  const offs = figures.flatMap((f) => f.panels.filter((p) => p.contentBox && p.members.length > 1).map((p) => {
    const b = f.objects.find((o) => o.id === p.textId).bbox;
    return [b[0] - p.contentBox[0], b[1] - p.contentBox[1]];
  }));
  if (offs.length >= 2) ctx.letterOffset = { dx: median(offs.map((o) => o[0])), dy: median(offs.map((o) => o[1])) };
  return ctx;
}

export function runChecks(project, fig, ctx) {
  const tpl = project.template;
  const dec = decisionsFor(project, fig.id);
  const findings = [];
  const seen = new Set();
  for (const fn of new Set(Object.values(CHECK_FUNCS))) {
    if (seen.has(fn)) continue;
    seen.add(fn);
    let res = [];
    try {
      res = fn(fig, tpl, ctx);
    } catch (e) {
      res = [{ key: `error|${fig.id}|${fn.name}`, check: "error", figure: fig.id, message: `Check ${fn.name} failed: ${e.message}`, ops: [] }];
    }
    for (const f of res) {
      const lv = f.check === "error" ? "flag" : level(tpl, f.check);
      if (lv === "off") continue;
      f.level = lv;
      // Auto checks that still report something could not be fully fixed.
      if (lv === "auto") f.level = f.ops?.length ? "suggest" : "flag";
      if (f.level === "flag") f.status = "flag";
      else if (dec.rejected.some((r) => r.key === f.key)) f.status = "rejected";
      else f.status = f.ops?.length ? "pending" : "flag";
      f.area = CHECKS.find((c) => c.id === f.check)?.area || "Other";
      findings.push(f);
    }
  }
  return findings;
}

export function processProject(project) {
  const figs = project.figureOrder.filter((id) => project.bases.has(id)).map((id) => buildFigureState(project, project.bases.get(id)));
  const ctx = manuscriptContext(project, figs);
  for (const f of figs) f.findings = runChecks(project, f, ctx);
  project.figures = figs;
  project.context = ctx;
  return project;
}

export function addFigures(project, figures, extra = {}) {
  for (const f of figures) {
    project.removed = project.removed.filter((id) => id !== f.id);
    project.bases.set(f.id, f);
    if (!project.figureOrder.includes(f.id)) project.figureOrder.push(f.id);
    project.figureMeta[f.id] = { ...(project.figureMeta[f.id] || {}), name: f.name, source: f.source, ...extra };
  }
}

// Take a figure out of the project: its import, its place in the order and its decisions.
export function removeFigure(project, figId) {
  if (!project.removed.includes(figId)) project.removed.push(figId);
  project.bases.delete(figId);
  project.figureOrder = project.figureOrder.filter((id) => id !== figId);
  delete project.figureMeta[figId];
  delete project.decisions[figId];
  project.figures = project.figures.filter((f) => f.id !== figId);
}

export function acceptFinding(project, finding) {
  const dec = decisionsFor(project, finding.figure);
  dec.rejected = dec.rejected.filter((r) => r.key !== finding.key);
  // The same suggestion can come back with new changes after an earlier one was accepted (e.g. other texts
  // now differ): keep both, or the second Accept would do nothing.
  const same = dec.accepted.filter((a) => a.key === finding.key || a.key.startsWith(finding.key + "#"));
  if (same.some((a) => JSON.stringify(a.ops) === JSON.stringify(finding.ops))) return;
  const key = same.length ? `${finding.key}#${same.length + 1}` : finding.key;
  dec.accepted.push({ key, check: finding.check, message: finding.message.replace(/\s*(Resize|Fix|Change|Move|Align|Raise|Italicize|Equalize[^?]*|Use [^?]*)\?.*$/, ""), ops: finding.ops, source: "suggestion" });
}

// The figure as it would look with these findings accepted (nothing is stored).
export function previewFindings(project, figId, findings) {
  const dec = decisionsFor(project, figId);
  const saved = dec.accepted;
  dec.accepted = [...saved, ...findings.map((f) => ({ key: f.key, check: f.check, message: f.message, ops: f.ops, source: "preview" }))];
  try {
    return buildFigureState(project, project.bases.get(figId));
  } finally {
    dec.accepted = saved;
  }
}

export function rejectFinding(project, finding) {
  const dec = decisionsFor(project, finding.figure);
  if (!dec.rejected.some((r) => r.key === finding.key)) dec.rejected.push({ key: finding.key, check: finding.check, message: finding.message });
}

export function undoDecision(project, figId, key) {
  const dec = decisionsFor(project, figId);
  dec.accepted = dec.accepted.filter((a) => a.key !== key);
  dec.rejected = dec.rejected.filter((a) => a.key !== key);
}

// Apply validated change-list operations (AI round-trip or manual edits) as accepted decisions.
export function acceptOps(project, ops, source = "ai", label = "") {
  let n = 0;
  for (const op of ops) {
    const targets = op.figure === "*" ? project.figureOrder : [op.figure];
    if (op.op === "set_label_color" && op.figure === "*") {
      project.colorMap[op.label.toLowerCase()] = op.color;
      n++;
      continue;
    }
    for (const fid of targets) {
      const dec = decisionsFor(project, fid);
      // Moving an object by hand: one decision per object that keeps the total offset.
      if (op.op === "move" && source === "manual" && typeof op.target === "string") {
        const key = `move|${fid}|${op.target}`;
        const prev = dec.accepted.find((a) => a.key === key)?.ops[0];
        const dx = Math.round(((prev?.dx || 0) + op.dx) * 100) / 100, dy = Math.round(((prev?.dy || 0) + op.dy) * 100) / 100;
        dec.accepted = dec.accepted.filter((a) => a.key !== key);
        if (dx || dy) {
          const mv = { ...op, figure: fid, dx, dy };
          const dir = (v, pos, neg) => (v ? `${Math.abs(v)} mm ${v > 0 ? pos : neg}` : "");
          const how = [dir(dx, "right", "left"), dir(dy, "down", "up")].filter(Boolean).join(", ");
          dec.accepted.push({ key, check: source, message: `${label || `Moved ${op.target}`}: ${how}`, ops: [mv], source });
        }
        n++;
        continue;
      }
      // One decision per text role and per legend: a later edit replaces the earlier one.
      const key = op.op === "set_role" ? `role|${fid}|${op.id}` : op.op === "set_caption" ? `caption|${fid}|${op.id}` : `${source}|${fid}|${Date.now().toString(36)}${n}`;
      dec.accepted = dec.accepted.filter((a) => a.key !== key);
      dec.accepted.push({ key, check: source, message: label || describeOp(op), ops: [{ ...op, figure: fid }], source });
      n++;
    }
  }
  return n;
}

export function describeOp(op) {
  switch (op.op) {
    case "set_role": return `Set role of ${op.id} to ${op.role}`;
    case "set_caption": return `Figure legend: ${op.width} mm wide${op.justify ? ", justified" : ""}${op.runs ? ", text edited" : ""}`;
    case "set_text": return `Set text of ${op.id} to "${op.text}"`;
    case "set_style": return `Restyle ${op.id}${op.size ? ` to ${op.size} pt` : ""}${op.family ? ` ${op.family}` : ""}${op.bold !== undefined ? (op.bold ? " bold" : " regular") : ""}${op.italic !== undefined ? (op.italic ? " italic" : " roman") : ""}`;
    case "set_italic": return `Set "${op.substring}" ${op.italic ? "italic" : "roman"} in ${op.id}`;
    case "set_label_color": return `Color label "${op.label}" ${op.color}${op.figure === "*" ? " in all figures" : ""}`;
    case "assign_graph_size": return `Resize graph ${op.graph} to ${op.size}`;
    case "rename_group": return `Rename ${op.id} to "${op.name}"`;
    case "set_stroke_width": return `Stroke width of ${op.id} → ${op.width} pt`;
    case "set_color": return `${op.target} of ${op.id} → ${op.color}`;
    case "move": return `Move ${op.target} by ${op.dx}, ${op.dy} mm`;
    case "set_figure_width": return `Scale figure to ${op.width} mm`;
    case "set_ticks": return `Ticks of ${op.graph} → ${op.length} mm ${op.direction}`;
  }
  return op.op;
}

// ---------- project file ----------

export function serializeProject(project) {
  return {
    format: project.format,
    version: project.version,
    name: project.name,
    savedAt: new Date().toISOString(),
    template: project.template,
    colorMap: project.colorMap,
    decisions: project.decisions,
    figureOrder: project.figureOrder,
    figureMeta: project.figureMeta,
    removed: project.removed,
  };
}

export function loadProjectFile(json, existing) {
  if (json.format !== "figureforge2-project") throw new Error("Not a Harmonize project file.");
  const p = newProject(json.template);
  p.name = json.name || p.name;
  p.colorMap = json.colorMap || {};
  p.decisions = json.decisions || {};
  p.figureOrder = json.figureOrder || [];
  p.figureMeta = json.figureMeta || {};
  p.removed = json.removed || [];
  // Keep figures already loaded in this session.
  if (existing) for (const [id, b] of existing.bases) {
    p.bases.set(id, b);
    if (!p.figureOrder.includes(id)) p.figureOrder.push(id);
  }
  return p;
}

export function missingSources(project) {
  return project.figureOrder.filter((id) => !project.bases.has(id)).map((id) => ({ id, ...(project.figureMeta[id] || {}) }));
}

// Attach PPTX shape data to figures from the PDF of the same name (slide n -> page n).
// Without a name match, a PPTX with as many slides as there are figures is matched in order.
export function attachPptx(project, pptx, filename) {
  const stem = filename.replace(/\.pptx$/i, "").toLowerCase();
  let bases = [...project.bases.values()].filter((b) => (b.source.file || "").replace(/\.[^.]+$/, "").toLowerCase() === stem);
  if (!bases.length && pptx.slides.length === project.bases.size) bases = project.figureOrder.map((id) => project.bases.get(id));
  let n = 0;
  bases.forEach((b, i) => {
    const slide = pptx.slides[(b.source.page || i + 1) - 1];
    if (!slide) return;
    b.pptx = { slideW: pptx.slideW, slideH: pptx.slideH, shapes: slide.shapes };
    for (const w of pptx.warnings.filter((w) => w.startsWith(`Slide ${slide.index} `))) if (!b.warnings.includes(w)) b.warnings.push(w);
    n++;
  });
  return n;
}
