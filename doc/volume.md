# Volume Management & Vole Mask Structure (`libcd_Volume`)

This document defines the real-world volume design philosophy and the `LIBCD_VOLE_MASK` behavioral bitfields used in `src-mjs.dev/lib/storage/libcd_volume.mjs`.

## Jump Table

| Section | Focus |
| :--- | :--- |
| [1. Core Philosophy](#1-core-philosophy-sympathy-to-the-real-world) | Real-world hardware behavior & controller skepticism |
| [2. Volume Species (`LIBCD_VOL_SPECIES`)](#2-volume-species-libcd_vol_species) | `fixed`, `removable`, `temporary` |
| [3. Volume Types (`LIBCD_VOL_TYPE`)](#3-volume-types-libcd_vol_type--physical-drive-behaviors) | `ram`, `vm`, `ssd`, `hdd` physical behaviors |
| [4. Discovery Strategies (`LIBCD_VOL_DISCOVER_STRATEGY`)](#4-discovery-strategies-libcd_vol_discover_strategy) | `sequential`, `staggered`, `random_sample` |
| [5. OS Quirks & Identifiers](#5-os-quirks-drive-letters--identifiers) | Drive letter drift & fingerprinting |
| [6. Access Control Logs (`acl_log`)](#6-access-control-logs-acl_log--event-log-pollution) | Bubbling hangs vs. avoiding log pollution |
| [7. Ownership Manifests & Imprinting](#7-ownership-manifests--virus-scanners-lib_cdvolumeimprint) | `\libcd\var\db` imprints, retries, `+skip_fixed` |
| [8. Vole Mask Structure (`LIBCD_VOLE_MASK`)](#8-vole-mask-structure-libcd_vole_mask) | `acl`, `read`, `write`, `speed`, `activity` (`busy`/`maintain`), `history`, `time` |

---

## 1. Core Philosophy: Sympathy to the Real World

Define volume management with sympathy to the **REAL WORLD** we are addressing. Operating systems, bus controllers, and physical drives behave asymmetrically under load and under antivirus inspection — no construct may blindly trust what a motherboard or controller reports (controllers routinely misreport HDDs as SSDs).

---

## 2. Volume Species (`LIBCD_VOL_SPECIES`)

- **`fixed`:** Marked as fixed. Cannot be both `fixed` and `removable`.
- **`removable`:** Marked as volatile. Can be both `removable` and `temporary`.
- **`temporary`:** Marked as less important. Can be RAM, fixed, or removable — operates with no speed restrictions.

---

## 3. Volume Types (`LIBCD_VOL_TYPE`) & Physical Drive Behaviors

- **`ram`:** Volatile, temporary (needs dynamic vs. fixed awareness). SSD-class speed expectations.
- **`vm`:** Virtual machine volume backed by SSD or HDD. Requires careful coordination and exclusive I/O boundaries.
- **`ssd`:** Avoid unnecessary writes; exploit high speed. Handles many small files well, bursts when controllers are idle, and supports concurrent reads and writes.
- **`hdd`:** Retain backup safety when idle. Writes are slower and fragmentation hurts badly; handles sequential large reads better than many small files. Must enforce **exclusive I/O** (one operation type at a time: read *or* write, never concurrent).

---

## 4. Discovery Strategies (`LIBCD_VOL_DISCOVER_STRATEGY`)

- **`sequential`:** One-by-one traversal.
- **`staggered`:** Groups of queries executed in ordered progression.
- **`random_sample`:** Random sample across candidate nodes/volumes.

*Design Note:* Discovery strategies share identical retry/yield boundaries and are driven **behaviorally** by active Vole Masks (`busy` / `present` activity checks).

---

## 5. OS Quirks, Drive Letters & Identifiers

- `identifiers` (`static.identifiers`) tracks known OS-dependent volume paths/drive identifiers as an observable metric.
- **The OS Problem:** Windows can reassign drive letters across USB/mount events.
- **Internal Fingerprinting (`TODO(matt)`):** Identify disks via unchanged/stable structural fingerprints when possible, though rapidly changing user content requires persistent imprints (`lib_cd.volume.imprint`).

---

## 6. Access Control Logs (`acl_log`) & Event Log Pollution

- `acl_log` records operations where an exception bubbled up and caused a hang or recovery.
- **Log Pollution Warning (`TODO(matt)`):** Avoid flooding logs with repeated identical events; Windows already emits heavy native event logging and excessive logging burns CPU.

---

## 7. Ownership Manifests & Virus Scanners (`lib_cd.volume.imprint`)

- **`lib_cd.volume.imprint`:** Writes a benign user-space disk ID marker (`LIBCD_IMPRINT_MAGIC`) that does not trigger endpoint/AV heuristics unnecessarily.
- **Retry Policy:** If imprinting fails immediately, bubble the highest log; if blocked by locking/contention, **retry 3 times over a long interval privately**.
- **Manifest Location:** Stored under `\libcd\var\db` at the volume root.
- **Fixed Disk Optimization:** Environments with only fixed disks can skip this stage via `+skip_fixed` or programmatic configuration.
- **Savvy User Assumption:** Users managing multi-disk arrays with `lib-change-descent` are assumed technically capable of configuring AV exclusions if needed.

---

## 8. Vole Mask Structure (`LIBCD_VOLE_MASK`)

Vole masks encode behavioral capabilities, locks, and lifetimes as bitfields (`Object.freeze` in `src-mjs.dev/lib/storage/libcd_volume.mjs`).

### `acl` Mask (Applied per Function / Stage)

During resident discovery, expensive operations cannot fire until staged discovery/key locks are satisfied (applied after `initialised`, during `setup`, for legacy devices, and fast-skipped on system-only disks):

| Bit / Index | Capability | Notes |
| :--- | :--- | :--- |
| 0 | `system only` | System-reserved |
| 1 | `private` | Private access |
| 2 | `writable` | Write permitted |
| 3 | `readable` | Read permitted |
| 4 | `statable` | `stat()` metadata allowed |
| 5 | `can probe name` | Name inspection allowed |
| 6 | `can probe attrib` | File attributes allowed |
| 7 | `can probe sec mask` | Security descriptor probe |
| 8 | `can probe os tool` | OS helper/tool probe |
| 9 | `can descend root` | Required for read |
| 10 | `can descend children` | Required for read |
| 11 | `must io is exclusive` | Single read or write at a time |
| 12 | `system only` | Extended system-only guard |

### `read` & `write` Masks (Per Operation)

- **`read`:** `0` no restriction (`4` vector still applies for inner-grouped reads), `1` query root dirs, `2` query root children, `3` seek node size, `4` vector batching ("size of work").
- **`write`:** `0` no restriction, `1` volatile chunked writes flushed together, `2` serial writes.

### `speed` Mask

Read and write obey the speed mask:
1. `no restrictions`
2. `careful ramp`
3. `must be system controlled` (`TODO(matt)`: detect idle background windows intelligently)
4. `resident monitored` (phase v3: coupled with OS/native activity)

### `activity` Mask (`busy` `0x1e` & `maintain` `0x10`)

Separates explicit user requests from automatic background library maintenance:

| Bit / Value | Flag | Meaning |
| :--- | :--- | :--- |
| `0x01` | `missing` | Volume not currently present |
| `0x02` | `present` | Volume mounted/available |
| `0x04` | `read` | Active read operation |
| `0x08` | `write` | Active write operation |
| `0x10` | `maintain` | Background library task (not user-initiated): (1) Imprinting/verification (`libcd_assert_vol_id.mjs`, `volume_imprint_vol`), (2) `time_mask` compaction, (3) `--lockdown --gate` pathway checks |
| `0x1e` | `busy` | Composite mask: `present (0x02) \| read (0x04) \| write (0x08) \| maintain (0x10)` |

Behavioral discovery and context checks inspect `volume_is_busy(mask)` (`(mask & (read | write | maintain)) !== 0`).

### `history` & `time` Masks

- **`history`:** `volatile` (`0x01`) vs. `storing` (`0x02`).
- **`time`:** Binary duration mask (or JS Date) defining retention per context. Default config initializes to **3 years** (`0x10` in `LIBCD_CTX_DEFAULT.default_time_mask`), reported via `flags()` and logs, with periodic background compaction enabled by default.
