/**
 * Compression, backup export, and VFS archive integration (`src-mjs.dev/lib/libcd_compressed.mjs`).
 *
 * Uses pure `1p` `node:zlib` (`gzip`, `brotli`, `deflate`), framed with `LIBCD_MAGIC` and a
 * 32-byte BLAKE3 integrity digest (`node_id`), and integrates directly with Node core `node:vfs`
 * (`libcd_vfs.mjs`) for compressed VFS release & self-check verification.
 */

// 1p
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import {
    brotliCompressSync,
    brotliDecompressSync,
    deflateSync,
    gunzipSync,
    gzipSync,
    inflateSync
} from 'node:zlib'

// 2p
import { LIBCD_MAGIC } from '../config/libcd_constants.mjs'
import { arg_get_opt, arg_slice_compare_fast } from './arg/libcd_arg.mjs'
import { timed } from './host/libcd_timed.mjs'
import { post } from './internal/imut_log/libcd_imut_log.mjs'
import { make_entry } from './internal/imut_log/libcd_imut_log_entry.mjs'
import { invariant } from './libcd_invariant.mjs'
import { node_hash_equals, node_id } from './node/libcd_node_hash.mjs'
import { os_filter_check } from './os/libcd__os_filter.mjs'
import { vfs_load } from './vfs/libcd_vfs.mjs'

export const LIBCD_COMP_HEADER_SIZE= 48
export const LIBCD_COMP_FRAME_TAG= 0x4344 // 'CD'
export const LIBCD_ARCHIVE_MAGIC= 0x4144434c // 'LCDA' LE

export const LIBCD_COMP_ALGO= Object.freeze({
    gzip: 1,
    brotli: 2,
    deflate: 3
})

const _ALGO_BY_ID= Object.freeze({
    1: 'gzip',
    2: 'brotli',
    3: 'deflate'
})

const _encoder= new TextEncoder()
const _decoder= new TextDecoder()
const _magic_bytes= _encoder.encode(LIBCD_MAGIC)

function _compressed_to_u8(blob) {
    if (blob instanceof Uint8Array) {
        return blob
    }
    if (ArrayBuffer.isView(blob)) {
        return new Uint8Array(blob.buffer, blob.byteOffset, blob.byteLength)
    }
    if (blob instanceof ArrayBuffer || (typeof SharedArrayBuffer !== 'undefined' && blob instanceof SharedArrayBuffer)) {
        return new Uint8Array(blob)
    }
    if (typeof blob === 'string') {
        return _encoder.encode(blob)
    }
    if (blob && typeof blob === 'object') {
        return _encoder.encode(JSON.stringify(blob))
    }
    invariant(false, 'comp requires Uint8Array, ArrayBuffer, string, or JSON-serializable object')
    return new Uint8Array(0)
}

function _compressed_encode_raw(u8_data, algo_name, opts) {
    var level= arg_get_opt(opts, 'level', null)
    var has_level= typeof level === 'number'
    if (algo_name === 'brotli') {
        return new Uint8Array(brotliCompressSync(u8_data))
    }
    if (algo_name === 'deflate') {
        var def_opts= has_level ? { level: level } : undefined
        return new Uint8Array(deflateSync(u8_data, def_opts))
    }
    var gz_opts= has_level ? { level: level } : undefined
    return new Uint8Array(gzipSync(u8_data, gz_opts))
}

function _compressed_decode_raw(u8_payload, algo_name) {
    if (algo_name === 'brotli') {
        return new Uint8Array(brotliDecompressSync(u8_payload))
    }
    if (algo_name === 'deflate') {
        return new Uint8Array(inflateSync(u8_payload))
    }
    return new Uint8Array(gunzipSync(u8_payload))
}

function _compressed_has_frame(u8_data) {
    if (!u8_data || u8_data.length < LIBCD_COMP_HEADER_SIZE) {
        return false
    }
    if (!arg_slice_compare_fast(u8_data, 0, _magic_bytes, 0, _magic_bytes.length)) {
        return false
    }
    var dv= new DataView(u8_data.buffer, u8_data.byteOffset, LIBCD_COMP_HEADER_SIZE)
    return dv.getUint16(8, true) === LIBCD_COMP_FRAME_TAG
}

/**
 * Compresses a binary/text/object blob using `node:zlib` with a `LIBCD_MAGIC` + BLAKE3 integrity frame.
 * Optionally writes output directly to `options.out_path` (physical FS or mounted `node:vfs`).
 * @param {Object} [options= {}]
 * @param {Uint8Array|ArrayBufferView|ArrayBuffer|string|Object} blob
 * @returns {Uint8Array}
 */
export function comp(options= {}, blob= undefined) {
    // Support calling comp(blob) directly as well as comp(options, blob)
    var opts= (blob === undefined && options !== undefined && !(options instanceof Uint8Array) && !ArrayBuffer.isView(options) && typeof options === 'object' && options !== null && (arg_get_opt(options, 'algo', null) !== null || arg_get_opt(options, 'out_path', null) !== null || arg_get_opt(options, 'raw', null) !== null || arg_get_opt(options, 'frame_flags', null) !== null || arg_get_opt(options, 'level', null) !== null))
        ? options
        : (blob !== undefined ? (options || {}) : {})
    var payload_input= (blob !== undefined) ? blob : options

    return timed(function libcd_comp_op() {
        var algo_name= arg_get_opt(opts, 'algo', 'gzip')
        var algo_id= LIBCD_COMP_ALGO[algo_name]
        invariant(algo_id !== undefined, `UNKNOWN_COMP_ALGO: ${algo_name}`)

        var raw_u8= _compressed_to_u8(payload_input)
        var compressed_u8= _compressed_encode_raw(raw_u8, algo_name, opts)
        var raw_mode= arg_get_opt(opts, 'raw', false) === true

        var out_bytes
        if (raw_mode) {
            out_bytes= compressed_u8
        } else {
            var frame_flags= arg_get_opt(opts, 'frame_flags', 0) & 0xff
            var digest= node_id(raw_u8)
            out_bytes= new Uint8Array(LIBCD_COMP_HEADER_SIZE + compressed_u8.length)
            out_bytes.set(_magic_bytes, 0)
            var dv= new DataView(out_bytes.buffer)
            dv.setUint16(8, LIBCD_COMP_FRAME_TAG, true)
            out_bytes[10]= algo_id
            out_bytes[11]= frame_flags
            dv.setUint32(12, raw_u8.length >>> 0, true)
            out_bytes.set(digest, 16)
            out_bytes.set(compressed_u8, LIBCD_COMP_HEADER_SIZE)
        }

        var out_path= arg_get_opt(opts, 'out_path', null)
        if (typeof out_path === 'string' && out_path.length > 0) {
            var parent_dir= dirname(out_path)
            if (!existsSync(parent_dir)) {
                mkdirSync(parent_dir, { recursive: true })
            }
            writeFileSync(out_path, Buffer.from(out_bytes.buffer, out_bytes.byteOffset, out_bytes.byteLength))
        }

        post(make_entry('COMPRESSED', 'COMP', {
            algo: algo_name,
            raw_bytes: raw_u8.length,
            compressed_bytes: out_bytes.length,
            framed: !raw_mode
        }))

        return out_bytes
    })
}

/**
 * Decompresses a `comp()` frame or raw `node:zlib` stream from a file path (disk or `node:vfs`) or binary buffer.
 * Verifies `LIBCD_MAGIC`, uncompressed length, and 32-byte BLAKE3 digest when framed.
 * @param {Object} [options= {}]
 * @param {string|Uint8Array|ArrayBufferView|ArrayBuffer} path_or_blob
 * @returns {Uint8Array|string|Object}
 */
export function decomp(options= {}, path_or_blob= undefined) {
    var has_blob= path_or_blob !== undefined
    var opts= has_blob ? (options || {}) : {}
    var target= has_blob ? path_or_blob : options

    return timed(function libcd_decomp_op() {
        var input_u8= (typeof target === 'string')
            ? new Uint8Array(readFileSync(target))
            : _compressed_to_u8(target)

        var raw_mode= arg_get_opt(opts, 'raw', false) === true
        var decompressed_u8
        var algo_name= arg_get_opt(opts, 'algo', 'gzip')

        if (!raw_mode && _compressed_has_frame(input_u8)) {
            var dv= new DataView(input_u8.buffer, input_u8.byteOffset, LIBCD_COMP_HEADER_SIZE)
            var algo_id= input_u8[10]
            algo_name= _ALGO_BY_ID[algo_id]
            invariant(algo_name !== undefined, `UNKNOWN_COMP_ALGO_ID: ${algo_id}`)

            var expected_len= dv.getUint32(12, true)
            var expected_digest= input_u8.subarray(16, 48)
            var compressed_slice= input_u8.subarray(LIBCD_COMP_HEADER_SIZE)

            decompressed_u8= _compressed_decode_raw(compressed_slice, algo_name)
            invariant(
                decompressed_u8.length === expected_len,
                `COMPRESSED_SIZE_MISMATCH: expected ${expected_len}, got ${decompressed_u8.length}`
            )
            var actual_digest= node_id(decompressed_u8)
            invariant(
                node_hash_equals(expected_digest, actual_digest),
                'COMPRESSED_CHECKSUM_MISMATCH: BLAKE3 integrity verification failed'
            )
        } else {
            invariant(LIBCD_COMP_ALGO[algo_name] !== undefined, `UNKNOWN_COMP_ALGO: ${algo_name}`)
            decompressed_u8= _compressed_decode_raw(input_u8, algo_name)
        }

        post(make_entry('COMPRESSED', 'DECOMP', {
            algo: algo_name,
            compressed_bytes: input_u8.length,
            decompressed_bytes: decompressed_u8.length
        }))

        if (arg_get_opt(opts, 'json', false) === true) {
            return JSON.parse(_decoder.decode(decompressed_u8))
        }
        if (arg_get_opt(opts, 'encoding', null) === 'utf8') {
            return _decoder.decode(decompressed_u8)
        }
        return decompressed_u8
    })
}

/**
 * space-prefixed function: compressed_pack
 * canonical alias for `comp`.
 */
export function compressed_pack(blob, options= {}) {
    return comp(options, blob)
}

/**
 * space-prefixed function: compressed_unpack
 * canonical alias for `decomp`.
 */
export function compressed_unpack(path_or_blob, options= {}) {
    return decomp(options, path_or_blob)
}

function _compressed_collect_dir(root_dir, cur_dir, respect_filters, entries) {
    var items= readdirSync(cur_dir, { withFileTypes: true })
    items.sort(function(a, b) {
        return a.name < b.name ? -1 : (a.name > b.name ? 1 : 0)
    })

    var i= 0
    while (i < items.length) {
        var entry= items[i]
        var full_path= join(cur_dir, entry.name)
        if (respect_filters && os_filter_check(full_path).blocked) {
            i= i + 1
            continue
        }
        if (entry.isDirectory()) {
            _compressed_collect_dir(root_dir, full_path, respect_filters, entries)
        } else {
            var st= statSync(full_path)
            var rel_path= relative(root_dir, full_path).replace(/\\/g, '/')
            var data= new Uint8Array(readFileSync(full_path))
            entries.push({
                rel_path: rel_path,
                path_bytes: _encoder.encode(rel_path),
                mtime: st.mtimeMs,
                data: data
            })
        }
        i= i + 1
    }
}

/**
 * space-prefixed function: compressed_pack_dir
 * packs a directory tree (filtered via `os_filter_check` by default) into a compressed archive frame
 * suitable for backup export or mounting into Node core `node:vfs`.
 * @param {string} root_dir
 * @param {Object} [options= {}]
 * @returns {Uint8Array}
 */
export function compressed_pack_dir(root_dir, options= {}) {
    invariant(typeof root_dir === 'string' && root_dir.length > 0, 'compressed_pack_dir requires root_dir')
    var opts= options || {}
    var respect_filters= arg_get_opt(opts, 'respect_filters', true) !== false
    var entries= []
    _compressed_collect_dir(root_dir, root_dir, respect_filters, entries)

    var total_bytes= 8 // 'LCDA' u32 + count u32
    var i= 0
    while (i < entries.length) {
        total_bytes= total_bytes + 16 + entries[i].path_bytes.length + entries[i].data.length
        i= i + 1
    }

    var bundle= new Uint8Array(total_bytes)
    var dv= new DataView(bundle.buffer)
    dv.setUint32(0, LIBCD_ARCHIVE_MAGIC, true)
    dv.setUint32(4, entries.length >>> 0, true)

    var cursor= 8
    i= 0
    while (i < entries.length) {
        var e= entries[i]
        dv.setUint32(cursor, e.path_bytes.length >>> 0, true)
        dv.setUint32(cursor + 4, e.data.length >>> 0, true)
        dv.setFloat64(cursor + 8, e.mtime, true)
        cursor= cursor + 16
        bundle.set(e.path_bytes, cursor)
        cursor= cursor + e.path_bytes.length
        bundle.set(e.data, cursor)
        cursor= cursor + e.data.length
        i= i + 1
    }

    var comp_opts= Object.assign({}, opts, { frame_flags: 0x02 })
    return comp(comp_opts, bundle)
}

/**
 * space-prefixed function: compressed_unpack_to_vfs
 * decompresses a packed directory archive and mounts it directly into Node core `node:vfs`.
 * @param {string|Uint8Array} archive_or_path
 * @param {Object} [options= {}]
 * @returns {Object} mounted `vfs_load` handle
 */
export function compressed_unpack_to_vfs(archive_or_path, options= {}) {
    var opts= options || {}
    var bundle= decomp(opts, archive_or_path)
    invariant(bundle.length >= 8, 'INVALID_ARCHIVE: bundle smaller than header')

    var dv= new DataView(bundle.buffer, bundle.byteOffset, bundle.byteLength)
    var magic= dv.getUint32(0, true)
    invariant(magic === LIBCD_ARCHIVE_MAGIC, `INVALID_ARCHIVE_MAGIC: expected 0x${LIBCD_ARCHIVE_MAGIC.toString(16)}, got 0x${magic.toString(16)}`)

    var count= dv.getUint32(4, true)
    var cursor= 8
    var seed= Object.create(null)
    var i= 0
    while (i < count) {
        invariant(cursor + 16 <= bundle.length, 'INVALID_ARCHIVE_TRUNCATED_ENTRY')
        var path_len= dv.getUint32(cursor, true)
        var data_len= dv.getUint32(cursor + 4, true)
        cursor= cursor + 16
        invariant(cursor + path_len + data_len <= bundle.length, 'INVALID_ARCHIVE_BOUNDS')

        var rel_path= _decoder.decode(bundle.subarray(cursor, cursor + path_len))
        cursor= cursor + path_len
        var data_slice= bundle.slice(cursor, cursor + data_len)
        cursor= cursor + data_len

        seed[rel_path]= data_slice
        i= i + 1
    }

    return vfs_load({
        provider: 'memory',
        seed: seed,
        mount: arg_get_opt(opts, 'mount', true) !== false,
        readonly: arg_get_opt(opts, 'readonly', false) === true
    })
}

/**
 * Dual Surface Class Wrapper (`libcd_Compressed`):
 * thin wrapper delegating to `comp`, `decomp`, `compressed_pack_dir`, and `compressed_unpack_to_vfs`.
 */
export class libcd_Compressed {
    constructor(options= {}) {
        this.options= options || {}
    }

    pack(blob, extra_options= {}) {
        return comp(Object.assign({}, this.options, extra_options), blob)
    }

    unpack(path_or_blob, extra_options= {}) {
        return decomp(Object.assign({}, this.options, extra_options), path_or_blob)
    }

    pack_dir(root_dir, extra_options= {}) {
        return compressed_pack_dir(root_dir, Object.assign({}, this.options, extra_options))
    }

    mount_vfs(archive_or_path, extra_options= {}) {
        return compressed_unpack_to_vfs(archive_or_path, Object.assign({}, this.options, extra_options))
    }
}
