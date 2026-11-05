// PPTX reading (never rendering): shape names, group names and original font settings,
// used to name groups in the exported SVG where positions match.
import JSZip from "jszip";
import { boxCenter, boxContains, boxIoU, hash, boxUnion } from "./geom.js";
import { nodeText } from "./text-merge.js";

const EMU_PER_PT = 12700;

// Minimal XML parser: elements with attributes and text; enough for OOXML parts.
export function parseXML(src) {
  const root = { name: "#root", attrs: {}, children: [], text: "" };
  const stack = [root];
  const re = /<(\/?)([\w:.-]+)([^>]*?)(\/?)>|<\?[^>]*\?>|<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|([^<]+)/g;
  let m;
  while ((m = re.exec(src))) {
    if (m[2]) {
      if (m[1]) {
        stack.pop();
        continue;
      }
      const attrs = {};
      for (const a of m[3].matchAll(/([\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) attrs[a[1]] = decode(a[3] ?? a[4]);
      const el = { name: m[2], attrs, children: [], text: "" };
      stack[stack.length - 1].children.push(el);
      if (!m[4]) stack.push(el);
    } else if (m[5] !== undefined || m[6] !== undefined) {
      stack[stack.length - 1].text += m[5] ?? decode(m[6]);
    }
  }
  return root;
}

function decode(s) {
  return s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d)).replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&amp;/g, "&");
}

const child = (el, name) => el?.children.find((c) => c.name === name);
const children = (el, name) => (el ? el.children.filter((c) => c.name === name) : []);
function find(el, name) {
  if (!el) return null;
  for (const c of el.children) {
    if (c.name === name) return c;
    const r = find(c, name);
    if (r) return r;
  }
  return null;
}
function findAll(el, name, out = []) {
  for (const c of el?.children || []) {
    if (c.name === name) out.push(c);
    findAll(c, name, out);
  }
  return out;
}

function xfrmOf(el) {
  const sp = child(el, "p:spPr") || child(el, "p:grpSpPr");
  const x = child(sp, "a:xfrm") || child(el, "p:xfrm");
  if (!x) return null;
  const off = child(x, "a:off"), ext = child(x, "a:ext");
  if (!off || !ext) return null;
  const r = {
    x: +off.attrs.x, y: +off.attrs.y, cx: +ext.attrs.cx, cy: +ext.attrs.cy, rot: +(x.attrs.rot || 0) / 60000,
  };
  const chOff = child(x, "a:chOff"), chExt = child(x, "a:chExt");
  if (chOff && chExt) Object.assign(r, { chx: +chOff.attrs.x, chy: +chOff.attrs.y, chcx: +chExt.attrs.cx, chcy: +chExt.attrs.cy });
  return r;
}

function textsOf(el) {
  const body = child(el, "p:txBody");
  if (!body) return [];
  return children(body, "a:p").map((p) => {
    const runs = children(p, "a:r").map((r) => {
      const pr = child(r, "a:rPr");
      return {
        text: child(r, "a:t")?.text || "",
        size: pr?.attrs.sz ? +pr.attrs.sz / 100 : null,
        bold: pr?.attrs.b === "1",
        italic: pr?.attrs.i === "1",
        font: child(pr, "a:latin")?.attrs.typeface || null,
        baseline: pr?.attrs.baseline ? +pr.attrs.baseline / 1000 : 0,
      };
    });
    return { text: runs.map((r) => r.text).join(""), runs };
  }).filter((p) => p.text.trim());
}

const KINDS = { "p:sp": "shape", "p:grpSp": "group", "p:pic": "picture", "p:graphicFrame": "chart", "p:cxnSp": "connector" };

function walkShapes(parent, map) {
  const out = [];
  for (const el of parent.children) {
    const kind = KINDS[el.name];
    if (!kind) continue;
    const nv = el.children.find((c) => c.name.startsWith("p:nv"));
    const c = child(nv, "p:cNvPr");
    const xf = xfrmOf(el);
    const shape = { kind, name: c?.attrs.name || "", descr: c?.attrs.descr || "", id: c?.attrs.id };
    if (xf) {
      const [x0, y0] = map(xf.x, xf.y);
      const [x1, y1] = map(xf.x + xf.cx, xf.y + xf.cy);
      shape.bbox = [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)];
      shape.rot = xf.rot;
    }
    if (kind === "shape") shape.texts = textsOf(el);
    if (kind === "chart") {
      const uri = child(el, "a:graphic")?.children?.[0]?.attrs?.uri || "";
      shape.chart = !!findAll(el, "c:chart").length || /chart/.test(uri);
      shape.smartArt = /diagram/.test(uri);
      // Embedded OLE objects (GraphPad Prism, Excel, ...): PowerPoint prints their vector preview.
      const ole = findAll(el, "p:oleObj")[0];
      if (ole || /ole/.test(uri)) shape.ole = ole?.attrs?.progId || "embedded object";
    }
    if (kind === "group" && xf && xf.chcx) {
      const sx = xf.cx / (xf.chcx || 1), sy = xf.cy / (xf.chcy || 1);
      const inner = (x, y) => map(xf.x + (x - xf.chx) * sx, xf.y + (y - xf.chy) * sy);
      shape.children = walkShapes(el, inner);
    } else if (kind === "group") shape.children = walkShapes(el, map);
    out.push(shape);
  }
  return out;
}

export async function readPptx(bytes) {
  const zip = await JSZip.loadAsync(bytes);
  const text = async (p) => (zip.file(p) ? await zip.file(p).async("string") : null);
  const pres = parseXML(await text("ppt/presentation.xml"));
  const sz = find(pres, "p:sldSz");
  const slideW = +sz.attrs.cx / EMU_PER_PT, slideH = +sz.attrs.cy / EMU_PER_PT;
  const rels = parseXML(await text("ppt/_rels/presentation.xml.rels"));
  const relMap = Object.fromEntries(findAll(rels, "Relationship").map((r) => [r.attrs.Id, r.attrs.Target]));
  const ids = findAll(find(pres, "p:sldIdLst"), "p:sldId");
  const slides = [];
  const map = (x, y) => [x / EMU_PER_PT, y / EMU_PER_PT];
  for (let i = 0; i < ids.length; i++) {
    const target = relMap[ids[i].attrs["r:id"]];
    const path = "ppt/" + target.replace(/^\/?ppt\//, "").replace(/^\.\.\//, "");
    const xml = await text(path);
    if (!xml) continue;
    const doc = parseXML(xml);
    const tree = find(doc, "p:spTree");
    slides.push({ index: i + 1, shapes: walkShapes(tree, map) });
  }
  const warnings = [];
  for (const s of slides) {
    const flat = flatten(s.shapes);
    const charts = flat.filter((x) => x.chart).length, smart = flat.filter((x) => x.smartArt).length;
    if (charts) warnings.push(`Slide ${s.index} contains ${charts} PowerPoint chart${charts > 1 ? "s" : ""}; check axes and labels after conversion, or insert the graph from Prism or as PDF instead.`);
    if (smart) warnings.push(`Slide ${s.index} contains SmartArt; check it after conversion.`);
  }
  return { slideW, slideH, slides, warnings };
}

export function flatten(shapes, out = []) {
  for (const s of shapes) {
    out.push(s);
    if (s.children) flatten(s.children, out);
  }
  return out;
}

export const GENERIC_NAME = /^(TextBox|Text Box|Rectangle|Rounded Rectangle|Oval|Picture|Group|Straight Connector|Straight Arrow Connector|Elbow Connector|Curved Connector|Freeform|Content Placeholder|Title|Graphic|Chart|Line|Isosceles Triangle|Right Arrow|Arrow|Shape|Object|Image|Google Shape)\s*\d*$/i;

// Attach a slide's shape names to a figure (positions are mapped through the figure's
// accumulated scale/translation so it also works after the width fix).
export function applyPptxNames(fig) {
  fig.groups = [];
  if (!fig.pptx) return;
  const { slideW, shapes } = fig.pptx;
  const k0 = (fig.basePage?.w || fig.page.w) / slideW;
  const xf = fig.xform || { s: 1, tx: 0, ty: 0 };
  const map = (b) => [b[0] * k0 * xf.s + xf.tx, b[1] * k0 * xf.s + xf.ty, b[2] * k0 * xf.s + xf.tx, b[3] * k0 * xf.s + xf.ty];
  const graphObjs = new Set(fig.graphs.flatMap((g) => Object.values(g.members).flat()));
  for (const s of shapes) {
    if (!s.bbox) continue;
    const b = map(s.bbox);
    const generic = GENERIC_NAME.test(s.name);
    const g = fig.graphs.find((gr) => boxIoU(gr.bbox || gr.axisBox, b) > 0.35 || boxContains(b, gr.axisBox, 2));
    if (g && (s.kind === "picture" || s.kind === "group" || s.kind === "chart")) {
      if (!generic) {
        g.pptxName = s.name;
        g.name = `${g.panel ? "Panel " + g.panel + " / " : ""}${s.name}`;
      }
      continue;
    }
    const members = fig.objects.filter((o) => {
      if (graphObjs.has(o.id) || o.role === "panel_letter") return false;
      const [cx, cy] = boxCenter(o.bbox);
      return boxContains(b, [cx, cy, cx, cy], 1.5);
    });
    if (members.length >= 2 && (s.kind === "group" || !generic)) {
      fig.groups.push({ id: "grp" + hash(s.name + "|" + s.id).slice(0, 5), name: s.name, kind: "pptx", members: members.map((o) => o.id), bbox: members.reduce((a, o) => boxUnion(a, o.bbox), null) });
    } else if (members.length === 1 && !generic) members[0].name = s.name;
    // Original font settings for text boxes.
    for (const p of s.texts || []) {
      const t = fig.objects.find((o) => o.type === "text" && nodeText(o).replace(/\s+/g, " ").trim() === p.text.replace(/\s+/g, " ").trim() && boxIoU(o.bbox, b) > 0);
      if (t && p.runs[0]) t.pptx = { size: p.runs[0].size, bold: p.runs[0].bold, italic: p.runs[0].italic, font: p.runs[0].font, shape: s.name };
    }
  }
}
