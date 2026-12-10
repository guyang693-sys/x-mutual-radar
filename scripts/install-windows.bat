@echo off
chcp 65001 >nul
setlocal
set "ROOT=%~dp0.."
for %%I in ("%ROOT%\extension") do set "EXT_DIR=%%~fI"

echo ==================================================
echo   互关雷达 for X (X Mutual Radar) - 安装引导
echo ==================================================
echo.
echo 扩展文件夹路径:
echo   %EXT_DIR%
echo.
echo 请按以下步骤完成安装:
echo   1. 即将为你打开 Chrome/Edge 扩展管理页 (请保持浏览器运行)
echo   2. 打开右上角「开发者模式」开关
echo   3. 点击「加载已解压的扩展程序」并选择上方 extension 文件夹
echo   4. 在右上角拼图图标中固定「互关雷达 for X」
echo.

if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" (
  start "" "%ProgramFiles%\Google\Chrome\Application\chrome.exe" "chrome://extensions/"
) else if exist "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe" (
  start "" "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe" "chrome://extensions/"
) else if exist "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" (
  start "" "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" "edge://extensions/"
) else (
  echo 未自动检测到 Chrome/Edge 主程序，请手动在浏览器地址栏打开:
  echo   chrome://extensions/   或   edge://extensions/
)

explorer "%EXT_DIR%"
pause
