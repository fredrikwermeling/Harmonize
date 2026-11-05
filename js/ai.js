// AI round-trip: export a package (JSON + PNG previews) the user can give to any model,
// and parse the change list that comes back. The model never edits the figure.
import JSZip from "jszip";
import { pt2mm, round, boxW, boxH } from "./geom.js";
import { nodeText } from "./text-merge.js";
import { maxSize } from "./detect.js";
import { instructionHeader, schema, validateChangeList } from "./changelist.js";
import { figureToPDF, pdfToPNG } from "./export-pdf.js";

const mm = (v) => round(pt2mm(v), 1);
const boxMM = (b) => [mm(b[0]), mm(b[1]), mm(b[2]), mm(b[3])];

export function buildPackage(project) {
  const figures = project.figures.map((f) => ({
    id: f.id,
    name: f.name,
    preview: `previews/${f.id}.png`,
    widthMM: mm(f.page.w),
    heightMM: mm(f.page.h),
    panels: f.panels.map((p) => ({ id: p.id, letter: p.letter, name: p.name, bboxMM: p.bbox ? boxMM(p.bbox) : null })),
    graphs: f.graphs.map((g) => ({
      id: g.id, name: g.name, panel: g.panel || null, axisBoxMM: boxMM(g.axisBox),
      sizeMM: [mm(boxW(g.axisBox)), mm(boxH(g.axisBox))], nearestStandard: g.standard || null, matchesStandard: !!g.matchesStandard,
    })),
    groups: (f.groups || []).map((g) => ({ id: g.id, name: g.name, members: g.members.length })),
    texts: f.objects.filter((o) => o.type === "text").map((t) => ({
      id: t.id,
      text: nodeText(t),
      role: t.role || null,
      confidence: t.roleConfidence ?? 0,
      needsReview: !!t.needsReview,
      panel: t.panel || null,
      graph: t.graph || null,
      axis: t.axis || null,
      bboxMM: boxMM(t.bbox),
      angle: t.angle,
      font: t.lines[0].runs[0].family,
      sizePt: round(maxSize(t), 2),
      bold: t.lines[0].runs.every((r) => r.bold),
      italicRuns: t.lines.flatMap((l) => l.runs.filter((r) => r.italic).map((r) => r.text)),
    })),
    colors: (f.labelColors || []).map((lc) => ({ label: lc.label, color: lc.color, panel: lc.panel || null, via: lc.via || "legend" })),
    findings: f.findings.map((x) => ({ check: x.check, level: x.level, status: x.status, message: x.message })),
  }));
  return {
    format: "figureforge2-ai-package",
    version: 1,
    instructions: instructionHeader(project.template),
    template: {
      fontFamily: project.template.fontFamily,
      roleSizesPt: Object.fromEntries(Object.entries(project.template.roles).map(([k, v]) => [k, v.size])),
      graphSizesMM: project.template.graphSizes,
      terminology: project.template.terminology,
    },
    colorMap: project.colorMap,
    figures,
    changeListSchema: schema,
  };
}

export async function packageZip(project, fonts) {
  const zip = new JSZip();
  const pkg = buildPackage(project);
  zip.file("figureforge-ai-package.json", JSON.stringify(pkg, null, 2));
  zip.file("README.txt", pkg.instructions + "\n\nAttach figureforge-ai-package.json and the PNG previews to your conversation, then paste the model's JSON answer into FigureForge 2 → AI → Import change list.\n");
  for (const f of project.figures) {
    const { bytes } = figureToPDF(f, { fonts });
    zip.file(`previews/${f.id}.png`, pdfToPNG(bytes, 150));
  }
  return zip.generateAsync({ type: "uint8array" });
}

// Accept raw model output: strip code fences / prose around the JSON array.
export function parseModelAnswer(text) {
  const t = String(text).trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  try {
    return JSON.parse(t);
  } catch {
    const a = t.indexOf("["), b = t.lastIndexOf("]");
    if (a >= 0 && b > a) return JSON.parse(t.slice(a, b + 1));
    throw new Error("No JSON array found in the answer.");
  }
}

export function checkChangeList(text, project) {
  const list = parseModelAnswer(text);
  return validateChangeList(list, project);
}
