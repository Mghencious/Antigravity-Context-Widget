'use strict';

class CompactAction {
  constructor() { this.request = null; }

  begin(row, tokenMode, now = Date.now()) {
    if (this.request?.phase === 'pending' || !row || row.context.catchingUp ||
        (this.request?.phase === 'done' && this.request.id === row.id)) return null;
    this.request = {
      id: row.id, phase: 'pending', started: now, expires: now + 90_000, tokenMode,
      used: row.context.used, index: Math.max(row.context.stepIndex ?? -1, row.context.checkpoint?.index ?? -1)
    };
    return this.request;
  }

  fail(request, message, now = Date.now()) {
    if (this.request !== request || request.phase !== 'pending') return;
    Object.assign(request, { phase: 'error', message, expires: now + 8000 });
  }

  update(rows, tokenMode, now = Date.now()) {
    const req = this.request;
    if (!req) return;
    if (now >= req.expires) {
      if (req.phase === 'pending') this.fail(req, '压缩超时，请查看会话后重试', now);
      else this.request = null;
      return;
    }
    const ctx = rows.find(row => row?.id === req.id)?.context;
    if (!ctx || !ctx.checkpoint || ctx.checkpoint.index <= req.index ||
        Date.parse(ctx.checkpoint.at) < req.started - 1000) return;
    if (req.phase === 'pending') Object.assign(req, { phase: 'done', expires: now + 20_000,
      message: '已生成压缩检查点，等待读数' });
    if (req.phase === 'done' && req.released == null && ctx.stepIndex > ctx.checkpoint.index && ctx.used != null) {
      if (req.used == null || tokenMode !== req.tokenMode) {
        req.message = '已压缩，读数口径已变更';
      } else {
        req.released = Math.max(0, req.used - ctx.used);
        req.message = req.released ? '' : '已压缩，本次读数未下降';
      }
    }
  }

  view() {
    if (!this.request) return null;
    const { id, phase, message, released, started } = this.request;
    return { id, phase, message, released, started };
  }
}

module.exports = { CompactAction };
