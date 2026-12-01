# AGENTS.md

`nano-pi` 是用 TypeScript 从零实现 Pi 核心 API 的中文自学项目。课程节奏参考 Kilo。先用 Pi 的公开 API 跑通示例，再从 pi-ai 开始实现。官方示例保留作为对照。

## 环境与验证

- 在根目录用 `pnpm dev` 运行当前快照的示例，`pnpm test:run` 运行课程测试。
- 每个示例在 `examples/` 下有自己的 pnpm 子包，共用根目录的锁文件。`hello-pi-*` 使用官方包，`hello-nano-pi-*` 使用课程实现。
- 每个示例子包采用**按场景分目录 + append-only `dev:<name>` 指针**：跨场景复用代码放 `shared/`，每个场景独立一个目录（内含核心逻辑、测试与 `cli.ts`，仅在本地 CLI 或测试实际复用时才放纯 TS 的 `demo.ts`）；纯文档站网页演示脚本放在 `docs/src/demos/`，不污染 `examples/`。子包 `package.json` 为每个场景追加一条固定名称的 `"dev:<name>"` 脚本，当前课只更新 `"dev": "pnpm run dev:<name>"` 与根目录 `"dev"` 指针。
- `pnpm format` 用 Biome 写回格式。`pnpm check` 检查格式、lint、TypeScript 和 MDX 围栏。根目录的 `tsconfig.json` 覆盖库、示例、脚本和测试，`docs/tsconfig.json` 覆盖文档站代码。
- `pnpm mdx:check` 检查 MDX 里的 JS 和 TS 围栏，`pnpm mdx:fix` 以 80 列为目标格式化并回填安全修复。
- Husky 的 pre-commit 用 Biome 检查暂存的 JS、TS 源文件，包括导入顺序，并检查 `docs/src/` 下暂存的 MDX 围栏。可用 `pnpm check:fix` 修复源码，或用 `pnpm mdx:fix` 修复围栏。修好后重新暂存。
- `pnpm docs:dev` 预览课程站，`pnpm docs:build` 生成静态页面。
- `pnpm tags:check` 检查当前快照的课程标签，`pnpm tags:refresh` 在 `main` 上创建或迁移课程标签。
- 整理课程快照时手动运行 `pnpm format && pnpm check && pnpm test:run`。改了课程站时再运行 `pnpm docs:build`。

## Git 历史与课程快照

- 第一课起就需要的项目设置放进 `init`，GitHub Actions 和 Cloudflare 的部署配置放进紧随其后的 `ci`。中途用到的配置放进第一次用到它的课程提交。
- 一次打磨一课。从 `main` 切出 `draft/lesson-<编号>`，用交互式 rebase 把临时提交折进对应的课程提交，验证后快进合并。
- 每章开头的总览单独提交，标题是 `chapter(N): <本章做什么>`。总览文件用 `N.0-<slug>.mdx`，没有课程快照标签。
- 练习和解答各留一笔。标题用 `learn(N.M): <读者完成前看到什么>` 和 `solution(N.M): <实现了什么>`，对应 `N.M-learn`、`N.M-solution`。独立的一课可以用整数编号，例如 `learn(1)`。标题用中文说清改动。
- 每个快照都要独立可运行。分别检出题目和解答，按各自的锁文件安装依赖，运行示例、检查、测试和文档构建。合并或重放完成后，在 `main` 刷新并检查标签。
- 修订旧课时，把改动补进当初引入它的提交。开始前保留备份分支，用 `git rebase -i --no-update-refs`。改内容时选 `edit`，只改提交标题时选 `reword` 并保留课程前缀。修订、验收和发布的命令见 [README 的更新课程内容](README.md#更新课程内容)。

## 练习与解答的代码

- 在 `learn` 写定公开 API、类型、函数签名、JSDoc 和说明意图的注释。意图注释和 `// TODO:` 各占一行。解题时用实现替换 TODO，保留题目里的签名和意图注释。
- TODO 留下未使用的参数或变量时，在对应声明前用一行 `// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行` 或 `lint/correctness/noUnusedVariables` 的同类注释。补完实现后一并删掉这条注释。保留参数和变量的原名。
- 前面课程的测试继续通过。当前小节在 `learn` 提供验收测试，用 `it.skip` 保持快照可跑。读者先改成 `it` 看失败，再补齐实现。解答启用同一条断言。
- 让 `learn..solution` 的源码 diff 对应练习本身。格式、注释用词和无关重构放回它们原本所属的提交。

## 教学结构和课程站

- 每课开头说清要学的用法或要解决的问题。需要用例子建立问题时，先给出例子，再演示和沿代码解释。最后留一项动手改动和可运行的验证。把 TypeScript 概念讲在第一次用到它的地方。页头简介只写入页面元数据。
- 题目在 `docs/src/pages/lessons/`，同名解答在 `docs/src/solutions/`。用 `<LessonSolution slug="..." tag="..." />` 在同一页折叠解答。题目快照只有题目页时也要能生成文档。
- 补充背景用 `> [!NOTE]`，也可用 `TIP`、`IMPORTANT`、`WARNING`、`CAUTION`。每课结尾用 `> [!PRACTICE]` 给出练习分支命令、期望现象和验证命令。启用测试、填写 TODO 和删除临时 lint 注释的通用步骤在第一次用到时讲清。
- 演示用 Astro、Solid.js 和 xterm.js。模型调用的网页演示用固定输入和脚本化回复重现本地示例的行为，但课文正文和演示组件界面不要暴露 xterm、Faux、Solid.js 等网页演示实现细节；只在课程主题或验收测试本身用到 Faux 时才提及。真实模型的配置留在本地 `.env`，变量名统一以 `NANO_PI_` 开头。
- 首页目录与页底上一课、下一课都从已存在的课程页读取，标题与正文一致。只有存在分支、汇聚、依赖关系或状态变化时才用标准 Mermaid 代码块（并在首次用到图的课加入渲染支持）；纯单向线性步骤直接用有序列表。考虑到正文栏宽，Mermaid 流程图优先使用 `TD`。

## 写作与代码规范

- 用清楚简练的现代书面中文写作（参考 Vue.js 中文文档的语感：精确、克制、零冗余，自然友好而不口语化，避免“干完再问”“插话”“塞进去”等偏粗糙的口语表达）。代码和标识符用反引号，中文引语用 “”，英文引语用英文引号。严禁直角引号（U+300C、U+300D、U+300E、U+300F），也不要用全角空格（U+3000）当缩进或分隔。条目本来就带课程编号时用无序列表。
- 数据结构和组件 Props 默认用 `type`，需要声明合并时用 `interface`。
- 源码、示例和测试按模块职责组织，章节编号和“本节”等措辞留在课文与 Git 元数据里。
- 库代码、运行入口、示例、测试、构建脚本和课程站代码都按教学示例书写。测试名称、注释和 JSDoc 用中文。每个 `type`、`class` 和关键函数都必须写清 JSDoc：涉及复杂 TypeScript 类型推导（如 `Partial<Record<...>>`、`Exclude`、`keyof typeof`、映射类型、模板字面量、条件类型 `infer`）时，用通俗中文给出推导结果或展开示例；与官方 `pi-ai` 有出入的类型（省略了哪些字段及其用途，或因教学/解耦新增或改名的类型），在 JSDoc 中简略且清楚地说明原因。函数体按有意义的逻辑段在代码上方写意图注释，解释这一段在做什么、为什么这样处理。
