/*
 * Bridge between the WebView (original Tabby Angular frontend) and the Node
 * sidecar process.
 *
 * - WebSocket JSON-RPC for everything asynchronous (PTY I/O, config, fs...)
 * - synchronous XMLHttpRequest to /rpc-sync for the handful of places in the
 *   original renderer code that call Node APIs synchronously
 *   (fs.existsSync, process.kill, clipboard...)
 */

export interface BackendInfo {
    port: number
    token: string
    pid?: number
}

let backend: BackendInfo | null = null
let ws: WebSocket | null = null
let connecting: Promise<void> | null = null
let seq = 1
const pending = new Map<number, { resolve: (v: any) => void, reject: (e: any) => void }>()
const eventHandlers = new Map<string, Set<(...args: any[]) => void>>()

export function tauriInvoke<T = any> (cmd: string, args?: any): Promise<T> {
    const w = window as any
    const internals = w.__TAURI_INTERNALS__
    if (internals && typeof internals.invoke === 'function') {
        return internals.invoke(cmd, args ?? {}) as Promise<T>
    }
    const core = w.__TAURI__ && w.__TAURI__.core
    if (core && typeof core.invoke === 'function') {
        return core.invoke(cmd, args ?? {}) as Promise<T>
    }
    return Promise.reject(new Error('Tauri IPC is not available'))
}

export function tauriWindow (): any {
    const w = window as any
    return w.__TAURI__ && w.__TAURI__.window && typeof w.__TAURI__.window.getCurrentWindow === 'function'
        ? w.__TAURI__.window.getCurrentWindow()
        : null
}

export async function getBackend (): Promise<BackendInfo> {
    if (backend) {
        return backend
    }
    for (let i = 0; i < 600; i++) {
        try {
            const info = await tauriInvoke<BackendInfo | null>('backend_info')
            if (info && info.port) {
                backend = info
                return info
            }
        } catch (e) {
            // keep polling
        }
        await new Promise(resolve => setTimeout(resolve, 50))
    }
    throw new Error('Tabby sidecar did not start in time')
}

export function getBackendSync (): BackendInfo {
    if (!backend) {
        throw new Error('Sidecar bridge is not connected yet')
    }
    return backend
}

function handleMessage (raw: any): void {
    let msg: any
    try {
        msg = JSON.parse(typeof raw === 'string' ? raw : String(raw))
    } catch (e) {
        return
    }
    if (msg.id !== undefined && msg.id !== null) {
        const p = pending.get(msg.id)
        if (p) {
            pending.delete(msg.id)
            if (msg.error !== undefined) {
                p.reject(new Error(String(msg.error)))
            } else {
                p.resolve(msg.result)
            }
        }
    } else if (msg.event) {
        const set = eventHandlers.get(msg.event)
        if (set) {
            for (const h of [...set]) {
                try {
                    h(msg)
                } catch (e) {
                    console.error('bridge event handler failed', msg.event, e)
                }
            }
        }
    }
}

export function connectBridge (): Promise<void> {
    if (ws && ws.readyState === WebSocket.OPEN) {
        return Promise.resolve()
    }
    if (connecting) {
        return connecting
    }
    connecting = (async () => {
        const info = await getBackend()
        await new Promise<void>((resolve, reject) => {
            const sock = new WebSocket(`ws://127.0.0.1:${info.port}/ws?token=${encodeURIComponent(info.token)}`)
            sock.binaryType = 'arraybuffer'
            sock.onopen = () => {
                ws = sock
                resolve()
            }
            sock.onerror = () => {
                reject(new Error('Could not connect to the Tabby sidecar'))
            }
            sock.onclose = () => {
                if (ws === sock) {
                    ws = null
                }
            }
            sock.onmessage = ev => handleMessage(ev.data)
        })
    })()
    connecting.catch(() => { connecting = null })
    return connecting
}

export function rpc<T = any> (method: string, params?: any): Promise<T> {
    const send = (): Promise<T> => new Promise<T>((resolve, reject) => {
        if (!ws || ws.readyState !== WebSocket.OPEN) {
            reject(new Error('Sidecar connection is closed'))
            return
        }
        const id = seq++
        pending.set(id, { resolve, reject })
        try {
            ws.send(JSON.stringify({ id, method, params: params ?? {} }))
        } catch (e) {
            pending.delete(id)
            reject(e)
        }
    })
    if (!ws || ws.readyState !== WebSocket.OPEN) {
        return connectBridge().then(send)
    }
    return send()
}

export function syncRpc<T = any> (method: string, params?: any): T {
    const info = getBackendSync()
    const xhr = new XMLHttpRequest()
    // NB: must be a CORS "simple request" (text/plain + token in query) so that
    // synchronous XHR works in Chromium/WebView2 without an async preflight.
    xhr.open('POST', `http://127.0.0.1:${info.port}/rpc-sync?token=${encodeURIComponent(info.token)}`, false)
    xhr.setRequestHeader('content-type', 'text/plain')
    xhr.send(JSON.stringify({ method, params: params ?? {} }))
    if (xhr.status !== 200) {
        throw new Error(`syncRpc(${method}) failed with HTTP ${xhr.status}`)
    }
    const out = JSON.parse(xhr.responseText)
    if (out.error !== undefined) {
        throw new Error(String(out.error))
    }
    return out.result
}

export function onEvent (event: string, handler: (msg: any) => void): () => void {
    let set = eventHandlers.get(event)
    if (!set) {
        set = new Set()
        eventHandlers.set(event, set)
    }
    set.add(handler)
    return () => { set?.delete(handler) }
}

/* -------------------------- base64 helpers -------------------------- */

export function bytesToB64 (bytes: Uint8Array): string {
    let binary = ''
    const chunk = 0x8000
    for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk) as any)
    }
    return btoa(binary)
}

export function b64ToBytes (b64: string): Uint8Array {
    const binary = atob(b64)
    const out = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) {
        out[i] = binary.charCodeAt(i)
    }
    return out
}