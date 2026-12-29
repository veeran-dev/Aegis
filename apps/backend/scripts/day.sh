#!/bin/bash
# One trading day: npm run day
#
# Refreshes the ASM/GSM list, builds, updates the tables and makes a new Daily
# Picks list with the filings of the night. Then it runs Aegis and keeps the Mac awake for exactly as long as Aegis runs. Aegis closes by itself
# after 15:30, once the day is saved (src/config/dayWindow.ts).
set -eu
cd "$(dirname "$0")/.."

npm run refdata:surveillance ||
  echo "The ASM/GSM list was not refreshed; the last one is used."
npm run build
npm run migrate
npm run picks -- --morning ||
  echo "Daily picks: NOT REFRESHED. A list saved earlier for today is used."

if command -v caffeinate >/dev/null; then
  # $$ becomes the app's process id with exec below; caffeinate ends with it.
  caffeinate -i -s -w $$ &
fi
export EXIT_AFTER_CLOSE=on
exec node dist/main
