// Loaded before ../../src/main.mjs by app.mjs. It only records what the real app does: the
// main-process playback state after each report, the tray tooltip and menu, the thumbar buttons and
// the media-key callbacks, so the test can press the same handlers the user would.
// It also keeps the run on this runner: no real browser opens and no modal dialog blocks.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { app, BrowserWindow, dialog, globalShortcut, ipcMain, shell, Tray } from "electron";

export const role = process.env.HEYKASA_E2E_ROLE === "second" ? "second" : "first";
const userData = process.env.HEYKASA_E2E_USER_DATA || fs.mkdtempSync(path.join(os.tmpdir(), "heykasa-e2e-"));
fs.mkdirSync(userData, { recursive: true });
// Same folder for the second instance, so the single-instance lock is the one the first holds.
app.setPath("userData", userData);

export const probe = {
  userData,
  reports: [],
  tooltip: "",
  trayMenu: null,
  thumbar: null,
  shortcuts: new Map(),
  // accelerator -> what globalShortcut.register() returned (false: another app holds the key).
  registered: new Map(),
  external: [],
  errorBoxes: [],
  mainErrors: [],
  windows: [],
};

if (role === "first") {
  process.on("uncaughtException", (error) => probe.mainErrors.push(`uncaughtException: ${error?.stack || error}`));
  process.on("unhandledRejection", (reason) => probe.mainErrors.push(`unhandledRejection: ${reason?.stack || reason}`));

  // The report handler only acknowledges (returns true), so after each report read the main
  // process's sanitized state through its own heykasa:mini:state handler, with the same trusted event.
  const handle = ipcMain.handle.bind(ipcMain);
  let readState = null;
  ipcMain.handle = (channel, listener) => {
    if (channel === "heykasa:mini:state") readState = listener;
    return handle(channel, channel !== "heykasa:playback:report" ? listener : async (event, ...args) => {
      const result = await listener(event, ...args);
      probe.reports.push({ at: Date.now(), result, state: readState ? await readState(event) : null });
      return result;
    });
  };

  const setToolTip = Tray.prototype.setToolTip;
  Tray.prototype.setToolTip = function recordToolTip(text) {
    probe.tooltip = text;
    return setToolTip.call(this, text);
  };
  const setContextMenu = Tray.prototype.setContextMenu;
  Tray.prototype.setContextMenu = function recordContextMenu(menu) {
    probe.trayMenu = menu;
    return setContextMenu.call(this, menu);
  };
  const setThumbarButtons = BrowserWindow.prototype.setThumbarButtons;
  BrowserWindow.prototype.setThumbarButtons = function recordThumbar(buttons) {
    probe.thumbar = buttons;
    return setThumbarButtons.call(this, buttons);
  };
  const register = globalShortcut.register.bind(globalShortcut);
  globalShortcut.register = (accelerator, callback) => {
    probe.shortcuts.set(accelerator, callback);
    const result = register(accelerator, callback);
    probe.registered.set(accelerator, result);
    return result;
  };

  shell.openExternal = async (url) => { probe.external.push(String(url)); };
  dialog.showErrorBox = (title, content) => { probe.errorBoxes.push(`${title}: ${content}`); };
  app.on("browser-window-created", (_event, window) => probe.windows.push(window));
}
