import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import BlitzComponent from "../src/index.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ENTRY = "virtual:blitz-router";

// Poll `fn` until it returns truthy or the timeout expires (no fixed sleeps).
async function waitFor(fn, { timeout = 10000, interval = 50, message = "condition" } = {}) {
	const deadline = Date.now() + timeout;
	let last;
	while (Date.now() < deadline) {
		last = await fn();
		if (last) return last;
		await new Promise((r) => setTimeout(r, interval));
	}
	throw new Error(`timed out after ${timeout}ms waiting for ${message}`);
}

function makeFixture() {
	// Fixture lives in the OS temp dir; node_modules is symlinked so the
	// plugin's react-router-dom check and Vite's import analysis resolve.
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "blitz-pages-watch-")));
	fs.symlinkSync(path.join(repoRoot, "node_modules"), path.join(root, "node_modules"), "dir");
	fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "fixture", type: "module" }));
	fs.writeFileSync(path.join(root, "index.html"), '<div id="root"></div>');
	fs.mkdirSync(path.join(root, "src", "pages"), { recursive: true });
	fs.writeFileSync(path.join(root, "src", "pages", "index.jsx"), "export default () => null;\n");
	fs.writeFileSync(path.join(root, "src", "pages", "contact.jsx"), "export default () => null;\n");
	return root;
}

test("dev server picks up added and removed pages without a restart", async (t) => {
	const root = makeFixture();
	const server = await createServer({
		root,
		configFile: false,
		logLevel: "silent",
		plugins: [BlitzComponent()],
		server: { middlewareMode: true, hmr: false, ws: false },
		optimizeDeps: { noDiscovery: true, include: [] }
	});
	t.after(async () => {
		await server.close();
		fs.rmSync(root, { recursive: true, force: true });
	});

	const entry = async () => (await server.transformRequest(ENTRY))?.code ?? "";

	const initial = await entry();
	assert.match(initial, /path: "contact"/);
	assert.doesNotMatch(initial, /path: "about"/);

	await waitFor(() => Object.keys(server.watcher.getWatched()).some((d) => d.startsWith(path.join(root, "src", "pages"))), {
		message: "watcher to include pages/"
	});

	fs.writeFileSync(path.join(root, "src", "pages", "about.jsx"), "export default () => null;\n");
	await waitFor(async () => /path: "about"/.test(await entry()), { message: "added page in router module" });

	fs.rmSync(path.join(root, "src", "pages", "contact.jsx"));
	await waitFor(async () => !/path: "contact"/.test(await entry()), { message: "removed page to leave router module" });
});
