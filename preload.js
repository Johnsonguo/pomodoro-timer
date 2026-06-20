const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  // 获取设置和统计数据
  getSettings: () => ipcRenderer.invoke('get-settings'),

  // 保存设置
  saveSettings: (settings) => ipcRenderer.invoke('save-settings', settings),

  // 更新统计数据
  updateStats: (stats) => ipcRenderer.invoke('update-stats', stats),

  // 显示通知
  showNotification: (title, body) => ipcRenderer.send('show-notification', { title, body }),

  // 更新托盘状态
  updateTray: (options) => ipcRenderer.send('update-tray', options),

  // 监听托盘操作
  onTrayToggle: (callback) => ipcRenderer.on('tray-toggle', callback),
  onTrayReset: (callback) => ipcRenderer.on('tray-reset', callback)
});
