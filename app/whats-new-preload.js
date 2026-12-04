'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('whatsNew', {
  getData: () => ipcRenderer.invoke('pet:whats-new-data'),
  close: () => ipcRenderer.send('pet:whats-new-close'),
});
