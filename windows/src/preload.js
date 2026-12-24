'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const CHANNELS = ['state', 'recorder', 'command', 'stage', 'maximized'];
contextBridge.exposeInMainWorld('host', {
  call: (name, ...args) => ipcRenderer.invoke('api', name, ...args),
  on: (channel, listener) => { if (CHANNELS.includes(channel)) ipcRenderer.on(channel, (_event, ...args) => listener(...args)); },
});
