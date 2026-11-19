@echo off
rem ===========================================================================
rem  FillPilot - build the Linux server package (web dashboard + backend) on this PC.
rem
rem    deploy\build-linux-package.cmd          (from any folder; double-click works too)
rem    deploy\build-linux-package.cmd --no-web uses the dashboard already built in web\dist
rem                                            (when "ng build" is stopped on this PC: "The service was stopped")
rem
rem  Result, in release\ :
rem    fillpilot-server-linux.tar.gz           the package: copy it to the server
rem    fillpilot-server-linux.tar.gz.sha256    its checksum: copy it too (sha256sum -c on the server)
rem    fillpilot\                              the same, unpacked (to copy folder by folder instead)
rem  On the server: release\fillpilot\SERVER-SETUP.md
rem
rem  Needs: Node.js and npm on this PC, internet for npm. The server's own Node.js runs it there.
rem ===========================================================================
setlocal
cd /d "%~dp0.."
set "ROOT=%CD%"
set "OUT=%ROOT%\release\fillpilot"

echo.
if /i "%~1"=="--no-web" (
  echo [1/6] Using the dashboard already built in web\dist ...
  goto :webdone
)
echo [1/6] Building the web dashboard ...
cd /d "%ROOT%\web"
if not exist node_modules (
  call npm ci --no-audit --no-fund || goto :fail
)
call npm run build || goto :webfail
:webdone
if not exist "%ROOT%\web\dist\dashboard\browser\index.html" (
  echo The dashboard build left no web\dist\dashboard\browser\index.html
  goto :fail
)

echo.
echo [2/6] Putting the package folder together ...
cd /d "%ROOT%"
if exist "%OUT%" rmdir /s /q "%OUT%"
if exist "%OUT%" (
  echo Could not clear %OUT% - close any window or program using it and run this again.
  goto :fail
)
mkdir "%OUT%\backend\scripts" "%OUT%\web\dist\dashboard" || goto :fail
xcopy "%ROOT%\backend\src" "%OUT%\backend\src\" /e /i /q /y >nul || goto :fail
xcopy "%ROOT%\backend\sql" "%OUT%\backend\sql\" /e /i /q /y >nul || goto :fail
copy /y "%ROOT%\backend\package.json" "%OUT%\backend\" >nul || goto :fail
copy /y "%ROOT%\backend\package-lock.json" "%OUT%\backend\" >nul || goto :fail
for %%s in (reset-admin.js team-report.js allow-site.js diagnose-login.js) do (
  copy /y "%ROOT%\backend\scripts\%%s" "%OUT%\backend\scripts\" >nul || goto :fail
)
xcopy "%ROOT%\web\dist\dashboard\browser" "%OUT%\web\dist\dashboard\browser\" /e /i /q /y >nul || goto :fail
rem Not used on a Linux server: Windows' OCR, and the portable no-database reader.
del /q "%OUT%\backend\src\ocr\windows.js" "%OUT%\backend\src\ocr\windows-ocr.ps1" "%OUT%\backend\src\reader-server.js" 2>nul

echo.
echo [3/6] Installing the backend's libraries for Linux ...
cd /d "%OUT%\backend"
call npm ci --omit=dev --os=linux --cpu=x64 --libc=glibc --no-audit --no-fund || goto :fail
if exist node_modules\@napi-rs\canvas-linux-x64-musl rmdir /s /q node_modules\@napi-rs\canvas-linux-x64-musl
if not exist node_modules\@napi-rs\canvas-linux-x64-gnu (
  echo The Linux PDF renderer [canvas-linux-x64-gnu] was not installed - check npm's messages above.
  goto :fail
)

echo.
echo [4/6] Adding the install files ...
cd /d "%ROOT%"
node "%ROOT%\deploy\linux\finish-package.js" prepare || goto :fail

echo.
echo [5/6] Packing ...
cd /d "%ROOT%\release"
del /q fillpilot-server-linux.tar.gz fillpilot-server-linux.tar.gz.sha256 2>nul
tar -czf fillpilot-server-linux.tar.gz fillpilot || goto :fail

echo.
echo [6/6] Checksum ...
node "%ROOT%\deploy\linux\finish-package.js" checksum || goto :fail

echo.
echo ===========================================================================
echo  Done. Copy these 2 files to the server (e.g. /var/www/):
echo    %ROOT%\release\fillpilot-server-linux.tar.gz
echo    %ROOT%\release\fillpilot-server-linux.tar.gz.sha256
echo  On the server:
echo    cd /var/www ^&^& sha256sum -c fillpilot-server-linux.tar.gz.sha256
echo    tar -xzf fillpilot-server-linux.tar.gz ^&^& chmod +x fillpilot/install.sh
echo    cd fillpilot ^&^& FILLPILOT_HOME=/var/www/fillpilot ./install.sh
echo ===========================================================================
endlocal
exit /b 0

:webfail
echo.
echo *** The dashboard build stopped. If it said "The service was stopped", this PC's security software
echo     stopped the build tool [esbuild]. Run this again, or - if web\dist already holds a good build -
echo     run:  deploy\build-linux-package.cmd --no-web
endlocal
exit /b 1

:fail
echo.
echo *** Build stopped - see the message above. Nothing was packed.
endlocal
exit /b 1
