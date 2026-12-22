import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import { importDocument, nodeText } from "../js/figure.js";
import { analyzeFigure, isCaption } from "../js/detect.js";
import { newProject, addFigures, processProject, acceptFinding, rejectFinding, serializeProject, loadProjectFile, acceptOps, attachPptx } from "../js/process.js";
import { figureToSVG } from "../js/export-svg.js";
import { figureToPDF } from "../js/export-pdf.js";
import { validateChangeList, instructionHeader, OPS } from "../js/changelist.js";
import { buildPackage, parseModelAnswer } from "../js/ai.js";
import { reportMarkdown, reportHTML } from "../js/report.js";
import { readPptx } from "../js/pptx.js";
import { pt2mm, boxW, boxH } from "../js/geom.js";
import { defaultTemplate } from "../js/template.js";
import { mergeText } from "../js/text-merge.js";

const fx = (n) => fs.readFileSync(new URL(`./fixtures/${n}`, import.meta.url));
const load = (n) => importDocument(fx(n), n);
// Most tests exercise the fixes themselves, so they run with the style fixes at "auto" level.
const STYLE_FIXES = ["typography.single_font", "typography.role_size", "typography.min_size", "typography.panel_letter_style", "lines.stroke_width", "lines.ticks", "layout.width"];
function autoTemplate() {
  const t = defaultTemplate();
  for (const id of STYLE_FIXES) t.levels[id] = "auto";
  t.tick.lengthMM = 2; // far from the fixtures' ~1.2 mm, so the tick rewrite is exercised
  t.styleSource = "template"; // enforce the template's role sizes and line widths
  return t;
}
function project(...names) {
  const p = newProject(autoTemplate());
  for (const n of names) addFigures(p, load(n));
  return processProject(p);
}
const texts = (f) => f.objects.filter((o) => o.type === "text");
const byText = (f, s) => texts(f).find((t) => nodeText(t) === s);

test("import rebuilds text lines with font, size and rotation", () => {
  const [f] = load("fig1_slide169.pdf");
  const yTitle = byText(f, "Tumor volume (mm³)");
  assert.ok(yTitle, "superscript kept in the same line");
  assert.equal(yTitle.angle, -90);
  assert.equal(yTitle.lines[0].runs[0].family, "Arial");
  assert.ok(Math.abs(yTitle.lines[0].runs[0].size - 10) < 0.01);
  assert.ok(f.log.some((l) => /redundant clip/.test(l.text)));
});

test("graphs, panels, roles and legends are detected", () => {
  const [f] = load("fig1_slide169.pdf");
  analyzeFigure(f);
  assert.equal(f.graphs.length, 3);
  assert.deepEqual(f.panels.map((p) => p.letter), ["A", "B", "C", "D"]);
  assert.equal(byText(f, "Time (h)").role, "axis_title");
  assert.equal(byText(f, "25").role, "tick_label");
  assert.equal(byText(f, "**").role, "annotation");
  assert.equal(byText(f, "n = 6").role, "annotation");
  assert.equal(byText(f, "c").role, "panel_letter");
  assert.equal(byText(f, "D").role, "panel_letter");
  const legend = texts(f).filter((t) => t.role === "legend").map(nodeText).sort();
  assert.deepEqual(legend, ["KO", "WT"]);
  assert.equal(f.images.length, 1);
});

test("auto fixes: width, role sizes, panel letters, strokes, ticks", () => {
  const p = project("fig1_slide169.pdf");
  const f = p.figures[0];
  assert.ok(Math.abs(pt2mm(f.page.w) - 175) < 0.01);
  for (const t of texts(f)) {
    const want = p.template.roles[t.role]?.size;
    if (want && !t.needsReview) assert.ok(Math.abs(t.lines[0].runs[0].size - want) < 0.01, `${nodeText(t)} ${t.role}`);
  }
  const letters = texts(f).filter((t) => t.role === "panel_letter");
  assert.deepEqual(letters.map(nodeText).sort(), ["A", "B", "C", "D"]);
  assert.ok(letters.every((t) => t.lines[0].runs[0].bold));
  for (const g of f.graphs) assert.ok(Math.abs(pt2mm(g.ticks.length) - 2) < 0.05, "tick length 2 mm");
  assert.ok(!f.findings.some((x) => x.check === "lines.ticks"));
  const axisWidths = f.graphs.flatMap((g) => g.members.axes).map((id) => f.objects.find((o) => o.id === id).stroke?.width);
  assert.ok(axisWidths.every((w) => Math.abs(w - 0.5) < 0.001));
});

test("flags and suggestions: red/green, resolution, gene italics, outlines, effects", () => {
  const p = project("fig1_slide169.pdf", "fig3_schematic.pdf");
  const [f1, f3] = p.figures;
  const checks = (f) => new Set(f.findings.map((x) => x.check));
  assert.ok(checks(f1).has("colors.red_green"));
  assert.ok(checks(f1).has("images.resolution"));
  assert.ok(checks(f1).has("scitext.gene_italic"));
  assert.ok(checks(f1).has("graphs.size_standard"));
  assert.ok(checks(f3).has("typography.outlines"));
  assert.ok(checks(f3).has("effects.print"));
  const size = f1.findings.find((x) => x.check === "graphs.size_standard");
  assert.match(size.message, /axis box [\d.]+ × [\d.]+ mm, nearest standard is [SML]/);
});

test("scale bar detection on microscopy images", () => {
  const p = project("fig4_microscopy.pdf");
  const f = p.figures[0];
  const bars = f.findings.filter((x) => x.check === "images.scale_bar");
  assert.equal(bars.length, 1, "only the image without a bar is flagged");
  assert.equal(bars[0].panel, "B");
  assert.ok(f.images.every((i) => i.kind === "microscopy"));
});

test("cross-figure: colors, terminology, units, panel sequence", () => {
  const p = project("fig1_slide169.pdf", "fig2_journal.pdf");
  const f2 = p.figures[1];
  const msgs = f2.findings.map((x) => x.message).join("\n");
  assert.match(msgs, /"WT" is grey/);
  assert.match(msgs, /"Control" — the manuscript mostly uses "Ctrl"/);
  assert.match(msgs, /"-\/-" — the manuscript mostly uses "KO"/);
  assert.match(msgs, /Time \(h\)/);
  assert.match(msgs, /panel letter C missing/);
});

test("accepting a graph size resizes the axis box and keeps text styles", () => {
  const p = project("fig2_journal.pdf");
  const f = p.figures[0];
  const sug = f.findings.find((x) => x.check === "graphs.size_standard" && x.message.includes("nearest standard is M"));
  const gid = sug.ops[0].graph;
  const tickBefore = f.graphs.find((x) => x.id === gid).ticks.length;
  acceptFinding(p, sug);
  processProject(p);
  const f2 = p.figures[0];
  const g = f2.graphs.find((x) => x.id === gid);
  assert.ok(g, "graph keeps its id after resizing");
  assert.ok(Math.abs(pt2mm(boxW(g.axisBox)) - 35) < 0.2 && Math.abs(pt2mm(boxH(g.axisBox)) - 28) < 0.2, `axis box ${pt2mm(boxW(g.axisBox))}x${pt2mm(boxH(g.axisBox))}`);
  for (const id of g.members.tickLabels) assert.equal(f2.objects.find((o) => o.id === id).lines[0].runs[0].size, p.template.roles.tick_label.size);
  assert.ok(Math.abs(g.ticks.length - tickBefore) < 0.1, "tick length unchanged by resize");
  assert.ok(!f2.findings.some((x) => x.key === sug.key));
  assert.ok(f2.log.some((l) => l.kind === "accepted"));
});

test("rejected suggestions stay rejected; project file round-trips deterministically", () => {
  const p = project("fig2_journal.pdf");
  const f = p.figures[0];
  const s = f.findings.find((x) => x.check === "scitext.notation");
  rejectFinding(p, s);
  const t = f.findings.find((x) => x.check === "scitext.gene_italic");
  acceptFinding(p, t);
  processProject(p);
  assert.equal(p.figures[0].findings.find((x) => x.key === s.key).status, "rejected");
  const svg1 = figureToSVG(p.figures[0]);
  const json = JSON.parse(JSON.stringify(serializeProject(p)));
  const p2 = loadProjectFile(json);
  addFigures(p2, load("fig2_journal.pdf"));
  processProject(p2);
  assert.equal(figureToSVG(p2.figures[0]), svg1);
});

test("SVG export: named groups, mm size, text as text, few clips", () => {
  const p = project("fig1_slide169.pdf");
  const f = p.figures[0];
  const svg = figureToSVG(f);
  assert.match(svg, /width="175mm"/);
  assert.match(svg, /data-name="Panel A"/);
  assert.match(svg, /data-name="Panel A \/ Graph 1"/);
  assert.match(svg, /data-name="Axis labels"/);
  assert.match(svg, /id="Panel_A_x2F_Graph_1"/);
  assert.equal((svg.match(/<text /g) || []).length, texts(f).length);
  assert.ok((svg.match(/<clipPath/g) || []).length <= 6);
  assert.ok(!/NaN|undefined/.test(svg));
  const panel = figureToSVG(f, { panelId: "panel_B" });
  assert.match(panel, /data-name="Panel B"/);
  assert.ok(!/data-name="Panel A"/.test(panel));
});

test("PDF export embeds fonts, keeps text editable and positions exact", () => {
  const p = project("fig1_slide169.pdf");
  const f = p.figures[0];
  const { bytes } = figureToPDF(f);
  const [back] = importDocument(bytes, "back.pdf");
  assert.equal(texts(back).length, texts(f).length);
  for (const t of texts(f)) {
    const m = texts(back).find((x) => nodeText(x) === nodeText(t) && Math.abs(x.bbox[0] - t.bbox[0]) < 0.5 && Math.abs(x.bbox[1] - t.bbox[1]) < 0.5);
    assert.ok(m, `text ${nodeText(t)} at same position`);
  }
  assert.ok(Math.abs(back.page.w - f.page.w) < 0.01);
});

test("SVG input matches PDF input", () => {
  const a = load("fig2_journal.pdf")[0], b = load("fig2_journal.svg")[0];
  analyzeFigure(a);
  analyzeFigure(b);
  assert.equal(b.graphs.length, a.graphs.length);
  assert.deepEqual(texts(b).map(nodeText).sort(), texts(a).map(nodeText).sort());
  for (let i = 0; i < a.graphs.length; i++) a.graphs[i].axisBox.forEach((v, k) => assert.ok(Math.abs(v - b.graphs[i].axisBox[k]) < 0.6));
});

test("change list validation and AI package", () => {
  const p = project("fig2_journal.pdf");
  const f = p.figures[0];
  const t = byText(f, "Viability (%)");
  const ok = validateChangeList([
    { op: "set_role", figure: f.id, id: t.id, role: "axis_title" },
    { op: "set_text", figure: f.id, id: t.id, text: "Viability (% of control)" },
    { op: "set_label_color", figure: "*", label: "WT", color: "#000000" },
    { op: "assign_graph_size", figure: f.id, graph: f.graphs[0].id, size: "M" },
    { op: "rename_group", figure: f.id, id: f.graphs[0].id, name: "Viability curve" },
  ], p);
  assert.ok(ok.ok, ok.errors.join("; "));
  const bad = validateChangeList([
    { op: "set_role", figure: f.id, id: "nope", role: "axis_title" },
    { op: "set_role", figure: f.id, id: t.id, role: "bogus" },
    { op: "explode", figure: f.id },
    { op: "assign_graph_size", figure: f.id, graph: f.graphs[0].id, size: "XL" },
    { op: "set_text", figure: f.id, id: t.id, text: "x", extra: 1 },
  ], p);
  assert.equal(bad.results.filter((r) => !r.ok).length, 5);
  const header = instructionHeader(p.template);
  for (const op of OPS) assert.ok(header.includes(op), op);
  const pkg = buildPackage(p);
  assert.equal(pkg.figures[0].texts.length, texts(f).length);
  assert.deepEqual(parseModelAnswer('Here you go:\n```json\n[{"op":"set_role"}]\n```'), [{ op: "set_role" }]);
  acceptOps(p, ok.results.map((r) => r.op), "ai");
  processProject(p);
  const f2 = p.figures[0];
  assert.ok(byText(f2, "Viability (% of control)"));
  assert.equal(f2.graphs.find((g) => g.id === f.graphs[0].id).name, "Viability curve");
  assert.equal(p.colorMap.wt, "#000000");
  assert.match(figureToSVG(f2), /data-name="Viability curve"/);
});

test("PPTX names become groups", async () => {
  const p = newProject();
  addFigures(p, load("fig3_schematic.pdf"));
  const px = await readPptx(fx("fig3_schematic.pptx"));
  assert.equal(px.slides.length, 1);
  assert.ok(Math.abs(px.slideW - 85 * 72 / 25.4) < 0.5);
  assert.equal(attachPptx(p, px, "fig3_schematic.pptx"), 1);
  processProject(p);
  const f = p.figures[0];
  const grp = f.groups.find((g) => g.name === "Signaling cascade");
  assert.ok(grp, "group from PPTX");
  assert.ok(grp.members.length >= 6);
  assert.match(figureToSVG(f), /data-name="Signaling cascade"/);
});

test("reports list auto, accepted, rejected and flagged items", () => {
  const p = project("fig1_slide169.pdf", "fig2_journal.pdf");
  const md = reportMarkdown(p);
  assert.match(md, /### Changed automatically/);
  assert.match(md, /### Still flagged/);
  assert.match(md, /### Group colors/);
  assert.match(reportHTML(p), /<h2>fig2_journal<\/h2>/);
});

test("template levels change behaviour (auto -> suggest, off)", () => {
  const tpl = defaultTemplate();
  tpl.levels["typography.role_size"] = "suggest";
  tpl.levels["colors.red_green"] = "off";
  const p = newProject(tpl);
  addFigures(p, load("fig1_slide169.pdf"));
  processProject(p);
  const f = p.figures[0];
  assert.ok(f.findings.some((x) => x.check === "typography.role_size" && x.status === "pending"));
  assert.ok(!f.findings.some((x) => x.check === "colors.red_green"));
});

test("legend stays with its graph after a resize", () => {
  const p = project("fig1_slide169.pdf");
  const g = p.figures[0].graphs.find((x) => x.members.legend.length);
  acceptFinding(p, p.figures[0].findings.find((x) => x.check === "graphs.size_standard" && x.ops.some((o) => o.graph === g.id)));
  processProject(p);
  const f = p.figures[0];
  const g2 = f.graphs.find((x) => x.id === g.id);
  const legendTexts = texts(f).filter((t) => t.role === "legend").map((t) => t.id);
  assert.ok(legendTexts.length === 2 && legendTexts.every((id) => g2.members.legend.includes(id)));
  assert.ok(f.graphs.filter((x) => x.id !== g.id).every((x) => !x.members.legend.length));
});

// Synthetic glyphs as the PDF importer produces them (Arial-like advances, y-down baseline).
function glyphs(spec) {
  let seq = 0;
  return spec.flatMap(([text, x, y, size, extra = {}]) => {
    let cx = x;
    return [...text].map((ch) => {
      const adv = (ch === " " ? 0.28 : 0.56) * size;
      const g = { seq: seq++, ch, x: cx, y, adv, size, angle: 0, family: "Arial", bold: false, italic: false, color: "#000000", alpha: 1, ...extra };
      cx += adv;
      return g;
    });
  });
}
const runs = (n) => n.lines.map((l) => l.runs.map((r) => [r.text, r.shift]));

test("text rebuild: mid-line superscripts and subscripts join their line", () => {
  // "KRN+ T cell": the + is smaller and raised, in the middle of the line.
  const gs = glyphs([["KRN", 10, 50, 10], ["+", 26.8, 47, 6.7], [" T cell", 30.6, 50, 10], ["SUV", 10, 80, 10], ["tot", 26.8, 82, 7], [")", 37, 80, 10]]);
  // An unrelated label elsewhere at almost the same height must not capture the superscript.
  gs.push(...glyphs([["Other", 300, 47.5, 10]]).map((g) => ({ ...g, seq: g.seq + 100 })));
  const texts = mergeText(gs).map((n) => [nodeText(n), runs(n)]);
  const krn = texts.find(([t]) => t.startsWith("KRN"));
  assert.equal(krn[0], "KRN+ T cell");
  assert.deepEqual(krn[1][0].find(([t]) => t === "+"), ["+", "super"]);
  const suv = texts.find(([t]) => t.startsWith("SUV"));
  assert.equal(suv[0], "SUVtot)");
  assert.deepEqual(suv[1][0].find(([t]) => t === "tot"), ["tot", "sub"]);
});

test("text rebuild: tick labels placed in one run are split per number", () => {
  // Prism-style x tick labels "8 10 12" with gaps but no space glyphs.
  const gs = glyphs([["8", 0, 100, 8.7], ["10", 9.9, 100, 8.7], ["12", 22.2, 100, 8.7], ["Time (days)", 0, 120, 8.7]]);
  const texts = mergeText(gs).map(nodeText).sort();
  assert.deepEqual(texts, ["10", "12", "8", "Time (days)"]);
});

test("text rebuild: symbol-font legend markers become separate swatches", () => {
  const gs = glyphs([["", 0, 50, 7, { family: "Wingdings", color: "#fb0207" }], [" Control", 5.4, 50, 7, { color: "#fb0207" }]]);
  const nodes = mergeText(gs);
  const marker = nodes.find((n) => n.marker);
  const label = nodes.find((n) => !n.marker);
  assert.ok(marker, "marker split off");
  assert.equal(nodeText(label), "Control");
});

test("default template changes nothing visible until suggestions are accepted", () => {
  const p = newProject();
  addFigures(p, load("fig1_slide169.pdf"));
  processProject(p);
  const f = p.figures[0];
  assert.ok(!f.log.some((l) => l.kind === "auto" && l.check), "no style fix applied on import");
  const pending = f.findings.filter((x) => x.status === "pending").map((x) => x.check);
  for (const id of ["layout.width", "typography.role_size"]) assert.ok(pending.includes(id), id);
  assert.ok(!pending.includes("lines.ticks"), "short, consistent ticks are left alone");
  assert.ok(Math.abs(pt2mm(f.page.w) - 175) > 1, "width untouched");
  for (const x of f.findings.filter((y) => y.status === "pending")) acceptFinding(p, x);
  processProject(p);
  assert.ok(Math.abs(pt2mm(p.figures[0].page.w) - 175) < 0.01, "width applied after accept");
});

test("templates saved before version 2 get suggestions instead of silent fixes", () => {
  const old = { ...defaultTemplate(), version: 1, levels: { ...defaultTemplate().levels, "typography.role_size": "auto", "layout.width": "auto" } };
  const p = newProject(old);
  assert.equal(p.template.levels["typography.role_size"], "suggest");
  assert.equal(p.template.levels["layout.width"], "suggest");
});

test("default style source: sizes follow the figures, only outliers are suggested", () => {
  const p = newProject();
  addFigures(p, load("fig1_slide169.pdf"));
  processProject(p);
  const f = p.figures[0];
  const ref = p.context.styles;
  // No suggestion to shrink everything to the template's 6–7 pt.
  const sizes = f.findings.find((x) => x.check === "typography.role_size");
  if (sizes) for (const op of sizes.ops.filter((o) => o.op === "set_style")) assert.ok(Object.values(ref.roleSizes).some((v) => Math.abs(Math.max(v, p.template.minTextSize) - op.size) < 0.01), "targets come from the figures");
  const lines = f.findings.filter((x) => x.check === "lines.stroke_width");
  for (const x of lines) assert.ok(!/template/.test(x.message));
});

test("an error bar ending on the x axis is data, not an inward tick", () => {
  // Axes 1.15 pt with outward ticks; a 0.57 pt green error bar ends exactly on the x axis.
  const ticks = [20, 40, 60, 80].map((x) => `<line x1="${x}" y1="100" x2="${x}" y2="104" stroke="#000" stroke-width="1.15"/>`).join("")
    + [20, 40, 60, 80].map((y) => `<line x1="16" y1="${y}" x2="20" y2="${y}" stroke="#000" stroke-width="1.15"/>`).join("");
  const texts = [20, 40, 60, 80].map((x, i) => `<text x="${x}" y="112" font-family="Arial" font-size="7" text-anchor="middle">${i * 5}</text>`).join("")
    + [20, 40, 60, 80].map((y, i) => `<text x="13" y="${y + 2}" font-family="Arial" font-size="7" text-anchor="end">${(4 - i) * 5}</text>`).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120" viewBox="0 0 120 120">
    <line x1="20" y1="10" x2="20" y2="100" stroke="#000" stroke-width="1.15"/>
    <line x1="20" y1="100" x2="100" y2="100" stroke="#000" stroke-width="1.15"/>
    ${ticks}${texts}
    <line x1="70" y1="92" x2="70" y2="100" stroke="#2b8a3e" stroke-width="0.57"/>
    <circle cx="70" cy="92" r="2" fill="#2b8a3e"/></svg>`;
  const p = newProject();
  addFigures(p, importDocument(Buffer.from(svg), "errbar.svg"));
  processProject(p);
  const f = p.figures[0];
  assert.equal(f.graphs.length, 1);
  assert.equal(f.graphs[0].ticks.dir, "out");
  assert.ok(!f.graphs[0].ticks.x.some((t) => Math.abs(t.at - 70) < 1), "the error bar is not a tick");
  assert.ok(!f.findings.some((x) => /while most axis lines are/.test(x.message)), "no axis-width suggestion for the error bar");
});

test("the figure legend under the panels belongs to no panel", () => {
  const fig = { page: { w: 500, h: 400 } };
  const t = (text, bbox) => ({ type: "text", bbox, lines: [{ runs: [{ text }] }], text });
  const caption = t("Figure 1. Neutrophil elastase PET tracks joint inflammation.", [10, 280, 490, 300]);
  assert.equal(isCaption(fig, caption), true);
  assert.equal(isCaption(fig, t("Time (days)", [40, 250, 90, 258])), false, "an axis title is not a caption");
  assert.equal(isCaption(fig, t("Figure 1", [40, 250, 90, 258])), false, "a narrow label is not a caption");
});

test("figure legend: rewrap to a width, justified, keeping bold and superscripts", async () => {
  const { captionRuns, layoutCaption } = await import("../js/caption.js");
  const base = { family: "Arial", bold: false, italic: false, size: 7, color: "#000000", alpha: 1, shift: null };
  const words = "Neutrophil elastase PET tracks joint inflammation in KRN T cell transfer arthritis and more words to wrap".split(" ");
  const t = { type: "text", angle: 0, anchor: "start", lines: [
    { x: 10, y: 100, w: 0, runs: [{ ...base, bold: true, text: "Figure 1." }, { ...base, text: " " + words.slice(0, 6).join(" ") }] },
    { x: 10, y: 109, w: 0, runs: [{ ...base, text: words.slice(6).join(" ") + " [" }, { ...base, size: 4.7, shift: "super", text: "11" }, { ...base, text: "C]NES" }] },
  ] };
  const runs = captionRuns(t);
  assert.ok(runs.some((r) => r.bold && r.text === "Figure 1."));
  layoutCaption(t, runs, { x: 20, width: 150, justify: true });
  assert.ok(t.lines.length >= 2);
  assert.ok(t.lines.every((l) => l.x === 20));
  assert.ok(Math.abs(t.lines[1].y - t.lines[0].y - 9) < 0.01, "line spacing kept");
  for (const l of t.lines.slice(0, -1)) assert.ok(l.ws > 0 && Math.abs(l.w - 150) < 0.5, "justified lines fill the width");
  assert.ok(!t.lines.at(-1).ws, "last line ragged");
  assert.equal(t.lines.map((l) => l.runs.map((r) => r.text).join("")).join(" ").replace(/\s+/g, " "), runs.map((r) => r.text).join("").replace(/\s+/g, " "), "no text lost");
  assert.ok(t.lines.flatMap((l) => l.runs).some((r) => r.shift === "super" && r.text === "11"));
  assert.ok(t.bbox[2] <= 170.5 && t.bbox[0] >= 19.5);
});

test("PowerPoint export: one slide per figure with SVG and PNG", async () => {
  const { figuresToPPTX } = await import("../js/export-pptx.js");
  const JSZip = (await import("jszip")).default;
  const p = project("fig2_journal.pdf", "fig3_schematic.pdf");
  const bytes = await figuresToPPTX(p.figures, { templateBytes: fs.readFileSync(new URL("../presets/Harmonize_template_175mm.pptx", import.meta.url)) });
  const z = await JSZip.loadAsync(bytes);
  const pres = await z.file("ppt/presentation.xml").async("string");
  assert.equal((pres.match(/<p:sldId /g) || []).length, 2);
  for (const n of [1, 2]) {
    assert.ok(z.file(`ppt/slides/slide${n}.xml`) && z.file(`ppt/media/harmonize${n}.png`) && z.file(`ppt/media/harmonize${n}.svg`));
    const slide = await z.file(`ppt/slides/slide${n}.xml`).async("string");
    const f = p.figures[n - 1];
    assert.match(slide, new RegExp(`cx="${Math.round(f.page.w * 12700)}" cy="${Math.round(f.page.h * 12700)}"`), "true size");
  }
  assert.ok(!z.file("ppt/notesSlides/notesSlide1.xml"), "template sample slide removed");
  const types = await z.file("[Content_Types].xml").async("string");
  assert.match(types, /Extension="svg"/);
  assert.ok(!/notesSlide1/.test(types));
});

test("an image's transparency (SMask) is kept, not shown as black", async () => {
  const mupdf = await import("mupdf");
  const [f] = load("smask_image.pdf");
  const img = f.objects.find((o) => o.type === "image");
  const px = new mupdf.Image(img.data).toPixmap();
  const a = [...px.getPixels()].filter((_, i) => i % 4 === 3);
  assert.deepEqual(a, [0, 0, 255, 255, 0, 0, 255, 255], "left half transparent, right half opaque");
  // And in the exported PDF the transparent half shows the white page.
  const doc = mupdf.Document.openDocument(figureToPDF(f).bytes, "application/pdf");
  const page = doc.loadPage(0).toPixmap(mupdf.Matrix.identity, mupdf.ColorSpace.DeviceRGB, false);
  const p = page.getPixels().slice(), st = page.getStride();
  assert.equal(p[50 * st + 70 * 3], 255, "transparent part is white");
  assert.equal(p[50 * st + 130 * 3], 0, "opaque part stays black");
});

test("data points cut by the plot clip can be shown whole", () => {
  // A bar graph whose plot-area clip cuts the top point in half (as Prism EMF → PowerPoint PDF does).
  const ticks = [20, 40, 60, 80].map((x) => `<line x1="${x}" y1="100" x2="${x}" y2="104" stroke="#000" stroke-width="1"/>`).join("")
    + [20, 40, 60, 80].map((y) => `<line x1="16" y1="${y}" x2="20" y2="${y}" stroke="#000" stroke-width="1"/>`).join("");
  const texts = [20, 40, 60, 80].map((x, i) => `<text x="${x}" y="112" font-family="Arial" font-size="7" text-anchor="middle">${i}</text>`).join("")
    + [20, 40, 60, 80].map((y, i) => `<text x="13" y="${y + 2}" font-family="Arial" font-size="7" text-anchor="end">${(4 - i) * 25}</text>`).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120" viewBox="0 0 120 120">
    <defs><clipPath id="plot"><rect x="20" y="20" width="80" height="80"/></clipPath></defs>
    <line x1="20" y1="10" x2="20" y2="100" stroke="#000"/><line x1="20" y1="100" x2="100" y2="100" stroke="#000"/>
    ${ticks}${texts}
    <g clip-path="url(#plot)"><circle cx="50" cy="20" r="2.5" fill="#000"/><circle cx="60" cy="60" r="2.5" fill="#000"/><circle cx="70" cy="62" r="2.5" fill="#000"/></g></svg>`;
  const p = newProject();
  addFigures(p, importDocument(Buffer.from(svg), "clip.svg"));
  processProject(p);
  const f = p.figures[0];
  const x = f.findings.find((y) => y.check === "graphs.clipped_points");
  assert.ok(x, "suggestion offered");
  assert.equal(x.ops[0].ids.length, 1, "only the cut point");
  acceptFinding(p, x);
  processProject(p);
  const o = p.figures[0].objects.find((y) => y.id === x.ops[0].ids[0]);
  assert.equal((o.clip || []).length, 0, "the point is no longer clipped");
});

test("a graph is painted where its plot was, not where an early label assigned to it was", async () => {
  const { buildTree, leaves } = await import("../js/structure.js");
  // A pasted SVG: white background (index 1) painted before the plot (2, 3); a label from elsewhere (0)
  // was assigned to the graph as its title.
  const ids = ["label", "bg", "dots", "axis"];
  const fig = {
    name: "t", objects: ids.map((id) => ({ id, type: "path" })), groups: [],
    panels: [{ id: "panel_D", letter: "D", name: "Panel D", members: ids }],
    graphs: [{ id: "g", name: "Panel D / Graph 1", panel: "D", members: { data: ["dots"], axes: ["axis"], title: ["label"] } }],
  };
  const order = [...leaves(buildTree(fig))].map((l) => l.id);
  assert.ok(order.indexOf("bg") < order.indexOf("dots"), `background under the plot: ${order.join(", ")}`);
});

test("bar outlines standing on the axis are not ticks (open ∩ or closed)", async () => {
  const { findSegments } = await import("../js/detect.js");
  const stroke = { color: "#000000", width: 0.57, alpha: 1 };
  const open = { id: "bar", type: "path", stroke, d: [["M", 10, 100], ["L", 10, 96], ["L", 18, 96], ["L", 18, 100]] };
  const tick = { id: "tick", type: "path", stroke, d: [["M", 30, 100], ["L", 30, 103]] };
  const segs = findSegments([open, tick]);
  assert.ok(segs.filter((s) => s.obj === "bar").every((s) => s.closed), "bar sides marked as a shape");
  assert.ok(segs.filter((s) => s.obj === "tick").every((s) => !s.closed), "a lone tick stays a tick");
});

test("a superscript is measured at its own size, as it is drawn", async () => {
  const { measureRun } = await import("../js/fonts.js");
  const r = { text: "b", size: 6.72, family: "Arial" };
  assert.equal(measureRun({ ...r, shift: "super" }), measureRun(r));
});

test("short minor ticks on a log axis are not counted as uneven ticks", async () => {
  const { detectGraphs } = await import("../js/detect.js");
  const stroke = { color: "#000000", width: 1, alpha: 1 };
  const line = (id, x1, y1, x2, y2) => ({ id, type: "path", stroke, d: [["M", x1, y1], ["L", x2, y2]], bbox: [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)] });
  const objs = [line("y", 50, 10, 50, 110), line("x", 50, 110, 150, 110)];
  for (let i = 0; i <= 4; i++) objs.push(line("M" + i, 45, 110 - i * 25, 50, 110 - i * 25));
  for (let i = 0; i < 4; i++) for (const k of [8, 15]) objs.push(line(`m${i}_${k}`, 47.5, 110 - i * 25 - k, 50, 110 - i * 25 - k));
  for (let i = 0; i <= 4; i++) objs.push(line("X" + i, 50 + i * 25, 110, 50 + i * 25, 115));
  const fig = { objects: objs, page: { w: 200, h: 200 } };
  const [g] = detectGraphs(fig, []).graphs;
  assert.ok(Math.abs(g.ticks.length - 5) < 0.01, "tick length is the major length");
  assert.equal(g.ticks.y.filter((t) => t.minor).length, 8);
});

test("accepting a suggestion that came back with new changes is not ignored", async () => {
  const { newProject, acceptFinding, decisionsFor } = await import("../js/process.js");
  const p = newProject();
  const f1 = { figure: "f", key: "typography.role_size|f|size", check: "typography.role_size", message: "a", ops: [{ op: "set_style", id: "t1", size: 7 }] };
  acceptFinding(p, f1);
  acceptFinding(p, f1); // the same again: stored once
  acceptFinding(p, { ...f1, ops: [{ op: "set_style", id: "t2", size: 7 }] });
  const keys = decisionsFor(p, "f").accepted.map((a) => a.key);
  assert.deepEqual(keys, ["typography.role_size|f|size", "typography.role_size|f|size#2"]);
});
