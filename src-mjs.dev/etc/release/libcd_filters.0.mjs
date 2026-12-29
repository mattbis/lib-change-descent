/**
 * Release-level userspace & Windows noise exclusions (`RELEASE_FILTERS`, `ETC_DEFAULT` level 1).
 *
 * Layered above `LIB_DEFAULT` (`lib/os/<platform>/libcd_filter.0.mjs`) without duplicating
 * core kernel/boot files (`pagefile.sys`, `$MFT`, `Windows\System32`, etc.).
 * Focuses on OS component stores, telemetry, shader/browser caches, registry hives,
 * and transient churn so userspace scans reflect actual user file structure changes.
 */

export const RELEASE_FILTERS= Object.freeze({
    win: Object.freeze({
        path_prefixes: Object.freeze([
            // Windows OS servicing, updates, dumps & component store
            'Windows\\WinSxS',
            'Windows\\Temp',
            'Windows\\SystemTemp',
            'Windows\\Prefetch',
            'Windows\\SoftwareDistribution',
            'Windows\\Logs',
            'Windows\\Panther',
            'Windows\\ServiceProfiles',
            'Windows\\servicing',
            'Windows\\Installer',
            'Windows\\Fonts',
            'Windows\\assembly',
            'Windows\\Microsoft.NET',
            'Windows\\Boot',
            'Windows\\CSC',
            'Windows\\LiveKernelReports',
            'Windows\\Minidump',
            '$WinREAgent',
            '$SysReset',
            'Recovery',
            'PerfLogs',
            'MSOCache',
            'OneDriveTemp',

            // ProgramData telemetry, search index & AV/update churn
            'ProgramData\\Microsoft\\Windows Defender',
            'ProgramData\\Microsoft\\Search',
            'ProgramData\\Microsoft\\Diagnosis',
            'ProgramData\\Microsoft\\Network',
            'ProgramData\\Package Cache',
            'ProgramData\\USOPrivate',
            'ProgramData\\USOShared',

            // User AppData caches, browser profiles, GPU shaders & package caches
            'AppData\\Local\\Temp',
            'AppData\\Local\\CrashDumps',
            'AppData\\Local\\D3DSCache',
            'AppData\\Local\\NVIDIA',
            'AppData\\Local\\AMD',
            'AppData\\Local\\Intel',
            'AppData\\Local\\Packages',
            'AppData\\Local\\ConnectedDevicesPlatform',
            'AppData\\Local\\SquirrelTemp',
            'AppData\\Local\\Microsoft\\Windows\\INetCache',
            'AppData\\Local\\Microsoft\\Windows\\WebCache',
            'AppData\\Local\\Microsoft\\Windows\\Explorer',
            'AppData\\Local\\Microsoft\\Windows\\History',
            'AppData\\Local\\Microsoft\\Windows\\Notifications',
            'AppData\\Local\\Microsoft\\Windows\\Caches',
            'AppData\\Local\\Microsoft\\Windows\\WER',
            'AppData\\Local\\Microsoft\\Edge\\User Data',
            'AppData\\Local\\Google\\Chrome\\User Data',
            'AppData\\Local\\BraveSoftware',
            'AppData\\Local\\Mozilla\\Firefox\\Profiles',
            'AppData\\Local\\npm-cache',
            'AppData\\Local\\Yarn\\Cache',
            'AppData\\Local\\pip\\Cache',
            'AppData\\Local\\uv\\cache',
            'AppData\\Roaming\\Microsoft\\Windows\\Recent'
        ]),
        filenames: Object.freeze([
            'NTUSER.DAT',
            'ntuser.dat.LOG1',
            'ntuser.dat.LOG2',
            'ntuser.ini',
            'UsrClass.dat',
            'UsrClass.dat.LOG1',
            'UsrClass.dat.LOG2',
            'desktop.ini',
            'thumbs.db',
            'ehthumbs.db',
            'ehthumbs_vista.db',
            'IconCache.db',
            'MEMORY.DMP',
            'Windows.edb',
            'Search.edb'
        ]),
        extensions: Object.freeze([
            '.etl',
            '.evtx',
            '.dmp',
            '.mdmp',
            '.hdmp',
            '.pf',
            '.blf',
            '.regtrans-ms'
        ])
    }),
    nix: Object.freeze({
        path_prefixes: Object.freeze([
            // Linux OS package-manager, journal, spool & container runtime churn
            '/var/cache',
            '/var/tmp',
            '/var/log',
            '/var/spool',
            '/var/lib/apt',
            '/var/lib/dpkg',
            '/var/lib/rpm',
            '/var/lib/pacman',
            '/var/lib/systemd',
            '/var/lib/docker',
            '/var/lib/containerd',
            '/var/lib/snapd',
            '/var/lib/flatpak',
            '/snap',
            '/boot',

            // Userspace XDG caches, desktop indexers, browser profiles & package caches
            '.cache',
            '.thumbnails',
            '.nv',
            '.local/share/Trash',
            '.local/share/gvfs-metadata',
            '.local/share/tracker',
            '.local/share/baloo',
            '.config/google-chrome',
            '.config/chromium',
            '.config/BraveSoftware',
            '.mozilla/firefox',
            '.npm/_cacache',
            '.npm/_logs',
            '.yarn/cache',
            '.pnpm-store'
        ]),
        filenames: Object.freeze([
            '.zsh_history',
            '.python_history',
            '.wget-hsts',
            '.xsession-errors',
            '.Xauthority',
            '.ICEauthority',
            'recently-used.xbel',
            'core'
        ]),
        extensions: Object.freeze([
            '.journal',
            '.journal~',
            '.core'
        ])
    }),
    common: Object.freeze({
        path_prefixes: Object.freeze([
            '.git\\objects',
            '.git/objects'
        ]),
        filenames: Object.freeze([]),
        extensions: Object.freeze([
            '.crdownload',
            '.part',
            '.partial',
            '.swp',
            '.swo',
            '.db-wal',
            '.db-shm',
            '.sqlite-wal',
            '.sqlite-shm'
        ])
    })
})
