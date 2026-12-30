# Ola Pet · Windows 便携版

Ola 是一只会跟着 Codex 任务状态做动作的桌面熊猫。Windows x64 测试版自带运行环境，解压后可以直接使用，无需单独安装 Node.js。当前版本未签名。

[使用说明](#第一次使用) · [用量与隐私](#用量与隐私) · [常见问题](#常见问题) · [从源码开发](#从源码开发) · [macOS 版](README_MACOS.md)

## 第一次使用

1. [下载 Windows x64 免安装版 ZIP](https://github.com/padlock7493-sudo/Ola-Pet-OpenSource/releases/download/v0.1.0/Ola-Pet-0.1.0-windows-x64-portable.zip) 和 [SHA-256 校验文件](https://github.com/padlock7493-sudo/Ola-Pet-OpenSource/releases/download/v0.1.0/Ola-Pet-0.1.0-windows-x64-portable.zip.sha256)。[v0.1.0 发布页](https://github.com/padlock7493-sudo/Ola-Pet-OpenSource/releases/tag/v0.1.0) 也提供这两个文件。请保留默认文件名，方便核对。
2. 核对校验值后，右键 ZIP 选择「全部解压」。请保留整个 `Ola Pet-win32-x64` 文件夹，单独复制 EXE 会丢失运行文件。
3. 双击文件夹中的 `Ola Pet.exe`。熊猫首次出现在主屏右下角。打开 Codex 并开始任务，熊猫就会跟随任务状态切换动作。
4. 双击熊猫查看用量。想找回隐藏的熊猫或退出时，右键单击 Windows 通知区域里的熊猫图标。图标可能收在「显示隐藏的图标」中。

<details>
<summary>如何在 PowerShell 中核对 SHA-256</summary>

在 ZIP 与校验文件所在的目录打开 PowerShell。下面以 0.1.0 为例，其他版本请替换文件名。

```powershell
$zip = 'Ola-Pet-0.1.0-windows-x64-portable.zip'
$expected = ((Get-Content -LiteralPath "$zip.sha256" -Raw).Trim() -split '\s+')[0]
$actual = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash
if ($actual -ne $expected) { throw '校验不一致，请重新下载并核对文件来源。' }
'校验一致'
```

校验值可用于比对文件是否一致。请从可信的发布页获取程序和校验文件，遇到系统拦截时先核对来源。

</details>

## 怎么和 Ola 互动

| 想做什么 | 操作 |
| --- | --- |
| 查看任务和用量 | 双击熊猫。再次双击收起面板。可以在面板里改头像、主人称呼和熊猫昵称。 |
| 换个位置 | 按住左键约 120 毫秒再拖动。相邻屏幕可以从相接的位置跨过去。 |
| 从屏幕边缘拖回来 | 在桌面左右外缘松手后，重新按住熊猫向内拖出。 |
| 点击熊猫后面的窗口 | 右键开启「点击穿透」。要恢复交互，从托盘菜单关闭穿透。 |
| 发一张今天的记录 | 点击统计面板的分享按钮，预览、复制或保存 1536 × 1024 PNG。 |
| 查看年度总结和称号 | 右键熊猫或托盘图标，选择「年度总结」。问号可查看称号规则，导出为 1080 × 1440 PNG。 |

## 用量与隐私

| 面板或分享图中的数字 | 来源 |
| --- | --- |
| 账号累计、称号 | Codex 当前登录账号的个人资料。称号按账号累计 Token 评定。 |
| 账号年度 Token | 从当年 1 月 1 日至生成日的官方每日明细之和。明细可能延迟，图片会注明最后一条明细的日期。 |
| 本机今日 Token、任务完成次数、经验与等级 | 本机记录。共用同一 Codex 目录的多个账号，活动可能合并计入。 |

打开面板、点击「重新检测」或生成分享图时，Ola 通过本机 Codex 联网查询账号用量。切换账号后请点击「重新检测」，再生成新的分享图。账号累计与年度明细分别判断是否可用，查询失败时不会用本机累计或上个账号的数据填补。

Ola 在本机短暂读取 Codex 会话事件，以判断任务状态和统计用量。Ola 不保存登录凭证，不上传对话、代码、头像或分享图。账号用量只在内存中用于显示。**分享前请检查预览中的称呼、头像和用量**，图片由你手动发送。

| 本机位置 | 内容 |
| --- | --- |
| `%APPDATA%\Ola Pet` | 个人资料、头像、本机统计数据库与备份。便携版也会使用这个目录。 |
| `%APPDATA%\Ola Pet\input-recovery.log` | 鼠标恢复诊断。按需写入，使用 UTC 时间，约 64 KiB 后重新写入。 |
| `%USERPROFILE%\.codex` | 默认的 Codex 数据目录。Ola 使用其中的会话事件，不需要你复制认证文件。 |

## 常见问题

**看不到熊猫，或者拖不动**

先在托盘菜单恢复显示，关闭「点击穿透」。如果熊猫刚探出屏幕边缘，松开鼠标后再次按住并向内拖动。重复启动会唤回原来的桌宠。

**Codex 在运行，为什么账号累计显示暂不可用？**

任务状态来自本机，账号用量另需已登录且支持 `account/usage/read` 的 Codex。先检查登录与网络，再点击「重新检测」。仅使用 API Key、查询超时或接口缺少数据时，相关值可能不可用。已有累计值但缺少年度明细时，仍可显示累计值和称号。

**我把 Codex 装在了其他位置**

先从托盘退出 Ola。在便携版目录打开 PowerShell，只设置需要的变量，然后从同一窗口启动。请将下面的示例路径换成本机的可信路径。

```powershell
$env:CODEX_HOME = 'D:\Example\CodexData'
$env:OLA_CODEX_CLI = 'D:\Example\Codex\codex.exe'
Start-Process -FilePath '.\Ola Pet.exe'
```

`CODEX_HOME` 指向数据目录，`OLA_CODEX_CLI` 指向可执行文件。两者用途不同。默认的 Windows 查找逻辑不会自动使用 WSL 内部的会话目录。

**如何升级或移除？**

从托盘退出 Ola，备份 `%APPDATA%\Ola Pet`，再将新版完整解压到新目录。确认正常后可移除旧程序目录。移除程序目录会保留个人资料。若需降级，使用与旧版匹配的资料备份，以免旧事件重复计数。

## 修复旧版 Token 统计

仅在旧版本机记录因重复读取而虚高时使用。此操作会重建本机每日用量、累计值及可核实的经验，等级可能变化。它不会修复账号查询故障，也不改变官方用量、个人资料或任务完成数。

先退出 Ola，另行备份资料目录并确认 `CODEX_HOME` 正确。在便携版文件夹内运行以下命令，等待修复进程结束。

```powershell
$repair = Start-Process -FilePath '.\Ola Pet.exe' -ArgumentList '--repair-token-usage' -Wait -PassThru
if ($repair.ExitCode -ne 0) { throw '修复未完成，请检查会话目录和备份。' }
Start-Process -FilePath '.\Ola Pet.exe' -ArgumentList '--open-panel'
```

修复使用现存会话和压缩归档，写入前在资料目录的 `Backups` 下保存数据库副本。若缺少必要记录、归档损坏或备份失败，程序会中止。保留备份，核对数据后再继续使用。

## 从源码开发

使用 Windows x64、原生 x64 Node.js 24 和 npm。在项目根目录运行以下命令。首次准备 Electron 运行时可能需要联网。

```powershell
npm ci
npm run dev
```

退出开发实例后运行回归并打包。运行打包命令前请先退出从目标目录启动的旧版本，打包会替换该目录。

```powershell
npm run test:release:win
npm run package:win
```

输出目录为 `release\Ola Pet-win32-x64`。如需离线使用已校验的 Electron ZIP，可将 `ELECTRON_ZIP_DIR` 指向包含匹配版本和架构 ZIP 的目录。打包命令只生成程序目录。

### 制作和验收便携包

在项目根目录运行。下面的命令自动读取项目版本，遇到同名文件会停止。请先把旧包移到其他位置。

```powershell
$version = (Get-Content -LiteralPath .\package.json -Raw | ConvertFrom-Json).version
$zip = ".\release\Ola-Pet-$version-windows-x64-portable.zip"
if ((Test-Path -LiteralPath $zip) -or (Test-Path -LiteralPath "$zip.sha256")) { throw '目标文件已存在。' }
Compress-Archive -LiteralPath '.\release\Ola Pet-win32-x64' -DestinationPath $zip -ErrorAction Stop
$hash = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLowerInvariant()
"$hash  $(Split-Path -Leaf $zip)" | Set-Content -LiteralPath "$zip.sha256" -Encoding ascii
```

将 ZIP 解压到仓库外的新目录。在项目根目录运行以下测试，将示例路径替换为实际 EXE 路径。

```powershell
$exe = 'D:\OlaTest\Ola Pet-win32-x64\Ola Pet.exe'
node scripts/test-windows.mjs $exe
node scripts/test-panel-ui.mjs $exe
$env:OLA_PET_EXECUTABLE = $exe
try { node scripts/test-pet-edge-preview.mjs } finally { Remove-Item Env:OLA_PET_EXECUTABLE }
```

自动测试使用临时资料和模拟账号，诊断截图写入 `diagnostics/`。在 Git 工作区内，打包测试还会排查渲染和许可目录中的未跟踪文件。请勿将含有真实资料的截图覆盖到程序素材上。新增面板插画时需同步更新[打包清单](scripts/package-app.mjs)。

发布前请在实机检查托盘、双屏缩放、显示器拔插、蓝牙鼠标重连、休眠唤醒，以及未安装 Node.js 的环境。反馈问题时请提供 Windows 版本、屏幕缩放和复现步骤，遮住账号、路径、头像和用量。

### 许可文件

便携目录根部的 `LICENSE` 与 `LICENSES.chromium.html` 随 Electron 提供。Ola Pet 的 `LICENSE`、`NOTICE` 和 `docs/licenses/` 位于 `resources/app/`，Koffi 的许可位于 `resources/app/node_modules/koffi/LICENSE.txt`。重新分发时请保留这些文件。

[返回项目首页](README.md) · [资源与许可](docs/licenses/ASSETS_AND_LICENSES.md) · [技术说明](TECHNICAL_PLAN.md)
