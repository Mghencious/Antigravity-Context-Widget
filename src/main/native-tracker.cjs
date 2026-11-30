'use strict';

const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');

class NativeTracker {
  constructor(binary, marker, update) {
    this.binary = binary;
    this.marker = marker;
    this.update = update;
    this.last = 0;
    this.timedOutSince = null;
    this.command = '';
    this.stopped = false;
  }

  start() {
    if (this.stopped || this.child) return;
    this.command = '';
    this.last = Date.now();
    this.timedOutSince = null;
    const child = spawn(this.binary, ['--widget-pid=' + process.pid, '--marker=' + this.marker], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore']
    });
    this.child = child;
    child.stdin.on('error', () => {});
    const lines = createInterface({ input: child.stdout });
    lines.on('line', line => {
      try {
        const packet = JSON.parse(line);
        if (packet.type !== 'heartbeat') return;
        this.last = Date.now();
        this.timedOutSince = packet.uia === 'timeout' ? this.timedOutSince ?? this.last : null;
        this.update(packet);
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
      }
    });
    child.once('error', () => this.update(null));
    child.once('close', () => {
      this.child = null;
      this.update(null);
      if (!this.stopped) this.retry = setTimeout(() => this.start(), 4000);
    });
  }

  watchdog() {
    const now = Date.now();
    if (this.child && (now - this.last > 5000 || (this.timedOutSince !== null && now - this.timedOutSince > 12_000))) {
      this.child.kill();
    }
  }

  bind(handle, owner) {
    if (!this.child?.stdin.writable) return;
    const command = 'owner ' + handle + ' ' + owner;
    if (command === this.command) return;
    this.command = command;
    this.child.stdin.write(command + '\n');
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.retry);
    this.child?.stdin.end();
  }
}

module.exports = { NativeTracker };
