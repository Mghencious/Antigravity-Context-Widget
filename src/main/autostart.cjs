'use strict';

const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const path = require('node:path');
const fs = require('node:fs');
const brand = require('../shared/brand.cjs');
const { writeAtomic } = require('../shared/atomic-store.cjs');

const execute = promisify(execFile);
const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const options = { windowsHide: true, timeout: 6500 };

function quote(value) {
  return '"' + value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/g, '$1$1') + '"';
}

class Autostart {
  constructor({ binary, executable, project, directory, marker, allowed }) {
    this.binary = binary;
    this.allowed = allowed;
    this.enabled = false;
    this.file = path.join(directory, 'host-link.txt');
    this.configuration = [executable, project ?? '', directory, marker].join('\n') + '\n';
    this.args = ['--config=' + this.file];
  }

  async read() {
    if (!this.allowed) return false;
    try {
      await execute('reg.exe', ['query', key, '/v', brand.runValue], options);
      this.enabled = true;
    } catch (error) {
      if (error.code !== 1) throw error;
      this.enabled = false;
    }
    return this.enabled;
  }

  start() {
    writeAtomic(this.file, this.configuration);
    const { spawn } = require('node:child_process');
    return new Promise((resolve, reject) => {
      const watcher = spawn(this.binary, this.args, {
        cwd: path.dirname(this.binary),
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      });
      watcher.once('error', reject);
      watcher.once('spawn', () => {
        watcher.unref();
        resolve();
      });
    });
  }

  async set(enabled) {
    if (!this.allowed) throw new Error('使用默认配置目录时可启用系统登录联动');
    const wasEnabled = await this.read();
    if (enabled) {
      if (!fs.existsSync(this.binary)) throw new Error('找不到 Windows 联动守护程序');
      const command = [quote(this.binary), ...this.args.map(quote)].join(' ');
      if (command.length >= 260) throw new Error('Windows 启动项命令过长，请从较短的路径运行挂件');
      await execute('reg.exe', ['add', key, '/v', brand.runValue, '/t', 'REG_SZ', '/d', command, '/f'], options);
      try {
        await this.start();
      } catch (error) {
        if (!wasEnabled) await execute('reg.exe', ['delete', key, '/v', brand.runValue, '/f'], options);
        throw error;
      }
    } else {
      if (wasEnabled) await execute('reg.exe', ['delete', key, '/v', brand.runValue, '/f'], options);
      fs.rmSync(this.file, { force: true });
      if (fs.existsSync(this.binary)) await execute(this.binary, ['--stop'], options);
    }
    return this.read();
  }
}

module.exports = { Autostart, quote };
