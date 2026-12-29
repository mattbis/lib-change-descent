@echo off
rem Mount a directory or archive using Node.js built-in core VFS (`--experimental-vfs --vfs-load`)
if "%~1"=="" (
    echo usage: dir_to_vfs.cmd ^<dir_or_archive^> [entry.mjs]
    exit /b 1
)
set TARGET_PATH=%~1
shift
if "%~1"=="" (
    node --experimental-vfs --no-warnings --vfs-load="%TARGET_PATH%" -e "import('node:vfs').then(v => console.log('[VFS] Loaded path via node:vfs:', '%TARGET_PATH%', Object.keys(v)))"
) else (
    node --experimental-vfs --no-warnings --vfs-load="%TARGET_PATH%" %*
)
