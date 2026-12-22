// Style template: role styles, line styles, size standards, widths and check levels.
// Saved and loaded as JSON; reused across all figures of a manuscript.

export const CHECKS = [
  { id: "typography.single_font", area: "Typography", label: "Single font family across the figure", level: "suggest" },
  { id: "typography.role_size", area: "Typography", label: "Text size matches role style", level: "suggest" },
  { id: "typography.min_size", area: "Typography", label: "No text below minimum size", level: "suggest" },
  { id: "typography.panel_letter_style", area: "Typography", label: "Panel letters same size, weight and case", level: "suggest" },
  { id: "typography.panel_letter_position", area: "Typography", label: "Panel letters in consistent position relative to panel", level: "suggest" },
  { id: "typography.outlines", area: "Typography", label: "Text converted to outlines", level: "flag" },
  { id: "typography.roles_review", area: "Typography", label: "Text roles the heuristics are unsure about", level: "flag" },
  { id: "lines.stroke_width", area: "Lines", label: "Stroke widths match role style and minimum", level: "suggest" },
  { id: "lines.ticks", area: "Lines", label: "Tick length and direction consistent", level: "suggest" },
  { id: "graphs.size_standard", area: "Graphs", label: "Axis box matches nearest size standard", level: "suggest" },
  { id: "graphs.row_alignment", area: "Graphs", label: "Graphs in the same row aligned on x-axis baseline", level: "suggest" },
  { id: "graphs.clipped_points", area: "Graphs", label: "Data points cut off at the edge of the plot", level: "suggest" },
  { id: "graphs.unit_notation", area: "Graphs", label: "Unit notation consistent, e.g. \"Time (h)\" vs \"Time [h]\"", level: "suggest" },
  { id: "layout.width", area: "Layout", label: "Total width is an allowed column width", level: "suggest" },
  { id: "layout.grid", area: "Layout", label: "Even white space between panels in a row", level: "suggest" },
  { id: "layout.balance", area: "Layout", label: "Short panels centred next to taller neighbours", level: "suggest" },
  { id: "layout.panel_sequence", area: "Layout", label: "Panel letters sequential without gaps", level: "flag" },
  { id: "colors.group_labels", area: "Colors", label: "Same group label uses same color across panels", level: "suggest" },
  { id: "colors.red_green", area: "Colors", label: "Red and green used together for comparison", level: "flag" },
  { id: "images.aspect", area: "Images", label: "Images are not stretched or squeezed", level: "flag" },
  { id: "images.resolution", area: "Images", label: "Effective resolution at least 300 ppi (600 for line art)", level: "flag" },
  { id: "images.scale_bar", area: "Images", label: "Microscopy images have a scale bar", level: "flag" },
  { id: "scitext.gene_italic", area: "Scientific text", label: "Gene symbols italic, protein names roman", level: "suggest" },
  { id: "scitext.notation", area: "Scientific text", label: "Consistent p-value and \"n =\" notation", level: "suggest" },
  { id: "scitext.terminology", area: "Scientific text", label: "Consistent group terminology (e.g. Ctrl vs Control)", level: "suggest" },
  { id: "ideas.template", area: "Ideas (optional)", label: "Try the template's fixed text sizes and line widths", level: "suggest" },
  { id: "ideas.legend", area: "Ideas (optional)", label: "Figure legend as wide as the figure", level: "suggest" },
  { id: "effects.print", area: "Effects", label: "Shadows, gradients, transparency that may not print", level: "flag" },
];

export const LEVELS = ["auto", "suggest", "flag", "off"];

export function defaultTemplate() {
  return {
    name: "Default",
    version: 4,
    // "figures": sizes and line widths follow what most of your figures already use (only outliers are
    // suggested); "template": the role sizes and line widths below are enforced.
    styleSource: "figures",
    fontFamily: "Arial",
    minTextSize: 6,
    minLineWidth: 0.25,
    roles: {
      // The lab's look (printed at 175 mm), from Prism graphs as the user likes them: larger than the
      // generic 6-8 pt journal sizes of the first build spec.
      panel_letter: { size: 12, bold: true, uppercase: true },
      axis_title: { size: 10, bold: null },
      tick_label: { size: 8, bold: null },
      legend: { size: 7, bold: null },
      annotation: { size: 7, bold: null },
      graph_title: { size: 10, bold: null },
      schematic: { size: 9, bold: null },
    },
    lines: {
      axis: { width: 0.5, mode: "exact" },
      data: { width: 0.75, mode: "exact" },
      annotation: { width: 0.5, mode: "exact" },
      schematic: { width: 0.5, mode: "minimum" },
    },
    // Short ticks by default; graphs that already agree with each other are left alone (see checkTicks).
    tick: { lengthMM: 1, direction: "out" },
    widths: [
      { name: "Single column", mm: 85 },
      { name: "1.5 column", mm: 120, optional: true },
      { name: "Double column", mm: 175 },
    ],
    widthTolerance: 1,
    graphSizes: [
      { name: "S", w: 25, h: 25 },
      { name: "M", w: 35, h: 28 },
      { name: "L", w: 50, h: 35 },
    ],
    graphSizeTolerance: 1.5,
    aspectTolerance: 0.15,
    panelLetterOffset: null, // {x, y} in mm relative to panel content top-left; null = consistency only
    notation: { p: "P", pSpaces: true, n: "n", nSpaces: true, units: null },
    images: { minPPI: 300, minPPILineArt: 600 },
    terminology: [
      ["Control", "Ctrl", "Ctl", "Con", "Cont", "Ctrl."],
      ["KO", "-/-", "knockout", "Knockout"],
      ["WT", "wt", "Wild type", "Wild-type", "wild-type", "wildtype", "+/+"],
      ["Vehicle", "Veh", "veh", "Veh."],
      ["Untreated", "Untr", "UT", "untr."],
    ],
    geneSymbols: [],
    proteinNames: [],
    levels: Object.fromEntries(CHECKS.map((c) => [c.id, c.level])),
  };
}

// Merge a loaded template over the defaults so older files keep working.
const FORMER_AUTO = ["typography.single_font", "typography.role_size", "typography.min_size", "typography.panel_letter_style", "lines.stroke_width", "lines.ticks", "layout.width"];
const OLD_GRAPH_SIZES = [
  [{ name: "S", w: 25, h: 20 }, { name: "M", w: 35, h: 28 }, { name: "L", w: 50, h: 35 }],
  [{ name: "S", w: 25.3, h: 25.3 }, { name: "M", w: 35, h: 28 }, { name: "L", w: 50, h: 35 }],
].map((x) => JSON.stringify(x));

export function normalizeTemplate(t) {
  const d = defaultTemplate();
  if (!t || typeof t !== "object") return d;
  const out = { ...d, ...t };
  out.roles = { ...d.roles };
  for (const k of Object.keys(d.roles)) out.roles[k] = { ...d.roles[k], ...(t.roles?.[k] || {}) };
  out.lines = { ...d.lines };
  for (const k of Object.keys(d.lines)) out.lines[k] = { ...d.lines[k], ...(t.lines?.[k] || {}) };
  out.tick = { ...d.tick, ...(t.tick || {}) };
  out.notation = { ...d.notation, ...(t.notation || {}) };
  out.images = { ...d.images, ...(t.images || {}) };
  out.levels = { ...d.levels, ...(t.levels || {}) };
  // Version 2: style fixes are suggestions you see before they apply, not silent auto fixes.
  if (!(t.version >= 2)) {
    for (const id of FORMER_AUTO) if (out.levels[id] === "auto") out.levels[id] = "suggest";
    out.version = 2;
  }
  // Version 3: default ticks 1 mm instead of 2 mm.
  if (!(t.version >= 3)) {
    if (out.tick.lengthMM === 2) out.tick = { ...out.tick, lengthMM: d.tick.lengthMM };
    out.version = 3;
  }
  // Version 4: text sizes from the lab's own figures instead of the spec's 6-8 pt. A saved template that
  // still has the old untouched sizes gets the new ones; sizes someone changed stay.
  if (!(t.version >= 4)) {
    const OLD = { panel_letter: 8, axis_title: 7, tick_label: 6, legend: 6, annotation: 6, graph_title: 7, schematic: 7 };
    for (const [k, v] of Object.entries(OLD)) if (out.roles[k].size === v) out.roles[k] = { ...out.roles[k], size: d.roles[k].size };
    out.version = 4;
  }
  // Templates saved with the first, untouched size defaults get the current ones.
  if (OLD_GRAPH_SIZES.includes(JSON.stringify(t.graphSizes))) {
    out.graphSizes = d.graphSizes;
    if (t.graphSizeTolerance === 1) out.graphSizeTolerance = d.graphSizeTolerance;
  }
  return out;
}

export function level(template, checkId) {
  return template.levels?.[checkId] || CHECKS.find((c) => c.id === checkId)?.level || "flag";
}

export function allowedWidths(template) {
  return template.widths.map((w) => w.mm).filter((v) => v > 0);
}

// Values shared with figure sources (matplotlib, Plotly, the lab's apps).
export function sharedValues(template) {
  return {
    fontFamily: template.fontFamily,
    fontSizes: Object.fromEntries(Object.entries(template.roles).map(([k, v]) => [k, v.size])),
    lineWidths: Object.fromEntries(Object.entries(template.lines).map(([k, v]) => [k, v.width])),
    tickLengthMM: template.tick.lengthMM,
    tickDirection: template.tick.direction,
    widthsMM: allowedWidths(template),
    graphSizesMM: template.graphSizes,
  };
}

export function mplRcParams(template) {
  const v = sharedValues(template);
  const ptPerMM = 72 / 25.4;
  return [
    "# Harmonize template values for matplotlib (generated)",
    "import matplotlib as mpl",
    "mpl.rcParams.update({",
    `    'font.family': 'sans-serif',`,
    `    'font.sans-serif': ['${v.fontFamily}', 'Helvetica', 'DejaVu Sans'],`,
    `    'svg.fonttype': 'none',      # keep text as text in SVG`,
    `    'pdf.fonttype': 42,          # embed TrueType, text stays editable`,
    `    'ps.fonttype': 42,`,
    `    'font.size': ${v.fontSizes.axis_title},`,
    `    'axes.labelsize': ${v.fontSizes.axis_title},`,
    `    'axes.titlesize': ${v.fontSizes.graph_title},`,
    `    'xtick.labelsize': ${v.fontSizes.tick_label},`,
    `    'ytick.labelsize': ${v.fontSizes.tick_label},`,
    `    'legend.fontsize': ${v.fontSizes.legend},`,
    `    'axes.linewidth': ${v.lineWidths.axis},`,
    `    'xtick.major.width': ${v.lineWidths.axis},`,
    `    'ytick.major.width': ${v.lineWidths.axis},`,
    `    'xtick.major.size': ${(v.tickLengthMM * ptPerMM).toFixed(2)},`,
    `    'ytick.major.size': ${(v.tickLengthMM * ptPerMM).toFixed(2)},`,
    `    'xtick.direction': '${v.tickDirection}',`,
    `    'ytick.direction': '${v.tickDirection}',`,
    `    'lines.linewidth': ${v.lineWidths.data},`,
    `    'errorbar.capsize': 2,`,
    `    'axes.spines.top': False,`,
    `    'axes.spines.right': False,`,
    `    'legend.frameon': False,`,
    "})",
    "",
    "MM = 1 / 25.4  # inches per mm",
    `# Axis box sizes (mm): ${v.graphSizesMM.map((s) => `${s.name} ${s.w}x${s.h}`).join(", ")}`,
    `# Figure widths (mm): ${v.widthsMM.join(", ")}`,
    "",
  ].join("\n");
}

export function plotlyPreset(template) {
  const v = sharedValues(template);
  const px = (pt) => +(pt * (96 / 72)).toFixed(2);
  return [
    "// Harmonize export preset for Plotly (generated).",
    "// Plotly works in CSS px (96/in). Font family must be set explicitly (Plotly defaults to Open Sans).",
    "export const FIGUREFORGE_LAYOUT = {",
    `  font: { family: '${v.fontFamily}, Helvetica, sans-serif', size: ${px(v.fontSizes.tick_label)} },`,
    `  xaxis: { ticks: '${v.tickDirection === "out" ? "outside" : "inside"}', ticklen: ${px(v.tickLengthMM * 72 / 25.4)}, tickwidth: ${px(v.lineWidths.axis)}, linewidth: ${px(v.lineWidths.axis)}, showgrid: false, title: { font: { size: ${px(v.fontSizes.axis_title)} } } },`,
    `  yaxis: { ticks: '${v.tickDirection === "out" ? "outside" : "inside"}', ticklen: ${px(v.tickLengthMM * 72 / 25.4)}, tickwidth: ${px(v.lineWidths.axis)}, linewidth: ${px(v.lineWidths.axis)}, showgrid: false, title: { font: { size: ${px(v.fontSizes.axis_title)} } } },`,
    `  legend: { font: { size: ${px(v.fontSizes.legend)} } },`,
    "  paper_bgcolor: 'white', plot_bgcolor: 'white',",
    "};",
    "// Export SVG at the figure width in mm: width_px = mm / 25.4 * 96.",
    "// After export, run the SVG through Harmonize (or strip clip paths) before Illustrator.",
    "",
  ].join("\n");
}
