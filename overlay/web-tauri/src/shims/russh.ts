/*
 * Browser-side replacement for the native `russh` module.
 *
 * The original tabby-ssh plugin drives the N-API `russh` addon straight from
 * the renderer. In the Tauri build the native addon lives in the Node sidecar;
 * this module re-creates the exact public API of `russh` (same class names,
 * same shapes, rxjs observables) on top of the object-handle RPC protocol
 * implemented in sidecar/src/russh.js.
 */
import { AsyncSubject, Observable, Subject, map, share, startWith, filter } from 'rxjs'
import { b64ToBytes, bytesToB64, onEvent, rpc } from '../bridge'
import { createHash } from 'crypto'

/* ------------------------------------------------------------------ */
/* Static capability lists (must match sidecar/vendor/russh native)   */
/* ------------------------------------------------------------------ */

const CIPHERS = ['clear', 'none', 'aes128-ctr', 'aes192-ctr', 'aes256-ctr', 'aes128-gcm@openssh.com', 'aes256-gcm@openssh.com', 'aes128-cbc', 'aes192-cbc', 'aes256-cbc', 'chacha20-poly1305@openssh.com']
const KEX = ['mlkem768x25519-sha256', 'curve25519-sha256', 'curve25519-sha256@libssh.org', 'diffie-hellman-group-exchange-sha1', 'diffie-hellman-group-exchange-sha256', 'diffie-hellman-group1-sha1', 'diffie-hellman-group14-sha1', 'diffie-hellman-group14-sha256', 'diffie-hellman-group15-sha512', 'diffie-hellman-group16-sha512', 'diffie-hellman-group17-sha512', 'diffie-hellman-group18-sha512', 'ecdh-sha2-nistp256', 'ecdh-sha2-nistp384', 'ecdh-sha2-nistp521', 'none']
const MACS = ['none', 'hmac-sha1', 'hmac-sha2-256', 'hmac-sha2-512', 'hmac-sha1-etm@openssh.com', 'hmac-sha2-256-etm@openssh.com', 'hmac-sha2-512-etm@openssh.com']
const COMPRESSION = ['none', 'zlib', 'zlib@openssh.com']
const KEY_TYPES = ['ssh-dss', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp384', 'ecdsa-sha2-nistp521', 'ssh-ed25519', 'ssh-rsa', 'rsa-sha2-256', 'rsa-sha2-512', 'sk-ecdsa-sha2-nistp256@openssh.com', 'sk-ssh-ed25519@openssh.com']

export const getSupportedCiphers = (): string[] => [...CIPHERS]
export const getSupportedKexAlgorithms = (): string[] => [...KEX]
export const getSupportedMACs = (): string[] => [...MACS]
export const getSupportedCompressionAlgorithms = (): string[] => [...COMPRESSION]
export const getSupportedKeyTypes = (): string[] => [...KEY_TYPES]

export const OPEN_READ = 1
export const OPEN_WRITE = 2
export const OPEN_APPEND = 4
export const OPEN_CREATE = 8
export const OPEN_TRUNCATE = 16

export enum SFTPFileType {
    Directory = 0,
    File = 1,
    Symlink = 2,
    Other = 3,
}

export const HashAlgorithm = { Sha1: 0, Sha256: 1, Sha512: 2 }

/* ------------------------------------------------------------------ */
/* Wire helpers                                                        */
/* ------------------------------------------------------------------ */

function enc (v: any): any {
    if (v === undefined || v === null) { return null }
    if (typeof v !== 'object') { return v }
    if (typeof v.__h === 'string') { return { __h: v.__h } }
    if (v instanceof Uint8Array) { return { __b64: bytesToB64(v) } }
    if (Array.isArray(v)) { return v.map(enc) }
    if (v.__hid) { return { __h: v.__hid } }
    const out: any = {}
    for (const k of Object.keys(v)) {
        if (v[k] !== undefined) { out[k] = enc(v[k]) }
    }
    return out
}

function bytesOf (r: any): Uint8Array {
    if (r && typeof r.__b64 === 'string') { return b64ToBytes(r.__b64) }
    if (r instanceof Uint8Array) { return r }
    return new Uint8Array(0)
}

async function invoke (obj: string, method: string, args: any[] = []): Promise<any> {
    return await rpc('russh.invoke', { obj, method, args: enc(args) })
}

async function staticCall (name: string, args: any[] = []): Promise<any> {
    return await rpc('russh.static', { name, args: enc(args) })
}

/* ------------------------------------------------------------------ */
/* Event relay (client <-> sidecar)                                    */
/* ------------------------------------------------------------------ */

class ChannelSpecificEventBuffer<T> {
    private subject: Subject<T> | null = null
    private buffer: T[] = []
    next (item: T): void {
        if (!this.subject) { this.buffer.push(item) } else { this.subject.next(item) }
    }
    flush (): [T[], Observable<T>] {
        if (!this.subject) { this.subject = new Subject<T>() }
        const out: [T[], Observable<T>] = [this.buffer, this.subject.asObservable()]
        this.buffer = []
        return out
    }
    complete (): void { this.subject?.complete() }
}

class ChannelEventBuffer<T> {
    private buffers = new Map<number, ChannelSpecificEventBuffer<T>>()
    getBuffer (ch: number): ChannelSpecificEventBuffer<T> {
        let b = this.buffers.get(ch)
        if (!b) { b = new ChannelSpecificEventBuffer<T>(); this.buffers.set(ch, b) }
        return b
    }
    next (channel: number, item: T): void { this.getBuffer(channel).next(item) }
    subscribe (channel: number): Observable<T> {
        const buffer = this.getBuffer(channel)
        return new Observable<T>(subscriber => {
            const [data, subject] = buffer.flush()
            const sub = subject.pipe(startWith(...data)).subscribe(subscriber)
            return () => sub.unsubscribe()
        }).pipe(share())
    }
    closeChannel (channel: number): void { this.buffers.delete(channel) }
    complete (): void { for (const b of this.buffers.values()) { b.complete() } }
}

class ClientRelay {
    data$ = new ChannelEventBuffer<Uint8Array>()
    extendedData$ = new ChannelEventBuffer<[number, Uint8Array]>()
    eof$ = new ChannelEventBuffer<void>()
    close$ = new ChannelEventBuffer<void>()
    disconnect$ = new Subject<void>()
    x11ChannelOpen$ = new Subject<[any, string, number]>()
    tcpChannelOpen$ = new Subject<[any, string, number, string, number]>()
    agentChannelOpen$ = new Subject<[any]>()
    banner$ = new AsyncSubject<string>()
    serverKeyCallback: ((key: SshPublicKey) => Promise<boolean>) | null = null

    constructor (public id: string) {
        relays.set(id, this)
    }

    complete (): void {
        this.data$.complete()
        this.extendedData$.complete()
        this.eof$.complete()
        this.close$.complete()
        this.disconnect$.complete()
        this.x11ChannelOpen$.complete()
        this.tcpChannelOpen$.complete()
        this.agentChannelOpen$.complete()
        this.banner$.complete()
    }
}

const relays = new Map<string, ClientRelay>()
const objectEventHandlers = new Map<string, (msg: any) => void>()

onEvent('russh.event', (msg: any) => {
    if (msg.client) {
        const relay = relays.get(msg.client)
        if (!relay) { return }
        switch (msg.type) {
            case 'data': relay.data$.next(msg.channel, b64ToBytes(msg.data)); break
            case 'extendedData': relay.extendedData$.next(msg.channel, [msg.ext, b64ToBytes(msg.data)]); break
            case 'eof': relay.eof$.next(msg.channel); break
            case 'close':
                relay.close$.next(msg.channel)
                relay.data$.closeChannel(msg.channel)
                relay.extendedData$.closeChannel(msg.channel)
                relay.eof$.closeChannel(msg.channel)
                relay.close$.closeChannel(msg.channel)
                break
            case 'disconnect':
                relay.disconnect$.next()
                setTimeout(() => relay.complete())
                break
            case 'x11': relay.x11ChannelOpen$.next([new NewChannel(msg.channel.__h), msg.address, msg.port]); break
            case 'tcp':
                relay.tcpChannelOpen$.next([new NewChannel(msg.channel.__h), msg.connectedAddress, msg.connectedPort, msg.originatorAddress, msg.originatorPort])
                break
            case 'agentChannel': relay.agentChannelOpen$.next([new NewChannel(msg.channel.__h)]); break
            case 'banner': relay.banner$.next(msg.banner); relay.banner$.complete(); break
        }
    } else if (msg.obj) {
        objectEventHandlers.get(msg.obj)?.(msg)
    }
})

onEvent('russh.cb', (msg: any) => {
    if (msg.type === 'serverKey') {
        const relay = relays.get(msg.client)
        const run = async (): Promise<void> => {
            try {
                if (!relay?.serverKeyCallback) { throw new Error('No server key handler') }
                const k = msg.key
                const ok = await relay.serverKeyCallback(new SshPublicKey({ algorithm: k.algorithm, fingerprint: k.fingerprint, base64: k.base64, bytes: b64ToBytes(k.bytes) }))
                await rpc('russh.cbReply', { cbId: msg.cbId, result: Boolean(ok) })
            } catch (e) {
                await rpc('russh.cbReply', { cbId: msg.cbId, error: String((e as any)?.message || e) }).catch(() => {})
            }
        }
        run().catch(() => {})
    }
})

/* ------------------------------------------------------------------ */
/* Public API classes                                                  */
/* ------------------------------------------------------------------ */

export class SshPublicKey {
    private info: { algorithm: string, fingerprint: string, base64: string, bytes: Uint8Array }

    constructor (info: { algorithm: string, fingerprint?: string, base64: string, bytes: Uint8Array }) {
        let fingerprint = info.fingerprint
        if (!fingerprint) {
            const digest = createHash('sha256').update(info.bytes).digest('base64').replace(/=+$/, '')
            fingerprint = `SHA256:${digest}`
        }
        this.info = { algorithm: info.algorithm, fingerprint, base64: info.base64, bytes: info.bytes }
    }

    algorithm (): string { return this.info.algorithm }
    fingerprint (): string { return this.info.fingerprint }
    base64 (): string { return this.info.base64 }
    bytes (): Uint8Array { return this.info.bytes }

    /** Raw OpenSSH form, used when the key must be sent to the sidecar. */
    get raw (): string { return `${this.info.algorithm} ${this.info.base64}` }
}

export class KeyPair {
    constructor (public __hid: string, public algorithm: string) {}

    static async parse (data: string, passphrase?: string): Promise<KeyPair> {
        const r = await staticCall('parseKey', [data, passphrase ?? null])
        return new KeyPair(r.__h, r.algorithm)
    }
}

export class SshTransport {
    constructor (public __hid: string) {}

    static async newSocket (address: string): Promise<SshTransport> {
        const r = await staticCall('transport', ['socket', address])
        return new SshTransport(r.__h)
    }
    static async newCommand (command: string, args: string[]): Promise<SshTransport> {
        const r = await staticCall('transport', ['command', command, args])
        return new SshTransport(r.__h)
    }
    static async newSshChannel (channel: any): Promise<SshTransport> {
        const r = await staticCall('transport', ['channel', { __h: channel?.__h ?? channel?.__hid }])
        return new SshTransport(r.__h)
    }
    static async newSocksProxy (proxyHost: string, proxyPort: number, targetHost: string, targetPort: number): Promise<SshTransport> {
        const r = await staticCall('transport', ['socks', proxyHost, proxyPort, targetHost, targetPort])
        return new SshTransport(r.__h)
    }
    static async newHttpProxy (proxyHost: string, proxyPort: number, targetHost: string, targetPort: number): Promise<SshTransport> {
        const r = await staticCall('transport', ['http', proxyHost, proxyPort, targetHost, targetPort])
        return new SshTransport(r.__h)
    }
}

export class NewChannel {
    private taken = false

    constructor (public __hid: string) {}

    take (): any {
        if (this.taken) { throw new Error('Channel already taken') }
        this.taken = true
        return { __h: this.__hid }
    }
}

export interface PTYSize { columns: number, rows: number, pixWidth: number, pixHeight: number }
export interface X11Options { singleConnection: boolean, authProtocol: string, authCookie: string, screenNumber: number }

export class Channel {
    readonly id: number
    readonly data$: Observable<Uint8Array>
    readonly extendedData$: Observable<[number, Uint8Array]>
    readonly eof$: Observable<void>
    readonly closed$: Observable<void>

    constructor (public __hid: string, id: number, relay: ClientRelay) {
        this.id = id
        this.data$ = relay.data$.subscribe(id)
        this.extendedData$ = relay.extendedData$.subscribe(id)
        this.eof$ = relay.eof$.subscribe(id)
        this.closed$ = relay.close$.subscribe(id)
    }

    async requestShell (): Promise<void> { await invoke(this.__hid, 'requestShell') }
    async requestExec (command: string): Promise<void> { await invoke(this.__hid, 'requestExec', [command]) }
    async requestAgentForwarding (): Promise<void> { await invoke(this.__hid, 'requestAgentForwarding') }
    async requestPTY (terminal: string, opts: PTYSize): Promise<void> { await invoke(this.__hid, 'requestPTY', [terminal, opts.columns, opts.rows, opts.pixWidth, opts.pixHeight]) }
    async requestX11Forwarding (o: X11Options): Promise<void> { await invoke(this.__hid, 'requestX11Forwarding', [o.singleConnection, o.authProtocol, o.authCookie, o.screenNumber]) }
    async resizePTY (s: PTYSize): Promise<void> { await invoke(this.__hid, 'resizePTY', [s.columns, s.rows, s.pixWidth, s.pixHeight]) }
    async write (data: Uint8Array): Promise<void> { await invoke(this.__hid, 'write', [data]) }
    async eof (): Promise<void> { await invoke(this.__hid, 'eof') }
    async close (): Promise<void> { await invoke(this.__hid, 'close') }
}

export class SFTPFile {
    constructor (public __hid: string) {}

    async read (n: number): Promise<Uint8Array> { return bytesOf(await invoke(this.__hid, 'read', [n])) }
    async writeAll (data: Uint8Array): Promise<void> { await invoke(this.__hid, 'writeAll', [data]) }
    async flush (): Promise<void> { await invoke(this.__hid, 'flush') }
    async shutdown (): Promise<void> { await invoke(this.__hid, 'shutdown') }
}

export class SFTP {
    readonly closed$: Observable<void>

    constructor (public __hid: string, channelId: number, relay: ClientRelay) {
        this.closed$ = relay.close$.subscribe(channelId)
    }

    async createDirectory (path: string): Promise<void> { await invoke(this.__hid, 'createDirectory', [path]) }
    async removeDirectory (path: string): Promise<void> { await invoke(this.__hid, 'removeDirectory', [path]) }
    async removeFile (path: string): Promise<void> { await invoke(this.__hid, 'removeFile', [path]) }
    async readlink (path: string): Promise<string> { return await invoke(this.__hid, 'readlink', [path]) }
    async rename (src: string, dst: string): Promise<void> { await invoke(this.__hid, 'rename', [src, dst]) }
    async stat (path: string): Promise<any> { return await invoke(this.__hid, 'stat', [path]) }
    async readDirectory (path: string): Promise<any[]> { return await invoke(this.__hid, 'readDirectory', [path]) }
    async chmod (path: string, mode: string | number): Promise<void> { await invoke(this.__hid, 'chmod', [path, mode]) }
    async close (): Promise<void> { await invoke(this.__hid, 'close') }
    async open (path: string, mode: number): Promise<SFTPFile> {
        const r = await invoke(this.__hid, 'open', [path, mode])
        return new SFTPFile(r.__h)
    }
}

function wrapKbdState (r: any): any {
    if (!r) { return r }
    return {
        state: r.state,
        partialSuccess: r.partialSuccess,
        name: r.name,
        instructions: r.instructions,
        remainingMethods: r.remainingMethods || [],
        prompts: () => r.prompts || [],
    }
}

export class SSHClient {
    readonly disconnect$: Observable<void>
    readonly banner$: Observable<string>

    constructor (public __hid: string, relay: ClientRelay) {
        this.disconnect$ = relay.disconnect$.asObservable()
        this.banner$ = relay.banner$.asObservable()
    }

    static async connect (transport: SshTransport, serverKeyCallback: (key: SshPublicKey) => Promise<boolean>, config?: any): Promise<SSHClient> {
        const id = 'ssh-' + Math.random().toString(36).slice(2) + Date.now().toString(36)
        const relay = new ClientRelay(id)
        relay.serverKeyCallback = serverKeyCallback
        try {
            const r = await rpc('russh.connect', { id, transport: { __h: transport.__hid }, config: enc(config || {}) })
            return new SSHClient(r.__h, relay)
        } catch (e) {
            relays.delete(id)
            throw e
        }
    }

    private relay (): ClientRelay { return relays.get(this.__hid)! }

    private async auth (method: string, username: string, payload?: any, extra?: any): Promise<any> {
        const r = await invoke(this.__hid, 'authenticate', [method, username, payload ?? null, extra ?? null])
        if (r.success) { return new AuthenticatedSSHClient(this.__hid, this.relay()) }
        return r
    }

    async authenticateNone (username: string): Promise<any> { return await this.auth('none', username) }
    async authenticateWithPassword (username: string, password: string): Promise<any> { return await this.auth('password', username, password) }
    async authenticateWithKeyPair (username: string, keyPair: KeyPair, hashAlgorithm: 'sha1' | 'sha256' | 'sha512' | null): Promise<any> {
        return await this.auth('key', username, { __h: keyPair.__hid }, hashAlgorithm)
    }
    async startKeyboardInteractiveAuthentication (username: string): Promise<any> {
        return wrapKbdState(await invoke(this.__hid, 'startKbd', [username]))
    }
    async continueKeyboardInteractiveAuthentication (responses: string[]): Promise<any> {
        const r = await invoke(this.__hid, 'continueKbd', [responses])
        if (r && r.state === 'success') { return new AuthenticatedSSHClient(this.__hid, this.relay()) }
        return wrapKbdState(r)
    }
    async authenticateWithAgent (username: string, connection: any): Promise<any> { return await this.auth('agent', username, connection, null) }
    async authenticateWithAgentIdentity (username: string, connection: any, publicKey: SshPublicKey): Promise<any> {
        return await this.auth('agent', username, connection, { __pubkeyRaw: publicKey.raw })
    }
    async disconnect (): Promise<void> {
        try { await invoke(this.__hid, 'disconnect') } catch (_) {}
    }
}

export class AuthenticatedSSHClient {
    readonly disconnect$: Observable<void>
    readonly x11ChannelOpen$: Observable<any>
    readonly tcpChannelOpen$: Observable<any>
    readonly agentChannelOpen$: Observable<any>
    private relayObj: ClientRelay

    constructor (public __hid: string, relay: ClientRelay) {
        this.relayObj = relay
        this.disconnect$ = relay.disconnect$.asObservable()
        this.x11ChannelOpen$ = relay.x11ChannelOpen$.pipe(map(([ch, clientAddress, clientPort]: any[]) => ({ channel: ch, clientAddress, clientPort })))
        this.tcpChannelOpen$ = relay.tcpChannelOpen$.pipe(map(([ch, targetAddress, targetPort, clientAddress, clientPort]: any[]) => ({ channel: ch, targetAddress, targetPort, clientAddress, clientPort })))
        this.agentChannelOpen$ = relay.agentChannelOpen$.pipe(map(([ch]: any[]) => ch))
    }

    async openSessionChannel (): Promise<NewChannel> {
        const r = await invoke(this.__hid, 'openSession')
        return new NewChannel(r.__h)
    }
    async openTCPForwardChannel (options: { addressToConnectTo: string, portToConnectTo: number, originatorAddress: string, originatorPort: number }): Promise<NewChannel> {
        const r = await invoke(this.__hid, 'openDirectTcpip', [options.addressToConnectTo, options.portToConnectTo, options.originatorAddress, options.originatorPort])
        return new NewChannel(r.__h)
    }
    async forwardTCPPort (addressToBind: string, portToBind: number): Promise<number> {
        return await invoke(this.__hid, 'tcpipForward', [addressToBind, portToBind])
    }
    async stopForwardingTCPPort (addressToBind: string, portToBind: number): Promise<void> {
        await invoke(this.__hid, 'cancelTcpipForward', [addressToBind, portToBind])
    }
    async disconnect (): Promise<void> {
        try { await invoke(this.__hid, 'disconnect') } catch (_) {}
    }
    async activateChannel (ch: NewChannel): Promise<Channel> {
        const token: any = ch.take()
        const r = await invoke(token.__h, 'activate')
        return new Channel(r.__h, r.channelId, this.relayObj)
    }
    async activateSFTP (ch: NewChannel): Promise<SFTP> {
        const token: any = ch.take()
        const r = await invoke(token.__h, 'activateSftp')
        return new SFTP(r.__h, r.channelId, this.relayObj)
    }
}

export class SSHAgentStream {
    readonly data$: Observable<Uint8Array>
    private subject = new Subject<Uint8Array>()

    constructor (public __hid: string) {
        this.data$ = this.subject.asObservable().pipe(filter(d => d.length > 0))
        objectEventHandlers.set(__hid, msg => {
            if (msg.type === 'agentData') { this.subject.next(b64ToBytes(msg.data)) }
            if (msg.type === 'agentClose') { objectEventHandlers.delete(__hid); this.subject.complete() }
        })
    }

    async write (data: Uint8Array): Promise<void> { await invoke(this.__hid, 'write', [data]) }
    async close (): Promise<void> {
        try { await invoke(this.__hid, 'close') } catch (_) {}
        objectEventHandlers.delete(this.__hid)
        this.subject.complete()
    }

    static async connect (spec: any): Promise<SSHAgentStream> {
        const r = await staticCall('agentConnect', [spec])
        return new SSHAgentStream(r.__h)
    }
}

export function isPageantRunning (): boolean {
    return false
}

export function parsePublicKey (data: string): SshPublicKey {
    const parts = String(data).trim().split(/\s+/)
    if (parts.length < 2) { throw new Error('Invalid public key: expected "type base64 [comment]"') }
    const algorithm = parts[0]
    const b64 = parts[1]
    const blob = b64ToBytes(b64)
    if (blob.length < 4) { throw new Error('Invalid public key blob') }
    const len = ((blob[0] << 24) | (blob[1] << 16) | (blob[2] << 8) | blob[3]) >>> 0
    if (len <= 0 || 4 + len > blob.length) { throw new Error('Invalid public key blob') }
    let type = ''
    for (let i = 4; i < 4 + len; i++) { type += String.fromCharCode(blob[i]) }
    if (type !== algorithm) { throw new Error(`Public key algorithm mismatch: ${type} != ${algorithm}`) }
    return new SshPublicKey({ algorithm, base64: b64, bytes: blob })
}

export { NewChannel as NewSshChannel, Channel as SshChannel, SFTPFile as SftpFile }

export default {
    SSHClient, AuthenticatedSSHClient, Channel, NewChannel, SFTP, SFTPFile, KeyPair, SshPublicKey,
    SSHAgentStream, SshTransport, parsePublicKey, isPageantRunning,
    getSupportedCiphers, getSupportedKexAlgorithms, getSupportedMACs, getSupportedCompressionAlgorithms, getSupportedKeyTypes,
    OPEN_READ, OPEN_WRITE, OPEN_APPEND, OPEN_CREATE, OPEN_TRUNCATE, SFTPFileType, HashAlgorithm,
}
