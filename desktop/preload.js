const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("scorecutUpdater", {
  isDesktop: true,
  getState: () => ipcRenderer.invoke("updater:get-state"),
  check: () => ipcRenderer.invoke("updater:check"),
  download: () => ipcRenderer.invoke("updater:download"),
  install: () => ipcRenderer.invoke("updater:install"),
  openReleases: () => ipcRenderer.invoke("updater:open-releases"),
  onState: (listener) => {
    const handler = (_event, state) => listener(state);
    ipcRenderer.on("updater:state", handler);
    return () => ipcRenderer.removeListener("updater:state", handler);
  },
});
