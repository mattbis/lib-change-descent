/**
 * assert db connection (`src-mjs.dev/lib/internal/self_check/libcd_assert_db.mjs`)
 *
 * Verifies SQLite database file presence and active `node:sqlite` connection health.
 */

// 1p
import { existsSync, statSync } from 'node:fs'

// 2p
import { invariant } from '../../libcd_invariant.mjs'

/**
 * Assert the db source file exists when a file path is provided.
 * `:memory:` or omitted paths pass cleanly so unconfigured/in-memory runs remain valid.
 * @param {string|null} [db_path= null]
 * @returns {boolean}
 */
export function assert_db_file(db_path= null) {
    if (!db_path || db_path === ':memory:') {
        return true
    }
    invariant(typeof db_path === 'string' && existsSync(db_path), `sqlite db file missing: ${db_path}`)
    invariant(statSync(db_path).isFile(), `sqlite db path is not a file: ${db_path}`)
    return true
}

/**
 * Check that a `node:sqlite` connection handle is open and responds to `SELECT 1`.
 * When omitted (`null`/`undefined`), returns `true` for pre-op/unconfigured self-checks.
 * @param {Object|null} [handle= null]
 * @returns {boolean}
 */
export function assert_db_connection(handle= null) {
    if (!handle) {
        return true
    }
    var db= (handle && handle.db) ? handle.db : handle
    invariant(db && db.isOpen === true, 'sqlite db connection is not open')
    var probe= db.prepare('SELECT 1 AS ok').get()
    invariant(probe && probe.ok === 1, 'sqlite db connection failed SELECT 1 health check')
    return true
}
