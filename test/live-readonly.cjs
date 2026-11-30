'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { createInterface } = require('node:readline');
const { DatabaseSync } = require('node:sqlite');
const { app } = require('electron');
const { ConversationIndex, matchConversation } = require('../src/adapters/conversation-index.cjs');
const { TranscriptSource } = require('../src/adapters/transcript-stream.cjs');
const { contextLedger } = require('../src/domain/context-ledger.cjs');
const { defaults } = require('../src/domain/settings.cjs');
const { temporary } = require('./fixtures.cjs');

const root = path.join(os.homedir(), '.gemini', 'antigravity');
const database = path.join(root, 'conversation_summaries.db');
const brain = path.join(root, 'brain');
const tracker = path.join(__dirname, '..', 'build', 'native', 'HostTracker.exe');

async function fingerprint(file) {
  try {
    const stat = fs.statSync(file, { bigint: true });
    const hash = createHash('sha256');
    for await (const bytes of fs.createReadStream(file)) hash.update(bytes);
    return [stat.size.toString(), stat.mtimeNs.toString(), hash.digest('hex')];
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function fingerprints(files) {
  return Promise.all(files.map(fingerprint));
}

function referenceTitles() {
  const folder = temporary();
  const copy = path.join(folder, 'reference.db');
  try {
    fs.copyFileSync(database, copy);
    if (fs.existsSync(database + '-wal')) fs.copyFileSync(database + '-wal', copy + '-wal');
    const reference = new DatabaseSync(copy, { readOnly: true });
    try {
      return reference.prepare('SELECT * FROM conversation_summaries ORDER BY last_modified_time DESC').all()
        .filter(row => !row.parent_conversation_id?.trim())
        .slice(0, 200)
        .map(row => [row.conversation_id, row.title?.trim() || '未命名会话']);
    } finally {
      reference.close();
    }
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

async function referenceTokens(files) {
  for (const file of files) {
    if (!fs.existsSync(file)) continue;
    let latest;
    const input = createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
    for await (const line of input) {
      if (Buffer.byteLength(line) > 8 * 1024 * 1024) continue;
      let row;
      try { row = JSON.parse(line); } catch { continue; }
      if (row?.status !== 'DONE' || !Number.isSafeInteger(row.step_index) || row.step_index < 0 ||
          typeof row.created_at !== 'string' || !row.created_at) continue;
      const fields = [row.input_tokens, row.cache_read_tokens, row.output_tokens];
      if (!fields.some(value => Number.isSafeInteger(value) && value >= 0)) continue;
      if (!latest || row.step_index >= latest.index) {
        latest = {
          index: row.step_index,
          used: fields.reduce((sum, value) => sum + (Number.isSafeInteger(value) && value >= 0 ? value : 0), 0)
        };
      }
    }
    if (latest) return latest;
  }
  return null;
}

async function observeHost() {
  return new Promise((resolve, reject) => {
    const child = spawn(tracker, ['--observe'], { windowsHide: true });
    const lines = createInterface({ input: child.stdout });
    let last = null;
    let count = 0;
    let stopping = false;
    const stop = () => {
      if (stopping) return;
      stopping = true;
      child.stdin.end();
    };
    const timer = setTimeout(stop, 3800);
    const deadline = setTimeout(() => child.kill(), 5500);
    child.on('error', reject);
    child.stdin.on('error', () => {});
    child.on('close', code => {
      clearTimeout(timer);
      clearTimeout(deadline);
      if (code === 0) resolve({ last, count });
      else reject(new Error('HostTracker read-only probe exited with code ' + code));
    });
    lines.on('line', line => {
      last = JSON.parse(line);
      count += 1;
      if (count >= 3 && last.uia === 'ready' && last.uiHints.length) stop();
    });
  });
}

async function check() {
  const native = await observeHost();
  assert.ok(native.count >= 2 && native.last.hwnd !== '0', 'a real Antigravity window must be present');
  assert.equal(native.last.owner, '0', 'the live verification runs the tracker in observation-only mode');
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const index = new ConversationIndex(database);
    const source = new TranscriptSource(brain);
    const rows = index.refresh();
    assert.equal(index.status, 'ready');
    assert.ok(rows.length > 0);
    const files = [database, database + '-wal', database + '-shm', ...rows.flatMap(row => source.files(row.id))];
    const before = await fingerprints(files);
    const titles = referenceTitles();
    const actual = [];
    const expected = [];
    for (const row of rows) {
      let log;
      do { log = source.poll(row.id); } while (log.pending);
      actual.push(contextLedger(log.steps));
      expected.push(await referenceTokens(source.files(row.id)));
    }
    const after = await fingerprints(files);
    if (JSON.stringify(before) !== JSON.stringify(after) || index.sourceStamp() !== index.stamp) continue;
    assert.deepEqual(rows.map(row => [row.id, row.title]), titles, 'all titles match an independent SQL projection');
    const observed = actual.flatMap((context, index) => {
      const reference = expected[index];
      assert.equal(context.stepIndex, reference?.index ?? null);
      assert.equal(context.used, reference?.used ?? null);
      assert.equal(context.percent, reference ? reference.used / defaults.capacity * 100 : null);
      return context.percent === null ? [] : [context.percent];
    });
    assert.ok(observed.length > 0, 'real transcript must include completed token records');
    const match = matchConversation(rows, native.last.uiHints, native.last.title);
    console.log(JSON.stringify({
      topLevelTitlesVerified: titles.length,
      contextReadingsVerified: observed.length,
      withoutTokenRecords: titles.length - observed.length,
      inspectedExistingFilesUnchanged: after.filter(Boolean).length,
      examplePercentages: observed.slice(0, 3).map(value => +value.toFixed(2)),
      trackerHeartbeats: native.count,
      hostMinimized: native.last.minimized,
      uia: native.last.uia,
      uiHintCount: native.last.uiHints.length,
      matchedCurrentHostTitle: Boolean(match)
    }, null, 2));
    return;
  }
  throw new Error('Antigravity files changed during all three concurrent read-only checks');
}

const timeout = setTimeout(() => app.exit(1), 45_000);
check().then(() => { clearTimeout(timeout); app.exit(0); }, error => {
  clearTimeout(timeout);
  console.error(error.message);
  app.exit(1);
});
