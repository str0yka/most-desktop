@echo off
setlocal
pushd "%~dp0" || exit /b 1
call npm.cmd run build && call npm.cmd start
set "status=%errorlevel%"
popd
exit /b %status%
