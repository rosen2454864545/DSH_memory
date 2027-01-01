#!/usr/bin/env bash
# dsh-memory 安装脚本：把插件注册进 DSH web profile。
# 不重启 DSH；装完请手动重启。已有 recall.py 不覆盖。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROFILE="${1:-${DSH_PROFILE:-web}}"
DSH_HOME="${DSH_HOME:-$HOME/.dsh}"
PROFILE_DIR="$DSH_HOME/profiles/$PROFILE"
MEMORY_DIR="$DSH_HOME/memory"

say() { printf '\n== %s\n' "$1"; }
fail() { printf '\n错误：%s\n' "$1" >&2; exit 1; }

command -v node >/dev/null 2>&1 || fail '找不到 node，请先安装 Node.js 22+'
node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' \
  || fail '需要 Node.js 22 或更高版本'
command -v python3 >/dev/null 2>&1 || fail '找不到 python3'
python3 -c 'import zstandard' 2>/dev/null \
  || fail '缺少 Python 包 zstandard，请先运行：python3 -m pip install zstandard'
command -v dsh >/dev/null 2>&1 || fail '找不到 dsh 命令，请确认 DSH 已安装并在 PATH 里'
[ -d "$PROFILE_DIR" ] || fail "找不到 profile 目录：$PROFILE_DIR（请先启动一次 dsh web）"
[ -f "$ROOT/recall.py" ] || fail "仓库里没有 recall.py：$ROOT"
[ -f "$ROOT/package.json" ] || fail "仓库里没有 package.json：$ROOT"

say "准备记忆目录"
mkdir -p "$MEMORY_DIR"
if [ ! -f "$MEMORY_DIR/recall.py" ]; then
  cp "$ROOT/recall.py" "$MEMORY_DIR/recall.py"
  chmod +x "$MEMORY_DIR/recall.py"
  echo "已复制 recall.py → $MEMORY_DIR/recall.py"
elif ! cmp -s "$ROOT/recall.py" "$MEMORY_DIR/recall.py"; then
  echo "已存在 recall.py（内容不同），保留原文件；需要更新请手动复制。"
else
  echo "recall.py 已是最新。"
fi
if [ ! -f "$MEMORY_DIR/INDEX.md" ]; then
  touch "$MEMORY_DIR/INDEX.md"
  echo "已创建空索引：$MEMORY_DIR/INDEX.md"
fi

say "注册插件到 $PROFILE"
cd "$PROFILE_DIR"
dsh plugin --profile "$PROFILE" add "link:$ROOT"

cat <<EOF

安装完成。请重启 DSH 并刷新浏览器，然后打开：设置 →「记忆」。
加载日志：$MEMORY_DIR/plugin-load.log
如果 profile 的 dsh.profile.bundles 里没有 dsh-memory，请检查上面的安装输出。
EOF
