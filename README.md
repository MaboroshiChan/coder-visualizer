# Neural Scope (`code-visualizer`)

用于可视化**代码库依赖拓扑**与**单次执行的调用链路**的交互式调试工具。

当前仓库包含前端可视化原型（`@neural-scope/viewer`），通过“神经网络放电 / 示波器”隐喻，动态呈现一次操作如何从前端 UI / TypeScript 层穿过 IPC 桥接层到达后端服务（以 Tauri 应用为示例场景，目前使用模拟拓扑与链路数据）。

## 核心特性

- **双尺度可视化视图**
  - **Global 视图**：展示代码库各层模块（`root` / `ui` / `ts` / `ipc` / `cmd` / `svc`）的宏观拓扑与信号扩散。
  - **Local 视图**：以点阵示波器形式按调用层级展开单次执行的节点与跳数（`ActionHop`）。
- **实时信号传播引擎**
  - 基于 `requestAnimationFrame` 按毫秒推进执行时间轴，支持倍速调节、重放与突发事件模拟。
  - 区分正常执行（`ok`）与异常中断（`error`）链路，高亮定位故障节点（`errorNodeId`）。
- **节点信号检视器**
  - 选中任意节点可查看其输入/输出数据类型（`inType` / `outType`）、耗时及运行日志。

## 项目结构

```text
coder-visualizer/
├── package.json                 # 根工作区脚本（dev / build / typecheck）
├── pnpm-workspace.yaml          # pnpm workspace 配置（packages/*）
└── packages/
    └── neural-viewer/           # 前端可视化应用（@neural-scope/viewer）
        ├── index.html
        ├── package.json
        └── src/
            ├── App.tsx          # 主应用状态与动画时钟
            ├── types/
            │   └── neural.ts    # 拓扑节点、边与执行链路类型定义
            ├── engine/
            │   ├── discharge.ts # 信号传播快照计算
            │   └── physics.ts   # 物理/布局辅助计算
            ├── components/
            │   ├── TopBar.tsx          # 顶部控制栏（视图切换、倍速、回放）
            │   ├── NeuralCanvas.tsx    # Global / Local 可视化画布
            │   ├── ActionDock.tsx      # 执行事件日志列表
            │   └── SignalInspector.tsx # 节点详情与日志检视面板
            └── data/
                └── mockTopology.ts     # 示例拓扑与执行链路数据
```

## 技术栈

- **框架**：React 19 + TypeScript 5.7
- **构建**：Vite 6 + pnpm workspace
- **样式与图标**：Tailwind CSS v4 + Lucide React

## 快速开始

在仓库根目录执行：

```bash
# 安装依赖
pnpm install

# 启动开发服务器
pnpm dev

# 类型检查
pnpm typecheck

# 生产构建
pnpm build
```

## 规划方向

1. **真实代码库静态分析**：接入 AST / 依赖解析器提取真实文件、符号与调用边，并引入自动布局替代静态坐标。
2. **真实执行 Trace 接入**：将运行时调用栈、IPC 抓包或 Trace 日志映射为 `NeuralAction` / `ActionHop` 数据结构，驱动实时回放与依赖诊断。
