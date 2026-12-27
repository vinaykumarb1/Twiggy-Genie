#!/bin/sh
cd "$(dirname "$0")" || exit 1
command -v docker >/dev/null || { echo "Install and start Docker first."; exit 1; }
if [ ! -f .env ]; then
  cp .env.example .env
  echo "Add your GEMINI_API_KEY to .env, then run this again."
  exit 0
fi
exec docker compose up --build
