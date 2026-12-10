/**
 * PocketDB — preload script.
 *
 * Exposes a tiny, auditable bridge (`window.pocketdb`) between the React
 * renderer and the Node.js storage engine living in the main process.
 * The renderer can never reach `fs` or Electron internals directly —
 * it can only call the whitelisted engine methods registered in ipc.cjs.
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pocketdb', {
  /**
   * Invoke a storage-engine method by name.
   * @param {string} method   e.g. 'documents.find'
   * @param {object} payload  arguments for that method
   * @returns {Promise<{ok: boolean, data?: any, error?: string}>}
   */
  call: (method, payload) =>
    ipcRenderer.invoke('pocketdb:call', { method, payload }),

  /**
   * Subscribe to live engine change events (pushed from the main process
   * when the watched data directory changes). Returns an unsubscribe fn.
   * @param {(payload: {at: number}) => void} callback
   * @returns {() => void}
   */
  onEngineChanged: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('engine:changed', handler);
    return () => ipcRenderer.removeListener('engine:changed', handler);
  },

  /**
   * Subscribe to engine activity events (inserts, updates, deletes,
   * imports, snapshots, restores, index changes). Returns an unsubscribe fn.
   * @param {(payload: object) => void} callback
   * @returns {() => void}
   */
  onActivity: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('engine:activity', handler);
    return () => ipcRenderer.removeListener('engine:activity', handler);
  },

  /**
   * Subscribe to auto-update status pushes ('checking', 'available',
   * 'downloading', 'downloaded', 'up-to-date', 'error'). Unsubscribe fn.
   */
  onUpdateStatus: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('update:status', handler);
    return () => ipcRenderer.removeListener('update:status', handler);
  },

  /**
   * Subscribe to integrated-terminal output/exit events. Returns an
   * unsubscribe function. Events carry the terminal session id.
   */
  onTerminalEvent: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('terminal:event', handler);
    return () => ipcRenderer.removeListener('terminal:event', handler);
  },

  // Static metadata about the bridge (handy for sanity checks in dev tools).
  bridgeVersion: '1.3.0',
});
