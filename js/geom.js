// Geometry helpers. All scene coordinates are PDF points (1/72 in), y pointing down.

export const PT_PER_MM = 72 / 25.4;
export const mm2pt = (mm) => mm * PT_PER_MM;
export const pt2mm = (pt) => pt / PT_PER_MM;

// Matrices are [a, b, c, d, e, f] as in PDF: x' = a*x + c*y + e, y' = b*x + d*y + f.
export const IDENTITY = [1, 0, 0, 1, 0, 0];

export function concat(m, n) {
  // m then n
  return [
    m[0] * n[0] + m[1] * n[2],
    m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2],
    m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4],
    m[4] * n[1] + m[5] * n[3] + n[5],
  ];
}

export function apply(m, x, y) {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

export function expansion(m) {
  return Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
}

export const emptyBox = () => [Infinity, Infinity, -Infinity, -Infinity];

export function boxAdd(b, x, y) {
  if (x < b[0]) b[0] = x;
  if (y < b[1]) b[1] = y;
  if (x > b[2]) b[2] = x;
  if (y > b[3]) b[3] = y;
  return b;
}

export function boxUnion(a, b) {
  if (!b || !isFinite(b[0])) return a;
  if (!a || !isFinite(a[0])) return b.slice();
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
}

export function boxIntersect(a, b) {
  const r = [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
  return r[0] <= r[2] && r[1] <= r[3] ? r : null;
}

export const boxW = (b) => b[2] - b[0];
export const boxH = (b) => b[3] - b[1];
export const boxArea = (b) => Math.max(0, boxW(b)) * Math.max(0, boxH(b));
export const boxCenter = (b) => [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];

export function boxContains(outer, inner, tol = 0) {
  return inner[0] >= outer[0] - tol && inner[1] >= outer[1] - tol && inner[2] <= outer[2] + tol && inner[3] <= outer[3] + tol;
}

export function boxContainsPoint(b, x, y, tol = 0) {
  return x >= b[0] - tol && x <= b[2] + tol && y >= b[1] - tol && y <= b[3] + tol;
}

export function boxIoU(a, b) {
  const i = boxIntersect(a, b);
  if (!i) return 0;
  const ia = boxArea(i);
  return ia / (boxArea(a) + boxArea(b) - ia || 1);
}

export function boxEq(a, b, tol) {
  return Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol && Math.abs(a[2] - b[2]) <= tol && Math.abs(a[3] - b[3]) <= tol;
}

export function boxExpand(b, d) {
  return [b[0] - d, b[1] - d, b[2] + d, b[3] + d];
}

export function median(arr) {
  if (!arr.length) return NaN;
  const s = [...arr].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function round(v, d = 2) {
  const f = 10 ** d;
  return Math.round(v * f) / f;
}

// Small deterministic hash (FNV-1a) used for stable object IDs.
export function hash(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}
