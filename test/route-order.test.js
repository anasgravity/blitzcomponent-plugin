import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import BlitzComponent from "../src/index.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RESOLVED_ID = "\0virtual:blitz-router";

function generate(root) {
	const plugin = BlitzComponent();
	plugin.configResolved({ root, build: { outDir: "dist" } });
	return plugin.load(RESOLVED_ID);
}

// Created deliberately out of order; the expected order is below.
const FILES = [
	"pages/[...rest].jsx",
	"pages/zeta.jsx",
	"pages/blog/[slug].jsx",
	"pages/[id].jsx",
	"pages/admin/[userId].jsx",
	"pages/about/team.jsx",
	"pages/blog/archive.jsx",
	"pages/admin/users.jsx",
	"pages/Contact.jsx",
	"pages/admin/layout.jsx",
	"pages/blog/index.jsx",
	"pages/about.jsx",
	"pages/index.jsx"
];

// Index first; then static < dynamic < catch-all; code-unit order ("Contact" < "about");
// a page before a same-named folder; flattened folders (blog/, about/) stay in place.
const EXPECTED_PATHS = [
	"Contact", "about", "about/team",
	"admin", "users", ":userId",
	"blog", "blog/archive", "blog/:slug",
	"zeta", ":id", "*"
];

function makeFixture(t) {
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "blitz-route-order-")));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	fs.symlinkSync(path.join(repoRoot, "node_modules"), path.join(root, "node_modules"), "dir");
	fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "fixture", type: "module" }));
	for (const rel of FILES) {
		const full = path.join(root, "src", rel);
		fs.mkdirSync(path.dirname(full), { recursive: true });
		fs.writeFileSync(full, "export default () => null;\n");
	}
	return root;
}

const paths = (code) => [...code.matchAll(/path: "([^"]*)"/g)].map((m) => m[1]);

test("routes are sorted: static, then dynamic, then catch-all, ties by plain path compare", (t) => {
	const root = makeFixture(t);
	const code = generate(root);
	assert.deepEqual(paths(code), EXPECTED_PATHS);
	assert.match(code, /createBrowserRouter\(\[\s*\{ index: true/, "index route comes first");
});

test("route order does not depend on readdir order", (t) => {
	const root = makeFixture(t);
	const asIs = generate(root);

	// Whatever order the filesystem returns, reversed and shuffled must not matter.
	const real = fs.readdirSync;
	for (const reorder of [(list) => list.reverse(), (list) => list.sort(() => Math.random() - 0.5)]) {
		const mock = t.mock.method(fs, "readdirSync", (...args) => reorder(real.apply(fs, args)));
		const code = generate(root);
		mock.mock.restore();
		assert.ok(mock.mock.callCount() > 0, "plugin must go through fs.readdirSync");
		assert.equal(code, asIs);
	}
	assert.deepEqual(paths(asIs), EXPECTED_PATHS);
});

test("duplicate index files resolve the same way regardless of readdir order", (t) => {
	const root = makeFixture(t);
	fs.writeFileSync(path.join(root, "src", "pages", "index.tsx"), "export default () => null;\n");
	const real = fs.readdirSync;
	const outputs = [(l) => l, (l) => l.reverse()].map((reorder) => {
		const mock = t.mock.method(fs, "readdirSync", (...args) => reorder(real.apply(fs, args)));
		try { return generate(root); } finally { mock.mock.restore(); }
	});
	assert.equal(outputs[0], outputs[1]);
	assert.match(outputs[0], /from "[^"]*\/pages\/index\.tsx";/);
	assert.doesNotMatch(outputs[0], /\/pages\/index\.jsx"/);
});
