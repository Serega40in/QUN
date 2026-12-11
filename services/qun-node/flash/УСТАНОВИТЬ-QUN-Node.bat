@echo off
chcp 65001 >nul
title Установка QUN Node
echo.
echo   ============================================
echo     QUN Node — фоновый узел QUN
echo     хранилище + вычисления, с лимитами владельца
echo   ============================================
echo.
echo   Нода ставится ЯВНО, работает в фоне, видна в системе
echo   и останавливается в любой момент (см. Удалить-QUN-Node.bat).
echo.

rem --- 1. Node.js: проверка и автоматическая установка ---
where node >nul 2>nul
if not errorlevel 1 goto node_ready

echo   Node.js не найден. Пробую установить автоматически...
where winget >nul 2>nul
if not errorlevel 1 (
  echo   Устанавливаю через winget (может появиться запрос системы)...
  winget install -e --id OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements --silent
) else (
  echo   winget недоступен. Скачиваю официальный установщик Node.js LTS...
  set "NODEMSI=%TEMP%\qun-node-lts.msi"
  powershell -NoProfile -ExecutionPolicy Bypass -Command "try { Invoke-WebRequest 'https://nodejs.org/dist/v20.18.1/node-v20.18.1-x64.msi' -OutFile $env:TEMP\qun-node-lts.msi -UseBasicParsing } catch { exit 1 }"
  if exist "%NODEMSI%" (
    echo   Устанавливаю Node.js (тихий режим)...
    msiexec /i "%NODEMSI%" /qn /norestart
  )
)
rem Обновляем PATH в текущем сеансе
set "PATH=%PATH%;%ProgramFiles%\nodejs;%ProgramFiles(x86)%\nodejs;%LOCALAPPDATA%\Programs\nodejs"
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   [!] Не удалось установить Node.js автоматически.
  echo       Установите вручную с https://nodejs.org/ ^(кнопка LTS^) и запустите установщик снова.
  echo.
  pause
  exit /b 1
)
echo   Node.js установлен.

:node_ready
for /f "delims=" %%v in ('node -v') do echo   Node.js: %%v

rem --- 2. Копирование в профиль пользователя ---
set "QUN_HOME=%LOCALAPPDATA%\QUN"
echo   Устанавливаю в: %QUN_HOME%
robocopy "%~dp0qun-node" "%QUN_HOME%\qun-node" /E /NFL /NDL /NJH /NJS /NP >nul
copy /y "%~dp0run-node.cmd" "%QUN_HOME%\run-node.cmd" >nul
copy /y "%~dp0start-hidden.vbs" "%QUN_HOME%\start-hidden.vbs" >nul

rem --- 3. Автозапуск при входе в систему ---
echo   Настраиваю автозапуск при входе в систему...
set "STARTUP=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
set "LNK=%STARTUP%\QUN Node.lnk"
set "VBSMK=%TEMP%\qun-mklnk.vbs"
> "%VBSMK%" echo Set s=CreateObject("WScript.Shell")
>>"%VBSMK%" echo Set lnk=s.CreateShortcut("%LNK%")
>>"%VBSMK%" echo lnk.TargetPath="wscript.exe"
>>"%VBSMK%" echo lnk.Arguments=""""%QUN_HOME%\start-hidden.vbs""""
>>"%VBSMK%" echo lnk.WorkingDirectory="%QUN_HOME%"
>>"%VBSMK%" echo lnk.Description="QUN Node"
>>"%VBSMK%" echo lnk.Save
cscript //nologo "%VBSMK%" >nul
del "%VBSMK%" >nul 2>nul

rem --- 4. Запуск сейчас (в фоне) ---
echo   Запускаю ноду в фоне...
wscript "%QUN_HOME%\start-hidden.vbs"
timeout /t 3 >nul
start "" "http://127.0.0.1:8787/"

echo.
echo   [OK] QUN Node установлена и запущена.
echo        Панель узла:   http://127.0.0.1:8787/
echo        Автозапуск:    добавлен в автозагрузку текущего пользователя
echo        Остановить:    запустите Удалить-QUN-Node.bat
echo.
pause
