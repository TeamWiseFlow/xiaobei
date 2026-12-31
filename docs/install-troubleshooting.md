# wiseflow 安装排障

> 配套 `scripts/install.sh`（curl 一键首装）与 `scripts/update.sh`（升级）。
>
> **两个路径，别混淆**：
> - `~/xiaobei/` = wiseflow 源码 checkout 目录（install.sh clone 的目标，含 `openclaw/` 上游子仓 + `patches/` + `crews/` + `skills/` + `awada/` + `scripts/`，仓内结构保持完整，由软链注入到运行态）
> - `~/.openclaw/` = openclaw 运行态 home（`openclaw.json`、`daemon.env`、`workspaces/`、`sessions/`、camoufox-cli profile、`skills/` 软链目标都在此）
>
> 排障前先确认这两个目录的存在与结构：
> `ls ~/xiaobei/{openclaw,patches,crews,skills,scripts} && ls ~/.openclaw/{openclaw.json,.env,daemon.env,workspaces,skills}`

## 运行日志

默认日志级别为 `warn`，保留警告、错误和致命故障，日常模型请求、连接状态和成功投递不写入。主日志位于 `~/.openclaw/logs/gateway.log`，每行一条 JSON；由 OpenClaw 原生按 10 MiB 大小轮转，保留五份编号备份。Docker 中位于持久化的 `/root/.openclaw/logs/`。安装和更新只补缺少的日志配置，保留用户显式设置的级别、路径与轮转大小。

本节中的 `openclaw` 指当前安装的 CLI 入口。只有入口已加入终端 PATH 时，才能在任意目录直接敲 `openclaw`；服务的 PATH 配置不等于终端的 PATH。按实际安装目录选择下面的一条独立命令：

| 安装方式 / 终端 | 查看最近 20 行，不跟随 |
| --- | --- |
| 已有 CLI 在 PATH（各平台） | `openclaw logs --limit 20` |
| macOS / Linux 预构建安装（默认目录） | `~/xiaobei/bin/openclaw logs --limit 20` |
| Windows 原生预构建安装，PowerShell | `& "$env:USERPROFILE\xiaobei\bin\openclaw.cmd" logs --limit 20` |
| 源码部署，使用已构建引擎（按实际项目目录替换） | `node "/实际项目目录/openclaw/dist/index.js" logs --limit 20` |

WSL 使用 WSL 内的 Linux 入口，不把 Windows 原生安装与 WSL 路径混用。源码的 `pnpm openclaw` 支持相同日志参数，但可能触发构建，运行中的 Gateway 排障使用已安装入口或已构建 CLI。

需要更多记录时使用 `openclaw logs --limit 200 --plain`；交互持续查看使用 `openclaw logs --follow`。自动巡检使用有界的 `--limit`，不无限跟随。Gateway 不可达时可以直接读取实际日志文件；Linux 服务启动和退出记录用 `journalctl --user -u openclaw-gateway.service -n 100 --no-pager` 查看，macOS / Windows / 容器内不使用该命令。旧机器若仍有 `StandardOutput` / `StandardError` 文件重定向，以实际 systemd drop-in 为准，先核实依赖该文件的监控再迁移。不要把参考源码目录 `wiseflow-pro/` 作为新的运行日志目录。

需要复现和排查正常流程时，可临时运行 `openclaw config set logging.level '"info"' --strict-json`；需要更细信息时设为 `debug`，完成后恢复 `warn`。这些原生日志配置可热更新；console 输出单独由 `logging.consoleLevel` 控制。不要用 `silent` 或删除错误日志来消除告警。

日志汇总时，单纯的 `memory pressure: level=warning reason=rss_threshold` 属于内存观察项；结合主机可用内存、连续运行趋势判断。持续增长、`critical`、OOM、事件循环阻塞和任务失败仍须核查，不因默认降噪而忽略。

## 常见症状 → 速查表

| 现象 | 速断 | 修复 |
|------|------|------|
| `bash: pnpm: command not found` 装好后新开 shell 才报 | corepack 装的 pnpm 路径未在 PATH | `corepack enable` 或 `npm install -g pnpm@11.2.2`，新开 shell 验证 |
| `node: v18.x.x` 装好但版本低于 22.19 | 系统 node 太旧，install.sh 装的新版未生效 | mac: `brew link --overwrite --force node@24`；Linux: 检查 nvm/nodenv 当前版本，或 `source ~/.nvm/nvm.sh && nvm use 24` |
| `openclaw: command not found` | 当前安装的 CLI 未在终端 PATH | 使用上方平台入口；源码部署使用已构建的 dist/index.js，不为查日志额外安装可能版本不匹配的全局 CLI |
| onboard 报 `Non-interactive setup requires explicit risk acknowledgement` | 在 CI/无 TTY 跑 onboard 没加 `--accept-risk` | 加 `--non-interactive --accept-risk`，且补全所有 `--auth-choice` / `--custom-api-key` 等必填 flag |
| onboard `--skip-channels` 后 channel 段仍问 | openclaw 版本低于本仓 `openclaw.version` 锁的 commit | `cd ~/xiaobei && ./scripts/update.sh` 重 checkout + build |
| 预构建安装报 `ERR_PNPM_OUTDATED_LOCKFILE`，指向 `extensions/browser`，或提示缺少 `packages/speech-core` importer | 程序目录中的旧工作区残留，与新锁文件冲突 | 按下方“预构建升级的依赖冲突”备份程序目录后重跑安装；保留 `--frozen-lockfile` |
| 安装技能依赖时 `ui-demo` 报私有 `playwright-core` 依赖 | 已删除的旧 `package.json` 残留；当前 `ui-demo` 不再有该文件 | 按下方步骤备份整个程序目录后重装，不补装私有 Playwright |
| `pnpm build` 报 `tsc: error TS2307: Cannot find module '...'` | patch 未应用或应用不完整 | `cd ~/xiaobei && bash scripts/apply-addons.sh --force` 重跑 patches |
| gateway 启动报 `EADDRINUSE 0.0.0.0:18789` | 端口被占（旧 gateway 没退干净） | `lsof -i :18789` 找进程，`kill -9 <pid>`；或改 `~/xiaobei/openclaw/package.json` 的 gateway 默认端口 |
| gateway 启动报 `OPENCLAW_GATEWAY_TOKEN missing` 或 `gateway auth token is blank` | 首次启动未生成 token | Windows 新版安装包会自动补齐，保留已有 token；旧包可使用已安装 CLI 执行 `doctor --fix --generate-gateway-token` |
| camoufox-cli install 卡在 Firefox 下载（557MB） | 网慢 | 等即可；卡半小时以上重跑 `camoufox-cli install`（幂等） |
| GitHub 资源下载超时、403/5xx，或版本 API 返回 HTML | 当前网络或代理未能正常转发目标资源 | 按下方“GitHub 代理下载失败或切换备选”手动改用 `https://gh-proxy.org/` 后重跑；版本解析失败可选择 AtomGit 入口或指定 `XIAOBEI_TAG` |
| WSL2 下浏览器无头报 `DISPLAY not set` | install.sh 的 WSL 棵测没生效 | 手动 `export DISPLAY=:0 WAYLAND_DISPLAY=wayland-0 XDG_RUNTIME_DIR=/mnt/wslg/runtime-dir`，重启 gateway |
| agent 跑任务报 `skill script not executable` | setup-crew.sh 的 chmod 段被跳过 | `cd ~/xiaobei && bash scripts/setup-crew.sh` 重跑（幂等） |
| agent 报 `escaped skill path` warning | skill 软链 target 未在 `skills.load.allowSymlinkTargets` | `cd ~/xiaobei && bash scripts/apply-addons.sh` 重跑（setup-crew.sh 会注入） |

## 分段排障

### GitHub 代理下载失败或切换备选

国内安装入口从 AtomGit 下载脚本和主程序，浏览器等第三方 GitHub 资源仍需单独配置下载代理。现有安装示例使用 `https://ghfast.top/`；该线路失败时，可在当前终端手动选择备选 `https://gh-proxy.org/`：

```bash
# macOS / Linux
export XIAOBEI_GITHUB_PROXY="https://gh-proxy.org/"
```

```powershell
# Windows PowerShell
$env:XIAOBEI_GITHUB_PROXY="https://gh-proxy.org/"
```

设置后，在同一终端重跑原安装或升级命令；已有下载缓存仍按原校验规则复用。脚本不内置默认代理、不自动切换服务，新终端需重新设置。该变量是 GitHub URL 的 HTTPS 前缀，不是系统 HTTP/HTTPS 代理地址；AtomGit、系统包管理器和其他非 GitHub 来源保持各自线路。完整范围见[安装脚本说明](../scripts/README.md#github-下载代理)。

若失败发生在“解析最新版本”，并出现 API 不受支持、HTML 响应或 JSON 解析错误，优先使用 AtomGit 安装入口；需要继续使用 GitHub 入口时，设置 `XIAOBEI_TAG` 为所需版本后重跑。远程安装脚本自身的下载发生在脚本运行前，GitHub 入口的外层 `curl` / `irm` 也需显式加代理前缀。

2026-12-29 本机验证过 `gh-proxy.org` 的 Raw 文件和公开 GitHub API 小请求，均返回 HTTP 200；Release 大文件、断点续传和不同地区网络仍需现场确认。[服务文档](https://gh-proxy.com/docs/github-accelerator)给出的支持范围不等于本项目已逐项验收。`.org` 后缀不提供服务可靠性认证，不能据此判断优于 `.top`；[注册局允许任何人注册 `.org`](https://pir.org/for-orgs/faq/)。资源校验失败时保留校验要求，按报错定位具体资源并重新下载，不通过关闭 SHA-256 校验继续安装。

### Windows 插件路径中的斜杠

`plugins.load.paths` 中的 `C:/Users/.../awada` 和 `C:\\Users\\...\\browser` 都是有效的 Windows 绝对路径。JSON 中的 `\\` 解码为单个反斜杠；模板展开和原生路径处理可以产生不同的书写形式，不需要手动统一。遇到 `plugin path not found` 时检查目录是否实际存在，不按斜杠形式判断故障。

Windows 自动补 token、便携 Git/FFmpeg 回退和统一环境文件校验需要使用包含对应 helper 的新版 tarball；只更新远程 PowerShell 入口不能补齐旧包内缺少的文件。

### 更新安装脚本与复用旧 tarball

远程安装入口和安装包内的脚本分别更新。通过 `curl .../master/scripts/install.sh | bash` 或 `irm .../master/scripts/install.ps1 | iex` 获取并执行新版入口时，入口中的系统依赖准备、下载、解压替换等逻辑可直接配合原有 5.8.2 tarball 使用，不要求更新产品版本号或重建引擎。

解压后执行的 `scripts/python-runtime.mjs`、`scripts/install-browser.mjs`、`scripts/install-skill-deps.mjs`、`scripts/setup-crew.sh` 和 `crews/main/skills/platform-runtime/scripts/install-runtime.mjs` 等文件来自 tarball。入口不会自动从仓库同步这些文件；只更新 Git 仓库不能让旧包获得全部修复，手动覆盖的文件也可能在下次解压时被旧包覆盖。直接运行本机已有的安装入口同样不会自动更新它自己。

仓库新版 Windows 两条入口会在每次解压后定点修复旧 `platform-runtime` 安装自检中的 ESM 路径，先验证语法，再保留原文件备份并替换。该修复只覆盖已知的两处 `import()`，保留安装包、依赖、完整性与自检要求；已经修复的文件不变。其他包内脚本的修改仍需修复文件同步或重新打包。

仅保持版本号不变、允许重建安装包时，可用 Build Dist Tarball 的 `tag=v5.8.2` 和 `source_ref=<包含修复的提交>` 维护重建；工作流修改只影响新构建，不改变现有 release 文件或用户下载缓存。普通安装入口指向的正式仓库及 AtomGit 镜像也需要同步对应入口变更，开发仓推送不会自动替代这些地址的内容。

### 预构建升级的依赖冲突

若报错出现 `extensions/browser` 的依赖差异、锁文件缺少 `importers["packages/speech-core"]`，或 `ui-demo` 声明私有 `playwright-core`，通常是覆盖解压留下了旧版程序文件。已删除的引擎包和技能依赖声明仍会被安装器发现。当前 `ui-demo` 没有 `package.json`。Ubuntu、macOS 和 Windows 的重复安装都可能遇到。

新版安装器会先移开程序目录中的 `bin`、`openclaw`、`browser`、`crews`、`skills`、`awada`、`scripts` 和 `config-templates`，再解压新程序；解压和必要文件校验失败时恢复这些目录，成功后删除临时旧副本。`tools` 中的自管 Python 和浏览器下载缓存 `browser/.browsers` 保留。Git 源码 checkout 或上述目录的链接会阻止替换，请改用独立的 `XIAOBEI_HOME`。运行包还会移除仅编译需要的插件工作区条目。

使用旧安装器的 Windows 用户可先在 PowerShell 备份整个程序目录，成功后重跑原安装命令。这样可以同时隔离引擎和技能中的残留。无需删除用户 home 下的 `.openclaw` 或重新下载安装包：

```powershell
$xiaobeiDir = if ($env:XIAOBEI_HOME) { $env:XIAOBEI_HOME } else { Join-Path $env:USERPROFILE 'xiaobei' }
Move-Item -LiteralPath $xiaobeiDir -Destination ($xiaobeiDir + '-backup-' + [Guid]::NewGuid().ToString('N')) -ErrorAction Stop -PassThru
```

此命令将整个程序目录移到同级备份，备份会保留；不改写用户 home 下 `.openclaw` 中的配置、账号、会话和工作区。若将 `OPENCLAW_HOME` 自定义在程序目录内，先把它迁出并更新该变量，再进行此操作。只清理插件或引擎无法清除 crew 技能中的残留。不要使用 `--no-frozen-lockfile`、重新生成锁文件或允许技能私装 Playwright 来绕过问题。自定义了安装路径但未保留 `XIAOBEI_HOME` 时，请将第一行改为实际程序目录。

### platform-runtime 安装失败

`Skill dependency install failed: ...platform-runtime` 是汇总提示。保留其前面的 npm 或 `Prepared platform runtime cannot load on this machine` 错误，按实际异常修复。不要仅根据汇总提示重复清空程序目录。

需要单独复现并取得完整错误时，在 PowerShell 只重跑该组件的安装器：

```powershell
$xiaobeiDir = if ($env:XIAOBEI_HOME) { $env:XIAOBEI_HOME } else { Join-Path $env:USERPROFILE 'xiaobei' }
$env:PATH = (Join-Path $xiaobeiDir 'tools\node') + ';' + $env:PATH
& "$xiaobeiDir\tools\node\node.exe" "$xiaobeiDir\crews\main\skills\platform-runtime\scripts\install-runtime.mjs" --npm-cli "$xiaobeiDir\tools\node\node_modules\npm\bin\npm-cli.js" --registry https://registry.npmmirror.com
```

若原始错误为 `ERR_UNSUPPORTED_ESM_URL_SCHEME` / `Received protocol 'c:'`，检查运行包安装自检是否把 Windows 绝对路径直接传给了 ESM `import()`。平台入口和 `require.resolve('wreq-js')` 的结果均需先用 `pathToFileURL()` 转换。保留包完整性、范围与依赖校验，不跳过自检。安装成功后的 `--check` 失败时，共享技能安装器应显示原始异常，并保留未更新的成功标记。

旧安装入口尚未同步时，可在 PowerShell 整段执行以下定点修复并重装该组件。先备份原脚本，使用无 BOM UTF-8 保存；不需要重装 Node。自定义了安装路径但未保留 `XIAOBEI_HOME` 时，将 `$xiaobeiDir` 改为实际程序目录。

```powershell
& {
    $ErrorActionPreference = 'Stop'
    $xiaobeiDir = if ($env:XIAOBEI_HOME) { $env:XIAOBEI_HOME } else { Join-Path $env:USERPROFILE 'xiaobei' }
    $scriptFile = Join-Path $xiaobeiDir 'crews\main\skills\platform-runtime\scripts\install-runtime.mjs'
    $source = [IO.File]::ReadAllText($scriptFile)
    $fixed = $source.Replace("import { fileURLToPath } from 'node:url';", "import { fileURLToPath, pathToFileURL } from 'node:url';")
    $fixed = $fixed.Replace("JSON.stringify(join(directory, profile.package, 'dist/platforms', id, 'web/commands.js'))", "JSON.stringify(pathToFileURL(join(directory, profile.package, 'dist/platforms', id, 'web/commands.js')).href)")
    $fixed = $fixed.Replace("import(require.resolve('wreq-js'))", "import(require('node:url').pathToFileURL(require.resolve('wreq-js')).href)")
    if (-not $fixed.Contains("import { fileURLToPath, pathToFileURL } from 'node:url';")) { throw 'Unrecognized runtime installer; no changes made' }
    if ($fixed -ne $source) {
        Copy-Item -LiteralPath $scriptFile -Destination ($scriptFile + '.backup-' + [Guid]::NewGuid().ToString('N'))
        [IO.File]::WriteAllText($scriptFile, $fixed, (New-Object Text.UTF8Encoding($false)))
    }
    $previousPath = $env:PATH
    try {
        $env:PATH = (Join-Path $xiaobeiDir 'tools\node') + [IO.Path]::PathSeparator + $env:PATH
        $nodeExe = Join-Path $xiaobeiDir 'tools\node\node.exe'
        & $nodeExe $scriptFile --npm-cli (Join-Path $xiaobeiDir 'tools\node\node_modules\npm\bin\npm-cli.js') --registry https://registry.npmmirror.com
        if ($LASTEXITCODE -ne 0) { throw 'Platform runtime installation failed; retain the error above' }
        & $nodeExe $scriptFile --check
        if ($LASTEXITCODE -ne 0) { throw 'Platform runtime validation failed; retain the error above' }
    } finally { $env:PATH = $previousPath }
}
```

成功时输出 `Platform runtime installed and verified: ...`，随后 `--check` 无错误退出。该步骤只修复此组件；旧入口重新解压会覆盖手工修复。现场可按下一节续装，无需等待远程入口发布。

### 修复后继续完成 Windows 安装

适用于已经解压完整安装包、且上一节 `platform-runtime` 已通过的现场。在 Windows PowerShell 整段执行以下续装脚本，无需进入程序目录。它先备份并修复旧 `deck-render` 的 Node 版本检测，再在内存中使用本机安装入口，只跳过版本解析、安装包下载和解压；保留其他安装、配置及启动步骤，不修改安装入口文件。

若 Node 已为 24，却在 `install-deck-render.ps1` 提示 `deck-render needs Node >=22`，旧脚本可能使用了 `node -p 'process.versions.node.split(".")[0]'`。Windows PowerShell 的 Legacy 原生命令传参会丢掉其中的双引号，使表达式变成 `split(.)` 并触发语法错误。使用 `node --version`，再由 PowerShell 解析主版本；不要通过移除版本门槛来绕过错误。

```powershell
& {
    $ErrorActionPreference = 'Stop'
    $xiaobeiDir = if ($env:XIAOBEI_HOME) { $env:XIAOBEI_HOME } else { Join-Path $env:USERPROFILE 'xiaobei' }
    $code = [IO.File]::ReadAllText((Join-Path $xiaobeiDir 'scripts\install-atomgit.ps1'))
    $resumeSteps = @{
        '$tag = Resolve-Tag' = '$tag = "resume-local"'
        '$tb = Download-Tarball $tag' = '$tb = $null'
        'Extract-Tarball $tb' = 'Write-Host "Keeping existing files; continuing installation"'
    }
    foreach ($step in $resumeSteps.GetEnumerator()) {
        if (-not $code.Contains($step.Key)) { throw 'Unexpected installer version; no installation started' }
        $code = $code.Replace($step.Key, $step.Value)
    }
    $deckFile = Join-Path $xiaobeiDir 'scripts\install-deck-render.ps1'
    $deckSource = [IO.File]::ReadAllText($deckFile)
    $oldCheck = '$nodeMajor = & $node -p ''process.versions.node.split(".")[0]'''
    $fixedCheck = '$nodeMajor = ((& $node --version) -replace ''^v'', '''').Split([char]46)[0]'
    if ($deckSource.Contains($oldCheck)) {
        Copy-Item -LiteralPath $deckFile -Destination ($deckFile + '.backup-' + [Guid]::NewGuid().ToString('N'))
        [IO.File]::WriteAllText($deckFile, $deckSource.Replace($oldCheck, $fixedCheck), (New-Object Text.UTF8Encoding($false)))
    }
    $env:XIAOBEI_HOME = $xiaobeiDir
    $env:PATH = (Join-Path $xiaobeiDir 'tools\node') + [IO.Path]::PathSeparator + $env:PATH
    Invoke-Expression $code
    & (Join-Path $xiaobeiDir 'bin\openclaw.cmd') dashboard
}
```

安装中询问 `Enter AWK_API_KEY` 时输入客户的百炼 API Key，出现微信二维码时按提示扫码。浏览器和其他依赖下载可能较慢，保持窗口打开。结束后会显示 `wiseflow installed successfully!` 或 `wiseflow updated successfully!`，并尝试打开带登录信息的控制台地址；控制台中能与小贝正常对话，才算系统可用。

若控制台提示服务未启动，在同一 PowerShell 窗口执行以下前台启动命令，保留窗口打开，再刷新控制台：

```powershell
& (Join-Path $env:XIAOBEI_HOME 'bin\openclaw.cmd') gateway run
```

出现错误时保留最后的完整错误，不从头运行远程安装入口。续装使用的是当前安装包已有的配置与程序，不会自动获得仓库其他未分发修复。

### 1. Node / pnpm / git 未就绪

install.sh 在 macOS 走 `brew install node@24`，Linux 走 NodeSource 官方脚本。如果失败：

```bash
# 手动验装
node -v   # 应 ≥ v22.19
pnpm --version  # 应为 11.2.2
git --version
```

- **mac brew 装失败**：先 `xcode-select --install` 装 CLT，再 `brew install node@24`
- **Linux NodeSource 失败**：手动加 repo：`curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash - && sudo apt-get install -y nodejs`
- **pnpm 缺**：`npm install -g pnpm@11.2.2`（不走 corepack 的回退）

### 2. clone / checkout 段失败

```bash
ls ~/xiaobei/.git                # 应存在
git -C ~/xiaobei rev-parse HEAD  # 应有 commit hash
ls ~/xiaobei/openclaw/.git       # 应存在
source ~/xiaobei/openclaw.version
git -C ~/xiaobei/openclaw rev-parse HEAD  # 应等于 $OPENCLAW_COMMIT
```

- **clone wiseflow 失败**：网问题或 GitHub 限速，`git clone https://github.com/TeamWiseFlow/xiaobei.git ~/xiaobei` 重试；或用 atomgit 镜像 `https://atomgit.com/wiseflow/xiaobei.git`
- **checkout openclaw@pin 失败**：`git -C ~/xiaobei/openclaw fetch --unshallow origin` 深化历史后重试

### 3. apply-addons 段失败

apply-addons.sh 是 patches + skills + crew 模板 + awada + Python/npm deps 的总安装段，失败时通常报在 patch 应用：

```bash
cd ~/xiaobei
bash scripts/apply-addons.sh --force  # --force 重跑覆盖
```

常见 patch 失败原因：`openclaw/` 子目录漂移到非 `openclaw.version` 锁的 commit。修复：

```bash
cd ~/xiaobei/openclaw
git fetch origin
git checkout "$(source ~/xiaobei/openclaw.version && echo $OPENCLAW_COMMIT)"
git reset --hard HEAD
git clean -fd
cd ~/xiaobei
bash scripts/apply-addons.sh --force
```

### 4. pnpm build 段失败

openclaw 是大 monorepo，build 偶发 OOM。Node 默认 heap 4GB，build 段可显式抬：

```bash
cd ~/xiaobei/openclaw
NODE_OPTIONS="--max-old-space-size=8192" pnpm build
```

`pnpm ui:build` 失败无害（CLI 不依赖 UI），可跳：

```bash
pnpm build  # 跑通即可
# pnpm ui:build 失败不影响 CLI
```

### 5. camoufox-cli 段失败

- **`npm install -g camoufox-cli` 失败**：网或 npm registry 问题，`npm config set registry https://registry.npmmirror.com` 切国内镜像后重试
- **`camoufox-cli install` 失败**：Firefox 二进制下载问题，`camoufox-cli install --verbose` 看具体错误；也可手动从 [camoufox releases](https://github.com/daijro/camoufox/releases) 下对应 arch 包到 `~/.camoufox-cli/`

### 6. onboard 段失败

onboard 是唯一交互段（问模型供应商 + API key）。失败常见：

- **无 TTY**（CI / curl | bash 路线）：install.sh 已检测并 fallback 到提示用户手动跑。如要在 CI 跑：`pnpm openclaw onboard --non-interactive --accept-risk --auth-choice custom-api-key --custom-api-key <key> --custom-base-url <url> --custom-model-id <id> --skip-channels --skip-skills --skip-bootstrap --skip-health --skip-ui --install-daemon`
- **auth-choice 不认**：跑 `pnpm openclaw onboard --help` 看当前版本支持的 choice 列表（不同 openclaw 版本字段有差异）
- **daemon install 段失败**：mac 看 `~/Library/LaunchAgents/ai.openclaw.gateway.plist` 是否生成；Linux 看 `~/.config/systemd/user/openclaw-gateway.service` 是否生成。手动重装：`pnpm openclaw daemon uninstall && pnpm openclaw daemon install`

### 7. gateway 起不来

```bash
~/xiaobei/bin/openclaw gateway status --deep  # 深探
~/xiaobei/bin/openclaw logs --limit 200 --plain  # 查看最近日志
```

常见：

- **`OPENCLAW_GATEWAY_TOKEN missing`**：首装时未生成。`pnpm openclaw gateway install --force` 重装会生成；或手动 `openssl rand -hex 32` 生成写入 `~/.openclaw/.env` 的 `OPENCLAW_GATEWAY_TOKEN=`
- **端口被占**：`lsof -i :18789` 找旧进程 kill；或改 `~/.openclaw/openclaw.json` 的 `gateway.port`
- **mac launchd 不自启**：`launchctl list | grep openclaw` 看状态；`launchctl kickstart -k gui/$(id -u)/ai.openclaw.gateway` 重启
- **Linux systemd 不自启**：`systemctl --user status openclaw-gateway`；`systemctl --user daemon-reload && systemctl --user restart openclaw-gateway`

## 升级后异常

`update.sh` 走 reload + restart 不卸装 daemon，但偶发 dist 残留旧文件导致行为异常：

```bash
cd ~/xiaobei
bash scripts/apply-addons.sh --force   # 重跑 patches + setup
cd openclaw
pnpm build
pnpm openclaw daemon restart
```

如仍异常，核弹选项（保留 `~/.openclaw` 用户态，重 build 引擎）：

```bash
cd ~/xiaobei/openclaw
git reset --hard HEAD
git clean -fd
cd ~/xiaobei
bash scripts/apply-addons.sh --force
cd openclaw && pnpm build
pnpm openclaw daemon restart
```

## 重置回到出厂

**保留 wiseflow 源码**，只重置 openclaw 运行态：

```bash
# 备份当前 openclaw.json + .env（含 API key 与 channel 绑定）
cp ~/.openclaw/openclaw.json ~/.openclaw/openclaw.json.bak
cp ~/.openclaw/.env ~/.openclaw/.env.bak

# 走 openclaw onboard 的 reset
cd ~/xiaobei/openclaw
pnpm openclaw onboard --reset --reset-scope config
# 会清 config 但保留 creds + sessions；若要全清用 --reset-scope full
```

**全重置（连 channel 绑定都清）**：

```bash
rm -rf ~/.openclaw
cd ~/xiaobei
bash scripts/apply-addons.sh --force   # 重建 openclaw.json + workspaces
cd openclaw
pnpm openclaw onboard --skip-channels --skip-skills --skip-bootstrap --skip-health --skip-ui --install-daemon
```

## 还是不行

按以下顺序收集信息后提 [issue](https://github.com/TeamWiseFlow/xiaobei/issues)：

1. `node -v && pnpm --version && git --version`
2. `source ~/xiaobei/openclaw.version && echo "OPENCLAW_VERSION=$OPENCLAW_VERSION OPENCLAW_COMMIT=$OPENCLAW_COMMIT"`
3. `git -C ~/xiaobei/openclaw rev-parse HEAD`
4. `pnpm openclaw --version`（在 `~/xiaobei/openclaw` 下跑）
5. `pnpm openclaw doctor --non-interactive` 的完整输出
6. 失败段的完整 stderr（`bash scripts/install.sh --verbose` 重跑抓输出）

提 issue 时把这 6 项贴全，能显著缩短回环时间。

---

🎉 xiaobei 项目提供 **VIP Club**（随 5.8.4 版本发布，价格调整为 **188 元/年**），权益包括：

- **付费知识库**：包含《手把手从零开始安装教程》、《安装之后三分钟上手指南》、《Openclaw 自定义配置全案教程》、《Windows 下安装 WSL2 无脑教程》以及各种最佳实践分享
- **vip 微信交流群**，共同探讨交流各种自动化获客玩法，搞钱路上不孤单
- 免费加入 Wiseflow 知识星球
- 每月一次的线上闭门分享（腾讯会议），陪伴你从"小白"到"大神"！
- **会员有效期内免费使用官方中转服务**：涉及小红书、抖音、快手、微信公众号、企业微信朋友圈的技能都需要固定IP（平台要求），一般的家庭网络或办公网络环境并没有固定IP，Wiseflow团队已经搭建了官方的中转服务，vipclub会员期内畅用，不必再单独自建或购买。

此外，我们也面向 VIP Club 会员提供如下增值服务：**远程安装部署、远程技术支持、awada lane 租赁** (需额外付费）

欢迎添加"掌柜的"企业微信（这背后接的就是 xiaobei sales-cs）咨询了解：

<img width="360" height="360" alt="xiaobei掌柜" src="https://github.com/user-attachments/assets/b013b3fd-546e-4176-b418-57bee419e761" />

🌹 开源不易，感谢支持！
