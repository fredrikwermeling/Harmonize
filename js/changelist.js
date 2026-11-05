// Change-list schema handling: validation against changelist.schema.json (single source
// of truth) plus object-ID checks, and the instruction header generated from the same schema.
import schema from "../changelist.schema.json" with { type: "json" };

export { schema };

const opSchemas = Object.fromEntries(schema.items.oneOf.map((s) => [s.properties.op.const, s]));
export const OPS = Object.keys(opSchemas);

function checkValue(v, s, path, errors) {
  if (s.const !== undefined && v !== s.const) errors.push(`${path} must be "${s.const}"`);
  if (s.enum && !s.enum.includes(v)) errors.push(`${path} must be one of ${s.enum.join(", ")}`);
  if (s.type === "string") {
    if (typeof v !== "string") return errors.push(`${path} must be a string`);
    if (s.minLength && v.length < s.minLength) errors.push(`${path} is too short`);
    if (s.maxLength && v.length > s.maxLength) errors.push(`${path} is too long`);
    if (s.pattern && !new RegExp(s.pattern).test(v)) errors.push(`${path} has an invalid format`);
  }
  if (s.type === "number") {
    if (typeof v !== "number" || !isFinite(v)) return errors.push(`${path} must be a number`);
    if (s.minimum !== undefined && v < s.minimum) errors.push(`${path} must be ≥ ${s.minimum}`);
    if (s.maximum !== undefined && v > s.maximum) errors.push(`${path} must be ≤ ${s.maximum}`);
  }
  if (s.type === "boolean" && typeof v !== "boolean") errors.push(`${path} must be true or false`);
}

// Validate one operation's shape. Returns a list of error strings.
export function validateShape(op, i = 0) {
  const errors = [];
  const where = `#${i + 1}`;
  if (!op || typeof op !== "object" || Array.isArray(op)) return [`${where}: not an object`];
  const s = opSchemas[op.op];
  if (!s) return [`${where}: unknown op "${op.op}"`];
  for (const r of s.required) if (op[r] === undefined) errors.push(`${where} ${op.op}: missing "${r}"`);
  for (const [k, v] of Object.entries(op)) {
    const ps = s.properties[k];
    if (!ps) {
      if (s.additionalProperties === false) errors.push(`${where} ${op.op}: unexpected field "${k}"`);
      continue;
    }
    checkValue(v, ps, `${where} ${op.op}.${k}`, errors);
  }
  return errors;
}

// Validate a whole change list against the project: shape plus object/figure/graph IDs.
export function validateChangeList(list, project) {
  const results = [];
  if (!Array.isArray(list)) {
    if (list && Array.isArray(list.changes)) list = list.changes;
    else if (list && Array.isArray(list.operations)) list = list.operations;
    else return { ok: false, errors: ["The change list must be a JSON array of operations."], results: [] };
  }
  list.forEach((op, i) => {
    const errors = validateShape(op, i);
    if (!errors.length) errors.push(...checkRefs(op, project, i));
    results.push({ op, errors, ok: !errors.length });
  });
  return { ok: results.every((r) => r.ok), errors: results.flatMap((r) => r.errors), results };
}

function checkRefs(op, project, i) {
  const where = `#${i + 1} ${op.op}`;
  const figs = op.figure === "*" ? project.figures : project.figures.filter((f) => f.id === op.figure);
  if (!figs.length) return [`${where}: unknown figure "${op.figure}"`];
  if (op.figure === "*" && op.op !== "set_label_color") return [`${where}: figure "*" is only allowed for set_label_color`];
  const fig = figs[0];
  const s = opSchemas[op.op];
  const errors = [];
  for (const [k, ps] of Object.entries(s.properties)) {
    if (!ps["x-ref"] || op[k] === undefined) continue;
    const id = op[k];
    const obj = fig.objects.find((o) => o.id === id);
    const graph = fig.graphs.find((g) => g.id === id);
    const panel = fig.panels.find((p) => p.id === id);
    const ok = {
      text: obj?.type === "text",
      path: obj?.type === "path",
      graph: !!graph,
      group: !!graph || !!panel || (fig.groups || []).some((g) => g.id === id),
      any: !!obj || !!graph || !!panel,
    }[ps["x-ref"]];
    if (!ok) errors.push(`${where}: "${id}" is not a ${ps["x-ref"] === "any" ? "known object, graph or panel" : ps["x-ref"]} in ${fig.id}`);
  }
  if (op.op === "assign_graph_size" && !project.template.graphSizes.some((g) => g.name === op.size)) {
    errors.push(`${where}: size "${op.size}" is not in the template (${project.template.graphSizes.map((g) => g.name).join(", ")})`);
  }
  return errors;
}

// Instruction header for the AI package, generated from the schema so both stay in sync.
export function instructionHeader(template) {
  const lines = [
    "You are helping prepare scientific manuscript figures for publication with FigureForge 2.",
    "The app never lets you edit figure files. Instead, return decisions as a change list: a JSON array of operations.",
    "Reply with ONLY the JSON array (no prose, no code fences). Return [] if nothing should change.",
    "Refer to objects by the stable IDs given in this package. Every operation needs the figure id.",
    "Units: lengths in mm, font sizes in pt, colors as #rrggbb. Coordinates are y-down from the figure's top-left.",
    "",
    "Allowed operations:",
  ];
  for (const s of schema.items.oneOf) {
    const fields = Object.entries(s.properties)
      .filter(([k]) => k !== "op")
      .map(([k, p]) => `${k}${s.required.includes(k) ? "" : "?"}: ${p.enum ? p.enum.map((e) => JSON.stringify(e)).join("|") : p.type}`);
    lines.push(`- ${s.title} {${fields.join(", ")}} — ${s.description}`);
  }
  lines.push(
    "",
    `Text roles: panel_letter, axis_title, tick_label, legend (legend and group labels), annotation (p-values, n, stars), graph_title, schematic (model text).`,
    `Graph size standards: ${template.graphSizes.map((g) => `${g.name} ${g.w}×${g.h} mm`).join(", ")}.`,
    "",
    "Typical tasks: classify text whose role has needsReview=true; name panels and graphs for Illustrator layers;",
    "spot inconsistent terminology across figures (e.g. Ctrl vs Control) and propose set_text; check gene symbols are italic",
    "and protein names roman (set_italic); pick one color per group label (set_label_color).",
    "",
    'Example: [{"op":"set_role","figure":"fig1a2b3","id":"t42xyz","role":"axis_title","reason":"rotated label next to y axis"},',
    ' {"op":"set_text","figure":"fig1a2b3","id":"t17abc","text":"Time (h)"},',
    ' {"op":"set_label_color","figure":"*","label":"WT","color":"#000000"}]',
  );
  return lines.join("\n");
}
