/**
 * Built-in `node:sqlite` driver (`src-mjs.dev/lib/storage/db/sqlite/libcd_sqlite-driver.mjs`).
 *
 * Dual Surface API:
 * - Tree-shakeable functional primitives (`sqlite_connect`, `sqlite_run`, `sqlite_get`, ...)
 * - `sqlite_driver` object conforming to `db_abstract_interface`
 */

// 1p
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// 2p
import { arg_get_opt } from '../../../arg/libcd_arg.mjs'
import { invariant } from '../../../libcd_invariant.mjs'
import { sqlite_native_open, sqlite_native_close } from './libcd_sqlite_native.mjs'

const _SQLITE_DIR= dirname(fileURLToPath(import.meta.url))
const _DEFAULT_SCHEMA_PATH= join(_SQLITE_DIR, 'libcd_lib-change-descent.schema.0.sql')

function _sqlite_resolve_db(handle) {
    var db= (handle && handle.db) ? handle.db : handle
    invariant(db && db.isOpen === true, 'sqlite handle must be an open DatabaseSync connection')
    return db
}

function _sqlite_resolve_stmt(db, sql_or_stmt) {
    if (typeof sql_or_stmt === 'string') {
        return db.prepare(sql_or_stmt)
    }
    invariant(sql_or_stmt && typeof sql_or_stmt.run === 'function', 'valid SQL string or StatementSync required')
    return sql_or_stmt
}

/**
 * space-prefixed function: sqlite_connect
 * opens a `node:sqlite` database handle and optionally initializes the schema.
 * @param {string} [db_path= ':memory:']
 * @param {Object} [options= {}]
 * @returns {{ db: import('node:sqlite').DatabaseSync, path: string, driver: string }}
 */
export function sqlite_connect(db_path= ':memory:', options= {}) {
    var target= (typeof db_path === 'string' && db_path.length > 0) ? db_path : ':memory:'
    var db= sqlite_native_open(target, options)
    var handle= {
        db: db,
        path: target,
        driver: 'node:sqlite'
    }
    if (arg_get_opt(options, 'init_schema', false)) {
        sqlite_init_schema(handle, arg_get_opt(options, 'schema_sql', null))
    }
    return handle
}

/**
 * space-prefixed function: sqlite_disconnect
 * closes a `node:sqlite` database handle.
 * @param {Object} handle
 * @returns {{ ok: boolean, closed: boolean }}
 */
export function sqlite_disconnect(handle) {
    var db= (handle && handle.db) ? handle.db : handle
    var closed= sqlite_native_close(db)
    return { ok: true, closed: closed }
}

/**
 * space-prefixed function: sqlite_is_open
 * returns true if the handle holds an open `DatabaseSync` connection.
 * @param {Object} handle
 * @returns {boolean}
 */
export function sqlite_is_open(handle) {
    var db= (handle && handle.db) ? handle.db : handle
    return Boolean(db && db.isOpen === true)
}

/**
 * space-prefixed function: sqlite_exec
 * executes one or more SQL statements against the database.
 * @param {Object} handle
 * @param {string} sql
 * @returns {Object}
 */
export function sqlite_exec(handle, sql) {
    var db= _sqlite_resolve_db(handle)
    invariant(typeof sql === 'string' && sql.length > 0, 'sqlite_exec requires non-empty SQL string')
    db.exec(sql)
    return handle
}

/**
 * space-prefixed function: sqlite_init_schema
 * applies `libcd_lib-change-descent.schema.0.sql` (or custom SQL) idempotently.
 * @param {Object} handle
 * @param {string|null} [schema_sql= null]
 * @returns {Object}
 */
export function sqlite_init_schema(handle, schema_sql= null) {
    var sql= (typeof schema_sql === 'string' && schema_sql.length > 0)
        ? schema_sql
        : readFileSync(_DEFAULT_SCHEMA_PATH, 'utf8')
    return sqlite_exec(handle, sql)
}

/**
 * space-prefixed function: sqlite_prepare
 * prepares a `StatementSync` instance for repeated execution.
 * @param {Object} handle
 * @param {string} sql
 * @returns {import('node:sqlite').StatementSync}
 */
export function sqlite_prepare(handle, sql) {
    var db= _sqlite_resolve_db(handle)
    invariant(typeof sql === 'string' && sql.length > 0, 'sqlite_prepare requires SQL string')
    return db.prepare(sql)
}

/**
 * space-prefixed function: sqlite_run
 * executes a statement or SQL string with positional/named parameters.
 * @param {Object} handle
 * @param {string|import('node:sqlite').StatementSync} sql_or_stmt
 * @param {...*} params
 * @returns {{ changes: number|bigint, lastInsertRowid: number|bigint }}
 */
export function sqlite_run(handle, sql_or_stmt, ...params) {
    var db= _sqlite_resolve_db(handle)
    var stmt= _sqlite_resolve_stmt(db, sql_or_stmt)
    return stmt.run(...params)
}

/**
 * space-prefixed function: sqlite_get
 * returns the first matching row (null-prototype object) or `undefined`.
 * @param {Object} handle
 * @param {string|import('node:sqlite').StatementSync} sql_or_stmt
 * @param {...*} params
 * @returns {Object|undefined}
 */
export function sqlite_get(handle, sql_or_stmt, ...params) {
    var db= _sqlite_resolve_db(handle)
    var stmt= _sqlite_resolve_stmt(db, sql_or_stmt)
    return stmt.get(...params)
}

/**
 * space-prefixed function: sqlite_all
 * returns all matching rows as null-prototype objects.
 * @param {Object} handle
 * @param {string|import('node:sqlite').StatementSync} sql_or_stmt
 * @param {...*} params
 * @returns {Array<Object>}
 */
export function sqlite_all(handle, sql_or_stmt, ...params) {
    var db= _sqlite_resolve_db(handle)
    var stmt= _sqlite_resolve_stmt(db, sql_or_stmt)
    return stmt.all(...params)
}

/**
 * space-prefixed function: sqlite_transaction
 * executes `fn(handle)` inside an atomic `BEGIN IMMEDIATE` / `COMMIT` transaction.
 * @param {Object} handle
 * @param {Function} fn
 * @returns {*}
 */
export function sqlite_transaction(handle, fn) {
    var db= _sqlite_resolve_db(handle)
    invariant(typeof fn === 'function', 'sqlite_transaction requires callback function')
    db.exec('BEGIN IMMEDIATE')
    try {
        var result= fn(handle)
        db.exec('COMMIT')
        return result
    } catch (err) {
        try {
            if (db.isOpen) {
                db.exec('ROLLBACK')
            }
        } catch (_) {
            // preserve original error
        }
        throw err
    }
}

/**
 * space-prefixed function: sqlite_save_session
 * inserts or updates a session record in `sessions`.
 * @param {Object} handle
 * @param {Object} session
 */
export function sqlite_save_session(handle, session) {
    invariant(session && typeof session === 'object', 'session object required')
    var id= arg_get_opt(session, 'id', '')
    invariant(typeof id === 'string' && id.length > 0, 'session.id required')
    var path_root= arg_get_opt(session, 'path_root', '')
    var status= arg_get_opt(session, 'status', 'running')
    var node_count= arg_get_opt(session, 'node_count', 0)
    var last_path= arg_get_opt(session, 'last_path', '')

    return sqlite_run(
        handle,
        `INSERT INTO sessions (id, path_root, status, node_count, last_path)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
             path_root = excluded.path_root,
             status = excluded.status,
             node_count = excluded.node_count,
             last_path = excluded.last_path`,
        id,
        path_root,
        status,
        node_count,
        last_path
    )
}

/**
 * space-prefixed function: sqlite_get_session
 * retrieves a session record by id.
 * @param {Object} handle
 * @param {string} session_id
 * @returns {Object|undefined}
 */
export function sqlite_get_session(handle, session_id) {
    return sqlite_get(handle, 'SELECT * FROM sessions WHERE id = ?', session_id)
}

/**
 * space-prefixed function: sqlite_upsert_disk_node
 * inserts or updates a Merkle tree node row in `disk_nodes`.
 * @param {Object} handle
 * @param {Object} node
 */
export function sqlite_upsert_disk_node(handle, node) {
    invariant(node && typeof node === 'object', 'node object required')
    var session_id= arg_get_opt(node, 'session_id', '')
    var node_id= arg_get_opt(node, 'node_id', 0)
    var parent_id= arg_get_opt(node, 'parent_id', 0)
    var name_offset= arg_get_opt(node, 'name_offset', 0)
    var hash= arg_get_opt(node, 'hash', null)
    var flags= arg_get_opt(node, 'flags', 0)
    var mtime= arg_get_opt(node, 'mtime', 0)

    return sqlite_run(
        handle,
        `INSERT INTO disk_nodes (session_id, node_id, parent_id, name_offset, hash, flags, mtime)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id, node_id) DO UPDATE SET
             parent_id = excluded.parent_id,
             name_offset = excluded.name_offset,
             hash = excluded.hash,
             flags = excluded.flags,
             mtime = excluded.mtime`,
        session_id,
        node_id,
        parent_id,
        name_offset,
        hash,
        flags,
        mtime
    )
}

/**
 * space-prefixed function: sqlite_get_disk_nodes
 * returns persisted `disk_nodes` for a session in ascending `node_id` order.
 * @param {Object} handle
 * @param {string} session_id
 * @returns {Array<Object>}
 */
export function sqlite_get_disk_nodes(handle, session_id) {
    return sqlite_all(
        handle,
        'SELECT * FROM disk_nodes WHERE session_id = ? ORDER BY node_id ASC',
        session_id
    )
}

/**
 * `db_abstract_interface`-compatible driver wrapper delegating to functional primitives.
 */
export const sqlite_driver= Object.freeze({
    connect: sqlite_connect,
    disconnect: sqlite_disconnect,
    is_open: sqlite_is_open,
    exec: sqlite_exec,
    init_schema: sqlite_init_schema,
    prepare: sqlite_prepare,
    run: sqlite_run,
    get: sqlite_get,
    all: sqlite_all,
    transaction: sqlite_transaction,
    save_session: sqlite_save_session,
    get_session: sqlite_get_session,
    upsert_disk_node: sqlite_upsert_disk_node,
    get_disk_nodes: sqlite_get_disk_nodes
})
