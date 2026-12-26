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

export function renderHandcraftStockChips(data: Int32Array): string {
  const chips: string[] = [];
  for (let item = 1; item < content.items.length; item++) {
    const count = held(data, item);
    if (count <= 0) continue;
    chips.push(`<span class="hc-stock-chip" data-hc-stock-item="${item}" title="${textHtml(ITEM[item])}">${itemIcon(item)}<span>${textHtml(ITEM[item])}</span><strong class="mono">${count}</strong></span>`);
  }
  return chips.length ? chips.join('') : '<span class="hc-stock-empty">背包暂无物资</span>';
}

export function renderHandcraftSheet(data: Int32Array, state: AppState): { tag: string; title: string; html: string } {
  const phase = data[Meta.Phase];
  const lim = progression(data);
  const options = content.recipes.filter(r => r.handcraft && r.handcraft.unlockPhase <= phase);
  const cards = options.map(r => {
    const hc = r.handcraft!;
    const missing = hc.inputs.some(inp => held(data, inp.item) < inp.amount);
    const expanded = state.handcraftExpanded === r.key || state.handcraftExpanded === undefined;
    const ownedOut = held(data, r.output.item);
    const eq = hc.inputs.map(inp => {
      const cur = held(data, inp.item);
      const ok = cur >= inp.amount;
      return `<span class="recipe-eq-item" data-hc-ing="${r.key}-${inp.item}" style="color:${ok ? 'var(--ink)' : 'var(--coral)'}">${itemIcon(inp.item)}<span class="hc-ing-val">${cur}/${inp.amount}</span></span>`;
    }).join('<span>+</span>');

    return `<div class="bp-card hc-card" data-hc-card="${r.key}" data-missing="${missing}" data-crafting="false">
      <div class="city-head">
        <div class="recipe-chip-info">
          ${itemIcon(r.output.item)}
          <div>
            <div class="hc-title-row">
              <strong>${textHtml(ITEM[r.output.item])} ×${r.output.amount}</strong>
              <span class="hc-held-badge" data-hc-held="${r.output.item}">持有 ${ownedOut}</span>
            </div>
            <div class="bp-meta">${(hc.ticks / HZ).toFixed(2)}s · ${textHtml(t('ui.requiredMaterials'))}</div>
          </div>
        </div>
        <button type="button" class="btn btn--sm ${missing ? '' : 'btn--primary'} hold-btn" data-handcraft="${r.key}" ${missing ? 'disabled' : ''}>
          ${textHtml(t('ui.holdCraft'))}
          <span class="harvest-meter" aria-hidden="true"><span class="harvest-fill"></span></span>
        </button>
      </div>
      ${expanded ? `<div class="recipe-eq">${eq}</div>` : ''}
      <div class="hc-progress">
        <div class="hc-progress-track"><span class="hc-progress-fill" data-hc-fill="${r.key}" style="width:0%"></span></div>
        <span class="hc-progress-text mono" data-hc-status="${r.key}">${missing ? '原料不足' : '按住持续制作'}</span>
      </div>
    </div>`;
  }).join('');

  return {
    tag: `应急手工 · 背包 ${lim.used}/${lim.slots}`,
    title: t('ui.handcraft'),
    html: `
      <p class="objective-hint">提示：手搓仅用于开局应急补料；阶段交付请建「初号采矿机 → 冶炼炉 → 输送带直连枢纽」全自动完成。</p>
      <div class="hc-stock-panel">
        <div class="hc-stock-head">
          <span>当前背包物资（实时更新）</span>
          <span class="mono" data-hc-bag-slots>${lim.used}/${lim.slots} 格</span>
        </div>
        <div class="hc-stock-strip" data-hc-stock-strip>${renderHandcraftStockChips(data)}</div>
      </div>
      <div class="hc-cards">${cards}</div>
    `,
  };
}
