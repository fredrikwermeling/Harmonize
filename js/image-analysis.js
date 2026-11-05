// Raster image checks: line art vs photo, microscopy heuristics and scale-bar detection.
// Images are never altered, only inspected.
import * as mupdf from "mupdf";
import { boxContains, boxW, boxH } from "./geom.js";

const cache = new WeakMap();

function pixels(o) {
  if (cache.has(o)) return cache.get(o);
  let res = null;
  try {
    const img = new mupdf.Image(o.data);
    let pix = img.toPixmap();
    if (pix.getNumberOfComponents() !== 3 || pix.getAlpha()) pix = pix.convertToColorSpace(mupdf.ColorSpace.DeviceRGB, false);
    const w = pix.getWidth(), h = pix.getHeight();
    const n = pix.getNumberOfComponents() + (pix.getAlpha() ? 1 : 0);
    const stride = pix.getStride();
    const raw = pix.getPixels();
    // Downsample to at most ~400 px on the long side for analysis.
    const step = Math.max(1, Math.ceil(Math.max(w, h) / 400));
    const W = Math.floor(w / step), H = Math.floor(h / step);
    const lum = new Float32Array(W * H);
    const sat = new Float32Array(W * H);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * step * stride + x * step * n;
        const r = raw[i] / 255, g = raw[i + 1] / 255, b = raw[i + 2] / 255;
        lum[y * W + x] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        sat[y * W + x] = Math.max(r, g, b) - Math.min(r, g, b);
      }
    }
    res = { W, H, lum, sat };
  } catch (e) {
    res = null;
  }
  cache.set(o, res);
  return res;
}

export function classifyImage(o) {
  const p = pixels(o);
  if (!p) return { kind: "unknown" };
  const { lum, sat } = p;
  const hist = new Uint32Array(64);
  let extremes = 0, dark = 0, satSum = 0;
  for (let i = 0; i < lum.length; i++) {
    hist[Math.min(63, Math.floor(lum[i] * 64))]++;
    if (lum[i] < 0.06 || lum[i] > 0.94) extremes++;
    if (lum[i] < 0.2) dark++;
    satSum += sat[i];
  }
  const used = hist.filter((c) => c > lum.length * 0.002).length;
  const lineArt = extremes / lum.length > 0.9 && used <= 12;
  const darkFrac = dark / lum.length;
  const meanSat = satSum / lum.length;
  // Fluorescence: mostly dark background; brightfield/histology: many tones, photographic.
  const microscopy = !lineArt && used >= 24 && (darkFrac > 0.45 || meanSat > 0.12) && Math.min(o.pxW, o.pxH) >= 64;
  return { kind: lineArt ? "line art" : microscopy ? "microscopy" : "photo", lineArt, microscopy, darkFrac };
}

// A burned-in scale bar: a thin, uniform, horizontal bar of extreme luminance in the lower part.
function rasterScaleBar(o) {
  const p = pixels(o);
  if (!p) return false;
  const { W, H, lum } = p;
  const rows = [];
  for (let y = Math.floor(H * 0.6); y < H; y++) {
    for (const bright of [true, false]) {
      let best = null, start = -1;
      for (let x = 0; x <= W; x++) {
        const v = x < W ? lum[y * W + x] : bright ? 0 : 1;
        const on = bright ? v > 0.85 : v < 0.12;
        if (on && start < 0) start = x;
        if (!on && start >= 0) {
          const len = x - start;
          if (!best || len > best[1] - best[0]) best = [start, x];
          start = -1;
        }
      }
      if (best) {
        const len = best[1] - best[0];
        if (len >= 0.06 * W && len <= 0.5 * W) rows.push({ y, bright, a: best[0], b: best[1] });
      }
    }
  }
  // Look for a few consecutive rows with the same run (a bar), surrounded by different rows.
  return [true, false].some((bright) => findBar(rows.filter((r) => r.bright === bright), W, H, lum));
}

function findBar(rows, W, H, lum) {
  for (let i = 0; i < rows.length; i++) {
    let j = i;
    while (j + 1 < rows.length && rows[j + 1].y === rows[j].y + 1 && rows[j + 1].bright === rows[i].bright && Math.abs(rows[j + 1].a - rows[i].a) <= 1 && Math.abs(rows[j + 1].b - rows[i].b) <= 1) j++;
    const h = j - i + 1;
    const len = rows[i].b - rows[i].a;
    if (h >= 1 && h <= Math.max(2, 0.05 * H) && len >= 4 * h) {
      // Make sure it is not just a uniform background region.
      const bar = rows[i];
      const y = bar.y;
      // Rows just above and below the bar must be mostly "off" over its whole length.
      const onFrac = (yy) => {
        if (yy < 0 || yy >= H) return 0;
        let c = 0;
        for (let x = bar.a; x < bar.b; x++) {
          const v = lum[yy * W + x];
          if (bar.bright ? v > 0.85 : v < 0.12) c++;
        }
        return c / (bar.b - bar.a);
      };
      if (onFrac(y - 1) < 0.25 && onFrac(rows[j].y + 1) < 0.25) return true;
    }
    i = j;
  }
  return false;
}

// A vector scale bar drawn on top of the image (line or thin rectangle).
function vectorScaleBar(fig, o) {
  const ib = o.bbox;
  return fig.objects.some((x) => {
    if (x.type !== "path" || x === o) return false;
    if (!boxContains(ib, x.bbox, 1)) return false;
    const w = boxW(x.bbox), h = boxH(x.bbox);
    return w >= 0.04 * boxW(ib) && w <= 0.5 * boxW(ib) && h <= Math.max(3, 0.06 * boxH(ib));
  });
}

export function hasScaleBar(fig, o) {
  return vectorScaleBar(fig, o) || rasterScaleBar(o);
}
