@echo off
title Install Account Playbook
powershell -NoProfile -Command "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; [Net.ServicePointManager]::SecurityProtocol='Tls12'; $f=Join-Path $env:TEMP 'install-playbook.txt'; Invoke-WebRequest -UseBasicParsing '__URL__/install.ps1' -OutFile $f; $s=Get-Content -Raw $f; Remove-Item $f; Invoke-Expression $s"
set RESULT=%ERRORLEVEL%
if not "%RESULT%"=="0" echo The Playbook was not installed. The message above says why.
if "%PLAYBOOK_UNATTENDED%"=="" pause
exit /b %RESULT%
