# 把白昼送回去（Daybreak Factory 2.0）

在一颗潮汐锁定行星的永夜侧经营你的微缩工厂：从曙港盆地的富矿脉启程，60 秒内架起采矿、冶炼、输送带与配电杆网；跨越极夜裂谷架设跨谷索道，发射轨道反射镜阵，让温暖的白昼光带周期性横扫冻原与三座沉睡的城市，在连续三轮三城同步照明中把白昼送回大地。

地图地貌、动态光照、多格机械、流动传送带、悬链高压线与界面图标全部由程序实时绘制，零外部位图资源。模拟核由 Rust 编译至 WebAssembly，在独立 Web Worker 中以 30 Hz 固定步长运行。

## 本地运行

需要 Node.js 20+ 与 Rust 工具链（含 `wasm32-unknown-unknown` 目标）：

```sh
rustup target add wasm32-unknown-unknown
npm ci
npm run dev
```

打开终端显示的本地网址即可游玩。原生适配桌面键鼠、平板、手机竖屏与手机横屏。

## 构建、验收与多端视觉评审

```sh
cargo test --manifest-path sim/Cargo.toml
npm run build
npm run test:protocol
npm run test:content
npm run test:sim
npm run test:bundle
npm run review:visual
```

详细设计见 [设计规格索引](docs/README.md) 与 [数据配置指南](docs/data-authoring-guide.md)。
