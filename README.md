# Ola Pet

**陪你写代码的桌面小熊猫。** Codex 忙着执行任务时，Ola 就敲键盘。等你确认时，它会来回踱步。双击熊猫，看看当前任务、今日用量和账号累计 Token。

<p align="center">
  <a href="docs/design/ola-pet.mp4?raw=true"><img src="docs/design/ola-pet-preview.webp" width="756" alt="播放《Ola 的一天》短片。Ola 在竹林里挥手、敲键盘，最后在月光下打盹。"></a>
</p>
<p align="center">
  <a href="docs/design/ola-pet.mp4?raw=true"><strong>▶ 观看《Ola 的一天》</strong></a> · 24 秒 · 原声 MP4
</p>

<p align="center">
  <a href="https://github.com/padlock7493-sudo/Ola-Pet-OpenSource/releases/download/v0.1.0/Ola-Pet-0.1.0-windows-x64-portable.zip"><strong>⬇ 下载 Windows 免安装版</strong></a>　·　<a href="README_MACOS.md#开发与本机构建"><strong>macOS 本地构建指南</strong></a>
</p>

| 平台 | 如何开始 |
| --- | --- |
| [Windows x64](README_WINDOWS.md) | 下载上方的便携 ZIP，完整解压后双击 `Ola Pet.exe`。无需安装 Node.js。当前为未签名测试版。 |
| [macOS · Apple Silicon](README_MACOS.md) | [下载源码](https://github.com/padlock7493-sudo/Ola-Pet-OpenSource/archive/refs/tags/v0.1.0.zip)，按指南在本机构建。当前未做 Developer ID 签名或 Apple 公证。 |

[查看 v0.1.0 发布说明](https://github.com/padlock7493-sudo/Ola-Pet-OpenSource/releases/tag/v0.1.0) · [下载 Windows SHA-256 校验文件](https://github.com/padlock7493-sudo/Ola-Pet-OpenSource/releases/download/v0.1.0/Ola-Pet-0.1.0-windows-x64-portable.zip.sha256)

**Code → Download ZIP** 下载的是源码。Windows 用户想直接使用，请选上方的免安装版。

**试试这三个动作**

- **按住再拖动**，把熊猫挪到另一块屏幕，或放在桌面外缘让它探头。
- **双击再点分享**，生成一张带有头像、等级和用量的今日分享图。
- **右键选择「年度总结」**，查看年度用量、任务次数和称号。纪念卡由 Ola Pet 生成，仅供个人分享。

[任务动作](#状态与动作) · [用量来源](#token-与成长) · [隐私与许可](#隐私与许可) · [技术说明](TECHNICAL_PLAN.md)

## 工作方式

- Ola 根据本机 Codex 会话判断状态，无需注册 Ola 账号。头像、昵称、等级和本机统计不会在设备之间同步。
- 默认安静。桌宠窗口不显示状态文字、气泡或常驻操作说明。可在面板查看具体状态。
- Ola 通过本机 Codex 联网查询账号用量。Ola 不保存登录凭证，也不上传会话内容、桌宠资料或分享图片。

## 状态与动作

<p align="center">
  <img alt="Ola 挥手" width="132" src="apps/desktop/renderer/assets/characters/giant_panda/v1/actions/reminder/frame_002.png">
  <img alt="Ola 敲键盘" width="132" src="apps/desktop/renderer/assets/characters/giant_panda/v1/actions/typing/frame_008.png">
  <img alt="Ola 趴下休息" width="132" src="apps/desktop/renderer/assets/characters/giant_panda/v1/actions/lie_down/frame_014.png">
</p>

启动后自动监控，无“启动监控”按钮。面板的连接状态为“未检测到 Codex”“读取失败”“监控中”。“重新检测”只执行一次即时检查，不创建第二个监控实例。连接状态不直接分配任务动作。未检测到 Codex 时进入安静休息循环，读取失败时保持平静与眨眼。

| 任务状态 | 含义 | 熊猫动作 |
| --- | --- | --- |
| `idle` | 没有运行中的会话 | `idle` 平静，`blink` 每 10–20 秒自然出现 |
| `thinking` | 分析或生成回复 | `roll` 打滚，结束后停 3–5 秒再按需重复 |
| `working` | 调用工具、执行命令或改文件 | `typing` 敲键盘循环 |
| `waiting` | 等待用户批准或回答 | `walk` 溜达，结束后停 4–7 秒再按需重复 |
| `completed` | 会话成功完成 | `lie_down` 趴下并保持 |
| `failed` | 会话执行失败 | `white_flag` 举白旗并保持 |

多会话只展示最高优先级：`waiting > failed > completed > working > thinking > idle`。同一完成事件只计一次“今日完成”。失败不计。重连或重启不得重复计数或累计 token。

十个 V1 动作还包括仅由用户触发的 `pick_up`、`edge_peek`，以及首次安装启动或空闲时关闭面板后的单次问候 `reminder`。普通再次启动不问候。有非空闲任务时跳过问候，不补播。长时间 `idle`（60 秒）和 Codex 未启动时，熊猫会按平静/眨眼 → 溜达 → 打滚 → 趴下小睡 → 起身的顺序循环。清醒阶段约 35–45 秒，活动之间休息 7–11 秒，小睡 18–26 秒。动作完整播放，状态变化或拖拽可立即打断休息。

## 桌宠交互

- 透明无边框桌宠窗口为 180 × 180 CSS px，默认在主屏幕右下角。可拖动、置顶、点击穿透、显示/隐藏，不能被拖到无法找回的位置。双击熊猫切换统计面板。
- 左键按住约 120ms 进入拎起，拖动时跟随指针。松开立即落下。按住循环有轻微变速挣扎、眨眼和四肢摆动。
- 拎起拖到左右边缘立即磁吸并探头，不等松键。当前手势不能撤回。松键后保持边缘模式。要退出，需再次按住熊猫并向内拖出超过 28 CSS px。悬停时保持探头，离开后低频缩回/再探头。左右共用完整原画及镜像。
- 用户交互优先于状态动作。松手或落地后恢复正在进行的工作、思考或等待，跳过已经播过的完成和失败动作。
- 普通右键菜单提供年度总结、显示/隐藏、置顶、点击穿透和退出。动作与六态测试入口仅通过开发者参数启用。

## 统计面板

- 横向紧凑面板跟随熊猫所在屏幕，双击熊猫开关。不另设编辑和关闭按钮。顶部有头像、可直接修改的主人称呼与宠物昵称、等级进度、星/月/太阳徽章和分享图标。
- 主人称呼、宠物昵称默认分别为“主人”“Ola”，去首尾空格后不能为空，最多 4 个字符。合法输入必须完整显示。头像默认使用趴下小熊猫，也可导入本地 PNG/JPEG/WebP。
- 中部单行显示连接状态灯、Codex 状态、任务状态与刷新图标。下方显示今日 token、累计 token 和今日完成次数。token 不可靠时显示“暂不可用”，不能冒充 0。连接状态不能只靠颜色表达。
- 黑白为主、竹绿点缀。竹子从左下方越框，右下方是坐在传统书案后持续写“Ola”的小熊猫。不使用七日大图表。
- 面板分享在独立窗口预览「今日分享图」。竹影叠页卡片展示当日状态、等级和统计，每次生成从 31 条寄语中随机选择一句，避免同一会话内连续重复。分享前校验并保存称呼，复制和保存使用同一张 1536 × 1024 PNG，文件名与图片日期一致。
- 右键「年度总结」生成 1080 × 1440 的黑金个人纪念证书，可复制或保存 PNG。证书展示主人称呼、年度和累计 Token、本机年度任务完成数、称号与生成日期。称号按累计 Token 评定，阈值为 1,000 万「进阶用户」、1 亿「常驻伙伴」、10 亿「资深用户」、30 亿「深度玩家」、100 亿「百亿同行者」，低于 1,000 万为「新晋搭档」。

## Token 与成长

- **账号累计**来自 Codex 当前登录账号的个人资料。Windows 和 macOS 的面板、每日分享、年度总结和称号都用这个值。
- **账号年度 Token** 仅汇总当年 1 月 1 日至生成日的官方每日明细。证书标注最后一条明细的日期，官方数据可能延迟。累计和年度可分别显示，缺失的数字显示为不可用，不用本机记录补齐。
- 两端的今日 Token、任务完成数和成长经验都来自本机。共用同一个 Codex 目录的多个账号可能一起计入本机记录。每个会话的首条累计值只用作起点，之后按正增量入账，按本地自然日归档。

如果早期版本重复累计了 Token，可退出桌宠后用 `--repair-token-usage` 重建本机统计。修复会读取本机现存的普通和压缩日志，在资料目录的 `Backups` 下保存数据库副本，再一并更新本机每日和累计 Token、可核实的经验及等级。账号官方用量、资料、任务完成数和无法拆分的旧版经验保持原样。未找到旧检查点或压缩包损坏时中止。见 [Windows 修复步骤](README_WINDOWS.md#修复旧版-token-统计)和 [macOS 修复步骤](README_MACOS.md#修复旧版-token-统计)。

| 每日来源 | 经验 |
| --- | ---: |
| 当日首次启动或跨日后继续运行 | 500 |
| 有效交互 | 每次 50，最多 10 次（500） |
| 当日 token 每首次达到完整 100M 档位 | 每档 100，最多 10 档（1,000） |

每日经验上限为 2,000，与升级所需经验无关。初始为 Lv.0。从 Lv.L 升到 Lv.L+1 需要 `500 + 100 × L` 经验，超出部分结转。每 6 级折算 1 个月亮，每 6 个月亮折算 1 个太阳。Lv.0–4 显示一个灰色空星提示下一目标，已获得星/月/太阳高亮显示。等级只记录历程，不解锁功能或奖励。

## 隐私与许可

Ola 会把 Codex 本地 JSONL 的原始事件行**短暂读入主进程内存**，其中可能包含提示词、回复、代码或终端输出。应用仅提取会话状态、时间和 token 元数据，不将原始行或工作内容写入数据库、日志、IPC、面板或分享图片，也不上传。头像和名字仅由用户主动提供并保存在本机。

生成的分享图可能包含头像、称呼和用量。发送图片或反馈问题前请检查预览，避免公开个人信息。Ola Pet 是独立开发的桌宠项目。

源代码与文档采用 Apache 2.0，原创视觉资源采用 CC BY 4.0。《Ola 的一天》沿用 Ola Pet 的原创动作帧，配乐由 Sound 生成。详见 [资源与许可](docs/licenses/ASSETS_AND_LICENSES.md)。

## 发布前验收

1. 十个冻结动作、拖拽/拎起/探边及六态映射在实机播放无视觉回退。普通菜单不暴露测试入口。
2. 三种连接状态、多会话优先级、重连去重、完成计数和 token/经验跨日计算正确。
3. 面板编辑、头像、状态和等级正常。每日分享与年度总结均可预览、复制和保存。切换 Codex 账号后重新检测并生成新图，核对账号累计、年度明细截止日与称号。离线时确认本机统计仍可用。
4. 数据库、日志、IPC、分享图和发布包不含 Codex 工作内容或个人调试数据。
5. Windows 便携包与 macOS 开发版分别通过对应平台的验收。公开分发 macOS 二进制前另行完成签名与公证。

## 开发和发布

Windows 与 macOS 共用 `main`。发布时从同一版本的源码分别构建，Windows 提供便携 ZIP 和 SHA-256 校验文件，macOS 用户在本机构建。请以本仓库 Releases 页实际提供的文件为准。

动作资源 V1.0.11 已冻结。运行时只加载 [giant_panda/v1](apps/desktop/renderer/assets/characters/giant_panda/v1/) 中的 256 × 256 RGBA PNG、Action Manifest 和 SHA-256 资源锁。不得用 Blender/实时 3D 重建或覆盖已确认帧。细节见 [技术规范](TECHNICAL_PLAN.md) 与 [角色视觉规范](docs/design/CHARACTER_VISUAL_SPEC.md)。

许可原文保存在 [LICENSE](LICENSE)、[NOTICE](NOTICE) 和 [Lucide 许可](docs/licenses/LUCIDE_LICENSE.txt)。
