// Real src/ modules in a blank Chromium page, without a Next build. TypeScript (a devDependency)
// transpiles src/ files; node_modules CommonJS files (react, react-dom, ...) load unchanged, so the
// harness runs with whatever React the checkout has. `stubs` (spec -> CommonJS source run in the page,
// which may require() real src modules) stand in for Next, Redux and network-bound modules.
// Same idea as scripts/check-settings-scope-browser.cjs, generalised so React need not ship a UMD build.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "../..");
const ts = require(path.join(root, "node_modules/typescript"));

const REQUIRE = /\brequire\(["']([^"']+)["']\)/g;
const EXTENSIONS = ["", ".js", ".jsx", ".mjs", ".ts", ".tsx", "/index.js", "/index.jsx"];
const transpile = (code) => ts.transpileModule(code, { compilerOptions: {
  module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true, allowJs: true,
} }).outputText;
const cssModule = 'module.exports = { __esModule: true, default: new Proxy({}, { get: (_, name) => typeof name === "string" ? name : undefined }) };';

// Returns { modules, entries }: every module the entries reach, keyed by a stable id, with its resolved dependencies.
function bundle(entryFiles, stubs = {}) {
  const modules = {};
  const add = (key, code, from) => {
    if (modules[key]) return key;
    const dependencies = {};
    modules[key] = { code, dependencies };
    for (const [, spec] of code.matchAll(REQUIRE)) dependencies[spec] = resolve(spec, from);
    return key;
  };
  const resolve = (spec, from) => {
    if (Object.hasOwn(stubs, spec)) return add(`stub:${spec}`, transpile(stubs[spec]), path.join(root, "src/stub.js"));
    if (spec.startsWith("@/") || spec.startsWith(".")) {
      const base = spec.startsWith("@/") ? path.join(root, "src", spec.slice(2)) : path.resolve(path.dirname(from), spec);
      // A stub named "@/utils/x" also replaces "./x" imports of the same file.
      const alias = `@/${path.relative(path.join(root, "src"), base).replaceAll(path.sep, "/").replace(/\.(?:js|jsx|mjs|ts|tsx)$/, "")}`;
      if (Object.hasOwn(stubs, alias)) return resolve(alias, from);
      if (base.endsWith(".css")) return add(`css:${path.relative(root, base)}`, cssModule, base);
      const file = EXTENSIONS.map((extension) => base + extension).find((value) => fs.existsSync(value) && fs.statSync(value).isFile());
      assert(file, `Cannot resolve ${spec} from ${path.relative(root, from)}`);
      const key = path.relative(root, file).replaceAll(path.sep, "/");
      if (modules[key]) return key;
      const source = fs.readFileSync(file, "utf8");
      return add(key, file.includes(`${path.sep}node_modules${path.sep}`) ? source : transpile(source), file);
    }
    let file;
    try { file = require.resolve(spec, { paths: [path.dirname(from), root] }); } catch {
      // Packages mention optional modules they never load; src/ code must get every import it names.
      assert(from.includes(`${path.sep}node_modules${path.sep}`), `Unstubbed package ${spec} (from ${path.relative(root, from)}) is not installed`);
      return add(`missing:${spec}`, `throw new Error(${JSON.stringify(`${spec} is not installed`)});`, from);
    }
    const key = `npm:${path.relative(root, fs.realpathSync(file)).replaceAll(path.sep, "/")}`;
    if (modules[key]) return key;
    return add(key, fs.readFileSync(file, "utf8"), file);
  };
  const entries = entryFiles.map((file) => resolve(file.startsWith("@/") ? file : `./${path.relative(root, path.resolve(root, file))}`, path.join(root, "index.js")));
  return { modules, entries };
}

// Loads the bundle into `page` and returns after window.qaRequire exists. Call once per document.
async function load(page, { modules }) {
  await page.evaluate((modules) => {
    window.process = { env: { NODE_ENV: "development" } };
    const cache = {};
    window.qaRequire = function load(key) {
      if (cache[key]) return cache[key].exports;
      const source = modules[key];
      if (!source) throw new Error(`Unknown module ${key}`);
      const module = { exports: {} };
      cache[key] = module;
      new Function("module", "exports", "require", "process", source.code)(module, module.exports, (spec) => load(source.dependencies[spec]), window.process);
      return module.exports;
    };
  }, modules);
}

// A blank page at `url`; files under public/ are served, everything else is aborted unless `routes` answers it.
async function open(context, url, routes = async () => false) {
  await context.route("**/*", async (route) => {
    const request = route.request();
    if (request.url() === url) return route.fulfill({ contentType: "text/html", body: '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><body style="margin:0;background:#0b1320;color:#fff;font-family:Arial,sans-serif"><div id="root"></div></body>' });
    if (await routes(route)) return undefined;
    // Same-origin static files (icons, fonts) come from public/ as the real site serves them.
    const target = new URL(request.url()), file = path.join(root, "public", decodeURIComponent(target.pathname));
    if (target.origin === new URL(url).origin && file.startsWith(path.join(root, "public") + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) return route.fulfill({ path: file });
    return route.abort();
  });
}

// Collects uncaught exceptions and console errors: a click whose handler throws must fail the test.
function watchErrors(page, errors) {
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => { if (message.type() === "error") errors.push(`console: ${message.text()}`); });
}

// Minimal react-redux over one global store (window.qaStore), and a lucide-react whose every icon is an <svg>.
const reactReduxStub = `
const React = require("react");
const subscribe = (listener) => window.qaStore.subscribe(listener);
exports.useStore = () => window.qaStore;
exports.useDispatch = () => window.qaStore.dispatch;
exports.useSelector = (pick) => React.useSyncExternalStore(subscribe, () => pick(window.qaStore.getState()));`;
const lucideStub = `
const React = require("react");
module.exports = new Proxy({ __esModule: true }, { get: (target, name) => name in target ? target[name] : (props) => React.createElement("svg", { "data-icon": String(name), width: 16, height: 16, "aria-hidden": props?.["aria-hidden"] ?? true, className: props?.className }) });`;
const nextLinkStub = `
const React = require("react");
exports.__esModule = true;
exports.default = ({ href, prefetch, scroll, replace, ...props }) => React.createElement("a", { ...props, href: typeof href === "string" ? href : String(href?.pathname || "") });`;
// Tiny Redux store; with @reduxjs/toolkit installed (CI) the real slices' createSlice is used instead of this one.
const storeSource = `
exports.createStore = (reducer) => {
  let state = reducer(undefined, { type: "@@qa/init" });
  const listeners = new Set();
  const store = {
    getState: () => state,
    subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    // Thunks run like redux-thunk's, so services that return (dispatch, getState) => ... work.
    dispatch: (action) => {
      if (typeof action === "function") return action(store.dispatch, store.getState);
      state = reducer(state, action); listeners.forEach((listener) => listener()); return action;
    },
  };
  return store;
};
exports.combine = (reducers) => (state = {}, action) => Object.fromEntries(Object.entries(reducers).map(([key, reducer]) => [key, reducer(state[key], action)]));`;
// createSlice for shallow reducers (state.key = value), used only where @reduxjs/toolkit is not installed.
const toolkitLite = `
exports.createSlice = ({ name, initialState, reducers }) => {
  const actions = {};
  for (const type of Object.keys(reducers)) { const creator = (payload) => ({ type: name + "/" + type, payload }); creator.type = name + "/" + type; actions[type] = creator; }
  const reducer = (state = initialState, action) => {
    const key = action.type.startsWith(name + "/") ? action.type.slice(name.length + 1) : "";
    if (!reducers[key]) return state;
    const draft = { ...state };
    const result = reducers[key](draft, action);
    return result === undefined ? draft : result;
  };
  return { name, actions, reducer };
};`;
let toolkitInstalled = true;
try { require.resolve("@reduxjs/toolkit", { paths: [root] }); } catch { toolkitInstalled = false; }

module.exports = {
  root, bundle, load, open, watchErrors, toolkitInstalled,
  stubs: { reactRedux: reactReduxStub, lucide: lucideStub, nextLink: nextLinkStub, store: storeSource, toolkitLite },
  browserOptions: () => ({ headless: true, ...(process.env.HAYKASA_BROWSER_EXECUTABLE ? { executablePath: process.env.HAYKASA_BROWSER_EXECUTABLE } : {}) }),
};
