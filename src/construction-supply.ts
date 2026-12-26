import { ConstructionPaymentRecord, WarehouseRecord } from './generated-content';
import { checkRows } from './wire-read';
import { held } from './model';
import { warehouseTotals, type Material } from './sim-data';

export type SupplySource = { tile: number; used: Material[] };

export class ConstructionSupply {
  private request = 0;
  private key = '';
  private sources: SupplySource[] = [];

  constructor(private send: (message: { type: 'construction-payment'; request: number; anchor: number; words: number[] }) => void) {}

  clear() {
    this.key = '';
    this.sources = [];
  }

  preview(data: Int32Array, anchor: number | undefined, materials: Material[]): SupplySource[] {
    if (anchor === undefined || anchor < 0 || !materials.length) {
      this.clear();
      return [];
    }
    const needsDepot = materials.some(({ item, count }) => held(data, item) < count);
    if (!needsDepot) {
      this.clear();
      return [];
    }
    const totals = warehouseTotals(data);
    const key = `${anchor}:${materials.map(m => `${m.item}=${m.count}/${held(data, m.item)}/${totals.get(m.item) ?? 0}`).join(',')}`;
    if (key !== this.key) {
      this.key = key;
      this.sources = [];
      const words = materials.flatMap(({ item, count }) => [item, count]);
      this.send({ type: 'construction-payment', request: ++this.request, anchor, words });
    }
    return this.sources;
  }

  receive(request: number, buffer: ArrayBuffer): boolean {
    if (request !== this.request) return false;
    const words = new Int32Array(buffer);
    if (words[ConstructionPaymentRecord.status] !== 1) {
      this.sources = [];
      return true;
    }
    checkRows('ConstructionPayment', ConstructionPaymentRecord.words, words.length, WarehouseRecord.words);
    const byTile = new Map<number, Material[]>();
    for (let i = ConstructionPaymentRecord.words; i < words.length; i += WarehouseRecord.words) {
      const tile = words[i + WarehouseRecord.tile];
      const item = words[i + WarehouseRecord.item];
      const count = words[i + WarehouseRecord.count];
      const list = byTile.get(tile) ?? [];
      list.push({ item, count });
      byTile.set(tile, list);
    }
    this.sources = [...byTile.entries()].map(([tile, used]) => ({ tile, used }));
    return true;
  }
}
