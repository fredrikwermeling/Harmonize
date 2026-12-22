// PDF export through MuPDF's PDF writer: fonts embedded and subset, text stays text.
// (Named groups/layers are carried by the SVG export; the PDF is the print master.)
import * as mupdf from "mupdf";
import { buildTree } from "./structure.js";
import { hexToRgb } from "./color.js";
import { boxW, boxH } from "./geom.js";
import { FontRegistry } from "./fonts.js";

const CAP = { Butt: "Butt", Round: "Round", Square: "Square" };

function toPath(d) {
  const p = new mupdf.Path();
  for (const c of d) {
    if (c[0] === "M") p.moveTo(c[1], c[2]);
    else if (c[0] === "L") p.lineTo(c[1], c[2]);
    else if (c[0] === "C") p.curveTo(c[1], c[2], c[3], c[4], c[5], c[6]);
    else if (c[0] === "Z") p.closePath();
  }
  return p;
}

// mupdf.js 1.28 never sets the dash length on a StrokeState, so dashed strokes are drawn as
// explicit segments (zero-length segments with round caps give dots).
function dashPath(d, dashes, phase = 0) {
  const pattern = dashes.length % 2 ? [...dashes, ...dashes] : dashes;
  const total = pattern.reduce((a, b) => a + b, 0);
  if (!(total > 0)) return d;
  const polys = [];
  let cur = null, start = null;
  for (const c of d) {
    if (c[0] === "M") polys.push((cur = [[c[1], c[2]]])), (start = [c[1], c[2]]);
    else if (c[0] === "L") cur.push([c[1], c[2]]);
    else if (c[0] === "C") {
      const [x0, y0] = cur[cur.length - 1];
      for (let i = 1; i <= 16; i++) {
        const t = i / 16, m = 1 - t;
        cur.push([m * m * m * x0 + 3 * m * m * t * c[1] + 3 * m * t * t * c[3] + t * t * t * c[5], m * m * m * y0 + 3 * m * m * t * c[2] + 3 * m * t * t * c[4] + t * t * t * c[6]]);
      }
    } else if (c[0] === "Z" && start) cur.push(start.slice());
  }
  const out = [];
  for (const poly of polys) {
    let k = 0, left = pattern[0], on = true;
    for (let ph = phase % total; ph > 0; ) {
      const step = Math.min(ph, left);
      ph -= step;
      left -= step;
      if (left <= 1e-9) (k = (k + 1) % pattern.length), (left = pattern[k]), (on = !on);
    }
    if (on) out.push(["M", ...poly[0]]);
    if (on && left === 0) {
      out.push(["L", ...poly[0]]);
      k = (k + 1) % pattern.length;
      left = pattern[k];
      on = false;
    }
    for (let i = 1; i < poly.length; i++) {
      let [ax, ay] = poly[i - 1];
      const [bx, by] = poly[i];
      let seg = Math.hypot(bx - ax, by - ay);
      while (seg > 0) {
        const step = Math.min(seg, left);
        const f = step / seg;
        ax += (bx - ax) * f;
        ay += (by - ay) * f;
        seg -= step;
        left -= step;
        if (on) out.push(["L", ax, ay]);
        if (left <= 1e-9) {
          k = (k + 1) % pattern.length;
          left = pattern[k];
          on = !on;
          if (on) out.push(["M", ax, ay]);
          if (on && left === 0) {
            out.push(["L", ax, ay]);
            k = (k + 1) % pattern.length;
            left = pattern[k];
            on = false;
          }
        }
      }
    }
  }
  return out;
}

function strokeState(s) {
  return new mupdf.StrokeState({
    lineCap: CAP[s.cap] || "Butt",
    lineJoin: s.join === "MiterXPS" ? "Miter" : s.join || "Miter",
    lineWidth: s.width,
    miterLimit: s.miter || 10,
    dashes: s.dash || undefined,
    dashPhase: s.dashPhase || 0,
  });
}

function advance(font, text, size) {
  let w = 0;
  for (const ch of text) {
    const gid = font.encodeCharacter(ch.codePointAt(0));
    w += font.advanceGlyph(gid, 0);
  }
  return w * size;
}

let zapf = null;
const dingbats = () => (zapf ??= new mupdf.Font("ZapfDingbats"));

function pickFont(registry, run, srcFonts, fallbacks) {
  const r = registry.resolve(run.family, run.bold, run.italic, run.text);
  if (!r.fallback) return r.font;
  // Reuse the font embedded in the source PDF when it is the same family and has the glyphs.
  for (const [ps, f] of srcFonts || []) {
    const fam = ps.replace(/^[A-Z]{6}\+/, "");
    if (!new RegExp("^" + run.family.replace(/\s+/g, "")).test(fam.replace(/\s+/g, ""))) continue;
    const bold = /bold/i.test(fam), italic = /italic|oblique/i.test(fam);
    if (bold !== !!run.bold || italic !== !!run.italic) continue;
    if ([...run.text].every((c) => c === " " || f.encodeCharacter(c.codePointAt(0)))) return f;
  }
  // Geometric markers (● ■ ▲ ◆) missing from the fallback font come from the built-in Zapf Dingbats.
  if ([...run.text].every((c) => /[\u25A0-\u25FF]/.test(c) && dingbats().encodeCharacter(c.codePointAt(0)))) return dingbats();
  fallbacks.add(`${run.family}${run.bold ? " Bold" : ""}${run.italic ? " Italic" : ""}`);
  return r.font;
}

function drawText(dev, t, registry, ctm, fallbacks) {
  const rad = (t.angle * Math.PI) / 180;
  const u = [Math.cos(rad), Math.sin(rad)];
  const nrm = [-u[1], u[0]];
  for (const line of t.lines) {
    // Justified lines: draw words separately and add the extra space after each space.
    const l = line.ws ? { ...line, runs: line.runs.flatMap((r) => r.text.split(/( )/).filter(Boolean).map((text) => ({ ...r, text }))) } : line;
    const fonts = l.runs.map((r) => pickFont(registry, r, t.srcFonts, fallbacks));
    const widths = l.runs.map((r, i) => advance(fonts[i], r.text, r.size));
    const total = widths.reduce((a, b) => a + b, 0) + (l.ws ? l.runs.filter((r) => r.text === " ").length * l.ws : 0);
    const start = t.anchor === "middle" ? -total / 2 : t.anchor === "end" ? -total : 0;
    let along = start;
    const host = Math.max(...l.runs.filter((r) => !r.shift).map((r) => r.size), l.runs[0].size);
    l.runs.forEach((r, i) => {
      const off = r.shift === "super" ? -0.33 * host : r.shift === "sub" ? 0.2 * host : 0;
      const x = l.x + u[0] * along + nrm[0] * off;
      const y = l.y + u[1] * along + nrm[1] * off;
      const s = r.size;
      const trm = [s * u[0], s * u[1], s * u[1], -s * u[0], x, y];
      const text = new mupdf.Text();
      text.showString(fonts[i], trm, r.text);
      dev.fillText(text, ctm, mupdf.ColorSpace.DeviceRGB, hexToRgb(r.color), r.alpha ?? 1);
      along += widths[i] + (l.ws && r.text === " " ? l.ws : 0);
    });
  }
}

export function figureToPDF(fig, opts = {}) {
  const registry = opts.fonts || new FontRegistry();
  const fallbacks = new Set();
  let crop = [0, 0, fig.page.w, fig.page.h];
  if (opts.panelId) {
    const p = fig.panels.find((x) => x.id === opts.panelId);
    if (p?.bbox) crop = p.bbox;
  }
  const ctm = [1, 0, 0, 1, -crop[0], -crop[1]];
  const buf = new mupdf.Buffer();
  const writer = new mupdf.DocumentWriter(buf, "pdf", "compress");
  const dev = writer.beginPage([0, 0, boxW(crop), boxH(crop)]);
  const byId = new Map(fig.objects.map((o) => [o.id, o]));
  const tree = buildTree(fig, opts);
  let clipDepth = [];

  const setClips = (chain) => {
    // Pop clips that are not a prefix of the new chain, push the rest.
    let k = 0;
    while (k < clipDepth.length && k < chain.length && clipDepth[k] === chain[k]) k++;
    while (clipDepth.length > k) {
      dev.popClip();
      clipDepth.pop();
    }
    for (const c of chain.slice(k)) {
      const cl = fig.clips[c];
      dev.clipPath(toPath(cl.d), !!cl.evenOdd, ctm);
      clipDepth.push(c);
    }
  };

  const draw = (o) => {
    setClips(o.clip || []);
    if (o.type === "path") {
      const p = toPath(o.d);
      if (o.fill) dev.fillPath(p, !!o.fill.evenOdd, ctm, mupdf.ColorSpace.DeviceRGB, hexToRgb(o.fill.color), o.fill.alpha ?? 1);
      if (o.stroke) dev.strokePath(o.stroke.dash?.length ? toPath(dashPath(o.d, o.stroke.dash, o.stroke.dashPhase)) : p, strokeState(o.stroke), ctm, mupdf.ColorSpace.DeviceRGB, hexToRgb(o.stroke.color), o.stroke.alpha ?? 1);
    } else if (o.type === "text") {
      drawText(dev, o, registry, ctm, fallbacks);
    } else if (o.type === "image") {
      const img = new mupdf.Image(o.data);
      const m = o.matrix;
      dev.fillImage(img, [m[0], m[1], m[2], m[3], m[4] + ctm[4], m[5] + ctm[5]], 1);
    }
  };

  const walk = (node) => {
    if (node.type === "object") return draw(byId.get(node.id));
    for (const c of node.children) walk(c);
  };
  walk(tree);
  setClips([]);
  writer.endPage();
  writer.close();
  // Subset the embedded fonts and clean up.
  const doc = mupdf.Document.openDocument(buf.asUint8Array().slice(), "application/pdf").asPDF();
  doc.setMetaData("info:Title", fig.name);
  doc.setMetaData("info:Creator", "Harmonize");
  doc.subsetFonts();
  const bytes = doc.saveToBuffer("compress,compress-fonts,garbage=compact").asUint8Array().slice();
  return { bytes, fallbacks: [...fallbacks] };
}

// Render PDF bytes to PNG (previews, AI package).
export function pdfToPNG(bytes, dpi = 150) {
  const doc = mupdf.Document.openDocument(bytes, "application/pdf");
  const page = doc.loadPage(0);
  const s = dpi / 72;
  return page.toPixmap([s, 0, 0, s, 0, 0], mupdf.ColorSpace.DeviceRGB, false, false).asPNG();
}
