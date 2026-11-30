import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const directory = path.join(root, 'assets', 'icons');
const mascot = path.join(root, 'assets', 'mascot', 'idle.png');
const sizes = [16, 24, 32, 48, 64, 128, 256];
const colors = { idle: '#36cba3', high: '#ffc268', critical: '#ff7c87' };

async function avatar(size, color) {
  const portrait = await sharp(mascot).trim().resize({
    width: Math.round(size * 1.24), height: Math.round(size * 1.18), fit: 'cover', position: 'north'
  }).png().toBuffer();
  const inner = await sharp(portrait).extract({
    left: Math.round(size * 0.12), top: 0, width: size, height: size
  }).png().toBuffer();
  const layer = Buffer.from('<svg width="' + size + '" height="' + size + '" viewBox="0 0 64 64">' +
    '<rect x="1" y="1" width="62" height="62" rx="17" fill="#203c53"/>' +
    '</svg>');
  const mask = Buffer.from('<svg width="' + size + '" height="' + size + '" viewBox="0 0 64 64">' +
    '<rect x="1" y="1" width="62" height="62" rx="17" fill="white"/></svg>');
  const badge = Buffer.from('<svg width="' + size + '" height="' + size + '" viewBox="0 0 64 64">' +
    '<circle cx="51" cy="51" r="11" fill="#203c53"/><circle cx="51" cy="51" r="7" fill="' + color + '"/></svg>');
  const base = await sharp(layer).composite([{ input: inner }, { input: mask, blend: 'dest-in' }]).png().toBuffer();
  return sharp(base).composite([{ input: badge }]).png().toBuffer();
}

function ico(images) {
  const directory = Buffer.alloc(6 + images.length * 16);
  directory.writeUInt16LE(1, 2);
  directory.writeUInt16LE(images.length, 4);
  let offset = directory.length;
  images.forEach((buffer, index) => {
    const position = 6 + index * 16;
    directory[position] = sizes[index] % 256;
    directory[position + 1] = sizes[index] % 256;
    directory.writeUInt16LE(1, position + 4);
    directory.writeUInt16LE(32, position + 6);
    directory.writeUInt32LE(buffer.length, position + 8);
    directory.writeUInt32LE(offset, position + 12);
    offset += buffer.length;
  });
  return Buffer.concat([directory, ...images]);
}

await fs.mkdir(directory, { recursive: true });
await Promise.all([
  Promise.all(sizes.map(size => avatar(size, colors.idle))).then(images => fs.writeFile(path.join(directory, 'app.ico'), ico(images))),
  ...Object.entries(colors).map(async ([state, color]) =>
    fs.writeFile(path.join(directory, 'tray-' + state + '.png'), await avatar(32, color)))
]);
console.log('Generated app.ico and three original tray states');
