import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const SIM_HZ = 30;
const SAVE_VERSION = 20;
const registryPath = resolve(root, 'data/registry.json');
const protocolPath = resolve(root, 'data/protocol.json');
const identifier = /^[a-z][a-z0-9-]{0,47}$/;
const defaultLanguage = 'zh-CN';
const fileCategories = ['items', 'machines', 'recipes', 'progression', 'world', 'locales'];
const keyPattern = /^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)+$/;

const problems = (at, message) => { throw new Error(`${at}: ${message}`); };
const check = (condition, at, message) => { if (!condition) problems(at, message); };
const object = (value, at) => {
  check(value && typeof value === 'object' && !Array.isArray(value), at, 'expected an object');
  return value;
};
const list = (value, at) => {
  check(Array.isArray(value), at, 'expected an array');
  return value;
};
const integer = (value, min, max, at) => {
  check(Number.isInteger(value) && value >= min && value <= max, at, `expected an integer from ${min} to ${max}`);
  return value;
};
const number = (value, min, max, at) => {
  check(typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max, at, `expected a number from ${min} to ${max}`);
  return value;
};
const known = (key, map, at) => {
  check(map.has(key), at, `unknown ID "${key}"`);
  return map.get(key);
};
function allowedFields(row, allowed, at) {
  for (const field of Object.keys(row)) check(allowed.includes(field), `${at}.${field}`, 'unknown field');
}
const idMap = (rows, at) => {
  const map = new Map();
  for (const [i, row] of list(rows, at).entries()) {
    object(row, `${at}[${i}]`);
    check(typeof row.id === 'string' && identifier.test(row.id), `${at}[${i}].id`, 'invalid stable ID');
    check(!map.has(row.id), `${at}[${i}].id`, `duplicate ID "${row.id}"`);
    map.set(row.id, row);
  }
  return map;
};

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
}

function parameters(message, at) {
  const names = [...message.matchAll(/{{\s*([a-zA-Z][a-zA-Z0-9]*)\s*}}/g)].map(match => match[1]);
  check(!/[{}]/.test(message.replace(/{{\s*[a-zA-Z][a-zA-Z0-9]*\s*}}/g, '')), at, 'invalid interpolation');
  return [...new Set(names)].sort().join(',');
}

function digest(value) {
  return createHash('sha256').update(JSON.stringify(canonical(value))).digest();
}

export function loadContent(configPath = process.env.DAYBREAK_CONTENT_CONFIG || 'data/content.config.json') {
  const dependencies = new Set();
  const absoluteConfig = resolve(root, configPath);
  const location = path => relative(root, path) || path;
  function read(path) {
    dependencies.add(path);
    try {
      return JSON.parse(readFileSync(path, 'utf8'));
    } catch (error) {
      problems(location(path), error.message);
    }
  }

  const registry = read(registryPath);
  const protocol = object(read(protocolPath), 'data/protocol.json');
  for (const name of ['world', 'terminalWorld', 'denseWorld']) {
    const path = 'protocol.' + name;
    const geometry = object(protocol[name], path);
    integer(geometry.width, 1, 65_534, path + '.width');
    integer(geometry.height, 1, 65_534, path + '.height');
    check(geometry.width * geometry.height <= Math.floor(2_147_483_647 / 2), path, 'map tile count too large');
  }
  const snapshot = object(protocol.snapshot, 'protocol.snapshot');
  integer(snapshot.headerWords, 1, 2_147_483_647, 'protocol.snapshot.headerWords');
  integer(snapshot.cellWords, 1, 2_147_483_647, 'protocol.snapshot.cellWords');
  const view = object(protocol.view, 'protocol.view');
  const viewFields = [...view.layoutFields, ...view.dynamicFields];
  check(viewFields.length === snapshot.cellWords && new Set(viewFields).size === snapshot.cellWords
    && viewFields.every(field => Number.isInteger(field) && field >= 0 && field < snapshot.cellWords),
    'protocol.view', 'layout and dynamic fields must partition the cell record');
  check(new Set(view.sections).size === view.sections.length && view.sections.every(name => /^[A-Z][A-Za-z]+$/.test(name)),
    'protocol.view.sections', 'expected unique section names');

  const records = object(protocol.records, 'protocol.records');
  for (const [name, fields] of Object.entries(records)) {
    check(/^[A-Z][A-Za-z]+$/.test(name) && Array.isArray(fields) && fields.length > 0
      && new Set(fields).size === fields.length && fields.every(field => /^[a-z][A-Za-z]*$/.test(field) && field !== 'words'),
      'protocol.records.' + name, 'expected a record with unique named fields');
  }
  check(records.Cargo?.length === records.Arrival?.length
    && records.Cargo.includes('location') && records.Cargo.indexOf('location') === records.Arrival.indexOf('origin'),
    'protocol.records.Transport', 'cargo and arrival rows must share stride and location column');

  const opcodes = Object.entries(object(protocol.commands, 'protocol.commands'));
  const codes = new Set();
  for (const [name, code] of opcodes) {
    check(/^[A-Z][A-Za-z0-9]*$/.test(name), 'protocol.commands', 'invalid command name ' + name);
    integer(code, 1, 2_147_483_647, 'protocol.commands.' + name);
    check(!codes.has(code), 'protocol.commands.' + name, 'duplicate command code ' + code);
    codes.add(code);
  }

  const itemRegistry = idMap(registry.items, 'data/registry.json.items');
  const machineRegistry = idMap(registry.machines, 'data/registry.json.machines');
  const itemCodes = [...itemRegistry.values()].sort((a, b) => a.code - b.code);
  const machineCodes = [...machineRegistry.values()].sort((a, b) => a.code - b.code);
  check(itemCodes.length >= 1 && itemCodes.length <= 63 && itemCodes.every((item, i) => item.code === i + 1),
    'data/registry.json.items', 'item codes must be contiguous 1..N (max 63)');
  check(machineCodes.length >= 2 && machineCodes.length <= 64 && machineCodes.every((m, i) => m.code === i),
    'data/registry.json.machines', 'machine codes must be contiguous 0..N-1 (max 64)');

  const config = object(read(absoluteConfig), location(absoluteConfig));
  const dataset = config.dataset;
  check(typeof dataset === 'string' && identifier.test(dataset), `${location(absoluteConfig)}.dataset`, 'invalid dataset ID');
  const sets = object(config.datasets, `${location(absoluteConfig)}.datasets`);
  const profileAt = `${location(absoluteConfig)}.datasets.${dataset}`;
  const profile = object(Object.hasOwn(sets, dataset) ? sets[dataset] : undefined, profileAt);
  const version = integer(profile.version, 1, 2_147_483_647, `${profileAt}.version`);
  const defaults = object(profile.files, `${profileAt}.files`);
  const overrides = config.files === undefined ? {} : object(config.files, `${location(absoluteConfig)}.files`);
  const files = { ...defaults, ...overrides };
  const sources = {};
  function pathFor(value, at) {
    check(typeof value === 'string' && value.trim() && !/[\r\n]/.test(value), at, 'expected a file path');
    return resolve(dirname(absoluteConfig), value);
  }
  for (const category of Object.keys(files)) check(fileCategories.includes(category), profileAt, `unknown file category "${category}"`);
  for (const category of ['items', 'machines', 'recipes', 'progression', 'world']) {
    sources[category] = pathFor(files[category], `${profileAt}.files.${category}`);
  }

  const locales = {};
  const localeFiles = {
    ...object(defaults.locales, `${profileAt}.files.locales`),
    ...(overrides.locales === undefined ? {} : object(overrides.locales, `${location(absoluteConfig)}.files.locales`)),
  };
  check(Object.hasOwn(localeFiles, defaultLanguage), profileAt, `missing default locale "${defaultLanguage}"`);
  for (const [locale, file] of Object.entries(localeFiles)) {
    let language;
    try { [language] = Intl.getCanonicalLocales(locale); } catch { /* validated below */ }
    check(language === locale, profileAt, `invalid locale "${locale}"`);
    const path = pathFor(file, `${profileAt}.files.locales.${locale}`);
    locales[locale] = {};
    for (const [key, message] of Object.entries(object(read(path), location(path)))) {
      const at = `${location(path)}.${key}`;
      check(keyPattern.test(key) && !key.split('.').some(p => ['__proto__', 'constructor', 'prototype'].includes(p)), at, 'invalid translation key');
      check(typeof message === 'string' && message.trim(), at, 'expected nonempty text');
      parameters(message, at);
      locales[locale][key] = message;
    }
  }
  const fallback = locales[defaultLanguage];
  for (const [locale, translations] of Object.entries(locales)) {
    if (locale === defaultLanguage) continue;
    for (const [key, message] of Object.entries(translations)) {
      check(Object.hasOwn(fallback, key), `${locale}.${key}`, 'translation has no default key');
      check(parameters(message, key) === parameters(fallback[key], key), `${locale}.${key}`, 'interpolation parameters mismatch');
    }
  }
  for (let code = 1; code <= 32; code++) {
    const key = `errors.${code}`;
    check(Object.hasOwn(fallback, key) && parameters(fallback[key], key) === '', `${defaultLanguage}.${key}`, 'missing error translation');
  }

  function text(row, prefix, at) {
    const nameKey = row.nameKey ?? `${prefix}.${row.id}.name`;
    const descriptionKey = row.descriptionKey ?? `${prefix}.${row.id}.description`;
    for (const key of [nameKey, descriptionKey]) {
      check(typeof key === 'string' && Object.hasOwn(fallback, key), at, `missing default translation "${key}"`);
      check(parameters(fallback[key], at) === '', at, `catalog translation "${key}" cannot have parameters`);
    }
    return { nameKey, descriptionKey };
  }

  function fixedIds(category, registryRows) {
    const at = location(sources[category]);
    const rows = idMap(read(sources[category]), at);
    for (const id of rows.keys()) known(id, registryRows, at);
    return [...registryRows.values()].sort((a, b) => a.code - b.code).map(entry => ({
      entry, row: known(entry.id, rows, at), at: `${at}.${entry.id}`,
    }));
  }

  function material(row, at, max) {
    object(row, at);
    const id = known(row.item, itemRegistry, `${at}.item`).code;
    return { item: id, amount: integer(row.amount, 1, max, `${at}.amount`) };
  }
  function materials(rows, at, max, maxLength) {
    list(rows, at);
    check(rows.length <= maxLength, at, `at most ${maxLength} distinct items supported`);
    const parsed = rows.map((row, index) => material(row, `${at}[${index}]`, max));
    check(new Set(parsed.map(r => r.item)).size === parsed.length, at, 'duplicate material');
    return parsed;
  }

  // Items
  const items = [null, ...fixedIds('items', itemRegistry).map(({ entry, row, at }) => {
    allowedFields(row, ['id', 'icon', 'mineral', 'stackLimit', 'upgradedStackLimit', 'color', 'shape', 'moduleEffect', 'nameKey', 'descriptionKey'], at);
    const stackLimit = integer(row.stackLimit ?? 100, 1, 1_000_000, `${at}.stackLimit`);
    const upgradedStackLimit = integer(row.upgradedStackLimit ?? stackLimit, stackLimit, 1_000_000, `${at}.upgradedStackLimit`);
    const color = list(row.color, `${at}.color`);
    check(color.length === 3 && color.every(c => Number.isInteger(c) && c >= 0 && c <= 255), `${at}.color`, 'expected [r,g,b] 0..255');
    const shape = integer(row.shape ?? 0, 0, 5, `${at}.shape`);
    let moduleEffect = null;
    if (row.moduleEffect !== undefined) {
      const m = object(row.moduleEffect, `${at}.moduleEffect`);
      allowedFields(m, ['speedBonusPct', 'powerPenaltyPct'], `${at}.moduleEffect`);
      moduleEffect = {
        speedBonusPct: integer(m.speedBonusPct, 1, 500, `${at}.moduleEffect.speedBonusPct`),
        powerPenaltyPct: integer(m.powerPenaltyPct, 0, 500, `${at}.moduleEffect.powerPenaltyPct`),
      };
    }
    return {
      id: row.id,
      code: entry.code,
      icon: row.icon,
      mineral: Boolean(entry.mineral),
      stackLimit,
      upgradedStackLimit,
      color,
      shape,
      moduleEffect,
      ...text(row, 'items', at),
    };
  })];

  // Machines
  const machines = fixedIds('machines', machineRegistry).map(({ entry, row, at }) => {
    allowedFields(row, [
      'id', 'icon', 'category', 'unlockPhase', 'materials', 'size', 'ports',
      'power', 'generation', 'batteryPower', 'batteryCapacity',
      'powerRadius', 'wireSpan', 'speedMultiplierPct', 'moduleSlots', 'minerRatePerMin',
      'beltTier', 'beltRate', 'laneCapacity',
      'inputSlots', 'outputSlots', 'storageSlots', 'crateSlots',
      'nameKey', 'descriptionKey',
    ], at);
    const category = row.category;
    check(['none', 'extraction', 'processing', 'logistics', 'power', 'orbital'].includes(category), `${at}.category`, 'invalid category');
    const unlockPhase = integer(row.unlockPhase ?? 0, 0, 4, `${at}.unlockPhase`);
    const [width, height] = list(row.size ?? [1, 1], `${at}.size`);
    check(row.size === undefined || row.size.length === 2, `${at}.size`, 'expected [width, height]');
    integer(width, 1, 8, `${at}.size[0]`);
    integer(height, 1, 8, `${at}.size[1]`);
    const isSingleFixed = ['empty', 'transport'].includes(entry.behavior);
    check(!isSingleFixed || (width === 1 && height === 1 && row.ports === undefined), at, 'transport/empty uses 1x1 layout');
    check((width === 1 && height === 1) || row.ports !== undefined, `${at}.ports`, 'multi-tile machine must declare ports array');

    const edges = new Set();
    const ports = row.ports === undefined ? null : list(row.ports, `${at}.ports`).map((port, i) => {
      const f = `${at}.ports[${i}]`;
      object(port, f);
      allowedFields(port, ['role', 'x', 'y', 'side'], f);
      integer(port.x, 0, width - 1, `${f}.x`);
      integer(port.y, 0, height - 1, `${f}.y`);
      check(port.role === 'input' || port.role === 'output', `${f}.role`, 'expected input or output');
      const side = ['east', 'south', 'west', 'north'].indexOf(port.side);
      check(side >= 0 && [port.x === width - 1, port.y === height - 1, port.x === 0, port.y === 0][side],
        `${f}.side`, 'port must face outward from footprint edge');
      const edge = `${port.role}:${port.x}:${port.y}:${side}`;
      check(!edges.has(edge), f, 'duplicate port');
      edges.add(edge);
      return { x: port.x, y: port.y, side, role: port.role };
    });

    const spec = {
      id: row.id,
      code: entry.code,
      icon: row.icon,
      behavior: entry.behavior,
      category,
      unlockPhase,
      width,
      height,
      ports,
      materials: materials(row.materials, `${at}.materials`, 65535, itemRegistry.size),
      power: integer(row.power ?? 0, 0, 65535, `${at}.power`),
      generation: integer(row.generation ?? 0, 0, 65535, `${at}.generation`),
      batteryPower: integer(row.batteryPower ?? 0, 0, 65535, `${at}.batteryPower`),
      batteryCapacity: integer(row.batteryCapacity ?? 0, 0, 10_000_000, `${at}.batteryCapacity`),
      powerRadius: integer(row.powerRadius ?? 0, 0, 32, `${at}.powerRadius`),
      wireSpan: integer(row.wireSpan ?? 0, 0, 48, `${at}.wireSpan`),
      speedMultiplierPct: integer(row.speedMultiplierPct ?? 100, 10, 1000, `${at}.speedMultiplierPct`),
      moduleSlots: integer(row.moduleSlots ?? 0, 0, 4, `${at}.moduleSlots`),
      minerRatePerMin: integer(row.minerRatePerMin ?? 0, 0, 3600, `${at}.minerRatePerMin`),
      beltTier: integer(row.beltTier ?? 0, 0, 4, `${at}.beltTier`),
      beltRate: entry.behavior === 'transport' ? integer(row.beltRate ?? 60, 1, 3600, `${at}.beltRate`) : 0,
      laneCapacity: entry.behavior === 'transport' ? integer(row.laneCapacity ?? 1, 1, 4, `${at}.laneCapacity`) : 0,
      inputSlots: integer(row.inputSlots ?? 0, 0, 64, `${at}.inputSlots`),
      outputSlots: integer(row.outputSlots ?? 0, 0, 64, `${at}.outputSlots`),
      storageSlots: integer(row.storageSlots ?? 0, 0, 64, `${at}.storageSlots`),
      crateSlots: integer(row.crateSlots ?? 0, 0, 64, `${at}.crateSlots`),
      processing: entry.behavior === 'processing',
      ...text(row, 'machines', at),
    };
    if (!['empty', 'hub'].includes(entry.behavior)) {
      check(spec.materials.length > 0, `${at}.materials`, 'buildable machine requires materials');
    }
    return spec;
  });

  // Recipes
  const rawRecipes = idMap(read(sources.recipes), location(sources.recipes));
  const recipes = [...rawRecipes.values()].map(row => {
    const at = `${location(sources.recipes)}.${row.id}`;
    allowedFields(row, ['id', 'inputs', 'output', 'ticks', 'machines', 'unlockPhase', 'handcraft', 'nameKey', 'descriptionKey'], at);
    const inputs = materials(row.inputs, `${at}.inputs`, 64, 3);
    check(inputs.length >= 1 && inputs.length <= 3, `${at}.inputs`, 'recipe requires 1..3 distinct inputs');
    const output = material(row.output, `${at}.output`, 64);
    check(!inputs.some(inp => inp.item === output.item), `${at}.output`, 'output must differ from inputs');
    const compatible = list(row.machines, `${at}.machines`).map(id => {
      const target = known(id, machineRegistry, `${at}.machines`);
      check(target.behavior === 'processing', `${at}.machines`, `"${id}" is not a processing machine`);
      return target.code;
    }).sort((a, b) => a - b);
    check(compatible.length > 0 && new Set(compatible).size === compatible.length, `${at}.machines`, 'expected distinct processing machines');
    const ticks = integer(row.ticks, 1, 65535, `${at}.ticks`);
    const unlockPhase = integer(row.unlockPhase ?? 0, 0, 4, `${at}.unlockPhase`);
    let handcraft = null;
    if (row.handcraft !== undefined) {
      const hc = object(row.handcraft, `${at}.handcraft`);
      allowedFields(hc, ['ticks', 'unlockPhase', 'inputs'], `${at}.handcraft`);
      const hInputs = hc.inputs ? materials(hc.inputs, `${at}.handcraft.inputs`, 64, 3) : inputs;
      handcraft = {
        ticks: integer(hc.ticks, 1, 65535, `${at}.handcraft.ticks`),
        unlockPhase: integer(hc.unlockPhase ?? unlockPhase, 0, 4, `${at}.handcraft.unlockPhase`),
        inputs: hInputs,
      };
    }
    return {
      id: row.id,
      key: (digest(row.id).readUInt32LE() & 0x1fffffff) || 1,
      inputs,
      output,
      ticks,
      machines: compatible,
      unlockPhase,
      handcraft,
      ...text(row, 'recipes', at),
    };
  });
  check(new Set(recipes.map(r => r.key)).size === recipes.length, location(sources.recipes), 'recipe hash collision');

  // Progression
  const progAt = location(sources.progression);
  const rawProg = object(read(sources.progression), progAt);
  allowedFields(rawProg, ['initial', 'phases'], progAt);
  function parseLimits(value, at) {
    const r = object(value, at);
    allowedFields(r, ['slots', 'speed', 'minZoom', 'maxZoom', 'starterStock'], at);
    const minZoom = integer(r.minZoom, 1, 64, `${at}.minZoom`);
    return {
      slots: integer(r.slots, 1, 256, `${at}.slots`),
      speed: integer(r.speed, 1, 8, `${at}.speed`),
      minZoom,
      maxZoom: integer(r.maxZoom, minZoom, 256, `${at}.maxZoom`),
    };
  }
  const initialLimits = parseLimits(rawProg.initial, `${progAt}.initial`);
  const starterStock = materials(rawProg.initial.starterStock ?? [], `${progAt}.initial.starterStock`, 1000, itemRegistry.size);
  const orbitalGoals = ['none', 'first-light', 'outer-cities', 'three-rounds'];
  const phases = list(rawProg.phases, `${progAt}.phases`).map((value, i) => {
    const at = `${progAt}.phases[${i}]`;
    const r = object(value, at);
    allowedFields(r, ['id', 'deliveries', 'orbitalGoal', 'limits', 'upgradeStacks', 'unlockRegions', 'nameKey', 'descriptionKey', 'hintKey', 'rewardKey'], at);
    check(typeof r.id === 'string' && identifier.test(r.id), `${at}.id`, 'invalid phase ID');
    const deliveries = materials(r.deliveries ?? [], `${at}.deliveries`, 1_000_000, 4);
    const orbitalGoalIndex = orbitalGoals.indexOf(r.orbitalGoal ?? 'none');
    check(orbitalGoalIndex >= 0, `${at}.orbitalGoal`, 'unknown orbitalGoal');
    const limits = parseLimits(r.limits, `${at}.limits`);
    for (const k of [r.nameKey, r.descriptionKey, r.hintKey, r.rewardKey]) {
      check(typeof k === 'string' && Object.hasOwn(fallback, k), at, `missing translation "${k}"`);
    }
    return {
      id: r.id,
      deliveries,
      orbitalGoal: r.orbitalGoal ?? 'none',
      orbitalGoalCode: orbitalGoalIndex,
      limits,
      upgradeStacks: Boolean(r.upgradeStacks),
      unlockRegions: Boolean(r.unlockRegions),
      nameKey: r.nameKey,
      descriptionKey: r.descriptionKey,
      hintKey: r.hintKey,
      rewardKey: r.rewardKey,
    };
  });
  check(phases.length === 4, `${progAt}.phases`, 'expected 4 campaign phases');

  // World
  const worldAt = location(sources.world);
  const rawWorld = object(read(sources.world), worldAt);
  check(rawWorld.width === protocol.world.width && rawWorld.height === protocol.world.height, worldAt, 'world dimensions must match protocol.world');
  const W = rawWorld.width, H = rawWorld.height;
  const handMineMs = integer(rawWorld.handMineMs, 50, 5000, `${worldAt}.handMineMs`);
  const hub = list(rawWorld.hub, `${worldAt}.hub`);
  check(hub.length === 2, `${worldAt}.hub`, 'expected [x,y]');
  integer(hub[0], 0, W - 3, `${worldAt}.hub[0]`);
  integer(hub[1], 0, H - 3, `${worldAt}.hub[1]`);

  const chasms = list(rawWorld.chasms, `${worldAt}.chasms`).map((c, i) => {
    const a = `${worldAt}.chasms[${i}]`;
    object(c, a);
    return {
      centerX: number(c.centerX, 0, W - 1, `${a}.centerX`),
      halfWidth: number(c.halfWidth, 1, 10, `${a}.halfWidth`),
      amplitude: number(c.amplitude, 0, 8, `${a}.amplitude`),
      period: number(c.period, 4, 200, `${a}.period`),
      phase: number(c.phase, -100, 100, `${a}.phase`),
    };
  });
  const ridges = list(rawWorld.ridges, `${worldAt}.ridges`).map((r, i) => {
    const a = `${worldAt}.ridges[${i}]`;
    object(r, a);
    return {
      x: integer(r.x, 0, W - 1, `${a}.x`),
      y: integer(r.y, 0, H - 1, `${a}.y`),
      w: integer(r.w, 1, W, `${a}.w`),
      h: integer(r.h, 1, H, `${a}.h`),
    };
  });
  const orePatches = list(rawWorld.orePatches, `${worldAt}.orePatches`).map((p, i) => {
    const a = `${worldAt}.orePatches[${i}]`;
    object(p, a);
    const oreEntry = known(p.ore, itemRegistry, `${a}.ore`);
    check(oreEntry.mineral, `${a}.ore`, 'ore patch must use a mineral item');
    return {
      ore: oreEntry.code,
      x: integer(p.x, 0, W - 1, `${a}.x`),
      y: integer(p.y, 0, H - 1, `${a}.y`),
      w: integer(p.w, 1, 16, `${a}.w`),
      h: integer(p.h, 1, 16, `${a}.h`),
    };
  });
  const cities = list(rawWorld.cities, `${worldAt}.cities`).map((c, i) => {
    const a = `${worldAt}.cities[${i}]`;
    object(c, a);
    check(typeof c.nameKey === 'string' && Object.hasOwn(fallback, c.nameKey), `${a}.nameKey`, 'missing city name translation');
    const parseRect = (rect, ra) => {
      if (!rect) return null;
      object(rect, ra);
      return {
        x: integer(rect.x, 0, W - 1, `${ra}.x`),
        y: integer(rect.y, 0, H - 1, `${ra}.y`),
        w: integer(rect.w, 1, W, `${ra}.w`),
        h: integer(rect.h, 1, H, `${ra}.h`),
      };
    };
    const parsePt = (pt, pa) => {
      if (!pt) return null;
      list(pt, pa);
      check(pt.length === 2, pa, 'expected [x,y]');
      return [integer(pt[0], 0, W - 1, `${pa}[0]`), integer(pt[1], 0, H - 1, `${pa}[1]`)];
    };
    return {
      id: c.id,
      nameKey: c.nameKey,
      skyline: parseRect(c.skyline, `${a}.skyline`),
      stationPad: parsePt(c.stationPad, `${a}.stationPad`),
      windowTicks: integer(c.windowTicks, 30, 36000, `${a}.windowTicks`),
      windowGapTicks: integer(c.windowGapTicks, 30, 36000, `${a}.windowGapTicks`),
      trackingPower: integer(c.trackingPower, 1, 10000, `${a}.trackingPower`),
      coreIntervalTicks: integer(c.coreIntervalTicks, 1, 3600, `${a}.coreIntervalTicks`),
      defaultSender: parsePt(c.defaultSender, `${a}.defaultSender`),
      defaultReceiver: parsePt(c.defaultReceiver, `${a}.defaultReceiver`),
      senderZone: parseRect(c.senderZone, `${a}.senderZone`),
      receiverZone: parseRect(c.receiverZone, `${a}.receiverZone`),
    };
  });
  check(cities.length === 3, `${worldAt}.cities`, 'expected 3 cities');

  const freight = object(rawWorld.freight, `${worldAt}.freight`);
  const orbit = object(rawWorld.orbit, `${worldAt}.orbit`);
  const world = {
    width: W,
    height: H,
    handMineMs,
    hub: [hub[0], hub[1]],
    regions: rawWorld.regions,
    chasms,
    ridges,
    orePatches,
    cities,
    freight: {
      headwayTicks: integer(freight.headwayTicks, 30, 36000, `${worldAt}.freight.headwayTicks`),
      travelTicks: integer(freight.travelTicks, 10, 18000, `${worldAt}.freight.travelTicks`),
    },
    orbit: {
      cycleTicks: integer(orbit.cycleTicks, 300, 108000, `${worldAt}.orbit.cycleTicks`),
      warningTicks: integer(orbit.warningTicks, 30, 18000, `${worldAt}.orbit.warningTicks`),
      launchTicks: integer(orbit.launchTicks, 30, 18000, `${worldAt}.orbit.launchTicks`),
      launchMirrors: integer(orbit.launchMirrors, 1, 100, `${worldAt}.orbit.launchMirrors`),
      launchCoal: integer(orbit.launchCoal, 1, 100, `${worldAt}.orbit.launchCoal`),
      beamHalfWidth: integer(orbit.beamHalfWidth, 2, 64, `${worldAt}.orbit.beamHalfWidth`),
    },
  };

  // Precompute deterministic static terrain (0=Flat, 1=Chasm, 2=Ridge, 3=City, 4=StationPad, 5=Bridgehead) & ore grid
  const terrainGrid = new Uint8Array(W * H);
  const oreGrid = new Uint8Array(W * H);
  // 1. Chasms
  for (let y = 0; y < H; y++) {
    for (const c of chasms) {
      const cx = c.centerX + Math.sin(y / c.period * Math.PI * 2 + c.phase) * c.amplitude;
      for (let x = Math.max(0, Math.floor(cx - c.halfWidth)); x <= Math.min(W - 1, Math.ceil(cx + c.halfWidth)); x++) {
        if (Math.abs(x - cx) <= c.halfWidth + 0.35) terrainGrid[y * W + x] = 1;
      }
    }
  }
  // 2. Ridges
  for (const r of ridges) {
    for (let dy = 0; dy < r.h; dy++) for (let dx = 0; dx < r.w; dx++) {
      const x = r.x + dx, y = r.y + dy;
      if (x < W && y < H && terrainGrid[y * W + x] === 0) terrainGrid[y * W + x] = 2;
    }
  }
  // 3. Cities, Station Pads, Bridgehead Zones
  for (const city of cities) {
    const s = city.skyline;
    for (let dy = 0; dy < s.h; dy++) for (let dx = 0; dx < s.w; dx++) {
      terrainGrid[(s.y + dy) * W + (s.x + dx)] = 3;
    }
    const [px, py] = city.stationPad;
    for (let dy = 0; dy < 3; dy++) for (let dx = 0; dx < 3; dx++) {
      terrainGrid[(py + dy) * W + (px + dx)] = 4;
    }
    for (const zone of [city.senderZone, city.receiverZone]) {
      if (!zone) continue;
      for (let dy = 0; dy < zone.h; dy++) for (let dx = 0; dx < zone.w; dx++) {
        const idx = (zone.y + dy) * W + (zone.x + dx);
        if (terrainGrid[idx] === 0) terrainGrid[idx] = 5;
      }
    }
  }
  // 4. Ensure Hub 3x3 is Flat
  for (let dy = 0; dy < 3; dy++) for (let dx = 0; dx < 3; dx++) {
    terrainGrid[(hub[1] + dy) * W + (hub[0] + dx)] = 0;
  }
  // 5. Ore Patches (ensure flat & non-overlapping)
  for (const p of orePatches) {
    for (let dy = 0; dy < p.h; dy++) for (let dx = 0; dx < p.w; dx++) {
      const idx = (p.y + dy) * W + (p.x + dx);
      check(terrainGrid[idx] === 0, `${worldAt}.orePatches`, `ore patch at (${p.x + dx},${p.y + dy}) overlaps special terrain`);
      oreGrid[idx] = p.ore;
    }
  }

  const progression = { initial: initialLimits, starterStock, phases };
  const compatibleRecipes = machines.map((_, code) => recipes.flatMap((r, i) => r.machines.includes(code) ? [i] : []));
  const marker = digest({ dataset, version, itemCodes, machineCodes, recipes, world: { width: W, height: H, hub } });
  const signature = digest({ dataset, version, items, machines, recipes, progression, world, locales, SIM_HZ, SAVE_VERSION, protocol }).readUInt32LE();
  const tag = [version, ...Buffer.from(dataset), ...[0, 4, 8, 12].map(at => marker.readInt32LE(at))];
  tag.push(tag.length + 1);
  const saveIdentity = marker.toString('hex').slice(0, 32);

  return {
    frontend: {
      dataset, version, signature, saveIdentity, hz: SIM_HZ, saveVersion: SAVE_VERSION,
      items, machines, recipes, compatibleRecipes, progression, world, locales,
    },
    terrainGrid,
    oreGrid,
    dependencies: [...dependencies],
    protocol,
    tag,
  };
}

function pairs(rows, fixedLen = 0) {
  const vals = rows.map(({ item, amount }) => `(${item}, ${amount})`);
  while (vals.length < fixedLen) vals.push('(0, 0)');
  return `[${vals.join(', ')}]`;
}

function emitRustRecords(records) {
  const snake = name => name.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase();
  return Object.entries(records).map(([name, fields]) => {
    const names = fields.map(snake);
    return `    pub struct ${name} {
${names.map(f => `        pub ${f}: i32,`).join('\n')}
    }
    impl ${name} {
        pub const WORDS: usize = ${names.length};
${names.map((f, i) => `        pub const ${f.toUpperCase()}: usize = ${i};`).join('\n')}
        #[inline]
        pub fn append(self, out: &mut Vec<i32>) {
            out.extend([${names.map(f => 'self.' + f).join(', ')}]);
        }
    }`;
  }).join('\n');
}

export function emitRust(content) {
  const { items, machines, recipes, progression, world, signature } = content.frontend;
  const { world: pw, terminalWorld, denseWorld, snapshot, view, commands } = content.protocol;
  const itemCount = items.length;
  const machineCount = machines.length;
  const speedMod = items.find(i => i?.moduleEffect);
  const stackRow = key => `[0, ${items.slice(1).map(item => item[key]).join(', ')}]`;
  const mList = key => `[${machines.map(row => row[key]).join(', ')}]`;
  const lim = ({ slots, speed, minZoom, maxZoom }) =>
    `crate::progression::Limits { slots: ${slots}, speed: ${speed}, min_zoom: ${minZoom}, max_zoom: ${maxZoom} }`;

  // Compact RLE or direct byte slice for terrain & ore
  const byteArr = arr => {
    const lines = [];
    for (let i = 0; i < arr.length; i += 32) {
      lines.push('    ' + Array.from(arr.subarray(i, i + 32)).join(',') + ',');
    }
    return lines.join('\n');
  };

  return `// Generated by scripts/content.mjs (Daybreak 2.0)
pub const HZ: u32 = ${SIM_HZ};
pub const SAVE_VERSION: i32 = ${SAVE_VERSION};
pub const BUILD_SIGNATURE: u32 = ${signature};
pub const ITEMS: usize = ${itemCount};
pub const MAX_KIND: u8 = ${machineCount - 1};

#[cfg(not(feature = "terminal-profile"))]
pub const WORLD_WIDTH: usize = ${pw.width};
#[cfg(not(feature = "terminal-profile"))]
pub const WORLD_HEIGHT: usize = ${pw.height};
#[cfg(all(feature = "terminal-profile", not(feature = "dense-profile")))]
pub const TERMINAL_WIDTH: usize = ${terminalWorld.width};
#[cfg(all(feature = "terminal-profile", not(feature = "dense-profile")))]
pub const TERMINAL_HEIGHT: usize = ${terminalWorld.height};
#[cfg(feature = "dense-profile")]
pub const TERMINAL_WIDTH: usize = ${denseWorld.width};
#[cfg(feature = "dense-profile")]
pub const TERMINAL_HEIGHT: usize = ${denseWorld.height};

pub const SNAPSHOT_HEADER_WORDS: usize = ${snapshot.headerWords};
pub const SNAPSHOT_CELL_WORDS: usize = ${snapshot.cellWords};

#[allow(dead_code)]
pub mod wire {
${emitRustRecords(content.protocol.records)}
}

#[allow(dead_code)]
pub mod view {
    pub const BOUNDS_WORDS: usize = ${view.boundsWords};
    pub const WATCHED_TILES: usize = ${view.watchedTiles};
    pub const LAYOUT_HEADER_WORDS: usize = ${view.layoutHeaderWords};
    pub const LAYOUT_FIELDS: [usize; ${view.layoutFields.length}] = [${view.layoutFields.join(', ')}];
    pub const DYNAMIC_FIELDS: [usize; ${view.dynamicFields.length}] = [${view.dynamicFields.join(', ')}];
    pub const SECTION_COUNT: usize = ${view.sections.length};
${view.sections.map((name, index) => `    pub const ${name.replace(/([a-z])([A-Z])/g, '$1_$2').toUpperCase()}: usize = ${index};`).join('\n')}
}

#[allow(dead_code)]
pub mod op {
${Object.entries(commands).map(([name, code]) =>
  `    pub const ${name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase()}: i32 = ${code};`).join('\n')}
}

pub const SAVE_DATA_TAG: &[i32] = &[${content.tag.join(', ')}];

pub const STACK_LIMITS: [[u32; ITEMS]; 2] = [${stackRow('stackLimit')}, ${stackRow('upgradedStackLimit')}];
pub const SPEED_MODULE_BONUS_PCT: u32 = ${speedMod?.moduleEffect?.speedBonusPct ?? 35};
pub const SPEED_MODULE_POWER_PCT: u32 = ${speedMod?.moduleEffect?.powerPenaltyPct ?? 50};

pub const STARTER_STOCK: &[(u8, u32)] = &${pairs(progression.starterStock)};
pub const PHASE_LIMITS: [crate::progression::Limits; 5] = [
    ${lim(progression.initial)},
${progression.phases.map(p => `    ${lim(p.limits)},`).join('\n')}
];
pub const PHASES: [crate::progression::PhaseSpec; 4] = [
${progression.phases.map(p => `    crate::progression::PhaseSpec {
        deliveries: &${pairs(p.deliveries)},
        orbital_goal: ${p.orbitalGoalCode},
        upgrade_stacks: ${p.upgradeStacks},
        unlock_regions: ${p.unlockRegions},
    },`).join('\n')}
];

pub const BUILD_MATERIALS: [&[(u8, u32)]; MAX_KIND as usize + 1] = [
${machines.map(row => `    &${pairs(row.materials)},`).join('\n')}
];
pub const UNLOCK_PHASE: [u8; MAX_KIND as usize + 1] = ${mList('unlockPhase')};
pub const MACHINE_POWER: [u16; MAX_KIND as usize + 1] = ${mList('power')};
pub const MACHINE_GENERATION: [u16; MAX_KIND as usize + 1] = ${mList('generation')};
pub const MACHINE_BATTERY_POWER: [u16; MAX_KIND as usize + 1] = ${mList('batteryPower')};
pub const MACHINE_BATTERY_CAPACITY: [u32; MAX_KIND as usize + 1] = ${mList('batteryCapacity')};
pub const POWER_RADIUS: [u8; MAX_KIND as usize + 1] = ${mList('powerRadius')};
pub const WIRE_SPAN: [u8; MAX_KIND as usize + 1] = ${mList('wireSpan')};
pub const SPEED_MULTIPLIER_PCT: [u16; MAX_KIND as usize + 1] = ${mList('speedMultiplierPct')};
pub const MODULE_SLOTS: [u8; MAX_KIND as usize + 1] = ${mList('moduleSlots')};
pub const MINER_RATE: [u16; MAX_KIND as usize + 1] = ${mList('minerRatePerMin')};
pub const PROCESSING: [bool; MAX_KIND as usize + 1] = [${machines.map(r => r.processing).join(', ')}];
pub const INPUT_SLOTS: [u32; MAX_KIND as usize + 1] = ${mList('inputSlots')};
pub const OUTPUT_SLOTS: [u32; MAX_KIND as usize + 1] = ${mList('outputSlots')};
pub const STORAGE_SLOTS: [u32; MAX_KIND as usize + 1] = ${mList('storageSlots')};
pub const CRATE_SLOTS: u32 = ${machines.find(m => m.behavior === 'freight-yard')?.crateSlots ?? 6};
pub const BELT_TIER: [u8; MAX_KIND as usize + 1] = ${mList('beltTier')};
pub const BELT_RATE: [u32; MAX_KIND as usize + 1] = ${mList('beltRate')};
pub const LANE_CAPACITY: [u8; MAX_KIND as usize + 1] = ${mList('laneCapacity')};
pub const FOOTPRINT_SIZES: [(u8, u8); MAX_KIND as usize + 1] = [
${machines.map(row => `    (${row.width}, ${row.height}),`).join('\n')}
];
pub const MATERIAL_PORTS: [Option<&[Port]>; MAX_KIND as usize + 1] = [
${machines.map(row => row.ports === null ? '    None,' : `    Some(&[${row.ports.map(p =>
  `Port { x: ${p.x}, y: ${p.y}, side: ${p.side}, output: ${p.role === 'output'} }`).join(', ')}]),`).join('\n')}
];

pub const RECIPES: &[RecipeSpec] = &[
${recipes.map(r => `    RecipeSpec {
        key: ${r.key},
        recipe: Recipe { input: ${pairs(r.inputs, 3)}, output: ${r.output.item}, amount: ${r.output.amount}, ticks: ${r.ticks}, power: 0 },
        machines: &[${r.machines.join(', ')}],
        unlock_phase: ${r.unlockPhase},
        handcraft: ${r.handcraft ? `Some(HandRecipe { input: ${pairs(r.handcraft.inputs, 3)}, ticks: ${r.handcraft.ticks}, unlock_phase: ${r.handcraft.unlockPhase} })` : 'None'},
    },`).join('\n')}
];

pub const HUB_X: usize = ${world.hub[0]};
pub const HUB_Y: usize = ${world.hub[1]};
pub const DAWNPORT_LEFT: usize = ${world.regions.dawnport.left};
pub const DAWNPORT_RIGHT: usize = ${world.regions.dawnport.right};
pub const EAST_LEFT: usize = ${world.regions.eastValley.left};
pub const WEST_RIGHT: usize = ${world.regions.westHighland.right};

pub const STATION_PADS: [(usize, usize); 3] = [
${world.cities.map(c => `    (${c.stationPad[0]}, ${c.stationPad[1]}),`).join('\n')}
];
pub const CITY_WINDOW_TICKS: [u32; 3] = [${world.cities.map(c => c.windowTicks).join(', ')}];
pub const CITY_WINDOW_GAP: [u32; 3] = [${world.cities.map(c => c.windowGapTicks).join(', ')}];
pub const CITY_TRACKING_POWER: [u32; 3] = [${world.cities.map(c => c.trackingPower).join(', ')}];
pub const CITY_CORE_INTERVAL: [u32; 3] = [${world.cities.map(c => c.coreIntervalTicks).join(', ')}];
pub const SENDER_ZONES: [(usize, usize, usize, usize); 2] = [
${world.cities.slice(1).map(c => `    (${c.senderZone.x}, ${c.senderZone.y}, ${c.senderZone.x + c.senderZone.w}, ${c.senderZone.y + c.senderZone.h}),`).join('\n')}
];
pub const RECEIVER_ZONES: [(usize, usize, usize, usize); 2] = [
${world.cities.slice(1).map(c => `    (${c.receiverZone.x}, ${c.receiverZone.y}, ${c.receiverZone.x + c.receiverZone.w}, ${c.receiverZone.y + c.receiverZone.h}),`).join('\n')}
];
pub const HEADWAY_TICKS: u32 = ${world.freight.headwayTicks};
pub const TRAVEL_TICKS: u32 = ${world.freight.travelTicks};
pub const ORBIT_CYCLE_TICKS: u32 = ${world.orbit.cycleTicks};
pub const ORBIT_WARNING_TICKS: u32 = ${world.orbit.warningTicks};
pub const LAUNCH_TICKS: u32 = ${world.orbit.launchTicks};
pub const LAUNCH_MIRRORS: u32 = ${world.orbit.launchMirrors};
pub const LAUNCH_COAL: u32 = ${world.orbit.launchCoal};
pub const BEAM_HALF_WIDTH: i32 = ${world.orbit.beamHalfWidth};

pub const STATIC_TERRAIN: &[u8] = &[
${byteArr(content.terrainGrid)}
];
pub const STATIC_ORE: &[u8] = &[
${byteArr(content.oreGrid)}
];
`;
}

function write(path, data) {
  mkdirSync(dirname(path), { recursive: true });
  let previous;
  try { previous = readFileSync(path, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (previous !== data) writeFileSync(path, data);
}

async function verifyWasm(content, target) {
  const { instance } = await WebAssembly.instantiate(readFileSync(target));
  const sim = instance.exports;
  check((sim.content_signature() >>> 0) === content.frontend.signature, target, 'Wasm signature mismatch');
  check(sim.tick_rate() === content.frontend.hz, target, 'Wasm tick rate mismatch');
  const { world, snapshot, view: scoped } = content.protocol;
  check(sim.world_width() === world.width && sim.world_height() === world.height, target, 'Wasm map size mismatch');
  sim.step(1);
  const layoutWords = sim.snapshot_layout(0, 0, 0);
  const layout = new Int32Array(sim.memory.buffer, sim.output_ptr(), layoutWords);
  check(layoutWords >= scoped.layoutHeaderWords + world.width * world.height * scoped.layoutFields.length, target, 'Invalid layout');
  check(sim.snapshot_layout(layout[0], layout[1], 1) === 0, target, 'Redundant layout not skipped');
  const frameWords = sim.snapshot_view(0, 0, 4, 4, -1, -1, -1, -1);
  const frame = new Int32Array(sim.memory.buffer, sim.output_ptr(), frameWords);
  const directory = snapshot.headerWords + scoped.boundsWords;
  const end = directory + scoped.sections.length;
  check(frame[0] === 1 && frame[directory] === end + 1 + 16 * scoped.dynamicFields.length && frame[end] === frameWords,
    target, 'Incompatible viewport snapshot');
  const length = sim.save();
  const saved = new Int32Array(sim.memory.buffer, sim.output_ptr(), length).slice();
  check(saved[0] === SAVE_VERSION && saved.length > content.tag.length
    && content.tag.every((w, i) => w === saved[length - content.tag.length + i]), target, 'Save tag mismatch');
  const ptr = sim.reserve_input(length);
  new Int32Array(sim.memory.buffer, ptr, length).set(saved);
  check(sim.restore(length) === 1, target, 'Save round-trip failed');
  console.log(`Static Wasm verified for ${content.frontend.dataset} v${content.frontend.version} (Daybreak 2.0)`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const content = loadContent();
    const [mode, target] = process.argv.slice(2);
    if (mode === '--rust' && target) {
      write(resolve(target), emitRust(content));
      for (const dep of content.dependencies) console.log(`cargo:rerun-if-changed=${dep}`);
    } else if (mode === '--frontend') {
      const { world, terminalWorld, denseWorld, snapshot, view, commands } = content.protocol;
      write(resolve(root, 'src/generated-content.ts'), `// Generated by scripts/content.mjs (Daybreak 2.0)
export const SIM_HZ = ${SIM_HZ};
export const SAVE_VERSION = ${SAVE_VERSION};
export const WORLD_WIDTH = ${world.width}, WORLD_HEIGHT = ${world.height};
export const TERMINAL_WIDTH = ${terminalWorld.width}, TERMINAL_HEIGHT = ${terminalWorld.height};
export const DENSE_WIDTH = ${denseWorld.width}, DENSE_HEIGHT = ${denseWorld.height};
export const SNAPSHOT_HEADER_WORDS = ${snapshot.headerWords}, SNAPSHOT_CELL_WORDS = ${snapshot.cellWords};
export const VIEW_BOUNDS_WORDS = ${view.boundsWords}, VIEW_WATCHED_TILES = ${view.watchedTiles}, VIEW_LAYOUT_HEADER_WORDS = ${view.layoutHeaderWords};
export const VIEW_LAYOUT_FIELDS = ${JSON.stringify(view.layoutFields)}, VIEW_DYNAMIC_FIELDS = ${JSON.stringify(view.dynamicFields)};
export const VIEW_SECTION_COUNT = ${view.sections.length};
export const VIEW_SECTION_NAMES = ${JSON.stringify(view.sections)} as const;
${Object.entries(content.protocol.records).map(([name, fields]) =>
  `export const ${name}Record = ${JSON.stringify(Object.fromEntries([['words', fields.length], ...fields.map((f, i) => [f, i])]))} as const;`).join('\n')}
export const enum ViewSection {
${view.sections.map(name => `  ${name},`).join('\n')}
}
export const enum Op {
${Object.entries(commands).map(([name, code]) => `  ${name} = ${code},`).join('\n')}
}
export const content = ${JSON.stringify(canonical(content.frontend))} as const;
`);
    } else if (mode === '--verify-wasm' && target) {
      await verifyWasm(content, resolve(target));
    } else {
      problems('content.mjs', 'expected --frontend, --rust <path> or --verify-wasm <path>');
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
