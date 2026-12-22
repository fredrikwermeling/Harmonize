// PowerPoint export: one slide per figure, the figure placed at its true size as SVG (vector; in PowerPoint
// right-click → Convert to Shape makes text and shapes editable) with a 300 ppi PNG for older versions.
// The slide master, layouts and theme come from the Harmonize PowerPoint template (Arial 7 pt defaults).
import JSZip from "jszip";
import * as mupdf from "mupdf";
import { figureToSVG } from "./export-svg.js";
import { figureToPDF } from "./export-pdf.js";

const EMU = 12700; // per pt
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const SLIDE_CT = "application/vnd.openxmlformats-officedocument.presentationml.slide+xml";
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// A PNG of the figure; its resolution is stored in the file, so Word and PowerPoint place it at true size.
export function figureToPNG(fig, fonts, ppi = 300) {
  const { bytes } = figureToPDF(fig, { fonts });
  const doc = mupdf.Document.openDocument(bytes, "application/pdf");
  const pix = doc.loadPage(0).toPixmap(mupdf.Matrix.scale(ppi / 72, ppi / 72), mupdf.ColorSpace.DeviceRGB, false);
  pix.setResolution(ppi, ppi);
  return pix.asPNG().slice();
}
const pngOf = figureToPNG;

function slideXML(fig, w, h) {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${REL}" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld name="${esc(fig.name)}"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr><p:pic><p:nvPicPr><p:cNvPr id="2" name="${esc(fig.name)}" descr="${esc(fig.name)} (Harmonize)"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId2"><a:extLst><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}"><asvg:svgBlip xmlns:asvg="http://schemas.microsoft.com/office/drawing/2016/SVG/main" r:embed="rId3"/></a:ext></a:extLst></a:blip><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${w}" cy="${h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
}

// templateBytes: the .pptx template (presets/Harmonize_template_175mm.pptx). Returns the new .pptx as Uint8Array.
export async function figuresToPPTX(figs, { templateBytes, fonts, fontNaming } = {}) {
  const zip = await JSZip.loadAsync(templateBytes);
  // Drop the template's sample slide and its notes.
  for (const name of Object.keys(zip.files)) if (/^ppt\/(slides|notesSlides)\//.test(name)) zip.remove(name);

  // One slide size for the deck: wide and tall enough for every figure (each sits at the top left, true size).
  // PowerPoint accepts slide sizes from 1 to 56 inches.
  const fit = (v) => Math.min(51206400, Math.max(914400, v));
  const W = fit(Math.round(Math.max(...figs.map((f) => f.page.w)) * EMU));
  const H = fit(Math.round(Math.max(...figs.map((f) => f.page.h)) * EMU));

  let pres = await zip.file("ppt/presentation.xml").async("string");
  let rels = await zip.file("ppt/_rels/presentation.xml.rels").async("string");
  let types = await zip.file("[Content_Types].xml").async("string");
  rels = rels.replace(/<Relationship [^>]*relationships\/slide"[^>]*\/>/g, "");
  types = types.replace(/<Override PartName="\/ppt\/(slides|notesSlides)\/[^"]+"[^>]*\/>/g, "");
  if (!/Extension="png"/.test(types)) types = types.replace("<Default ", '<Default Extension="png" ContentType="image/png"/><Default ');
  if (!/Extension="svg"/.test(types)) types = types.replace("<Default ", '<Default Extension="svg" ContentType="image/svg+xml"/><Default ');

  const ids = [];
  figs.forEach((f, i) => {
    const n = i + 1, rid = `rIdH${n}`;
    const w = Math.round(f.page.w * EMU), h = Math.round(f.page.h * EMU);
    zip.file(`ppt/slides/slide${n}.xml`, slideXML(f, w, h));
    zip.file(`ppt/slides/_rels/slide${n}.xml.rels`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/slideLayout" Target="../slideLayouts/slideLayout7.xml"/><Relationship Id="rId2" Type="${REL}/image" Target="../media/harmonize${n}.png"/><Relationship Id="rId3" Type="${REL}/image" Target="../media/harmonize${n}.svg"/></Relationships>`);
    zip.file(`ppt/media/harmonize${n}.png`, pngOf(f, fonts));
    zip.file(`ppt/media/harmonize${n}.svg`, figureToSVG(f, { fontNaming: fontNaming || "css" }));
    rels = rels.replace("</Relationships>", `<Relationship Id="${rid}" Type="${REL}/slide" Target="slides/slide${n}.xml"/></Relationships>`);
    types = types.replace("</Types>", `<Override PartName="/ppt/slides/slide${n}.xml" ContentType="${SLIDE_CT}"/></Types>`);
    ids.push(`<p:sldId id="${256 + i}" r:id="${rid}"/>`);
  });
  pres = pres.replace(/<p:sldIdLst>[\s\S]*?<\/p:sldIdLst>|<p:sldIdLst\/>/, `<p:sldIdLst>${ids.join("")}</p:sldIdLst>`);
  pres = pres.replace(/<p:sldSz [^>]*\/>/, `<p:sldSz cx="${W}" cy="${H}"/>`);
  zip.file("ppt/presentation.xml", pres);
  zip.file("ppt/_rels/presentation.xml.rels", rels);
  zip.file("[Content_Types].xml", types);
  const app = zip.file("docProps/app.xml");
  if (app) zip.file("docProps/app.xml", (await app.async("string")).replace(/<Slides>\d+<\/Slides>/, `<Slides>${figs.length}</Slides>`).replace(/<Notes>\d+<\/Notes>/, "<Notes>0</Notes>"));
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}
