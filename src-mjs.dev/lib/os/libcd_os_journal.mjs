/**
 * OS filesystem change journal consumer (`src-mjs.dev/lib/os/libcd_os_journal.mjs`).
 *
 * Spawns the native Zig `libcd-journal` subprocess (NTFS USN on Windows, `fanotify` on Linux)
 * and parses the zero-allocation `0xCDCD` 32-byte binary stream using a sliding `Uint8Array`
 * window (no `TextDecoder` on hot paths).
 *
 * See `doc/os_journal.md` for binary packet layout and privilege/fallback semantics.
 */

// 1p
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import process from 'node:process'

// 2p
import { arg_get_opt } from '../arg/libcd_arg.mjs'
import { LIBCD_JOURNAL_MAGIC } from '../../config/libcd_constants.0.mjs'
import { post } from '../internal/imut_log/libcd_imut_log.mjs'
import { make_entry } from '../internal/imut_log/libcd_imut_log_entry.mjs'

export const JOURNAL_HEADER_SIZE= 32

export const JOURNAL_ACTION= Object.freeze({
    CREATE: 0x01,
    MODIFY: 0x02,
    DELETE: 0x04,
    RENAME: 0x08
})

export const JOURNAL_BACKEND= Object.freeze({
    AUTO: 'auto',
    WIN: 'win',
    NIX: 'nix'
})

const _MODULE_DIR= dirname(fileURLToPath(import.meta.url))
const _REPO_ROOT= resolve(_MODULE_DIR, '../../..')

/**
 * space-prefixed function: os_journal_resolve_binary
 * locates the compiled `libcd-journal` binary for the current OS.
 * @param {Object} [options= {}]
 * @returns {string|null}
 */
export function os_journal_resolve_binary(options= {}) {
    var explicit= arg_get_opt(options, 'binary_path', null)
    if (explicit && existsSync(explicit)) return explicit

    var exe_name= (process.platform === 'win32') ? 'libcd-journal.exe' : 'libcd-journal'
    var candidates= [
        resolve(_REPO_ROOT, 'zig-out', 'bin', exe_name),
        resolve(_REPO_ROOT, 'bin', exe_name)
    ]
    for (var i= 0; i < candidates.length; i++) {
        if (existsSync(candidates[i])) return candidates[i]
    }
    return null
}

/**
 * space-prefixed function: os_journal_build_args
 * builds CLI flags for `libcd-journal` from options (`backend`, `follow`, `start_usn`, `poll_ms`).
 * @param {string} volume_path
 * @param {Object} [options= {}]
 * @returns {Array<string>}
 */
export function os_journal_build_args(volume_path, options= {}) {
    var backend= String(arg_get_opt(options, 'backend', JOURNAL_BACKEND.AUTO)).toLowerCase()
    if (backend !== 'auto' && backend !== 'win' && backend !== 'nix') {
        throw new Error(`[OS_JOURNAL] Invalid backend option: ${backend}`)
    }

    var args= []
    if (arg_get_opt(options, 'emit_test_packet', false)) {
        args.push('--emit-test-packet')
        return args
    }

    if (volume_path) args.push(volume_path)
    if (backend !== 'auto') args.push(`--backend=${backend}`)
    if (arg_get_opt(options, 'follow', true) === false) args.push('--no-follow')

    var start_usn= arg_get_opt(options, 'start_usn', null)
    if (start_usn !== null && start_usn !== undefined) args.push(`--start-usn=${start_usn}`)

    var poll_ms= arg_get_opt(options, 'poll_ms', null)
    if (poll_ms !== null && poll_ms !== undefined) args.push(`--poll-ms=${poll_ms}`)

    return args
}

/**
 * space-prefixed function: os_journal_parse_buffer
 * parses as many complete `0xCDCD` packets as possible from `buf` without decoding UTF-8 strings.
 * returns the unparsed trailing `Uint8Array` slice for sliding-window reassembly.
 *
 * @param {Uint8Array} buf
 * @param {function(Uint8Array, Object): void} event_callback
 * @returns {Uint8Array}
 */
export function os_journal_parse_buffer(buf, event_callback) {
    if (!buf || buf.byteLength < JOURNAL_HEADER_SIZE) return buf || new Uint8Array(0)

    var view= new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
    var offset= 0

    while (offset + JOURNAL_HEADER_SIZE <= buf.byteLength) {
        var magic= view.getUint16(offset, true)
        if (magic !== LIBCD_JOURNAL_MAGIC) {
            throw new Error(`[OS_JOURNAL] Mismatched magic header: 0x${magic.toString(16)}`)
        }

        var action_mask= view.getUint16(offset + 2, true)
        var name_len= view.getUint32(offset + 4, true)
        var packet_size= JOURNAL_HEADER_SIZE + name_len

        if (offset + packet_size > buf.byteLength) break

        var file_id= view.getBigUint64(offset + 8, true)
        var parent_id= view.getBigUint64(offset + 16, true)
        var timestamp= view.getBigUint64(offset + 24, true)
        var name_u8= buf.subarray(offset + JOURNAL_HEADER_SIZE, offset + packet_size)

        if (typeof event_callback === 'function') {
            event_callback(name_u8, {
                action_mask: action_mask,
                file_id: file_id,
                parent_id: parent_id,
                timestamp: timestamp
            })
        }

        offset += packet_size
    }

    return (offset === 0) ? buf : buf.subarray(offset)
}

/**
 * space-prefixed function: os_journal_stream
 * spawns the native Zig journal reader subprocess and streams parsed `0xCDCD` events.
 * supports `{ backend: 'auto'|'win'|'nix', follow, start_usn, poll_ms, binary_path, on_error }`.
 *
 * @param {string} volume_path
 * @param {function(Uint8Array, Object): void} event_callback
 * @param {Object} [options= {}]
 * @returns {Object}
 */
export function os_journal_stream(volume_path, event_callback, options= {}) {
    var backend= arg_get_opt(options, 'backend', JOURNAL_BACKEND.AUTO)
    post(make_entry('OS_CALL', 'STREAM_OS_JOURNAL_START', { volume: volume_path, backend: backend }))

    var bin_path= os_journal_resolve_binary(options)
    if (!bin_path) {
        throw new Error('[OS_JOURNAL] Compiled libcd-journal binary not found (run `zig build`)')
    }

    var args= os_journal_build_args(volume_path, options)
    var child= spawn(bin_path, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    var tail= new Uint8Array(0)
    var on_error= arg_get_opt(options, 'on_error', null)

    child.stdout.on('data', (chunk) => {
        var combined
        if (tail.byteLength === 0) {
            combined= chunk
        } else {
            combined= new Uint8Array(tail.byteLength + chunk.byteLength)
            combined.set(tail, 0)
            combined.set(chunk, tail.byteLength)
        }
        try {
            tail= os_journal_parse_buffer(combined, event_callback)
        } catch (err) {
            if (typeof on_error === 'function') on_error(err)
            child.kill()
        }
    })

    child.on('error', (err) => {
        if (typeof on_error === 'function') on_error(err)
    })

    return child
}
