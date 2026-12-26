import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import BlitzComponent from "../src/index.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RESOLVED_ID = "\0virtual:blitz-router";

// Drive the plugin hooks directly: configResolved + load returns the
// generated router module without starting Vite.
function generate(root) {
	const plugin = BlitzComponent();
	plugin.configResolved({ root, build: { outDir: "dist" } });
	return plugin.load(RESOLVED_ID);
}

test("type declarations and test/spec files in pages/ do not become routes", (t) => {
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "blitz-pages-ignored-")));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	fs.symlinkSync(path.join(repoRoot, "node_modules"), path.join(root, "node_modules"), "dir");
	fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "fixture", type: "module" }));
	const pages = path.join(root, "src", "pages");
	fs.mkdirSync(path.join(pages, "nested"), { recursive: true });
	const page = "export default () => null;\n";
	fs.writeFileSync(path.join(pages, "about.jsx"), page);
	fs.writeFileSync(path.join(pages, "types.d.ts"), "export type X = string;\n");
	fs.writeFileSync(path.join(pages, "about.test.jsx"), page);
	fs.writeFileSync(path.join(pages, "about.spec.tsx"), page);
	fs.writeFileSync(path.join(pages, "nested", "index.jsx"), page);
	fs.writeFileSync(path.join(pages, "nested", "index.d.mts"), "export {};\n");
	fs.writeFileSync(path.join(pages, "nested", "layout.test.js"), page);

	const code = generate(root);

	assert.match(code, /path: "about"/);
	assert.match(code, /path: "nested"/);
	for (const bad of ["types.d", "about.test", "about.spec"]) {
		assert.doesNotMatch(code, new RegExp(`path: "${bad.replace(".", "\\.")}"`), `no /${bad} route`);
	}
	for (const file of ["types.d.ts", "about.test.jsx", "about.spec.tsx", "index.d.mts", "layout.test.js"]) {
		assert.ok(!code.includes(file), `${file} must not be imported`);
	}
	// nested/ has an index but no layout (layout.test.js must not count as one).
	assert.equal((code.match(/^import P\d+ from /gm) ?? []).length, 2);
});
