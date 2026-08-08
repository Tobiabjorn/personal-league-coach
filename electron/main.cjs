// Desktop shell: boots the Express server as a child process, waits for it to
// answer, then opens the dashboard in a real app window. Closing the window
// stops the server, so there's nothing to start or clean up by hand.
const { app, BrowserWindow, shell, dialog, Menu } = require("electron");
const { spawn } = require("node:child_process");
const path = require("node:path");
const http = require("node:http");

const ROOT = path.join(__dirname, "..");
const PORT = Number(process.env.PORT) || 3131;
const URL = `http://localhost:${PORT}`;

let serverProcess = null;
let win = null;
let serverLog = "";

function ping() {
  return new Promise((resolve) => {
    const req = http.get(`${URL}/api/config`, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on("error", () => resolve(false));
    req.setTimeout(1500, () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function waitForServer(timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await ping()) return true;
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
}

async function startServer() {
  // If a server is already running (e.g. started from a terminal), reuse it
  // rather than fighting over the port.
  if (await ping()) return "reused";

  serverProcess = spawn(process.execPath, [path.join(ROOT, "server.js")], {
    cwd: ROOT,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const capture = (chunk) => {
    serverLog = (serverLog + chunk.toString()).slice(-4000);
  };
  serverProcess.stdout.on("data", capture);
  serverProcess.stderr.on("data", capture);

  return (await waitForServer()) ? "started" : "failed";
}

function createWindow() {
  win = new BrowserWindow({
    width: 1420,
    height: 940,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: "#0e1116",
    autoHideMenuBar: true,
    title: "LoL Coach",
    icon: path.join(ROOT, "build", "icon.ico"),
    webPreferences: { nodeIntegration: false, contextIsolation: true },
  });

  win.loadURL(URL);
  win.once("ready-to-show", () => win.show());

  // External links (Riot dev portal, GitHub) open in the real browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith(URL)) {
      event.preventDefault();
      shell.openExternal(url);
    }
  });
}

app.whenReady().then(async () => {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: "LoL Coach",
        submenu: [
          { role: "reload" },
          { role: "forceReload" },
          { role: "toggleDevTools" },
          { type: "separator" },
          { role: "quit" },
        ],
      },
    ])
  );

  const result = await startServer();
  if (result === "failed") {
    dialog.showErrorBox(
      "LoL Coach couldn't start",
      `The server didn't come up on port ${PORT}.\n\nMost likely the Riot API key in .env is missing or expired.\n\nServer output:\n${serverLog || "(none)"}`
    );
    app.quit();
    return;
  }
  createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

function stopServer() {
  if (serverProcess && !serverProcess.killed) {
    serverProcess.kill();
    serverProcess = null;
  }
}

app.on("window-all-closed", () => {
  stopServer();
  app.quit();
});
app.on("before-quit", stopServer);
process.on("exit", stopServer);
