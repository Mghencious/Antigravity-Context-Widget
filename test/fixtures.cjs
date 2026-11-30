'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

function temporary() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'acw-test-'));
}

function createIndex(file) {
  const database = new DatabaseSync(file);
  database.exec('PRAGMA journal_mode = WAL; CREATE TABLE conversation_summaries (' +
    'conversation_id TEXT PRIMARY KEY, title TEXT, preview TEXT, step_count INTEGER, ' +
    'last_modified_time TEXT, status TEXT, parent_conversation_id TEXT)');
  return database;
}

function put(database, row) {
  database.prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    row.id, row.title, row.preview ?? '', 10, row.modified ?? '2026-11-22T10:00:00Z',
    row.running ? 'CASCADE_RUN_STATUS_RUNNING' : 'CASCADE_RUN_STATUS_IDLE', row.parent ?? null
  );
}

function line(index, input, cache = 0, output = 0, fields = {}) {
  return JSON.stringify({ step_index: index, status: 'DONE', type: 'PLANNER_RESPONSE',
    created_at: '2026-11-22T10:00:00Z', input_tokens: input, cache_read_tokens: cache, output_tokens: output, ...fields });
}

function writeLog(root, id, body, name = 'transcript.jsonl') {
  const directory = path.join(root, 'brain', id, '.system_generated', 'logs');
  fs.mkdirSync(directory, { recursive: true });
  const target = path.join(directory, name);
  fs.writeFileSync(target, body);
  return target;
}

module.exports = { temporary, createIndex, put, line, writeLog };
