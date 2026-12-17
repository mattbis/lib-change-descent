/**
 * Zero-GC interned binary string heap (`src-mjs.dev/lib/node/libcd_string_heap.mjs`).
 * Stores null-terminated UTF-8 byte slices in a SharedArrayBuffer and deduplicates
 * via an open-addressed TypedArray index without invoking TextDecoder on hot paths.
 */

// 2p
import { arg_get_opt, arg_slice_compare_fast } from '../arg/libcd_arg.mjs'
import { MAX_STRING_HEAP_SEARCH } from '../diag/libcd_debug_string_heap.mjs'
import { invariant } from '../libcd_invariant.mjs'
import { node_hash_fast32 } from './libcd_node_hash.mjs'

const _edge_encoder= new TextEncoder()
const _edge_encode_scratch= new Uint8Array(MAX_STRING_HEAP_SEARCH)
var _edge_decoder= null

/**
 * Rehashes the open-addressed TypedArray index when load exceeds 70%.
 * @param {Object} heap
 */
function _stringheap_rehash(heap) {
    var old_entries= heap.slot_entries
    var old_hashes= heap.slot_hashes
    var old_lengths= heap.slot_lengths
    var new_cap= old_entries.length * 2
    var mask= new_cap - 1
    var new_entries= new Int32Array(new_cap)
    var new_hashes= new Uint32Array(new_cap)
    var new_lengths= new Uint16Array(new_cap)

    var i= 0
    while (i < old_entries.length) {
        var entry= old_entries[i]
        if (entry !== 0) {
            var h= old_hashes[i]
            var slot= h & mask
            while (new_entries[slot] !== 0) {
                slot= (slot + 1) & mask
            }
            new_entries[slot]= entry
            new_hashes[slot]= h
            new_lengths[slot]= old_lengths[i]
        }
        i= i + 1
    }

    heap.slot_entries= new_entries
    heap.slot_hashes= new_hashes
    heap.slot_lengths= new_lengths
}

/**
 * space-prefixed function: stringheap_create
 * creates a SharedArrayBuffer-backed binary string heap with zero-GC open-addressed interning.
 * @param {number} [byte_length= 65536]
 * @param {Object} [options= {}]
 * @returns {Object}
 */
export function stringheap_create(byte_length= 65536, options= {}) {
    var opts= options || {}
    var existing_sab= arg_get_opt(opts, 'sab', null)
    var sab= existing_sab || new SharedArrayBuffer(byte_length)
    var actual_bytes= sab.byteLength
    invariant(actual_bytes > 0, 'stringheap_create requires positive byte length')

    var initial_slots= arg_get_opt(opts, 'initial_slots', 2048)
    var cap= 16
    while (cap < initial_slots) {
        cap= cap * 2
    }

    var cursor_sab= arg_get_opt(opts, 'cursor_sab', null) || new SharedArrayBuffer(4)
    var cursor_i32= new Int32Array(cursor_sab)
    var initial_cursor= arg_get_opt(opts, 'initial_cursor', 0)
    if (initial_cursor > 0) {
        Atomics.store(cursor_i32, 0, initial_cursor)
    }

    return {
        sab: sab,
        byteLength: actual_bytes,
        byte_length: actual_bytes,
        u8_view: new Uint8Array(sab),
        cursor_sab: cursor_sab,
        cursor_i32: cursor_i32,
        slot_entries: new Int32Array(cap),
        slot_hashes: new Uint32Array(cap),
        slot_lengths: new Uint16Array(cap),
        entry_count: 0
    }
}

/**
 * space-prefixed function: stringheap_used_bytes
 * returns current allocated byte count in the heap.
 * @param {Object} heap
 * @returns {number}
 */
export function stringheap_used_bytes(heap) {
    invariant(heap && heap.cursor_i32, 'valid string heap required')
    return Atomics.load(heap.cursor_i32, 0)
}

/**
 * space-prefixed function: stringheap_length
 * scans up to MAX_STRING_HEAP_SEARCH to determine the byte length of a null-terminated entry.
 * @param {Object} heap
 * @param {number} offset
 * @returns {number}
 */
export function stringheap_length(heap, offset) {
    invariant(heap && heap.u8_view, 'valid string heap required')
    invariant(offset >= 0 && offset < heap.byte_length, `stringheap offset ${offset} out of bounds`)
    var u8= heap.u8_view
    var limit= Math.min(heap.byte_length, offset + MAX_STRING_HEAP_SEARCH)
    var i= offset
    while (i < limit) {
        if (u8[i] === 0) {
            return i - offset
        }
        i= i + 1
    }
    invariant(false, `stringheap entry at ${offset} missing null terminator within ${MAX_STRING_HEAP_SEARCH} bytes`)
    return 0
}

/**
 * space-prefixed function: stringheap_slice
 * returns a zero-copy Uint8Array subarray over the interned entry (excluding null terminator).
 * @param {Object} heap
 * @param {number} offset
 * @param {number} [known_len= undefined]
 * @returns {Uint8Array}
 */
export function stringheap_slice(heap, offset, known_len= undefined) {
    var len= (known_len === undefined) ? stringheap_length(heap, offset) : known_len
    return heap.u8_view.subarray(offset, offset + len)
}

/**
 * space-prefixed function: stringheap_equals
 * compares raw bytes at `offset` in the heap against an external Uint8Array slice without decoding.
 * @param {Object} heap
 * @param {number} offset
 * @param {Uint8Array} u8_bytes
 * @param {number} [b_offset= 0]
 * @param {number} [b_len= undefined]
 * @returns {boolean}
 */
export function stringheap_equals(heap, offset, u8_bytes, b_offset= 0, b_len= undefined) {
    invariant(heap && heap.u8_view && u8_bytes, 'stringheap_equals requires valid heap and bytes')
    var len= (b_len === undefined) ? u8_bytes.length - b_offset : b_len
    if (offset < 0 || offset + len >= heap.byte_length) {
        return false
    }
    if (heap.u8_view[offset + len] !== 0) {
        return false
    }
    return arg_slice_compare_fast(heap.u8_view, offset, u8_bytes, b_offset, len)
}

/**
 * space-prefixed function: stringheap_compare_offsets
 * O(1) equality check for two interned heap offsets, with raw byte fallback if unindexed.
 * @param {Object} heap
 * @param {number} offset_a
 * @param {number} offset_b
 * @returns {boolean}
 */
export function stringheap_compare_offsets(heap, offset_a, offset_b) {
    if (offset_a === offset_b) {
        return true
    }
    var len_a= stringheap_length(heap, offset_a)
    var len_b= stringheap_length(heap, offset_b)
    if (len_a !== len_b) {
        return false
    }
    return arg_slice_compare_fast(heap.u8_view, offset_a, heap.u8_view, offset_b, len_a)
}

/**
 * space-prefixed function: stringheap_intern_bytes
 * interns a raw UTF-8 byte slice into the SharedArrayBuffer heap and returns its byte offset (`name_ptr`).
 * Duplicate slices return the existing offset with zero allocations.
 * @param {Object} heap
 * @param {Uint8Array} u8_bytes
 * @param {number} [b_offset= 0]
 * @param {number} [b_len= undefined]
 * @returns {number} byte offset in string_heap
 */
export function stringheap_intern_bytes(heap, u8_bytes, b_offset= 0, b_len= undefined) {
    invariant(heap && heap.u8_view && heap.cursor_i32, 'valid string heap required')
    invariant(u8_bytes && typeof u8_bytes.length === 'number', 'u8_bytes required')

    var len= (b_len === undefined) ? u8_bytes.length - b_offset : b_len
    invariant(len >= 0 && len < MAX_STRING_HEAP_SEARCH, `string length ${len} exceeds max ${MAX_STRING_HEAP_SEARCH}`)
    invariant(b_offset >= 0 && b_offset + len <= u8_bytes.length, 'source slice bounds invalid')

    var i= 0
    while (i < len) {
        invariant(u8_bytes[b_offset + i] !== 0, 'interned path bytes cannot contain embedded null byte')
        i= i + 1
    }

    if (heap.entry_count * 10 >= heap.slot_entries.length * 7) {
        _stringheap_rehash(heap)
    }

    var hash= node_hash_fast32(u8_bytes, b_offset, len)
    var mask= heap.slot_entries.length - 1
    var slot= hash & mask

    while (heap.slot_entries[slot] !== 0) {
        var cand_offset= heap.slot_entries[slot] - 1
        if (heap.slot_hashes[slot] === hash && heap.slot_lengths[slot] === len) {
            if (arg_slice_compare_fast(heap.u8_view, cand_offset, u8_bytes, b_offset, len)) {
                return cand_offset
            }
        }
        slot= (slot + 1) & mask
    }

    var need= len + 1
    var alloc_off= Atomics.add(heap.cursor_i32, 0, need)
    invariant(alloc_off + need <= heap.byte_length, `STRING_HEAP_OOM: needed ${alloc_off + need} > ${heap.byte_length}`)

    var src_view= (b_offset === 0 && len === u8_bytes.length)
        ? u8_bytes
        : u8_bytes.subarray(b_offset, b_offset + len)
    heap.u8_view.set(src_view, alloc_off)
    Atomics.store(heap.u8_view, alloc_off + len, 0)

    heap.slot_entries[slot]= alloc_off + 1
    heap.slot_hashes[slot]= hash
    heap.slot_lengths[slot]= len
    heap.entry_count= heap.entry_count + 1

    return alloc_off
}

/**
 * space-prefixed function: stringheap_intern_utf8
 * edge helper that encodes a JS string into a reusable scratch buffer and interns it.
 * @param {Object} heap
 * @param {string} str
 * @returns {number} byte offset in string_heap
 */
export function stringheap_intern_utf8(heap, str) {
    invariant(typeof str === 'string', 'stringheap_intern_utf8 requires string')
    var res= _edge_encoder.encodeInto(str, _edge_encode_scratch)
    invariant(res.read === str.length, `string exceeds MAX_STRING_HEAP_SEARCH (${MAX_STRING_HEAP_SEARCH})`)
    return stringheap_intern_bytes(heap, _edge_encode_scratch, 0, res.written)
}

/**
 * space-prefixed function: stringheap_decode_edge
 * edge-only decoder for UI/debug rendering. Never invoke in hot loops.
 * @param {Object} heap
 * @param {number} offset
 * @returns {string}
 */
export function stringheap_decode_edge(heap, offset) {
    if (_edge_decoder === null) {
        _edge_decoder= new TextDecoder()
    }
    return _edge_decoder.decode(stringheap_slice(heap, offset))
}

/**
 * Dual Surface Class Wrapper (`libcd_StringHeap`):
 * thin stateful wrapper delegating to `stringheap_*` functional primitives.
 */
export class libcd_StringHeap {
    constructor(byte_length= 65536, options= {}) {
        this.heap= stringheap_create(byte_length, options)
    }

    get sab() {
        return this.heap.sab
    }

    get byte_length() {
        return this.heap.byte_length
    }

    used_bytes() {
        return stringheap_used_bytes(this.heap)
    }

    intern_bytes(u8_bytes, offset= 0, len= undefined) {
        return stringheap_intern_bytes(this.heap, u8_bytes, offset, len)
    }

    intern_utf8(str) {
        return stringheap_intern_utf8(this.heap, str)
    }

    slice(offset, known_len= undefined) {
        return stringheap_slice(this.heap, offset, known_len)
    }

    equals(offset, u8_bytes, b_offset= 0, b_len= undefined) {
        return stringheap_equals(this.heap, offset, u8_bytes, b_offset, b_len)
    }

    compare_offsets(offset_a, offset_b) {
        return stringheap_compare_offsets(this.heap, offset_a, offset_b)
    }

    decode_edge(offset) {
        return stringheap_decode_edge(this.heap, offset)
    }
}
