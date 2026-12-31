#!/usr/bin/env bash
# Drives the built site in a browser against a fake panel. Needs PHP and Playwright.
cd "$(dirname "$0")" || exit 1
export VASU_PANEL=http://127.0.0.1:4010/api/assistant PHP_CLI_SERVER_WORKERS=6
node fake-panel.cjs & panel=$!
php -S localhost:8098 -t ../public router.php >/dev/null 2>&1 & site=$!
trap 'pkill -P $site; kill $panel $site' EXIT
sleep 1
timeout 90 node drive.cjs
