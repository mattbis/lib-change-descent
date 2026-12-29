/**
 * Native Node.js `node:sqlite` binding (`src-mjs.dev/lib/storage/db/sqlite/libcd_sqlite_native.mjs`).
 *
 * Uses Node.js built-in `node:sqlite` (`DatabaseSync`) with zero third-party packages.
 */

// 1p
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

// 2p
import { arg_get_opt } from '../../../arg/libcd_arg.mjs'

export const SQLITE_NATIVE_DEFAULTS= Object.freeze({
    busy_timeout_ms: 5000,
    journal_mode: 'WAL',
    synchronous: 'NORMAL'
})

/**
 * space-prefixed function: sqlite_native_is_available
 * returns true when the built-in `node:sqlite` DatabaseSync constructor is present.
 * @returns {boolean}
 */
export function sqlite_native_is_available() {
    return typeof DatabaseSync === 'function'
}

/**
 * space-prefixed function: sqlite_native_open
 * opens a `node:sqlite` DatabaseSync connection and applies safe resident PRAGMAs.
 * @param {string} [db_path= ':memory:']
 * @param {Object} [options= {}]
 * @returns {DatabaseSync}
 */
export function sqlite_native_open(db_path= ':memory:', options= {}) {
    var target= (typeof db_path === 'string' && db_path.length > 0) ? db_path : ':memory:'
    var read_only= Boolean(arg_get_opt(options, 'read_only', false))
    var enable_fk= Boolean(arg_get_opt(options, 'foreign_keys', true))
    var timeout_ms= arg_get_opt(options, 'busy_timeout_ms', SQLITE_NATIVE_DEFAULTS.busy_timeout_ms)

    if (target !== ':memory:' && !read_only) {
        mkdirSync(dirname(target), { recursive: true })
    }

    var db_opts= {
        readOnly: read_only,
        enableForeignKeyConstraints: enable_fk,
        timeout: timeout_ms
    }

    var db= new DatabaseSync(target, db_opts)

    if (target !== ':memory:' && !read_only) {
        var journal_mode= arg_get_opt(options, 'journal_mode', SQLITE_NATIVE_DEFAULTS.journal_mode)
        var synchronous= arg_get_opt(options, 'synchronous', SQLITE_NATIVE_DEFAULTS.synchronous)
        db.exec(`PRAGMA journal_mode = ${journal_mode}`)
        db.exec(`PRAGMA synchronous = ${synchronous}`)
    }

    return db
}

/**
 * space-prefixed function: sqlite_native_close
 * closes an open `DatabaseSync` instance safely.
 * @param {DatabaseSync} db
 * @returns {boolean}
 */
export function sqlite_native_close(db) {
    if (db && db.isOpen) {
        db.close()
        return true
    }
    return false
}
