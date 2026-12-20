/*
 * Emulation of Electron's ipcRenderer for the Tauri WebView.
 *
 * Host -> renderer messages are delivered through `ipcEmitFromHost`.
 * Renderer -> host calls are mapped onto Tauri window APIs and sidecar RPCs.
 */

import { rpc, tauriInvoke, tauriWindow, syncRpc } from '../bridge'

type Handler = (event: any, ...args: any[]) => void

const listeners = new Map<string, Set<Handler>>()

export function ipcOn (channel: string, handler: Handler): void {
    let set = listeners.get(channel)
    if (!set) {
        set = new Set()
        listeners.set(channel, set)
    }
    set.add(handler)
}

export function ipcOff (channel: string, handler: Handler): void {
    listeners.get(channel)?.delete(handler)
}

export function ipcEmitFromHost (channel: string, ...args: any[]): void {
    const set = listeners.get(channel)
    if (!set) {
        return
    }
    for (const h of [...set]) {
        try {
            h({ sender: null }, ...args)
        } catch (e) {
            console.error(`ipc handler for ${channel} failed`, e)
        }
    }
}

/** Used by the host-window facade: close requested by the OS / window manager. */
export const windowState = {
    forceClose: false,
    fullscreen: false,
    maximized: false,
}

let initialized = false

export function initWindowEventBridge (): void {
    if (initialized) {
        return
    }
    initialized = true
    const win = tauriWindow()
    if (!win) {
        console.warn('Tauri window API is not available; window events are disabled')
        return
    }
    const safe = (fn: () => void) => {
        try {
            fn()
        } catch (e) {
            console.warn('window event wiring failed', e)
        }
    }
    safe(() => win.onCloseRequested?.((event: any) => {
        if (windowState.forceClose) {
            return
        }
        event.preventDefault()
        ipcEmitFromHost('host:window-close-request')
    }))
    safe(() => win.onResized?.(async () => {
        try {
            const max = await win.isMaximized()
            if (max !== windowState.maximized) {
                windowState.maximized = max
                ipcEmitFromHost(max ? 'host:window-maximized' : 'host:window-unmaximized')
            }
        } catch (e) { /* ignore */ }
        ipcEmitFromHost('host:window-moved')
    }))
    safe(() => win.onMoved?.(() => ipcEmitFromHost('host:window-moved')))
    safe(() => win.onFocusChanged?.(({ payload }: any) => {
        if (payload) {
            ipcEmitFromHost('host:window-focused')
        }
    }))
}

function dispatchSend (channel: string, args: any[]): void {
    const win = tauriWindow()
    switch (channel) {
        case 'app:new-window':
            tauriInvoke('open_new_window').catch(e => console.warn('open_new_window failed', e))
            return
        case 'app:ready':
        case 'window-set-traffic-light-position':
        case 'window-set-opacity':
        case 'window-set-progress-bar':
        case 'window-flash-frame':
        case 'window-set-vibrancy':
        case 'window-set-dark-mode':
        case 'window-set-window-controls-color':
        case 'window-set-disable-vibrancy-while-dragging':
        case 'window-set-touch-bar':
        case 'app:register-global-hotkey':
            // Handled inside the host / not applicable yet.
            return
        case 'window-set-title':
            if (win) { win.setTitle(args[0] ?? 'Tabby').catch(() => {}) }
            return
        case 'window-minimize':
            if (win) { win.minimize().catch(() => {}) }
            return
        case 'window-close':
            if (win) {
                windowState.forceClose = true
                if (typeof win.destroy === 'function') {
                    win.destroy().catch(() => {})
                } else {
                    win.close().catch(() => {})
                }
            }
            return
        case 'window-set-bounds': {
            const b = args[0] || {}
            if (win) {
                if (typeof b.x === 'number' && typeof b.y === 'number') {
                    win.setPosition({ x: Math.round(b.x), y: Math.round(b.y) } as any).catch(() => {})
                }
                if (typeof b.width === 'number' && typeof b.height === 'number') {
                    win.setSize({ width: Math.round(b.width), height: Math.round(b.height) } as any).catch(() => {})
                }
            }
            return
        }
        case 'window-set-always-on-top':
            if (win) { win.setAlwaysOnTop(!!args[0]).catch(() => {}) }
            return
        case 'window-bring-to-front':
            if (win) { win.setFocus().catch(() => {}) }
            return
        default:
            console.warn('Unhandled ipcRenderer.send channel:', channel, args)
    }
}

function dispatchInvoke (channel: string, args: any[]): Promise<any> {
    switch (channel) {
        case 'app:save-config':
            return rpc('config.save', { content: args[0] })
        case 'plugin-manager:install':
        case 'plugin-manager:uninstall':
            return Promise.reject(new Error('Plugin installation is not supported in this build yet'))
        default:
            return Promise.reject(new Error(`Unhandled ipcRenderer.invoke channel: ${channel}`))
    }
}

export const ipcRenderer = {
    on (channel: string, handler: Handler): void {
        ipcOn(channel, handler)
    },
    once (channel: string, handler: Handler): void {
        const wrapper: Handler = (event, ...args) => {
            ipcOff(channel, wrapper)
            handler(event, ...args)
        }
        ipcOn(channel, wrapper)
    },
    off (channel: string, handler: Handler): void {
        ipcOff(channel, handler)
    },
    removeListener (channel: string, handler: Handler): void {
        ipcOff(channel, handler)
    },
    removeAllListeners (channel: string): void {
        listeners.delete(channel)
    },
    send (channel: string, ...args: any[]): void {
        dispatchSend(channel, args)
    },
    invoke (channel: string, ...args: any[]): Promise<any> {
        return dispatchInvoke(channel, args)
    },
    sendSync (channel: string, ...args: any[]): any {
        return syncRpc(`ipc.sync.${channel}`, { args })
    },
}