#!/bin/sh
# Harness picker: asks which harness type starts the implementation agent in this pane
# and replaces itself with it. See guide/herdr-setup.md.

# One entry per harness type as <key>:<command>. The first entry is the Enter
# default. Keep in sync with HARNESS_TYPES in src/stations/helm/harness-types.ts.
HARNESS_TYPES="p:pi c:claude g:copilot"

prompt="Nautilus harness type?"
for entry in $HARNESS_TYPES; do
  prompt="$prompt [${entry%%:*}] ${entry#*:} "
done
default=${HARNESS_TYPES%% *}
prompt="$prompt (Enter = ${default#*:})"

newline='
'
carriage=$(printf '\r')

saved=""
if [ -t 0 ]; then
  saved=$(stty -g)
  trap 'stty "$saved"' EXIT
  trap 'stty "$saved"; exit 130' INT TERM
fi

while :; do
  # Raw mode first, so a key sent as soon as the prompt shows is read at once.
  [ -n "$saved" ] && stty -icanon -echo min 1 time 0
  printf '%s ' "$prompt"
  # The trailing x keeps a newline that command substitution would strip.
  key=$(dd bs=1 count=1 2>/dev/null; printf x)
  key=${key%x}
  [ -n "$saved" ] && stty "$saved"
  printf '\n'
  [ -z "$key" ] && exit 1

  agent=""
  case $key in
    "$newline" | "$carriage") agent=${default#*:} ;;
    *)
      for entry in $HARNESS_TYPES; do
        [ "$key" = "${entry%%:*}" ] && agent=${entry#*:}
      done
      ;;
  esac
  if [ -n "$agent" ]; then
    trap - EXIT INT TERM
    # Copilot asks before every tool unless told not to. An implementation or
    # specify pane sets NAUTILUS_HARNESS_ALLOW_ALL=1 for that; a review pane
    # never does, so its agent stays read-only (ADR 0049).
    if [ "$agent" = copilot ] && [ "${NAUTILUS_HARNESS_ALLOW_ALL:-}" = 1 ]; then
      exec copilot --allow-all-tools
    fi
    exec "$agent"
  fi
done
