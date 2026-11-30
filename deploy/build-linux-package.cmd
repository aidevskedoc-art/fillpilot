@echo off
rem ===========================================================================
rem  FillPilot - build the Linux server package (web dashboard + backend) on this PC.
rem
rem    deploy\build-linux-package.cmd          (from any folder; double-click works too)
rem    deploy\build-linux-package.cmd --no-web uses the dashboard already built in web\dist
rem                                            (when "ng build" is stopped on this PC: "The service was stopped")
rem    deploy\build-linux-package.cmd --no-tesseract   leaves Tesseract out: for a server that has its own
rem                                            (apt install tesseract-ocr tesseract-ocr-eng). Both options can be given.
rem
rem  Result, in release\ :
rem    fillpilot-server-linux.tar.gz           the package: copy it to the server
rem    fillpilot-server-linux.tar.gz.sha256    its checksum: copy it too (sha256sum -c on the server)
rem    fillpilot\                              the same, unpacked (to copy folder by folder instead)
rem  On the server: release\fillpilot\SERVER-SETUP.md
rem
rem  Needs: Node.js and npm on this PC, internet for npm and Ubuntu's package mirror (Tesseract).
rem  The server's own Node.js runs it there; Tesseract comes in the package (tesseract\).
rem ===========================================================================
setlocal
cd /d "%~dp0.."
set "ROOT=%CD%"
set "OUT=%ROOT%\release\fillpilot"
rem Which Ubuntu releases the bundled Tesseract is for (codenames): jammy = 22.04, noble = 24.04, focal = 20.04.
rem Only the server's own:  set TESSERACT_UBUNTU=noble  before running this.
if not defined TESSERACT_UBUNTU set "TESSERACT_UBUNTU=jammy noble"

set "NO_WEB="
set "NO_TESSERACT="
:args
if "%~1"=="" goto :argsdone
if /i "%~1"=="--no-web" (
  set "NO_WEB=1"
) else if /i "%~1"=="--no-tesseract" (
  set "NO_TESSERACT=1"
) else (
  echo Unknown option: %~1
  goto :fail
)
shift
goto :args
:argsdone

echo.
if defined NO_WEB (
  echo [1/7] Using the dashboard already built in web\dist ...
  goto :webdone
)
echo [1/7] Building the web dashboard ...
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
echo [2/7] Putting the package folder together ...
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
for %%s in (reset-admin.js team-report.js allow-site.js diagnose-login.js ocr-dump.js) do (
  copy /y "%ROOT%\backend\scripts\%%s" "%OUT%\backend\scripts\" >nul || goto :fail
)
xcopy "%ROOT%\web\dist\dashboard\browser" "%OUT%\web\dist\dashboard\browser\" /e /i /q /y >nul || goto :fail
rem Not used on a Linux server: Windows' OCR, and the portable no-database reader.
del /q "%OUT%\backend\src\ocr\windows.js" "%OUT%\backend\src\ocr\windows-ocr.ps1" "%OUT%\backend\src\reader-server.js" 2>nul

echo.
echo [3/7] Installing the backend's libraries for Linux ...
cd /d "%OUT%\backend"
call npm ci --omit=dev --os=linux --cpu=x64 --libc=glibc --no-audit --no-fund || goto :fail
if exist node_modules\@napi-rs\canvas-linux-x64-musl rmdir /s /q node_modules\@napi-rs\canvas-linux-x64-musl
if not exist node_modules\@napi-rs\canvas-linux-x64-gnu (
  echo The Linux PDF renderer [canvas-linux-x64-gnu] was not installed - check npm's messages above.
  goto :fail
)

echo.
cd /d "%ROOT%"
if defined NO_TESSERACT (
  echo [4/7] Tesseract left out: the server uses its own.
  goto :tessdone
)
echo [4/7] Adding Tesseract OCR, so the server needs no apt or internet (Ubuntu: %TESSERACT_UBUNTU%) ...
node "%ROOT%\deploy\linux\fetch-tesseract.js" "%OUT%\tesseract" || goto :tessfail
:tessdone

echo.
echo [5/7] Adding the install files ...
cd /d "%ROOT%"
node "%ROOT%\deploy\linux\finish-package.js" prepare || goto :fail

echo.
echo [6/7] Packing ...
cd /d "%ROOT%\release"
del /q fillpilot-server-linux.tar.gz fillpilot-server-linux.tar.gz.sha256 2>nul
tar -czf fillpilot-server-linux.tar.gz fillpilot || goto :fail

echo.
echo [7/7] Checksum ...
node "%ROOT%\deploy\linux\finish-package.js" checksum || goto :fail

echo.
echo ===========================================================================
echo  Done. Copy these 2 files to the server (e.g. /var/www/):
echo    %ROOT%\release\fillpilot-server-linux.tar.gz
echo    %ROOT%\release\fillpilot-server-linux.tar.gz.sha256
echo  On the server:
echo    cd /var/www ^&^& sha256sum -c fillpilot-server-linux.tar.gz.sha256
echo    rm -rf fillpilot-new ^&^& mkdir fillpilot-new ^&^& tar -xzf fillpilot-server-linux.tar.gz -C fillpilot-new
echo    cd fillpilot-new/fillpilot ^&^& chmod +x install.sh ^&^& ./install.sh
echo  It installs to /opt/fillpilot and keeps the settings; the one before stays as /opt/fillpilot.old.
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

:tessfail
echo.
echo *** Tesseract could not be downloaded from Ubuntu - see the message above. Run this again
echo     (finished downloads are kept in release\tesseract-cache), or try another mirror:
echo     set UBUNTU_MIRROR=https://mirrors.edge.kernel.org/ubuntu
echo     No internet here: run deploy\linux\fetch-tesseract.js on a PC that has it
echo     (node fetch-tesseract.js tesseract), bring the "tesseract" folder back, then
echo     set TESSERACT_FROM=^<that folder^>  and run this again.
endlocal
exit /b 1

:fail
echo.
echo *** Build stopped - see the message above. Nothing was packed.
endlocal
exit /b 1
