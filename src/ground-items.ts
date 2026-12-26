import { xy } from './model';
import { GroundRecord, ViewSection } from './generated-content';
import { viewSection } from './world-view';
import { itemIcon } from './icons';
import { ITEM } from './catalog-text';
import { t, textHtml } from './i18n';
import type { Camera } from './render/camera';

export type GroundPile = { tile: number; item: number; id: number; count: number };

const pileCache = new WeakMap<Int32Array, Map<number, GroundPile[]>>();

export function groundPiles(data: Int32Array): Map<number, GroundPile[]> {
  let map = pileCache.get(data);
  if (map) return map;
  map = new Map();
  const sec = viewSection(data, ViewSection.Ground);
  if (sec) {
    for (let i = sec[0]; i < sec[1]; i += GroundRecord.words) {
      const tile = data[i + GroundRecord.tile];
      const pile: GroundPile = {
        tile,
        item: data[i + GroundRecord.item],
        id: data[i + GroundRecord.id],
        count: data[i + GroundRecord.count],
      };
      const list = map.get(tile);
      if (list) list.push(pile);
      else map.set(tile, [pile]);
    }
  }
  pileCache.set(data, map);
  return map;
}

export function bindGroundMarkers(container: HTMLElement, onOpen: (tiles: number[]) => void) {
  let lastKey = '';
  container.addEventListener('click', event => {
    const btn = (event.target as Element).closest<HTMLButtonElement>('button[data-tiles]');
    if (!btn || btn.disabled) return;
    onOpen(btn.dataset.tiles!.split(',').map(Number));
  });
  return {
    render(data: Int32Array, camera: Camera, interactive: boolean) {
      const piles = groundPiles(data);
      if (!piles.size) {
        if (lastKey) { container.innerHTML = ''; lastKey = ''; }
        return;
      }
      const html: string[] = [];
      let key = interactive ? '1:' : '0:';
      for (const [tile, list] of piles) {
        const [x, y] = xy(tile);
        const [sx, sy] = camera.toScreen(x + 0.72, y + 0.72);
        if (sx < -30 || sx > camera.width + 30 || sy < -30 || sy > camera.height + 30) continue;
        const first = list[0];
        const total = list.reduce((s, p) => s + p.count, 0);
        const label = list.length === 1
          ? `${ITEM[first.item]} ×${first.count}`
          : t('ui.groundItems') + ` (${list.length})`;
        key += `${tile}:${total}:${Math.round(sx)},${Math.round(sy)};`;
        html.push(`<button type="button" class="ground-marker" data-tiles="${tile}" ${interactive ? '' : 'disabled'} style="transform:translate(${Math.round(sx)}px,${Math.round(sy)}px) translate(-50%,-50%)" aria-label="${textHtml(label)}" title="${textHtml(label)}">${itemIcon(first.item)}<span>${total}</span></button>`);
      }
      if (key !== lastKey) {
        container.innerHTML = html.join('');
        lastKey = key;
      }
    },
  };
}
