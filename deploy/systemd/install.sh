#!/usr/bin/env bash
# Install the bot's systemd units from this folder.
#
#   sudo ./deploy/systemd/install.sh
#
# Copies the three unit files to /etc/systemd/system, reloads systemd,
# and enables them so they start at boot. It does NOT start anything:
# start the services yourself after you have checked the .env file,
# with: sudo systemctl start mongod-wa redis-wa whatsapp-bot
#
# The units in /etc do not survive a machine replacement. These files
# in the repo are the source of truth: after a replacement, re-clone
# the repo and run this script again instead of recreating the units
# by hand. Edit the units here, never only in /etc.
#
# Before installing on a machine that is not Alphabolt's live VM,
# read the header comments in each .service file: the paths and the
# egress-proxy lines are specific to his machine and must be changed.
set -euo pipefail

cd "$(dirname "$0")"

if [ "$(id -u)" -ne 0 ]; then
  echo "Run this as root (sudo ./deploy/systemd/install.sh)." >&2
  exit 1
fi

for unit in mongod-wa.service redis-wa.service whatsapp-bot.service; do
  cp "$unit" "/etc/systemd/system/$unit"
  echo "Installed /etc/systemd/system/$unit"
done

systemctl daemon-reload
systemctl enable mongod-wa.service redis-wa.service whatsapp-bot.service

echo
echo "Units installed and enabled. They are not running yet."
echo "Check your .env first, then start them:"
echo "  sudo systemctl start mongod-wa redis-wa whatsapp-bot"
echo "Follow the bot log with:"
echo "  journalctl -u whatsapp-bot -f"
