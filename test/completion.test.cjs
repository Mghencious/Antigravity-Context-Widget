'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Observation } = require('../src/main/observation.cjs');
const { defaults } = require('../src/domain/settings.cjs');
const { createIndex, line, put, temporary, writeLog } = require('./fixtures.cjs');

test('only new final replies in idle conversations announce completion, once per reply', t => {
  const root = temporary();
  const db = createIndex(path.join(root, 'conversation_summaries.db'));
  t.after(() => { db.close(); fs.rmSync(root, { recursive: true, force: true }); });
  put(db, { id: 'one', title: 'one' });
  const file = writeLog(root, 'one', line(1, 10, 0, 2, { content: 'old reply' }) + '\n');
  const completed = [];
  const observer = new Observation(root, id => completed.push(id));
  let now = Date.now();
  const poll = () => observer.update(defaults, now += 1500);
  poll();
  const append = (index, fields) => fs.appendFileSync(file, line(index, 10, 0, 2, fields) + '\n');
  append(2, { type: 'CHECKPOINT', content: 'summary' });
  append(3, { content: 'working', tool_calls: [{}] });
  poll();
  db.exec("UPDATE conversation_summaries SET status='CASCADE_RUN_STATUS_RUNNING'");
  append(4, { content: 'finished' });
  poll();
  assert.deepEqual(completed, []);
  db.exec("UPDATE conversation_summaries SET status='CASCADE_RUN_STATUS_IDLE'");
  poll();
  poll();
  assert.deepEqual(completed, ['one']);
  append(5, { content: 'next final reply' });
  poll();
  assert.deepEqual(completed, ['one', 'one']);
});
