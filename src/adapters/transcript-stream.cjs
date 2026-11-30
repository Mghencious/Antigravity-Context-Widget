'use strict';

const fs = require('node:fs');
const path = require('node:path');

const CHUNK_SIZE = 64 * 1024;
const MAX_LINE_BYTES = 8 * 1024 * 1024;
const MAX_POLL_BYTES = 2 * 1024 * 1024;
const TOKEN_FIELDS = ['input_tokens', 'cache_read_tokens', 'output_tokens'];

function parseRecord(line) {
  if (!line.length) return null;
  try {
    const row = JSON.parse(line.toString('utf8'));
    if (row?.status !== 'DONE' || !Number.isSafeInteger(row.step_index) || row.step_index < 0 ||
        typeof row.created_at !== 'string' || !row.created_at) return null;
    const checkpoint = row.type === 'CHECKPOINT' ? { index: row.step_index, at: row.created_at } : null;
    const reply = row.type === 'PLANNER_RESPONSE' && !row.tool_calls?.length && typeof row.content === 'string' && row.content.trim()
      ? { index: row.step_index, at: row.created_at } : null;
    if (!TOKEN_FIELDS.some(key => Number.isSafeInteger(row[key]) && row[key] >= 0)) return { checkpoint, reply };
    const [input, cache, output] = TOKEN_FIELDS.map(key =>
      Number.isSafeInteger(row[key]) && row[key] >= 0 ? row[key] : 0);
    return { checkpoint, reply, step: { index: row.step_index, at: row.created_at, input, cache, output } };
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

function parseStep(line) {
  return parseRecord(line)?.step ?? null;
}

class TranscriptStream {
  constructor(file, { maxLineBytes = MAX_LINE_BYTES } = {}) {
    this.file = file;
    this.maxLineBytes = maxLineBytes;
    this.reset();
  }

  reset() {
    this.identity = '';
    this.offset = 0;
    this.boundary = null;
    this.parts = [];
    this.bytes = 0;
    this.dropping = false;
    this.steps = new Map();
    this.checkpoint = null;
    this.reply = null;
    this.partial = null;
  }

  push(data, complete) {
    if (!this.dropping && data.length) {
      this.bytes += data.length;
      if (this.bytes > this.maxLineBytes) {
        this.parts = [];
        this.dropping = true;
      } else {
        this.parts.push(Buffer.from(data));
      }
    }
    if (!complete) return;
    const record = this.dropping ? null : parseRecord(Buffer.concat(this.parts, this.bytes));
    const step = record?.step;
    if (record?.checkpoint && record.checkpoint.index >= (this.checkpoint?.index ?? -1)) this.checkpoint = record.checkpoint;
    if (record?.reply && record.reply.index >= (this.reply?.index ?? -1)) this.reply = record.reply;
    if (step) {
      this.steps.set(step.index, step);
      if (this.steps.size > 8) this.steps.delete(Math.min(...this.steps.keys()));
    }
    this.parts = [];
    this.bytes = 0;
    this.dropping = false;
    this.partial = null;
  }

  poll(maxBytes = MAX_POLL_BYTES) {
    let descriptor;
    let allocated = 0;
    try {
      descriptor = fs.openSync(this.file, 'r');
      const stat = fs.fstatSync(descriptor);
      const identity = [stat.dev, stat.ino, stat.birthtimeMs].join(':');
      if (identity !== this.identity || stat.size < this.offset) this.reset();
      if (this.boundary && (this.lastMtime !== stat.mtimeMs || this.lastCtime !== stat.ctimeMs)) {
        const current = Buffer.alloc(this.boundary.length);
        fs.readSync(descriptor, current, 0, current.length, this.offset - current.length);
        if (!current.equals(this.boundary)) this.reset();
      }
      this.identity = identity;
      this.lastMtime = stat.mtimeMs;
      this.lastCtime = stat.ctimeMs;
      allocated = Math.min(stat.size - this.offset, maxBytes);
      const buffer = Buffer.allocUnsafe(Math.min(CHUNK_SIZE, allocated));
      let readBytes = 0;
      while (readBytes < allocated) {
        const size = fs.readSync(descriptor, buffer, 0, Math.min(buffer.length, allocated - readBytes), this.offset);
        if (!size) break;
        this.offset += size;
        readBytes += size;
        let start = 0;
        for (let end = buffer.indexOf(10, start); end !== -1 && end < size; end = buffer.indexOf(10, start)) {
          this.push(buffer.subarray(start, end), true);
          start = end + 1;
        }
        this.push(buffer.subarray(start, size), false);
      }
      if (readBytes > 0) {
        this.boundary = Buffer.alloc(Math.min(this.offset, 96));
        fs.readSync(descriptor, this.boundary, 0, this.boundary.length, this.offset - this.boundary.length);
        if (this.offset === stat.size && this.bytes && !this.dropping) {
          this.partial = parseRecord(Buffer.concat(this.parts, this.bytes));
        } else {
          this.partial = null;
        }
      }
      const steps = new Map(this.steps);
      if (this.partial?.step) steps.set(this.partial.step.index, this.partial.step);
      const checkpoint = this.partial?.checkpoint?.index >= (this.checkpoint?.index ?? -1) ? this.partial.checkpoint : this.checkpoint;
      const reply = this.partial?.reply?.index >= (this.reply?.index ?? -1) ? this.partial.reply : this.reply;
      return { exists: true, modified: stat.mtimeMs, pending: this.offset < stat.size, checkpoint, reply, steps: [...steps.values()].sort((a, b) => a.index - b.index) };
    } catch (error) {
      if (error.code === 'ENOENT') this.reset();
      else if (!['EACCES', 'EPERM', 'EBUSY'].includes(error.code)) throw error;
      return { exists: false, modified: 0, pending: false, steps: [] };
    } finally {
      if (descriptor !== undefined) fs.closeSync(descriptor);
    }
  }
}

class TranscriptSource {
  constructor(brain) {
    this.brain = brain;
    this.streams = new Map();
  }

  files(id) {
    if (typeof id !== 'string' || !/^[a-z0-9_-]{1,128}$/i.test(id)) return [];
    const location = path.join(this.brain, id, '.system_generated', 'logs');
    return ['transcript.jsonl', 'transcript_full.jsonl'].map(name => path.join(location, name));
  }

  inspect(id) {
    for (const file of this.files(id)) {
      try {
        const stat = fs.statSync(file);
        if (stat.isFile() && stat.size > 0) return { file, modified: stat.mtimeMs, size: stat.size };
      } catch (error) {
        if (!['ENOENT', 'EACCES', 'EPERM', 'EBUSY'].includes(error.code)) throw error;
      }
    }
    return { file: null, modified: 0, size: 0 };
  }

  poll(id, maxBytes) {
    let result = { exists: false, modified: 0, pending: false, steps: [] };
    let replyOnly = null;
    for (const file of this.files(id)) {
      if (!this.streams.has(file)) this.streams.set(file, new TranscriptStream(file));
      result = this.streams.get(file).poll(maxBytes);
      if (result.pending || result.steps.length || result.checkpoint) {
        if (replyOnly && (!result.reply || replyOnly.reply.index > result.reply.index)) result.reply = replyOnly.reply;
        return result;
      }
      if (result.reply && (!replyOnly || result.reply.index > replyOnly.reply.index)) replyOnly = result;
    }
    return replyOnly ?? result;
  }

  retain(ids) {
    const active = new Set(ids.flatMap(id => this.files(id)));
    for (const file of this.streams.keys()) {
      if (!active.has(file)) this.streams.delete(file);
    }
  }
}

module.exports = { TranscriptStream, TranscriptSource, parseStep };
