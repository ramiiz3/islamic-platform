#!/usr/bin/env bash
set -euo pipefail
umask 077
install -d -o platform -g platform -m 0700 /var/backups/islamic-platform
was_active=0
if systemctl is-active --quiet platform-staging.service; then was_active=1; fi
restart(){ if [[ "$was_active" == 1 ]]; then systemctl start platform-staging.service; fi; }
trap restart EXIT
systemctl stop platform-staging.service
runuser -u platform -- env DATA_DIR=/var/lib/islamic-platform /usr/bin/env node /opt/islamic-platform/ops.mjs backup /var/backups/islamic-platform
