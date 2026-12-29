---
description: "在 Web 右侧栏打开、恢复和控制交互式 shell 标签页。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-sidebar-terminal

[English](README.md) | 中文

## 概述

从右侧栏开始页选择已安装的 shell，在 Session 当前工作目录运行命令。在标签页上重命名终端，并在刷新页面后恢复保留的进程。可在输出中查找文字，并打开输出里的网址和文件路径。折叠侧栏让命令继续运行，关闭终端标签页则请求结束进程。Tab 补全使用 shell 的配置。命令使用执行环境中系统用户的权限，独立于 Agent 权限；详见[用户终端执行](../../api/terminal-controller/README.zh.md#use-this-package)。

## 目录

- [使用此包](#use-this-package)
- [了解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用此包

终端页签标题复用共享的 16px Regular 终端提示符图标。

命令 `terminal.new` 在焦点停靠分栏创建独立终端，替换开始页并保留已有内容页。从聊天区或浮动内容页触发时，使用活动停靠分栏。开始页卡片右侧对齐显示当前有效快捷键的无背景文字，不额外弹出重复提示。Windows 和 macOS Web 使用[快捷键服务的平台默认值](../shortcuts/README.zh.md)；Linux Web 默认不绑定此命令。

展开右侧栏，点击**新建终端**即可直接打开上次选择且仍可用的 shell。标题旁的独立箭头展开已安装 shell 菜单；选择后立即记住该项并打开终端。菜单展开时才查询 shell，不分配终端进程；查询失败可在菜单内重试。通过**新标签页**回到开始页并打开更多终端。

双击终端标签标题可重命名。其他页面持有输入权时，点击 **接管输入** 使当前连接可写。暂时断线时保留屏幕并提供 **重新连接**，不展示传输内部错误。已退出的 shell 仍显示退出码并提供 **新建终端**，不会自动重启。已退出的终端仍计入 Session 配额；达到上限时请关闭不用的标签。

关闭或替换终端标签页会立即移除标签页，并在后台结束进程。清理失败没有通知或手动重试操作；已保存的未完成关闭请求会在 Client 插件启动时重试。折叠、切换标签页或 Session、浮动和全屏都保留进程。

刷新后，[侧栏恢复布局](../../client/ui-sidebar-right/README.zh.md#state)，各终端在原标签页中重连保存的 Host 身份。折叠和非当前标签不会产生重复的恢复标签，也不改变选中项。保存布局之外的 Host 终端不会自动打开，也没有 UI 恢复入口；它们仍由 controller 的无人持有空闲回收及 Session/Host 卸载清理管理。保存的进程已消失时，显示本地化的不可用提示和 **新建终端**。点击后在原位置用全新终端替换失效标签；恢复过程不会自动创建替代进程。

Agent 打开的终端会自动出现。Session 的标题栏显示期间，provider 监听该 Session 的终端，为本窗口尚未显示的每个运行中的 Agent 终端打开一个标签，折叠的侧栏会随之展开。标签与终端的关联会立即保存，即使标签从未挂载，刷新后也能重新连接。未显示的 Session 会在下次显示时补开标签。Agent 控制终端期间，标题显示 **Agent** 徽标。你在这类终端中第一次按键、粘贴、提交输入法、拖放，或进行被运行中程序接收的点击或触摸，即接管终端，**Agent** 徽标随之消失；滚动、焦点变化以及模拟器自动发出的其他终端协议应答不算接管。你接管的终端会在屏幕右上角显示 **交还给 Agent**，直到 Agent 不再使用这个终端。点击后输入交还给 Agent，徽标恢复；你再次输入会重新接管。如果前台是 shell 以外的程序，或者 Host 无法判断，会先弹出确认，说明 Agent 的输入将发给这个程序。终端在仍由 Agent 控制时离开 Session（Agent 关闭了它，或它所在的 Session 结束），本窗口会关闭它的标签，你交还的终端也一样；由你控制的终端保留标签。你在 Agent 终端里输入的命令也在它的沙箱中运行，因此在受限沙箱模式下启动的终端此后会显示 **沙箱** 徽标。鼠标悬停在受限终端的徽标上可看到其沙箱模式。

终端背景、默认文字、光标和选区跟随 DSH 主题，包括系统偏好和主题令牌覆盖。切换主题会保留运行中的 shell、输出和应用通过 OSC 设置的颜色。颜色重置命令恢复到当前 DSH 默认值。屏幕使用设置中的终端字号，并把设置中的终端字体排在内置等宽字体栈之前；修改任一项都会保留 shell 与输出，可见且可写的屏幕会按新的单元格尺寸重新适配 Host 网格。xterm 将文字对比度调整到 4.5:1；光标与所在单元格背景保持至少 3:1 的对比度，包括 Vim 配色方案。Linux 桌面端的“编辑 → 全选”直接选择聚焦终端的内容，不向 shell 发送 Ctrl+A。

命令 `terminal.find` 在终端屏幕右上角打开查找栏；显示 **交还给 Agent** 时，查找栏位于其下方。它在窗口任何位置都可用，作用于侧栏会操作的终端页面：获得焦点的页面，否则是屏幕上停靠区的活动页面。该页面不是屏幕上的终端，或有对话框打开时，命令不执行任何操作。默认快捷键在桌面端为 Primary+Shift+F，在 Windows 和 macOS Web 为 Primary+Alt+F；Linux Web 默认不绑定。Primary+F 留给代码查看器的固定查找，并且在 Windows 和 Linux 上属于 shell（Control-F 让光标前移一格）；在 Web 上，Primary+Shift+F 属于会话分叉。Windows 和 macOS 桌面端会在页面收到按键之前截获已绑定的按键，因此在那里 Primary+Shift+F 不会传到文本框、代码查看器或侧边浏览器。输入搜索词时即搜索输出和回滚历史，用主题的文档选区颜色高亮所有匹配项，为当前匹配项加轮廓，并显示其位置，例如“第 3 项，共 12 项”。Enter 和 Shift+Enter 跳到下一个和上一个匹配项。**Aa** 开关区分大小写。**.\*** 开关把搜索词当作 JavaScript 正则表达式，只在按 Enter 或步进按钮时运行；在此之前查找栏显示 **按 Enter 键搜索**，无法编译的表达式显示 **无结果**。Escape 或关闭按钮清除高亮，并把焦点还给终端。再次按快捷键会以上次的搜索词重新打开查找栏并显示匹配项；查找栏已打开时则选中搜索词。

输出中的网址和文件路径都是链接。按住 Control 单击打开；在 Apple 设备上按住 Command 单击，因为那里 Control 单击会打开右键菜单。普通单击仍用于放置光标和选择文字，鼠标悬停在链接上会提示所需的修饰键。`http` 或 `https` 网址在侧边浏览器中打开；未安装侧边浏览器时在新的浏览器标签页中打开。文件路径在侧边面板中打开并定位到其指明的行。可识别的路径包括 POSIX 绝对路径、Windows 盘符路径，以及至少含一个分隔符和文件扩展名的相对路径，后面可带 `:行`、`:行:列` 或 `(行,列)`；预览定位到行，忽略列。相对路径以终端启动时所在的目录为基准，位于 Session 的执行主机上。Session 未在此窗口中打开时，其执行主机未知，文件链接不会打开任何内容。链接从不读取磁盘，因此文件不存在时由预览报告。

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>实现细节</summary>

插件向右侧栏注册 `terminal` 类型及正文和标题 seat。开始页入口复用插件页面的蓝色终端图标，页签标题使用线条图标。无 React 依赖的终端模型属于 `api-terminal-controller`，通过框架 keyed hooks 暴露状态。`ui-primitives` 的 Menu 与 Button 提供 shell 选择和启动控件，支持键盘导航与选中标记。正文在 terminal 视图挂载时加载包内 `client.terminal.js` chunk，使 xterm.js 与 FitAddon 不进入启动 `client.js`；加载后由它们负责屏幕渲染和视口测量。正文在面板高度内为页签条下方预留 8px 间距。输入原样传到 PTY，包括 Tab 和控制字符。会进行合成的输入法在报告合成键之后才提交字符，即使模拟器自身的提交路径丢弃了该字符，它仍会送达 PTY；合成中的文本由模拟器处理。

Terminal chunk 还包含 xterm 的 search 和 web links 插件。查找栏让 search 插件为匹配项加装饰：填充色来自屏幕样式表的 `.xterm-find-result-decoration` 规则，当前匹配项的轮廓来自 `--dsw-alias-state-business-primary` 令牌，因为插件把装饰填充色解析为不透明的 `#RRGGBB` 颜色，无法跟随主题切换。只改选项时会先清除装饰再搜索，因为插件拿新选项与它刚保存的选项比较。正则表达式在每次编辑时都会清除装饰并等待 Enter，因为 `(a+)+$` 这类模式会指数级回溯：用真实插件测试时，一行 26 个 `a` 加 `!` 每次搜索约需 0.8 秒，每多两个字符耗时变为四倍。终端页面在屏幕上时，其屏幕通过注入的 `registerFind` 提供查找栏，以 Session 和页面为键；命令通过 `sidebarRight.commandTarget` 确定页面，没有页面时被阻止。Windows 和 macOS 桌面端的快捷键优先于区域，因此命令列出所有区域，并在每个区域都执行有用的操作。链接使用快捷键注册表所在平台的主修饰键。文件链接来自一个 link provider：它把折行拼回程序打印的整行，把每个字符映射回所在单元格，并通过标签页的 `openResource` 打开带有 Session 执行主机信息的 Session 文件地址；执行主机读取自其 `workingDirectoryHost` 投影。

终端 controller 独立保存每个全局唯一内容身份与 Host 的关联，并负责内容恢复；侧栏负责布局持久化。恢复视图不能分配替代进程。侧栏关闭 handler 通过[终端 controller](../../api/terminal-controller/README.zh.md#understand-the-implementation)安排清理并同步返回。浏览器组件清理和 tab 的 abort signal 只停止浏览器工作。

插件启动时，侧栏完整打开标签清单中的 terminal 条目会持有相匹配的已保存 Host 身份，包括非当前 Session。窗口持有关系独立于 React 挂载和屏幕订阅。删除最后一个匹配的 occurrence 会释放持有关系；折叠或切换视图不会释放。[终端控制器](../../api/terminal-controller/README.zh.md#use-this-package) 负责无人持有时的空闲回收和长命令保护。

</details>

<a id="further-exploration"></a>
## 延伸阅读

- [Subprocess](../../subprocess/subprocess/README.zh.md)
- [Right Sidebar](../../client/ui-sidebar-right/README.zh.md)

<a id="model-experience"></a>
## 模型体验

无；此包只处理用户交互式终端，不向模型请求添加内容。

#### KV 缓存影响

无；终端输出只在浏览器与 Host 之间传输。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- 默认 shell 或原生 PTY 可能启动失败。标签页显示错误，不启动其他 shell。
- 补全菜单和内联建议取决于 shell 配置，Web UI 不提供独立补全引擎。
- 应用的 OSC 颜色覆盖由已挂载的渲染器保留；新打开的渲染器无法从 Host 屏幕快照恢复这些颜色。
- 终端历史有上限。此功能本身不向 Agent 发送终端输出，不在单个标签页内拆分终端，也不在 Host 重启后恢复进程；Agent 只能通过终端工具包读取终端。
- Terminal chunk 加载失败后需要刷新页面，因为 React 会在页面生命周期内缓存被拒绝的 lazy import。
- 文件链接不识别含空格的路径、`~` 下的路径以及以分隔符结尾的路径。相对路径以终端启动时的目录为基准，因此执行 `cd` 之后可能指向其他文件。
- 文件链接从折行的第一行读起，在超过 2,048 个字符的那一行之后停止，因此更长的折行中位于此后的路径不会成为链接。
- 搜索最多高亮并计数 1,000 个匹配项；超过时计数显示 `1000+`。
- 会无限回溯的正则表达式在按 Enter 运行后仍会阻塞页面；高亮显示期间，插件会在新输出到达后再次运行它。关闭查找栏或编辑搜索词会停止这些运行。
- 在 Windows 和 macOS 桌面端，查找快捷键不会传到文本框、代码查看器或侧边浏览器页面，即使命令在那里不执行任何操作。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护说明</summary>

无。

</details>
