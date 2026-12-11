@echo off
rem QUN Node — фоновый запуск узла с лимитами владельца.
set "QUN_HOME=%LOCALAPPDATA%\QUN"
set "QUN_NODE_HOST=127.0.0.1"
set "QUN_NODE_PORT=8787"
set "QUN_NODE_DATA_DIR=%QUN_HOME%\node-data"
rem Сколько места на диске узел может отдать под хранилище (МБ):
set "QUN_NODE_MAX_DISK_MB=5120"
rem Предел доли CPU под вычисления (%):
set "QUN_NODE_COMPUTE_CPU_PERCENT=50"
cd /d "%QUN_HOME%\qun-node"
node "src\server.js"
