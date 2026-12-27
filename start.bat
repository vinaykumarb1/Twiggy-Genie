@echo off
cd /d "%~dp0"
where docker >nul 2>nul || (echo Install and start Docker Desktop first: https://www.docker.com/products/docker-desktop/ & pause & exit /b 1)
if not exist .env (
  copy .env.example .env >nul
  echo Add your GEMINI_API_KEY in the file that opens, save it, then close Notepad.
  notepad .env
)
docker compose up --build
pause
