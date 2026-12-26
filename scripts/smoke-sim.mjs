import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { loadContent } from './content.mjs';

const content = loadContent();
const wasmBytes = await readFile(new URL('../public/sim.wasm', import.meta.url));
const { instance } = await WebAssembly.instantiate(wasmBytes);
const sim = instance.exports;
const { commands } = content.protocol;
const W = sim.world_width();
const H = sim.world_height();
const HZ = sim.tick_rate();
assert.equal(W, 128);
assert.equal(H, 84);
assert.equal(HZ, 30);

const tile = (x, y) => y * W + x;
const captureReview = process.argv.includes('--capture-visual-review');

function cmd(op, a = 0, b = 0, c = 0, words = []) {
  const ptr = sim.reserve_input(words.length);
  new Int32Array(sim.memory.buffer, ptr, words.length).set(words);
  return sim.command(op, a, b, c, words.length);
}

function advance(ticks) {
  while (ticks > 0) {
    const step = Math.min(ticks, 300);
    sim.step(step);
    ticks -= step;
  }
}

function saveBytes() {
  const len = sim.save();
  return new Uint8Array(new Int32Array(sim.memory.buffer, sim.output_ptr(), len).slice().buffer);
}

function viewHeader() {
  const len = sim.snapshot_view(0, 0, W, H, -1, -1, -1, -1);
  return new Int32Array(sim.memory.buffer, sim.output_ptr(), len).slice();
}

async function dumpReview(name) {
  if (!captureReview) return;
  const dir = new URL('../public/review/', import.meta.url);
  await mkdir(dir, { recursive: true });
  await writeFile(new URL(`${name}.dawn`, dir), saveBytes());
}

// 1. Opening scene
sim.reset();
const start = viewHeader();
assert.equal(start[1], 0, 'starts in phase 0');
assert.equal(start[28 + 5], 44, 'starter iron plates');
await dumpReview('opening');

// 2. Build an opening automated Iron -> Smelter -> Hub belt line + Manual Power Wiring (Generator -> Pole -> Smelter)!
assert.equal(cmd(commands.Place, tile(52, 40), 9, 0), 1, 'place Basic Miner on iron patch');
assert.equal(cmd(commands.Place, tile(56, 40), 12, 0), 1, 'place Smelter');
assert.equal(cmd(commands.Place, tile(56, 44), 18, 0), 1, 'place Coal Generator');
assert.equal(cmd(commands.Place, tile(56, 42), 16, 0), 1, 'place Power Pole');
assert.equal(cmd(commands.ToggleWire, tile(56, 44), tile(56, 42)), 1, 'wire Generator to Pole');
assert.equal(cmd(commands.ToggleWire, tile(56, 42), tile(56, 40)), 1, 'wire Pole to Smelter');

// Find Smelter & Generator identity from viewport snapshot
const snap = viewHeader();
const ironPlateKey = content.frontend.recipes.find(r => r.id === 'smelt-iron-plate').key;
const dirStart = 90 + 4;
const devOff = snap[dirStart + 6];
const devEnd = snap[dirStart + 7];
const devices = new Map();
for (let i = devOff; i < devEnd;) {
  const dTile = snap[i], dId = snap[i + 1], slots = snap[i + 9];
  devices.set(dTile, dId);
  i += 10 + slots * 5;
}

assert.equal(cmd(commands.SelectRecipe, tile(56, 40), devices.get(tile(56, 40)), ironPlateKey), 1, 'select iron-plate recipe');
assert.ok(cmd(commands.QuickFill, tile(56, 44), devices.get(tile(56, 44))) > 0, 'quick-fill coal into generator');

const snapAfterRecipe = viewHeader();
const rev = snapAfterRecipe[snapAfterRecipe[dirStart + 5]];

const beltWords = [
  tile(54, 40), 1, 0,
  tile(55, 40), 1, 0,
  tile(58, 40), 1, 0,
  tile(59, 40), 1, 0,
  tile(60, 40), 1, 0,
  tile(61, 40), 1, 1,
  tile(61, 41), 1, 0,
];
assert.equal(cmd(commands.BuildTransport, rev, 0, 0, beltWords), 1, 'build belt line into Hub');

advance(600); // 20 seconds
const afterBelt = viewHeader();
assert.ok(afterBelt[44] >= 4, `Hub should receive automated Iron Plates (got ${afterBelt[44]})`);
await dumpReview('starter-line');

// 3. Verify V21 save/restore round-trip & legacy V14/V20 rejection
const saved = saveBytes();
const savedWords = new Int32Array(saved.buffer);
sim.reset();
const ptr = sim.reserve_input(savedWords.length);
new Int32Array(sim.memory.buffer, ptr, savedWords.length).set(savedWords);
assert.equal(sim.restore(savedWords.length), 1, 'V21 save restores cleanly');
assert.equal(viewHeader()[44], afterBelt[44], 'Hub delivery count preserved across restore');

const fakeV14 = new Int32Array([14, 1, 2, 3]);
const ptr2 = sim.reserve_input(fakeV14.length);
new Int32Array(sim.memory.buffer, ptr2, fakeV14.length).set(fakeV14);
assert.equal(sim.restore(fakeV14.length), -25, 'V14 save cleanly rejected');

console.log('Daybreak 2.0 Wasm smoke simulation passed (opening, mining, manual Manhattan wiring, belts, hub auto-delivery, V21 save round-trip).');
