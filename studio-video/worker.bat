@echo off
REM Laptop render Studio Video: ambil pekerjaan render dari server (Remotion dan 3D Blender).
cd /d "%~dp0"
title Studio Video - laptop render
call npm run worker
pause
