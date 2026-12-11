const { app, BrowserWindow, dialog, shell, ipcMain, Tray, Menu, nativeImage, Notification } = require("electron");
const { autoUpdater } = require("electron-updater");
const { spawn } = require("node:child_process");
const path = require("node:path");
const fs = require("node:fs");
const http = require("node:http");

let agent = null;
let windowRef = null;
let tray = null;
let updateCheckStarted = false;
let trayNoticeShown = false;
let updaterState = { status: "idle", version: app.getVersion(), message: "Обновления ещё не проверялись", progress: 0 };
autoUpdater.autoDownload = true;
autoUpdater.autoInstallOnAppQuit = true;
autoUpdater.allowDowngrade = false;
const PORT = Number(process.env.QUN_NODE_PORT || 8787);
const HOST = "127.0.0.1";

// Launched by the OS autostart entry with --hidden: start straight to the tray.
const LAUNCHED_HIDDEN = process.argv.includes("--hidden");
const SETTINGS_FILE = path.join(app.getPath("userData"), "qun-node-settings.json");

function loadSettings() {
  try {
    const parsed = JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf8"));
    return {
      autostart: parsed.autostart !== false,      // default: on
      startHidden: parsed.startHidden !== false    // default: on (background node)
    };
  } catch {
    return { autostart: true, startHidden: true };
  }
}
function saveSettings(settings) {
  try {
    fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true });
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2) + "\n", { mode: 0o600 });
  } catch (error) {
    console.error("[QUN Node] Не удалось сохранить настройки:", error.message);
  }
}
let settings = loadSettings();

// The node is a login item (autostart). It opens hidden so the owner never
// sees a window steal focus, but the tray icon is ALWAYS visible — the owner
// can see it is running and stop it at any time. This is an opt-in background
// service, never a hidden/stealth process.
function applyAutostart() {
  if (!app.isPackaged) return; // login items only make sense for an installed build
  app.setLoginItemSettings({
    openAtLogin: settings.autostart,
    openAsHidden: settings.startHidden,
    args: settings.startHidden ? ["--hidden"] : []
  });
}

function getNodeRoot() {
  if (app.isPackaged) return path.join(process.resourcesPath, "qun-node");
  return path.resolve(__dirname, "..");
}
function startAgent() {
  const root = getNodeRoot();
  const serverPath = path.join(root, "src", "server.js");
  const env = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: "1",
    QUN_NODE_HOST: HOST,
    QUN_NODE_PORT: String(PORT),
    QUN_NODE_DATA_DIR: path.join(app.getPath("userData"), "node-data"),
    QUN_NODE_PEERS: process.env.QUN_NODE_PEERS || ""
  };
  agent = spawn(process.execPath, [serverPath], {
    cwd: root, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true
  });
  agent.stdout.on("data", data => console.log("[QUN Node]", String(data).trim()));
  agent.stderr.on("data", data => console.error("[QUN Node]", String(data).trim()));
  agent.on("exit", code => {
    agent = null;
    if (!app.isQuitting && windowRef && !windowRef.isDestroyed()) {
      dialog.showMessageBox(windowRef, {
        type: "warning",
        title: "QUN Node остановлен",
        message: "Агент QUN Node завершил работу.",
        detail: "Код завершения: " + code + ". Перезапустите приложение, чтобы запустить узел снова."
      });
    }
  });
}

// --- local control API (tray pause/resume of the compute contribution) ---
function localRequest(method, pathName) {
  return new Promise(resolve => {
    const req = http.request({ host: HOST, port: PORT, path: pathName, method, timeout: 4000 }, res => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", c => { body += c; });
      res.on("end", () => { try { resolve(JSON.parse(body)); } catch { resolve(null); } });
    });
    req.on("error", () => resolve(null));
    req.on("timeout", () => { req.destroy(); resolve(null); });
    req.end();
  });
}

function waitForDashboard(attempt = 0) {
  return new Promise(resolve => {
    const req = http.get({ host: HOST, port: PORT, path: "/health", timeout: 700 }, res => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", chunk => { body += chunk; });
      res.on("end", () => {
        try {
          const status = JSON.parse(body);
          resolve(res.statusCode === 200 && status.service === "qun-node");
        } catch {
          resolve(false);
        }
      });
    });
    req.on("error", () => {
      if (attempt >= 40) return resolve(false);
      setTimeout(() => resolve(waitForDashboard(attempt + 1)), 250);
    });
    req.on("timeout", () => req.destroy());
  });
}

// Icons are not committed as binaries; generate them from the committed
// make-icons.cjs script if they are missing (dev run). Packaged builds
// generate them at build time via the dist:win script.
function ensureIcons() {
  const trayPng = path.join(__dirname, "assets", "tray.png");
  if (fs.existsSync(trayPng)) return;
  try { require("./assets/make-icons.cjs"); }
  catch (error) { console.error("[QUN Node] Не удалось сгенерировать иконки:", error.message); }
}

function trayIcon() {
  const file = path.join(__dirname, "assets", "tray.png");
  const img = nativeImage.createFromPath(file);
  if (!img.isEmpty()) return img;
  // Fallback 1px icon so the tray never fails to construct.
  return nativeImage.createFromDataURL(
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M8AAAMCAQBXYvGZAAAAAElFTkSuQmCC"
  );
}

async function buildTrayMenu() {
  const compute = (await localRequest("GET", "/compute/status")) || {};
  const computeRunning = Boolean(compute.running);
  return Menu.buildFromTemplate([
    { label: "QUN Node", enabled: false },
    { type: "separator" },
    { label: "Открыть панель", click: () => showWindow() },
    {
      label: computeRunning ? "Приостановить вклад вычислений" : "Разрешить вклад вычислений",
      click: async () => {
        await localRequest("POST", computeRunning ? "/compute/stop" : "/compute/start");
        await refreshTrayMenu();
      }
    },
    { type: "separator" },
    {
      label: "Запускать при входе в систему",
      type: "checkbox",
      checked: settings.autostart,
      click: menuItem => {
        settings.autostart = menuItem.checked;
        saveSettings(settings);
        applyAutostart();
      }
    },
    {
      label: "Запускать свёрнутым в трей",
      type: "checkbox",
      checked: settings.startHidden,
      click: menuItem => {
        settings.startHidden = menuItem.checked;
        saveSettings(settings);
        applyAutostart();
      }
    },
    { type: "separator" },
    {
      label: "Выйти (остановить узел)",
      click: () => { app.isQuitting = true; app.quit(); }
    }
  ]);
}
async function refreshTrayMenu() {
  if (tray && !tray.isDestroyed()) tray.setContextMenu(await buildTrayMenu());
}
async function createTray() {
  if (tray) return;
  tray = new Tray(trayIcon());
  tray.setToolTip("QUN Node — распределённое хранилище и вычисления");
  tray.on("double-click", () => showWindow());
  await refreshTrayMenu();
}

function showWindow() {
  if (!windowRef || windowRef.isDestroyed()) { void createWindow(true); return; }
  if (windowRef.isMinimized()) windowRef.restore();
  windowRef.show();
  windowRef.focus();
}

function setupAutoUpdates() {
  if (!app.isPackaged || updateCheckStarted) return;
  updateCheckStarted = true;
  autoUpdater.on("checking-for-update", () => {
    updaterState = { ...updaterState, status: "checking", message: "Проверяем наличие обновлений…" };
    notifyUpdater();
  });
  autoUpdater.on("update-available", info => { console.log("[QUN updater] Update available:", info.version); });
  autoUpdater.on("update-not-available", info => {
    updaterState = { status: "current", version: info.version, message: "Установлена последняя версия (" + info.version + ").", progress: 0 };
    notifyUpdater();
  });
  autoUpdater.on("download-progress", progress => {
    updaterState = { status: "downloading", version: updaterState.version, message: "Загрузка обновления… " + Math.round(progress.percent) + "%", progress: Math.round(progress.percent) };
    notifyUpdater();
  });
  autoUpdater.on("update-downloaded", info => {
    updaterState = { status: "downloaded", version: info.version, message: "Обновление " + info.version + " скачано. Нажмите «Перезапустить и установить».", progress: 100 };
    notifyUpdater();
  });
  autoUpdater.on("error", error => {
    updaterState = { status: "error", version: app.getVersion(), message: "Ошибка обновления: " + error.message, progress: 0 };
    notifyUpdater();
  });
  setTimeout(() => autoUpdater.checkForUpdates().catch(error => console.error("[QUN updater]", error.message)), 12000);
  setInterval(() => autoUpdater.checkForUpdates().catch(error => console.error("[QUN updater]", error.message)), 6 * 60 * 60 * 1000);
}
function notifyUpdater() {
  if (windowRef && !windowRef.isDestroyed()) windowRef.webContents.send("qun-updater:state", updaterState);
}
ipcMain.handle("qun-updater:get-state", () => updaterState);
ipcMain.handle("qun-updater:check", async () => {
  if (!app.isPackaged) {
    updaterState = { status: "development", version: app.getVersion(), message: "Проверка обновлений доступна только в установленной версии.", progress: 0 };
    notifyUpdater();
    return updaterState;
  }
  updaterState = { status: "checking", version: app.getVersion(), message: "Проверяем наличие обновлений…", progress: 0 };
  notifyUpdater();
  try { await autoUpdater.checkForUpdates(); }
  catch (error) {
    updaterState = { status: "error", version: app.getVersion(), message: "Не удалось проверить обновления: " + error.message, progress: 0 };
    notifyUpdater();
  }
  return updaterState;
});
ipcMain.handle("qun-updater:install", () => {
  if (updaterState.status !== "downloaded") return { ...updaterState, message: "Обновление ещё не скачано." };
  setImmediate(() => autoUpdater.quitAndInstall());
  return { ...updaterState, message: "Перезапускаем приложение для установки обновления…" };
});

async function createWindow(forceShow = false) {
  const show = forceShow || !(settings.startHidden || LAUNCHED_HIDDEN);
  windowRef = new BrowserWindow({
    width: 1180, height: 820, minWidth: 760, minHeight: 620,
    title: "QUN Node", backgroundColor: "#08121f", show,
    icon: path.join(__dirname, "assets", "icon.png"),
    webPreferences: { preload: path.join(__dirname, "preload.cjs"), nodeIntegration: false, contextIsolation: true, sandbox: true }
  });

  // Closing the window keeps the node running in the tray; it does not quit.
  windowRef.on("close", event => {
    if (app.isQuitting) return;
    event.preventDefault();
    windowRef.hide();
    if (!trayNoticeShown) {
      trayNoticeShown = true;
      if (Notification.isSupported()) {
        new Notification({
          title: "QUN Node продолжает работать",
          body: "Узел свёрнут в трей и продолжает отдавать ресурсы. Чтобы полностью остановить — «Выйти» из меню трея.",
          icon: path.join(__dirname, "assets", "icon.png")
        }).show();
      }
    }
    void refreshTrayMenu();
  });

  const ready = await waitForDashboard();
  if (!ready) {
    await dialog.showMessageBox(windowRef, {
      type: "error", title: "QUN Node не запустился",
      message: "Не удалось запустить локальный агент.",
      detail: "Проверьте журналы приложения или обратитесь в поддержку."
    });
    app.isQuitting = true; app.quit(); return;
  }
  await windowRef.loadURL("http://" + HOST + ":" + PORT + "/");
  setupAutoUpdates();
  windowRef.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://github.com/Serega40in/QUN/")) shell.openExternal(url);
    return { action: "deny" };
  });
}

// Single instance: the autostart launch must not spawn a second node.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => showWindow());
  app.whenReady().then(async () => {
    applyAutostart();
    ensureIcons();
    startAgent();
    await createTray();
    await createWindow();
    // Keep the tray compute label in sync.
    setInterval(() => { void refreshTrayMenu(); }, 15000).unref();
    app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(true); });
  });
}

app.on("before-quit", () => {
  app.isQuitting = true;
  if (agent && !agent.killed) agent.kill();
});
// Staying resident in the tray: do not quit when the window is closed.
app.on("window-all-closed", () => {});
