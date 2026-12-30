# Ola Pet 技术规范

[README.md](README.md) 定义产品行为；本文件只记录实现边界和不能从界面推断的工程约束。macOS 与 Windows 共用主干代码；Windows 当前为便携测试版，平台差异集中在系统集成与打包处。

## 架构与代码入口

| 层 | 技术与职责 | 入口 |
| --- | --- | --- |
| Main | Electron 42、TypeScript 6；窗口、监控、持久化、分享与受限 IPC | `apps/desktop/electron-main/main.ts` |
| 窗口几何 | 纯函数计算桌宠、面板与分享窗位置；Main 负责选择屏幕和操作窗口 | `apps/desktop/electron-main/window-geometry.ts` |
| Codex 适配 | 只读本地会话事件，输出状态与 token 元数据 | `apps/desktop/electron-main/codex-monitor.ts` |
| 账号用量 | Windows 和 macOS 查询 Codex 官方累计和年度明细 | `apps/desktop/electron-main/account-usage.ts` |
| 本地数据 | Node `node:sqlite`；checkpoint、统计、个人资料与成长 | `apps/desktop/electron-main/store.ts`、`growth.ts` |
| 用户媒体 | 名字与头像、分享图捕获和校验 | `apps/desktop/electron-main/profile.ts`、`share-card.ts` |
| Preload | `contextBridge` 最小白名单，校验 IPC 输入 | `apps/desktop/preload/preload.ts` |
| Renderer | 原生 HTML/CSS/JS；透明 PNG 逐帧桌宠、面板和分享预览 | `apps/desktop/renderer/` |

桌宠 Renderer 的 `pet.js` 只协调动作状态、渲染和指针交互；`pet-assets.js` 校验并预载 V1 PNG，`pet-timeline.js` 只计算帧时序。两个模块由 `pet.html` 在 `pet.js` 前同步加载，不修改素材或状态优先级。

领域类型以 [domain.ts](apps/desktop/electron-main/domain.ts) 为准；数据库结构以 `AppStore.installSchema()` 为准；状态动作配置以 [codex_status_presentations.json](apps/desktop/renderer/config/codex_status_presentations.json) 为准。不另维护会漂移的类型、SQL 和 IPC 清单副本。Renderer 不直接访问 Node、Shell、文件系统或 Codex 原始数据。

## Codex 账号用量

- 打开面板、重新检测或生成分享时，Main 通过本机 `codex app-server` 的标准输入输出调用 [`account/usage/read`](https://learn.chatgpt.com/docs/app-server)。每次启动短时进程，沿用 Codex 的登录状态联网查询。两端都可用 `OLA_CODEX_CLI` 指定可信的 CLI 绝对路径，Windows 使用 `codex.exe`。禁止在本地日志轮询中启动查询。进程检测排除 Ola 的直接子进程。
- 面板、每日分享、年度证书与称号的累计值取 `summary.lifetimeTokens`。年度用量按官方 `dailyUsageBuckets[].startDate` 的原始日历日期筛选当年且不晚于生成日的记录，取最大入选日期为截止日。日期不做时区转换。没有当年明细、无效日期、重复日期或数值溢出时年度返回空值。累计和年度分别校验，零是有效值。缺失时不以本机记录或上次查询结果补齐。
- 账号查询超时 20 秒，标准输出上限 1 MiB。隐藏面板或取消预览后释放对应查询，过期结果不得覆盖新查询。账号用量不写入 SQLite，不参与本机经验、任务计数和离线修复。只向界面传递显示所需的数字、来源、查询状态和日期。

## Codex 监控

- `CodexMonitor` 在应用就绪后只实例化一次，自动读取 `~/.codex/sessions/` 和 `~/.codex/archived_sessions/`。历史候选保留 12 个文件，另保留最近 120 秒有写入、上次扫描后有改动、仍活跃或等待重试的会话。首次各读末尾最多 16 MiB，后续增量分块读取到最后一条完整记录。每 2 秒轮询，文件清单每 30 秒刷新，进程检测缓存 5 秒。面板重新检测会等待当前轮询结束并强制刷新。
- 异步读取 JSONL，每批最多 64 行，超过时间预算时让出主线程。解析异常行单独跳过，尾部未换行记录在下轮重新读取。批内写库失败全部回滚，成功后才推进读取位置。单文件失败不阻断其他会话。
- 原始事件行可能含工作内容，只在 Main 内存中短暂处理。适配器提取会话 ID、时间、生命周期、工具调用和可靠 token 数字后丢弃原始行；不得把提示词、回复、代码、文件内容或终端输出写入数据库、日志、IPC 或分享图。不能对外宣称“从未读取工作内容”。
- 连接状态仅有 `not_running`、`connection_failed`、`connected`，在面板分别显示“未检测到 Codex”“读取失败”“监控中”。前两者的任务态用 `idle` 占位，不能当作可靠快照；错误自动重试，不影响桌宠自然动作。
- 对每个活动会话维护最新状态，按 `waiting > failed > completed > working > thinking > idle` 聚合。`approval` 和 `input` 只作为内部等待原因，对外统一 `waiting`。只使用当前文件清单里的会话；归档文件可短暂贡献完成/失败，不得持续贡献等待/工作/思考。
- 工具调用映射 `working`，模型推理映射 `thinking`；等待调用在收到结果、任务结束或保护超时后解除。完成/失败是短暂事件态，展示后重新聚合。
- 完成事件优先按会话和任务 ID 去重。完成行缺失 ID 时取当前活动任务，再回退到事件时间。对缺失 ID 的事件额外保留时间摘要，防止重读尾部时缺少开始行而重复累计。每个去重后的 `completed` 只给其发生的本地日期增加一次完成数，`failed` 不计。Token 检查点和完成事件去重依据持久化，文件读取位置只在进程内维护。重连和重启不得重复累计。
- 不用 OCR、屏幕截图、UI 自动操作、终端文字或工作内容推断状态。未来可替换为可靠的 Codex 本地结构化接口，但公开领域模型与隐私边界不变。

## 动作资源与交互

- 唯一运行资源为 [giant_panda/v1](apps/desktop/renderer/assets/characters/giant_panda/v1/)：10 个动作、233 张动作帧；`action_manifest.json` 定义时序、锚点、碰撞框、镜像与效果，`asset-lock.json` 固定 V1.0.11 的 SHA-256。`walk` 另有 60 帧粉尘效果。
- 每帧是完整的 256 × 256 RGBA PNG（`frame_%03d.png`），透明区使用真实 Alpha。禁止裁切回贴、局部拼接、白底抠图、光圈、碎片与异常触边；不依赖 Blender、Live2D、Spine 或实时 3D。角色外观按[视觉规范](docs/design/CHARACTER_VISUAL_SPEC.md)验收。
- `typing` 的确认源为 `art_sources/giant_panda/status_actions_v1/typing/studies/complete-scene-loop-v1/production-candidate-v1/`；`white_flag` 为 `art_sources/giant_panda/status_actions_v1/white_flag/studies/complete-scene-loop-v2/production-candidate-v2/`。各目录保留 `source_rgba/`、`frames_256_alpha/`、`manifest.json` 和 `qa/`。这些制作文件不进入运行时。
- 新动作或优化先在冻结目录外验收；确认后只同步该动作，重建资源锁。冻结前运行 `npm run audit:v1-actions` 和 `npm run verify:frozen-actions`，在白、深、棋盘格及高饱和背景和实际 128 CSS px 尺寸检查整段动画；不得因优化一个动作覆盖其他动作。
- 任务动作只读取状态配置；`pick_up`、`edge_peek` 不分配任务状态，`reminder` 仅用于首次安装或空闲面板返回。优先级为开发者测试 > 用户拖拽/拎起 > 持续探边 > 任务状态 > 问候 > 空闲眨眼；交互期间只保留最新待播状态，不为任务状态创建文字层。
- 拎起阈值 120ms；`pick_up` 帧 0–9 为拎起、10–37 为按住循环、38–43 为落下。松键须先切到落下段，不等待移动 IPC；`lostpointercapture` 或主键状态异常也必须结束按住，避免永久悬空。
- 拖到距左右工作区边缘 18px 内即磁吸。`free → edge_preview → edge_mode` 期间冻结停靠坐标、忽略排队中的普通拖拽位移，松键只确认边缘模式不重播入口。首次手势不能撤回；第二次按住并向内拖出超过 28 CSS px 才恢复拎起。探头/隐藏可见宽度分别为 152/44 CSS px，左右共用完整帧并由 Manifest 镜像。

## 面板、头像与分享

- 桌宠窗口 180 × 180 CSS px；面板透明视口 360 × 194px、白色内板 303 × 177px，留出左右越框空间。每日分享窗口目标为 780 × 560，年度总结窗口目标为 420 × 600，导出像素与窗口尺寸独立。窗口位置必须按当前屏幕工作区约束，不能被 Dock/任务栏或屏幕边缘裁切。
- 面板本身显示准确连接/任务状态、资料、等级、今日/累计 token 和今日完成次数。头像默认来自 V1 `lie_down/frame_006.png` 的派生图；导入只接受 PNG/JPEG/WebP，原文件不超过 10 MiB，Main 校验签名并解码，中心裁成 512 × 512 RGBA PNG 存于本地 `userData/profile/avatar.png`。数据库不保存原图片绝对路径。
- 主人称呼与昵称在面板原位编辑，最多 4 个字符，不能为空；失焦或 Enter 保存，Escape 撤销。状态刷新不得覆盖未保存输入。合法名字必须完整显示。
- 左侧竹子、右侧书案熊猫位于内板外的透明视口里，不得被裁切。竹叶轻风周期约 6.4 秒，书案写字约 5.6 秒；书案静止，熊猫持续执笔，`Ola` 墨字朝向熊猫并落在竹简上。窗口不可见或系统请求减少动态效果时降低/停止动画。
- 每日分享合成带竹子和书案熊猫的 1536 × 1024 PNG，兼容旧面板截图尺寸。年度总结使用 1080 × 1440 竖版证书。两端的年度任务完成数按本机 `daily_usage` 汇总当前自然年至生成日的记录。称号按 Codex 账号累计 Token 判定。跨日自动刷新面板。每日图先等待名字校验和保存，数据、图上日期与默认文件名共用生成时的快照。年度窗口跟随打开它的熊猫或托盘。预览、复制与保存均在本机完成，Main 校验 PNG 尺寸和大小。两种预览共用紧凑顶栏，分别采用横向与竖向窗口。
- token 缺失返回 `null` 并显示“暂不可用”，不得估算或冒充 0。

## 本地数据与成长

- 数据库路径为 `app.getPath("userData")/ola-pet.sqlite`。表为 `profile`、`codex_checkpoints`、`processed_events`、`completion_receipts`、`processed_interactions`、`daily_usage`、`progress`、`app_metadata`；禁止加入聊天、账号、提醒、皮肤或权益数据。事件和交互明细保留 7 天，按批清理。完成事件过期时保留去重键的 SHA-256 摘要，避免旧会话重读再次入账。
- macOS 和 Windows 共用实时统计逻辑。每个会话的首条读数只建立基线，后续只计相对检查点的正增量。忽略早于检查点的快照和同一时刻重复或更低的读数。时间更新后若读数降低，更新基线但不扣除已计用量。按事件发生时的本地自然日归档。
- 显式 `--repair-token-usage` 模式持有单实例锁，暂停常规启动，流式读取活动及归档目录中全部 `.jsonl`、`.jsonl.zst` 用量快照，按当前系统时区重建。仅在这次离线扫描中，首条按可核实的本轮用量入账，明确归零或累计等于本轮用量才认定为重置，其余回退保留原检查点。按 `forked_from_id` 与父日志的连续数字字段识别复制前缀。核验单帧 Zstd 数据的结束块、可选长度及校验和，检查旧用量日期覆盖和会话起始证据，核对所有原检查点的会话、时间及累计值，再用 SQLite 备份并检查完整性。单事务改写日账、累计量、检查点和可区分来源的 Token 经验，保留先前独立的经验余额及无法区分来源的旧版日经验。读取或校验失败不得写入，事务失败整体回滚。资料、交互和任务完成记录不参与重建。
- 登录、交互和 token 经验规则版本为 3：每日登录 500；有效交互每次 50、最多 10 次；当天每完整 100M token 获 100、最多 10 档；每日合计最多 2,000。一次连续手势只计一次，token 不足一档不跨日结转。规则升级不追溯补发旧日经验。
- 等级曲线版本为 2。`requiredXp(L) = 500 + 100L`；`levelStartXp(L) = 500L + 50L(L−1)`；升级剩余经验结转。徽章由等级派生：`suns = floor(L/36)`、`moons = floor((L mod 36)/6)`、`stars = L mod 6`，Lv.0–4 另有一个灰色空星；不单独入库。
- checkpoint、每日用量、去重记录和累计经验须在同一事务内原子更新。SQLite 写入失败全部回滚；重连、重启和跨日后不得重复发奖。等级不解锁任何资源。

## 安全、验证与发布

- 所有 BrowserWindow 使用 `nodeIntegration: false`、`contextIsolation: true`、`sandbox: true`、`webSecurity: true` 及 CSP。Preload 只暴露必要命令，Main 校验动作 ID、坐标、名字和图片；拒绝任意频道 IPC、任意文件路径及默认不需要的系统权限。
- 不读取屏幕、键盘输入或用户剪贴板；仅在用户点击“复制图片”后写入分享 PNG。用户资料和 Codex 工作内容不得进入遥测或远程日志；本产品不提供项目自有服务端。发布包不得包含个人数据库、缓存、截图、录屏或开发机绝对路径。资源授权边界见[资源与许可](docs/licenses/ASSETS_AND_LICENSES.md)。
- 性能目标：冷启动不超过 3 秒，空闲 CPU 低于 3%，常驻内存低于 250 MB。窗口隐藏时暂停不必要的动画；Codex 轮询不得阻塞 Main Process，资源或监控异常不得导致桌宠崩溃。
- 日常开发运行 `npm run dev`；发布回归运行 `npm run test:release`，该命令覆盖构建、类型、store、用户媒体、监控、面板、窗口几何、桌宠资源/交互、动作、App 壳与资源检查。单独可运行 `npm run test:main-media`、`npm run test:monitor`、`npm run test:store`、`npm run test:panel-ui`、`npm run test:window-geometry`、`npm run test:pet-assets`、`npm run test:pet-interactions`、`npm run test:pet-edge-preview`、`npm run test:status-actions`、`npm run verify:frozen-actions`。
- `npm run package:mac` 生成 macOS 测试包；`npm run package:win` 生成当前架构的 Windows 便携目录。两个目标独立覆盖输出，不清空整个 release 目录；白名单只包含运行代码、角色资源、平台图标和许可，不包含个人数据及开发截图。Windows ICO 直接封装已批准的 256px PNG，不修改冻结帧。
- macOS 桌宠窗口接收非活动时的首次点击，拖动跨越不同缩放的屏幕时沿用逻辑坐标。锁屏、睡眠、移除显示器、隐藏或开启穿透时，主进程通知桌宠取消对应序号的按压，取消不计交互经验。恢复显示时按探边阶段重新停靠，保留首次磁吸前的恢复位置。开发版与打包版分别运行 `npm run test:release:mac` 和 `npm run test:package:mac`，见 [macOS 说明](README_MACOS.md)。
- Windows 用 PNG 创建托盘图标，隐藏并限时执行进程检查，支持 `CODEX_HOME`。Windows 的 [输入保护](apps/desktop/electron-main/windows-pet-press.ts) 通过 Koffi 调用 Win32，按光标距离调整穿透并检查本应用的鼠标捕获，详见 [Windows 说明](README_WINDOWS.md)。同一用户数据目录仅允许运行一个实例，再次启动显示已有桌宠。屏幕工作区/缩放变化或恢复运行后重新约束窗口位置，探边时保持对应边缘；唤醒时重新检测 Codex。
- Windows 自动回归运行 `npm run test:release:win`；可用 `node scripts/test-windows.mjs "release/Ola Pet-win32-x64/Ola Pet.exe"` 测试独立程序。冒烟测试使用临时用户目录和空的 Codex 目录，不更改真实资料；截图写入被 Git 忽略的 `diagnostics/windows` 和 `diagnostics/panel`。用 `node scripts/test-panel-ui.mjs "release/Ola Pet-win32-x64/Ola Pet.exe"` 检查打包后的两种分享图。自动测试的屏幕变化和 resume 事件为模拟，实机拔插、休眠、无 Node.js 环境及不同缩放的人工验收仍需单独完成。
- Windows 便携包与 macOS 开发版从同一版本标签构建。Windows 测试包发布前完成实机多屏、拖拽和隐私回归，以及许可审查、校验和与版本说明。macOS 通过源码提供，公开分发二进制前另行完成 Developer ID 签名、公证与分发测试。
- 需求只改 README；本文件只记工程约束，视觉身份只改角色视觉规范。新决策更新对应的唯一文档，不新建过程日志或重复规范。
