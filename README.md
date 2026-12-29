# `lib-change-descent`

Specialised zero-allocation library for tracking disk and volume change descent at asset and farm scale — built for multi-volume consistency and mechanical sympathy, not as a generic activity monitor.

- **Status:** Initial (`0.0.1` — active development in `src-mjs.dev/` and `src-zig.dev/`)
- **Canonical Roadmap & Backlog:** [doc/ROADMAP.md](doc/ROADMAP.md)

---

## Documentation Jump Table

| Document | Audience | Purpose |
| :--- | :--- | :--- |
| [doc/ROADMAP.md](doc/ROADMAP.md) | All | Canonical project phases, maintainer sequence, open design backlog, early constraints |
| [GEMINI.md](GEMINI.md) | AI Agents | Mandatory AI jump table (`AGENTS.md` redirects here) |
| [doc/LIB_STRUCTURE.md](doc/LIB_STRUCTURE.md) | Developers | Channel rules (`.dev`/`.main`/`.testing`), module map, `1p/2p/3p` imports, `imut_log`, testing & config |
| [doc/CODE_STYLE.md](doc/CODE_STYLE.md) | Developers | `.mjs` style rules (`var`, 4-space, no semicolons, `snake_case`), Go-style accessors, bitwise safety |
| [doc/security.md](doc/security.md) | Developers | Resident threat model, prototype pollution immunity, `--frozen-intrinsics`, MJS–Zig boundary |
| [doc/volume.md](doc/volume.md) | Developers | Volume species/types/strategies, controller skepticism, imprinting & `LIBCD_VOLE_MASK` bitfields |
| [doc/project_descent_hash.md](doc/project_descent_hash.md) | Developers | Zero-GC $[0,1)$ Descent Float Hash math & $O(1)$ incremental bubbling |
| [doc/os_journal.md](doc/os_journal.md) | Developers | Windows NTFS USN vs. Linux `fanotify` & `0xCDCD` binary stream protocol (Zig + MJS) |
| [doc/MAINTAINER.md](doc/MAINTAINER.md) | Maintainers | `libcd_guard.mjs` promotion protection, `local/sh/` tooling & custom Node.js network lockdown |
| [doc/.ai/DESIGN_MOMENTUM.md](doc/.ai/DESIGN_MOMENTUM.md) | Architecture | Isolate IPC splitting, Dual Surface API, Dynamic Function Composition ("The String Trick") |
| [doc/.ai/libcd_doc_ai_gemini.md](doc/.ai/libcd_doc_ai_gemini.md) | AI Agents | Core AI rules summary & `.main`/`.testing` channel commit ACL |

---

## Supported Operating Systems

- [x] **Windows** (NTFS USN Journal + pure MJS fallback)
- [x] **Linux** (`fanotify` VFS stream + pure MJS fallback)
- [ ] **macOS / OS X — Not Supported:** macOS does not reliably support complex multi-bus USB/storage controller topologies at farm/asset scale.

---

## Quick Start & Scripts

Requires Node.js (`type: "module"`, zero runtime `node_modules` dependencies):

```powershell
# Run the behavioral self-check & invariant suites (`node --test`)
npm run self_check
npm run self_check:1
npm run self_check:safe

# Run local bootstrapper / network & prototype lockdown generator
npm run local
npm run lockdown

# Watch entrypoint in dev mode
npm run dev

# Lint / format `src-mjs.dev`
npm run lint
npm run format
```

---

## Core Architectural Pillars

### String Heap Mitigation

Invoking `TextDecoder` on every path comparison triggers destructive V8 Garbage Collection pauses.

1. **Binary-First Processing:** Path matching and hashing (via vendored `@huggingface/blake3-wasm`) operate directly on raw `Uint8Array` slices in `string_heap`.
2. **Decode at the Edge:** Convert binary slices to JS strings only at UI/human-logging boundaries.

### Dual Storage Design

1. **Persistent State (SQLite):** Stores structured volume mappings, session profiles, configuration, and historic manifests with crash resilience.
2. **Active Binary Workspace (`SharedArrayBuffer`):** High-frequency descent traversal and float hashing operate directly over fixed 32-byte `NODE_STRIDE` pools (`node_buffer`, `string_heap`) with zero intermediate heap allocations.

### Non-Locking OS Journal Concurrency

Native OS change streams (Windows NTFS USN via `CreateFileW` share flags, Linux `fanotify`) run asynchronously in dedicated worker runtimes (`src-zig.dev` / Worker Isolates), streaming packed `0xCDCD` packets without locking directories, holding exclusive descriptors, or blocking the host event loop. Pure MJS traversal remains working standalone when elevation or native helpers are absent.

### Composed Operations, Micro-Pauses & Dynamic Composition

- **Operation Boundaries & Micro-Pauses:** Pipelines in `libcd_operation.mjs` run inside `try { ... } catch` recovery boundaries (`retry()` + `libcd_micro_pause` yields tuned by `+bg`, `+fg`, `-nolimits`) while non-operation memory/setup checks fail fast via `invariant()`.
- **Dynamic Function Composition ("The String Trick with Context"):** Hot loops compile modular steps into a single flattened `new Function('ctx', ...)` loop (eliminating per-step stack frames), while Build Modifiers (`var/build`) layer security banners and AST pathway verification (`+gate`) around untrusted boundaries. See [doc/.ai/DESIGN_MOMENTUM.md](doc/.ai/DESIGN_MOMENTUM.md#5-dynamic-function-composition-the-string-trick-with-context).
