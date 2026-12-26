'use strict';

const node_module = require('node:module');
const path = require('node:path');
const fs = require('node:fs');

function _interopDefaultCompat (e) { return e && typeof e === 'object' && 'default' in e ? e.default : e; }

const path__default = /*#__PURE__*/_interopDefaultCompat(path);
const fs__default = /*#__PURE__*/_interopDefaultCompat(fs);

const VIRTUAL_ID = "virtual:blitz-router";
const RESOLVED_ID = "\0" + VIRTUAL_ID;
const PAGE_EXTS = [".tsx", ".jsx", ".ts", ".js"];
const SPECIAL_BASES = ["_app", "_error", "_404", "_loader"];
const NON_PAGE_RE = /(\.d\.[cm]?ts|\.(test|spec)\.(tsx|jsx|ts|js))$/;
function pageExt(name) {
  if (NON_PAGE_RE.test(name))
    return null;
  return PAGE_EXTS.find((e) => name.endsWith(e)) ?? null;
}
function BlitzComponent() {
  let appName = "";
  let namespace = "";
  let outDir = "";
  let projectRoot = "";
  let pagesDir = null;
  let isBuild = false;
  return {
    name: "blitz-component",
    config(config, { command }) {
      const root = config.root ?? process.cwd();
      namespace = path__default.basename(root);
      appName = path__default.basename(path__default.dirname(path__default.dirname(root)));
      outDir = config.build?.outDir ?? "dist";
      isBuild = command === "build";
      const patch = {};
      if (isBuild) {
        patch.base = `/apps/${appName}/@react/${namespace}/${outDir}/`;
        patch.build = {
          rollupOptions: {
            input: VIRTUAL_ID,
            output: {
              entryFileNames: (chunk) => chunk.facadeModuleId === RESOLVED_ID ? `assets/${namespace}-[hash].js` : "assets/[name]-[hash].js",
              chunkFileNames: "assets/[name]-[hash].js",
              assetFileNames: `assets/${namespace}-[hash][extname]`
            }
          }
        };
      }
      return patch;
    },
    configResolved(resolved) {
      projectRoot = resolved.root;
      outDir = resolved.build.outDir;
      for (const candidate of ["src/pages", "pages"]) {
        const full = path__default.join(projectRoot, candidate);
        if (fs__default.existsSync(full)) {
          pagesDir = full;
          break;
        }
      }
      if (!pagesDir) {
        throw new Error(
          "[blitz-component] no pages directory found (looked for src/pages and pages)"
        );
      }
      const req = node_module.createRequire(path__default.join(projectRoot, "package.json"));
      try {
        req.resolve("react-router-dom");
      } catch {
        throw new Error(
          "[blitz-component] react-router-dom is required but not installed. Run: npm install react-router-dom"
        );
      }
    },
    // Dev only: the generated router depends on which files exist in pages/
    // (and on special files directly in src/), so adding or removing one must
    // regenerate it. Edits to existing files are left to normal HMR.
    configureServer(server) {
      server.watcher.add(pagesDir);
      const isInside = (dir, file) => {
        const rel = path__default.relative(dir, file);
        return !!rel && rel !== ".." && !rel.startsWith(".." + path__default.sep) && !path__default.isAbsolute(rel);
      };
      const affectsRouter = (file) => {
        const ext = pageExt(path__default.basename(file));
        if (!ext)
          return false;
        if (isInside(pagesDir, file))
          return true;
        return path__default.dirname(file) === resolveSrcDir(projectRoot) && SPECIAL_BASES.includes(path__default.basename(file, ext));
      };
      const onAddOrUnlink = (file) => {
        if (!affectsRouter(file))
          return;
        const mod = server.moduleGraph.getModuleById(RESOLVED_ID);
        if (!mod)
          return;
        server.moduleGraph.invalidateModule(mod);
        server.ws.send({ type: "full-reload" });
      };
      server.watcher.on("add", onAddOrUnlink);
      server.watcher.on("unlink", onAddOrUnlink);
    },
    resolveId(id) {
      if (id === VIRTUAL_ID)
        return RESOLVED_ID;
      return null;
    },
    load(id) {
      if (id !== RESOLVED_ID)
        return null;
      const basename = isBuild ? `/${appName}/${namespace}` : null;
      return generateEntry(projectRoot, pagesDir, { basename });
    },
    // Dev only: there's no rollup entry resolution in dev, so we have to
    // inject the script tag ourselves. In build, Rollup handles it.
    transformIndexHtml: {
      order: "pre",
      handler(html, ctx) {
        if (ctx.server) {
          const tag = `<script type="module" src="/@id/__x00__${VIRTUAL_ID}"><\/script>`;
          if (html.includes("</body>")) {
            return html.replace("</body>", `${tag}
</body>`);
          }
          return html + tag;
        }
        return html;
      }
    },
    closeBundle() {
      if (!isBuild || !projectRoot)
        return;
      const assetsDir = path__default.join(projectRoot, outDir, "assets");
      const outputPath = path__default.join(projectRoot, "..", "..", `${namespace}.component.json`);
      const ownedPrefix = `apps/${appName}/@react/${namespace}`;
      let jsFiles = [];
      let cssFiles = [];
      if (fs__default.existsSync(assetsDir)) {
        const entries = fs__default.readdirSync(assetsDir);
        jsFiles = entries.filter((f) => f.endsWith(".js"));
        cssFiles = entries.filter((f) => f.endsWith(".css"));
      }
      const newJs = Object.fromEntries(jsFiles.map((f) => [`${ownedPrefix}/${outDir}/assets/${f}`, ""]));
      const newCss = Object.fromEntries(cssFiles.map((f) => [`${ownedPrefix}/${outDir}/assets/${f}`, ""]));
      let existing = {};
      if (fs__default.existsSync(outputPath)) {
        try {
          existing = JSON.parse(fs__default.readFileSync(outputPath, "utf-8"));
        } catch {
          console.warn(`[blitz-component] Could not parse existing JSON at ${outputPath} \u2014 overwriting.`);
        }
      }
      const stripOwned = (obj) => Object.fromEntries(
        Object.entries(obj ?? {}).filter(([k]) => !k.startsWith(ownedPrefix))
      );
      const component = {
        ...existing,
        javascriptsmodule: { ...stripOwned(existing.javascriptsmodule), ...newJs },
        css: { ...stripOwned(existing.css), ...newCss },
        view: {
          ...existing.view,
          html: existing.view?.html ?? '<div id="root"></div>'
        }
      };
      fs__default.writeFileSync(outputPath, JSON.stringify(component, null, 4), "utf-8");
      console.log(`
[blitz-component] Wrote component \u2192 ${outputPath}
`);
    }
  };
}
function generateEntry(projectRoot, pagesDir, { basename }) {
  const imports = [];
  let counter = 0;
  const idFor = (file) => {
    const id = `P${counter++}`;
    imports.push(`import ${id} from ${JSON.stringify(file)};`);
    return id;
  };
  const special = detectSpecial(projectRoot, pagesDir);
  const appId = special.app ? idFor(special.app) : null;
  const errorId = special.error ? idFor(special.error) : null;
  const notFoundId = special.notFound ? idFor(special.notFound) : null;
  const loaderImport = special.loader ? `import loader from ${JSON.stringify(special.loader)};` : null;
  const tree = buildTree(
    pagesDir,
    /* skipSpecial */
    true
  );
  const routes = renderRoot(tree, idFor, errorId, notFoundId);
  const head = [
    `import React from "react";`,
    `import { createRoot } from "react-dom/client";`,
    `import { createBrowserRouter, RouterProvider } from "react-router-dom";`,
    ...loaderImport ? [loaderImport] : [],
    ...imports
  ];
  const routerOpts = basename ? `, { basename: ${JSON.stringify(basename)} }` : "";
  const loaderLine = special.loader ? `const data = await loader();` : `const data = undefined;`;
  const routerEl = `React.createElement(RouterProvider, { router })`;
  const appEl = appId ? `React.createElement(${appId}, { data }, ${routerEl})` : `React.createElement(React.Fragment, null, ${routerEl})`;
  return `${head.join("\n")}

const router = createBrowserRouter(${routes}${routerOpts});

const container = document.getElementById("root");
if (!container) throw new Error("[blitz-router] #root not found");

(async () => {
	try {
		${loaderLine}
		createRoot(container).render(${appEl});
	} catch (err) {
		console.error("[blitz-router] failed to mount:", err);
		container.innerHTML = '<pre style="color:#b00;padding:1rem;white-space:pre-wrap;">' + (err && err.stack || String(err)) + '</pre>';
	}
})();`;
}
function resolveSrcDir(projectRoot) {
  return fs__default.existsSync(path__default.join(projectRoot, "src")) ? path__default.join(projectRoot, "src") : projectRoot;
}
function detectSpecial(projectRoot, pagesDir) {
  const srcDir = resolveSrcDir(projectRoot);
  const findIn = (dir, base) => {
    for (const ext of PAGE_EXTS) {
      const full = path__default.join(dir, base + ext);
      if (fs__default.existsSync(full))
        return full;
    }
    return null;
  };
  const findEither = (base) => findIn(pagesDir, base) ?? findIn(srcDir, base);
  return {
    app: findEither("_app"),
    error: findEither("_error"),
    notFound: findEither("_404"),
    loader: findEither("_loader")
  };
}
function buildTree(dir, skipSpecial = false) {
  const entries = fs__default.readdirSync(dir, { withFileTypes: true }).sort((a, b) => cmp(a.name, b.name));
  const node = { layout: null, index: null, pages: [], children: [] };
  for (const entry of entries) {
    const full = path__default.join(dir, entry.name);
    if (entry.isDirectory()) {
      const child = buildTree(full);
      child.segment = toSegment(entry.name);
      child.name = entry.name;
      node.children.push(child);
      continue;
    }
    const ext = pageExt(entry.name);
    if (!ext)
      continue;
    const base = entry.name.slice(0, -ext.length);
    if (skipSpecial && SPECIAL_BASES.includes(base))
      continue;
    if (base === "layout")
      node.layout = full;
    else if (base === "index")
      node.index = full;
    else
      node.pages.push({ segment: toSegment(base), file: full, name: entry.name });
  }
  return node;
}
function cmp(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}
function segmentRank(segment) {
  if (segment === "*")
    return 2;
  return segment.startsWith(":") ? 1 : 0;
}
function sortedEntries(node) {
  const items = [
    ...node.pages.map((page) => ({ kind: 0, segment: page.segment, name: page.name, page })),
    ...node.children.map((child) => ({ kind: 1, segment: child.segment, name: child.name, child }))
  ];
  return items.sort((a, b) => segmentRank(a.segment) - segmentRank(b.segment) || cmp(a.segment, b.segment) || a.kind - b.kind || cmp(a.name, b.name));
}
function toSegment(name) {
  const catchAll = name.match(/^\[\.\.\.(.+)\]$/);
  if (catchAll)
    return "*";
  const dynamic = name.match(/^\[(.+)\]$/);
  if (dynamic)
    return ":" + dynamic[1];
  return name;
}
function renderRoot(tree, idFor, errorId, notFoundId) {
  const children = renderChildren(tree, idFor, "");
  if (notFoundId)
    children.push(`{ path: "*", element: React.createElement(${notFoundId}) }`);
  if (tree.layout) {
    const layoutId = idFor(tree.layout);
    return `[
	{
		path: "/",
		element: React.createElement(${layoutId}),
		${errorId ? `errorElement: React.createElement(${errorId}),` : ""}
		children: ${arr(children, 2)}
	}
]`;
  }
  if (errorId) {
    return `[
	{
		errorElement: React.createElement(${errorId}),
		children: ${arr(children, 2)}
	}
]`;
  }
  return arr(children, 1);
}
function renderChildren(node, idFor, pathPrefix) {
  const out = [];
  if (node.index) {
    const el = idFor(node.index);
    out.push(pathPrefix ? `{ path: ${JSON.stringify(pathPrefix)}, element: React.createElement(${el}) }` : `{ index: true, element: React.createElement(${el}) }`);
  }
  for (const { page, child } of sortedEntries(node)) {
    if (page) {
      const el = idFor(page.file);
      const p = pathPrefix ? `${pathPrefix}/${page.segment}` : page.segment;
      out.push(`{ path: ${JSON.stringify(p)}, element: React.createElement(${el}) }`);
      continue;
    }
    const childPath = pathPrefix ? `${pathPrefix}/${child.segment}` : child.segment;
    if (child.layout) {
      const layoutId = idFor(child.layout);
      const grandkids = renderChildren(child, idFor, "");
      out.push(`{
			path: ${JSON.stringify(childPath)},
			element: React.createElement(${layoutId}),
			children: ${arr(grandkids, 3)}
		}`);
    } else {
      out.push(...renderChildren(child, idFor, childPath));
    }
  }
  return out;
}
function arr(items, indent) {
  if (items.length === 0)
    return "[]";
  const pad = "	".repeat(indent);
  return `[
${items.map((i) => pad + "	" + i).join(",\n")}
${pad}]`;
}

module.exports = BlitzComponent;
