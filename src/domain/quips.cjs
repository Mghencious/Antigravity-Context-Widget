'use strict';

const library = require('../../assets/quips/zh-CN.json');

function pickQuip(settings, context, { clicked = false, dragged = false, previous, random = Math.random, date = new Date() } = {}) {
  const mood = context.compacted ? 'compacted' : context.level ?? 'idle';
  const buckets = dragged ? ['drag'] : [...new Set([clicked ? 'idle' : mood, mood, 'idle'])];
  for (const bucket of buckets) {
    const pools = [bucket];
    if (bucket === 'idle') {
      const hour = date.getHours();
      if (hour >= 6 && hour < 11) pools.push('morning');
      if ((hour >= 11 && hour < 14) || (hour >= 17 && hour < 20)) pools.push('mealtime');
      if (hour >= 21 || hour < 2) pools.push('lateNight');
      if (date.getDay() === 4) pools.push('thursday');
    }
    const entries = settings.customQuips.filter(item => item.enabled && pools.includes(item.bucket)).map(item => item.text);
    if (settings.builtInQuips) entries.push(...pools.flatMap(key => library[key] || []));
    if (!entries.length) continue;
    const unique = [...new Set(entries)];
    const alternatives = unique.filter(entry => entry !== previous);
    const choices = alternatives.length ? alternatives : unique;
    return choices[Math.floor(random() * choices.length)];
  }
  return '';
}

module.exports = { pickQuip };
