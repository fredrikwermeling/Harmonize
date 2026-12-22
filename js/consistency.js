// Cross-figure consistency: tables comparing all figures of a manuscript with each other.
import { pt2mm, boxW, boxH, round } from "./geom.js";
import { nodeText } from "./text-merge.js";
import { maxSize } from "./detect.js";
import { allowedWidths } from "./template.js";
import { colorDistance, hueFamily } from "./color.js";
import { nearestStandard } from "./checks.js";

export function manuscriptSummary(project) {
  const tpl = project.template;
  const figs = project.figures;

  // Group label -> colors per figure.
  const labels = new Map();
  for (const f of figs) for (const lc of f.labelColors || []) {
    const k = lc.label.toLowerCase();
    if (!labels.has(k)) labels.set(k, { label: lc.label, uses: [] });
    labels.get(k).uses.push({ figure: f.name, figureId: f.id, panel: lc.panel, color: lc.color });
  }
  const colors = [...labels.values()].map((l) => {
    const distinct = [];
    for (const u of l.uses) if (!distinct.some((c) => colorDistance(c, u.color) < 0.06)) distinct.push(u.color);
    const mapped = project.colorMap?.[l.label.toLowerCase()];
    return { ...l, distinct, mapped, consistent: distinct.length === 1 && (!mapped || colorDistance(mapped, distinct[0]) < 0.06) };
  }).sort((a, b) => a.consistent - b.consistent || a.label.localeCompare(b.label));

  // Graph sizes.
  const graphs = figs.flatMap((f) => f.graphs.map((g) => {
    // Sizes as printed: after a pending width change (see checkGraphSizes).
    const [w, h] = g.printMM || [pt2mm(boxW(g.axisBox)), pt2mm(boxH(g.axisBox))];
    const s = nearestStandard(tpl, w, h);
    const ok = s && Math.abs(s.w - w) <= tpl.graphSizeTolerance && Math.abs(s.h - h) <= tpl.graphSizeTolerance;
    return { figure: f.name, figureId: f.id, graph: g.name, id: g.id, w: round(w, 1), h: round(h, 1), standard: s?.name, ok };
  }));
  const sizeCounts = {};
  for (const g of graphs) sizeCounts[g.ok ? g.standard : "non-standard"] = (sizeCounts[g.ok ? g.standard : "non-standard"] || 0) + 1;

  // Terminology variants actually used.
  const textUse = new Map();
  for (const f of figs) for (const o of f.objects) {
    if (o.type !== "text" || !["legend", "tick_label", "graph_title", "schematic"].includes(o.role)) continue;
    const t = nodeText(o).trim();
    if (!textUse.has(t)) textUse.set(t, new Set());
    textUse.get(t).add(f.name);
  }
  const terminology = [];
  for (const group of tpl.terminology || []) {
    const used = group.filter((v) => textUse.has(v)).map((v) => ({ variant: v, figures: [...textUse.get(v)] }));
    if (used.length > 1) terminology.push({ group: group[0], used, canonical: project.context?.terminology?.[used.find((u) => project.context.terminology[u.variant.toLowerCase()])?.variant.toLowerCase()] || used[0].variant });
  }
  // Case-only variants not covered by the template ("wt" vs "WT").
  const lower = new Map();
  for (const t of textUse.keys()) {
    if (!/[a-z]/i.test(t) || t.length > 30) continue;
    const k = t.toLowerCase();
    if (!lower.has(k)) lower.set(k, []);
    lower.get(k).push(t);
  }
  for (const [, vs] of lower) if (vs.length > 1 && !terminology.some((x) => x.used.some((u) => vs.includes(u.variant)))) {
    terminology.push({ group: vs[0], used: vs.map((v) => ({ variant: v, figures: [...textUse.get(v)] })), canonical: null });
  }

  // Panel letters per figure.
  const letters = figs.map((f) => {
    const ls = f.objects.filter((o) => o.type === "text" && o.role === "panel_letter");
    const sizes = [...new Set(ls.map((t) => round(maxSize(t), 1)))];
    const bold = [...new Set(ls.map((t) => t.lines[0].runs[0].bold))];
    const seq = f.panels.map((p) => p.letter).join("");
    const expected = Array.from({ length: f.panels.length }, (_, i) => String.fromCharCode(65 + i)).join("");
    return { figure: f.name, figureId: f.id, letters: seq, sequential: seq === expected, sizes, bold, ok: seq === expected && sizes.length <= 1 && bold.length <= 1 };
  });

  // Widths.
  const widths = figs.map((f) => {
    const w = pt2mm(f.page.w);
    const allowed = allowedWidths(tpl);
    const ok = allowed.some((a) => Math.abs(a - w) <= tpl.widthTolerance);
    return { figure: f.name, figureId: f.id, w: round(w, 1), h: round(pt2mm(f.page.h), 1), ok };
  });

  // Text sizes per role and figure, as printed (after a pending width change, like the graph sizes),
  // next to the size most figures use, so differences between figures are visible at a glance.
  const ROLES = ["panel_letter", "axis_title", "tick_label", "legend", "annotation", "schematic"];
  const mode = (vals) => {
    const c = new Map();
    for (const v of vals) c.set(v, (c.get(v) || 0) + 1);
    return [...c.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]?.[0];
  };
  const half = (v) => Math.round(v * 2) / 2;
  const textRows = figs.map((f) => {
    const g = f.graphs.find((x) => x.printMM);
    const k = g ? g.printMM[0] / pt2mm(boxW(g.axisBox)) : 1;
    const sizes = {};
    for (const r of ROLES) {
      const v = f.objects.filter((o) => o.type === "text" && o.role === r && !o.caption && !o.needsReview).map((o) => half(maxSize(o) * k));
      if (v.length) sizes[r] = mode(v);
    }
    return { figure: f.name, figureId: f.id, sizes, scaled: Math.abs(k - 1) > 0.01 };
  });
  const common = {};
  for (const r of ROLES) {
    const v = textRows.map((row) => row.sizes[r]).filter((x) => x != null);
    if (v.length) common[r] = mode(v);
  }
  const textSizes = { roles: ROLES.filter((r) => common[r] != null), rows: textRows, common };

  return { colors, graphs, sizeCounts, terminology, letters, widths, textSizes };
}

export function colorLabel(c) {
  return `${hueFamily(c)} ${c}`;
}
