// 2p
import { arg_get_opt } from '../arg/libcd_arg.mjs'
import { invariant } from '../libcd_invariant.mjs'

/**
 * @typedef {Object} NodeAccessor
 * @property {function(number): number} get_flags
 * @property {function(number): number} get_parent
 * @property {function(number): number} get_name_ptr
 * @property {function(number): number} get_hash_ptr
 * @property {function(number): number} get_m_time
 * @property {function(number): number} get_size
 * @property {function(number, number): void} set_flags
 * @property {function(number, number): void} set_parent
 * @property {function(number, number): void} set_name_ptr
 * @property {function(number, number): void} set_hash_ptr
 * @property {function(number, number): void} set_m_time
 * @property {function(number, number): void} set_size
 * @property {function(number, number): void} add_flag
 * @property {function(number, number): boolean} has_flag
 */
export const NODE_STRIDE= 32 // Bytes per node
export const NODE_CANARY_OFFSET= 3 // Reserved byte 3 (avoids Float64 Size at bytes 24..31)
export const NODE_CANARY_VALUE= 0xAA
export const NODE_PAGE_SHIFT= 16 // 65536 nodes per page (2 MiB per SharedArrayBuffer page)
export const NODE_PAGE_CAPACITY= 1 << NODE_PAGE_SHIFT
export const NODE_PAGE_MASK= NODE_PAGE_CAPACITY - 1
export const CONTROL_SLOT_SIZE= 64 // Bytes per worker slot in control_buffer to prevent false sharing

const _page_accessor_cache= new WeakMap()

/**
 * space-prefixed function: node_create_accessor
 * creates zero-GC typed array accessors over node structs using Atomics across all fields (including Float64 via BigUint64Array bits).
 * NOTE: Node accessors specifically retain get_/set_ (unlike Go-style classes) because rigid struct boundaries require branch-free monomorphic JIT inlining.
 * @param {SharedArrayBuffer|ArrayBuffer} buffer
 */
export const node_create_accessor= (buffer) => {
    const u8_view= new Uint8Array(buffer)
    const i32_view= new Int32Array(buffer)
    const bi64_view= new BigUint64Array(buffer)

    // Scratch buffer for 64-bit float <-> uint64 bit reinterpretation during Atomics operations
    const f64_scratch= new Float64Array(1)
    const bi64_scratch= new BigUint64Array(f64_scratch.buffer)

    return {
        u8_view: u8_view,
        i32_view: i32_view,

        // ---- Getters ----
        /** @type {NodeAccessor['get_flags']} */
        get_flags: (id) => Atomics.load(u8_view, id * NODE_STRIDE),

        /** @type {NodeAccessor['get_parent']} */
        get_parent: (id) => Atomics.load(i32_view, (id * NODE_STRIDE + 4) / 4),

        /** @type {NodeAccessor['get_name_ptr']} */
        get_name_ptr: (id) => Atomics.load(i32_view, (id * NODE_STRIDE + 8) / 4),

        /** @type {NodeAccessor['get_hash_ptr']} */
        get_hash_ptr: (id) => Atomics.load(i32_view, (id * NODE_STRIDE + 12) / 4),

        /** @type {NodeAccessor['get_m_time']} */
        get_m_time: (id) => {
            bi64_scratch[0]= Atomics.load(bi64_view, (id * NODE_STRIDE + 16) / 8)
            return f64_scratch[0]
        },

        /** @type {NodeAccessor['get_size']} */
        get_size: (id) => {
            bi64_scratch[0]= Atomics.load(bi64_view, (id * NODE_STRIDE + 24) / 8)
            return f64_scratch[0]
        },

        get_canary: (id) => Atomics.load(u8_view, id * NODE_STRIDE + NODE_CANARY_OFFSET),

        // ---- Setters ----
        /** @type {NodeAccessor['set_flags']} */
        set_flags: (id, val) => {
            Atomics.store(u8_view, id * NODE_STRIDE, val)
        },

        /** @type {NodeAccessor['set_parent']} */
        set_parent: (id, val) => {
            Atomics.store(i32_view, (id * NODE_STRIDE + 4) / 4, val)
        },

        /** @type {NodeAccessor['set_name_ptr']} */
        set_name_ptr: (id, val) => {
            Atomics.store(i32_view, (id * NODE_STRIDE + 8) / 4, val)
        },

        /** @type {NodeAccessor['set_hash_ptr']} */
        set_hash_ptr: (id, val) => {
            Atomics.store(i32_view, (id * NODE_STRIDE + 12) / 4, val)
        },

        /** @type {NodeAccessor['set_m_time']} */
        set_m_time: (id, val) => {
            f64_scratch[0]= val
            Atomics.store(bi64_view, (id * NODE_STRIDE + 16) / 8, bi64_scratch[0])
        },

        /** @type {NodeAccessor['set_size']} */
        set_size: (id, val) => {
            f64_scratch[0]= val
            Atomics.store(bi64_view, (id * NODE_STRIDE + 24) / 8, bi64_scratch[0])
        },

        set_canary: (id, val= NODE_CANARY_VALUE) => {
            Atomics.store(u8_view, id * NODE_STRIDE + NODE_CANARY_OFFSET, val)
        },

        // ---- Bitwise Helpers ----
        /** @type {NodeAccessor['add_flag']} */
        add_flag: (id, flag) => {
            Atomics.or(u8_view, id * NODE_STRIDE, flag)
        },

        /** @type {NodeAccessor['has_flag']} */
        has_flag: (id, flag) => (Atomics.load(u8_view, id * NODE_STRIDE) & flag) !== 0
    }
}

/**
 * Returns a cached per-page NodeAccessor without allocating TypedArray views per call.
 * @param {SharedArrayBuffer|ArrayBuffer} page_buffer
 */
function _node_get_cached_accessor(page_buffer) {
    var cached= _page_accessor_cache.get(page_buffer)
    if (!cached) {
        cached= node_create_accessor(page_buffer)
        _page_accessor_cache.set(page_buffer, cached)
    }
    return cached
}

/**
 * space-prefixed function: node_accessor
 * resolves a global node_id across paged SharedArrayBuffers into its cached page accessor and local page offset.
 * @param {number} node_id
 * @param {Array<SharedArrayBuffer|ArrayBuffer>} pages
 * @param {number} [page_shift= NODE_PAGE_SHIFT]
 */
export function node_accessor(node_id, pages, page_shift= NODE_PAGE_SHIFT) {
    invariant(node_id >= 0, `node_accessor requires non-negative node_id, got ${node_id}`)
    invariant(Array.isArray(pages), 'node_accessor requires pages array')
    var page_idx= node_id >>> page_shift
    var page_mask= (1 << page_shift) - 1
    var local_id= node_id & page_mask
    var page= pages[page_idx]
    invariant(page !== undefined && page !== null, `NODE_PAGE_MISSING: page ${page_idx} not allocated for node ${node_id}`)
    return {
        accessor: _node_get_cached_accessor(page),
        page_idx: page_idx,
        local_id: local_id,
        node_id: node_id
    }
}

/**
 * space-prefixed function: node_create_paged_accessor
 * creates a unified NodeAccessor routed across an array of SharedArrayBuffer pages in O(1) bitwise math.
 * @param {Array<SharedArrayBuffer|ArrayBuffer>} pages
 * @param {number} [page_shift= NODE_PAGE_SHIFT]
 */
export function node_create_paged_accessor(pages, page_shift= NODE_PAGE_SHIFT) {
    invariant(Array.isArray(pages), 'node_create_paged_accessor requires pages array')
    const page_mask= (1 << page_shift) - 1

    function _resolve_page(id) {
        var page_idx= id >>> page_shift
        var page= pages[page_idx]
        invariant(page !== undefined && page !== null, `NODE_PAGE_MISSING: page ${page_idx} not allocated for node ${id}`)
        return _node_get_cached_accessor(page)
    }

    return {
        get_flags: (id) => _resolve_page(id).get_flags(id & page_mask),
        get_parent: (id) => _resolve_page(id).get_parent(id & page_mask),
        get_name_ptr: (id) => _resolve_page(id).get_name_ptr(id & page_mask),
        get_hash_ptr: (id) => _resolve_page(id).get_hash_ptr(id & page_mask),
        get_m_time: (id) => _resolve_page(id).get_m_time(id & page_mask),
        get_size: (id) => _resolve_page(id).get_size(id & page_mask),
        get_canary: (id) => _resolve_page(id).get_canary(id & page_mask),

        set_flags: (id, val) => _resolve_page(id).set_flags(id & page_mask, val),
        set_parent: (id, val) => _resolve_page(id).set_parent(id & page_mask, val),
        set_name_ptr: (id, val) => _resolve_page(id).set_name_ptr(id & page_mask, val),
        set_hash_ptr: (id, val) => _resolve_page(id).set_hash_ptr(id & page_mask, val),
        set_m_time: (id, val) => _resolve_page(id).set_m_time(id & page_mask, val),
        set_size: (id, val) => _resolve_page(id).set_size(id & page_mask, val),
        set_canary: (id, val= NODE_CANARY_VALUE) => _resolve_page(id).set_canary(id & page_mask, val),

        add_flag: (id, flag) => _resolve_page(id).add_flag(id & page_mask, flag),
        has_flag: (id, flag) => _resolve_page(id).has_flag(id & page_mask, flag)
    }
}

/**
 * space-prefixed function: node_pool_ensure_page
 * allocates backing SharedArrayBuffer pages up through `page_idx`.
 * @param {Object} pool
 * @param {number} page_idx
 * @returns {SharedArrayBuffer}
 */
export function node_pool_ensure_page(pool, page_idx) {
    invariant(pool && Array.isArray(pool.pages), 'valid node pool required')
    while (pool.pages.length <= page_idx) {
        var page= new SharedArrayBuffer(pool.page_bytes)
        pool.pages.push(page)
        _node_get_cached_accessor(page)
    }
    return pool.pages[page_idx]
}

/**
 * space-prefixed function: node_pool_create
 * creates a multi-page SharedArrayBuffer node pool with atomic cursor allocation and canary stamping.
 * @param {Object} [options= {}]
 * @returns {Object}
 */
export function node_pool_create(options= {}) {
    var opts= options || {}
    var page_shift= arg_get_opt(opts, 'page_shift', NODE_PAGE_SHIFT)
    invariant(page_shift >= 1 && page_shift <= 20, `invalid page_shift ${page_shift}`)
    var page_nodes= 1 << page_shift
    var page_mask= page_nodes - 1
    var page_bytes= page_nodes * NODE_STRIDE
    var initial_pages= arg_get_opt(opts, 'initial_pages', 1)

    var pages= []
    var cursor_sab= arg_get_opt(opts, 'cursor_sab', null) || new SharedArrayBuffer(4)
    var cursor_i32= new Int32Array(cursor_sab)
    var pool= {
        page_shift: page_shift,
        page_nodes: page_nodes,
        page_mask: page_mask,
        page_bytes: page_bytes,
        pages: pages,
        cursor_sab: cursor_sab,
        cursor_i32: cursor_i32,
        string_heap: arg_get_opt(opts, 'string_heap', null),
        control_buffer: arg_get_opt(opts, 'control_buffer', null),
        accessor: node_create_paged_accessor(pages, page_shift)
    }

    if (initial_pages > 0) {
        node_pool_ensure_page(pool, initial_pages - 1)
    }

    return pool
}

/**
 * space-prefixed function: node_pool_cursor
 * returns the number of allocated nodes in the pool.
 * @param {Object} pool
 * @returns {number}
 */
export function node_pool_cursor(pool) {
    invariant(pool && pool.cursor_i32, 'valid node pool required')
    return Atomics.load(pool.cursor_i32, 0)
}

/**
 * space-prefixed function: node_pool_alloc
 * atomically allocates a node slot across pages, stamps the 0xAA canary, and returns its global node_id.
 * @param {Object} pool
 * @returns {number} global node_id
 */
export function node_pool_alloc(pool) {
    invariant(pool && pool.cursor_i32, 'valid node pool required')
    var id= Atomics.add(pool.cursor_i32, 0, 1)
    var page_idx= id >>> pool.page_shift
    node_pool_ensure_page(pool, page_idx)
    pool.accessor.set_canary(id, NODE_CANARY_VALUE)
    return id
}
