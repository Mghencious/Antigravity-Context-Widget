'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { once } = require('node:events');

const binary = name => path.join(__dirname, '..', 'build', 'native', name + '.exe');
const windows = process.platform === 'win32';

test('both .NET Windows helpers run their self-test', { skip: !windows }, () => {
  for (const name of ['HostTracker', 'HostLinkWatcher']) {
    const text = execFileSync(binary(name), ['--self-test'], { windowsHide: true, encoding: 'utf8', timeout: 4000 });
    assert.deepEqual(JSON.parse(text), { type: 'self-test', ok: true });
  }
});

test('tracker sends multiple valid read-only heartbeats and exits when the parent closes stdin', { skip: !windows, timeout: 8000 }, async t => {
  const child = spawn(binary('HostTracker'), ['--observe'], { windowsHide: true });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  const complete = once(child, 'exit');
  const lines = createInterface({ input: child.stdout });
  let count = 0;
  lines.on('line', line => {
    const packet = JSON.parse(line);
    assert.equal(packet.type, 'heartbeat');
    assert.equal(typeof packet.foregroundSwitch, 'boolean');
    assert.equal(typeof packet.hostInContext, 'boolean');
    assert.equal(packet.settingsInContext, false, 'a read-only observer without a widget PID cannot claim settings focus');
    if (packet.foregroundSwitch || packet.minimized) assert.equal(packet.hostInContext, false);
    assert.ok(!packet.foreground || !packet.foregroundSwitch);
    assert.match(packet.hwnd, /^\d+$/);
    assert.equal(packet.owner, '0');
    assert.ok(Array.isArray(packet.uiHints));
    if (packet.bounds) {
      assert.ok(packet.bounds.width > 0);
      assert.ok(packet.bounds.height > 0);
    }
    if (++count === 3) child.stdin.end();
  });
  const [code, signal] = await complete;
  assert.deepEqual([code, signal], [0, null]);
  assert.ok(count >= 3);
});
