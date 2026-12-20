'use strict'
/*
 * Tabby Tauri sidecar.
 *
 * A small Node.js process that owns everything that needs a "real" Node
 * runtime: PTYs (node-pty), the config file, shell discovery, filesystem and
 * OS integration. The Tauri WebView talks to it over a local WebSocket
 * (JSON-RPC style request/response + server-pushed events) and over a small
 * synchronous HTTP endpoint (used by the renderer for the rare synchronous
 * calls like fs.existsSync / process.kill).
 */

const http = require('http')
const fs = require('fs')
const fsp = fs.promises
const os = require('os')
const path = require('path')
const cp = require('child_process')
const crypto = require('crypto')
const net = require('net')
const { WebSocketServer } = require('ws')

const APP_VERSION = '1.0.238'

function argValue (name) {
    const prefix = `--${name}=`
    for (const a of process.argv.slice(2)) {
        if (a.startsWith(prefix)) { return a.substring(prefix.length) }
    }
    return process.env[`TABBY_SIDECAR_${name.toUpperCase().replace(/-/g, '_')}`]
}

const TOKEN = argValue('token') || crypto.randomBytes(24).toString('hex')
const logFile = argValue('log')

function log (...args) {
    const line = `[${new Date().toISOString()}] ${args.map(a => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}`
    try { process.stderr.write(line + '\n') } catch (_) {}
    if (logFile) {
        try { fs.appendFileSync(logFile, line + '\n') } catch (_) {}
    }
}

process.on('uncaughtException', err => log('uncaughtException', String(err && err.stack || err)))
process.on('unhandledRejection', err => log('unhandledRejection', String(err && err.stack || err)))

/* ------------------------------------------------------------------ */
/* Config directory (compatible with upstream Tabby)                  */
/* ------------------------------------------------------------------ */

function defaultConfigDir () {
    const home = os.homedir()
    if (process.env.TABBY_CONFIG_DIRECTORY) {
        return process.env.TABBY_CONFIG_DIRECTORY
    }
    if (process.platform === 'win32') {
        return path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'tabby')
    }
    if (process.platform === 'darwin') {
        return path.join(home, 'Library', 'Application Support', 'tabby')
    }
    return path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'tabby')
}

const CONFIG_DIR = defaultConfigDir()
const CONFIG_PATH = path.join(CONFIG_DIR, 'config.yaml')
const LEGACY_CONFIG_PATH = path.join(CONFIG_DIR, '..', 'terminus', 'config.yaml')

function ensureConfigDir () {
    try { fs.mkdirSync(CONFIG_DIR, { recursive: true }) } catch (_) {}
}

function migrateConfig () {
    try {
        if (fs.existsSync(LEGACY_CONFIG_PATH) && (
            !fs.existsSync(CONFIG_PATH) ||
            fs.statSync(CONFIG_PATH).mtimeMs < fs.statSync(LEGACY_CONFIG_PATH).mtimeMs
        )) {
            ensureConfigDir()
            fs.writeFileSync(CONFIG_PATH, fs.readFileSync(LEGACY_CONFIG_PATH))
        }
    } catch (e) {
        log('migrateConfig failed', String(e))
    }
}

/* ------------------------------------------------------------------ */
/* PTY management (node-pty)                                          */
/* ------------------------------------------------------------------ */

function loadNodePty () {
    const candidates = [
        path.join(__dirname, '..', 'node_modules', 'node-pty'),
        path.join(__dirname, '..', '..', 'upstream', 'app', 'node_modules', 'node-pty'),
    ]
    for (const c of candidates) {
        try {
            if (fs.existsSync(c)) { return require(c) }
        } catch (e) {
            log('could not load node-pty from', c, String(e))
        }
    }
    return require('node-pty')
}

const nodePTY = loadNodePty()

class PtySession {
    constructor (id, wsBroadcast, command, args, options) {
        this.id = id
        this.broadcast = wsBroadcast
        this.exited = false
        this.closed = false
        this.buffers = []
        this.delta = 0
        this.maxChunk = 1024 * 100
        this.maxDelta = this.maxChunk * 5
        this.flowPaused = false
        this.flushScheduled = false
        this.started = false

        log('pty spawn', { id, command, args, cwd: options && options.cwd, cols: options && options.cols, rows: options && options.rows })
        this.pty = nodePTY.spawn(command, args || [], options || {})
        this.pid = this.pty.pid

        this.pty.onData(data => this.push(Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8')))
        this.pty.onExit(({ exitCode, signal }) => {
            this.exited = true
            log('pty exit', { id, exitCode, signal })
            this.emit('exit', { exitCode, signal })
            // node-pty fires 'exit' after the data stream has been drained
            setTimeout(() => {
                this.closed = true
                this.emit('close')
            }, 10)
        })
    }

    emit (event, payload) {
        // NB: do not use `id` here - it would collide with the RPC request id in the bridge
        this.broadcast({ event: `pty.${event}`, sessionId: this.id, ...(payload || {}) })
    }

    push (data) {
        this.buffers.push(data)
        this.scheduleFlush()
    }

    scheduleFlush () {
        if (this.flushScheduled) { return }
        this.flushScheduled = true
        setImmediate(() => {
            this.flushScheduled = false
            this.flush()
        })
    }

    start () {
        log('pty start', { id: this.id, buffered: this.buffers.length })
        this.started = true
        this.scheduleFlush()
    }

    flush () {
        if (this.exited) { return }
        if (!this.started) { return }
        if (this.buffers.length === 0) { return }
        if (this.delta > this.maxDelta) {
            if (!this.flowPaused) {
                try { this.pty.pause() } catch (_) {}
                this.flowPaused = true
            }
            return
        }
        const parts = []
        let total = 0
        while (this.buffers.length && total < this.maxChunk) {
            const b = this.buffers.shift()
            parts.push(b)
            total += b.length
        }
        let toSend = Buffer.concat(parts)
        if (toSend.length > this.maxChunk) {
            this.buffers.unshift(toSend.subarray(this.maxChunk))
            toSend = toSend.subarray(0, this.maxChunk)
        }
        this.delta += toSend.length
        log('pty data', { id: this.id, bytes: toSend.length, str: JSON.stringify(toSend.toString('utf8').slice(0, 80)) })
        this.emit('data', { data: toSend.toString('base64') })
    }

    ack (length) {
        this.delta -= (length || 0)
        if (this.delta < 0) { this.delta = 0 }
        if (this.flowPaused && this.delta <= this.maxDelta) {
            this.flowPaused = false
            try { this.pty.resume() } catch (_) {}
        }
        this.scheduleFlush()
    }

    resize (columns, rows) {
        try {
            if (columns > 0 && rows > 0) { this.pty.resize(columns, rows) }
        } catch (e) { log('pty resize failed', String(e)) }
    }

    write (buf) {
        log('pty write', { id: this.id, str: JSON.stringify(String(buf).slice(0, 80)) })
        if (this.closed) { return }
        try { this.pty.write(buf) } catch (e) { log('pty write failed', String(e)) }
    }

    kill (signal) {
        try { this.pty.kill(signal) } catch (e) { log('pty kill failed', String(e)) }
    }
}

const ptys = new Map()

/* ------------------------------------------------------------------ */
/* Child-process helpers                                              */
/* ------------------------------------------------------------------ */

function runCapture (file, args, opts) {
    return new Promise(resolve => {
        cp.execFile(file, args, Object.assign({ timeout: 5000, maxBuffer: 16 * 1024 * 1024 }, opts || {}), (err, stdout, stderr) => {
            resolve({ err: err ? String(err.message || err) : null, stdout: String(stdout || ''), stderr: String(stderr || '') })
        })
    })
}

async function listChildProcesses (pid) {
    if (!pid) { return [] }
    if (process.platform === 'linux') {
        const r = await runCapture('ps', ['--ppid', String(pid), '-o', 'pid=,ppid=,comm='])
        if (r.err) { return [] }
        return r.stdout.split('\n').map(l => l.trim()).filter(Boolean).map(l => {
            const m = l.match(/^(\d+)\s+(\d+)\s+(.*)$/)
            return m ? { pid: Number(m[1]), ppid: Number(m[2]), command: m[3].trim() } : null
        }).filter(Boolean)
    }
    if (process.platform === 'darwin') {
        const r = await runCapture('ps', ['-ax', '-o', 'pid=,ppid=,comm='])
        if (r.err) { return [] }
        return r.stdout.split('\n').map(l => l.trim()).filter(Boolean).map(l => {
            const m = l.match(/^(\d+)\s+(\d+)\s+(.*)$/)
            return m ? { pid: Number(m[1]), ppid: Number(m[2]), command: path.basename(m[3].trim()) } : null
        }).filter(x => x && x.ppid === pid)
    }
    if (process.platform === 'win32') {
        const r = await runCapture('powershell.exe', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process -Filter "ParentProcessId=${Number(pid)}" | Select-Object ProcessId,ParentProcessId,Name | ConvertTo-Json -Compress`])
        if (r.err || !r.stdout.trim()) { return [] }
        try {
            const parsed = JSON.parse(r.stdout)
            const arr = Array.isArray(parsed) ? parsed : [parsed]
            return arr.map(p => ({ pid: Number(p.ProcessId), ppid: Number(p.ParentProcessId), command: String(p.Name || '') }))
        } catch (_) { return [] }
    }
    return []
}

async function getWorkingDirectoryFromPID (pid) {
    if (!pid) { return null }
    if (process.platform === 'linux') {
        try { return fs.readlinkSync(`/proc/${pid}/cwd`) } catch (_) { return null }
    }
    if (process.platform === 'darwin') {
        const r = await runCapture('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'])
        const line = r.stdout.split('\n').find(l => l.startsWith('n'))
        return line ? line.substring(1) : null
    }
    return null
}

/* ------------------------------------------------------------------ */
/* Shells                                                             */
/* ------------------------------------------------------------------ */

function slugify (s) {
    return String(s).toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
}

async function listShells () {
    const out = []
    if (process.platform === 'linux') {
        // LinuxDefaultShellProvider
        let userShell = null
        try {
            const userName = process.env.LOGNAME || process.env.USER || os.userInfo().username
            const line = fs.readFileSync('/etc/passwd', 'utf8').split('\n').find(x => x.startsWith(`${userName}:`) || x.startsWith(`${process.env.USER}:`))
            if (line) { userShell = line.split(':')[6] }
        } catch (_) {}
        if (!userShell) {
            out.push({ id: 'default', name: 'User default', command: '/bin/sh', env: {}, shellType: 'unix', args: ['--login'], hidden: true })
        } else {
            out.push({ id: 'default', name: 'User default', command: userShell, args: ['--login'], hidden: true, env: {}, shellType: 'unix' })
        }
        // POSIXShellsProvider
        let shellListPath = '/etc/shells'
        try { fs.statSync(shellListPath) } catch (_) { shellListPath = '/usr/share/defaults/etc/shells' }
        try {
            const shells = fs.readFileSync(shellListPath, 'utf8').split('\n').map(x => x.trim()).filter(x => x && !x.startsWith('#'))
            for (const s of shells) {
                out.push({ id: slugify(s), name: s.split('/').pop(), icon: 'fas fa-terminal', command: s, args: ['-l'], env: {}, shellType: 'unix' })
            }
        } catch (_) {}
    } else if (process.platform === 'darwin') {
        let def = process.env.SHELL || '/bin/zsh'
        try {
            const r = cp.execFileSync('dscl', ['.', '-read', `/Users/${os.userInfo().username}`, 'UserShell'], { encoding: 'utf8' })
            const m = r.match(/UserShell:\s*(.+)/)
            if (m) { def = m[1].trim() }
        } catch (_) {}
        out.push({ id: 'default', name: 'OS default', command: def, args: ['--login'], hidden: true, env: {}, shellType: 'unix' })
        for (const s of ['/bin/zsh', '/bin/bash', '/bin/sh', '/opt/homebrew/bin/fish', '/usr/local/bin/fish']) {
            try { fs.statSync(s) } catch (_) { continue }
            out.push({ id: slugify(s), name: s.split('/').pop(), icon: 'fas fa-terminal', command: s, args: ['-l'], env: {}, shellType: 'unix' })
        }
    } else if (process.platform === 'win32') {
        out.push({ id: 'default', name: 'Windows PowerShell', command: 'powershell.exe', args: [], env: {}, shellType: 'powershell' })
        const comspec = process.env.ComSpec || 'cmd.exe'
        out.push({ id: 'cmd', name: 'Command Prompt', command: comspec, args: [], env: {}, shellType: 'cmd' })
        try {
            const pwsh = cp.execFileSync('where', ['pwsh.exe'], { encoding: 'utf8' }).split('\n')[0].trim()
            if (pwsh) { out.push({ id: 'pwsh', name: 'PowerShell Core', command: pwsh, args: [], env: {}, icon: 'fas fa-terminal', shellType: 'powershell' }) }
        } catch (_) {}
    }
    return out
}

/* ------------------------------------------------------------------ */
/* Fonts                                                              */
/* ------------------------------------------------------------------ */

let cachedFonts = null
async function listFonts () {
    if (cachedFonts) { return cachedFonts }
    let fonts = []
    try {
        if (process.platform === 'linux') {
            const r = await runCapture('fc-list', [':', 'family'])
            if (!r.err) {
                const set = new Set()
                for (const line of r.stdout.split('\n')) {
                    for (const part of line.split(',')) {
                        const f = part.trim()
                        if (f) { set.add(f) }
                    }
                }
                fonts = [...set]
            }
        } else if (process.platform === 'darwin') {
            const r = await runCapture('system_profiler', ['SPFontsDataType', '-json'], { timeout: 20000 })
            try {
                const data = JSON.parse(r.stdout)
                const set = new Set()
                const walk = (o) => {
                    if (Array.isArray(o)) { o.forEach(walk) } else if (o && typeof o === 'object') {
                        for (const k of ['_name', 'family', 'full_name']) {
                            if (typeof o[k] === 'string' && o[k]) { set.add(o[k]) }
                        }
                        Object.values(o).forEach(walk)
                    }
                }
                walk(data)
                fonts = [...set]
            } catch (_) { fonts = [] }
        } else if (process.platform === 'win32') {
            const r = await runCapture('powershell.exe', ['-NoProfile', '-Command', 'Add-Type -AssemblyName System.Drawing; (New-Object System.Drawing.Text.InstalledFontCollection).Families | ForEach-Object { $_.Name }'], { timeout: 20000 })
            if (!r.err) { fonts = r.stdout.split(/\r?\n/).map(x => x.trim()).filter(Boolean) }
        }
    } catch (e) { log('listFonts failed', String(e)) }
    fonts.sort((a, b) => a.localeCompare(b))
    cachedFonts = fonts
    return fonts
}

/* ------------------------------------------------------------------ */
/* RPC                                                                */
/* ------------------------------------------------------------------ */

function statToPlain (st) {
    return {
        size: st.size,
        mode: st.mode,
        isDirectory: st.isDirectory(),
        isFile: st.isFile(),
        isSymbolicLink: st.isSymbolicLink(),
        mtimeMs: st.mtimeMs,
        mtime: st.mtime.toISOString(),
        birthtimeMs: st.birthtimeMs,
    }
}

function openWithSystem (target) {
    const plat = process.platform
    let cmd, args
    if (plat === 'darwin') { cmd = 'open'; args = [target] } else if (plat === 'win32') { cmd = 'cmd'; args = ['/c', 'start', '', target] } else { cmd = 'xdg-open'; args = [target] }
    const child = cp.spawn(cmd, args, { detached: true, stdio: 'ignore' })
    child.on('error', e => log('openWithSystem failed', String(e)))
    child.unref()
}


async function nativeDialog (mode, opts) {
    const props = opts.properties || []
    const wantDir = props.includes('openDirectory')
    const title = String(opts.title || opts.message || (mode === 'save' ? 'Save' : 'Open')).replace(/"/g, '\\"')
    if (process.platform === 'darwin') {
        if (mode === 'open') {
            const r = await runCapture('osascript', ['-e', `POSIX path of (choose ${wantDir ? 'folder' : 'file'} with prompt "${title}")`])
            if (r.err || !r.stdout.trim()) { return { canceled: true, filePaths: [] } }
            return { canceled: false, filePaths: [r.stdout.trim()] }
        }
        if (mode === 'save') {
            const name = String(opts.defaultPath || 'file').replace(/"/g, '\\"')
            const r = await runCapture('osascript', ['-e', `POSIX path of (choose file name with name "${path.basename(name)}" default location (path to documents folder))`])
            if (r.err || !r.stdout.trim()) { return { canceled: true } }
            return { canceled: false, filePath: r.stdout.trim() }
        }
    }
    if (process.platform === 'linux') {
        for (const [cmd, buildArgs] of [
            ['zenity', (m) => {
                const a = ['--file-selection']
                if (m === 'save') { a.push('--save') }
                if (m === 'open' && wantDir) { a.push('--directory') }
                a.push('--title', String(opts.title || (m === 'save' ? 'Save' : 'Open')))
                if (opts.defaultPath) { a.push(`--filename=${opts.defaultPath}`) }
                return a
            }],
            ['kdialog', (m) => m === 'save' ? ['--getsavefilename', opts.defaultPath || '.'] : (wantDir ? ['--getexistingdirectory', '.'] : ['--getopenfilename', '.'])],
        ]) {
            try { cp.execFileSync('which', [cmd], { stdio: 'ignore' }) } catch (_) { continue }
            const r = await runCapture(cmd, buildArgs(mode))
            if (r.err || !r.stdout.trim()) { return mode === 'save' ? { canceled: true } : { canceled: true, filePaths: [] } }
            return mode === 'save' ? { canceled: false, filePath: r.stdout.trim() } : { canceled: false, filePaths: [r.stdout.trim()] }
        }
        return mode === 'save' ? { canceled: true } : { canceled: true, filePaths: [] }
    }
    return mode === 'save' ? { canceled: true } : { canceled: true, filePaths: [] }
}


/* ---------------- TCP sockets / listeners relay (net shim) ---------------- */
let netSeq = 0
const netServers = new Map()
const netSockets = new Map()

function attachRelaySocket (sock, id) {
    netSockets.set(id, sock)
    sock.on('data', buf => broadcast({ event: 'net.data', socketId: id, data: buf.toString('base64') }))
    sock.on('end', () => broadcast({ event: 'net.end', socketId: id }))
    sock.on('close', () => { netSockets.delete(id); broadcast({ event: 'net.close', socketId: id }) })
    sock.on('error', err => broadcast({ event: 'net.error', socketId: id, message: String(err && err.message || err) }))
    sock.on('connect', () => broadcast({ event: 'net.connected', socketId: id }))
    return sock
}

const netRpcHandlers = {
    'net.listen': async ({ host, port }) => {
        const server = net.createServer()
        const serverId = 'srv' + (++netSeq)
        netServers.set(serverId, server)
        server.on('connection', sock => {
            const socketId = 'sock' + (++netSeq)
            attachRelaySocket(sock, socketId)
            broadcast({
                event: 'net.connection',
                serverId,
                socketId,
                remoteAddress: sock.remoteAddress || null,
                remotePort: sock.remotePort || null,
            })
        })
        server.on('error', err => broadcast({ event: 'net.serverError', serverId, message: String(err && err.message || err) }))
        return await new Promise((resolve, reject) => {
            server.once('error', reject)
            server.listen(port, host || '127.0.0.1', () => {
                server.removeListener('error', reject)
                const a = server.address() || {}
                resolve({ serverId, address: a.address, port: a.port })
            })
        })
    },
    'net.serverClose': async ({ serverId }) => {
        const s = netServers.get(serverId)
        if (s) { netServers.delete(serverId); try { s.close() } catch (_) {} }
        return true
    },
    'net.connect': async ({ host, port }) => {
        const socketId = 'sock' + (++netSeq)
        const sock = attachRelaySocket(new net.Socket(), socketId)
        sock.connect(port, host || '127.0.0.1')
        return { socketId }
    },
    'net.write': async ({ socketId, data }) => {
        const s = netSockets.get(socketId)
        if (!s || s.destroyed) { return false }
        return s.write(Buffer.from(data || '', 'base64'))
    },
    'net.end': async ({ socketId }) => {
        const s = netSockets.get(socketId)
        if (s && !s.destroyed) { s.end() }
        return true
    },
    'net.destroy': async ({ socketId }) => {
        const s = netSockets.get(socketId)
        if (s) { s.destroy() }
        return true
    },
    'net.pause': async ({ socketId }) => { const s = netSockets.get(socketId); if (s) { s.pause() } return true },
    'net.resume': async ({ socketId }) => { const s = netSockets.get(socketId); if (s) { s.resume() } return true },
}

const handlers = {
    ...netRpcHandlers,
    'system.info': async () => ({
        platform: process.platform,
        arch: process.arch,
        release: os.release(),
        type: os.type(),
        homedir: os.homedir(),
        tmpdir: os.tmpdir(),
        username: (() => { try { return os.userInfo().username } catch (_) { return process.env.USER || process.env.USERNAME || '' } })(),
        hostname: os.hostname(),
        env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('TABBY_SIDECAR') && k !== 'ELECTRON_RUN_AS_NODE')),
        cwd: process.cwd(),
        configDir: CONFIG_DIR,
        configPath: CONFIG_PATH,
        executable: process.execPath,
        appVersion: APP_VERSION,
        pid: process.pid,
    }),

    'config.load': async () => {
        migrateConfig()
        try { return fs.readFileSync(CONFIG_PATH, 'utf8') } catch (_) { return '' }
    },

    'config.save': async ({ content }) => {
        ensureConfigDir()
        const tmp = `${CONFIG_PATH}.tmp-${process.pid}`
        await fsp.writeFile(tmp, content, { encoding: 'utf8' })
        await fsp.rename(tmp, CONFIG_PATH)
        await fsp.writeFile(CONFIG_PATH + '.backup', content, { encoding: 'utf8' })
        return true
    },

    'config.path': async () => CONFIG_PATH,

    'pty.spawn': async ({ command, args, options }) => {
        const id = crypto.randomUUID()
        try {
            const s = new PtySession(id, broadcast, command, args, options)
            ptys.set(id, s)
            return { id, pid: s.pid }
        } catch (error) {
            const cwd = options && options.cwd
            throw new Error(cwd ? `${error.message} (working directory: ${cwd})` : String(error.message || error))
        }
    },

    'pty.exists': async ({ id }) => {
        const p = ptys.get(id)
        return Boolean(p && !p.exited)
    },

    'pty.getPid': async ({ id }) => ptys.get(id)?.pid ?? null,

    'pty.resize': async ({ id, columns, rows }) => { ptys.get(id)?.resize(columns, rows); return true },

    'pty.write': async ({ id, data }) => { ptys.get(id)?.write(Buffer.from(data, 'base64')); return true },

    'pty.kill': async ({ id, signal }) => { ptys.get(id)?.kill(signal); return true },

    'pty.ackData': async ({ id, length }) => { ptys.get(id)?.ack(length); return true },
    'pty.start': async ({ id }) => { ptys.get(id)?.start(); return true },

    'pty.childProcesses': async ({ id }) => listChildProcesses(ptys.get(id)?.pid ?? null),

    'pty.cwd': async ({ id }) => getWorkingDirectoryFromPID(ptys.get(id)?.pid ?? null),

    'shells.list': listShells,

    'fonts.list': listFonts,

    'app.openExternal': async ({ url }) => { openWithSystem(url); return true },

    'app.showItemInFolder': async ({ path: p }) => {
        if (process.platform === 'darwin') { cp.spawn('open', ['-R', p], { detached: true, stdio: 'ignore' }).unref() } else if (process.platform === 'win32') { cp.spawn('explorer', [`/select,${p}`], { detached: true, stdio: 'ignore' }).unref() } else { openWithSystem(path.dirname(p)) }
        return true
    },

    'app.openPath': async ({ path: p }) => { openWithSystem(p); return true },

    'app.exec': async ({ app, argv }) => {
        await new Promise((resolve, reject) => {
            cp.execFile(app, argv || [], (err) => err ? reject(new Error(String(err.message || err))) : resolve())
        })
        return true
    },

    'fs.readFile': async ({ path: p, encoding }) => {
        if (encoding === 'utf8') { return fsp.readFile(p, 'utf8') }
        return (await fsp.readFile(p)).toString('base64')
    },
    'fs.writeFile': async ({ path: p, data, encoding }) => {
        if (encoding === 'base64') { await fsp.writeFile(p, Buffer.from(data, 'base64')) } else { await fsp.writeFile(p, data, 'utf8') }
        return true
    },
    'fs.stat': async ({ path: p }) => statToPlain(await fsp.stat(p)),
    'fs.lstat': async ({ path: p }) => statToPlain(await fsp.lstat(p)),
    'fs.readdir': async ({ path: p, withFileTypes }) => {
        if (withFileTypes) {
            const entries = await fsp.readdir(p, { withFileTypes: true })
            return entries.map(e => ({ name: e.name, isDirectory: e.isDirectory(), isFile: e.isFile(), isSymbolicLink: e.isSymbolicLink() }))
        }
        return fsp.readdir(p)
    },
    'fs.realpath': async ({ path: p }) => fsp.realpath(p),
    'fs.mkdir': async ({ path: p, recursive }) => { await fsp.mkdir(p, { recursive: !!recursive }); return true },
    'fs.unlink': async ({ path: p }) => { await fsp.unlink(p); return true },
    'fs.rename': async ({ oldPath, newPath }) => { await fsp.rename(oldPath, newPath); return true },
    'fs.exists': async ({ path: p }) => fs.existsSync(p),
    'fs.existsSync': async ({ path: p }) => fs.existsSync(p),
    'fs.statSync': async ({ path: p }) => statToPlain(fs.statSync(p)),
    'path.resolve': async ({ parts }) => path.resolve(...(parts || [])),
    'os.homedir': async () => os.homedir(),
    'os.tmpdir': async () => os.tmpdir(),

    'process.kill': async ({ pid, signal }) => {
        process.kill(pid, signal === undefined ? 0 : signal)
        return true
    },

    'process.env': async () => process.env,

    'app.execFile': async ({ file, args, options }) => {
        const opts = Object.assign({ timeout: 15000, maxBuffer: 64 * 1024 * 1024 }, options || {})
        if (opts.cwd === undefined) { delete opts.cwd }
        try {
            const r = await runCapture(file, args || [], opts)
            return { error: r.err, code: r.err ? 1 : 0, stdout: r.stdout, stderr: r.stderr }
        } catch (e) {
            return { error: String(e && e.message || e), code: 1, stdout: '', stderr: '' }
        }
    },

    'app.execShell': async ({ command, options }) => {
        return await new Promise(resolve => {
            cp.exec(command, Object.assign({ timeout: 15000, maxBuffer: 64 * 1024 * 1024 }, options || {}), (err, stdout, stderr) => {
                resolve({ error: err ? String(err.message || err) : null, code: err ? (err.code || 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || '') })
            })
        })
    },

    'app.relaunch': async () => {
        setTimeout(() => {
            try { cp.spawn(process.execPath, process.argv.slice(1), { detached: true, stdio: 'ignore' }).unref() } catch (e) { log('relaunch failed', String(e)) }
            process.exit(0)
        }, 200)
        return true
    },

    'promiseIpc.get-default-mac-shell': async () => {
        try {
            const r = cp.execFileSync('dscl', ['.', '-read', `/Users/${os.userInfo().username}`, 'UserShell'], { encoding: 'utf8' })
            const m = r.match(/UserShell:\s*(.+)/)
            if (m) { return m[1].trim() }
        } catch (_) {}
        return process.env.SHELL || '/bin/zsh'
    },

    'clipboard.read': async () => {
        try {
            if (process.platform === 'darwin') { return cp.execFileSync('pbpaste', { encoding: 'utf8' }) }
            if (process.platform === 'win32') { return cp.execFileSync('powershell.exe', ['-NoProfile', '-Command', 'Get-Clipboard -Raw'], { encoding: 'utf8' }).replace(/\r?\n$/, '') }
            for (const [cmd, args] of [['xclip', ['-o', '-selection', 'clipboard']], ['xsel', ['-b', '-o']], ['wl-paste', ['--no-newline']]]) {
                try { return cp.execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) } catch (_) {}
            }
        } catch (_) {}
        return ''
    },

    'clipboard.write': async ({ text }) => {
        try {
            if (process.platform === 'darwin') {
                cp.execFileSync('pbcopy', [], { input: text || '' })
                return true
            }
            if (process.platform === 'win32') {
                cp.execFileSync('powershell.exe', ['-NoProfile', '-Command', 'Set-Clipboard -Value ([Console]::In.ReadToEnd())'], { input: text || '' })
                return true
            }
            for (const [cmd, args] of [['xclip', ['-selection', 'clipboard']], ['xsel', ['-b', '-i']], ['wl-copy', []]]) {
                try { cp.execFileSync(cmd, args, { input: text || '', stdio: ['pipe', 'ignore', 'ignore'] }); return true } catch (_) {}
            }
        } catch (_) {}
        return false
    },

    'dialog.open': async (options) => {
        // Returns Electron-shaped result { canceled, filePaths }
        return await nativeDialog('open', options || {})
    },

    'dialog.save': async (options) => {
        return await nativeDialog('save', options || {})
    },

    'dialog.message': async (options) => {
        return await nativeDialog('message', options || {})
    },
}

let sockets = new Set()

function broadcast (obj) {
    const str = JSON.stringify(obj)
    for (const ws of sockets) {
        if (ws.readyState === 1) {
            try { ws.send(str) } catch (_) {}
        }
    }
}

/* Sidecar -> frontend request/response callbacks (e.g. SSH host key checks). */
const pendingClientCalls = new Map()
let clientCallSeq = 0
function callClient (type, payload) {
    const cbId = 'cb' + (++clientCallSeq)
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            if (pendingClientCalls.delete(cbId)) { reject(new Error(`Frontend callback timeout: ${type}`)) }
        }, 120000)
        pendingClientCalls.set(cbId, { resolve, reject, timer })
        broadcast({ event: 'russh.cb', cbId, type, ...(payload || {}) })
    })
}
function resolveClientCall (cbId, result, error) {
    const p = pendingClientCalls.get(cbId)
    if (!p) { return }
    pendingClientCalls.delete(cbId)
    clearTimeout(p.timer)
    if (error) { p.reject(new Error(String(error))) } else { p.resolve(result) }
}

async function dispatch (method, params) {
    const h = handlers[method]
    if (!h) { throw new Error(`Unknown method: ${method}`) }
    return await h(params || {})
}

const server = http.createServer((req, res) => {
    // The webview runs on a custom scheme origin (tauri://localhost), so every
    // request to 127.0.0.1 is cross-origin and needs CORS headers + preflight.
    res.setHeader('access-control-allow-origin', '*')
    res.setHeader('access-control-allow-headers', 'content-type, x-tabby-token')
    res.setHeader('access-control-allow-methods', 'POST, GET, OPTIONS')
    res.setHeader('access-control-allow-private-network', 'true')
    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return }
    // health check
    if (req.method === 'GET' && req.url === '/health') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: true, version: APP_VERSION }))
        return
    }
    if (req.method === 'POST' && req.url === '/rpc-sync') {
        if (req.headers['x-tabby-token'] !== TOKEN) {
            res.writeHead(403); res.end('forbidden'); return
        }
        let body = ''
        req.on('data', c => { body += c })
        req.on('end', async () => {
            let out
            try {
                const { method, params } = JSON.parse(body || '{}')
                out = { result: await dispatch(method, params) }
            } catch (e) {
                out = { error: String(e && e.message || e) }
            }
            try {
                res.writeHead(200, { 'content-type': 'application/json' })
                res.end(JSON.stringify(out))
            } catch (_) {}
        })
        return
    }
    res.writeHead(404); res.end()
})

const wss = new WebSocketServer({ noServer: true })
server.on('upgrade', (req, socket, head) => {
    let url
    try { url = new URL(req.url, 'http://127.0.0.1') } catch (_) { socket.destroy(); return }
    if (url.pathname !== '/ws' || url.searchParams.get('token') !== TOKEN) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n'); socket.destroy(); return
    }
    wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req))
})

wss.on('connection', ws => {
    sockets.add(ws)
    const dropSocket = () => {
        sockets.delete(ws)
        // If the host window (Tauri app) dies abruptly, its WebSocket closes.
        // Exit shortly afterwards instead of lingering as an orphan process.
        if (sockets.size === 0) {
            const timer = setTimeout(() => {
                if (sockets.size === 0) { process.exit(0) }
            }, 1500)
            if (timer.unref) { timer.unref() }
        }
    }
    ws.on('close', dropSocket)
    ws.on('error', dropSocket)
    ws.on('message', async raw => {
        let msg
        try { msg = JSON.parse(String(raw)) } catch (_) { return }
        if (msg.cbReply) {
            resolveClientCall(msg.cbId, msg.result, msg.error)
            return
        }
        if (msg.method === 'russh.cbReply') {
            const p = msg.params || {}
            resolveClientCall(p.cbId, p.result, p.error)
            ws.send(JSON.stringify({ id: msg.id, result: null }))
            return
        }
        if (msg.method === 'ping') {
            ws.send(JSON.stringify({ id: msg.id, result: 'pong' }))
            return
        }
        try {
            const result = await dispatch(msg.method, msg.params)
            ws.send(JSON.stringify({ id: msg.id, result }))
        } catch (e) {
            ws.send(JSON.stringify({ id: msg.id, error: String(e && e.message || e) }))
        }
    })
})

require('./russh').install(handlers, { broadcast, callClient }, log)

server.listen(Number(process.env.TABBY_SIDECAR_PORT || 0), '127.0.0.1', () => {
    const port = server.address().port
    log('sidecar listening', { port, configDir: CONFIG_DIR })
    // Machine-readable handshake line consumed by the Tauri host.
    process.stdout.write(`TABBY_SIDECAR_READY ${JSON.stringify({ port, token: TOKEN, pid: process.pid })}\n`)
})

process.on('SIGTERM', () => {
    for (const p of ptys.values()) { try { p.kill() } catch (_) {} }
    process.exit(0)
})