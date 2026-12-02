'use strict';

// window.jmsPreview - used only by the app's own preview.html.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('jmsPreview', {
  init: () => ipcRenderer.invoke('pv:init'),
  print: (printer, orientation) => ipcRenderer.invoke('pv:print', { printer, orientation }),
  close: () => ipcRenderer.invoke('pv:close'),
});
