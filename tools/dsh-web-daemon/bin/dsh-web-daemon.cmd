@echo off
REM dsh-web-daemon ONLOGON wrapper.
REM Generated/refreshed by `node cli.js --install-boot`, which rewrites this file
REM with the resolved absolute node + dsh-bin paths and registers a
REM `schtasks /Create /SC ONLOGON` task pointing at it.
REM
REM If this file lacks real absolute paths, run --install-boot.
node.exe "%~dp0..\cli.js" start
