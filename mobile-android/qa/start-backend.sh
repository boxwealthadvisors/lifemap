#!/bin/sh
# Starts the QA API and prints one line once it answers. Usage: start-backend.sh <deps folder> [port]
exec node "$(dirname "$0")/backend.mjs" "$1" "${2:-4410}" 2>&1 | grep --line-buffered -v '\[migrate\]\|\[http\]'
