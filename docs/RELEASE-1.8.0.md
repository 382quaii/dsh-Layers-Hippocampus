# Release 1.8.0 — 纯存储面与纯信箱面

> 版本：**1.8.0**（2026-11-29）
> 基线：`dsh-memory` 全量 **609/609** 测试通过（`node test/run.mjs`）；`dsh-orchestrator` 77/77
> 上一版：`docs/RELEASE-1.7.4.md`（图谱布局世界 / 节点上限 80 / recall 光效 / 拖拽修复）

---

## 1. 这一版做了什么

用户下的任务是「剥离所有业务路由与调度概念，回归纯粹的底层存储与检索 API」。
架构侧的声明是：**海马体不识别「全局 / 项目 / 会话」，所有智能调度交给 orchestrator；
海马体只作为按路径和 ID 读写的工具。**

1.8.0 交付这场剥离的**第一半**：把「只按物理路径寻址」的存储面与信箱面立起来。
业务路由的拆除与 UI 的 `space → layers` 改名**不在本版**，见第 4 节。

## 2. `src/db/pureApi.js` — 纯存储

| 导出 | 作用 |
| --- | --- |
| `write_event(dataDir, { content, ... })` | 向 `<dataDir>/log` 当前世代段追加一条记录，自行 flush 并关闭句柄 |
| `recall(dataDir, query, filter)` | 只扫这一个目录，返回简单排序切片 |

- 入参 `dataDir` 必须是**绝对路径**，否则 `MEM_E_INVALID_INPUT`；两个 `dataDir` 由构造天然隔离。
- 没有空间、没有项目、没有会话路由、没有配置单例、没有兄弟插件依赖。
- 记录复用引擎的 `contentHashOf` / `eventIdFor` 构造，因此 `src/log/records.js#parseRecord`
  与 `LogStore#snapshot` 照样能解析——它不是旁路格式。
- `recall` **不是**语义排序引擎：它存在，只是为了让「手里只有一个路径」的调用方能存取。

## 3. `src/db/dropbox.js` — 纯信箱

| 导出 | 作用 |
| --- | --- |
| `append_to_dropbox(dataDir, payload, id?)` | 向 `<dataDir>/state/dropbox.jsonl` 追加一行 JSON |
| `read_dropbox(dataDir)` | 原样读回；缺失文件读作空信箱，损坏行跳过 |
| `clear_dropbox(dataDir)` | 原子清空 |

**红线**：信箱只存取。判重、摘要、蒸馏、归档一律属于编排层：

```
read_dropbox → LLM / 业务逻辑 → write_event → clear_dropbox
```

## 4. 明确未做（下一版）

- `index.js` / `src/webRoutes.js` / `ui/client.js` **均未接线**到 `src/db/`。
  本版不改变任何既有运行时行为，`GET /api/hippocampus/*` 与面板行为与 1.7.4 完全一致。
- 海马体 UI 的 `space → layers` 改名未动（`ui/client.js` 仍有 153 处 `space` 引用）。
- 跨插件联动闭环（编排器接管「该落到哪个目录」）待 `dsh-layers-orchestrator` 0.2.0 稳定后推进。

## 5. 测试

| 文件 | 用例 | 覆盖 |
| --- | --- | --- |
| `test/v180.pureApi.test.js` | 11 | 绝对路径校验、写入-召回往返、sessionId 过滤（含 meta 兼容）、双目录隔离、topK / since / until / kinds、同刻同文本仍得不同 id、文本排序；插件可执行源码不含业务词；纯模块只按路径寻址 |
| `test/v180.dropbox.test.js` | 7 | 缺失文件、损坏/空行跳过、外部 id 优先、双目录独立 |

全量：**609/609 通过**（较 1.7.4 的 591 增加 18）。

> **验证环境注意**：`node --test <file>` 在受限沙箱下会以 `EPERM spawn` 失败（它要为每个文件派生
> 子进程），**这不是测试失败**。本仓库自带 `node test/run.mjs` 的进程内运行器，正是为此准备；
> 它带 hang watchdog，超时以退出码 1 结束而不会假装通过。

## 6. 升级

无配置变更、无迁移、无 breaking change。`CAPABILITIES.version` 与 `package.json` 同步为 `1.8.0`。
