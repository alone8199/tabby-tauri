/*
 * Browser-side `net` shim. TCP sockets and listeners live in the Node sidecar
 * and are relayed over the WebSocket bridge. This is what makes SSH local /
 * remote / dynamic (SOCKS) port forwarding work without Node in the WebView.
 */
import { EventEmitter } from 'events'
import { Buffer } from 'buffer'
import { onEvent, rpc } from '../bridge'

function toB64 (data: any): string {
    if (typeof data === 'string') { return Buffer.from(data, 'utf8').toString('base64') }
    if (Buffer.isBuffer(data)) { return data.toString('base64') }
    if (data instanceof Uint8Array) { return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('base64') }
    if (ArrayBuffer.isView(data)) { return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('base64') }
    return Buffer.from(String(data), 'utf8').toString('base64')
}

function fromB64 (b64: string): Buffer { return Buffer.from(b64 || '', 'base64') }

const socketRegistry = new Map<string, Socket>()
const serverRegistry = new Set<any>()
let listenersInstalled = false

function installListeners (): void {
    if (listenersInstalled) { return }
    listenersInstalled = true
    onEvent('net.connection', msg => {
        for (const server of serverRegistry) {
            if (server._id !== msg.serverId) { continue }
            const sock = new Socket()
            sock._attach(msg.socketId, msg)
            server.emit('connection', sock)
        }
    })
    onEvent('net.data', msg => socketRegistry.get(msg.socketId)?._onData(msg.data))
    onEvent('net.end', msg => socketRegistry.get(msg.socketId)?._onRemoteEnd())
    onEvent('net.close', msg => socketRegistry.get(msg.socketId)?._onRemoteClose())
    onEvent('net.error', msg => socketRegistry.get(msg.socketId)?._onError(new Error(msg.message)))
    onEvent('net.connected', msg => socketRegistry.get(msg.socketId)?._onConnected())
    onEvent('net.serverError', msg => {
        for (const server of serverRegistry) {
            if (server._id === msg.serverId) { server.emit('error', new Error(msg.message)) }
        }
    })
}

export class Socket extends EventEmitter {
    remoteAddress: string|null = null
    remotePort: number|null = null
    localAddress = '127.0.0.1'
    localPort = 0
    writable = true
    writableEnded = false
    writableFinished = false
    destroyed = false
    connecting = false
    allowHalfOpen = true
    bytesRead = 0
    bytesWritten = 0
    _id: string|null = null
    _paused = false
    _pendingData: Buffer[] = []
    _pendingOps: Array<[string, any]> = []
    _closed = false

    constructor (_opts?: any) {
        super()
        installListeners()
    }

    _attach (id: string, info?: any): void {
        this._id = id
        if (info) {
            this.remoteAddress = info.remoteAddress ?? null
            this.remotePort = info.remotePort ?? null
        }
        socketRegistry.set(id, this)
        const ops = this._pendingOps
        this._pendingOps = []
        for (const [method, params] of ops) {
            rpc(method, { socketId: id, ...params }).catch(() => {})
        }
    }

    _send (method: string, params: any = {}, wait = false): Promise<any> {
        if (this._id) {
            return rpc(method, { socketId: this._id, ...params }).catch(() => null)
        }
        this._pendingOps.push([method, params])
        return Promise.resolve(null)
    }

    connect (port: number, host?: any, cb?: () => void): this {
        if (typeof host === 'function') {
            cb = host
            host = '127.0.0.1'
        }
        if (this._id) { return this }
        this.connecting = true
        if (cb) { this.once('connect', cb) }
        rpc('net.connect', { host: host || '127.0.0.1', port: Number(port) }).then((res: any) => {
            this._attach(res.socketId)
        }).catch(err => this._onError(err))
        return this
    }

    _onConnected (): void {
        this.connecting = false
        this.emit('connect')
    }

    _onData (b64: string): void {
        const buf = fromB64(b64)
        this.bytesRead += buf.length
        if (this._paused) {
            this._pendingData.push(buf)
            return
        }
        this.emit('data', buf)
    }

    _flushData (): void {
        const chunks = this._pendingData
        this._pendingData = []
        for (const c of chunks) {
            this.emit('data', c)
        }
    }

    _onRemoteEnd (): void {
        this.emit('end')
    }

    _onRemoteClose (): void {
        if (this._id) { socketRegistry.delete(this._id) }
        this.writable = false
        this.writableFinished = true
        if (!this._closed) {
            this._closed = true
            this.destroyed = true
            this.emit('close', false)
        }
    }

    _onError (err: Error): void {
        if (this.listenerCount('error') > 0) { this.emit('error', err) }
    }

    write (data: any, encodingOrCb?: any, cb?: any): boolean {
        if (typeof encodingOrCb === 'function') {
            cb = encodingOrCb
        }
        if (this.writableEnded || this.destroyed) {
            const e: any = new Error('write after end')
            if (cb) { cb(e) }
            return false
        }
        const b64 = toB64(data)
        this.bytesWritten += Buffer.from(b64, 'base64').length
        if (this._id) {
            rpc('net.write', { socketId: this._id, data: b64 }).then(() => cb?.()).catch(e => cb?.(e))
        } else {
            this._pendingOps.push(['net.write', { data: b64 }])
            if (cb) { cb() }
        }
        return true
    }

    end (data?: any, encodingOrCb?: any, cb?: any): this {
        let callback: any = cb
        if (typeof encodingOrCb === 'function') { callback = encodingOrCb }
        if (typeof data === 'function') { callback = data; data = undefined }
        if (data !== undefined && data !== null && !this.writableEnded) { this.write(data) }
        if (this.writableEnded) { if (callback) { callback() } ; return this }
        this.writableEnded = true
        this._send('net.end').then(() => {
            this.writable = false
            this.writableFinished = true
            this.emit('finish')
            callback?.()
        })
        return this
    }

    destroy (err?: Error): this {
        if (this.destroyed) { return this }
        this.destroyed = true
        this.writable = false
        this.writableEnded = true
        this.writableFinished = true
        if (this._id) { rpc('net.destroy', { socketId: this._id }).catch(() => {}) }
        if (err) { this._onError(err) }
        if (!this._closed) {
            this._closed = true
            this.emit('close', Boolean(err))
        }
        this._send('net.destroy')
        return this
    }

    pause (): this {
        if (!this._paused) {
            this._paused = true
            this._send('net.pause')
        }
        return this
    }

    resume (): this {
        if (this._paused) {
            this._paused = false
            this._send('net.resume')
            this._flushData()
        }
        return this
    }

    setNoDelay (_noDelay?: boolean): this { return this }
    setKeepAlive (_enable?: boolean, _initialDelay?: number): this { return this }
    setTimeout (_timeout?: number, _cb?: () => void): this { return this }
    ref (): this { return this }
    unref (): this { return this }
    address (): any { return { address: this.localAddress, family: 'IPv4', port: this.localPort } }
    pipe (dest: any, opts?: any): any {
        const onData = (chunk: any) => { if (dest.writable === false) { this.pause() } else { dest.write(chunk) } }
        this.on('data', onData)
        if (dest.on) {
            dest.on('drain', () => this.resume())
            dest.on('close', () => this.destroy())
            dest.on('error', () => this.destroy())
        }
        if (opts && opts.end === false) { return dest }
        this.on('end', () => dest.end?.())
        return dest
    }
    static isIP (s: any): number { return isIP(s) }
}

export function isIP (s: any): number {
    const str = String(s || '')
    if (/^(\d{1,3}\.){3}\d{1,3}$/.test(str)) { return 4 }
    if (str.includes(':')) { return 6 }
    return 0
}

export function isIPv4 (s: any): boolean { return isIP(s) === 4 }
export function isIPv6 (s: any): boolean { return isIP(s) === 6 }

export function createServer (listener?: any): any {
    installListeners()
    const server: any = new EventEmitter()
    server._id = null
    server._connections = 0
    server.listening = false
    server.maxConnections = undefined
    if (listener) { server.on('connection', listener) }

    server.listen = (...args: any[]): any => {
        let port: any = args[0]
        let host = '127.0.0.1'
        let cb: any
        for (const a of args.slice(1)) {
            if (typeof a === 'string') { host = a } else if (typeof a === 'function') { cb = a }
        }
        if (port && typeof port === 'object') {
            host = port.host || host
            port = port.port
        }
        if (cb) { server.once('listening', cb) }
        rpc('net.listen', { host, port: Number(port) }).then((res: any) => {
            server._id = res.serverId
            server._addr = { address: res.address, family: 'IPv4', port: res.port }
            server.listening = true
            serverRegistry.add(server)
            server.emit('listening')
        }).catch((e: any) => server.emit('error', e))
        return server
    }
    server.address = (): any => server._addr || null
    server.close = (cb?: any): any => {
        if (server._id) { rpc('net.serverClose', { serverId: server._id }).catch(() => {}) }
        serverRegistry.delete(server)
        server.listening = false
        if (cb) { cb() }
        server.emit('close')
        return server
    }
    server.ref = (): any => server
    server.unref = (): any => server
    server.getConnections = (cb: any): void => { cb?.(null, 0) }
    return server
}

export function connect (...args: any[]): Socket {
    const s = new Socket()
    ;(s.connect as any)(...args)
    return s
}

export const createConnection = connect

export default { Socket, createServer, connect, createConnection, isIP, isIPv4, isIPv6 }
