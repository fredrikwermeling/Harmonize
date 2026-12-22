// Writes tests/fixtures/smask_image.pdf: a 4×2 px black image whose left half is transparent through an
// SMask (like a PNG with a transparent background pasted into PowerPoint), placed 100 × 50 pt on the page.
import fs from "fs";
const objs = [];
const add = (s) => objs.push(s);
const rgb = Buffer.alloc(4 * 2 * 3, 0); // all black
const alpha = Buffer.from([0, 0, 255, 255, 0, 0, 255, 255]); // left half transparent
add("<< /Type /Catalog /Pages 2 0 R >>");
add("<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
add("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Resources << /XObject << /Im1 5 0 R >> >> /Contents 4 0 R >>");
const content = "q 100 0 0 50 50 25 cm /Im1 Do Q";
add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
add({ dict: "<< /Type /XObject /Subtype /Image /Width 4 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8 /SMask 6 0 R /Length " + rgb.length + " >>", data: rgb });
add({ dict: "<< /Type /XObject /Subtype /Image /Width 4 /Height 2 /ColorSpace /DeviceGray /BitsPerComponent 8 /Length " + alpha.length + " >>", data: alpha });
const parts = [Buffer.from("%PDF-1.4\n")];
const offsets = [];
let len = parts[0].length;
objs.forEach((o, i) => {
  offsets.push(len);
  const b = typeof o === "string"
    ? Buffer.from(`${i + 1} 0 obj\n${o}\nendobj\n`)
    : Buffer.concat([Buffer.from(`${i + 1} 0 obj\n${o.dict}\nstream\n`), o.data, Buffer.from("\nendstream\nendobj\n")]);
  parts.push(b);
  len += b.length;
});
const xref = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("") + `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${len}\n%%EOF\n`;
parts.push(Buffer.from(xref));
fs.writeFileSync(new URL("../tests/fixtures/smask_image.pdf", import.meta.url), Buffer.concat(parts));
