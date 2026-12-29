# Library Structure, Channels, Logging & Testing (`lib-change-descent`)

## Jump Table

| Section | Focus |
| :--- | :--- |
| [Repository Layout & Channels](#repository-layout--channels) | `.dev`, `.main`, `.testing`, `mjs` vs `zig` separation, commit rules |
| [Module Map & Design Notes](#module-map--design-notes) | Directory responsibilities, `etc/release`, `node`, `session`, `tool/descend` |
| [Naming & Import Discipline (`1p`/`2p`/`3p`)](#naming--import-discipline-1p2p3p) | Space-prefixed functions, import categorization, vendored BLAKE3 WASM |
| [Configuration, Retention & CLI Flags](#configuration-retention--cli-flags) | Configurable root paths, retention aging, `--verbose`/`--debug` |
| [Logging Architecture](#logging-architecture) | `chalkpack`/console, `imut_log` immutable manifest, user logs, `+send_debug` |
| [Behavioral Testing & Invariant Philosophy](#behavioral-testing--invariant-philosophy) | `node --test`, zero runtime error expectation, canaries (`0xAA`), `self_check` |
| [OS Journal & Concurrency](#os-journal--concurrency) | Threaded non-locking USN/`fanotify` workers over `SharedArrayBuffer` |

---

## Repository Layout & Channels

```text
lib-change-descent/
├── README.md                              # Project overview & documentation jump table
├── GEMINI.md / AGENTS.md                  # AI jump table & redirect
├── build.zig / build.zig.zon              # Zig build manifest (libcd-journal)
├── package.json                           # Scripts (self_check, local, lockdown, dev, lint)
├── local/                                 # Maintainer tooling (guard, firewall, net lockdown, sh/)
├── doc/                                   # Canonical project & AI documentation
├── src-mjs.dev/                           # Active development (MJS)
│   ├── config/                            # Constants & configuration precedence
│   ├── etc/release/                       # Release-level filters, config & magic numbers
│   ├── lib/                               # Core modules (arg, host, internal, node, os, render, runtime, schema, session, storage, test, vfs, worker)
│   ├── log/                               # Logging interface
│   ├── main/                              # Primary entrypoints (_main_resident, _main_standalone)
│   ├── tool/descend/                      # Descent inspection CLI tooling
│   └── 3p/                                # Vendored third-party packages (blake3-wasm)
├── src-zig.dev/                           # Active development (Zig)
├── src-mjs.main/                          # Production channel (MJS) — guard-gated
├── src-zig.main/                          # Production channel (Zig) — guard-gated
└── test/                                  # Verification & emulation suites against .dev and .main
    ├── src-mjs.dev/                       # Load/CPU/disk/quantity emulation & dev tests
    ├── src-mjs.main/                      # Smoke checks for promoted MJS modules
    ├── src-zig.dev/                       # Zig unit tests (`test_all.zig`)
    └── src-zig.main/                      # Promoted Zig channel checks
```

### Channel Rules (`.dev` / `.main` & `test/`)

- **`src-mjs.dev` / `src-zig.dev`:** Active development, prototypes, and fast iteration.
- **`src-mjs.main` / `src-zig.main`:** Stable, hardened, production-ready modules. Direct commits to `main` or `.main` channels are **forbidden** outside the guarded maintainer promotion workflow (`local/maintainer/libcd_promote.mjs` — see [doc/MAINTAINER.md](MAINTAINER.md)).
- **`test/`:** Dedicated verification harnesses, CPU/disk/quantity emulation suites, and behavioral tests targeting `.dev` and `.main` for each language.
- Keep language concerns separated across `mjs` and `zig` channels.

---

## Module Map & Design Notes

Notes consolidated from internal module stubs:

- **`src-mjs.dev/`:** Initial and actively maintained pure Node.js implementation.
- **`src-mjs.dev/etc/release/`:** Release configuration that prevents unnecessary/sensitive OS paths from being probed. Must act as a "good citizen" (avoiding patterns that trip endpoint security) while allowing user config layers in precedence order to skip unwanted paths via connected apps.
- **`src-mjs.dev/lib/` (Hardware Skepticism):** No construct may assume a drive is what the motherboard or controller claims it is — controllers routinely misreport HDDs as SSDs.
- **`src-mjs.dev/lib/node/`:** A node (`AbstractNode` / `Node` / `NODE_STRIDE`) is intentionally abstract; here it targets the filesystem, but the memory layout and hashing logic remain reusable.
- **`src-mjs.dev/lib/session/`:** Re-establishes the parallel, resumable session model where `ctx` is the runtime data blob. Sessions track in-flight work so abrupt process termination can stop corruption and resume operations safely without requiring strict global ordering for most ops.
- **`src-mjs.dev/tool/descend/`:** CLI tool to inspect and descend recorded state ("what happened").
- **`src-mjs.dev/lib/vfs/`:** Delegates virtual filesystem mounts (`MemoryProvider`, `RealFSProvider`, `ComposableProvider`, `ZipProvider`) to Node.js built-in `node:vfs` (`--experimental-vfs`) rather than maintaining a custom VFS implementation.
- **`src-mjs.dev/lib/internal/op/`:** Operation pipeline engine — executes only the steps required (`async`, `worker`, `sync`) bound via `ctx` (`host_id()` / `computer_id()` optimization opportunities noted).

---

## Naming & Import Discipline (`1p`/`2p`/`3p`)

### Space-Prefixed Function Naming

Functions exported within a module must be prefixed after their module/space path:
- In `libcd_volume.mjs`: `volume_imprint`, `volume_has_mask`, `volume_add_mask`, `volume_clear_mask` (not generic `clear_mask` or `imprint`).
- In `libcd_descent_hash.mjs`: `descenthash_compute_single`, `descenthash_fract` (not `compute_single_hash`).

This keeps every function globally distinct, `grep`-searchable, and traceable across hot paths and Dual Surface class wrappers.

### Import Denotation (`// 1p`, `// 2p`, `// 3p`)

Categorize module imports with explicit group comments:
- `// 1p` (First-Party): Core runtime built-ins (`node:fs`, `node:path`, `node:test`, `node:assert`, `node:worker_threads`).
- `// 2p` (Second-Party): Internal `lib-change-descent` modules (`../self_check/libcd_self_check.mjs`, `../storage/libcd_volume.mjs`).
- `// 3p` (Third-Party): Static packages vendored directly under `src-mjs.dev/3p/` (zero runtime `node_modules` bloat).

#### Vendored `3p` Dependency: BLAKE3 WASM

`src-mjs.dev/3p/hugging-face-blake3-wasm/` provides zero-install binary hashing (`blake3`, `blake3Hex`, `createHasher`) directly on `Uint8Array` slices without string decoding:

```javascript
// 3p
import { blake3, blake3Hex, createHasher } from '../../3p/hugging-face-blake3-wasm/build/release.js'

const hash_u8 = blake3(uint8_slice)
const hasher = createHasher()
hasher.update(chunk)
const digest = hasher.finalize()
```

---

## Configuration, Retention & CLI Flags

- **Configurable Root Paths:** All storage/log/DB paths are configurable from a single root or diverted individually.
- **Retention & Aging:** Default config targets 3-year record retention with periodic background compaction/compression (`SQLite` or `pg`, or filesystem config when unconfigured; open design question in [ROADMAP.md](ROADMAP.md) on tiered aging windows: 30d / 3m / 1y / 25y).
- **Verbosity Defaults:** Default `--verbose` and `--debug` levels stay low; only the manifest is always stored when unconfigured, while user logs capture session actions.
- **Planned CLI Flags:** `--verbose 0..5`, `--debug 0..5`, `--severity` (meta-flag mapping to `-dv`).

---

## Logging Architecture

### `chalkpack` or `console`

CLI output *is* the user-facing log when running interactively. Third-party or agent output stays minimal because the system logs structured, dated, rotated streams automatically.

### `imut_log` (Immutable Manifest)

- Uses consistent formatting and direct `post(make_entry(...))` calls (`src-mjs.dev/lib/internal/imut_log/`).
- Records **core operations, external OS calls, and low-level lifecycle milestones** (`OS_CALL`, `SESSION`, etc.) — **not** high-frequency timed operations or per-file noise, because a test or scan run can span hours.
- Always active regardless of user verbosity settings so historic manifest data remains harvestable for debugging and forensics.

### User Logs & `+send_debug`

- Streamed via built-in `node:fs` primitives; when `+trace`, `+debug`, or `+verbose` is active, output is voluminous (best stored compressed or on a single-file mountable filesystem).
- **`+send_debug`:** Optional diagnostic mode dispatching structured snapshots, memory canary dumps, or invariant failure manifests to a configured collection target on unexpected faults.

---

## Behavioral Testing & Invariant Philosophy

- **Zero Runtime Error Expectation:** This library operates directly on `SharedArrayBuffer` pools and filesystem mechanics. Traditional unit tests that assert an error *throws* are discouraged — if a low-level memory operation throws, state is corrupted or the system is broken.
- **Behavioral Verification:** Tests allocate shared memory pages, run real or simulated workflows (`node --test` via `npm run self_check`), and assert that node strides, hashes, Vole Masks, security boundaries, and DB/session manifests match reality without drift or exceptions.
- **Invariants vs. Operations:**
  - `libcd_invariant.mjs` and `assert_*` modules (`run_pre_op_check`, `run_self_check`, `assert_alignment`, `_run_full_buffer_integrity_check`) guard memory layout and stride canaries (`0xAA` at reserved stride byte 3) during dev/alpha (`-D __LIBCD_DEV__`) — halts immediately on canary corruption or out-of-bounds drift.
  - Operation pipelines (`libcd_operation.mjs`) execute inside `try { ... } catch` boundaries with automatic `retry()` and `libcd_micro_pause` yields so transient OS I/O contention recovers gracefully.

---

## OS Journal & Concurrency

Because native OS journals (`NTFS USN` on Windows, `fanotify` on Linux) are the preferred monitoring mechanism, consumption must be **threaded and completely non-locking**. Dedicated worker runtimes (`src-zig.dev` + Worker Isolates) stream binary packets (`0xCDCD`) over stdio/`SharedArrayBuffer` without holding exclusive directory locks (`FILE_SHARE_READ | FILE_SHARE_WRITE`), freezing descriptors, or blocking the host application event loop. See [os_journal.md](os_journal.md) and [mutex_and_db_control.md](mutex_and_db_control.md) for `control_buffer` mutex conditions, non-blocking UI rules, and first-class DB controls.
