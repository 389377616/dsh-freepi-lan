@echo off
chcp 65001 >nul 2>&1
where node >nul 2>&1 || (echo [X] 找不到 node，先装 Node.js 18+：https://nodejs.org/ & pause & exit /b 1)
node "%~dp0install.mjs" %*
pause
