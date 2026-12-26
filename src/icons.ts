import { content } from './generated-content';

const itemArt: Record<string, string> = {
  iron: '<path fill="#b86b4d" d="m4 22 3-10 8-6 11 4 3 9-7 8H10Z"/><path fill="#f0a784" d="m7 12 8-6 6 6-5 7-9-2Z"/><path stroke="#4d261a" d="m15 19 6 7m-2-14 5-2"/>',
  copper: '<path fill="#288d63" d="m4 23 3-11 9-6 10 6 3 10-8 6H10Z"/><path fill="#5eead4" d="m7 12 9-6 10 6-8 4Z"/><path stroke="#0f4734" d="m9 20 5-4m7 6 4-4"/>',
  silica: '<path fill="#3b78b8" d="m4 24 4-11 6 3 4-12 8 4 3 12-7 7Z"/><path fill="#93c5fd" d="m14 16 4-12 6 6-4 13Z"/><path stroke="#1d3d66" d="m8 13 3 10"/>',
  coal: '<path fill="#384152" d="m4 18 7-11 13 2 4 11-8 7-13-3Z"/><path fill="#7c8a9e" d="m11 7 13 2 4 11-12-3Z"/><path stroke="#1a202c" d="m4 18 12 0 4 9"/>',
  'iron-plate': '<path fill="#7d95a8" d="m4 21 15-5 9 5-15 6Z"/><path fill="#b6cad9" d="m4 15 15-6 9 5-15 6Z"/><path fill="#e2eef7" d="m4 10 15-5 9 5-15 6Z"/>',
  'copper-ingot': '<path fill="#b96331" d="M4 23l4-10 16-5 4 9-4 7-16 4Z"/><path fill="#f5a665" d="m8 13 16-5 4 9-17 6Z"/>',
  silicon: '<path fill="#457ec2" d="M4 21 10 10l15-3 3 10-6 9-14 2Z"/><path fill="#99d2ff" d="M10 10l15-3 3 10-16 4Z"/><path stroke="#e0f4ff" d="M12 14l11-2"/>',
  'copper-wire': '<rect x="7" y="6" width="18" height="20" rx="5" fill="#9a5026"/><path d="M8 11h16M8 15h16M8 19h16M8 23h16m-7 3v3" stroke="#fbbf24" stroke-width="2.4"/>',
  frame: '<path fill="#c8ba89" fill-rule="evenodd" d="M4 6h24v20H4zm5 5v10h14V11Z"/><path stroke="#574d33" d="m5 7 4 4m14-4 4 4M5 25l4-4m14 0 4 4"/>',
  lens: '<ellipse cx="16" cy="16" rx="12" ry="9" fill="#5e7bc4"/><ellipse cx="16" cy="15" rx="9" ry="6" fill="#c7e4ff"/><path d="m11 16 4-4m2 6 5-5" stroke="#ffffff" stroke-width="1.6"/>',
  core: '<rect x="6" y="7" width="20" height="18" rx="3" fill="#0d9488"/><rect x="11" y="11" width="10" height="10" rx="1.5" fill="#5eead4"/><path stroke="#22d3ee" stroke-width="2" d="M3 12h3m-3 4h3m-3 4h3m20-8h3m-3 4h3m-3 4h3"/>',
  coil: '<path fill="#c97236" d="M5 12h5l2-6h8l2 6h5v8h-5l-2 6h-8l-2-6H5Z"/><rect x="12" y="10" width="8" height="12" rx="1" fill="#fcd34d"/><path stroke="#7c3e12" d="M15 10v12m3-12v12"/>',
  'speed-module': '<rect x="5" y="7" width="22" height="18" rx="3" fill="#6d28d9"/><path stroke="#e9d5ff" stroke-width="2.2" d="m9 13 4 3-4 3m6-6 4 3-4 3m6-6 4 3-4 3"/>',
  mirror: '<path fill="#ca8a04" d="m5 10 12-6 10 6v13l-12 5-10-5Z"/><path fill="#fde68a" d="m5 10 10 5 12-5M15 15v13"/><path stroke="#78350f" d="m9 13 13-6"/>',
  kit: '<path fill="#b47b3c" d="m4 10 12-5 12 5v13l-12 5-12-5Z"/><path fill="#fcd34d" d="m4 10 12 5 12-5"/><path stroke="#452811" d="M16 15v13m-7-13 5 2"/>',
};

const machineArt: Record<string, string> = {
  empty: '<rect x="5" y="5" width="22" height="22" rx="3" stroke-dasharray="3 3"/>',
  belt: '<rect x="3" y="9" width="26" height="14" rx="4"/><path d="M9 9v14m14-14v14m-10-7h7m-3-3 3 3-3 3"/>',
  'fast-belt': '<rect x="3" y="9" width="26" height="14" rx="4"/><path class="accent cyan" d="m9 12 4 4-4 4m6-8 4 4-4 4"/>',
  'express-belt': '<rect x="3" y="8" width="26" height="16" rx="3"/><path class="accent amber" d="m8 11 4 5-4 5m6-10 4 5-4 5m6-10 4 5-4 5"/>',
  'ultra-belt': '<rect x="3" y="7" width="26" height="18" rx="3"/><path class="accent violet" d="M6 11h20M6 21h20m-20-5h21m-5-4 5 4-5 4"/>',
  splitter: '<path d="M3 11h13l11-5v7l-9 3 9 3v7l-11-5H3Z"/><path class="accent cyan" d="M7 16h8m5-7 3 2-3 2m0 6 3 2-3 2"/>',
  merger: '<path d="M3 7h7l9 9h10M3 25h7l9-9m-11-11 3 3-3 3m0 12 3 3-3 3"/><path class="accent amber" d="m22 13 4 3-4 3"/>',
  crossing: '<path d="M3 11h8m10 0h8M3 21h8m10 0h8m-15-17h8v24h-8z"/><path class="accent cyan" d="M4 16h6m12 0h6m-12-9v18"/>',
  depot: '<path d="m4 10 12-5 12 5v14l-12 4-12-4Zm0 0 12 5 12-5m-12 5v13"/><path class="accent amber" d="M11 19h10v5H11z"/>',
  'basic-miner': '<path d="M5 26h22M8 24V8h16v16M8 12h16m-8 0v8m-4-2 4 4 4-4"/><path class="accent iron" d="m11 25 5-2 5 2-5 3Z"/>',
  'industrial-miner': '<path d="M4 25h24M6 24V7h20v17M12 11h8l-4 10Zm4-2V4"/><path class="accent cyan" d="m11 26 5-3 5 3-5 3Z"/>',
  'reinforced-miner': '<path d="M4 25h24M5 24V6h22v18M11 10h10l-5 11Zm5-3V3"/><path class="accent violet" d="m10 26 6-3 6 3-6 3Z"/>',
  smelter: '<path d="M5 27V12l4-6h14l4 6v15ZM10 6V3h7v3"/><path class="accent amber" d="M11 24v-4c0-3 3-4 5-7 1 3 4 4 5 8v3Z"/>',
  fabricator: '<rect x="5" y="7" width="22" height="19" rx="2"/><path d="M9 12h14m-7 0v6m-6 3h12"/><path class="accent cyan" d="M13 18h6v4h-6z"/>',
  assembler: '<rect x="4" y="6" width="24" height="20" rx="2"/><path d="M8 10v12m16-12v12M8 13l4 3m12-3-4 3"/><path class="accent amber" d="m16 12 5 3v5l-5 3-5-3v-5Z"/>',
  splicer: '<rect x="3" y="5" width="26" height="22" rx="3"/><path class="accent amber" d="M5 10h5l6 6h11M5 16h11M5 22h5l6-6"/>',
  pole: '<path d="M16 5v22M9 10h14M11 14h10M12 27h8"/><circle class="accent cyan" cx="16" cy="7" r="2.5"/>',
  substation: '<rect x="6" y="13" width="20" height="14" rx="2"/><path d="M11 13V7h10v6M8 9h16"/><path class="accent cyan" d="m17 15-4 6h3l-1 4 4-6h-3Z"/>',
  generator: '<rect x="4" y="9" width="24" height="17" rx="2"/><path d="M20 9V5h5v4"/><circle cx="14" cy="17" r="5"/><path class="accent amber" d="m15 12-3 5h3l-1 5 4-6h-3Z"/>',
  solar: '<path class="accent cyan" d="M7 7h20l-4 14H3Z"/><path d="m12 7-4 14m12-14-4 14M5 14h20m-9 7v6m-6 0h12"/>',
  battery: '<rect x="6" y="7" width="20" height="20" rx="2"/><path d="M12 7V4h8v3"/><path class="accent cyan" d="M10 12h3v11h-3zm5 0h3v11h-3zm5 0h2v11h-2z"/>',
  hub: '<polygon points="16,3 28,10 28,22 16,29 4,22 4,10"/><circle class="accent amber" cx="16" cy="16" r="5"/>',
  station: '<path d="M6 8c-3 9 7 17 15 11L6 8Zm10 9 6-10m-6 12v7m-7 0h14"/><circle class="accent amber" cx="23" cy="6" r="2.5"/>',
  'freight-yard': '<rect x="4" y="7" width="24" height="18" rx="2"/><path d="M4 13h24M8 20h16m-12 0v5m8-5v5"/><path class="accent amber" d="M9 9h5v2H9zm9 0h5v2h-5z"/>',
};

const actionArt = {
  task: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="m8 9 1.5 1.5L12 8m-4 7 1.5 1.5L12 14m3-4h2m-2 6h2"/>',
  guide: '<path d="M12 6c-2.5-2-5.5-2.5-9-1.5v14c3.5-1 6.5-.5 9 1.5 2.5-2 5.5-2.5 9-1.5v-14c-3.5-1-6.5-.5-9 1.5Zm0 0v14"/>',
  build: '<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Zm0 9v9m0-9 8-4.5M12 12 4 7.5"/>',
  bag: '<path d="M6 8h12l1 12H5L6 8Zm3 0V6a3 3 0 0 1 6 0v2"/>',
  orbit: '<circle cx="12" cy="12" r="4"/><ellipse cx="12" cy="12" rx="10" ry="4.5" transform="rotate(-24 12 12)"/>',
  power: '<path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z"/>',
  wire: '<circle cx="5" cy="12" r="2.6"/><circle cx="19" cy="12" r="2.6"/><path d="M7.5 13c2.5 4.2 6.5 4.2 9 0"/>',
  hammer: '<path d="m14.5 5.5 4 4-9 9-4-4 9-9Zm2-2 2 2-1.5 1.5-2-2L16.5 3.5Z"/><path d="M4 20l4-1-3-3-1 4Z"/>',
  pipette: '<path d="m18 3 3 3-3 3-3-3 3-3Zm-3 3L6 15l-2 5 5-2 9-9"/>',
  rotate: '<path d="M20 10a8 8 0 1 0-2.8 8.1M20 4v6h-6"/>',
  check: '<path d="m5 12 5 5L20 7"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  home: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3"/>',
  archive: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M8 4v6h8V4M8 20v-5h8v5"/>',
  handcraft: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76Z"/>',
  blueprint: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9h10M7 13h6M7 17h4m6-4v4m-2-2h4"/>',
  play: '<polygon points="7,5 19,12 7,19" fill="currentColor" stroke="none"/>',
  pause: '<rect x="6" y="5" width="4" height="14" rx="1" fill="currentColor" stroke="none"/><rect x="14" y="5" width="4" height="14" rx="1" fill="currentColor" stroke="none"/>',
  fill: '<path d="M12 4v12m0 0-4-4m4 4 4-4M5 20h14"/>',
  take: '<path d="M12 16V4m0 0-4 4m4-4 4 4M5 20h14"/>',
};

export type ActionIconName = keyof typeof actionArt;

export function itemIcon(item: number) {
  const id = content.items[item]?.icon ?? '';
  return `<svg class="item-icon" viewBox="0 0 32 32" aria-hidden="true" fill="none" stroke="#0c1526" stroke-width="1.2" stroke-linejoin="round">${itemArt[id] ?? ''}</svg>`;
}

export function machineIcon(kind: number) {
  const id = content.machines[kind]?.icon ?? 'empty';
  return `<svg class="machine-icon" viewBox="0 0 32 32" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${machineArt[id] ?? ''}</svg>`;
}

export function actionIcon(name: ActionIconName) {
  return `<svg class="action-icon action-icon--${name}" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${actionArt[name]}</svg>`;
}
