import { textHtml } from '../i18n';

export function renderGuideSheet(): { tag: string; title: string; html: string } {
  return {
    tag: 'Daybreak 2.0 速查',
    title: '操作与策略指南',
    html: `
      <div class="guide-card">
        <h3>快速建造与铺带</h3>
        <p>桌面端选择建筑后直接左键放置，按 <span class="kbd">R</span> 旋转、<span class="kbd">Q</span> 吸管复制已有建筑、<span class="kbd">X</span> 拆除、右键或 <span class="kbd">Esc</span> 取消。选择传送带后按住左键拖拽即可连续自动转弯铺设，也可点击起终点自动 A* 寻路。</p>
      </div>
      <div class="guide-card">
        <h3>触屏与单手操作</h3>
        <p>单指拖动移图、双指捏合缩放。在底栏选择建筑后点按地图定位虚影，底部浮出单手胶囊一键旋转或放置。设备详情页提供「一键填入」「一键全取」，告别繁琐拖拽。</p>
      </div>
      <div class="guide-card">
        <h3>配电杆与轨道昼夜策略</h3>
        <p>放置「配电杆」或「区域变电站」即可覆盖周围厂房并自动拉起发光悬链线（按 <span class="kbd">G</span> 查看覆盖范围）。高压线不可跨越极夜裂谷。发射镜阵后，白昼光带周期性扫掠冻原，太阳能阵列爆发 18 MW 出力，配合蓄电池轻松扛过极夜与高峰跟踪。</p>
      </div>
      <div class="guide-card">
        <h3>桌面常用快捷键</h3>
        <p>${textHtml('1–9 选择建造栏 · WASD / 方向键移图 · R 旋转 · Q 吸管 · X 拆除 · E 背包 · C 手搓 · O 轨道 · G 电网 · H 回到枢纽 · Space 暂停')}</p>
      </div>
    `,
  };
}
