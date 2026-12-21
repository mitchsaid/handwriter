// Writes weights/hand.npz.js: the weights as a base64 ES module, for static
// hosts that won't serve .npz files. The worker falls back to it on its own.
import { readFile, writeFile } from 'node:fs/promises';
const src = new URL('../weights/hand.npz', import.meta.url);
const b64 = (await readFile(src)).toString('base64');
await writeFile(new URL('../weights/hand.npz.js', import.meta.url), `export default ${JSON.stringify(b64)};\n`);
console.log('wrote weights/hand.npz.js');
