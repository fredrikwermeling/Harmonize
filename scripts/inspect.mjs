// Dev helper: print detected graphs, panels and text roles. Usage: node scripts/inspect.mjs file.pdf [...]
import fs from "fs";
import { importDocument, nodeText } from "../js/figure.js";
import { analyzeFigure } from "../js/detect.js";
for (const f of process.argv.slice(2)) {
const [fig] = importDocument(fs.readFileSync(f), f.split("/").pop());
analyzeFigure(fig);
console.log("==", fig.name, "graphs", fig.graphs.length, "panels", fig.panels.map(p=>p.letter+":"+p.members.length).join(" "));
for (const g of fig.graphs) console.log(" ", g.id, g.name, g.axisBox.map(v=>v.toFixed(0)).join(","), "ticks", g.ticks.x.length, g.ticks.y.length, g.ticks.length.toFixed(1), g.ticks.dir, Object.entries(g.members).map(([k,v])=>k+":"+v.length).join(" "));
for (const o of fig.objects) if (o.type === "text") console.log("   ", o.id, JSON.stringify(nodeText(o)), o.role, o.roleConfidence, o.graph||"", o.axis||"", o.panel||"");
console.log(" labelColors", fig.labelColors.map(l=>l.label+"="+l.color).join(" "), "outlines", JSON.stringify(fig.outlines.map(o=>o.objs.length)), "images", JSON.stringify(fig.images));
}
