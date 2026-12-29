/**
 * local/maintainer/libcd_changeset.mjs
 *
 * Computes .dev <-> .main changesets, filters selections, and checks relative 2p import dependencies
 * before promoting battle-tested modules to production channels (`src-mjs.main`, `src-zig.main`).
 */

// 1p
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, normalize, relative, resolve } from 'node:path'

export const CHANNEL_PAIRS= Object.freeze({
    mjs: Object.freeze({ dev: 'src-mjs.dev', main: 'src-mjs.main', ext: '.mjs' }),
    zig: Object.freeze({ dev: 'src-zig.dev', main: 'src-zig.main', ext: '.zig' })
})

/**
 * space-prefixed function: changeset_hash_file
 * computes SHA-256 hex digest of a file's raw bytes.
 */
export function changeset_hash_file(file_path) {
    var buf= readFileSync(file_path)
    return createHash('sha256').update(buf).digest('hex')
}

function _walk_rel_files(base_dir, rel_prefix= '', out= []) {
    if (!existsSync(base_dir)) return out
    var entries= readdirSync(base_dir, { withFileTypes: true })
    for (var i= 0; i < entries.length; i++) {
        var ent= entries[i]
        if (ent.name === '.keep' || ent.name === '.git') continue
        var rel_path= rel_prefix ? (rel_prefix + '/' + ent.name) : ent.name
        var full_path= join(base_dir, ent.name)
        if (ent.isDirectory()) {
            _walk_rel_files(full_path, rel_path, out)
        } else if (ent.isFile()) {
            out.push(rel_path.replace(/\\/g, '/'))
        }
    }
    return out
}

/**
 * space-prefixed function: changeset_scan_channel
 * diffs `<dev>` against `<main>` for a language ('mjs' or 'zig').
 */
export function changeset_scan_channel(lang= 'mjs', root_dir= process.cwd()) {
    var pair= Object.hasOwn(CHANNEL_PAIRS, lang) ? CHANNEL_PAIRS[lang] : null
    if (!pair) {
        throw new Error('[CHANGESET] Unsupported language channel: ' + String(lang))
    }

    var dev_dir= join(root_dir, pair.dev)
    var main_dir= join(root_dir, pair.main)
    var dev_files= _walk_rel_files(dev_dir)
    var items= []

    for (var i= 0; i < dev_files.length; i++) {
        var rel= dev_files[i]
        var dev_full= join(dev_dir, rel)
        var main_full= join(main_dir, rel)
        var dev_hash= changeset_hash_file(dev_full)
        var dev_size= statSync(dev_full).size
        var status= 'added'
        var main_hash= null

        if (existsSync(main_full)) {
            main_hash= changeset_hash_file(main_full)
            status= (dev_hash === main_hash) ? 'unchanged' : 'modified'
        }

        items.push({
            lang: lang,
            rel_path: rel,
            dev_path: dev_full,
            main_path: main_full,
            dev_hash: dev_hash,
            main_hash: main_hash,
            size: dev_size,
            status: status
        })
    }

    return {
        lang: lang,
        dev_dir: dev_dir,
        main_dir: main_dir,
        items: items
    }
}

/**
 * space-prefixed function: changeset_select
 * filters pending ('added' | 'modified') items by explicit file list, changeset JSON, or --all.
 */
export function changeset_select(scan_res, opts= {}) {
    var pending= []
    for (var i= 0; i < scan_res.items.length; i++) {
        var item= scan_res.items[i]
        if (item.status === 'added' || item.status === 'modified') {
            pending.push(item)
        }
    }

    if (opts.all === true) {
        return pending
    }

    var wanted= new Set()
    if (typeof opts.files === 'string' && opts.files.trim().length > 0) {
        var parts= opts.files.split(',')
        for (var j= 0; j < parts.length; j++) {
            var norm= parts[j].trim().replace(/\\/g, '/')
            if (norm) wanted.add(norm)
        }
    } else if (Array.isArray(opts.files)) {
        for (var k= 0; k < opts.files.length; k++) {
            var norm_arr= String(opts.files[k]).trim().replace(/\\/g, '/')
            if (norm_arr) wanted.add(norm_arr)
        }
    }

    if (typeof opts.changeset === 'string' && opts.changeset.trim().length > 0) {
        var raw_cs= JSON.parse(readFileSync(resolve(opts.changeset), 'utf8'))
        var list= Array.isArray(raw_cs) ? raw_cs : (Array.isArray(raw_cs.files) ? raw_cs.files : [])
        for (var c= 0; c < list.length; c++) {
            var entry= typeof list[c] === 'string' ? list[c] : list[c]?.rel_path
            if (entry) wanted.add(String(entry).trim().replace(/\\/g, '/'))
        }
    }

    if (wanted.size === 0 && typeof opts.pattern === 'string' && opts.pattern.trim().length > 0) {
        var pat= opts.pattern.trim().replace(/\\/g, '/')
        return pending.filter(function(it) { return it.rel_path.includes(pat) })
    }

    if (wanted.size === 0) return []

    var selected= []
    for (var m= 0; m < pending.length; m++) {
        if (wanted.has(pending[m].rel_path)) {
            selected.push(pending[m])
        }
    }
    return selected
}

/**
 * space-prefixed function: changeset_check_deps
 * checks relative MJS imports in selected `.dev` files to warn if any 2p dependency is missing from `.main`.
 */
export function changeset_check_deps(scan_res, selected_items) {
    if (scan_res.lang !== 'mjs') return { missing: [] }

    var selected_set= new Set()
    for (var i= 0; i < selected_items.length; i++) {
        selected_set.add(selected_items[i].rel_path)
    }

    var missing= []
    var import_re= /(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"](\.[^'"]+)['"]/g

    for (var j= 0; j < selected_items.length; j++) {
        var item= selected_items[j]
        var src= readFileSync(item.dev_path, 'utf8')
        import_re.lastIndex= 0
        var match
        while ((match= import_re.exec(src)) !== null) {
            var spec= match[1]
            var resolved_dev= normalize(join(dirname(item.dev_path), spec))
            var rel_dep= relative(scan_res.dev_dir, resolved_dev).replace(/\\/g, '/')
            if (rel_dep.startsWith('..')) continue
            var in_selected= selected_set.has(rel_dep)
            var in_main= existsSync(join(scan_res.main_dir, rel_dep))
            if (!in_selected && !in_main) {
                missing.push({ from: item.rel_path, missing_dep: rel_dep })
            }
        }
    }

    return { missing: missing }
}
