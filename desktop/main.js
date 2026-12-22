const { app, BrowserWindow, Menu, dialog, shell, clipboard } = require("electron");
const path = require("path");
const fs = require("fs");
const os = require("os");
const net = require("net");
const http = require("http");
const { spawn, execFileSync } = require("child_process");
const { createUpdater, RELEASES_URL } = require("./updater");

let mainWindow = null;
let splashWindow = null;
let backendProc = null;
let updater = null;
let activePort = 18765;
let activeDataDir = "";

// Ensure WebAudio / media playback in the desktop editor never gets suspended by Chromium autoplay policy
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");

function findFreePort(startPort) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.on("error", () => resolve(findFreePort(startPort + 1)));
    server.listen(startPort, "0.0.0.0", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function getLanAddresses() {
  const ifaces = os.networkInterfaces();
  const ips = [];
  for (const [name, entries] of Object.entries(ifaces)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.family === "IPv4" && !info.internal && !info.address.startsWith("169.254.")) {
        ips.push({ name, address: info.address });
      }
    }
  }
  return ips;
}

function resolveResourcePaths() {
  if (app.isPackaged) {
    const resRoot = process.resourcesPath;
    return {
      backendExe: path.join(resRoot, "backend", "scorecut-backend.exe"),
      frontendDist: path.join(resRoot, "frontend_dist"),
      ffmpegExe: path.join(resRoot, "bin", "ffmpeg.exe"),
      dataDir: path.join(app.getPath("userData"), "data"),
      isDev: false,
    };
  }
  // Dev mode fallback inside repo
  const repoRoot = path.resolve(__dirname, "..");
  return {
    backendExe: path.join(__dirname, "resources", "backend", "scorecut-backend.exe"),
    frontendDist: path.join(repoRoot, "frontend", "dist"),
    ffmpegExe: path.join(__dirname, "resources", "bin", "ffmpeg.exe"),
    dataDir: path.join(repoRoot, "backend", "data"),
    isDev: true,
  };
}

function waitForHealth(port, timeoutMs = 35000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const req = http.get(`http://127.0.0.1:${port}/api/health`, (res) => {
        if (res.statusCode === 200) {
          res.resume();
          resolve();
          return;
        }
        res.resume();
        retry();
      });
      req.on("error", retry);
      req.setTimeout(1200, () => {
        req.destroy();
        retry();
      });
    };

    const retry = () => {
      if (backendProc && backendProc.exitCode !== null) {
        reject(new Error(`本地后端服务意外退出 (code=${backendProc.exitCode})`));
        return;
      }
      if (Date.now() - start >= timeoutMs) {
        reject(new Error("等待本地后端服务启动超时"));
        return;
      }
      setTimeout(attempt, 250);
    };

    attempt();
  });
}

function killBackend() {
  if (!backendProc) return;
  const pid = backendProc.pid;
  backendProc = null;
  if (!pid) return;
  try {
    if (process.platform === "win32") {
      execFileSync("taskkill", ["/pid", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
    } else {
      process.kill(pid, "SIGTERM");
    }
  } catch {
    // Process may already have exited
  }
}

function startBackend(port, paths) {
  fs.mkdirSync(paths.dataDir, { recursive: true });
  activeDataDir = paths.dataDir;

  const env = {
    ...process.env,
    SCORECUT_HOST: "0.0.0.0",
    SCORECUT_PORT: String(port),
    SCORECUT_DATA_DIR: paths.dataDir,
    SCORECUT_FRONTEND_DIR: paths.frontendDist,
  };
  if (fs.existsSync(paths.ffmpegExe)) {
    env.SCORECUT_FFMPEG_PATH = paths.ffmpegExe;
  }

  if (fs.existsSync(paths.backendExe)) {
    backendProc = spawn(paths.backendExe, [], {
      cwd: path.dirname(paths.backendExe),
      env,
      stdio: "ignore",
      windowsHide: true,
    });
  } else {
    // Fallback to uv in dev mode if exe not built yet
    const repoBackend = path.resolve(__dirname, "..", "backend");
    backendProc = spawn(
      "uv",
      ["run", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", String(port)],
      {
        cwd: repoBackend,
        env,
        stdio: "ignore",
        windowsHide: true,
      }
    );
  }
}

function buildAppMenu() {
  const lanList = getLanAddresses();
  const primaryLan = lanList.find((x) => /wlan|wi-fi|ethernet|以太网/i.test(x.name)) || lanList[0];
  const lanUrl = primaryLan ? `http://${primaryLan.address}:${activePort}` : `http://127.0.0.1:${activePort}`;

  const template = [
    {
      label: "文件",
      submenu: [
        {
          label: "打开项目与视频导出目录",
          click: () => {
            if (activeDataDir) void shell.openPath(activeDataDir);
          },
        },
        { type: "separator" },
        { label: "退出 ScoreCut Studio", role: "quit" },
      ],
    },
    {
      label: "编辑",
      submenu: [
        { label: "撤销", role: "undo" },
        { label: "重做", role: "redo" },
        { type: "separator" },
        { label: "剪切", role: "cut" },
        { label: "复制", role: "copy" },
        { label: "粘贴", role: "paste" },
        { label: "全选", role: "selectAll" },
      ],
    },
    {
      label: "局域网共享",
      submenu: [
        {
          label: `复制局域网访问链接 (${lanUrl})`,
          click: () => {
            clipboard.writeText(lanUrl);
            dialog.showMessageBox(mainWindow, {
              type: "info",
              title: "局域网共享地址已复制",
              message: `同局域网家庭成员可在浏览器打开：\n${lanUrl}`,
              detail:
                lanList.length > 1
                  ? "本机所有可用局域网地址：\n" +
                    lanList.map((x) => `• ${x.name}: http://${x.address}:${activePort}`).join("\n")
                  : "提示：若其他设备无法连接，请在 Windows 防火墙放行当前程序或对应端口。",
            });
          },
        },
        {
          label: "在系统浏览器中打开",
          click: () => void shell.openExternal(`http://127.0.0.1:${activePort}`),
        },
      ],
    },
    {
      label: "视图",
      submenu: [
        { label: "重新加载", role: "reload" },
        { type: "separator" },
        { label: "放大界面", role: "zoomIn" },
        { label: "缩小界面", role: "zoomOut" },
        { label: "重置缩放", role: "resetZoom" },
        { type: "separator" },
        { label: "切换全屏", role: "togglefullscreen" },
        { label: "开发者工具", role: "toggleDevTools" },
      ],
    },
    {
      label: "帮助",
      submenu: [
        {
          label: "检查更新...",
          click: () => {
            if (updater) void updater.checkForUpdates({ showDialog: true });
          },
        },
        {
          label: "查看更新日志 (GitHub Releases)",
          click: () => void shell.openExternal(RELEASES_URL),
        },
        { type: "separator" },
        {
          label: "关于 ScoreCut Studio",
          click: () => {
            dialog.showMessageBox(mainWindow, {
              type: "info",
              title: "关于 ScoreCut Studio",
              message: `ScoreCut Studio · 谱影动态曲谱剪辑工作台 v${app.getVersion()}`,
              detail: `独立桌面客户端版本（支持 GitHub 自动检测与更新）\n本地服务端口：${activePort}\n数据目录：${activeDataDir}\n更新源：${RELEASES_URL}`,
            });
          },
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createSplash() {
  splashWindow = new BrowserWindow({
    width: 380,
    height: 240,
    frame: false,
    resizable: false,
    center: true,
    backgroundColor: "#0e1015",
    icon: path.join(__dirname, "build", "icon.png"),
    webPreferences: { nodeIntegration: false, contextIsolation: true },
  });
  void splashWindow.loadFile(path.join(__dirname, "splash.html"));
}

function createMainWindow(port) {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    backgroundColor: "#0e1015",
    title: "ScoreCut Studio — 谱影动态曲谱剪辑工作台",
    icon: path.join(__dirname, "build", "icon.png"),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, "preload.js"),
    },
  });

  mainWindow.once("ready-to-show", () => {
    if (splashWindow && !splashWindow.isDestroyed()) {
      splashWindow.close();
      splashWindow = null;
    }
    mainWindow.show();
    mainWindow.focus();
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: "deny" };
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  void mainWindow.loadURL(`http://127.0.0.1:${port}/`);
}

// Single instance lock so double-clicking icon focuses existing window
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    createSplash();
    try {
      const paths = resolveResourcePaths();
      activePort = await findFreePort(18765);
      startBackend(activePort, paths);
      await waitForHealth(activePort, 40000);
      updater = createUpdater({
        getMainWindow: () => mainWindow,
        killBackend,
      });
      buildAppMenu();
      createMainWindow(activePort);
      updater.scheduleStartupCheck();
    } catch (err) {
      if (splashWindow && !splashWindow.isDestroyed()) splashWindow.close();
      dialog.showErrorBox(
        "ScoreCut Studio 启动失败",
        `无法启动本地曲谱与音视频服务：\n${err instanceof Error ? err.message : String(err)}`
      );
      killBackend();
      app.quit();
    }
  });

  app.on("before-quit", () => {
    killBackend();
  });

  app.on("window-all-closed", () => {
    killBackend();
    app.quit();
  });
}
