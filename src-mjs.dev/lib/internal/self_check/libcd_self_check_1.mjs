/**
 * Distributed / `+resident` / `+Safe` real-world verification engine (`libcd_self_check_1.mjs`).
 *
 * Captures a real filesystem baseline into `node_pool` + `string_heap` + `DescentHash` + `imut_log`
 * snapshot records, executes real-world fault/drift scenarios under `+Safe` rescue boundaries,
 * compares the recorded snapshot & system logs against live disk reality, and flags the context
 * so the check executes once per context by default.
 */

// 1p
import { mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'

// 2p
import { invariant } from '../../libcd_invariant.mjs'
import { arg_get_opt } from '../../arg/libcd_arg.mjs'
import { ctx_create, ctx_buffer } from '../ctx/libcd_ctx.mjs'
import { operation_run_pipeline, operation_is_safe } from '../op/libcd_operation.mjs'
import { post } from '../imut_log/libcd_imut_log.mjs'
import { make_entry } from '../imut_log/libcd_imut_log_entry.mjs'
import {
    descenthash_compute_node,
    descenthash_compute_descent,
    descenthash_update_bubble
} from '../hash/libcd_descent_hash.mjs'
import {
    node_pool_create,
    node_pool_alloc,
    node_pool_cursor
} from '../../node/libcd_struct_offset_manager.0.mjs'
import {
    stringheap_create,
    stringheap_intern_utf8,
    stringheap_slice,
    stringheap_decode_edge
} from '../../node/libcd_string_heap.mjs'
import {
    node_id,
    node_hash_i31,
    node_hash_equals
} from '../../node/libcd_node_hash.mjs'
import { verify_string_heap } from '../../diag/libcd_debug_string_heap.mjs'
import { change_graph_record } from '../../render/libcd_change_graph.mjs'
import { os_filter_check } from '../../os/libcd__os_filter.mjs'
import { os_fs_walk, os_fs_stat, os_fs_write_file, os_fs_read_file } from '../../os/libcd_os_fs.mjs'
import { vfs_is_available, vfs_load, vfs_unmount } from '../../vfs/libcd_vfs.mjs'
import { _run_full_buffer_integrity_check } from './libcd_buffer_integrity_check.mjs'

/**
 * space-prefixed function: self_check_1_capture_snapshot
 * walks `root_dir` via filtered OS FS APIs, populates `pool` + `heap`, and captures a verifiable snapshot.
 * @param {Object} pool
 * @param {Object} heap
 * @param {string} root_dir
 * @param {Array<Object>} [log_entries= []]
 * @returns {Promise<Object>}
 */
export async function self_check_1_capture_snapshot(pool, heap, root_dir, log_entries= []) {
    invariant(pool && heap && root_dir, 'self_check_1_capture_snapshot requires pool, heap, and root_dir')

    var root_stat= await os_fs_stat(root_dir)
    invariant(root_stat !== null, `root_dir inaccessible: ${root_dir}`)

    var root_id= node_pool_alloc(pool)
    var root_ptr= stringheap_intern_utf8(heap, '.')
    pool.accessor.set_flags(root_id, 0x01)
    pool.accessor.set_parent(root_id, 0)
    pool.accessor.set_name_ptr(root_id, root_ptr)
    pool.accessor.set_hash_ptr(root_id, node_hash_i31(stringheap_slice(heap, root_ptr)))
    pool.accessor.set_m_time(root_id, root_stat.mtimeMs)
    pool.accessor.set_size(root_id, 0)

    var collected= []
    for await (var item of os_fs_walk(root_dir)) {
        if (!item.entry.isDirectory()) {
            var rel_path= relative(root_dir, item.path).replace(/\\/g, '/')
            var fstat= await os_fs_stat(item.path)
            if (fstat) {
                var raw_bytes= await os_fs_read_file(item.path)
                collected.push({
                    rel_path: rel_path,
                    full_path: item.path,
                    stat: fstat,
                    digest: node_id(raw_bytes)
                })
            }
        }
    }

    collected.sort(function(a, b) {
        return a.rel_path < b.rel_path ? -1 : (a.rel_path > b.rel_path ? 1 : 0)
    })

    var child_ids= []
    var records_by_path= new Map()
    var i= 0
    while (i < collected.length) {
        var rec= collected[i]
        var id= node_pool_alloc(pool)
        var name_ptr= stringheap_intern_utf8(heap, rec.rel_path)
        var h_i31= node_hash_i31(rec.digest)
        pool.accessor.set_flags(id, 0x02)
        pool.accessor.set_parent(id, root_id)
        pool.accessor.set_name_ptr(id, name_ptr)
        pool.accessor.set_hash_ptr(id, h_i31)
        pool.accessor.set_m_time(id, rec.stat.mtimeMs)
        pool.accessor.set_size(id, rec.stat.size)

        var node_h= descenthash_compute_node(pool.accessor, id)
        child_ids.push(id)
        records_by_path.set(rec.rel_path, {
            id: id,
            rel_path: rec.rel_path,
            name_ptr: name_ptr,
            hash_i31: h_i31,
            blake3_digest: rec.digest,
            size: rec.stat.size,
            m_time: rec.stat.mtimeMs,
            h_node: node_h
        })

        var ev= make_entry('SELF_CHECK_1', 'SNAPSHOT_NODE_RECORDED', {
            id: id,
            name_ptr: name_ptr,
            size: rec.stat.size
        })
        log_entries.push(ev)
        post(ev)
        i= i + 1
    }

    var h_dir= descenthash_compute_descent(pool.accessor, root_id, child_ids)
    var base_ev= make_entry('SELF_CHECK_1', 'SNAPSHOT_BASELINE_SEALED', {
        nodes: child_ids.length + 1,
        h_dir: h_dir
    })
    log_entries.push(base_ev)
    post(base_ev)

    return {
        root_dir: root_dir,
        root_id: root_id,
        child_ids: child_ids,
        h_dir: h_dir,
        records_by_path: records_by_path,
        log_entries: log_entries
    }
}

/**
 * space-prefixed function: self_check_1_compare_snapshot
 * compares live filesystem state and recorded log snapshots against the captured baseline.
 * @param {Object} baseline
 * @param {Object} pool
 * @param {string} root_dir
 * @param {Array<Object>} [recorded_logs= []]
 * @returns {Promise<Object>}
 */
export async function self_check_1_compare_snapshot(baseline, pool, root_dir, recorded_logs= []) {
    var live_by_path= new Map()
    for await (var item of os_fs_walk(root_dir)) {
        if (!item.entry.isDirectory()) {
            var rel_path= relative(root_dir, item.path).replace(/\\/g, '/')
            var fstat= await os_fs_stat(item.path)
            if (fstat) {
                var raw_bytes= await os_fs_read_file(item.path)
                live_by_path.set(rel_path, {
                    rel_path: rel_path,
                    size: fstat.size,
                    m_time: fstat.mtimeMs,
                    digest: node_id(raw_bytes)
                })
            }
        }
    }

    var matched_unchanged= []
    var modified= []
    var removed= []
    var added= []

    baseline.records_by_path.forEach(function(base_rec, rel_path) {
        var live= live_by_path.get(rel_path)
        if (!live) {
            removed.push(rel_path)
            return
        }
        var same_digest= node_hash_equals(base_rec.blake3_digest, live.digest)
        var same_size= base_rec.size === live.size
        if (same_digest && same_size) {
            var stored_name= stringheap_decode_edge(pool.string_heap, pool.accessor.get_name_ptr(base_rec.id))
            if (stored_name === rel_path) {
                matched_unchanged.push(rel_path)
            } else {
                modified.push(rel_path)
            }
        } else {
            modified.push(rel_path)
        }
    })

    live_by_path.forEach(function(_live, rel_path) {
        if (!baseline.records_by_path.has(rel_path)) {
            added.push(rel_path)
        }
    })

    var has_baseline_log= recorded_logs.some(function(e) {
        return e && e.kind === 'SELF_CHECK_1' && e.op === 'SNAPSHOT_BASELINE_SEALED'
    })
    var has_node_logs= recorded_logs.filter(function(e) {
        return e && e.kind === 'SELF_CHECK_1' && e.op === 'SNAPSHOT_NODE_RECORDED'
    }).length === baseline.records_by_path.size

    return {
        matched_unchanged: matched_unchanged,
        modified: modified,
        added: added,
        removed: removed,
        log_verified: has_baseline_log && has_node_logs
    }
}

/**
 * space-prefixed function: self_check_1_run
 * runs a real-world `+Safe` verification scenario once per context:
 * 1. Builds a real directory tree (including filtered `.git` / `Thumbs.db` entries) on disk.
 * 2. Captures baseline state into multi-page `node_pool` + `string_heap` + BLAKE3 + `DescentHash` + `imut_log`.
 * 3. Exercises transient retry recovery + exhausted I/O contention rescue under `+Safe` (`operation_run_pipeline`).
 * 4. Mutates real disk state, verifies incremental bubble hash parity and snapshot vs recorded log consistency.
 * 5. Stamps `ctx.self_check_1_done = true` and `ctx.self_check_1_result` onto the context.
 *
 * @param {Object|null} [ctx= null]
 * @param {Object} [options= {}]
 * @returns {Promise<Object>}
 */
export async function self_check_1_run(ctx= null, options= {}) {
    var opts= options || {}
    var active_ctx= ctx || ctx_create({ profile: '+resident +Safe +session -nolimits' })
    var force= arg_get_opt(opts, 'force', false) === true

    if (active_ctx.self_check_1_done === true && !force) {
        return Object.assign({}, active_ctx.self_check_1_result, { cached_once: true })
    }

    var safe_active= operation_is_safe(active_ctx, opts)
    if (!safe_active && arg_get_opt(opts, 'require_safe', true) === true) {
        var skipped= {
            ok: true,
            skipped: true,
            safe: false,
            reason: 'SELF_CHECK_1_REQUIRES_SAFE_PROFILE'
        }
        return skipped
    }

    var run_id= `${process.pid}_${Date.now()}_${Math.floor(Math.random() * 10000)}`
    var explicit_workspace= arg_get_opt(opts, 'workspace', null)
    var use_vfs= arg_get_opt(opts, 'use_vfs', true) !== false
    var vfs_handle= (!explicit_workspace && use_vfs && vfs_is_available())
        ? vfs_load({ provider: 'memory', mount: true })
        : null
    var workspace= explicit_workspace || (vfs_handle ? vfs_handle.mount_point : join(tmpdir(), `libcd_self_check_1_${run_id}`))
    var owns_disk_workspace= !explicit_workspace && !vfs_handle
    var log_entries= []
    var run_count= (active_ctx.self_check_1_run_count || 0) + 1

    try {
        // 1. Seed real filesystem workspace (including paths OS filters must skip)
        await os_fs_write_file(join(workspace, 'assets', 'meshes', 'hero.bin'), Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]))
        await os_fs_write_file(join(workspace, 'assets', 'textures', 'rock_01.dds'), Buffer.from('DDS_ROCK_V1_PAYLOAD'))
        await os_fs_write_file(join(workspace, 'scenes', 'world_01.json'), '{"scene":"world_01","version":1}\n', 'utf8')

        // Create filtered system/temp/lock files directly with 1p node:fs so os_fs_walk proves filter exclusion
        mkdirSync(join(workspace, 'cache'), { recursive: true })
        mkdirSync(join(workspace, 'logs'), { recursive: true })
        writeFileSync(join(workspace, 'cache', 'stale.tmp'), Buffer.from([0x00, 0x01]))
        writeFileSync(join(workspace, 'logs', 'noise.log'), 'ignored log noise\n', 'utf8')
        writeFileSync(join(workspace, 'run.lock'), '12345\n', 'utf8')

        var filter_tmp= os_filter_check(join(workspace, 'cache', 'stale.tmp'))
        var filter_log= os_filter_check(join(workspace, 'logs', 'noise.log'))
        var filter_lock= os_filter_check(join(workspace, 'run.lock'))
        invariant(filter_tmp.blocked && filter_log.blocked && filter_lock.blocked, 'OS filters must block .tmp, .log, and .lock')

        // 2. Allocate multi-page pool (8 nodes/page) and interned binary string heap
        var heap= stringheap_create(16384)
        var pool= node_pool_create({ page_shift: 3, initial_pages: 1, string_heap: heap })
        ctx_buffer(active_ctx, 'string_heap', heap)
        ctx_buffer(active_ctx, 'node_buffer', pool)

        var baseline= await self_check_1_capture_snapshot(pool, heap, workspace, log_entries)
        invariant(baseline.records_by_path.size === 3, `expected 3 filtered-in files, got ${baseline.records_by_path.size}`)

        // 3. Execute real-world +Safe operation pipeline:
        //    (a) transient EBUSY lock that recovers on retry 2
        //    (b) persistent EACCES volume contention rescued cleanly by +Safe
        //    (c) live disk mutation + O(1) descent bubble update + snapshot comparison
        var transient_attempts= 0
        var target_rel= 'assets/textures/rock_01.dds'
        var rock_rec= baseline.records_by_path.get(target_rel)
        var rock_old_h= rock_rec.h_node
        var h_dir_bubbled= baseline.h_dir
        var h_dir_recomputed= baseline.h_dir
        var new_file_id= -1

        async function step_transient_lock_recovery() {
            transient_attempts= transient_attempts + 1
            if (transient_attempts < 2) {
                var lock_err= new Error('EBUSY: resource busy or locked on rock_01.dds')
                lock_err.code= 'EBUSY'
                throw lock_err
            }
            change_graph_record(active_ctx, rock_rec.id, 0.25)
        }

        async function step_contested_handle_rescue() {
            await operation_run_pipeline(
                active_ctx,
                [
                    function step_locked_removable_volume() {
                        var err= new Error('EACCES: removable handle offline during background probe')
                        err.code= 'EACCES'
                        throw err
                    }
                ],
                { safe: true, max_retries: 1, skip_pre_check: true, skip_post_check: true, profile: '-nolimits' }
            )
        }

        async function step_live_disk_drift_and_bubble() {
            var rock_path= join(workspace, 'assets', 'textures', 'rock_01.dds')
            await os_fs_write_file(rock_path, Buffer.from('DDS_ROCK_V2_UPDATED_BYTES_AND_SIZE'))
            var rock_stat= await os_fs_stat(rock_path)
            var rock_raw= await os_fs_read_file(rock_path)

            pool.accessor.set_m_time(rock_rec.id, rock_stat.mtimeMs + 50)
            pool.accessor.set_size(rock_rec.id, rock_stat.size)
            pool.accessor.set_hash_ptr(rock_rec.id, node_hash_i31(rock_raw))

            var rock_new_h= descenthash_compute_node(pool.accessor, rock_rec.id)
            h_dir_bubbled= descenthash_update_bubble(baseline.h_dir, rock_old_h, rock_new_h)

            // Also add a new file on disk to ensure multi-page pool growth + added file detection
            var extra_files= [
                'assets/meshes/prop_01.bin', 'assets/meshes/prop_02.bin', 'assets/meshes/prop_03.bin',
                'assets/meshes/prop_04.bin', 'assets/meshes/prop_05.bin', 'assets/meshes/prop_06.bin'
            ]
            var k= 0
            while (k < extra_files.length) {
                var p= join(workspace, extra_files[k])
                await os_fs_write_file(p, Buffer.from(`PROP_DATA_${k}`))
                var st= await os_fs_stat(p)
                var id= node_pool_alloc(pool)
                var ptr= stringheap_intern_utf8(heap, extra_files[k])
                pool.accessor.set_flags(id, 0x02)
                pool.accessor.set_parent(id, baseline.root_id)
                pool.accessor.set_name_ptr(id, ptr)
                pool.accessor.set_hash_ptr(id, node_hash_i31(extra_files[k]))
                pool.accessor.set_m_time(id, st.mtimeMs)
                pool.accessor.set_size(id, st.size)
                new_file_id= id
                k= k + 1
            }

            h_dir_recomputed= descenthash_compute_descent(pool.accessor, baseline.root_id, baseline.child_ids)
            change_graph_record(active_ctx, rock_rec.id, 0.5)
        }

        var pipe_res= await operation_run_pipeline(
            active_ctx,
            [step_transient_lock_recovery, step_contested_handle_rescue, step_live_disk_drift_and_bubble],
            { safe: true, max_retries: 2, skip_pre_check: true, skip_post_check: true, profile: '-nolimits' }
        )

        // 4. Verify memory pool integrity & string heap null-termination across all pages
        _run_full_buffer_integrity_check(pool)
        verify_string_heap(pool.pages[0], heap.sab, Math.min(node_pool_cursor(pool), pool.page_nodes))

        // 5. Compare recorded snapshot + logs against live disk reality
        var comparison= await self_check_1_compare_snapshot(baseline, pool, workspace, log_entries)
        var bubble_delta= Math.abs(h_dir_bubbled - h_dir_recomputed)

        invariant(transient_attempts === 2, 'transient lock should succeed on 2nd attempt')
        invariant(active_ctx.rescues.length >= 1, '+Safe must record rescued operation step')
        invariant(comparison.log_verified === true, 'recorded system log snapshot must match baseline nodes')
        invariant(comparison.matched_unchanged.length === 2, '2 unchanged files must match recorded baseline')
        invariant(comparison.modified.length === 1 && comparison.modified[0] === target_rel, 'modified file must be detected against recorded baseline')
        invariant(comparison.added.length === 6, '6 added files must be detected against recorded baseline')
        invariant(comparison.removed.length === 0, 'no files removed')
        invariant(bubble_delta < 1e-9, `O(1) bubbled hash must match recomputed descent hash (delta=${bubble_delta})`)
        invariant(pool.pages.length >= 2, `multi-page pool must span >=2 pages, got ${pool.pages.length}`)

        var complete_ev= make_entry('SELF_CHECK_1', 'VERIFY_COMPLETE', {
            nodes_total: node_pool_cursor(pool),
            pages: pool.pages.length,
            rescues: active_ctx.rescues.length,
            bubble_delta: bubble_delta
        })
        log_entries.push(complete_ev)
        post(complete_ev)

        var result= {
            ok: true,
            safe: safe_active,
            vfs_backend: vfs_handle ? 'node:vfs' : 'disk_tmpdir',
            once_flagged: true,
            cached_once: false,
            run_count: run_count,
            pipeline_status: pipe_res.status,
            transient_retries: transient_attempts - 1,
            rescues_count: active_ctx.rescues.length,
            nodes_indexed: node_pool_cursor(pool),
            pages_allocated: pool.pages.length,
            new_file_id: new_file_id,
            filtered_blocked: [filter_tmp.rule, filter_log.rule, filter_lock.rule],
            baseline_hash: baseline.h_dir,
            bubbled_hash: h_dir_bubbled,
            recomputed_hash: h_dir_recomputed,
            bubble_delta: bubble_delta,
            comparison: comparison,
            log_count: log_entries.length
        }

        active_ctx.self_check_1_done= true
        active_ctx.self_check_1_run_count= run_count
        active_ctx.self_check_1_result= result

        return result
    } finally {
        if (vfs_handle) {
            vfs_unmount(vfs_handle)
        }
        if (owns_disk_workspace) {
            rmSync(workspace, { recursive: true, force: true })
        }
    }
}
