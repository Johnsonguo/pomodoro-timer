const { app, BrowserWindow, Tray, Menu, nativeImage, Notification } = require('electron');
const path = require('path');
const Store = require('electron-store');

// 初始化 store
const store = new Store({
  defaults: {
    workDuration: 25,
    shortBreakDuration: 5,
    longBreakDuration: 15,
    longBreakInterval: 4,
    completedPomodoros: 0,
    totalFocusMinutes: 0,
    lastResetDate: new Date().toDateString(),
    stats: {
      dailyPomodoros: {},
      streakDays: 0
    }
  }
});

let mainWindow = null;
let tray = null;
let isQuitting = false;

// 创建主窗口
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 400,
    height: 500,
    minWidth: 360,
    minHeight: 480,
    resizable: false,
    center: true,
    backgroundColor: '#2C3E50',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js')
    },
    icon: path.join(__dirname, 'assets', 'icon.png')
  });

  mainWindow.loadFile('index.html');

  // 关闭窗口时最小化到托盘而不是退出
  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow.hide();
      return false;
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// 创建系统托盘
function createTray() {
  // 创建托盘图标
  const iconPath = path.join(__dirname, 'assets', 'tray-icon.png');
  let trayIcon;

  try {
    trayIcon = nativeImage.createFromPath(iconPath);
    if (trayIcon.isEmpty()) {
      // 如果图标不存在，创建一个简单的图标
      trayIcon = nativeImage.createEmpty();
    }
  } catch (e) {
    trayIcon = nativeImage.createEmpty();
  }

  tray = new Tray(trayIcon);

  updateTrayMenu();

  tray.setToolTip('番茄钟 - 准备开始');

  tray.on('click', () => {
    if (mainWindow) {
      if (mainWindow.isVisible()) {
        mainWindow.focus();
      } else {
        mainWindow.show();
      }
    }
  });
}

// 更新托盘菜单
function updateTrayMenu(isRunning = false, isPaused = false) {
  const contextMenu = Menu.buildFromTemplate([
    {
      label: '显示窗口',
      click: () => {
        if (mainWindow) {
          mainWindow.show();
          mainWindow.focus();
        }
      }
    },
    { type: 'separator' },
    {
      label: isRunning && !isPaused ? '暂停' : '开始',
      click: () => {
        if (mainWindow) {
          mainWindow.webContents.send('tray-toggle');
        }
      }
    },
    {
      label: '重置',
      click: () => {
        if (mainWindow) {
          mainWindow.webContents.send('tray-reset');
        }
      }
    },
    { type: 'separator' },
    {
      label: '退出',
      click: () => {
        isQuitting = true;
        app.quit();
      }
    }
  ]);

  tray.setContextMenu(contextMenu);
}

// 发送系统通知
function showNotification(title, body) {
  if (Notification.isSupported()) {
    const notification = new Notification({
      title: title,
      body: body,
      silent: false
    });
    notification.show();
  }
}

// 更新托盘图标颜色
function updateTrayIcon(color) {
  if (!tray) return;

  // 创建一个简单的彩色圆形图标
  const size = 16;
  const canvas = `
    <svg width="${size}" height="${size}" xmlns="http://www.w3.org/2000/svg">
      <circle cx="${size/2}" cy="${size/2}" r="${size/2 - 1}" fill="${color}" stroke="#fff" stroke-width="1"/>
    </svg>
  `;

  const icon = nativeImage.createFromBuffer(Buffer.from(canvas));
  tray.setImage(icon);
}

// 检查是否需要重置每日统计
function checkDailyReset() {
  const today = new Date().toDateString();
  const lastReset = store.get('lastResetDate');

  if (lastReset !== today) {
    // 保存昨天的数据
    const stats = store.get('stats') || { dailyPomodoros: {}, streakDays: 0 };
    const yesterday = lastReset || today;

    // 更新连续天数
    const yesterdayCount = stats.dailyPomodoros[yesterday] || 0;
    if (yesterdayCount > 0) {
      stats.streakDays += 1;
    } else {
      stats.streakDays = 0;
    }

    // 重置今日数据
    stats.dailyPomodoros[today] = 0;
    store.set('stats', stats);
    store.set('completedPomodoros', 0);
    store.set('totalFocusMinutes', 0);
    store.set('lastResetDate', today);
  }
}

// IPC 处理
const { ipcMain } = require('electron');

ipcMain.handle('get-settings', () => {
  checkDailyReset();
  return {
    workDuration: store.get('workDuration'),
    shortBreakDuration: store.get('shortBreakDuration'),
    longBreakDuration: store.get('longBreakDuration'),
    longBreakInterval: store.get('longBreakInterval'),
    completedPomodoros: store.get('completedPomodoros'),
    totalFocusMinutes: store.get('totalFocusMinutes'),
    stats: store.get('stats'),
    todayDate: new Date().toDateString()
  };
});

ipcMain.handle('save-settings', (event, settings) => {
  if (settings.workDuration !== undefined) store.set('workDuration', settings.workDuration);
  if (settings.shortBreakDuration !== undefined) store.set('shortBreakDuration', settings.shortBreakDuration);
  if (settings.longBreakDuration !== undefined) store.set('longBreakDuration', settings.longBreakDuration);
  if (settings.longBreakInterval !== undefined) store.set('longBreakInterval', settings.longBreakInterval);
  return true;
});

ipcMain.handle('update-stats', (event, { completedPomodoros, totalFocusMinutes }) => {
  if (completedPomodoros !== undefined) store.set('completedPomodoros', completedPomodoros);
  if (totalFocusMinutes !== undefined) store.set('totalFocusMinutes', totalFocusMinutes);

  // 更新每日统计
  const today = new Date().toDateString();
  const stats = store.get('stats') || { dailyPomodoros: {}, streakDays: 0 };
  stats.dailyPomodoros[today] = completedPomodoros;
  store.set('stats', stats);

  return true;
});

ipcMain.on('show-notification', (event, { title, body }) => {
  showNotification(title, body);
});

ipcMain.on('update-tray', (event, { isRunning, isPaused, tooltip, color }) => {
  updateTrayMenu(isRunning, isPaused);
  if (tooltip) tray.setToolTip(tooltip);
  if (color) updateTrayIcon(color);
});

// 应用事件
app.whenReady().then(() => {
  createWindow();
  createTray();
  checkDailyReset();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    } else if (mainWindow) {
      mainWindow.show();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', () => {
  isQuitting = true;
});
