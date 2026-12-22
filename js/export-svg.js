// SVG export: real <text>, named groups (id + data-name, shown as layers/groups in
// Illustrator), only clip paths that matter, dimensions in mm, coordinates in pt.
import { buildTree } from "./structure.js";
import { pt2mm, round, boxW, boxH } from "./geom.js";

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const n = (v) => {
  const r = Math.round(v * 1000) / 1000;
  return Object.is(r, -0) ? "0" : String(r);
};

export function pathData(d) {
  return d.map((c) => c[0] + (c.length > 1 ? c.slice(1).map(n).join(" ") : "")).join("");
}

function base64(bytes) {
  if (typeof Buffer !== "undefined" && typeof window === "undefined") return Buffer.from(bytes).toString("base64");
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

// Illustrator-style ids: readable, unique, special characters escaped as _xHH_.
function idMaker() {
  const used = new Set();
  return (name) => {
    let id = String(name).trim().replace(/\s*\/\s*/g, "/").replace(/\s+/g, "_").replace(/[^A-Za-z0-9_.-]/g, (c) => `_x${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}_`);
    if (!/^[A-Za-z_]/.test(id)) id = "_" + id;
    let out = id, i = 2;
    while (used.has(out)) out = `${id}_${i++}`;
    used.add(out);
    return out;
  };
}

function fontAttrs(r, opts) {
  const a = [];
  if (opts.fontNaming === "postscript") {
    const ps = r.family.replace(/\s+/g, "") + (r.bold || r.italic ? "-" + (r.bold ? "Bold" : "") + (r.italic ? "Italic" : "") : "") + (/^Arial$/i.test(r.family) ? "MT" : "");
    a.push(`font-family="${esc(ps)}, ${esc(r.family)}"`);
  } else a.push(`font-family="${esc(r.family)}"`);
  a.push(`font-size="${n(r.size)}"`);
  if (r.bold) a.push(`font-weight="bold"`);
  if (r.italic) a.push(`font-style="italic"`);
  return a;
}

function textSVG(t, opts) {
  const first = t.lines[0];
  // Base style: the one most of the text has (by characters), so only exceptions carry their own font,
  // as Illustrator writes it (a legend is normal text with a few bold words, not bold text with exceptions).
  const weight = new Map();
  for (const l of t.lines) for (const r of l.runs) {
    if (r.shift) continue;
    const k = `${r.family}|${!!r.bold}|${!!r.italic}|${r.size}|${r.color}`;
    weight.set(k, { r, n: (weight.get(k)?.n || 0) + r.text.length });
  }
  const r0 = [...weight.values()].sort((a, b) => b.n - a.n)[0]?.r || first.runs[0];
  const rad = (t.angle * Math.PI) / 180;
  const c = Math.cos(rad), s = Math.sin(rad);
  const x0 = first.x, y0 = first.y;
  const attrs = [...fontAttrs(r0, opts), `fill="${r0.color}"`];
  if (r0.alpha < 1) attrs.push(`fill-opacity="${n(r0.alpha)}"`);
  if (t.anchor !== "start") attrs.push(`text-anchor="${t.anchor}"`);
  attrs.push(`transform="matrix(${n(c)} ${n(s)} ${n(-s)} ${n(c)} ${n(x0)} ${n(y0)})"`);
  const lines = t.lines.map((l) => {
    // Line anchor in the text's local (rotated) frame.
    const dx = l.x - x0, dy = l.y - y0;
    const lx = dx * c + dy * s, ly = -dx * s + dy * c;
    const hostSize = Math.max(...l.runs.filter((r) => !r.shift).map((r) => r.size), r0.size);
    let shifted = 0;
    const runs = l.runs.map((r) => {
      const a = [];
      // PostScript names carry the weight and style (Arial-BoldMT), so a run that differs needs its own name;
      // otherwise Illustrator is asked for "Arial-BoldMT, not bold", which does not exist.
      const psDiffers = opts.fontNaming === "postscript" && (!!r.bold !== !!r0.bold || !!r.italic !== !!r0.italic);
      if (r.family !== r0.family || psDiffers) a.push(...fontAttrs(r, opts).slice(0, 1));
      if (Math.abs(r.size - r0.size) > 0.001) a.push(`font-size="${n(r.size)}"`);
      if (r.bold !== r0.bold) a.push(`font-weight="${r.bold ? "bold" : "normal"}"`);
      if (r.italic !== r0.italic) a.push(`font-style="${r.italic ? "italic" : "normal"}"`);
      if (r.color !== r0.color) a.push(`fill="${r.color}"`);
      const want = r.shift === "super" ? -0.33 * hostSize : r.shift === "sub" ? 0.2 * hostSize : 0;
      if (Math.abs(want - shifted) > 0.001) a.push(`dy="${n(want - shifted)}"`);
      shifted = want;
      const body = esc(r.text);
      return a.length ? `<tspan ${a.join(" ")}>${body}</tspan>` : body;
    }).join("");
    return `<tspan x="${n(lx)}" y="${n(ly)}"${l.ws ? ` word-spacing="${n(l.ws)}"` : ""}>${runs}</tspan>`;
  });
  const name = t.name ? ` data-name="${esc(t.name)}"` : "";
  return `<text${name} ${attrs.join(" ")} xml:space="preserve">${lines.join("")}</text>`;
}

function pathSVG(o) {
  const a = [`d="${pathData(o.d)}"`];
  if (o.fill) {
    a.push(`fill="${o.fill.color}"`);
    if (o.fill.alpha < 1) a.push(`fill-opacity="${n(o.fill.alpha)}"`);
    if (o.fill.evenOdd) a.push(`fill-rule="evenodd"`);
  } else a.push(`fill="none"`);
  if (o.stroke) {
    a.push(`stroke="${o.stroke.color}"`, `stroke-width="${n(o.stroke.width)}"`);
    if (o.stroke.alpha < 1) a.push(`stroke-opacity="${n(o.stroke.alpha)}"`);
    if (o.stroke.cap && o.stroke.cap !== "Butt") a.push(`stroke-linecap="${o.stroke.cap === "Round" ? "round" : "square"}"`);
    if (o.stroke.join && o.stroke.join !== "Miter" && o.stroke.join !== "MiterXPS") a.push(`stroke-linejoin="${o.stroke.join.toLowerCase()}"`);
    if (o.stroke.miter && o.stroke.miter !== 4) a.push(`stroke-miterlimit="${n(o.stroke.miter)}"`);
    if (o.stroke.dash?.length) a.push(`stroke-dasharray="${o.stroke.dash.map(n).join(" ")}"`);
    if (o.stroke.dashPhase) a.push(`stroke-dashoffset="${n(o.stroke.dashPhase)}"`);
  }
  if (o.name) a.unshift(`data-name="${o.name.replace(/"/g, "&quot;")}"`);
  return `<path ${a.join(" ")}/>`;
}

// Images are written at their pixel size (not a stretched 1×1 square), which renders reliably in
// browsers on all platforms and in Illustrator. The scale terms need more precision than coordinates.
function imageSVG(o) {
  const m = o.matrix;
  const w = o.pxW || 1, h = o.pxH || 1;
  const k = (v) => String(+v.toPrecision(7));
  const t = [k(m[0] / w), k(m[1] / w), k(m[2] / h), k(m[3] / h), n(m[4]), n(m[5])];
  return `<image width="${w}" height="${h}" preserveAspectRatio="none" transform="matrix(${t.join(" ")})" xlink:href="data:${o.mime || "image/png"};base64,${base64(o.data)}"/>`;
}

export function objectSVG(o, opts = {}) {
  if (o.type === "text") return textSVG(o, opts);
  if (o.type === "path") return pathSVG(o);
  if (o.type === "image") return imageSVG(o);
  return "";
}

export function figureToSVG(fig, opts = {}) {
  const tree = buildTree(fig, opts);
  const byId = new Map(fig.objects.map((o) => [o.id, o]));
  const mkId = idMaker();
  let crop = [0, 0, fig.page.w, fig.page.h];
  if (opts.panelId) {
    const p = fig.panels.find((x) => x.id === opts.panelId);
    if (p?.bbox) crop = p.bbox;
  }
  const usedClips = new Set();
  const out = [];
  const indent = (d) => "  ".repeat(d);

  const emitObjects = (objs, depth) => {
    // Consecutive objects sharing a clip chain share clip groups.
    let i = 0;
    while (i < objs.length) {
      const chain = objs[i].clip || [];
      let j = i;
      while (j + 1 < objs.length && (objs[j + 1].clip || []).join() === chain.join()) j++;
      for (const c of chain) {
        usedClips.add(c);
        out.push(`${indent(depth)}<g style="clip-path:url(#clip-${c});">`);
        depth++;
      }
      for (let k = i; k <= j; k++) out.push(indent(depth) + objectSVG(objs[k], opts));
      for (let c = 0; c < chain.length; c++) out.push(`${indent(--depth)}</g>`);
      i = j + 1;
    }
  };

  const emit = (node, depth) => {
    if (node.type === "object") return emitObjects([byId.get(node.id)], depth);
    const isRoot = node.kind === "figure";
    if (!isRoot) out.push(`${indent(depth)}<g id="${mkId(node.name)}" data-name="${esc(node.name)}">`);
    const d = isRoot ? depth : depth + 1;
    let run = [];
    const flush = () => {
      if (run.length) emitObjects(run, d);
      run = [];
    };
    for (const c of node.children) {
      if (c.type === "object") run.push(byId.get(c.id));
      else {
        flush();
        emit(c, d);
      }
    }
    flush();
    if (!isRoot) out.push(`${indent(depth)}</g>`);
  };
  emit(tree, 1);

  const w = boxW(crop), h = boxH(crop);
  const defs = [...usedClips].map((c) => {
    const cl = fig.clips[c];
    // Same structure Illustrator writes for its own clipping masks: a shape in defs, used by the clipPath.
    return `    <path id="clipshape-${c}" d="${pathData(cl.d)}"${cl.evenOdd ? ' clip-rule="evenodd"' : ""}/>\n    <clipPath id="clip-${c}"><use xlink:href="#clipshape-${c}" style="overflow:visible;"/></clipPath>`;
  });
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<!-- Generated by Harmonize. Units: 1 user unit = 1 pt. -->`,
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" version="1.1" width="${round(pt2mm(w), 3)}mm" height="${round(pt2mm(h), 3)}mm" viewBox="${n(crop[0])} ${n(crop[1])} ${n(w)} ${n(h)}">`,
    `  <title>${esc(fig.name)}${opts.panelId ? " " + esc(opts.panelId.replace("panel_", "panel ")) : ""}</title>`,
    defs.length ? `  <defs>\n${defs.join("\n")}\n  </defs>` : null,
    // For Word: an opaque white page, so the whole picture can be clicked and nothing shows through.
    opts.background ? `  <rect id="background" x="${n(crop[0])}" y="${n(crop[1])}" width="${n(w)}" height="${n(h)}" fill="${opts.background}"/>` : null,
    ...out,
    `</svg>`,
    "",
  ].filter((l) => l !== null).join("\n");
}
