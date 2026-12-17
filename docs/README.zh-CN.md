# TAKT Podium (bb-plugin-takt-podium)

[![npm version](https://img.shields.io/npm/v/bb-plugin-takt-podium.svg)](https://www.npmjs.com/package/bb-plugin-takt-podium)
[![npm downloads](https://img.shields.io/npm/dm/bb-plugin-takt-podium.svg)](https://www.npmjs.com/package/bb-plugin-takt-podium)

[English](../README.md) | [日本語](./README.ja.md) | 简体中文

这是一个在 bb 中使用 [TAKT](https://github.com/nrslib/takt) 的非官方插件（并非 TAKT 作者开发）。它为 bb 增加 TAKT Podium 页面（任务、实时运行、manager 的目标、工作流、所有项目一览、设置与更新），并把 TAKT 作为聊天代理接入 bb。不会修改 TAKT 本身。

> **实验版。** TAKT Podium 是早期的实验性版本。功能、界面和数据格式可能会在没有通知的情况下变更；部分功能依赖 TAKT 的内部实现，TAKT 更新后可能失效。请在可以接受这些风险的项目中试用，并自行做好备份。

## 演示

[![在收件箱中查看 manager 用 Blender 渲染出的帧，并用“はい / いいえ”（是 / 否）回答“这一帧看起来没问题吗？”](./media/frame-check.gif)](./media/takt-podium-blender.mp4)

点击图片可打开约 2 分钟的视频（[MP4](./media/takt-podium-blender.mp4)）：请 manager 修改 Blender 动画，在收件箱批准目标提案，等待任务渲染，看着渲染出的帧用“はい / いいえ”（是 / 否）回答“这一帧看起来没问题吗？”，最后在“清理”中清除 TAKT 留下的文件。

界面可在日语和英语之间切换（右上角的切换；“自动”跟随系统语言）。视频中显示的是日语界面。下文在中文名称后用括号注明界面上的日语标签，方便在界面中找到对应项。

## 环境要求

- bb 0.50 或更高版本。
- 项目所在机器的 PATH 中有 `takt` 和 `takt-mcp`（TAKT 0.78 或更高版本）。插件会在那台机器上运行它们。没有它们，或尚未完成 TAKT 的首次设置时，页面会打开“入门”（见下文）。
- 支持 Windows / macOS / Linux。`takt` 和 `takt-acp` 由插件自己查找（PATH 与 Windows 的 `PATHEXT`、npm 全局布局、mise shim，或 `TAKT_ROOT`），不经过 shell，因此 Windows 不需要 `/bin/sh`。耗时作业（`takt run` / `takt watch`、`takt merge`、`takt install`、npm 安装）在 Windows 上由一个小型 Node 启动器直接运行，而不是 shell 脚本；停止会结束作业的整个进程树，`takt` 以及它启动的任务都会一起停止。Windows 没有 SIGINT，所以被停止的作业不会自己完成收尾。`takt` 和 `takt-mcp` 在 Windows 上是 npm 的 `.cmd` shim，不经过 shell 无法启动，所以插件用 Node 直接运行它们的 JavaScript 入口（只用 npm 安装即可，不需要 mise）；进程的命令行（谁持有 daemon 或项目的运行锁）从 Win32_Process 读取，而不是 `ps`。在 Windows 上 TAKT 加载全部 workflow 可能需要几十秒，因此“工作流”标签页在单独的进程中加载列表，并使用更长的时限。
- 聊天功能：需要把 TAKT 注册为 bb 的 ACP 代理（见下文）。
- 可选：`gh`（用于选择 PR），push-notifications 插件（用于通知）。

## 安装

从 bb 插件市场安装（上架后）：

```sh
bb plugin install takt-podium
```

从 npm 安装：

```sh
bb plugin install npm:bb-plugin-takt-podium
```

从 GitHub 安装：

```sh
bb plugin install https://github.com/eiei114/bb-plugin-takt-podium
```

插件以完全信任的权限运行。安装前请先阅读下文，了解它会做什么。

## TAKT Podium 页面（侧边栏中只有一个入口）

TAKT 的所有功能都在侧边栏一个入口背后的同一个页面里。收件箱（受信箱）和总览（全体）跨项目显示；任务（タスク）、Manager（マネージャー）、工作流（ワークフロー）、清理（お掃除）和设置（設定）属于旁边选中的项目。与 director 和 manager 的聊天是普通的 bb 线程，出现在 bb 的线程列表中。

| 标签页 | 功能 |
|---|---|
| 入门（はじめに） | 当项目所在机器或项目中的 TAKT 尚未就绪时显示在最前面（也可从设置中打开）。依次为：TAKT 本身（在 bb 终端中运行 `npm install -g takt`；版本过旧则到 设置 → 更新）、TAKT 的首次设置——TAKT 首次运行时在终端中询问的语言、provider 和模型（通过插件运行时没有 TTY，因此不会询问）——以表单形式写入 `~/.takt/config.yaml` 和 runtime.yaml 的默认 profile、provider 的托管 SDK（`takt install <sdk>`）或 CLI、登录（终端，或通过与 TAKT 的第一次聊天确认）、项目中的 `.takt/` 和 git，以及第一个任务。没有 TAKT 或尚未设置的机器会自动打开此视图。 |
| 收件箱（受信箱） | 跨项目汇总 TAKT 等待你做出的所有决定（见下文）。 |
| 总览（全体） | director（状态、每个 manager 及其工作状态、委派和通知；见下文），以及所有使用 TAKT 的 bb 项目，按需要处理的程度排序。 |
| 任务（タスク） | 任务列表和详情：步骤、报告、日志、运行中步骤的实时进度、token 和费用、失败原因。与 `takt list` 相同的按状态操作：停止、标记为失败、从指定步骤重新入队、追加指示、编辑待执行的指示、diff、试合并、从 root 合并、pull、合并、创建 PR、删除；在 bb 线程（Claude Code、Codex、Pi 或 TAKT）中打开任务的 worktree。可指定工作流、worktree、PR、分支和 issue 的新任务。`takt run` / `takt watch` 运行器。运行前优化（见下文）。 |
| Manager（マネージャー） | 负责此仓库的 manager（它自己的，或某个工作区的）。“与 manager 对话”（マネージャーと話す）会打开该 manager 唯一的 TAKT Manager 线程。目标：创建、详情（任务、diff、历史、工作日志、问题）、完成、合并 PR、重新打开；提案；在 bb 终端中运行 manager daemon 和 `takt manager` / `takt director` 的 TUI；带 PR 选择器的 PR 流程（`takt merge`、`takt caccia`）。 |
| 工作流（ワークフロー） | 工作流的说明和步骤结构；校验、查看、提示词预览、复制以便自定义；facet；repertoire 包。“用此工作流创建任务”（このワークフローでタスクを作る）会打开新任务表单。创建（作成）：描述想要的工作流，TAKT 的 Workflow Maker 会在 `.takt/make/` 中起草、评审并修正（在后台运行，或在终端中运行 `takt make`）；查看其步骤和评审结果，预览将新增、覆盖（保留为 `.bak`）或遮蔽下层的文件后，安装到 `.takt/` 或 `~/.takt/`；也可从 `takt workflow init` 模板开始。 |
| 清理（お掃除） | 在选定范围内列出 TAKT 自己留下的东西及其大小，一个按钮即可清除选中的项（见下文）。 |
| 设置（設定） | TAKT 更新和托管 SDK、`runtime.yaml` 的 profile 和分配、`config.yaml`。 |

侧边栏入口的徽标：有待决定的事项时显示数量（1 小时后变黄，1 天后或有失败时变红）；否则显示自上次查看以来的失败；再否则在有工作运行时显示“工作中”（作業中）。完成的任务会通过 bb 的通知告知。

徽标（入口和线程行上的）在变化发生后立即更新，而不是等下一次轮询：来自 bb 的操作（回答、决定、启动）、被监视项目的 `.takt` 下的变化，或任务结束，都会让服务器丢弃缓存的收件箱和工作状态，并通知打开的窗口重新获取。你在收件箱中决定的项目会在撤销等待期结束前就从计数中移除。轮询（窗口可见时每 20–30 秒一次，回到窗口时也会）只补充没有事件通知的内容，例如 director 自身的状态。

链接：`…/takt/inbox`、`…/takt/all`、`…/takt/<projectId>/<tab>`（`tasks`、`manager`、`workflows`、`sweep`、`settings`）；页面会记住上次的视图。重新加载时视图会继续显示上次的内容（切换标签页时不会每次都显示“加载中”）。

- “用 AI 修复”（AIで直す）：出现在页面显示的问题的右侧。对象包括：更新后失败或警告的检查、PATH 上其他版本的 takt / takt-mcp / takt-acp、TAKT 无法使用的托管 SDK、TAKT 拒绝的 config.yaml / runtime.yaml、失败的任务、收件箱中的失败、TAKT 无法读取的 manager。它会用项目的默认代理在项目中打开一个普通的 bb 线程（按 TAKT 非工作流代理的解析方式读取 runtime.yaml 的 `provider.defaults`：pi → Pi，codex → Codex，claude → Claude Code，其他 → TAKT 聊天），在 bb 的代理支持时一并传入模型和 effort，并附上页面掌握的问题信息。代理在执行难以撤销的操作前会先询问。
- 整理（片付け；任务标签页，或 总览 → 某个项目）：按状态（失败、超出上限、PR 失败、完成）和时间挑选旧任务，确认选中的内容后，可以归档（只在列表中隐藏；TAKT 仍保留；“显示已归档”（アーカイブ済みを表示）可恢复显示），或用 TAKT 自身的清理功能删除（`takt_cleanup_tasks`：任务及其 worktree 克隆和分支）。运行中的任务永远不会被选中。总览中的项目也可以用同样的方式归档（隐藏）。归档信息保存在插件的存储中。
- 附件（添付；随指示一起发送的图片和视频）：“追加指示后重新运行”（追加指示をつけて再実行）、“重新入队”（再投入）的备注、对运行中任务的 `/tell`，以及在收件箱中书写的回答，都可以附加图片、视频和 PDF（“＋”按钮、粘贴或拖放；每个最多 1 GB）。每个文件会立即分块上传到代理工作的位置：任务的克隆（没有则为检出目录；回答则为其项目的检出目录）下的 `.takt/bb-attachments/<日期>/`，并排除在 git 之外（若 `.takt` 尚未被忽略，则写入 `.git/info/exclude`）。发送时会在文本中附上这些文件的绝对路径列表，因为 TAKT 的工作流步骤按路径读取任务图片；对于视频，会提示代理在无法直接观看时用 ffmpeg 截取画面。旧附件可以通过清理删除。
- 清理（お掃除 标签页）：列出 TAKT 自己留下的东西及其大小，用一个按钮（“全部清理”（まとめて片付ける），需确认）删除选中的项。只列出 TAKT 创建的东西；代理或用户放在 `.takt` 或临时目录中的文件，即使在那里也不会列出。范围（範囲）：始终包括本项目；“本机共享的 TAKT 内容”（このマシンの TAKT 共通のもの）会加入整台机器的部分；“最后修改早于 N 天”（最後の更新が N 日より前；默认 7；留空或 0 表示只要超过各类别的安全期即可）。范围按查看者记住。按住 Shift 点击某行的复选框，可以切换它与上一次点击的行之间的所有行。
  - 本项目：`tasks.yaml` 中没有任何任务指向的 `.takt/runs`；任务残留（没有任务指向的 `.takt/tasks/<dir>`、已不存在的克隆的 `clone-meta` 和 `worktree-sessions`、`.takt/bb-attachments/<日期>`）；已完成任务或不属于任何任务的克隆（仅当没有改动且其 HEAD 包含在检出目录的分支中时才选中；失败任务的克隆只列出、不选中）；带有 TAKT 命名格式（`takt/<时间>-<slug>`、`takt/<issue>/<slug>`）、且没有任务和未完成目标使用的本地分支（仅当已合并到 `origin/HEAD` 或其提交已在远程时才选中）；`.takt/.runtime/npm`（缓存；只列出、不选中，任务运行时不可删除）。
  - 本机（选中时）：由 TAKT 自身代码命名的临时目录（`$TMPDIR`、`/tmp`）——名称为带有 TAKT 字样的 `mkdtemp` 前缀（从已安装 TAKT 的 `dist/` 中查找；若检出目录就是 TAKT 本身，也会从其源码和测试中查找）加上恰好 6 个随机字符；以及超过 6 小时的 TAKT daemon 空 socket 目录（`/tmp/takt-<uid>-<hash>`）；`~/.takt/<provider>/` 下 `sdk` 已不再指向的 provider SDK 版本（在切换之前启动的 TAKT 进程仍在运行时不选中）。

  永远不会触碰：待执行或运行中任务的克隆、运行记录和分支；未完成目标的分支；检出目录的 git worktree；任何被进程打开或正在其中工作的内容（`lsof`）；最近 1 小时内写入的内容；以及 `.takt`、克隆目录、（本机范围时）临时目录和 TAKT 配置目录之外的任何内容。删除前会用相同范围重新扫描，只删除那次扫描仍能找到的内容。不会触碰远程分支。
- PR 流程：打开的 PR 列表会把你的 PR 和 CodeRabbit 评论过的 PR 排在前面（推荐（おすすめ），预先选中），PR 编号输入框会提示打开的 PR。

## 收件箱（受信箱 标签页）

跨项目和机器，逐张卡片显示 TAKT 等待人来决定的所有事项：来自 director 或 manager 的目标提案、转给人的问题，以及运行前优化的建议。每张卡片都带有一个建议——manager 自己的（问题的 `recommendation`）、AI 准备的，或审查给出的——因此大多数决定只需按一个键或滑动一次。

| 按键 | 滑动 | 作用 |
|---|---|---|
| E / → / Enter | 向右 | 接受建议（回答 / 登记 / 应用 / 已完成） |
| A / ← | 向左 | 稍后（移到最后） |
| X | | 拒绝（撤回 / 保持原样 / 做不到） |
| 1–9 | | 用该选项回答 |
| T | | 书写回答 |
| Z | | 撤销 |

- 每个决定在发送前等待 5 秒（Z / “撤销”（取り消す））；离开页面时会发送正在等待的内容。
- TAKT 有意转给人的问题——权限、不可逆操作、约定变更、只有人才知道的事实或只有人能做的任务——以及置信度低的 AI 推测，需要按两次。
- 没有建议的问题，会用 TAKT 对话模式的 provider 生成一个（每个仓库调用一次，只读工具；可按查看者关闭）。结果缓存在插件的数据目录（`inbox/`）中，失败结果也会缓存。
- 提案从 TAKT 保存的对话中读取（无需 daemon），并像 TUI 一样通过 daemon IPC 做出决定；回答通过 takt-mcp 发送；审查通过其自身的操作处理。入口徽标显示等待中的数量。
- 列表（一覧）以列表形式显示相同的决定。
- 通知（お知らせ）：你不在时发生的事——结束的任务（完成、失败、超出上限、PR 失败）、director 或 manager 主动写给你的内容（由事件而不是由你开始的回合），以及 director 的通知。只包括插件首次建立收件箱之后发生的事；关闭的通知会保持关闭（保留 30 天，插件存储 `inbox:since` / `inbox:dismissed`）。按 E 或“已确认”（確認した）关闭；按 O 或“打开”（開く）打开对应的线程或页面。
- 媒体：问题或选项中的图片（png、jpg、gif、webp、svg）、视频（mp4、webm、mov）和 HTML 预览的路径与 URL 会显示在卡片上——适用于“哪个 UI 更好？”“这个行为没问题吗？”之类的设计确认。当选项指向媒体时（正文中写有“方案 A: design/a.png”，或选项中含有路径），会变成带“选这个”（これにする）的对比卡片。点击可放大预览（Esc 关闭）；其他 URL 会变成链接。本地文件只读取仓库内部或其旁边 TAKT 的克隆（`takt-worktrees/`）中的文件，每张卡片最多 12 个（图片 8 MB，SVG 和 HTML 2 MB，视频 20 MB）；HTML 在沙箱框架中运行。

## Director（在总览标签页中）

TAKT 的 director 属于一台机器的 daemon——一个 director 统领所有仓库的 manager——因此它位于总览标签页，而不是某个项目中。项目分布在多台机器上时，由该标签页选择机器。等待你回答的问题在收件箱标签页中回答（director 区域有链接）；每个 manager 都会显示其工作状态。

- director 和 manager 能否在配置的 provider 上运行，以及所需的 provider 是否已安装：缺少的每一个都有安装按钮（以任务形式运行 `takt install <sdk>` 并显示输出），与 设置 → 更新 → 托管 SDK 中相同。
- director 从 TAKT 自己的目录解析其 provider，因此 `~/.takt/.takt/runtime.yaml`（`~/.takt` 的项目层，拥有自己的 `provider.defaults`）可以单独设置 director 的 provider、模型以及 `effort` 等选项，而 manager 继续使用 `~/.takt/runtime.yaml` 和各自仓库的设置。页面从该层显示 director，从全局文件显示 manager。
- director 和 manager 的 effort：各自旁边的选择器（聊天中的 Effort 选项也可以）。它会写入带有该角色 provider、模型和该 effort 的 runtime profile（`~/.takt/.takt/runtime.yaml` 中的 `podium-director`、`~/.takt/runtime.yaml` 中的 `podium-manager`），并让 assistant 代理（`provider.targets.internal_agents.assistant`）指向它；“恢复默认”会删除它并恢复之前的指向。TAKT 没有 manager 专用的位置，所以 manager 的 effort 就是 assistant 的：`takt` 对话模式，以及在 `~/.takt/.takt/runtime.yaml` 中没有自己设置的 director 也会使用它。写入前会用 TAKT 的 schema 校验，并保留 `runtime.yaml.bak.<时间>`；已打开的聊天从下一条消息开始生效。
- 跨仓库的所有等待人来回答的问题，可在这里（或收件箱标签页）回答；新的问题会通过 bb 的通知告知。
- director 知道的 manager、它们的目标（来源、由谁回答问题）、到每个项目的链接、准备 / 移除 manager、把目标的问题交给 director 或收回——按 TAKT 的要求，以请求的形式发送给 director。
- director 对 manager 的委派及其通知。
- “与 director 对话”打开本机唯一的 TAKT Director 线程；“与 manager 对话”打开某个仓库唯一的 TAKT Manager 线程。线程存在期间会被重复使用（`agent_chat`；已删除或已归档的线程会被替换）。

运行中任务的实时输出：当页面上的 `takt run` 或 `takt watch` 正在执行它时，取自页面的运行器日志（TAKT 只在步骤结束时才写入该步骤的输出文件）；否则取自步骤输出文件。

## 运行前优化（実行前の最適化，advisor）

人写的任务常常很笼统（“弄得好一点”“测试”）。在 `takt run` 之前，任务标签页会提供 manager 对待执行队列的审查：

- **优化**（最適化する）审查所有由人编写的待执行任务（目标、合并、PR 审查和 caccia 任务保持不变）。开启 **入队即优化**（積んだら最適化；默认开启，按查看者）时，从表单入队的任务会立即被审查；审查进行中入队的任务会在下一轮审查。
- 当有未审查的任务或未应用的建议时，`takt run` / `takt watch` 会先询问：优化 / 直接运行（このまま実行） / 取消（やめる）。
- 每个任务：推荐的工作流及理由、顾虑（含糊、重叠、冲突）、混有相互独立的成果时的拆分建议，以及改写为 TAKT 任务指令的指示。可以应用改写和/或工作流（也可先编辑）、拆分为新任务（删除原任务），或保持原样。对整个队列：备注和推荐顺序，用“按此顺序”（この順にする）应用。
- 在你应用之前不会有任何改变。改动通过 TAKT 自身的任务存储（其锁和 schema）进行；已经开始的任务会被拒绝。

工作原理：项目所在机器上的一个分离任务运行已安装 TAKT 的函数（`features/advisor/worker.ts`）。调用一次 TAKT 对话模式的 provider（`initializeSession("interactive")`、`callAIWithRetry`、只读工具），结合 manager 的工作流候选（`resolveManagerWorkflowSelection`）审查队列；然后针对推荐的工作流，用 TAKT 的 `/go` 摘要提示词（`buildSummaryPrompt`）改写需要改写的任务。结果保存在插件的数据目录（`advisor/<project>/`）中，你的决定单独保存；审查后发生变化的任务会再次显示为未审查。

## 其他电脑（Peers）

用 [Peers](https://github.com/eiei114/bb-peers) 插件把这个 bb 和其他电脑上的 bb 连起来后，TAKT Podium 也会显示那些电脑的 TAKT：项目列表以“名称 · 电脑名”列出已连接电脑的项目，这些项目的每个标签页（任务、运行、管理器、工作流、清理、设置）都读取并操作那台电脑上的 TAKT。收件箱、总览和徽标会加上各台电脑的部分，Director 的选择中每台电脑各有一项。聊天（TAKT、管理器、Director、「AIで直す」）在那台电脑上作为线程开始，在这里作为 Peers 线程打开。

- 那台电脑也需要安装 TAKT Podium；没有安装的电脑不会显示。那边是旧版本也可以（它返回自己的项目）。
- 调用经过 Peers（`peer_plugin_rpc`），本机的机器凭据由 Peers 保管，TAKT Podium 只指定电脑和方法。只显示那台电脑自己的检出，不显示加入它的 bb 的其他机器上的项目。
- 那边的变化不会推送过来：显示其他电脑的项目时，每隔几秒重新读取。
- 在这里打开收件箱，可能会像在那边打开一样，为没有推荐的问题启动 AI 推荐（收件箱上的复选框）。
- 只有当那台电脑也作为机器加入了这个 bb 时，TUI（管理器标签页）才能在 bb 的终端中打开。
- 没有 Peers，或没有连接任何电脑时，一切照旧。

## 结构

根目录文件汇集各功能模块；每个功能位于 `features/<area>/`（写法参见 `lib/contract-kit.ts`）：

| 路径 | 运行位置 | 作用 |
|---|---|---|
| `app.tsx` | bb 应用 | TAKT Podium 页面：项目切换和标签页 |
| `server.ts`、`contract.ts`、`host.ts` | bb 服务器 / 共享 / 项目所在机器 | 核心 RPC（项目、对 takt-mcp 的 `takt_call`、`.takt` 监视、`open_chat`）以及合并后的契约 |
| `lib/host-lib.ts` | 项目所在机器 | takt-mcp 客户端池、一次性命令、分离任务、加载 TAKT 内部实现 |
| `lib/server-api.ts`、`lib/ui.tsx` | bb 服务器 / bb 应用 | 项目解析；共享 UI 组件 |
| `lib/remote.ts`、`lib/remote-rpc.ts` | bb 服务器 | 经 Peers 的其他电脑的 TAKT：其项目、对其的调用，以及收件箱、总览和徽标中它的部分 |
| `lib/takt-icon.tsx`、`assets/icon.svg` | bb 应用 / manifest | 插件图标 |
| `features/tasks/` | 三处 | 任务操作；`bridge.ts` 在短生命周期的子进程中运行 TAKT 内部实现 |
| `features/live/` | 三处 | 实时进度、用量、通知、徽标、总览 |
| `features/manager/` | 三处 | 目标、daemon、终端中的 TUI、PR 流程 |
| `features/workflows/` | 三处 | 工作流浏览、检查、eject、facet、repertoire；创建工作流（`maker-worker.ts` 中的 Workflow Maker 任务、安装、`takt workflow init`） |
| `features/settings/` | 三处 | `runtime.yaml`、`config.yaml`、Pi 的模型和扩展 |
| `features/update/` | 三处 | TAKT 更新、回滚、托管 SDK |
| `features/onboarding/` | 三处 | 入门：项目所在机器上 TAKT 的状态、无需终端的首次设置、项目的 `.takt/` |
| `features/advisor/` | 三处 | 运行前优化：审查任务、应用 / 拆分 / 重排；把任务交给 director |
| `features/inbox/` | 三处 | 收件箱标签页：收集决定、建议任务（`worker.ts`）、卡片堆 |
| `features/sweep/` | 三处 | 清理标签页：在范围内扫描 TAKT 留下的东西并删除选中的项 |
| `features/attach/`、`lib/attach-ui.tsx` | 三处 | 随指示发送的图片和视频：分块上传到任务的克隆、附件按钮和列表 |
| `lib/role-effort.mjs` | 项目所在机器 | 把 director 和 manager 的 effort 写入 `runtime.yaml`（页面和聊天） |
| `features/director/` | 三处 | 总览标签页中的 director、工作状态和自动整理（`work.ts`）、徽标（`work-ui.tsx`）、唯一的聊天线程；`bridge.ts` 在子进程中读取 TAKT 的 director 状态 |
| `bin/takt-conversation-acp-bb*`、`bin/takt-director-acp-bb`、`bin/takt-manager-acp-bb` | 项目所在机器 | TAKT Director / Manager 聊天 |
| `bin/takt-acp-bb*` | 项目所在机器 | 作为 bb 聊天代理的 TAKT（见下文） |

长时间运行的命令（`takt run`、`takt merge`、npm 安装等）以分离方式启动，因此 host worker 空闲退出后它们仍会继续运行；它们的 pid 和日志保存在插件的数据目录中。

## 从源码构建

```sh
npm install
bb plugin build
bb plugin install .   # 原地注册此目录
bb plugin reload takt-podium # 每次重新构建后执行
```

## 作为 bb 聊天代理的 TAKT

`bin/takt-acp-bb` 运行**已安装** TAKT 的 ACP 核心，并补充 TUI 提供且 bb 能显示的功能。

- 斜杠命令：`/go /accept /replay /cancel /tell /tasks /workflow /interaction /model /effort /provider /requeue /retry /issue`。
- 会话选项：交互模式（assistant / grill-me）、工作流，以及 `/go` 的行为（入队 / 立即运行）。对话的模型和 effort 会显示在 bb 的模型和思考等级选择器中。更改设置会像 TUI 一样重建 TAKT 的对话并保留对话记录。
- 图片：粘贴的图片保存在项目的 `.takt/tmp/images/` 下（与 TAKT 的 TUI 相同），并以 `[Image #n]` 发送给 provider。由对话创建的任务，无论入队还是直接运行，都会带上这些图片。
- 恢复：每个聊天在每个回合后保存到 `~/.bb-plugin-takt/chat-sessions/`（可用 `BB_PLUGIN_TAKT_HOME` 修改）。bb 或代理重启后，对话会带着历史、设置和图片继续。60 天未使用的记录会连同图片一起删除。
- 进度：直接运行时会显示每个步骤、其工具调用和思考过程，bb 的计划视图会列出工作流的步骤。
- 不使用 bb 的 MCP 服务器：TAKT 会把会话的 MCP 服务器交给每个工作流步骤，而当某步骤的 provider 无法使用它们时会停止运行（Pi 无法使用）。
- 会去掉 bb 的 `<system_instructions>` 块，以便识别斜杠命令。
- `/tell`、`/requeue` 和 `/retry` 在 TAKT 中通过终端提示提问。`bin/takt-acp-bb-hooks.mjs` 在加载时替换 TAKT 的 4 个模块（选择、确认、TTY 检测），使这些问题以表单形式出现在 bb 中。
- 标准输出只传输协议消息；其他内容都输出到标准错误。

它依赖 TAKT 的内部实现（`dist/` 下的模块路径和函数名）。如果 TAKT 更新后其中某项发生变化，受影响的命令会回答不可用；如果连核心都无法加载，包装器会退回到只移除了 MCP 服务器的普通 `takt-acp`。`takt-acp-bb --self-check` 输出 JSON `{ok, taktRoot, taktVersion, core, shims, commands, features, errors}`，核心可加载时以 0 退出；更新面板会在更新后运行它。

```sh
ln -sfn "$PWD/bin/takt-acp-bb" ~/.local/bin/takt-acp-bb
bb plugin config provider-acp set customAgents \
  '[{"id":"takt","displayName":"TAKT","command":"takt-acp-bb"}]'
```

环境变量：

- `TAKT_ROOT` — TAKT 包目录。设置为存在的目录时，插件和包装脚本会优先使用；未设置时从 PATH 上的 `takt` / `takt-acp` 查找（Windows 上还包括 npm 全局布局和 mise shim）。TAKT 自身的依赖按 Node 的方式查找，因此 mise（aube / pnpm 形式）安装的 TAKT 和 npm 安装的一样可用。请指向 TAKT daemon 所运行的那个安装：换成另一个安装（即使版本相同），manager 或 director 对话会因“Resident daemon version/CLI path mismatch”而被拒绝。
- `TAKT_ACP_COMMAND` — 回退时使用的命令（默认：`takt-acp`）。
- `TAKT_ACP_BB_TRACE` — 追加写入客户端消息的文件，用于调试。
- `BB_PLUGIN_TAKT_HOME` — 聊天会话的保存位置（默认 `~/.bb-plugin-takt`）。

请在**项目的检出目录**中运行 TAKT 线程，而不是 bb 的 worktree：TAKT 会在运行的位置写入 `.takt/tasks.yaml`，而 TAKT Podium 页面读取的是检出目录。页面上的“与 TAKT 对话”（TAKT と話す）按钮就是这样打开的；TAKT 会为它执行的每个任务自行创建 worktree。

## 作为 bb 聊天代理的 TAKT Director / TAKT Manager

`bin/takt-director-acp-bb` 和 `bin/takt-manager-acp-bb` 以与 `takt director` / `takt manager` 相同的方式（使用已安装 TAKT 的 `ConversationIpcClient`），把 bb 线程连接到 TAKT daemon 的 director 对话，或线程所在仓库的 manager 对话。TUI、Slack 和 bb 共享同一个对话；daemon 会在需要时启动。

- 一条消息就是一个回合；流式文本显示为思考，工具显示为工具调用，回合结束时显示回复。
- 目标提案以表单形式提供（登记 / 撤回提案 / 稍后），转给人的问题以回答表单形式提供。可用 `/proposal`、`/questions`、`/status`、`/stop`，manager 聊天中还可用 `/manager`。
- TAKT 自身的命令按 `takt manager` 的补全提供，并原样发送给 TAKT：`/clear`（清空对话），manager 聊天中还有 `/make-goal` 和 `/verify`（仅限形式规约模式）。`/go` 和 `/tell` 属于 TAKT 聊天，不属于这两个对话。
- TAKT 的 manager 按仓库或按工作区划分（多个仓库——可请 manager 接手另一个仓库）。对话属于 manager，而不属于 bb 线程所在的位置：manager 聊天默认与线程检出目录的 manager 对话（像 `takt manager` 一样进行注册）。可以通过输入框下方的 manager 选择器（マネージャー ▾；bb 会在下一条消息时应用）或 `/manager` 切换；在仓库之外时会询问要与哪个对话。线程会把自己重命名为正在对话的 manager（仅当标题仍为“TAKT Manager…”时），使用其环境中的 `BB_CLI` / `BB_THREAD_ID`。
- 打开某个 manager（总览、项目的 Manager 标签页、收件箱条目）会打开该 manager 的线程——无论其仓库在哪里，每个 manager 只有一个（根据其状态文件已切换到其他 manager 的线程不会被重复使用）；已归档的线程在打开时会恢复。
- 每个对话的工作状态：工作中（作業中；一个回合，或 `.takt/tasks.yaml` 中某个目标的任务正在运行或等待运行——同时显示任务及其工作流）、等你处理（あなた待ち；一个问题、一个目标提案或一个待合并的目标 PR；1 小时后变黄，1 天后变红）、失败（失敗；目标最近的任务失败，红色）、完成（完了；线程开始后登记的目标都已完成）。工作运行时会一直显示旋转图标，在“等你处理”或“失败”旁边也会显示。它会显示在 bb 的线程行上（在 bb 的线程列表中开启 Organize → Rows → Metadata）、总览标签页的每个 manager 上，以及 TAKT Podium 的侧边栏入口上。收件箱卡片用相同颜色显示经过的时间（“3 天前”）。
- 名称：manager 线程起始名称为“<manager> · マネージャー”，在你的第一个请求之后以及目标登记时，会用 bb 的标题生成功能重新命名（例如“takt · 创建将 Pi SDK 更新到 1.7.0 的 PR”）——除非你手动改过名称。director 的唯一线程名为“TAKT ディレクター”，并保持不变。
- 自动整理：每个聊天会把它对话的对象写入 `~/.bb-plugin-takt/chat-threads/<thread>.json`；插件服务器每分钟检查一次，在工作完成时，或在没有打开任何内容、闲置达到 `autoArchiveMinutes`（默认 30）时归档聊天线程。被整理的线程会在该对话等你处理、失败或再次开始工作时恢复；打开该对话也会恢复。工作运行或等你处理时永远不会整理。`/keep` 可保留线程；在 `conversation-agents.json` 中设置 `"autoArchive": false` 可关闭自动整理。
- 两种聊天都在第一条消息时连接，而不是在 bb 打开会话时（bb 会为探测 provider 而打开会话）。
- Provider：TAKT 只在 Claude 或 OpenCode 上运行 director（工具白名单严格），在 Claude、Codex 或 OpenCode 上运行 manager（结构化输出、stdio MCP）；两者默认都使用 `runtime.yaml` 中对话模式（assistant）的 provider。聊天的 provider 选择器（プロバイダ）可在每次连接时覆盖它（类似 `takt manager --provider`），保存在 `~/.bb-plugin-takt/conversation-agents.json` 中。bb 把该选择器显示为线程的模型；`agent_chat` 会把保存的选择作为新线程的模型传入，这样 bb 不会套用较早记住的模型。
- TAKT 只在安装了托管 SDK 时运行 provider（`takt install claude-sdk` / `codex` / `opencode`，位于 `~/.takt/<sdk>/` 下）。选择器会标出未安装的项（未導入）。当消息无法发送时——provider 无法承担该角色、缺少 SDK，或需要指定模型——聊天会改为用表单询问：使用哪个 provider（附安装状态和大小）、是否安装（`takt install <sdk>` 在聊天中作为工具调用运行并显示输出；停止即可取消），以及 OpenCode 的模型。然后再发送。登录 provider 需另行进行。
- 所选 provider 与 `runtime.yaml` 中的相同时不会作为覆盖发送，因此其模型和选项（effort）仍然生效。
- 覆盖 provider 时不再使用 `runtime.yaml` 的模型；Claude 和 Codex 会使用各自的默认模型，OpenCode 需要 `provider/model`（示例见 `opencode models`）。`/model` 显示或更改所选 provider 的模型（`/model opencode/big-pickle`、`/model default`），保存为 `conversation-agents.json` 中的 `models`；director 页面发出的请求也会使用它。
- 对于从列表中选择模型的客户端（T3 Code），在代理的环境中设置 `BB_PLUGIN_TAKT_MODEL_CATALOG=1`：provider 选择会变成一个“模型”选项，依次列出 `runtime.yaml` 的设置，以及该角色可用的每个 provider 的默认模型和实际模型（Claude Code 的别名 `opus` / `sonnet` / `haiku`、Codex 的 `~/.codex/models_cache.json`、`opencode models`），格式为 `<provider>:<model>`。选择后会像 provider 选择和 `/model` 一样设置 provider 和模型。会话的模型状态附带每个模型的 effort（Codex 会缩小到模型列出的那些），客户端可以按模型显示正确的 effort 列表。bb 仍使用 provider 选择。
- `--self-check` 输出 `{ok, mode, taktRoot, taktVersion, errors}`；更新面板会在 TAKT 更新后运行它。

```sh
ln -sfn "$PWD/bin/takt-director-acp-bb" ~/.local/bin/takt-director-acp-bb
ln -sfn "$PWD/bin/takt-manager-acp-bb" ~/.local/bin/takt-manager-acp-bb
bb plugin config provider-acp set customAgents '[{"id":"takt","displayName":"TAKT","command":"takt-acp-bb"},{"id":"takt-director","displayName":"TAKT Director","command":"takt-director-acp-bb"},{"id":"takt-manager","displayName":"TAKT Manager","command":"takt-manager-acp-bb"}]'
```

## 设置标签页

一个带搜索框的页面：更新（更新）/ Profile（プロファイル）/ 分配（割り当て）/ config.yaml / runtime.yaml，对象为 `~/.takt/` 下的全局文件或项目的 `.takt/`（全局 / 本项目（全体 / このプロジェクト）切换；项目优先；同名 profile 会整体替换全局的 profile）。搜索（`/` 聚焦，Esc 清除）会把页面缩小到匹配的部分、profile 和 config.yaml 字段（键、标签或说明）；下方的标签可以跳转到对应部分并显示匹配数量。

- config.yaml 还包含 manager / director 的 Slack 设置（频道和允许的用户 ID；token 保留在 daemon 的环境中）。
- 更新：已安装和最新的 TAKT、PATH 上的其他安装、带 BREAKING 条目的更新日志（涉及你的配置时会标出）、以任务形式进行的更新和回滚（安装 prefix 的 npm，然后 `takt update`，然后包括 `takt-acp-bb --self-check` 在内的检查），以及托管 SDK 的状态和安装 / 更新。
- 每次保存前都会先用已安装 TAKT 自身的 schema 检查（`RuntimeProviderFileSchema`、`GlobalConfigSchema` / `ProjectConfigSchema`）；被拒绝的文件不会写入。之前的文件会保留为 `<file>.bak.<timestamp>`。编辑通过 YAML 文档进行，因此注释和表单未编辑的部分都会保留。
- 模型候选：Pi 来自 `pi --list-models`；Codex 和 Claude 来自 bb 的 provider 目录。TAKT 的 Pi 不会获取 Pi 的在线模型目录，因此 Pi 只在线上得知的模型还需要写入 `~/.pi/agent/models.json`。
- Pi 扩展推荐：你的 Pi 设置中的包（TAKT 不读取它们）、与本项目技术栈匹配的 npm `pi-package` 包，以及下载量最多的包。只会把通用技术词（react、rust、roblox 等）作为搜索词发送到 npm 注册表；不会发送项目名称和路径。

## 许可证

MIT。TAKT 是其作者的独立项目，同样采用 MIT 许可证。
