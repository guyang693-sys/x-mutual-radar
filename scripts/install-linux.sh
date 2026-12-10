#!/usr/bin/env bash
set -e

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
EXT_DIR="$(cd "$SCRIPT_DIR/../extension" && pwd)"

echo "=================================================="
echo "  互关雷达 for X (X Mutual Radar) - Linux 安装引导"
echo "=================================================="
echo ""
echo "扩展文件夹路径:"
echo "  $EXT_DIR"
echo ""
echo "安装步骤:"
echo "  1. 在浏览器地址栏打开 chrome://extensions 或 edge://extensions"
echo "  2. 开启右上角「开发者模式」"
echo "  3. 点击「加载已解压的扩展程序」，选择上方 extension 目录"
echo ""

if command -v google-chrome >/dev/null 2>&1; then
  google-chrome "chrome://extensions" >/dev/null 2>&1 &
elif command -v chromium >/dev/null 2>&1; then
  chromium "chrome://extensions" >/dev/null 2>&1 &
fi
