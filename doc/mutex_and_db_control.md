# Mutex Conditions, Non-Blocking UI & DB Control (`lib-change-descent`)

## Jump Table

| Section | Focus |
| :--- | :--- |
| [1. Design Goals (Avoiding Startup Rebuilds & UI Lockups)](#1-design-goals-avoiding-startup-rebuilds--ui-lockups) | Incremental DB, durable config, first-class UI controls, worker isolation |
| [2. `control_buffer` Cache-Line Layout](#2-control_buffer-cache-line-layout) | 64-byte slots (`CONTROL_SLOT_SIZE`), `CTRL_SLOT`, `CTRL_WORD`, `CTRL_FLAG` |
| [3. Mutex Conditions & Rules](#3-mutex-conditions--rules) | Non-blocking UI `try_lock`, bounded worker `wait_lock`, owner-checked unlock, stale reclaim |
| [4. First-Class Frontend DB Control Surface](#4-first-class-frontend-db-control-surface) | `REBUILD_DB`, `COMPACT_DB`, `VERIFY_DB`, `STATUS` via Dual Surface API |
| [5. Durable Atomic Config & DB Persistence](#5-durable-atomic-config--db-persistence) | Temp-file + atomic `renameSync` in `libcd_storage_io.mjs` |

---

## 1. Design Goals (Avoiding Startup Rebuilds & UI Lockups)

Traditional single-executable desktop indexers often suffer from four compounding failures:
1. **Full DB rebuild on OS startup:** Discarding or re-crawling the entire index on boot instead of resuming incrementally and relocating stale paths (`libcd_populate.mjs`).
2. **Brittle config & DB loss:** Writing config/DB files in-place so an abrupt termination or power loss truncates both the database and user configuration.
3. **Hidden DB controls:** Burying rebuild/compact/verify actions deep inside modal options dialogs instead of exposing a simple, top-level control surface.
4. **Single-process UI lockups:** Running full scans or DB rebuilds on the UI thread, freezing the frontend whenever the index is busy.

`lib-change-descent` eliminates these by isolating disk/DB work in Worker Isolates (`libcd_DiskWorkerRuntime.mjs`), exposing direct top-level controls on `DiskWorkerClient` (`libcd_DiskWorkerClient.mjs`), persisting records atomically (`libcd_storage_io.mjs`), and coordinating shared memory (`node_buffer`, `string_heap`) through **non-blocking `Atomics` mutex conditions** in `libcd_worker_mutex.mjs`.

---

## 2. `control_buffer` Cache-Line Layout

To prevent CPU cache-line false sharing across polling workers, `control_buffer` (`SharedArrayBuffer`) is partitioned into 64-byte slots (`CONTROL_SLOT_SIZE = 64` in `src-mjs.dev/lib/node/libcd_struct_offset_manager.0.mjs`, equal to 16 `Int32` words per slot):

| Word Offset | Constant (`CTRL_WORD`) | Purpose |
| :--- | :--- | :--- |
| `0` | `MUTEX_LOCK` | `0` (`MUTEX_OWNER.NONE`) or active `owner_id` (`MAIN_UI = 1`, `WORKER_BASE = 2+`) |
| `1` | `EPOCH` | Monotonic counter incremented on every unlock/reclaim for lock-free reader checks |
| `2` | `FLAGS` | Atomic bitmask (`CTRL_FLAG`: `PAUSE`, `ABORT`, `REBUILD_PENDING`, `REBUILD_ACTIVE`, `COMPACT_ACTIVE`, `DIRTY`) |
| `3` | `WAITERS` | Active worker count sleeping on `Atomics.wait` |
| `4` | `ACQUIRED_LO` | Low 32 bits of acquisition timestamp (`Date.now()`) |
| `5` | `ACQUIRED_HI` | High 32 bits of acquisition timestamp (`Date.now()`) |

- **Slot 0 (`CTRL_SLOT.DB`):** Global DB / config / rebuild mutex and lifecycle flags.
- **Slots `1..N` (`CTRL_SLOT.WORKER_BASE + i`):** Per-worker control slots.

---

## 3. Mutex Conditions & Rules

Implemented in [`src-mjs.dev/lib/worker/libcd_worker_mutex.mjs`](../src-mjs.dev/lib/worker/libcd_worker_mutex.mjs):

1. **Main / UI Thread MUST Never Block (`worker_mutex_try_lock`):**
   - The Main/UI thread never calls `Atomics.wait` (which freezes the event loop and is forbidden on browser main threads).
   - UI and client callers use `worker_mutex_try_lock(control_buffer, slot_id, owner_id)` for $O(1)$ CAS acquisition and `worker_mutex_status(control_buffer, slot_id)` for lock-free status inspection.
2. **Worker Isolates Use Bounded Waits (`worker_mutex_wait_lock`):**
   - Background workers may wait via `worker_mutex_wait_lock(control_buffer, slot_id, owner_id, { timeout_ms })`.
   - `worker_mutex_wait_lock` refuses to run on `isMainThread` (`reason: 'main_thread_forbidden'`), bounds sleep intervals, and aborts immediately if `CTRL_FLAG.ABORT` is set.
3. **Exclusive DB Mutation & Contention Rejection:**
   - `REBUILD_DB`, `COMPACT_DB`, and `VERIFY_DB` in `libcd_DiskWorkerRuntime.mjs` acquire `CTRL_SLOT.DB` via `worker_mutex_try_lock` and release it in `try { ... } finally { ... }`.
   - If the DB mutex is already held, concurrent rebuild/compact requests return `{ ok: false, busy: true, owner, epoch }` immediately instead of corrupting `node_buffer` or queueing duplicate rebuilds.
4. **Owner-Checked Release (`worker_mutex_unlock`):**
   - Only the current `owner_id` can release the lock (`Atomics.compareExchange`), preventing one worker from accidentally unlocking another worker's critical section.
5. **Crash & Hang Recovery (`worker_mutex_reclaim_stale`):**
   - If a worker terminates abruptly while holding a mutex, `worker_mutex_reclaim_stale(control_buffer, slot_id, stale_ms)` compares `Date.now() - acquired_ts` against `stale_ms` and reclaims the lock atomically via CAS, preventing permanent deadlock on restart.

---

## 4. First-Class Frontend DB Control Surface

Instead of burying DB controls in options, `libcd_worker_op.mjs`, `libcd_DiskWorkerClient.mjs`, and `libcd_DiskWorkerRuntime.mjs` expose direct Dual Surface controls:

| Op (`PROTOCOL_OP`) | Functional Primitive | `DiskWorkerClient` Method | Runtime Behavior |
| :--- | :--- | :--- | :--- |
| `REBUILD_DB` (`4`) | `dispatch_rebuild_db(target, opts)` | `client.rebuild_db(opts)` | Acquires `CTRL_SLOT.DB` mutex, sets `CTRL_FLAG.REBUILD_ACTIVE`, runs rebuild, releases in `finally` |
| `COMPACT_DB` (`5`) | `dispatch_compact_db(target, opts)` | `client.compact_db(opts)` | Acquires `CTRL_SLOT.DB` mutex, sets `CTRL_FLAG.COMPACT_ACTIVE`, compacts, releases in `finally` |
| `VERIFY_DB` (`6`) | `dispatch_verify_db(target, opts)` | `client.verify_db(opts)` | Incremental stale-link/path verification under `CTRL_SLOT.DB` mutex (no full rebuild) |
| `STATUS` (`7`) | `dispatch_status(target)` | `client.status()` | Returns scan state + `worker_mutex_status` snapshot without blocking |
| `PAUSE` / `RESUME` / `TERMINATE` | `dispatch_pause` / `resume` / `terminate` | `client.pause()` / `resume()` / `terminate()` | Sets/clears `CTRL_FLAG.PAUSE` and `CTRL_FLAG.ABORT` atomically in `control_buffer` |

---

## 5. Durable Atomic Config & DB Persistence

In [`src-mjs.dev/lib/storage/libcd_storage_io.mjs`](../src-mjs.dev/lib/storage/libcd_storage_io.mjs), `storage_write()` writes to a temporary file (`<target>.<pid>.<ts>.tmp`) and atomically replaces the target via `renameSync()` by default (`atomic: true`). Combined with checksummed append-only `DCMF` frames (`storage_append_frame`), abrupt process termination never leaves a truncated config or DB file.
