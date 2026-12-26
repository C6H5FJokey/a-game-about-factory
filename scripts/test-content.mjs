import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInstance } from 'i18next';
import { loadContent } from './content.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const baseConfig = join(root, 'data/content.config.json');
const base = loadContent(baseConfig);
const work = await mkdtemp(join(tmpdir(), 'daybreak2-content-'));
const json = async p => JSON.parse(await readFile(p, 'utf8'));
async function write(name, val) {
  const file = join(work, name);
  await writeFile(file, JSON.stringify(val));
  return file;
}

try {
  // 1. Verify base dataset integrity
  assert.equal(base.frontend.items.length, 16); // 0=null + 15 items
  assert.equal(base.frontend.machines.length, 24);
  assert.equal(base.frontend.progression.phases.length, 4);
  assert.equal(base.frontend.world.width, 128);
  assert.equal(base.frontend.world.height, 84);

  // 2. Verify data override & reordering stability
  const items = await json(join(root, 'data/items.json'));
  items.find(i => i.id === 'iron').stackLimit = 40;
  items.reverse();
  const progression = await json(join(root, 'data/progression.json'));
  progression.phases[0].deliveries[0].amount = 80;
  progression.phases[0].limits.slots = 28;

  const altConfig = await write('config.json', {
    dataset: 'custom',
    datasets: {
      custom: {
        version: 2,
        files: {
          items: await write('items.json', items),
          machines: join(root, 'data/machines.json'),
          recipes: join(root, 'data/recipes.json'),
          progression: await write('progression.json', progression),
          world: join(root, 'data/world.json'),
          locales: {
            'zh-CN': join(root, 'data/locales/zh-CN.json'),
            en: join(root, 'data/locales/en.json'),
          },
        },
      },
    },
  });
  const variant = loadContent(altConfig);
  assert.equal(variant.frontend.items[1].id, 'iron');
  assert.equal(variant.frontend.items[1].stackLimit, 40);
  assert.equal(variant.frontend.progression.phases[0].deliveries[0].amount, 80);
  assert.notEqual(variant.frontend.signature, base.frontend.signature);
  assert.notEqual(variant.frontend.saveIdentity, base.frontend.saveIdentity);

  // 3. Verify i18next switching & interpolation
  const i18n = createInstance();
  await i18n.init({
    lng: 'en', fallbackLng: 'zh-CN', keySeparator: false,
    resources: Object.fromEntries(Object.entries(base.frontend.locales).map(([k, v]) => [k, { translation: v }])),
  });
  assert.equal(i18n.t('items.iron.name'), 'Iron Ore');
  assert.equal(i18n.t('ui.backpack', { used: 3, slots: 16 }), '3/16 slots');
  await i18n.changeLanguage('zh-CN');
  assert.equal(i18n.t('items.iron.name'), '铁矿');
  assert.equal(i18n.t('ui.backpack', { used: 3, slots: 16 }), '3/16 格');

  // 4. Verify validation rejects invalid data cleanly
  const badItems = structuredClone(items);
  badItems[0].stackLimit = 0;
  const badConfig = await write('bad.json', {
    dataset: 'bad',
    datasets: {
      bad: {
        version: 2,
        files: {
          items: await write('bad-items.json', badItems),
          machines: join(root, 'data/machines.json'),
          recipes: join(root, 'data/recipes.json'),
          progression: join(root, 'data/progression.json'),
          world: join(root, 'data/world.json'),
          locales: { 'zh-CN': join(root, 'data/locales/zh-CN.json') },
        },
      },
    },
  });
  assert.throws(() => loadContent(badConfig), /stackLimit/);

  console.log('Daybreak 2.0 content schema, overrides, i18n, and error diagnostics verified.');
} finally {
  await rm(work, { recursive: true, force: true });
}
