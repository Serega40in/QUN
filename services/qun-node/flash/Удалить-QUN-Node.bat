@echo off
chcp 65001 >nul
title Удаление QUN Node
set "QUN_HOME=%LOCALAPPDATA%\QUN"
set "LNK=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\QUN Node.lnk"
echo Останавливаю QUN Node...
powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -like '*\QUN\qun-node\src\server.js*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }" 2>nul
if exist "%LNK%" del "%LNK%"
echo.
echo Автозапуск удалён, процесс узла остановлен.
echo Данные узла остаются в: %QUN_HOME%\node-data
echo (удалите эту папку вручную, если данные больше не нужны).
echo.
pause
