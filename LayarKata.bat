@echo off
title LayarKata Launcher
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start.ps1" -Tray
if errorlevel 1 (
    echo.
    echo LayarKata failed to start. See the message above.
    pause
)
