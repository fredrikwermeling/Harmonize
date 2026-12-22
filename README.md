# Harmonize

**Open the app: [https://fredrikwermeling.github.io/Harmonize/](https://fredrikwermeling.github.io/Harmonize/)**

Part of the Wermeling Lab tool family with [Green Listed](https://greenlisted.cmm.se), [Correlate](https://correlate.cmm.se) and [Enrich](https://fredrikwermeling.github.io/GSEA_app/); the apps share one palette and header layout.

Turns manuscript figures assembled in PowerPoint into clean, Illustrator-friendly SVG and PDF that meet journal requirements and look uniform across a whole manuscript. PowerPoint stays the workspace; Harmonize is the print shop that standardizes, checks and exports.

Everything runs in the browser. Figures never leave the computer, and there is no backend or account.

## Use it

1. Build figures in PowerPoint, ideally on `presets/Harmonize_template_175mm.pptx` (slide = final width, Arial 7 pt default), one slide per figure.
2. File → Save As → PDF. Drop the PDF into the app. Drop the PPTX too if you want its shape and group names as layers.
3. Review the **Checklist**. Nothing changes until you accept: **Preview** shows each suggestion before/after with the changed parts outlined (Zoom to change, Ctrl/⌘ + scroll to zoom). Flags are for you to fix at the source. Optional ideas (e.g. the template's fixed sizes) are never part of "Accept all".
4. **Export** SVG (named layers for Illustrator), PDF (embedded fonts, editable text) or PowerPoint (one slide per figure at true size; right-click → Convert to Shape to edit), per figure, per panel or all at once, with a report.

The figure legend under the panels can be rewrapped to the figure's width, left-aligned or justified, and its text edited (bold, italic, super/subscript): Inspector → Edit figure legend.
5. **Save project** stores the template, color mapping, role overrides and accepted or rejected decisions. After editing in PowerPoint, re-export the PDF, open the project and drop the PDF again: every decision is reapplied.
   **Project folder** (Chrome, Edge) does this for you: pick a folder with the figure PDFs (and PPTX). They load from it, the project file (`harmonize-project.json`) saves itself there after every change, figures dropped in are copied into it, a PDF saved again from PowerPoint is picked up when you return to the tab (decisions reapplied), and Export all writes to `Harmonize export/` inside it. Next time, click "Reopen" in the sidebar.

For the PDF to embed real Arial, load the font files once (sidebar → PDF fonts, e.g. `/System/Library/Fonts/Supplemental/Arial*.ttf` on macOS). They are kept in the browser's IndexedDB. Without them, a metric-compatible Helvetica clone (Nimbus Sans) is embedded.

Plain PDF or SVG from other sources (matplotlib, Plotly, the lab's apps) is accepted too.

## Run locally

```sh
npm install          # mupdf + jszip, for the tests only (the browser loads them from jsDelivr)
npm test             # node --test, 28 tests on synthetic fixtures
npm run serve        # http://127.0.0.1:8080 (no-cache dev server)
```

Releasing: `node scripts/bump-version.mjs <major.minor> "<what changed>"` sets the version badge and loads every script as `file?v=<version>` through the import map, so a browser never runs an older cached script under a newer page.

Hosting: a static site with no build step, served by GitHub Pages from the `main` branch root. MuPDF (`mupdf@1.28.1`, including its 10 MB WebAssembly file) is vendored in `vendor/mupdf/` so the app also runs where CDN fetches are blocked; `jszip@3.10.1` comes from jsDelivr through the import map in `index.html`. Requires a current browser (JSON import attributes: Chrome 123+, Safari 17.2+, Firefox 138+).

## How it works

```
PDF/SVG ─► import (MuPDF device / SVG parser) ─► glyphs, paths, images, clips
        ─► text rebuild (lines, blocks, super/subscripts) ─► clip + structure cleanup ─► stable IDs
        ─► detection: graphs (axis frame + ticks + tick labels), legends, panels, text roles, outlines
        ─► pipeline: accepted decisions (width first) → checks (incl. cross-figure) → suggestions to preview
        ─► export: SVG (named groups) / PDF (MuPDF writer, subset fonts) / report
```

- **Style follows your figures.** By default (Template → "Follow my figures") text sizes, panel letters, axis line widths and ticks are compared with what most of your figures already use, and only outliers are suggested. Journal requirements (column widths, minimum text and line sizes, image resolution) are limits.
- **One operation engine.** Auto fixes, accepted suggestions, manual edits in the Inspector and AI change lists are all the same JSON operations (`changelist.schema.json`), applied by `js/ops.js`. Each figure is rebuilt from its pristine import on every change, so the result is reproducible from the project file.
- **Stable IDs** are hashes of content and position (`t…` text, `p…` paths, `i…` images; graphs `g…` from their axis objects), so decisions survive re-exporting from PowerPoint.
- **Roles the heuristics are unsure about** (confidence < 0.6) are not auto-restyled; they are listed for review and marked with a dashed red box.

| File | Purpose |
|---|---|
| `js/import-pdf.js` | MuPDF custom device → raw items, clip stack, effects |
| `js/import-svg.js` | SVG → the same raw items (paths, shapes, `<use>`, CSS, text, images, clips) |
| `js/text-merge.js` | Glyphs → runs → lines → blocks |
| `js/figure.js` | Figure model, clip/background cleanup, stable IDs |
| `js/detect.js` | Graphs, ticks, legends, text roles, panels, outlined text |
| `js/checks.js` | The checklist (one function per check) |
| `js/ops.js` | Operations: restyle with role anchors, graph resize, ticks, moves, recolor, width |
| `js/process.js` | Project pipeline, decisions, project file |
| `js/consistency.js` | Cross-figure tables (colors, sizes, terminology, letters, widths) |
| `js/structure.js`, `js/export-svg.js`, `js/export-pdf.js` | Group tree and exporters |
| `js/ai.js`, `js/changelist.js`, `changelist.schema.json` | AI package and change-list validation |
| `js/pptx.js` | PPTX shape and group names, original font settings |
| `js/template.js`, `presets/` | Template defaults, journal presets, matplotlib/Plotly presets, PowerPoint templates |
| `js/main.js`, `index.html`, `css/styles.css` | UI |

## AI round-trip

AI tab → *Download AI package*: a ZIP with `figureforge-ai-package.json` (every text, graph, group and color with ID, role, confidence and findings, plus an instruction header generated from the schema) and a PNG preview per figure. Give it to Claude or any model; paste the JSON array it returns into *Import change list*. Every operation is validated against the schema and the project's IDs, shown as a diff, and only the ticked ones are applied. AI changes show up under *Accepted* and can be undone.

## Status against the build spec

M1–M6 are implemented. Not verified yet:

- **Illustrator acceptance test** (the main criterion): open the exported SVG and PDF in Illustrator and check that text is editable and layers are named. The SVG writes both `id` (Illustrator-style `_x2F_` escapes) and `data-name`. Exported PDFs round-trip through MuPDF with identical text positions.
- **Real figures.** Tests use synthetic matplotlib figures (`scripts/make_fixtures.py`) and a synthetic PPTX. Real PowerPoint exports with Prism EMF graphs need to be tested next.
- **Defaults to confirm** (spec open questions): S/M/L sizes and role styles from a recent accepted manuscript; journal presets in `presets/journals.json` are starting points to verify against current author guidelines.

Known limitations: PowerPoint shadows, gradients, SmartArt and embedded charts are flagged, not fixed (gradients are kept as rasterized images). Raster images are never altered. Text already converted to outlines is flagged. PDF output has no layers; named groups are in the SVG. Gene/protein checks only catch genotype patterns (`Myc-/-`, `Trp53 fl/fl`), "X mRNA", and the template's gene and protein lists.
