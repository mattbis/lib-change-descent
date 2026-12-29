#!/usr/bin/env sh
# Mount a directory or archive using Node.js built-in core VFS (`--experimental-vfs --vfs-load`)
if [ "$#" -lt 1 ]; then
    echo "usage: dir_to_vfs.sh <dir_or_archive> [entry.mjs ...]" >&2
    exit 1
fi
TARGET_PATH="$1"
shift
if [ "$#" -eq 0 ]; then
    exec node --experimental-vfs --no-warnings --vfs-load="$TARGET_PATH" -e "import('node:vfs').then(v => console.log('[VFS] Loaded path via node:vfs:', process.argv[1], Object.keys(v)))" "$TARGET_PATH"
else
    exec node --experimental-vfs --no-warnings --vfs-load="$TARGET_PATH" "$@"
fi
