/**
 * Binary-first node identity & hashing routines (`src-mjs.dev/lib/node/libcd_node_hash.mjs`).
 * Uses vendored `@huggingface/blake3-wasm` over raw Uint8Array slices without string decoding,
 * alongside a zero-WASM-crossing 32-bit FNV-1a routine for hot intern/lookup paths.
 */

// 2p
import { arg_slice_compare_fast } from '../arg/libcd_arg.mjs'
import { invariant } from '../libcd_invariant.mjs'

// 3p
import { blake3 } from '../../3p/hugging-face-blake3-wasm/build/release.js'

const _edge_encoder= new TextEncoder()
const _edge_scratch= new Uint8Array(4096)
const _bundle_scratch= new Uint8Array(4096)
const _bundle_dv= new DataView(_bundle_scratch.buffer)

/**
 * space-prefixed function: node_hash_fast32
 * brutally fast first-order 32-bit FNV-1a hash directly over Uint8Array bounds (zero WASM crossing).
 * @param {Uint8Array} u8_bytes
 * @param {number} [offset= 0]
 * @param {number} [len= u8_bytes.length]
 * @returns {number} unsigned 32-bit integer
 */
export function node_hash_fast32(u8_bytes, offset= 0, len= undefined) {
    invariant(u8_bytes && typeof u8_bytes.length === 'number', 'node_hash_fast32 requires byte array')
    var count= (len === undefined) ? u8_bytes.length - offset : len
    var h= 0x811c9dc5
    var i= 0
    while (i < count) {
        h= Math.imul(h ^ u8_bytes[offset + i], 0x01000193)
        i= i + 1
    }
    return h >>> 0
}

/**
 * Normalizes supported binary/bundle inputs into a Uint8Array slice without allocating on hot paths.
 * @param {Uint8Array|ArrayBufferView|ArrayBuffer|SharedArrayBuffer|string|Object} bundle
 * @returns {Uint8Array|null}
 */
function _node_hash_to_u8_slice(bundle) {
    if (bundle instanceof Uint8Array) {
        return bundle
    }
    if (ArrayBuffer.isView(bundle)) {
        return new Uint8Array(bundle.buffer, bundle.byteOffset, bundle.byteLength)
    }
    if (bundle instanceof ArrayBuffer || (typeof SharedArrayBuffer !== 'undefined' && bundle instanceof SharedArrayBuffer)) {
        return new Uint8Array(bundle)
    }
    if (typeof bundle === 'string') {
        var encoded= _edge_encoder.encodeInto(bundle, _edge_scratch)
        if (encoded.read === bundle.length) {
            return _edge_scratch.subarray(0, encoded.written)
        }
        return _edge_encoder.encode(bundle)
    }
    if (bundle && typeof bundle === 'object') {
        if (bundle.bytes instanceof Uint8Array) {
            return bundle.bytes
        }
        var name_slice= null
        if (bundle.name_bytes instanceof Uint8Array) {
            name_slice= bundle.name_bytes
        } else if (typeof bundle.name === 'string') {
            var name_enc= _edge_encoder.encodeInto(bundle.name, _edge_scratch)
            name_slice= (name_enc.read === bundle.name.length)
                ? _edge_scratch.subarray(0, name_enc.written)
                : _edge_encoder.encode(bundle.name)
        }
        if (name_slice !== null) {
            var header_len= 21
            var total_len= header_len + name_slice.length
            var target= (total_len <= _bundle_scratch.length) ? _bundle_scratch : new Uint8Array(total_len)
            var dv= (target === _bundle_scratch) ? _bundle_dv : new DataView(target.buffer)
            dv.setInt32(0, bundle.parent_id || 0, true)
            target[4]= (bundle.flags || 0) & 0xff
            dv.setFloat64(5, bundle.size || 0, true)
            dv.setFloat64(13, bundle.m_time || 0, true)
            target.set(name_slice, header_len)
            return target.subarray(0, total_len)
        }
    }
    return null
}

/**
 * Computes a 32-byte BLAKE3 digest for a raw binary slice or node bundle without TextDecoder calls.
 * @param {Uint8Array|ArrayBufferView|ArrayBuffer|SharedArrayBuffer|string|Object} bundle
 * @returns {Uint8Array} 32-byte BLAKE3 digest
 */
export function node_id(bundle) {
    var slice= _node_hash_to_u8_slice(bundle)
    invariant(slice !== null, 'node_id requires Uint8Array, ArrayBuffer, string, or node bundle object')
    return blake3(slice)
}

/**
 * space-prefixed function: node_hash_i31
 * derives a non-negative 31-bit integer digest suitable for Int32 NODE_STRIDE hash_ptr storage.
 * @param {Uint8Array|ArrayBufferView|ArrayBuffer|SharedArrayBuffer|string|Object} bundle
 * @returns {number} integer in [0, 0x7fffffff]
 */
export function node_hash_i31(bundle) {
    var digest= node_id(bundle)
    return digest[0] | (digest[1] << 8) | (digest[2] << 16) | ((digest[3] & 0x7f) << 24)
}

/**
 * space-prefixed function: node_hash_equals
 * zero-GC binary digest equality check.
 * @param {Uint8Array} digest_a
 * @param {Uint8Array} digest_b
 * @returns {boolean}
 */
export function node_hash_equals(digest_a, digest_b) {
    if (!digest_a || !digest_b || digest_a.length !== digest_b.length) {
        return false
    }
    return arg_slice_compare_fast(digest_a, 0, digest_b, 0, digest_a.length)
}
