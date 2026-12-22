// PDF (or SVG) page -> raw scene items via a custom MuPDF device.
// Produces paths, images and individual glyphs in page coordinates (pt, y down),
// with the clip stack and any effects (transparency, masks, gradients) recorded per item.
import * as mupdf from "mupdf";
import { concat, apply, expansion, emptyBox, boxAdd, boxIntersect, boxW, boxH, IDENTITY } from "./geom.js";
import { componentsToHex } from "./color.js";
import { parseFontName } from "./fonts.js";

// MuPDF reports custom (JS) devices being dropped by the garbage collector; that is harmless.
mupdf.setLog({
  warning: (m) => /unclosed device/.test(m) || console.warn("mupdf:", m),
  error: (m) => console.error("mupdf:", m),
});

const CAPS = ["Butt", "Round", "Square", "Triangle"];
const JOINS = ["Miter", "Round", "Bevel", "MiterXPS"];

function walkPath(path, ctm) {
  const d = [];
  const bbox = emptyBox();
  const pt = (x, y) => {
    const p = apply(ctm, x, y);
    boxAdd(bbox, p[0], p[1]);
    return p;
  };
  path.walk({
    moveTo: (x, y) => d.push(["M", ...pt(x, y)]),
    lineTo: (x, y) => d.push(["L", ...pt(x, y)]),
    curveTo: (x1, y1, x2, y2, x3, y3) => d.push(["C", ...pt(x1, y1), ...pt(x2, y2), ...pt(x3, y3)]),
    closePath: () => d.push(["Z"]),
  });
  return { d, bbox };
}

function isRectPath(d) {
  const pts = d.filter((c) => c[0] !== "Z");
  if (pts.some((c) => c[0] === "C")) return false;
  const uniq = pts.filter((c, i) => i === 0 || Math.hypot(c[1] - pts[i - 1][1], c[2] - pts[i - 1][2]) > 0.01);
  if (uniq.length === 5 && Math.hypot(uniq[4][1] - uniq[0][1], uniq[4][2] - uniq[0][2]) < 0.01) uniq.pop();
  if (uniq.length !== 4) return false;
  for (let i = 0; i < 4; i++) {
    const a = uniq[i], b = uniq[(i + 1) % 4];
    if (Math.abs(a[1] - b[1]) > 0.01 && Math.abs(a[2] - b[2]) > 0.01) return false;
  }
  return true;
}

function pixmapToPNG(pix) {
  const cs = pix.getColorSpace();
  let p = pix;
  if (cs && cs.getNumberOfComponents && cs.getNumberOfComponents() === 4) p = pix.convertToColorSpace(mupdf.ColorSpace.DeviceRGB, true);
  return p.asPNG();
}

// Apply an image's soft mask (SMask: its transparency, e.g. a PNG with a transparent background) as the
// alpha channel. MuPDF decodes the colour and the mask separately; without this, transparent areas show
// whatever colour is stored under them, often black.
function withMask(pix, maskImage) {
  let rgb = pix;
  const n = rgb.getColorSpace()?.getNumberOfComponents?.() ?? 3;
  if (n !== 3 || rgb.getAlpha()) rgb = rgb.convertToColorSpace(mupdf.ColorSpace.DeviceRGB, false);
  let m = maskImage.toPixmap();
  if (m.getColorSpace() && m.getColorSpace().getNumberOfComponents() !== 1) m = m.convertToColorSpace(mupdf.ColorSpace.DeviceGray, false);
  const w = rgb.getWidth(), h = rgb.getHeight(), mw = m.getWidth(), mh = m.getHeight();
  // Copy first: getPixels() is a view into WebAssembly memory, which can move when the next pixmap is allocated.
  const src = rgb.getPixels().slice(), ss = rgb.getStride(), mp = m.getPixels().slice(), ms = m.getStride();
  // Bytes per mask pixel from the row stride: an alpha-only mask reports 1 component plus alpha but has 1 byte.
  const mn = Math.max(1, Math.round(ms / mw)), sn = Math.max(3, Math.round(ss / w));
  const out = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, w, h], true);
  const dst = out.getPixels(), ds = out.getStride();
  for (let y = 0; y < h; y++) {
    const my = Math.min(mh - 1, Math.floor(((y + 0.5) * mh) / h));
    for (let x = 0; x < w; x++) {
      const mx = Math.min(mw - 1, Math.floor(((x + 0.5) * mw) / w));
      const a = mp[my * ms + mx * mn];
      const si = y * ss + x * sn, di = y * ds + x * 4;
      // MuPDF pixmaps with alpha hold premultiplied colour.
      dst[di] = (src[si] * a + 127) / 255;
      dst[di + 1] = (src[si + 1] * a + 127) / 255;
      dst[di + 2] = (src[si + 2] * a + 127) / 255;
      dst[di + 3] = a;
    }
  }
  return out;
}

// Rasterize a single drawing call into an image node (used for shadings, stencil masks).
function rasterize(bbox, dpi, draw) {
  const scale = dpi / 72;
  const w = Math.max(1, Math.ceil(boxW(bbox) * scale));
  const h = Math.max(1, Math.ceil(boxH(bbox) * scale));
  if (w * h > 4e7) return null;
  const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, w, h], true);
  pix.clear(0);
  const m = [scale, 0, 0, scale, -bbox[0] * scale, -bbox[1] * scale];
  const dev = new mupdf.DrawDevice(IDENTITY, pix);
  draw(dev, m);
  dev.close();
  return { data: pix.asPNG(), pxW: w, pxH: h, matrix: [boxW(bbox), 0, 0, boxH(bbox), bbox[0], bbox[1]] };
}

export function extractPage(page) {
  const bounds = page.getBounds();
  const pageBox = [0, 0, bounds[2] - bounds[0], bounds[3] - bounds[1]];
  const origin = [1, 0, 0, 1, -bounds[0], -bounds[1]];
  const items = [];
  const glyphs = [];
  const clips = {};
  const clipStack = [];
  const effectStack = []; // entries: {effect} or null
  const layerStack = [];
  let maskDepth = 0;
  let seq = 0;
  let clipSeq = 0;
  const warnings = new Set();

  const currentEffects = () => effectStack.filter(Boolean);
  const currentClipBox = () => clipStack.reduce((b, id) => (b ? boxIntersect(b, clips[id].bbox) || [0, 0, 0, 0] : b), pageBox);
  const push = (node) => {
    node.seq = seq++;
    node.clip = clipStack.slice();
    const eff = currentEffects();
    if (eff.length) node.effects = [...new Set([...(node.effects || []), ...eff])];
    if (layerStack.length) node.layer = layerStack[layerStack.length - 1];
    items.push(node);
    return node;
  };
  const pushClip = (clip) => {
    const id = "c" + clipSeq++;
    clips[id] = { id, ...clip };
    clipStack.push(id);
  };

  const callbacks = {
    fillPath(path, evenOdd, ctm, cs, color, alpha) {
      if (maskDepth) return;
      const { d, bbox } = walkPath(path, concat(ctm, origin));
      if (!d.length) return;
      push({ type: "path", d, bbox, fill: { color: componentsToHex(color), alpha, evenOdd }, stroke: null, isRect: isRectPath(d) });
    },
    strokePath(path, st, ctm, cs, color, alpha) {
      if (maskDepth) return;
      const m = concat(ctm, origin);
      const { d, bbox } = walkPath(path, m);
      if (!d.length) return;
      const k = expansion(m);
      const dashes = st.getDashes();
      const node = {
        type: "path",
        d,
        bbox,
        fill: null,
        stroke: {
          color: componentsToHex(color),
          alpha,
          width: st.getLineWidth() * k,
          cap: CAPS[st.getLineCap()] || "Butt",
          join: JOINS[st.getLineJoin()] || "Miter",
          miter: st.getMiterLimit(),
          dash: dashes && dashes.length ? dashes.map((v) => v * k) : null,
          dashPhase: st.getDashPhase() * k,
        },
      };
      // Merge a stroke that exactly repeats the preceding fill (fill+stroke shape).
      const prev = items[items.length - 1];
      if (prev && prev.type === "path" && prev.fill && !prev.stroke && prev.d.length === d.length && prev.clip.join() === clipStack.join() &&
        prev.d.every((c, i) => c[0] === d[i][0] && c.every((v, j) => j === 0 || Math.abs(v - d[i][j]) < 0.01))) {
        prev.stroke = node.stroke;
        return;
      }
      push(node);
    },
    clipPath(path, evenOdd, ctm) {
      const { d, bbox } = walkPath(path, concat(ctm, origin));
      pushClip({ kind: "path", d, bbox: isFinite(bbox[0]) ? bbox : [0, 0, 0, 0], evenOdd, isRect: isRectPath(d) });
    },
    clipStrokePath(path, st, ctm) {
      const { bbox } = walkPath(path, concat(ctm, origin));
      pushClip({ kind: "stroke", bbox });
    },
    clipText(text, ctm) {
      pushClip({ kind: "text", bbox: text.getBounds(new mupdf.StrokeState({ lineCap: "Butt", lineJoin: "Miter", lineWidth: 1, miterLimit: 10 }), concat(ctm, origin)) });
      warnings.add("Text used as a clipping mask was ignored.");
    },
    clipStrokeText(text, st, ctm) {
      pushClip({ kind: "text", bbox: pageBox });
    },
    clipImageMask(image, ctm) {
      const m = concat(ctm, origin);
      const bbox = emptyBox();
      for (const [x, y] of [[0, 0], [1, 0], [0, 1], [1, 1]]) boxAdd(bbox, ...apply(m, x, y));
      pushClip({ kind: "mask", bbox });
    },
    popClip() {
      const id = clipStack.pop();
      // Soft-mask effects pushed by endMask are released together with their clip.
      if (id && clips[id].effectPushed) effectStack.pop();
    },
    fillText(text, ctm, cs, color, alpha) {
      if (maskDepth) return;
      addGlyphs(text, ctm, color, alpha, false);
    },
    strokeText(text, st, ctm, cs, color, alpha) {
      if (maskDepth) return;
      addGlyphs(text, ctm, color, alpha, true);
    },
    ignoreText() {},
    fillShade(shade, ctm, alpha) {
      if (maskDepth) return;
      const bbox = boxIntersect(currentClipBox(), pageBox);
      if (!bbox) return;
      const img = rasterize(bbox, 300, (dev, m) => dev.fillShade(shade, concat(concat(ctm, origin), m), alpha));
      if (img) push({ type: "image", ...img, effects: ["gradient"], mime: "image/png" });
    },
    fillImage(image, ctm, alpha) {
      if (maskDepth) return;
      const m = concat(ctm, origin);
      let pix = image.toPixmap();
      const mask = image.getMask();
      if (mask) {
        try {
          pix = withMask(pix, mask);
        } catch (e) {
          warnings.add("An image's transparency could not be read; it may show a solid background.");
        }
      }
      const effects = [];
      // An image's own transparency (PNG alpha) is kept in the export; it is not a print effect.
      if (mask) effects.push("alpha");
      if (alpha < 1) effects.push("transparency");
      push({
        type: "image",
        matrix: m,
        pxW: image.getWidth(),
        pxH: image.getHeight(),
        data: pixmapToPNG(pix),
        mime: "image/png",
        effects,
        imageMask: false,
      });
    },
    fillImageMask(image, ctm, cs, color, alpha) {
      if (maskDepth) return;
      const m = concat(ctm, origin);
      const bbox = emptyBox();
      for (const [x, y] of [[0, 0], [1, 0], [0, 1], [1, 1]]) boxAdd(bbox, ...apply(m, x, y));
      const img = rasterize(bbox, Math.max(150, Math.min(600, (image.getWidth() / Math.max(1, boxW(bbox))) * 72)), (dev, mm) =>
        dev.fillImageMask(image, concat(m, mm), mupdf.ColorSpace.DeviceRGB, cs.getNumberOfComponents() === 3 ? color : [color[0], color[0], color[0]], alpha));
      if (img) push({ type: "image", ...img, mime: "image/png", effects: [] });
    },
    beginMask() {
      maskDepth++;
    },
    endMask() {
      maskDepth--;
      pushClip({ kind: "softmask", bbox: pageBox });
      // The mask itself is not reproduced; content under it is flagged.
      effectStack.push("softmask");
      clips[clipStack[clipStack.length - 1]].effectPushed = true;
    },
    beginGroup(area, cs, isolated, knockout, blend, alpha) {
      effectStack.push(alpha < 0.999 ? "transparency" : blend !== "Normal" ? "blend" : null);
    },
    endGroup() {
      effectStack.pop();
    },
    beginTile() {
      effectStack.push("pattern");
      warnings.add("Pattern fills are kept as a single tile.");
      return 0;
    },
    endTile() {
      effectStack.pop();
    },
    beginLayer(name) {
      layerStack.push(name);
    },
    endLayer() {
      layerStack.pop();
    },
  };

  function addGlyphs(text, ctm, color, alpha, stroked) {
    const m0 = concat(ctm, origin);
    const hex = componentsToHex(color);
    const cbox = currentClipBox();
    const eff = currentEffects();
    text.walk({
      showGlyph(font, trm, gid, unicode, wmode) {
        const m = concat(trm, m0);
        const size = expansion(m);
        if (size < 0.01) return;
        const dir = [m[0] / size, m[1] / size];
        const angle = (Math.atan2(m[1], m[0]) * 180) / Math.PI;
        const adv = gid >= 0 ? font.advanceGlyph(gid, wmode) * Math.hypot(m[0], m[1]) : 0;
        const fn = parseFontName(font.getName());
        const g = {
          seq: seq++,
          ch: unicode > 0 ? String.fromCodePoint(unicode) : "\uFFFD",
          x: m[4],
          y: m[5],
          size,
          angle,
          dir,
          adv,
          family: fn.family,
          postscript: fn.postscript,
          bold: font.isBold() || fn.bold || stroked,
          italic: font.isItalic() || fn.italic,
          // A skewed matrix (synthetic italic) shows up as non-orthogonal columns.
          skew: Math.abs(m[0] * m[2] + m[1] * m[3]) / (size * size) > 0.1,
          color: hex,
          alpha,
          stroked,
          font,
          effects: eff.length ? eff.slice() : undefined,
          clipped: !(m[4] >= cbox[0] - 1 && m[4] <= cbox[2] + 1 && m[5] >= cbox[1] - 1 && m[5] <= cbox[3] + 1),
        };
        if (g.skew) g.italic = true;
        glyphs.push(g);
      },
    });
  }

  const dev = new mupdf.Device(callbacks);
  page.run(dev, IDENTITY);
  dev.close();

  for (const it of items) {
    if (it.type === "image" && it.matrix && !it.bbox) {
      const b = emptyBox();
      for (const [x, y] of [[0, 0], [1, 0], [0, 1], [1, 1]]) boxAdd(b, ...apply(it.matrix, x, y));
      it.bbox = b;
    }
  }
  return { pageBox, items, glyphs, clips, warnings: [...warnings] };
}

export function openDocument(bytes, filename = "") {
  const lower = filename.toLowerCase();
  const magic = lower.endsWith(".svg") ? "image/svg+xml" : "application/pdf";
  return mupdf.Document.openDocument(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), magic);
}
