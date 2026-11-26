# nano-pi: 学习从零打造 agent 系统 [WIP]

课程目录和逐课讲解见 [nano-pi 课程站](https://nano-pi.hanzheng.work/)，本仓库中的 Git 提交与标签可用于本地练习和自检。

本课程的目的是学习生产级 agent 系统的工程架构。[Pi](https://github.com/earendil-works/pi) 是一个开源、可扩展的终端编程助手，将模型调用（`pi-ai`）、Agent 循环（`pi-agent-core`）、终端界面（`pi-tui`）、编程应用（`pi-coding-agent`）以及跨进程对象运行时（`chord`）、可观测性遥测（`pi-telemetry`）与持久化 Agent Harness（`pi-durable`）拆分为清晰正交的独立包。我们将在课程中对 Pi 进行架构分解：每个包先用一章学习官方公开 API 并跑通示例，下一章再从零实现其核心功能，用相同的输入和断言检验自己的实现。

## 配置环境

请准备好 Git、Node.js 24.18.0 和 pnpm 12.21.0。如果系统还没有 pnpm，可以运行 `npm install --global pnpm@12.21.0`。 [Node.js 下载](https://nodejs.org/en/download) · [pnpm 安装](https://pnpm.io/installation)

```sh
# 确认实际运行的工具版本。
node --version
pnpm --version

# 下载课程仓库，进入项目目录。
git clone https://github.com/AlexZHENGH/nano-pi.git
cd nano-pi

# 检出第一课的起始快照，并按当前快照的锁文件安装依赖。
git switch --detach 1-learn
pnpm install --frozen-lockfile
```

在每一课的快照中，根目录的 `pnpm dev` 都直接指向当前课程对应的练习示例，`pnpm test:run` 运行课程测试。涉及真实模型调用的章节，将根目录的 `.env.example` 复制为 `.env` 并按课文说明填写对应变量即可（`.env` 在 Git 忽略列表里）。

## 打开课程文档

要在本地预览讲解，安装依赖后启动文档站：

```sh
pnpm docs:dev
```

打开终端给出的本地地址即可从首页进入课程。运行 `pnpm docs:build` 可以将静态站点生成到 `docs/dist/`。

## 课程计划

- **第 1 章 · 配置项目**。配置开发环境并跑通第一个问候语示例，熟悉测试与提交流程。
- **第 2 章 · 使用 `@earendil-works/pi-ai`**。学习统一的模型调用接口，覆盖单次补全、Faux 离线调试、流式输出与工具调用。
- **第 3 章 · 实现 `nano-pi-ai`**。从零实现协议适配器、服务商注册与路由、内置模型目录与类型推导、流式事件解析，以及独立的 `nano-pi-schema` 工具参数校验包。
- **第 4 章 · 使用 `pi-agent-core`**。学习有状态 `Agent` 循环、事件订阅、工具执行与拦截控制。
- **第 5 章 · 实现 `nano-pi-agent-core`**。基于 `nano-pi-ai` 从零实现无状态 `agentLoop()`、有状态 `Agent` 类、多轮工具循环、前后钩子与消息队列。
- **第 6 章 · 使用 `@earendil-works/pi-tui`**。学习备用屏视口差分渲染、基础布局与输入组件，并将 TUI 接入 `Agent`。
- **第 7 章 · 实现 `nano-pi-tui`**。从零实现终端抽象、视口差分渲染引擎、按键解析、焦点分发与最小组件集。
- **第 8 章 · 使用 `pi-coding-agent`**。学习编程会话、内置文件与命令工具、会话持久化、上下文压缩、扩展机制与 CLI 运行模式。
- **第 9 章 · 实现 `nano-pi-coding-agent`**。全栈串联自己实现的各个子包，完成可持久化、可压缩、可扩展、支持无头与交互模式并可打包交付的 Coding Agent。
- **第 10 章 · 使用 `@earendil-works/chord`**。学习跨进程对象运行时的核心原语，包括合约与宿主、事务文档与差分监听、SQLite 持久化存储，以及跨进程链接与作业。
- **第 11 章 · 实现 `nano-chord`**。从零实现简化版对象运行时核心，并用第 10 章的断言验收。
- **第 12 章 · 使用 `@earendil-works/pi-telemetry`**。学习显式追踪、指标收集、跨进程上下文传播，以及 Chord 的 SQLite 遥测落盘与查询。
- **第 13 章 · 实现 `nano-pi-telemetry`**。从零实现供应商中立的遥测核心契约、内存追踪树渲染、指标统计与 SQLite 遥测存储，并用第 12 章的断言验收。
- **第 14 章 · 使用 `@earendil-works/pi-durable`**。学习基于 SQLite 的持久化会话、幂等提交与检查点恢复。
- **第 15 章 · 实现 `nano-pi-durable`**。基于 `nano-pi-ai`、`nano-chord` 与 `nano-pi-telemetry` 从零实现最小 Harness、事务化持久化与检查点恢复调度。

## 重开练习分支

课程更新后，`1-learn` 等标签可能指向新的提交。如果想放弃旧练习分支并从最新版重新开始，可以在工作区备份所需改动后清理并重建分支：

```sh
# 确认当前状态后丢弃未提交改动（.env 会被忽略列表保留）。
git restore --staged --worktree -- .
git clean -fd

# 切回 main 并删除旧练习分支，再从最新标签重建。
git switch main
git branch -D solve/1
git switch -c solve/1 1-learn
```

## 检查项目

```sh
pnpm check
pnpm test:run
pnpm docs:build
```

`pnpm check` 会检查代码格式、lint 规则、TypeScript 类型以及课文中的 JS/TS 代码围栏。

## 更新课程内容

本节仅供维护者参考。

为了保证项目中每笔 commit 有课程修改语义，且不引入额外无关修改，`main` 分支会频繁 rebase 强制推送。

要让改动从某一课起就生效，把它补进那一课原来的提交，再重放后面的课程。先切到 `main`，确认工作区干净，再建一个备份分支。这里以修改 `1-learn` 的课文为例：

```sh
git switch main
git status --short
git branch backup/before-lesson-edit
git rebase -i --no-update-refs '1-learn^'

# 修改 init 时，用下一行替换上面的 rebase 命令。
# git rebase -i --root --no-update-refs
```

`1-learn^` 是题目提交的父提交，所以列表从题目开始。在编辑器里把要改的那一行从 `pick` 改成 `edit`（只改提交标题时用 `reword`，并保留 `learn(N):` 等前缀）。

Git 停下后，修改文件并在当前快照验证，再把改动补进这笔提交：

```sh
git add -- docs/src/pages/lessons/1-setup.mdx
git commit --amend --no-edit
git rebase --continue
```

遇到冲突时，解决后用 `git add` 标记相关文件，再运行 `git rebase --continue`。重放完成后，如果锁文件有变化，先运行 `pnpm install --frozen-lockfile`，然后在 `main` 上刷新并检查本地标签：

```sh
pnpm tags:refresh && pnpm tags:check
```

刷新会根据课文和提交标题补建或迁移标签，并列出仍指向旧历史的分支。核对新历史和标签后，再决定是否清理备份。如果改写了已发布的历史，用 `--atomic` 一起推送 `main` 和迁移后的标签，并用 `--force-with-lease` 为每个引用指定旧哈希。

## 许可证

本项目采用 [MIT 许可证](LICENSE)。
