#!/usr/bin/env bash
set -e

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
EXT_DIR="$(cd "$SCRIPT_DIR/../extension" && pwd)"

echo "=================================================="
echo "  互关雷达 for X (X Mutual Radar) - macOS 安装引导"
echo "=================================================="
echo ""
echo "扩展文件夹路径:"
echo "  $EXT_DIR"
echo ""
echo "安装步骤:"
echo "  1. 打开 Chrome (chrome://extensions) 或 Edge (edge://extensions)"
echo "  2. 打开右上角「开发者模式」"
echo "  3. 点击「加载已解压的扩展程序」，选择上述 extension 目录"
echo ""

if [ -d "/Applications/Google Chrome.app" ]; then
  open -a "Google Chrome" "chrome://extensions" || true
elif [ -d "/Applications/Microsoft Edge.app" ]; then
  open -a "Microsoft Edge" "edge://extensions" || true
fi

open "$EXT_DIR"
read -n 1 -s -r -p "按任意键关闭窗口..."
echo ""
