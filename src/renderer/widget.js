'use strict';

const at = id => document.getElementById(id);
const root = document.documentElement;
const stage = at('stage');
const card = at('bubble');
const bubbleWrap = at('bubbleWrap');
const pill = at('pill');
const mascot = at('mascot');
const portrait = at('portrait');
const audio = new widgetAudio.AudioEngine(acw.readAudio);
const pressScale = { x: 1.065, y: .87 };
const minimumPressMs = 36;
const dragQuipChance = 1 / 3;
const systemReducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
portrait.style.setProperty('--press-scale-x', pressScale.x);
portrait.style.setProperty('--press-scale-y', pressScale.y);
let state;
let visuals;
let visualRevision;
let pressed = widgetState.interaction();
let pointerOrigin;
let cancelPress;
let pressStarted;
let pressTimer;
let pointerPoint;
let hovering = false;
let page = 0;
let pinned = false;
let closeTimer;
let exitAnimation;
let nudgeTimer;
let quip = '';
let quipRequest = 0;
let autoQuipTimer;
let autoQuipSeconds = 0;
let dragQuipRequest = 0;
let dragQuipTimer;
let dragBubbleOrigin;
let lastDragQuip = '';
let mood;
let quipLibraryKey;
let priorStep;
let shapeKey;
let layoutKey;
let shapeFramePending = false;
let scaleFactor = 1;
let frame = 'idle';
let frameTimer;
let lastSessionList = '';

function setPage(next, clicked = false, preparedQuip) {
  page = next;
  card.dataset.page = next === 1 ? 'quip' : 'context';
  at('contextPage').hidden = next === 1;
  at('quipPage').hidden = next === 0;
  at('contextTab').setAttribute('aria-selected', String(next === 0));
  at('quipTab').setAttribute('aria-selected', String(next === 1));
  if (next === 1) {
    closeSessions();
    if (preparedQuip === undefined) nextQuip(clicked);
    else displayQuip(preparedQuip);
  }
  refreshHit();
}

function bubbleClosed() {
  return bubbleWrap.hidden || bubbleWrap.inert;
}

function playBubbleFromCurrentFrame(rate) {
  const parts = bubbleWrap.getAnimations({ subtree: true }).filter(animation =>
    animation.animationName === 'oval-in' || animation.animationName === 'dot-in');
  const oval = parts.find(animation => animation.effect.target === card);
  if (!oval) return null; // Reduced motion disables the entrance and exit together.
  const end = oval.effect.getComputedTiming().endTime;
  const position = Math.min(end, Math.max(0, oval.currentTime ?? 0));
  for (const part of parts) {
    // The dots finish entering earlier. Hold their final pose until their turn on rewind.
    const { delay, duration } = part.effect.getTiming();
    part.effect.updateTiming({ endDelay: end - delay - duration });
    part.playbackRate = rate;
    part.play();
    part.currentTime = position;
  }
  return oval;
}

function open(next = 0, preparedQuip) {
  if (exitAnimation) playBubbleFromCurrentFrame(1);
  exitAnimation = null;
  bubbleWrap.inert = false;
  bubbleWrap.hidden = false;
  card.hidden = false;
  at('bubbleTrail').hidden = false;
  pill.setAttribute('aria-expanded', 'true');
  setPage(next, true, preparedQuip);
  scheduleClose();
  scheduleShape();
}

function close() {
  forgetDragQuip();
  if (bubbleClosed()) return;
  bubbleWrap.inert = true;
  pill.setAttribute('aria-expanded', 'false');
  pinned = false;
  at('hoverActions').dataset.pinned = 'false';
  at('pin').setAttribute('aria-pressed', 'false');
  at('pin').title = '固定气泡';
  at('pin').setAttribute('aria-label', '固定气泡');
  closeSessions();
  clearTimeout(closeTimer);
  refreshHit();
  const animation = playBubbleFromCurrentFrame(-1);
  exitAnimation = animation;
  function finish() {
    if (!bubbleWrap.inert || exitAnimation !== animation) return;
    bubbleWrap.hidden = true;
    card.hidden = true;
    at('bubbleTrail').hidden = true;
    bubbleWrap.inert = false;
    exitAnimation = null;
    refreshHit();
    scheduleShape();
  }
  if (animation) animation.finished.then(finish, finish);
  else finish();
}

function scheduleClose() {
  clearTimeout(closeTimer);
  if (!bubbleClosed() && !pinned && !hovering) closeTimer = setTimeout(close, 5000);
}

function closeSessions() {
  at('sessions').hidden = true;
  at('sessionToggle').setAttribute('aria-expanded', 'false');
}

async function nextQuip(clicked = false) {
  const request = ++quipRequest;
  const text = await acw.quip(clicked, quip);
  if (request !== quipRequest) return;
  displayQuip(text);
}

function displayQuip(text) {
  quip = text;
  at('quip').textContent = text || '短句库为空';
}

function canAutoSpeak() {
  return bubbleWrap.hidden && pressed.pointer === null;
}

function syncAutoQuips() {
  const settings = state.settings;
  const seconds = state.widgetDisplayed && settings.mode === 'mascot' && settings.autoQuips
    ? settings.autoQuipSeconds : 0;
  if (seconds === autoQuipSeconds) return;
  autoQuipSeconds = seconds;
  clearInterval(autoQuipTimer);
  autoQuipTimer = undefined;
  if (!seconds) return;
  const timer = setInterval(async () => {
    if (!canAutoSpeak()) return;
    const request = ++quipRequest;
    const gesture = dragQuipRequest;
    const text = await acw.quip(false, quip);
    if (text && timer === autoQuipTimer && request === quipRequest && gesture === dragQuipRequest && canAutoSpeak()) open(1, text);
  }, seconds * 1000);
  autoQuipTimer = timer;
}

function forgetDragQuip() {
  ++dragQuipRequest;
  clearTimeout(dragQuipTimer);
  dragBubbleOrigin = undefined;
}

function restoreAfterDragQuip() {
  const origin = dragBubbleOrigin;
  forgetDragQuip();
  if (origin === 'closed') close();
  if (origin === 'context') {
    setPage(0);
    scheduleClose();
  }
}

async function showDragQuip() {
  if ((!bubbleClosed() && page === 1) || Math.random() >= dragQuipChance) return;
  const request = ++dragQuipRequest;
  const text = await acw.quip('drag', lastDragQuip);
  if (request !== dragQuipRequest || !text || (!bubbleClosed() && page === 1)) return;
  dragBubbleOrigin = bubbleClosed() ? 'closed' : 'context';
  lastDragQuip = text;
  ++quipRequest;
  open(1, text);
}

function updateFrame() {
  if (!state) return;
  const context = state.current?.context;
  clearTimeout(frameTimer);
  const now = Date.now();
  frame = widgetState.mascotFrame(context ?? {}, now);
  if (frame === 'proud') frameTimer = setTimeout(updateFrame, widgetState.celebrationEnd(context) - now);
  const source = visuals?.portrait?.url || '../../assets/mascot/' + frame + '.png';
  if (portrait.getAttribute('src') !== source) portrait.src = source;
  scheduleShape();
}

function showPress(active) {
  clearTimeout(pressTimer);
  mascot.dataset.pressed = String(active);
  if (active) pressStarted = performance.now();
  else if (state) root.dataset.facing = state.facing;
}

function releasePress(click) {
  const remaining = minimumPressMs - (performance.now() - pressStarted);
  if (click && remaining > 0 && root.dataset.motion !== 'off' && !systemReducedMotion.matches) {
    pressTimer = setTimeout(() => showPress(false), remaining);
  } else {
    showPress(false);
  }
}

function fillSessions(rows, selected, mode) {
  const key = JSON.stringify([rows.map(row => [row.id, row.title, row.status, row.context.percent, row.context.level]), selected, mode]);
  if (key === lastSessionList) return;
  lastSessionList = key;
  const list = at('sessions');
  list.replaceChildren();
  for (const row of rows) {
    const item = document.createElement('button');
    const dot = document.createElement('span');
    const title = document.createElement('span');
    const meter = document.createElement('span');
    const fill = document.createElement('i');
    const percentage = document.createElement('span');
    item.type = 'button';
    item.className = 'session-row';
    item.dataset.level = row.context.level;
    item.title = row.title;
    item.setAttribute('aria-current', String(row.id === selected));
    dot.className = 'status-dot ' + row.status;
    title.className = 'row-title';
    title.textContent = row.title;
    meter.className = 'row-meter';
    fill.style.width = Math.min(100, row.context.percent ?? 0) + '%';
    meter.append(fill);
    percentage.className = 'row-percent';
    percentage.textContent = format.percent(row.context.percent, 0);
    item.append(dot, title, meter, percentage);
    item.addEventListener('click', async () => {
      closeSessions();
      await acw.lock(row.id);
      refreshHit();
    });
    list.append(item);
  }
}

function showNudge(text, seconds) {
  at('nudge').textContent = text;
  at('nudge').hidden = state.settings.mode === 'hud';
  root.dataset.nudge = 'true';
  clearTimeout(nudgeTimer);
  nudgeTimer = setTimeout(() => {
    at('nudge').hidden = true;
    root.dataset.nudge = 'false';
  }, seconds * 1000);
}

function setScale(percent) {
  scaleFactor = percent / 100;
  scheduleShape();
}

function apply(next) {
  state = next;
  const settings = next.settings;
  if (settings.mode !== 'mascot' || !next.widgetDisplayed) restoreAfterDragQuip();
  const current = next.current;
  const newChat = next.mode === 'new-chat';
  const context = current?.context;
  const percentage = context?.percent ?? null;
  const progress = Math.min(100, percentage ?? 0);
  const running = current?.status === 'running';
  const compacted = context?.compacted;
  document.title = next.brand;
  root.dataset.dark = String(next.dark);
  root.dataset.mode = settings.mode;
  if (mascot.dataset.pressed !== 'true') root.dataset.facing = next.facing;
  root.dataset.level = context?.level ?? 'idle';
  root.dataset.empty = String(percentage === null);
  root.dataset.motion = next.reducedMotion ? 'off' : 'on';
  setScale(settings.scale);
  mascot.hidden = settings.mode === 'hud';
  pill.hidden = settings.mode !== 'hud' && !settings.miniPill;
  at('pillPercent').textContent = format.percent(percentage, 0);
  const concurrent = next.rows.filter(row => row.status === 'running').length;
  at('concurrent').hidden = !running || concurrent < 2;
  at('concurrent').textContent = '· ' + concurrent;
  at('miniProgress').style.width = progress + '%';
  pill.title = current ? current.title + ' · ' + format.percent(percentage) :
    newChat ? '新对话 · 等待首条消息' : '等待 Antigravity 会话';

  at('sessionDot').className = 'status-dot ' + (current?.status ?? '');
  at('sessionTitle').textContent = current?.title ?? (newChat ? '新对话' : '等待会话');
  at('sessionToggle').title = current?.title ?? '最近会话';
  at('sessionToggle').disabled = !next.rows.length;
  at('follow').textContent = next.mode === 'manual' ? '锁定' : '跟随';
  at('follow').hidden = next.mode !== 'manual';
  at('follow').dataset.locked = String(next.mode === 'manual');
  at('follow').title = { manual: '点击恢复自动跟随', 'auto-ui': '正在跟随 Antigravity 窗口', 'new-chat': '当前为新对话', 'auto-log': '正在跟随最近写入日志的会话' }[next.mode];
  at('follow').disabled = next.mode !== 'manual';
  at('percent').textContent = format.percent(percentage);
  at('progress').style.width = progress + '%';
  const rounds = context?.roundsToLimit;
  const action = next.compact?.id === current?.id ? next.compact : null;
  const phase = action?.phase ?? (compacted ? 'done' : context?.level === 'critical' ? 'critical' : 'ready');
  const button = at('compact');
  button.dataset.phase = phase;
  button.textContent = phase === 'pending' ? '压缩中…' : phase === 'done' ? '✓ 已清爽' : '⚡ 压缩';
  button.disabled = !current || !next.compactTargetAvailable || next.compact?.phase === 'pending' || phase === 'done';
  button.title = '压缩当前打开的 Antigravity 会话';
  const released = action?.released ?? compacted?.released;
  at('detail').textContent = action?.message || (phase === 'done' && released > 0
    ? '刚压缩释放 -' + format.tokens(released) + ' · 剩 ' + format.tokens(context?.remaining)
    : newChat ? '等待首条消息' : percentage == null ? '等待上下文数据' : format.tokens(context.used) + ' / ' + format.tokens(context.capacity) +
      ' · 缓 ' + format.percent(context.cacheHitPercent, 0) + ' · ' + (rounds == null ? '—' : '~' + rounds) + ' 轮');
  at('detail').classList.toggle('compacted', phase === 'done');
  at('detail').title = context?.roundsToWarn == null ? '根据近 3 步平均净增量估算' :
    '距预警线约 ' + context.roundsToWarn + ' 轮 · 距上限约 ' + (rounds ?? '—') + ' 轮';
  fillSessions(next.rows, current?.id, next.mode);

  if (current && priorStep?.id === current.id && context?.stepIndex > priorStep.index &&
      priorStep.index != null && settings.stepNudge && card.hidden) {
    showNudge(compacted ? '释放 ' + format.tokens(compacted.released) : '已更新', settings.nudgeSeconds);
  }
  priorStep = current ? { id: current.id, index: context?.stepIndex } : undefined;
  if (!settings.stepNudge) {
    clearTimeout(nudgeTimer);
    at('nudge').hidden = true;
    root.dataset.nudge = 'false';
  }

  const newMood = compacted ? 'compacted' : context?.level ?? 'idle';
  const libraryKey = JSON.stringify([settings.builtInQuips, settings.customQuips]);
  if (mood !== newMood || libraryKey !== quipLibraryKey) {
    mood = newMood;
    quipLibraryKey = libraryKey;
    if (!dragBubbleOrigin) nextQuip();
  }
  if (visualRevision !== next.portraitRevision) {
    visualRevision = next.portraitRevision;
    const revision = visualRevision;
    acw.visuals().then(value => {
      if (revision !== visualRevision) return;
      visuals = value;
      updateFrame();
      refreshHit();
    });
  }
  audio.configure(settings, next.audioRevision);
  syncAutoQuips();
  updateFrame();
  refreshHit();
}

function scheduleShape() {
  if (shapeFramePending) return;
  shapeFramePending = true;
  requestAnimationFrame(() => {
    shapeFramePending = false;
    root.style.setProperty('--mascot-scale', scaleFactor);
    const stageBounds = stage.getBoundingClientRect();
    const body = at('display');
    const style = getComputedStyle(stage);
    const layout = { width: Math.ceil(stageBounds.width), height: Math.ceil(stageBounds.height),
      bodyWidth: Math.ceil(body.offsetWidth + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)),
      bodyHeight: Math.ceil(body.offsetHeight + parseFloat(style.paddingTop) + parseFloat(style.paddingBottom)) };
    const placement = state?.placement;
    if (placement) {
      const dock = state.settings.dock;
      const area = { x: 0, y: 0, width: placement.width, height: placement.height };
      const bodyBounds = widgetLayout.clampBounds({ width: layout.bodyWidth, height: layout.bodyHeight,
        x: dock === 'right' ? placement.edge - layout.bodyWidth : placement.edge,
        y: placement.bottom - layout.bodyHeight }, area);
      const view = widgetLayout.bubblePlacement(bodyBounds, layout, area, dock);
      root.dataset.dock = view.side;
      root.dataset.below = String(view.lower);
      stage.style.left = view.bounds.x + 'px';
      stage.style.top = view.bounds.y + 'px';
      root.style.setProperty('--display-shift-x', view.shiftX + 'px');
      root.style.setProperty('--display-shift-y', view.shiftY + 'px');
    }
    const display = body.getBoundingClientRect();
    const nextLayoutKey = JSON.stringify(layout);
    if (layoutKey !== nextLayoutKey) {
      layoutKey = nextLayoutKey;
      acw.layout(layout);
    }
    const rects = [];
    function include(x, y, right, bottom) {
      const left = Math.max(0, Math.floor(x));
      const top = Math.max(0, Math.floor(y));
      const width = Math.ceil(right) - left;
      const height = Math.ceil(bottom) - top;
      if (width > 0 && height > 0) rects.push({ x: left, y: top, width, height });
    }
    function box(element, pad = 0) {
      if (!element.getClientRects().length) return;
      const { x, y, width, height } = element.getBoundingClientRect();
      include(x - pad, y - pad, x + width + pad, y + height + pad);
    }
    const zoom = bubbleWrap.currentCSSZoom;
    if (!card.hidden) {
      // Use the resting oval bounds throughout its entrance and exit animations.
      const wrap = bubbleWrap.getBoundingClientRect();
      const top = wrap.top + card.offsetTop * zoom;
      include(wrap.left - 9 * zoom, top - 9 * zoom, wrap.right + 9 * zoom, top + (card.offsetHeight + 9) * zoom);
    }
    if (!at("sessions").hidden) box(at("sessions"), 6 * zoom);
    include(display.x - 10, display.y - 4, display.x + display.width + 10, display.y + display.height + 4);
    box(at("nudge"), 4);
    const trail = at('bubbleTrail');
    if (!trail.hidden) {
      const bounds = trail.getBoundingClientRect();
      for (const dot of trail.children) {
        const y = bounds.y + (root.dataset.below === 'true'
          ? trail.offsetHeight - dot.offsetTop - dot.offsetHeight : dot.offsetTop) * zoom;
        include(bounds.x + (dot.offsetLeft - 5) * zoom, y - 5 * zoom,
          bounds.x + (dot.offsetLeft + dot.offsetWidth + 5) * zoom, y + (dot.offsetHeight + 5) * zoom);
      }
    }

    const key = JSON.stringify(rects);
    if (rects.length && key !== shapeKey) {
      shapeKey = key;
      acw.shape(rects);
    }
  });
}

function portraitHit(point) {
  if (mascot.hidden) return false;
  const mask = visuals?.portrait?.mask ?? visuals?.frameMasks?.[frame];
  const bounds = portrait.getBoundingClientRect();
  if (!mask) return point.x >= bounds.left && point.x < bounds.right && point.y >= bounds.top && point.y < bounds.bottom;
  const scale = Math.min(mascot.offsetWidth / mask.width, mascot.offsetHeight / mask.height);
  const localX = (point.x - bounds.left) * mascot.offsetWidth / bounds.width;
  const localY = (point.y - bounds.top) * mascot.offsetHeight / bounds.height;
  let x = Math.floor((localX - (mascot.offsetWidth - mask.width * scale) / 2) / scale);
  if (root.dataset.facing === 'left') x = mask.width - 1 - x;
  const y = Math.floor((localY - (mascot.offsetHeight - mask.height * scale) / 2) / scale);
  return x >= 0 && y >= 0 && x < mask.width && y < mask.height && mask.alpha[y * mask.width + x] > 32;
}

function refreshHit() {
  const point = pointerPoint;
  const element = point && document.elementFromPoint(point.x, point.y);
  const interactive = Boolean(pressed.pointer !== null || element?.closest('.display, .card'));
  if (hovering !== interactive) {
    hovering = interactive;
    root.dataset.hover = String(hovering);
    scheduleClose();
  }
}

function cursorAt(point) {
  pointerPoint = point;
  refreshHit();
}

function eventPoint(event) {
  return { x: event.clientX, y: event.clientY };
}

function addPointerControl(button, activate) {
  button.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    if (pressed.pointer !== null) {
      if (pressed.pointer !== event.pointerId) return;
      cancelPress?.();
    }
    const origin = eventPoint(event);
    if (button === mascot && !portraitHit(origin)) return;
    ++dragQuipRequest;
    pointerOrigin = origin;
    pressed = widgetState.pointerChange(pressed, { type: 'down', id: event.pointerId, x: event.screenX, y: event.screenY });
    cancelPress = () => finish({ type: 'pointercancel', pointerId: event.pointerId });
    try {
      button.setPointerCapture(event.pointerId);
    } catch (error) {
      if (error.name !== 'NotFoundError' && error.name !== 'InvalidStateError') throw error;
    }
    audio.press();
    if (!mascot.hidden) showPress(true);
    refreshHit();
  });
  button.addEventListener('pointermove', event => {
    if (pressed.pointer !== event.pointerId) return;
    const wasDragging = pressed.dragging;
    pressed = widgetState.pointerChange(pressed, {
      type: 'move', id: event.pointerId, x: event.screenX, y: event.screenY
    });
    if (pressed.dragging) acw.drag(wasDragging ? 'move' : 'start', pointerOrigin);
    if (button === mascot && pressed.dragging && !wasDragging) showDragQuip();
  });
  function finish(event) {
    if (pressed.pointer !== event.pointerId) return;
    const released = event.type === 'pointerup';
    const dragging = pressed.dragging;
    pressed = widgetState.pointerChange(pressed, { type: released ? 'up' : 'cancel', id: event.pointerId });
    cancelPress = null;
    if (mascot.dataset.pressed === 'true') releasePress(released && !dragging);
    if (dragging) {
      acw.drag(released ? 'end' : 'cancel');
      clearTimeout(dragQuipTimer);
      if (released) dragQuipTimer = setTimeout(restoreAfterDragQuip, 1400);
      else restoreAfterDragQuip();
    }
    else if (released) activate();
    audio.release();
    refreshHit();
  }
  button.addEventListener('pointerup', finish);
  button.addEventListener('pointercancel', finish);
  button.addEventListener('lostpointercapture', finish);
  button.addEventListener('click', event => { if (event.detail === 0) activate(); });
}

addPointerControl(pill, () => { if (bubbleClosed()) open(0); else close(); });
addPointerControl(mascot, () => {
  if (bubbleClosed()) open(0);
  else if (page === 0) open(1);
  else close();
});
// Once the user interacts with the bubble, their selection takes precedence over restoration.
card.addEventListener('click', forgetDragQuip, true);
at('pin').addEventListener('click', () => {
  pinned = !pinned;
  at('hoverActions').dataset.pinned = String(pinned);
  at('pin').setAttribute('aria-pressed', String(pinned));
  at('pin').title = pinned ? '取消固定' : '固定气泡';
  at('pin').setAttribute('aria-label', at('pin').title);
  scheduleClose();
});
at('contextTab').addEventListener('click', () => setPage(0));
at('quipTab').addEventListener('click', () => setPage(1));
at('quip').addEventListener('click', () => nextQuip(true));
card.addEventListener('click', event => {
  if (bubbleClosed() || event.target.closest('button, .sessions')) return;
  if (page === 0) setPage(1, true);
  else nextQuip(true);
});
at('close').addEventListener('click', close);
at('sessionToggle').addEventListener('click', () => {
  const list = at('sessions');
  list.hidden = !list.hidden;
  at('sessionToggle').setAttribute('aria-expanded', String(!list.hidden));
  refreshHit();
});
at('follow').addEventListener('click', () => acw.lock(null));
at('compact').addEventListener('click', async () => {
  const id = state.current?.id;
  if (!id || at('compact').disabled) return;
  at('compact').disabled = true;
  try { await acw.compact(id); }
  catch {
    if (state.current?.id === id && state.compactTargetAvailable) {
      at('detail').textContent = '会话数据未就绪，请稍后重试';
      at('compact').disabled = false;
    }
    return;
  }
  apply(state);
});
at('settings').addEventListener('click', () => acw.openSettings());
stage.addEventListener('contextmenu', event => {
  event.preventDefault();
  if (event.target.closest('.card, .pill, .settings') || portraitHit(eventPoint(event))) acw.openSettings();
});
document.addEventListener('mousemove', event => cursorAt(eventPoint(event)));
document.addEventListener('mouseleave', () => cursorAt(null));
for (const type of ['pointerup', 'pointercancel']) {
  document.addEventListener(type, event => {
    if (event.pointerId === pressed.pointer) cancelPress?.();
  });
}
acw.onInputReset(() => {
  restoreAfterDragQuip();
  pointerPoint = null;
  cancelPress?.();
  showPress(false);
  refreshHit();
});
acw.onState(apply);
acw.onCompleted(() => audio.complete());
acw.onScale(setScale);
acw.initial().then(apply);
new MutationObserver(scheduleShape).observe(stage, { subtree: true, attributes: true, attributeFilter: ['hidden'] });
new ResizeObserver(() => {
  refreshHit();
  scheduleShape();
}).observe(stage);
