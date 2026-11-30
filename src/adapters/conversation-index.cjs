'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

function statStamp(file) {
  try {
    const stat = fs.statSync(file, { bigint: true });
    return [stat.mtimeMs, stat.mtimeNs, stat.ctimeNs, stat.size, stat.ino].join(':');
  } catch (error) {
    if (error.code === 'ENOENT') return '';
    throw error;
  }
}

const generic = new Set([
  'antigravity', 'google antigravity', 'new conversation', 'new chat', 'settings', 'projects',
  'agent manager', 'conversation history', 'conversations', 'chat', 'explorer', 'search',
  'open editor', 'playground', '新建会话', '新对话', '设置', '项目', '会话', '搜索', '聊天'
]);

function normalizeTitle(value) {
  return String(value ?? '').normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
}

function titleHint(value) {
  return normalizeTitle(value)
    .replace(/^(?:google )?antigravity\s+[|–—-]\s+/u, '')
    .replace(/\s+[|–—-]\s+(?:google )?antigravity$/u, '');
}

function matchConversation(rows, hints, windowTitle = '') {
  const sources = [{ text: windowTitle, kind: 'window' }, ...(hints || [])];
  const scores = { header: 30, selected: 27, focus: 24, window: 22, ancestor: 6 };
  let best = null;
  for (const source of sources) {
    const hint = titleHint(typeof source === 'string' ? source : source.text);
    if (!hint || generic.has(hint)) continue;
    const prefix = hint.replace(/(?:\.{3}|…)$/u, '').trimEnd();
    const ellipsis = prefix !== hint;
    const priority = scores[source.kind] ?? 0;
    const matches = rows.flatMap(row => {
      const title = normalizeTitle(row.title);
      if (!title || generic.has(title)) return [];
      if (title === hint) return [{ row, score: priority + 100 }];
      if (ellipsis && prefix.length >= 2 && !generic.has(prefix) && title.startsWith(prefix)) {
        return [{ row, score: priority + 75 }];
      }
      const shorter = hint.length < title.length ? hint : title;
      if (!ellipsis && shorter.length >= (/\p{Script=Han}/u.test(shorter) ? 3 : 6) &&
          (hint.includes(title) || title.includes(hint))) {
        return [{ row, score: priority + 45 + Math.min(shorter.length, 25) / 100 }];
      }
      return [];
    }).sort((a, b) => b.score - a.score);
    if (!matches.length || matches[0].score === matches[1]?.score) continue;
    if (!best || matches[0].score > best.score) best = { ...matches[0], ambiguous: false };
    else if (matches[0].score === best.score && matches[0].row.id !== best.row.id) best.ambiguous = true;
  }
  return best && !best.ambiguous ? best.row : null;
}

class ConversationIndex {
  constructor(file, tempRoot = os.tmpdir()) {
    this.file = file;
    this.tempRoot = tempRoot;
    this.rows = [];
    this.stamp = null;
    this.status = 'waiting';
  }

  sourceStamp() {
    const database = statStamp(this.file);
    return database ? database + '/' + statStamp(this.file + '-wal') : '';
  }

  refresh() {
    try {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const stamp = this.sourceStamp();
        if (!stamp) {
          this.status = 'missing';
          this.stamp = null;
          this.rows = [];
          return this.rows;
        }
        if (stamp === this.stamp) {
          this.status = 'ready';
          return this.rows;
        }
        const folder = fs.mkdtempSync(path.join(this.tempRoot, 'acw-index-'));
        try {
          const copy = path.join(folder, 'index.db');
          fs.copyFileSync(this.file, copy);
          try {
            fs.copyFileSync(this.file + '-wal', copy + '-wal');
          } catch (error) {
            if (error.code !== 'ENOENT') throw error;
          }
          if (stamp !== this.sourceStamp()) continue;
          // SQLite may write WAL shared-memory metadata. It only ever opens this private copy.
          const database = new DatabaseSync(copy, { readOnly: true });
          let rows;
          try {
            database.exec('PRAGMA busy_timeout = 150');
            rows = database.prepare(
              "SELECT conversation_id, title, preview, step_count, last_modified_time, status, parent_conversation_id " +
              "FROM conversation_summaries WHERE parent_conversation_id IS NULL OR trim(parent_conversation_id) = '' " +
              "ORDER BY last_modified_time DESC LIMIT 200"
            ).all();
          } finally {
            database.close();
          }
          this.rows = rows.map(row => ({
            id: String(row.conversation_id),
            title: row.title?.trim() || '未命名会话',
            preview: row.preview || '',
            stepCount: row.step_count,
            modifiedAt: row.last_modified_time,
            status: row.status === 'CASCADE_RUN_STATUS_RUNNING' ? 'running' : 'idle'
          }));
          this.stamp = stamp;
          this.status = 'ready';
          return this.rows;
        } finally {
          fs.rmSync(folder, { recursive: true, force: true });
        }
      }
      this.status = 'busy';
    } catch (error) {
      this.status = error.code === 'ENOENT' ? 'busy' : 'unavailable';
    }
    return this.rows;
  }
}

module.exports = { ConversationIndex, matchConversation };
