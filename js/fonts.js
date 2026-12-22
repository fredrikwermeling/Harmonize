// Font name parsing, text measurement and the font registry used for PDF export.
import * as mupdf from "mupdf";

export function parseFontName(raw) {
  const name = String(raw || "").replace(/^[A-Z]{6}\+/, "");
  const bold = /bold|black|heavy|semibold|demi/i.test(name);
  const italic = /italic|oblique/i.test(name);
  let family = name
    .replace(/[-,]?(Bold|Italic|Oblique|Regular|Roman|Black|Heavy|Semibold|Demi|Medium|Light|BoldItalic|BoldOblique)+(MT)?$/i, "")
    .replace(/(PSMT|MT|PS)$/, "")
    .replace(/[-,]+$/, "");
  family = family.replace(/([a-z])([A-Z])/g, "$1 $2");
  if (/^arial/i.test(family)) family = family.replace(/^arial/i, "Arial");
  if (/^helvetica/i.test(family)) family = "Helvetica";
  if (/^Times New Roman|^TimesNewRoman/i.test(name)) family = "Times New Roman";
  return { family: family || "Unknown", bold, italic, postscript: name };
}

export const SYMBOL_FONT = /symbol|wingding|dingbat|zapf/i;

// Builtin (Nimbus Sans, metric-compatible with Helvetica and Arial) used for measuring.
const builtin = new Map();
function builtinFont(bold, italic) {
  const key = (bold ? "Bold" : "") + (italic ? "Oblique" : "");
  if (!builtin.has(key)) builtin.set(key, new mupdf.Font(key ? `Helvetica-${key}` : "Helvetica"));
  return builtin.get(key);
}

const widthCache = new Map();
export function charAdvance(ch, bold = false, italic = false) {
  const key = ch + (bold ? "b" : "") + (italic ? "i" : "");
  let w = widthCache.get(key);
  if (w === undefined) {
    const f = builtinFont(bold, italic);
    const gid = f.encodeCharacter(ch.codePointAt(0));
    w = gid ? f.advanceGlyph(gid, 0) : 0.556;
    widthCache.set(key, w);
  }
  return w;
}

export function measureRun(run) {
  let w = 0;
  for (const ch of run.text) w += charAdvance(ch, run.bold, run.italic);
  return w * run.size; // shifted runs (super/subscripts) already carry their own, smaller size
}

export function measureLine(line) {
  // ws: extra space after each space character (justified legend lines).
  const spaces = line.ws ? line.runs.reduce((n, r) => n + (r.text.match(/ /g) || []).length, 0) : 0;
  return line.runs.reduce((s, r) => s + measureRun(r), 0) + (line.ws || 0) * spaces;
}

// Font registry: user-supplied font files (e.g. Arial.ttf from the system) used
// for PDF embedding so Illustrator sees the real family. Falls back to builtin.
export class FontRegistry {
  constructor() {
    this.files = new Map(); // key "family|bold|italic" -> {name, data}
    this.fonts = new Map();
  }
  static key(family, bold, italic) {
    return `${family.toLowerCase()}|${bold ? 1 : 0}|${italic ? 1 : 0}`;
  }
  add(family, bold, italic, data, name) {
    this.files.set(FontRegistry.key(family, bold, italic), { name: name || family, data });
    this.fonts.delete(FontRegistry.key(family, bold, italic));
  }
  // Guess style from a font file name like "Arial Bold Italic.ttf".
  addFile(filename, data) {
    const base = filename.replace(/\.(ttf|otf|ttc)$/i, "");
    const bold = /bold/i.test(base);
    const italic = /italic|oblique/i.test(base);
    const family = base.replace(/[\s-_]*(bold|italic|oblique|regular)/gi, "").trim();
    this.add(family, bold, italic, data, base);
    return { family, bold, italic };
  }
  list() {
    return [...this.files.entries()].map(([k, v]) => ({ key: k, name: v.name }));
  }
  get(family, bold, italic) {
    const key = FontRegistry.key(family, bold, italic);
    if (this.fonts.has(key)) return this.fonts.get(key);
    const file = this.files.get(key);
    let font = null;
    if (file) {
      try {
        font = new mupdf.Font(file.name, file.data);
      } catch (e) {
        font = null;
      }
    }
    this.fonts.set(key, font);
    return font;
  }
  // Best font for a run; reports whether it fell back to the builtin.
  resolve(family, bold, italic, text) {
    const user = this.get(family, bold, italic);
    if (user && [...text].every((c) => c === " " || user.encodeCharacter(c.codePointAt(0)))) {
      return { font: user, fallback: false };
    }
    return { font: builtinFont(bold, italic), fallback: true };
  }
}
