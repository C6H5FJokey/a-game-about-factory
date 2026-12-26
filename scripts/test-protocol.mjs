import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { loadContent } from './content.mjs';

const server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, watch: null } });
try {
  const {
    Op, SNAPSHOT_HEADER_WORDS, SNAPSHOT_CELL_WORDS, WORLD_WIDTH, WORLD_HEIGHT, SAVE_VERSION,
  } = await server.ssrLoadModule('/src/generated-content.ts');
  const { SnapshotLayout, attachView } = await server.ssrLoadModule('/src/world-view.ts');
  const { ConstructionSupply } = await server.ssrLoadModule('/src/construction-supply.ts');
  const { progression, selectedRecipe } = await server.ssrLoadModule('/src/model.ts');
  const { beltArrivalData, cargoAt, constructionAvailable, deviceAt, wireLinks, readBlueprints } =
    await server.ssrLoadModule('/src/sim-data.ts');

  const { protocol } = loadContent();
  assert.deepEqual([SNAPSHOT_HEADER_WORDS, SNAPSHOT_CELL_WORDS, WORLD_WIDTH, WORLD_HEIGHT, SAVE_VERSION], [90, 10, 128, 84, 20]);
  for (const [name, code] of Object.entries(protocol.commands)) assert.equal(Op[name], code);

  // Build synthetic 1x1 layout (4 header words + 5 layout cell words + 1 footprint + 1 wire link)
  const layout = new SnapshotLayout(Int32Array.of(
    7, 1, 1, 1,           // revision=7, phase=1, fpCount=1, wlCount=1
    12, 0, 0, 1, 1,       // kind=Smelter, dir=0, terrain=0, ore=1, grid=1
    0, 0, 15,             // Footprint(tile=0, anchor=0, masks=15)
    0, 0, 1,              // WireLink(from=0, to=0, grid=1)
  ), 1, 1);

  const header = Array(90).fill(0);
  // 90 header + 4 bounds + 10 section directory words = 104
  // 0 dynamic tiles (bounds 0,0,0,0) -> ExtraTiles starts at 104
  const grid = [120, 45, 80, 12000, 72000]; // 5 words
  const ground = [0, 1, 11, 5];             // 4 words
  const recipe = [0, 12345, 30, 15];        // 4 words
  const prog = [1, 24, 2, 7, 72, 3, 0, 1];  // 8 words
  const transport = [7, 0, 21, 5, 70, 0, 10, 40, 1, -1, 20, 5, 0, 0, 10, 20, 0]; // 1 + 8 + 8 = 17 words
  const dev0 = [0, 70, 1, 15, 15, 0, 0, 0, 1, 1, 5, 1, 20, 100, 7]; // 10 + 5 = 15 words
  const wh = [0, 5, 42]; // 3 words
  const faults = [0];    // 1 word

  let off = 104;
  const sExtra = off;
  const sGrids = off; off += grid.length;
  const sGround = off; off += ground.length;
  const sRecipes = off; off += recipe.length;
  const sProg = off; off += prog.length;
  const sTrans = off; off += transport.length;
  const sDevs = off; off += dev0.length;
  const sWh = off; off += wh.length;
  const sFaults = off; off += faults.length;
  const sEnd = off;

  const frame = Int32Array.of(
    ...header, 0, 0, 0, 0,
    sExtra, sGrids, sGround, sRecipes, sProg, sTrans, sDevs, sWh, sFaults, sEnd,
    ...grid, ...ground, ...recipe, ...prog, ...transport, ...dev0, ...wh, ...faults,
  );
  attachView(frame, layout);

  assert.equal(progression(frame).slots, 24);
  assert.deepEqual(selectedRecipe(frame, 0), { key: 12345, ticks: 30, power: 15 });
  assert.deepEqual(cargoAt(frame, 0, 0), { location: 0, id: 21, item: 5, identity: 70, from: 0, since: 10, until: 40, blocked: true });
  assert.deepEqual([...beltArrivalData(frame)], [-1, 20, 5, 0, 0, 10, 20, 0]);
  assert.equal(deviceAt(frame, 0)?.modules, 1);
  assert.equal(deviceAt(frame, 0)?.slots[0].count, 20);
  assert.equal(constructionAvailable(frame, 5), 42);
  assert.equal(wireLinks(frame).length, 1);
  assert.deepEqual(readBlueprints(Int32Array.of(0).buffer), []);

  const requests = [];
  const preview = new ConstructionSupply(req => requests.push(req));
  assert.deepEqual(preview.preview(frame, 0, [{ item: 5, count: 10 }]), []);
  assert.equal(requests.length, 1);
  assert.equal(preview.receive(requests[0].request, Int32Array.of(1, 0, 5, 10).buffer), true);
  assert.deepEqual(preview.preview(frame, 0, [{ item: 5, count: 10 }]), [{ tile: 0, used: [{ item: 5, count: 10 }] }]);

  const broken = frame.slice();
  broken[96] = 100; // invalid Ground offset
  assert.throws(() => attachView(broken, layout), /Invalid snapshot section/);

  console.log('Daybreak 2.0 protocol frames verified: commands, layout, wire links, cargo, devices, progression & error checks.');
} finally {
  await server.close();
}
