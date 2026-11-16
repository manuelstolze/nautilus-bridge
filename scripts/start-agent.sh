#!/bin/sh
# Agent picker: asks which implementation agent to start in this pane
# and replaces itself with it. See docs/herdr-setup.md.

# One entry per agent as <key>:<command>. The first entry is the Enter
# default. Keep in sync with AGENTS in src/stations/helm/helm.ts.
AGENTS="p:pi c:claude"

prompt="Nautilus agent?"
for entry in $AGENTS; do
  prompt="$prompt [${entry%%:*}] ${entry#*:} "
done
default=${AGENTS%% *}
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
      for entry in $AGENTS; do
        [ "$key" = "${entry%%:*}" ] && agent=${entry#*:}
      done
      ;;
  esac
  if [ -n "$agent" ]; then
    trap - EXIT INT TERM
    exec "$agent"
  fi
done
