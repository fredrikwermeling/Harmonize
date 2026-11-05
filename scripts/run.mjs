// Dev helper (needs Google Chrome for PNG renders): process PDFs, write SVGs and PNG renders (original vs exported) to an output dir.
import fs from "fs";
import path from "path";
import * as mupdf from "mupdf";
import { execFileSync } from "child_process";
import { importDocument } from "../js/figure.js";
import { newProject, addFigures, processProject } from "../js/process.js";
import { figureToSVG } from "../js/export-svg.js";

const [outDir, ...files] = process.argv.slice(2);
const project = newProject();
for (const f of files) addFigures(project, importDocument(fs.readFileSync(f), path.basename(f)));
processProject(project);
const render = (bytes, magic, file) => {
  const doc = mupdf.Document.openDocument(bytes, magic);
  const page = doc.loadPage(0);
  fs.writeFileSync(file, page.toPixmap(mupdf.Matrix.scale(3, 3), mupdf.ColorSpace.DeviceRGB, false).asPNG());
};
files.forEach((f, i) => render(fs.readFileSync(f), "application/pdf", path.join(outDir, `orig${i + 1}.png`)));
project.figures.forEach((fig, i) => {
  const svg = figureToSVG(fig);
  fs.writeFileSync(path.join(outDir, `${fig.name}.svg`), svg);
  const svgPath = path.resolve(outDir, `${fig.name}.svg`);
  const wpx = Math.ceil(fig.page.w * 3), hpx = Math.ceil(fig.page.h * 3);
  const html = path.resolve(outDir, `view${i + 1}.html`);
  fs.writeFileSync(html, `<html><body style="margin:0"><img src="${fig.name}.svg" style="width:${wpx}px;height:${hpx}px"></body></html>`);
  try {
    execFileSync("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", ["--headless=new", "--disable-gpu", "--hide-scrollbars", `--screenshot=${path.resolve(outDir, `out${i + 1}.png`)}`, `--window-size=${wpx},${hpx}`, "file://" + html], { stdio: "ignore", timeout: 30000 });
  } catch (e) { console.log("render failed", e.message); }
  console.log(`== ${fig.name} ${(fig.page.w / 72 * 25.4).toFixed(1)}×${(fig.page.h / 72 * 25.4).toFixed(1)} mm`);
  for (const l of fig.log) console.log(`  [${l.kind}] ${l.text}`);
  for (const f of fig.findings) console.log(`  <${f.level}/${f.status}> ${f.message}`);
});
