/*
 * Node `fs` emulation backed by the sidecar (async calls over WebSocket RPC,
 * sync calls over the synchronous HTTP endpoint).
 */

import { rpc, syncRpc } from '../bridge'

class Stats {
    size = 0
    mode = 0
    mtimeMs = 0
    birthtimeMs = 0
    mtime = new Date(0)
    birthtime = new Date(0)
    isDirectory_: boolean = false
    isFile_: boolean = false
    isSymbolicLink_: boolean = false

    constructor (plain?: any) {
        if (plain) {
            this.size = plain.size
            this.mode = plain.mode
            this.mtimeMs = plain.mtimeMs
            this.birthtimeMs = plain.birthtimeMs
            this.mtime = new Date(plain.mtime || plain.mtimeMs || 0)
            this.birthtime = new Date(plain.birthtimeMs || 0)
            this.isDirectory_ = !!plain.isDirectory
            this.isFile_ = !!plain.isFile
            this.isSymbolicLink_ = !!plain.isSymbolicLink
        }
    }

    isDirectory (): boolean { return this.isDirectory_ }
    isFile (): boolean { return this.isFile_ }
    isSymbolicLink (): boolean { return this.isSymbolicLink_ }
    isBlockDevice (): boolean { return false }
    isCharacterDevice (): boolean { return false }
    isFIFO (): boolean { return false }
    isSocket (): boolean { return false }
}

function wrapStat (plain: any): Stats {
    const s = new Stats(plain) as any
    if (plain && plain.__bigint) { /* not used */ }
    return s
}

function toBuffer (val: any): any {
    return (window as any).Buffer.from(val, 'base64')
}

function strToB64 (str: string): string {
    const bytes = new TextEncoder().encode(str)
    let binary = ''
    for (let i = 0; i < bytes.length; i++) { binary += String.fromCharCode(bytes[i]) }
    return btoa(binary)
}

const enc = (s: string) => strToB64(s)

/* --------------------------- synchronous API --------------------------- */

export function existsSync (p: string): boolean {
    try {
        return !!syncRpc('fs.existsSync', { path: String(p) })
    } catch (e) {
        return false
    }
}

export function statSync (p: string): Stats {
    return wrapStat(syncRpc('fs.statSync', { path: String(p) }))
}

export function lstatSync (p: string): Stats {
    try {
        return wrapStat(syncRpc('fs.statSync', { path: String(p) }))
    } catch (e) {
        return new Stats({})
    }
}

export function readFileSync (p: string, options?: any): any {
    const encoding = typeof options === 'string' ? options : options?.encoding
    if (encoding && encoding !== 'buffer') {
        const r = syncRpc('fs.readFile', { path: String(p), encoding: 'utf8' })
        return r ?? ''
    }
    const r = syncRpc('fs.readFile', { path: String(p), encoding: 'base64' })
    return toBuffer(r ?? '')
}

export function writeFileSync (p: string, data: any, options?: any): void {
    const encoding = typeof options === 'string' ? options : options?.encoding
    if (typeof data === 'string') {
        syncRpc('fs.writeFile', { path: String(p), data, encoding: encoding === 'base64' ? 'utf8' : 'utf8' })
    } else {
        const b = (window as any).Buffer.from(data)
        syncRpc('fs.writeFile', { path: String(p), data: b.toString('base64'), encoding: 'base64' })
    }
}

export function appendFileSync (p: string, data: any): void {
    writeFileSync(p, data)
}

export function mkdirSync (p: string, options?: any): void {
    syncRpc('fs.mkdir', { path: String(p), recursive: !!(options && options.recursive) })
}

export function realpathSync (p: string): string {
    return syncRpc('fs.realpath', { path: String(p) })
}

export function readdirSync (p: string): string[] {
    return syncRpc('fs.readdir', { path: String(p) }) || []
}

export function unlinkSync (p: string): void {
    syncRpc('fs.unlink', { path: String(p) })
}

export function rmSync (p: string): void {
    syncRpc('fs.unlink', { path: String(p) })
}

export function copyFileSync (src: string, dest: string): void {
    const data = readFileSync(src)
    writeFileSync(dest, data)
}

export function renameSync (oldPath: string, newPath: string): void {
    syncRpc('fs.rename', { oldPath, newPath })
}

export function exists (p: string, cb: (exists: boolean) => void): void {
    cb(existsSync(p))
}

/* -------------------------- asynchronous API --------------------------- */

export function stat (p: string, cb: (err: any, stats?: Stats) => void): void {
    rpc('fs.stat', { path: String(p) }).then(
        (r: any) => cb(null, wrapStat(r)),
        e => cb(e),
    )
}

export function lstat (p: string, cb: (err: any, stats?: Stats) => void): void {
    rpc('fs.lstat', { path: String(p) }).then(
        (r: any) => cb(null, wrapStat(r)),
        e => cb(e),
    )
}

export function readFile (p: string, options: any, cb?: any): void {
    if (typeof options === 'function') {
        cb = options
        options = undefined
    }
    const encoding = typeof options === 'string' ? options : options?.encoding
    if (encoding === 'utf8' || encoding === 'utf-8') {
        rpc('fs.readFile', { path: String(p), encoding: 'utf8' }).then(
            (r: any) => cb(null, r ?? ''),
            e => cb(e),
        )
    } else {
        rpc('fs.readFile', { path: String(p), encoding: 'base64' }).then(
            (r: any) => cb(null, toBuffer(r ?? '')),
            e => cb(e),
        )
    }
}

export function writeFile (p: string, data: any, options: any, cb?: any): void {
    if (typeof options === 'function') {
        cb = options
        options = undefined
    }
    let promise: Promise<any>
    if (typeof data === 'string') {
        promise = rpc('fs.writeFile', { path: String(p), data, encoding: 'utf8' })
    } else {
        const b = (window as any).Buffer.from(data)
        promise = rpc('fs.writeFile', { path: String(p), data: b.toString('base64'), encoding: 'base64' })
    }
    promise.then(() => cb?.(null), e => cb?.(e))
}

export function readdir (p: string, options: any, cb?: any): void {
    if (typeof options === 'function') {
        cb = options
        options = undefined
    }
    const withFileTypes = typeof options === 'object' && options && options.withFileTypes
    rpc('fs.readdir', { path: String(p), withFileTypes: !!withFileTypes }).then(
        (r: any) => {
            if (withFileTypes) {
                const Dirent = class {
                    name: string
                    _isDir: boolean
                    _isFile: boolean
                    _isLink: boolean
                    constructor (o: any) {
                        this.name = o.name
                        this._isDir = !!o.isDirectory
                        this._isFile = !!o.isFile
                        this._isLink = !!o.isSymbolicLink
                    }
                    isDirectory (): boolean { return this._isDir }
                    isFile (): boolean { return this._isFile }
                    isSymbolicLink (): boolean { return this._isLink }
                }
                cb(null, r.map((x: any) => new Dirent(x)))
            } else {
                cb(null, r)
            }
        },
        e => cb(e),
    )
}

export function realpath (p: string, cb: (err: any, resolved?: string) => void): void {
    rpc('fs.realpath', { path: String(p) }).then((r: any) => cb(null, r), e => cb(e))
}

export function mkdir (p: string, options: any, cb?: any): void {
    if (typeof options === 'function') {
        cb = options
        options = undefined
    }
    rpc('fs.mkdir', { path: String(p), recursive: !!(options && options.recursive) }).then(() => cb?.(null), e => cb?.(e))
}

export function unlink (p: string, cb: (err: any) => void): void {
    rpc('fs.unlink', { path: String(p) }).then(() => cb(null), e => cb(e))
}

export function rename (oldPath: string, newPath: string, cb: (err: any) => void): void {
    rpc('fs.rename', { oldPath, newPath }).then(() => cb(null), e => cb(e))
}

export function appendFile (p: string, data: any, cb: (err: any) => void): void {
    writeFile(p, data, {}, cb)
}

export function access (p: string, cb: (err: any) => void): void {
    stat(p, err => cb(err))
}

export const constants = {
    F_OK: 0,
    R_OK: 4,
    W_OK: 2,
    X_OK: 1,
    O_RDONLY: 0,
    O_WRONLY: 1,
    O_RDWR: 2,
    O_CREAT: 64,
    O_TRUNC: 512,
    O_APPEND: 1024,
}

export const promises = {
    stat: (p: string) => rpc('fs.stat', { path: String(p) }).then(wrapStat),
    lstat: (p: string) => rpc('fs.lstat', { path: String(p) }).then(wrapStat),
    readFile: (p: string, options?: any) => {
        const encoding = typeof options === 'string' ? options : options?.encoding
        if (encoding && encoding !== 'buffer') {
            return rpc('fs.readFile', { path: String(p), encoding: 'utf8' }).then((r: any) => r ?? '')
        }
        return rpc('fs.readFile', { path: String(p), encoding: 'base64' }).then((r: any) => toBuffer(r ?? ''))
    },
    writeFile: (p: string, data: any) => {
        if (typeof data === 'string') {
            return rpc('fs.writeFile', { path: String(p), data, encoding: 'utf8' })
        }
        const b = (window as any).Buffer.from(data)
        return rpc('fs.writeFile', { path: String(p), data: b.toString('base64'), encoding: 'base64' })
    },
    readdir: (p: string, options?: any) => readdirAsync(p, options),
    realpath: (p: string) => rpc('fs.realpath', { path: String(p) }),
    mkdir: (p: string, options?: any) => rpc('fs.mkdir', { path: String(p), recursive: !!(options && options.recursive) }),
    unlink: (p: string) => rpc('fs.unlink', { path: String(p) }),
    rename: (oldPath: string, newPath: string) => rpc('fs.rename', { oldPath, newPath }),
    access: (p: string) => rpc('fs.stat', { path: String(p) }),
    appendFile: (p: string, data: any) => {
        if (typeof data === 'string') {
            return rpc('fs.writeFile', { path: String(p), data, encoding: 'utf8' })
        }
        const b = (window as any).Buffer.from(data)
        return rpc('fs.writeFile', { path: String(p), data: b.toString('base64'), encoding: 'base64' })
    },
    copyFile: async (src: string, dest: string) => {
        const r = await rpc('fs.readFile', { path: String(src), encoding: 'base64' })
        await rpc('fs.writeFile', { path: String(dest), data: r ?? '', encoding: 'base64' })
    },
}

function readdirAsync (p: string, options?: any): Promise<any> {
    return new Promise((resolve, reject) => readdir(p, options || {}, (err: any, res: any) => err ? reject(err) : resolve(res)))
}

/* Encoding helper retained for callers that want to pre-encode strings. */
export const _encode = enc

export default {
    existsSync, statSync, lstatSync, readFileSync, writeFileSync, appendFileSync, mkdirSync, realpathSync, readdirSync,
    unlinkSync, rmSync, copyFileSync, renameSync, exists,
    stat, lstat, readFile, writeFile, readdir, realpath, mkdir, unlink, rename, appendFile, access,
    constants, promises, Stats,
}