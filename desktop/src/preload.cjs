// The bridge between the app's own local pages and the main process. The window also loads the reebooks server, and
// nothing here is offered to it: the server's web app needs no bridge.
const { contextBridge, ipcRenderer } = require('electron');

if (location.protocol === 'file:') {
  contextBridge.exposeInMainWorld('reebooks', {
    // Resolves { ok: true } once the server starts loading, or { ok: false, reason } with
    // reason 'unreachable' or 'not_reebooks'.
    connect: (address) => ipcRenderer.invoke('reebooks:connect', address),
    back: () => ipcRenderer.invoke('reebooks:back'),
    changeServer: () => ipcRenderer.invoke('reebooks:change-server'),
    // The updater (updater.js): its status now, and every change to it after.
    updateStatus: () => ipcRenderer.invoke('reebooks:update-status'),
    onUpdate: (listener) => ipcRenderer.on('reebooks:update', (_e, status) => listener(status)),
    update: () => ipcRenderer.invoke('reebooks:update'),
    updateLater: () => ipcRenderer.invoke('reebooks:update-later'),
  });
}
