#!/usr/bin/env bash
# xiaobei 容器入口脚本
#
# 职责：
#   1. 首启从镜像内 runtime-seed 初始化空的 /root/.openclaw 和 /root/.camoufox-cli 卷
#      （已有卷绝不覆盖——升级镜像时登录态和用户配置会保留）
#   2. 加载持久化 .env / daemon.env，把 AWK_API_KEY 渲染进 openclaw.json 的 apiKey 字段
#   3. 首启生成随机 OPENCLAW_GATEWAY_TOKEN 写 ~/.openclaw/.env（不进镜像层）
#   4. 启动显示栈：Xvfb（虚拟显示，camoufox 有头模式跑这里）+ fluxbox + x11vnc + websockify + noVNC
#      用户浏览器开 http://localhost:6080 操作 VNC 桌面，里面能看到 camoufox 浏览器窗口
#      过小红书/抖音等平台验证
#   5. 首启若未绑定微信则打印扫码二维码（weixin-qr.mjs），扫码后绑定态迁到挂载卷根
#   6. 启动 openclaw gateway（--allow-unconfigured，首启即跑）
set -euo pipefail

XIAOBEI_ROOT=/opt/xiaobei
OPENCLAW_HOME="${OPENCLAW_HOME:-/root/.openclaw}"
CAMOUFOX_HOME="${CAMOUFOX_HOME:-/root/.camoufox-cli}"
RUNTIME_SEED=/opt/xiaobei/runtime-seed/openclaw
DOTENV="$OPENCLAW_HOME/.env"
DAEMON_ENV="$OPENCLAW_HOME/daemon.env"
DISPLAY_NUM="${DISPLAY_NUM:-99}"
export DISPLAY=":${DISPLAY_NUM}"

fail() {
  echo "[xiaobei] ERROR: $*" >&2
  exit 1
}

# ─── 1. 首启初始化空卷 ──────────────────────────────────────────────
bootstrap_runtime_state() {
  if [ ! -f "$OPENCLAW_HOME/openclaw.json" ]; then
    [ -d "$RUNTIME_SEED" ] || fail "runtime seed missing: $RUNTIME_SEED"
    echo "[xiaobei] first launch — initializing persistent OpenClaw state from seed"
    install -d -m 700 "$OPENCLAW_HOME"
    cp -a "$RUNTIME_SEED/." "$OPENCLAW_HOME/"
  fi
  install -d -m 700 "$CAMOUFOX_HOME"
  chmod 700 "$OPENCLAW_HOME" "$CAMOUFOX_HOME"
}

# ─── 2. 加载运行时环境 ─────────────────────────────────────────────
load_runtime_environment() {
  # Compose 注入的 API Key 优先于持久化 .env 里的值
  local supplied_awk_api_key="${AWK_API_KEY:-}"
  local supplied_opendesign_go_api_key="${OPENDESIGN_GO_API_KEY:-}"

  if [ -f "$DAEMON_ENV" ]; then
    set -a
    # shellcheck disable=SC1090
    . "$DAEMON_ENV"
    set +a
  fi

  if [ -f "$DOTENV" ]; then
    local clean_dotenv
    clean_dotenv=$(mktemp)
    # 过滤 placeholder（__FILL_*__），避免阴影真实 key
    grep -v '__FILL_.*__' "$DOTENV" > "$clean_dotenv" || true
    set -a
    # shellcheck disable=SC1090
    . "$clean_dotenv"
    set +a
    rm -f "$clean_dotenv"
  fi

  # 仅当 compose 注入的是真值时才覆盖 .env 的值；
  # 占位符 __FILL_*__ 说明调用方没传 key，应让 .env 里的真值保留
  if [ -n "$supplied_awk_api_key" ] && [[ "$supplied_awk_api_key" != __FILL_*__ ]]; then
    export AWK_API_KEY="$supplied_awk_api_key"
  fi
  if [ -n "$supplied_opendesign_go_api_key" ] && [[ "$supplied_opendesign_go_api_key" != __FILL_*__ ]]; then
    export OPENDESIGN_GO_API_KEY="$supplied_opendesign_go_api_key"
  fi

  # daemon.env 来自持久卷，内容不可控：若其中混入 DISPLAY（如宿主机桌面机的
  # DISPLAY=:0 被抄进来），会覆盖入口脚本上方 export 的 Xvfb 显示号（:99），
  # 有头浏览器开去不存在的显示、noVNC 里什么都看不到。这里强制恢复入口设定。
  export DISPLAY=":${DISPLAY_NUM}"

  # 保证 skill wrapper 软链目录在 PATH 最前。gateway 不 source shell rc，agent exec
  # 调裸技能名（如 aigc-video-gen）靠 PATH 解析 ~/.openclaw/bin 下的 wrapper 软链。
  # 幂等：已在 PATH 中则跳过；缺失则前置，避免 daemon.env 模板或持久卷里漏写。
  if [ -d "$OPENCLAW_HOME/bin" ]; then
    case ":${PATH:-}:" in
      *":$OPENCLAW_HOME/bin:"*) ;;
      *) export PATH="$OPENCLAW_HOME/bin:$PATH" ;;
    esac
  fi
  source "$XIAOBEI_ROOT/scripts/lib/python-runtime.sh"
  xiaobei_use_python_runtime "$XIAOBEI_ROOT"
  node "$XIAOBEI_ROOT/scripts/python-runtime.mjs" configure --root "$XIAOBEI_ROOT" --config "$OPENCLAW_HOME/openclaw.json"
}

# ─── 3. 首启生成 gateway token ─────────────────────────────────────
ensure_gateway_token() {
  if [ -z "${OPENCLAW_GATEWAY_TOKEN:-}" ]; then
    umask 077
    OPENCLAW_GATEWAY_TOKEN=$(node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("base64url"))')
    printf '\nOPENCLAW_GATEWAY_TOKEN=%s\n' "$OPENCLAW_GATEWAY_TOKEN" >> "$DOTENV"
    chmod 600 "$DOTENV"
    export OPENCLAW_GATEWAY_TOKEN
    echo "[xiaobei] generated and persisted a gateway token"
  fi
}

# ─── 4. 显示栈：Xvfb + fluxbox + x11vnc + websockify ───────────────
# camoufox 有头模式跑在 Xvfb 虚拟显示里，用户经 noVNC（http://localhost:6080）
# 看到该显示里的浏览器窗口，可操作过小红书/抖音验证。
start_display_stack() {
  echo "[xiaobei] starting display stack (Xvfb :${DISPLAY_NUM} + fluxbox + x11vnc + websockify)"
  # Xvfb 虚拟显示（1280x800 分辨率足够浏览器窗口 + 验证码滑块操作）
  Xvfb "$DISPLAY" -screen 0 1280x800x24 -ac >/tmp/xiaobei-xvfb.log 2>&1 &
  # 等显示就绪
  for i in 1 2 3 4 5; do
    if xdpyinfo -display "$DISPLAY" >/dev/null 2>&1; then break; fi
    sleep 0.5
  done
  # fluxbox 极简窗口管理器（看到浏览器窗口标题栏 + 可拖动）
  DISPLAY="$DISPLAY" fluxbox >/tmp/xiaobei-fluxbox.log 2>&1 &
  # x11vnc 把 Xvfb 显示暴露成 VNC（5900 内部端口，无密码——容器内只绑 127.0.0.1）
  x11vnc -display "$DISPLAY" -forever -shared -nopw -rfbport 5900 -localhost >/tmp/xiaobei-x11vnc.log 2>&1 &
  # websockify 把 VNC 流转成 WebSocket，noVNC web 客户端通过它连
  websockify --web=/usr/share/novnc 6080 localhost:5900 >/tmp/xiaobei-websockify.log 2>&1 &
  echo "[xiaobei] noVNC web client: http://localhost:6080/vnc.html"
}

# ─── 5. 补齐配置默认值并渲染 AWK_API_KEY ────────────────────────────
# 每次启动都用当前 AWK_API_KEY 环境变量覆盖 openclaw.json 里的 apiKey 字段。
#
# 历史问题：旧版用 raw.replace(/\$\{AWK_API_KEY\}/g, key) 替换 placeholder，
# 但第一次渲染后 placeholder 就没了，第二次启动找不到 placeholder 就跳过写入——
# openclaw.json 里永远是第一次的值，后面改环境变量没用。
#
# 修复：改成 JSON 解析，直接定位 models.providers["bailian-token-plan"].apiKey，
# 每次启动用当前 AWK_API_KEY 覆盖。无论 openclaw.json 里是 ${AWK_API_KEY}
# placeholder 还是已渲染的真值，都能正确更新。
render_awk_api_key() {
  node -e '
    const fs = require("fs");
    const p = process.argv[1];
    const isRealKey = (v) => typeof v === "string" && v.length > 0 && !/^__FILL_.*__$/.test(v);
    const providerEnvVar = (name) => (name === "opendesign-go" ? "OPENDESIGN_GO_API_KEY" : "AWK_API_KEY");

    const config = JSON.parse(fs.readFileSync(p, "utf8"));
    const providers = config?.models?.providers || {};
    const providerEntries = Object.entries(providers);
    const missingEnvVars = new Set();
    if (providerEntries.length === 0) {
      if (!isRealKey(process.env.AWK_API_KEY)) missingEnvVars.add("AWK_API_KEY");
    } else {
      for (const [name, provider] of providerEntries) {
        if (!provider || typeof provider.apiKey !== "string") continue;
        const envVar = providerEnvVar(name);
        if (!isRealKey(process.env[envVar])) missingEnvVars.add(envVar);
      }
    }
    if (missingEnvVars.size > 0) {
      console.error(`[xiaobei] ${Array.from(missingEnvVars).join(", ")} missing — cannot render openclaw.json`);
      process.exit(1);
    }

    let updated = false;
    // Preserve explicit settings in existing volumes when retiring the env patch.
    const template = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
    const { applyBundledPluginDefaults } = require(process.argv[3]);
    updated = applyBundledPluginDefaults(config, template) || updated;
    // Existing persistent volumes must follow the pinned distribution policy too.
    if (config.update?.checkOnStart !== false || config.update?.auto?.enabled !== false) {
      config.update ??= {};
      config.update.checkOnStart = false;
      config.update.auto ??= {};
      config.update.auto.enabled = false;
      updated = true;
    }
    const searchEnabled = template.tools?.web?.search?.enabled;
    if (typeof searchEnabled === "boolean" && config.tools?.web?.search?.enabled === undefined) {
      config.tools ??= {};
      config.tools.web ??= {};
      config.tools.web.search ??= {};
      config.tools.web.search.enabled = searchEnabled;
      updated = true;
    }

    // Keep explicit logging choices in existing volumes; fill only missing fields.
    for (const [name, value] of Object.entries(template.logging ?? {})) {
      config.logging ??= {};
      if (config.logging[name] === undefined) {
        config.logging[name] = value;
        updated = true;
      }
    }

    for (const [name, provider] of providerEntries) {
      const envVar = providerEnvVar(name);
      const key = process.env[envVar];
      if (provider && typeof provider.apiKey === "string" && isRealKey(key) && provider.apiKey !== key) {
        provider.apiKey = key;
        updated = true;
      }
    }

    if (updated) {
      fs.writeFileSync(p, JSON.stringify(config, null, 2) + "\n");
      console.log("[xiaobei] runtime configuration synchronized");
    }
  ' "$OPENCLAW_HOME/openclaw.json" "$XIAOBEI_ROOT/config-templates/openclaw.json" "$XIAOBEI_ROOT/scripts/openclaw-plugins.mjs"
}

# ─── 6. 启用 weixin channel + 首启扫码绑定 ─────────────────────────
# 插件本体已在镜像内预装（docker-bootstrap.sh 阞装），这里只翻 enabled 开关 + 扫码绑定。
enable_weixin_channel() {
  node -e '
    const fs = require("fs");
    const p = process.argv[1];
    const c = JSON.parse(fs.readFileSync(p, "utf8"));
    c.plugins = c.plugins || {};
    c.plugins.entries = c.plugins.entries || {};
    c.plugins.entries["openclaw-weixin"] = { ...(c.plugins.entries["openclaw-weixin"] || {}), enabled: true };
    c.channels = c.channels || {};
    c.channels["openclaw-weixin"] = { ...(c.channels["openclaw-weixin"] || {}), enabled: true };
    fs.writeFileSync(p, JSON.stringify(c, null, 2) + "\n");
  ' "$OPENCLAW_HOME/openclaw.json"
  echo "[xiaobei] openclaw-weixin channel enabled"
}

# 首启微信扫码绑定：打印 QR 到 stdout + 轮询扫码状态 + 写绑定态。
# 已绑定（accounts.json 存在）则跳过。
# 注意：插件 accounts.js 的 resolveStateDir() 用 os.homedir() 拼 .openclaw，容器里
# OPENCLAW_HOME=/root/.openclaw 但 OPENCLAW_STATE_DIR 也设了同名，仍可能嵌套层写绑定态，
# 扫码后兜底迁移到挂载卷根（与裸机 install.sh bind_weixin 同逻辑）。
bind_weixin_channel() {
  local nested_dir="$OPENCLAW_HOME/.openclaw/openclaw-weixin"
  local nested_binding="$nested_dir/accounts.json"
  local root_dir="$OPENCLAW_HOME/openclaw-weixin"
  local root_binding="$root_dir/accounts.json"

  # 嵌套层有绑定态 → 迁到挂载卷根（幂等）
  if [ -f "$nested_binding" ] && [ ! -f "$root_binding" ]; then
    echo "[xiaobei] migrating weixin binding from nested .openclaw/ to volume root"
    install -d -m 700 "$root_dir"
    cp -a "$nested_dir/." "$root_dir/" 2>/dev/null || true
    echo "[xiaobei] weixin binding migrated — next restart will skip QR login"
  fi

  if [ -f "$root_binding" ]; then
    echo "[xiaobei] weixin already bound — skip QR login"
    return 0
  fi

  echo "[xiaobei] first launch — starting WeChat QR binding"
  echo "[xiaobei] scan the QR code below with WeChat on your phone, then confirm login"
  node "$XIAOBEI_ROOT/docker/weixin-qr.mjs" || {
    echo "[xiaobei] ⚠️ weixin-qr exited non-zero; gateway will start without weixin binding"
    return 0
  }

  # 扫码成功后绑定态可能在嵌套层，立即迁到挂载卷根
  if [ -f "$nested_binding" ] && [ ! -f "$root_binding" ]; then
    install -d -m 700 "$root_dir"
    cp -a "$nested_dir/." "$root_dir/" 2>/dev/null || true
    echo "[xiaobei] weixin binding captured to persistent volume"
  fi
}

# ─── main ──────────────────────────────────────────────────────────
bootstrap_runtime_state
load_runtime_environment

if [ -z "${AWK_API_KEY:-}" ] || [[ "$AWK_API_KEY" == __FILL_*__ ]]; then
  fail "AWK_API_KEY is required; run: AWK_API_KEY=<key> docker compose up -d"
fi

ensure_gateway_token
render_awk_api_key
start_display_stack
enable_weixin_channel
bind_weixin_channel

echo "[xiaobei] starting gateway"
cd "$XIAOBEI_ROOT/openclaw"
exec pnpm openclaw gateway --allow-unconfigured
