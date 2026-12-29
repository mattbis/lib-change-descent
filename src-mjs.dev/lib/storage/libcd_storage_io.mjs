/**
 * Storage I/O subsystem (`src-mjs.dev/lib/storage/libcd_storage_io.mjs`).
 *
 * Provides two interfaces:
 * 1. Temporary (`storage_tmp`): content-addressed volatile store backed by Node core `node:vfs`
 *    (`MemoryProvider`) when `--experimental-vfs` is enabled, or an isolated `Map` fallback.
 * 2. Persistent (`storage_record`, `storage_write`, `storage_read`, `storage_append_frame`):
 *    durable blob records and append-only binary frames (`var/` or mounted VFS paths).
 */

// 1p
import {
    appendFileSync,
    existsSync,
    mkdirSync,
    readFileSync,
    renameSync,
    rmSync,
    writeFileSync
} from 'node:fs'
import { dirname, join } from 'node:path'

// 2p
import { arg_get_opt } from '../arg/libcd_arg.mjs'
import { invariant } from '../libcd_invariant.mjs'
import { node_hash_fast32, node_id } from '../node/libcd_node_hash.mjs'
import { vfs_is_available, vfs_load, vfs_unmount } from '../vfs/libcd_vfs.mjs'

export const STORAGE_IO_PRIORITY= Object.freeze({
    FG: 0,
    BG: 1
})

export const STORAGE_IO_HASH= Object.freeze({
    BLAKE3: 'blake3',
    FAST32: 'fast32'
})

export const STORAGE_FRAME_MAGIC= 0x464d4344 // 'DCMF' LE
export const STORAGE_FRAME_HEADER_SIZE= 16

const _encoder= new TextEncoder()
const _decoder= new TextDecoder()

const _io_state= {
    base_dir: join(process.cwd(), 'var', 'storage'),
    priority: STORAGE_IO_PRIORITY.BG,
    hash_mode: STORAGE_IO_HASH.BLAKE3,
    tmp_vfs: null,
    tmp_map: new Map()
}

function _storage_to_u8(data) {
    if (data instanceof Uint8Array) {
        return data
    }
    if (ArrayBuffer.isView(data)) {
        return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    }
    if (data instanceof ArrayBuffer || (typeof SharedArrayBuffer !== 'undefined' && data instanceof SharedArrayBuffer)) {
        return new Uint8Array(data)
    }
    if (typeof data === 'string') {
        return _encoder.encode(data)
    }
    if (data && typeof data === 'object') {
        return _encoder.encode(JSON.stringify(data))
    }
    invariant(false, 'storage_io requires Blob, Uint8Array, ArrayBuffer, string, or JSON object')
    return new Uint8Array(0)
}

async function _storage_to_u8_async(data) {
    if (typeof Blob !== 'undefined' && data instanceof Blob) {
        return new Uint8Array(await data.arrayBuffer())
    }
    return _storage_to_u8(data)
}

function _storage_digest_hex(u8_bytes) {
    var digest= node_id(u8_bytes)
    var hex= ''
    var i= 0
    while (i < digest.length) {
        hex= hex + digest[i].toString(16).padStart(2, '0')
        i= i + 1
    }
    return hex
}

function _storage_sanitize_id(stor_record_id) {
    invariant(typeof stor_record_id === 'string' && stor_record_id.length > 0, 'valid stor_record_id required')
    return stor_record_id.replace(/[^a-zA-Z0-9._-]/g, '_')
}

function _storage_record_path(stor_record_id, options= {}) {
    var base_dir= arg_get_opt(options, 'base_dir', _io_state.base_dir) || _io_state.base_dir
    var safe_id= _storage_sanitize_id(stor_record_id)
    var shard= safe_id.length >= 2 ? safe_id.slice(0, 2) : '00'
    return join(base_dir, shard, safe_id + '.bin')
}

function _storage_ensure_tmp_vfs() {
    if (!vfs_is_available()) {
        return null
    }
    if (_io_state.tmp_vfs === null || _io_state.tmp_vfs.vfs.mounted !== true) {
        _io_state.tmp_vfs= vfs_load({ provider: 'memory', mount: true })
    }
    return _io_state.tmp_vfs
}

/**
 * space-prefixed function: storage_io_configure
 * configures default persistent base_dir, priority (`FG`/`BG`), and hash mode.
 * @param {Object} [options= {}]
 * @returns {Object}
 */
export function storage_io_configure(options= {}) {
    var opts= options || {}
    var base_dir= arg_get_opt(opts, 'base_dir', null)
    if (typeof base_dir === 'string' && base_dir.length > 0) {
        _io_state.base_dir= base_dir
    }
    var priority= arg_get_opt(opts, 'priority', null)
    if (priority === STORAGE_IO_PRIORITY.FG || priority === STORAGE_IO_PRIORITY.BG) {
        _io_state.priority= priority
    }
    var hash_mode= arg_get_opt(opts, 'hash_mode', null)
    if (hash_mode === STORAGE_IO_HASH.BLAKE3 || hash_mode === STORAGE_IO_HASH.FAST32) {
        _io_state.hash_mode= hash_mode
    }
    return {
        base_dir: _io_state.base_dir,
        priority: _io_state.priority,
        hash_mode: _io_state.hash_mode
    }
}

/**
 * Writes a blob to persistent storage under `stor_record_id` (or derives a BLAKE3 hex ID if omitted).
 * @param {string|null} stor_record_id
 * @param {Uint8Array|ArrayBufferView|ArrayBuffer|string|Object} data
 * @param {Object} [options= {}]
 * @returns {{ id: string, path: string, bytes: number }}
 */
export function storage_write(stor_record_id, data, options= {}) {
    invariant(data !== undefined, 'storage_write requires data')
    var opts= options || {}
    var u8= _storage_to_u8(data)
    var id= (typeof stor_record_id === 'string' && stor_record_id.length > 0)
        ? stor_record_id
        : _storage_digest_hex(u8)
    var target_path= _storage_record_path(id, opts)
    var parent_dir= dirname(target_path)
    if (!existsSync(parent_dir)) {
        mkdirSync(parent_dir, { recursive: true })
    }
    var buf= Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength)
    if (arg_get_opt(opts, 'atomic', true) === true) {
        var tmp_path= target_path + '.' + process.pid + '.' + Date.now() + '.tmp'
        writeFileSync(tmp_path, buf)
        renameSync(tmp_path, target_path)
    } else {
        writeFileSync(target_path, buf)
    }
    return {
        id: id,
        path: target_path,
        bytes: u8.length
    }
}

/**
 * space-prefixed function: storage_read
 * reads a persistent storage record by ID, returning `Uint8Array` (or `null` if absent).
 * @param {string} stor_record_id
 * @param {Object} [options= {}]
 * @returns {Uint8Array|string|Object|null}
 */
export function storage_read(stor_record_id, options= {}) {
    var opts= options || {}
    var target_path= _storage_record_path(stor_record_id, opts)
    if (!existsSync(target_path)) {
        return null
    }
    var u8= new Uint8Array(readFileSync(target_path))
    if (arg_get_opt(opts, 'json', false) === true) {
        return JSON.parse(_decoder.decode(u8))
    }
    if (arg_get_opt(opts, 'encoding', null) === 'utf8') {
        return _decoder.decode(u8)
    }
    return u8
}

/**
 * space-prefixed function: storage_has
 * checks whether a persistent record exists.
 */
export function storage_has(stor_record_id, options= {}) {
    return existsSync(_storage_record_path(stor_record_id, options))
}

/**
 * space-prefixed function: storage_delete
 * removes a persistent record if it exists.
 */
export function storage_delete(stor_record_id, options= {}) {
    var target_path= _storage_record_path(stor_record_id, options)
    if (!existsSync(target_path)) return false
    rmSync(target_path, { force: true })
    return true
}

/**
 * Go-style persistent record accessor: sets `data` when provided, or reads the record when omitted.
 * @param {string|null} stor_record_id
 * @param {*} [data= undefined]
 * @param {Object} [options= {}]
 */
export function storage_record(stor_record_id, data= undefined, options= {}) {
    if (data !== undefined) {
        return storage_write(stor_record_id, data, options)
    }
    return storage_read(stor_record_id, options)
}

/**
 * space-prefixed function: storage_append_frame
 * appends a checksummed binary frame (`DCMF`) to an append-only log/manifest file.
 * @param {string} file_path
 * @param {Uint8Array|ArrayBufferView|ArrayBuffer|string|Object} payload
 * @param {Object} [options= {}]
 * @returns {{ bytes_written: number, checksum: number }}
 */
export function storage_append_frame(file_path, payload, options= {}) {
    invariant(typeof file_path === 'string' && file_path.length > 0, 'storage_append_frame requires file_path')
    var opts= options || {}
    var u8= _storage_to_u8(payload)
    var frame_flags= arg_get_opt(opts, 'flags', 0) & 0xffff
    var checksum= node_hash_fast32(u8, 0, u8.length)

    var frame= new Uint8Array(STORAGE_FRAME_HEADER_SIZE + u8.length)
    var dv= new DataView(frame.buffer)
    dv.setUint32(0, STORAGE_FRAME_MAGIC, true)
    dv.setUint16(4, frame_flags, true)
    dv.setUint16(6, 0, true)
    dv.setUint32(8, u8.length >>> 0, true)
    dv.setUint32(12, checksum >>> 0, true)
    frame.set(u8, STORAGE_FRAME_HEADER_SIZE)

    var parent_dir= dirname(file_path)
    if (!existsSync(parent_dir)) {
        mkdirSync(parent_dir, { recursive: true })
    }
    appendFileSync(file_path, Buffer.from(frame.buffer, frame.byteOffset, frame.byteLength))

    return {
        bytes_written: frame.length,
        checksum: checksum
    }
}

/**
 * space-prefixed function: storage_read_frames
 * reads and validates all append-only binary frames (`DCMF`) from `file_path`.
 * @param {string} file_path
 * @param {Object} [options= {}]
 * @returns {Array<{ flags: number, payload: Uint8Array, checksum: number }>}
 */
export function storage_read_frames(file_path, options= {}) {
    if (!existsSync(file_path)) {
        return []
    }
    var opts= options || {}
    var parse_json= arg_get_opt(opts, 'json', false) === true
    var raw= new Uint8Array(readFileSync(file_path))
    var frames= []
    var cursor= 0

    while (cursor + STORAGE_FRAME_HEADER_SIZE <= raw.length) {
        var dv= new DataView(raw.buffer, raw.byteOffset + cursor, STORAGE_FRAME_HEADER_SIZE)
        var magic= dv.getUint32(0, true)
        invariant(magic === STORAGE_FRAME_MAGIC, `INVALID_STORAGE_FRAME_MAGIC at offset ${cursor}`)

        var flags= dv.getUint16(4, true)
        var len= dv.getUint32(8, true)
        var expected_sum= dv.getUint32(12, true)
        cursor= cursor + STORAGE_FRAME_HEADER_SIZE

        invariant(cursor + len <= raw.length, `TRUNCATED_STORAGE_FRAME at offset ${cursor}`)
        var slice= raw.slice(cursor, cursor + len)
        var actual_sum= node_hash_fast32(slice, 0, slice.length)
        invariant(actual_sum === expected_sum, `STORAGE_FRAME_CHECKSUM_MISMATCH at offset ${cursor}`)

        frames.push({
            flags: flags,
            checksum: expected_sum,
            payload: parse_json ? JSON.parse(_decoder.decode(slice)) : slice
        })
        cursor= cursor + len
    }

    return frames
}

/**
 * Temporary content-addressed storage interface.
 * If `arg_one` is a string ID, returns `Promise<Uint8Array|null>`; otherwise stores the blob
 * inside Node core `node:vfs` (`MemoryProvider`) / volatile Map and returns `Promise<string>` BLAKE3 hash ID.
 * @param {string|Blob|Uint8Array|ArrayBufferView|ArrayBuffer|Object} arg_one
 * @returns {Promise<string|Uint8Array|null>}
 */
export async function storage_tmp(arg_one) {
    var vfs_handle= _storage_ensure_tmp_vfs()

    if (typeof arg_one === 'string') {
        var safe_id= _storage_sanitize_id(arg_one)
        if (vfs_handle) {
            var p= join(vfs_handle.mount_point, safe_id + '.tmp')
            if (!existsSync(p)) return null
            return new Uint8Array(readFileSync(p))
        }
        return _io_state.tmp_map.has(safe_id) ? _io_state.tmp_map.get(safe_id) : null
    }

    invariant(arg_one !== undefined && arg_one !== null, 'storage_tmp requires an id string or blob payload')
    var u8= await _storage_to_u8_async(arg_one)
    var hash_id= _storage_digest_hex(u8)

    if (vfs_handle) {
        var out_p= join(vfs_handle.mount_point, hash_id + '.tmp')
        writeFileSync(out_p, Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength))
    } else {
        _io_state.tmp_map.set(hash_id, new Uint8Array(u8))
    }
    return hash_id
}

/**
 * space-prefixed function: storage_tmp_clear
 * clears temporary storage and unmounts any active volatile `node:vfs` store.
 */
export function storage_tmp_clear() {
    _io_state.tmp_map.clear()
    if (_io_state.tmp_vfs) {
        vfs_unmount(_io_state.tmp_vfs)
        _io_state.tmp_vfs= null
    }
}

/**
 * Dual Surface Class Wrapper (`libcd_StorageIO`):
 * thin wrapper delegating to `storage_*` functional primitives.
 */
export class libcd_StorageIO {
    constructor(options= {}) {
        this.options= options || {}
    }

    record(stor_record_id, data= undefined) {
        return storage_record(stor_record_id, data, this.options)
    }

    write(stor_record_id, data) {
        return storage_write(stor_record_id, data, this.options)
    }

    read(stor_record_id, extra_options= {}) {
        return storage_read(stor_record_id, Object.assign({}, this.options, extra_options))
    }

    has(stor_record_id) {
        return storage_has(stor_record_id, this.options)
    }

    delete(stor_record_id) {
        return storage_delete(stor_record_id, this.options)
    }

    append_frame(file_path, payload, extra_options= {}) {
        return storage_append_frame(file_path, payload, Object.assign({}, this.options, extra_options))
    }

    read_frames(file_path, extra_options= {}) {
        return storage_read_frames(file_path, Object.assign({}, this.options, extra_options))
    }

    tmp(arg_one) {
        return storage_tmp(arg_one)
    }
}
