@echo off
setlocal
cd /d "%~dp0"

set "PY_CMD="
where py >nul 2>nul
if errorlevel 1 goto try_python
set "PY_CMD=py -3"
goto python_found

:try_python
where python >nul 2>nul
if errorlevel 1 goto python_missing
set "PY_CMD=python"

:python_found
echo [1/3] Preparing isolated build environment...
if exist ".build-venv\Scripts\python.exe" goto environment_ready
%PY_CMD% -m venv .build-venv
if errorlevel 1 goto build_failed

:environment_ready
call ".build-venv\Scripts\activate.bat"
echo [2/3] Installing PyInstaller 6.21.0...
python -m pip install --disable-pip-version-check --upgrade pip
if errorlevel 1 goto build_failed
python -m pip install --disable-pip-version-check "pyinstaller==6.21.0"
if errorlevel 1 goto build_failed

echo [3/3] Building Windows x64 one-file executable...
python -m PyInstaller --clean --noconfirm lte_monitor.spec
if errorlevel 1 goto build_failed
if not exist "dist\LTE-Monitor.exe" goto build_failed

echo.
echo Build completed successfully:
echo %CD%\dist\LTE-Monitor.exe
start "" "%CD%\dist"
echo.
pause
exit /b 0

:python_missing
echo.
echo Python 3 was not found.
echo Install a current 64-bit Python from:
echo https://www.python.org/downloads/windows/
echo Enable Add Python to PATH during installation.
echo.
pause
exit /b 1

:build_failed
echo.
echo Build failed. Review the messages above.
echo Python 3.10 through 3.14 x64 is recommended.
echo.
pause
exit /b 1
