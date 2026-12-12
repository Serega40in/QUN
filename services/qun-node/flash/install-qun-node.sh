#!/usr/bin/env bash
# QUN Node — установщик для Linux / QUN OS (запускать на самом устройстве).
# Ставит фоновый узел QUN: хранилище + вычисления, в рамках лимитов владельца.
# Безопасно к повторному запуску (идемпотентно).
set -euo pipefail

SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
QUN_HOME="${QUN_HOME:-$HOME/.qun}"
APP_DIR="$QUN_HOME/qun-node"
ENV_FILE="$QUN_HOME/qun-node.env"

echo "============================================"
echo "  QUN Node — узел сети QUN (Linux / QUN OS)"
echo "============================================"

# --- 1. Node.js >= 20 ---
need_node=1
if command -v node >/dev/null 2>&1; then
  major="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
  [ "${major:-0}" -ge 20 ] && need_node=0
fi
if [ "$need_node" -eq 1 ]; then
  echo "  Node.js 20+ не найден. Пробую установить..."
  if command -v apt-get >/dev/null 2>&1; then
    curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash - && sudo apt-get install -y nodejs
  elif command -v dnf >/dev/null 2>&1; then
    sudo dnf install -y nodejs
  elif command -v pacman >/dev/null 2>&1; then
    sudo pacman -Sy --noconfirm nodejs npm
  elif command -v apk >/dev/null 2>&1; then
    sudo apk add --no-cache nodejs npm
  fi
  if ! command -v node >/dev/null 2>&1; then
    echo "  [!] Не удалось поставить Node.js автоматически."
    echo "      Установите Node.js 20+ вручную и запустите установщик снова."
    exit 1
  fi
fi
echo "  Node.js: $(node -v)"

# --- 2. Копирование кода узла в профиль ---
echo "  Устанавливаю в: $APP_DIR"
mkdir -p "$APP_DIR"
cp -R "$SRC_DIR/qun-node/." "$APP_DIR/"

# --- 3. Файл настроек (создаётся один раз, при повторной установке не затирается) ---
if [ ! -f "$ENV_FILE" ]; then
  if [ -f "$SRC_DIR/qun-node.env.example" ]; then
    cp "$SRC_DIR/qun-node.env.example" "$ENV_FILE"
  else
    cat > "$ENV_FILE" <<'EOF'
QUN_NODE_HOST=127.0.0.1
QUN_NODE_PORT=8787
QUN_NODE_MAX_DISK_MB=5120
QUN_NODE_COMPUTE_CPU_PERCENT=50
EOF
  fi
  echo "  Создан файл настроек: $ENV_FILE"
else
  echo "  Настройки уже есть, оставляю как есть: $ENV_FILE"
fi
# Данные узла хранятся в профиле
if ! grep -q '^QUN_NODE_DATA_DIR=' "$ENV_FILE" 2>/dev/null; then
  echo "QUN_NODE_DATA_DIR=$QUN_HOME/node-data" >> "$ENV_FILE"
fi

# --- 4. Автозапуск: systemd --user, иначе nohup + autostart ---
start_with_systemd() {
  command -v systemctl >/dev/null 2>&1 || return 1
  systemctl --user show-environment >/dev/null 2>&1 || return 1
  local unit_dir="$HOME/.config/systemd/user"
  mkdir -p "$unit_dir"
  cat > "$unit_dir/qun-node.service" <<EOF
[Unit]
Description=QUN Node
After=network-online.target

[Service]
WorkingDirectory=$APP_DIR
EnvironmentFile=$ENV_FILE
ExecStart=$(command -v node) src/server.js
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
EOF
  systemctl --user daemon-reload
  systemctl --user enable --now qun-node.service
  # Чтобы узел жил и без активной сессии (если разрешено системой)
  command -v loginctl >/dev/null 2>&1 && loginctl enable-linger "$USER" >/dev/null 2>&1 || true
  return 0
}

start_with_nohup() {
  # Автозапуск через XDG autostart
  local autostart="$HOME/.config/autostart"
  mkdir -p "$autostart"
  cat > "$autostart/qun-node.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=QUN Node
Exec=/bin/sh -c 'set -a; . "$ENV_FILE"; set +a; cd "$APP_DIR"; exec node src/server.js'
X-GNOME-Autostart-enabled=true
EOF
  # Запуск сейчас
  ( set -a; . "$ENV_FILE"; set +a; cd "$APP_DIR"; nohup node src/server.js >"$QUN_HOME/node.log" 2>&1 & )
}

echo "  Настраиваю автозапуск и запускаю узел..."
if start_with_systemd; then
  echo "  Служба: systemd --user (qun-node.service)"
else
  start_with_nohup
  echo "  Запуск: autostart + nohup (лог: $QUN_HOME/node.log)"
fi

# --- 5. Адрес панели ---
PORT="$(grep -E '^QUN_NODE_PORT=' "$ENV_FILE" | head -1 | cut -d= -f2 || true)"
PORT="${PORT:-8787}"
sleep 2
echo
echo "  [OK] QUN Node установлена и запущена."
echo "       Панель узла:  http://127.0.0.1:$PORT/"
echo "       Настройки:    $ENV_FILE"
echo "       Для работы по сети (mesh) — см. комментарии в этом файле и ЧИТАЙ-МЕНЯ.txt"
echo "       Остановить:   systemctl --user disable --now qun-node.service"
echo "                     (или закройте процесс node и уберите $HOME/.config/autostart/qun-node.desktop)"
