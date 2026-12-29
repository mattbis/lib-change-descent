/**
 * lib/worker/libcd_worker_mutex.mjs
 *
 * Cache-line-padded Atomics mutex and control-signal primitives over `control_buffer`.
 * Safe for import in both Main Thread and Worker Isolates (`1p`/`2p` pure).
 *
 * Design invariants:
 * - Main/UI thread MUST use non-blocking `worker_mutex_try_lock` (never `Atomics.wait`).
 * - Worker Isolates may use `worker_mutex_try_lock` or bounded `worker_mutex_wait_lock`.
 * - Every slot is `CONTROL_SLOT_SIZE` (64 bytes = 16 Int32 words) to prevent false sharing.
 */

// 1p
import { isMainThread } from 'node:worker_threads'

// 2p
import { arg_get_opt } from '../arg/libcd_arg.mjs'
import { invariant } from '../libcd_invariant.mjs'
import { CONTROL_SLOT_SIZE } from '../node/libcd_struct_offset_manager.0.mjs'

export const CTRL_SLOT= Object.freeze({
    DB: 0,
    WORKER_BASE: 1
})

export const CTRL_WORD= Object.freeze({
    MUTEX_LOCK: 0,
    EPOCH: 1,
    FLAGS: 2,
    WAITERS: 3,
    ACQUIRED_LO: 4,
    ACQUIRED_HI: 5
})

export const CTRL_FLAG= Object.freeze({
    PAUSE: 1 << 0,
    ABORT: 1 << 1,
    REBUILD_PENDING: 1 << 2,
    REBUILD_ACTIVE: 1 << 3,
    COMPACT_ACTIVE: 1 << 4,
    DIRTY: 1 << 5
})

export const MUTEX_OWNER= Object.freeze({
    NONE: 0,
    MAIN_UI: 1,
    WORKER_BASE: 2
})

const _CTRL_WORDS_PER_SLOT= CONTROL_SLOT_SIZE >> 2 // 16 Int32 words

function _ctrl_i32_view(control_buffer, slot_id) {
    invariant(
        control_buffer && typeof control_buffer.byteLength === 'number',
        'valid control_buffer SharedArrayBuffer required'
    )
    var slot= Number.isInteger(slot_id) && slot_id >= 0 ? slot_id : CTRL_SLOT.DB
    var min_bytes= (slot + 1) * CONTROL_SLOT_SIZE
    invariant(
        control_buffer.byteLength >= min_bytes,
        `control_buffer too small for slot ${slot}: need ${min_bytes} bytes`
    )
    return {
        i32: new Int32Array(control_buffer),
        base: slot * _CTRL_WORDS_PER_SLOT
    }
}

function _store_ts_words(i32, base, ts) {
    var lo= (ts % 0x100000000) | 0
    var hi= Math.floor(ts / 0x100000000) | 0
    Atomics.store(i32, base + CTRL_WORD.ACQUIRED_LO, lo)
    Atomics.store(i32, base + CTRL_WORD.ACQUIRED_HI, hi)
}

function _load_ts_words(i32, base) {
    var lo= Atomics.load(i32, base + CTRL_WORD.ACQUIRED_LO) >>> 0
    var hi= Atomics.load(i32, base + CTRL_WORD.ACQUIRED_HI) >>> 0
    return (hi * 0x100000000) + lo
}

/**
 * space-prefixed function: worker_mutex_create_buffer
 * allocates a cache-line-padded `SharedArrayBuffer` for `slot_count` control slots.
 * @param {number} [slot_count= 4]
 * @returns {SharedArrayBuffer}
 */
export function worker_mutex_create_buffer(slot_count= 4) {
    var count= Number.isInteger(slot_count) && slot_count > 0 ? slot_count : 4
    return new SharedArrayBuffer(count * CONTROL_SLOT_SIZE)
}

/**
 * space-prefixed function: worker_mutex_try_lock
 * non-blocking CAS mutex acquisition safe for Main/UI thread and Worker Isolates.
 * @param {SharedArrayBuffer} control_buffer
 * @param {number} [slot_id= CTRL_SLOT.DB]
 * @param {number} [owner_id= MUTEX_OWNER.MAIN_UI]
 * @param {Object} [options= {}]
 * @returns {{ acquired: boolean, owner: number, epoch: number, flags: number }}
 */
export function worker_mutex_try_lock(control_buffer, slot_id= CTRL_SLOT.DB, owner_id= MUTEX_OWNER.MAIN_UI, options= {}) {
    invariant(Number.isInteger(owner_id) && owner_id > 0, 'mutex owner_id must be positive integer')
    var view= _ctrl_i32_view(control_buffer, slot_id)
    var i32= view.i32
    var base= view.base
    var prev= Atomics.compareExchange(i32, base + CTRL_WORD.MUTEX_LOCK, MUTEX_OWNER.NONE, owner_id)
    if (prev === MUTEX_OWNER.NONE) {
        var now_ts= arg_get_opt(options, 'now_ts', null)
        _store_ts_words(i32, base, typeof now_ts === 'number' ? now_ts : Date.now())
        return {
            acquired: true,
            owner: owner_id,
            epoch: Atomics.load(i32, base + CTRL_WORD.EPOCH),
            flags: Atomics.load(i32, base + CTRL_WORD.FLAGS)
        }
    }
    return {
        acquired: false,
        owner: prev,
        epoch: Atomics.load(i32, base + CTRL_WORD.EPOCH),
        flags: Atomics.load(i32, base + CTRL_WORD.FLAGS)
    }
}

/**
 * space-prefixed function: worker_mutex_wait_lock
 * bounded blocking mutex acquisition for Worker Isolates (`Atomics.wait`).
 * refuses to block on Main Thread (`isMainThread`) to prevent UI/event-loop lockups.
 * @param {SharedArrayBuffer} control_buffer
 * @param {number} [slot_id= CTRL_SLOT.DB]
 * @param {number} [owner_id= MUTEX_OWNER.WORKER_BASE]
 * @param {Object} [options= {}]
 * @returns {{ acquired: boolean, owner: number, reason: string }}
 */
export function worker_mutex_wait_lock(control_buffer, slot_id= CTRL_SLOT.DB, owner_id= MUTEX_OWNER.WORKER_BASE, options= {}) {
    var first= worker_mutex_try_lock(control_buffer, slot_id, owner_id, options)
    if (first.acquired) {
        return { acquired: true, owner: owner_id, reason: 'acquired' }
    }
    if (isMainThread) {
        return { acquired: false, owner: first.owner, reason: 'main_thread_forbidden' }
    }
    var opts= options || {}
    var timeout_ms= arg_get_opt(opts, 'timeout_ms', 5000)
    var deadline= Date.now() + (typeof timeout_ms === 'number' && timeout_ms >= 0 ? timeout_ms : 5000)
    var view= _ctrl_i32_view(control_buffer, slot_id)
    var i32= view.i32
    var base= view.base

    while (true) {
        var flags= Atomics.load(i32, base + CTRL_WORD.FLAGS)
        if ((flags & CTRL_FLAG.ABORT) !== 0) {
            return { acquired: false, owner: Atomics.load(i32, base + CTRL_WORD.MUTEX_LOCK), reason: 'aborted' }
        }
        var cur_owner= Atomics.load(i32, base + CTRL_WORD.MUTEX_LOCK)
        if (cur_owner === MUTEX_OWNER.NONE) {
            var retry= worker_mutex_try_lock(control_buffer, slot_id, owner_id, opts)
            if (retry.acquired) {
                return { acquired: true, owner: owner_id, reason: 'acquired' }
            }
            cur_owner= retry.owner
        }
        var remaining= deadline - Date.now()
        if (remaining <= 0) {
            return { acquired: false, owner: cur_owner, reason: 'timeout' }
        }
        Atomics.add(i32, base + CTRL_WORD.WAITERS, 1)
        Atomics.wait(i32, base + CTRL_WORD.MUTEX_LOCK, cur_owner, Math.min(remaining, 250))
        Atomics.sub(i32, base + CTRL_WORD.WAITERS, 1)
    }
}

/**
 * space-prefixed function: worker_mutex_unlock
 * owner-checked mutex release. Increments EPOCH and notifies waiting workers.
 * @param {SharedArrayBuffer} control_buffer
 * @param {number} [slot_id= CTRL_SLOT.DB]
 * @param {number} [owner_id= MUTEX_OWNER.MAIN_UI]
 * @returns {{ released: boolean, owner: number, epoch: number }}
 */
export function worker_mutex_unlock(control_buffer, slot_id= CTRL_SLOT.DB, owner_id= MUTEX_OWNER.MAIN_UI) {
    invariant(Number.isInteger(owner_id) && owner_id > 0, 'mutex owner_id must be positive integer')
    var view= _ctrl_i32_view(control_buffer, slot_id)
    var i32= view.i32
    var base= view.base
    var prev= Atomics.compareExchange(i32, base + CTRL_WORD.MUTEX_LOCK, owner_id, MUTEX_OWNER.NONE)
    if (prev !== owner_id) {
        return {
            released: false,
            owner: prev,
            epoch: Atomics.load(i32, base + CTRL_WORD.EPOCH)
        }
    }
    _store_ts_words(i32, base, 0)
    var next_epoch= Atomics.add(i32, base + CTRL_WORD.EPOCH, 1) + 1
    if (Atomics.load(i32, base + CTRL_WORD.WAITERS) > 0) {
        Atomics.notify(i32, base + CTRL_WORD.MUTEX_LOCK, 1)
    }
    return {
        released: true,
        owner: MUTEX_OWNER.NONE,
        epoch: next_epoch
    }
}

/**
 * space-prefixed function: worker_mutex_reclaim_stale
 * reclaims a mutex held longer than `stale_ms` (crash/hang recovery) via CAS.
 * @param {SharedArrayBuffer} control_buffer
 * @param {number} [slot_id= CTRL_SLOT.DB]
 * @param {number} [stale_ms= 30000]
 * @param {Object} [options= {}]
 * @returns {{ reclaimed: boolean, previous_owner: number, age_ms: number }}
 */
export function worker_mutex_reclaim_stale(control_buffer, slot_id= CTRL_SLOT.DB, stale_ms= 30000, options= {}) {
    var view= _ctrl_i32_view(control_buffer, slot_id)
    var i32= view.i32
    var base= view.base
    var cur_owner= Atomics.load(i32, base + CTRL_WORD.MUTEX_LOCK)
    if (cur_owner === MUTEX_OWNER.NONE) {
        return { reclaimed: false, previous_owner: MUTEX_OWNER.NONE, age_ms: 0 }
    }
    var acquired_ts= _load_ts_words(i32, base)
    var now_ts= arg_get_opt(options, 'now_ts', null)
    var now= typeof now_ts === 'number' ? now_ts : Date.now()
    var age_ms= acquired_ts > 0 ? Math.max(0, now - acquired_ts) : 0
    if (age_ms < stale_ms) {
        return { reclaimed: false, previous_owner: cur_owner, age_ms: age_ms }
    }
    var prev= Atomics.compareExchange(i32, base + CTRL_WORD.MUTEX_LOCK, cur_owner, MUTEX_OWNER.NONE)
    if (prev === cur_owner) {
        _store_ts_words(i32, base, 0)
        Atomics.add(i32, base + CTRL_WORD.EPOCH, 1)
        if (Atomics.load(i32, base + CTRL_WORD.WAITERS) > 0) {
            Atomics.notify(i32, base + CTRL_WORD.MUTEX_LOCK, 1)
        }
        return { reclaimed: true, previous_owner: cur_owner, age_ms: age_ms }
    }
    return { reclaimed: false, previous_owner: prev, age_ms: age_ms }
}

/**
 * space-prefixed function: worker_mutex_status
 * lock-free snapshot of mutex and control flags for UI/CLI inspection.
 * @param {SharedArrayBuffer} control_buffer
 * @param {number} [slot_id= CTRL_SLOT.DB]
 * @returns {{ locked: boolean, owner: number, epoch: number, flags: number, waiters: number, acquired_ts: number }}
 */
export function worker_mutex_status(control_buffer, slot_id= CTRL_SLOT.DB) {
    var view= _ctrl_i32_view(control_buffer, slot_id)
    var i32= view.i32
    var base= view.base
    var owner= Atomics.load(i32, base + CTRL_WORD.MUTEX_LOCK)
    return {
        locked: owner !== MUTEX_OWNER.NONE,
        owner: owner,
        epoch: Atomics.load(i32, base + CTRL_WORD.EPOCH),
        flags: Atomics.load(i32, base + CTRL_WORD.FLAGS),
        waiters: Atomics.load(i32, base + CTRL_WORD.WAITERS),
        acquired_ts: _load_ts_words(i32, base)
    }
}

/**
 * space-prefixed function: worker_ctrl_flag_get
 */
export function worker_ctrl_flag_get(control_buffer, slot_id= CTRL_SLOT.DB) {
    var view= _ctrl_i32_view(control_buffer, slot_id)
    return Atomics.load(view.i32, view.base + CTRL_WORD.FLAGS)
}

/**
 * space-prefixed function: worker_ctrl_flag_set
 */
export function worker_ctrl_flag_set(control_buffer, flag, slot_id= CTRL_SLOT.DB) {
    var view= _ctrl_i32_view(control_buffer, slot_id)
    return Atomics.or(view.i32, view.base + CTRL_WORD.FLAGS, flag | 0)
}

/**
 * space-prefixed function: worker_ctrl_flag_clear
 */
export function worker_ctrl_flag_clear(control_buffer, flag, slot_id= CTRL_SLOT.DB) {
    var view= _ctrl_i32_view(control_buffer, slot_id)
    return Atomics.and(view.i32, view.base + CTRL_WORD.FLAGS, ~(flag | 0))
}

/**
 * space-prefixed function: worker_ctrl_has_flag
 */
export function worker_ctrl_has_flag(control_buffer, flag, slot_id= CTRL_SLOT.DB) {
    return (worker_ctrl_flag_get(control_buffer, slot_id) & (flag | 0)) !== 0
}
