// Harmonize UI controller.
import JSZip from "jszip";
import { importDocument, nodeText } from "./figure.js";
import { newProject, addFigures, processProject, previewFindings, acceptFinding, rejectFinding, undoDecision, acceptOps, serializeProject, loadProjectFile, missingSources, attachPptx, removeFigure, decisionsFor, describeOp } from "./process.js";
import { figureToSVG } from "./export-svg.js";
import { figureToPDF } from "./export-pdf.js";
import { figuresToPPTX, figureToPNG } from "./export-pptx.js";
import { readPptx } from "./pptx.js";
import { FontRegistry } from "./fonts.js";
import { ROLES, ROLE_LABELS, maxSize } from "./detect.js";
import { CHECKS, LEVELS, defaultTemplate, normalizeTemplate, mplRcParams, plotlyPreset, sharedValues } from "./template.js";
import { manuscriptSummary } from "./consistency.js";
import { reportHTML, reportMarkdown } from "./report.js";
import { packageZip, checkChangeList } from "./ai.js";
import { instructionHeader } from "./changelist.js";
import { pt2mm, round, boxW, boxH } from "./geom.js";
import { hueFamily } from "./color.js";
import { strokeRole } from "./checks.js";
import { captionRuns } from "./caption.js";
import journals from "../presets/journals.json" with { type: "json" };

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const mm = (pt) => round(pt2mm(pt), 1);

const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage unavailable */ } },
};

const state = {
  project: newProject(store.get("ff2.template") || undefined),
  figId: null,
  sel: null, // {kind: 'object'|'graph'|'panel', id}
  overlay: "roles",
  view: "after",
  zoom: "fit",
  tab: "checklist",
  fonts: new FontRegistry(),
  fontNames: [],
  pendingPptx: [],
  ai: null,
  svgFontNaming: store.get("ff2.svgFontNaming") || "css",
  preview: null, // {figId, keys, fig, changed: {before, after}, show: 'before'|'after', label}
};

// ---------- helpers ----------
function toast(msg, ms = 2600) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove("show"), ms);
}
async function busy(text, fn) {
  $("#busyText").textContent = text;
  $("#busy").hidden = false;
  await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 20)));
  try {
    return await fn();
  } catch (e) {
    console.error(e);
    toast("Error: " + e.message, 6000);
  } finally {
    $("#busy").hidden = true;
  }
}
// Inside the claude.ai artifact viewer, files go through its downloads capability;
// plain anchor downloads are blocked there. Elsewhere (GitHub Pages, local) use the anchor.
const inViewer = typeof window.claude?.use === "function";
const viewerDownloads = inViewer ? window.claude.use("downloads").catch(() => null) : Promise.resolve(null);
const VIEWER_EXT = /\.(gif|png|jpe?g|webp|mp4|webm|txt|json|md|docx|pptx|csv|ttf|html|svg|pdf|xlsx|zip)$/i;

async function download(name, data, type = "application/octet-stream") {
  const dl = await viewerDownloads;
  if (dl) {
    const filename = VIEWER_EXT.test(name) ? name : name + ".txt";
    try {
      await dl.save({ filename, data: data instanceof Blob ? data : new Blob([data], { type }) });
    } catch (e) {
      if (e?.code !== "declined") toast("Download failed: " + (e?.message || e?.code || e), 6000);
    }
    return;
  }
  if (inViewer) return toast("Downloads are not available in this view.", 6000);
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 1000);
}
const fig = () => state.project.figures.find((f) => f.id === state.figId);
const safeName = (s) => String(s).replace(/[^\w.-]+/g, "_");

// ---------- processing ----------
function reprocess() {
  endPreview();
  state.changeMarks = null;
  if (state.sel?.kind === "changes") state.sel = null;
  processProject(state.project);
  store.set("ff2.template", state.project.template);
  if (!fig() && state.project.figures.length) state.figId = state.project.figures[0].id;
  render();
}

// fromFolder: files read from the project folder (figures removed from the project stay out, and the
// figure on screen stays selected).
async function handleFiles(files, { fromFolder = false } = {}) {
  const list = [...files];
  if (!list.length) return;
  await busy(fromFolder ? "Loading figures from the folder…" : "Converting…", async () => {
    const added = [];
    // Dropped while a project folder is linked: the files go into the folder too, so they load next time.
    if (!fromFolder && state.folder) {
      for (const f of list.filter((x) => FIGURE_FILE.test(x.name))) {
        try {
          const w = await (await state.folder.handle.getFileHandle(f.name, { create: true })).createWritable();
          await w.write(f);
          await w.close();
          state.folder.seen.set(f.name, (await (await state.folder.handle.getFileHandle(f.name)).getFile()).lastModified);
        } catch (err) {
          toast(`${f.name} could not be copied into the project folder: ${err.message}`, 5000);
        }
      }
    }
    for (const f of list.filter((x) => /\.(pdf|svg)$/i.test(x.name))) {
      const bytes = new Uint8Array(await f.arrayBuffer());
      const figs = importDocument(bytes, f.name).filter((g) => !fromFolder || !state.project.removed.includes(g.id));
      addFigures(state.project, figs);
      added.push(...figs);
    }
    for (const f of list.filter((x) => /\.pptx$/i.test(x.name))) {
      const px = await readPptx(new Uint8Array(await f.arrayBuffer()));
      state.pendingPptx.push({ name: f.name, data: px });
    }
    // Attach PPTX files to matching figures (now or when their PDF arrives).
    state.pendingPptx = state.pendingPptx.filter((p) => {
      const n = attachPptx(state.project, p.data, p.name);
      if (n) toast(`Matched ${p.name} to ${n} figure${n > 1 ? "s" : ""}.`);
      return !n;
    });
    if (state.pendingPptx.length && !added.length) toast(`${state.pendingPptx.map((p) => p.name).join(", ")}: no PDF with the same name yet. Drop the PDF saved from it.`, 5000);
    if (added.length && (!fromFolder || !fig())) state.figId = added[0].id;
    reprocess();
    if (added.length && !fromFolder) toast(`Imported ${added.length} figure${added.length > 1 ? "s" : ""}.`);
  });
}

// ---------- project folder ----------
// A folder holds the figure files and the project file (decisions, template, colors). Figures load from
// it, changed files are picked up when you come back to the app, and the project file saves itself.
// Needs the File System Access API (Chrome, Edge); the handle is remembered in IndexedDB.
const PROJECT_FILE = "harmonize-project.json";
const EXPORT_DIR = "Harmonize export";
const folderSupported = typeof window.showDirectoryPicker === "function";
const FIGURE_FILE = /\.(pdf|svg|pptx)$/i;

async function pickFolder() {
  if (!folderSupported) return toast("A project folder needs Chrome or Edge. In this browser, drop the figures and use Save project.", 6000);
  let handle;
  try {
    handle = await window.showDirectoryPicker({ id: "harmonize-project", mode: "readwrite" });
  } catch {
    return; // cancelled
  }
  await openFolder(handle);
}

async function openFolder(handle) {
  let json = null;
  try {
    json = JSON.parse(await (await (await handle.getFileHandle(PROJECT_FILE)).getFile()).text());
  } catch { /* a new project folder */ }
  try {
    if (json) state.project = loadProjectFile(json);
    else {
      // A new folder: start from the template and decisions in use now, named after the folder.
      state.project = loadProjectFile(serializeProject(state.project));
      if (state.project.name === "Manuscript") state.project.name = handle.name;
    }
  } catch (err) {
    return toast(`${PROJECT_FILE} in that folder could not be read: ${err.message}`, 6000);
  }
  endPreview();
  state.figId = null;
  state.sel = null;
  state.folder = { handle, name: handle.name, seen: new Map(), saved: null };
  $("#projectName").value = state.project.name;
  idbPut("handles", "folder", handle);
  const n = await scanFolder();
  reprocess();
  await saveFolderProject(true);
  toast(n ? `Project folder “${handle.name}”: ${state.project.figures.length} figure${state.project.figures.length === 1 ? "" : "s"} loaded.` : `Project folder “${handle.name}” linked. Put the figure PDFs in it, or drop them here.`, 5000);
}

// Load figure files that are new or changed since they were last read. Returns how many were loaded.
async function scanFolder() {
  const f = state.folder;
  if (!f) return 0;
  const changed = [];
  try {
    for await (const [name, h] of f.handle.entries()) {
      if (h.kind !== "file" || !FIGURE_FILE.test(name) || name.startsWith("~$") || name.startsWith(".")) continue;
      const file = await h.getFile();
      if (f.seen.get(name) === file.lastModified) continue;
      f.seen.set(name, file.lastModified);
      changed.push(file);
    }
  } catch (err) {
    toast(`Could not read the project folder: ${err.message}`, 6000);
    return 0;
  }
  // PDFs before PPTX, so a PPTX finds the figures it belongs to.
  changed.sort((a, b) => /\.pptx$/i.test(a.name) - /\.pptx$/i.test(b.name) || a.name.localeCompare(b.name));
  if (changed.length) await handleFiles(changed, { fromFolder: true });
  return changed.length;
}

async function checkFolderUpdates({ quiet = false } = {}) {
  const f = state.folder;
  if (!f) return;
  if ((await f.handle.queryPermission({ mode: "readwrite" })) !== "granted") return;
  const first = f.seen.size === 0;
  const before = new Map(f.seen);
  const n = await scanFolder();
  if (n && !first) {
    const names = [...f.seen.keys()].filter((k) => before.get(k) !== f.seen.get(k));
    toast(`Updated from the folder: ${names.join(", ")}. Your decisions were reapplied.`, 5000);
  } else if (!quiet) toast("The figures are up to date with the folder.");
}

// Write the project file when something in it changed (decisions, template, colors, order).
let folderSaveTimer = null;
function scheduleFolderSave() {
  if (!state.folder) return;
  clearTimeout(folderSaveTimer);
  folderSaveTimer = setTimeout(() => saveFolderProject(), 700);
}
async function saveFolderProject(force = false) {
  const f = state.folder;
  if (!f) return false;
  const { savedAt, ...rest } = serializeProject(state.project);
  const key = JSON.stringify(rest);
  if (!force && key === f.saved) return true;
  try {
    const w = await (await f.handle.getFileHandle(PROJECT_FILE, { create: true })).createWritable();
    await w.write(JSON.stringify({ ...rest, savedAt }, null, 2));
    await w.close();
    f.saved = key;
    renderFolderBar();
    return true;
  } catch (err) {
    toast(`Could not save the project file in the folder: ${err.message}`, 6000);
    return false;
  }
}

function unlinkFolder() {
  state.folder = null;
  idbDelete("handles", "folder");
  renderFolderBar();
  toast("Folder unlinked. The figures stay loaded; nothing in the folder was changed.", 4000);
}

function renderFolderBar() {
  const bar = $("#folderBar");
  if (!bar) return;
  const f = state.folder;
  if (f) {
    bar.innerHTML = `<div class="folder-name" title="Figures load from this folder; changed files are picked up when you return to this tab; decisions save to ${PROJECT_FILE}">📁 ${esc(f.name)}</div>
      <div class="row"><button class="btn small" id="folderCheck">Check for updates</button><button class="btn small ghost" id="folderUnlink">Unlink</button></div>`;
  } else if (state.folderToReopen) {
    bar.innerHTML = `<button class="btn small" id="folderReopen" title="Load the figures and decisions from this folder again">Reopen 📁 ${esc(state.folderToReopen.name)}</button>`;
  } else bar.innerHTML = "";
}

// ---------- rendering ----------
function render() {
  renderFigureList();
  renderFolderBar();
  scheduleFolderSave();
  // The side panel first: its content can change the page layout, and the canvas fits to the space left.
  renderTab();
  renderCanvas();
}

const isIdea = (x) => x.check?.startsWith("ideas.");

function counts(f) {
  const pending = f.findings.filter((x) => x.status === "pending" && !isIdea(x)).length;
  const flags = f.findings.filter((x) => x.status === "flag").length;
  const auto = f.log.filter((l) => l.kind === "auto" && l.check).length;
  return { pending, flags, auto };
}

function renderFigureList() {
  const ul = $("#figureList");
  const figs = state.project.figures;
  $("#figCount").textContent = figs.length ? String(figs.length) : "";
  ul.innerHTML = figs.map((f) => {
    const c = counts(f);
    return `<li data-fig="${f.id}" class="${f.id === state.figId ? "on" : ""}">
      <span class="fhead"><span class="fname" title="${esc(f.source?.file || f.name)}">${esc(f.name)}</span><button class="fremove" data-remove="${f.id}" title="Remove this figure from the project" aria-label="Remove ${esc(f.name)}">×</button></span>
      <span class="fmeta"><span>${mm(f.page.w)} × ${mm(f.page.h)} mm</span>
      ${c.pending ? `<span class="pill pending">${c.pending} to review</span>` : ""}
      ${c.flags ? `<span class="pill flag">${c.flags} flagged</span>` : ""}
      ${!c.pending && !c.flags ? `<span class="pill ok">clean</span>` : ""}</span></li>`;
  }).join("");
  const miss = missingSources(state.project);
  $("#missingSources").innerHTML = miss.length ? `Project expects ${miss.length} more figure source${miss.length > 1 ? "s" : ""}: ${miss.map((m) => esc(m.source?.file || m.name || m.id)).join(", ")}. Drop them to reapply decisions.` : "";
  $("#emptyState").hidden = figs.length > 0;
  $("#canvas").hidden = figs.length === 0;
}

function roleColor(role) {
  return `var(--r-${role || "review"})`;
}

// ---------- change preview ----------
const r1 = (v) => Math.round(v * 10);
function signature(o) {
  const look = o.type === "text"
    ? o.lines.map((l) => [r1(l.x), r1(l.y), l.runs.map((r) => [r.text, r.size.toFixed(2), r.family, r.bold, r.italic, r.color])])
    : o.type === "path" ? [o.stroke?.width?.toFixed(3), o.stroke?.color, o.fill?.color, o.d.length] : (o.matrix || []).map(r1);
  return JSON.stringify([o.bbox.map(r1), o.angle, look, o.clip || []]);
}

// Objects that look different between two states of a figure, as boxes in each state.
function changedBoxes(a, b) {
  const sa = new Map(a.objects.map((o) => [o.id, signature(o)]));
  const ids = b.objects.filter((o) => sa.get(o.id) !== signature(o)).map((o) => o.id);
  const sizeChanged = Math.abs(a.page.w - b.page.w) > 0.5 || Math.abs(a.page.h - b.page.h) > 0.5;
  const union = (f) => ids.reduce((u, id) => { const bb = f.objects.find((o) => o.id === id)?.bbox; return bb ? [Math.min(u[0], bb[0]), Math.min(u[1], bb[1]), Math.max(u[2], bb[2]), Math.max(u[3], bb[3])] : u; }, [Infinity, Infinity, -Infinity, -Infinity]);
  const focus = { before: union(a), after: union(b) };
  // For many changes: one area per panel (the figure legend counts as its own area), for arrows and outlines.
  const clusters = (f) => {
    const m = new Map();
    for (const id of ids) {
      const o = f.objects.find((x) => x.id === id);
      if (!o?.bbox) continue;
      const k = o.caption ? "caption" : o.panel || "other";
      const u = m.get(k);
      m.set(k, u ? [Math.min(u[0], o.bbox[0]), Math.min(u[1], o.bbox[1]), Math.max(u[2], o.bbox[2]), Math.max(u[3], o.bbox[3])] : [...o.bbox]);
    }
    return [...m.values()];
  };
  const areas = { before: clusters(a), after: clusters(b) };
  if (ids.length > 0.6 * b.objects.length || (sizeChanged && ids.length > 0.3 * b.objects.length)) {
    return { all: true, count: ids.length, before: [], after: [], areas };
  }
  // Many small changes (e.g. every text resized) would bury the figure in outlines: compare by flipping instead.
  if (ids.length > 12) return { all: false, many: true, count: ids.length, before: [], after: [], focus, areas };
  const box = (f) => ids.map((id) => f.objects.find((o) => o.id === id)?.bbox).filter(Boolean);
  return { all: false, count: ids.length, before: box(a), after: box(b), focus };
}

function startPreview(findings, label) {
  const f = fig();
  if (!f || !findings.length) return;
  const pf = previewFindings(state.project, f.id, findings);
  state.preview = { figId: f.id, keys: findings.map((x) => x.key), fig: pf, changed: changedBoxes(f, pf), show: "after", label };
  state.view = "after";
  document.querySelectorAll("#viewMode button").forEach((x) => x.classList.toggle("on", x.dataset.view === "after"));
  render();
  revealChange(state.preview.changed.focus?.after);
}

// If the change lies outside the visible part of the canvas, scroll it into the middle (zoom unchanged).
function revealChange(box) {
  if (!box || !isFinite(box[0])) return;
  const wrap = $("#canvasWrap"), paper = $("#paper");
  const k = paper.offsetWidth / (state.preview?.fig || fig()).page.w;
  const x0 = paper.offsetLeft + box[0] * k, x1 = paper.offsetLeft + box[2] * k;
  const y0 = paper.offsetTop + box[1] * k, y1 = paper.offsetTop + box[3] * k;
  const pad = 60;
  const visible = x0 >= wrap.scrollLeft + pad && x1 <= wrap.scrollLeft + wrap.clientWidth - pad && y0 >= wrap.scrollTop + pad && y1 <= wrap.scrollTop + wrap.clientHeight - pad;
  if (visible) return;
  wrap.scrollTo({ left: (x0 + x1) / 2 - wrap.clientWidth / 2, top: (y0 + y1) / 2 - wrap.clientHeight / 2, behavior: "smooth" });
}

// Preview a manuscript colour for a group label (null clears it); applied only on Accept.
function previewColor(label, color) {
  const p = state.project;
  const has = (f) => (f.labelColors || []).some((lc) => lc.label.toLowerCase() === label);
  const target = (fig() && has(fig()) ? fig() : p.figures.find(has)) || fig();
  if (!target) return;
  state.figId = target.id;
  const apply = (map) => (color ? (map[label] = color) : delete map[label]);
  const saved = { ...p.colorMap };
  apply(p.colorMap);
  let pf;
  try {
    pf = previewFindings(p, target.id, []);
  } finally {
    p.colorMap = saved;
  }
  const others = p.figures.filter((f) => f.id !== target.id && has(f)).length;
  const shown = target.labelColors.find((lc) => lc.label.toLowerCase() === label)?.label || label;
  state.preview = {
    figId: target.id, keys: [], fig: pf, changed: changedBoxes(target, pf), show: "after",
    label: `${color ? `Colour “${shown}” ${hueFamily(color)} (${color})` : `Remove the manuscript colour for “${shown}”`}${others ? ` — also applies to ${others} other figure${others > 1 ? "s" : ""}` : ""}`,
    commit: () => apply(p.colorMap),
  };
  render();
}

// Whatever is under the pointer, in any overlay mode: text first, then a graph's plot area,
// then the smallest picture or shape.
function hitTest(e) {
  const f = fig();
  if (!f || state.view === "before") return null;
  const paper = $("#paper");
  const r = paper.getBoundingClientRect();
  const k = r.width / f.page.w;
  const x = (e.clientX - r.left) / k, y = (e.clientY - r.top) / k;
  const tol = 2;
  const inside = (b) => x >= b[0] - tol && x <= b[2] + tol && y >= b[1] - tol && y <= b[3] + tol;
  const area = (b) => (b[2] - b[0]) * (b[3] - b[1]);
  const smallest = (list) => list.sort((a, b) => area(a.bbox) - area(b.bbox))[0];
  const text = smallest(f.objects.filter((o) => o.type === "text" && inside(o.bbox)));
  if (text) return { kind: "object", id: text.id };
  const shape = smallest(f.objects.filter((o) => o.type === "path" && inside(o.bbox) && area(o.bbox) < 0.25 * f.page.w * f.page.h));
  const g = f.graphs.find((gr) => inside(gr.axisBox));
  if (shape && (!g || area(shape.bbox) < 0.1 * area(g.axisBox))) return { kind: "object", id: shape.id };
  if (g) return { kind: "graph", id: g.id };
  const img = smallest(f.objects.filter((o) => o.type === "image" && inside(o.bbox)));
  if (img) return { kind: "object", id: img.id };
  return shape ? { kind: "object", id: shape.id } : null;
}

// Zoom so that box (in figure pt) fills most of the canvas, and scroll it into the middle.
function zoomTo(box, f) {
  const wrap = $("#canvasWrap");
  const w = Math.max(box[2] - box[0], 20), h = Math.max(box[3] - box[1], 20);
  state.zoom = Math.max(0.3, Math.min(12, Math.min((wrap.clientWidth - 80) / (w * 1.6), (wrap.clientHeight - 80) / (h * 1.6))));
  renderCanvas();
  const paper = $("#paper");
  wrap.scrollLeft = paper.offsetLeft + ((box[0] + box[2]) / 2) * state.zoom - wrap.clientWidth / 2;
  wrap.scrollTop = paper.offsetTop + ((box[1] + box[3]) / 2) * state.zoom - wrap.clientHeight / 2;
}

function endPreview() {
  if (state.preview?.zoomBack) state.zoom = state.preview.zoomBack.zoom;
  state.preview = null;
  $("#previewBar").hidden = true;
  $("#viewMode").hidden = false;
}

function renderPreviewBar() {
  const bar = $("#previewBar");
  const pv = state.preview;
  // One Before/After at a time: while a preview is open, its own bar compares; the canvas toggle hides.
  $("#viewMode").hidden = !!(pv && pv.figId === state.figId);
  if (!pv || pv.figId !== state.figId) {
    bar.hidden = true;
    return;
  }
  const c = pv.changed;
  const what = c.count === 0 ? "No visible change." : c.all ? `Changes most of the figure (${c.count} objects); switch Before/After to compare.` : c.many ? `${c.count} objects change; switch Before/After to compare.` : `${c.count} object${c.count === 1 ? "" : "s"} change (outlined).`;
  bar.hidden = false;
  bar.innerHTML = `<div class="msg"><b>Preview</b> · ${esc(pv.label)}<br><span class="muted small">${what}</span></div>
    <div class="seg" role="group" aria-label="Preview view"><button data-pv="before" class="${pv.show === "before" ? "on" : ""}">Before</button><button data-pv="after" class="${pv.show === "after" ? "on" : ""}">After</button></div>
    ${pv.zoomBack ? `<button class="btn small" data-pvunzoom="1" title="Return to the view you had before zooming">Back to full view</button>` : c.focus && isFinite(c.focus.after[0]) && boxW(c.focus.after) * boxH(c.focus.after) < 0.4 * pv.fig.page.w * pv.fig.page.h ? `<button class="btn small" data-pvzoom="1" title="Zoom in on the part that changes (Ctrl/⌘ + scroll also zooms)">Zoom to change</button>` : ""}<button class="btn small ok" data-pvaccept="1">Accept</button>${pv.keys.length === 1 && !pv.commit ? `<button class="btn small bad" data-pvreject="1">Reject</button>` : ""}<button class="btn small ghost" data-pvclose="1">Close</button>`;
}

// Accept findings, then outline what changed in the new state.
function acceptAndShow(findings, commit) {
  const old = fig();
  for (const x of findings) acceptFinding(state.project, x);
  commit?.();
  return busy("Applying…", async () => {
    endPreview();
    processProject(state.project);
    store.set("ff2.template", state.project.template);
    const now = fig();
    const c = changedBoxes(old, now);
    state.sel = c.after.length ? { kind: "changes", boxes: c.after } : null;
    render();
    toast(c.count ? `Applied. ${c.all ? "The whole figure changed" : c.many ? `${c.count} objects changed` : `${c.count} object${c.count === 1 ? "" : "s"} changed (outlined)`}.` : "Applied. No visible change.");
  });
}

function renderCanvas() {
  const f = fig();
  const paper = $("#paper");
  if (!f) {
    paper.innerHTML = "";
    $("#figInfo").textContent = "";
    $("#roleLegend").innerHTML = "";
    return;
  }
  renderPreviewBar();
  const pv = state.preview && state.preview.figId === f.id ? state.preview : null;
  const before = !pv && state.view === "before";
  const base = state.project.bases.get(f.id);
  const shown = pv ? (pv.show === "after" ? pv.fig : f) : before ? base : f;
  // Rows around the canvas first, so the fit below measures the space that is really left.
  $("#roleLegend").innerHTML = state.overlay === "roles" && !before && !pv
    ? ROLES.map((r) => `<span><i style="border-color:${roleColor(r)}"></i>${ROLE_LABELS[r]}</span>`).join("") + `<span><i style="border-color:var(--r-review);border-style:dashed"></i>Needs review</span>`
    : "";
  const svg = figureToSVG(shown, { fontNaming: state.svgFontNaming });
  const wrap = $("#canvasWrap");
  const fitK = Math.max(0.2, Math.min((wrap.clientWidth - 64) / shown.page.w, (wrap.clientHeight - 64) / shown.page.h));
  // In a preview, keep the scale that was on screen before it opened: the preview bar takes height and the
  // previewed figure may be a different size, and neither should nudge the zoom (it reads as part of the change).
  if (!pv) state.fitK = { fig: f.id, k: fitK };
  const k = state.zoom !== "fit" ? state.zoom : pv && state.fitK?.fig === f.id ? state.fitK.k : fitK;
  $("#zoomLabel").textContent = state.zoom === "fit" ? "Fit" : `${Math.round((k / (96 / 72)) * 100)}%`;
  paper.style.width = `${shown.page.w * k}px`;
  paper.style.height = `${shown.page.h * k}px`;
  // Arrows show once, when the preview opens; flipping Before/After or zooming does not bring them back.
  const overlay = pv ? marksSVG(shown, previewMarks(pv, shown), k, !pv.pointed) : before ? "" : overlaySVG(f);
  if (pv) pv.pointed = true;
  paper.innerHTML = svg.replace(/^<\?xml[^>]*>\s*/, "").replace(/<!--.*?-->\s*/, "") + overlay;
  $("#figInfo").textContent = `${mm(shown.page.w)} × ${mm(shown.page.h)} mm${before ? " · original import" : ""} · ${f.graphs.length} graph${f.graphs.length === 1 ? "" : "s"} · ${f.panels.length} panel${f.panels.length === 1 ? "" : "s"}`;
}

// What to outline in a preview: each changed object, or for many small changes the area they sit in
// (unless that area is most of the figure, where flipping Before/After is the clearer comparison).
function previewMarks(pv, shown) {
  const c = pv.changed, side = pv.show === "after" ? "after" : "before";
  // One mark per place: a marker's fill and outline share a box.
  if (c[side].length) return c[side].filter((b, i, all) => all.findIndex((x) => x.every((v, j) => Math.abs(v - b[j]) < 0.5)) === i);
  // The whole figure changes (e.g. scaled): outlines would frame every panel; flipping Before/After shows it.
  if (c.all) return [];
  // Many changes: outline and point at each panel that changes (not one box across several panels,
  // which says nothing and covers them).
  const areas = (c.areas?.[side] || []).filter((b) => isFinite(b[0]) && boxW(b) * boxH(b) < 0.5 * shown.page.w * shown.page.h);
  return areas.length <= 8 ? areas.map((b) => Object.assign([...b], { area: true })) : [];
}

function marksSVG(f, boxes, k = 1, point = true) {
  // An area box sits a little further out, unfilled, so it never tints or covers the lines it surrounds.
  const r = boxes.map((b) => {
    const pad = b.area ? 4 : 1.5;
    return `<rect class="changemark${b.area ? " area" : ""}" x="${b[0] - pad}" y="${b[1] - pad}" width="${boxW(b) + 2 * pad}" height="${boxH(b) + 2 * pad}"/>`;
  }).join("");
  return `<svg class="overlay" viewBox="0 0 ${f.page.w} ${f.page.h}" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg">${r}${point ? pointersSVG(f, boxes, k) : ""}</svg>`;
}

// Transient arrows that point at each change, so a small change (a thin line, one tick) is easy to find.
// Sized in screen pixels (k = px per pt), so they stay readable at any zoom; they fade out after a few seconds.
function pointersSVG(f, boxes, k) {
  // Only for a few changes: with more, the outlines say enough and arrows would crowd the figure.
  if (!boxes.length || boxes.length > 3) return "";
  const u = 1 / k; // one screen pixel in figure pt
  const len = 64 * u, head = 20 * u, gap = 5 * u;
  return boxes.map((b, i) => {
    const cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2;
    // Point at the middle of a side that leaves room for the arrow on the page: the longer side first,
    // from the nearer page half, else any side with room.
    const room = len + gap;
    const sides = {
      left: b[0] - room >= 0 && [b[0] - gap, cy, 20],
      right: b[2] + room <= f.page.w && [b[2] + gap, cy, 160],
      above: b[1] - room >= 0 && [cx, b[1] - gap, 70],
      below: b[3] + room <= f.page.h && [cx, b[3] + gap, -70],
    };
    const near = cx < f.page.w / 2 ? ["left", "right"] : ["right", "left"];
    const vert = cy > f.page.h / 2 ? ["below", "above"] : ["above", "below"];
    const order = boxH(b) > boxW(b) ? [...near, ...vert] : [...vert, ...near];
    const pick = order.map((k) => sides[k]).find(Boolean) || [b[0] + gap, b[1] + gap, -135];
    const [tx, ty, ang] = pick;
    // Local frame: arrow points along +x with its tip at the origin.
    const shaft = `M ${-len} 0 L ${-head * 0.8} 0`;
    const tip = `M 0 0 L ${-head} ${-head * 0.55} L ${-head} ${head * 0.55} Z`;
    return `<g class="pointer" transform="translate(${tx} ${ty}) rotate(${ang})" style="animation-delay:${i * 0.08}s"><g class="bob" style="animation-delay:${i * 0.08}s;--bob:${-14 * u}px"><path class="pshaft halo" d="${shaft}" style="stroke-width:${10 * u}"/><path class="pshaft" d="${shaft}" style="stroke-width:${5 * u}"/><path class="phead" d="${tip}" style="stroke-width:${2 * u}"/></g></g>`;
  }).join("");
}

function overlaySVG(f) {
  const parts = [];
  const sel = state.sel;
  if (state.overlay === "roles") {
    for (const t of f.objects.filter((o) => o.type === "text")) {
      const b = t.bbox;
      const on = sel?.kind === "object" && sel.id === t.id;
      parts.push(`<rect class="hit${t.needsReview ? " review" : ""}${on ? " sel" : ""}" data-obj="${t.id}" x="${b[0] - 0.6}" y="${b[1] - 0.6}" width="${boxW(b) + 1.2}" height="${boxH(b) + 1.2}" style="stroke:${t.needsReview ? "var(--r-review)" : roleColor(t.role)}"><title>${esc(nodeText(t))} — ${t.role ? ROLE_LABELS[t.role] : "no role"} (${Math.round((t.roleConfidence || 0) * 100)}%)</title></rect>`);
    }
  } else if (state.overlay === "structure") {
    for (const p of f.panels) {
      if (!p.bbox) continue;
      const b = p.bbox;
      parts.push(`<rect class="panelbox" x="${b[0]}" y="${b[1]}" width="${boxW(b)}" height="${boxH(b)}"/><text class="tag" x="${b[0] + 1}" y="${b[3] - 1.5}" fill="#d6336c">${esc(p.name)}</text>`);
    }
    for (const g of f.graphs) {
      const b = g.axisBox;
      const on = sel?.kind === "graph" && sel.id === g.id;
      parts.push(`<rect class="graphhit" data-graph="${g.id}" x="${b[0]}" y="${b[1]}" width="${boxW(b)}" height="${boxH(b)}"><title>${esc(g.name)}</title></rect>
        <rect class="graphbox" x="${b[0]}" y="${b[1]}" width="${boxW(b)}" height="${boxH(b)}" style="${on ? "stroke-width:2.5;stroke-dasharray:none" : ""}"/>
        <text class="tag" x="${b[0] + 2}" y="${b[1] + 8}" fill="#1971c2">${esc(g.name.replace(/^Panel \w \/ /, ""))} · ${mm(boxW(b))}×${mm(boxH(b))} mm${g.standard ? (g.matchesStandard ? ` = ${g.standard}` : ` ≈ ${g.standard}`) : ""}</text>`);
    }
    for (const grp of f.groups || []) {
      if (!grp.bbox) continue;
      const b = grp.bbox;
      parts.push(`<rect class="panelbox" style="stroke:#e8590c;stroke-dasharray:2 2" x="${b[0]}" y="${b[1]}" width="${boxW(b)}" height="${boxH(b)}"/><text class="tag" x="${b[0] + 1}" y="${b[1] - 1}" fill="#e8590c">${esc(grp.name)}</text>`);
    }
  }
  if (sel?.kind === "changes") for (const b of sel.boxes) parts.push(`<rect class="changemark" x="${b[0] - 1.5}" y="${b[1] - 1.5}" width="${boxW(b) + 3}" height="${boxH(b) + 3}"/>`);
  // Highlight objects of the focused finding.
  if (sel?.kind === "objects") {
    for (const id of sel.ids) {
      const o = f.objects.find((x) => x.id === id);
      if (!o) continue;
      const b = o.bbox;
      parts.push(`<rect class="flagmark" x="${b[0] - 1.5}" y="${b[1] - 1.5}" width="${boxW(b) + 3}" height="${boxH(b) + 3}"/>`);
    }
  }
  for (const b of state.changeMarks || []) parts.push(`<rect class="changemark" x="${b[0] - 1.5}" y="${b[1] - 1.5}" width="${boxW(b) + 3}" height="${boxH(b) + 3}"/>`);
  if (sel?.kind === "graph" && state.overlay !== "structure") {
    const g = f.graphs.find((x) => x.id === sel.id);
    if (g) parts.push(`<rect class="flagmark" style="stroke:var(--accent)" x="${g.axisBox[0] - 1}" y="${g.axisBox[1] - 1}" width="${boxW(g.axisBox) + 2}" height="${boxH(g.axisBox) + 2}"/>`);
  }
  if (sel?.kind === "object" && state.overlay !== "roles") {
    const o = f.objects.find((x) => x.id === sel.id);
    if (o) parts.push(`<rect class="flagmark" style="stroke:var(--accent)" x="${o.bbox[0] - 1}" y="${o.bbox[1] - 1}" width="${boxW(o.bbox) + 2}" height="${boxH(o.bbox) + 2}"/>`);
  }
  return `<svg class="overlay" viewBox="0 0 ${f.page.w} ${f.page.h}" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg">${parts.join("")}</svg>`;
}

// ---------- tabs ----------
function renderTab() {
  document.querySelectorAll("#tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === state.tab));
  const body = $("#tabBody");
  const f = fig();
  const fn = { checklist: tabChecklist, inspector: tabInspector, manuscript: tabManuscript, template: tabTemplate, ai: tabAI, export: tabExport }[state.tab];
  body.innerHTML = fn(f);
  if (state.tab === "template") bindTemplate(body);
}

const noFig = `<p class="muted">Import a figure to start.</p>`;

function findingHTML(x) {
  const ids = x.objects || (x.ops || []).map((o) => o.id || o.target || o.graph).filter(Boolean);
  const previewing = state.preview?.keys.length === 1 && state.preview.keys[0] === x.key;
  const actions = x.status === "pending"
    ? `${x.ops?.length ? `<button class="btn small${previewing ? " primary" : ""}" data-preview="${esc(x.key)}">${previewing ? "Previewing" : "Preview"}</button>${previewing ? `<span class="seg small" role="group" aria-label="Preview view"><button data-pv="before" class="${state.preview?.show === "before" ? "on" : ""}" title="The figure as it is now">Before</button><button data-pv="after" class="${state.preview?.show !== "before" ? "on" : ""}" title="The figure with this change">After</button></span><button class="btn small ghost" data-endpreview="1" title="Close the preview; nothing changes">Cancel</button>` : ""}` : ""}<button class="btn small ok" data-accept="${esc(x.key)}">Accept</button><button class="btn small bad" data-reject="${esc(x.key)}">Reject</button>`
    : x.status === "rejected" ? `<button class="btn small" data-undo="${esc(x.key)}">Undo reject</button>` : "";
  return `<div class="finding ${x.status}${ids.length ? " clickable" : ""}" data-focus="${esc(ids.join(","))}">
    <div class="msg">${esc(x.message)}</div>
    <div class="meta"><span class="badge ${x.level}">${x.status === "rejected" ? "rejected" : x.level}</span>${x.panel ? `<span>Panel ${esc(x.panel)}</span>` : ""}<span class="spacer"></span>${actions}</div></div>`;
}

function tabChecklist(f) {
  if (!f) return noFig;
  const c = counts(f);
  const dec = decisionsFor(state.project, f.id);
  const autos = f.log.filter((l) => l.kind === "auto");
  const accepted = dec.accepted;
  const areas = [...new Set(CHECKS.map((x) => x.area)), "Other"];
  const open = f.findings.filter((x) => x.status !== "rejected");
  const rejected = f.findings.filter((x) => x.status === "rejected");
  let html = `<div class="summary-bar"><span class="pill pending">${c.pending} to review</span><span class="pill flag">${c.flags} flagged</span>${c.auto ? `<span class="pill ok">${c.auto} auto-fixed</span>` : ""}<span class="pill">${accepted.length} accepted</span></div>`;
  if (c.pending) html += `<div class="row" style="margin-bottom:8px"><button class="btn small" id="previewAll">Preview all suggestions</button><button class="btn small" id="acceptAll">Accept all</button></div><p class="tiny muted" style="margin:0 0 4px">“Accept all” leaves out the optional ideas.</p><p class="tiny muted" style="margin:0 0 8px">Nothing in the figure changes until you accept. Preview shows each change with the affected parts outlined.</p>`;
  for (const area of areas) {
    const items = open.filter((x) => x.area === area);
    if (!items.length) continue;
    items.sort((a, b) => (a.status === "pending" ? 0 : 1) - (b.status === "pending" ? 0 : 1));
    html += `<details class="group" open><summary><span class="lbl">${esc(area)}</span><span class="muted small">${items.length}</span></summary>${items.map(findingHTML).join("")}</details>`;
  }
  if (!open.length) html += `<p class="okc">No open findings. This figure matches the template.</p>`;
  const styleAutos = autos.filter((l) => l.check), cleanup = autos.filter((l) => !l.check);
  if (styleAutos.length) html += `<details class="group"><summary><span class="lbl">Applied automatically (template level “auto”)</span><span class="muted small">${styleAutos.length}</span></summary>${styleAutos.map((l) => `<div class="finding auto"><div class="msg">${esc(l.text)}</div></div>`).join("")}</details>`;
  html += `<details class="group"><summary><span class="lbl">File cleanup (no visible change)</span><span class="muted small">${cleanup.length}</span></summary>${cleanup.map((l) => `<div class="finding auto"><div class="msg">${esc(l.text)}</div></div>`).join("") || `<p class="muted">Nothing.</p>`}</details>`;
  html += `<details class="group"><summary><span class="lbl">Accepted</span><span class="muted small">${accepted.length}</span></summary>${accepted.map((a) => `<div class="finding accepted"><div class="msg">${a.source === "ai" ? "<b>AI</b> · " : a.source === "manual" ? "<b>Manual</b> · " : ""}${esc(a.message)}</div><div class="meta"><span class="spacer"></span><button class="btn small" data-undo="${esc(a.key)}">Undo</button></div></div>`).join("") || `<p class="muted">Nothing yet.</p>`}</details>`;
  if (rejected.length) html += `<details class="group"><summary><span class="lbl">Rejected</span><span class="muted small">${rejected.length}</span></summary>${rejected.map(findingHTML).join("")}</details>`;
  if (f.warnings?.length) html += `<h3>Conversion notes</h3>${f.warnings.map((w) => `<p class="small muted">${esc(w)}</p>`).join("")}`;
  return html;
}

// The figure width the legend can match: the panels (everything except the legend itself).
function figureSpan(f) {
  const objs = f.objects.filter((o) => !o.caption && o.bbox);
  const x0 = Math.min(...objs.map((o) => o.bbox[0])), x1 = Math.max(...objs.map((o) => o.bbox[2]));
  return { x: round(pt2mm(x0), 1), width: round(pt2mm(x1 - x0), 1) };
}

const runHTML = (r) => {
  let h = esc(r.text).replace(/\n/g, "<br>");
  if (r.shift === "super") h = `<sup>${h}</sup>`;
  if (r.shift === "sub") h = `<sub>${h}</sub>`;
  if (r.italic) h = `<i>${h}</i>`;
  if (r.bold) h = `<b>${h}</b>`;
  return h;
};

// Read the legend editor back into runs: tags and inline styles both count.
function editorRuns(el) {
  const out = [];
  const walk = (node, st) => {
    if (node.nodeType === 3) {
      out.push({ text: node.nodeValue.replace(/ /g, " ").replace(/\s*\n\s*/g, " "), ...st });
      return;
    }
    if (node.nodeType !== 1) return;
    const tag = node.tagName.toLowerCase();
    if (tag === "br") return out.push({ text: "\n", ...st });
    const cs = node.style || {};
    const next = {
      bold: st.bold || tag === "b" || tag === "strong" || /bold|[6-9]00/.test(cs.fontWeight || ""),
      italic: st.italic || tag === "i" || tag === "em" || cs.fontStyle === "italic",
      shift: tag === "sup" || cs.verticalAlign === "super" ? "super" : tag === "sub" || cs.verticalAlign === "sub" ? "sub" : st.shift,
    };
    const block = (tag === "div" || tag === "p") && out.length && !out[out.length - 1].text.endsWith("\n");
    if (block) out.push({ text: "\n", ...st });
    for (const c of node.childNodes) walk(c, next);
  };
  for (const c of el.childNodes) walk(c, { bold: false, italic: false, shift: null });
  // Merge neighbours with the same style.
  const merged = [];
  for (const r of out) {
    const last = merged[merged.length - 1];
    if (last && last.bold === r.bold && last.italic === r.italic && last.shift === r.shift) last.text += r.text;
    else if (r.text) merged.push({ ...r });
  }
  return merged.map((r) => ({ text: r.text, ...(r.bold ? { bold: true } : {}), ...(r.italic ? { italic: true } : {}), ...(r.shift ? { shift: r.shift } : {}) }));
}

function legendEditor(f, o) {
  const span = figureSpan(f);
  const cur = o.captionLayout;
  const x = round(pt2mm(o.bbox[0]), 1), w = cur ? round(pt2mm(cur.width), 1) : round(pt2mm(boxW(o.bbox)), 1);
  const justified = cur ? cur.justify : o.lines.length > 2 && o.lines.slice(0, -1).every((l) => Math.abs(l.w - o.lines[0].w) < 0.02 * o.lines[0].w);
  return `<h3>Figure legend</h3>
    <p class="small muted">Rewraps the legend; its font and size stay as they are. Saved as a decision (Checklist → Accepted) and reapplied when you drop a new PDF.</p>
    <div class="row" style="margin:8px 0"><button class="btn small" id="capMatch" data-x="${span.x}" data-w="${span.width}">Match figure width (${span.width} mm)</button></div>
    <div class="row"><label class="field inline">Left <input type="number" id="capX" step="0.5" value="${x}" style="width:70px"> mm</label>
    <label class="field inline">Width <input type="number" id="capW" step="0.5" min="20" value="${w}" style="width:70px"> mm</label></div>
    <div class="row" style="margin-top:6px"><label class="field inline"><input type="radio" name="capAlign" value="left" ${justified ? "" : "checked"}> Left-aligned</label>
    <label class="field inline"><input type="radio" name="capAlign" value="justify" ${justified ? "checked" : ""}> Justified</label></div>
    <h3>Text</h3>
    <div class="row cap-tools"><button class="btn small" data-capcmd="bold" title="Bold"><b>B</b></button><button class="btn small" data-capcmd="italic" title="Italic"><i>I</i></button><button class="btn small" data-capcmd="superscript" title="Superscript">x<sup>2</sup></button><button class="btn small" data-capcmd="subscript" title="Subscript">x<sub>2</sub></button><span class="small muted">select text, then click</span></div>
    <div id="capText" class="cap-edit" contenteditable="true" spellcheck="true">${captionRuns(o).map(runHTML).join("")}</div>
    <div class="row" style="margin-top:8px"><button class="btn small ok" id="capApply">Apply to legend</button></div>`;
}

// What each text type means, shown under the type in the Inspector.
const ROLE_HELP = {
  panel_letter: "The letter that names a panel (A, B, C).",
  axis_title: "The title along a graph axis, e.g. “Time (days)”.",
  tick_label: "The numbers or categories at the ticks of an axis.",
  legend: "Names of groups or conditions, in a legend or under bars.",
  annotation: "Other text inside a graph: asterisks, n.s., P values, n, gate names and percentages.",
  graph_title: "A title above a graph.",
  schematic: "Text in a model, timeline or drawing outside graphs.",
};
const ROLE_ARTICLE = (r) => (/^[aeiou]/i.test(ROLE_LABELS[r] || "") ? "an " : "a ") + (ROLE_LABELS[r] || "text").toLowerCase();

// Move a text by hand: arrow buttons here, the arrow keys, or dragging it in the figure.
function moveControls(f, o) {
  const moved = decisionsFor(state.project, f.id).accepted.find((a) => a.key === `move|${f.id}|${o.id}`)?.ops[0];
  const step = state.nudgeStep || 0.5;
  return `<h3>Move</h3><div class="row nudge"><button class="btn small" data-nudge="-1,0" title="Left">←</button><button class="btn small" data-nudge="0,-1" title="Up">↑</button><button class="btn small" data-nudge="0,1" title="Down">↓</button><button class="btn small" data-nudge="1,0" title="Right">→</button>
    <label class="field inline">step <select id="nudgeStep">${[0.1, 0.25, 0.5, 1, 2].map((v) => `<option value="${v}" ${v === step ? "selected" : ""}>${v} mm</option>`).join("")}</select></label>
    ${moved ? `<button class="btn small ghost" id="moveReset" title="Back to where it was in the PDF">Reset position</button>` : ""}</div>
    <p class="tiny muted">Or drag the text in the figure (Text roles view), or use the arrow keys (Shift: 2 mm, Alt: 0.1 mm).${moved ? ` Moved ${moved.dx} mm across, ${moved.dy} mm down from the original.` : ""}</p>`;
}

// Apply a manual move to the selected object (mm; right and down are positive). Quick moves in a row
// (arrow keys) are gathered and applied together.
let pendingMove = null;
function moveSelected(dx, dy) {
  const f = fig(), sel = state.sel;
  if (!f || sel?.kind !== "object" || state.preview) return;
  const o = f.objects.find((x) => x.id === sel.id);
  if (!o) return;
  if (!pendingMove) pendingMove = { dx: 0, dy: 0, id: o.id, label: `Moved ${o.type === "text" ? `“${nodeText(o).replace(/\s+/g, " ").slice(0, 40)}”` : o.id}` };
  pendingMove.dx += dx;
  pendingMove.dy += dy;
  clearTimeout(pendingMove.t);
  pendingMove.t = setTimeout(() => {
    const m = pendingMove;
    pendingMove = null;
    acceptOps(state.project, [{ op: "move", figure: f.id, target: m.id, dx: round(m.dx, 2), dy: round(m.dy, 2) }], "manual", m.label);
    const keep = state.sel;
    reprocess();
    state.sel = keep;
    renderCanvas();
    renderTab();
  }, 180);
}

// Before/After of a preview: the same toggle sits in the preview bar and on the suggestion card.
function setPreviewShow(v) {
  if (!state.preview) return;
  state.preview.show = v;
  renderCanvas();
  document.querySelectorAll("[data-pv]").forEach((x) => x.classList.toggle("on", x.dataset.pv === v));
}

function tabInspector(f) {
  if (!f) return noFig;
  const sel = state.sel;
  const cap = f.objects.find((x) => x.caption);
  const capLink = cap ? `<p><button class="btn small" data-select="${cap.id}">Edit figure legend</button> <span class="small muted">width, justified, text</span></p>` : "";
  if (!sel || sel.kind === "objects" || sel.kind === "changes") return `<p class="muted">Click any text, graph, line or picture in the figure to see its details and change it. Manual changes are listed under Checklist → Accepted and can be undone there.</p>${capLink}${reviewList(f)}`;
  if (sel.kind === "graph") {
    const g = f.graphs.find((x) => x.id === sel.id);
    if (!g) return `<p class="muted">Graph no longer exists.</p>`;
    const w = mm(boxW(g.axisBox)), h = mm(boxH(g.axisBox));
    return `<h3>Graph</h3>
      <label class="field">Name (Illustrator group)<span class="row"><input type="text" id="gName" value="${esc(g.name)}" style="flex:1"><button class="btn small" id="gRename">Rename</button></span></label>
      <dl class="kv" style="margin-top:10px"><dt>ID</dt><dd><code>${g.id}</code></dd><dt>Panel</dt><dd>${esc(g.panel || "–")}</dd>
      <dt>Axis box</dt><dd>${w} × ${h} mm</dd><dt>Nearest size</dt><dd>${esc(g.standard || "–")} ${g.matchesStandard ? '<span class="okc">matches</span>' : '<span class="badc">differs</span>'}</dd>
      <dt>Ticks</dt><dd>${g.ticks.x.length} x, ${g.ticks.y.length} y · ${mm(g.ticks.length)} mm ${g.ticks.dir}</dd>
      <dt>Parts</dt><dd>${Object.entries(g.members).map(([k, v]) => `${k} ${v.length}`).join(", ")}</dd></dl>
      <h3>Resize axis box</h3><div class="row">${state.project.template.graphSizes.map((s) => `<button class="btn small" data-gsize="${esc(s.name)}">${esc(s.name)} · ${s.w}×${s.h}</button>`).join("")}</div>
      <p class="small muted">Resizes the plot area; text sizes, line widths and tick lengths stay the same.</p>`;
  }
  const o = f.objects.find((x) => x.id === sel.id);
  if (!o) return `<p class="muted">Object no longer exists.</p>`;
  if (o.type === "text" && o.caption) return legendEditor(f, o);
  if (o.type === "text") {
    const r = o.lines[0].runs[0];
    return `<h3>Text</h3>
      <label class="field">Content<span class="row"><input type="text" id="tText" value="${esc(nodeText(o).replace(/\n/g, "\\n"))}" style="flex:1"><button class="btn small" id="tSetText">Set</button></span></label>
      <label class="field" style="margin-top:8px">Type of text<span class="row"><select id="tRole">${ROLES.map((x) => `<option value="${x}" ${x === o.role ? "selected" : ""}>${ROLE_LABELS[x]}</option>`).join("")}</select>
      <span class="muted small">${o.roleOverride ? "set by you" : `${Math.round((o.roleConfidence || 0) * 100)}% sure`}</span></span></label>
      <p class="tiny muted">${esc(ROLE_HELP[o.role] || "")} Texts of the same type are kept the same size across your figures.</p>
      ${o.needsReview ? `<div class="review-note"><b>Please check:</b> Harmonize is not sure this is ${ROLE_ARTICLE(o.role)}. If it is, confirm; if not, pick the right type above. Until then, it is left out of the size suggestions.
        <div class="row" style="margin-top:6px"><button class="btn small ok" id="tRoleOk">Yes, ${esc(ROLE_LABELS[o.role].toLowerCase())}</button></div></div>` : ""}
      <dl class="kv" style="margin-top:10px"><dt>ID</dt><dd><code>${o.id}</code></dd><dt>Font</dt><dd>${esc(r.family)} ${round(maxSize(o), 2)} pt${r.bold ? " bold" : ""}${r.italic ? " italic" : ""}</dd>
      <dt>${state.project.template.styleSource === "template" ? "Template size" : "Usual size for this type"}</dt><dd>${o.role ? (state.project.template.styleSource === "template" ? `${state.project.template.roles[o.role].size} pt` : state.project.context?.styles?.roleSizes?.[o.role] ? `${state.project.context.styles.roleSizes[o.role]} pt` : "no common size yet") : "–"}</dd>
      <dt>As imported</dt><dd>${esc(o.original?.family)} ${o.original?.size} pt</dd>
      ${o.pptx ? `<dt>PowerPoint</dt><dd>${esc(o.pptx.font || "theme font")} ${o.pptx.size ?? "?"} pt · shape “${esc(o.pptx.shape)}”</dd>` : ""}
      <dt>Panel / graph</dt><dd>${esc(o.panel || "–")} / ${esc(f.graphs.find((g) => g.id === o.graph)?.name || "–")}${o.axis ? ` (${o.axis} axis)` : ""}</dd>
      <dt>Position</dt><dd>${mm(o.bbox[0])} mm from left, ${mm(o.bbox[1])} mm from top${o.angle ? ` · rotated ${o.angle}°` : ""}</dd></dl>
      ${moveControls(f, o)}
      <h3>Change style</h3><div class="row"><label class="field inline">Size <input type="number" id="tSize" step="0.5" min="2" value="${round(maxSize(o), 2)}"></label>
      <label class="field inline"><input type="checkbox" id="tBold" ${r.bold ? "checked" : ""}> Bold</label><label class="field inline"><input type="checkbox" id="tItalic" ${r.italic ? "checked" : ""}> Italic</label>
      <button class="btn small" id="tStyle">Apply</button></div>`;
  }
  if (o.type === "path") {
    return `<h3>Shape</h3><dl class="kv"><dt>ID</dt><dd><code>${o.id}</code></dd><dt>Line role</dt><dd>${strokeRole(f, o)}</dd>
      <dt>Fill</dt><dd>${o.fill ? `<span class="sw" style="background:${o.fill.color}"></span>${o.fill.color}${o.fill.alpha < 1 ? ` (${Math.round(o.fill.alpha * 100)}%)` : ""}` : "none"}</dd>
      <dt>Stroke</dt><dd>${o.stroke ? `<span class="sw" style="background:${o.stroke.color}"></span>${o.stroke.color} · ${round(o.stroke.width, 3)} pt` : "none"}</dd>
      <dt>Size</dt><dd>${mm(boxW(o.bbox))} × ${mm(boxH(o.bbox))} mm</dd>${o.name ? `<dt>Name</dt><dd>${esc(o.name)}</dd>` : ""}</dl>
      ${o.stroke ? `<h3>Line width</h3><div class="row"><input type="number" id="pWidthV" step="0.05" min="0.05" value="${round(o.stroke.width, 3)}"><span class="small muted">pt</span><button class="btn small" id="pWidth">Apply</button></div>` : ""}
      <h3>Colour</h3><div class="row"><input type="color" id="pColorV" value="${(o.fill?.color || o.stroke?.color || "#000000").slice(0, 7)}"><select id="pColorWhat">${o.fill ? '<option value="fill">fill</option>' : ""}${o.stroke ? '<option value="stroke">line</option>' : ""}${o.fill && o.stroke ? '<option value="both">both</option>' : ""}</select><button class="btn small" id="pColor">Apply</button></div>`;
  }
  const info = f.images.find((i) => i.id === o.id) || {};
  return `<h3>Image</h3><dl class="kv"><dt>ID</dt><dd><code>${o.id}</code></dd><dt>Pixels</dt><dd>${o.pxW} × ${o.pxH}</dd><dt>Printed</dt><dd>${round(info.wMM, 1)} × ${round(info.hMM, 1)} mm</dd><dt>Resolution</dt><dd>${info.ppi} ppi</dd><dt>Kind</dt><dd>${esc(info.kind || "–")}</dd></dl><p class="small muted">Raster images are never altered, only checked.</p>`;
}

function reviewList(f) {
  const r = f.objects.filter((o) => o.type === "text" && o.needsReview);
  if (!r.length) return "";
  return `<h3>Roles to review (${r.length})</h3>${r.map((t) => `<div class="finding flag clickable" data-select="${t.id}"><div class="msg">“${esc(nodeText(t))}” — ${t.role ? ROLE_LABELS[t.role] : "no role"}? (${Math.round((t.roleConfidence || 0) * 100)}%)</div></div>`).join("")}`;
}

function tabManuscript() {
  const p = state.project;
  if (!p.figures.length) return noFig;
  const s = manuscriptSummary(p);
  const ok = (b) => (b ? `<span class="okc">✓</span>` : `<span class="badc">✗</span>`);
  const sw = (c) => `<span class="sw" style="background:${c}"></span>`;
  let html = `<h3>Group colors</h3>`;
  html += s.colors.length ? `<table class="t"><tr><th>Label</th><th>Used</th><th>Set one color</th></tr>${s.colors.map((c) => `<tr><td>${esc(c.label)} ${ok(c.consistent)}</td><td>${c.uses.map((u) => `${sw(u.color)}<span class="small">${esc(u.figure)}${u.panel ? " " + esc(u.panel) : ""}</span>`).join("<br>")}</td>
      <td><span class="row"><input type="color" data-cmap="${esc(c.label.toLowerCase())}" value="${c.mapped || c.distinct[0]}">${c.mapped ? `<button class="btn small" data-cmapclear="${esc(c.label.toLowerCase())}">Clear</button>` : `<button class="btn small" data-cmapset="${esc(c.label.toLowerCase())}" data-color="${p.context?.majorityColor?.[c.label.toLowerCase()] || c.distinct[0]}">Use ${hueFamily(p.context?.majorityColor?.[c.label.toLowerCase()] || c.distinct[0])}</button>`}</span></td></tr>`).join("")}</table>
      <p class="small muted">The color mapping is saved in the project and applied to every figure.</p>` : `<p class="muted">No group labels with colors detected (legend entries or labels under bars).</p>`;
  const ts = s.textSizes;
  if (ts.roles.length) {
    const short = { panel_letter: "Letters", axis_title: "Axis titles", tick_label: "Ticks", legend: "Legends", annotation: "Annotations", schematic: "Schematic" };
    const cell = (row, r) => {
      const v = row.sizes[r];
      if (v == null) return `<td class="muted">–</td>`;
      const off = Math.abs(v - ts.common[r]) > 0.4;
      return `<td${off ? ` class="badc" title="Most figures use ${ts.common[r]} pt"` : ""}>${v}</td>`;
    };
    html += `<h3>Text sizes (pt, as printed)</h3><table class="t"><tr><th>Figure</th>${ts.roles.map((r) => `<th>${short[r]}</th>`).join("")}</tr>
      ${ts.rows.map((row) => `<tr><td>${esc(row.figure)}${row.scaled ? ` <span class="muted small" title="After the suggested width change">(scaled)</span>` : ""}</td>${ts.roles.map((r) => cell(row, r)).join("")}</tr>`).join("")}
      ${ts.rows.length > 1 ? `<tr><td class="muted">Most figures</td>${ts.roles.map((r) => `<td class="muted">${ts.common[r]}</td>`).join("")}</tr>` : ""}</table>
      <p class="small muted">${ts.rows.length > 1 ? "Red: differs from what most figures use. The checklist of that figure suggests matching it." : "Load more figures of the manuscript (or link a project folder) to compare them."}</p>`;
  }
  html += `<h3>Graph sizes</h3><p>${Object.entries(s.sizeCounts).map(([k, v]) => `<span class="pill">${esc(k)}: ${v}</span>`).join(" ") || "No graphs detected."}</p>`;
  if (s.graphs.length) html += `<table class="t"><tr><th>Figure</th><th>Graph</th><th>Axis box</th><th>Std</th></tr>${s.graphs.map((g) => `<tr><td>${esc(g.figure)}</td><td>${esc(g.graph)}</td><td>${g.w} × ${g.h}</td><td>${esc(g.standard)} ${ok(g.ok)}</td></tr>`).join("")}</table>`;
  html += `<h3>Terminology</h3>${s.terminology.length ? s.terminology.map((t) => `<p>${t.used.map((u) => `“${esc(u.variant)}” <span class="muted small">(${esc(u.figures.join(", "))})</span>`).join(" vs ")}</p>`).join("") : `<p class="muted">No variant spellings found.</p>`}`;
  html += `<h3>Panel letters</h3><table class="t"><tr><th>Figure</th><th>Letters</th><th>Sizes</th><th>OK</th></tr>${s.letters.map((l) => `<tr><td>${esc(l.figure)}</td><td>${esc(l.letters || "–")}</td><td>${l.sizes.join(", ") || "–"} pt</td><td>${ok(l.ok)}</td></tr>`).join("")}</table>`;
  html += `<h3>Figure widths</h3><table class="t"><tr><th>Figure</th><th>Size (mm)</th><th>OK</th></tr>${s.widths.map((w) => `<tr><td>${esc(w.figure)}</td><td>${w.w} × ${w.h}</td><td>${ok(w.ok)}</td></tr>`).join("")}</table>`;
  return html;
}

function tabTemplate() {
  const t = state.project.template;
  const num = (path, v, step = 0.05) => `<input type="number" data-tpl="${path}" value="${v}" step="${step}">`;
  const lvl = (id) => `<select data-level="${id}">${LEVELS.map((l) => `<option ${t.levels[id] === l ? "selected" : ""}>${l}</option>`).join("")}</select>`;
  const house = t.styleSource !== "template";
  return `<div class="row spread"><input type="text" data-tpl="name" value="${esc(t.name)}" style="flex:1"></div>
    <div class="row" style="margin:6px 0"><label class="btn small">Load template<input type="file" id="loadTemplate" accept=".json" hidden></label><button class="btn small" id="saveTemplate">Save template</button><button class="btn small" id="resetTemplate">Reset to defaults</button></div>
    <p class="small muted">A template has two kinds of settings: <b>journal requirements</b> (hard limits from the journal's author guidelines) and <b>your house style</b> (choices for a consistent look; no journal requires them).</p>

    <h2 class="tpl-h">1 · Journal requirements</h2>
    <div class="row"><select id="journalPreset" style="flex:1"><option value="">Fill in from a journal…</option>${journals.journals.map((j, i) => `<option value="${i}">${esc(j.name)}</option>`).join("")}</select></div>
    <p class="tiny muted">Presets set the column widths, minimum text size and image resolution. They are starting points from memory: check the journal's current author guidelines before submission.</p>
    <h3>Column widths (mm)</h3><p class="tiny muted">The figure is suggested to be scaled to the nearest of these.</p><div class="grid3">${t.widths.map((w, i) => `<input type="text" data-tpl="widths.${i}.name" value="${esc(w.name)}">${num(`widths.${i}.mm`, w.mm, 1)}<button class="btn small" data-delwidth="${i}">✕</button>`).join("")}</div>
    <div class="row" style="margin-top:4px"><button class="btn small" id="addWidth">Add width</button><span class="small muted">tolerance</span>${num("widthTolerance", t.widthTolerance, 0.5)}</div>
    <h3>Minimums</h3><p class="tiny muted">Nothing smaller is allowed in print. These are limits, not target sizes.</p><div class="grid2">
      <span>Smallest text (pt)</span>${num("minTextSize", t.minTextSize, 0.5)}
      <span>Thinnest line (pt)</span>${num("minLineWidth", t.minLineWidth)}
      <span>Image resolution (ppi)</span>${num("images.minPPI", t.images.minPPI, 50)}
      <span>Line-art resolution (ppi)</span>${num("images.minPPILineArt", t.images.minPPILineArt, 50)}</div>

    <h2 class="tpl-h">2 · Your house style</h2>
    <h3>Text sizes and line widths</h3><select data-tpl="styleSource" style="width:100%"><option value="figures" ${house ? "selected" : ""}>Follow my figures: only make outliers match the others (recommended)</option><option value="template" ${!house ? "selected" : ""}>Use the fixed sizes below for every figure</option></select>
    <p class="tiny muted">${house ? "The app looks at what most of your figures use and only suggests changes to the ones that differ. The fixed sizes below are then only used for the PowerPoint, matplotlib and Plotly presets." : "Every text and line is compared to the sizes below."}</p>
    <div class="grid2"><span>Font family</span><select data-tpl="fontFamily">${["Arial", "Helvetica"].map((f) => `<option ${t.fontFamily === f ? "selected" : ""}>${f}</option>`).join("")}</select></div>
    <details ${house ? "" : "open"}><summary class="small">Fixed sizes${house ? " (not used for checks)" : ""}</summary>
    <h3>Text (pt)</h3><div class="grid2">${ROLES.map((r) => `<span>${ROLE_LABELS[r]}</span>${num(`roles.${r}.size`, t.roles[r].size, 0.5)}`).join("")}</div>
    <h3>Lines (pt)</h3><div class="grid3">${Object.keys(t.lines).map((k) => `<span>${k}</span>${num(`lines.${k}.width`, t.lines[k].width)}<select data-tpl="lines.${k}.mode"><option ${t.lines[k].mode === "exact" ? "selected" : ""}>exact</option><option ${t.lines[k].mode === "minimum" ? "selected" : ""}>minimum</option></select>`).join("")}</div>
    </details>
    <h3>Panel letters</h3><div class="grid2">
      <span>Bold</span><input type="checkbox" data-tplb="roles.panel_letter.bold" ${t.roles.panel_letter.bold ? "checked" : ""}>
      <span>Uppercase</span><input type="checkbox" data-tplb="roles.panel_letter.uppercase" ${t.roles.panel_letter.uppercase ? "checked" : ""}></div>
    <h3>Ticks</h3><p class="tiny muted">Graphs whose ticks already match each other are left alone; this length is used when they don't.</p><div class="grid3">
      <span>Length (mm)</span>${num("tick.lengthMM", t.tick.lengthMM, 0.1)}<select data-tpl="tick.direction"><option ${t.tick.direction === "out" ? "selected" : ""}>out</option><option ${t.tick.direction === "in" ? "selected" : ""}>in</option></select></div>
    <h3>Graph sizes (plot area, mm)</h3><p class="tiny muted">Your standard plot-area sizes; graphs are compared to the nearest one (tolerance ${t.graphSizeTolerance} mm).</p><div class="grid3" style="grid-template-columns:50px auto auto auto">${t.graphSizes.map((g, i) => `<input type="text" data-tpl="graphSizes.${i}.name" value="${esc(g.name)}">${num(`graphSizes.${i}.w`, g.w, 1)}${num(`graphSizes.${i}.h`, g.h, 1)}<button class="btn small" data-delsize="${i}">✕</button>`).join("")}</div>
    <div class="row" style="margin-top:4px"><button class="btn small" id="addSize">Add size</button><span class="small muted">tolerance (mm)</span>${num("graphSizeTolerance", t.graphSizeTolerance, 0.5)}</div>
    <h3>Notation</h3><div class="grid2">
      <span>P value letter</span><select data-tpl="notation.p"><option ${t.notation.p === "P" ? "selected" : ""}>P</option><option ${t.notation.p === "p" ? "selected" : ""}>p</option></select>
      <span>Spaces around = and &lt;</span><input type="checkbox" data-tplb="notation.pSpaces" ${t.notation.pSpaces ? "checked" : ""}>
      <span>Units</span><select data-tpl="notation.units"><option value="" ${!t.notation.units ? "selected" : ""}>majority in manuscript</option><option value="paren" ${t.notation.units === "paren" ? "selected" : ""}>Time (h)</option><option value="bracket" ${t.notation.units === "bracket" ? "selected" : ""}>Time [h]</option><option value="comma" ${t.notation.units === "comma" ? "selected" : ""}>Time, h</option></select></div>
    <h3>Check levels</h3><p class="tiny muted">auto = applied and listed in the report · suggest = proposed with an accept button · flag = reported only</p>
    <div class="grid2">${CHECKS.map((c) => `<span class="small">${esc(c.label)}</span>${lvl(c.id)}`).join("")}</div>
    <h3>Terminology groups</h3><p class="tiny muted">One group per line, preferred spelling first, comma-separated.</p>
    <textarea id="tplTerms">${esc(t.terminology.map((g) => g.join(", ")).join("\n"))}</textarea>
    <h3>Gene symbols (italic) / protein names (roman)</h3>
    <div class="row"><textarea id="tplGenes" placeholder="Myc, Trp53, Cd8a" style="min-height:50px">${esc(t.geneSymbols.join(", "))}</textarea><textarea id="tplProteins" placeholder="MYC, p53, CD8" style="min-height:50px">${esc(t.proteinNames.join(", "))}</textarea></div>`;
}

function setPath(obj, path, value) {
  const keys = path.split(".");
  let o = obj;
  for (const k of keys.slice(0, -1)) o = o[k];
  o[keys[keys.length - 1]] = value;
}

let tplTimer;
function templateChanged() {
  clearTimeout(tplTimer);
  tplTimer = setTimeout(() => busy("Reprocessing…", async () => {
    state.project.template = normalizeTemplate(state.project.template);
    reprocess();
  }), 250);
}

function bindTemplate(body) {
  const t = state.project.template;
  body.querySelectorAll("[data-tpl]").forEach((el) => el.addEventListener("change", () => {
    const v = el.type === "number" ? parseFloat(el.value) : el.value;
    if (el.type === "number" && !isFinite(v)) return;
    setPath(t, el.dataset.tpl, el.dataset.tpl === "notation.units" && !v ? null : v);
    templateChanged();
  }));
  body.querySelectorAll("[data-tplb]").forEach((el) => el.addEventListener("change", () => {
    setPath(t, el.dataset.tplb, el.checked);
    templateChanged();
  }));
  body.querySelectorAll("[data-level]").forEach((el) => el.addEventListener("change", () => {
    t.levels[el.dataset.level] = el.value;
    templateChanged();
  }));
  const list = (s) => s.split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
  $("#tplTerms", body).addEventListener("change", (e) => {
    t.terminology = e.target.value.split("\n").map((l) => l.split(",").map((x) => x.trim()).filter(Boolean)).filter((g) => g.length > 1);
    templateChanged();
  });
  $("#tplGenes", body).addEventListener("change", (e) => ((t.geneSymbols = list(e.target.value)), templateChanged()));
  $("#tplProteins", body).addEventListener("change", (e) => ((t.proteinNames = list(e.target.value)), templateChanged()));
  $("#journalPreset", body).addEventListener("change", (e) => {
    const j = journals.journals[+e.target.value];
    if (!j) return;
    Object.assign(t, { name: j.name, widths: j.widths.map((w) => ({ ...w })), minTextSize: j.minTextSize, fontFamily: j.fontFamily });
    t.images = { minPPI: j.minPPI, minPPILineArt: j.minPPILineArt };
    toast(`${j.name} preset applied. Verify against the current author guidelines.`);
    templateChanged();
    renderTab();
  });
}

function tabAI() {
  const p = state.project;
  if (!p.figures.length) return noFig;
  const ai = state.ai;
  let diff = "";
  if (ai) {
    const okN = ai.results.filter((r) => r.ok).length;
    diff = `<h3>Change list (${okN} valid of ${ai.results.length})</h3>
      ${ai.results.map((r, i) => `<div class="diff-op"><input type="checkbox" data-aiop="${i}" ${r.ok && ai.checked.has(i) ? "checked" : ""} ${r.ok ? "" : "disabled"}>
        <div><div>${r.ok ? esc(describeOp(r.op)) + diffDetail(r.op) : `<code>${esc(JSON.stringify(r.op))}</code>`}</div>${r.op?.reason ? `<div class="muted small">${esc(r.op.reason)}</div>` : ""}${r.errors.map((e) => `<div class="err">${esc(e)}</div>`).join("")}</div></div>`).join("")}
      <div class="row" style="margin-top:8px"><button class="btn primary small" id="aiApply" ${okN ? "" : "disabled"}>Apply selected</button><button class="btn small" id="aiDiscard">Discard</button></div>`;
  }
  return `<p>AI never edits the figure. It returns decisions as a change list; the app validates and applies them, so every change is reproducible and reviewable.</p>
    <h3>1 · Export package</h3><p class="small muted">A JSON file with every text, graph, group and color (stable IDs, roles, confidence, findings) plus a PNG preview per figure, and instructions for the model.</p>
    <div class="row"><button class="btn" id="aiExport">Download AI package (.zip)</button><button class="btn small ghost" id="aiCopyHeader">Copy instructions</button></div>
    <h3>2 · Ask a model</h3><p class="small muted">Attach the JSON and previews to Claude (or any model) and ask, for example, to classify texts that need review, name panels and graphs, or check gene/protein naming.</p>
    <h3>3 · Import change list</h3><textarea id="aiInput" placeholder='[{"op":"set_role","figure":"…","id":"…","role":"axis_title"}]'>${esc(ai?.text || "")}</textarea>
    <div class="row" style="margin-top:6px"><button class="btn" id="aiValidate">Validate</button><label class="btn small ghost">Load .json<input type="file" id="aiFile" accept=".json,.txt" hidden></label></div>
    ${diff}`;
}

function diffDetail(op) {
  const f = state.project.figures.find((x) => x.id === op.figure);
  if (!f) return "";
  const o = op.id && f.objects.find((x) => x.id === op.id);
  if (o?.type === "text") {
    if (op.op === "set_role") return ` <span class="muted small">“${esc(nodeText(o))}”: ${esc(o.role ? ROLE_LABELS[o.role] : "none")} → ${esc(ROLE_LABELS[op.role])}</span>`;
    if (op.op === "set_text") return ` <span class="muted small">was “${esc(nodeText(o))}”</span>`;
    return ` <span class="muted small">“${esc(nodeText(o))}”</span>`;
  }
  return ` <span class="muted small">${esc(f.name)}</span>`;
}

function tabExport(f) {
  const p = state.project;
  const where = state.folder ? `<p class="small">Files are saved to 📁 ${esc(state.folder.name)}/${EXPORT_DIR}.</p>` : "";
  return `${where}<h3>Current figure</h3>${f ? `<p class="small">${esc(f.name)} · ${mm(f.page.w)} × ${mm(f.page.h)} mm</p>
    <div class="row"><button class="btn download" data-exp="svg">SVG</button><button class="btn download" data-exp="pdf">PDF</button><button class="btn download" data-exp="pptx">PowerPoint</button><button class="btn small download" data-exp="panels">Per-panel SVG + PDF</button></div>
    <h3>For Word</h3><div class="row"><button class="btn" data-exp="copy" title="Copy the figure as a 300 ppi picture; paste it into Word with ⌘V / Ctrl+V">Copy image</button><button class="btn download" data-exp="png">PNG</button><button class="btn download" data-exp="wordsvg" title="SVG with a white background: click anywhere on it to select it in Word">SVG for Word</button></div>
    <p class="tiny muted">PNG: a 300 ppi picture at the figure's true size (works in every Word version). SVG for Word: stays sharp at any zoom (Word for Microsoft 365), with a white background so it can be clicked anywhere. For the journal, use the PDF or the plain SVG.</p>
    <p class="tiny muted">Figures on top of each other in Word? Word is placing pictures “in front of text”. Select the picture → Picture Format → Wrap Text → In Line with Text. For all new pictures: File → Options → Advanced → Insert/paste pictures as: In line with text.</p>` : noFig}
    <h3>All figures</h3><div class="row"><button class="btn download" id="exportAll2" ${p.figures.length ? "" : "disabled"}>SVG + PDF + PNG + report</button><button class="btn download" id="exportPptxAll" ${p.figures.length ? "" : "disabled"}>PowerPoint, one slide per figure</button></div>
    <p class="tiny muted">PowerPoint: each figure at its true size as a vector picture (with a 300 ppi fallback). To edit it in PowerPoint, right-click → Convert to Shape.</p>
    <label class="field inline" style="margin-top:8px">SVG font names <select id="svgFontNaming"><option value="css" ${state.svgFontNaming === "css" ? "selected" : ""}>CSS (Arial + weight)</option><option value="postscript" ${state.svgFontNaming === "postscript" ? "selected" : ""}>PostScript (ArialMT, Arial-BoldMT)</option></select></label>
    <p class="tiny muted">SVG: real text, named groups (Panel A / Graph 1 / Axis labels…) as Illustrator layers, size in mm. PDF: fonts embedded and subset, text editable. ${state.fontNames.length ? "PDF fonts: " + esc(state.fontNames.join(", ")) : "Load Arial font files in the sidebar so the PDF embeds Arial rather than a Helvetica clone."}</p>
    <h3>Report</h3><div class="row"><button class="btn" id="reportHtml" ${p.figures.length ? "" : "disabled"}>Open HTML report</button><button class="btn" id="reportMd" ${p.figures.length ? "" : "disabled"}>Markdown</button></div>
    <h3>Source-side settings</h3><p class="small muted">Half the problem is solved before the app runs. Ship these to every figure source:</p>
    <div class="stack">
      <div class="row"><a class="btn small download" href="presets/Harmonize_template_175mm.pptx" download data-template="175mm">PowerPoint template 175 mm</a><a class="btn small download" href="presets/Harmonize_template_85mm.pptx" download data-template="85mm">85 mm</a></div>
      <div class="row"><button class="btn small" id="dlRc">matplotlib rcParams (.py)</button><button class="btn small" id="dlPlotly">Plotly preset (.js)</button><button class="btn small" id="dlValues">Template values (.json)</button></div>
      <p class="tiny muted">Prism: export graphs as EMF or PDF and insert them (not copy-paste); set fonts to the template sizes. Lab apps (Correlate, Enrich, CytoPilot): export SVG with real text, the template font in pt, width in mm.</p>
    </div>`;
}

// ---------- events ----------
function bindGlobal() {
  const dz = $("#dropzone");
  $("#fileInput").addEventListener("change", (e) => handleFiles(e.target.files).then(() => (e.target.value = "")));
  for (const el of [dz, document.body]) {
    el.addEventListener("dragover", (e) => {
      e.preventDefault();
      dz.classList.add("over");
    });
    el.addEventListener("dragleave", (e) => {
      if (e.target === dz || e.target === document.body) dz.classList.remove("over");
    });
    el.addEventListener("drop", (e) => {
      e.preventDefault();
      e.stopPropagation();
      dz.classList.remove("over");
      handleFiles(e.dataTransfer.files);
    });
  }
  // Remove a figure: a second click within 4 s confirms (no browser dialog).
  let removeArmed = null;
  $("#figureList").addEventListener("click", (e) => {
    const rm = e.target.closest("[data-remove]");
    if (rm) {
      e.stopPropagation();
      const id = rm.dataset.remove;
      if (removeArmed?.id !== id) {
        if (removeArmed) clearTimeout(removeArmed.t);
        document.querySelectorAll(".fremove.armed").forEach((b) => { b.classList.remove("armed"); b.textContent = "×"; });
        rm.classList.add("armed");
        rm.textContent = "Remove?";
        removeArmed = { id, t: setTimeout(() => { removeArmed = null; rm.classList.remove("armed"); rm.textContent = "×"; }, 4000) };
        return;
      }
      clearTimeout(removeArmed.t);
      removeArmed = null;
      if (state.preview?.figId === id) endPreview();
      removeFigure(state.project, id);
      processProject(state.project);
      if (state.figId === id) {
        state.figId = state.project.figures[0]?.id || null;
        state.sel = null;
      }
      render();
      return;
    }
    const li = e.target.closest("[data-fig]");
    if (!li) return;
    state.figId = li.dataset.fig;
    state.sel = null;
    endPreview();
    render();
  });
  $("#projectName").addEventListener("change", (e) => {
    state.project.name = e.target.value || "Manuscript";
    scheduleFolderSave();
  });
  // Reset: a second click within 4 s confirms (no browser dialog). Loaded font files are kept.
  let resetArmed = null;
  $("#resetApp").addEventListener("click", (e) => {
    const b = e.currentTarget;
    if (!resetArmed) {
      b.textContent = "Click again to reset";
      b.classList.add("bad");
      resetArmed = setTimeout(() => {
        resetArmed = null;
        b.textContent = "Reset";
        b.classList.remove("bad");
      }, 4000);
      return;
    }
    clearTimeout(resetArmed);
    resetArmed = null;
    b.textContent = "Reset";
    b.classList.remove("bad");
    for (const k of ["ff2.template", "ff2.svgFontNaming"]) {
      try { localStorage.removeItem(k); } catch { /* storage unavailable */ }
    }
    // The folder is unlinked first, so the empty project is never saved over its project file.
    if (state.folder) state.folderToReopen = state.folder.handle;
    state.folder = null;
    Object.assign(state, { project: newProject(), figId: null, sel: null, overlay: "roles", view: "after", zoom: "fit", tab: "checklist", pendingPptx: [], ai: null, svgFontNaming: "css" });
    endPreview();
    $("#projectName").value = state.project.name;
    document.querySelectorAll("#overlayMode button").forEach((x) => x.classList.toggle("on", x.dataset.mode === "roles"));
    document.querySelectorAll("#viewMode button").forEach((x) => x.classList.toggle("on", x.dataset.view === "after"));
    render();
    toast("Reset: figures, decisions and template cleared. Loaded font files are kept.", 4000);
  });
  $("#saveProject").addEventListener("click", async () => {
    if (state.folder) {
      if (await saveFolderProject(true)) toast(`Saved to ${state.folder.name}/${PROJECT_FILE}. It also saves itself after each change.`, 4000);
      return;
    }
    download(`${safeName(state.project.name)}.harmonize.json`, JSON.stringify(serializeProject(state.project), null, 2), "application/json");
  });
  $("#openProject").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      state.project = loadProjectFile(JSON.parse(await file.text()), state.project);
      $("#projectName").value = state.project.name;
      reprocess();
      const miss = missingSources(state.project).length;
      toast(`Project loaded.${miss ? ` Drop the ${miss} figure source file${miss > 1 ? "s" : ""} to reapply decisions.` : ""}`, 4000);
    } catch (err) {
      toast("Could not open project: " + err.message, 5000);
    }
    e.target.value = "";
  });
  $("#exportAll").addEventListener("click", exportAll);
  $("#projectFolder").addEventListener("click", pickFolder);
  $("#folderBar").addEventListener("click", async (e) => {
    const id = e.target.closest("button")?.id;
    if (id === "folderCheck") checkFolderUpdates();
    if (id === "folderUnlink") unlinkFolder();
    if (id === "folderReopen") {
      const h = state.folderToReopen;
      try {
        if ((await h.requestPermission({ mode: "readwrite" })) !== "granted") return toast("Harmonize needs permission to read and save in the folder.", 5000);
      } catch (err) {
        return toast(`The folder could not be opened: ${err.message}`, 5000);
      }
      state.folderToReopen = null;
      await openFolder(h);
    }
  });
  // Coming back to the tab (after saving a new PDF from PowerPoint): pick up changed files.
  window.addEventListener("focus", () => checkFolderUpdates({ quiet: true }));
  $("#fontInput").addEventListener("change", async (e) => {
    for (const f of e.target.files) {
      const data = new Uint8Array(await f.arrayBuffer());
      state.fonts.addFile(f.name, data);
      state.fontNames.push(f.name.replace(/\.(ttf|otf)$/i, ""));
      await saveFont(f.name, data);
    }
    updateFontStatus();
    e.target.value = "";
  });

  $("#overlayMode").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    state.overlay = b.dataset.mode;
    document.querySelectorAll("#overlayMode button").forEach((x) => x.classList.toggle("on", x === b));
    renderCanvas();
  });
  $("#viewMode").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    state.view = b.dataset.view;
    endPreview();
    document.querySelectorAll("#viewMode button").forEach((x) => x.classList.toggle("on", x === b));
    renderCanvas();
  });
  document.querySelector(".zoom").addEventListener("click", (e) => {
    const z = e.target.closest("[data-zoom]")?.dataset.zoom;
    if (!z) return;
    const f = fig();
    if (!f) return;
    const wrap = $("#canvasWrap");
    const cur = state.zoom === "fit" ? Math.min((wrap.clientWidth - 64) / f.page.w, (wrap.clientHeight - 64) / f.page.h) : state.zoom;
    state.zoom = z === "fit" ? "fit" : Math.max(0.3, Math.min(12, cur * (z === "+" ? 1.25 : 0.8)));
    renderCanvas();
  });
  window.addEventListener("resize", () => state.zoom === "fit" && renderCanvas());
  // Ctrl/⌘ + scroll (or trackpad pinch) zooms around the pointer.
  $("#canvasWrap").addEventListener("wheel", (e) => {
    const f = fig();
    if (!f || !(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    const wrap = e.currentTarget;
    const paper = $("#paper");
    const cur = paper.offsetWidth / (state.preview?.figId === f.id && state.preview.show === "after" ? state.preview.fig.page.w : f.page.w);
    const next = Math.max(0.3, Math.min(12, cur * Math.exp(-e.deltaY * 0.002)));
    const r = wrap.getBoundingClientRect();
    const px = (wrap.scrollLeft + e.clientX - r.left - paper.offsetLeft) / cur, py = (wrap.scrollTop + e.clientY - r.top - paper.offsetTop) / cur;
    state.zoom = next;
    renderCanvas();
    wrap.scrollLeft = paper.offsetLeft + px * next - (e.clientX - r.left);
    wrap.scrollTop = paper.offsetTop + py * next - (e.clientY - r.top);
  }, { passive: false });

  // Arrow keys move the selected object (not while typing in a field).
  document.addEventListener("keydown", (e) => {
    const dirs = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (!dirs[e.key] || state.sel?.kind !== "object" || state.preview) return;
    if (e.target.closest?.("input, textarea, select, [contenteditable]")) return;
    e.preventDefault();
    const st = e.shiftKey ? 2 : e.altKey ? 0.1 : state.nudgeStep || 0.5;
    moveSelected(dirs[e.key][0] * st, dirs[e.key][1] * st);
  });
  // Drag a text (its outline in the Text roles view) to move it; a click without moving still selects it.
  let drag = null, dragged = false;
  $("#paper").addEventListener("pointerdown", (e) => {
    const el = e.target.closest("[data-obj]");
    if (!el || state.preview || e.button !== 0) return;
    drag = { el, id: el.dataset.obj, x: e.clientX, y: e.clientY, moving: false };
    dragged = false;
  });
  window.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const dxp = e.clientX - drag.x, dyp = e.clientY - drag.y;
    if (!drag.moving && Math.hypot(dxp, dyp) < 4) return;
    drag.moving = true;
    const k = $("#paper").offsetWidth / fig().page.w; // screen px per pt
    drag.el.setAttribute("transform", `translate(${dxp / k} ${dyp / k})`);
    drag.el.classList.add("dragging");
  });
  window.addEventListener("pointerup", (e) => {
    if (!drag) return;
    const d = drag;
    drag = null;
    if (!d.moving) return;
    dragged = true;
    const k = $("#paper").offsetWidth / fig().page.w;
    const toMM = (px) => Math.round(((px / k) * 25.4) / 72 * 10) / 10;
    state.sel = { kind: "object", id: d.id };
    state.tab = "inspector";
    moveSelected(toMM(e.clientX - d.x), toMM(e.clientY - d.y));
  });

  $("#paper").addEventListener("click", (e) => {
    if (state.preview) return;
    if (dragged) {
      dragged = false;
      return;
    }
    const obj = e.target.closest("[data-obj]")?.dataset.obj;
    const graph = e.target.closest("[data-graph]")?.dataset.graph;
    const hit = obj || graph ? null : hitTest(e);
    state.changeMarks = null;
    if (obj) state.sel = { kind: "object", id: obj };
    else if (graph) state.sel = { kind: "graph", id: graph };
    else if (hit) state.sel = hit;
    else return;
    state.tab = "inspector";
    renderCanvas();
    renderTab();
  });

  $("#tabs").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    state.tab = b.dataset.tab;
    renderTab();
  });

  // Legend editor buttons must not take the focus, or the text selection they act on is lost.
  document.addEventListener("mousedown", (e) => {
    if (e.target.closest("[data-capcmd]")) e.preventDefault();
  });
  $("#previewBar").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    const pv = state.preview;
    if (!b || !pv) return;
    if (b.dataset.pv) return setPreviewShow(b.dataset.pv);
    if (b.dataset.pvzoom) {
      const wrap = $("#canvasWrap");
      pv.zoomBack = { zoom: state.zoom, left: wrap.scrollLeft, top: wrap.scrollTop };
      return zoomTo(pv.show === "after" ? pv.changed.focus.after : pv.changed.focus.before, pv.show === "after" ? pv.fig : fig());
    }
    if (b.dataset.pvunzoom) {
      const back = pv.zoomBack;
      pv.zoomBack = null;
      state.zoom = back.zoom;
      renderCanvas();
      $("#canvasWrap").scrollTo(back.left, back.top);
      return;
    }
    if (b.dataset.pvclose) {
      endPreview();
      return render();
    }
    const items = pv.keys.map(findFinding).filter(Boolean);
    if (b.dataset.pvaccept) return acceptAndShow(items, pv.commit);
    if (b.dataset.pvreject) {
      for (const x of items) rejectFinding(state.project, x);
      endPreview();
      return reprocess();
    }
  });
  // PowerPoint templates: plain links on a normal host; inside the claude.ai viewer (no .pptx
  // serving, no anchor downloads) they come from presets/templates.json through the downloads capability.
  document.addEventListener("click", async (e) => {
    const a = e.target.closest("a[data-template]");
    if (!a || !inViewer) return;
    e.preventDefault();
    try {
      const { templates } = await (await fetch("presets/templates.json")).json();
      const bin = Uint8Array.from(atob(templates[a.dataset.template]), (c) => c.charCodeAt(0));
      await download(`Harmonize_template_${a.dataset.template}.pptx`, new Blob([bin]));
    } catch (err) {
      toast("Could not get the template: " + err.message, 5000);
    }
  });
  $("#howToUseLink").addEventListener("click", () => ($("#howTo").hidden = false));
  $("#howToClose").addEventListener("click", () => ($("#howTo").hidden = true));
  $("#howTo").addEventListener("click", (e) => e.target.id === "howTo" && ($("#howTo").hidden = true));
  document.addEventListener("keydown", (e) => e.key === "Escape" && ($("#howTo").hidden = true));
  $("#tabBody").addEventListener("click", onTabClick);
  $("#tabBody").addEventListener("change", onTabChange);
}

function findFinding(key) {
  return fig()?.findings.find((x) => x.key === key);
}

async function onTabClick(e) {
  const t = e.target;
  const p = state.project;
  const f = fig();
  const data = (k) => t.closest(`[data-${k}]`)?.dataset[k];
  if (data("endpreview")) {
    endPreview();
    return render();
  }
  if (data("pv")) return setPreviewShow(data("pv"));
  if (data("preview")) return startPreview([findFinding(data("preview"))], findFinding(data("preview")).message);
  if (t.id === "previewAll") {
    const all = f.findings.filter((y) => y.status === "pending" && y.ops?.length && !isIdea(y));
    return busy("Preparing preview…", async () => startPreview(all, `All ${all.length} suggestions in ${f.name}`));
  }
  if (data("accept")) return acceptAndShow([findFinding(data("accept"))]);
  if (data("reject")) {
    rejectFinding(p, findFinding(data("reject")));
    if (state.preview?.keys.includes(data("reject"))) endPreview();
    return reprocess();
  }
  if (data("undo")) {
    undoDecision(p, f.id, data("undo"));
    return busy("Reprocessing…", async () => reprocess());
  }
  if (t.id === "acceptAll") return acceptAndShow(f.findings.filter((y) => y.status === "pending" && !isIdea(y)));
  if (data("select")) {
    state.sel = { kind: "object", id: data("select") };
    state.overlay = "roles";
    document.querySelectorAll("#overlayMode button").forEach((x) => x.classList.toggle("on", x.dataset.mode === "roles"));
    renderCanvas();
    return renderTab();
  }
  const focus = t.closest("[data-focus]");
  if (focus && !t.closest("button") && focus.dataset.focus) {
    const ids = focus.dataset.focus.split(",");
    const gs = ids.filter((id) => f.graphs.some((g) => g.id === id));
    state.sel = gs.length === ids.length ? { kind: "graph", id: gs[0] } : { kind: "objects", ids: ids.flatMap((id) => (f.panels.find((pp) => pp.id === id)?.members || f.graphs.find((g) => g.id === id)?.members.axes || [id])) };
    if (gs.length === ids.length) {
      state.overlay = "structure";
      document.querySelectorAll("#overlayMode button").forEach((x) => x.classList.toggle("on", x.dataset.mode === "structure"));
    }
    return renderCanvas();
  }
  // Inspector actions (recorded as manual decisions in the project).
  const manual = (op, label) => {
    const old = f;
    acceptOps(p, (Array.isArray(op) ? op : [op]).map((x) => ({ ...x, figure: f.id })), "manual", label);
    return busy("Applying…", async () => {
      const sel = state.sel;
      reprocess();
      state.sel = sel;
      const c = changedBoxes(old, fig());
      state.changeMarks = c.after.length ? c.after : null;
      render();
      toast(c.count ? `Changed ${c.count} object${c.count === 1 ? "" : "s"}${c.after.length ? " (outlined)" : ""}. Undo it under Checklist → Accepted.` : "No visible change.", 3500);
    });
  };
  if (t.id === "pWidth") return manual({ op: "set_stroke_width", id: state.sel.id, width: parseFloat($("#pWidthV").value) }, "Line width set manually");
  if (t.id === "pColor") {
    const what = $("#pColorWhat").value;
    const targets = what === "both" ? ["fill", "stroke"] : [what];
    return manual(targets.map((target) => ({ op: "set_color", id: state.sel.id, target, color: $("#pColorV").value })), "Colour set manually");
  }
  if (data("nudge")) {
    const [x, y] = data("nudge").split(",").map(Number);
    const st = state.nudgeStep || 0.5;
    return moveSelected(x * st, y * st);
  }
  if (t.id === "moveReset") {
    undoDecision(p, f.id, `move|${f.id}|${state.sel.id}`);
    const keep = state.sel;
    reprocess();
    state.sel = keep;
    return renderTab();
  }
  if (t.id === "tRoleOk") return manual({ op: "set_role", id: state.sel.id, role: fig().objects.find((o) => o.id === state.sel.id).role });
  if (t.id === "tSetText") return manual({ op: "set_text", id: state.sel.id, text: $("#tText").value.replace(/\\n/g, "\n") });
  if (data("capcmd")) {
    document.execCommand(data("capcmd"));
    return;
  }
  if (t.id === "capMatch") {
    $("#capX").value = t.dataset.x;
    $("#capW").value = t.dataset.w;
    return;
  }
  if (t.id === "capApply") {
    const o = f.objects.find((x) => x.id === state.sel.id);
    const runs = editorRuns($("#capText"));
    const before = JSON.stringify(captionRuns(o).map((r) => [r.text, !!r.bold, !!r.italic, r.shift || null]));
    const after = JSON.stringify(runs.map((r) => [r.text, !!r.bold, !!r.italic, r.shift || null]));
    const op = { op: "set_caption", id: o.id, x: parseFloat($("#capX").value), width: parseFloat($("#capW").value), justify: document.querySelector('input[name="capAlign"]:checked')?.value === "justify" };
    if (before !== after) op.runs = runs;
    return manual(op, "Figure legend edited");
  }
  if (t.id === "tStyle") return manual({ op: "set_style", id: state.sel.id, size: parseFloat($("#tSize").value), bold: $("#tBold").checked, italic: $("#tItalic").checked });
  if (t.id === "gRename") return manual({ op: "rename_group", id: state.sel.id, name: $("#gName").value });
  if (data("gsize")) return manual({ op: "assign_graph_size", graph: state.sel.id, size: data("gsize") });
  // Manuscript color mapping.
  if (data("cmapclear")) return previewColor(data("cmapclear"), null);
  if (data("cmapset")) return previewColor(data("cmapset"), t.dataset.color);
  // Template file actions.
  if (t.id === "saveTemplate") return download(`${safeName(p.template.name)}.template.json`, JSON.stringify(p.template, null, 2), "application/json");
  if (t.id === "resetTemplate") {
    p.template = defaultTemplate();
    return busy("Reprocessing…", async () => reprocess());
  }
  if (t.id === "addWidth") {
    p.template.widths.push({ name: "Custom", mm: 140 });
    templateChanged();
    return renderTab();
  }
  if (data("delwidth")) {
    p.template.widths.splice(+data("delwidth"), 1);
    templateChanged();
    return renderTab();
  }
  if (t.id === "addSize") {
    p.template.graphSizes.push({ name: "XL", w: 70, h: 45 });
    templateChanged();
    return renderTab();
  }
  if (data("delsize")) {
    p.template.graphSizes.splice(+data("delsize"), 1);
    templateChanged();
    return renderTab();
  }
  // AI.
  if (t.id === "aiExport") return busy("Building package…", async () => download(`${safeName(p.name)}-ai-package.zip`, await packageZip(p, state.fonts), "application/zip"));
  if (t.id === "aiCopyHeader") {
    await navigator.clipboard?.writeText(instructionHeader(p.template));
    return toast("Instructions copied.");
  }
  if (t.id === "aiValidate") return validateAI($("#aiInput").value);
  if (t.id === "aiDiscard") {
    state.ai = null;
    return renderTab();
  }
  if (t.id === "aiApply") {
    const ops = state.ai.results.filter((r, i) => r.ok && state.ai.checked.has(i)).map((r) => r.op);
    const n = acceptOps(p, ops, "ai");
    state.ai = null;
    await busy("Applying…", async () => reprocess());
    return toast(`Applied ${n} AI change${n === 1 ? "" : "s"}. Undo them in the Checklist under Accepted.`);
  }
  // Export.
  if (data("exp")) return exportCurrent(data("exp"));
  if (t.id === "exportPptxAll") return busy("Building PowerPoint…", () => exportPptx(p.figureOrder.map((id) => p.figures.find((x) => x.id === id)).filter(Boolean), `${safeName(p.name)}.pptx`));
  if (t.id === "exportAll2") return exportAll();
  if (t.id === "reportHtml") {
    const w = inViewer ? null : window.open();
    if (w) {
      w.document.write(reportHTML(p));
      w.document.close();
    } else download(`${safeName(p.name)}-report.html`, reportHTML(p), "text/html");
    return;
  }
  if (t.id === "reportMd") return download(`${safeName(p.name)}-report.md`, reportMarkdown(p), "text/markdown");
  if (t.id === "dlRc") return download("figureforge_rcparams.py", mplRcParams(p.template), "text/x-python");
  if (t.id === "dlPlotly") return download("figureforge_plotly.js", plotlyPreset(p.template), "text/javascript");
  if (t.id === "dlValues") return download("figureforge_template_values.json", JSON.stringify(sharedValues(p.template), null, 2), "application/json");
}

async function onTabChange(e) {
  const t = e.target;
  const p = state.project;
  const f = fig();
  if (t.id === "nudgeStep") {
    state.nudgeStep = parseFloat(t.value);
    return;
  }
  if (t.id === "tRole") {
    acceptOps(p, [{ op: "set_role", figure: f.id, id: state.sel.id, role: t.value }], "manual");
    return busy("Applying…", async () => reprocess());
  }
  if (t.dataset.cmap) return previewColor(t.dataset.cmap, t.value);
  if (t.id === "loadTemplate") {
    try {
      p.template = normalizeTemplate(JSON.parse(await t.files[0].text()));
      await busy("Reprocessing…", async () => reprocess());
      toast(`Template “${p.template.name}” loaded.`);
    } catch (err) {
      toast("Could not load template: " + err.message, 5000);
    }
  }
  if (t.id === "aiFile") return validateAI(await t.files[0].text());
  if (t.dataset.aiop !== undefined) {
    const i = +t.dataset.aiop;
    if (t.checked) state.ai.checked.add(i);
    else state.ai.checked.delete(i);
  }
  if (t.id === "svgFontNaming") {
    state.svgFontNaming = t.value;
    store.set("ff2.svgFontNaming", t.value);
  }
}

function validateAI(text) {
  try {
    const res = checkChangeList(text, state.project);
    state.ai = { text, results: res.results, checked: new Set(res.results.map((r, i) => (r.ok ? i : -1)).filter((i) => i >= 0)) };
    if (!res.results.length) toast("The change list is empty.");
  } catch (err) {
    state.ai = { text, results: [{ op: null, ok: false, errors: [err.message] }], checked: new Set() };
  }
  renderTab();
}

function exportFigureFiles(f, files) {
  const { bytes, fallbacks } = figureToPDF(f, { fonts: state.fonts });
  files.push({ name: `${safeName(f.name)}.svg`, data: figureToSVG(f, { fontNaming: state.svgFontNaming }), type: "image/svg+xml" });
  files.push({ name: `${safeName(f.name)}.pdf`, data: bytes, type: "application/pdf" });
  files.push({ name: `${safeName(f.name)}.png`, data: figureToPNG(f, state.fonts), type: "image/png" }); // for Word
  return fallbacks;
}

// One exported file: into the project folder when one is linked, else a download.
const saveOutput = (name, data, type) => saveFiles([{ name, data, type }], name);

// Save files one by one; only many or large files come as one ZIP.
const ZIP_OVER_FILES = 10, ZIP_OVER_BYTES = 40 * 1024 * 1024;
async function saveFiles(files, zipName) {
  if (state.folder) {
    try {
      const dir = await state.folder.handle.getDirectoryHandle(EXPORT_DIR, { create: true });
      for (const f of files) {
        const w = await (await dir.getFileHandle(f.name, { create: true })).createWritable();
        await w.write(f.data);
        await w.close();
      }
      toast(files.length === 1 ? `Saved ${files[0].name} to ${state.folder.name}/${EXPORT_DIR}.` : `Saved ${files.length} files to ${state.folder.name}/${EXPORT_DIR}.`, 4000);
      return "folder";
    } catch (err) {
      toast(`Could not write to the project folder (${err.message}); downloading instead.`, 5000);
    }
  }
  const size = files.reduce((t, f) => t + (typeof f.data === "string" ? f.data.length : f.data.byteLength || f.data.size || 0), 0);
  if (files.length > ZIP_OVER_FILES || size > ZIP_OVER_BYTES) {
    const zip = new JSZip();
    for (const f of files) zip.file(f.name, f.data);
    await download(zipName, await zip.generateAsync({ type: "blob" }), "application/zip");
    return "zip";
  }
  for (const [i, f] of files.entries()) {
    if (i) await new Promise((r) => setTimeout(r, 350)); // browsers drop downloads started in the same instant
    await download(f.name, f.data, f.type);
  }
  return "files";
}

async function exportPptx(figs, name) {
  const templateBytes = new Uint8Array(await (await fetch("presets/Harmonize_template_175mm.pptx")).arrayBuffer());
  const bytes = await figuresToPPTX(figs, { templateBytes, fonts: state.fonts, fontNaming: state.svgFontNaming });
  await saveOutput(name, bytes, "application/vnd.openxmlformats-officedocument.presentationml.presentation");
}

async function exportCurrent(kind) {
  const f = fig();
  if (!f) return;
  if (kind === "copy") {
    // The clipboard write starts during the click (Safari allows it only then); the picture follows.
    const png = new Promise((res) => setTimeout(() => res(new Blob([figureToPNG(f, state.fonts)], { type: "image/png" })), 30));
    try {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
      toast("Figure copied. Paste it into Word with ⌘V / Ctrl+V.");
    } catch {
      download(`${safeName(f.name)}.png`, await png, "image/png");
      toast("This browser could not copy a picture, so it was saved as a PNG instead.", 6000);
    }
    return;
  }
  await busy("Exporting…", async () => {
    if (kind === "wordsvg") await saveOutput(`${safeName(f.name)}-word.svg`, figureToSVG(f, { fontNaming: state.svgFontNaming, background: "#ffffff" }), "image/svg+xml");
    if (kind === "svg") await saveOutput(`${safeName(f.name)}.svg`, figureToSVG(f, { fontNaming: state.svgFontNaming }), "image/svg+xml");
    if (kind === "pdf") {
      const { bytes, fallbacks } = figureToPDF(f, { fonts: state.fonts });
      await saveOutput(`${safeName(f.name)}.pdf`, bytes, "application/pdf");
      if (fallbacks.length) toast(`PDF uses a Helvetica-compatible font for ${fallbacks.join(", ")}. Load the font files for the real family.`, 6000);
    }
    if (kind === "pptx") await exportPptx([f], `${safeName(f.name)}.pptx`);
    if (kind === "png") await saveOutput(`${safeName(f.name)}.png`, figureToPNG(f, state.fonts), "image/png");

    if (kind === "panels") {
      const files = [];
      for (const p of f.panels) {
        files.push({ name: `${safeName(f.name)}_${p.letter}.svg`, data: figureToSVG(f, { panelId: p.id, fontNaming: state.svgFontNaming }), type: "image/svg+xml" });
        files.push({ name: `${safeName(f.name)}_${p.letter}.pdf`, data: figureToPDF(f, { panelId: p.id, fonts: state.fonts }).bytes, type: "application/pdf" });
      }
      await saveFiles(files, `${safeName(f.name)}_panels.zip`);
    }
  });
}

async function exportAll() {
  const p = state.project;
  if (!p.figures.length) return toast("Nothing to export yet.");
  await busy("Exporting all figures…", async () => {
    const files = [];
    const fallbacks = new Set();
    for (const f of p.figures) exportFigureFiles(f, files).forEach((x) => fallbacks.add(x));
    files.push({ name: `${safeName(p.name)}-report.html`, data: reportHTML(p), type: "text/html" });
    files.push({ name: `${safeName(p.name)}.harmonize.json`, data: JSON.stringify(serializeProject(p), null, 2), type: "application/json" });
    // In a ZIP the Markdown report comes along too; as loose files the HTML report is enough.
    if (files.length + 1 > ZIP_OVER_FILES) files.push({ name: `${safeName(p.name)}-report.md`, data: reportMarkdown(p), type: "text/markdown" });
    const how = await saveFiles(files, `${safeName(p.name)}-figures.zip`);
    if (how === "files" && !fallbacks.size) toast(`Saved ${files.length} files.`);
    if (fallbacks.size) toast(`PDFs use a Helvetica-compatible font for ${[...fallbacks].join(", ")}. Load font files for the real family.`, 6000);
  });
}

// ---------- fonts persisted in IndexedDB (convenience only) ----------
function idb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open("figureforge2", 2);
    r.onupgradeneeded = () => {
      for (const st of ["fonts", "handles"]) if (!r.result.objectStoreNames.contains(st)) r.result.createObjectStore(st);
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function idbPut(store, key, value) {
  try {
    const db = await idb();
    db.transaction(store, "readwrite").objectStore(store).put(value, key);
  } catch { /* not remembered */ }
}
async function idbDelete(store, key) {
  try {
    const db = await idb();
    db.transaction(store, "readwrite").objectStore(store).delete(key);
  } catch { /* nothing stored */ }
}
async function idbGet(store, key) {
  try {
    const db = await idb();
    return await new Promise((res) => {
      const r = db.transaction(store).objectStore(store).get(key);
      r.onsuccess = () => res(r.result);
      r.onerror = () => res(undefined);
    });
  } catch {
    return undefined;
  }
}
// The folder of the last session: reopening needs a click (the browser asks for permission again).
async function restoreFolder() {
  if (!folderSupported) return;
  const h = await idbGet("handles", "folder");
  if (!h) return;
  state.folderToReopen = h;
  renderFolderBar();
}

async function saveFont(name, data) {
  try {
    const db = await idb();
    db.transaction("fonts", "readwrite").objectStore("fonts").put(data, name);
  } catch { /* fonts just won't be remembered */ }
}
async function restoreFonts() {
  try {
    const db = await idb();
    const st = db.transaction("fonts").objectStore("fonts");
    const keys = await new Promise((r) => (st.getAllKeys().onsuccess = (e) => r(e.target.result)));
    for (const k of keys) {
      const data = await new Promise((r) => (db.transaction("fonts").objectStore("fonts").get(k).onsuccess = (e) => r(e.target.result)));
      if (data) {
        state.fonts.addFile(k, data);
        state.fontNames.push(k.replace(/\.(ttf|otf)$/i, ""));
      }
    }
  } catch { /* no stored fonts */ }
  updateFontStatus();
}
function updateFontStatus() {
  $("#fontStatus").textContent = state.fontNames.length ? `Embedding: ${state.fontNames.join(", ")}` : "Using built-in Helvetica-compatible fonts.";
}

bindGlobal();
restoreFonts();
restoreFolder();
render();
