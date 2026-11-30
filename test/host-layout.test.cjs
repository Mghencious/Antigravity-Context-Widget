'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { clampBounds, dockBounds, snapBounds, bubblePlacement } = require('../src/domain/host-layout.cjs');
const { interaction, pointerChange, mascotFrame } = require('../src/domain/state-machine.cjs');

test('host docking and edge snapping keep negative-coordinate displays and handle a larger widget', () => {
  const area = { x: -1600, y: -250, width: 1600, height: 880 };
  const host = { x: -1450, y: -200, width: 1000, height: 600 };
  const size = { width: 240, height: 155 };
  assert.deepEqual(dockBounds(area, size, 'right', host), { ...size, x: -702, y: 233 });
  assert.deepEqual(dockBounds(area, size, 'left', host), { ...size, x: -1438, y: 233 });
  assert.deepEqual(snapBounds({ ...size, x: -1590, y: 471 }, area), { ...size, x: -1600, y: 475 });
  assert.deepEqual(clampBounds({ x: 600, y: -900, width: 2000, height: 155 }, area),
    { x: -1600, y: -250, width: 1600, height: 155 });
});

test('a reserved bubble surface leaves the draggable body at each work area edge', () => {
  const area = { x: -1280, y: -100, width: 1280, height: 800 };
  const canvas = { width: 334, height: 360 };
  for (const x of [-1280, -700, -214]) {
    for (const y of [-100, 120, 526]) {
      const body = { x, y, width: 214, height: 174 };
      const { bounds, side, lower, shiftX, shiftY } = bubblePlacement(body, canvas, area, 'right');
      assert.deepEqual(bounds, clampBounds(bounds, area));
      assert.equal(bounds.x + (side === 'left' ? 0 : canvas.width - body.width) + shiftX, x);
      assert.equal(bounds.y + (lower ? 0 : canvas.height - body.height) + shiftY, y);
      assert.equal(lower, y === -100);
    }
  }
});

test('pointer motion distinguishes press, dragging and cancellation', () => {
  const down = pointerChange(interaction(), { type: 'down', id: 2, x: 7, y: 9 });
  const move = { type: 'move', id: 2, x: 12, y: 16 };
  assert.equal(pointerChange(down, { ...move, x: 8, y: 10 }).pressed, true);
  const dragging = pointerChange(down, move);
  assert.equal(dragging.dragging, true);
  assert.equal(dragging.pressed, true);
  assert.deepEqual(pointerChange(dragging, { type: 'up', id: 2 }), interaction());
  assert.deepEqual(pointerChange(dragging, { type: 'cancel', id: 2 }), interaction());
  assert.equal(mascotFrame({ level: 'critical' }), 'sad');
  assert.equal(mascotFrame({ running: true }), 'idle');
  const context = { running: true, compacted: { at: 10_000 } };
  assert.equal(mascotFrame(context, 13_999), 'proud');
  assert.equal(mascotFrame(context, 14_000), 'idle');
  assert.equal(mascotFrame({}), 'idle');
});
