const { app, dialog, ipcMain, shell } = require("electron");
const https = require("https");
const { autoUpdater } = require("electron-updater");

const REPO_OWNER = "mimizmi";
const REPO_NAME = "scorecut-studio";
const RELEASES_URL = `https://github.com/${REPO_OWNER}/${REPO_NAME}/releases`;

function compareSemver(a, b) {
  const pa = String(a || "0.0.0").replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
  const pb = String(b || "0.0.0").replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) > (pb[i] || 0)) return 1;
    if ((pa[i] || 0) < (pb[i] || 0)) return -1;
  }
  return 0;
}

function normalizeReleaseNotes(raw) {
  if (!raw) return "";
  if (typeof raw === "string") {
    return raw.replace(/<[^>]+>/g, "").trim();
  }
  if (Array.isArray(raw)) {
    return raw
      .map((item) => (typeof item === "string" ? item : item && item.note ? String(item.note) : ""))
      .filter(Boolean)
      .join("\n")
      .replace(/<[^>]+>/g, "")
      .trim();
  }
  return String(raw);
}

function fetchLatestReleaseFromGitHub() {
  return new Promise((resolve, reject) => {
    const req = https.get(
      {
        hostname: "api.github.com",
        path: `/repos/${REPO_OWNER}/${REPO_NAME}/releases/latest`,
        headers: {
          "User-Agent": `ScoreCut-Studio/${app.getVersion()}`,
          Accept: "application/vnd.github+json",
        },
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => {
          if (res.statusCode === 404) {
            resolve(null);
            return;
          }
          if (res.statusCode < 200 || res.statusCode >= 300) {
            reject(new Error(`GitHub API 返回 HTTP ${res.statusCode}`));
            return;
          }
          try {
            resolve(JSON.parse(body));
          } catch (err) {
            reject(err);
          }
        });
      }
    );
    req.on("error", reject);
    req.setTimeout(10000, () => req.destroy(new Error("检查更新超时，请稍后重试")));
  });
}

function createUpdater({ getMainWindow, killBackend }) {
  const state = {
    version: app.getVersion(),
    status: "idle", // idle | checking | available | not-available | downloading | downloaded | error
    latestVersion: null,
    releaseNotes: "",
    releaseUrl: RELEASES_URL,
    progress: 0,
    bytesPerSecond: 0,
    transferred: 0,
    total: 0,
    error: null,
    isPackaged: app.isPackaged,
    checkedAt: null,
  };

  let interactiveCheck = false;
  let installingUpdate = false;

  const broadcast = () => {
    const win = getMainWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send("updater:state", { ...state });
    }
  };

  const patchState = (patch) => {
    Object.assign(state, patch);
    broadcast();
  };

  const checkFallbackViaApi = async (showDialog) => {
    patchState({ status: "checking", error: null });
    try {
      const release = await fetchLatestReleaseFromGitHub();
      const nowIso = new Date().toISOString();
      if (!release || !release.tag_name) {
        patchState({ status: "not-available", latestVersion: state.version, checkedAt: nowIso });
        if (showDialog) {
          const win = getMainWindow();
          await dialog.showMessageBox(win, {
            type: "info",
            title: "检查更新",
            message: "暂未发现已发布的 GitHub Release",
            detail: `当前版本：v${state.version}`,
          });
        }
        return { ...state };
      }

      const tagVer = String(release.tag_name).replace(/^v/i, "");
      const relUrl = release.html_url || RELEASES_URL;
      const notes = normalizeReleaseNotes(release.body || "");

      if (compareSemver(tagVer, state.version) > 0) {
        patchState({
          status: "available",
          latestVersion: tagVer,
          releaseNotes: notes,
          releaseUrl: relUrl,
          checkedAt: nowIso,
        });
        if (showDialog) {
          const win = getMainWindow();
          const res = await dialog.showMessageBox(win, {
            type: "info",
            title: "发现新版本",
            message: `发现新版本 v${tagVer}（当前 v${state.version}）`,
            detail: notes || "点击「前往下载」打开 GitHub Releases 页面获取最新安装包。",
            buttons: ["前往下载", "稍后"],
            defaultId: 0,
            cancelId: 1,
          });
          if (res.response === 0) void shell.openExternal(relUrl);
        }
      } else {
        patchState({
          status: "not-available",
          latestVersion: tagVer,
          releaseNotes: notes,
          releaseUrl: relUrl,
          checkedAt: nowIso,
        });
        if (showDialog) {
          const win = getMainWindow();
          await dialog.showMessageBox(win, {
            type: "info",
            title: "已是最新版本",
            message: `当前已是最新版本 v${state.version}`,
          });
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      patchState({ status: "error", error: msg, checkedAt: new Date().toISOString() });
      if (showDialog) {
        const win = getMainWindow();
        dialog.showErrorBox("检查更新失败", msg);
      }
    }
    return { ...state };
  };

  // Configure electron-updater (unsigned Windows NSIS uses SHA-512 verification from latest.yml)
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.allowDowngrade = false;
  autoUpdater.allowPrerelease = false;
  autoUpdater.logger = console;

  autoUpdater.on("checking-for-update", () => {
    patchState({ status: "checking", error: null });
  });

  autoUpdater.on("update-available", async (info) => {
    const notes = normalizeReleaseNotes(info.releaseNotes);
    const relUrl = `${RELEASES_URL}/tag/v${info.version}`;
    patchState({
      status: "available",
      latestVersion: info.version,
      releaseNotes: notes,
      releaseUrl: relUrl,
      checkedAt: new Date().toISOString(),
    });
    if (interactiveCheck) {
      interactiveCheck = false;
      const win = getMainWindow();
      const res = await dialog.showMessageBox(win, {
        type: "info",
        title: "发现新版本",
        message: `发现 ScoreCut Studio v${info.version}（当前 v${state.version}）`,
        detail: `${notes || "包含功能改进与问题修复。"}\n\n是否立即在后台下载更新安装包？`,
        buttons: ["立即下载", "稍后"],
        defaultId: 0,
        cancelId: 1,
      });
      if (res.response === 0) {
        void autoUpdater.downloadUpdate().catch((err) => {
          patchState({ status: "error", error: err instanceof Error ? err.message : String(err) });
        });
      }
    }
  });

  autoUpdater.on("update-not-available", async (info) => {
    patchState({
      status: "not-available",
      latestVersion: info?.version || state.version,
      checkedAt: new Date().toISOString(),
    });
    if (interactiveCheck) {
      interactiveCheck = false;
      const win = getMainWindow();
      await dialog.showMessageBox(win, {
        type: "info",
        title: "已是最新版本",
        message: `当前已是最新版本 v${state.version}`,
        detail: "后续若有新版本发布，打开软件时将自动提醒您。",
      });
    }
  });

  autoUpdater.on("download-progress", (p) => {
    patchState({
      status: "downloading",
      progress: Math.max(0, Math.min(100, Number((p.percent || 0).toFixed(1)))),
      bytesPerSecond: p.bytesPerSecond || 0,
      transferred: p.transferred || 0,
      total: p.total || 0,
    });
  });

  autoUpdater.on("update-downloaded", async (info) => {
    patchState({
      status: "downloaded",
      latestVersion: info.version,
      progress: 100,
    });
    const win = getMainWindow();
    const res = await dialog.showMessageBox(win, {
      type: "info",
      title: "更新下载完成",
      message: `ScoreCut Studio v${info.version} 已下载就绪`,
      detail: "点击「立即重启安装」将自动关闭本地服务并完成升级，您的项目与导出视频数据会完整保留。",
      buttons: ["立即重启安装", "退出时自动安装"],
      defaultId: 0,
      cancelId: 1,
    });
    if (res.response === 0) {
      installNow();
    }
  });

  autoUpdater.on("error", (err) => {
    const msg = err instanceof Error ? err.message : String(err);
    const wasInteractive = interactiveCheck;
    interactiveCheck = false;
    patchState({ status: "error", error: msg, checkedAt: new Date().toISOString() });
    if (wasInteractive) {
      dialog.showErrorBox(
        "检查 / 下载更新失败",
        `无法连接到 GitHub 更新源：\n${msg}\n\n也可尝试在「帮助 → 查看更新日志」中手动下载。`
      );
    }
  });

  const checkForUpdates = async ({ showDialog = false } = {}) => {
    if (!app.isPackaged) {
      return checkFallbackViaApi(showDialog);
    }
    interactiveCheck = showDialog;
    try {
      await autoUpdater.checkForUpdates();
    } catch (err) {
      interactiveCheck = false;
      const msg = err instanceof Error ? err.message : String(err);
      patchState({ status: "error", error: msg });
      if (showDialog) {
        dialog.showErrorBox("检查更新失败", msg);
      }
    }
    return { ...state };
  };

  const downloadUpdate = async () => {
    if (!app.isPackaged) {
      void shell.openExternal(state.releaseUrl || RELEASES_URL);
      return { ...state };
    }
    if (state.status === "downloaded") return { ...state };
    try {
      patchState({ status: "downloading", progress: 0, error: null });
      await autoUpdater.downloadUpdate();
    } catch (err) {
      patchState({ status: "error", error: err instanceof Error ? err.message : String(err) });
    }
    return { ...state };
  };

  const installNow = () => {
    if (installingUpdate || !app.isPackaged) return;
    installingUpdate = true;
    // Crucial on Windows: terminate bundled Python backend so NSIS can overwrite files cleanly!
    try {
      killBackend();
    } catch {
      // ignore
    }
    setTimeout(() => {
      autoUpdater.quitAndInstall(false, true);
    }, 350);
  };

  // Register IPC handlers
  ipcMain.handle("updater:get-state", () => ({ ...state }));
  ipcMain.handle("updater:check", () => checkForUpdates({ showDialog: false }));
  ipcMain.handle("updater:download", () => downloadUpdate());
  ipcMain.handle("updater:install", () => {
    installNow();
    return true;
  });
  ipcMain.handle("updater:open-releases", () => {
    void shell.openExternal(state.releaseUrl || RELEASES_URL);
    return true;
  });

  // Silent background check 6 seconds after launch (packaged builds only)
  const scheduleStartupCheck = () => {
    if (!app.isPackaged) return;
    setTimeout(() => {
      void checkForUpdates({ showDialog: false });
    }, 6000);
  };

  return {
    getState: () => ({ ...state }),
    checkForUpdates,
    downloadUpdate,
    installNow,
    scheduleStartupCheck,
    releasesUrl: RELEASES_URL,
  };
}

module.exports = { createUpdater, RELEASES_URL };
