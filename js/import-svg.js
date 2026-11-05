// SVG -> raw scene items (same shape as import-pdf's extractPage), for figures exported as
// SVG by matplotlib, Plotly or the lab's web apps. Covers the SVG features those emit:
// shapes, paths, transforms, <use>, clip paths, CSS classes, text/tspan, embedded images.
import { parseXML } from "./pptx.js";
import { concat, apply, expansion, emptyBox, boxAdd, IDENTITY } from "./geom.js";
import { charAdvance } from "./fonts.js";
import { parseFontName } from "./fonts.js";

const UNIT = { px: 0.75, pt: 1, pc: 12, mm: 72 / 25.4, cm: 72 / 2.54, in: 72, "": 0.75 };
const NAMED = { black: "#000000", white: "#ffffff", red: "#ff0000", green: "#008000", blue: "#0000ff", gray: "#808080", grey: "#808080", yellow: "#ffff00", orange: "#ffa500", purple: "#800080", magenta: "#ff00ff", cyan: "#00ffff", lime: "#00ff00", navy: "#000080", maroon: "#800000", teal: "#008080", silver: "#c0c0c0", darkgray: "#a9a9a9", darkgrey: "#a9a9a9", lightgray: "#d3d3d3", lightgrey: "#d3d3d3", darkred: "#8b0000", darkgreen: "#006400", darkblue: "#00008b", steelblue: "#4682b4", crimson: "#dc143c", gold: "#ffd700", pink: "#ffc0cb", brown: "#a52a2a" };

function length(v, fallback = 0) {
  if (v === undefined || v === null || v === "") return fallback;
  const m = /^\s*([-+]?[\d.]+(?:e[-+]?\d+)?)\s*(px|pt|pc|mm|cm|in|%)?\s*$/i.exec(String(v));
  if (!m) return fallback;
  return parseFloat(m[1]) * (m[2] && m[2] !== "%" ? UNIT[m[2].toLowerCase()] / 0.75 : 1);
}

export function parseColor(v, current = "#000000") {
  if (!v) return null;
  v = v.trim();
  if (v === "none" || v === "transparent") return null;
  if (v === "currentColor") return { color: current, alpha: 1 };
  if (v.startsWith("url(")) return { url: /url\(\s*['"]?#([^'")]+)/.exec(v)?.[1] };
  let m = /^#([0-9a-f]{3})$/i.exec(v);
  if (m) return { color: "#" + [...m[1]].map((c) => c + c).join("").toLowerCase(), alpha: 1 };
  m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(v);
  if (m) return { color: "#" + m[1].toLowerCase(), alpha: m[2] ? parseInt(m[2], 16) / 255 : 1 };
  m = /^rgba?\(([^)]+)\)$/i.exec(v);
  if (m) {
    const p = m[1].split(/[\s,/]+/).filter(Boolean).map((x) => (x.endsWith("%") ? (parseFloat(x) * 2.55) : parseFloat(x)));
    const h = (x) => Math.round(Math.max(0, Math.min(255, x))).toString(16).padStart(2, "0");
    return { color: "#" + h(p[0]) + h(p[1]) + h(p[2]), alpha: p[3] !== undefined ? (p[3] > 1 ? p[3] / 255 : p[3]) : 1 };
  }
  if (NAMED[v.toLowerCase()]) return { color: NAMED[v.toLowerCase()], alpha: 1 };
  return { color: "#000000", alpha: 1 };
}

export function parseTransform(s) {
  let m = IDENTITY;
  if (!s) return m;
  for (const t of s.matchAll(/(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g)) {
    const a = t[2].split(/[\s,]+/).filter(Boolean).map(Number);
    let k;
    switch (t[1]) {
      case "matrix": k = a; break;
      case "translate": k = [1, 0, 0, 1, a[0], a[1] || 0]; break;
      case "scale": k = [a[0], 0, 0, a[1] ?? a[0], 0, 0]; break;
      case "rotate": {
        const r = (a[0] * Math.PI) / 180, c = Math.cos(r), sn = Math.sin(r);
        k = [c, sn, -sn, c, 0, 0];
        if (a.length > 2) k = concat(concat([1, 0, 0, 1, -a[1], -a[2]], k), [1, 0, 0, 1, a[1], a[2]]);
        break;
      }
      case "skewX": k = [1, 0, Math.tan((a[0] * Math.PI) / 180), 1, 0, 0]; break;
      case "skewY": k = [1, Math.tan((a[0] * Math.PI) / 180), 0, 1, 0, 0]; break;
    }
    // SVG applies the rightmost transform first.
    m = concat(k, m);
  }
  return m;
}

// Path data -> absolute M/L/C/Z commands.
export function parsePathData(d) {
  const out = [];
  const toks = d.match(/[a-df-z]|[-+]?(?:\d*\.\d+|\d+\.?)(?:e[-+]?\d+)?/gi) || [];
  let i = 0, cmd = null, x = 0, y = 0, sx = 0, sy = 0, lc = null, lq = null;
  const num = () => parseFloat(toks[i++]);
  const isNum = () => i < toks.length && !/^[a-z]$/i.test(toks[i]);
  while (i < toks.length) {
    if (/^[a-z]$/i.test(toks[i])) cmd = toks[i++];
    else if (!cmd) break;
    const rel = cmd === cmd.toLowerCase();
    const C = cmd.toUpperCase();
    const ox = rel ? x : 0, oy = rel ? y : 0;
    if (C === "Z") {
      out.push(["Z"]);
      x = sx; y = sy; lc = lq = null;
      continue;
    }
    if (!isNum()) continue;
    if (C === "M") {
      x = ox + num(); y = oy + num(); sx = x; sy = y;
      out.push(["M", x, y]);
      cmd = rel ? "l" : "L";
      lc = lq = null;
    } else if (C === "L") {
      x = ox + num(); y = oy + num(); out.push(["L", x, y]); lc = lq = null;
    } else if (C === "H") {
      x = ox + num(); out.push(["L", x, y]); lc = lq = null;
    } else if (C === "V") {
      y = (rel ? y : 0) + num(); out.push(["L", x, y]); lc = lq = null;
    } else if (C === "C") {
      const a = [ox + num(), oy + num(), ox + num(), oy + num(), ox + num(), oy + num()];
      out.push(["C", ...a]); lc = [a[2], a[3]]; x = a[4]; y = a[5]; lq = null;
    } else if (C === "S") {
      const c1 = lc ? [2 * x - lc[0], 2 * y - lc[1]] : [x, y];
      const a = [ox + num(), oy + num(), ox + num(), oy + num()];
      out.push(["C", c1[0], c1[1], ...a]); lc = [a[0], a[1]]; x = a[2]; y = a[3]; lq = null;
    } else if (C === "Q" || C === "T") {
      let q;
      if (C === "Q") q = [ox + num(), oy + num()];
      else q = lq ? [2 * x - lq[0], 2 * y - lq[1]] : [x, y];
      const ex = ox + num(), ey = oy + num();
      out.push(["C", x + (2 / 3) * (q[0] - x), y + (2 / 3) * (q[1] - y), ex + (2 / 3) * (q[0] - ex), ey + (2 / 3) * (q[1] - ey), ex, ey]);
      lq = q; x = ex; y = ey; lc = null;
    } else if (C === "A") {
      const rx = num(), ry = num(), rot = num(), large = num(), sweep = num();
      const ex = ox + num(), ey = oy + num();
      out.push(...arcToCubics(x, y, rx, ry, rot, large, sweep, ex, ey));
      x = ex; y = ey; lc = lq = null;
    } else i++;
  }
  return out;
}

function arcToCubics(x1, y1, rx, ry, phiDeg, fa, fs, x2, y2) {
  if (rx === 0 || ry === 0) return [["L", x2, y2]];
  const phi = (phiDeg * Math.PI) / 180, cp = Math.cos(phi), sp = Math.sin(phi);
  const dx = (x1 - x2) / 2, dy = (y1 - y2) / 2;
  const x1p = cp * dx + sp * dy, y1p = -sp * dx + cp * dy;
  rx = Math.abs(rx); ry = Math.abs(ry);
  const lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lam > 1) { rx *= Math.sqrt(lam); ry *= Math.sqrt(lam); }
  const sign = fa === fs ? -1 : 1;
  const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
  const co = sign * Math.sqrt(Math.max(0, num / (rx * rx * y1p * y1p + ry * ry * x1p * x1p)));
  const cxp = (co * rx * y1p) / ry, cyp = (-co * ry * x1p) / rx;
  const cx = cp * cxp - sp * cyp + (x1 + x2) / 2, cy = sp * cxp + cp * cyp + (y1 + y2) / 2;
  const ang = (ux, uy, vx, vy) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  let t1 = ang(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let dt = ang((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
  if (!fs && dt > 0) dt -= 2 * Math.PI;
  if (fs && dt < 0) dt += 2 * Math.PI;
  const segs = Math.ceil(Math.abs(dt) / (Math.PI / 2));
  const out = [];
  const d = dt / segs;
  const k = (4 / 3) * Math.tan(d / 4);
  const pt = (t) => [cx + rx * Math.cos(t) * cp - ry * Math.sin(t) * sp, cy + rx * Math.cos(t) * sp + ry * Math.sin(t) * cp];
  const der = (t) => [-rx * Math.sin(t) * cp - ry * Math.cos(t) * sp, -rx * Math.sin(t) * sp + ry * Math.cos(t) * cp];
  for (let s = 0; s < segs; s++) {
    const a = t1 + s * d, b = a + d;
    const p0 = pt(a), p3 = pt(b), d0 = der(a), d3 = der(b);
    out.push(["C", p0[0] + k * d0[0], p0[1] + k * d0[1], p3[0] - k * d3[0], p3[1] - k * d3[1], p3[0], p3[1]]);
  }
  return out;
}

function ellipsePath(cx, cy, rx, ry) {
  const k = 0.5522847498;
  return [["M", cx + rx, cy], ["C", cx + rx, cy + k * ry, cx + k * rx, cy + ry, cx, cy + ry], ["C", cx - k * rx, cy + ry, cx - rx, cy + k * ry, cx - rx, cy],
    ["C", cx - rx, cy - k * ry, cx - k * rx, cy - ry, cx, cy - ry], ["C", cx + k * rx, cy - ry, cx + rx, cy - k * ry, cx + rx, cy], ["Z"]];
}

function shapePath(el) {
  const a = el.attrs;
  switch (el.name) {
    case "path": return parsePathData(a.d || "");
    case "rect": {
      const x = length(a.x), y = length(a.y), w = length(a.width), h = length(a.height);
      let rx = length(a.rx, NaN), ry = length(a.ry, NaN);
      if (isNaN(rx)) rx = isNaN(ry) ? 0 : ry;
      if (isNaN(ry)) ry = rx;
      if (!(w > 0 && h > 0)) return [];
      if (!rx) return [["M", x, y], ["L", x + w, y], ["L", x + w, y + h], ["L", x, y + h], ["Z"]];
      rx = Math.min(rx, w / 2); ry = Math.min(ry, h / 2);
      return parsePathData(`M${x + rx},${y}H${x + w - rx}A${rx},${ry} 0 0 1 ${x + w},${y + ry}V${y + h - ry}A${rx},${ry} 0 0 1 ${x + w - rx},${y + h}H${x + rx}A${rx},${ry} 0 0 1 ${x},${y + h - ry}V${y + ry}A${rx},${ry} 0 0 1 ${x + rx},${y}Z`);
    }
    case "circle": return ellipsePath(length(a.cx), length(a.cy), length(a.r), length(a.r));
    case "ellipse": return ellipsePath(length(a.cx), length(a.cy), length(a.rx), length(a.ry));
    case "line": return [["M", length(a.x1), length(a.y1)], ["L", length(a.x2), length(a.y2)]];
    case "polyline":
    case "polygon": {
      const n = (a.points || "").trim().split(/[\s,]+/).map(Number);
      const d = [];
      for (let i = 0; i + 1 < n.length; i += 2) d.push([i ? "L" : "M", n[i], n[i + 1]]);
      if (el.name === "polygon" && d.length) d.push(["Z"]);
      return d;
    }
  }
  return [];
}

// --- CSS ---
function parseCSS(text) {
  const rules = [];
  for (const m of text.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    const decl = parseDecl(m[2]);
    for (const sel of m[1].split(",")) rules.push({ sel: sel.trim(), decl });
  }
  return rules;
}
function parseDecl(s) {
  const out = {};
  for (const part of (s || "").split(";")) {
    const i = part.indexOf(":");
    if (i > 0) out[part.slice(0, i).trim().toLowerCase()] = part.slice(i + 1).trim().replace(/\s*!important$/, "");
  }
  return out;
}
function matches(sel, el) {
  if (sel === el.name || sel === "*") return true;
  if (sel.startsWith(".")) return (el.attrs.class || "").split(/\s+/).includes(sel.slice(1));
  if (sel.startsWith("#")) return el.attrs.id === sel.slice(1);
  const m = /^(\w+)\.([\w-]+)$/.exec(sel);
  if (m) return el.name === m[1] && (el.attrs.class || "").split(/\s+/).includes(m[2]);
  return false;
}

const INHERITED = ["fill", "fill-opacity", "fill-rule", "stroke", "stroke-width", "stroke-opacity", "stroke-linecap", "stroke-linejoin", "stroke-miterlimit", "stroke-dasharray", "stroke-dashoffset", "font-family", "font-size", "font-weight", "font-style", "text-anchor", "visibility", "color", "dominant-baseline"];

function fontShorthand(v, st) {
  // e.g. "italic bold 10px 'Arial'" (matplotlib writes this)
  const m = /^(.*?)(?:^|\s)([\d.]+(?:px|pt|em|%))(?:\/\S+)?\s+(.+)$/.exec(v.trim()) || /^(.*?)(?:^|\s)([\d.]+)(?:\/\S+)?\s+([^\d\s].*)$/.exec(v.trim());
  if (!m) return;
  for (const w of m[1].split(/\s+/)) {
    if (/italic|oblique/.test(w)) st["font-style"] = "italic";
    if (/bold|[6-9]00/.test(w)) st["font-weight"] = "bold";
  }
  st["font-size"] = m[2];
  st["font-family"] = m[3];
}

export function extractSVG(source) {
  const root = parseXML(typeof source === "string" ? source : new TextDecoder().decode(source));
  const svg = root.children.find((c) => c.name === "svg" || c.name.endsWith(":svg"));
  if (!svg) throw new Error("No <svg> element found.");
  const ids = new Map();
  const css = [];
  (function index(el) {
    if (el.attrs?.id) ids.set(el.attrs.id, el);
    if (el.name === "style") css.push(...parseCSS(el.text));
    el.children.forEach(index);
  })(svg);

  const vb = (svg.attrs.viewBox || "").split(/[\s,]+/).map(Number);
  const unitOf = (v) => /(px|pt|pc|mm|cm|in)\s*$/i.exec(v || "")?.[1]?.toLowerCase() || "";
  const wPt = svg.attrs.width && !/%$/.test(svg.attrs.width) ? parseFloat(svg.attrs.width) * UNIT[unitOf(svg.attrs.width)] : vb.length === 4 ? vb[2] * 0.75 : 600;
  const hPt = svg.attrs.height && !/%$/.test(svg.attrs.height) ? parseFloat(svg.attrs.height) * UNIT[unitOf(svg.attrs.height)] : vb.length === 4 ? vb[3] * 0.75 : 400;
  let rootM = [0.75, 0, 0, 0.75, 0, 0];
  if (vb.length === 4 && vb[2] > 0 && vb[3] > 0) {
    const sx = wPt / vb[2], sy = hPt / vb[3];
    const s = Math.min(sx, sy);
    rootM = [s, 0, 0, s, -vb[0] * s + (wPt - vb[2] * s) / 2, -vb[1] * s + (hPt - vb[3] * s) / 2];
  }
  const pageBox = [0, 0, wPt, hPt];
  const items = [], glyphs = [], clips = {};
  const warnings = new Set();
  let seq = 0, clipSeq = 0;

  const styleOf = (el, parent) => {
    const st = {};
    for (const k of INHERITED) if (parent[k] !== undefined) st[k] = parent[k];
    for (const [k, v] of Object.entries(el.attrs)) if (INHERITED.includes(k) || k === "opacity" || k === "display" || k === "clip-path" || k === "font") st[k] = v;
    for (const r of css) if (matches(r.sel, el)) Object.assign(st, r.decl);
    Object.assign(st, parseDecl(el.attrs.style));
    if (st.font) {
      fontShorthand(st.font, st);
      delete st.font;
    }
    if (el.attrs.opacity === undefined && st.opacity === parent.opacity) delete st.opacity;
    return st;
  };

  const paint = (st, key, ctx) => {
    const c = parseColor(st[key] ?? (key === "fill" ? "#000000" : "none"), st.color && parseColor(st.color)?.color);
    if (!c) return null;
    if (c.url) {
      const g = ids.get(c.url);
      const stop = g && g.children.find((x) => x.name === "stop");
      if (!stop) return null;
      const sst = { ...stop.attrs, ...parseDecl(stop.attrs.style) };
      ctx.effects.add("gradient");
      return { color: parseColor(sst["stop-color"] || "#000")?.color || "#000000", alpha: 1 };
    }
    const op = parseFloat(st[key + "-opacity"] ?? 1);
    return { color: c.color, alpha: c.alpha * op * ctx.opacity };
  };

  const clipFor = (st, m) => {
    const ref = /url\(\s*['"]?#([^'")]+)/.exec(st["clip-path"] || "")?.[1];
    const cp = ref && ids.get(ref);
    if (!cp) return null;
    const d = [];
    const bbox = emptyBox();
    (function walk(el, mm) {
      for (const c of el.children) {
        const m2 = concat(parseTransform(c.attrs.transform), mm);
        if (c.name === "use") {
          const t = ids.get((c.attrs["xlink:href"] || c.attrs.href || "").slice(1));
          if (t) walk({ children: [t] }, concat([1, 0, 0, 1, length(c.attrs.x), length(c.attrs.y)], m2));
          continue;
        }
        for (const cmd of shapePath(c)) {
          const o = [cmd[0]];
          for (let i = 1; i < cmd.length; i += 2) {
            const p = apply(m2, cmd[i], cmd[i + 1]);
            boxAdd(bbox, p[0], p[1]);
            o.push(p[0], p[1]);
          }
          d.push(o);
        }
      }
    })(cp, concat(parseTransform(cp.attrs.transform), m));
    if (!d.length) return null;
    const id = "c" + clipSeq++;
    const pts = d.filter((c) => c[0] !== "Z");
    const isRect = pts.length <= 5 && pts.every((c) => c[0] !== "C");
    clips[id] = { id, kind: "path", d, bbox, evenOdd: false, isRect };
    return id;
  };

  const emitShape = (el, st, m, ctx) => {
    const d0 = shapePath(el);
    if (!d0.length) return;
    const d = d0.map((c) => {
      const o = [c[0]];
      for (let i = 1; i < c.length; i += 2) o.push(...apply(m, c[i], c[i + 1]));
      return o;
    });
    const bbox = emptyBox();
    for (const c of d) for (let i = 1; i < c.length; i += 2) boxAdd(bbox, c[i], c[i + 1]);
    const fill = el.name === "line" || el.name === "polyline" && st.fill === undefined ? null : paint(st, "fill", ctx);
    const stroke = paint(st, "stroke", ctx);
    if (!fill && !stroke) return;
    const k = expansion(m);
    const dash = st["stroke-dasharray"] && st["stroke-dasharray"] !== "none" ? st["stroke-dasharray"].split(/[\s,]+/).map((v) => length(v) * k) : null;
    const cap = { round: "Round", square: "Square" }[st["stroke-linecap"]] || "Butt";
    const join = { round: "Round", bevel: "Bevel" }[st["stroke-linejoin"]] || "Miter";
    items.push({
      type: "path", seq: seq++, d, bbox, clip: ctx.clips.slice(),
      fill: fill ? { color: fill.color, alpha: fill.alpha, evenOdd: st["fill-rule"] === "evenodd" } : null,
      stroke: stroke ? { color: stroke.color, alpha: stroke.alpha, width: length(st["stroke-width"] ?? 1) * k, cap, join, miter: parseFloat(st["stroke-miterlimit"] || 4), dash, dashPhase: length(st["stroke-dashoffset"] || 0) * k } : null,
      effects: ctx.effects.size ? [...ctx.effects] : undefined,
    });
  };

  const emitText = (el, st, m, ctx) => {
    // Flatten text + tspans into runs with explicit or flowing positions.
    let cx = length(el.attrs.x?.split(/[\s,]+/)[0]), cy = length(el.attrs.y?.split(/[\s,]+/)[0]);
    const pieces = [];
    (function walk(node, nst, isRoot) {
      if (!isRoot) {
        if (node.attrs.x !== undefined) cx = length(node.attrs.x.split(/[\s,]+/)[0]);
        if (node.attrs.y !== undefined) cy = length(node.attrs.y.split(/[\s,]+/)[0]);
        if (node.attrs.dx) cx += length(node.attrs.dx.split(/[\s,]+/)[0]);
        if (node.attrs.dy) cy += length(node.attrs.dy.split(/[\s,]+/)[0]);
      }
      const own = node.text.replace(/\s+/g, " ");
      const kids = node.children.filter((c) => c.name === "tspan");
      if (own.trim() && !kids.length) pieces.push({ text: own, st: nst, x: cx, y: cy });
      else if (own.trim()) pieces.push({ text: own.trim(), st: nst, x: cx, y: cy });
      for (const k of kids) {
        const s2 = styleOf(k, nst);
        const before = pieces.length;
        walk(k, s2, false);
        // Flowing text continues after the span.
        if (pieces.length > before) {
          const p = pieces[pieces.length - 1];
          cx = p.x + measure(p.text, p.st);
          cy = p.y;
        }
      }
    })(el, st, true);
    // Group pieces sharing a start position (text-anchor applies per chunk).
    for (const p of pieces) {
      const size = length(p.st["font-size"] || 16);
      const famRaw = (p.st["font-family"] || "Arial").split(",")[0].replace(/['"]/g, "").trim();
      const fn = parseFontName(famRaw);
      const bold = /bold|[6-9]00/.test(p.st["font-weight"] || "") || fn.bold;
      const italic = /italic|oblique/.test(p.st["font-style"] || "") || fn.italic;
      const width = measure(p.text, p.st);
      const anchor = p.st["text-anchor"] || "start";
      let x = p.x - (anchor === "middle" ? width / 2 : anchor === "end" ? width : 0);
      let y = p.y;
      const db = p.st["dominant-baseline"];
      if (db === "central" || db === "middle") y += 0.35 * size;
      else if (db === "hanging" || db === "text-before-edge") y += 0.75 * size;
      const fill = paint(p.st, "fill", ctx) || { color: "#000000", alpha: 1 };
      for (const ch of p.text) {
        const adv = charAdvance(ch, bold, italic) * size;
        const gm = concat([size, 0, 0, size, x, y], m);
        const gs = expansion(gm);
        const [gx, gy] = apply(m, x, y);
        const dx = gm[0] / gs, dyy = gm[1] / gs;
        glyphs.push({
          seq: seq++, ch, x: gx, y: gy, size: gs, angle: (Math.atan2(gm[1], gm[0]) * 180) / Math.PI, dir: [dx, dyy], adv: adv * expansion(m),
          family: fn.family === "Unknown" ? famRaw : fn.family, postscript: famRaw, bold, italic, color: fill.color, alpha: fill.alpha, stroked: false, font: null,
          effects: ctx.effects.size ? [...ctx.effects] : undefined, clipped: false,
        });
        x += adv;
      }
    }
  };

  const measure = (text, st) => {
    const size = length(st["font-size"] || 16);
    const bold = /bold|[6-9]00/.test(st["font-weight"] || "");
    const italic = /italic|oblique/.test(st["font-style"] || "");
    let w = 0;
    for (const ch of text) w += charAdvance(ch, bold, italic);
    return w * size;
  };

  const emitImage = (el, m, ctx) => {
    const href = el.attrs["xlink:href"] || el.attrs.href || "";
    const mm = /^data:(image\/(?:png|jpeg|jpg));base64,(.*)$/s.exec(href.trim());
    if (!mm) {
      warnings.add("Linked (non-embedded) images were skipped.");
      return;
    }
    const bin = typeof atob === "function" ? Uint8Array.from(atob(mm[2].replace(/\s+/g, "")), (c) => c.charCodeAt(0)) : Uint8Array.from(Buffer.from(mm[2], "base64"));
    const x = length(el.attrs.x), y = length(el.attrs.y), w = length(el.attrs.width), h = length(el.attrs.height);
    const matrix = concat([w, 0, 0, h, x, y], m);
    const dims = imageSize(bin);
    const bbox = emptyBox();
    for (const [u, v] of [[0, 0], [1, 0], [0, 1], [1, 1]]) boxAdd(bbox, ...apply(matrix, u, v));
    items.push({ type: "image", seq: seq++, matrix, bbox, pxW: dims.w, pxH: dims.h, data: bin, mime: mm[1].replace("jpg", "jpeg"), clip: ctx.clips.slice(), effects: ctx.effects.size ? [...ctx.effects] : [] });
  };

  const walk = (el, parentSt, m, ctx, depth = 0) => {
    if (depth > 50) return;
    for (const c of el.children) {
      if (["defs", "clipPath", "mask", "pattern", "marker", "symbol", "style", "title", "desc", "metadata", "linearGradient", "radialGradient", "filter"].includes(c.name)) continue;
      const st = styleOf(c, parentSt);
      if (st.display === "none" || st.visibility === "hidden") continue;
      const m2 = concat(parseTransform(c.attrs.transform), m);
      const ctx2 = { clips: ctx.clips.slice(), effects: new Set(ctx.effects), opacity: ctx.opacity };
      if (c.attrs.opacity !== undefined || (st.opacity !== undefined && c.attrs.style?.includes("opacity"))) {
        const op = parseFloat(st.opacity ?? c.attrs.opacity);
        if (op < 1) {
          ctx2.opacity *= op;
          ctx2.effects.add("transparency");
        }
      }
      if (c.attrs.filter || st.filter) ctx2.effects.add("softmask");
      if (c.attrs.mask) ctx2.effects.add("softmask");
      const clip = clipFor(st, m2);
      if (clip) ctx2.clips.push(clip);
      if (c.name === "g" || c.name === "svg" || c.name === "a" || c.name === "switch") walk(c, st, c.name === "svg" && c !== svg ? concat([1, 0, 0, 1, length(c.attrs.x), length(c.attrs.y)], m2) : m2, ctx2, depth + 1);
      else if (c.name === "use") {
        const t = ids.get((c.attrs["xlink:href"] || c.attrs.href || "").replace(/^#/, ""));
        if (t) walk({ children: [t] }, st, concat([1, 0, 0, 1, length(c.attrs.x), length(c.attrs.y)], m2), ctx2, depth + 1);
      } else if (c.name === "text") emitText(c, st, m2, ctx2);
      else if (c.name === "image") emitImage(c, m2, ctx2);
      else emitShape(c, st, m2, ctx2);
    }
  };
  // Symbols referenced by <use> are rendered via the walker; skip them at top level.
  walk(svg, { fill: "#000000" }, rootM, { clips: [], effects: new Set(), opacity: 1 });
  return { pageBox, items, glyphs, clips, warnings: [...warnings] };
}

// PNG/JPEG pixel dimensions from the header.
export function imageSize(b) {
  if (b[0] === 0x89 && b[1] === 0x50) return { w: (b[16] << 24) | (b[17] << 16) | (b[18] << 8) | b[19], h: (b[20] << 24) | (b[21] << 16) | (b[22] << 8) | b[23] };
  let i = 2;
  while (i < b.length) {
    if (b[i] !== 0xff) break;
    const marker = b[i + 1];
    const len = (b[i + 2] << 8) | b[i + 3];
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { h: (b[i + 5] << 8) | b[i + 6], w: (b[i + 7] << 8) | b[i + 8] };
    i += 2 + len;
  }
  return { w: 1, h: 1 };
}
