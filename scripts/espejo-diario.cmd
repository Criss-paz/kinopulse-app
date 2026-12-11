@echo off
rem Tarea programada "KinoPulse espejo": copia al dataset espejo lo que falte y luego borra de Telegram los originales
rem ya subidos y con copia completa en el espejo (sin disco de respaldo, esa es la copia). Resultado en espejo-diario.log.
cd /d "%~dp0.."
set PYTHONIOENCODING=utf-8
echo %date% %time% > espejo-diario.log
python -u scripts\mirror-hf-backup.py >> espejo-diario.log 2>&1
python -u scripts\limpiar-subidas.py --borrar >> espejo-diario.log 2>&1
