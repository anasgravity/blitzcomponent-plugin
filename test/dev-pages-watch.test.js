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

// `getWatched()` lists a directory before chokidar's initial scan has armed it,
// so an add right after can be lost. Write throwaway non-page probe files until
// the watcher reports one, then remove them.
async function waitForWatcherArmed(server, dir) {
	const probes = [];
	let seen = false;
	const onAdd = (file) => { if (probes.includes(file)) seen = true; };
	server.watcher.on("add", onAdd);
	try {
		await waitFor(() => {
			if (seen) return true;
			const probe = path.join(dir, `watch-probe-${probes.length}.txt`);
			probes.push(probe);
			fs.writeFileSync(probe, "");
			return false;
		}, { interval: 100, message: `watcher to report adds in ${dir}` });
	} finally {
		server.watcher.off("add", onAdd);
		for (const probe of probes) fs.rmSync(probe, { force: true });
	}
}

async function startDevServer(t, root) {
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
	return { server, entry };
}

test("dev server picks up added and removed pages without a restart", async (t) => {
	const root = makeFixture();
	const { server, entry } = await startDevServer(t, root);

	const initial = await entry();
	assert.match(initial, /path: "contact"/);
	assert.doesNotMatch(initial, /path: "about"/);

	await waitForWatcherArmed(server, path.join(root, "src", "pages"));

	fs.writeFileSync(path.join(root, "src", "pages", "about.jsx"), "export default () => null;\n");
	await waitFor(async () => /path: "about"/.test(await entry()), { message: "added page in router module" });

	fs.rmSync(path.join(root, "src", "pages", "contact.jsx"));
	await waitFor(async () => !/path: "contact"/.test(await entry()), { message: "removed page to leave router module" });
});

test("dev server picks up special files added to and removed from src/ without a restart", async (t) => {
	const root = makeFixture();
	const { server, entry } = await startDevServer(t, root);
	const appFile = path.join(root, "src", "_app.jsx");
	// Vite rewrites the absolute import to "/src/_app.jsx"; the app must wrap the router.
	const wrapsWithApp = (code) => {
		const id = code.match(/^import (P\d+) from "\/src\/_app\.jsx";$/m)?.[1];
		return !!id && code.includes(`React.createElement(${id}, { data }, React.createElement(RouterProvider`);
	};

	const initial = await entry();
	assert.ok(!wrapsWithApp(initial), "router must not use _app before it exists");
	assert.match(initial, /React\.createElement\(React\.Fragment, null/);

	await waitForWatcherArmed(server, path.join(root, "src"));

	fs.writeFileSync(appFile, "export default ({ children }) => children;\n");
	await waitFor(async () => wrapsWithApp(await entry()), { message: "router module to wrap with src/_app.jsx" });

	fs.rmSync(appFile);
	await waitFor(async () => !wrapsWithApp(await entry()), { message: "router module to drop src/_app.jsx" });
	assert.match(await entry(), /React\.createElement\(React\.Fragment, null/);
});

test("dev server does not reload when test or declaration files are added to pages/", async (t) => {
	const root = makeFixture();
	const { server, entry } = await startDevServer(t, root);
	const pages = path.join(root, "src", "pages");
	const reloads = [];
	server.ws.send = (payload) => { reloads.push(payload); };

	await entry(); // load the router module so a reload would be sent
	await waitForWatcherArmed(server, pages);

	// Our listener is registered after the plugin's, so once it sees an add
	// the plugin has already decided whether to reload.
	const seen = new Set();
	const onAdd = (file) => seen.add(file);
	server.watcher.on("add", onAdd);
	t.after(() => server.watcher.off("add", onAdd));

	const ignored = ["x.test.jsx", "x.spec.tsx", "x.d.ts"].map((f) => path.join(pages, f));
	for (const file of ignored) fs.writeFileSync(file, "export default () => null;\n");
	await waitFor(() => ignored.every((f) => seen.has(f)), { message: "watcher to report the ignored files" });
	assert.deepEqual(reloads, []);

	// Control: a real page still triggers a reload.
	fs.writeFileSync(path.join(pages, "real.jsx"), "export default () => null;\n");
	await waitFor(() => reloads.length > 0, { message: "reload for a real page" });
	assert.deepEqual(reloads, [{ type: "full-reload" }]);
});
