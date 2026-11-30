(function (root) {
  'use strict';

  function interaction() {
    return { pointer: null, dragging: false, pressed: false };
  }

  function pointerChange(state, event) {
    if (event.type === 'down' && state.pointer === null) {
      return { pointer: event.id, x: event.x, y: event.y, dragging: false, pressed: true };
    }
    if (state.pointer !== event.id) return state;
    if (event.type === 'up' || event.type === 'cancel') return interaction();
    if (event.type === 'move' && !state.dragging &&
        Math.hypot(event.x - state.x, event.y - state.y) >= 6) {
      return { ...state, dragging: true };
    }
    return state;
  }

  const celebrationMs = 4000;
  function celebrationEnd(context) {
    return Math.max(context.compacted?.at ?? 0, Date.parse(context.checkpoint?.at) || 0) + celebrationMs;
  }
  function mascotFrame(context, now = Date.now()) {
    const { level } = context;
    if (level === 'high' || level === 'critical') return 'sad';
    const remaining = celebrationEnd(context) - now;
    return remaining > 0 && remaining <= celebrationMs ? 'proud' : 'idle';
  }

  const api = { interaction, pointerChange, mascotFrame, celebrationEnd };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.widgetState = api;
})(globalThis);
