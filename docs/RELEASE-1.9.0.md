# Release 1.9.0 — 从「空间」到「分层」

> 版本：**1.9.0**（2026-11-29）
> 基线：`dsh-memory` 全量 **620/620** 通过（`node test/run.mjs`）；`dsh-orchestrator` 77/77
> 上一版：`docs/RELEASE-1.8.0.md`（纯存储面 `src/db/pureApi.js` / `src/db/dropbox.js`）

---

## 1. 为什么改名

1.8.0 把「按路径寻址的纯存储」立起来之后，剩下的问题是**上层怎么称呼这三件事**：

| 旧词 | 问题 |
| --- | --- |
| `space` | 它是**物理目录**（用户可建、可删、可迁移：`default` / `work`），完全不带业务含义 |
| `layer` | 它是**业务语义**（`session` / `project` / `public`），由 orchestrator 按「这次写入属于哪一层」算出 |

海马体如果自己讲 `layer`，就必须知道「当前会话属于哪个 project」——那正是 1.8.0 刚切开的耦合。
所以 1.9.0 的落点是：**词改到 `layer`，但目录由 orchestrator 算，海马体只转发**。

## 2. 配置：一个开关，两个名字

```yaml
features:
  layers: true          # 1.9.0 起的规范名
  multiSpace: true      # 同义词，弃用但仍接受；解析后两者始终镜像
```

- 只写 `multiSpace` 的老 profile **不需要改配置**：解析器把它当别名，结果里两个键都有、值相同。
- 两个键都写且**互相矛盾** → `MEM_E_CONFIG_OUT_OF_RANGE`。不让「一个说开、一个说关」静默胜出。
- 关闭 `layers` 仍然隐含关闭 `crossSpaceTransfer`（与旧行为一致），显式要求「关层但要跨层迁移」直接报错。
- 函数层：`layersActive()` / `layersReason()` 是新的；`multiSpaceActive()` / `multiSpaceReason()`
  保留为 `@deprecated` 包装，转发过去，三态语义不变。

## 3. 能力握手

`GET /api/hippocampus/stats` 的 `capabilities` 同时给出两套名字：

| 字段 | 谁会读 |
| --- | --- |
| `layers` / `layerReason` | 1.9.0 起的客户端 |
| `spaces` / `multiSpace` / `multiSpaceReason` | 1.7.x 及更早的客户端 |

两者永远是同一个答案。旧客户端装在新宿主上照常工作；新客户端装在旧宿主上看到 `layers:false`，
直接退回原来的单一目录界面，不会去调一条不存在的路由。

## 4. 新路由：`GET /api/hippocampus/layers`

```
GET /api/hippocampus/layers[?sessionId=<id>][&projectId=<id>]
```

```json
{
  "ok": true,
  "available": true,
  "reason": "active",
  "scope": { "sessionId": "sess-1", "projectId": null },
  "layers": [
    { "layer": "session", "dir": "D:/mem/sessions/sess-1", "exists": true },
    { "layer": "project", "dir": "D:/mem/projects/bound-proj", "exists": false },
    { "layer": "public",  "dir": "D:/mem/public",           "exists": true }
  ],
  "capabilities": { "layers": true, "layerReason": "active" }
}
```

契约要点：

- **只读**。`POST` → `405 MEM_E_INVALID_INPUT`。层归属是 orchestrator 的 `bindSession()` 决定的事，
  不从这条路由改。
- 目录**只由 orchestrator 算**：`orchestrator.layers.dirsFor()` 出目录，`bindingOf()` 提供会话绑定；
  海马体只转发作用域，并用 `fs.existsSync` 探一下有没有数据。
- 没有 orchestrator、或 `features.layers:false`、或 orchestrator 自身抛错 → 一律
  `200 { available:false, layers:[] }`，**不是 5xx**。能力缺失是正常状态，面板据此降级。
- `exists:false` 的含义是「这一层还没写入过」，不是「这一层不存在」。

## 5. 面板

- `capabilities.layers === true` 时，状态栏下方出现三张层卡片：层名（当前会话 / 项目 / 全局）、
  是否有数据、目录的尾部路径（`title` 里是完整路径）。10 秒轮询。
- 没有会话上下文时不显示「当前会话」层，并明说「只显示项目层与全局层」。
- `orchestrator-missing` 与 `disabled-by-config` 各说各的原因，不显示空框。
- **分层条不可点、不可切换**：它展示的是「记忆实际落在哪个目录」，不是一个新的选择器。
- 设置页开关改名为「启用分层（features.layers）」，保存时只写规范键
  （两个键一起提交会被判为自相矛盾）。

## 6. 本轮刻意没做

| 未做 | 原因 |
| --- | --- |
| `/spaces` 路由改名或删除 | 旧客户端与已部署的探测脚本还在用；`/layers` 是并列新增，不是替换 |
| `space_transfer` / `transfer_to_global` 工具改名 | 工具名是**模型可见**的契约，改名会废掉已写进提示词与用户习惯的调用 |
| 线格式 `target_space_id` / `source_space_id` 改名 | 同上，属模型与 HTTP 共用边界 |
| 按层直接读写的路由（`?layer=` 路由到目录） | 需要把「打开某个目录的 Memory」贯穿所有读处理器，风险远大于本轮目标；
  且 orchestrator 已有自己的三层召回视图（`recallView`），不该在海马体里再实现一次 |

## 7. 测试

`test/v181.layers.test.js`（11 例）：

1. 别名镜像：只写 `layers:false` 或只写 `multiSpace:false` 得到同一份解析结果；
2. `layers:true` + `multiSpace:false` → `MEM_E_CONFIG_OUT_OF_RANGE`；
3. `layersActive`/`layersReason` 与新包装名逐项一致（三种组合）；
4. 路由 GET-only，`POST` 回 405；
5. 作用域原样透传，空白值归一为 `null`；
6. 三层顺序 `session → project → public`，目录来自 orchestrator；
7. 无 `sessionId` 时没有会话层，且不臆造 projectId；
8. 省略 `projectId` 时回退到 `orchestrator.bindingOf()` 的绑定；
9. 无 orchestrator → `available:false` + 空列表 + `reason:'orchestrator-missing'`；
10. `features.layers:false` → `reason:'disabled-by-config'`，且存储本身仍可用；
11. orchestrator 抛错时 `layerList` 返回空而不抛；另有边界断言：`index.js` 不含
    `projectIdFromWorkspace`、不自己 `readdir` 层目录。

全量：**620/620**（1.8.0 的 609 + 11）。路由表 10 → 11，四处计数断言同步更新
（`v150.ui` / `v156.handoff` / `startup` / `webRoutes`）。

## 8. 升级

无迁移、无破坏性变更。旧配置键继续有效（作为别名）；老客户端继续读 `spaces` 与 `multiSpace`。
`CAPABILITIES.version` 与 `package.json` 同步为 `1.9.0`。
