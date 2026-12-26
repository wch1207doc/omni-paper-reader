const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('adminBridge', {
  loadConfig: () => ipcRenderer.invoke('admin:loadConfig'),
  saveConfig: (cfg) => ipcRenderer.invoke('admin:saveConfig', cfg),
  fetchAliyunBilling: (billingCycle) => ipcRenderer.invoke('aliyun:fetchBilling', billingCycle),
});
