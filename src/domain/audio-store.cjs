'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { writeAtomic } = require('../shared/atomic-store.cjs');

const MAX_AUDIO_BYTES = 12 * 1024 * 1024;
const formats = ['wav', 'mp3', 'ogg', 'm4a', 'aac', 'flac', 'webm'];

function readLimited(file, limit) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    if (size < 1 || size > limit) throw new Error('文件为空或超过大小限制');
    const bytes = Buffer.alloc(size);
    let offset = 0;
    while (offset < size) {
      const count = fs.readSync(fd, bytes, offset, size - offset, offset);
      if (!count) throw new Error('读取期间文件发生变化');
      offset += count;
    }
    return bytes;
  } finally {
    fs.closeSync(fd);
  }
}

class AudioStore {
  constructor(directory) {
    this.directory = directory;
    this.cache = new Map();
  }

  file(slot) {
    if (slot !== 'press' && slot !== 'release') throw new Error('无效的音效槽位');
    return path.join(this.directory, slot + '.audio');
  }

  state() {
    return { press: fs.existsSync(this.file('press')), release: fs.existsSync(this.file('release')) };
  }

  get(slot) {
    const file = this.file(slot);
    if (!this.cache.has(slot)) {
      try {
        this.cache.set(slot, readLimited(file, MAX_AUDIO_BYTES));
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return null;
      }
    }
    return Uint8Array.from(this.cache.get(slot));
  }

  load(file) {
    if (!formats.includes(path.extname(file).slice(1).toLowerCase())) throw new Error('不支持该音频格式');
    return readLimited(file, MAX_AUDIO_BYTES);
  }

  save(slot, bytes) {
    writeAtomic(this.file(slot), bytes);
    this.cache.set(slot, Buffer.from(bytes));
  }

  clear(slot) {
    fs.rmSync(this.file(slot), { force: true });
    this.cache.delete(slot);
  }
}

module.exports = { AudioStore, readLimited, formats };
