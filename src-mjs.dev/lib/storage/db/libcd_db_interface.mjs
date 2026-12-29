/**
 * Unified database driver interface & selector (`src-mjs.dev/lib/storage/db/libcd_db_interface.mjs`).
 *
 * Defaults to built-in `sqlite_driver` (`node:sqlite`, zero external dependencies).
 * External drivers (e.g. PostgreSQL) can be plugged in at runtime via `db_register_driver('pg', driver)`
 * without bundling unused driver stubs into the core library.
 */

// 2p
import { arg_get_opt } from '../../arg/libcd_arg.mjs'
import { invariant } from '../../libcd_invariant.mjs'
import { sqlite_driver } from './sqlite/libcd_sqlite-driver.mjs'

export const DB_REQUIRED_METHODS= Object.freeze([
    'connect',
    'disconnect',
    'prepare',
    'run',
    'get',
    'all'
])

/**
 * Abstract driver shape for documentation & static callers.
 */
export const db_abstract_interface= Object.freeze({
    connect: () => ({}),
    disconnect: () => ({}),
    prepare: () => ({}),
    run: () => ({}),
    get: () => ({}),
    all: () => ({})
})

const _db_drivers= new Map([
    ['sqlite', sqlite_driver]
])

/**
 * space-prefixed function: db_validate_driver
 * verifies that a driver object implements all required `DB_REQUIRED_METHODS`.
 * @param {Object} driver
 * @returns {boolean}
 */
export function db_validate_driver(driver) {
    invariant(driver && typeof driver === 'object', 'db driver must be an object')
    for (var i= 0; i < DB_REQUIRED_METHODS.length; i++) {
        var method= DB_REQUIRED_METHODS[i]
        invariant(typeof driver[method] === 'function', `db driver missing required method: ${method}`)
    }
    return true
}

/**
 * space-prefixed function: db_register_driver
 * registers a custom or external driver (e.g., `'pg'`) after validating its interface.
 * @param {string} name
 * @param {Object} driver
 */
export function db_register_driver(name, driver) {
    invariant(typeof name === 'string' && name.length > 0, 'db driver name required')
    db_validate_driver(driver)
    _db_drivers.set(name.toLowerCase(), driver)
    return driver
}

/**
 * space-prefixed function: db_select_driver
 * resolves a registered database driver by name or options object (`{ driver: 'sqlite' }`),
 * defaulting to `'sqlite'`.
 * @param {string|Object} [kind_or_opts= 'sqlite']
 * @returns {Object}
 */
export function db_select_driver(kind_or_opts= 'sqlite') {
    var name= (typeof kind_or_opts === 'string')
        ? kind_or_opts
        : arg_get_opt(kind_or_opts, 'driver', 'sqlite')
    var key= String(name || 'sqlite').toLowerCase()
    var driver= _db_drivers.get(key)
    invariant(driver !== undefined, `db driver '${key}' is not registered (built-in: sqlite; register external drivers via db_register_driver)`)
    return driver
}

/**
 * space-prefixed function: db_list_drivers
 * returns currently registered driver names.
 * @returns {Array<string>}
 */
export function db_list_drivers() {
    return Array.from(_db_drivers.keys())
}
