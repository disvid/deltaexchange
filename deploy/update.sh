#!/usr/bin/env bash
# Pull the latest code from GitHub and restart (run on the server: sudo bash /opt/autopilot/deploy/update.sh)
set -euo pipefail
G="git -c safe.directory=/opt/autopilot -C /opt/autopilot"
$G fetch -q origin && $G reset -q --hard origin/main
/opt/autopilot/.venv/bin/pip install -q -r /opt/autopilot/requirements.txt
chown -R autopilot:autopilot /opt/autopilot
systemctl restart autopilot && echo "updated and restarted"
