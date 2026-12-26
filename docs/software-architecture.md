# 《把白昼送回去》2.0 软件架构

## 1. 总体结构

2.0 延续经过验证的高性能 **「Rust / WebAssembly 单一权威模拟 + Web Worker + 视野裁剪零拷贝快照 + WebGL 2 实例化渲染」** 底座，同时彻底解耦前端代码并清除 1.x 历史双轨兼容债务。

```mermaid
flowchart LR
    Input["键鼠 / 触控 / 快捷键"] --> Store["前端状态机 (src/app/store.ts)"]
    Store --> Ctrl["控制器与 Worker 桥接"]
    Ctrl -->|"批量命令 / 预览请求"| Worker["Web Worker"]
    Worker -->|"Wasm 调用"| Sim["Rust World · 30 Hz 固定步"]
    Sim -->|"布局缓存 + 视野动态帧"| Worker
    Worker -->|"可转移 ArrayBuffer"| View["快照读层 (world-view.ts)"]
    View --> HUD["极夜玻璃浮岛 HUD (src/ui/*)"]
    View --> GL["4 通道 WebGL 2 渲染管线 (src/render/*)"]
    Worker -->|"V21 存档字节"| Save["IndexedDB / .dawn 文件"]
    Data["data/*.json + protocol.json"] --> Gen["scripts/content.mjs"]
    Gen --> Sim
    Gen --> HUD
```

## 2. 模块职责边界

### 2.1 Rust 权威模拟层（`sim/src/`）
| 模块 | 职责 |
| --- | --- |
| `world.rs` | `World` 核心状态、30 Hz 步进调度、地形与矿脉查询、设备生产推进 |
| `power.rs` | 手动直连电线图（曼哈顿距离、接线口上限、禁跨裂谷校验）、连通供电区计算、太阳能光带出力、蓄电池充放电与优先级配电 |
| `belts.rs` & `transport.rs` | 连续输送带段优化队列、4 级带速、分流/轮转合流/双轨交叉、枢纽自动收料、入机动画轨迹 |
| `recipes.rs` | 可选配方校验、速度模块分层周期与功耗修正、手工制作会话 |
| `progression.rs` | 四阶段里程碑交付（含枢纽传送带直连自动累计）、能力上限与区域开放 |
| `orbit.rs` & `regions.rs` | 真实轨道昼夜周期、光带位置、三城照明与三轮终局验收、跨谷索道班线 |
| `footprints.rs` & `construction.rs` | 多格占地与旋转端口、就近储物仓扣料规划、带货覆建与校验 |
| `inventory.rs` & `ground.rs` | 按格计容的背包/仓库/站场/机器槽位、速度模块存取、拆机实付返还与地面物品堆 |
| `blueprints.rs` | 蓝图框选、旋转、套件部署与蓝图库持久化 |
| `snapshot_view.rs` & `lib.rs` | 视野裁剪快照、布局缓存（含地形与手动电线连接表）、V21 存档编解码与 Wasm C ABI 导出 |

### 2.2 前端模块化分层（`src/`）
| 目录 / 文件 | 职责 |
| --- | --- |
| `src/main.ts` | 极简应用入口（装配状态机、控制器、渲染器、手势与 UI 组件） |
| `src/app/` | `store.ts`（统一 UI 状态机与四端断点）、`controller.ts`（Worker 通信、存档、快捷键、施工草稿编排） |
| `src/input/` | `map-gestures.ts`（指针/触控拖铺、平移、捏合缩放、旋转）、`action-hold.ts`（长按采集/制作） |
| `src/render/` | `camera.ts`、`shaders.ts`、`renderer.ts`（地表与日照光带、流动传送带、动效多格建筑、悬链线与全息虚影） |
| `src/ui/` | `hud.ts`（遥测条、任务胶囊、移动底栏）、`build-dock.ts`（桌面 Dock、移动建造抽屉、蓝图）、`inspector.ts`（图形化检查器与独立配方选择器）、`inventory.ts`（独立背包与一键存取）、`orbit-panel.ts`（轨道昼夜面板）、`dialogs.ts` |
| `src/styles/` | `tokens.css`（设计令牌）、`layout.css`（四端响应式骨架）、`components.css`（组件与动效样式） |

## 3. 协议与存档边界（V21）

* **协议单一真相源**：`data/protocol.json` 统一声明命令码（含 `ToggleWire`）、世界尺寸、快照头长度、视野段目录与全部变长记录字段，由 `scripts/content.mjs` 生成 Rust 结构体与 TypeScript 偏移常量。
* **存档格式 V21**：记录完整 2.0 世界状态（地形无关的动态实体、15 种物品库存、手动直连电线表、配方与模块、跨谷索道、四阶段交付进度、轨道状态、地面堆、蓝图库及内容兼容签名）。遇到旧档时返回 `-25` 并提示玩家开新局，彻底告别双轨历史代码。

## 4. 验证与回归入口

```sh
cargo test --manifest-path sim/Cargo.toml
npm run build
npm run test:protocol
npm run test:content
npm run test:sim
npm run test:bundle
npm run review:visual
```
