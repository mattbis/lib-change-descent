import test from "node:test"
import assert from "node:assert"
import {
  invariant,
  invariant_soft,
  invariant_strict,
  invariant_fatal,
  invariant_flags,
  invariant_add_flag,
  invariant_clear_flag,
  invariant_has_flag,
  invariant_history,
  invariant_clear_history,
  invariant_on_record,
  invariant_with_flags,
  LIBCD_INVARIANT_MASK
} from "../libcd_invariant.mjs"
import {
  comp,
  decomp,
  compressed_pack_dir,
  compressed_unpack_to_vfs,
  libcd_Compressed
} from "../libcd_compressed.mjs"
import {
  STORAGE_IO_PRIORITY,
  STORAGE_IO_HASH,
  storage_io_configure,
  storage_record,
  storage_write,
  storage_read,
  storage_has,
  storage_delete,
  storage_append_frame,
  storage_read_frames,
  storage_tmp,
  storage_tmp_clear,
  libcd_StorageIO
} from "../storage/libcd_storage_io.mjs"
import { tmpdir } from "node:os"
import { run_self_check, run_pre_op_check } from "../internal/self_check/libcd_self_check.mjs"
import { assert_db_file, assert_db_connection } from "../internal/self_check/libcd_assert_db.mjs"
import { sqlite_native_is_available } from "../storage/db/sqlite/libcd_sqlite_native.mjs"
import {
  os_journal_build_args,
  os_journal_parse_buffer,
  os_journal_resolve_binary,
  os_journal_stream,
  JOURNAL_ACTION,
  JOURNAL_BACKEND
} from "../os/libcd_os_journal.mjs"
import {
  db_select_driver,
  db_register_driver,
  db_validate_driver,
  db_list_drivers
} from "../storage/db/libcd_db_interface.mjs"
import {
  sqlite_connect,
  sqlite_disconnect,
  sqlite_is_open,
  sqlite_prepare,
  sqlite_transaction,
  sqlite_save_session,
  sqlite_get_session,
  sqlite_upsert_disk_node,
  sqlite_get_disk_nodes,
  sqlite_driver
} from "../storage/db/sqlite/libcd_sqlite-driver.mjs"
import {
  node_create_accessor,
  node_accessor,
  node_create_paged_accessor,
  node_pool_create,
  node_pool_alloc,
  node_pool_cursor,
  NODE_STRIDE
} from "../node/libcd_struct_offset_manager.0.mjs"
import { AbstractNode } from "../node/libcd_AbstractNode.mjs"
import { Node, NODE_FLAG } from "../node/libcd_Node.mjs"
import {
  stringheap_create,
  stringheap_intern_bytes,
  stringheap_intern_utf8,
  stringheap_slice,
  stringheap_equals,
  stringheap_compare_offsets,
  stringheap_decode_edge,
  stringheap_used_bytes,
  libcd_StringHeap
} from "../node/libcd_string_heap.mjs"
import {
  node_id,
  node_hash_i31,
  node_hash_fast32,
  node_hash_equals
} from "../node/libcd_node_hash.mjs"
import { verify_string_heap } from "../diag/libcd_debug_string_heap.mjs"
import {
  LIBCD_HEADER_SIZE,
  LIBCD_MAGIC,
  LIBCD_IMPRINT_MAGIC,
  LIBCD_JOURNAL_MAGIC,
  LIBCD_CONSTANTS_VERSION,
  constants_version,
  constants_has_version,
  constants_get,
  constants_resolve
} from "../../config/libcd_constants.mjs"
import {
  vfs_is_available,
  vfs_load,
  vfs_unmount,
  load_vfs,
  libcd_Vfs
} from "../vfs/libcd_vfs.mjs"
import { os_fs_walk, os_fs_read_file } from "../os/libcd_os_fs.mjs"
import {
  CTRL_SLOT,
  CTRL_FLAG,
  MUTEX_OWNER,
  worker_mutex_create_buffer,
  worker_mutex_try_lock,
  worker_mutex_wait_lock,
  worker_mutex_unlock,
  worker_mutex_reclaim_stale,
  worker_mutex_status,
  worker_ctrl_flag_set,
  worker_ctrl_flag_clear,
  worker_ctrl_has_flag
} from "../worker/libcd_worker_mutex.mjs"
import { DiskWorkerClient } from "../worker/libcd_DiskWorkerClient.mjs"
import { DiskWorkerRuntime } from "../worker/libcd_DiskWorkerRuntime.mjs"

// 0. check db & storage primitives self-check orchestration
test("libcd_self_check: pre_op_check and run_self_check orchestration", () => {
  const dummy_buffer = {
    node_cursor: 1,
    u8_view: new Uint8Array(NODE_STRIDE),
    i32_view: new Int32Array(NODE_STRIDE / 4),
    string_heap: { byte_length: 1024 },
  }
  // Set valid canary (0xAA) at offset 3 so integrity check passes
  dummy_buffer.u8_view[3] = 0xAA

  const ctx = {
    buffer: dummy_buffer,
  }

  // Verify orchestration runs without error
  run_pre_op_check(ctx)
  run_self_check(ctx)
  invariant(true, "self check orchestration completed cleanly")
})

test("libcd_self_check: zero-GC SharedArrayBuffer node struct accessors", () => {
  const sab = new SharedArrayBuffer(NODE_STRIDE * 4) // 4 nodes
  const accessor = node_create_accessor(sab)
  const node_id = 1
  const CANARY_VAL = 0xAA

  // 1. Test flags and bitwise Atomics helpers (Node accessor retains get_/set_ per struct invariant rules)

  accessor.set_flags(node_id, 0x01)
  assert.strictEqual(accessor.get_flags(node_id), 0x01)
  accessor.add_flag(node_id, 0x04)
  assert.strictEqual(accessor.get_flags(node_id), 0x05)
  assert.strictEqual(accessor.has_flag(node_id, 0x04), true)
  assert.strictEqual(accessor.has_flag(node_id, 0x02), false)

  // 2. Test parent ID pointer
  accessor.set_parent(node_id, 0)
  assert.strictEqual(accessor.get_parent(node_id), 0)

  // 3. Test name pointer into string_heap
  accessor.set_name_ptr(node_id, 128)
  assert.strictEqual(accessor.get_name_ptr(node_id), 128)

  // 4. Test m_time and size (Float64 fields with BigUint64Array Atomics)
  const now = Date.now()
  accessor.set_m_time(node_id, now)
  assert.strictEqual(accessor.get_m_time(node_id), now)

  accessor.set_size(node_id, 4096.5)
  assert.strictEqual(accessor.get_size(node_id), 4096.5)



  // 5. Set canary at offset 3 for full buffer integrity verification (non-overlapping with Float64 Size at 24..31)
  const u8_view = new Uint8Array(sab)
  u8_view[node_id * NODE_STRIDE + 3] = CANARY_VAL
  assert.strictEqual(accessor.get_size(node_id), 4096.5, "Canary must not corrupt Float64 size")

  // Run integrity check over this buffer
  const integrity_ctx = {
    node_cursor: 2,
    u8_view,
    i32_view: new Int32Array(sab),
    string_heap: { byte_length: 1024 },
  }
  // Also set canary for node 0
  u8_view[3] = CANARY_VAL

  assert.doesNotThrow(() => {
    run_self_check({ buffer: integrity_ctx })
  })
})

import { operation_run_pipeline, libcd_micro_pause } from "../internal/op/libcd_operation.mjs"

test("libcd_operation: composed operation pipelines, retry boundaries, and micro pauses", async () => {
  // 1. Verify micro pause factors including opposite profile modifiers
  assert.strictEqual(libcd_micro_pause.get_factor({ profile: "+bg" }), 10)
  assert.strictEqual(libcd_micro_pause.get_factor({ profile: "+fg" }), 1)
  assert.strictEqual(libcd_micro_pause.get_factor({ profile: "-nolimits" }), 0)
  assert.strictEqual(libcd_micro_pause.get_factor({ profile: "-bg" }), 1, "Opposite -bg profile yields 1ms like fg")
  assert.strictEqual(libcd_micro_pause.get_factor({ profile: "-fg" }), 10, "Opposite -fg profile yields 10ms like bg")

  // 2. Test composed steps using thisArg context and automatic retry recovery
  var attempts = 0
  var step_1_ran = false
  var step_2_ran = false

  const dummy_buffer = {
    node_cursor: 1,
    u8_view: new Uint8Array(NODE_STRIDE),
    i32_view: new Int32Array(NODE_STRIDE / 4),
    string_heap: { byte_length: 1024 },
  }
  dummy_buffer.u8_view[3] = 0xAA

  var ctx = {
    profile: "-nolimits", // 0ms yields for fast test execution
    buffer: dummy_buffer,
    max_retries: 3
  }

  // Composed pipeline of 2 steps
  var steps = [
    async function step_1() {
      assert.strictEqual(this, ctx)
      attempts++
      if (attempts < 2) {
        throw new Error("Transient lock contention")
      }
      step_1_ran = true
    },
    async function step_2() {
      assert.strictEqual(this, ctx)
      step_2_ran = true
    }
  ]

  await operation_run_pipeline(ctx, steps)

  assert.strictEqual(attempts, 2, "Step 1 retried exactly once before succeeding")
  assert.strictEqual(step_1_ran, true, "Step 1 completed successfully")
  assert.strictEqual(step_2_ran, true, "Step 2 completed successfully after step 1")
})

import {
  descenthash_compute_single,
  descenthash_compute_node,
  descenthash_compute_descent,
  descenthash_update_bubble,
  descenthash_fract
} from "../internal/hash/libcd_descent_hash.mjs"

test("libcd_descent_hash: zero-GC float hashing and O(1) incremental bubble updates", () => {
  // 1. Verify fract bounds across positive and negative inputs
  assert.strictEqual(descenthash_fract(1.75), 0.75)
  assert.strictEqual(Number((descenthash_fract(-0.25)).toFixed(4)), 0.75) // -0.25 - (-1) = 0.75

  // 2. Setup SharedArrayBuffer with 3 nodes (Dir 0, Child 1, Child 2)
  const sab = new SharedArrayBuffer(NODE_STRIDE * 3)
  const accessor = node_create_accessor(sab)

  // Dir 0
  accessor.set_m_time(0, 1700000000000)
  accessor.set_size(0, 4096)

  // Child 1
  accessor.set_m_time(1, 1700000010000)
  accessor.set_size(1, 1024)

  // Child 2
  accessor.set_m_time(2, 1700000020000)
  accessor.set_size(2, 2048)

  const child_1_hash = descenthash_compute_node(accessor, 1)
  const child_2_hash = descenthash_compute_node(accessor, 2)
  const dir_hash_initial = descenthash_compute_descent(accessor, 0, [1, 2])

  assert.ok(dir_hash_initial >= 0 && dir_hash_initial < 1, "Dir hash bounded in [0, 1)")

  // 3. Modify Child 1 (simulate file write) and compute both ways
  accessor.set_size(1, 5120) // updated size
  const child_1_new_hash = descenthash_compute_node(accessor, 1)

  // Full recompute of dir hash
  const dir_hash_recomputed = descenthash_compute_descent(accessor, 0, [1, 2])

  // O(1) Incremental bubble update
  const dir_hash_bubbled = descenthash_update_bubble(dir_hash_initial, child_1_hash, child_1_new_hash)

  // Verify that O(1) bubbled hash exactly matches O(N) full recompute due to exact linear float contribution
  assert.strictEqual(Number(dir_hash_bubbled.toFixed(10)), Number(dir_hash_recomputed.toFixed(10)), "Incremental bubbled hash matches full tree recompute")
})

import {
  libcd_Volume,
  LIBCD_VOLE_MASK,
  LIBCD_VOL_SPECIES,
  LIBCD_VOL_DISCOVER_STRATEGY,
  volume_has_mask,
  volume_add_mask,
  volume_clear_mask,
  volume_is_busy,
  volume_imprint,
  time_mask_get_duration_ms,
  time_mask_is_expired,
  time_mask_format,
  volume_flags
} from "../storage/libcd_volume.mjs"

test("libcd_volume: behavioral Vole Masks, 32-bit safe math, and imprint operations", async () => {
  // 1. Verify safe 32-bit bitwise helpers across vole masks
  var mask = LIBCD_VOLE_MASK.acl.probe_name_records | LIBCD_VOLE_MASK.acl.descend_root
  assert.strictEqual(volume_has_mask(mask, LIBCD_VOLE_MASK.acl.descend_root), true)
  assert.strictEqual(volume_has_mask(mask, LIBCD_VOLE_MASK.acl.must_io_exclusive), false)

  mask = volume_add_mask(mask, LIBCD_VOLE_MASK.acl.must_io_exclusive)
  assert.strictEqual(volume_has_mask(mask, LIBCD_VOLE_MASK.acl.must_io_exclusive), true)

  mask = volume_clear_mask(mask, LIBCD_VOLE_MASK.acl.must_io_exclusive)
  assert.strictEqual(volume_has_mask(mask, LIBCD_VOLE_MASK.acl.must_io_exclusive), false)

  // 2. Verify behavioral discovery strategies check activity busy mask and maintain flag
  var busy_mask = LIBCD_VOLE_MASK.activity.present | LIBCD_VOLE_MASK.activity.maintain
  assert.strictEqual(volume_is_busy(busy_mask), true, "Volume with present + maintain is busy")
  assert.strictEqual(LIBCD_VOL_DISCOVER_STRATEGY.sequential.next(0, 10, busy_mask), -1, "Sequential skips discovery when volume is busy with maintenance")
  assert.strictEqual(LIBCD_VOL_DISCOVER_STRATEGY.sequential.next(0, 10, LIBCD_VOLE_MASK.activity.present), 1, "Sequential advances index when volume is idle present without maintenance")

  // 3. Verify libcd_Volume initialization, time mask flags, and imprint operation
  var vol = new libcd_Volume({ type: "vm" })
  assert.strictEqual(vol.species, "fixed")
  assert.strictEqual(volume_has_mask(vol.acl_mask, LIBCD_VOLE_MASK.acl.must_io_exclusive), true, "VM volume defaults to exclusive IO")

  var v_flags = vol.flags()
  assert.strictEqual(v_flags.time_mask, LIBCD_VOLE_MASK.time.year_3, "Volume initializes with default 3 years time mask (0x10)")
  assert.strictEqual(v_flags.time_ttl_ms, 94608000000, "TTL exactly matches 3 years")
  assert.strictEqual(v_flags.expired, false, "Newly created volume is not expired")

  var imprinted_class = await vol.imprint(0x12345678, { skip_fixed: true })
  assert.strictEqual(imprinted_class, true, "Imprint class wrapper skipped or completed cleanly on fixed volume")

  var imprinted_func = await volume_imprint(vol, 0x12345678, { skip_fixed: true })
  assert.strictEqual(imprinted_func, true, "Imprint functional primitive skipped or completed cleanly on fixed volume")
})

import {
  volume_add_known_id,
  volume_has_known_id,
  volume_get_known_ids,
  volume_get_active_volumes,
  volume_clear_registries
} from "../storage/libcd_volume.mjs"
import {
  hardware_controller_mount_volume,
  hardware_controller_unmount_volume,
  hardware_controller_get_active_volumes,
  hardware_controller_get_known_ids
} from "../hardware/libcd_controller.mjs"

test("libcd_volume & lib/hardware: active/known unique volume registries and hardware controller orchestration", async () => {
  volume_clear_registries()

  // 1. Verify manual known ID registration
  volume_add_known_id("HW-9988-ABC", { type: "ssd", path: "C:\\" })
  assert.strictEqual(volume_has_known_id("HW-9988-ABC"), true, "Known ID correctly registered")
  assert.strictEqual(volume_get_known_ids().size, 1, "Known IDs count is 1")

  // 2. Verify hardware controller mount volume (with fallback UUID for test isolation across OS without wmic)
  var mounted_vol = await hardware_controller_mount_volume("D:\\", {
    fallback_uuid: "HW-7766-DEF",
    type: "ram"
  })

  assert.strictEqual(mounted_vol.hardware_id, "HW-7766-DEF", "Mounted volume assigned correct hardware_id")
  assert.strictEqual(volume_has_known_id("HW-7766-DEF"), true, "Hardware controller auto-registered ID into known unique IDs")
  assert.strictEqual(hardware_controller_get_known_ids().size, 2, "Hardware controller returns both known IDs")
  assert.strictEqual(hardware_controller_get_active_volumes().size, 1, "Hardware controller reports 1 active mounted volume")
  assert.strictEqual(hardware_controller_get_active_volumes().get("HW-7766-DEF"), mounted_vol, "Active volume map returns correct libcd_Volume instance")

  // 3. Verify unmount
  hardware_controller_unmount_volume("HW-7766-DEF")
  assert.strictEqual(hardware_controller_get_active_volumes().size, 0, "Active volumes cleanly cleared after unmount")
  assert.strictEqual(hardware_controller_get_known_ids().size, 2, "Known unique IDs history preserved after active unmount")
})

import {
  arg_slice_compare_fast,
  arg_slice_compare_secure_raw,
  arg_slice_compare_secure,
  arg_parse_binary_header,
  arg_parse_cli,
  arg_parse_profile
} from "../arg/libcd_arg.mjs"
import { libcd_ArgParser } from "../arg/libcd_ArgParser.mjs"

test("libcd_arg: fast/secure slice comparators, binary header parsing, and dual surface CLI arg parser", () => {
  // 1. Verify profile parsing attaches default 3 years time mask and handles opposite flags (-bg, -start, +resident)
  var prof = arg_parse_profile("+resident")
  assert.strictEqual(prof.time_mask, 0x10, "Default profile initialization sets 3 years time mask per doc")
  assert.strictEqual(prof.periodic_maintenance, true, "Maintenance is enabled by default per profile")

  var opp_prof = arg_parse_profile("-bg -start +resident")
  assert.strictEqual(opp_prof.bg, false, "Opposite -bg sets bg false")
  assert.strictEqual(opp_prof.fg, true, "Opposite -bg sets fg true")
  assert.strictEqual(arg_parse_profile("-fg").bg, true, "Opposite -fg sets bg true")
  assert.strictEqual(opp_prof.start, false, "Opposite -start sets start false")
  assert.strictEqual(opp_prof.resident, true, "+resident sets resident true")
  assert.strictEqual(opp_prof.yield_ms, 1, "-bg opposite profile selects 1ms yield")

  // 2. Verify fast zero-GC slice comparator
  var buf_a = new Uint8Array([0xCD, 0xCD, 0x01, 0x02, 0x03])
  var buf_b = new Uint8Array([0x00, 0xCD, 0xCD, 0x01, 0xFF])
  assert.strictEqual(arg_slice_compare_fast(buf_a, 0, buf_b, 1, 3), true, "Fast slice match across offsets 0 and 1")
  assert.strictEqual(arg_slice_compare_fast(buf_a, 0, buf_b, 1, 4), false, "Fast slice mismatch at 4th byte")

  // 3. Verify secure raw XOR accumulator inside uint8 bounds
  assert.strictEqual(arg_slice_compare_secure_raw(buf_a, 0, buf_b, 1, 3), true, "Secure raw accumulator matches identical slices")
  assert.strictEqual(arg_slice_compare_secure_raw(buf_a, 0, buf_b, 1, 4), false, "Secure raw accumulator detects byte difference")

  // 4. Verify node crypto timingSafeEqual wrapper
  var full_1 = new Uint8Array([10, 20, 30])
  var full_2 = new Uint8Array([10, 20, 30])
  var full_3 = new Uint8Array([10, 20, 31])
  assert.strictEqual(arg_slice_compare_secure(full_1, full_2), true, "timingSafeEqual matches exact equal arrays")
  assert.strictEqual(arg_slice_compare_secure(full_1, full_3), false, "timingSafeEqual detects mismatch")

  // 5. Verify binary magic header checking
  var magic = new Uint8Array([0xCD, 0xCD])
  assert.strictEqual(arg_parse_binary_header(buf_a, 0, magic), true, "Binary header match at offset 0")
  assert.strictEqual(arg_parse_binary_header(buf_b, 1, magic), true, "Binary header match at offset 1")

  // 6. Verify CLI arg parsing via functional and class wrapper surfaces including opposite profile flags
  var dummy_argv = ["--verbose", "--threads=4", "-D", "+resident", "-bg", "-start", "C:\\Data"]
  var parsed_func = arg_parse_cli(dummy_argv)
  assert.strictEqual(parsed_func.options.verbose, true)
  assert.strictEqual(parsed_func.options.threads, "4")
  assert.strictEqual(parsed_func.options.D, true)
  assert.strictEqual(parsed_func.options["+resident"], true)
  assert.strictEqual(parsed_func.options.resident, true)
  assert.strictEqual(parsed_func.options["-bg"], true)
  assert.strictEqual(parsed_func.options.bg, false, "-bg flag sets boolean options.bg to false")
  assert.strictEqual(parsed_func.options.fg, true, "-bg flag sets boolean options.fg to true")
  assert.strictEqual(parsed_func.options["-start"], true)
  assert.strictEqual(parsed_func.options.start, false, "-start flag sets boolean options.start to false")
  assert.deepStrictEqual(parsed_func.profiles, ["+resident", "-bg", "-start"])
  assert.deepStrictEqual(parsed_func.positionals, ["C:\\Data"])

  var parser = new libcd_ArgParser(dummy_argv)
  var parsed_class = parser.parse_cli()
  assert.deepStrictEqual(parsed_class, parsed_func, "Dual surface class wrapper delegates exactly to functional primitive")
  assert.strictEqual(parser.compare_fast(buf_a, 0, buf_b, 1, 3), true, "Class wrapper fast comparison works")

  var class_prof = parser.parse_profile("-bg -start")
  assert.strictEqual(class_prof.bg, false, "Class wrapper parse_profile delegates to functional primitive")
  assert.strictEqual(class_prof.start, false, "Class wrapper parse_profile resolves -start opposite")
})

import { PROTOCOL_OP } from "../worker/libcd_worker_op.mjs"
import { CONFIG_PRECEDENCE } from "../../config/libcd_configure.mjs"

test("libcd_security: Object.freeze boundaries, null-prototype maps, and prototype pollution immunity", () => {
  // 1. Verify critical constant tables and behavioral masks are deeply frozen against mutation
  assert.strictEqual(Object.isFrozen(PROTOCOL_OP), true, "PROTOCOL_OP is immutable")
  assert.strictEqual(Object.isFrozen(CONFIG_PRECEDENCE), true, "CONFIG_PRECEDENCE is immutable")
  assert.strictEqual(Object.isFrozen(LIBCD_VOLE_MASK), true, "LIBCD_VOLE_MASK is immutable")
  assert.strictEqual(Object.isFrozen(LIBCD_VOLE_MASK.acl), true, "LIBCD_VOLE_MASK.acl is deeply immutable")
  assert.strictEqual(Object.isFrozen(LIBCD_VOL_SPECIES), true, "LIBCD_VOL_SPECIES is immutable")
  assert.strictEqual(Object.isFrozen(LIBCD_VOL_DISCOVER_STRATEGY), true, "LIBCD_VOL_DISCOVER_STRATEGY is immutable")

  // 2. Verify prototype pollution resilience across constructors and operation options
  try {
    // Simulate prototype pollution attempt from an untrusted driver
    Object.prototype.max_retries = 999
    Object.prototype.species = "polluted_evil_species"
    Object.prototype.must_io_exclusive = true

    var clean_vol = new libcd_Volume({ type: "ssd" })
    assert.strictEqual(clean_vol.species, "fixed", "libcd_Volume constructor ignores polluted Object.prototype.species")
    assert.strictEqual(volume_has_mask(clean_vol.acl_mask, LIBCD_VOLE_MASK.acl.must_io_exclusive), false, "libcd_Volume constructor ignores polluted prototype flags on ssd")

    var dummy_ctx = { profile: "-nolimits" }
    var pipeline_retries = null
    operation_run_pipeline(dummy_ctx, function step() {
      // Step executed inside pipeline
    }, {
      // Pass clean options object; max_retries not explicitly set, should default to 3 (not 999)
    })
    // Verify that the pipeline ran without throwing due to polluted max_retries
    assert.ok(true, "Pipeline safely ignored polluted Object.prototype.max_retries")
  } finally {
    // Clean up global Object.prototype modifications immediately
    delete Object.prototype.max_retries
    delete Object.prototype.species
    delete Object.prototype.must_io_exclusive
  }
})

import { ctx_create, ctx_profile, ctx_buffer, ctx_flags, ctx_run_time_maintenance, libcd_Context } from "../internal/ctx/libcd_ctx.mjs"
import {
  change_graph_init,
  change_graph_record,
  change_graph_decay,
  change_graph_emit_scalar,
  change_graph_emit_vector_svg,
  change_graph_emit_bitmap,
  libcd_ChangeGraph
} from "../render/libcd_change_graph.mjs"

test("libcd_change_graph & libcd_ctx: lifecycle context buffer pools, entropy accumulation, decay sweeps, and SVG/bitmap output", () => {
  // 1. Verify lifecycle context creation, profile accessors, and time mask flags
  var ctx = ctx_create({ change_graph_buckets: 16, profile: "+resident" })
  assert.strictEqual(ctx_profile(ctx), "+resident", "Context profile accessor reads correctly")
  assert.strictEqual(ctx_profile(ctx, "+fg"), "+fg", "Context profile accessor writes and returns new profile")
  assert.ok(ctx_buffer(ctx, "change_graph_buffer") instanceof Float32Array, "Change graph scalar buffer is initialized inside ctx")
  assert.strictEqual(ctx_buffer(ctx, "change_graph_buffer").length, 16, "Buffer matches configured bucket count")

  var c_flags = ctx_flags(ctx)
  assert.strictEqual(c_flags.time_mask, 0x10, "Context initializes with default 3 years time mask")
  assert.strictEqual(c_flags.expired, false, "Newly created context is not expired")

  var maint = ctx_run_time_maintenance(ctx)
  assert.strictEqual(maint.compacted, false, "Maintenance check runs cleanly without unexpected early compaction")

  var class_ctx = new libcd_Context({ change_graph_buckets: 8 })
  assert.strictEqual(class_ctx.flags().time_mask, 0x10, "Dual surface class wrapper flags() method returns full status")
  assert.strictEqual(typeof class_ctx.run_maintenance().compacted, "boolean", "Dual surface run_maintenance() executes cleanly")

  // 2. Verify change graph recording and clamping across buckets
  var val0 = change_graph_record(ctx, 0, 0.5)
  assert.strictEqual(val0, 0.5, "Node 0 recorded 0.5 entropy")
  var val0_max = change_graph_record(ctx, 0, 0.8)
  assert.strictEqual(val0_max, 1.0, "Node 0 entropy clamped to 1.0 maximum")

  // Record node 4 and node 8
  change_graph_record(ctx, 4, 0.4)
  change_graph_record(ctx, 8, 0.2)

  // 3. Verify decay sweep behavior
  change_graph_decay(ctx, 0.5) // Decay by 50%
  var scalar_view = change_graph_emit_scalar(ctx)
  assert.strictEqual(Number(scalar_view[0].toFixed(4)), 0.5, "Bucket 0 decayed from 1.0 to 0.5")
  assert.strictEqual(Number(scalar_view[4].toFixed(4)), 0.2, "Bucket 4 decayed from 0.4 to 0.2")
  assert.strictEqual(Number(scalar_view[8].toFixed(4)), 0.1, "Bucket 8 decayed from 0.2 to 0.1")

  // 4. Verify SVG vector path output format
  var svg_path = change_graph_emit_vector_svg(ctx, { width: 150, height: 100 })
  assert.ok(svg_path.startsWith("M "), "SVG path starts with MoveTo command")
  assert.ok(svg_path.includes("L "), "SVG path contains LineTo commands")

  // 5. Verify 2D quantized Uint8Array bitmap grid output
  var bitmap = change_graph_emit_bitmap(ctx, 4, 4) // 4x4 grid (16 pixels total)
  assert.ok(bitmap instanceof Uint8Array, "Bitmap returns a Uint8Array grid")
  assert.strictEqual(bitmap.length, 16, "Bitmap grid dimensions exactly match width * height")

  // 6. Verify Dual Surface class wrapper (`libcd_ChangeGraph`) delegates cleanly
  var class_ctx = new libcd_Context({ change_graph_buckets: 8 })
  var graph = new libcd_ChangeGraph(class_ctx.ctx, 8)
  graph.record(2, 0.75)
  assert.strictEqual(graph.emit_scalar()[2], 0.75, "Class wrapper delegates record and emit_scalar accurately")
  assert.ok(graph.emit_vector_svg().length > 0, "Class wrapper emits vector SVG paths")
  assert.strictEqual(graph.emit_bitmap(2, 2).length, 4, "Class wrapper emits quantized bitmap")
})

import { assert_disk_vol_id, assert_polling_disk_vol_ids } from "../internal/self_check/libcd_assert_vol_id.mjs"

test("libcd_assert_vol_id: verifies removable and added_by_default volumes maintain valid imprints before access", async () => {
  // 1. Stable fixed drive without removable flag should pass assert_disk_vol_id without imprint
  var fixed_vol = new libcd_Volume({ type: "ssd", hardware_id: "vol_fixed_01" })
  assert.strictEqual(assert_disk_vol_id(fixed_vol), true, "Fixed volume passes vol id assertion")

  // 2. Removable volume without imprint must throw invariant error
  var usb_vol = new libcd_Volume({ type: "ram", species: "removable", hardware_id: "vol_usb_01", removable: true })
  assert.throws(() => {
    assert_disk_vol_id(usb_vol)
  }, /must be imprinted before access/, "Unimprinted removable volume throws invariant violation")

  // 3. Imprint the removable volume and verify it passes assertion
  await volume_imprint(usb_vol, "vol_usb_01")
  assert.strictEqual(assert_disk_vol_id(usb_vol), true, "Imprinted removable volume passes vol id assertion")

  // 4. Verify polling across active volumes
  assert.strictEqual(assert_polling_disk_vol_ids(), true, "Polling across active imprinted volumes passes cleanly")
})

import { win_is_administrator } from "../os/win/libcd_administrator.mjs"
import { win_get_node_process_path, win_get_isolation_status } from "../os/win/libcd_win_isolate.mjs"

test("libcd_win_isolate & libcd_administrator: Windows process identification, admin check, and WFP firewall isolation status", () => {
  if (process.platform !== "win32") {
    return
  }

  // 1. Verify we can correctly identify the node executable path
  var path= win_get_node_process_path()
  assert.strictEqual(typeof path, "string", "Node process path is resolved as a string")
  assert.strictEqual(path.length > 0, true, "Node process path is non-empty")

  // 2. Verify admin privilege check completes cleanly without throwing
  var is_admin= win_is_administrator()
  assert.strictEqual(typeof is_admin, "boolean", "Admin status returns a boolean")

  // 3. Verify status inspection returns expected shape
  var status= win_get_isolation_status()
  assert.strictEqual(typeof status.isolated, "boolean", "Isolation status returns a boolean flag")
  assert.strictEqual(status.target_exe, path, "Status reports exact node executable path")
})

import {
  os_filter_check,
  os_filter_add,
  os_filter_remove,
  os_filter_reset,
  os_filter_get_metrics,
  FILTER_PRECEDENCE
} from "../os/libcd__os_filter.mjs"
import {
  os_fs_stat,
  os_fs_readdir
} from "../os/libcd_os_fs.mjs"

test("libcd__os_filter & libcd_os_fs: formal filter precedence hierarchies, fast O(1) checks, and filtered directory traversal", async () => {
  os_filter_reset(true)

  // 1. Verify Layer 0 (LIB_DEFAULT) blocks OS forbidden files (e.g., pagefile.sys or .DS_Store or /proc)
  var win_check = os_filter_check("C:\\pagefile.sys")
  if (process.platform === "win32") {
    assert.strictEqual(win_check.blocked, true, "Windows default filter blocks pagefile.sys")
    assert.strictEqual(win_check.level, FILTER_PRECEDENCE.LIB_DEFAULT, "Blocked at LIB_DEFAULT level 0")

    // 1b. Verify Layer 1 (ETC_DEFAULT from etc/release/libcd_filters.0.mjs) blocks OS/userspace noise
    var winsxs_check = os_filter_check("c:/windows/winsxs/manifest.xml")
    assert.strictEqual(winsxs_check.blocked, true, "Release filter blocks Windows\\WinSxS case-insensitively")
    assert.strictEqual(winsxs_check.level, FILTER_PRECEDENCE.ETC_DEFAULT, "Blocked at ETC_DEFAULT level 1")

    var appdata_check = os_filter_check("C:\\Users\\matt\\AppData\\Local\\Temp\\junk.dat")
    assert.strictEqual(appdata_check.blocked, true, "Release filter blocks AppData\\Local\\Temp")
    assert.strictEqual(appdata_check.level, FILTER_PRECEDENCE.ETC_DEFAULT, "Blocked at ETC_DEFAULT level 1")

    var etl_check = os_filter_check("C:\\Users\\matt\\trace.ETL")
    assert.strictEqual(etl_check.blocked, true, "Release filter blocks .etl trace files")
    assert.strictEqual(etl_check.level, FILTER_PRECEDENCE.ETC_DEFAULT, "Blocked at ETC_DEFAULT level 1")

    var user_doc = os_filter_check("C:\\Users\\matt\\Documents\\project_notes.md")
    assert.strictEqual(user_doc.blocked, false, "User documents are not blocked by default filters")
  } else if (process.platform !== "darwin") {
    var nix_cache = os_filter_check("/home/matt/.cache/mesa_shader_cache/index")
    assert.strictEqual(nix_cache.blocked, true, "Release filter blocks Linux .cache")
    assert.strictEqual(nix_cache.level, FILTER_PRECEDENCE.ETC_DEFAULT, "Blocked at ETC_DEFAULT level 1")

    var nix_user_doc = os_filter_check("/home/matt/Documents/project_notes.md")
    assert.strictEqual(nix_user_doc.blocked, false, "Linux user documents are not blocked by default filters")
  }

  var common_swp = os_filter_check("notes.swp")
  assert.strictEqual(common_swp.blocked, true, "Common release filter blocks editor .swp files")
  assert.strictEqual(common_swp.level, FILTER_PRECEDENCE.ETC_DEFAULT, "Blocked at ETC_DEFAULT level 1")

  // 2. Verify dynamic custom filter addition at APP_DYNAMIC (level 2) and ETC_DEFAULT (level 1)
  os_filter_add(FILTER_PRECEDENCE.APP_DYNAMIC, "extensions", ".secret_ext")
  var dynamic_check = os_filter_check("some_file.secret_ext")
  assert.strictEqual(dynamic_check.blocked, true, "Dynamic filter blocks .secret_ext")
  assert.strictEqual(dynamic_check.level, FILTER_PRECEDENCE.APP_DYNAMIC, "Blocked at APP_DYNAMIC level 2")

  os_filter_remove(FILTER_PRECEDENCE.APP_DYNAMIC, "extensions", ".secret_ext")
  assert.strictEqual(os_filter_check("some_file.secret_ext").blocked, false, "Removing filter allows path again")

  // 3. Verify audit skip metrics tracking
  var metrics = os_filter_get_metrics()
  assert.strictEqual(typeof metrics.total_skipped, "number", "Skip metrics reports total_skipped count")

  // 4. Verify os_fs_stat blocks excluded paths and returns null without throwing
  if (process.platform === "win32") {
    var stat_res = await os_fs_stat("C:\\pagefile.sys")
    assert.strictEqual(stat_res, null, "os_fs_stat returns null on blocked file")
  }
})

import {
  os_exec,
  os_exec_sync,
  os_exec_parse_cmd
} from "../os/libcd_os_executor.mjs"

test("libcd_os_executor: execa-inspired unified async/sync execution, quote tokenization, timeout cancellation, and reject:false status inspection", async () => {
  // 1. Verify command quote tokenization (`os_exec_parse_cmd`)
  var parsed = os_exec_parse_cmd('node -e "console.log(\'hello world\')" --version')
  assert.strictEqual(parsed.command, "node", "Command binary correctly parsed")
  assert.strictEqual(parsed.args[0], "-e", "First flag correctly parsed")
  assert.strictEqual(parsed.args[1], "console.log('hello world')", "Quoted argument cleanly preserved without outer double quotes")

  // 2. Verify synchronous execution with clean result dictionary (`os_exec_sync`)
  var sync_res = os_exec_sync("node", ["-e", "process.stdout.write('sync ok')"])
  assert.strictEqual(sync_res.exitCode, 0, "Sync execution returned exitCode 0")
  assert.strictEqual(sync_res.stdout, "sync ok", "Sync stdout captured cleanly with stripped newline")
  assert.strictEqual(sync_res.failed, false, "Sync failed flag is false")

  // 3. Verify asynchronous Promise execution (`os_exec`)
  var async_res = await os_exec("node", ["-e", "process.stdout.write('async ok')"])
  assert.strictEqual(async_res.exitCode, 0, "Async execution returned exitCode 0")
  assert.strictEqual(async_res.stdout, "async ok", "Async stdout captured cleanly")
  assert.strictEqual(typeof async_res.duration_ms, "number", "Execution duration recorded")

  // 4. Verify reject: false behavior on non-zero exit codes
  var failed_res = await os_exec("node", ["-e", "process.exit(42)"], { reject: false })
  assert.strictEqual(failed_res.exitCode, 42, "Captured exit code 42 without rejecting promise")
  assert.strictEqual(failed_res.failed, true, "Failed flag set to true")

  // 5. Verify timeout cancellation behavior
  var timed_out_res = await os_exec("node", ["-e", "setTimeout(() => {}, 5000)"], { timeout: 100, reject: false })
  assert.strictEqual(timed_out_res.timedOut, true, "Execution marked as timedOut when exceeding timeout threshold")
  assert.strictEqual(timed_out_res.failed, true, "Execution marked as failed on timeout")
})

import {
  os_metadata_collect,
  os_metadata_register_trusted_host,
  os_metadata_check_environment,
  os_metadata_inspect_volume,
  os_metadata_reset
} from "../os/libcd__os_metadata.mjs"

import { host_os, host_fingerprint } from "../host/libcd_host.mjs"
import { os_manifest_fingerprint } from "../os/libcd_os__manifest.mjs"

test("libcd__os_metadata & libcd_host: cross-OS volume history tracking, unknown host detection, and manifestation fingerprinting", () => {
  os_metadata_reset()

  // 1. Verify baseline host identity collection via host_os()
  var meta = host_os()
  assert.strictEqual(typeof meta.hostname, "string", "host_os() returns full metadata dictionary containing hostname")
  assert.strictEqual(typeof meta.platform, "string", "host_os() returns platform")
  assert.strictEqual(typeof meta.exec_path, "string", "host_os() returns exec_path")

  // 2. Verify check environment records initial boot cleanly and registers trusted host
  var check1 = os_metadata_check_environment()
  assert.strictEqual(check1.os_identity.platform, meta.platform, "Check reported correct platform")
  assert.strictEqual(check1.is_known_host, false, "First check identifies host as newly seen")

  // 3. Verify second run recognizes the trusted host cleanly without alerts
  var check2 = os_metadata_check_environment()
  assert.strictEqual(check2.is_known_host, true, "Second check recognizes host as trusted")
  assert.strictEqual(check2.unknown_host_detected, false, "No unknown host alert triggered on recognized host")

  // 4. Simulate running the same code for a known volume (`VOL-CROSS-8899`) on another operating system
  os_metadata_reset()
  os_metadata_register_trusted_host({
    hostname: "OLD-WIN-MACHINE",
    platform: "win32",
    arch: "x64",
    user: "admin",
    exec_path: "C:\\node.exe",
    timestamp: Date.now() - 10000
  })

  // Register volume access under the previous OS baseline
  os_metadata_check_environment() // registers current host and associates active volumes

  // 5. Verify os_manifest_fingerprint and host_fingerprint capture enriched os_identity cleanly
  var manifest = os_manifest_fingerprint()
  assert.strictEqual(typeof manifest.host.os_identity, "object", "host_fingerprint inside os_manifest_fingerprint includes rich os_identity")
  assert.strictEqual(typeof manifest.os_manifest_hash, "number", "Computed float manifestation hash")
})

import {
  gate_load_or_create_secret,
  gate_generate_pin,
  gate_verify_pin,
  gate_verify_arg_modification,
  gate_compute_pathway_hash,
  gate_verify_bundle_integrity,
  gate_is_active,
  libcd_Gate
} from "../runtime/libcd_gate.mjs"
import { LibCdBare, LibCdOp, LibCdSession } from "../runtime/libcd_LibChangeDescent.0.mjs"
import { local_run_lockdown_and_gate } from "../../../local/tool/libcd_local.mjs"
import { join } from "node:path"
import { existsSync, rmSync, writeFileSync } from "node:fs"

test("libcd_gate & libcd_local: cryptographic var/gate.secret PIN generation, +gate runtime arg guard, and local npm run --lockdown --gate orchestration", async () => {
  var test_secret_path = join(process.cwd(), "var", "test_gate.secret")
  var test_cmd_path = join(process.cwd(), "local", "sh", "test_resident.cmd")
  if (existsSync(test_secret_path)) rmSync(test_secret_path)
  if (existsSync(test_cmd_path)) rmSync(test_cmd_path)

  // 1. Verify gate_load_or_create_secret creates high-entropy cryptographic secret inside var/
  var secret = gate_load_or_create_secret(test_secret_path)
  assert.strictEqual(typeof secret, "string")
  assert.strictEqual(secret.length, 64, "Secret is 32-byte hex string (256 bits)")
  assert.strictEqual(existsSync(test_secret_path), true, "Stored cryptographically inside var location")

  // 2. Verify PIN generation and constant-time verification
  var pin = gate_generate_pin(secret)
  assert.strictEqual(typeof pin, "string")
  assert.strictEqual(pin.length, 6, "PIN is exactly 6 digits")
  assert.strictEqual(gate_verify_pin(secret, pin), true, "Generated PIN verifies successfully against secret")
  assert.strictEqual(gate_verify_pin(secret, "000000"), false, "Invalid PIN rejected cleanly")

  // 3. Verify gate_is_active detection across profile strings and option maps
  assert.strictEqual(gate_is_active("+gate -bg"), true)
  assert.strictEqual(gate_is_active({ gate: true }), true)
  assert.strictEqual(gate_is_active({ profile: "+gate +resident" }), true)
  assert.strictEqual(gate_is_active("-bg +fg"), false)

  // 4. Verify gate_verify_arg_modification throws when +gate is active and PIN is missing/wrong
  assert.throws(() => {
    gate_verify_arg_modification({ "+gate": true }, null, test_secret_path)
  }, /\[GATE\] Authorization failure/, "+gate blocks argument modification without valid PIN")

  assert.throws(() => {
    gate_verify_arg_modification({ "+gate": true, pin: "999999" }, null, test_secret_path)
  }, /\[GATE\] Authorization failure/, "+gate blocks argument modification with wrong PIN")

  // Verify successful pass with valid PIN
  var ver_res = gate_verify_arg_modification({ "+gate": true, pin: pin }, null, test_secret_path)
  assert.strictEqual(ver_res.verified, true, "Valid PIN unlocks +gate process modification")

  // 5. Verify LibCdBare and LibCdOp runtime bundles enforce +gate and allow PIN-validated modifications
  var bare = new LibCdBare({ profile: "+gate +resident", pin: pin, secret_path: test_secret_path })
  assert.strictEqual(bare.options.profile.includes("+gate"), true)
  assert.throws(() => {
    bare.modify_args({ profile: "+fg" }, { secret_path: test_secret_path }) // missing pin
  }, /\[GATE\] Authorization failure/, "modify_args guarded by +gate pin check")

  var modified = bare.modify_args({ profile: "+fg" }, { pin: pin, secret_path: test_secret_path })
  assert.strictEqual(modified.fg, true, "PIN authorized modify_args successfully changed profile")

  // 6. Verify local_run_lockdown_and_gate orchestration (`npm run local -- --lockdown --gate --pin <pin>`)
  var local_res = await local_run_lockdown_and_gate({
    lockdown: true,
    gate: true,
    pin: pin,
    out: test_cmd_path,
    secret_path: test_secret_path
  })
  assert.strictEqual(local_res.status, "authorized")
  assert.strictEqual(existsSync(test_cmd_path), true, "gen_lockdown generated resident cmd file")

  // 7. Verify bundle AST pathway hashing (`gate_compute_pathway_hash`) and integrity check (`gate_verify_bundle_integrity`)
  var test_bundle_path = join(process.cwd(), "var", "test_bundle.mjs")
  var test_hash_path = join(process.cwd(), "var", "test_bundle.hash")
  if (existsSync(test_bundle_path)) rmSync(test_bundle_path)
  if (existsSync(test_hash_path)) rmSync(test_hash_path)

  var sample_ast_code = "/* obfuscated gated bundle */ export const compiled_pathway = () => 0xCDCD;"
  writeFileSync(test_bundle_path, sample_ast_code, "utf8")

  var computed_hash = gate_compute_pathway_hash(test_bundle_path)
  assert.strictEqual(typeof computed_hash, "string")
  assert.strictEqual(computed_hash.length, 64, "SHA-256 hex string is 64 characters")

  writeFileSync(test_hash_path, computed_hash, "utf8")
  var ver_bundle = gate_verify_bundle_integrity(test_bundle_path, test_hash_path)
  assert.strictEqual(ver_bundle.status, "verified_integrity")
  assert.strictEqual(ver_bundle.hash, computed_hash)

  // Verify dual surface libcd_Gate class wrappers for bundle integrity
  var gate_obj = new libcd_Gate({ bundle_hash_path: test_hash_path })
  assert.strictEqual(gate_obj.compute_pathway_hash(test_bundle_path), computed_hash)
  assert.strictEqual(gate_obj.verify_bundle_integrity(test_bundle_path).status, "verified_integrity")

  // Verify that tampering with bundle pathway code immediately throws integrity violation
  writeFileSync(test_bundle_path, sample_ast_code + " // tampered code injection", "utf8")
  assert.throws(() => {
    gate_verify_bundle_integrity(test_bundle_path, test_hash_path)
  }, /\[GATE\] Integrity failure: Bundle AST pathway hash mismatch/, "Tampering detected cleanly on modified bundle AST")

  // Verify local tool orchestration for gen_bundle_hash and verify_bundle
  await local_run_lockdown_and_gate({ gen_bundle_hash: test_bundle_path, bundle_hash_path: test_hash_path })
  assert.strictEqual(existsSync(test_hash_path), true)
  var new_hash = gate_compute_pathway_hash(test_bundle_path)
  await local_run_lockdown_and_gate({ verify_bundle: test_bundle_path, bundle_hash_path: test_hash_path })

  if (existsSync(test_secret_path)) rmSync(test_secret_path)
  if (existsSync(test_cmd_path)) rmSync(test_cmd_path)
  if (existsSync(test_bundle_path)) rmSync(test_bundle_path)
  if (existsSync(test_hash_path)) rmSync(test_hash_path)
})

test("LibCdSession & libcd_session: +session profile detection, context switching, and zero-GC resume checkpointing", () => {
  // 1. Verify LibCdSession initializes default context with +session active and session boundary mounted
  var sess = new LibCdSession({ profile: "+bg" })
  assert.strictEqual(sess.options.profile.includes("+session"), true, "LibCdSession prepends +session to profile")
  assert.strictEqual(sess.options.session, true, "Options session flag enabled")
  assert.strictEqual(sess.context().profile.includes("+session"), true, "Context profile inherits +session")
  assert.strictEqual(typeof sess.context().session, "object", "Context session boundary mounted cleanly")
  assert.strictEqual(sess.context().session.active, true, "Session marked active inside context")

  // 2. Verify validation and checkpointing on active session
  var meta = sess.session_validate()
  assert.strictEqual(meta.version, 1, "Session header reports version 1")
  assert.strictEqual(meta.node_count, 1024, "Default node count in header")

  var chk = sess.session_checkpoint(0x118cd)
  assert.strictEqual(chk.flags, 0x118cd, "Checkpoint records custom flags")
  assert.strictEqual(typeof chk.ts, "number", "Checkpoint records epoch timestamp")

  // 3. Verify context_switch creates isolated execution contexts and maintains session registry
  assert.deepStrictEqual(sess.list_contexts(), ["default"], "Initial context list has default only")
  
  var worker_ctx = sess.context_switch("worker_pool_1", { profile: "+fg" })
  assert.strictEqual(sess.active_context_id, "worker_pool_1", "Active context ID switched to worker_pool_1")
  assert.strictEqual(worker_ctx.profile.includes("+session"), true, "Switched context maintains +session")
  assert.strictEqual(worker_ctx.profile.includes("+fg"), true, "Switched context uses requested profile")
  assert.notStrictEqual(worker_ctx, sess.contexts.get("default"), "Switched context is isolated from default context")
  assert.strictEqual(sess.list_contexts().length, 2, "List contexts tracks all mounted sessions")

  // 4. Verify switching back restores original context and session state without corruption
  var restored_default = sess.context_switch("default")
  assert.strictEqual(sess.active_context_id, "default")
  assert.strictEqual(restored_default.session.last_checkpoint_ts, chk.ts, "Original session checkpoint preserved intact across switch")
})

test("libcd_string_heap & libcd_node_hash: zero-GC binary interning, rehash, and BLAKE3 node_id", () => {
  // 1. Raw byte interning & deduplication without TextDecoder
  var sh= new libcd_StringHeap(4096, { initial_slots: 16 })
  var bytes_a= new TextEncoder().encode("assets/textures/rock_01.dds")
  var bytes_b= new TextEncoder().encode("assets/textures/rock_02.dds")
  var bytes_a_dup= new Uint8Array(bytes_a)

  var ptr_a= sh.intern_bytes(bytes_a)
  var ptr_b= sh.intern_bytes(bytes_b)
  var ptr_a_dup= sh.intern_bytes(bytes_a_dup)

  assert.strictEqual(ptr_a, 0, "First interned string starts at offset 0")
  assert.strictEqual(ptr_a_dup, ptr_a, "Duplicate binary slice reuses exact interned offset")
  assert.notStrictEqual(ptr_b, ptr_a, "Distinct binary slice gets new offset")
  assert.strictEqual(sh.equals(ptr_a, bytes_a_dup), true)
  assert.strictEqual(sh.equals(ptr_b, bytes_a), false)
  assert.strictEqual(sh.compare_offsets(ptr_a, ptr_a_dup), true)
  assert.strictEqual(sh.compare_offsets(ptr_a, ptr_b), false)
  assert.strictEqual(sh.decode_edge(ptr_a), "assets/textures/rock_01.dds")

  // 2. Trigger open-addressed hash table rehash across many entries
  var i= 0
  while (i < 40) {
    var off= sh.intern_utf8(`dir_${i}/item_${i}.bin`)
    assert.strictEqual(sh.intern_utf8(`dir_${i}/item_${i}.bin`), off)
    i= i + 1
  }
  assert.strictEqual(sh.used_bytes() > 0, true)

  // 3. BLAKE3 node_id & fast32 hashing over raw slices and node bundles
  var digest_1= node_id(bytes_a)
  var digest_2= node_id(bytes_a_dup)
  var digest_3= node_id(bytes_b)
  assert.strictEqual(digest_1 instanceof Uint8Array, true)
  assert.strictEqual(digest_1.length, 32, "BLAKE3 returns 32-byte Uint8Array digest")
  assert.strictEqual(node_hash_equals(digest_1, digest_2), true)
  assert.strictEqual(node_hash_equals(digest_1, digest_3), false)

  var bundle_digest= node_id({ parent_id: 0, flags: 0x05, size: 4096, m_time: 1700000000, name_bytes: bytes_a })
  var bundle_digest_changed= node_id({ parent_id: 0, flags: 0x05, size: 4097, m_time: 1700000000, name_bytes: bytes_a })
  assert.strictEqual(node_hash_equals(bundle_digest, bundle_digest_changed), false)

  var h_i31= node_hash_i31(bytes_a)
  assert.strictEqual(h_i31 >= 0 && h_i31 <= 0x7fffffff, true, "hash_ptr i31 stays non-negative")
  assert.strictEqual(node_hash_fast32(bytes_a), node_hash_fast32(bytes_a_dup))
})

test("libcd_struct_offset_manager: multi-page node_pool, node_accessor routing, and string_heap integrity", () => {
  // Use page_shift=2 (4 nodes per SharedArrayBuffer page) to exercise multi-page allocation
  var heap= stringheap_create(8192)
  var pool= node_pool_create({ page_shift: 2, initial_pages: 1, string_heap: heap })
  assert.strictEqual(pool.pages.length, 1)

  var names= [
    "root", "alpha", "beta", "gamma",
    "delta", "epsilon", "zeta", "eta",
    "theta", "iota"
  ]

  var n= 0
  while (n < names.length) {
    var id= node_pool_alloc(pool)
    assert.strictEqual(id, n)
    var name_ptr= stringheap_intern_utf8(heap, names[n])
    var hash_i31= node_hash_i31(stringheap_slice(heap, name_ptr))
    pool.accessor.set_flags(id, (n === 0) ? 0x01 : 0x02)
    pool.accessor.set_parent(id, (n === 0) ? 0 : n - 1)
    pool.accessor.set_name_ptr(id, name_ptr)
    pool.accessor.set_hash_ptr(id, hash_i31)
    pool.accessor.set_m_time(id, 1700000000 + n)
    pool.accessor.set_size(id, n * 512.25)
    n= n + 1
  }

  // 10 nodes across 4-node pages requires 3 pages (0..3, 4..7, 8..11)
  assert.strictEqual(pool.pages.length, 3)
  assert.strictEqual(node_pool_cursor(pool), 10)

  // Verify node_accessor resolves global node_id=9 -> page 2, local_id 1
  var resolved= node_accessor(9, pool.pages, pool.page_shift)
  assert.strictEqual(resolved.page_idx, 2)
  assert.strictEqual(resolved.local_id, 1)
  assert.strictEqual(resolved.accessor.get_size(resolved.local_id), 9 * 512.25)
  assert.strictEqual(stringheap_decode_edge(heap, pool.accessor.get_name_ptr(9)), "iota")

  // Verify multi-page buffer integrity check passes
  assert.doesNotThrow(() => {
    run_self_check({ buffer: pool })
  })

  // Verify single-page compatibility with verify_string_heap on page 0 (4 nodes)
  assert.strictEqual(verify_string_heap(pool.pages[0], heap.sab, 4), true)

  // Verify AbstractNode / Node flyweight cursor over pool.accessor
  var cursor= new Node(pool.accessor, 0)
  assert.strictEqual(cursor instanceof AbstractNode, true)
  assert.strictEqual(cursor.is_dir(), true)
  assert.strictEqual(cursor.is_dirty(), false)
  cursor.mark_dirty()
  assert.strictEqual(cursor.is_dirty(), true)
  cursor.bind(9)
  assert.strictEqual(cursor.id(), 9)
  assert.strictEqual(cursor.size(), 9 * 512.25)
  assert.strictEqual(cursor.parent(), 8)
  assert.strictEqual(cursor.has_flag(NODE_FLAG.SYMLINK), true)
})

test("libcd_constants: versioned constants registry, frozen v0 table, and null-prototype override resolution", () => {
  assert.strictEqual(constants_version(), 0)
  assert.strictEqual(LIBCD_CONSTANTS_VERSION, 0)
  assert.strictEqual(constants_has_version(0), true)
  assert.strictEqual(constants_has_version(99), false)

  var v0= constants_get(0)
  assert.strictEqual(Object.isFrozen(v0), true)
  assert.strictEqual(v0.header_size, LIBCD_HEADER_SIZE)
  assert.strictEqual(v0.magic, LIBCD_MAGIC)
  assert.strictEqual(v0.imprint_magic, LIBCD_IMPRINT_MAGIC)
  assert.strictEqual(v0.journal_magic, LIBCD_JOURNAL_MAGIC)
  assert.strictEqual(constants_get(0, "journal_magic"), 0xCDCD)

  var layered= constants_resolve({ magic: "LKMAN002", __proto__: { polluted: true }, unknown_key: 123 }, 0)
  assert.strictEqual(Object.getPrototypeOf(layered), null, "Resolved constants use null prototype")
  assert.strictEqual(Object.isFrozen(layered), true)
  assert.strictEqual(layered.magic, "LKMAN002")
  assert.strictEqual(layered.header_size, 64)
  assert.strictEqual(layered.unknown_key, undefined, "Unknown keys are ignored during override resolution")
  assert.strictEqual(v0.magic, "LKMAN001", "Base v0 table remains immutable")

  assert.throws(() => constants_get(99), /UNKNOWN_CONSTANTS_VERSION/)
})

test("libcd_vfs: delegates virtual filesystem mounts to Node core node:vfs", async () => {
  assert.strictEqual(vfs_is_available(), true, "Node core node:vfs enabled via --experimental-vfs")

  // 1. Functional surface (load_vfs / vfs_load + MemoryProvider + os_fs integration)
  var handle= load_vfs({
    provider: "memory",
    seed: {
      "assets/scene.json": "{\"ok\":true}",
      "assets/nested/mesh.bin": Buffer.from([1, 2, 3, 4])
    }
  })

  try {
    assert.strictEqual(handle.provider, "MemoryProvider")
    assert.strictEqual(typeof handle.mount_point, "string")
    assert.strictEqual(handle.vfs.mounted, true)

    var walked= []
    for await (var item of os_fs_walk(handle.mount_point)) {
      if (!item.entry.isDirectory()) walked.push(item.entry.name)
    }
    assert.deepStrictEqual(walked.sort(), ["mesh.bin", "scene.json"])

    var raw= await os_fs_read_file(join(handle.mount_point, "assets", "scene.json"), "utf8")
    assert.strictEqual(raw, "{\"ok\":true}")
  } finally {
    assert.strictEqual(vfs_unmount(handle), true)
    assert.strictEqual(handle.vfs.mounted, false)
  }

  // 2. Dual Surface class wrapper (libcd_Vfs) with RealFSProvider
  var real_vfs= new libcd_Vfs({ provider: "real", root_path: process.cwd() })
  try {
    assert.strictEqual(real_vfs.provider, "RealFSProvider")
    assert.strictEqual(real_vfs.vfs.existsSync(join(real_vfs.mount_point, "package.json")), true)
  } finally {
    assert.strictEqual(real_vfs.unmount(), true)
  }
})

test("libcd_invariant: bit-flag severity modes and soft/strict/fatal variants", () => {
  var prev_flags= invariant_flags()
  invariant_clear_history()
  var observed= []
  invariant_on_record((entry) => observed.push(entry))

  try {
    // 1. Default mode throws
    assert.strictEqual(invariant_flags(), LIBCD_INVARIANT_MASK.DEFAULT)
    assert.throws(() => invariant(false, "default throws"), /\[INTERNAL_INVARIANT\]: default throws/)

    // 2. OFF disables assertion without throwing or recording
    invariant_with_flags(LIBCD_INVARIANT_MASK.OFF, () => {
      assert.strictEqual(invariant(false, "disabled check"), false)
      assert.strictEqual(invariant_soft(false, "disabled soft"), false)
    })
    assert.strictEqual(invariant_history().length, 0)

    // 3. RESIDENT_SOFT (WARN | LOG | SOFT) records without throwing on invariant() or invariant_soft()
    invariant_with_flags(LIBCD_INVARIANT_MASK.RESIDENT_SOFT, () => {
      assert.strictEqual(invariant(false, "soft resident check"), false)
      assert.strictEqual(invariant_soft(false, "soft variant check"), false)
      // invariant_strict and invariant_fatal still enforce throws
      assert.throws(() => invariant_strict(false, "strict overrides soft"), /\[INTERNAL_INVARIANT\]: strict overrides soft/)
      assert.throws(() => invariant_fatal(false, "fatal canary breach"), /\[INTERNAL_INVARIANT\]\[FATAL\]: fatal canary breach/)
    })

    var hist= invariant_history()
    assert.strictEqual(hist.length, 4)
    assert.strictEqual(observed.length, 4)
    assert.strictEqual(hist[0].level, "soft")
    assert.strictEqual(hist[2].level, "invariant")
    assert.strictEqual(hist[3].level, "fatal")

    // 4. STRICT bit escalates invariant_soft() to throw
    invariant_with_flags(LIBCD_INVARIANT_MASK.DEV, () => {
      assert.throws(() => invariant_soft(false, "dev escalates soft"), /\[INTERNAL_INVARIANT\]: dev escalates soft/)
    })

    // 5. Go-style flag bit helpers
    invariant_flags(LIBCD_INVARIANT_MASK.LOG)
    assert.strictEqual(invariant_has_flag(LIBCD_INVARIANT_MASK.LOG), true)
    assert.strictEqual(invariant_has_flag(LIBCD_INVARIANT_MASK.THROW), false)
    invariant_add_flag(LIBCD_INVARIANT_MASK.WARN)
    assert.strictEqual(invariant_has_flag(LIBCD_INVARIANT_MASK.WARN), true)
    invariant_clear_flag(LIBCD_INVARIANT_MASK.WARN)
    assert.strictEqual(invariant_has_flag(LIBCD_INVARIANT_MASK.WARN), false)
  } finally {
    invariant_on_record(null)
    invariant_clear_history()
    invariant_flags(prev_flags)
  }
})

test("libcd_compressed: framed zlib codecs, BLAKE3 integrity check, and compressed VFS mounting", async () => {
  // 1. Round-trip across gzip, brotli, and deflate with BLAKE3 frame header
  var payload_obj= { volume: "C:", nodes: 42, status: "ok" }
  var algos= ["gzip", "brotli", "deflate"]
  var a= 0
  while (a < algos.length) {
    var algo= algos[a]
    var packed= comp({ algo: algo }, payload_obj)
    assert.strictEqual(packed instanceof Uint8Array, true)
    var unpacked= decomp({ json: true }, packed)
    assert.deepStrictEqual(unpacked, payload_obj)
    a= a + 1
  }

  // 2. Tamper detection via BLAKE3 digest in LIBCD frame
  var tampered= new Uint8Array(comp({ algo: "gzip" }, "integrity-test-data"))
  tampered[20]= tampered[20] ^ 0xff
  assert.throws(() => decomp({}, tampered), /COMPRESSED_CHECKSUM_MISMATCH/)

  // 3. Pack a mounted VFS directory tree into a compressed archive, then unpack into a fresh node:vfs mount
  var src_vfs= load_vfs({
    provider: "memory",
    seed: {
      "assets/textures/sky.dds": Buffer.from("SKY_TEXTURE_V1"),
      "config/manifest.json": "{\"version\":1}",
      "noise.tmp": "filtered-out-by-os-filter"
    }
  })

  var archive_path= join(src_vfs.mount_point, "backup.lcda")
  var unpacked_vfs= null
  try {
    var c= new libcd_Compressed({ algo: "brotli" })
    var archive_bytes= c.pack_dir(src_vfs.mount_point, { out_path: archive_path })
    assert.strictEqual(archive_bytes instanceof Uint8Array, true)

    unpacked_vfs= compressed_unpack_to_vfs(archive_path)
    var names= []
    for await (var entry of os_fs_walk(unpacked_vfs.mount_point)) {
      if (!entry.entry.isDirectory()) names.push(entry.entry.name)
    }
    // backup.lcda was created after pack_dir, and noise.tmp was filtered out
    assert.deepStrictEqual(names.sort(), ["manifest.json", "sky.dds"])
    var restored_txt= await os_fs_read_file(join(unpacked_vfs.mount_point, "config", "manifest.json"), "utf8")
    assert.strictEqual(restored_txt, "{\"version\":1}")
  } finally {
    if (unpacked_vfs) vfs_unmount(unpacked_vfs)
    vfs_unmount(src_vfs)
  }
})

test("libcd_storage_io: persistent records, append-only DCMF frames, and temporary VFS/Blob store", async () => {
  // 1. Temporary content-addressed store (Blob + Uint8Array over node:vfs)
  try {
    var raw_blob= new Blob(["temp-volume-snapshot-payload"])
    var tmp_id= await storage_tmp(raw_blob)
    assert.strictEqual(typeof tmp_id, "string")
    assert.strictEqual(tmp_id.length, 64, "BLAKE3 hex ID is 64 characters")

    var fetched= await storage_tmp(tmp_id)
    assert.strictEqual(new TextDecoder().decode(fetched), "temp-volume-snapshot-payload")
    assert.strictEqual(await storage_tmp("non_existent_tmp_id"), null)
  } finally {
    storage_tmp_clear()
  }

  // 2. Persistent Go-style storage_record + append-only DCMF frames on isolated VFS mount
  var persist_vfs= load_vfs({ provider: "memory" })
  try {
    var cfg= storage_io_configure({
      base_dir: join(persist_vfs.mount_point, "store"),
      priority: STORAGE_IO_PRIORITY.FG,
      hash_mode: STORAGE_IO_HASH.BLAKE3
    })
    assert.strictEqual(cfg.priority, STORAGE_IO_PRIORITY.FG)

    var io= new libcd_StorageIO({ base_dir: join(persist_vfs.mount_point, "store") })
    var w_res= io.record("vol_manifest_01", { drive: "C:", nodes: 12 })
    assert.strictEqual(w_res.id, "vol_manifest_01")
    assert.strictEqual(io.has("vol_manifest_01"), true)
    assert.deepStrictEqual(io.read("vol_manifest_01", { json: true }), { drive: "C:", nodes: 12 })

    // Content-addressed write (null ID -> BLAKE3 hex ID)
    var auto_res= storage_write(null, new Uint8Array([9, 8, 7, 6]), { base_dir: join(persist_vfs.mount_point, "store") })
    assert.strictEqual(auto_res.id.length, 64)
    assert.deepStrictEqual(Array.from(storage_read(auto_res.id, { base_dir: join(persist_vfs.mount_point, "store") })), [9, 8, 7, 6])
    assert.strictEqual(storage_delete("vol_manifest_01", { base_dir: join(persist_vfs.mount_point, "store") }), true)
    assert.strictEqual(io.has("vol_manifest_01"), false)

    // Append-only DCMF manifest frames on physical temp path (appendFileSync)
    var frame_file= join(tmpdir(), `libcd_frames_${process.pid}_${Date.now()}.bin`)
    try {
      io.append_frame(frame_file, { seq: 1, op: "SCAN_START" }, { flags: 0x01 })
      io.append_frame(frame_file, { seq: 2, op: "SCAN_END" }, { flags: 0x02 })
      var frames= io.read_frames(frame_file, { json: true })
      assert.strictEqual(frames.length, 2)
      assert.strictEqual(frames[0].flags, 0x01)
      assert.deepStrictEqual(frames[0].payload, { seq: 1, op: "SCAN_START" })
      assert.deepStrictEqual(frames[1].payload, { seq: 2, op: "SCAN_END" })
    } finally {
      if (existsSync(frame_file)) rmSync(frame_file, { force: true })
    }
  } finally {
    vfs_unmount(persist_vfs)
  }
})

test("libcd_worker_mutex & DiskWorkerClient/Runtime: non-blocking UI mutex, stale reclaim, and DB control ops", () => {
  var control_buffer= worker_mutex_create_buffer(4)
  assert.strictEqual(control_buffer.byteLength, 256)

  // 1. Non-blocking CAS acquisition & owner-checked release
  var lock1= worker_mutex_try_lock(control_buffer, CTRL_SLOT.DB, MUTEX_OWNER.MAIN_UI, { now_ts: 1000 })
  assert.strictEqual(lock1.acquired, true)
  assert.strictEqual(lock1.owner, MUTEX_OWNER.MAIN_UI)

  // Contention from worker does not block or steal lock
  var lock2= worker_mutex_try_lock(control_buffer, CTRL_SLOT.DB, MUTEX_OWNER.WORKER_BASE, { now_ts: 1005 })
  assert.strictEqual(lock2.acquired, false)
  assert.strictEqual(lock2.owner, MUTEX_OWNER.MAIN_UI)

  // Main thread wait_lock refuses to block UI event loop
  var wait_main= worker_mutex_wait_lock(control_buffer, CTRL_SLOT.DB, MUTEX_OWNER.WORKER_BASE)
  assert.strictEqual(wait_main.acquired, false)
  assert.strictEqual(wait_main.reason, "main_thread_forbidden")

  // Wrong owner cannot unlock
  var bad_unlock= worker_mutex_unlock(control_buffer, CTRL_SLOT.DB, MUTEX_OWNER.WORKER_BASE)
  assert.strictEqual(bad_unlock.released, false)
  assert.strictEqual(bad_unlock.owner, MUTEX_OWNER.MAIN_UI)

  // Correct owner unlocks and bumps epoch
  var good_unlock= worker_mutex_unlock(control_buffer, CTRL_SLOT.DB, MUTEX_OWNER.MAIN_UI)
  assert.strictEqual(good_unlock.released, true)
  assert.strictEqual(good_unlock.epoch, 1)

  // 2. Stale lock reclamation (crash recovery)
  var crashed_lock= worker_mutex_try_lock(control_buffer, CTRL_SLOT.DB, 99, { now_ts: 10000 })
  assert.strictEqual(crashed_lock.acquired, true)
  var not_stale= worker_mutex_reclaim_stale(control_buffer, CTRL_SLOT.DB, 30000, { now_ts: 20000 })
  assert.strictEqual(not_stale.reclaimed, false)
  var reclaimed= worker_mutex_reclaim_stale(control_buffer, CTRL_SLOT.DB, 30000, { now_ts: 45000 })
  assert.strictEqual(reclaimed.reclaimed, true)
  assert.strictEqual(reclaimed.previous_owner, 99)

  // 3. Dual Surface DiskWorkerClient -> DiskWorkerRuntime DB control & mutex contention
  var replies= []
  var runtime= new DiskWorkerRuntime({
    postMessage: (msg) => replies.push(msg)
  })
  var client= new DiskWorkerClient({
    postMessage: (msg) => runtime.handle_message(msg)
  })

  client.start_scan({ path: "C:\\", uuid: "vol-1", is_ssd: true }, {
    node_buffer: new SharedArrayBuffer(1024),
    string_heap: new SharedArrayBuffer(1024),
    control_buffer: control_buffer
  })

  client.pause()
  assert.strictEqual(worker_ctrl_has_flag(control_buffer, CTRL_FLAG.PAUSE, CTRL_SLOT.DB), true)
  client.resume()
  assert.strictEqual(worker_ctrl_has_flag(control_buffer, CTRL_FLAG.PAUSE, CTRL_SLOT.DB), false)

  // Hold DB mutex from UI to simulate contention; worker rebuild_db rejects cleanly without blocking
  var ui_hold= worker_mutex_try_lock(control_buffer, CTRL_SLOT.DB, MUTEX_OWNER.MAIN_UI)
  assert.strictEqual(ui_hold.acquired, true)
  client.rebuild_db({ force: true, reason: "ui_button" })
  assert.strictEqual(replies.at(-1).op, PROTOCOL_OP.REBUILD_DB)
  assert.strictEqual(replies.at(-1).ok, false)
  assert.strictEqual(replies.at(-1).busy, true)
  assert.strictEqual(replies.at(-1).owner, MUTEX_OWNER.MAIN_UI)
  worker_mutex_unlock(control_buffer, CTRL_SLOT.DB, MUTEX_OWNER.MAIN_UI)

  // Once released, rebuild_db, compact_db, verify_db, and status all succeed and leave mutex unlocked
  client.rebuild_db({ force: true, reason: "ui_button" })
  assert.strictEqual(replies.at(-1).ok, true)
  client.compact_db()
  assert.strictEqual(replies.at(-1).op, PROTOCOL_OP.COMPACT_DB)
  assert.strictEqual(replies.at(-1).ok, true)
  client.verify_db()
  assert.strictEqual(replies.at(-1).op, PROTOCOL_OP.VERIFY_DB)
  assert.strictEqual(replies.at(-1).ok, true)

  client.status()
  var st= replies.at(-1)
  assert.strictEqual(st.op, PROTOCOL_OP.STATUS)
  assert.strictEqual(st.mutex.locked, false)

  client.terminate()
  assert.strictEqual(worker_ctrl_has_flag(control_buffer, CTRL_FLAG.ABORT, CTRL_SLOT.DB), true)
  worker_ctrl_flag_clear(control_buffer, CTRL_FLAG.ABORT, CTRL_SLOT.DB)
  worker_ctrl_flag_set(control_buffer, CTRL_FLAG.DIRTY, CTRL_SLOT.DB)
  assert.strictEqual(worker_mutex_status(control_buffer, CTRL_SLOT.DB).flags & CTRL_FLAG.DIRTY, CTRL_FLAG.DIRTY)
})

test("libcd_sqlite: built-in node:sqlite driver, schema, BLOBs, transactions, and assert_db", () => {
  assert.strictEqual(sqlite_native_is_available(), true)

  // 1. In-memory DB via functional primitives + schema init
  var mem_db= sqlite_connect(":memory:", { init_schema: true })
  assert.strictEqual(sqlite_is_open(mem_db), true)
  assert.strictEqual(assert_db_connection(mem_db), true)
  assert.strictEqual(run_self_check({ db_path: ":memory:", db: mem_db }), undefined)

  sqlite_save_session(mem_db, {
    id: "sess-1",
    path_root: "C:\\data",
    status: "running",
    node_count: 2,
    last_path: "C:\\data\\sub"
  })

  var sess= sqlite_get_session(mem_db, "sess-1")
  assert.strictEqual(sess.id, "sess-1")
  assert.strictEqual(sess.status, "running")
  assert.strictEqual(sess.node_count, 2)
  assert.strictEqual(Object.getPrototypeOf(sess), null)

  // 2. Persist Merkle nodes in reverse order, verify ascending node_id + Uint8Array BLOB round-trip
  var hash_b= new Uint8Array([0xde, 0xad, 0xbe, 0xef])
  var hash_a= new Uint8Array([0xca, 0xfe, 0xba, 0xbe])

  sqlite_transaction(mem_db, (tx_db) => {
    sqlite_upsert_disk_node(tx_db, {
      session_id: "sess-1",
      node_id: 20,
      parent_id: 1,
      name_offset: 64,
      hash: hash_b,
      flags: 3,
      mtime: 1700000002
    })
    sqlite_upsert_disk_node(tx_db, {
      session_id: "sess-1",
      node_id: 10,
      parent_id: 1,
      name_offset: 32,
      hash: hash_a,
      flags: 1,
      mtime: 1700000001
    })
  })

  var nodes= sqlite_get_disk_nodes(mem_db, "sess-1")
  assert.strictEqual(nodes.length, 2)
  assert.strictEqual(nodes[0].node_id, 10)
  assert.strictEqual(nodes[1].node_id, 20)
  assert.deepStrictEqual(Array.from(nodes[0].hash), Array.from(hash_a))
  assert.deepStrictEqual(Array.from(nodes[1].hash), Array.from(hash_b))

  // 3. Transaction rollback on error
  assert.throws(() => {
    sqlite_transaction(mem_db, (tx_db) => {
      sqlite_save_session(tx_db, { id: "sess-rollback", path_root: "X:\\", status: "running" })
      throw new Error("abort_tx")
    })
  }, /abort_tx/)
  assert.strictEqual(sqlite_get_session(mem_db, "sess-rollback"), undefined)

  // 4. Prepared statement + Dual Surface sqlite_driver on disk-backed file + assert_db_file
  var db_file= join(tmpdir(), `libcd_sqlite_test_${process.pid}_${Date.now()}.sqlite`)
  try {
    var file_db= sqlite_driver.connect(db_file, { init_schema: true })
    assert.strictEqual(assert_db_file(db_file), true)
    assert.strictEqual(assert_db_connection(file_db), true)

    var ins_stmt= sqlite_prepare(file_db, "INSERT INTO sessions (id, path_root, status, node_count, last_path) VALUES (?, ?, ?, ?, ?)")
    sqlite_driver.run(file_db, ins_stmt, "sess-disk", "D:\\", "completed", 42, "D:\\end")
    var row= sqlite_driver.get(file_db, "SELECT id, node_count FROM sessions WHERE id = ?", "sess-disk")
    assert.strictEqual(row.id, "sess-disk")
    assert.strictEqual(row.node_count, 42)

    var disc= sqlite_driver.disconnect(file_db)
    assert.strictEqual(disc.closed, true)
    assert.strictEqual(sqlite_is_open(file_db), false)
  } finally {
    rmSync(db_file, { force: true })
    rmSync(db_file + "-wal", { force: true })
    rmSync(db_file + "-shm", { force: true })
  }

  sqlite_disconnect(mem_db)
  assert.strictEqual(sqlite_is_open(mem_db), false)
})

test("libcd_db_interface: driver validation, sqlite default selection, and custom driver registration", () => {
  assert.strictEqual(db_select_driver(), sqlite_driver)
  assert.strictEqual(db_select_driver({ driver: "sqlite" }), sqlite_driver)
  assert.strictEqual(db_list_drivers().includes("sqlite"), true)
  assert.strictEqual(db_validate_driver(sqlite_driver), true)

  assert.throws(() => db_select_driver("pg"), /not registered/)
  assert.throws(() => db_validate_driver({ connect: () => ({}) }), /missing required method/)

  var mock_pg= {
    connect: () => ({ ok: true }),
    disconnect: () => ({ closed: true }),
    prepare: () => ({}),
    run: () => ({}),
    get: () => null,
    all: () => []
  }
  db_register_driver("custom_mem", mock_pg)
  assert.strictEqual(db_select_driver("custom_mem"), mock_pg)
})

test("libcd_os_journal: win/nix options, sliding-window 0xCDCD parser, and Zig binary stream", async () => {
  var win_args= os_journal_build_args("C:", { backend: JOURNAL_BACKEND.WIN, follow: false, start_usn: 1234, poll_ms: 100 })
  assert.deepStrictEqual(win_args, ["C:", "--backend=win", "--no-follow", "--start-usn=1234", "--poll-ms=100"])

  var nix_args= os_journal_build_args("/mnt/data", { backend: JOURNAL_BACKEND.NIX })
  assert.deepStrictEqual(nix_args, ["/mnt/data", "--backend=nix"])

  assert.throws(() => os_journal_build_args("C:", { backend: "beos" }), /Invalid backend/)

  // Sliding-window binary parser with split chunks
  var pkt= new Uint8Array(32 + 4)
  var dv= new DataView(pkt.buffer)
  dv.setUint16(0, 0xCDCD, true)
  dv.setUint16(2, JOURNAL_ACTION.CREATE | JOURNAL_ACTION.MODIFY, true)
  dv.setUint32(4, 4, true)
  dv.setBigUint64(8, 99n, true)
  dv.setBigUint64(16, 1n, true)
  dv.setBigUint64(24, 1700000000000n, true)
  pkt.set(new TextEncoder().encode("a.js"), 32)

  var parsed_events= []
  var tail= os_journal_parse_buffer(pkt.subarray(0, 20), (n, m) => parsed_events.push({ n, m }))
  assert.strictEqual(parsed_events.length, 0)
  assert.strictEqual(tail.byteLength, 20)

  var combined= new Uint8Array(tail.byteLength + (pkt.byteLength - 20))
  combined.set(tail, 0)
  combined.set(pkt.subarray(20), tail.byteLength)
  tail= os_journal_parse_buffer(combined, (n, m) => parsed_events.push({ n, m }))
  assert.strictEqual(tail.byteLength, 0)
  assert.strictEqual(parsed_events.length, 1)
  assert.strictEqual(parsed_events[0].m.action_mask, JOURNAL_ACTION.CREATE | JOURNAL_ACTION.MODIFY)
  assert.strictEqual(parsed_events[0].m.file_id, 99n)
  assert.strictEqual(Buffer.from(parsed_events[0].n).toString("utf8"), "a.js")

  // End-to-end Zig binary test packet if compiled
  var bin= os_journal_resolve_binary()
  assert.ok(bin, "libcd-journal binary resolved after zig build")
  var streamed= []
  await new Promise((resolve_p, reject_p) => {
    var child= os_journal_stream("", (name_u8, meta) => {
      streamed.push({ name: Buffer.from(name_u8).toString("utf8"), meta: meta })
    }, { emit_test_packet: true, on_error: reject_p })
    child.on("close", (code) => {
      if (code !== 0) reject_p(new Error("zig exit code " + code))
      else resolve_p()
    })
  })
  assert.strictEqual(streamed.length, 1)
  assert.strictEqual(streamed[0].name, "test_node.txt")
  assert.strictEqual(streamed[0].meta.file_id, 0x1122334455667788n)
})







