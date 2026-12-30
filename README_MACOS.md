# Ola Pet · macOS

macOS Apple Silicon 版通过源码提供，面向开发者本机构建。当前流程没有 Developer ID 签名和 Apple 公证。

[项目首页](README.md) · [Windows 便携版](README_WINDOWS.md) · [使用与数据](#使用与数据)

## 快速开始

在本地解压源码，或者克隆仓库后进入项目根目录。两种系统共用源码，依赖和应用需在各自系统上构建。首次启动后可以双击熊猫查看统计面板，用菜单栏的「Ola宠」恢复显示或退出。

## 开发与本机构建

在 Apple Silicon Mac 上使用原生 arm64 的 Node.js 24。打包图标使用 macOS 的 `sips` 和 `iconutil`，完整回归还需要 Python 3 和 Pillow。

```bash
npm ci
npm run dev
```

按下方[回归测试](#回归测试)验证交互和分享。退出开发实例后再测试打包版。

```bash
npm run test:release:mac
npm run package:mac
npm run test:package:mac
open "release/Ola Pet-darwin-arm64/Ola Pet.app"
```

## 回归测试

`npm run test:release:mac` 覆盖通用回归、[账号用量测试](scripts/test-account-usage.mjs)和 [Mac 桌面测试](scripts/test-macos.mjs)。单独检查菜单栏、单实例、资料重启保留和拖拽中断时，运行 `npm run test:mac`。检查左右探边、隐藏再显示和二次拖出时，运行 `npm run test:pet-edge-preview`。

`npm run test:package:mac` 先用[打包校验脚本](scripts/verify-macos-package.mjs)比对 arm64 架构、应用与 Electron 版本、图标、许可、编译产物与运行资源，再对打包的可执行文件运行桌面、面板分享及探边测试。修改源码后先重新打包。

[面板与分享测试](scripts/test-panel-ui.mjs)也可用 `npm run test:panel-ui` 单独运行。自动测试使用临时用户目录和独立的 `CODEX_HOME`，分享测试写入跨年样例，截图保存在 Git 忽略的 `diagnostics/panel/`。复制和保存会模拟系统剪贴板与文件选择框，检查两份 PNG 数据是否一致。

- 面板打开的每日分享窗口目标为 780 × 560，导出 1536 × 1024 PNG。连续生成两次应更换寄语。
- 熊猫右键打开的年度总结窗口目标为 420 × 600，导出 1080 × 1440 PNG。检查年度与累计统计、称号和六档规则。窗口受工作区约束，图片像素保持不变。
- 自动测试调用原生菜单回调，模拟锁屏、睡眠、唤醒和拔屏事件，并在同一工作区模拟 2× 和 1× 屏幕双向拖动。探边测试另行输出本机实际经过的屏幕接缝数量。单屏显示 `0 display join(s)`，仍需接上外接屏验收跨屏拖动。
- 实机另测从其他应用直接按住或双击熊猫、菜单栏入口、全屏空间内的右键菜单、真实休眠唤醒、系统剪贴板粘贴与保存对话框。隐藏统计面板后，将熊猫从 Retina 屏拖到不同缩放的外接屏，从熊猫右键打开年度总结应留在熊猫所在屏幕。
- 用深浅两种桌面背景检查静止和眨眼动作的耳朵与脚底。可对照[深色底](docs/design/windows-idle-edge-dark.png)、[浅色底](docs/design/windows-idle-edge-light.png)和[四帧耳缘](docs/design/windows-idle-edge-four-frames.png)。参考图来自 Windows，Mac 默认使用原始动作帧。

## 使用与数据

双击熊猫开关统计面板，使用菜单栏的「Ola宠」恢复显示、关闭点击穿透或退出。资料和本机统计保存在 `~/Library/Application Support/Ola Pet`。

macOS 和 Windows 的面板、每日分享与年度总结都从 Codex 当前登录账号的个人资料读取累计 Token，称号按该累计值评定。年度 Token 汇总当年 1 月 1 日至生成日范围内的官方每日明细。图中标注明细截止日，证书颁发日期仍为生成日。今日 Token、任务完成数和经验取自本机，可能包含这台 Mac 上其他账号的活动。

打开面板、点击重新检测或生成分享时，Ola 通过本机 Codex 的 [App Server](https://learn.chatgpt.com/docs/app-server) 联网查询。切换账号后可点击重新检测。账号用量仅在内存中用于显示，Ola 不保存登录凭证。未登录、查询超时、仅使用 API Key 或 CLI 不支持该接口时，账号用量显示为不可用。缺少年度明细时仍可单独显示账号累计。两端都不会用本机记录补齐缺失的账号用量。

Ola 默认使用 `~/.codex`。若 Codex 使用自定义目录，启动 Ola 时请设置相同的 `CODEX_HOME`。Ola 会查找 ChatGPT、Codex 应用内置的 CLI 和常见安装路径。其他安装位置可通过 `OLA_CODEX_CLI` 指定可信的 `codex` 可执行文件绝对路径。

## 修复旧版 Token 统计

若升级前的本机记录因重读历史而虚高，请先退出 Ola Pet，在项目根目录运行一次。该操作仅修复本机统计与成长经验，不改变官方累计用量或年度 Token。正常启动不会重复扫描归档。

```bash
"release/Ola Pet-darwin-arm64/Ola Pet.app/Contents/MacOS/Ola Pet" --repair-token-usage
open "release/Ola Pet-darwin-arm64/Ola Pet.app" --args --open-panel
```

本机日志计数与 Windows 一致，每个会话首条只建立基线。手动修复使用当前 `CODEX_HOME` 下现存的完整会话和归档，按当前系统时区重新划分日期。重建时会补计可以核实的首轮用量，并比对父会话以排除分叉复制的记录。因此修复后的历史值可能与只开启实时监控得到的数值不同。终端会输出修复前后的累计值和备份路径。

如果原有用量日期找不到对应的日志、旧会话缺少可验证的开头或检查点、压缩帧不完整、备份失败，修复会中止并保留原统计。缺少记录时，先核对 `CODEX_HOME`、系统时区和归档是否齐全。通过校验仍无法证明每一条历史事件都完整，建议保留备份供核对。修复和日常使用不能同时运行。

完成次数沿用原记录，等级按修正后的经验计算。需要回退时，退出桌宠，将当前数据库及同名的 `-wal`、`-shm` 文件移到其他目录，再把备份复制为原位置的 `ola-pet.sqlite`。

[返回主 README](README.md)
