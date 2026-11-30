'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ConversationIndex, matchConversation } = require('../src/adapters/conversation-index.cjs');
const { Observation } = require('../src/main/observation.cjs');
const { defaults } = require('../src/domain/settings.cjs');
const { temporary, createIndex, put, line, writeLog } = require('./fixtures.cjs');

test('stable read-only snapshot sees uncheckpointed WAL, filters children before limit, and retains unchanged rows', t => {
  const directory = temporary();
  const file = path.join(directory, 'conversation_summaries.db');
  const database = createIndex(file);
  t.after(() => {
    database.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  put(database, { id: 'primary', title: 'Primary conversation', running: true, parent: ' ' });
  database.exec('BEGIN');
  for (let index = 0; index < 205; index += 1) {
    put(database, { id: 'child-' + index, parent: 'primary', title: 'Hidden', modified: '2026-11-24' });
  }
  database.exec('COMMIT');
  const files = [file, file + '-wal', file + '-shm'];
  const before = files.map(name => fs.readFileSync(name));
  const reader = new ConversationIndex(file);
  const first = reader.refresh();
  assert.equal(reader.status, 'ready');
  assert.deepEqual(first.map(row => [row.id, row.status]), [['primary', 'running']]);
  assert.strictEqual(reader.refresh(), first);
  assert.deepEqual(files.map(name => fs.readFileSync(name)), before);
  put(database, { id: 'next', title: 'New idle conversation' });
  assert.equal(reader.refresh().length, 2);
});

test('UIA uses exact, embedded, truncated and normalized titles while avoiding ambiguous or generic hints', () => {
  const rows = [
    { id: 'a', title: 'Ecological window validation' },
    { id: 'b', title: 'Ecological window merge' },
    { id: 'c', title: '检查日志实时读取' },
    { id: 'd', title: 'Projects' }
  ];
  assert.equal(matchConversation(rows, [], 'Antigravity —  Ecological WINDOW validation').id, 'a');
  assert.equal(matchConversation(rows, [{ text: 'Ecological window mer...', kind: 'selected' }]).id, 'b');
  assert.equal(matchConversation(rows, [{ text: '项目 / 检查日志实时读取 / 会话', kind: 'header' }]).id, 'c');
  assert.equal(matchConversation(rows, [{ text: 'Ecological window…', kind: 'selected' }]), null);
  assert.equal(matchConversation(rows, ['Projects', 'New conversation', 'Antigravity']), null);
  assert.equal(matchConversation(rows, [{ text: rows[1].title, kind: 'header' }, { text: rows[0].title, kind: 'focus' }]).id, 'b');
});

test('observation chooses manual, UIA and log freshness in that order', t => {
  const root = temporary();
  const database = createIndex(path.join(root, 'conversation_summaries.db'));
  put(database, { id: 'a', title: 'Log fallback test' });
  put(database, { id: 'b', title: 'Existing historical test' });
  database.close();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  writeLog(root, 'a', line(7, 500_000));
  const old = writeLog(root, 'b', line(4, 100_000));
  fs.utimesSync(old, new Date(10_000), new Date(10_000));
  const observer = new Observation(root);
  assert.equal(observer.update(defaults).current.id, 'a');
  observer.setHost({ hwnd: '10', title: 'Existing historical test', uiHints: [] });
  assert.equal(observer.update(defaults).mode, 'auto-ui');
  assert.equal(observer.update(defaults).current.context.percent, 10);
  observer.lock('a');
  assert.equal(observer.update(defaults).mode, 'manual');
  assert.equal(observer.update(defaults).current.context.percent, 50);
  observer.lock(null);
  assert.equal(observer.update(defaults).current.id, 'b');
});

test('blank and not-yet-indexed conversation pages never borrow a historical reading', t => {
  const root = temporary();
  const database = createIndex(path.join(root, 'conversation_summaries.db'));
  t.after(() => { database.close(); fs.rmSync(root, { recursive: true, force: true }); });
  put(database, { id: 'old', title: 'Historical conversation' });
  writeLog(root, 'old', line(1, 28_825));
  const observer = new Observation(root);
  const host = { hwnd: '10', title: 'Antigravity', uiHints: [{ kind: 'focus', text: 'Historical conversation' }] };
  observer.setHost({ ...host, page: 'new' });
  const blank = observer.update(defaults);
  assert.equal(blank.mode, 'new-chat');
  assert.equal(blank.current, null);
  assert.equal(blank.compactTargetAvailable, false);
  observer.setHost({ ...host, page: 'pending', uia: 'timeout' });
  assert.equal(observer.update(defaults).current, null);
  observer.setHost({ ...host, uia: 'probing' });
  assert.equal(observer.update(defaults).current, null);
  observer.setHost({ ...host, page: 'new' });
  observer.lock('old');
  const locked = observer.update(defaults);
  assert.equal(locked.current.id, 'old');
  assert.equal(locked.compactTargetAvailable, false);
  observer.lock(null);
  const id = 'dad981d7-776b-4b42-9521-943eae82af19';
  observer.setHost({ ...host, page: id });
  assert.equal(observer.update(defaults).current, null);
  put(database, { id, title: 'First message' });
  const now = Date.now() + 2000;
  assert.equal(observer.update(defaults, now).current.context.percent, null);
  writeLog(root, id, line(1, 250_000));
  const ready = observer.update(defaults, now + 2000);
  assert.equal(ready.current.id, id);
  assert.equal(ready.current.context.percent, 25);
  assert.equal(ready.compactTargetAvailable, true);
  observer.setHost({ ...host, page: 'new' });
  assert.equal(observer.update(defaults).current, null);
});
