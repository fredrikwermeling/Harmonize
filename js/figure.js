// Figure model: build a figure (flat z-ordered objects + clip table) from an extracted page,
// clean redundant structure and assign stable object IDs.
import { boxContains, boxEq, boxW, boxH, boxUnion, emptyBox, boxAdd, hash, round } from "./geom.js";
import { mergeText, textBBox, nodeText } from "./text-merge.js";
import { extractPage, openDocument } from "./import-pdf.js";
import { extractSVG } from "./import-svg.js";

export { nodeText, textBBox };

export function objBBox(o) {
  if (o.type === "text") return textBBox(o);
  if (o.type === "path") {
    const b = emptyBox();
    for (const c of o.d) for (let i = 1; i < c.length; i += 2) boxAdd(b, c[i], c[i + 1]);
    return b;
  }
  return o.bbox;
}

export function refreshBBox(o) {
  o.bbox = objBBox(o);
  return o.bbox;
}

function sameClipGeometry(a, b) {
  return a.kind === b.kind && boxEq(a.bbox, b.bbox, 0.05) && (a.d || []).length === (b.d || []).length;
}

// Remove clip paths that cannot change the result: page-sized, equal to or larger than the
// object's own bounds, nested duplicates, and non-reproducible kinds (recorded as warnings).
export function cleanClips(objects, clips, pageBox) {
  const stats = { removed: 0, kept: 0, unsupported: 0 };
  for (const o of objects) {
    if (o.type === "text") {
      stats.removed += (o.clip || []).length;
      o.clip = [];
      continue;
    }
    const chain = [];
    const bb = o.bbox;
    for (const id of o.clip || []) {
      const c = clips[id];
      if (!c) continue;
      if (c.kind !== "path") {
        if (c.kind !== "softmask") stats.unsupported++;
        stats.removed++;
        continue;
      }
      const coversPage = c.isRect && boxContains(c.bbox, pageBox, 1);
      // A clip that cuts off nothing, or less than 0.2 mm, is dropped (fewer clipping masks in Illustrator).
      const coversObj = c.isRect && boxContains(c.bbox, bb, 0.6);
      const dup = chain.some((k) => sameClipGeometry(clips[k], c));
      const outerDup = chain.some((k) => clips[k].isRect && c.isRect && boxContains(c.bbox, clips[k].bbox, 0.05));
      if (coversPage || coversObj || dup || outerDup) {
        stats.removed++;
        continue;
      }
      chain.push(id);
    }
    stats.kept += chain.length;
    o.clip = chain;
  }
  // Merge identical clips so neighbouring objects share one clip group.
  const canon = [];
  const alias = {};
  for (const id of Object.keys(clips)) {
    const c = clips[id];
    const same = canon.find((k) => clips[k].kind === c.kind && sameClipGeometry(clips[k], c) && JSON.stringify(clips[k].d) === JSON.stringify(c.d));
    if (same) alias[id] = same;
    else canon.push(id);
  }
  for (const o of objects) if (o.clip) o.clip = [...new Set(o.clip.map((id) => alias[id] || id))];
  // Drop clips nobody references.
  const used = new Set(objects.flatMap((o) => o.clip || []));
  for (const id of Object.keys(clips)) if (!used.has(id)) delete clips[id];
  return stats;
}

// Remove invisible objects and the white slide background.
export function cleanObjects(objects, pageBox) {
  const removed = [];
  const keep = objects.filter((o) => {
    if (o.type === "path") {
      const pts = o.d.filter((c) => c[0] !== "Z");
      if (pts.length < 2) return false;
      // A fill on open two-point lines paints nothing (matplotlib/EMF markers); drop it.
      if (o.fill && o.stroke) {
        const sps = o.d.reduce((acc, c) => (c[0] === "M" ? [...acc, [c]] : (acc[acc.length - 1]?.push(c), acc)), []);
        if (sps.every((sp) => sp.length === 2 && sp[1][0] === "L")) o.fill = null;
      }
      if (!o.fill && !o.stroke) return false;
      if ((o.fill?.alpha ?? 1) === 0 && !o.stroke) return false;
      const bb = o.bbox;
      if (!isFinite(bb[0])) return false;
      if (o.fill && !o.stroke && o.isRect && boxContains(bb, pageBox, 1) && /^#f{6}$/i.test(o.fill.color)) {
        removed.push("white page background");
        return false;
      }
    }
    return true;
  });
  return { objects: keep, removed };
}

export function assignIds(objects) {
  const seen = new Map();
  for (const o of objects) {
    let base;
    const bb = o.bbox;
    const r = (v) => Math.round(v / 3);
    if (o.type === "text") base = "t" + hash(nodeText(o) + "|" + r(o.lines[0].x) + "," + r(o.lines[0].y));
    else if (o.type === "image") base = "i" + hash(`${r(bb[0])},${r(bb[1])},${r(bb[2])},${r(bb[3])}|${o.pxW}x${o.pxH}`);
    else base = "p" + hash(`${r(bb[0])},${r(bb[1])},${r(bb[2])},${r(bb[3])}|${o.d.length}|${o.fill?.color}|${o.stroke?.color}`);
    base = base.slice(0, 6);
    const n = (seen.get(base) || 0) + 1;
    seen.set(base, n);
    o.id = n === 1 ? base : `${base}_${n}`;
  }
}

let figCounter = 0;

// Build one figure per page of a PDF/SVG document.
export function importDocument(bytes, filename) {
  if (/\.svg$/i.test(filename)) return [buildFigure(extractSVG(bytes), { file: filename, page: 1, pages: 1 })];
  const doc = openDocument(bytes, filename);
  const n = doc.countPages();
  const figures = [];
  for (let i = 0; i < n; i++) {
    const page = doc.loadPage(i);
    figures.push(buildFigure(extractPage(page), { file: filename, page: i + 1, pages: n }));
  }
  return figures;
}

export function buildFigure(ex, source = {}) {
  const texts = mergeText(ex.glyphs);
  let objects = [...ex.items, ...texts].sort((a, b) => a.seq - b.seq);
  for (const o of objects) if (!o.bbox || o.type === "path") refreshBBox(o);
  const cleaned = cleanObjects(objects, ex.pageBox);
  objects = cleaned.objects;
  const clipStats = cleanClips(objects, ex.clips, ex.pageBox);
  for (const o of objects) {
    delete o.seq;
    delete o.isRect;
    if (o.clip && !o.clip.length) delete o.clip;
    if (o.effects && !o.effects.length) delete o.effects;
  }
  assignIds(objects);
  figCounter++;
  const stem = (source.file || "figure").replace(/\.[^.]+$/, "");
  return {
    id: "fig" + hash(stem + "|" + (source.page || 1)).slice(0, 5),
    name: source.pages > 1 ? `${stem} p${source.page}` : stem,
    source,
    page: { w: round(ex.pageBox[2], 3), h: round(ex.pageBox[3], 3) },
    basePage: { w: round(ex.pageBox[2], 3), h: round(ex.pageBox[3], 3) },
    xform: { s: 1, tx: 0, ty: 0 },
    objects,
    clips: ex.clips,
    groups: [],
    graphs: [],
    panels: [],
    warnings: ex.warnings.slice(),
    log: [
      ...(cleaned.removed.length ? [{ kind: "auto", text: `Removed ${cleaned.removed.join(", ")}.` }] : []),
      ...(clipStats.removed ? [{ kind: "auto", text: `Removed ${clipStats.removed} redundant clip path${clipStats.removed > 1 ? "s" : ""} (kept ${clipStats.kept}).` }] : []),
    ],
  };
}

export function contentBBox(fig) {
  let b = null;
  for (const o of fig.objects) b = boxUnion(b, o.bbox);
  return b || [0, 0, fig.page.w, fig.page.h];
}

export function getObj(fig, id) {
  if (!fig._index || fig._index.size !== fig.objects.length || !fig._index.has(id)) {
    Object.defineProperty(fig, "_index", { value: new Map(fig.objects.map((o) => [o.id, o])), enumerable: false, writable: true, configurable: true });
  }
  return fig._index.get(id);
}

export function widthMM(fig) {
  return boxW(contentBBox(fig)) / (72 / 25.4);
}
export function heightMM(fig) {
  return boxH(contentBBox(fig)) / (72 / 25.4);
}
