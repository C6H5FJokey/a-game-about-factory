import { content } from '../generated-content';
import { Field, HZ, Kind, Meta, cell, held, progression, stackLimit } from '../model';
import { deviceAt } from '../sim-data';
import { ITEM, MACHINE, itemDescription } from '../catalog-text';
import { itemIcon } from '../icons';
import { t, textHtml } from '../i18n';
import type { AppState } from '../app/store';

export function renderInventorySheet(data: Int32Array, state: AppState): { tag: string; title: string; html: string } {
  const lim = progression(data);
  const pct = Math.min(100, Math.round(lim.used / Math.max(1, lim.slots) * 100));
  const selectedKind = state.selected >= 0 ? cell(data, state.selected, Field.Kind) : 0;
  const selectedDev = state.selected >= 0 ? deviceAt(data, state.selected) : undefined;
  const canDepositToSelected = selectedKind === Kind.Depot || selectedKind === Kind.FreightYard || selectedKind === Kind.Hub;

  const slotsHtml: string[] = [];
  for (let item = 1; item < content.items.length; item++) {
    const count = held(data, item);
    if (count <= 0) continue;
    const limit = stackLimit(data, item);
    const stacks = Math.ceil(count / limit);
    for (let s = 0; s < stacks; s++) {
      const amt = s === stacks - 1 ? count - s * limit : limit;
      const act = canDepositToSelected && selectedDev
        ? `deposit-item-${state.selected}-${selectedDev.identity}-${item}-${amt}`
        : `open-drop-${item}`;
      slotsHtml.push(`<button type="button" class="slot-btn" data-action="${act}" data-quick="item-${item}" data-count="${amt}" title="${textHtml(ITEM[item])} ×${amt} (${itemDescription(item)})">
        ${itemIcon(item)}
        <span class="slot-count">${amt}</span>
      </button>`);
    }
  }

  return {
    tag: t('ui.backpack', { used: lim.used, slots: lim.slots }),
    title: t('ui.stock'),
    html: `
      <div class="progress-track"><span style="width:${pct}%"></span></div>
      ${canDepositToSelected ? `<p class="objective-hint">点击任意物资格可直接存入当前选中的「${textHtml(MACHINE[selectedKind].name)}」。</p>` : '<p class="objective-desc">点击任意物资格可丢弃到地图，建造时自动优先消耗背包与就近储物仓。</p>'}
      <div class="slot-grid">${slotsHtml.length ? slotsHtml.join('') : '<p class="objective-desc">背包空空如也。</p>'}</div>
    `,
  };
}

export function renderHandcraftSheet(data: Int32Array, state: AppState): { tag: string; title: string; html: string } {
  const phase = data[Meta.Phase];
  const options = content.recipes.filter(r => r.handcraft && r.handcraft.unlockPhase <= phase);
  const cards = options.map(r => {
    const hc = r.handcraft!;
    const missing = hc.inputs.some(inp => held(data, inp.item) < inp.amount);
    const expanded = state.handcraftExpanded === r.key || state.handcraftExpanded === undefined;
    const eq = hc.inputs.map(inp => {
      const ok = held(data, inp.item) >= inp.amount;
      return `<span class="recipe-eq-item" style="color:${ok ? 'var(--ink)' : 'var(--coral)'}">${itemIcon(inp.item)}${held(data, inp.item)}/${inp.amount}</span>`;
    }).join('<span>+</span>');

    return `<div class="bp-card" style="border-color:${missing ? 'rgba(251,113,133,0.3)' : 'var(--glass-border)'}">
      <div class="city-head">
        <div class="recipe-chip-info">
          ${itemIcon(r.output.item)}
          <div>
            <strong>${textHtml(ITEM[r.output.item])} ×${r.output.amount}</strong>
            <div class="bp-meta">${(hc.ticks / HZ).toFixed(2)}s · ${textHtml(t('ui.requiredMaterials'))}</div>
          </div>
        </div>
        <button type="button" class="btn btn--sm ${missing ? '' : 'btn--primary'} hold-btn" data-handcraft="${r.key}" ${missing ? 'disabled' : ''}>
          ${textHtml(t('ui.holdCraft'))}
          <span class="harvest-meter" aria-hidden="true"><span class="harvest-fill"></span></span>
        </button>
      </div>
      ${expanded ? `<div class="recipe-eq">${eq}</div>` : ''}
    </div>`;
  }).join('');

  return {
    tag: '应急手工加工',
    title: t('ui.handcraft'),
    html: `<p class="objective-desc">长按制作按钮即可快速手搓开场基础零件，松手即停。</p>${cards}`,
  };
}
