'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { ConversationIndex, matchConversation } = require('../adapters/conversation-index.cjs');
const { TranscriptSource } = require('../adapters/transcript-stream.cjs');
const { contextLedger } = require('../domain/context-ledger.cjs');

class Observation {
  constructor(root, onComplete = () => {}) {
    this.root = root;
    this.brain = path.join(root, 'brain');
    this.database = new ConversationIndex(path.join(root, 'conversation_summaries.db'));
    this.transcripts = new TranscriptSource(this.brain);
    this.rows = [];
    this.onComplete = onComplete;
    this.startedAt = Date.now();
    this.replyCursors = new Map();

    this.manual = null;
    this.host = null;
    this.lastScan = 0;
  }

  setHost(host) {
    this.host = host;
  }

  lock(id) {
    if (id !== null && !this.rows.slice(0, 10).some(row => row.id === id) && this.manual !== id) return;
    this.manual = id;
  }

  scan(now) {
    if (now - this.lastScan < 1100) return;
    this.lastScan = now;
    this.rows = this.database.refresh();
    let best = null;
    for (const row of this.rows) {
      const entry = this.transcripts.inspect(row.id);
      if (entry.file && (!best || entry.modified > best.modified)) best = { id: row.id, ...entry };
    }
    this.latest = best?.id ?? null;
  }

  update(settings, now = Date.now()) {
    this.scan(now);
    const locked = this.rows.find(row => row.id === this.manual);
    if (!locked && this.database.status === 'ready') this.manual = null;
    const host = this.host?.hwnd && this.host.hwnd !== '0' ? this.host : null;
    const page = host?.page || (host?.uia === 'probing' ? 'pending' : null);
    let selected = locked;
    let mode = 'manual';
    if (!locked && page) {
      mode = page === 'new' ? 'new-chat' : 'auto-ui';
      // A new conversation may already have a route while its first DB row is pending.
      if (page !== 'new' && page !== 'pending') selected = this.rows.find(row => row.id === page);
    } else if (!locked) {
      const fromUi = host && matchConversation(this.rows, host.uiHints, host.title);
      selected = fromUi || this.rows.find(row => row.id === this.latest) || this.rows[0];
      mode = fromUi ? 'auto-ui' : 'auto-log';
    }
    const ids = [...new Set([selected?.id, ...this.rows.slice(0, 10).map(row => row.id)].filter(Boolean))];
    this.transcripts.retain(ids);
    const contexts = new Map(ids.map(id => {
      const log = this.transcripts.poll(id, id === selected?.id ? undefined : 192 * 1024);
      const reply = log.reply;
      if (log.exists && !log.pending && this.database.status === 'ready') {
        if (!this.replyCursors.has(id)) {
          // Baseline completed history, including a log first read in multiple chunks.
          const historical = reply && Date.parse(reply.at) < this.startedAt;
          this.replyCursors.set(id, historical ? reply.index : -1);
        }
        if (reply && reply.index > this.replyCursors.get(id) && this.rows.find(row => row.id === id)?.status === 'idle') {
          this.replyCursors.set(id, reply.index);
          this.onComplete(id);
        }
      }
      return [id, { ...contextLedger(log.steps, settings, now, log.checkpoint), checkpoint: log.checkpoint ?? null, catchingUp: log.pending }];
    }));
    const rowView = row => ({
      id: row.id,
      title: row.title,
      status: row.status,
      context: contexts.get(row.id)
    });
    return {
      current: selected ? rowView(selected) : null,
      compactTargetAvailable: Boolean(selected && (!page || selected.id === page)),
      mode,
      rows: this.rows.slice(0, 10).map(rowView),
      diagnostics: {
        database: this.database.status,
        brain: fs.existsSync(this.brain),
        count: this.rows.length,
        host: Boolean(this.host && this.host.hwnd !== '0'),
        uia: this.host?.uia ?? 'offline',
        owner: this.host?.ownerOk ?? null,
        mode
      }
    };
  }
}

module.exports = { Observation };
