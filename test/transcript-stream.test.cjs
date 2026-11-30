'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { TranscriptStream, TranscriptSource } = require('../src/adapters/transcript-stream.cjs');
const { temporary, line, writeLog } = require('./fixtures.cjs');

test('checkpoint without token counts survives later token records and does not replace the latest reading', t => {
  const dir = temporary();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const at = new Date().toISOString();
  const marker = JSON.stringify({ step_index: 3, status: 'DONE', type: 'CHECKPOINT', created_at: at });
  const file = writeLog(dir, 'one', line(2, 20000) + '\n' + marker);
  const source = new TranscriptSource(path.join(dir, 'brain'));
  const first = source.poll('one');
  assert.deepEqual(first.checkpoint, { index: 3, at });
  assert.equal(first.steps.at(-1).input, 20000);
  fs.appendFileSync(file, '\n' + line(4, 10000) + '\n');
  assert.deepEqual(source.poll('one').checkpoint, first.checkpoint);
});

test('JSONL reads incrementally through byte and line boundaries, preserves highest indices and ignores unfinished work', t => {
  const directory = temporary();
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'transcript');
  const partial = line(12, 80, 400, 20, { content: '中文隔断' });
  const bytes = Buffer.from(partial);
  fs.writeFileSync(file, [line(1, 100), line(99, 40, 1, 3, { status: 'RUNNING' }), '{invalid}', line(8, 20)].join('\r\n') + '\n');
  fs.appendFileSync(file, bytes.subarray(0, bytes.length - 5));
  const stream = new TranscriptStream(file);
  assert.equal(stream.poll(17).pending, true);
  let result;
  do { result = stream.poll(31); } while (result.pending);
  assert.deepEqual(result.steps.map(row => row.index), [1, 8]);
  fs.appendFileSync(file, bytes.subarray(bytes.length - 5));
  assert.equal(stream.poll().steps.at(-1).index, 12);
  fs.appendFileSync(file, '\n' + line(6, 5) + '\n');
  result = stream.poll();
  assert.deepEqual(result.steps.map(row => row.index), [1, 6, 8, 12]);
  assert.deepEqual(result.steps.at(-1), { index: 12, at: '2026-11-22T10:00:00Z', input: 80, cache: 400, output: 20 });
});

test('protects against overlong lines, truncate/rewrite and file rotation, and falls back to full log', t => {
  const directory = temporary();
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = writeLog(directory, 'abc', line(8, 20) + '\n' + 'x'.repeat(5000) + '\n' + line(10, 55));
  const stream = new TranscriptStream(file, { maxLineBytes: 512 });
  assert.deepEqual(stream.poll().steps.map(step => step.index), [8, 10]);
  fs.writeFileSync(file, line(1, 5));
  assert.deepEqual(stream.poll().steps.map(step => step.index), [1]);
  fs.writeFileSync(file, line(2, 6) + '\n' + 'z'.repeat(180));
  assert.deepEqual(stream.poll().steps.map(step => step.index), [2]);
  fs.renameSync(file, file + '.1');
  fs.writeFileSync(file, '{}\n');
  writeLog(directory, 'abc', line(19, 5), 'transcript_full.jsonl');
  assert.deepEqual(stream.poll().steps, []);
  const source = new TranscriptSource(path.join(directory, 'brain'));
  assert.equal(source.poll('abc').steps.at(-1).index, 19);
  assert.equal(source.poll('../abc').exists, false);
});
