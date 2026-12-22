// Checklist. Every check returns findings in plain words, with change-list operations
// attached when a fix is possible. The template decides whether a check is auto, suggest or flag.
import { pt2mm, mm2pt, boxW, boxH, boxCenter, median, round } from "./geom.js";
import { nodeText } from "./text-merge.js";
import { maxSize, ROLE_LABELS } from "./detect.js";
import { contentBBox } from "./figure.js";
import { resizeText } from "./ops.js";
import { allowedWidths, CHECKS } from "./template.js";
import { hueFamily, colorDistance, colorName } from "./color.js";
import { SYMBOL_FONT } from "./fonts.js";
import { classifyImage, hasScaleBar } from "./image-analysis.js";

const fmm = (pt) => round(pt2mm(pt), 1);
const quote = (t) => `"${nodeText(t).replace(/\n/g, " ")}"`;
const where = (fig, o) => `${fig.name}${o?.panel ? " panel " + o.panel : ""}`;
const texts = (fig) => fig.objects.filter((o) => o.type === "text");

function finding(fig, check, message, extra = {}) {
  return { key: `${check}|${fig.id}|${extra.subject ?? ""}`, check, figure: fig.id, message, ops: [], ...extra };
}

// ---------- Layout ----------

export function checkWidth(fig, tpl) {
  const cb = contentBBox(fig);
  const w = pt2mm(boxW(cb));
  const widths = allowedWidths(tpl);
  const target = widths.reduce((best, v) => (Math.abs(v - w) < Math.abs(best - w) ? v : best), widths[0]);
  const name = tpl.widths.find((x) => x.mm === target)?.name || `${target} mm`;
  if (Math.abs(w - target) <= tpl.widthTolerance) return [];
  // Already set to a column width: content narrower than the page (smaller text after restyling) is fine.
  const pageW = pt2mm(fig.page.w);
  if (fig.fixedWidth && w <= pageW + tpl.widthTolerance && widths.some((v) => Math.abs(v - pageW) <= tpl.widthTolerance)) return [];
  const k = target / w;
  const effect = k < 1 ? ` Everything, text and lines included, gets ${Math.round((1 - k) * 100)}% smaller.` : ` Everything, text and lines included, gets ${Math.round((k - 1) * 100)}% larger.`;
  return [finding(fig, "layout.width", `${fig.name} is ${round(w, 1)} mm wide; scale to ${target} mm (${name.toLowerCase()})?${effect}`, {
    subject: "width",
    autoMessage: `${fig.name} scaled from ${round(w, 1)} mm to ${target} mm (${name.toLowerCase()}).`,
    ops: [{ op: "set_figure_width", figure: fig.id, width: target }],
  })];
}

export function checkGrid(fig, tpl) {
  const out = [];
  const panels = fig.panels.filter((p) => p.bbox);
  const rows = new Map();
  for (const p of panels) rows.set(p.row, [...(rows.get(p.row) || []), p]);
  for (const row of rows.values()) {
    if (row.length < 3) continue;
    row.sort((a, b) => a.bbox[0] - b.bbox[0]);
    const gaps = row.slice(1).map((p, i) => p.bbox[0] - row[i].bbox[2]);
    if (gaps.some((g) => g < 0)) continue;
    if (Math.max(...gaps) - Math.min(...gaps) <= mm2pt(1)) continue;
    // Offered as an option to preview: uneven y-axis titles can make uneven white space look right.
    const span = row[row.length - 1].bbox[2] - row[0].bbox[0];
    const widths = row.reduce((s, p) => s + boxW(p.bbox), 0);
    const gap = (span - widths) / (row.length - 1);
    const ops = [];
    let x = row[0].bbox[2] + gap;
    for (const p of row.slice(1, -1)) {
      const dx = x - p.bbox[0];
      if (Math.abs(dx) > 0.1) ops.push({ op: "move", figure: fig.id, target: p.id, dx: round(pt2mm(dx), 2), dy: 0 });
      x += boxW(p.bbox) + gap;
    }
    if (ops.length) out.push(finding(fig, "layout.grid", `${fig.name}: the white space between panels ${row.map((p) => p.letter).join(", ")} varies from ${fmm(Math.min(...gaps))} to ${fmm(Math.max(...gaps))} mm. Even it out to ${fmm(gap)} mm? Preview to judge; wider axis titles can make uneven spacing look right.`, { subject: "gutters:" + row.map((p) => p.letter).join(""), ops }));
  }
  // Left edges of the first panel in each row.
  const starts = [...rows.values()].map((r) => r.sort((a, b) => a.bbox[0] - b.bbox[0])[0]);
  if (starts.length >= 2) {
    const x0 = Math.min(...starts.map((p) => p.bbox[0]));
    const off = starts.filter((p) => p.bbox[0] - x0 > mm2pt(1) && p.bbox[0] - x0 < mm2pt(10));
    if (off.length) out.push(finding(fig, "layout.grid", `${fig.name}: left edges of panels ${off.map((p) => p.letter).join(", ")} are not aligned with the other rows. Align?`, {
      subject: "leftedge", ops: off.map((p) => ({ op: "move", figure: fig.id, target: p.id, dx: round(pt2mm(x0 - p.bbox[0]), 2), dy: 0 })),
    }));
  }
  return out;
}

// A panel whose content is much shorter than its neighbour looks better centred next to it.
export function checkPanelBalance(fig) {
  const out = [];
  const panels = fig.panels.filter((p) => p.contentBox && p.members.length > 1);
  const rows = new Map();
  for (const p of panels) rows.set(p.row, [...(rows.get(p.row) || []), p]);
  for (const row of rows.values()) {
    if (row.length < 2) continue;
    const ref = row.reduce((a, b) => (boxH(b.contentBox) > boxH(a.contentBox) ? b : a));
    const refMid = (ref.contentBox[1] + ref.contentBox[3]) / 2;
    for (const p of row) {
      if (p === ref || boxH(ref.contentBox) - boxH(p.contentBox) < mm2pt(3)) continue;
      // Already aligned with its neighbour on the top or bottom edge (or on the x axes): a deliberate layout.
      const near = (a, b) => Math.abs(a - b) < mm2pt(1);
      if (near(p.contentBox[1], ref.contentBox[1]) || near(p.contentBox[3], ref.contentBox[3])) continue;
      const axisY = (q) => fig.graphs.filter((g) => g.panel === q.letter).map((g) => g.xAxis.y);
      if (axisY(p).some((y) => axisY(ref).some((z) => near(y, z)))) continue;
      const mid = (p.contentBox[1] + p.contentBox[3]) / 2;
      const dy = refMid - mid;
      if (Math.abs(dy) < mm2pt(1)) continue;
      const ids = p.members.filter((id) => id !== p.textId);
      out.push(finding(fig, "layout.balance", `${fig.name} panel ${p.letter}: the content sits ${fmm(Math.abs(dy))} mm ${dy > 0 ? "higher" : "lower"} than the middle of panel ${ref.letter} next to it. Centre it vertically (the letter stays)?`, {
        subject: "balance:" + p.letter, panel: p.letter, ops: ids.map((id) => ({ op: "move", figure: fig.id, target: id, dx: 0, dy: round(pt2mm(dy), 2) })),
      }));
    }
  }
  return out;
}

// Optional idea: a figure legend that is narrower or wider than the figure above it can be rewrapped to match.
export function checkLegendWidth(fig, tpl) {
  const cap = texts(fig).find((t) => t.caption);
  if (!cap) return [];
  const objs = fig.objects.filter((o) => !o.caption && o.bbox);
  if (!objs.length) return [];
  const x0 = Math.min(...objs.map((o) => o.bbox[0])), x1 = Math.max(...objs.map((o) => o.bbox[2]));
  const cw = cap.captionLayout ? cap.captionLayout.width : boxW(cap.bbox);
  // A legend that already fills a journal column width stays: narrowing it to panels that are narrower than the
  // column only adds lines and leaves white space at the right.
  if (cw > x1 - x0 + mm2pt(1.5)) return [];
  const justify = cap.captionLayout ? cap.captionLayout.justify : cap.lines.length > 2 && cap.lines.slice(0, -1).every((l) => Math.abs(l.w - cap.lines[0].w) < 0.02 * cap.lines[0].w);
  if (Math.abs(cap.bbox[0] - x0) < mm2pt(1) && Math.abs(cw - (x1 - x0)) < mm2pt(1.5)) {
    // Right width, but the legend as imported ends on a scrap of a line: rewrapping can fill it out.
    const last = cap.lines.at(-1);
    if (cap.captionLayout || cap.lines.length < 3 || last.w >= 0.15 * cw) return [];
    const scrap = last.runs.map((r) => r.text).join("").trim();
    return [finding(fig, "ideas.legend", `${fig.name} (optional idea): the figure legend's last line holds only “${scrap}”. Rewrap the legend so the last line has more text? Its width and text size stay; preview to compare.`, {
      subject: "legend", ops: [{ op: "set_caption", figure: fig.id, id: cap.id, x: round(pt2mm(cap.bbox[0]), 2), width: round(pt2mm(cw), 2), justify }],
    })];
  }
  return [finding(fig, "ideas.legend", `${fig.name} (optional idea): the figure legend is ${fmm(cw)} mm wide and the figure ${fmm(x1 - x0)} mm. Rewrap the legend to the figure's width${justify ? " (justified, as now)" : ""}? Its text size stays; to edit the text or alignment, click the legend.`, {
    subject: "legend", ops: [{ op: "set_caption", figure: fig.id, id: cap.id, x: round(pt2mm(x0), 2), width: round(pt2mm(x1 - x0), 2), justify }],
  })];
}

// Optional ideas in "match my figures" mode: what the template's fixed sizes would look like.
export function checkTemplateIdeas(fig, tpl) {
  if (tpl.styleSource === "template") return [];
  const out = [];
  const text = templateSizeIdea(fig, tpl);
  if (text) out.push(text);
  const lines = checkStrokeWidthsTemplate(fig, tpl)[0];
  if (lines) out.push({ ...lines, check: "ideas.template", key: `ideas.template|${fig.id}|lines`, subject: "lines", message: lines.message.replace(/^[^:]+: /, `${fig.name} (optional idea): `).replace(/Change\?$/, "Try the template line widths? Preview before deciding.") });
  return out;
}

export function checkPanelSequence(fig) {
  const letters = fig.panels.map((p) => p.letter).filter((l) => /^[A-Z]$/.test(l));
  if (!letters.length) return [];
  const codes = [...new Set(letters)].map((l) => l.charCodeAt(0)).sort((a, b) => a - b);
  const missing = [];
  for (let c = 65; c < codes[codes.length - 1]; c++) if (!codes.includes(c)) missing.push(String.fromCharCode(c));
  const dupes = letters.filter((l, i) => letters.indexOf(l) !== i);
  const out = [];
  if (missing.length) out.push(finding(fig, "layout.panel_sequence", `${fig.name}: panel letter${missing.length > 1 ? "s" : ""} ${missing.join(", ")} missing (found ${letters.join(", ")}).`, { subject: "missing" }));
  if (dupes.length) out.push(finding(fig, "layout.panel_sequence", `${fig.name}: panel letter ${[...new Set(dupes)].join(", ")} used more than once.`, { subject: "dupes" }));
  return out;
}

// ---------- Typography ----------

export function checkSingleFont(fig, tpl) {
  const ops = [];
  const fams = new Set();
  for (const t of texts(fig)) {
    const off = t.lines.some((l) => l.runs.some((r) => r.family !== tpl.fontFamily && !SYMBOL_FONT.test(r.family)));
    if (off) {
      t.lines.forEach((l) => l.runs.forEach((r) => r.family !== tpl.fontFamily && fams.add(r.family)));
      ops.push({ op: "set_style", figure: fig.id, id: t.id, family: tpl.fontFamily });
    }
  }
  if (!ops.length) return [];
  return [finding(fig, "typography.single_font", `${fig.name}: ${ops.length} text object${ops.length > 1 ? "s" : ""} use ${[...fams].join(", ")} instead of ${tpl.fontFamily}. Change?`, {
    subject: "font", ops, autoMessage: `${fig.name}: font set to ${tpl.fontFamily} on ${ops.length} text object${ops.length > 1 ? "s" : ""} (was ${[...fams].join(", ")}).`,
  })];
}

// Roles whose size should match across figures. Annotations (stars vs statistics) and schematic text
// (models, colour bar labels) legitimately vary, so they are not unified.
const CONSISTENT_ROLES = ["axis_title", "tick_label", "legend", "graph_title"];

// The value most items share (within tol); ties go to the larger value.
function commonValue(values, tol) {
  if (!values.length) return null;
  let best = null;
  for (const v of values) {
    const n = values.filter((w) => Math.abs(w - v) <= tol).length;
    if (!best || n > best.n || (n === best.n && v > best.v)) best = { v, n };
  }
  return { value: median(values.filter((w) => Math.abs(w - best.v) <= tol)), share: best.n / values.length };
}

// What the figures themselves use: the reference in "match my figures" mode.
export function styleStats(figures) {
  const roleSizes = {};
  for (const role of CONSISTENT_ROLES) {
    const sizes = figures.flatMap((f) => texts(f).filter((t) => t.role === role && !t.needsReview).map(maxSize));
    const m = commonValue(sizes, 0.3);
    if (m) roleSizes[role] = round(m.value, 1);
  }
  const letters = figures.flatMap((f) => texts(f).filter((t) => t.role === "panel_letter"));
  const letterSize = commonValue(letters.map(maxSize), 0.3);
  const axis = figures.flatMap((f) => f.objects.filter((o) => o.type === "path" && o.stroke && strokeRole(f, o) === "axis").map((o) => o.stroke.width));
  const axisWidth = commonValue(axis, 0.05);
  return {
    roleSizes,
    letterSize: letterSize && round(letterSize.value, 1),
    letterBold: letters.length ? letters.filter((t) => t.lines[0].runs[0].bold).length >= letters.length / 2 : null,
    axisWidth: axisWidth && round(axisWidth.value, 2),
  };
}

export function checkRoleSize(fig, tpl, ctx) {
  if (tpl.styleSource === "template") return checkRoleSizeTemplate(fig, tpl);
  // Match the size most texts of the same role already have; never below the minimum.
  const ref = ctx?.styles || styleStats([fig]);
  const ops = [];
  const parts = [];
  for (const role of CONSISTENT_ROLES) {
    const want = ref.roleSizes[role];
    if (!want) continue;
    const off = texts(fig).filter((t) => t.role === role && !t.needsReview && Math.abs(maxSize(t) - want) > 0.5);
    if (!off.length) continue;
    const target = Math.max(want, tpl.minTextSize);
    for (const t of off) ops.push({ op: "set_style", figure: fig.id, id: t.id, size: target });
    const sizes = [...new Set(off.map((t) => round(maxSize(t), 1)))].join("/");
    parts.push(`${off.length} ${ROLE_LABELS[role].toLowerCase()}${off.length > 1 ? "s" : ""} ${sizes} pt (most are ${want} pt)`);
  }
  if (!ops.length) return [];
  ops.push(...keepTitleGaps(fig, new Map(ops.map((o) => [o.id, o.size]))));
  return [finding(fig, "typography.role_size", `${fig.name}: text sizes are uneven: ${parts.join("; ")}. Match the others?`, {
    subject: "size", ops, autoMessage: `${fig.name}: matched text sizes (${parts.join("; ")}).`,
  })];
}

// The optional text-size idea goes only halfway toward the template: jumping straight to its sizes
// (e.g. 10 → 7 pt) is too drastic next to the user's own figures. Rounded to 0.5 pt, never below the
// minimum size, and axis titles stay at least as large as tick labels.
function templateSizeIdea(fig, tpl) {
  const half = (s, want) => Math.max(tpl.minTextSize, Math.round(((s + want) / 2) * 2) / 2);
  const items = [];
  for (const t of texts(fig)) {
    if (!t.role || t.needsReview || t.role === "panel_letter" || t.caption) continue; // the figure legend keeps its size
    const want = tpl.roles[t.role]?.size;
    if (!want) continue;
    const s = maxSize(t);
    if (Math.abs(s - want) > 0.05) items.push({ t, s, to: half(s, want) });
  }
  const tickMax = Math.max(0, ...items.filter((x) => x.t.role === "tick_label").map((x) => x.to));
  for (const x of items) if (x.t.role === "axis_title") x.to = Math.min(x.s, Math.max(x.to, tickMax));
  const moved = items.filter((x) => Math.abs(x.to - x.s) > 0.05);
  if (!moved.length) return null;
  const byRole = {};
  for (const x of moved) {
    const m = (byRole[x.t.role] ||= new Map());
    m.set(round(x.s, 1), x.to);
  }
  const desc = Object.entries(byRole).map(([r, m]) => `${ROLE_LABELS[r].toLowerCase()} ${[...m.keys()].join("/")} → ${[...new Set(m.values())].join("/")} pt`).join("; ");
  const smaller = moved.every((x) => x.to < x.s), larger = moved.every((x) => x.to > x.s);
  const dir = smaller ? "smaller than yours" : larger ? "larger than yours" : "some smaller, some larger than yours";
  const ops = moved.map((x) => ({ op: "set_style", figure: fig.id, id: x.t.id, size: x.to }));
  ops.push(...keepTitleGaps(fig, new Map(moved.map((x) => [x.t.id, x.to]))));
  return finding(fig, "ideas.template", `${fig.name} (optional idea): ${moved.length} text size${moved.length > 1 ? "s" : ""} could move halfway toward the template (${desc}). Try it? The sizes are ${dir}; preview before deciding.`, {
    key: `ideas.template|${fig.id}|text`, subject: "text", ops,
  });
}

// When tick labels shrink they keep their edge at the axis, so the axis title would be left further away.
// Move each axis title so its gap to the tick labels stays as it was, measured on resized copies.
// sizes: text id → new size.
export function keepTitleGaps(fig, sizes) {
  const ops = [];
  const after = (t) => {
    if (!sizes.has(t.id)) return t.bbox;
    const c = structuredClone(t);
    resizeText(c, sizes.get(t.id));
    return c.bbox;
  };
  for (const g of fig.graphs) {
    const T = texts(fig).filter((t) => t.graph === g.id);
    const labels = (axis) => T.filter((t) => t.role === "tick_label" && t.axis === axis);
    const titles = (axis) => T.filter((t) => t.role === "axis_title" && t.axis === axis);
    const yl = labels("y");
    if (yl.length) {
      const was = Math.min(...yl.map((t) => t.bbox[0])), now = Math.min(...yl.map((t) => after(t)[0]));
      for (const t of titles("y")) {
        if (t.bbox[2] > g.yAxis.x) continue;
        const dx = now - (was - t.bbox[2]) - after(t)[2];
        if (Math.abs(dx) > 0.05) ops.push({ op: "move", figure: fig.id, target: t.id, dx: round(pt2mm(dx), 2), dy: 0 });
      }
    }
    const xl = labels("x");
    if (xl.length) {
      const was = Math.max(...xl.map((t) => t.bbox[3])), now = Math.max(...xl.map((t) => after(t)[3]));
      for (const t of titles("x")) {
        if (t.bbox[1] < g.xAxis.y) continue;
        const dy = now + (t.bbox[1] - was) - after(t)[1];
        if (Math.abs(dy) > 0.05) ops.push({ op: "move", figure: fig.id, target: t.id, dx: 0, dy: round(pt2mm(dy), 2) });
      }
    }
  }
  return ops;
}

function checkRoleSizeTemplate(fig, tpl) {
  const ops = [];
  const byRole = {};
  for (const t of texts(fig)) {
    if (!t.role || t.needsReview || t.role === "panel_letter" || t.caption) continue; // the figure legend keeps its size
    const want = tpl.roles[t.role]?.size;
    if (!want) continue;
    const s = maxSize(t);
    if (Math.abs(s - want) > 0.05) {
      ops.push({ op: "set_style", figure: fig.id, id: t.id, size: want });
      (byRole[t.role] ||= []).push(round(s, 1));
    }
  }
  if (!ops.length) return [];
  const n = ops.length;
  ops.push(...keepTitleGaps(fig, new Map(ops.map((o) => [o.id, o.size]))));
  const desc = Object.entries(byRole).map(([r, sizes]) => `${ROLE_LABELS[r].toLowerCase()} ${[...new Set(sizes)].join("/")} → ${tpl.roles[r].size} pt`).join("; ");
  return [finding(fig, "typography.role_size", `${fig.name}: ${n} text size${n > 1 ? "s" : ""} differ from the template (${desc}). Fix?`, {
    subject: "size", ops, autoMessage: `${fig.name}: ${n} text size${n > 1 ? "s" : ""} set to role style (${desc}).`,
  })];
}

export function checkMinSize(fig, tpl) {
  const ops = [];
  const small = [];
  for (const t of texts(fig)) {
    const s = Math.min(...t.lines.flatMap((l) => l.runs.filter((r) => !r.shift).map((r) => r.size)).concat([maxSize(t)]));
    if (s < tpl.minTextSize - 0.05) {
      ops.push({ op: "set_style", figure: fig.id, id: t.id, size: tpl.minTextSize * (maxSize(t) / s) });
      small.push(`${quote(t)} ${round(s, 1)} pt`);
    }
  }
  if (!ops.length) return [];
  return [finding(fig, "typography.min_size", `${fig.name}: ${ops.length} text object${ops.length > 1 ? "s are" : " is"} below ${tpl.minTextSize} pt (${small.slice(0, 4).join(", ")}${small.length > 4 ? ", …" : ""}). Raise?`, {
    subject: "min", ops, autoMessage: `${fig.name}: raised ${ops.length} text object${ops.length > 1 ? "s" : ""} to the ${tpl.minTextSize} pt minimum (${small.slice(0, 4).join(", ")}${small.length > 4 ? ", …" : ""}).`,
  })];
}

export function checkPanelLetterStyle(fig, tpl, ctx) {
  let st = tpl.roles.panel_letter;
  if (tpl.styleSource !== "template") {
    // Letters match each other (size and weight most of them have), keeping the template's case rule.
    const ref = ctx?.styles || styleStats([fig]);
    st = { ...st, size: ref.letterSize ?? st.size, bold: ref.letterBold ?? st.bold };
  }
  const ops = [];
  const issues = new Set();
  for (const t of texts(fig).filter((x) => x.role === "panel_letter")) {
    const txt = nodeText(t).trim();
    const r = t.lines[0].runs[0];
    if (st.uppercase && txt !== txt.toUpperCase()) {
      ops.push({ op: "set_text", figure: fig.id, id: t.id, text: txt.toUpperCase() });
      issues.add("case");
    }
    const op = { op: "set_style", figure: fig.id, id: t.id };
    if (Math.abs(maxSize(t) - st.size) > (tpl.styleSource === "template" ? 0.05 : 0.3)) (op.size = st.size), issues.add("size");
    if (st.bold !== null && st.bold !== undefined && r.bold !== st.bold) (op.bold = st.bold), issues.add("weight");
    if (r.family !== tpl.fontFamily && tpl.styleSource === "template") (op.family = tpl.fontFamily), issues.add("font");
    if (Object.keys(op).length > 3) ops.push(op);
  }
  if (!ops.length) return [];
  return [finding(fig, "typography.panel_letter_style", `${fig.name}: panel letters differ in ${[...issues].join(", ")}. Set to ${tpl.fontFamily} ${st.size} pt${st.bold ? " bold" : ""}${st.uppercase ? ", uppercase" : ""}?`, {
    subject: "letters", ops, autoMessage: `${fig.name}: panel letters set to ${tpl.fontFamily} ${st.size} pt${st.bold ? " bold" : ""}${st.uppercase ? ", uppercase" : ""} (fixed ${[...issues].join(", ")}).`,
  })];
}

export function checkPanelLetterPosition(fig, tpl) {
  const out = [];
  const ps = fig.panels.filter((p) => p.contentBox);
  if (!ps.length) return out;
  const letterOf = (p) => fig.objects.find((o) => o.id === p.textId);
  const moved = new Set();
  // Explicit offset from the template, relative to the panel content's top-left corner.
  if (tpl.panelLetterOffset) {
    const tx = mm2pt(tpl.panelLetterOffset.x), ty = mm2pt(tpl.panelLetterOffset.y);
    for (const p of ps.filter((x) => x.members.length > 1)) {
      const b = letterOf(p).bbox;
      const dx = p.contentBox[0] + tx - b[0], dy = p.contentBox[1] + ty - b[1];
      if (Math.hypot(dx, dy) > mm2pt(1)) {
        moved.add(p.letter);
        out.push(finding(fig, "typography.panel_letter_position", `${fig.name} panel ${p.letter}: letter is ${fmm(dx)}, ${fmm(dy)} mm away from the template position. Move?`, {
          subject: p.letter, panel: p.letter, ops: [{ op: "move", figure: fig.id, target: p.textId, dx: round(pt2mm(dx), 2), dy: round(pt2mm(dy), 2) }],
        }));
      }
    }
  }
  // Letters in one row share a top edge; letters in one column share a left edge.
  const align = (key, idx, label) => {
    const groups = [];
    for (const p of ps) {
      const v = letterOf(p).bbox[idx];
      const g = groups.find((gr) => Math.abs(gr.v - v) < (idx === 1 ? 15 : mm2pt(6)));
      if (g) g.items.push(p);
      else groups.push({ v, items: [p] });
    }
    for (const g of groups) {
      if (g.items.length < 2) continue;
      const vals = g.items.map((p) => letterOf(p).bbox[idx]);
      // Align to the position most letters already share (ties: top-/left-most), so one accept settles the row.
      const tol = mm2pt(0.3);
      const cluster = (v) => vals.filter((w) => Math.abs(w - v) <= tol);
      const best = vals.slice().sort((a, b) => cluster(b).length - cluster(a).length || a - b)[0];
      const target = idx === 0 && cluster(best).length === 1 ? Math.min(...vals) : median(cluster(best));
      const off = g.items.filter((p, i) => Math.abs(vals[i] - target) > tol && !moved.has(p.letter));
      if (!off.length) continue;
      out.push(finding(fig, "typography.panel_letter_position", `${fig.name}: panel letters ${off.map((p) => p.letter).join(", ")} are not ${label} with ${g.items.filter((p) => !off.includes(p)).map((p) => p.letter).join(", ") || "the others"} (off by ${off.map((p) => fmm(Math.abs(letterOf(p).bbox[idx] - target))).join("/")} mm). Align?`, {
        subject: key + ":" + g.items.map((p) => p.letter).join(""),
        ops: off.map((p) => ({ op: "move", figure: fig.id, target: p.textId, dx: idx === 0 ? round(pt2mm(target - letterOf(p).bbox[0]), 2) : 0, dy: idx === 1 ? round(pt2mm(target - letterOf(p).bbox[1]), 2) : 0 })),
      }));
    }
  };
  align("row", 1, "on one line");
  align("col", 0, "left-aligned");
  return out;
}

export function checkOutlines(fig) {
  return (fig.outlines || []).map((o, i) => finding(fig, "typography.outlines", `${fig.name}: text converted to outlines near ${fmm(o.bbox[0])}, ${fmm(o.bbox[1])} mm (${fmm(boxW(o.bbox))} × ${fmm(boxH(o.bbox))} mm). It cannot be restyled; re-export it from the source with text kept as text.`, { subject: "outline" + i, objects: o.objs }));
}

export function checkRoleReview(fig) {
  const unsure = texts(fig).filter((t) => t.needsReview);
  if (!unsure.length) return [];
  return [finding(fig, "typography.roles_review", `${fig.name}: ${unsure.length} text role${unsure.length > 1 ? "s" : ""} need${unsure.length > 1 ? "" : "s"} review: ${unsure.slice(0, 6).map((t) => `${quote(t)} (${t.role ? ROLE_LABELS[t.role] : "no role"}?)`).join(", ")}${unsure.length > 6 ? ", …" : ""}. Click a text to set its role.`, { subject: "review", objects: unsure.map((t) => t.id) })];
}

// ---------- Lines ----------

export function strokeRole(fig, o) {
  for (const g of fig.graphs) {
    if (g.members.axes.includes(o.id)) return "axis";
    if (g.members.data.includes(o.id) || g.members.legend.includes(o.id)) return "data";
    if (g.members.annotations.includes(o.id)) return "annotation";
  }
  return "schematic";
}

// Prism and others draw a hairline edge in the fill colour around filled symbols; it is invisible.
function outlinesOwnFill(fig, o) {
  const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 0.3);
  return fig.objects.some((x) => x.type === "path" && x.fill && x.fill.color === o.stroke.color && (x === o || near(x.bbox, o.bbox)));
}

export function checkStrokeWidths(fig, tpl, ctx) {
  if (tpl.styleSource === "template") return checkStrokeWidthsTemplate(fig, tpl);
  // Axis lines should match each other across the figures; any line below the minimum may not print.
  const ref = ctx?.styles || styleStats([fig]);
  const outlineIds = new Set((fig.outlines || []).flatMap((o) => o.objs));
  const axisOps = [], thinOps = [];
  const axisFrom = new Set();
  for (const o of fig.objects) {
    if (o.type !== "path" || !o.stroke || outlineIds.has(o.id)) continue;
    const role = strokeRole(fig, o);
    if (role === "axis" && ref.axisWidth && Math.abs(o.stroke.width - ref.axisWidth) > 0.1) {
      axisOps.push({ op: "set_stroke_width", figure: fig.id, id: o.id, width: Math.max(ref.axisWidth, tpl.minLineWidth) });
      axisFrom.add(round(o.stroke.width, 2));
    } else if (o.stroke.width < tpl.minLineWidth - 0.005 && !outlinesOwnFill(fig, o)) {
      thinOps.push({ op: "set_stroke_width", figure: fig.id, id: o.id, width: tpl.minLineWidth });
    }
  }
  const out = [];
  if (axisOps.length) out.push(finding(fig, "lines.stroke_width", `${fig.name}: ${axisOps.length} axis line${axisOps.length > 1 ? "s are" : " is"} ${[...axisFrom].join("/")} pt thick while most axis lines are ${ref.axisWidth} pt. Make them match?`, {
    subject: "axis-lines", ops: axisOps, autoMessage: `${fig.name}: ${axisOps.length} axis lines set to ${ref.axisWidth} pt to match the others.`,
  }));
  if (thinOps.length) out.push(finding(fig, "lines.stroke_width", `${fig.name}: ${thinOps.length} line${thinOps.length > 1 ? "s are" : " is"} thinner than ${tpl.minLineWidth} pt and may disappear in print. Thicken to ${tpl.minLineWidth} pt?`, {
    subject: "thin-lines", ops: thinOps, autoMessage: `${fig.name}: ${thinOps.length} hairlines raised to ${tpl.minLineWidth} pt.`,
  }));
  return out;
}

function checkStrokeWidthsTemplate(fig, tpl) {
  const ops = [];
  const counts = {};
  const from = {};
  const outlineIds = new Set((fig.outlines || []).flatMap((o) => o.objs));
  for (const o of fig.objects) {
    if (o.type !== "path" || !o.stroke || outlineIds.has(o.id) || outlinesOwnFill(fig, o)) continue;
    const role = strokeRole(fig, o);
    const st = tpl.lines[role];
    let want = o.stroke.width;
    if (st.mode === "exact") want = st.width;
    else if (o.stroke.width < st.width) want = st.width;
    want = Math.max(want, tpl.minLineWidth);
    if (Math.abs(want - o.stroke.width) > 0.01) {
      ops.push({ op: "set_stroke_width", figure: fig.id, id: o.id, width: round(want, 3) });
      counts[role] = (counts[role] || 0) + 1;
      (from[role] ||= new Set()).add(round(o.stroke.width, 2));
    }
  }
  if (!ops.length) return [];
  const names = { axis: "axis lines", data: "data lines and symbol outlines", annotation: "annotation lines", schematic: "lines in models" };
  const desc = Object.entries(counts).map(([r, n]) => `${n} ${names[r] || r} ${[...from[r]].join("/")} → ${tpl.lines[r].width} pt${tpl.lines[r].mode === "minimum" ? " (minimum)" : ""}`).join("; ");
  return [finding(fig, "lines.stroke_width", `${fig.name}: line thickness differs from the template: ${desc}. Change?`, {
    subject: "strokes", ops, autoMessage: `${fig.name}: line thickness set to the template (${desc}).`,
  })];
}

export function checkTicks(fig, tpl) {
  // Ticks should match each other across the figure. When the graphs already agree (and are not
  // far from the template length), nothing is suggested; otherwise they are unified to what most
  // graphs use, or to the template when the graphs disagree too much.
  const out = [];
  const gs = fig.graphs.filter((g) => g.ticks.x.length || g.ticks.y.length);
  if (!gs.length) return out;
  const info = gs.map((g) => {
    const ticks = [...g.ticks.x, ...g.ticks.y];
    const lens = ticks.filter((t) => !t.minor).map((t) => t.len);
    return { g, len: g.ticks.length, spread: Math.max(...lens) - Math.min(...lens), dirs: new Set(ticks.map((t) => (t.out ? "out" : "in"))) };
  });
  const tplLen = mm2pt(tpl.tick.lengthMM);
  const near = (a, b) => Math.abs(a - b) <= mm2pt(0.3);
  const common = median(info.map((x) => x.len));
  const agree = info.filter((x) => near(x.len, common)).length;
  const majorityDir = info.filter((x) => x.dirs.has("out")).length >= info.length / 2 ? "out" : "in";
  const usable = agree > info.length / 2 && Math.abs(common - tplLen) <= mm2pt(0.6);
  const wantLen = usable ? common : tplLen;
  const wantDir = usable ? majorityDir : tpl.tick.direction;
  const wantMM = round(pt2mm(wantLen), 1);
  for (const x of info) {
    const dir = [...x.dirs].join("/");
    if (near(x.len, wantLen) && x.dirs.size === 1 && x.dirs.has(wantDir) && x.spread < mm2pt(0.3)) continue;
    const why = !usable ? `template is ${wantMM} mm ${wantDir}` : info.length > 1 ? `the other graphs use ${wantMM} mm ${wantDir}` : `make them all ${wantMM} mm ${wantDir}`;
    const what = x.spread >= mm2pt(0.3) && near(x.len, wantLen) ? `ticks vary in length (${fmm(Math.min(...[...x.g.ticks.x, ...x.g.ticks.y].filter((t) => !t.minor).map((t) => t.len)))}–${fmm(Math.max(...[...x.g.ticks.x, ...x.g.ticks.y].filter((t) => !t.minor).map((t) => t.len)))} mm)` : `ticks ${fmm(x.len)} mm ${dir}`;
    out.push(finding(fig, "lines.ticks", `${x.g.name}: ${what}; ${why}. Match?`, {
      subject: x.g.id, panel: x.g.panel, ops: [{ op: "set_ticks", figure: fig.id, graph: x.g.id, length: wantMM, direction: wantDir }],
      autoMessage: `${x.g.name}: ticks set to ${wantMM} mm ${wantDir} (were ${fmm(x.len)} mm ${dir}).`,
    }));
  }
  return out;
}

// ---------- Graphs ----------

export function nearestStandard(tpl, wMM, hMM) {
  let best = null;
  for (const s of tpl.graphSizes) {
    const d = Math.hypot((s.w - wMM) / s.w, (s.h - hMM) / s.h);
    if (!best || d < best.d) best = { ...s, d };
  }
  return best;
}

// Data points at an axis limit are often cut in half by the plot-area clip that Prism puts into an EMF;
// PowerPoint shows them whole on screen but its PDF keeps the clip. Offer to show them whole.
export function checkClippedPoints(fig) {
  const out = [];
  const clips = fig.clips || {};
  for (const g of fig.graphs) {
    const cut = [];
    for (const id of g.members.data) {
      const o = fig.objects.find((x) => x.id === id);
      if (!o || o.type !== "path" || !o.clip?.length || !o.fill) continue;
      // Markers only: small, roughly square shapes.
      const w = boxW(o.bbox), h = boxH(o.bbox);
      if (w > mm2pt(4) || h > mm2pt(4) || w < 0.5 || Math.max(w, h) > 2.5 * Math.min(w, h)) continue;
      const cutBy = o.clip.filter((c) => {
        const b = clips[c]?.bbox;
        if (!b) return false;
        const outside = Math.max(b[0] - o.bbox[0], b[1] - o.bbox[1], o.bbox[2] - b[2], o.bbox[3] - b[3]);
        return outside > 0.15 && outside < 0.75 * Math.max(w, h); // partly cut, not hidden
      });
      if (cutBy.length) cut.push(o.id);
    }
    // Prism draws a marker as a fill and a separate outline: the outline (same box, same clip) comes along,
    // or the point shows a whole fill inside a cut outline.
    const outlines = [];
    for (const id of cut) {
      const o = fig.objects.find((x) => x.id === id);
      const twin = fig.objects.find((x) => x.type === "path" && !x.fill && x.stroke && x.id !== id && !cut.includes(x.id) && !outlines.includes(x.id) &&
        x.clip?.join() === o.clip.join() && x.bbox.every((v, i) => Math.abs(v - o.bbox[i]) < 0.5));
      if (twin) outlines.push(twin.id);
    }
    const ids = [...cut, ...outlines];
    if (cut.length) {
      out.push(finding(fig, "graphs.clipped_points", `${g.name}: ${cut.length} data point${cut.length > 1 ? "s are" : " is"} cut off at the edge of the plot (already so in the PDF: Prism clips points at the axis limits, which PowerPoint shows whole on screen but not in its PDF). Show ${cut.length > 1 ? "them" : "it"} whole?`, {
        subject: "clipped:" + g.id, ops: [{ op: "unclip", figure: fig.id, ids }], objects: ids,
      }));
    }
  }
  return out;
}

export function checkGraphSizes(fig, tpl) {
  // Graphs with the same size and nearest standard get one combined suggestion. Sizes are judged
  // as they will be after a pending width change (accepted width scaling always runs first).
  const widthFix = checkWidth(fig, tpl)[0]?.ops[0];
  const k = widthFix ? widthFix.width / pt2mm(boxW(contentBBox(fig))) : 1;
  const groups = [];
  for (const g of fig.graphs) {
    const w = k * pt2mm(boxW(g.axisBox)), h = k * pt2mm(boxH(g.axisBox));
    g.printMM = [round(w, 1), round(h, 1)];
    const s = nearestStandard(tpl, w, h);
    if (!s) continue;
    g.standard = s.name;
    if (Math.abs(s.w - w) <= tpl.graphSizeTolerance && Math.abs(s.h - h) <= tpl.graphSizeTolerance) {
      g.matchesStandard = true;
      continue;
    }
    g.matchesStandard = false;
    const grp = groups.find((x) => x.s.name === s.name && Math.abs(x.w - w) < 0.5 && Math.abs(x.h - h) < 0.5);
    if (grp) grp.graphs.push(g);
    else groups.push({ s, w, h, graphs: [g] });
  }
  return groups.map(({ s, w, h, graphs }) => {
    const aspect = Math.abs((s.w / s.h) / (w / h) - 1);
    const warn = aspect > tpl.aspectTolerance ? ` This changes the aspect ratio by ${Math.round(aspect * 100)}%; check the result, or add a ${round(w, 0)} × ${round(h, 0)} mm size in Template → Graph sizes.` : "";
    const who = graphs.length === 1 ? `${graphs[0].name} has` : `${graphs.length} graphs (${graphs.map((g) => (g.panel ? "panel " + g.panel : g.name)).join(", ")}) have`;
    return finding(fig, "graphs.size_standard", `${who} axis box ${round(w, 1)} × ${round(h, 1)} mm, nearest standard is ${s.name} (${s.w} × ${s.h} mm). Resize?${warn}`, {
      subject: graphs.map((g) => g.id).join(","), panel: graphs.length === 1 ? graphs[0].panel : undefined, aspectWarning: !!warn,
      ops: graphs.map((g) => ({ op: "assign_graph_size", figure: fig.id, graph: g.id, size: s.name })),
    });
  });
}

export function graphRows(graphs) {
  const rows = [];
  for (const g of graphs.slice().sort((a, b) => a.axisBox[3] - b.axisBox[3])) {
    const row = rows.find((r) => r.some((x) => {
      const ov = Math.min(x.axisBox[3], g.axisBox[3]) - Math.max(x.axisBox[1], g.axisBox[1]);
      return ov > 0.5 * Math.min(boxH(x.axisBox), boxH(g.axisBox));
    }));
    if (row) row.push(g);
    else rows.push([g]);
  }
  return rows;
}

export function checkRowAlignment(fig) {
  const out = [];
  for (const row of graphRows(fig.graphs)) {
    if (row.length < 2) continue;
    const base = median(row.map((g) => g.xAxis.y));
    const off = row.filter((g) => Math.abs(g.xAxis.y - base) > mm2pt(0.3));
    const heights = row.map((g) => round(pt2mm(boxH(g.axisBox)), 1));
    if (off.length) {
      out.push(finding(fig, "graphs.row_alignment", `${fig.name}: x-axes of ${off.map((g) => g.name).join(", ")} are ${off.map((g) => fmm(Math.abs(g.xAxis.y - base))).join("/")} mm off the row baseline. Align?`, {
        subject: "row:" + row.map((g) => g.id).join(","), ops: off.map((g) => ({ op: "move", figure: fig.id, target: g.id, dx: 0, dy: round(pt2mm(base - g.xAxis.y), 2) })),
      }));
    }
    if (Math.max(...heights) - Math.min(...heights) > 1) {
      out.push(finding(fig, "graphs.row_alignment", `${fig.name}: graphs in one row have different axis box heights (${heights.join(", ")} mm). Assign them the same size standard.`, { subject: "heights:" + row.map((g) => g.id).join(","), ops: [] }));
    }
  }
  return out;
}

const UNIT_STYLES = {
  paren: { re: /^(.*\S)\s*\(([^()]{1,20})\)$/, fmt: (l, u) => `${l} (${u})` },
  bracket: { re: /^(.*\S)\s*\[([^\[\]]{1,20})\]$/, fmt: (l, u) => `${l} [${u}]` },
  comma: { re: /^(.*\S),\s*([^,\s]{1,12})$/, fmt: (l, u) => `${l}, ${u}` },
};

export function unitStyleOf(text) {
  for (const [k, s] of Object.entries(UNIT_STYLES)) {
    const m = s.re.exec(text.trim());
    if (m) return { style: k, label: m[1], unit: m[2] };
  }
  return null;
}

export function checkUnits(fig, tpl, ctx) {
  const want = tpl.notation.units || ctx?.unitStyle;
  if (!want) return [];
  const out = [];
  for (const t of texts(fig).filter((x) => x.role === "axis_title")) {
    const u = unitStyleOf(nodeText(t));
    if (!u || u.style === want || u.style === "comma" && !/^[a-zA-Zµμ%°\/0-9^·.-]+$/.test(u.unit)) continue;
    const text = UNIT_STYLES[want].fmt(u.label, u.unit);
    out.push(finding(fig, "graphs.unit_notation", `${where(fig, t)}: axis title ${quote(t)} uses ${u.style === "paren" ? "( )" : u.style === "bracket" ? "[ ]" : "comma"} for units; the manuscript uses ${want === "paren" ? "( )" : want === "bracket" ? "[ ]" : "commas"}. Change to "${text}"?`, {
      subject: t.id, panel: t.panel, ops: [{ op: "set_text", figure: fig.id, id: t.id, text }],
    }));
  }
  return out;
}

// ---------- Colors ----------

export function checkGroupColors(fig, tpl, ctx) {
  const out = [];
  const by = new Map();
  for (const lc of fig.labelColors || []) {
    const k = lc.label.toLowerCase();
    by.set(k, [...(by.get(k) || []), lc]);
  }
  for (const [k, list] of by) {
    const mapped = ctx?.colorMap?.[k];
    const colors = [...new Set(list.map((l) => l.color))];
    const distinct = colors.filter((c, i) => colors.findIndex((d) => colorDistance(c, d) < 0.06) === i);
    const target = mapped || ctx?.majorityColor?.[k] || mostCommon(list.map((l) => l.color));
    const off = list.filter((l) => colorDistance(l.color, target) >= 0.06);
    if (!off.length) continue;
    void distinct;
    const label = list[0].label;
    const elsewhere = list.every((l) => colorDistance(l.color, target) >= 0.06) ? (mapped ? " (project color mapping)" : " as in the other figures") : "";
    out.push(finding(fig, "colors.group_labels", `${fig.name}: "${label}" is ${list.map((l) => `${hueFamily(l.color)}${l.panel ? " in " + l.panel : ""}`).join(", ")}. Use ${colorName(target)}${elsewhere} everywhere?`, {
      subject: k, ops: [{ op: "set_label_color", figure: fig.id, label, color: target }],
    }));
  }
  return out;
}

function mostCommon(arr) {
  const c = new Map();
  for (const v of arr) c.set(v, (c.get(v) || 0) + 1);
  return [...c.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
}

export function checkRedGreen(fig) {
  const out = [];
  const scopes = fig.graphs.length ? fig.graphs.map((g) => ({ name: g.name, ids: [...g.members.data, ...g.members.legend], panel: g.panel, id: g.id })) : [{ name: fig.name, ids: fig.objects.map((o) => o.id), id: "fig" }];
  for (const s of scopes) {
    const fams = new Set();
    for (const id of s.ids) {
      const o = fig.objects.find((x) => x.id === id);
      if (o?.type !== "path") continue;
      if (o.fill && o.fill.alpha > 0) fams.add(hueFamily(o.fill.color));
      if (o.stroke) fams.add(hueFamily(o.stroke.color));
    }
    if (fams.has("red") && fams.has("green")) out.push(finding(fig, "colors.red_green", `${s.name}: red and green are used together; readers with red-green color blindness cannot tell them apart. Consider magenta/green or blue/orange.`, { subject: s.id, panel: s.panel }));
  }
  return out;
}

// ---------- Images ----------

export function checkImages(fig, tpl) {
  const out = [];
  const lowRes = new Map(), noBar = new Map();
  const add = (m, key, v) => (m.get(key) || m.set(key, []).get(key)).push(v);
  for (const o of fig.objects.filter((x) => x.type === "image" && !(x.effects || []).includes("gradient"))) {
    const info = fig.images?.find((i) => i.id === o.id);
    if (!info) continue;
    // Thin strips (color bars, gradients) are smooth; their resolution does not matter.
    const short = Math.min(info.pxW, info.pxH), long = Math.max(info.pxW, info.pxH);
    if (short <= 32 && long >= 8 * short) continue;
    const cls = classifyImage(o);
    info.kind = cls.kind;
    const min = cls.lineArt ? tpl.images.minPPILineArt : tpl.images.minPPI;
    if (info.ppi < min) add(lowRes, o.panel || "", { o, info, cls, min });
    if (cls.microscopy && !hasScaleBar(fig, o)) {
      info.scaleBar = false;
      add(noBar, o.panel || "", o);
    }
  }
  for (const [panel, list] of lowRes) {
    const { o, info, cls, min } = list[0];
    const ppis = list.map((x) => x.info.ppi);
    const range = Math.min(...ppis) === Math.max(...ppis) ? `${ppis[0]}` : `${Math.min(...ppis)}–${Math.max(...ppis)}`;
    const msg = list.length === 1
      ? `${where(fig, o)}: ${cls.kind} image is ${info.ppi} ppi at its printed size (${round(info.wMM, 1)} × ${round(info.hMM, 1)} mm, ${info.pxW} × ${info.pxH} px); at least ${min} ppi is needed. Replace it with a higher-resolution original.`
      : `${where(fig, o)}: ${list.length} images are ${range} ppi at their printed size; at least ${Math.max(...list.map((x) => x.min))} ppi is needed. Replace them with higher-resolution originals.`;
    // 150–230 ppi is PowerPoint's own picture compression (default 220 ppi when saving), not the original.
    const pptHint = Math.min(...ppis) >= 150 && Math.max(...ppis) <= 230
      ? " This looks like PowerPoint compressing pictures on save: in PowerPoint, File → Options → Advanced → Image Size and Quality, tick “Do not compress images in file” and set Default resolution to “High fidelity”, then insert the pictures again and save the PDF. Plots (e.g. flow cytometry) are sharpest pasted as SVG or EMF, which stay vector."
      : "";
    out.push(finding(fig, "images.resolution", msg + pptHint, { subject: list.map((x) => x.o.id).join(","), panel: panel || undefined, objects: list.map((x) => x.o.id) }));
  }
  for (const [panel, list] of noBar) {
    const msg = list.length === 1
      ? `${where(fig, list[0])}: looks like a microscopy or imaging picture without a scale bar.`
      : `${where(fig, list[0])}: ${list.length} microscopy or imaging pictures have no scale bar (one per panel is usually enough).`;
    out.push(finding(fig, "images.scale_bar", msg, { subject: list.map((o) => o.id).join(","), panel: panel || undefined, objects: list.map((o) => o.id), scaleBar: true }));
  }
  return out;
}

// Pixels should be square in print: a picture scaled more in one direction than the other is distorted.
export function checkImageAspect(fig) {
  const out = [];
  const byPanel = new Map();
  for (const info of fig.images || []) {
    const short = Math.min(info.pxW, info.pxH), long = Math.max(info.pxW, info.pxH);
    if (short <= 32 && long >= 8 * short) continue;
    const sx = info.pxW / info.wMM, sy = info.pxH / info.hMM;
    const r = Math.max(sx, sy) / Math.min(sx, sy);
    if (r < 1.1) continue;
    const list = byPanel.get(info.panel || "") || [];
    list.push({ info, r, dir: sx < sy ? "wide" : "tall" });
    byPanel.set(info.panel || "", list);
  }
  for (const [panel, list] of byPanel) {
    const rs = list.map((x) => x.r);
    const amount = Math.min(...rs).toFixed(1) === Math.max(...rs).toFixed(1) ? `${rs[0].toFixed(1)}×` : `${Math.min(...rs).toFixed(1)}–${Math.max(...rs).toFixed(1)}×`;
    const what = list.length === 1 ? "1 image is" : `${list.length} images are`;
    const dir = list.every((x) => x.dir === list[0].dir) ? (list[0].dir === "wide" ? " wider" : " taller") : "";
    out.push(finding(fig, "images.aspect", `${fig.name}${panel ? " panel " + panel : ""}: ${what} stretched ${amount}${dir} than their pixels. Unless the source has non-square pixels (e.g. PET/MRI voxels), restore the original proportions in PowerPoint (Format Picture → Size → Reset, then crop).`, {
      subject: list.map((x) => x.info.id).join(","), panel: panel || undefined, objects: list.map((x) => x.info.id),
    }));
  }
  return out;
}

// ---------- Scientific text ----------

const GENOTYPE = /\b([A-Z][A-Za-z0-9]{1,9})(?=(-\/-|\+\/-|\+\/\+|fl\/fl|f\/f|Δ\/Δ|KO\b|-KO\b|−\/−))/g;
const MRNA = /\b([A-Z][A-Za-z0-9]{1,9})(?=\s+(mRNA|transcript|expression))/g;

export function checkGeneItalic(fig, tpl) {
  const out = [];
  const genes = new Set(tpl.geneSymbols || []);
  const proteins = new Set(tpl.proteinNames || []);
  for (const t of texts(fig)) {
    const full = nodeText(t);
    const cands = new Set();
    for (const re of [GENOTYPE, MRNA]) for (const m of full.matchAll(re)) cands.add(m[1]);
    for (const g of genes) if (new RegExp(`\\b${g.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(full)) cands.add(g);
    for (const sym of cands) {
      if (["WT", "KO", "Ctrl", "Control", "Vehicle"].includes(sym)) continue;
      const runs = t.lines.flatMap((l) => l.runs).filter((r) => r.text.includes(sym));
      if (runs.length && runs.every((r) => r.italic)) continue;
      out.push(finding(fig, "scitext.gene_italic", `${where(fig, t)}: "${sym}" in ${quote(t)} looks like a gene symbol and should be italic. Italicize?`, {
        subject: t.id + ":" + sym, panel: t.panel, ops: [{ op: "set_italic", figure: fig.id, id: t.id, substring: sym, italic: true }],
      }));
    }
    for (const p of proteins) {
      const runs = t.lines.flatMap((l) => l.runs).filter((r) => r.text.includes(p) && r.italic);
      if (runs.length) out.push(finding(fig, "scitext.gene_italic", `${where(fig, t)}: protein name "${p}" in ${quote(t)} is italic; proteins are set in roman. Fix?`, {
        subject: t.id + ":" + p, panel: t.panel, ops: [{ op: "set_italic", figure: fig.id, id: t.id, substring: p, italic: false }],
      }));
    }
  }
  return out;
}

export function normalizeNotation(text, n) {
  let s = text.replace(/\b([pP])\s*([<=>≤≥])\s*(?=[\d.])/g, (_, p, op) => `${n.p}${n.pSpaces ? " " : ""}${op}${n.pSpaces ? " " : ""}`);
  s = s.replace(/\b([nN])\s*=\s*(?=\d)/g, () => `${n.n}${n.nSpaces ? " " : ""}=${n.nSpaces ? " " : ""}`);
  return s;
}

export function checkNotation(fig, tpl) {
  const out = [];
  for (const t of texts(fig)) {
    if (t.lines.length !== 1) continue;
    const full = nodeText(t);
    const fixed = normalizeNotation(full, tpl.notation);
    if (fixed === full) continue;
    const styled = t.lines[0].runs.length > 1 ? " (mixed styling in this text will become uniform)" : "";
    out.push(finding(fig, "scitext.notation", `${where(fig, t)}: ${quote(t)} → "${fixed}" to match the manuscript notation?${styled}`, {
      subject: t.id, panel: t.panel, ops: [{ op: "set_text", figure: fig.id, id: t.id, text: fixed }],
    }));
  }
  return out;
}

export function checkTerminology(fig, tpl, ctx) {
  const out = [];
  if (!ctx?.terminology) return out;
  for (const t of texts(fig).filter((x) => ["legend", "tick_label", "graph_title"].includes(x.role) || x.role === "schematic")) {
    const full = nodeText(t).trim();
    const canon = ctx.terminology[full.toLowerCase()];
    if (canon && canon !== full) {
      out.push(finding(fig, "scitext.terminology", `${where(fig, t)}: "${full}" — the manuscript mostly uses "${canon}". Change?`, { subject: t.id, panel: t.panel, ops: [{ op: "set_text", figure: fig.id, id: t.id, text: canon }] }));
    }
  }
  return out;
}

// ---------- Effects ----------

export function checkEffects(fig) {
  const counts = {};
  const ids = [];
  for (const o of fig.objects) {
    for (const e of o.effects || []) {
      if (e === "alpha") continue;
      counts[e] = (counts[e] || 0) + 1;
      ids.push(o.id);
    }
    if (o.type === "path" && ((o.fill && o.fill.alpha < 0.999) || (o.stroke && o.stroke.alpha < 0.999))) {
      counts.transparency = (counts.transparency || 0) + 1;
      ids.push(o.id);
    }
  }
  const names = { transparency: "transparent objects", softmask: "soft masks (shadows/glow/fades)", gradient: "gradients", blend: "blend modes", pattern: "pattern fills" };
  const parts = Object.entries(counts).map(([k, n]) => `${n} ${names[k] || k}`);
  if (!parts.length) return [];
  // Plain see-through fills (e.g. FlowJo gate fills and label boxes) print fine in PDF; say where, and when it matters.
  if (Object.keys(counts).length === 1 && counts.transparency) {
    const panels = [...new Set(ids.map((id) => fig.objects.find((o) => o.id === id)?.panel).filter(Boolean))].sort();
    const where = panels.length ? ` in panel${panels.length > 1 ? "s" : ""} ${panels.join(", ")}` : "";
    return [finding(fig, "effects.print", `${fig.name}: ${counts.transparency} partly see-through object${counts.transparency > 1 ? "s" : ""}${where} (e.g. faint gate fills or label boxes from flow plots). Fine in PDF and PNG; only a concern if the journal asks for EPS or PDF/X-1a.`, { subject: "effects", objects: [...new Set(ids)] })];
  }
  return [finding(fig, "effects.print", `${fig.name}: ${parts.join(", ")}. These may not print or convert as expected; check them in the PDF or flatten them in the source.`, { subject: "effects", objects: [...new Set(ids)] })];
}

// ---------- registry ----------

export const CHECK_FUNCS = {
  "layout.width": checkWidth,
  "typography.single_font": checkSingleFont,
  "typography.role_size": checkRoleSize,
  "typography.min_size": checkMinSize,
  "typography.panel_letter_style": checkPanelLetterStyle,
  "typography.panel_letter_position": checkPanelLetterPosition,
  "typography.outlines": checkOutlines,
  "typography.roles_review": checkRoleReview,
  "lines.stroke_width": checkStrokeWidths,
  "lines.ticks": checkTicks,
  "graphs.size_standard": checkGraphSizes,
  "graphs.row_alignment": checkRowAlignment,
  "graphs.unit_notation": checkUnits,
  "graphs.clipped_points": checkClippedPoints,
  "layout.grid": checkGrid,
  "layout.panel_sequence": checkPanelSequence,
  "colors.group_labels": checkGroupColors,
  "colors.red_green": checkRedGreen,
  "images.resolution": checkImages,
  "images.aspect": checkImageAspect,
  "layout.balance": checkPanelBalance,
  "ideas.template": checkTemplateIdeas,
  "ideas.legend": checkLegendWidth,
  "scitext.gene_italic": checkGeneItalic,
  "scitext.notation": checkNotation,
  "scitext.terminology": checkTerminology,
  "effects.print": checkEffects,
};

// Checks applied in this order when their level is auto (later ones rely on earlier ones).
export const AUTO_ORDER = ["typography.single_font", "typography.panel_letter_style", "typography.role_size", "typography.min_size", "lines.stroke_width", "lines.ticks"];

export function checkMeta(id) {
  return CHECKS.find((c) => c.id === id);
}
