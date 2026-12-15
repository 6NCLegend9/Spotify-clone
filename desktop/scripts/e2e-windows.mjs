// End-to-end check of the Windows app against the website built from this commit.
// Needs `npm run build` (DISABLE_PWA=1) at the root and `npm --prefix desktop ci` first.
// Starts `next start` on 127.0.0.1:3003 with test-only secrets and no database, runs the real
// desktop main process through e2e/app.mjs, and always stops both. Usage: node desktop/scripts/e2e-windows.mjs
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sleep, waitFor } from "./e2e/helpers.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const output = path.join(root, "artifacts", "desktop-e2e");
const origin = "http://127.0.0.1:3003";
const OVERALL_TIMEOUT_MS = 8 * 60_000;
fs.mkdirSync(output, { recursive: true });

function stop(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  else child.kill("SIGKILL");
}

let server;
let electron;
let code = 1;
const overall = setTimeout(() => {
  console.error(`FAIL: the end-to-end run passed ${OVERALL_TIMEOUT_MS} ms; stopping Electron and the site.`);
  stop(electron);
  stop(server);
}, OVERALL_TIMEOUT_MS);
try {
  if (!fs.existsSync(path.join(root, ".next", "BUILD_ID"))) throw new Error("Build the site first: DISABLE_PWA=1 npm run build");
  const serverLog = fs.openSync(path.join(output, "web-server.log"), "w");
  server = spawn(process.execPath, [path.join(root, "node_modules", "next", "dist", "bin", "next"), "start", "--hostname", "127.0.0.1", "--port", "3003"], {
    cwd: root,
    // Test-only values, like docs/qa/android/run-emulator.sh: no database, no accounts, no real secrets.
    env: { ...process.env, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1", NEXTAUTH_URL: origin, NEXTAUTH_SECRET: "isolated-desktop-e2e-secret", JWT_SECRET: "isolated-desktop-e2e-secret" },
    stdio: ["ignore", serverLog, serverLog],
    windowsHide: true,
  });
  await waitFor("the site on 127.0.0.1:3003", async () => (
    (await fetch(`${origin}/api/desktop/policy`, { signal: AbortSignal.timeout(5_000) })).ok
  ), {
    timeout: 90_000,
    interval: 1_000,
    abortIf: () => (server.exitCode !== null || server.signalCode !== null
      ? `next start exited with ${server.exitCode ?? server.signalCode}; see web-server.log` : ""),
  });

  // In plain Node the electron package exports the path of its binary.
  const electronPath = createRequire(path.join(root, "desktop", "package.json"))("electron");
  const env = {
    ...process.env,
    HEYKASA_DESKTOP_URL: origin,
    HEYKASA_E2E_USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), "heykasa-e2e-")),
    HEYKASA_E2E_ARTIFACTS: output,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  electron = spawn(electronPath, [path.join(root, "desktop", "scripts", "e2e", "app.mjs")], { cwd: root, env, stdio: "inherit" });
  code = await new Promise((resolve) => {
    electron.once("exit", (exitCode) => resolve(exitCode ?? 1));
    electron.once("error", (error) => { console.error(error); resolve(1); });
  });
} catch (error) {
  console.error(`FAIL: ${error.stack || error.message}`);
  code = 1;
} finally {
  clearTimeout(overall);
  stop(electron);
  stop(server);
  await sleep(500);
}
process.exit(code);
