const { contextBridge, ipcRenderer } = require('electron');

// A private channel per export keeps large images out of a single IPC message.
function savePNG(request, readChunk) {
  return new Promise((resolve, reject) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = async ({ data }) => {
      try {
        if (data.error) throw new Error(data.error);
        if (data.result) {
          port1.close();
          resolve(data.result);
          return;
        }
        const bytes = await readChunk(data.offset, data.length);
        port1.postMessage(bytes);
      } catch (error) {
        port1.close();
        reject(error);
      }
    };
    ipcRenderer.postMessage('map-files:save-png', request, [port2]);
  });
}
contextBridge.exposeInMainWorld('mapAI', {
  profiles: () => ipcRenderer.invoke('ai:profiles'),
  saveProfile: draft => ipcRenderer.invoke('ai:save-profile', draft),
  activateProfile: id => ipcRenderer.invoke('ai:activate-profile', id),
  deleteProfile: id => ipcRenderer.invoke('ai:delete-profile', id),
  chat: request => ipcRenderer.invoke('ai:chat', request)
});
contextBridge.exposeInMainWorld('mapFiles', {
  switchTemplate: request => ipcRenderer.invoke('map-files:template',request),
  consumeTemplateSnapshot: () => ipcRenderer.invoke('map-files:pending-template'),
  readTemplateLookup: request => ipcRenderer.invoke('map-files:template-lookup',request),
  getDefaultSettings: () => ipcRenderer.invoke('settings:defaults'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: value => ipcRenderer.invoke('settings:save', value),
  defaults: () => ipcRenderer.invoke('map-files:defaults'),
  chooseDirectory: initial => ipcRenderer.invoke('map-files:directory', initial),
  save: request => ipcRenderer.invoke('map-files:save', request),
  savePNG,
  openSnapshot: () => ipcRenderer.invoke('map-files:open'),
  openReferenceImage: () => ipcRenderer.invoke('map-files:open-reference-image'),
  listReferenceImages: () => ipcRenderer.invoke('reference-images:list'),
  importReferenceImages: () => ipcRenderer.invoke('reference-images:import'),
  deleteReferenceImage: name => ipcRenderer.invoke('reference-images:delete', name),
  listSnapshots: () => ipcRenderer.invoke('map-files:list'),
  readSnapshot: name => ipcRenderer.invoke('map-files:read', name),
  deleteSnapshot: name => ipcRenderer.invoke('map-files:delete', name),
  renameSnapshot: request => ipcRenderer.invoke('map-files:rename', request),
  importSnapshot: request => ipcRenderer.invoke('map-files:import', request),
  captureMap: rect => ipcRenderer.invoke('map-files:capture', rect)
});
