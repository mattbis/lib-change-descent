/**
 * Core VFS integration (`src-mjs.dev/lib/vfs/libcd_vfs.mjs`).
 * Delegates virtual filesystem mounting, memory/real/zip/composable providers, and fail-safe
 * test environments directly to Node.js built-in `node:vfs` (`--experimental-vfs`) rather than
 * maintaining a custom VFS implementation.
 */

// 1p
import process from 'node:process'

// 2p
import { arg_get_opt } from '../arg/libcd_arg.mjs'
import { invariant } from '../libcd_invariant.mjs'
import { post } from '../internal/imut_log/libcd_imut_log.mjs'
import { make_entry } from '../internal/imut_log/libcd_imut_log_entry.mjs'

/**
 * space-prefixed function: vfs_core_module
 * synchronously retrieves Node's built-in `node:vfs` module when `--experimental-vfs` is active.
 * @returns {Object|undefined}
 */
export function vfs_core_module() {
    return process.getBuiltinModule('node:vfs')
}

/**
 * space-prefixed function: vfs_is_available
 * returns true if Node core `node:vfs` is enabled in the current runtime.
 * @returns {boolean}
 */
export function vfs_is_available() {
    return Boolean(vfs_core_module())
}

/**
 * Resolves a Node core `node:vfs` provider instance from options.
 * @param {Object} core
 * @param {Object} opts
 * @returns {{ provider_name: string, provider: Object }}
 */
function _vfs_resolve_provider(core, opts) {
    var provider_opt= arg_get_opt(opts, 'provider', 'memory')
    if (provider_opt && typeof provider_opt === 'object') {
        return {
            provider_name: provider_opt.constructor ? provider_opt.constructor.name : 'custom',
            provider: provider_opt
        }
    }

    if (provider_opt === 'real') {
        var root_path= arg_get_opt(opts, 'root_path', process.cwd())
        return {
            provider_name: 'RealFSProvider',
            provider: new core.RealFSProvider(root_path)
        }
    }

    if (provider_opt === 'composable') {
        var providers= arg_get_opt(opts, 'providers', [])
        invariant(Array.isArray(providers) && providers.length > 0, 'ComposableProvider requires non-empty providers array')
        return {
            provider_name: 'ComposableProvider',
            provider: new core.ComposableProvider(providers)
        }
    }

    return {
        provider_name: 'MemoryProvider',
        provider: new core.MemoryProvider()
    }
}

/**
 * space-prefixed function: vfs_unmount
 * unmounts a mounted `node:vfs` VirtualFileSystem instance or handle returned by `load_vfs`.
 * @param {Object} vfs_or_handle
 * @returns {boolean}
 */
export function vfs_unmount(vfs_or_handle) {
    if (!vfs_or_handle) return false
    var target= vfs_or_handle.vfs ? vfs_or_handle.vfs : vfs_or_handle
    if (target && target.mounted === true && typeof target.unmount === 'function') {
        var mp= target.mountPoint
        target.unmount()
        post(make_entry('VFS', 'VFS_UNMOUNT', { mount_point: mp }))
        return true
    }
    return false
}

/**
 * space-prefixed function: vfs_load
 * creates, optionally seeds, and mounts a Node core `node:vfs` VirtualFileSystem.
 * @param {Object} [options= {}]
 * @returns {{ vfs: Object, mount_point: string|null, provider: string, unmount: function(): boolean }}
 */
export function vfs_load(options= {}) {
    var core= vfs_core_module()
    invariant(core !== undefined, '[VFS] Node core `node:vfs` is not enabled. Start Node with `--experimental-vfs`.')

    var opts= options || {}
    var resolved= _vfs_resolve_provider(core, opts)
    var readonly= arg_get_opt(opts, 'readonly', false) === true
    var vfs_opts= readonly ? { readonly: true } : undefined
    var vfs= core.create(resolved.provider, vfs_opts)

    var seed= arg_get_opt(opts, 'seed', null)
    if (seed && typeof seed === 'object') {
        var keys= Object.keys(seed)
        var i= 0
        while (i < keys.length) {
            var rel= keys[i].startsWith('/') ? keys[i] : '/' + keys[i]
            var slash_idx= rel.lastIndexOf('/')
            if (slash_idx > 0) {
                vfs.mkdirSync(rel.slice(0, slash_idx), { recursive: true })
            }
            var raw_seed= seed[keys[i]]
            var write_val= (raw_seed instanceof Uint8Array && !Buffer.isBuffer(raw_seed))
                ? Buffer.from(raw_seed.buffer, raw_seed.byteOffset, raw_seed.byteLength)
                : raw_seed
            vfs.writeFileSync(rel, write_val)
            i= i + 1
        }
    }

    var should_mount= arg_get_opt(opts, 'mount', true) !== false
    var mount_point= should_mount ? vfs.mount() : null

    post(make_entry('VFS', 'VFS_MOUNT', {
        provider: resolved.provider_name,
        mount_point: mount_point,
        readonly: vfs.readonly
    }))

    return {
        vfs: vfs,
        mount_point: mount_point,
        provider: resolved.provider_name,
        unmount: function unmount_handle() {
            return vfs_unmount(vfs)
        }
    }
}

/**
 * Legacy/public entrypoint alias delegating directly to `vfs_load` (`node:vfs`).
 * @param {Object} [options= {}]
 */
export function load_vfs(options= {}) {
    return vfs_load(options)
}

/**
 * Dual Surface Class Wrapper (`libcd_Vfs`):
 * thin stateful wrapper around `vfs_load` / `vfs_unmount` over Node core `node:vfs`.
 */
export class libcd_Vfs {
    constructor(options= {}) {
        this.handle= vfs_load(options)
    }

    get vfs() {
        return this.handle.vfs
    }

    get mount_point() {
        return this.handle.mount_point
    }

    get provider() {
        return this.handle.provider
    }

    unmount() {
        return vfs_unmount(this.handle)
    }
}
