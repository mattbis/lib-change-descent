# Canonical Project Roadmap (`lib-change-descent`)

This is the single canonical roadmap for `lib-change-descent` (`0.0.1`), unifying the maintainer sequence, phase milestones, active design backlog, and early architectural constraints.

## Jump Table

| Section | Focus |
| :--- | :--- |
| [Maintainer Strategic Sequence](#maintainer-strategic-sequence) | High-level order of operations (`MJS Core` $\rightarrow$ `Config/Schemas` $\rightarrow$ `Zig` $\rightarrow$ `Hardening` $\rightarrow$ `Release`) |
| [Phase 1: Pure JS Core & Zero-GC Foundation](#phase-1-pure-js-core-src-mjsdev--zero-gc-foundation) | `SharedArrayBuffer` pools, `NODE_STRIDE`, cache-line padding, `self_check` |
| [Phase 2: Decent Descent Float Hash Engine](#phase-2-decent-descent-float-hash-engine) | $[0,1)$ float hashing, species adaptation, micro-pause operation lifecycle |
| [Phase 3: Native Zig Subprocess Integration](#phase-3-native-zig-subprocess-integration-src-zigdev) | Windows USN Journal, Linux `fanotify`, `0xCDCD` binary protocol & MJS parity |
| [Phase 4: Dual Surface, Composable Pipelines & Verification](#phase-4-dual-surface-composable-pipelines--verification) | Tree-shaking, "String Trick" dynamic compilation, `imut_log`, benchmarks |
| [Phase 5: Resident Hardening & Production Releases](#phase-5-resident-hardening--production-releases) | Entrypoints, `--frozen-intrinsics`, `.main` channel promotion, SEA bundles |
| [Active Design Backlog & Open Questions](#active-design-backlog--open-questions) | Maintainer TODOs, `wmic` replacement, PQ queue, ULIDs, op recovery, git hooks |
| [Early Constraints Archive](#early-constraints-archive) | Preserved foundational constraints and early WIP notes |

---

## Maintainer Strategic Sequence

1. **Pure Node.js Core (`src-mjs.dev`):** Get a working, self-consistent Node.js core across volumes for daily scripts and automation.
2. **Schema-Generated Configuration & Formats:** Standardize `etc/` and `config/` schemas, volume registries (`LIBCD_VOLE_MASK`), and manifest exchange formats.
3. **Native Zig Engine (`src-zig.dev`):** Build native OS journal readers and low-level tooling in Zig (`parity`, `primary`, and `secondary` integration modes alongside the mandatory standalone MJS fallback).
4. **Resident Process Hardening & Composable Pipelines:** Lock down long-running resident isolates (`doc/security.md`) while keeping hot execution loops fast via Dynamic Function Composition (`doc/.ai/DESIGN_MOMENTUM.md`).
5. **Production Releases (`src-mjs.main` / `src-zig.main`):** Gate promotions via `local/tool/libcd_guard.mjs`, package standalone binaries / `esbuild` freeze banners, and run continuous multi-drive verification.

---

## Phase 1: Pure JS Core (`src-mjs.dev`) & Zero-GC Foundation

**Goal:** Complete the native Node.js (`1p/2p`) shared memory pool and verify zero-allocation assumptions.

- [x] **Shared Memory Accessors (`node_buffer`):** `node_create_accessor` (`src-mjs.dev/lib/node/libcd_struct_offset_manager.0.mjs`) reading/writing 32-byte `NODE_STRIDE` structs in `SharedArrayBuffer` via `Atomics` (`u8_view`, `i32_view`, `bi64_view`).
- [x] **Cache-Line Padding for Control Buffers:** `CONTROL_SLOT_SIZE = 64` bytes per worker slot in `control_buffer` to prevent false sharing across polling workers.
- [x] **`libcd_self_check.0.mjs` & Invariant Verification:** Behavioral verification suite (`npm run self_check`) validating buffers, Vole Masks, security invariants, sessions, and executor orchestration.
- [x] **Interned `string_heap` & Page Allocator Wiring:** `libcd_string_heap.mjs` (`stringheap_intern_bytes`, `libcd_StringHeap`) stores/compares null-terminated UTF-8 byte slices in `SharedArrayBuffer` with open-addressed TypedArray deduplication (zero `TextDecoder` on hot paths), and `libcd_struct_offset_manager.0.mjs` provides cached multi-page `node_accessor`, `node_create_paged_accessor`, and `node_pool_*` allocation.
- [x] **BLAKE3 Node ID Routine:** `node_id()`, `node_hash_i31()`, `node_hash_equals()`, and `node_hash_fast32()` implemented in `src-mjs.dev/lib/node/libcd_node_hash.mjs` using vendored `@huggingface/blake3-wasm` directly over `Uint8Array` slices.

---

## Phase 2: Decent Descent Float Hash Engine

**Goal:** Implement the mathematical float hashing engine in the $[0,1)$ domain across all volume species (`Fixed`, `Volatile`, `Virtual`). See [doc/project_descent_hash.md](project_descent_hash.md).

- [x] **Node & Directory Fractional Hashing:** Irrational scaling constants ($K_1 \dots K_4$) and fractional extraction (`descenthash_fract`, `descenthash_compute_single`, `descenthash_compute_node`, `descenthash_compute_descent`) in `src-mjs.dev/lib/internal/hash/libcd_descent_hash.mjs`.
- [x] **Volume Species Adaptation (`src-mjs.dev/lib/storage/`):**
  - *Fixed Volumes (SSD/HDD):* $O(1)$ incremental parent hash bubbling (`descenthash_update_bubble`).
  - *Volatile Volumes (RAM Disk / USB):* Stochastic rolling probe sampling (`descenthash_probe_volatile`).
- [x] **Operation Lifecycle & Micro-Pauses:** `try { ... } catch` retry boundaries and `libcd_micro_pause` yields (`+bg`, `+fg`, `-nolimits`) in `libcd_operation.mjs`.
- [ ] **Virtual Volumes & Deterministic Aggregation:** Lazy dirty-bit propagation for virtual/overlay volumes and strict ascending node-ID summation across multi-threaded scans.

---

## Phase 3: Native Zig Subprocess Integration (`src-zig.dev`)

**Goal:** Achieve maximum mechanical sympathy via native OS kernels for near-zero CPU overhead change monitoring while keeping pure MJS working standalone. See [doc/os_journal.md](os_journal.md).

- [ ] **Windows NTFS USN Journal Reader (`src-zig.dev/journal_reader.zig`):** Skeleton implemented (`CreateFileW`, `FSCTL_QUERY_USN_JOURNAL`, `FSCTL_READ_USN_JOURNAL`, `0xCDCD` `LibcdEventHeader` packing); finalize live streaming, CLI framing, and error handling.
- [ ] **Linux VFS Stream & `fanotify` Hook:** Implement `fanotify_init(FAN_CLASS_CONTENT | FAN_NONBLOCK)` and `FAN_MARK_FILESYSTEM` emitting the identical `0xCDCD` binary layout.
- [ ] **MJS Stream Consumer (`libcd_os_journal.mjs`) & Unprivileged Fallbacks:** Replace the current stub error in `src-mjs.dev/lib/os/libcd_os_journal.mjs` with the sliding-window binary parser (`0xCDCD`), and ensure seamless downgrade to `libcd_os_fs.mjs` / Node core `node:vfs` (`libcd_vfs.mjs`) when kernel elevation is unavailable.
- [ ] **Zig Parity (`primary` / `secondary`):** Align Zig and MJS implementations so native Zig helpers can run either as the primary reader or secondary accelerator without breaking MJS standalone parity.

---

## Phase 4: Dual Surface, Composable Pipelines & Verification

**Goal:** Lock in tree-shaking, dynamic pipeline compilation, immutable manifest logging, and benchmarking.

- [ ] **Dual Surface Tree-Shaking Verification:** Verify bundling standalone functional primitives (`dispatch_start_scan.call(ctx)`) strips `DiskWorkerClient` / `DiskWorkerRuntime` class wrappers.
- [ ] **Dynamic Function Composition ("The String Trick with Context"):** Implement `new Function('ctx', ...)` pipeline compilation in `libcd_operation.mjs` so filter checks, offset reads, and hashing compile into flat monomorphic loops without per-step call frames (see [doc/.ai/DESIGN_MOMENTUM.md](.ai/DESIGN_MOMENTUM.md)).
- [x] **Immutable Manifest Storage (`libcd_storage_io` & `libcd_imut_log_worker.mjs`):** Implemented `libcd_storage_io.mjs` (`storage_record`, `storage_write`, `storage_read`, `storage_append_frame` / `storage_read_frames`, `storage_tmp` over `node:vfs`, `libcd_StorageIO`) and wired `imut_log` worker `FLUSH_THRESHOLD` / `DRAIN` / `SET_TARGET` binary frame persistence.
- [ ] **Schema-Generated Configuration & CLI Flags:** Consolidate `etc/` and `config/` schemas atop the versioned constants router (`libcd_constants.mjs` / `libcd_constants.0.mjs`), retention aging defaults (e.g., 30d / 3m / 1y / 3y / 25y compression lifecycle), and `--verbose 0..5` / `--debug 0..5` / `--severity` flags.
- [ ] **Benchmarking & Stress Testing:** Benchmark memory allocation, GC pressure, and scan throughput against `chokidar` and `node:fs` across 1,000,000+ simulated filesystem nodes.

---

## Phase 5: Resident Hardening & Production Releases

**Goal:** Finalize public runtime entrypoints and promote hardened code into `.main` channels.

- [x] **Resident Process Security Foundation:** `Object.create(null)` / `Map` registries, `Object.freeze` constant tables, `arg_get_opt` safe extraction, `--frozen-intrinsics` boot generation, `libcd_net_lockdown.mjs`, and `+gate` PIN / AST pathway verification.
- [ ] **Runtime Entrypoints (`src-mjs.dev/main/libcd_main.mjs`):** Implement `_main_resident`, `_main_standalone`, and profile modifier dispatch (`+bg`, `+fg`, `+resident`, `-nolimits`).
- [ ] **Production Channel Promotion (`src-mjs.main` / `src-zig.main`):** Promote validated modules via `local/tool/libcd_guard.mjs`, configure `esbuild` isolate-freeze banners, and verify `SEA` standalone binary builds (`doc/MAINTAINER.md`).

---

## Active Design Backlog & Open Questions

Preserved maintainer notes and architectural issues to resolve as development continues:

- **`wmic` Removal & Controller Awareness:** `wmic` is deprecated/being removed on modern Windows; replace with a long-lasting OS API / `stat` + controller-aware discovery without trusting motherboard/controller SSD-vs-HDD claims blindly.
- **ULID over UUID:** Replace hyphenated UUIDs with a static ULID dependency and factor lexical/time-sorted IDs into node/session optimization.
- **Tree Node Value System:** Revisit how nodes in the tree can carry general data or an alternate value system rather than assuming a single rigid shape; review bundle order and tighten overly long snake_case function names with clearer local scope.
- **Operation Recovery, Session & Context Alignment:** Clarify boundaries between persistent `db`, `session`, and runtime `ctx` so operation recovery (`rescue` inside op wrappers under `+safe`) works reliably across exhaustive operands without clashing asserts or brittle stop/resume state. See [doc/mutex_and_db_control.md](mutex_and_db_control.md) for `control_buffer` mutex conditions, non-blocking UI DB controls (`REBUILD_DB`, `COMPACT_DB`, `VERIFY_DB`, `STATUS`), and atomic persistence.
- **Stateful Volatile Priority Queue (`pq`):** Design a stateful volatile queue (`pq`) that tracks stalled/contested operations, aborts them cleanly after a threshold, and defers them to a "when seen again" queue with backpressure communication to the client so live descent can parse the disk node tree when the volume returns.
- **Variable Search Syntax, Inference Engine & `pq` Search Constructs:** Progressive Everything-class search modes (`LITERAL` $\rightarrow$ `FUZZY` $\rightarrow$ `GLOB` $\rightarrow$ `GOOGLE` $\rightarrow$ `BOOLEAN_EXPR` $\rightarrow$ `REGEX` $\rightarrow$ `DESCENT` $\rightarrow$ `CONSTRUCT`) driven by `lkman.tool`, dynamically classified by a Google-inspired inference engine and executed via `pq`-scheduled `SearchConstruct`s + Dynamic Function Composition. See [doc/search.md](search.md).
- **Single $K$ Constant & Magnitude Scaling:** Question whether a single $k$ constant in the sparse float domain makes unsafe assumptions about disk contents; investigate magnitude-scaling $k$ values and clearly defining when a full scan is required.
- **Abrupt Termination & Smaller Footprint:** Harden against abrupt process termination, trim overall footprint/bundle size, shrink release signing keys, and review how `guard` is protected.
- **Module Scope vs. Session Scope:** Move remaining module-scoped state into explicit `session` / `ctx` scopes so parallel sessions never collide.
- **Git Hooks & Channel Locks:** Enforce hooks preventing direct commits to `main` or `src-*.main` / `src-*.testing` without being on the proper branch and passing release checks.
- **Zero-Dependency PostgreSQL (`pg`) Implementor Sub-Project:** Build a standalone zero-dependency PostgreSQL wire-protocol driver in the future, pluggable into `libcd_db_interface.mjs` via `db_register_driver('pg', driver)` without adding `node_modules` bloat to the core library.

---

## Early Constraints Archive

Foundational principles preserved from initial repository notes:

- Load and execute only the very minimum required per operation — no enterprise-style wrapper bloat around constructors, runtime scopes, constants, or handles.
- Strictly separate `invariant()` assertions (non-operation setup and raw memory invariants) from operation-controlled code running inside `try { ... } catch` with `retry()` up to failure thresholds.
- Keep everything simple and exact (`no-TypeScript` output mangling, zero-GC hot paths).
- Bound memory scale (`max views`, `node count`, `heap size`) with cache aging/clearing for massive multi-volume profiles.
- Codify behavioral byte masks (`LIBCD_VOLE_MASK`) as mechanical descriptors controlling runtime behavior.
