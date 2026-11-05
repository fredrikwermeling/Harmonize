// Color conversion and classification helpers.

export function componentsToHex(color) {
  let r, g, b;
  if (!color || color.length === 0) return "#000000";
  if (color.length === 1) r = g = b = color[0];
  else if (color.length === 3) [r, g, b] = color;
  else if (color.length === 4) {
    const [c, m, y, k] = color;
    r = (1 - c) * (1 - k);
    g = (1 - m) * (1 - k);
    b = (1 - y) * (1 - k);
  } else r = g = b = color[0];
  const h = (v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, "0");
  return "#" + h(r) + h(g) + h(b);
}

export function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || "");
  if (!m) return [0, 0, 0];
  return [parseInt(m[1], 16) / 255, parseInt(m[2], 16) / 255, parseInt(m[3], 16) / 255];
}

export function rgbToHsl([r, g, b]) {
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [h * 60, s, l];
}

// Coarse hue family, used for the red/green check and for readable color names.
export function hueFamily(hex) {
  const [h, s, l] = rgbToHsl(hexToRgb(hex));
  if (s < 0.2 || l < 0.08 || l > 0.95) return l < 0.15 ? "black" : l > 0.9 ? "white" : "grey";
  if (h < 20 || h >= 330) return "red";
  if (h < 45) return "orange";
  if (h < 70) return "yellow";
  if (h < 165) return "green";
  if (h < 200) return "cyan";
  if (h < 260) return "blue";
  return "purple";
}

export function colorName(hex) {
  const fam = hueFamily(hex);
  return `${fam} (${hex})`;
}

export function colorDistance(a, b) {
  const x = hexToRgb(a), y = hexToRgb(b);
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
}
