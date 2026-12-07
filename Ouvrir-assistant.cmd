@echo off
setlocal
cd /d "%~dp0"
title HSG Book it - localhost
if not exist app.mjs (
  echo Extrais le dossier complet du ZIP avant de lancer Ouvrir-assistant.cmd.
  pause
  exit /b 1
)
set "HSG_NODE=node.exe"
node.exe --env-file-if-exists=integrations.env -e "" >nul 2>nul
if not errorlevel 1 goto launch
if exist "%ProgramFiles%\nodejs\node.exe" (
  set "HSG_NODE=%ProgramFiles%\nodejs\node.exe"
) else (
  for /f "usebackq delims=" %%i in (`powershell.exe -NoProfile -Command "$p = Get-AppxPackage 'OpenAI.CodexPrimaryRuntime*' | Sort-Object Version -Descending | Select-Object -First 1; if ($p) { Join-Path $p.InstallLocation 'dependencies\node\bin\node.exe' }"`) do set "HSG_NODE=%%i"
)
"%HSG_NODE%" --env-file-if-exists=integrations.env -e "" >nul 2>nul
if errorlevel 1 (
  echo Installe Node.js 24 LTS depuis https://nodejs.org/ puis relance ce fichier.
  pause
  exit /b 1
)
:launch
"%HSG_NODE%" --env-file-if-exists=integrations.env app.mjs --open
if errorlevel 1 (
  echo Le serveur Book it a quitte. Le diagnostic est affiche ci-dessus.
  pause
  exit /b 1
)
