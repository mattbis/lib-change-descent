/**
 * OS filesystem exclusion filter engine (`libcd__os_filter.mjs`).
 * 
 * always runs when querying structures of disk contents via `os_fs`.
 * works in strict precedence hierarchy (`FILTER_PRECEDENCE`):
 *   0: LIB_DEFAULT — built-in defaults for the operating system (`WIN_FILTERS`, `NIX_FILTERS`, `OSX_FILTERS`).
 *   1: ETC_DEFAULT — configuration release `.0.` rules parsed at boot time.
 *   2: APP_DYNAMIC — connected application or standalone call adding dynamic exemptions at runtime.
 * 
 * attributes/mode bit checking (`attrib bit check`) is avoided for high-speed scanning (`O(1)` bounds).
 * instead, exact filename, extension, and path prefix matching is evaluated in constant/linear time.
 * records whenever skipped files/directories are missed and keeps an immutable audit log (`IMUT_LOG`).
 */

// 1p
import process from 'node:process'
import { basename, extname } from 'node:path'

// 2p
import { WIN_FILTERS } from './win/libcd_filter.0.mjs'
import { NIX_FILTERS } from './nix/libcd_filter.0.mjs'
import { OSX_FILTERS } from './osx/libcd_filter.0.mjs'
import { RELEASE_FILTERS } from '../../etc/release/libcd_filters.0.mjs'
import { post } from '../internal/imut_log/libcd_imut_log.mjs'
import { make_entry } from '../internal/imut_log/libcd_imut_log_entry.mjs'

var _is_win= process.platform === 'win32'

function os_filter_norm_rule(type, value) {
    if (type === 'extensions') return value.toLowerCase()
    if (_is_win) {
        return type === 'path_prefixes'
            ? value.replace(/\//g, '\\').toLowerCase()
            : value.toLowerCase()
    }
    return value
}

function os_filter_load_layer(level, rules) {
    if (!rules) return
    var layer= _filter_layers[level]
    var i= 0
    if (rules.path_prefixes) {
        for (i= 0; i < rules.path_prefixes.length; i++) {
            layer.path_prefixes.add(os_filter_norm_rule('path_prefixes', rules.path_prefixes[i]))
        }
    }
    if (rules.filenames) {
        for (i= 0; i < rules.filenames.length; i++) {
            layer.filenames.add(os_filter_norm_rule('filenames', rules.filenames[i]))
        }
    }
    if (rules.extensions) {
        for (i= 0; i < rules.extensions.length; i++) {
            layer.extensions.add(os_filter_norm_rule('extensions', rules.extensions[i]))
        }
    }
}

export const FILTER_PRECEDENCE= Object.freeze({
    LIB_DEFAULT: 0,
    ETC_DEFAULT: 1,
    APP_DYNAMIC: 2
})

var _filter_layers= [
    { path_prefixes: new Set(), filenames: new Set(), extensions: new Set() },
    { path_prefixes: new Set(), filenames: new Set(), extensions: new Set() },
    { path_prefixes: new Set(), filenames: new Set(), extensions: new Set() }
]

var _skip_metrics= {
    total_skipped: 0,
    by_precedence: { 0: 0, 1: 0, 2: 0 },
    by_type: { path_prefixes: 0, filenames: 0, extensions: 0 }
}

var _initialized= false

/**
 * initializes Layer 0 (`LIB_DEFAULT`) and Layer 1 (`ETC_DEFAULT`) based on `process.platform`.
 */
export function os_filter_init(force= false) {
    if (_initialized && !force) return
    _filter_layers[0].path_prefixes.clear()
    _filter_layers[0].filenames.clear()
    _filter_layers[0].extensions.clear()
    _filter_layers[1].path_prefixes.clear()
    _filter_layers[1].filenames.clear()
    _filter_layers[1].extensions.clear()

    var defaults= _is_win ? WIN_FILTERS : (process.platform === 'darwin' ? OSX_FILTERS : NIX_FILTERS)
    os_filter_load_layer(FILTER_PRECEDENCE.LIB_DEFAULT, defaults)

    if (_is_win && RELEASE_FILTERS.win) {
        os_filter_load_layer(FILTER_PRECEDENCE.ETC_DEFAULT, RELEASE_FILTERS.win)
    } else if (!_is_win && process.platform !== 'darwin' && RELEASE_FILTERS.nix) {
        os_filter_load_layer(FILTER_PRECEDENCE.ETC_DEFAULT, RELEASE_FILTERS.nix)
    }
    if (RELEASE_FILTERS.common) os_filter_load_layer(FILTER_PRECEDENCE.ETC_DEFAULT, RELEASE_FILTERS.common)

    _initialized = true
}

/**
 * adds a filter rule (`value`) to a specified precedence level (`level`: 0, 1, or 2)
 * under `type` (`'path_prefixes'`, `'filenames'`, or `'extensions'`).
 */
export function os_filter_add(level, type, value) {
    if (level < 0 || level > 2) throw new Error('[OS_FILTER] Invalid precedence level: ' + level)
    if (!_filter_layers[level][type]) throw new Error('[OS_FILTER] Invalid filter type: ' + type)
    _filter_layers[level][type].add(os_filter_norm_rule(type, value))
}

/**
 * removes a filter rule from a specified precedence level.
 */
export function os_filter_remove(level, type, value) {
    if (level >= 0 && level <= 2 && _filter_layers[level][type]) {
        _filter_layers[level][type].delete(os_filter_norm_rule(type, value))
    }
}

/**
 * clears all dynamic (`APP_DYNAMIC` 2) and config (`ETC_DEFAULT` 1) filters and resets metrics.
 */
export function os_filter_reset(clear_metrics= false) {
    _filter_layers[1].path_prefixes.clear()
    _filter_layers[1].filenames.clear()
    _filter_layers[1].extensions.clear()
    _filter_layers[2].path_prefixes.clear()
    _filter_layers[2].filenames.clear()
    _filter_layers[2].extensions.clear()
    if (clear_metrics) {
        _skip_metrics.total_skipped= 0
        _skip_metrics.by_precedence[0]= 0
        _skip_metrics.by_precedence[1]= 0
        _skip_metrics.by_precedence[2]= 0
        _skip_metrics.by_type.path_prefixes= 0
        _skip_metrics.by_type.filenames= 0
        _skip_metrics.by_type.extensions= 0
    }
    os_filter_init(true)
}

/**
 * records an immutable log event when a filesystem node is filtered/skipped.
 */
function os_filter_record_skip(filepath, level, type, reason) {
    _skip_metrics.total_skipped= _skip_metrics.total_skipped + 1
    _skip_metrics.by_precedence[level]= (_skip_metrics.by_precedence[level] || 0) + 1
    _skip_metrics.by_type[type]= (_skip_metrics.by_type[type] || 0) + 1

    post(make_entry('OS_CALL', 'FS_FILTER_SKIP', {
        path: filepath,
        precedence: level,
        type: type,
        reason: reason
    }))
}

/**
 * fast $O(1)$ / linear evaluation check. returns `{ blocked: true, level, type, reason }`
 * if the path should be skipped, or `{ blocked: false }` if clean to parse.
 */
export function os_filter_check(filepath) {
    if (!_initialized) os_filter_init()
    if (!filepath || typeof filepath !== 'string') return { blocked: true, level: 0, type: 'invalid', reason: 'null_path' }

    var norm_path= _is_win ? filepath.replace(/\//g, '\\').toLowerCase() : filepath
    var filename= _is_win ? basename(norm_path) : basename(filepath)
    var ext= extname(filename).toLowerCase()

    // evaluate in precedence hierarchy: level 2 (`APP_DYNAMIC`), then 1 (`ETC_DEFAULT`), then 0 (`LIB_DEFAULT`)
    for (var level= 2; level >= 0; level--) {
        var layer= _filter_layers[level]

        // check exact filename
        if (layer.filenames.has(filename)) {
            os_filter_record_skip(filepath, level, 'filenames', filename)
            return { blocked: true, level: level, type: 'filenames', reason: filename }
        }

        // check extension
        if (ext && layer.extensions.has(ext)) {
            os_filter_record_skip(filepath, level, 'extensions', ext)
            return { blocked: true, level: level, type: 'extensions', reason: ext }
        }

        // check path prefixes (substring/prefix check across known forbidden patterns)
        for (var prefix of layer.path_prefixes) {
            if (norm_path.includes(prefix)) {
                os_filter_record_skip(filepath, level, 'path_prefixes', prefix)
                return { blocked: true, level: level, type: 'path_prefixes', reason: prefix }
            }
        }
    }

    return { blocked: false }
}

/**
 * returns a snapshot of filter skip audit metrics across all precedence levels.
 */
export function os_filter_get_metrics() {
    return {
        total_skipped: _skip_metrics.total_skipped,
        by_precedence: Object.assign({}, _skip_metrics.by_precedence),
        by_type: Object.assign({}, _skip_metrics.by_type)
    }
}

// auto-init Layer 0 at module load
os_filter_init()
