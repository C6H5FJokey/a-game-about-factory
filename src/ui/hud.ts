import { content } from '../generated-content';
import { Kind, Meta, held, mw, plainBelt, progression, time } from '../model';
import { constructionAvailable, type Material } from '../sim-data';
import { ITEM, MACHINE } from '../catalog-text';
import { actionIcon, itemIcon } from '../icons';
import { t, textHtml } from '../i18n';
import type { AppState } from '../app/store';
import { renderOnboardingBlock, renderOnboardingWhisper } from './onboarding';

export function renderObjective(data: Int32Array, state: AppState): string {
  const phaseIdx = data[Meta.Phase];
  const phaseSpec = content.progression.phases[phaseIdx];
  if (!phaseSpec) {
    return `<div class="objective-card" data-expanded="${state.objectiveExpanded}">
      <button type="button" class="objective-head" data-action="toggle-objective">
        <span class="phase-badge">VICTORY</span>
        <span class="objective-title">${textHtml(t('ui.orbitVictory'))}</span>
        <span class="objective-chev">▾</span>
      </button>
      <div class="objective-mini-bar"><span style="width:100%"></span></div>
      ${state.objectiveExpanded ? `<div class="objective-body">
        <p class="objective-desc">${textHtml(t('ui.victoryBanner'))}</p>
        <button type="button" class="btn btn--cyan btn--sm" data-action="open-orbit">${actionIcon('orbit')} ${textHtml(t('ui.orbit'))}</button>
      </div>` : ''}
    </div>`;
  }

  let totalReq = 0, totalDone = 0;
  let canManualSubmit = false;
  const rowsHtml = phaseSpec.deliveries.map((d, idx) => {
    const delivered = data[Meta.PhaseDelivered + idx] ?? 0;
    const pct = Math.min(100, Math.round((delivered / Math.max(1, d.amount)) * 100));
    totalReq += d.amount;
    totalDone += Math.min(delivered, d.amount);
    if (delivered < d.amount && held(data, d.item) > 0) canManualSubmit = true;
    return `<div class="delivery-row">
      ${itemIcon(d.item)}
      <div>
        <div>${textHtml(ITEM[d.item])}</div>
        <div class="delivery-bar" data-done="${delivered >= d.amount}"><span style="width:${pct}%"></span></div>
      </div>
      <span class="mono">${delivered}/${d.amount}</span>
    </div>`;
  }).join('');

  // Orbital goal status row
  let orbitalRow = '';
  if (phaseSpec.orbitalGoal !== 'none') {
    const lit = data[Meta.OrbitLitMask];
    const done = phaseSpec.orbitalGoal === 'first-light'
      ? Boolean(lit & 1)
      : phaseSpec.orbitalGoal === 'outer-cities'
        ? (lit & 0b110) === 0b110
        : data[Meta.VictoryTicks] >= 0;
    const label = phaseSpec.orbitalGoal === 'first-light'
      ? `${t('cities.dawnport')} 首次照明`
      : phaseSpec.orbitalGoal === 'outer-cities'
        ? `${t('cities.east-valley')} & ${t('cities.west-highland')} 点亮`
        : `三城连续照明 ${data[Meta.OrbitRounds]}/3`;
    totalReq += 100;
    if (done) totalDone += 100;
    orbitalRow = `<div class="delivery-row">
      ${actionIcon('orbit')}
      <div>
        <div>${textHtml(label)}</div>
        <div class="delivery-bar" data-done="${done}"><span style="width:${done ? 100 : 0}%"></span></div>
      </div>
      <span class="mono">${done ? '✓' : '…'}</span>
    </div>`;
  }

  const overallPct = totalReq > 0 ? Math.min(100, Math.round((totalDone / totalReq) * 100)) : 0;
  const onboardingHtml = phaseIdx === 0 ? renderOnboardingBlock(data) : '';
  const whisperHtml = !state.objectiveExpanded && phaseIdx === 0 ? renderOnboardingWhisper(data) : '';

  return `<div class="objective-card" data-expanded="${state.objectiveExpanded}">
    <button type="button" class="objective-head" data-action="toggle-objective" aria-expanded="${state.objectiveExpanded}">
      <span class="phase-badge">P${phaseIdx + 1}</span>
      <span class="objective-title">${textHtml(t(phaseSpec.nameKey))}</span>
      <span class="mono" style="font-size:11px;color:var(--ink-dim)">${overallPct}%</span>
      <span class="objective-chev">▾</span>
    </button>
    <div class="objective-mini-bar"><span style="width:${overallPct}%"></span></div>
    ${whisperHtml}
    ${state.objectiveExpanded ? `<div class="objective-body">
      ${onboardingHtml || `<p class="objective-desc">${textHtml(t(phaseSpec.descriptionKey))}</p>`}
      ${rowsHtml}${orbitalRow}
      ${onboardingHtml ? '' : `<p class="objective-hint">${textHtml(t(phaseSpec.hintKey))}</p>`}
      <div class="action-row">
        ${phaseSpec.deliveries.length ? `<button type="button" class="btn btn--primary btn--sm" data-action="submit-hub" ${canManualSubmit ? '' : 'disabled'}>${textHtml(t('ui.submitHub'))}</button>` : ''}
        <button type="button" class="btn btn--sm" data-action="focus-hub">${actionIcon('home')} 定位枢纽</button>
      </div>
    </div>` : ''}
  </div>`;
}

export function renderTelemetry(data: Int32Array, state: AppState): string {
  const gen = data[Meta.TotalGeneration];
  const dem = data[Meta.TotalDemand];
  const faults = data[Meta.FaultCount];
  const hasFault = faults > 0 || (dem > gen && data[Meta.TotalStored] === 0);

  const oMode = data[Meta.OrbitMode];
  const modules = data[Meta.OrbitModules];
  const target = data[Meta.OrbitTarget];
  const cityName = t(content.world.cities[target]?.nameKey ?? 'cities.dawnport');
  const sunActive = Boolean(data[Meta.SunActive]);

  let orbitLabel: string;
  if (data[Meta.VictoryTicks] >= 0) {
    orbitLabel = t('ui.orbitVictory');
  } else if (data[Meta.OrbitLaunchLeft] > 0) {
    orbitLabel = t('ui.orbitLaunch', { time: time(data[Meta.OrbitLaunchLeft]) });
  } else if (oMode === 1) {
    orbitLabel = t('ui.orbitWarning', { city: cityName, time: time(data[Meta.OrbitTimeLeft]) });
  } else if (oMode === 2) {
    orbitLabel = t('ui.orbitActive', { city: cityName, time: time(data[Meta.OrbitTimeLeft]) });
  } else if (oMode === 4) {
    const reasons = ['', t('ui.faultPower'), t('ui.faultCore'), t('ui.faultReserve')];
    orbitLabel = t('ui.orbitFault', { city: t(content.world.cities[data[Meta.OrbitFaultCity]]?.nameKey ?? 'cities.dawnport'), reason: reasons[data[Meta.OrbitFault]] ?? '' });
  } else if (modules > 0) {
    orbitLabel = t('ui.orbitCycle', { time: time(data[Meta.OrbitCycleLeft]) });
  } else {
    orbitLabel = t('ui.orbitIdle');
  }

  const compact = state.viewport === 'mobile-portrait' || state.viewport === 'mobile-landscape';
  const shortOrbit = compact
    ? (data[Meta.VictoryTicks] >= 0 ? '白昼归来' : oMode === 2 ? `${cityName} ${time(data[Meta.OrbitTimeLeft])}` : oMode === 1 ? `预警 ${time(data[Meta.OrbitTimeLeft])}` : modules > 0 ? `日出 ${time(data[Meta.OrbitCycleLeft])}` : `镜阵 ${modules}/3`)
    : orbitLabel;

  return `
    <button type="button" class="tele-chip tele-chip--power" data-action="focus-fault" data-fault="${hasFault}" title="全厂供电 / 负荷">
      <span class="tele-dot"></span>
      <span class="mono">${mw(gen)}${compact ? '' : ` / ${mw(dem)}`}</span>
    </button>
    <span class="tele-sep"></span>
    <button type="button" class="tele-chip tele-chip--orbit" data-action="open-orbit" data-sun="${sunActive}" title="打开轨道与昼夜控制台 (O)">
      ${actionIcon('orbit')}
      <span>${textHtml(shortOrbit)}</span>
    </button>
    ${compact ? '' : `<span class="tele-sep"></span><span class="tele-clock">${time(data[Meta.Tick])}</span>`}
    <button type="button" class="speed-pill" data-action="speed" data-paused="${state.speed === 0}" title="切换模拟倍速 (Space 暂停)">
      ${state.speed === 0 ? '❚❚' : `${state.speed}×`}
    </button>
  `;
}

export function renderUtilityBar(data: Int32Array, state: AppState): string {
  const lim = progression(data);
  const full = lim.used >= lim.slots;
  const compact = state.viewport !== 'desktop';
  const showBag = state.viewport !== 'mobile-portrait'; // mobile portrait puts Bag in bottom thumb nav

  return `
    ${showBag ? `<button type="button" class="util-btn" data-action="toggle-inventory" aria-pressed="${state.sheet === 'inventory'}" title="背包物资 (E)">
      ${actionIcon('bag')}
      ${compact ? '' : `<span>${textHtml(t('ui.inventory'))}</span>`}
      <span class="util-badge" data-full="${full}">${lim.used}/${lim.slots}</span>
    </button>` : ''}
    <button type="button" class="util-btn" data-action="toggle-handcraft" aria-pressed="${state.sheet === 'handcraft'}" title="手工制作 (C)">
      ${actionIcon('handcraft')}
      ${compact ? '' : `<span>${textHtml(t('ui.handcraft'))}</span>`}
    </button>
    <button type="button" class="util-btn" data-action="toggle-power-overlay" aria-pressed="${state.powerOverlay}" title="显示/隐藏电网覆盖 (G)">
      ${actionIcon('power')}
    </button>
    ${state.viewport === 'desktop' ? `<button type="button" class="util-btn" data-action="toggle-guide" aria-pressed="${state.sheet === 'guide'}" title="操作指南">
      ${actionIcon('guide')}
    </button>` : ''}
    <button type="button" class="util-btn" data-action="archive" title="档案与设置">
      ${actionIcon('archive')}
    </button>
  `;
}

export function renderMobileNav(state: AppState): string {
  const isBuild = state.sheet === 'build';
  const isBag = state.sheet === 'inventory';
  const isOrbit = state.sheet === 'orbit';
  const isRemove = state.tool === 'remove';
  return `
    <button type="button" class="mnav-btn" data-action="toggle-mobile-build" aria-pressed="${isBuild}">
      ${actionIcon('build')}<span>${textHtml(t('ui.build'))}</span>
    </button>
    <button type="button" class="mnav-btn" data-action="toggle-inventory" aria-pressed="${isBag}">
      ${actionIcon('bag')}<span>${textHtml(t('ui.inventory'))}</span>
    </button>
    <button type="button" class="mnav-btn" data-action="open-orbit" aria-pressed="${isOrbit}">
      ${actionIcon('orbit')}<span>${textHtml(t('ui.orbit'))}</span>
    </button>
    <button type="button" class="mnav-btn mnav-btn--danger" data-action="tool-remove" aria-pressed="${isRemove}">
      ${actionIcon('hammer')}<span>${textHtml(t('ui.dismantle'))}</span>
    </button>
  `;
}

export function renderDraftBar(data: Int32Array, state: AppState, canConfirm: boolean, supplyText: string): string {
  if (state.tool === undefined) return '';
  const name = typeof state.tool === 'number'
    ? MACHINE[state.tool].name
    : state.tool === 'wire'
      ? '手动连线'
      : state.tool === 'remove'
        ? t('ui.dismantle')
        : state.tool === 'pipette'
          ? t('ui.pipette')
          : state.tool === 'capture'
            ? '框选蓝图'
            : state.blueprints.find(b => b.id === state.stamping?.id)?.name ?? '蓝图部署';

  const costs = state.draft.materials.map(({ item, count }: Material) => {
    const avail = constructionAvailable(data, item);
    return `<span class="draft-cost${avail < count ? ' missing' : ''}">${itemIcon(item)}${avail}/${count}</span>`;
  }).join('');

  const canRotate = typeof state.tool === 'number' || state.tool === 'stamp';
  const isBelt = plainBelt(state.tool);

  return `
    <div class="draft-info">
      <strong>${textHtml(name)}</strong>
      ${costs}
      <span style="color:var(--ink-dim)">${textHtml(state.draft.label)}</span>
      ${supplyText ? `<span style="color:var(--cyan);font-size:11.5px">${textHtml(supplyText)}</span>` : ''}
    </div>
    <div class="draft-btns">
      ${state.tool === 'wire' && state.anchors.length ? `<button type="button" class="btn btn--sm" data-action="wire-reset">重选起点</button>` : ''}
      ${isBelt && state.anchors.length > 1 ? `<button type="button" class="btn btn--sm" data-action="back-path">${textHtml(t('ui.undo'))}</button>` : ''}
      ${canRotate ? `<button type="button" class="btn btn--sm" data-action="rotate-draft" title="旋转 (R)">${actionIcon('rotate')} ${textHtml(t('ui.rotate'))}</button>` : ''}
      ${state.tool !== 'pipette' && state.tool !== 'wire' ? `<button type="button" class="btn btn--primary btn--sm" data-action="confirm-draft" ${canConfirm ? '' : 'disabled'}>${actionIcon('check')} ${textHtml(state.tool === 'capture' ? '保存' : state.tool === 'remove' ? '拆除' : t('ui.confirm'))}</button>` : ''}
      <button type="button" class="btn btn--ghost btn--sm" data-action="cancel-draft" title="取消 (Esc / 右键)">${actionIcon('close')}</button>
    </div>
  `;
}
