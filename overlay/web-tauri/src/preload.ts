
// forward console output to the Rust side for debugging under headless runs
;(function () {
    const w: any = window as any
    const send = (level: string, args: any[]) => {
        try {
            const msg = level + ': ' + args.map(a => {
                if (a instanceof Error) { return a.message + '\n' + (a.stack || '') }
                if (typeof a === 'object') { try { return JSON.stringify(a) } catch (_) { return String(a) } }
                return String(a)
            }).join(' ')
            const inv = (w.__TAURI_INTERNALS__ && w.__TAURI_INTERNALS__.invoke) || (w.__TAURI__ && w.__TAURI__.core && w.__TAURI__.core.invoke)
            if (inv) { Promise.resolve(inv('front_log', { msg })).catch(() => {}) }
        } catch (_) {}
    }
    for (const level of ['log', 'warn', 'error', 'info']) {
        const orig = console[level].bind(console)
        console[level] = (...args: any[]) => { send(level, args); orig(...args) }
    }
    window.addEventListener('error', ev => send('uncaught', [ev.message, ev.filename + ':' + ev.lineno + ':' + ev.colno, ev.error]))
    window.addEventListener('unhandledrejection', ev => send('unhandledrejection', [ev.reason]))
})()
/*
 * Global environment polyfills for running the original Tabby renderer inside
 * a Tauri WebView. Mirrors app/src/entry.preload.ts + web/entry.preload.ts.
 */

// Required before anything else (needs to run before Buffer usages)
import './shims/buffer'

import 'source-sans-pro/source-sans-pro.css'
import 'source-code-pro/source-code-pro.css'
import '@fortawesome/fontawesome-free/css/solid.css'
import '@fortawesome/fontawesome-free/css/brands.css'
import '@fortawesome/fontawesome-free/css/regular.css'
import '@fortawesome/fontawesome-free/css/fontawesome.css'
import '../../app/src/preload.scss'

import { syncRpc } from './bridge'
import { system } from './shims/system'

function detectPlatform (): string {
    const ua = (navigator.userAgent || '') + ' ' + ((navigator as any).platform || '')
    if (/Windows/i.test(ua)) {
        return 'win32'
    }
    if (/Mac/i.test(ua)) {
        return 'darwin'
    }
    return 'linux'
}

const platform = detectPlatform()

const hrtime = function (prev?: [number, number]): [number, number] {
    const now = performance.now() * 1e6
    const sec = Math.floor(now / 1e9)
    const ns = Math.floor(now % 1e9)
    return prev ? [sec - prev[0], ns - prev[1]] : [sec, ns]
} as any
hrtime.bigint = (): bigint => BigInt(Math.floor(performance.now() * 1e6))

const proc: any = {
    title: 'tabby',
    version: 'v22.0.0',
    versions: { node: '22.0.0', electron: '43.0.0', chrome: '120.0.0.0', v8: '12.0.0.0' },
    platform,
    arch: 'x64',
    release: { name: 'node' },
    type: 'renderer',
    argv: ['tabby'],
    execArgv: [],
    env: {},
    pid: 1,
    ppid: 0,
    config: {},
    execPath: '',
    cwd: (): string => system.cwd || '/',
    hrtime,
    nextTick: (fn: (...args: any[]) => void, ...args: any[]): void => {
        Promise.resolve().then(() => fn(...args))
    },
    on: (): any => proc,
    once: (): any => proc,
    addListener: (): any => proc,
    prependListener: (): any => proc,
    removeListener: (): any => proc,
    removeAllListeners: (): any => proc,
    off: (): any => proc,
    emit: (): boolean => false,
    listeners: (): any[] => [],
    listenerCount: (): number => 0,
    emitWarning: (): void => { },
    exit: (): void => { },
    reallyExit: (): void => { },
    abort: (): void => { },
    chdir: (): void => { },
    umask: (): number => 0o022,
    getuid: (): number => 1000,
    getgid: (): number => 1000,
    geteuid: (): number => 1000,
    getegid: (): number => 1000,
    setuid: (): void => { },
    setgid: (): void => { },
    memoryUsage: (): any => ({ rss: 0, heapTotal: 0, heapUsed: 0, external: 0 }),
    cpuUsage: (): any => ({ user: 0, system: 0 }),
    uptime: (): number => 0,
    kill: (pid: number, signal?: any): boolean => {
        syncRpc('process.kill', { pid, signal })
        return true
    },
    binding: (): never => { throw new Error('process.binding is not available') },
    setUncaughtExceptionCaptureCallback: (): void => { },
    hasUncaughtExceptionCaptureCallback: (): boolean => false,
    stdout: { write: (s: any) => { console.log(String(s)) }, isTTY: false, columns: 80, rows: 24 },
    stderr: { write: (s: any) => { console.error(String(s)) }, isTTY: false, columns: 80, rows: 24 },
    stdin: { isTTY: false, on: () => proc },
    features: {},
    releaseInfo: {},
    resourcesPath: '',
    enablePromiseAPI: true,
}

const w: any = window as any
w.process = proc
w.global = w
w.globalThis = w
w.__dirname = ''
w.__filename = ''
w.setImmediate = (fn: any, ...args: any[]) => setTimeout(() => fn(...args), 0)
w.clearImmediate = (handle: any) => clearTimeout(handle)

/* Minimal CommonJS `require` for libraries loaded as plain scripts. Static
 * imports inside the bundle are compiled by webpack at build time; this only
 * catches dynamic lookups through window.require / global.require. */
const dynamicMocks: Record<string, any> = {
    'path': require('./shims/path'),
    'os': require('./shims/os'),
    'fs': require('./shims/fs'),
    'fs/promises': require('./shims/fs-promises'),
    'child_process': require('./shims/child_process'),
    'electron': require('./shims/electron'),
    'crypto': require('./shims/crypto'),
    'util': require('util/'),
    'events': require('events'),
    'buffer': require('buffer'),
    'stream': require('stream-browserify'),
}

const customRequire: any = (name: string): any => {
    if (dynamicMocks[name]) {
        return dynamicMocks[name]
    }
    const resolved = (window as any).__tabbyModuleMocks && (window as any).__tabbyModuleMocks[name]
    if (resolved) {
        return resolved
    }
    throw new Error(`Cannot find module '${name}'`)
}
customRequire.resolve = (name: string): string => name
customRequire.main = { paths: [] }
w.require = customRequire
w.module = { paths: [], exports: {} }
w.exports = w.module.exports

w.Tabby = {
    registerMock: (name: string, mod: any): void => {
        const mocks = (w.__tabbyModuleMocks = w.__tabbyModuleMocks || {})
        mocks[name] = mod
    },
    registerModule: (name: string, mod: any): void => {
        dynamicMocks[name] = mod
    },
}

proc.addListener = (): any => proc