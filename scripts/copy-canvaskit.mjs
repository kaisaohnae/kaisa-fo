import {copyFileSync, mkdirSync} from 'fs';
import {dirname, join} from 'path';
import {fileURLToPath} from 'url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'node_modules', 'canvaskit-wasm', 'bin');
const dest = join(root, 'public', 'canvaskit');

mkdirSync(dest, {recursive: true});
for (const file of ['canvaskit.js', 'canvaskit.wasm']) copyFileSync(join(src, file), join(dest, file));
console.log('copied canvaskit.js, canvaskit.wasm → public/canvaskit/');
