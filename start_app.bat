@echo off
title TerraFlood GIS - Real Estate Flood Contour & Monitoring Server
echo ============================================================
echo   TerraFlood GIS - Client Handover Flood Management System
echo   Starting local GIS & Hydrology Server on http://127.0.0.1:5050
echo ============================================================
cd /d "%~dp0"
start "" http://127.0.0.1:5050
python app.py
pause
