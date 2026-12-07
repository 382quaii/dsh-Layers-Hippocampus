# 发布前检查清单（dsh-layers-hippocampus）

> 起因：2026-12-06 发现 npm 上的 1.11.0–1.11.2 是**改号不改码**的发布（tarball 与
> `gitHead` 指向的 v1.10.15 逐文件比对：83 个文件一致，仅 version 字段不同），
> 导致“最新代码”反而发不上去。此清单把这类事故挡在发布之前。

## 0. 版本号与代码必须同时涨

- [ ] `package.json` 的 `version`、`index.js` 的 `version` 常量、CHANGELOG 顶部标题**三者一致**；
- [ ] CHANGELOG 顶部条目写清“这一版改了什么、由哪个现场问题驱动”；
- [ ] **绝不允许**只改版本号就发布；版本号必须来自一次 commit。

（A7 测试已锁 `package.json` 与 `index.js` 常量一致；CHANGELOG 需要人工核对。）

## 1. 测试

- [ ] `node test/run.mjs` 全绿（当前基线 939）；
- [ ] 若是修现场 bug，确认新增的回归测试在**修复前会红**（至少本地验证过一次）。

## 2. Git 状态

- [ ] 工作区干净：`git status -sb` 无未提交改动；
- [ ] `main...origin/main` 无 ahead/behind（先 push 再发布）；
- [ ] 打 tag：`git tag v<version>`，并 `git push origin main --tags`；
- [ ] `git ls-remote --tags origin refs/tags/v<version>` 指向本次提交（不是旧代码）。

## 3. 语义化版本与历史对齐

- [ ] `npm view <pkg> versions --json` 确认新版本**大于**已发布最高版本；
- [ ] 若遇到“号大码旧”的历史版本，**不要**用 `--tag` 掩盖：把当前代码重启一个更高的版本号
  （如本次 1.11.2 → 1.11.3），并在 CHANGELOG 写明对齐原因；
- [ ] 只有确实想发预发布时才用 `--tag beta/next`，且发布后在 README 注明安装方式。

## 4. 发布

```powershell
cd /d D:\86135\Documents\dsh\workspace\dsh-memory
npm publish
```

- [ ] 发布成功，无 `EPERM`（npm 缓存目录被沙箱挡时用完整权限终端）；
- [ ] 发布后核对：

```powershell
npm view dsh-layers-hippocampus dist-tags version
# 期望 latest 与 version 都是本次版本
```

- [ ] 用一次干净安装验证 tarball 可加载：`npm pack` 后在临时目录 `npm i <tgz>`，
  宿主启动一次、面板能打开（最低限度冒烟）。

## 5. 文档

- [ ] `docs/ARCHITECTURE.md` 的“版本基线”与实际版本一致；
- [ ] 涉及用户可见行为变化时，`docs/UI-RELEASE-NOTES.md` 或 CHANGELOG 说清“用户会看到什么”；
- [ ] 路线图（ARCHITECTURE §14）里已完成的项要么勾掉，要么移到“已实现”。

## 6. 发布后

- [ ] 记录一条 memory：版本号 + 发布内容 + 已知问题（方便下次 recall）；
- [ ] 若本次发布包含“上游问题”的规避（如 source kind、归档窗口），确认 issue/讨论里补了评论。
