@echo off
setlocal
cd /d "%~dp0"

where py >nul 2>nul
if errorlevel 1 goto try_python
py -3 app.py
goto finished

:try_python
where python >nul 2>nul
if errorlevel 1 goto python_missing
python app.py
goto finished

:python_missing
echo.
echo Python 3 was not found.
echo Install Python 3.10 or newer from:
echo https://www.python.org/downloads/windows/
echo Enable Add Python to PATH during installation.
echo.
pause
exit /b 1

:finished
if errorlevel 1 goto run_failed
exit /b 0

:run_failed
echo.
echo LTE Monitor exited with an error.
echo Python 3.10 or newer is required.
echo.
pause
exit /b 1
