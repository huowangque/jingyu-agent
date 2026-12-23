@echo off
chcp 65001 >nul
cd /d "%~dp0"
"C:\Users\MSI-NB\anaconda3\envs\gesture\python.exe" run.py --mode desktop
