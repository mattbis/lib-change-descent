/**
 * test/src-mjs.dev/libcd_emulate.mjs
 *
 * Reusable condition & quantity emulation harness for battle-testing `src-mjs.dev` modules
 * prior to `.main` promotion:
 *   - CPU load emulation (`low_load`, `high_load` multi-worker Atomics contention)
 *   - Disk / I/O condition emulation (`fast_nvme`, `throttled_hdd`, `abrupt_disconnect`)
 *   - Quantity emulation (`small`, `medium`, `large` multi-page node_pool + string_heap + descenthash)
 */

// 1p
import { Worker, isMainThread, workerData, parentPort } from 'node:worker_threads'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// 2p
import { arg_get_opt } from '../../src-mjs.dev/lib/arg/libcd_arg.mjs'
import {
    NODE_PAGE_CAPACITY,
    NODE_CANARY_VALUE,
    node_pool_create,
    node_pool_alloc,
    node_create_paged_accessor
} from '../../src-mjs.dev/lib/node/libcd_struct_offset_manager.0.mjs'
import { stringheap_create, stringheap_intern_utf8, stringheap_used_bytes } from '../../src-mjs.dev/lib/node/libcd_string_heap.mjs'
import { descenthash_compute_single, descenthash_update_bubble } from '../../src-mjs.dev/lib/internal/hash/libcd_descent_hash.mjs'
import { operation_run_pipeline, operation_is_safe } from '../../src-mjs.dev/lib/internal/op/libcd_operation.mjs'
import { storage_io_configure, storage_write, storage_read, storage_append_frame, storage_read_frames } from '../../src-mjs.dev/lib/storage/libcd_storage_io.mjs'
import {
    CTRL_SLOT,
    CTRL_FLAG,
    MUTEX_OWNER,
    worker_mutex_create_buffer,
    worker_mutex_try_lock,
    worker_mutex_wait_lock,
    worker_mutex_unlock,
    worker_ctrl_flag_set
} from '../../src-mjs.dev/lib/worker/libcd_worker_mutex.mjs'

export const EMULATION_SCALE= Object.freeze({
    small: 1000,
    medium: 25000,
    large: 70000 // > NODE_PAGE_CAPACITY (65,536) to force multi-page routing
})

export const EMULATION_PROFILES= Object.freeze({
    low_load: Object.freeze({ workers: 1, iterations: 120, cpu_burn_iters: 0, profile: '+fg' }),
    high_load: Object.freeze({ workers: 4, iterations: 250, cpu_burn_iters: 1500, profile: '+bg +Safe' })
})

export const DISK_CONDITIONS= Object.freeze({
    fast_nvme: Object.freeze({ latency_ms: 0, fault_every: 0, abort_at: 0 }),
    throttled_hdd: Object.freeze({ latency_ms: 2, fault_every: 3, abort_at: 0 }),
    abrupt_disconnect: Object.freeze({ latency_ms: 1, fault_every: 2, abort_at: 4 })
})

// ---- Worker Thread Entrypoint for High-Load CPU / Atomics Contention ----
if (!isMainThread && workerData && workerData.__libcd_emulate_worker === true) {
    var ctrl_buf= workerData.control_buffer
    var owner_id= workerData.owner_id
    var iters= workerData.iterations
    var burn= workerData.cpu_burn_iters
    var acquired= 0
    var contended= 0
    var aborted= 0

    for (var w= 0; w < iters; w++) {
        // Optional CPU burn to simulate saturated cores
        var acc= 0
        for (var b= 0; b < burn; b++) {
            acc= (acc + ((b * 2654435761) | 0)) | 0
        }
        var lock_res= worker_mutex_wait_lock(ctrl_buf, CTRL_SLOT.DB, owner_id, {
            timeout_ms: 25,
            poll_ms: 1
        })
        if (lock_res.acquired) {
            acquired++
            worker_mutex_unlock(ctrl_buf, CTRL_SLOT.DB, owner_id)
        } else if (lock_res.reason === 'aborted') {
            aborted++
            break
        } else {
            contended++
        }
    }

    parentPort.postMessage({ owner_id: owner_id, acquired: acquired, contended: contended, aborted: aborted })
}

/**
 * space-prefixed function: emulate_cpu_load
 * exercises `worker_mutex` and `control_buffer` under `low_load` or `high_load` multi-worker contention.
 */
export async function emulate_cpu_load(mode= 'low_load', options= {}) {
    var preset= Object.hasOwn(EMULATION_PROFILES, mode) ? EMULATION_PROFILES[mode] : EMULATION_PROFILES.low_load
    var worker_count= arg_get_opt(options, 'workers', preset.workers)
    var iterations= arg_get_opt(options, 'iterations', preset.iterations)
    var cpu_burn_iters= arg_get_opt(options, 'cpu_burn_iters', preset.cpu_burn_iters)

    var ctrl_buf= worker_mutex_create_buffer(4)
    var t0= performance.now()
    var promises= []

    for (var i= 0; i < worker_count; i++) {
        promises.push(new Promise(function(resolve, reject) {
            var worker= new Worker(new URL(import.meta.url), {
                workerData: {
                    __libcd_emulate_worker: true,
                    control_buffer: ctrl_buf,
                    owner_id: MUTEX_OWNER.WORKER_BASE + i,
                    iterations: iterations,
                    cpu_burn_iters: cpu_burn_iters
                }
            })
            worker.on('message', resolve)
            worker.on('error', reject)
        }))
    }

    // Main UI thread performs non-blocking try_lock probes concurrently
    var ui_acquired= 0
    var ui_busy= 0
    for (var p= 0; p < 50; p++) {
        var ui_res= worker_mutex_try_lock(ctrl_buf, CTRL_SLOT.DB, MUTEX_OWNER.MAIN_UI)
        if (ui_res.acquired) {
            ui_acquired++
            worker_mutex_unlock(ctrl_buf, CTRL_SLOT.DB, MUTEX_OWNER.MAIN_UI)
        } else {
            ui_busy++
        }
    }

    var results= await Promise.all(promises)
    var total_acquired= 0
    var total_contended= 0
    for (var r= 0; r < results.length; r++) {
        total_acquired += results[r].acquired
        total_contended += results[r].contended
    }

    return {
        mode: mode,
        workers: worker_count,
        elapsed_ms: performance.now() - t0,
        total_acquired: total_acquired,
        total_contended: total_contended,
        ui_acquired: ui_acquired,
        ui_busy: ui_busy
    }
}

/**
 * space-prefixed function: emulate_disk_condition
 * simulates `fast_nvme`, `throttled_hdd` (transient faults + +Safe rescue), and `abrupt_disconnect`.
 */
export async function emulate_disk_condition(condition= 'fast_nvme', options= {}) {
    var spec= Object.hasOwn(DISK_CONDITIONS, condition) ? DISK_CONDITIONS[condition] : DISK_CONDITIONS.fast_nvme
    var root_dir= mkdtempSync(join(tmpdir(), 'libcd-emu-disk-'))
    storage_io_configure({ root_dir: root_dir })

    var ctx= {
        profile: '+fg +Safe',
        safe: true,
        rescues: [],
        control_buffer: worker_mutex_create_buffer(2)
    }

    var attempts= 0
    var ops_completed= 0
    var frame_file= join(root_dir, 'journal_emu.dcmf')

    try {
        var steps= [
            async function write_atomic_config() {
                attempts++
                if (spec.latency_ms > 0) {
                    await new Promise(function(r) { setTimeout(r, spec.latency_ms) })
                }
                if (spec.fault_every > 0 && (attempts % spec.fault_every) === 1 && attempts <= 2) {
                    var err= new Error('Simulated transient disk contention (EBUSY)')
                    err.code= 'EBUSY'
                    throw err
                }
                storage_write('emu_cfg', { condition: condition, attempts: attempts }, { atomic: true, root_dir: root_dir })
                ops_completed++
                return true
            },
            async function append_dcmf_frames() {
                if (spec.abort_at > 0) {
                    worker_ctrl_flag_set(ctx.control_buffer, CTRL_FLAG.ABORT, CTRL_SLOT.DB)
                }
                var payload= new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])
                storage_append_frame(frame_file, payload, { seq: 1 })
                storage_append_frame(frame_file, payload, { seq: 2 })
                ops_completed++
                return true
            }
        ]

        var pipe_res= await operation_run_pipeline(ctx, steps, {
            max_retries: 4,
            safe: true,
            skip_pre_check: true,
            skip_post_check: true
        })

        var cfg_back= storage_read('emu_cfg', { json: true, root_dir: root_dir })
        var frames= storage_read_frames(frame_file)

        return {
            condition: condition,
            safe_active: operation_is_safe(ctx),
            pipeline_ok: pipe_res.status === 'completed' || pipe_res.status === 'rescued',
            attempts: attempts,
            ops_completed: ops_completed,
            rescues: ctx.rescues.length,
            frames_read: frames.length,
            config_intact: Boolean(cfg_back && cfg_back.condition === condition)
        }
    } finally {
        rmSync(root_dir, { recursive: true, force: true })
    }
}

/**
 * space-prefixed function: emulate_quantity_nodes
 * allocates `count` nodes across multi-page `node_pool` + `string_heap`, computes `descenthash`,
 * and verifies `0xAA` canary integrity across every allocated node.
 */
export function emulate_quantity_nodes(scale_or_count= 'small') {
    var count= (typeof scale_or_count === 'number')
        ? scale_or_count
        : (Object.hasOwn(EMULATION_SCALE, scale_or_count) ? EMULATION_SCALE[scale_or_count] : EMULATION_SCALE.small)

    var max_pages= Math.max(2, Math.ceil(count / NODE_PAGE_CAPACITY) + 1)
    var pool= node_pool_create({ max_pages: max_pages })
    var accessor= node_create_paged_accessor(pool.pages)
    var heap= stringheap_create(Math.max(65536, count * 24))

    var t0= performance.now()
    var dir_hash= 0
    var canary_ok= 0

    // Root node 0
    var root_id= node_pool_alloc(pool)
    accessor.set_flags(root_id, 0x01)
    accessor.set_parent(root_id, -1)
    accessor.set_name_ptr(root_id, stringheap_intern_utf8(heap, 'root'))

    for (var i= 1; i < count; i++) {
        var id= node_pool_alloc(pool)
        var parent_id= (i < 64) ? 0 : (i % 63) + 1
        var mtime= 1700000000000 + i
        var size= (i * 512) % 1048576

        accessor.set_flags(id, (i % 16 === 0) ? 0x01 : 0x02)
        accessor.set_parent(id, parent_id)
        accessor.set_name_ptr(id, stringheap_intern_utf8(heap, 'node_' + (i % 2048) + '.mjs'))
        accessor.set_m_time(id, mtime)
        accessor.set_size(id, size)

        var h= descenthash_compute_single(mtime, size, id)
        dir_hash= descenthash_update_bubble(dir_hash, 0, h)
    }

    // Verify 0xAA canary across all allocated nodes
    for (var c= 0; c < count; c++) {
        if (accessor.get_canary(c) === NODE_CANARY_VALUE) {
            canary_ok++
        }
    }

    return {
        count: count,
        pages_allocated: pool.pages.length,
        canary_ok: canary_ok,
        heap_used_bytes: stringheap_used_bytes(heap),
        dir_hash: dir_hash,
        elapsed_ms: performance.now() - t0
    }
}
