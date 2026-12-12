#!/usr/bin/env bash
# Пересборщик установщика QUN Node под флешку.
# Собирает готовую к копированию папку из АКТУАЛЬНОГО кода узла.
# Запуск:  bash services/qun-node/scripts/build-flash.sh
# Результат: services/qun-node/dist/QUN-Node-Flash/  (+ .zip, если есть zip)
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NODE_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"          # services/qun-node
OUT="$NODE_DIR/dist/QUN-Node-Flash"

echo "Сборка флеш-установщика из: $NODE_DIR"
rm -rf "$OUT"
mkdir -p "$OUT/qun-node"

# 1. Код узла (то, что реально крутится на устройстве)
cp -R "$NODE_DIR/src"     "$OUT/qun-node/"
cp -R "$NODE_DIR/public"  "$OUT/qun-node/" 2>/dev/null || true
cp    "$NODE_DIR/package.json" "$OUT/qun-node/" 2>/dev/null || true

# 2. Установщики и сопроводительные файлы
cp "$NODE_DIR/flash/УСТАНОВИТЬ-QUN-Node.bat" "$OUT/"
cp "$NODE_DIR/flash/Удалить-QUN-Node.bat"    "$OUT/"
cp "$NODE_DIR/flash/run-node.cmd"            "$OUT/"
cp "$NODE_DIR/flash/start-hidden.vbs"        "$OUT/"
cp "$NODE_DIR/flash/install-qun-node.sh"     "$OUT/"
cp "$NODE_DIR/flash/qun-node.env.example"    "$OUT/"
cp "$NODE_DIR/flash/ЧИТАЙ-МЕНЯ.txt"          "$OUT/"
chmod +x "$OUT/install-qun-node.sh" 2>/dev/null || true

# 3. Упаковка (необязательно)
if command -v zip >/dev/null 2>&1; then
  ( cd "$NODE_DIR/dist" && zip -qr QUN-Node-Flash.zip QUN-Node-Flash )
  echo "Готово: $OUT  и  $NODE_DIR/dist/QUN-Node-Flash.zip"
else
  echo "Готово: $OUT  (zip не найден — скопируйте папку на флешку как есть)"
fi

echo
echo "Дальше:"
echo "  • Windows: скопировать папку на флешку, запустить УСТАНОВИТЬ-QUN-Node.bat"
echo "  • Linux/QUN OS: скопировать папку, выполнить:  bash install-qun-node.sh"
