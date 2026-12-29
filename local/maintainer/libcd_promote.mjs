/**
 * local/maintainer/libcd_promote.mjs
 *
 * Maintainer CLI for guarded changeset promotion from `.dev` -> `.main` (`src-mjs.dev` -> `src-mjs.main`,
 * `src-zig.dev` -> `src-zig.main`). Uses `libcd_guard.mjs` for PIN verification and supports
 * changeset listing, dry-run previews, dependency checks, and pre/post verification runs.
 *
 * usage:
 *   node local/maintainer/libcd_promote.mjs --list [--lang mjs|zig|all]
 *   node local/maintainer/libcd_promote.mjs --files lib/arg/libcd_arg.mjs --dry-run
 *   node local/maintainer/libcd_promote.mjs --files lib/arg/libcd_arg.mjs --verify --pin <PIN>
 *   node local/maintainer/libcd_promote.mjs --changeset var/release/changeset.json --pin <PIN>
 */

// 1p
import { appendFileSync, copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'

// 2p
import { arg_parse_cli, arg_get_opt } from '../../src-mjs.dev/lib/arg/libcd_arg.mjs'
import { guard_execute_promotion } from '../tool/libcd_guard.mjs'
import {
    changeset_scan_channel,
    changeset_select,
    changeset_check_deps
} from './libcd_changeset.mjs'

export const PROMOTE_LOG_PATH= join(process.cwd(), 'var', 'release', 'promotions.jsonl')

function _run_cmd(cmd, args) {
    var res= spawnSync(cmd, args, { stdio: 'inherit', shell: process.platform === 'win32' })
    if (res.status !== 0) {
        throw new Error('[PROMOTE] Verification command failed: ' + cmd + ' ' + args.join(' '))
    }
}

/**
 * space-prefixed function: promote_run_verification
 * runs pre-promotion `.dev` battle tests (and `.main` smoke tests after promotion).
 */
export function promote_run_verification(langs, phase= 'pre') {
    if (phase === 'pre') {
        if (langs.includes('mjs')) {
            _run_cmd(process.execPath, ['--experimental-vfs', '--no-warnings', '--test', 'src-mjs.dev/lib/test/libcd_self_check.0.mjs'])
            _run_cmd(process.execPath, ['--experimental-vfs', '--no-warnings', '--test', 'test/src-mjs.dev/test_emulation_suite.mjs'])
        }
        if (langs.includes('zig')) {
            _run_cmd('zig', ['build', 'test'])
        }
    } else if (phase === 'post') {
        if (langs.includes('mjs')) {
            _run_cmd(process.execPath, ['--experimental-vfs', '--no-warnings', '--test', 'test/src-mjs.main/test_main_smoke.mjs'])
        }
    }
}

/**
 * space-prefixed function: promote_execute
 * validates selection, checks 2p dependencies, optionally runs tests, verifies guard PIN, and copies files to `.main`.
 */
export async function promote_execute(options= {}, root_dir= process.cwd()) {
    var opts= options || {}
    var lang_opt= String(arg_get_opt(opts, 'lang', 'mjs')).toLowerCase()
    var langs= (lang_opt === 'all') ? ['mjs', 'zig'] : [lang_opt]
    var is_list= arg_get_opt(opts, 'list', false) === true || arg_get_opt(opts, 'diff', false) === true
    var is_dry_run= arg_get_opt(opts, 'dry_run', arg_get_opt(opts, 'dry-run', false)) === true
    var is_verify= arg_get_opt(opts, 'verify', arg_get_opt(opts, 'run-tests', false)) === true

    var all_selected= []
    var all_missing_deps= []

    for (var i= 0; i < langs.length; i++) {
        var scan= changeset_scan_channel(langs[i], root_dir)
        if (is_list) {
            var pending= scan.items.filter(function(it) { return it.status !== 'unchanged' })
            process.stdout.write('[CHANGESET:' + langs[i] + '] pending=' + pending.length + ' total=' + scan.items.length + '\n')
            for (var p= 0; p < pending.length; p++) {
                process.stdout.write('  [' + pending[p].status.toUpperCase() + '] ' + pending[p].rel_path + ' (' + pending[p].dev_hash.slice(0, 12) + ')\n')
            }
            continue
        }

        var selected= changeset_select(scan, {
            files: arg_get_opt(opts, 'files', null),
            changeset: arg_get_opt(opts, 'changeset', null),
            pattern: arg_get_opt(opts, 'pattern', null),
            all: arg_get_opt(opts, 'all', false) === true
        })

        var dep_res= changeset_check_deps(scan, selected)
        for (var d= 0; d < dep_res.missing.length; d++) {
            all_missing_deps.push(dep_res.missing[d])
        }
        for (var s= 0; s < selected.length; s++) {
            all_selected.push(selected[s])
        }
    }

    if (is_list) {
        return { status: 'listed' }
    }

    if (all_selected.length === 0) {
        throw new Error('[PROMOTE] No matching added/modified files selected. Use --list to inspect pending changeset.')
    }

    if (all_missing_deps.length > 0 && arg_get_opt(opts, 'allow_missing_deps', false) !== true) {
        var details= all_missing_deps.map(function(m) { return m.from + ' -> ' + m.missing_dep }).join('; ')
        throw new Error('[PROMOTE] Unpromoted 2p dependencies detected (add to selection or pass --allow-missing-deps): ' + details)
    }

    if (is_dry_run) {
        process.stdout.write('[PROMOTE:DRY_RUN] Selected ' + all_selected.length + ' file(s):\n')
        for (var k= 0; k < all_selected.length; k++) {
            process.stdout.write('  ' + all_selected[k].lang + ': ' + all_selected[k].rel_path + ' [' + all_selected[k].status + ']\n')
        }
        return { status: 'dry_run', selected: all_selected }
    }

    if (is_verify) {
        promote_run_verification(langs, 'pre')
    }

    // Gate behind 3-layer `libcd_guard.mjs` challenge-response
    var pin= arg_get_opt(opts, 'pin', null)
    await guard_execute_promotion({ pin: pin })

    var promoted= []
    for (var m= 0; m < all_selected.length; m++) {
        var item= all_selected[m]
        var dest_dir= dirname(item.main_path)
        if (!existsSync(dest_dir)) mkdirSync(dest_dir, { recursive: true })
        copyFileSync(item.dev_path, item.main_path)
        promoted.push({
            lang: item.lang,
            rel_path: item.rel_path,
            sha256: item.dev_hash,
            status: item.status
        })
    }

    var log_dir= dirname(PROMOTE_LOG_PATH)
    if (!existsSync(log_dir)) mkdirSync(log_dir, { recursive: true })
    appendFileSync(PROMOTE_LOG_PATH, JSON.stringify({
        ts: Date.now(),
        count: promoted.length,
        files: promoted
    }) + '\n', 'utf8')

    if (is_verify) {
        promote_run_verification(langs, 'post')
    }

    process.stdout.write('[PROMOTE] Promoted ' + promoted.length + ' file(s) to .main and recorded manifest.\n')
    return { status: 'promoted', files: promoted }
}

if (process.argv[1] && process.argv[1].endsWith('libcd_promote.mjs')) {
    var cli_args= arg_parse_cli(process.argv.slice(2))
    promote_execute(cli_args.options).then(function() {
        process.exit(0)
    }).catch(function(err) {
        process.stderr.write(err.message + '\n')
        process.exit(1)
    })
}
