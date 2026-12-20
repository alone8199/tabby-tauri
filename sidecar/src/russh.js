'use strict'
/*
 * SSH backend for the Tauri build.
 *
 * The original Tabby SSH plugin (tabby-ssh) drives the native `russh` N-API
 * module directly from the renderer. In the Tauri build the renderer is a
 * plain web page, so the native module lives here in the Node sidecar and the
 * renderer talks to it through a small object-handle RPC protocol:
 *
 *   frontend                                   sidecar
 *   --------                                   -------
 *   russh.connect({id, transport, config}) ->  native.connect(...)
 *   russh.invoke({obj, method, args})      ->  obj[method](...args)
 *   russh.static({name, args})             ->  module level helpers
 *   (russh.cbReply is resolved in main.js) ->  resolves a sidecar->client callback
 *
 * Every live native object gets an id ('h12', or a caller supplied id for
 * connections). Events flow back as {event:'russh.event', ...} messages:
 * data / extendedData / eof / close / disconnect / banner / x11 / tcp /
 * agentChannel / agentData / agentClose (keyed by `client` or `obj`).
 */
const path = require('path')

let native = null
let loadError = null
function loadNative () {
    if (native) { return native }
    const candidates = [
        process.env.TABBY_RUSSH_PATH,
        path.join(__dirname, '..', 'vendor', 'russh'),
        path.join(__dirname, '..', '..', 'upstream', 'app', 'node_modules', 'russh'),
    ].filter(Boolean)
    for (const c of candidates) {
        try {
            native = require(path.join(c, 'lib', 'native.js'))
            loadError = null
            return native
        } catch (e) {
            loadError = e
        }
    }
    return null
}

function install (handlers, io, log) {
    const { broadcast, callClient } = io
    const handles = new Map()
    let seq = 0

    function nextId () {
        return 'h' + (++seq)
    }

    function ref (rec) {
        return rec ? { __h: rec.id } : null
    }

    function register (type, obj) {
        const rec = Object.assign({ id: nextId(), type }, obj)
        handles.set(rec.id, rec)
        return rec
    }

    function b64 (v) {
        if (!v) { return '' }
        return Buffer.from(v.buffer ? Buffer.from(v.buffer, v.byteOffset, v.byteLength) : v).toString('base64')
    }

    function encode (v) {
        if (v === undefined || v === null) { return null }
        if (typeof v === 'boolean' || typeof v === 'number' || typeof v === 'string') { return v }
        if (typeof v === 'bigint') { return Number(v) }
        if (Array.isArray(v)) { return v.map(encode) }
        if (Buffer.isBuffer(v) || ArrayBuffer.isView(v)) { return { __b64: b64(v) } }
        if (v.__isRef) { return { __h: v.id } }
        if (typeof v === 'object') {
            const out = {}
            for (const k of Object.keys(v)) {
                if (v[k] !== undefined) { out[k] = encode(v[k]) }
            }
            return out
        }
        return null
    }

    function decode (v) {
        if (v === null || typeof v !== 'object') { return v }
        if (Array.isArray(v)) { return v.map(decode) }
        if (typeof v.__b64 === 'string') { return Buffer.from(v.__b64, 'base64') }
        if (typeof v.__h === 'string') {
            const rec = handles.get(v.__h)
            if (!rec) { throw new Error(`Unknown russh object handle: ${v.__h}`) }
            return rec
        }
        const out = {}
        for (const k of Object.keys(v)) { out[k] = decode(v[k]) }
        return out
    }

    function pubKeyRec (key) {
        return register('SshPublicKey', { inner: key })
    }

    function newChannelRec (ch) {
        return register('NewChannel', { inner: ch })
    }

    function emitEvent (payload) {
        broadcast({ event: 'russh.event', ...payload })
    }

    function makeRelay (clientId) {
        const emit = (type, payload) => emitEvent({ client: clientId, type, ...(payload || {}) })
        return {
            data: (_e, channel, data) => emit('data', { channel, data: b64(data) }),
            extendedData: (_e, channel, ext, data) => emit('extendedData', { channel, ext, data: b64(data) }),
            eof: (_e, channel) => emit('eof', { channel }),
            close: (_e, channel) => emit('close', { channel }),
            disconnect: () => emit('disconnect', {}),
            x11: (_e, ch, address, port) => emit('x11', { channel: ref(newChannelRec(ch)), address, port }),
            tcp: (_e, ch, connectedAddress, connectedPort, originatorAddress, originatorPort) =>
                emit('tcp', { channel: ref(newChannelRec(ch)), connectedAddress, connectedPort, originatorAddress, originatorPort }),
            agentChannel: (_e, ch) => emit('agentChannel', { channel: ref(newChannelRec(ch)) }),
            banner: (_e, banner) => emit('banner', { banner }),
        }
    }

    function agentSpec (spec) {
        const kind = { pageant: 0, 'named-pipe': 1, 'unix-socket': 2 }[spec.kind] ?? 0
        return native.AgentConnection.new(kind, spec.kind === 'pageant' ? undefined : spec.path)
    }

    function metadata (md) {
        return {
            size: parseInt(String(md.size), 10),
            type: md.type(),
            atime: md.atime,
            mtime: md.mtime,
            gid: md.gid,
            group: md.group,
            permissions: md.permissions,
            uid: md.uid,
            user: md.user,
        }
    }

    function encodeKbdState (state) {
        if (!state) { return null }
        let prompts = null
        if (typeof state.prompts === 'function') {
            try { prompts = encode(state.prompts() || []) } catch (_) { prompts = null }
        }
        return encode({ state: state.state, partialSuccess: state.partialSuccess, name: state.name, instructions: state.instructions, remainingMethods: state.remainingMethods, prompts })
    }

    /* --------------------------- invoke handlers --------------------------- */

    const table = {
        SSHClient: {
            async authenticate (rec, [method, username, payload, extra]) {
                let res
                const n = loadNative()
                if (method === 'none') { res = await rec.inner.authenticateNone(username) }
                else if (method === 'password') { res = await rec.inner.authenticatePassword(username, payload) }
                else if (method === 'key') { res = await rec.inner.authenticatePublickey(username, payload.inner, extra ?? null) }
                else if (method === 'agent') { res = await rec.inner.authenticateAgent(username, agentSpec(payload), extra && extra.__pubkeyRaw ? n.parsePublicKey(extra.__pubkeyRaw) : null) }
                else { throw new Error('Unknown auth method ' + method) }
                return encode({ success: res.success, partialSuccess: res.partialSuccess, remainingMethods: res.remainingMethods })
            },
            async startKbd (rec, [username]) {
                return encodeKbdState(await rec.inner.startKeyboardInteractiveAuthentication(username))
            },
            async continueKbd (rec, [responses]) {
                return encodeKbdState(await rec.inner.respondToKeyboardInteractiveAuthentication(responses))
            },
            async openSession (rec) {
                return ref(newChannelRec(await rec.inner.channelOpenSession()))
            },
            async openDirectTcpip (rec, [address, port, oa, op]) {
                return ref(newChannelRec(await rec.inner.channelOpenDirectTcpip(address, port, oa, op)))
            },
            async tcpipForward (rec, [address, port]) {
                return await rec.inner.tcpipForward(address, port)
            },
            async cancelTcpipForward (rec, [address, port]) {
                await rec.inner.cancelTcpipForward(address, port)
                return null
            },
            async disconnect (rec) {
                try { await rec.inner.disconnect() } catch (e) { log('ssh disconnect error', String(e)) }
                handles.delete(rec.id)
                return null
            },
        },

        NewChannel: {
            async activate (rec) {
                const ch = await rec.inner.activate()
                const id = await ch.id()
                const out = register('Channel', { inner: ch, channelId: id })
                return { h: out.id, channelId: id }
            },
            async activateSftp (rec) {
                const ch = await rec.inner.activateSftp()
                const out = register('SFTP', { inner: ch, channelId: ch.channelId })
                return { h: out.id, channelId: ch.channelId }
            },
        },

        Channel: {
            async requestShell (rec) { await rec.inner.requestShell(); return null },
            async requestExec (rec, [command]) { await rec.inner.requestExec(command); return null },
            async requestAgentForwarding (rec) { await rec.inner.requestAgentForwarding(); return null },
            async requestPTY (rec, [term, cols, rows, pw, ph]) { await rec.inner.requestPty(term, cols, rows, pw, ph); return null },
            async requestX11Forwarding (rec, [sc, proto, cookie, screen]) { await rec.inner.requestX11Forwarding(sc, proto, cookie, screen); return null },
            async resizePTY (rec, [cols, rows, pw, ph]) { await rec.inner.windowChange(cols, rows, pw, ph); return null },
            async write (rec, [data]) { await rec.inner.data(data); return null },
            async eof (rec) { await rec.inner.eof(); return null },
            async close (rec) { await rec.inner.close(); return null },
        },

        SFTP: {
            async createDirectory (rec, [p]) { await rec.inner.createDir(p); return null },
            async removeDirectory (rec, [p]) { await rec.inner.removeDir(p); return null },
            async removeFile (rec, [p]) { await rec.inner.removeFile(p); return null },
            async readlink (rec, [p]) { return await rec.inner.readlink(p) },
            async rename (rec, [a, b]) { await rec.inner.rename(a, b); return null },
            async stat (rec, [p]) { return encode(metadata(await rec.inner.stat(p))) },
            async readDirectory (rec, [p]) {
                const entries = await rec.inner.readDir(p)
                return entries.map(e => ({ name: e.name, metadata: metadata(e.metadata()) }))
            },
            async chmod (rec, [p, mode]) { await rec.inner.chmod(p, typeof mode === 'string' ? parseInt(mode, 8) : mode); return null },
            async close (rec) { await rec.inner.close(); return null },
            async open (rec, [p, mode]) {
                const f = await rec.inner.open(p, mode)
                return ref(register('SFTPFile', { inner: f }))
            },
        },

        SFTPFile: {
            async read (rec, [n]) { return encode(await rec.inner.read(n)) },
            async writeAll (rec, [data]) { await rec.inner.writeAll(data); return null },
            async flush (rec) { await rec.inner.flush(); return null },
            async shutdown (rec) { await rec.inner.shutdown(); return null },
        },

        SSHAgentStream: {
            async write (rec, [data]) { await rec.inner.write(data); return null },
            async close (rec) {
                try { await rec.inner.close() } catch (_) {}
                handles.delete(rec.id)
                return null
            },
        },

        SshPublicKey: {
            async algorithm (rec) { return rec.inner.algorithm() },
            async fingerprint (rec) { return rec.inner.fingerprint() },
            async base64 (rec) { return rec.inner.base64() },
            async bytes (rec) { return encode(rec.inner.bytes()) },
        },

        KeyPair: {
            async publicKey (rec) { return { h: pubKeyRec(rec.inner.publicKey()).id } },
        },
    }

    /* ------------------------------ RPC methods ------------------------------ */

    handlers['russh.available'] = async () => Boolean(loadNative())

    handlers['russh.static'] = async ({ name, args }) => {
        const n = loadNative()
        if (!n) { throw new Error('russh native module is not available: ' + String(loadError && (loadError.message || loadError))) }
        args = args || []
        switch (name) {
            case 'parsePublicKey':
                return ref(pubKeyRec(n.parsePublicKey(args[0])))
            case 'parseKey': {
                const kp = n.parseKey(args[0], args[1] ?? undefined)
                const algorithm = kp.publicKey().algorithm()
                const rec = register('KeyPair', { inner: kp, algorithm })
                return { __h: rec.id, algorithm }
            }
            case 'isPageantRunning': {
                try { return n.isPageantRunning() } catch (_) { return false }
            }
            case 'transport': {
                const kind = args[0]
                let inner
                if (kind === 'socket') { inner = await n.SshTransport.newSocket(args[1]) }
                else if (kind === 'command') { inner = await n.SshTransport.newCommand(args[1], args[2]) }
                else if (kind === 'channel') { inner = await n.SshTransport.newSshChannel(decode(args[1]).inner) }
                else if (kind === 'socks') { inner = await n.SshTransport.newSocksProxy(args[1], args[2], args[3], args[4]) }
                else if (kind === 'http') { inner = await n.SshTransport.newHttpProxy(args[1], args[2], args[3], args[4]) }
                else { throw new Error('Unknown transport kind: ' + kind) }
                return ref(register('SshTransport', { inner }))
            }
            case 'agentConnect': {
                const rec = { id: nextId(), type: 'SSHAgentStream', inner: null }
                handles.set(rec.id, rec)
                try {
                    rec.inner = await new Promise((resolve, reject) => {
                        let done = false
                        n.connectAgent(agentSpec(args[0]), (_err, data) => {
                            if (!done) { return }
                            if (!data || data.length === 0) { emitEvent({ obj: rec.id, type: 'agentClose' }) } else { emitEvent({ obj: rec.id, type: 'agentData', data: b64(data) }) }
                        }).then(s => { done = true; resolve(s) }, e => { done = true; reject(e) })
                    })
                } catch (e) {
                    handles.delete(rec.id)
                    throw e
                }
                return ref(rec)
            }
            default:
                throw new Error('Unknown russh static method: ' + name)
        }
    }

    handlers['russh.connect'] = async ({ id, transport, config }) => {
        const n = loadNative()
        if (!n) { throw new Error('russh native module is not available: ' + String(loadError && (loadError.message || loadError))) }
        const tRec = decode(transport)
        const relay = makeRelay(id)
        const cfg = config || {}
        const pref = cfg.preferred || {}
        const rec = { id, type: 'SSHClient', inner: null }
        handles.set(id, rec)
        try {
            rec.inner = await n.connect(
                tRec.inner,
                pref.ciphers ?? null,
                pref.kex ?? null,
                pref.key ?? null,
                pref.mac ?? null,
                pref.compression ?? null,
                cfg.connectionTimeoutSeconds ?? null,
                cfg.keepaliveIntervalSeconds ?? null,
                cfg.keepaliveCountMax ?? 3,
                async (_err, key) => {
                    try {
                        // The renderer needs a fully synchronous SshPublicKey, so ship the key material inline
                        const info = { algorithm: key.algorithm(), fingerprint: key.fingerprint(), base64: key.base64(), bytes: b64(key.bytes()) }
                        info.raw = `${info.algorithm} ${info.base64}`
                        const ok = await callClient('serverKey', { client: id, key: info })
                        return Boolean(ok)
                    } catch (e) {
                        log('serverKey callback failed', String(e))
                        return false
                    }
                },
                relay.data,
                relay.extendedData,
                relay.eof,
                relay.close,
                relay.disconnect,
                relay.x11,
                relay.tcp,
                relay.agentChannel,
                relay.banner,
            )
            return ref(rec)
        } catch (e) {
            handles.delete(id)
            throw e
        }
    }

    handlers['russh.invoke'] = async ({ obj, method, args }) => {
        const rec = handles.get(obj)
        if (!rec) { throw new Error('Unknown russh object handle: ' + obj) }
        const impl = table[rec.type]
        if (!impl || !impl[method]) { throw new Error(`russh: ${rec.type}.${method} is not supported`) }
        const out = await impl[method](rec, decode(args || []))
        if (out && typeof out === 'object' && 'h' in out) {
            const { h, ...rest } = out
            return { __h: h, ...encode(rest) }
        }
        return encode(out)
    }

    return { handles }
}

module.exports = { install, loadNative }