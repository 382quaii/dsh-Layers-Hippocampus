# 海马体记忆 · UI 四阶段变更说明（v1.10.28 → v1.10.35）

> 来源：session-8d8bc7a6 的《视觉层优化》方案（2026-12-05），本仓库分五步落地。
> 每条都带**可验证的效果**与**防止退回的测试**。

## 为什么做

体检结果（`ui/client.js`）：
- 字号 **8 档**（10×3、11×10、12×28、13×24、14/16/17/20 各 1–2 次），12 与 13 混用是排版跳动主因；
- 圆角 6 档、`gap` 8 档、中性灰 9 种；monospace 字体栈写 5 遍；
- **hover 0 处、focus-visible 0 处**——因为全部是内联 `style`，而内联 style 无法表达
  `:hover` / `:focus-visible` / `@container`；
- 图谱光效 4 组颜色写死深色 hex，浅色主题下与暖橙撞脏；
- `labelStyle` 一个对象承担 field label / hint / 说明段 / 标题副行四种语义，51 处引用几乎都靠覆写 margin。

结论：**先补 CSS 层，再谈配色**。

## 阶段 0（v1.10.28）：一层 CSS

- 注入 `MEM_UI_CSS`（幂等、失败不抛，不炸 Web boot）；
- token：尺寸 6 档、字号 5 档、圆角 3 档 + pill、`--mem-mono`、补语义色（raised/sunken/line/ok/warn/danger/focus）；
- 按钮四态：hover（边框 accent + sunken 底）、active（下沉 0.5px）、`:focus-visible`（2px 环）、disabled；
- 作用域 `.mem-ui` + `display: contents`，不改宿主布局；
- 静态样张：`docs/visual-tokens.html`。
- 测试：`v11028.ui.tokens.test.js`（3）。

## 阶段 1（v1.10.29）：数值进 token，`labelStyle` 拆四类

- `fontSize` 69 处、`borderRadius` 33 处、`gap` 53 处全部换成 `var(--mem-*)`，**剩 0 处内联数值**；
- `labelStyle` → `captionStyle` / `hintStyle` / `bodyMutedStyle` / `titleSubStyle`；
  32 处 `{...labelStyle, marginBottom: 0}` 改为语义对象，剩 16 处保留显式 margin/display。
- 测试：`v11029.ui.scale.test.js`（4，再写内联数值直接红）。

## 阶段 2（v1.10.30–33）：网格 + 容器查询 + 两次现场修复

- 指标卡：8 张卡改 `.mem-statgrid`；最终固定 **4 列**（≤480px 两列），`gap` 12→8，卡内距 12/14→10/12；
- 断点用**容器查询**（宽度取决于宿主槽位）：内容型 surface 用 `.mem-ui--box`
  （`display:block + container-type:inline-size`）；侧栏图标仍 `display:contents`；
- 窄容器隐藏长说明（`.mem-hide-narrow`，先用于图谱 200 字操作说明）；
- 现场修复两处：① 删掉容器 flex 基准导致列缩成 205px、只剩一列；② 注入 `<style>` 未生效时
  用内联网格兜底。
- 测试：`v11030.ui.grid.test.js`（5）。

## 阶段 3（v1.10.34）：图谱光效跟主题

- `GLOW_PRESETS` 三套从写死 hex 改为 `var(--mem-accent/ok/warn)` + `color-mix(...)`；
- 解析路径不变（值写入 `--hip-glow-*`，由 `GRAPH_STYLE` 消费）；自定义 glow 色仍走 hex 混合；
- 测试：`v11034.ui.glow.test.js`（3）+ 更新 v174 preset 断言。

## 阶段 4（v1.10.35）：无障碍与降级

- `prefers-reduced-motion` 关掉**全部**动画/过渡；
- 图谱画布 `role=img` + 节点/边数 `aria-label`；
- 加载 `role=status` / 失败 `role=alert`；
- 标签 chip `aria-pressed`，空态 `role=status`；
- 测试：`v11035.ui.a11y.test.js`（4）。

## 验收方式

- 测试：`node test/run.mjs`（当前 **907/907**）；
- 视觉：深/浅 × 宽栏/抽屉 四张对照 + 一次纯键盘 Tab 走查；
- 静态样张：`docs/visual-tokens.html`（token、三级卡片、按钮四态、容器查询）。
