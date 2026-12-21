// Set the app version everywhere it shows, and make browsers load this version's scripts.
//   node scripts/bump-version.mjs 1.3 "What changed"
// GitHub Pages lets browsers cache each file for ~10 minutes, so after an update a browser could show the
// new page with old scripts. Every script, stylesheet and JSON file is therefore loaded as file?v=<version>
// through the import map in index.html, so a new version always comes with its own code.
import fs from "fs";
import path from "path";

const [ver, note] = process.argv.slice(2);
if (!/^\d+\.\d+$/.test(ver || "") || !note) {
  console.error('usage: node scripts/bump-version.mjs <major.minor> "<what changed>"');
  process.exit(1);
}
const root = path.join(path.dirname(new URL(import.meta.url).pathname), "..");
const date = new Date().toISOString().slice(0, 10);
const esc = (s) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

const pkgPath = path.join(root, "package.json");
const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
pkg.version = `${ver}.0`;
fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n");

const htmlPath = path.join(root, "index.html");
let html = fs.readFileSync(htmlPath, "utf8");
const own = [
  ...fs.readdirSync(path.join(root, "js")).filter((f) => f.endsWith(".js")).sort().map((f) => `./js/${f}`),
  "./changelist.schema.json",
  "./presets/journals.json",
];
const imports = { mupdf: "./vendor/mupdf/mupdf.js", jszip: "https://cdn.jsdelivr.net/npm/jszip@3.10.1/+esm" };
for (const f of own) imports[f] = `${f}?v=${ver}`;
const map = JSON.stringify({ imports }, null, 2).split("\n").map((l) => "  " + l).join("\n");
const swap = (re, to, what) => {
  if (!re.test(html)) throw new Error(`index.html: ${what} not found`);
  html = html.replace(re, to);
};
swap(/<script type="importmap">[\s\S]*?<\/script>/, `<script type="importmap">\n${map}\n  </script>`, "import map");
swap(/import\("\.\/js\/main\.js(\?v=[\d.]+)?"\)/, `import("./js/main.js?v=${ver}")`, "main.js import");
swap(/href="css\/styles\.css(\?v=[\d.]+)?"/, `href="css/styles.css?v=${ver}"`, "stylesheet link");
swap(/<span class="version"[^>]*>v\.[\d.]+<\/span>/, `<span class="version" title="${esc(`Updated ${date}: ${note}`)}">v.${ver}</span>`, "version badge");
fs.writeFileSync(htmlPath, html);
console.log(`version ${ver}: package.json, badge, ${own.length} versioned files`);
