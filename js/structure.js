// Semantic group tree used by the exporters: Figure > Panel A > Panel A / Graph 1 > Axes, Data, ...
// Objects keep their original paint order inside each group; groups are ordered by first member.

// Fixed stacking inside a graph (bottom to top): marks, then axes, then everything with text.
// Ordering parts by their first object breaks when e.g. a plot background is drawn late.
const GRAPH_PARTS = [
  ["data", "Data"],
  ["axes", "Axes"],
  ["annotations", "Annotations"],
  ["legend", "Legend"],
  ["tickLabels", "Tick labels"],
  ["axisTitles", "Axis labels"],
  ["title", "Graph title"],
];

export function buildTree(fig, { panelId = null } = {}) {
  const order = new Map(fig.objects.map((o, i) => [o.id, i]));
  const placed = new Set();
  const leaf = (id) => {
    placed.add(id);
    return { type: "object", id, z: order.get(id) };
  };
  const group = (name, children, kind) => {
    const kids = children.filter((c) => c && (c.type === "object" || c.children.length));
    if (!kids.length) return null;
    // Flatten single-child groups and groups without a name.
    if (kids.length === 1 && kind !== "panel" && kind !== "graph") return kids[0];
    if (kind !== "graph") kids.sort((a, b) => a.z - b.z);
    return { type: "group", name, kind, children: kids, z: Math.min(...kids.map((k) => k.z)) };
  };

  const graphNode = (g) => {
    const parts = GRAPH_PARTS.map(([k, label]) => {
      const ids = (g.members[k] || []).filter((id) => order.has(id) && !placed.has(id));
      return group(label, ids.map(leaf), "part");
    });
    const node = group(g.name, parts, "graph");
    // A graph sits where its plot (data, axes) was painted, not where a label assigned to it was: a label
    // painted early (or wrongly assigned) must not lift the graph under a white background drawn before it,
    // as with an SVG pasted into PowerPoint, whose background rectangle is painted just before the plot.
    const plotZ = ["data", "axes"].flatMap((k) => g.members[k] || []).filter((id) => order.has(id)).map((id) => order.get(id));
    if (node && plotZ.length) node.z = Math.min(...plotZ);
    return node;
  };

  const pptxNode = (grp) => group(grp.name, grp.members.filter((id) => order.has(id) && !placed.has(id)).map(leaf), "pptx");

  const panelNode = (p) => {
    const graphs = fig.graphs.filter((g) => g.panel === p.letter).map(graphNode);
    const memberSet = new Set(p.members);
    const groups = (fig.groups || []).filter((grp) => grp.members.every((id) => memberSet.has(id))).map(pptxNode);
    const rest = p.members.filter((id) => order.has(id) && !placed.has(id)).map(leaf);
    return group(p.name || `Panel ${p.letter}`, [...graphs, ...groups, ...rest], "panel");
  };

  let top;
  if (panelId) {
    const p = fig.panels.find((x) => x.id === panelId);
    top = p ? [panelNode(p)] : [];
  } else {
    const panels = fig.panels.map(panelNode);
    const looseGraphs = fig.graphs.filter((g) => !g.panel).map(graphNode);
    const groups = (fig.groups || []).filter((grp) => grp.members.some((id) => !placed.has(id))).map(pptxNode);
    const rest = fig.objects.filter((o) => !placed.has(o.id)).map((o) => leaf(o.id));
    top = [...panels, ...looseGraphs, ...groups, ...rest];
  }
  const kids = top.filter(Boolean).sort((a, b) => a.z - b.z);
  return { type: "group", name: fig.name, kind: "figure", children: kids };
}

// Walk leaves in output order.
export function* leaves(node) {
  if (node.type === "object") yield node;
  else for (const c of node.children) yield* leaves(c);
}
