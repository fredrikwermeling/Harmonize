// Reports per figure and for the whole manuscript: what was changed automatically,
// what was accepted, what was rejected and what is still flagged. HTML for viewing, Markdown for saving.
import { manuscriptSummary } from "./consistency.js";
import { pt2mm, round } from "./geom.js";
import { decisionsFor } from "./process.js";

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function figureSections(project, f) {
  const dec = decisionsFor(project, f.id);
  return {
    auto: f.log.filter((l) => l.kind === "auto").map((l) => l.text),
    accepted: f.log.filter((l) => l.kind === "accepted").map((l) => (l.source === "ai" ? "[AI] " : "") + l.text),
    rejected: dec.rejected.map((r) => r.message),
    pending: f.findings.filter((x) => x.status === "pending").map((x) => x.message),
    flagged: f.findings.filter((x) => x.status === "flag").map((x) => x.message),
    warnings: f.warnings || [],
  };
}

const TITLES = { auto: "Changed automatically", accepted: "Accepted changes", rejected: "Rejected suggestions", pending: "Open suggestions", flagged: "Still flagged", warnings: "Conversion warnings" };

export function reportMarkdown(project) {
  const lines = [`# Harmonize report — ${project.name}`, "", `Generated ${new Date().toISOString().slice(0, 16).replace("T", " ")} · template "${project.template.name}" · ${project.figures.length} figure${project.figures.length === 1 ? "" : "s"}`, ""];
  const s = manuscriptSummary(project);
  lines.push("## Manuscript", "");
  lines.push("### Figure widths", "", "| Figure | Width (mm) | Height (mm) | OK |", "|---|---|---|---|");
  for (const w of s.widths) lines.push(`| ${w.figure} | ${w.w} | ${w.h} | ${w.ok ? "yes" : "**no**"} |`);
  lines.push("", "### Group colors", "");
  if (!s.colors.length) lines.push("No group labels with colors found.");
  else {
    lines.push("| Label | Colors used | Where | Consistent |", "|---|---|---|---|");
    for (const c of s.colors) lines.push(`| ${c.label} | ${c.distinct.join(", ")}${c.mapped ? ` (mapped ${c.mapped})` : ""} | ${c.uses.map((u) => `${u.figure}${u.panel ? " " + u.panel : ""}: ${u.color}`).join("; ")} | ${c.consistent ? "yes" : "**no**"} |`);
  }
  lines.push("", "### Graph sizes", "", Object.entries(s.sizeCounts).map(([k, v]) => `${k}: ${v}`).join(" · ") || "No graphs detected.", "");
  if (s.graphs.length) {
    lines.push("| Figure | Graph | Axis box (mm) | Nearest | Matches |", "|---|---|---|---|---|");
    for (const g of s.graphs) lines.push(`| ${g.figure} | ${g.graph} | ${g.w} × ${g.h} | ${g.standard} | ${g.ok ? "yes" : "**no**"} |`);
  }
  lines.push("", "### Terminology", "");
  if (!s.terminology.length) lines.push("No variant spellings found.");
  for (const t of s.terminology) lines.push(`- ${t.used.map((u) => `"${u.variant}" (${u.figures.join(", ")})`).join(" vs ")}`);
  lines.push("", "### Panel letters", "", "| Figure | Letters | Sequential | Sizes (pt) | Bold |", "|---|---|---|---|---|");
  for (const l of s.letters) lines.push(`| ${l.figure} | ${l.letters || "–"} | ${l.sequential ? "yes" : "**no**"} | ${l.sizes.join(", ") || "–"} | ${l.bold.join(", ") || "–"} |`);
  lines.push("");
  for (const f of project.figures) {
    lines.push(`## ${f.name}`, "", `${round(pt2mm(f.page.w), 1)} × ${round(pt2mm(f.page.h), 1)} mm · ${f.graphs.length} graph${f.graphs.length === 1 ? "" : "s"} · panels ${f.panels.map((p) => p.letter).join(", ") || "–"}`, "");
    const sec = figureSections(project, f);
    for (const [k, items] of Object.entries(sec)) {
      if (!items.length) continue;
      lines.push(`### ${TITLES[k]}`, "", ...items.map((i) => `- ${i}`), "");
    }
  }
  return lines.join("\n");
}

export function reportHTML(project) {
  const s = manuscriptSummary(project);
  const table = (head, rows) => `<table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
  const ok = (b) => (b ? `<span class="ok">yes</span>` : `<span class="bad">no</span>`);
  const sw = (c) => `<span class="sw" style="background:${c}"></span>${c}`;
  const parts = [];
  parts.push(`<h1>Harmonize report — ${esc(project.name)}</h1><p class="meta">Generated ${new Date().toLocaleString()} · template “${esc(project.template.name)}” · ${project.figures.length} figure(s)</p>`);
  parts.push(`<h2>Manuscript</h2><h3>Figure widths</h3>` + table(["Figure", "Width (mm)", "Height (mm)", "OK"], s.widths.map((w) => [esc(w.figure), w.w, w.h, ok(w.ok)])));
  parts.push(`<h3>Group colors</h3>` + (s.colors.length ? table(["Label", "Colors", "Where", "Consistent"], s.colors.map((c) => [esc(c.label), c.distinct.map(sw).join(" "), c.uses.map((u) => `${esc(u.figure)}${u.panel ? " " + u.panel : ""}: ${sw(u.color)}`).join("<br>"), ok(c.consistent)])) : "<p>No group labels with colors found.</p>"));
  parts.push(`<h3>Graph sizes</h3><p>${Object.entries(s.sizeCounts).map(([k, v]) => `${esc(k)}: ${v}`).join(" · ") || "No graphs detected."}</p>` + (s.graphs.length ? table(["Figure", "Graph", "Axis box (mm)", "Nearest", "Matches"], s.graphs.map((g) => [esc(g.figure), esc(g.graph), `${g.w} × ${g.h}`, g.standard, ok(g.ok)])) : ""));
  parts.push(`<h3>Terminology</h3>` + (s.terminology.length ? `<ul>${s.terminology.map((t) => `<li>${t.used.map((u) => `“${esc(u.variant)}” (${esc(u.figures.join(", "))})`).join(" vs ")}</li>`).join("")}</ul>` : "<p>No variant spellings found.</p>"));
  parts.push(`<h3>Panel letters</h3>` + table(["Figure", "Letters", "Sequential", "Sizes (pt)", "Bold"], s.letters.map((l) => [esc(l.figure), esc(l.letters || "–"), ok(l.sequential), l.sizes.join(", ") || "–", l.bold.join(", ") || "–"])));
  for (const f of project.figures) {
    parts.push(`<h2>${esc(f.name)}</h2><p class="meta">${round(pt2mm(f.page.w), 1)} × ${round(pt2mm(f.page.h), 1)} mm · ${f.graphs.length} graph(s) · panels ${esc(f.panels.map((p) => p.letter).join(", ") || "–")}</p>`);
    const sec = figureSections(project, f);
    for (const [k, items] of Object.entries(sec)) {
      if (!items.length) continue;
      parts.push(`<h3 class="${k}">${TITLES[k]} (${items.length})</h3><ul>${items.map((i) => `<li>${esc(i)}</li>`).join("")}</ul>`);
    }
  }
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Harmonize report — ${esc(project.name)}</title><style>
:root{--fg:#1d2330;--muted:#5d6675;--line:#dde2ea;--bg:#fff;--ok:#1d7a43;--bad:#b3261e}
@media (prefers-color-scheme: dark){:root{--fg:#e6e9ef;--muted:#9aa3b2;--line:#323846;--bg:#14171d;--ok:#5cc98a;--bad:#ff8a80}}
body{font:14px/1.5 -apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:var(--fg);background:var(--bg);max-width:980px;margin:24px auto;padding:0 16px}
h1{font-size:22px}h2{font-size:18px;margin-top:32px;border-bottom:1px solid var(--line);padding-bottom:4px}h3{font-size:14px;margin:18px 0 6px}
.meta{color:var(--muted)}table{border-collapse:collapse;width:100%;font-size:13px}th,td{border-bottom:1px solid var(--line);padding:4px 8px;text-align:left;vertical-align:top}
.ok{color:var(--ok)}.bad{color:var(--bad);font-weight:600}.sw{display:inline-block;width:10px;height:10px;border:1px solid var(--line);margin-right:4px;vertical-align:-1px}
h3.flagged,h3.pending{color:var(--bad)}ul{padding-left:20px}li{margin:2px 0}
</style></head><body>${parts.join("\n")}</body></html>`;
}
