# 会话日志（v4）损坏的修复配方

> 适用：DSH 打开某个会话时报
> `stored log is corrupt: SessionFormatError: …` 或 `unreadable`。
> 结论先行：**改一行字很容易，能让宿主重新读起来才是修好**。本文两条硬规则都是海马体自己
> 踩出来的，配套的验收方式也只有一种（宿主自己的读取器）。

## 一、两条硬规则（都曾让整条历史拒载）

### R1 · `compaction checkpoint` 的 source 必须落在**未结束**的 compaction 事务里

宿主校验（`app.asar` → `compactionOwner`）：

```js
if (this.compaction === undefined || this.compaction.id !== data.compactionId
    || this.compaction.command !== data.sourceCommandId)
  throw new SessionFormatError(`${subject} has no matching compaction/start`);
```

- 触发场景：任何 `user/message` 若 `surfaceOp !== 'append'` 且 `source.kind === 'compact-checkpoint'`，
  必须能在它之前找到 `compaction/start`，且 `compaction/end` 还没到。
- 海马体 v1.10.25 之前的现场：折叠指针（`[System: 此段包含…已折叠…]`）**继承了被替换消息的
  source**，于是它在 `compaction/end` 之后冒充检查点 → 整库拒载。代码已修（`replacementData`
  把这类 source 换成中立的 `runtime-context`），但**已经写坏的日志不会被修复**。
- 顺带一条同族事实（来自 `@argszero/dsh-source-kind-guard` 的实测）：**写入门禁与读入门禁不是
  同一个谓词**——`{}` / `{kind:''}` / 无 `source` 都能写进去，下次加载整条日志判 corrupt。

### R2 · 日志是**分帧**的：首帧必须恰好只装 header 那一行

```
corrupt Zstandard session log: header frame failed validation:
first frame is not exactly one header line
```

- 首帧 = `session` 事件那一行，**且只有它**；后续帧必须**按行边界**切（一帧里不能有半行）。
- 这条是我第一次"修好"后仍然 `unreadable` 的原因：内容逐字节正确，但我把整个日志重压成了
  一个 frame —— 解压能读、宿主不能读。
- 推论：**任何手工重写都必须保留帧结构**，禁止整体重压。

## 二、修复配方（照做，约五分钟）

1. **备份**（先做，不要跳）：`session.v4.jsonl.zstd.bak-<日期>`，原地留档。
2. **解压**：`zlib.zstdDecompressSync` 可以一次读完整个多帧文件（读取无帧限制，**写入才有**）。
3. **定位坏事件**：宿主错误里通常带 seq 或关键字；没有就按事件类型与字段找——检查点看
   `surfaceOp`/`source.kind`，尾部半行看 `JSON.parse` 失败的最后一行。
4. **只改那一条**：
   - 检查点类 → 把 `data.source` 换成中立的
     `{ kind: 'runtime-context', form: 'snapshot', sections: [{ name: 'folded', text: <原指针文本> }] }`；
   - 尾部半行 → 截断到上一行并留 `.corrupt-tail`（**不要**顺手删中间的坏行：那是真损坏）。
   - 不要改 `seq`，不要删事件（除非确证无人引用：`shadowedSeqs`/`sourceEventSeqs`/`surfaceOp`）。
5. **按行重切帧**：首帧 = `lines[0] + '\n'`，其余按 `≥24KB`、**行边界**分批，各帧独立
   `zstdCompressSync` 后拼接。
6. **验收（唯一可信）**：`workspace_control inspect <sessionId>` →
   必须 `status: "ok"`、`formatStatus: "current"`。**不要**用"我自己能解压"当验收。

## 三、查"这是哪个会话"

坏会话在侧栏里可能根本点不开，但磁盘上还在：

```js
// 扫全部会话正文，按关键字定位（幽灵/邮件原文/插件名都行）
const text = zlib.zstdDecompressSync(fs.readFileSync(`${dir}/session.v4.jsonl.zstd`)).toString('utf8');
if (text.includes('dsh-source-kind-guard')) console.log(dir);
```

侧栏计数与能点开的卡片数会对不上：**登记在册但读不了的会话仍占一个计数**——2026-12-06 那次
就是"显示 24、能数出 23"，缺的正是 `session-0fbccdef…`。

## 四、不要做

- ❌ 整体重压成一个 frame（R2）
- ❌ 改 `seq` 或删除被引用的事件
- ❌ 覆盖 `.bak-*`
- ❌ 用 `zstdDecompressSync` 自证成功
- ❌ 用 `git`/编辑器"顺手格式化"日志文件
