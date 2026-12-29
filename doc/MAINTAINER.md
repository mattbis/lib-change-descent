# Maintainer Guide: Tooling, Promotion Guard & Custom Node.js (`lib-change-descent`)

This document unifies maintainer reference guides for local tooling (`local/sh/`, `local/tool/`), code promotion protection (`libcd_guard.mjs`), and network-isolated Node.js runtime builds.

## Jump Table

| Section | Focus |
| :--- | :--- |
| [1. Code Promotion Guard (`libcd_guard.mjs`)](#1-code-promotion-guard-libcd_guardmjs) | 3-layer defense (`local/.secret`, TOTP + Hardware PIN, `var/promote.lock`) |
| [2. Maintainer Promotion Workflow](#2-maintainer-promotion-workflow) | Generating secrets, authorizing `.dev` $\rightarrow$ `.main`, cooldowns |
| [3. Local Utility Scripts (`local/sh/`)](#3-local-utility-scripts-localsh) | VFS mount scripts and generated resident wrappers |
| [4. Boot-Time Intrinsics Lockdown](#4-boot-time-intrinsics-lockdown-gen_lockdown_nodejsmjs) | `--frozen-intrinsics` generation for prototype pollution defense |
| [5. Custom Node.js Network Lockdown (Levels 1–3)](#5-custom-nodejs-network-lockdown-levels-13) | Pre-boot hooks + `--permission`, `SEA` binary bundles, C++ source build |

---

## 1. Code Promotion Guard (`libcd_guard.mjs`)

`lib-change-descent` runs as a resident monitoring engine (`+resident`) across up to 21 storage volumes. To protect production channels (`src-mjs.main/`, `src-zig.main/`) and prevent automated bots, background scripts, or AI agents from overwriting `main` or triggering unauthorized promotions, all promotion operations are gated behind **`local/tool/libcd_guard.mjs`**.

### The 3-Layer Guard Architecture

`libcd_guard.mjs` implements a zero-dependency (`node:crypto` + `node:fs`) challenge-response system:

```text
+-----------------------------------------------------------------------+
| LAYER 1: Offline Master Secret (`local/.secret`)                      |
| - 256-bit high-entropy hex key created on first setup                 |
| - Strictly gitignored (`.gitignore`) and restricted to `0600` access |
+-----------------------------------------------------------------------+
                                   |
                                   v
+-----------------------------------------------------------------------+
| LAYER 2: Dual Challenge Generation (TOTP + Machine-Bound Hardware)    |
| - Time-Windowed TOTP PIN (`RFC 6238`): 6 digits changing every 30s    |
|   (Verify out-of-band on offline phone / YubiKey / authenticator)     |
| - Hardware-Bound PIN: HMAC-SHA256(`secret + hostname + username`)     |
+-----------------------------------------------------------------------+
                                   |
                                   v
+-----------------------------------------------------------------------+
| LAYER 3: Anti-Robot Rate Limiting & Constant-Time Verification        |
| - `crypto.timingSafeEqual` prevents side-channel timing attacks       |
| - `var/promote.lock` enforces a 60-second cooldown on failed checks   |
+-----------------------------------------------------------------------+
```

---

## 2. Maintainer Promotion Workflow

### A. Initializing the Master Secret

```powershell
node local/tool/libcd_guard.mjs --generate-secret
```

*Output Example:*
```text
[GUARD] Secret initialized (`local/.secret`): fa7458df...
[GUARD] Current TOTP PIN: 208114
[GUARD] Current Hardware PIN: 125978
```

> [!IMPORTANT]
> **Out-of-Band Setup:** Import the hex key stored in `local/.secret` into an offline authenticator app (Google Authenticator, Bitwarden, YubiKey) so challenge PINs stay independent of the local machine.

### B. Authorizing & Promoting Changesets (`dev` $\rightarrow$ `main`)

Use the maintainer promotion CLI (`local/maintainer/libcd_promote.mjs` + `local/maintainer/libcd_changeset.mjs`), which checks 2p import dependencies, optionally runs pre/post battle tests (`--verify`), and gates writes behind `libcd_guard.mjs`:

```powershell
# Inspect pending changeset between .dev and .main
npm run promote -- --list --lang all

# Dry-run selection and 2p dependency check
npm run promote -- --files lib/arg/libcd_arg.mjs,config/libcd_constants.mjs --dry-run

# Verify under CPU/disk/quantity emulation and promote with PIN
npm run promote -- --files lib/arg/libcd_arg.mjs --verify --pin 208114
```

You can also invoke `libcd_guard.mjs` directly to verify a PIN:

```powershell
node local/tool/libcd_guard.mjs --pin 208114
```

*On success:*
```text
[GUARD] Authorization Verified. Code promotion authorized.
```

### C. Lockout Cooldown (`var/promote.lock`)

If an incorrect or expired PIN is supplied:
1. Verification aborts immediately (`[GUARD] Authorization failure: invalid PIN`).
2. A timestamp lock is written to `var/promote.lock`.
3. Any subsequent attempts (even with the correct PIN) during the **60-second lockout window** fail with `[GUARD] Rate limit active: promotion cooldown in effect (60s lockout)`.

---

## 3. Local Utility Scripts (`local/sh/`)

Maintainer shell and batch utilities live in `local/sh/`:
- `local/sh/dir_to_vfs.cmd` — Windows script mounting a directory or archive via Node core `node:vfs` (`--experimental-vfs --vfs-load`).
- `local/sh/dir_to_vfs.sh` — POSIX shell equivalent.
- `local/sh/gen_lockdown_node.cmd` / `.sh` — Generates locked-down resident launch scripts.
- `local/sh/run_resident.cmd` — Generated resident runtime launcher.

Utility scripts performing irreversible volume or release actions invoke `libcd_guard.mjs --pin <PIN>` before proceeding.

---

## 4. Boot-Time Intrinsics Lockdown (`gen_lockdown_nodejs.mjs`)

While `lib-change-descent` uses `var` in hot local scopes for V8 mechanical sympathy ([DESIGN_MOMENTUM.md](.ai/DESIGN_MOMENTUM.md)), long-running resident processes protect built-in prototypes (`Object.prototype`, `Array.prototype`, `Function.prototype`) at boot time via `--frozen-intrinsics`:

```powershell
node local/tool/gen_lockdown_nodejs.mjs --target windows --out local/sh/run_resident.cmd
```

*(Note: `osx`/`darwin` targets are unsupported and rejected by `gen_lockdown_nodejs.mjs`.)*

---

## 5. Custom Node.js Network Lockdown (Levels 1–3)

To guarantee that resident `lib-change-descent` processes cannot initiate outbound or inbound network connections (`node:net`, `node:http`, `fetch`, `node:dns`), three runtime hardening levels are supported:

### Level 1: Pre-Boot Interceptors & Native Permission Flag (`1p` Zero-Compile)

Primary mechanism: **`local/tool/libcd_net_lockdown.mjs`**, loaded before application code via `--import`:
1. **Strips Global Network Intrinsics:** Deletes/overrides `globalThis.fetch`, `globalThis.WebSocket`, and `globalThis.EventSource` to throw immediate access errors.
2. **ESM & CJS Resolution Interceptors:** Registers `node:module` `register()` (ESM) and `Module._load` (CJS) hooks blocking `node:net`, `node:http`, `node:https`, `node:dgram`, `node:dns`, and `node:tls` (`[NET_LOCKDOWN] Access denied to network module`).
3. **Preserves High-Speed Primitives:** `node:fs`, `node:crypto`, `node:buffer` / `SharedArrayBuffer`, `node:path`, `node:os`, `node:url`, `node:events`, and Wasm run at full unboxed speed.

Generated launcher (`local/sh/run_resident.cmd`):
```bat
@echo off
set NODE_OPTIONS=--frozen-intrinsics --no-warnings --import ./local/tool/libcd_net_lockdown.mjs
node "src-mjs.main/libcd_main.mjs" %*
```

Hardened invocation with Node's native permission model:
```powershell
node --permission --allow-fs-read=* --allow-fs-write=* --allow-fs-vfs --allow-worker --frozen-intrinsics --experimental-vfs --import ./local/tool/libcd_net_lockdown.mjs src-mjs.main/libcd_main.mjs
```
(`--permission` blocks network and child process access at the C++/V8 level while `--allow-fs-vfs` and `--allow-worker` keep core `node:vfs`, `SharedArrayBuffer`, and Wasm active.)

### Level 2: Single Executable Application (`SEA`) Binary Bundle

Package the locked-down environment into a standalone binary (`var/build/libcd_resident.exe`):
1. Create `sea-config.json` (`"main": "src-mjs.main/libcd_main.mjs"`, `"output": "var/build/sea-prep.blob"`, `"disableExperimentalSEAWarning": true`, `"useSnapshot": false`).
2. Generate blob: `node --experimental-sea-config sea-config.json`
3. Copy `node.exe` to `var/build/libcd_resident.exe` and inject `sea-prep.blob` with `postject` alongside `--frozen-intrinsics` / `libcd_net_lockdown` boot options.

### Level 3: Custom C++ Source Compilation (`--without-ssl --without-net`)

For physical removal of network socket handles from Node.js (`v22+`) at compile time:
1. Configure source build: `./configure --without-npm --without-ssl --without-intl --without-node-snapshot`
2. In `src/node_builtins.cc` and `src/node_options.cc`, strip/undefine `net`, `http`, `https`, `tls`, `dgram`, and `dns`.
3. Compile (`make -j$(nproc)` / `vcbuild.bat`) to yield a pure filesystem, crypto, and Wasm binary.
