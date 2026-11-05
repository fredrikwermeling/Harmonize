"""Generate synthetic test figures that mimic Prism/PowerPoint output.

Run: python3 scripts/make_fixtures.py  (writes tests/fixtures/*.pdf)
"""
import os
import numpy as np
import matplotlib
matplotlib.use("pdf")
import matplotlib.pyplot as plt
from matplotlib.textpath import TextPath
from matplotlib.patches import PathPatch, FancyBboxPatch, FancyArrowPatch
from matplotlib.font_manager import FontProperties

OUT = os.path.join(os.path.dirname(__file__), "..", "tests", "fixtures")
os.makedirs(OUT, exist_ok=True)
plt.rcParams.update({"pdf.fonttype": 42, "font.family": "Arial", "axes.spines.top": False,
                     "axes.spines.right": False, "xtick.direction": "out", "ytick.direction": "out"})
MM = 1 / 25.4
rng = np.random.default_rng(1)


def bar_scatter(ax, groups, colors, ylabel, title=None, stars=None):
    for i, (g, c) in enumerate(zip(groups, colors)):
        vals = rng.normal(10 + 5 * i, 2, 6)
        ax.bar(i, vals.mean(), color=c, width=0.6, edgecolor="black", linewidth=0.6)
        ax.errorbar(i, vals.mean(), yerr=vals.std(), color="black", capsize=2, linewidth=0.6)
        ax.scatter(np.full(6, i) + rng.uniform(-0.12, 0.12, 6), vals, s=6, color="black", zorder=3)
    ax.set_xticks(range(len(groups)))
    ax.set_xticklabels(groups)
    ax.set_ylabel(ylabel)
    if title:
        ax.set_title(title)
    if stars:
        ax.plot([0, 0, 1, 1], [24, 25, 25, 24], color="black", linewidth=0.6)
        ax.text(0.5, 25.3, stars, ha="center", va="bottom")


def line_graph(ax, labels, colors, xlabel, ylabel):
    t = np.arange(0, 49, 6)
    for lab, c in zip(labels, colors):
        y = np.exp(t / (30 + 10 * rng.random()))
        ax.errorbar(t, y, yerr=0.2 * y, color=c, marker="o", markersize=3, linewidth=1, capsize=1.5, label=lab)
    ax.set_xlabel(xlabel)
    ax.set_ylabel(ylabel)
    ax.legend(frameon=False)


def letter(fig, x, y, s, size=12, weight="bold"):
    fig.text(x, y, s, fontsize=size, fontweight=weight, va="top", ha="left")


# Figure 1: 16:9 slide (254 x 143 mm) - text too small once scaled, mixed sizes,
# WT black, red/green comparison, axis boxes of differing size, "Time (h)".
fig = plt.figure(figsize=(254 * MM, 143 * MM))
a1 = fig.add_axes([0.08, 0.58, 0.22, 0.32])
bar_scatter(a1, ["WT", "KO"], ["black", "white"], "Tumor volume (mm³)", stars="**")
a2 = fig.add_axes([0.42, 0.58, 0.25, 0.30])
line_graph(a2, ["WT", "KO"], ["black", "tab:red"], "Time (h)", "Cell number (×1000)")
for t in a2.get_xticklabels() + a2.get_yticklabels():
    t.set_fontsize(8)
a3 = fig.add_axes([0.08, 0.1, 0.30, 0.3])
bar_scatter(a3, ["Vehicle", "Drug"], ["tab:green", "tab:red"], "Myc mRNA (fold)")
a3.text(0.5, 0.95, "n = 6", transform=a3.transAxes, ha="center", fontsize=7)
ax_img = fig.add_axes([0.55, 0.08, 0.2, 0.33])
img = rng.random((40, 40)) ** 3
ax_img.imshow(img, cmap="gray", interpolation="nearest")
ax_img.axis("off")
letter(fig, 0.01, 0.98, "A")
letter(fig, 0.36, 0.98, "B", size=11)
letter(fig, 0.01, 0.48, "c", weight="normal")
letter(fig, 0.50, 0.48, "D")
fig.savefig(os.path.join(OUT, "fig1_slide169.pdf"))
plt.close(fig)

# Figure 2: journal width 175 mm, mostly compliant; WT grey (inconsistent), "Time [h]", Ctrl.
fig = plt.figure(figsize=(175 * MM, 60 * MM))
plt.rcParams.update({"font.size": 7, "axes.linewidth": 0.5, "xtick.major.width": 0.5,
                     "ytick.major.width": 0.5, "xtick.major.size": 2 / 0.3528, "ytick.major.size": 2 / 0.3528,
                     "xtick.labelsize": 6, "ytick.labelsize": 6, "legend.fontsize": 6})
b1 = fig.add_axes([0.08, 0.2, 35 / 175, 28 / 60])
line_graph(b1, ["WT", "Ctrl"], ["0.5", "tab:blue"], "Time [h]", "Viability (%)")
b2 = fig.add_axes([0.45, 0.22, 36 / 175, 29 / 60])
bar_scatter(b2, ["Ctrl", "KO"], ["0.5", "tab:blue"], "Myc mRNA", stars="P<0.05")
b3 = fig.add_axes([0.78, 0.2, 25 / 175, 20 / 60])
bar_scatter(b3, ["Control", "-/-"], ["0.5", "tab:orange"], "IL-6 (pg/ml)")
letter(fig, 0.0, 0.98, "A", size=8)
letter(fig, 0.36, 0.98, "B", size=8)
letter(fig, 0.70, 0.98, "D", size=8)
fig.savefig(os.path.join(OUT, "fig2_journal.pdf"))
with plt.rc_context({"svg.fonttype": "none"}):
    fig.savefig(os.path.join(OUT, "fig2_journal.svg"))
plt.close(fig)

# Figure 3: schematic model with text in boxes + one outlined (path) text label + transparency.
fig = plt.figure(figsize=(85 * MM, 50 * MM))
ax = fig.add_axes([0, 0, 1, 1])
ax.set_xlim(0, 85)
ax.set_ylim(0, 50)
ax.axis("off")
for (x, y, s) in [(5, 30, "Receptor"), (35, 30, "Kinase"), (62, 30, "Nucleus")]:
    ax.add_patch(FancyBboxPatch((x, y), 18, 9, boxstyle="round,pad=0.5", fc="#dde", ec="black", lw=0.3))
    ax.text(x + 9, y + 4.5, s, ha="center", va="center", fontsize=7)
for x0, x1 in [(24, 34), (54, 61)]:
    ax.add_patch(FancyArrowPatch((x0, 34.5), (x1, 34.5), arrowstyle="-|>", mutation_scale=6, lw=0.8))
ax.add_patch(FancyBboxPatch((30, 8), 25, 10, boxstyle="round,pad=0.5", fc="red", ec="none", alpha=0.4))
tp = TextPath((33, 11), "Outlined", size=4, prop=FontProperties(family="Arial"))
ax.add_patch(PathPatch(tp, fc="black", ec="none"))
fig.text(0.01, 0.97, "A", fontsize=8, fontweight="bold", va="top")
fig.savefig(os.path.join(OUT, "fig3_schematic.pdf"))
plt.close(fig)
# Figure 4: microscopy panels, one with a burned-in scale bar (high res), one without (low res).
fig = plt.figure(figsize=(85 * MM, 45 * MM))
yy, xx = np.mgrid[0:600, 0:600]
cells = np.zeros((600, 600))
for _ in range(40):
    cx, cy = rng.uniform(0, 600, 2)
    cells += np.exp(-((xx - cx) ** 2 + (yy - cy) ** 2) / (2 * rng.uniform(80, 400)))
cells = np.clip(cells / cells.max() + rng.normal(0, 0.03, cells.shape), 0, 1)
with_bar = np.stack([cells * 0.2, cells, cells * 0.3], -1)
with_bar[540:548, 420:560] = 1.0
small = with_bar[::10, ::10].copy()
small[54:55, :] = small[53:54, :]
small = np.stack([cells[::10, ::10] * 0.2, cells[::10, ::10], cells[::10, ::10] * 0.3], -1)
a = fig.add_axes([0.02, 0.05, 0.45, 0.85]); a.imshow(with_bar, interpolation="nearest"); a.axis("off")
b = fig.add_axes([0.52, 0.05, 0.45, 0.85]); b.imshow(small, interpolation="nearest"); b.axis("off")
letter(fig, 0.0, 0.99, "A", size=8)
letter(fig, 0.5, 0.99, "B", size=8)
fig.savefig(os.path.join(OUT, "fig4_microscopy.pdf"), dpi=600)
plt.close(fig)
print("ok")
