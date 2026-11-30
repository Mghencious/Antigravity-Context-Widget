'use strict';

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

function clampBounds(bounds, workArea) {
  const width = Math.min(bounds.width, workArea.width);
  const height = Math.min(bounds.height, workArea.height);
  return {
    x: Math.round(clamp(bounds.x, workArea.x, workArea.x + workArea.width - width)),
    y: Math.round(clamp(bounds.y, workArea.y, workArea.y + workArea.height - height)),
    width,
    height
  };
}

function dockBounds(workArea, size, side, host = workArea) {
  const inset = 12;
  return clampBounds({
    ...size,
    x: side === 'left' ? host.x + inset : host.x + host.width - size.width - inset,
    y: host.y + host.height - size.height - inset
  }, workArea);
}

function snapBounds(bounds, workArea, threshold = 24) {
  const next = clampBounds(bounds, workArea);
  const right = workArea.x + workArea.width - next.width;
  const bottom = workArea.y + workArea.height - next.height;
  if (next.x - workArea.x <= threshold) next.x = workArea.x;
  else if (right - next.x <= threshold) next.x = right;
  if (next.y - workArea.y <= threshold) next.y = workArea.y;
  else if (bottom - next.y <= threshold) next.y = bottom;
  return next;
}

// The body is the draggable surface. Reserve room for the bubble even when it is closed.
function bubblePlacement(body, canvas, area, dock) {
  const spareX = canvas.width - body.width;
  const spareY = canvas.height - body.height;
  const left = body.x - area.x;
  const right = area.x + area.width - body.x - body.width;
  const above = body.y - area.y;
  const below = area.y + area.height - body.y - body.height;
  const side = (dock === 'right' ? left : right) >= spareX ? dock : left > right ? 'right' : 'left';
  const lower = above < spareY && below > above;
  const x = side === 'left' ? body.x : body.x - spareX;
  const y = lower ? body.y : body.y - spareY;
  const bounds = clampBounds({ ...canvas, x, y }, area);
  return { bounds, side, lower, shiftX: x - bounds.x, shiftY: y - bounds.y };
}

if (typeof module === 'object' && module.exports) module.exports = { clampBounds, dockBounds, snapBounds, bubblePlacement };
else globalThis.widgetLayout = { clampBounds, bubblePlacement };
