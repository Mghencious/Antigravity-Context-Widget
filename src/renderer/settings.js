'use strict';

const at = id => document.getElementById(id);
const root = document.documentElement;
const controls = [...document.querySelectorAll('[data-key]')];
const audioControls = [...document.querySelectorAll('[data-audio-action]')];
const audio = new widgetAudio.AudioEngine(acw.readAudio);
const presets = [1000000, 500000, 250000, 200000];
const buckets = {
  idle: '日常与戳猫', high: '预警', critical: '危险', compacted: '压缩后', drag: '拖动猫猫', thursday: '周四彩蛋',
  morning: '早晨（6–11 时）', mealtime: '饭点（11–14、17–20 时）', lateNight: '夜宵（21–次日 2 时）'
};
const databaseStates = { waiting: '等待读取', ready: '可读', missing: '未找到', busy: '等待写入结束', unavailable: '读取失败' };
const uiaStates = { waiting: '等待宿主', probing: '探测中', ready: '可用', timeout: '响应超时', unavailable: '读取失败', offline: '未连接' };
const followModes = { 'auto-ui': '跟随当前会话', 'new-chat': '新对话 · 等待首条消息', 'auto-log': '跟随日志', manual: '手动锁定' };
let statusTimer;
let state;
let visualRevision;
let quipKey = '';
let editingStartup = false;
let saving = Promise.resolve();

function notice(text, error = false) {
  const element = at('notice');
  element.textContent = text;
  element.dataset.error = String(error);
  element.hidden = false;
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => { element.hidden = true; }, 4200);
}

function safe(action) {
  return async event => {
    try {
      await action(event);
    } catch (error) {
      notice(error.message.replace(/^Error invoking remote method '[^']+': Error: /, ''), true);
    }
  };
}

function save(patch) {
  const operation = saving.then(() => acw.save(patch));
  saving = operation.catch(() => {});
  return operation;
}

function populateBuckets(select, selected) {
  for (const [value, label] of Object.entries(buckets)) select.add(new Option(label, value));
  select.value = selected;
}

function updateQuip(index, patch) {
  return save({ customQuips: state.settings.customQuips.map((item, itemIndex) =>
    itemIndex === index ? { ...item, ...patch } : item) });
}

function renderQuips(quips) {
  const key = JSON.stringify(quips);
  if (key === quipKey) return;
  quipKey = key;
  const list = at('quips');
  list.replaceChildren();
  quips.forEach((item, index) => {
    const row = document.createElement('div');
    row.className = 'quip-edit saved';
    const text = document.createElement('input');
    text.type = 'text';
    text.maxLength = 200;
    text.value = item.text;
    text.setAttribute('aria-label', '编辑短句');
    text.addEventListener('change', safe(() => {
      if (!text.value.trim()) {
        text.value = item.text;
        return;
      }
      return updateQuip(index, { text: text.value });
    }));
    const category = document.createElement('select');
    populateBuckets(category, item.bucket);
    category.setAttribute('aria-label', '短句出现时机');
    category.addEventListener('change', safe(() => updateQuip(index, { bucket: category.value })));
    const label = document.createElement('label');
    label.className = 'quip-enabled';
    const on = document.createElement('input');
    on.type = 'checkbox';
    on.checked = item.enabled;
    on.addEventListener('change', safe(() => updateQuip(index, { enabled: on.checked })));
    label.append(on, '启用');
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'quiet';
    remove.textContent = '删除';
    remove.addEventListener('click', safe(() => save({ customQuips: state.settings.customQuips.filter((_item, itemIndex) => itemIndex !== index) })));
    row.append(text, category, label, remove);
    list.append(row);
  });
  at('newQuip').querySelector('button').disabled = quips.length >= 200;
}

function updateRange(control) {
  document.querySelector('output[for="' + control.id + '"]').value = control.value + control.dataset.unit;
}

function apply(next) {
  const lastCapacity = state?.settings.capacity;
  const lastQuipSeconds = state?.settings.autoQuipSeconds;
  state = next;
  document.title = next.brand + ' · 设置';
  at('brand').textContent = next.brand;
  root.dataset.dark = String(next.dark);
  root.dataset.motion = next.reducedMotion ? 'off' : 'on';
  const settings = next.settings;
  at('critical').min = settings.warn + 1;
  for (const control of controls) {
    if (control.type === 'checkbox') control.checked = settings[control.dataset.key];
    else if (document.activeElement !== control || control.type !== 'range') control.value = settings[control.dataset.key];
    if (control.type === 'range') updateRange(control);
  }
  if (lastCapacity !== settings.capacity) {
    const preset = presets.includes(settings.capacity);
    at('capacityPreset').value = preset ? String(settings.capacity) : 'custom';
    at('capacityCustom').value = settings.capacity;
    at('capacityCustomRow').hidden = preset;
  }
  at('nudgeSeconds').disabled = !settings.stepNudge;
  if (lastQuipSeconds !== settings.autoQuipSeconds) at('autoQuipSeconds').value = settings.autoQuipSeconds;
  at('autoQuipSeconds').disabled = !settings.autoQuips;
  at('miniPill').disabled = settings.mode === 'hud';
  at('scale').disabled = settings.mode === 'hud';
  at('artName').textContent = next.customMascot ? '本地自定义立绘' : '默认立绘';
  at('clearMascot').disabled = !next.customMascot;
  if (visualRevision !== next.portraitRevision) {
    visualRevision = next.portraitRevision;
    const revision = visualRevision;
    acw.visuals().then(visuals => {
      if (revision === visualRevision) at('mascotPreview').src = visuals.portrait?.url || '../../assets/mascot/idle.png';
    });
  }
  renderQuips(settings.customQuips);
  audio.configure(settings, next.audioRevision);
  for (const slot of ['press', 'release']) at(slot + 'State').textContent = next.customAudio[slot] ? '已导入本地音效' : '使用合成音';
  for (const button of audioControls) {
    if (button.dataset.audioAction === 'clear') button.disabled = !next.customAudio[button.dataset.slot];
  }
  at('autostart').disabled = !next.autostart.allowed || editingStartup;
  if (!editingStartup) at('autostart').checked = next.autostart.enabled;
  at('startupHint').textContent = next.autostart.allowed
    ? 'Windows 登录后，守护程序会在 Antigravity 启动时打开挂件。' : '使用默认配置目录启动挂件后可设置 Windows 联动。';
  at('widgetShortcut').textContent = next.shortcuts.widget;
  at('settingsShortcut').textContent = next.shortcuts.settings;
  const diagnostic = next.diagnostics;
  at('dbStatus').textContent = databaseStates[diagnostic.database] ?? diagnostic.database;
  at('brainStatus').textContent = diagnostic.brain ? '已找到' : '未找到';
  at('sessionCount').textContent = String(diagnostic.count);
  at('uiaStatus').textContent = uiaStates[diagnostic.uia] ?? diagnostic.uia;
  at('followMode').textContent = followModes[diagnostic.mode];
}

const navigation = [...document.querySelectorAll('nav button')];
for (const button of navigation) {
  button.addEventListener('click', () => {
    for (const item of navigation) {
      if (button === item) item.setAttribute('aria-current', 'page');
      else item.removeAttribute('aria-current');
      at(item.dataset.panel).hidden = button !== item;
    }
    at('main').scrollTop = 0;
  });
}
for (const control of controls) {
  control.addEventListener('change', safe(async () => {
    const value = control.type === 'checkbox' ? control.checked : control.type === 'range' ? Number(control.value) : control.value;
    const updated = control.id === 'scale' ? await acw.save({ scale: value }) : await save({ [control.dataset.key]: value });
    if (control.type === 'range' && Number(control.value) === value) {
      control.value = updated[control.dataset.key];
      updateRange(control);
    }
  }));
  if (control.type === 'range') control.addEventListener('input', () => updateRange(control));
}
at('scale').addEventListener('input', safe(() => acw.previewScale(at('scale').valueAsNumber)));

at('autoQuipSeconds').addEventListener('change', safe(async event => {
  const input = event.target;
  if (!input.validity.valid) {
    input.value = state.settings.autoQuipSeconds;
    throw new Error('说话间隔请输入 1 到 86400 之间的整数秒');
  }
  await save({ autoQuipSeconds: input.valueAsNumber });
}));

at('capacityPreset').addEventListener('change', safe(async () => {
  const custom = at('capacityPreset').value === 'custom';
  at('capacityCustomRow').hidden = !custom;
  if (custom) at('capacityCustom').select();
  else await save({ capacity: Number(at('capacityPreset').value) });
}));
at('capacityCustom').addEventListener('change', safe(async () => {
  const value = at('capacityCustom').valueAsNumber;
  if (!Number.isSafeInteger(value) || value < 1) {
    at('capacityCustom').value = state.settings.capacity;
    throw new Error('请输入大于零的整数');
  }
  await save({ capacity: value });
}));
at('importMascot').addEventListener('click', safe(() => acw.importMascot()));
at('clearMascot').addEventListener('click', safe(() => acw.clearMascot()));

populateBuckets(at('quipBucket'), 'idle');
at('newQuip').addEventListener('submit', safe(async event => {
  event.preventDefault();
  const input = at('quipText');
  const text = input.value.trim();
  if (!text) return;
  const current = state.settings.customQuips;
  if (current.length >= 200) throw new Error('自定义短句最多 200 条');
  await save({ customQuips: [...current, { text, bucket: at('quipBucket').value, enabled: true }] });
  input.value = '';
  input.focus();
}));
at('preview').addEventListener('click', safe(() => {
  audio.press(true);
  audio.release(true);
}));
for (const button of audioControls) {
  const { audioAction, slot } = button.dataset;
  button.addEventListener('click', safe(async () => {
    if (audioAction === 'clear') return acw.clearAudio(slot);
    if (audioAction === 'preview') return audio.preview(slot);
    const chosen = await acw.chooseAudio(slot);
    if (!chosen) return;
    try {
      await audio.decode(chosen.bytes);
    } catch {
      await acw.finishAudio(chosen.token, false);
      throw new Error('音频无法解码或超过 30 秒');
    }
    await acw.finishAudio(chosen.token, true);
    notice('音效已导入');
  }));
}

at('autostart').addEventListener('change', safe(async event => {
  const enabled = event.target.checked;
  editingStartup = true;
  at('autostart').disabled = true;
  try {
    await acw.autostart(enabled);
  } finally {
    editingStartup = false;
    apply(await acw.initial());
  }
}));
at('copyDiagnostics').addEventListener('click', safe(async () => {
  await acw.copyDiagnostics();
  notice('已复制脱敏报告');
}));
acw.onState(apply);
acw.initial().then(initial => {
  apply(initial);
  // Give Chromium a paint with the saved theme and controls before revealing the HWND.
  requestAnimationFrame(() => requestAnimationFrame(() => acw.settingsPainted()));
});
