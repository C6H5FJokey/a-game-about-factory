import { content } from '../generated-content';
import {
  DIRECTION, Field, HZ, Kind, Meta, SPEED_MODULE,
  bridgeheadRole, cell, energyMj, held, isMiner, isPowerNode, isTransport, mw, selectedRecipe, wirePortsOf, wireSpanOf, xy,
} from '../model';
import { cargoAt, design, deviceAt, faultTiles, gridStats, wireNeighbors, type SlotData } from '../sim-data';
import { ITEM, MACHINE, statusText } from '../catalog-text';
import { actionIcon, itemIcon, machineIcon } from '../icons';
import { t, textHtml } from '../i18n';
import type { AppState } from '../app/store';

function coords(tile: number) {
  const [x, y] = xy(tile);
  return `${x}, ${y}`;
}

function slotButton(tile: number, identity: number, slot: SlotData, hint: string): string {
  const action = slot.role === 'output' || (slot.role === 'input' && slot.canTake && slot.count > 0)
    ? `take-slot-${tile}-${identity}-${slot.item}-${slot.role === 'input' ? 1 : slot.role === 'output' ? 2 : 3}`
    : `put-slot-${tile}-${identity}-${slot.item}-${slot.role === 'module' ? 3 : 1}`;
  return `<button type="button" class="slot-btn" data-action="${action}" data-count="${slot.count}" title="${textHtml(hint)}">
    ${itemIcon(slot.item)}
    <span class="slot-count">${slot.count}</span>
  </button>`;
}

export function renderInspector(data: Int32Array, state: AppState): { tag: string; title: string; tools: string; html: string } {
  const tile = state.selected;
  if (tile < 0) {
    return { tag: '', title: '检查地图', tools: '', html: '<p class="objective-desc">点按地图上的任意设备、矿脉或输送带即可查看详情。</p>' };
  }
  const kind = cell(data, tile, Field.Kind);
  const ore = cell(data, tile, Field.Ore);

  // Raw ore tile (no building on top)
  if (!kind && ore > 0) {
    return {
      tag: `矿脉 · ${coords(tile)}`,
      title: ITEM[ore],
      tools: '',
      html: `
        <div class="recipe-chip">
          <div class="recipe-chip-info">
            ${itemIcon(ore)}
            <div class="recipe-chip-text">
              <strong>${textHtml(ITEM[ore])}富矿脉</strong>
              <span>可在矿脉上放置 2×2 采矿机自动开采</span>
            </div>
          </div>
        </div>
        <button type="button" class="btn btn--primary btn--full hold-btn" data-gather="${tile}">
          ${textHtml(t('ui.holdGather'))}
          <span class="harvest-meter" aria-hidden="true"><span class="harvest-fill"></span></span>
        </button>
        <button type="button" class="btn btn--cyan btn--full" data-tool="${Kind.BasicMiner}">
          ${machineIcon(Kind.BasicMiner)} 建造初号采矿机
        </button>
      `,
    };
  }

  if (!kind) {
    return { tag: coords(tile), title: MACHINE[0].name, tools: '', html: '<p class="objective-desc">可在此处建设厂房、配电杆或输送带。</p>' };
  }

  const spec = content.machines[kind];
  const dev = deviceAt(data, tile);
  const status = cell(data, tile, Field.Status);
  const dir = cell(data, tile, Field.Direction);
  const group = cell(data, tile, Field.Grid);
  const cfg = cell(data, tile, Field.Config);
  const progress = cell(data, tile, Field.Progress);
  const energy = cell(data, tile, Field.Energy);
  const identity = dev?.identity ?? 0;

  const tools = [
    kind !== Kind.Hub && kind !== Kind.Station ? `<button type="button" class="icon-btn" data-action="rotate-device" title="旋转 (R)">${actionIcon('rotate')}</button>` : '',
    kind !== Kind.Hub ? `<button type="button" class="icon-btn" data-action="pipette-selected" title="吸管复制 (Q)">${actionIcon('pipette')}</button>` : '',
    kind !== Kind.Hub ? `<button type="button" class="icon-btn icon-btn--danger" data-action="remove-selected" title="拆除设备">${actionIcon('hammer')}</button>` : '',
  ].join('');

  // Dedicated Scrollable Recipe Picker Sub-View! (Completely solves old TODO!)
  if (state.pickingRecipe && spec.processing) {
    const phase = data[Meta.Phase];
    const current = selectedRecipe(data, tile);
    const compatible = content.recipes.filter(r => (r.machines as readonly number[]).includes(kind) && r.unlockPhase <= phase);
    const listHtml = compatible.map(r => {
      const rate = Math.round((r.output.amount * HZ * 60) / r.ticks);
      const active = current?.key === r.key;
      const inEq = r.inputs.map(i => `<span class="recipe-eq-item">${itemIcon(i.item)}×${i.amount}</span>`).join('<span>+</span>');
      return `<button type="button" class="recipe-option" data-action="choose-recipe-${r.key}" aria-pressed="${active}">
        <div class="recipe-eq">
          ${inEq}
          <span class="recipe-eq-arrow">→</span>
          <span class="recipe-eq-item">${itemIcon(r.output.item)}<strong>${textHtml(ITEM[r.output.item])} ×${r.output.amount}</strong></span>
        </div>
        <div class="recipe-rate">${rate}/m<br><span style="color:var(--ink-muted)">${(r.ticks / HZ).toFixed(1)}s</span></div>
      </button>`;
    }).join('');
    return {
      tag: `${MACHINE[kind].name} · ${coords(tile)}`,
      title: t('ui.recipeListTitle'),
      tools: `<button type="button" class="btn btn--sm" data-action="close-recipe-picker">${textHtml(t('ui.backToDevice'))}</button>`,
      html: `<div class="recipe-picker-list">${listHtml}</div>`,
    };
  }

  // Central Hub Inspector
  if (kind === Kind.Hub) {
    const phaseIdx = data[Meta.Phase];
    const phaseSpec = content.progression.phases[phaseIdx];
    const delivHtml = phaseSpec ? phaseSpec.deliveries.map((d, idx) => {
      const done = data[Meta.PhaseDelivered + idx] ?? 0;
      const pct = Math.min(100, Math.round(done / Math.max(1, d.amount) * 100));
      return `<div class="delivery-row">
        ${itemIcon(d.item)}
        <div>
          <div>${textHtml(ITEM[d.item])}</div>
          <div class="delivery-bar" data-done="${done >= d.amount}"><span style="width:${pct}%"></span></div>
        </div>
        <span class="mono">${done}/${d.amount}</span>
      </div>`;
    }).join('') : `<p class="objective-desc">${textHtml(t('ui.victoryBanner'))}</p>`;

    return {
      tag: `基地核心 · ${coords(tile)}`,
      title: MACHINE[kind].name,
      tools: '',
      html: `
        <div class="status-banner" data-state="ok"><span>四面入口支持输送带自动吞货</span><span class="mono">P${Math.min(4, phaseIdx + 1)}</span></div>
        ${phaseSpec ? `<p class="objective-desc">${textHtml(t(phaseSpec.descriptionKey))}</p>` : ''}
        ${delivHtml}
        ${phaseSpec?.deliveries.length ? `<button type="button" class="btn btn--primary btn--full" data-action="submit-hub">${actionIcon('fill')} ${textHtml(t('ui.submitHub'))}</button>` : ''}
      `,
    };
  }

  // Transport Belt / Splitter / Merger / Crossing
  if (isTransport(kind)) {
    const d = design(kind);
    const lanes = d?.lanes ?? 1;
    let cargoHtml = '';
    for (let lane = 0; lane < lanes; lane++) {
      const c = cargoAt(data, tile, lane);
      if (c) {
        cargoHtml += `<div class="recipe-chip">
          <div class="recipe-chip-info">
            ${itemIcon(c.item)}
            <div class="recipe-chip-text">
              <strong>${textHtml(ITEM[c.item])}</strong>
              <span>${c.blocked ? '下游堵塞' : '在途流动中'}</span>
            </div>
          </div>
          <button type="button" class="btn btn--sm btn--cyan" data-action="take-cargo-${tile}-${lane}-${c.item}-${c.id}-${c.identity}">取走</button>
        </div>`;
      }
    }
    return {
      tag: `物流 · ${coords(tile)}`,
      title: MACHINE[kind].name,
      tools,
      html: `
        <div class="stat-grid">
          <dl class="stat-box"><dt>额定吞吐</dt><dd>${d?.rate ?? 60} 件/分</dd></dl>
          <dl class="stat-box"><dt>流向</dt><dd>${DIRECTION[dir]}</dd></dl>
        </div>
        ${kind === Kind.Splitter ? `<button type="button" class="btn btn--full" data-action="configure-device">当前分流：${cfg ? '直行优先' : '均匀交替'}（点击切换）</button>` : ''}
        ${cargoHtml || '<p class="objective-desc">当前带面空闲。</p>'}
      `,
    };
  }

  // Standard Machine / Power / Depot / Freight Yard Inspector
  const stateAttr = status === 1 ? 'ok' : status === 3 ? 'fault' : 'warn';
  const gridBadge = group > 0
    ? t('ui.gridLabel', { id: group })
    : kind === Kind.BasicMiner
      ? '0 MW 独立动力'
      : isPowerNode(kind) || kind === Kind.Depot || kind === Kind.FreightYard
        ? `${spec.width}×${spec.height}`
        : t('ui.noPower');
  let body = `<div class="status-banner" data-state="${stateAttr}">
    <span>${textHtml(statusText(status))}</span>
    <span class="mono">${gridBadge}</span>
  </div>`;

  // Graphical Production Flow Card for Processing & Mining Machines!
  const chosen = selectedRecipe(data, tile);
  const recipeSpec = chosen ? content.recipes.find(r => r.key === chosen.key) : undefined;
  const slots = dev?.slots ?? [];
  const inSlots = slots.filter(s => s.role === 'input');
  const outSlots = slots.filter(s => s.role === 'output');

  if (spec.processing) {
    if (recipeSpec && chosen) {
      const pct = Math.min(100, Math.round(progress / Math.max(1, chosen.ticks) * 100));
      const rate = Math.round((recipeSpec.output.amount * HZ * 60) / Math.max(1, chosen.ticks));
      body += `
        <div class="recipe-chip">
          <div class="recipe-chip-info">
            ${itemIcon(recipeSpec.output.item)}
            <div class="recipe-chip-text">
              <strong>${textHtml(t(recipeSpec.nameKey))}</strong>
              <span>${rate} 件/分 · ${(chosen.ticks / HZ).toFixed(1)}s · ${mw(chosen.power)}</span>
            </div>
          </div>
          <button type="button" class="btn btn--sm btn--cyan" data-action="open-recipe-picker">${textHtml(t('ui.chooseRecipe'))}</button>
        </div>
        <div class="flow-card">
          <div class="flow-col">
            <span class="flow-col-label">${textHtml(t('ui.input'))}</span>
            <div class="slot-grid">${inSlots.map(s => slotButton(tile, identity, s, `点击取回 ${ITEM[s.item]}`)).join('')}</div>
          </div>
          <div class="flow-center">
            <span class="flow-arrow">──▶</span>
            <div class="progress-track"><span style="width:${pct}%"></span></div>
            <span class="progress-meta">${pct}%</span>
          </div>
          <div class="flow-col">
            <span class="flow-col-label">${textHtml(t('ui.output'))}</span>
            <div class="slot-grid">${outSlots.map(s => slotButton(tile, identity, s, `点击收取 ${ITEM[s.item]}`)).join('')}</div>
          </div>
        </div>
        <div class="action-row">
          <button type="button" class="btn btn--cyan btn--sm" data-action="quick-fill-${tile}-${identity}">${actionIcon('fill')} ${textHtml(t('ui.quickFill'))}</button>
          <button type="button" class="btn btn--primary btn--sm" data-action="quick-take-${tile}-${identity}">${actionIcon('take')} ${textHtml(t('ui.quickTake'))}</button>
        </div>
      `;
    } else {
      body += `
        <div class="recipe-chip">
          <div class="recipe-chip-info">
            ${machineIcon(kind)}
            <div class="recipe-chip-text">
              <strong>${textHtml(t('ui.noRecipe'))}</strong>
              <span>选择配方后机器即可进料加工</span>
            </div>
          </div>
          <button type="button" class="btn btn--primary btn--sm" data-action="open-recipe-picker">${textHtml(t('ui.selectRecipe'))}</button>
        </div>
      `;
    }
  } else if (isMiner(kind)) {
    const oreItem = dev?.ore || cell(data, tile, Field.Ore);
    const d = design(kind);
    const mods = dev?.modules ?? 0;
    const baseTicks = Math.ceil((HZ * 60) / Math.max(1, d?.minerRate ?? 30));
    const effTicks = Math.max(1, Math.ceil(baseTicks * 100 / (100 + mods * 35)));
    const pct = Math.min(100, Math.round(progress / effTicks * 100));
    const rate = Math.round((HZ * 60) / effTicks);
    body += `
      <div class="flow-card">
        <div class="flow-col">
          <span class="flow-col-label">矿脉</span>
          ${itemIcon(oreItem)}
          <span class="mono" style="font-size:11px">${textHtml(ITEM[oreItem])}</span>
        </div>
        <div class="flow-center">
          <span class="flow-arrow">──▶</span>
          <div class="progress-track"><span style="width:${pct}%"></span></div>
          <span class="progress-meta">${rate}/分 · ${pct}%</span>
        </div>
        <div class="flow-col">
          <span class="flow-col-label">${textHtml(t('ui.output'))}</span>
          <div class="slot-grid">${outSlots.map(s => slotButton(tile, identity, s, `点击收取 ${ITEM[s.item]}`)).join('')}</div>
        </div>
      </div>
      <button type="button" class="btn btn--primary btn--sm btn--full" data-action="quick-take-${tile}-${identity}">${actionIcon('take')} ${textHtml(t('ui.quickTake'))}</button>
    `;
  } else if (kind === Kind.Depot || kind === Kind.FreightYard) {
    const usedSlots = slots.reduce((s, sl) => s + Math.ceil(sl.count / Math.max(1, sl.stack)), 0);
    const maxSlots = spec.storageSlots;
    const roleInfo = kind === Kind.FreightYard ? bridgeheadRole(tile) : undefined;
    body += `
      ${roleInfo ? `<p class="objective-desc">${roleInfo[1] ? '发货站：自动按班次装入 6 格货箱飞越裂谷（含速度模块）。' : '到货站：自动解箱并通过东侧出口送出至本地产线。'}</p>` : ''}
      <div class="stat-grid">
        <dl class="stat-box"><dt>已用容量</dt><dd>${usedSlots} / ${maxSlots} 格</dd></dl>
        ${kind === Kind.Depot ? `<dl class="stat-box"><dt>输出过滤</dt><dd>${cfg ? textHtml(ITEM[cfg]) : '仅收货'}</dd></dl>` : `<dl class="stat-box"><dt>班线角色</dt><dd>${roleInfo?.[1] ? '发货站' : '到货站'}</dd></dl>`}
      </div>
      <div class="slot-grid">
        ${slots.length ? slots.map(s => slotButton(tile, identity, s, `点击取出 ${ITEM[s.item]}`)).join('') : '<p class="objective-desc">当前内部空置。打开背包点选物资可存入此仓。</p>'}
      </div>
      <div class="action-row">
        ${kind === Kind.Depot ? `<button type="button" class="btn btn--sm" data-action="configure-device">${textHtml(t('ui.warehouseConfigure'))}</button>` : ''}
        <button type="button" class="btn btn--primary btn--sm" data-action="quick-take-${tile}-${identity}">${actionIcon('take')} ${textHtml(t('ui.quickTake'))}</button>
      </div>
    `;
  } else if (kind === Kind.Generator) {
    body += `
      <div class="flow-card">
        <div class="flow-col">
          <span class="flow-col-label">煤燃料</span>
          <div class="slot-grid">${inSlots.map(s => slotButton(tile, identity, s, '煤燃料槽')).join('')}</div>
        </div>
        <div class="flow-center">
          <span class="flow-arrow">⚡</span>
          <span class="progress-meta">${mw(dev?.generated ?? 0)}</span>
        </div>
        <div class="flow-col">
          <span class="flow-col-label">额定基荷</span>
          <strong class="mono" style="color:var(--gold)">${mw(spec.generation)}</strong>
        </div>
      </div>
      <button type="button" class="btn btn--cyan btn--sm btn--full" data-action="quick-fill-${tile}-${identity}">${actionIcon('fill')} 一键填入煤燃料</button>
    `;
  } else if (kind === Kind.Battery) {
    const cap = spec.batteryCapacity || 72000;
    const pct = Math.min(100, Math.round(energy / cap * 100));
    body += `
      <div class="stat-grid">
        <dl class="stat-box"><dt>当前储能</dt><dd>${energyMj(energy).toFixed(1)} / ${energyMj(cap).toFixed(0)} MJ</dd></dl>
        <dl class="stat-box"><dt>充 / 放功率</dt><dd>${dev?.charged ? `+${mw(dev.charged)}` : dev?.discharged ? `-${mw(dev.discharged)}` : '0.0 MW'}</dd></dl>
      </div>
      <div class="progress-track"><span style="width:${pct}%"></span></div>
    `;
  } else if (kind === Kind.Solar) {
    body += `
      <div class="stat-grid">
        <dl class="stat-box"><dt>当前日照发电</dt><dd style="color:var(--gold)">${mw(dev?.generated ?? 0)}</dd></dl>
        <dl class="stat-box"><dt>光带峰值出力</dt><dd>${mw(spec.generation)}</dd></dl>
      </div>
      <p class="objective-desc">极夜期间休眠；轨道日光带扫过阵列时爆发高额发电，建议搭配蓄电池组削峰填谷。</p>
    `;
  } else if (kind === Kind.Station) {
    body += `
      <div class="slot-grid">${inSlots.map(s => slotButton(tile, identity, s, `${ITEM[s.item]} 槽位`)).join('')}</div>
      <div class="action-row">
        <button type="button" class="btn btn--cyan btn--sm" data-action="quick-fill-${tile}-${identity}">${actionIcon('fill')} 填入镜阵/煤/校准芯</button>
        <button type="button" class="btn btn--primary btn--sm" data-action="open-orbit">${actionIcon('orbit')} 打开轨道控制台</button>
      </div>
    `;
  }

  // Speed Module Rack (for all machines with moduleSlots > 0!)
  if (spec.moduleSlots > 0) {
    const installed = dev?.modules ?? 0;
    const heldMods = held(data, SPEED_MODULE);
    const pips = Array.from({ length: spec.moduleSlots }, (_, i) =>
      `<span class="module-pip" data-filled="${i < installed}">${i < installed ? itemIcon(SPEED_MODULE) : ''}</span>`
    ).join('');
    body += `
      <div class="module-rack">
        <div>
          <strong style="font-size:12px;color:var(--violet)">${textHtml(t('ui.speedModules', { used: installed, max: spec.moduleSlots }))}</strong>
          <div style="font-size:11px;color:var(--ink-dim)">${installed ? t('ui.moduleBonus', { speed: installed * 35, power: installed * 50 }) : '每枚 +35% 速度 · +50% 功耗'}</div>
        </div>
        <div class="module-pips">${pips}</div>
        <div class="action-row" style="flex:none">
          <button type="button" class="btn btn--sm" data-action="install-module-${tile}-${identity}" ${installed < spec.moduleSlots && heldMods > 0 ? '' : 'disabled'}>+</button>
          <button type="button" class="btn btn--sm" data-action="remove-module-${tile}-${identity}" ${installed > 0 ? '' : 'disabled'}>−</button>
        </div>
      </div>
    `;
  }

  // Manual Power Wiring Card (for every electrical machine, pole, and substation!)
  const maxPorts = wirePortsOf(kind);
  if (maxPorts > 0) {
    const neighbors = wireNeighbors(data, tile);
    const full = neighbors.length >= maxPorts;
    const span = wireSpanOf(kind);
    const linksHtml = neighbors.map(nb => {
      const nk = cell(data, nb, Field.Kind);
      return `<div class="wire-row">
        <span>${textHtml(MACHINE[nk]?.name ?? '设施')} <span class="mono" style="color:var(--ink-muted)">(${coords(nb)})</span></span>
        <button type="button" class="btn btn--danger btn--sm" data-action="toggle-wire-${tile}-${nb}">断开</button>
      </div>`;
    }).join('');
    body += `
      <div class="wire-card">
        <div class="wire-card-head">
          <strong>${actionIcon('wire')} 电力接线</strong>
          <span class="mono">${neighbors.length}/${maxPorts} 口 · 曼哈顿 ${span} 格</span>
        </div>
        ${linksHtml || '<p class="objective-desc" style="font-size:11.5px">尚未直连电线，点击下方按钮即可手动拉线（免费）。</p>'}
        <button type="button" class="btn btn--cyan btn--sm btn--full" data-action="wire-from-${tile}" ${full ? 'disabled' : ''}>
          ${actionIcon('wire')} ${full ? '接线口已满（可先断开上方连线或建配电杆分线）' : '以此为起点拉线连接 (F)'}
        </button>
      </div>
    `;
  }

  // Power Grid Details for Power Nodes & Generators & Batteries
  if (group > 0 && (isPowerNode(kind) || kind === Kind.Generator || kind === Kind.Battery || kind === Kind.Solar)) {
    const g = gridStats(data, group);
    if (g) {
      const faults = faultTiles(data).filter(ft => cell(data, ft, Field.Grid) === group).slice(0, 4);
      body += `
        <div class="stat-grid">
          <dl class="stat-box"><dt>本网发电</dt><dd style="color:var(--emerald)">${mw(g.generation)}</dd></dl>
          <dl class="stat-box"><dt>本网需求</dt><dd>${mw(g.demand)}</dd></dl>
          <dl class="stat-box"><dt>电池可放</dt><dd>${mw(g.discharge)}</dd></dl>
          <dl class="stat-box"><dt>本网储能</dt><dd>${energyMj(g.stored).toFixed(1)} MJ</dd></dl>
        </div>
        ${faults.length ? faults.map(ft => `<button type="button" class="btn btn--danger btn--sm btn--full" data-action="focus-tile-${ft}">缺电定位：${textHtml(MACHINE[cell(data, ft, Field.Kind)].name)} (${coords(ft)})</button>`).join('') : ''}
      `;
    }
  } else if (group === 0 && maxPorts > 0) {
    const needGen = data[Meta.TotalGeneration] === 0 && kind !== Kind.Generator;
    body += `
      <p class="objective-hint">${textHtml(t('ui.unpoweredGrid'))} — 按 F 或点上方「以此为起点拉线连接」，在曼哈顿距离内直连至${needGen ? '「火电机组」或「配电杆」' : '「配电杆」'}即可通电。</p>
      <div class="action-row">
        <button type="button" class="btn btn--cyan btn--sm" data-tool="${Kind.Pole}">选用配电杆 (4口)</button>
        ${needGen ? `<button type="button" class="btn btn--sm" data-tool="${Kind.Generator}">选用火电机组</button>` : ''}
      </div>
    `;
  }

  // Priority toggle for powered consumers
  if (spec.processing || (isMiner(kind) && kind !== Kind.BasicMiner)) {
    const pNames = ['普通', '优先', '最高'];
    body += `<button type="button" class="btn btn--sm btn--full" data-action="configure-device">供电优先级：${pNames[cfg] ?? '普通'}（点击切换）</button>`;
  }

  return {
    tag: `${spec.width}×${spec.height} · ${coords(tile)}`,
    title: MACHINE[kind].name,
    tools,
    html: body,
  };
}
