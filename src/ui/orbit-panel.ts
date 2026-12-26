import { content } from '../generated-content';
import { CityField, Field, Kind, Meta, cell, cityValue, energyMj, mw, time } from '../model';
import { deviceAt } from '../sim-data';
import { actionIcon, itemIcon } from '../icons';
import { t, textHtml } from '../i18n';

export function renderOrbitSheet(data: Int32Array): { tag: string; title: string; html: string } {
  const modules = data[Meta.OrbitModules];
  const oMode = data[Meta.OrbitMode];
  const busy = oMode === 1 || oMode === 2 || data[Meta.OrbitLaunchLeft] > 0;
  const litMask = data[Meta.OrbitLitMask];
  const phase = data[Meta.Phase];
  const st0 = cityValue(data, 0, CityField.Site);
  const st0Dev = deviceAt(data, st0);
  const mirrorsInSt0 = st0Dev?.slots.find(s => s.item === 14)?.count ?? 0;
  const coalInSt0 = st0Dev?.slots.find(s => s.item === 4)?.count ?? 0;
  const canLaunch = !busy && phase >= 1 && modules < (phase >= 2 ? 3 : 1)
    && cell(data, st0, Field.Kind) === Kind.Station
    && mirrorsInSt0 >= content.world.orbit.launchMirrors
    && coalInSt0 >= content.world.orbit.launchCoal;

  const statusState = oMode === 4 ? 'fault' : oMode === 2 || data[Meta.VictoryTicks] >= 0 ? 'ok' : 'warn';
  const statusMsg = data[Meta.VictoryTicks] >= 0
    ? t('ui.orbitVictory')
    : data[Meta.OrbitLaunchLeft] > 0
      ? t('ui.orbitLaunch', { time: time(data[Meta.OrbitLaunchLeft]) })
      : oMode === 2
        ? t('ui.orbitActive', { city: t(content.world.cities[data[Meta.OrbitTarget]].nameKey), time: time(data[Meta.OrbitTimeLeft]) })
        : oMode === 1
          ? t('ui.orbitWarning', { city: t(content.world.cities[data[Meta.OrbitTarget]].nameKey), time: time(data[Meta.OrbitTimeLeft]) })
          : oMode === 4
            ? t('ui.orbitFault', {
              city: t(content.world.cities[data[Meta.OrbitFaultCity]].nameKey),
              reason: ['', t('ui.faultPower'), t('ui.faultCore'), t('ui.faultReserve')][data[Meta.OrbitFault]],
            })
            : modules > 0
              ? t('ui.orbitCycle', { time: time(data[Meta.OrbitCycleLeft]) })
              : t('ui.orbitIdle');

  const citiesHtml = content.world.cities.map((c, idx) => {
    const site = cityValue(data, idx, CityField.Site);
    const built = cell(data, site, Field.Kind) === Kind.Station;
    const isLit = Boolean(litMask & (1 << idx));
    const locked = idx > 0 && !(data[Meta.RegionsUnlocked] & (1 << idx));
    const dev = deviceAt(data, site);
    const cores = dev?.slots.find(s => s.item === 11)?.count ?? 0;
    const coreRes = cityValue(data, idx, CityField.CoreReserve);
    const stored = cityValue(data, idx, CityField.Stored);
    const enRes = cityValue(data, idx, CityField.EnergyReserve);
    const sender = cityValue(data, idx, CityField.Sender);
    const receiver = cityValue(data, idx, CityField.Receiver);
    const freightReady = sender >= 0 && receiver >= 0;

    return `<div class="city-card" data-lit="${isLit}">
      <div class="city-head">
        <strong>${textHtml(t(c.nameKey))}</strong>
        <span class="city-badge" data-lit="${isLit}">${locked ? '未开放区域' : isLit ? '☀ 已点亮' : built ? '地面站就绪' : '待建地面站'}</span>
      </div>
      ${locked ? '<p class="objective-desc">完成 Phase 2（曙港首照）后解锁跨裂谷区域。</p>' : `
        <div class="stat-grid">
          <dl class="stat-box"><dt>窗口需求</dt><dd>${time(c.windowTicks)} · ${mw(c.trackingPower)}</dd></dl>
          <dl class="stat-box"><dt>校准芯 / 储备线</dt><dd>${cores} / ${coreRes}</dd></dl>
          <dl class="stat-box"><dt>储能 / 储备线</dt><dd>${energyMj(stored).toFixed(0)} / ${energyMj(enRes).toFixed(0)} MJ</dd></dl>
          ${idx > 0 ? `<dl class="stat-box"><dt>跨谷索道</dt><dd style="color:${freightReady ? 'var(--emerald)' : 'var(--amber)'}">${freightReady ? t('ui.freightReady') : '未成对'}</dd></dl>` : `<dl class="stat-box"><dt>发射储备</dt><dd>${mirrorsInSt0}/3 镜 · ${coalInSt0}/5 煤</dd></dl>`}
        </div>
        <div class="action-row">
          <button type="button" class="btn btn--sm" data-action="focus-city-${idx}">定位地面站</button>
          <button type="button" class="btn btn--cyan btn--sm" data-action="trial-${idx}-0" ${busy || !built || modules <= idx ? 'disabled' : ''}>单站试照</button>
        </div>
      `}
    </div>`;
  }).join('');

  return {
    tag: `轨道镜阵 ${modules} / 3`,
    title: '轨道昼夜控制台',
    html: `
      <div class="status-banner" data-state="${statusState}">
        <span>${textHtml(statusMsg)}</span>
        <span class="mono">轮次 ${data[Meta.OrbitRounds]}/3</span>
      </div>
      <div class="recipe-chip">
        <div class="recipe-chip-info">
          ${itemIcon(14)}
          <div class="recipe-chip-text">
            <strong>发射轨道反射镜阵</strong>
            <span>需在曙港站存入 3 镜阵 + 5 煤 · 10 MW</span>
          </div>
        </div>
        <button type="button" class="btn btn--primary btn--sm" data-action="launch" ${canLaunch ? '' : 'disabled'}>${actionIcon('orbit')} 发射</button>
      </div>
      ${phase >= 3 ? `<button type="button" class="btn btn--primary btn--full" data-action="trial-0-2" ${busy || modules < 3 ? 'disabled' : ''}>☀ 启动三城连续三轮终局验收</button>` : ''}
      ${citiesHtml}
    `,
  };
}
