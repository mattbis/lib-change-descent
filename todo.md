# Remaining Stubs & Cleanup (`todo.md`)

Snapshot of unfilled/stub files and cleanup candidates remaining in `src-mjs.dev/` after completing `etc/release` filters (Windows + Linux), `AbstractNode`/`Node` flyweights, `db_interface` consolidation, and `os_journal` (Zig + Node).

---

## 1. Core Entrypoints & Config (Needed for `0.0.1`)

- [ ] [libcd_main.mjs](src-mjs.dev/main/libcd_main.mjs) — Implement `main()`, `_main_resident()`, `_main_standalone()`, and profile modifier dispatch (`+bg`, `+fg`, `+resident`, `-nolimits`) in `__main_mod()`.
- [ ] [libcd_configure.mjs](src-mjs.dev/config/libcd_configure.mjs) — Implement `configure()`, `config_gather()`, `config_gather_reduce()`, `config_set()`, `config_get()`, `config_path()`, and `_config_defaults()` / `_config_from_env()` / `_config_from_file()`.
- [ ] [libcd_log_interface.mjs](src-mjs.dev/log/libcd_log_interface.mjs) — Wire lightweight logging (`chalkpack` / `new Console()` stream wrapper with fallback) or remove if handled directly by `imut_log` + console.

---

## 2. Node, Hashing & Crypt Stubs

- [ ] [libcd_crypt.mjs](src-mjs.dev/lib/libcd_crypt.mjs) — Implement `crypt_node()` / `decrypt_node()` (using vendored `blake3-wasm`) or remove if [libcd_node_hash.mjs](src-mjs.dev/lib/node/libcd_node_hash.mjs) already covers all node hashing.
- [ ] [libcd_populate.mjs](src-mjs.dev/lib/node/libcd_populate.mjs) — Implement `populate_fst_counthash()` and `populate_slw_size()` for bucketed/staggered tree population, or fold into `libcd_session.mjs` / `libcd_operation.mjs`.

---

## 3. Prune or Consolidate (Empty / Moved Stubs)

- [ ] **Diagnostics (`src-mjs.dev/lib/diag/`):** Empty files [libcd_debug_session.mjs](src-mjs.dev/lib/diag/libcd_debug_session.mjs), [libcd_diag_db.mjs](src-mjs.dev/lib/diag/libcd_diag_db.mjs), [libcd_inspect.mjs](src-mjs.dev/lib/diag/libcd_inspect.mjs) — implement or delete until needed.
- [ ] **Self-Check Stubs (`src-mjs.dev/lib/internal/self_check/`):** Comment-only stubs [libcd_assert_assets.mjs](src-mjs.dev/lib/internal/self_check/libcd_assert_assets.mjs), [libcd_assert_controller.mjs](src-mjs.dev/lib/internal/self_check/libcd_assert_controller.mjs), [libcd_assert_noclash.mjs](src-mjs.dev/lib/internal/self_check/libcd_assert_noclash.mjs), and empty [libcd_assert_storage.mjs](src-mjs.dev/lib/internal/self_check/libcd_assert_storage.mjs) — implement or move notes to `doc/`.
- [ ] **OS Platform Stubs (`src-mjs.dev/lib/os/{win,nix,osx}/`):** Empty/comment-only `libcd_identify_disk_controller.mjs` and `libcd_interrupts_{win,nix,osx}.mjs` — implement or prune until controller/interrupt hooks are wired.
- [ ] **Deprecated Redirect:** [libcd_command_protocol.mjs](src-mjs.dev/lib/internal/protocol/libcd_command_protocol.mjs) — `MOVED` stub pointing to `lib/worker/`; safe to delete once no external scripts reference it.

---

## 4. Roadmap Milestones Still Open (see [doc/ROADMAP.md](doc/ROADMAP.md))

- [ ] Virtual volumes & deterministic multi-threaded aggregation (`libcd_descent_hash.mjs` / `libcd_volume.mjs`).
- [ ] Dynamic Function Composition ("String Trick" `new Function('ctx', ...)` in `libcd_operation.mjs`) and Dual Surface tree-shaking verification.
- [ ] `wmic` replacement in [libcd_disk_fingerprint.mjs](src-mjs.dev/lib/os/win/libcd_disk_fingerprint.mjs).
- [ ] Production `.main` channel promotion (`npm run promote`) & SEA standalone binary packaging.
- [ ] Future sub-project: Zero-dependency PostgreSQL (`pg`) wire-protocol driver pluggable via `db_register_driver('pg', driver)`.
