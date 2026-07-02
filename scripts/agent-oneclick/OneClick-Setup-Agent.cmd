@echo off
cd /d %~dp0
powershell -ExecutionPolicy Bypass -File ".\Install-Agent.ps1"
pause
