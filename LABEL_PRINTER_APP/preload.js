'use strict';

// window.jmsLabelPrinter - what the Billing Barcode page uses when it runs inside
// the JMS Label Printer app. The main process refuses these calls unless the
// page comes from the configured JMS server.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('jmsLabelPrinter', {
  info: () => ipcRenderer.invoke('lp:info'),
  printers: () => ipcRenderer.invoke('lp:printers'),
  setPrinter: name => ipcRenderer.invoke('lp:setPrinter', name),
  printRaw: text => ipcRenderer.invoke('lp:printRaw', text),
  printPreview: opts => ipcRenderer.invoke('lp:printPreview', opts),
  setQcPrinter: name => ipcRenderer.invoke('lp:setQcPrinter', name),
  printHtml: opts => ipcRenderer.invoke('lp:printHtml', opts),
  qcSettings: () => ipcRenderer.invoke('lp:qcSettings'),
  setQcSettings: s => ipcRenderer.invoke('lp:setQcSettings', s),
  printLabels: opts => ipcRenderer.invoke('lp:printLabels', opts),
  calibrate: () => ipcRenderer.invoke('lp:calibrate'),
  setServer: url => ipcRenderer.invoke('lp:setServer', url),
});
