import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const directory = path.join(root, 'assets', 'icons');
const sizes = [16, 24, 32, 48, 64, 128, 256];

function avatar(size, frame = 'idle') {
  const portrait = path.join(root, 'assets', 'mascot', frame + '.png');
  return sharp(portrait).resize(size, size, {
    fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 }
  }).png().toBuffer();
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
  Promise.all(sizes.map(size => avatar(size))).then(images => fs.writeFile(path.join(directory, 'app.ico'), ico(images))),
  ...['idle', 'high', 'critical'].map(async state =>
    fs.writeFile(path.join(directory, 'tray-' + state + '.png'), await avatar(32, state === 'idle' ? 'idle' : 'sad')))
]);
console.log('Generated transparent portrait icons');
