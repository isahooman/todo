#!/usr/bin/env bash
set -euo pipefail

NAME="pond-todo"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RUN_USER="$(id -un)"

info() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
die() { printf '\033[1;31merror:\033[0m %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" -ne 0 ] || die "run this as your normal user; it asks for your sudo password when needed"
[ -f "$ROOT/.env" ] || die "$ROOT/.env is missing; copy .env.example to .env and fill it in first"

BUN="$(command -v bun || true)"
[ -n "$BUN" ] || die "bun was not found in PATH; install it from https://bun.sh"
BUN="$(readlink -f "$BUN")"
command -v sudo >/dev/null || die "sudo is not installed"

# Detect the init system (PID 1) ---------------------------------------------
detect_init() {
    local pid1
    pid1="$(cat /proc/1/comm 2>/dev/null || true)"
    if [ "$pid1" = "systemd" ] && [ -d /run/systemd/system ]; then
        echo systemd
    elif command -v rc-service >/dev/null && { [ -d /run/openrc ] || [ "$pid1" = "openrc-init" ]; }; then
        echo openrc
    else
        echo "unknown:${pid1:-?}"
    fi
}
INIT="$(detect_init)"
case "$INIT" in
    systemd | openrc) info "Detected init system: $INIT" ;;
    *) die "unsupported init system (PID 1 is '${INIT#unknown:}'); only systemd and OpenRC are supported" ;;
esac

# Check for an existing service ------------------------------------------------
service_file() {
    case "$INIT" in
        systemd) echo "/etc/systemd/system/$NAME.service" ;;
        openrc) echo "/etc/init.d/$NAME" ;;
    esac
}
service_state() {
    case "$INIT" in
        systemd) systemctl is-active "$NAME" 2>/dev/null || true ;;
        openrc) rc-service "$NAME" status >/dev/null 2>&1 && echo active || echo inactive ;;
    esac
}
EXISTING="$(service_file)"
if [ -e "$EXISTING" ]; then
    info "A '$NAME' service already exists ($EXISTING, state: $(service_state))"
    if [ -t 0 ]; then
        read -r -p "Rebuild and replace it? [y/N] " answer
        case "$answer" in
            [yY] | [yY][eE][sS]) ;;
            *) info "Leaving the existing service unchanged"; exit 0 ;;
        esac
    else
        die "service already exists; run this from a terminal to confirm replacing it"
    fi
fi

# Ask for the sudo password once and keep it alive while we work
info "Sudo access is needed to install the service"
sudo -v || die "could not get sudo access"
( while true; do sudo -n true; sleep 50; kill -0 "$$" 2>/dev/null || exit; done ) 2>/dev/null &
KEEPALIVE=$!
trap 'kill "$KEEPALIVE" 2>/dev/null || true' EXIT

# Build ----------------------------------------------------------------------
info "Installing dependencies and building"
cd "$ROOT"
"$BUN" install --production
"$BUN" run build

# Install the service --------------------------------------------------------
install_systemd() {
    local unit="/etc/systemd/system/$NAME.service"
    info "Writing $unit"
    sudo tee "$unit" >/dev/null <<UNIT
[Unit]
Description=Pond Todo
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$RUN_USER
WorkingDirectory=$ROOT
Environment=NODE_ENV=production
ExecStart=$BUN server/server.js
Restart=on-failure
RestartSec=3

[Install]
WantedBy=multi-user.target
UNIT
    sudo systemctl daemon-reload
    sudo systemctl enable "$NAME"
    sudo systemctl restart "$NAME"
    info "Status:  systemctl status $NAME"
    info "Logs:    journalctl -u $NAME -f"
}

install_openrc() {
    local script="/etc/init.d/$NAME"
    info "Writing $script"
    sudo tee "$script" >/dev/null <<SCRIPT
#!/sbin/openrc-run
description="Pond Todo"
command="$BUN"
command_args="server/server.js"
command_user="$RUN_USER"
directory="$ROOT"
command_background=true
pidfile="/run/$NAME.pid"
output_log="/var/log/$NAME.log"
error_log="/var/log/$NAME.log"
export NODE_ENV=production

depend() {
    need net
}
SCRIPT
    sudo chmod +x "$script"
    sudo rc-update add "$NAME" default
    sudo rc-service "$NAME" restart
    info "Status:  rc-service $NAME status"
    info "Logs:    /var/log/$NAME.log"
}

"install_$INIT"
info "Pond Todo is running as the '$NAME' service"
