# 《把白昼送回去》2.0 数据配置与本地化指南

本项目采用**构建期静态数据驱动**：`scripts/content.mjs` 读取 `data/content.config.json` 所指向的数据集，校验全部字段、跨文件 ID 引用、端口几何与翻译占位符，然后同时生成：
- Rust 静态数值表（`$OUT_DIR/content.rs`，由 `sim/build.rs` 触发）
- TypeScript 目录与协议常量（`src/generated-content.ts`，由 `npm run content` 触发）

模拟步内零 JSON 解析，运行期通过 `BUILD_SIGNATURE` 校验前端与 Wasm 一致性。

---

## 1. 数据集选择与覆盖方式

默认入口为 [content.config.json](file:///c:/Users/46744/Documents/code/a-game-about-factory/data/content.config.json)：

```json
{
  "dataset": "campaign",
  "datasets": {
    "campaign": {
      "version": 2,
      "files": {
        "items": "items.json",
        "machines": "machines.json",
        "recipes": "recipes.json",
        "progression": "progression.json",
        "world": "world.json",
        "locales": {
          "zh-CN": "locales/zh-CN.json",
          "en": "locales/en.json"
        }
      }
    }
  }
}
```

* 可设置环境变量 `DAYBREAK_CONTENT_CONFIG` 指向自定义配置文件。
* 顶层可加 `files` 覆盖单个数据文件或单一语言文件。

---

## 2. 按文件查阅的 Schema 说明

### 2.1 `data/items.json`
定义全部物品（按 `data/registry.json` 的 `items` 映射编号，物品数可扩展至 63 种）。

| 字段 | 必填 | 默认值 | 说明与单位 |
| --- | :---: | --- | --- |
| `id` | 是 | — | 稳定标识符（小写字母、数字、连字符） |
| `icon` | 是 | — | 程序化 SVG 图标 ID |
| `mineral` | 否 | `false` | 是否为可开采原矿 |
| `stackLimit` | 否 | `100` | 初始单格堆叠上限（件/格，1–1,000,000） |
| `upgradedStackLimit` | 否 | `stackLimit` | 达成堆叠扩容阶段后的单格上限 |
| `color` | 是 | — | WebGL 货物与矿脉 RGB 数组 `[r, g, b]`（0–255） |
| `shape` | 否 | `0` | WebGL 货物 SDF 形状索引（0–5） |
| `moduleEffect` | 否 | `null` | 若为设备模组，声明 `{ "speedBonusPct": 35, "powerPenaltyPct": 50 }` |
| `nameKey` / `descriptionKey` | 否 | `items.<id>.name` | 本地化翻译键 |

### 2.2 `data/machines.json`
定义全部设备、物流装置、配电设施与轨道地标（支持最多 64 种设备，不再受 32 位位图限制）。

| 字段 | 必填 | 默认值 | 说明与单位 |
| --- | :---: | --- | --- |
| `id` | 是 | — | 稳定标识符 |
| `category` | 是 | — | 建造分组：`extraction` / `processing` / `logistics` / `power` / `orbital` / `none` |
| `unlockPhase` | 否 | `0` | 解锁所需里程碑阶段（0–3） |
| `materials` | 是 | — | 建造用料数组 `[{ "item": "<id>", "amount": N }]` |
| `size` | 否 | `[1, 1]` | 基础朝东占地 `[width, height]`（1–8 格） |
| `ports` | 多格必填 | 单格自动 | 物资端口 `[{ "role": "input"|"output", "x", "y", "side": "east"|"south"|"west"|"north" }]` |
| `power` | 否 | `0` | 额定耗电，单位 `0.1 MW`（如 `15` = `1.5 MW`） |
| `generation` | 否 | `0` | 额定发电（`0.1 MW`）；太阳能为光带峰值发电 |
| `batteryPower` / `batteryCapacity` | 否 | `0` | 蓄电池充放电功率上限（`0.1 MW`）与容量（`0.1 MW · tick` @ 30 Hz） |
| `wirePorts` / `wireSpan` | 否 | `0` | 电力设施最大接线口数（普通机器 1 / 配电杆 4 / 变电站 12）与手动直连曼哈顿跨距（格） |
| `speedMultiplierPct` | 否 | `100` | 设备加工速度倍率百分比（如 `100` = `1.0×`） |
| `moduleSlots` | 否 | `0` | 允许安装速度模块的最大数量（0–4） |
| `minerRatePerMin` | 否 | `0` | 矿机额定采矿速率（件/分钟） |
| `beltRate` / `laneCapacity` | 否 | `0` / `1` | 输送装置额定吞吐（件/分钟/通道）与每格每通道在途位置数 |
| `inputSlots` / `outputSlots` / `storageSlots` / `crateSlots` | 否 | 按行为 | 各类容器格数配置 |

### 2.3 `data/recipes.json`
定义所有加工配方与可选手搓规则。

| 字段 | 必填 | 说明与单位 |
| --- | :---: | --- |
| `id` | 是 | 稳定配方 ID（哈希生成稳定 29 位数值键写入存档与蓝图） |
| `inputs` | 是 | 原料数组（1–3 种不同物品） |
| `output` | 是 | 产物 `{ "item": "<id>", "amount": N }` |
| `ticks` | 是 | 30 Hz 模拟下的基础加工步数（30 步 = 1 秒） |
| `machines` | 是 | 兼容设备 ID 列表 |
| `unlockPhase` | 是 | 解锁阶段（0–3） |
| `handcraft` | 否 | 可选手搓配置 `{ "ticks": N, "unlockPhase": P, "inputs": [...] }` |

### 2.4 `data/progression.json`
定义初始能力上限与 4 个里程碑阶段的交付条件、轨道条件、能力奖励及任务引导文案键。

| 字段 | 说明 |
| --- | --- |
| `initial` | 初始限制：`slots`（背包格数）、`speed`（最大倍速）、`minZoom` / `maxZoom`、`starterStock`（新局初始物资） |
| `phases[]` | 每个阶段含 `id`、`deliveries`（枢纽交付需求）、`orbitalGoal`（`none` / `first-light` / `outer-cities` / `three-rounds`）、`limits`（奖励上限）、`upgradeStacks`（是否启用扩容堆叠）、`unlockRegions`（是否开放东谷与西岭）、`nameKey` / `descriptionKey` / `hintKey` / `rewardKey` |

### 2.5 `data/world.json`
外置全部地图布局、地形、矿脉群、三城站点、桥头区、手采时长、班线与轨道昼夜周期参数。

| 字段 | 说明 |
| --- | --- |
| `width` / `height` | 地图尺寸（默认 `128 × 84`） |
| `handMineMs` | 手动采集单次耗时（毫秒，默认 `350`） |
| `hub` | 中央枢纽锚点坐标 `[x, y]` |
| `chasms` / `ridges` | 极夜裂谷与玄武岩脊地形描述 |
| `orePatches[]` | 多格矿脉片区 `{ "ore", "x", "y", "w", "h", "richness" }` |
| `cities[]` | 三城配置：`id`、`nameKey`、`skyline`、`stationPad`、`windowTicks`、`windowGapTicks`、`trackingPower`、`coreIntervalTicks`、`bridgeheads` |
| `freight` | 跨谷班线 `headwayTicks`（发车间隔）与 `travelTicks`（单程时间） |
| `orbit` | 轨道周期 `cycleTicks`、`warningTicks`、`launchTicks`、`launchMirrors`、`launchCoal`、`beamHalfWidth` |

---

## 3. 修改边界与验证命令

* **纯数据热调（不改代码）**：调整价格、周期、功耗、堆叠、模块修正、矿脉分布、阶段交付量、轨道周期、文本翻译，直接修改 `data/*.json` 并重新构建即可。
* **需要同步改代码**：在 `data/registry.json` 新增新的设备行为类别，或在 `data/protocol.json` 修改二进制快照帧结构。
* **构建与全量校验**：

```sh
npm run build
npm run test:protocol
npm run test:content
npm run test:sim
npm run test:bundle
```
