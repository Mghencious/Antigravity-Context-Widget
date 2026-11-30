'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
const { CompactAction } = require('../domain/compact-action.cjs');
const {
  app, BrowserWindow, clipboard, dialog, globalShortcut, Menu, nativeImage, nativeTheme, powerMonitor, screen, session, Tray
} = require('electron');
const brand = require('../shared/brand.cjs');
const { writeAtomic } = require('../shared/atomic-store.cjs');
const { SettingsStore, defaults } = require('../domain/settings.cjs');
const { clampBounds, dockBounds, snapBounds, bubblePlacement } = require('../domain/host-layout.cjs');
const { pickQuip } = require('../domain/quips.cjs');
const { AudioStore, readLimited, formats } = require('../domain/audio-store.cjs');
const { Autostart } = require('./autostart.cjs');
const { NativeTracker } = require('./native-tracker.cjs');
const { Observation } = require('./observation.cjs');

const { ipcMain } = require('electron');
const project = path.resolve(__dirname, '../..');
const renderer = path.join(project, 'src', 'renderer');
const assets = path.join(project, 'assets');
const defaultDirectory = path.join(os.homedir(), brand.directory);
const defaultHost = path.join(os.homedir(), '.gemini', 'antigravity');
const contextKey = 'CommandOrControl+Alt+Shift+W';
const settingsKey = 'CommandOrControl+Alt+Shift+O';
const geometryDefault = { width: 250, height: 240 };
const defaultDiagnostics = { database: 'waiting', brain: false, count: 0, host: false, uia: 'waiting', owner: null, mode: 'auto-log' };

function canonical(file) {
  const absolute = path.resolve(file);
  try {
    return fs.realpathSync.native(absolute);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const parent = path.dirname(absolute);
    if (parent === absolute) throw error;
    return path.join(canonical(parent), path.basename(absolute));
  }
}

function inside(parent, child) {
  const relative = path.relative(parent, child);
  return !relative || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}

function imageMask(image) {
  if (image.isEmpty()) return null;
  const original = image.getSize();
  const scale = 48 / Math.max(original.width, original.height);
  const thumbnail = image.resize({
    width: Math.max(1, Math.round(original.width * scale)),
    height: Math.max(1, Math.round(original.height * scale)),
    quality: 'good'
  });
  const { width, height } = thumbnail.getSize();
  const bgra = thumbnail.toBitmap();
  const alpha = new Uint8Array(width * height);
  for (let index = 0; index < alpha.length; index += 1) alpha[index] = bgra[index * 4 + 3];
  return { width, height, alpha };
}

function loadPortrait(bytes) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (bytes.length < 24 || !bytes.subarray(0, 8).equals(signature) || bytes.toString('ascii', 12, 16) !== 'IHDR') {
    throw new Error('请选择有效的透明或普通 PNG 文件');
  }
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (!width || !height || width > 4096 || height > 4096) throw new Error('PNG 宽高须在 1–4096 像素之间');
  const image = nativeImage.createFromBuffer(bytes);
  if (image.isEmpty()) throw new Error('PNG 无法解码');
  return { url: 'data:image/png;base64,' + bytes.toString('base64'), mask: imageMask(image) };
}

function safeWindow(options) {
  const window = new BrowserWindow({
    show: false,
    icon: path.join(assets, 'icons', 'app.ico'),
    title: brand.name,
    ...options,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
      ...options.webPreferences
    }
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.on('will-attach-webview', event => event.preventDefault());
  return window;
}

async function boot({ hostRoot = defaultHost, trackerEnabled = true } = {}) {
  const override = process.argv.find(arg => arg.startsWith('--data-dir='));
  const dataDirectory = canonical(override ? override.slice('--data-dir='.length) : defaultDirectory);
  if (!override?.slice('--data-dir='.length) && override) throw new Error('--data-dir 需要有效路径');
  if (inside(canonical(defaultHost), dataDirectory) || inside(canonical(hostRoot), dataDirectory)) {
    throw new Error('挂件配置目录必须位于 Antigravity 数据目录外');
  }

  app.setName(brand.name);
  app.setAppUserModelId(brand.appId);
  app.commandLine.appendSwitch('disable-background-networking');
  app.commandLine.appendSwitch('no-pings');
  fs.mkdirSync(dataDirectory, { recursive: true });
  app.setPath('userData', dataDirectory);
  app.setPath('sessionData', dataDirectory);
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return null;
  }

  await app.whenReady();
  Menu.setApplicationMenu(null);
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, reply) => reply(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  session.defaultSession.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*', 'ftp://*/*'] },
    (_details, reply) => reply({ cancel: true })
  );

  const config = new SettingsStore(dataDirectory);
  const audio = new AudioStore(path.join(dataDirectory, 'audio'));
  const portraitFile = path.join(dataDirectory, 'mascot.png');
  const frameMasks = Object.fromEntries(['idle', 'proud', 'sad'].map(frame => [
    frame, imageMask(nativeImage.createFromPath(path.join(assets, 'mascot', frame + '.png')))
  ]));
  let portrait = null;
  try {
    portrait = loadPortrait(readLimited(portraitFile, 16 * 1024 * 1024));
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('Unable to load custom mascot:', error.message);
  }
  let portraitRevision = 0;
  let audioRevision = 0;
  let stagedAudio = null;
  let pendingStartup = false;
  const observations = new Observation(hostRoot, id => {
    if (loaded && widget && !widget.isDestroyed() && config.value.sound) widget.webContents.send('acw:completed', id);
  });
  const helper = app.isPackaged ? path.join(process.resourcesPath, 'native') : path.join(project, 'build', 'native');
  const marker = 'Local\\AntigravityContextWidget.' + createHash('sha256').update(dataDirectory.toLowerCase()).digest('hex').slice(0, 24);
  const autostart = new Autostart({
    binary: path.join(helper, 'HostLinkWatcher.exe'),
    executable: process.execPath,
    project: app.isPackaged ? null : project,
    directory: dataDirectory,
    marker,
    allowed: process.platform === 'win32' && path.relative(canonical(defaultDirectory), dataDirectory) === ''
  });
  let widget = null;
  let preferences = null;
  let settingsPresented = false;
  let scalePreview = null;
  let tray = null;
  let trayLevel = null;
  let packet = null;
  let observation = { current: null, mode: 'auto-log', rows: [], diagnostics: defaultDiagnostics };
  let dimensions = geometryDefault;
  let canvasSize = geometryDefault;
  let bodyBounds;
  let placement = null;
  let facing = config.value.dock;
  const anchors = { host: null, desktop: null };
  let dragAnchor = null;
  let windowShape = null;
  let shapeScale = null;
  let hidden = false;
  let quitting = false;
  let loaded = false;
  let widgetDisplayed = false;
  let widgetStateKey = '';
  let settingsStateKey = '';

  const tracker = new NativeTracker(path.join(helper, 'HostTracker.exe'), marker, updateHost);
  const compactAction = new CompactAction();

  function settingsTheme() {
    nativeTheme.themeSource = config.value.theme;
  }

  function snapshot() {
    return {
      ...observation,
      reducedMotion: config.value.reducedMotion,
      dark: nativeTheme.shouldUseDarkColors,
      settings: config.value,
      brand: brand.name,
      portraitRevision,
      customMascot: Boolean(portrait),
      audioRevision,
      customAudio: audio.state(),
      autostart: { allowed: autostart.allowed, enabled: autostart.enabled },
      shortcuts: { widget: 'Ctrl+Alt+Shift+W', settings: 'Ctrl+Alt+Shift+O' }
    };
  }

  function stateFor(window) {
    const { diagnostics, current, rows, mode, compactTargetAvailable, ...common } = snapshot();
    if (window === widget) {
      if (scalePreview !== null) common.settings = { ...common.settings, scale: scalePreview };
      return { ...common, current, rows, mode, facing, placement, widgetDisplayed, compactTargetAvailable, compact: compactAction.view() };
    }
    return { ...common, diagnostics };
  }

  function broadcast() {
    for (const window of [widget, preferences]) {
      if (!window || window.isDestroyed() || window.webContents.isLoadingMainFrame()) continue;
      const next = stateFor(window);
      const key = JSON.stringify(next);
      if (key === (window === widget ? widgetStateKey : settingsStateKey)) continue;
      if (window === widget) widgetStateKey = key;
      else settingsStateKey = key;
      window.webContents.send('acw:state', next);
    }
  }

  function tick() {
    observation = observations.update(config.value);
    compactAction.update([observation.current, ...observation.rows], config.value.tokenMode);
    const level = observation.current?.context.level || 'idle';
    if (tray && trayLevel !== level) {
      tray.setImage(path.join(assets, 'icons', 'tray-' + level + '.png'));
      const label = { idle: brand.name, high: brand.name + ' · 上下文预警', critical: brand.name + ' · 上下文危险' };
      tray.setToolTip(label[level]);
      trayLevel = level;
    }
    broadcast();
  }

  function updateHost(next) {
    packet = next;
    observations.setHost(next);
    arrange();
  }

  function applyWindowShape() {
    if (!widget || widget.isDestroyed() || !windowShape) return;
    shapeScale = screen.getDisplayMatching(widget.getBounds()).scaleFactor;
    widget.setShape(windowShape);
  }

  function widgetHandle() {
    const bytes = widget.getNativeWindowHandle();
    return bytes.length === 8 ? bytes.readBigUInt64LE().toString() : bytes.readUInt32LE().toString();
  }

  function hostBounds() {
    return packet?.bounds ? screen.screenToDipRect(null, packet.bounds) : null;
  }

  function placeBody(body, host) {
    const display = screen.getDisplayMatching(body);
    const { dock, mode } = config.value;
    const edge = dock === 'right' ? body.x + body.width : body.x;
    const bottom = body.y + body.height;
    // Reserve the largest (145%) mascot and bubble so previews only repaint the contents.
    const bounds = mode === 'mascot'
      ? clampBounds({ x: dock === 'right' ? edge - 480 : edge, y: bottom - 540, width: 480, height: 540 }, display.workArea)
      : bubblePlacement(body, canvasSize, display.workArea, dock).bounds;
    const next = { edge: edge - bounds.x, bottom: bottom - bounds.y, width: bounds.width, height: bounds.height };
    bodyBounds = body;
    const current = widget.getBounds();
    // DIP to physical pixel round-trips at fractional Windows scales can differ by one DIP.
    if (Object.keys(bounds).some(key => Math.abs(bounds[key] - current[key]) > 1)) widget.setBounds(bounds);
    if (shapeScale !== display.scaleFactor) applyWindowShape();
    const area = host ?? display.workArea;
    const direction = body.x + body.width / 2 < area.x + area.width / 2 ? 'left' : 'right';
    if (JSON.stringify(placement) !== JSON.stringify(next) || (!dragAnchor && direction !== facing)) {
      placement = next;
      if (!dragAnchor) facing = direction;
      broadcast();
    }
  }

  function arrange() {
    if (!widget || widget.isDestroyed()) return;
    const { attachment, dock } = config.value;
    const attached = attachment === 'host';
    const host = attached ? hostBounds() : null;
    const owner = attached && packet?.hwnd ? packet.hwnd : '0';
    tracker.bind(widgetHandle(), owner);
    // Raising an owned HWND can raise Antigravity over the focused settings window.
    // The owner already keeps the mascot above its host in attached mode.
    const stayAbove = !attached;
    if (widget.isAlwaysOnTop() !== stayAbove) widget.setAlwaysOnTop(stayAbove, 'floating');

    const anchor = anchors[attachment];
    let next;
    if (anchor && (!attached || host)) {
      const x = (host?.x ?? 0) + (dock === 'left' ? anchor.left : anchor.right);
      const bottom = (host?.y ?? 0) + anchor.bottom;
      const point = { x: dock === 'left' ? x : x - 1, y: bottom - 1 };
      const display = screen.getAllDisplays().find(item => item.id === anchor.displayId) ??
        screen.getDisplayNearestPoint(point);
      next = clampBounds({
        ...dimensions,
        x: dock === 'left' ? x : x - dimensions.width,
        y: bottom - dimensions.height
      }, display.workArea);
    } else {
      const display = host ? screen.getDisplayMatching(host) : screen.getPrimaryDisplay();
      next = dockBounds(display.workArea, dimensions, dock, host ?? undefined);
    }
    if (!dragAnchor) placeBody(next, host);
    const visible = loaded && windowShape !== null && !hidden &&
      (!attached || Boolean(host && (packet.hostInContext || packet.settingsInContext)));
    // Windows may have already shown or hidden the owned HWND on the host's behalf.
    // Every logical transition must also show or hide Chromium's contents via Electron.
    const displayChanged = visible !== widgetDisplayed;
    if (displayChanged && !visible) widget.webContents.send('acw:reset-input');
    widgetDisplayed = visible;
    if (visible && (displayChanged || !widget.isVisible())) {
      widget.showInactive();
      if (attached && packet.hostInContext && packet.owner !== owner) widget.moveTop();
    } else if (!visible) {
      if (displayChanged || widget.isVisible()) widget.hide();
      dragAnchor = null;
    }
    if (displayChanged) broadcast();
  }

  function makeWidget() {
    loaded = false;
    widgetDisplayed = false;
    windowShape = null;
    shapeScale = null;
    const window = safeWindow({
      ...geometryDefault, transparent: true, frame: false, skipTaskbar: true,
      resizable: false, maximizable: false, minimizable: false, hasShadow: false,
      focusable: false, movable: false, backgroundColor: '#00000000'
    });
    widget = window;
    window.webContents.on('did-finish-load', () => {
      loaded = true;
      arrange();
    });
    window.on('closed', () => {
      widget = null;
      if (!quitting) setImmediate(() => { if (!quitting && !widget) makeWidget(); });
    });
    window.loadFile(path.join(renderer, 'widget.html'));
    return window;
  }

  function openSettings() {
    if (preferences && !preferences.isDestroyed()) {
      if (!settingsPresented) return preferences;
      if (preferences.isMinimized()) preferences.restore();
      if (!preferences.isVisible()) preferences.show();
      else if (!preferences.isFocused()) preferences.focus();
      return preferences;
    }
    preferences = safeWindow({
      width: 840, height: 640, minWidth: 650, minHeight: 480, autoHideMenuBar: true,
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#152631' : '#eef4f6'
    });
    const window = preferences;
    window.on('closed', () => {
      preferences = null;
      if (scalePreview !== null) previewScale(null);
      settingsPresented = false;
      stagedAudio = null;
      settingsStateKey = '';
    });
    window.loadFile(path.join(renderer, 'settings.html'));
    return window;
  }

  function toggleHidden() {
    hidden = !hidden;
    arrange();
    updateTray();
  }

  function updateTray() {
    if (!tray) return;
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: hidden ? '显示挂件' : '隐藏挂件', click: toggleHidden },
      { label: '跟随活动会话', click: () => { observations.lock(null); tick(); } },
      { label: '设置', click: openSettings },
      { type: 'separator' },
      { label: '退出', click: () => app.quit() }
    ]));
  }

  function permitted(event, audience) {
    const window = audience === 'settings' ? preferences : audience === 'widget' ? widget :
      event.sender === widget?.webContents ? widget : preferences;
    return window && !window.isDestroyed() && event.sender === window.webContents &&
      event.senderFrame === window.webContents.mainFrame;
  }

  function handle(channel, audience, body) {
    ipcMain.handle('acw:' + channel, (event, ...args) => {
      if (!permitted(event, audience)) throw new Error('无权调用此操作');
      return body(...args);
    });
  }

  function listen(channel, body) {
    ipcMain.on('acw:' + channel, (event, ...args) => {
      if (permitted(event, 'widget')) body(...args);
    });
  }

  ipcMain.handle('acw:initial', event => {
    if (!permitted(event, 'both')) throw new Error('无权调用此操作');
    return stateFor(event.sender === widget?.webContents ? widget : preferences);
  });
  handle('open-settings', 'widget', () => { openSettings(); });
  handle('settings-painted', 'settings', () => {
    if (settingsPresented) return;
    settingsPresented = true;
    preferences.show();
  });
  handle('compact', 'widget', id => {
    const current = observation.current;
    if (!current || current.id !== id || !observation.compactTargetAvailable ||
        (packet?.page && packet.page !== id)) throw new Error('目标会话已切换');
    if (compactAction.request?.phase === 'pending') return;
    const request = compactAction.begin(current, config.value.tokenMode);
    if (!request) throw new Error('会话数据正在更新，请稍后重试');
    broadcast();
    function fail(message) { compactAction.fail(request, message); broadcast(); }
    if (!packet?.hostInContext || !packet.hwnd || !trackerEnabled) {
      fail('请先在 Antigravity 打开此会话');
      return;
    }
    execFile(path.join(helper, 'CompactConversation.exe'), [packet.hwnd, id],
      { windowsHide: true, timeout: 9000 }, error => {
        if (!error) return;
        const messages = { 2: '请先在 Antigravity 打开此会话', 3: '请先清空草稿并等待会话空闲' };
        fail(messages[error.code] ?? '未确认命令，请检查会话输入框');
      });
  });
  handle('visuals', 'both', () => ({ portrait, frameMasks }));
  function previewScale(value) {
    scalePreview = value;
    if (widget && !widget.isDestroyed()) widget.webContents.send('acw:scale', value ?? config.value.scale);
  }
  handle('preview-scale', 'settings', value => {
    if (Number.isInteger(value) && value >= 55 && value <= 145) previewScale(value);
  });
  handle('save', 'settings', patch => {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('无效设置');
    const allowed = Object.fromEntries(Object.entries(patch).filter(([key]) => Object.hasOwn(defaults, key)));
    const previous = config.value;
    try {
      config.update(allowed);
    } finally {
      if (Object.hasOwn(allowed, 'scale') && scalePreview !== null) previewScale(null);
    }
    if (previous.dock !== config.value.dock) {
      anchors.host = null;
      anchors.desktop = null;
      dragAnchor = null;
    }
    if (previous.attachment !== config.value.attachment) dragAnchor = null;
    settingsTheme();
    arrange();
    tick();
    return config.value;
  });
  handle('lock', 'widget', id => {
    if (id !== null && typeof id !== 'string') throw new Error('无效会话');
    observations.lock(id);
    tick();
  });
  handle('quip', 'widget', (trigger, previous) => pickQuip(config.value, observation.current?.context ?? {}, {
    clicked: trigger === true, dragged: trigger === 'drag', previous: typeof previous === 'string' ? previous : undefined
  }));
  handle('mascot-import', 'settings', async () => {
    const result = await dialog.showOpenDialog(preferences, {
      properties: ['openFile'], filters: [{ name: 'PNG 立绘', extensions: ['png'] }]
    });
    if (result.canceled) return;
    const bytes = readLimited(result.filePaths[0], 16 * 1024 * 1024);
    const next = loadPortrait(bytes);
    writeAtomic(portraitFile, bytes);
    portrait = next;
    portraitRevision += 1;
    broadcast();
  });
  handle('mascot-clear', 'settings', () => {
    fs.rmSync(portraitFile, { force: true });
    portrait = null;
    portraitRevision += 1;
    broadcast();
  });
  handle('audio-read', 'both', slot => audio.get(slot));
  handle('audio-choose', 'settings', async slot => {
    audio.file(slot);
    const result = await dialog.showOpenDialog(preferences, {
      properties: ['openFile'], filters: [{ name: '音频文件', extensions: formats }]
    });
    if (result.canceled) return null;
    const bytes = audio.load(result.filePaths[0]);
    const token = randomUUID();
    stagedAudio = { token, bytes, slot };
    return { token, bytes: Uint8Array.from(bytes) };
  });
  handle('audio-finish', 'settings', (token, accepted) => {
    if (!stagedAudio || stagedAudio.token !== token) throw new Error('音频导入已失效');
    const { slot, bytes } = stagedAudio;
    stagedAudio = null;
    if (accepted === true) {
      audio.save(slot, bytes);
      audioRevision += 1;
      if (config.value.soundPreset !== 'custom') config.update({ soundPreset: 'custom' });
      broadcast();
    }
  });
  handle('audio-clear', 'settings', slot => {
    audio.clear(slot);
    audioRevision += 1;
    broadcast();
  });
  handle('autostart', 'settings', async enabled => {
    if (typeof enabled !== 'boolean' || pendingStartup) throw new Error('启动设置正在更新');
    pendingStartup = true;
    try {
      await autostart.set(enabled);
    } finally {
      pendingStartup = false;
      broadcast();
    }
  });
  handle('diagnostics', 'settings', () => {
    const report = JSON.stringify({
      app: brand.name, version: app.getVersion(), platform: process.platform, electron: process.versions.electron,
      sources: { index: '%USERPROFILE%\\.gemini\\antigravity\\conversation_summaries.db', logs: '%USERPROFILE%\\.gemini\\antigravity\\brain' },
      ...observation.diagnostics
    }, null, 2);
    clipboard.writeText(report);
    return report;
  });

  listen('layout', size => {
    if (!Number.isFinite(size?.width) || !Number.isFinite(size.height) ||
      !Number.isFinite(size.bodyWidth) || !Number.isFinite(size.bodyHeight) ||
      size.bodyWidth <= 0 || size.bodyWidth > size.width || size.bodyHeight <= 0 || size.bodyHeight > size.height ||
      size.width > 550 || size.height > 700) return;
    dimensions = { width: Math.ceil(size.bodyWidth), height: Math.ceil(size.bodyHeight) };
    canvasSize = { width: Math.ceil(size.width), height: Math.ceil(size.height) };
    arrange();
  });
  listen('shape', rects => {
    if (!Array.isArray(rects) || !rects.length || rects.length > 1300 ||
        rects.some(rect => !rect || ['x', 'y', 'width', 'height'].some(key =>
          !Number.isInteger(rect[key]) || rect[key] < 0 || rect[key] > 1200) || !rect.width || !rect.height)) return;
    windowShape = rects;
    applyWindowShape();
    arrange();
  });
  listen('drag', (kind, point) => {
    if (!widget || widget.isDestroyed() || !widget.isVisible()) return;
    const { attachment } = config.value;
    const host = attachment === 'host' ? hostBounds() : null;
    if (attachment === 'host' && !host) return;
    if (kind === 'start' && Number.isFinite(point?.x) && Number.isFinite(point.y)) {
      const canvas = widget.getBounds();
      dragAnchor = { x: point.x + canvas.x - bodyBounds.x, y: point.y + canvas.y - bodyBounds.y };
    }
    if (!dragAnchor) return;
    const cursorPosition = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(cursorPosition);
    const area = display.workArea;
    const target = { ...dimensions, x: cursorPosition.x - dragAnchor.x, y: cursorPosition.y - dragAnchor.y };
    if (kind === 'move' || kind === 'start') {
      placeBody(clampBounds(target, area), host);
    }
    if (kind === 'end' || kind === 'cancel') {
      const bounds = snapBounds(bodyBounds, area);
      const left = bounds.x - (host?.x ?? 0);
      anchors[attachment] = {
        left,
        right: left + bounds.width,
        bottom: bounds.y + bounds.height - (host?.y ?? 0),
        displayId: host ? null : display.id
      };
      dragAnchor = null;
      arrange();
    }
  });

  settingsTheme();
  nativeTheme.on('updated', broadcast);
  makeWidget();
  tray = new Tray(path.join(assets, 'icons', 'tray-idle.png'));
  tray.setToolTip(brand.name);
  tray.on('click', openSettings);
  updateTray();

  globalShortcut.register(contextKey, toggleHidden);
  globalShortcut.register(settingsKey, openSettings);
  app.on('second-instance', (_event, argv) => {
    if (!argv.includes('--host-link')) openSettings();
  });
  app.on('activate', () => { if (!process.argv.includes('--host-link')) openSettings(); });
  app.on('window-all-closed', () => {});
  const repaint = () => {
    if (widget && !widget.isDestroyed()) widget.webContents.invalidate();
    applyWindowShape();
    arrange();
  };
  for (const event of ['display-metrics-changed', 'display-removed', 'display-added']) screen.on(event, repaint);
  powerMonitor.on('resume', repaint);
  powerMonitor.on('unlock-screen', repaint);

  if (trackerEnabled && process.platform === 'win32') tracker.start();
  if (autostart.allowed) autostart.read().then(active => {
    if (active && !process.argv.includes('--host-link')) return autostart.start();
  }).then(broadcast).catch(error => console.warn('Autostart status:', error.message));
  tick();
  const dataTimer = setInterval(tick, 525);
  const watchdog = setInterval(() => tracker.watchdog(), 1000);

  app.once('before-quit', () => {
    quitting = true;
    clearInterval(dataTimer);
    clearInterval(watchdog);
    tracker.stop();
    globalShortcut.unregisterAll();
    tray?.destroy();
  });

  if (process.argv.includes('--show-settings')) openSettings();
  return { widget, openSettings, updateHost };
}


module.exports = { boot };
