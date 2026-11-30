'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { app, BrowserWindow, screen } = require('electron');
const { temporary, createIndex, put, line, writeLog } = require('./fixtures.cjs');

const root = temporary();
const host = path.join(root, 'host');
const profile = path.join(root, 'profile');
fs.mkdirSync(host);
fs.mkdirSync(profile);
fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({
  attachment: 'desktop', theme: 'light', sound: false, reducedMotion: true
}));
process.argv.push('--data-dir=' + profile);

const database = createIndex(path.join(host, 'conversation_summaries.db'));
for (let index = 0; index < 12; index += 1) {
  const id = 'smoke-' + index;
  const title = index === 0 ? '桌面挂件上下文冒烟' : index === 1 ? '历史会话切换测试' : '并发会话 ' + index;
  put(database, { id, title, running: index < 2, modified: new Date(Date.UTC(2026, 10, 22, 12, 0, -index)).toISOString() });
  const file = writeLog(host, id, line(3, index === 0 ? 410_000 : 125_000, index === 0 ? 11_000 : 0, index === 0 ? 2000 : 0));
  const modified = new Date(Date.UTC(2026, 10, 22, 12, 0, -index));
  fs.utimesSync(file, modified, modified);
}
put(database, { id: 'child-of-smoke', title: 'Child excluded', parent: 'smoke-0' });
database.close();

const errors = [];
app.on('web-contents-created', (_event, contents) => {
  contents.on('console-message', ({ level, message, sourceId, lineNumber }) => {
    if (level === 'error' || level === 3) errors.push(message + ' (' + sourceId + ':' + lineNumber + ')');
  });
  contents.on('did-fail-load', (_load, code, description, _url, main) => {
    if (main) errors.push('Load failure ' + code + ' ' + description);
  });
  contents.on('render-process-gone', (_gone, details) => errors.push('Renderer gone: ' + details.reason));
});

function js(window, source) {
  return window.webContents.executeJavaScript(source, true);
}

async function until(window, source, label) {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (!window.webContents.isLoadingMainFrame() && !window.webContents.getURL().endsWith('about:blank')) {
      try {
        if (await js(window, source)) return;
      } catch (error) {
        if (attempt === 79) throw error;
      }
    }
    await wait(70);
  }
  throw new Error('Timed out waiting for ' + label + (errors.length ? ': ' + errors.join(' / ') : ''));
}

async function capture(window, name) {
  if (!process.argv.includes('--capture')) return;
  await js(window, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  await wait(80);
  const directory = path.join(__dirname, '..', 'build', 'test-results');
  fs.mkdirSync(directory, { recursive: true });
  const image = await window.webContents.capturePage();
  assert.ok(!image.isEmpty());
  fs.writeFileSync(path.join(directory, name + '.png'), image.toPNG());
}

async function checkMascotPress(widget, settings) {
  await js(settings, 'acw.save({ reducedMotion: false })');
  await until(widget, "document.documentElement.dataset.motion === 'on'", 'normal press motion');
  const send = (...types) => js(widget, `(() => {
    const mascot = document.getElementById('mascot');
    const {x, y, width, height} = mascot.getBoundingClientRect();
    const point = { pointerId: 3, button: 0, clientX: x + width / 2, clientY: y + height / 2 };
    for (const type of ${JSON.stringify(types)}) mascot.dispatchEvent(new PointerEvent(type, point));
    return mascot.dataset.pressed;
  })()`);
  const isPressed = "document.getElementById('mascot').dataset.pressed === 'true'";
  const sprite = "document.getElementById('portrait').getAttribute('src')";
  const initialFrame = await js(widget, sprite);
  const initialBounds = widget.getBounds();
  assert.equal(await send('pointerdown'), 'true');
  await until(widget, "new DOMMatrixReadOnly(getComputedStyle(document.getElementById('portrait')).transform).d < .89", 'visible portrait compression');
  assert.deepEqual(widget.getBounds(), initialBounds, 'compression keeps the native window stationary');
  assert.equal(await js(widget, sprite), initialFrame, 'compression keeps the current expression');
  await capture(widget, 'widget-mascot-pressed');
  assert.equal(await send('pointercancel'), 'false');
  assert.equal(await js(widget, "document.getElementById('bubble').hidden"), true);
  await until(widget, "getComputedStyle(document.getElementById('portrait')).transform === 'none'", 'portrait rebounds after a cancelled press');

  assert.equal(await send('pointerdown', 'pointerup'), 'true', 'a same-task tap keeps the squeeze visible');
  await until(widget, `!(${isPressed}) && !document.getElementById('bubble').hidden`, 'quick tap opens the bubble and releases the squeeze');
  assert.equal(await js(widget, "document.getElementById('contextPage').hidden"), false);
  assert.deepEqual(widget.getBounds(), initialBounds, 'opening the bubble must not move or resize the native portrait surface');
  await send('pointerdown', 'pointerup');
  await until(widget, "!document.getElementById('quipPage').hidden && document.getElementById('quip').textContent.length > 3", 'second portrait tap opens quips');
  assert.ok(await js(widget, "parseFloat(getComputedStyle(document.getElementById('quip')).fontSize) >= 18"));
  assert.ok(await js(widget, "Array.from(document.querySelectorAll('.oval-svg,.trail-dot')).every(el => getComputedStyle(el).filter === 'none')"));
  await js(widget, "Promise.all(card.getAnimations().map(animation => animation.finished)).then(() => true)");
  await send('pointerdown', 'pointerup');
  assert.ok(await js(widget, "bubbleWrap.inert && !card.hidden && !!exitAnimation"), 'third tap starts a visible exit');
  await until(widget, "Number(getComputedStyle(card).opacity) < .95 && !card.hidden", 'oval rewinds before hiding');
  await send('pointerdown', 'pointerup');
  await wait(450);
  assert.ok(await js(widget, "!bubbleWrap.inert && !card.hidden && page === 0"), 'a new tap interrupts the exit and reopens context');
  await send('pointerdown', 'pointerup');
  await js(widget, `(() => {
    const parts = [card, document.querySelector('.trail-md'), document.querySelector('.trail-sm')];
    window.exitSamples = [];
    function sample() {
      window.exitSamples.push(parts.map(el => Number(getComputedStyle(el).opacity)));
      if (!card.hidden) requestAnimationFrame(sample);
    }
    requestAnimationFrame(sample);
  })()`);
  await send('pointerdown', 'pointerup');
  await until(widget, "document.getElementById('bubble').hidden", 'third portrait tap closes quips');
  const samples = await js(widget, "window.exitSamples");
  assert.ok(samples.some(([oval, medium, small]) => oval === 0 && medium > 0 && small > 0),
    'the oval disappears while both trail bubbles are still visible');
  assert.ok(samples.some(([oval, medium, small]) => oval === 0 && medium === 0 && small > 0),
    'the smallest bubble remains after the middle bubble disappears');
  await send('pointerdown', 'pointerup');
  await until(widget, "!document.getElementById('bubble').hidden && !document.getElementById('contextPage').hidden", 'fourth tap starts another cycle');
  await js(widget, "document.getElementById('close').click()");
  await checkTapFrames(widget);
  await js(settings, 'acw.save({ reducedMotion: true })');
  await until(widget, "document.documentElement.dataset.motion === 'off'", 'reduced press motion');
  assert.ok(await js(widget, "open(0); close(); card.hidden && !exitAnimation"), 'reduced motion closes immediately');
}

async function nativeProbe(widget, action, x = 0, y = 0, dragX = 0, endX = 0, endY = 0) {
  const handle = widget.getNativeWindowHandle();
  const hwnd = handle.length === 8 ? handle.readBigUInt64LE().toString() : handle.readUInt32LE().toString();
  const { stdout } = await promisify(execFile)('powershell.exe', [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'window-hit.ps1'),
    '-Widget', hwnd, '-Action', action, '-HitX', String(x), '-HitY', String(y), '-DragX', String(dragX),
    '-EndX', String(endX), '-EndY', String(endY)
  ], { windowsHide: true, timeout: 8000 });
  return { hwnd, result: stdout.trim() };
}

async function checkTapFrames(widget) {
  const initial = widget.getBounds();
  const point = await js(widget, `(() => {
    const r = mascot.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height * .65),
      width: innerWidth, height: innerHeight };
  })()`);
  let frames = 0, missing = 0;
  widget.webContents.beginFrameSubscription(false, image => {
    const {width, height} = image.getSize();
    const x = Math.floor(point.x * width / point.width), y = Math.floor(point.y * height / point.height);
    const pixels = image.toBitmap();
    if (pixels[4 * (y * width + x) + 3] < 128) missing++;
    frames++;
  });
  try {
    for (let tap = 1; tap <= 6; tap++) {
      for (const type of ['mouseDown', 'mouseUp']) {
        widget.webContents.sendInputEvent({ type, button: 'left', clickCount: 1, x: point.x, y: point.y });
      }
      await until(widget, tap % 3 === 0 ? 'card.hidden' :
        `!card.hidden && page === ${tap % 3 - 1}`, 'frame-sampled portrait tap ' + tap);
      await wait(160);
      assert.deepEqual(widget.getBounds(), initial, 'native surface stays fixed through every bubble transition');
    }
  } finally { widget.webContents.endFrameSubscription(); }
  assert.ok(frames >= 6, 'captured compositor frames during the two tap cycles');
  assert.equal(missing, 0, 'portrait stays painted at its screen position on every sampled frame');
  console.log('Portrait sampling: ' + frames + ' compositor frames, ' + missing + ' missing.');
}

async function checkNativeMascotDrag(widget, settings) {
  await js(settings, "acw.save({ dock: 'left' })");
  await until(widget, "root.dataset.dock === 'left' && root.dataset.facing === 'left'", 'left starting position');
  widget.moveTop();
  settings.hide();
  const gearPath = await js(widget, `(() => {
    cursorAt(null);
    const body = at('display').getBoundingClientRect(), gear = at('settings').getBoundingClientRect();
    const x = Math.round(body.left - 3), y = Math.round(body.top + 5);
    window.gearHoverSamples = [];
    const record = event => {
      if (event.target.closest('.display')) window.gearHoverSamples.push({
        transparentStart: Math.abs(event.clientX - x) <= 1 && Math.abs(event.clientY - y) <= 1,
        shown: root.dataset.hover === 'true' && getComputedStyle(at('settings')).pointerEvents === 'auto'
      });
    };
    document.addEventListener('mousemove', record);
    at('settings').addEventListener('click', () => document.removeEventListener('mousemove', record), { once: true });
    return [x, y, 0, Math.round(gear.x + gear.width / 2), Math.round(gear.y + gear.height / 2)];
  })()`);
  await nativeProbe(widget, 'SelectGear', ...gearPath);
  await until(settings, 'document.visibilityState === "visible"', 'moving through invisible space makes settings clickable');
  const samples = await js(widget, 'window.gearHoverSamples');
  assert.ok(samples.some(sample => sample.transparentStart), 'Windows delivers movement through the transparent margin');
  assert.ok(samples.every(sample => sample.shown), 'gear stays available along the whole path');
  const unused = await js(widget, `(() => { const r = at('bubbleWrap').getBoundingClientRect();
    return [Math.round(r.x + r.width / 2), Math.round(r.y + 15)]; })()`);
  const blankHit = await nativeProbe(widget, 'Read', ...unused);
  assert.equal(blankHit.result.split(',')[2], 'False', 'space reserved for a closed bubble stays click-through');
  const area = screen.getDisplayMatching(widget.getBounds()).workArea;
  for (const side of ['right', 'left']) {
    const [x, y] = await js(widget, `(() => {
      const r = document.getElementById('mascot').getBoundingClientRect();
      return [Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)];
    })()`);
    const destination = area.x + area.width * (side === 'left' ? .3 : .7);
    const delta = Math.round(destination - widget.getBounds().x - x);
    const heldDirection = await js(widget, 'root.dataset.facing');
    assert.notEqual(heldDirection, side);
    const midpoint = area.x + area.width / 2;
    await Promise.all([
      nativeProbe(widget, 'Drag', x, y, delta),
      until(widget, `pressed.dragging && mascot.dataset.pressed === 'true' &&
        window.screenX + mascot.getBoundingClientRect().x + mascot.offsetWidth / 2 ${side === 'left' ? '<' : '>'} ${midpoint} &&
        root.dataset.facing === '${heldDirection}' &&
        new DOMMatrixReadOnly(getComputedStyle(portrait).transform).d < .9`, 'held squeeze across the ' + side + ' midline')
    ]);
    await until(widget, `pressed.pointer === null && mascot.dataset.pressed === 'false' &&
      root.dataset.facing === '${side}'`, 'drag release applies the final facing');
    const actual = widget.getBounds().x + x;
    assert.ok(Math.abs(actual - destination) < 5, `native drag keeps the grabbed point under the cursor (${side}: ${actual} vs ${destination}, delta ${delta}, local ${x})`);
    assert.equal(await js(widget, "getComputedStyle(mascot).transform !== 'none'"), side === 'left');
  }
  await until(widget, "card.hidden", 'any drag bubble clears after release');
  await js(settings, "acw.save({ dock: 'right' })");
}

async function checkNativeHit(widget) {
  await wait(180);
  await js(widget, "document.dispatchEvent(new MouseEvent('mouseleave'))");
  const local = await js(widget, "(() => { const box = document.getElementById('pill').getBoundingClientRect(); return { x: Math.floor(box.x + box.width / 2), y: Math.floor(box.y + box.height / 2) }; })()");
  const area = screen.getPrimaryDisplay().workArea;
  widget.setPosition(area.x + Math.round(area.width / 5), area.y + Math.round(area.height / 4));
  const { hwnd, result } = await nativeProbe(widget, 'Read', local.x, local.y);
  const [hitWindow, gapWindow, includesHit, includesGap] = result.split(',');
  assert.equal(includesHit, 'True', 'native input region includes the pill');
  assert.equal(includesGap, 'False', 'native input region excludes transparent padding');
  assert.notEqual(gapWindow, hwnd, 'Windows routes input through the transparent gap');
  if (hitWindow !== hwnd) console.log('Another window covers the pill. Verified the native input region directly.');
}

async function checkNativeClickAfterReturn(widget, setForeground) {
  for (const restoredByWindows of [false, true]) {
    setForeground(false);
    assert.equal(widget.isVisible(), false);
    if (restoredByWindows) {
      // Windows can restore an owned HWND before the host tracker delivers its packet.
      await nativeProbe(widget, 'ShowInactive');
      assert.equal(widget.isVisible(), true);
    }
    setForeground(true);
    const local = await js(widget, `(() => {
      const r = document.getElementById('pill').getBoundingClientRect();
      return [Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)];
    })()`);
    const { result } = await nativeProbe(widget, 'Click', ...local);
    const scenario = restoredByWindows ? 'Windows restored the outer window first' : 'ordinary application switch';
    await until(widget, "!document.getElementById('bubble').hidden", 'native click via ' + result + ' opens the bubble after ' + scenario);
    await js(widget, "document.getElementById('close').click()");
  }
}

async function checkPointerRecovery(widget, setForeground) {
  function press(type, id) {
    return js(widget, "(() => { const pill = document.getElementById('pill'); pill.setPointerCapture = () => {}; " +
      "pill.dispatchEvent(new PointerEvent(" + JSON.stringify(type) + "," +
      JSON.stringify({ pointerId: id, button: 0, clientX: 46, clientY: 17 }) + ")); })()");
  }
  await press('pointerdown', 4);
  setForeground(false);
  setForeground(true);
  await press('pointerdown', 7);
  await press('pointerup', 7);
  assert.equal(await js(widget, "document.getElementById('bubble').hidden"), false);
  await js(widget, "document.getElementById('close').click()");
}

async function checkSettingsStack(widget, settings, setForeground) {
  const hostWindow = new BrowserWindow({ ...settings.getBounds(), show: false, skipTaskbar: true });
  try {
    widget.setParentWindow(hostWindow);
    hostWindow.show();
    await js(widget, "at('settings').click()");
    await until(settings, 'document.hasFocus()', 'settings focus');
    await js(settings, "document.querySelector('[data-panel=interaction]').click(); document.getElementById('quipText').focus()");
    for (let i = 0; i < 4; i++) {
      setForeground(false, 0, false, true);
      await wait(160);
    }
    const hit = await nativeProbe(settings, 'FrontAt', 65, 95);
    assert.equal(hit.result, hit.hwnd, 'Windows routes mouse input over the host to the settings panel');
    assert.ok(widget.isVisible() && settings.isFocused(), 'settings and owned cat coexist');
    assert.ok(await js(settings, "document.activeElement.id === 'quipText'"), 'settings input keeps focus');
    let hides = 0;
    const hidden = () => { hides++; };
    widget.on('hide', hidden);
    try {
      settings.hide();
      hostWindow.focus();
      // Windows has returned to the host. The last tracker sample still names settings.
      await wait(60);
      assert.ok(widget.isVisible(), 'losing settings focus must not hide the cat between native samples');
      setForeground(true);
      assert.equal(hides, 0, 'returning from settings never hides and re-shows the cat');
    } finally {
      widget.off('hide', hidden);
    }
  } finally {
    widget.setParentWindow(null);
    hostWindow.destroy();
  }
}

async function checkAttachedDrag(widget, settings, updateHost) {
  await js(settings, "acw.save({ attachment: 'host' })");
  const area = screen.getPrimaryDisplay().workArea;
  const host = { x: area.x + 40, y: area.y + 45, width: Math.min(area.width - 90, 700), height: Math.min(area.height - 90, 500) };
  function setForeground(foreground, shift = 0, hostInContext = foreground, settingsInContext = false) {
    updateHost({
      hwnd: '10', owner: '10', foreground, hostInContext, settingsInContext,
      bounds: screen.dipToScreenRect(null, { ...host, x: host.x + shift })
    });
  }
  setForeground(false, 0, true);
  assert.equal(widget.isVisible(), true, 'a frameless overlay over Antigravity shows the widget at startup');
  setForeground(true);
  await checkSettingsStack(widget, settings, setForeground);
  settings.hide();
  await checkNativeClickAfterReturn(widget, setForeground);
  await checkPointerRecovery(widget, setForeground);
  setForeground(false, 0, true);
  assert.equal(widget.isVisible(), true, 'an unowned frameless overlay keeps the Antigravity context');
  setForeground(false);
  assert.equal(widget.isVisible(), false, 'an unrelated application hides the widget');
  setForeground(false, 0, false);
  assert.equal(widget.isVisible(), false, 'an unowned frameless overlay preserves the unrelated application context');
  setForeground(true);
  await wait(100);
  const initial = widget.getBounds();
  const offset = { x: 46, y: 17 };
  const delta = { x: -66, y: -79 };
  let cursor = { x: initial.x + offset.x, y: initial.y + offset.y };
  const getCursorScreenPoint = screen.getCursorScreenPoint;
  screen.getCursorScreenPoint = () => cursor;
  try {
    const sendPointer = (type, point) => js(widget, "(function () { const pill = document.getElementById('pill');" +
      "pill.setPointerCapture = () => {}; pill.dispatchEvent(new PointerEvent(" + JSON.stringify(type) + "," +
      JSON.stringify({ pointerId: 1, button: 0, clientX: offset.x, clientY: offset.y, screenX: point.x, screenY: point.y }) +
      ")); })()");
    await sendPointer('pointerdown', cursor);
    cursor = { x: cursor.x + delta.x, y: cursor.y + delta.y };
    await sendPointer('pointermove', cursor);
    for (let attempt = 0; attempt < 30 && widget.getBounds().x === initial.x; attempt += 1) await wait(35);
    const dragged = widget.getBounds();
    assert.ok(Math.abs(dragged.x - initial.x - delta.x) <= 1);
    assert.ok(Math.abs(dragged.y - initial.y - delta.y) <= 1);
    await sendPointer('pointerup', cursor);
    await wait(100);
    assert.equal(await js(widget, "document.getElementById('bubble').hidden"), true);
  } finally {
    screen.getCursorScreenPoint = getCursorScreenPoint;
  }

  const moved = widget.getBounds();
  setForeground(false);
  assert.equal(widget.isVisible(), false);
  setForeground(true);
  assert.equal(widget.isVisible(), true);
  assert.deepEqual(widget.getBounds(), moved);
  setForeground(true, 30);
  assert.ok(Math.abs(widget.getBounds().x - moved.x - 30) <= 1);
}

async function checkLiveScale(widget, settings) {
  settings.focus();
  const slider = await js(settings, `(() => {
    document.querySelector('[data-panel=appearance]').click();
    const r = at('scale').getBoundingClientRect();
    return { left: Math.ceil(r.left + 1), right: Math.floor(r.right - 1), y: Math.round(r.top + r.height / 2) };
  })()`);
  const mouse = (type, x) => settings.webContents.sendInputEvent({ type, x, y: slider.y, button: 'left', clickCount: 1,
    modifiers: type === 'mouseMove' ? ['leftButtonDown'] : [] });
  const surfaceBefore = widget.getBounds();
  mouse('mouseDown', slider.left);
  try {
    for (const percent of [55, 100, 145]) {
      if (percent !== 55) mouse('mouseMove', percent === 100 ? Math.round((slider.left + slider.right) / 2) : slider.right);
      const factor = percent / 100;
      await until(widget, `Math.abs(mascot.getBoundingClientRect().width - 190 * ${factor}) < 1 &&
        Math.abs(card.getBoundingClientRect().width - 256 * ${factor}) < 1 &&
        Math.abs(card.getBoundingClientRect().height - 164 * ${factor}) < 1 &&
        Math.abs(document.querySelector('.trail-sm').getBoundingClientRect().width - 26 * ${factor}) < 1`,
        'proportional preview while holding the slider at ' + percent + '%');
      assert.equal(JSON.parse(fs.readFileSync(path.join(profile, 'settings.json'))).scale, 100);
      assert.deepEqual(widget.getBounds(), surfaceBefore, 'scale previews use the same native surface');
    }
    const point = await js(widget, `(() => { const r = card.getBoundingClientRect();
      return [Math.floor(r.right - 5), Math.round(r.top + r.height / 2)]; })()`);
    const hit = await nativeProbe(widget, 'Read', ...point);
    assert.equal(hit.result.split(',')[2], 'True', 'native region covers the enlarged oval');
  } finally {
    mouse('mouseUp', slider.right);
  }
  await until(settings, "acw.initial().then(s => s.settings.scale === 145)", 'released scale is saved');
  assert.equal(JSON.parse(fs.readFileSync(path.join(profile, 'settings.json'))).scale, 145);
}

async function checkAutoQuips(widget, settings) {
  const interval = "at('autoQuipSeconds')";
  assert.equal(await js(settings, interval + '.valueAsNumber'), 60);
  await js(settings, `(async () => {
    await acw.save({ builtInQuips: false, customQuips: [{ bucket: 'idle', text: '定时短句' }] });
    at('autoQuipSeconds').value = '1';
    at('autoQuipSeconds').dispatchEvent(new Event('change'));
  })()`);
  await until(widget, "page === 1 && !bubbleWrap.hidden && quip === '定时短句'", 'automatic custom quip');
  await js(widget, "at('contextTab').click(); at('pin').click()");
  await wait(1200);
  assert.ok(await js(widget, "pinned && page === 0 && !card.hidden"), 'pinned context survives the next interval');
  await js(settings, "at('autoQuips').click()");
  await until(widget, "autoQuipSeconds === 0", 'disable automatic quips');
  await js(widget, "at('close').click()");
  await wait(1200);
  assert.ok(await js(widget, "card.hidden"));
  await js(settings, "acw.save({ autoQuips: true, customQuips: [] })");
  await until(widget, "autoQuipSeconds === 1 && quip === ''", 'empty active library');
  await wait(1200);
  assert.ok(await js(widget, "card.hidden"), 'empty library produces no automatic bubble');
  await js(settings, "acw.save({ builtInQuips: true, attachment: 'host' })");
  await until(widget, "!state.widgetDisplayed && autoQuipSeconds === 0", 'stop automatic quips while hidden');
  await wait(1200);
  await js(settings, "acw.save({ attachment: 'desktop' })");
  await until(widget, "state.widgetDisplayed && autoQuipSeconds === 1", 'restart on return');
  assert.ok(await js(widget, "card.hidden"), 'no missed quip on return');
  await until(widget, "!card.hidden && page === 1 && quip.length > 0", 'next interval after return');
  await js(settings, "acw.save({ autoQuipSeconds: 60 })");
  await js(widget, "cursorAt(null)");
  await until(widget, "card.hidden", 'automatic bubble closes after five seconds');
}

async function checkDragQuips(widget, settings) {
  await js(settings, `acw.save({ autoQuips: false, builtInQuips: false,
    customQuips: [{ bucket: 'drag', text: '拖动测试' }, { bucket: 'idle', text: '日常测试' }] })`);
  await until(widget, "quip === '日常测试'", 'drag fixture ready');
  const drag = roll => js(widget, `(() => {
    const r = mascot.getBoundingClientRect();
    const point = { pointerId: 8, button: 0, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 };
    const send = (type, x) => mascot.dispatchEvent(new PointerEvent(type, { ...point, screenX: x, screenY: 50 }));
    send('pointerdown', 100);
    const random = Math.random;
    let rolls = 0;
    try {
      Math.random = () => { rolls++; return ${roll}; };
      for (const x of [102, 110, 120]) send('pointermove', x);
    } finally { Math.random = random; }
    if (!pressed.dragging) throw new Error('Expected a mascot drag');
    send('pointerup', 120);
    return rolls;
  })()`);
  const speaking = "!bubbleClosed() && page === 1 && at('quip').textContent === '拖动测试'";
  assert.equal(await drag(.9), 1, 'one roll per gesture even with multiple moves');
  assert.ok(await js(widget, 'bubbleClosed()'), 'unsuccessful roll leaves the bubble closed');
  assert.equal(await drag(0), 1);
  await until(widget, speaking, 'successful roll opens the normal quip bubble');
  await until(widget, 'card.hidden', 'drag from closed returns to closed');
  await js(widget, "at('pill').click(); at('pin').click()");
  assert.equal(await drag(.9), 1);
  assert.ok(await js(widget, 'pinned && page === 0'), 'unsuccessful roll preserves context');
  assert.equal(await drag(0), 1);
  await until(widget, speaking, 'drag temporarily replaces the context page');
  await until(widget, 'pinned && !bubbleClosed() && page === 0', 'pinned context restored');
  await js(widget, "at('quipTab').click()");
  await until(widget, "quip === '日常测试'", 'manual quip selected');
  assert.equal(await drag(0), 0, 'existing quip suppresses even the probability roll');
  assert.ok(await js(widget, "page === 1 && quip === '日常测试'"));
  await js(widget, "at('contextTab').click()");
  await drag(0);
  await until(widget, speaking, 'manual takeover fixture');
  await js(widget, "at('quip').click()");
  await wait(1550);
  assert.ok(await js(widget, "page === 1 && pinned && quip === '日常测试'"), 'manual action cancels pending page restoration');
  await js(widget, "at('close').click()");
  await js(settings, "acw.save({ autoQuips: true, builtInQuips: true, customQuips: [] })");
}

async function run() {
  const { boot } = require('../src/main/index.cjs');
  const { widget, openSettings, updateHost } = await boot({ hostRoot: host, trackerEnabled: false });
  const settings = openSettings();
  // Frame and screenshot assertions need the compositor even when another desktop window covers the fixture.
  widget.webContents.setBackgroundThrottling(false);
  settings.webContents.setBackgroundThrottling(false);
  assert.equal(openSettings(), settings);
  assert.equal(settings.isVisible(), false, 'a repeated open waits for the initialized settings frame');
  const safe = window => {
    const preferences = window.webContents.getLastWebPreferences();
    return preferences.contextIsolation && preferences.sandbox && !preferences.nodeIntegration;
  };
  assert.ok(safe(widget) && safe(settings));
  await until(widget, "document.getElementById('pillPercent').textContent === '42%'", 'mini pill percentage');
  await until(settings, "document.getElementById('capacityPreset').value === '1000000' && document.title.endsWith('设置')", 'settings initial value');
  for (let attempt = 0; attempt < 60 && !widget.isVisible(); attempt++) await wait(50);
  assert.ok(widget.isVisible(), 'widget appears once its initial native region is installed');
  assert.equal(await js(widget, "document.getElementById('portrait').naturalWidth"), 1372);
  if (process.argv.includes('--drag-quips-only')) {
    await checkDragQuips(widget, settings);
    assert.deepEqual(errors, []);
    console.log('Drag quip Electron smoke passed.');
    return;
  }
  await checkAutoQuips(widget, settings);
  if (process.argv.includes('--auto-quips-only')) {
    assert.deepEqual(errors, []);
    console.log('Automatic quip Electron smoke passed.');
    return;
  }
  await checkMascotPress(widget, settings);
  await checkNativeMascotDrag(widget, settings);
  await checkDragQuips(widget, settings);
  assert.ok(await js(widget, `(() => {
    const gear = at('settings').getBoundingClientRect();
    const capsule = pill.getBoundingClientRect();
    return Math.abs(gear.right - capsule.right) <= 1 && gear.top >= capsule.bottom && gear.top - capsule.bottom <= 6;
  })()`), 'settings gear sits immediately below the pill on the right');

  await js(widget, "document.getElementById('pill').click()");
  await until(widget, "!document.getElementById('bubble').hidden && document.getElementById('percent').textContent === '42.3%'", 'context page');
  const dimensions = await js(widget, `(function(){
    const {width,height}=document.getElementById('bubble').getBoundingClientRect();
    const md=document.querySelector('.trail-md').getBoundingClientRect();
    const sm=document.querySelector('.trail-sm').getBoundingClientRect();
    const lobe=Boolean(document.querySelector('.oval-path'));
    return {width,height,mdW:md.width,smW:sm.width,lobe};
  })()`);
  assert.ok(dimensions.lobe, 'elliptical lobe SVG path is rendered');
  assert.ok(dimensions.width >= 240 && dimensions.width <= 264);
  assert.ok(dimensions.height >= 156 && dimensions.height <= 172);
  assert.ok(await js(widget, `(() => {
    const b = document.getElementById('compact').getBoundingClientRect();
    const n = document.getElementById('percent').getBoundingClientRect();
    return n.right <= b.left && b.top < n.bottom && getComputedStyle(document.getElementById('percent')).fontSize === '36px';
  })()`));
  assert.ok(dimensions.mdW >= 30 && dimensions.smW >= 20, 'trail bubbles scale proportionally to the oval');
  assert.equal(await js(widget, "document.querySelectorAll('[role=tab]').length"), 2);
  await capture(widget, 'widget-mascot');
  await capture(settings, 'settings-light');
  await js(widget, "at('percent').click()");
  await until(widget, "page === 1 && !at('quipPage').hidden && quip.length > 0", 'clicking the context bubble opens quips');
  const beforeQuip = await js(widget, 'quip');
  await js(widget, "at('quipPage').click()");
  await until(widget, 'quip !== ' + JSON.stringify(beforeQuip), 'clicking quip page background picks another quip');
  await js(widget, "at('contextTab').click()");
  assert.equal(await js(widget, 'page'), 0, 'tab click is handled only by the tab');
  const phases = await js(widget, `(async () => {
    const base = await acw.initial();
    const read = () => [document.getElementById('compact').dataset.phase, document.getElementById('compact').disabled];
    const states = [read()];
    apply({...base, current:{...base.current, context:{...base.current.context, level:'critical', percent:91}}});
    states.push(read());
    for (const phase of ['pending', 'done']) {
      apply({...base, compact:{id:base.current.id, phase, released:8500}});
      states.push(read());
    }
    const message = document.getElementById('detail').textContent;
    apply(base);
    return {states, message};
  })()`);
  assert.deepEqual(phases.states, [['ready',false],['critical',false],['pending',true],['done',true]]);
  assert.match(phases.message, /刚压缩释放 -8.5K/);
  await js(widget, "document.getElementById('compact').click()");
  await until(widget, "document.getElementById('detail').textContent.includes('打开此会话') && !document.getElementById('compact').disabled", 'unconfirmed host fails safely and releases button');
  await js(widget, "document.getElementById('sessionToggle').click()");
  await until(widget, "!document.getElementById('sessions').hidden && document.querySelectorAll('.session-row').length === 10", 'ten monitored sessions');
  await js(widget, "document.querySelectorAll('.session-row')[1].click()");
  await until(widget, "document.getElementById('sessionTitle').textContent === '历史会话切换测试' && document.getElementById('follow').textContent === '锁定' && document.getElementById('percent').textContent === '12.5%'", 'manual session selection');
  await js(widget, "document.getElementById('follow').click()");
  await until(widget, "document.getElementById('percent').textContent === '42.3%' && document.getElementById('follow').textContent === '跟随'", 'automatic session following');
  await js(widget, "document.getElementById('pin').click(); document.getElementById('quipTab').click()");
  await until(widget, "!document.getElementById('quipPage').hidden && document.getElementById('pin').getAttribute('aria-pressed') === 'true' && document.getElementById('quip').textContent.length > 3", 'pinned quip page');
  const quip = await js(widget, `(() => {
    const card = document.getElementById('bubble');
    const {width, height} = card.getBoundingClientRect();
    return {width, height, lobe: Boolean(card.querySelector('.oval-path'))};
  })()`);
  assert.ok(quip.lobe && quip.width >= 240 && quip.height >= 156);
  await capture(widget, 'widget-quip-light');
  await checkLiveScale(widget, settings);

  await js(settings, "document.querySelector('[data-panel=appearance]').click(); document.getElementById('mode').value='hud'; document.getElementById('mode').dispatchEvent(new Event('change')); document.getElementById('theme').value='dark'; document.getElementById('theme').dispatchEvent(new Event('change'))");
  await until(widget, "document.documentElement.dataset.mode === 'hud' && document.getElementById('mascot').hidden && document.documentElement.dataset.dark === 'true'", 'dark HUD mode');
  await until(settings, "document.documentElement.dataset.dark === 'true' && !document.getElementById('appearance').hidden", 'dark appearance settings');
  assert.ok(await js(widget, 'Math.abs(card.getBoundingClientRect().width - 256) < 1'), 'HUD preserves its own bubble size');
  await capture(widget, 'widget-hud');
  await capture(settings, 'settings-dark');
  await js(settings, "document.querySelector('[data-panel=context]').click(); document.getElementById('capacityPreset').value='500000'; document.getElementById('capacityPreset').dispatchEvent(new Event('change'))");
  await js(widget, "document.getElementById('contextTab').click()");
  await until(widget, "document.getElementById('percent').textContent === '84.6%' && document.documentElement.dataset.level === 'high'", 'custom window recalculation');

  await js(settings, "document.querySelector('[data-panel=interaction]').click(); document.getElementById('builtInQuips').click(); document.getElementById('quipText').value='本地短句冒烟'; document.getElementById('quipBucket').value='idle'; document.getElementById('newQuip').requestSubmit()");
  await until(settings, "document.querySelector('.quip-edit.saved input')?.value === '本地短句冒烟'", 'saved local quip editor');
  await js(widget, "document.getElementById('quipTab').click(); document.getElementById('quip').click()");
  await until(widget, "document.getElementById('quip').textContent === '本地短句冒烟'", 'custom click quip');
  await js(widget, "document.getElementById('close').click()");
  await until(widget, "document.getElementById('bubble').hidden", 'close widget bubble');
  await js(settings, "document.querySelector('[data-panel=startup]').click()");
  await until(settings, "document.getElementById('dbStatus').textContent === '可读' && document.getElementById('sessionCount').textContent === '12' && document.getElementById('autostart').disabled", 'diagnostics and isolated profile');

  await checkNativeHit(widget);
  await checkAttachedDrag(widget, settings, updateHost);
  const saved = JSON.parse(fs.readFileSync(path.join(profile, 'settings.json'), 'utf8'));
  assert.equal(saved.mode, 'hud');
  assert.equal(saved.capacity, 500_000);
  assert.equal(saved.theme, 'dark');
  settings.destroy();
  const reopened = openSettings();
  let firstSidebarPixel;
  reopened.webContents.beginFrameSubscription(false, image => {
    if (reopened.isVisible() && !firstSidebarPixel) {
      firstSidebarPixel = image.crop({ x: 5, y: 90, width: 1, height: 1 }).toBitmap();
    }
  });
  try {
    await js(widget, "at('settings').click()");
    for (let i = 0; i < 100 && !firstSidebarPixel; i++) await wait(40);
    assert.equal(firstSidebarPixel?.toString('hex'), '2c2110ff', 'first visible settings frame uses the saved dark sidebar');
  } finally {
    reopened.webContents.endFrameSubscription();
  }
  assert.deepEqual(errors, []);
  console.log('Electron smoke passed: native cross-midline drags with held squeeze, three-state tap cycle, bubble styles, settings coexistence, both visual modes, session controls and host return.');
}

function finish(error) {
  if (error) console.error(error.stack);
  app.once('will-quit', () => {
    try { fs.rmSync(root, { recursive: true, force: true }); } catch {}
    process.exitCode = error ? 1 : 0;
  });
  if (error) app.exit(1);
  else app.quit();
}

const deadline = setTimeout(() => finish(new Error('Electron smoke exceeded 75 seconds')), 75000);
run().then(() => {
  clearTimeout(deadline);
  finish();
}, error => {
  clearTimeout(deadline);
  finish(error);
});
