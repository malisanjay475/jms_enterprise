'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('cctv', {
  config: () => ipcRenderer.invoke('cctv:config'),
  save: settings => ipcRenderer.invoke('cctv:save', settings),
  toggleFullscreen: () => ipcRenderer.invoke('cctv:fullscreen'),
  checkUpdate: () => ipcRenderer.invoke('cctv:update'),
});
