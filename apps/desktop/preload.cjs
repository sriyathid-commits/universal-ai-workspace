const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('workspaceApi', {
  createProject: (project) => ipcRenderer.invoke('workspace:create-project', project),
})
