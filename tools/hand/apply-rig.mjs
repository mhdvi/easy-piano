// Copies the measured joints from tools/hand/hand-rig.json into the SPECS table of src/three/HandRig.ts.
// Run after export_hand.py: node tools/hand/apply-rig.mjs
import { readFileSync, writeFileSync } from 'node:fs';
const rig = JSON.parse(readFileSync(new URL('./hand-rig.json', import.meta.url), 'utf8'));
const file = new URL('../../src/three/HandRig.ts', import.meta.url);
let src = readFileSync(file, 'utf8');
const start = src.indexOf('const SPECS: ChainSpec[] = [');
const end = src.indexOf('\n];', start);
let table = src.slice(start, end);
const blocks = table.split(/(?=\n  \{)/); // header + one block per chain
if (blocks.length !== 6) throw new Error('unexpected SPECS layout');
rig.chains.forEach((c, i) => {
  let b = blocks[i + 1];
  const set = (key, val) => {
    const re = new RegExp(key + String.raw`: \[[^\]]*\]`);
    if (!re.test(b)) throw new Error(`no ${key} in chain ${i}`);
    b = b.replace(re, `${key}: [${val.join(', ')}]`);
  };
  set('pos', c.pos);
  set('frame', c.frame);
  set('lens', c.lens);
  set('bind', c.bind);
  blocks[i + 1] = b;
});
src = src.slice(0, start) + blocks.join('') + src.slice(end);
writeFileSync(file, src);
console.log('updated HandRig.ts SPECS from hand-rig.json');
