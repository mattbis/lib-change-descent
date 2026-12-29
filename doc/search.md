# Variable Search Syntax, Inference Engine & Priority Queue (`lib-change-descent`)

This document defines how `lib-change-descent` (`libcd`) acts not only as a real-time filesystem change monitor, but also as a **zero-GC, Everything-class search engine** driven by `lkman.tool` (CLI and Electrobun UI). Instead of forcing users into a single monolithic, over-complicated query grammar, `libcd` supports **Variable Search Syntax** across a progressive spectrum of modes, interpreted dynamically by a **Search Inference Engine** and executed in a **queued priority (`pq`) manner using Search Constructs**.

## Jump Table

| Section | Focus |
| :--- | :--- |
| [1. Design Philosophy: Beyond Monolithic Syntax](#1-design-philosophy-beyond-monolithic-syntax) | Why progressive modes beat Everything's all-in-one grammar |
| [2. The Mode Spectrum (Simple $\rightarrow$ Advanced)](#2-the-mode-spectrum-simple-rightarrow-advanced) | 8-tier ladder from `LITERAL` to `DESCENT` & `CONSTRUCT` |
| [3. Search Inference Engine (Google-Inspired)](#3-search-inference-engine-google-inspired) | Dynamic $O(n)$ classification, graceful degradation, cost-based lowering |
| [4. Search Constructs & "The String Trick"](#4-search-constructs--the-string-trick) | Canonical IR, cost-ordered predicates, safe `new Function('ctx', ...)` compilation |
| [5. Queued Priority Execution (`pq`)](#5-queued-priority-execution-pq) | Priority lanes, keystroke superseding, micro-pauses, volatile deferral |
| [6. Dual Surface API & Worker IPC](#6-dual-surface-api--worker-ipc) | Functional primitives, `PROTOCOL_OP` integration, non-blocking UI streaming |
| [7. Boundary with `lkman.tool`](#7-boundary-with-lkmantool) | What `libcd` owns vs. what `lkman.tool` exposes |

---

## 1. Design Philosophy: Beyond Monolithic Syntax

Traditional desktop indexers (such as Voidtools Everything) expose a single, dense syntax where literal text, wildcards, boolean operators, macro qualifiers (`dm:`, `size:`, `ext:`), and regex modifiers (`regex:`, `case:`, `!`, `<a|b>`) all compete in the same parser. Simple queries break unexpectedly on special characters, and discovering advanced power requires memorizing a manual.

`libcd` takes inspiration from **Google Search**:
1. **Zero-friction default:** Typing plain words works immediately without escaping or memorizing flags.
2. **Progressive power:** Adding quotes (`"..."`), exclusions (`-term`), `OR`, or qualifiers (`ext:mjs`, `size:>10mb`) unlocks structure naturally without switching tools.
3. **Dynamic interpretation:** A **Search Inference Engine** inspects each incoming request and decides *what kind of search it is*, lowering it into a unified execution construct.
4. **Explicit override when desired:** Callers and power users (`lkman.tool` CLI flags or UI mode pills) can still pin a specific mode (`literal`, `glob`, `google`, `regex`, `descent`, `construct`) or let `auto` infer it.

---

## 2. The Mode Spectrum (Simple $\rightarrow$ Advanced)

Every search request resolves to one of eight ordered capability tiers. Higher tiers subsume or compose lower ones:

| Tier | Mode | Target Use Case | Example Query |
| :--- | :--- | :--- | :--- |
| **0** | `LITERAL` | Plain substring / multi-token AND match (case-insensitive, no special syntax) | `budget 2026 final` |
| **1** | `FUZZY` | Interactive quick-jump, typo tolerance, camelCase / path-segment subsequence | `lcdstrk` $\rightarrow$ `libcd_struct_...` |
| **2** | `GLOB` | Shell-familiar wildcards (`*`, `?`, `**`, `{a,b}`) | `src/**/*.mjs` |
| **3** | `GOOGLE` | **Default `auto` target** when operators appear: `"phrase"`, `-exclude`, `OR` / `\|`, `key:val`, ranges `a..b` | `"node stride" ext:mjs -graveyard size:>4kb` |
| **4** | `BOOLEAN_EXPR` | Parenthesized boolean algebra (`AND`, `OR`, `NOT`, nested `(...)`) | `(ext:mjs OR ext:zig) AND -path:test` |
| **5** | `REGEX` | Full regular expression (`/pattern/flags` or explicit `regex` mode) | `/^libcd_[a-z]+\.0\.mjs$/i` |
| **6** | `DESCENT` | `libcd`-native forensic, journal, hash, and volume-species queries | `changed:1h species:volatile drift:true` |
| **7** | `CONSTRUCT` | Programmatic/pre-parsed predicate IR or compiled filter construct (no text parsing) | `{ op: 'AND', children: [...] }` |

### Built-In Qualifiers (`GOOGLE` & `DESCENT` Tiers)

- **Path & Name:** `name:`, `path:`, `ext:mjs,zig`, `depth:<4`, `type:file|dir`
- **Metadata (`NODE_STRIDE`):** `size:>10mb`, `size:1kb..50kb`, `mtime:today|7d|2026-01..`
- **Volume & Species (`LIBCD_VOLE_MASK`):** `vol:C`, `species:fixed|volatile|virtual`
- **Descent & Forensics:** `changed:<window>`, `since:<ulid|ts>`, `hash:<prefix>`, `dupes:true`, `drift:true`, `dirty:true`

---

## 3. Search Inference Engine (Google-Inspired)

When `mode` is `'auto'` (the default), `search_infer(raw_query, opts)` classifies the query in a single $O(n)$ pass without heavy heap allocations:

### A. Inference Signals (Ordered by Specificity)

1. **Structured Input:** If the input is already a construct/IR object $\rightarrow$ `CONSTRUCT`.
2. **Regex Delimiters:** Enclosed `/pattern/flags` (with valid regex syntax) $\rightarrow$ `REGEX`.
3. **Descent-Native Qualifiers:** Presence of `changed:`, `since:`, `species:`, `hash:`, `dupes:`, `drift:`, `dirty:` $\rightarrow$ `DESCENT` (inheriting `GOOGLE` operator rules for the rest of the query).
4. **Boolean Grouping:** Balanced parentheses `(...)` combined with `AND`/`OR`/`NOT` or `-` $\rightarrow$ `BOOLEAN_EXPR`.
5. **Google Operators:** Quotes `"..."`, leading `-` negation, `OR`/`|`, `..` ranges, or `key:value` qualifiers $\rightarrow$ `GOOGLE`.
6. **Wildcard Tokens:** Unquoted `*`, `?`, `**`, `{a,b}` $\rightarrow$ `GLOB`.
7. **Fuzzy Hint / Interactive Prefix:** Explicit `~term` prefix or `opts.interactive_fuzzy === true` on short spaceless tokens $\rightarrow$ `FUZZY`.
8. **Fallback:** Plain text tokens $\rightarrow$ `LITERAL`.

### B. Graceful Degradation (Never Punish the User)

Inspired by Google's permissive parser:
- Unclosed quotes (`"hello world`), dangling `-`, or malformed `/[unclosed/` **never throw** a syntax error in `auto` mode.
- The inference engine downgrades the malformed token to `LITERAL` and attaches a lightweight non-blocking hint on the result metadata (e.g., `inferred_mode: 'LITERAL'`, `degraded_from: 'REGEX'`), which `lkman.tool` can optionally surface as a subtle UI tip.
- Strict syntax errors are only raised if the caller explicitly passes `{ mode: 'regex', strict: true }`.

### C. Execution Cost Classification

During inference, the engine also tags *which memory layers* the query needs:
- **Layer 1 (`NODE_STRIDE` only):** `flags`, `size`, `m_time`, `parent`, `hash_ptr` — pure numeric/bitwise checks in `node_buffer`.
- **Layer 2 (`string_heap` raw UTF-8):** ASCII/exact/prefix/suffix/extension checks directly on `Uint8Array` slices without `TextDecoder`.
- **Layer 3 (Decoded string / Regex / Fuzzy):** UTF-8 decode + regex or fuzzy scoring, run **only** on candidates surviving Layers 1 and 2.
- **Layer 4 (Subtree / Hash / Journal):** Parent-pointer walks, `descent_hash` comparisons, or `imut_log` / OS journal correlation.

---

## 4. Search Constructs & "The String Trick"

All modes lower into a single canonical **Search Construct** (`SearchConstruct`) — a compact, immutable descriptor containing:
- `id` / `supersede_key`: Unique request ID and optional replacement key (e.g., `'ui:main_search'`).
- `priority`: Queue priority lane.
- `inferred_mode`: Resolved tier (`LITERAL` .. `CONSTRUCT`).
- `ir`: Normalized predicate tree, **reordered by evaluation cost** (Layer 1 numeric checks $\rightarrow$ Layer 2 raw `string_heap` byte checks $\rightarrow$ Layer 3 regex/fuzzy $\rightarrow$ Layer 4 descent/hash).
- `compiled_fn`: Optional hot-loop function compiled via Dynamic Function Composition (`doc/.ai/DESIGN_MOMENTUM.md` §5).

### Safe Dynamic Compilation (`new Function('ctx', ...)`)

Consistent with `doc/security.md` and `doc/.ai/DESIGN_MOMENTUM.md`:
1. **Zero User Code Interpolation:** Raw query text, strings, and regexes are **never** interpolated into generated JS source strings.
2. **Indexed Context Tables:** User needles, byte slices, and compiled `RegExp` objects live in `ctx.needles` / `ctx.regexes` (backed by `Object.create(null)` / flat arrays) and are referenced in generated code solely by integer index (`ctx.needles[0]`).
3. **Flat Monomorphic Loop:** The compiler emits a single `for` loop over `node_buffer` (`NODE_STRIDE = 32`) using `u8_view`, `i32_view`, and `bi64_view` (`Atomics.load` / typed reads), baking numeric thresholds (`size >= 10485760`, `flags & mask`) as literal constants for V8 TurboFan.

---

## 5. Queued Priority Execution (`pq`)

Search requests are not executed ad-hoc; `libcd` schedules `SearchConstruct` jobs through a **stateful priority queue (`pq`)** inside the worker/execution runtime, aligning with `doc/ROADMAP.md` and `doc/mutex_and_db_control.md`:

### Priority Lanes

| Lane | Priority | Examples | Yield / Preemption Behavior |
| :--- | :--- | :--- | :--- |
| `P0_INTERACTIVE` | Highest | Live-as-you-type `lkman.tool` UI search | Preempts lower lanes; **supersedes** any older `ENQUEUED`/`SCANNING` construct sharing the same `supersede_key`. |
| `P1_FOREGROUND` | High | Explicit CLI search or user-triggered filter | Runs with `+fg` `libcd_micro_pause` (`1ms` yield per chunk). |
| `P2_BACKGROUND` | Normal | Saved smart-views, periodic `lkman.tool` refresh | Runs with `+bg` `libcd_micro_pause` (`10ms` yield per chunk). |
| `P3_DEFERRED` | Low | Duplicate-hash sweeps, `DESCENT` forensic scans, contested-volume retries | Yields to all higher lanes; defers to "when seen again" queue if target volume is unmounted or `CTRL_SLOT.DB` is locked. |

### Construct Lifecycle States

```text
ENQUEUED ──► INFERRED ──► COMPILED ──► SCANNING ──► COMPLETED
   │                         │            │
   │                         │            ├──► SUPERSEDED  (newer P0 keystroke with same supersede_key)
   │                         │            ├──► CANCELLED   (CTRL_FLAG.ABORT or explicit SEARCH_CANCEL)
   │                         │            └──► DEFERRED    (volume offline / DB mutex busy -> re-queue)
   └─────────────────────────┴────────────────► DEGRADED    (strict: false fallback recorded in metadata)
```

### Contention & Non-Blocking Guarantees

- **Chunked Scanning:** A `SCANNING` construct processes a bounded node slice (e.g., 4,096 nodes per quantum), checks `CTRL_FLAG.ABORT` and `pq` preemption, and yields via `libcd_micro_pause.yield(ctx)` so OS journal ingestion (`0xCDCD` packets) is never starved.
- **No Main-Thread Blocking:** Following `doc/mutex_and_db_control.md`, the Main/UI thread never calls `Atomics.wait`; it enqueues constructs and receives streamed/paged match batches (`limit`, `cursor`) asynchronously.

---

## 6. Dual Surface API & Worker IPC

Following `doc/.ai/DESIGN_MOMENTUM.md` §2 (Dual Surface API) and §1 (Worker IPC Splitting):

- **Functional Primitives (`src-mjs.dev/lib/search/`):**
  - `search_infer(query, opts)` — Pure mode & cost-layer inference.
  - `search_build_construct(query, opts)` — Lowers query into cost-ordered `SearchConstruct` IR.
  - `search_compile_construct(construct)` — Compiles `new Function('ctx', ...)` hot-loop matcher.
  - `search_pq_enqueue(pq, construct)` / `search_pq_cancel(pq, id_or_key)` / `search_pq_step(pq, ctx)` — Priority queue primitives.
- **Class Wrapper:** Thin `libcd_SearchEngine` / `DiskWorkerClient` methods (`client.search(query, opts)`, `client.cancel_search(id)`) delegating directly to the functional primitives.
- **Worker IPC (`libcd_worker_op.mjs`):** Append new op codes (without reusing `0..7`):
  - `SEARCH_SUBMIT`
  - `SEARCH_CANCEL`
  - `SEARCH_STATUS`

---

## 7. Boundary with `lkman.tool`

Keeping concerns cleanly separated between the library and the sister tool:

- **`libcd` owns:** Query inference, mode lowering, `SearchConstruct` IR, safe dynamic compilation, `pq` scheduling/preemption/deferral, and `SharedArrayBuffer` (`node_buffer` / `string_heap`) scanning.
- **`lkman.tool` owns:**
  - **CLI surface:** `--mode <auto|literal|fuzzy|glob|google|boolean|regex|descent>`, output formatting, and paged streaming.
  - **Electrobun UI surface:** Live search input sending `P0_INTERACTIVE` constructs with a shared `supersede_key`, rendering the inferred mode badge (e.g., `GOOGLE`, `DESCENT`) and degradation hints, and offering one-click mode escalation without forcing users to learn Everything-style syntax upfront.
