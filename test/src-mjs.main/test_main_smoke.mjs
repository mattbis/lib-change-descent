/**
 * test/src-mjs.main/test_main_smoke.mjs
 *
 * Smoke verification for promoted production modules in `src-mjs.main/`.
 */

// 1p
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

function _collect_mjs(dir, out= []) {
    if (!existsSync(dir)) return out
    var entries= readdirSync(dir, { withFileTypes: true })
    for (var i= 0; i < entries.length; i++) {
        var ent= entries[i]
        var full= join(dir, ent.name)
        if (ent.isDirectory()) {
            _collect_mjs(full, out)
        } else if (ent.isFile() && ent.name.endsWith('.mjs')) {
            out.push(full)
        }
    }
    return out
}

test('src-mjs.main: all promoted .mjs modules load cleanly', async function(t) {
    var main_dir= join(process.cwd(), 'src-mjs.main')
    var files= _collect_mjs(main_dir)
    if (files.length === 0) {
        t.diagnostic('src-mjs.main has 0 promoted .mjs files yet')
        assert.ok(existsSync(main_dir))
        return
    }

    for (var i= 0; i < files.length; i++) {
        var mod= await import(pathToFileURL(files[i]).href)
        assert.ok(mod && typeof mod === 'object')
    }
})
