(function (root) {
  'use strict';

  const format = {
    tokens(value) {
      if (!Number.isFinite(value)) return '—';
      if (Math.abs(value) >= 1_000_000) return +(value / 1_000_000).toFixed(2) + 'M';
      if (Math.abs(value) >= 1_000) return +(value / 1_000).toFixed(1) + 'K';
      return String(value);
    },
    percent(value, decimals = 1) {
      return Number.isFinite(value) ? value.toFixed(decimals) + '%' : '—';
    }
  };
  if (typeof module === 'object' && module.exports) module.exports = format;
  else root.format = format;
})(globalThis);
