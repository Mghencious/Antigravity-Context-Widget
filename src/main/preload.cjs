'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, listener) {
  const receive = (_event, value) => listener(value);
  ipcRenderer.on(channel, receive);
  return () => ipcRenderer.removeListener(channel, receive);
}

contextBridge.exposeInMainWorld('acw', Object.freeze({
  initial: () => ipcRenderer.invoke('acw:initial'),
  visuals: () => ipcRenderer.invoke('acw:visuals'),
  onState: listener => subscribe('acw:state', listener),
  onCompleted: listener => subscribe('acw:completed', listener),
  onInputReset: listener => subscribe('acw:reset-input', listener),
  layout: size => ipcRenderer.send('acw:layout', size),
  shape: rects => ipcRenderer.send('acw:shape', rects),
  drag: (kind, point) => ipcRenderer.send('acw:drag', kind, point),
  lock: id => ipcRenderer.invoke('acw:lock', id),
  compact: id => ipcRenderer.invoke('acw:compact', id),
  quip: (trigger, previous) => ipcRenderer.invoke('acw:quip', trigger, previous),
  openSettings: () => ipcRenderer.invoke('acw:open-settings'),
  settingsPainted: () => ipcRenderer.invoke('acw:settings-painted'),
  previewScale: value => ipcRenderer.invoke('acw:preview-scale', value),
  onScale: listener => subscribe('acw:scale', listener),
  save: patch => ipcRenderer.invoke('acw:save', patch),
  importMascot: () => ipcRenderer.invoke('acw:mascot-import'),
  clearMascot: () => ipcRenderer.invoke('acw:mascot-clear'),
  readAudio: slot => ipcRenderer.invoke('acw:audio-read', slot),
  chooseAudio: slot => ipcRenderer.invoke('acw:audio-choose', slot),
  finishAudio: (token, accepted) => ipcRenderer.invoke('acw:audio-finish', token, accepted),
  clearAudio: slot => ipcRenderer.invoke('acw:audio-clear', slot),
  autostart: enabled => ipcRenderer.invoke('acw:autostart', enabled),
  copyDiagnostics: () => ipcRenderer.invoke('acw:diagnostics')
}));
