# Release 1.9.3 — store 与 layer 各归其位

> 版本：**1.9.3**（2026-11-30）
> 基线：`dsh-memory` 全量 **645/645** 通过（`node test/run.mjs`）
> 上一版：`docs/RELEASE-1.9.2.md`（Dream 输出预算）

---

## 1. 命名终于只有两个词

| 词 | 含义 | 归谁 |
| --- | --- | --- |
| **store** | 物理目录（可列、可切、可迁移） | 海马体只**列**；生命周期归 orchestrator |
| **layer** | 业务语义 `session` / `project` / `public` | orchestrator 算，海马体只转发 |

1.9.0 把 layer 交出去了，1.9.3 把 store 的**生命周期**也交出去。
剩下的海马体只有两件事：按路径读写、列出现在有哪些路径。

## 2. 改了什么

### 2.1 工具：`space_transfer` → `store_transfer`（只留一个名字）

```diff
- memory_space_transfer   // 已从注册表移除
+ memory_store_transfer
```

为什么不像路由那样留别名：**模型会看到所有已注册工具**。
同一个操作挂两个名字，只会让它在两者之间挑错一个。参数则相反——
它们活在提示词与脚本里，所以 `target_space_id` / `source_space_id` **继续被接受**：

```js
const targetStoreId = args.target_store_id ?? args.target_space_id;
const sourceStoreId = args.source_store_id ?? args.source_space_id;
```

于是 schema 的 `required` 只有 `event_ids`，id 在 `execute()` 里校验：
两者都缺 → `MEM_E_INVALID_INPUT`，并点名 `target_store_id`。
**绝不静默落到默认 store**——静默默认正是这类改名最容易造的坑。

### 2.2 路由：创建/删除一律 405

```
POST /api/hippocampus/stores   → 405
POST /api/hippocampus/spaces   → 405   （同一 handler 的弃用别名）
```

响应不是空白 404，而是带指路：

```json
{ "ok": false,
  "error": { "code": "MEM_E_FEATURE_DISABLED",
             "message": "the hippocampus no longer creates or deletes physical stores; …",
             "details": { "substitutedBy": "dsh-layers-orchestrator",
                          "route": "GET /api/hippocampus/stores" } } }
```

GET 仍然两条路径都能用，payload 同时给 `stores` 与 `spaces`，并带
`deprecated: { spaces, post }`。

### 2.3 面板：按钮真的删掉，不是禁用

「🗑 删除空间」「＋ 新建空间」以及它们背后的 `create` / `remove` 两个处理函数**整段删除**。
留下一个会发 405 的按钮，只是把错误留给下一个人；留下死代码，只是诱使将来有人重新接线。
面板现在只有一句说明：目录生命周期由 orchestrator 负责，这里只切换。

顺带纠正一个产品判断：**目录本就在首次写入时自动创建**，
所以「新建」按钮从来不是必需能力；而「删除」需要 orchestrator 接管。

### 2.4 能力握手说实话

| 键 | 值 | 含义变化 |
| --- | --- | --- |
| `stores` / `spaces` | `true` | 能列出来 |
| `storesDelete` / `spacesDelete` | **`false`** | 以前「旧宿主没有删除路由」，现在「这个包没有删除路由」 |
| `storesReason` / `multiSpaceReason` | `active` / `disabled-by-config` / `orchestrator-missing` | 不变 |

## 3. 兼容承诺（保留一版）

| 旧名字 | 状态 |
| --- | --- |
| `GET /api/hippocampus/spaces` | ✅ 同一 handler |
| `target_space_id` / `source_space_id` | ✅ 仍被接受 |
| payload 的 `spaces` 键 | ✅ 与 `stores` 同值 |
| `capabilities.spaces` / `spacesDelete` | ✅ 仍在（后者如实为 false） |
| 工具名 `memory_space_transfer` | ❌ **已移除**（理由见 2.1） |
| `POST` 创建/删除 | ❌ **已移除**（改由 orchestrator） |

## 4. 测试

`test/v193.stores.test.js`（7 例）：

1. 工具词汇表里是 `store_transfer`，不再有 `space_transfer`；
2. 插件**只注册**新名（断言 `memory_space_transfer` 不在工具表里）；
3. `GET /stores` 与 `GET /spaces` 都 200 且 payload 一致；
4. 两条路径的 `POST` 都 405、都指路，且**没有在磁盘上留下目录**；
5. capabilities 三个键如实（`stores:true` / `storesDelete:false`）；
6. 新拼写可用、旧拼写仍可用；
7. 两个 id 都缺时拒绝而非默认。

全量：**645/645**（1.9.2 的 638 + 7）。受这次契约变更影响的 18 处断言已按新语义更新
（多数是从「201 创建成功」改成「405 且指路」）。

## 5. 升级说明

无迁移。行为变化只有两处，都在预期内：

- 任何**程序化**调用 `POST /api/hippocampus/spaces` 建/删目录的地方会拿到 405 —— 改由
  orchestrator 负责；
- 直接调用 `memory_space_transfer` 的地方会找不到工具 —— 改用 `memory_store_transfer`，
  参数可以不动（旧拼写仍被接受）。

`CAPABILITIES.version` 与 `package.json` 同步为 `1.9.3`。

> 版本号规则：首位只表示是否正式版，末位才是小版本。这次是破坏性改动，但仍然走
> `1.9.2 → 1.9.3`，不是 2.0.0。
