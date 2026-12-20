/*
 * Electron compatibility layer.
 *
 * The original Tabby desktop shell (tabby-electron) is written against
 * Electron's main-process APIs (ipcRenderer, shell, dialog, clipboard,
 * screen, BrowserWindow...). In this build the exact same shell code runs
 * inside a Tauri WebView, and this module provides the subset of the
 * Electron API surface it uses, backed by Tauri window calls and the Node
 * sidecar.
 */

import { ipcRenderer, windowState, ipcEmitFromHost } from './ipc'
import { rpc, syncRpc, tauriInvoke, tauriWindow } from '../bridge'
import { system } from './system'

export { ipcRenderer }

export const shell = {
    openExternal (url: string): Promise<void> {
        return rpc('app.openExternal', { url }).then(() => undefined)
    },
    openPath (p: string): Promise<string> {
        return rpc('app.openPath', { path: p }).then(() => '')
    },
    showItemInFolder (p: string): void {
        rpc('app.showItemInFolder', { path: p }).catch(e => console.warn('showItemInFolder failed', e))
    },
}

export const clipboard = {
    readText (): string {
        try {
            return syncRpc('clipboard.read') ?? ''
        } catch (e) {
            console.warn('clipboard.readText failed', e)
            return ''
        }
    },
    writeText (text: string): void {
        try {
            syncRpc('clipboard.write', { text: text ?? '' })
        } catch (e) {
            console.warn('clipboard.writeText failed', e)
        }
    },
    write (content: any): void {
        this.writeText(content?.text ?? '')
    },
}

export const dialog = {
    async showOpenDialog (_window: any, options?: any): Promise<{ canceled: boolean, filePaths: string[] }> {
        if (typeof _window === 'object' && !('title' in (_window || {})) && options === undefined) {
            options = _window
        }
        return await rpc('dialog.open', options || {})
    },
    async showSaveDialog (_window: any, options?: any): Promise<{ canceled: boolean, filePath?: string }> {
        if (typeof _window === 'object' && !('title' in (_window || {})) && options === undefined) {
            options = _window
        }
        return await rpc('dialog.save', options || {})
    },
    async showMessageBox (_window: any, options?: any): Promise<{ response: number, checkboxChecked?: boolean }> {
        if (typeof _window === 'object' && !('type' in (_window || {})) && !('message' in (_window || {})) && options === undefined) {
            options = _window
        }
        const opts = options || {}
        try {
            return await rpc('dialog.message', opts)
        } catch (e) {
            return { response: opts.defaultId ?? opts.cancelId ?? 0 }
        }
    },
}

const cachedScreen: { displays: any[], primary: number } = { displays: [], primary: 0 }

async function refreshScreens (): Promise<void> {
    try {
        const info = await tauriInvoke<any>('screen_info')
        if (info && Array.isArray(info.displays) && info.displays.length) {
            cachedScreen.displays = info.displays
            cachedScreen.primary = info.primary ?? 0
        }
    } catch (e) { /* ignore */ }
}

function defaultDisplay (): any {
    if (!cachedScreen.displays.length) {
        cachedScreen.displays = [{
            id: 1,
            label: 'Primary',
            bounds: { x: 0, y: 0, width: 1920, height: 1080 },
            workArea: { x: 0, y: 0, width: 1920, height: 1080 },
            workAreaSize: { width: 1920, height: 1080 },
            size: { width: 1920, height: 1080 },
            scaleFactor: 1,
            isPrimary: true,
        }]
        cachedScreen.primary = 0
    }
    return cachedScreen.displays[cachedScreen.primary] || cachedScreen.displays[0]
}

export const screen = {
    getAllDisplays (): any[] {
        return [defaultDisplay(), ...cachedScreen.displays.filter((_, i) => i !== cachedScreen.primary)]
    },
    getPrimaryDisplay (): any {
        return defaultDisplay()
    },
    getDisplayNearestPoint (_point: { x: number, y: number }): any {
        return defaultDisplay()
    },
    getCursorScreenPoint (): { x: number, y: number } {
        return { x: 0, y: 0 }
    },
}

export const app = {
    getPath (name: string): string {
        switch (name) {
            case 'userData': return system.configDir
            case 'home': return system.homedir
            case 'temp': return system.tmpdir
            case 'exe': return system.executable
            default: return system.configDir
        }
    },
    getVersion (): string {
        return system.appVersion
    },
    getAppPath (): string {
        return system.configDir
    },
    relaunch (): void {
        rpc('app.relaunch').catch(() => {})
    },
    exit (): void {
        windowState.forceClose = true
        const win = tauriWindow()
        if (win) { win.destroy().catch(() => {}) }
    },
    quit (): void {
        windowState.forceClose = true
        const win = tauriWindow()
        if (win) { win.destroy().catch(() => {}) }
    },
    setJumpList (): void { },
    dock: {
        setBadge (): void { },
        bounce (): number { return 0 },
        cancelBounce (): void { },
        setMenu (): void { },
        setIcon (): void { },
        hide (): void { },
        show (): void { },
    },
}

export const nativeTheme = {
    shouldUseDarkColors: true,
    themeSource: 'system',
    on (): void { },
    removeListener (): void { },
}

export const powerSaveBlocker = {
    start (): number { return 1 },
    stop (): void { },
    isStarted (): boolean { return false },
}

export const globalShortcut = {
    register (): boolean { return true },
    unregisterAll (): void { },
    unregister (): void { },
    isRegistered (): boolean { return false },
}

export const autoUpdater = {
    on (): void { },
    checkForUpdates (): Promise<void> { return Promise.resolve() },
    downloadUpdate (): Promise<void> { return Promise.resolve() },
    quitAndInstall (): void { },
}

export class TouchBar {
    constructor (_opts?: any) { }
    static TouchBarButton: any
    static TouchBarLabel: any
    static TouchBarSpacer: any
    static TouchBarSegmentedControl: any
}

export class MenuItem {
    constructor (public options?: any) { }
}

export class Menu {
    constructor (public template?: any[]) { }
    static buildFromTemplate (template: any[]): Menu {
        return new Menu(template)
    }
    static setApplicationMenu (): void { }
    popup (): void { }
    closePopup (): void { }
    append (): void { }
    insert (): void { }
}

export class BrowserWindow {
    static fromId (_id: number): any {
        return createWindowFacade()
    }
    static getFocusedWindow (): any {
        return createWindowFacade()
    }
    static getAllWindows (): any[] {
        return [createWindowFacade()]
    }
}

export function createWindowFacade (): any {
    const win = () => tauriWindow()
    return {
        id: 1,
        isMaximized (): boolean { return windowState.maximized },
        isFullScreen (): boolean { return windowState.fullscreen },
        isFocused (): boolean { return true },
        isVisible (): boolean { return true },
        maximize (): void { win()?.maximize().catch(() => {}) },
        unmaximize (): void { win()?.unmaximize().catch(() => {}) },
        minimize (): void { win()?.minimize().catch(() => {}) },
        restore (): void { win()?.unminimize?.().catch(() => {}) },
        show (): void { win()?.show().catch(() => {}) },
        hide (): void { win()?.hide().catch(() => {}) },
        focus (): void { win()?.setFocus().catch(() => {}) },
        close (): void {
            windowState.forceClose = true
            const w = win()
            if (w) { (w.destroy ? w.destroy() : w.close()).catch(() => {}) }
        },
        destroy (): void {
            windowState.forceClose = true
            const w = win()
            if (w) { (w.destroy ? w.destroy() : w.close()).catch(() => {}) }
        },
        reload (): void { location.reload() },
        setFullScreen (flag: boolean): void {
            windowState.fullscreen = flag
            const w = win()
            if (w) { w.setFullscreen(flag).catch(() => {}) }
            ipcEmitFromHost(flag ? 'host:window-enter-full-screen' : 'host:window-leave-full-screen')
        },
        setTitle (title: string): void { win()?.setTitle(title).catch(() => {}) },
        getBounds (): any { return { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight } },
        setBounds (b: any): void { ipcRenderer.send('window-set-bounds', b) },
        setAlwaysOnTop (flag: boolean): void { win()?.setAlwaysOnTop(!!flag).catch(() => {}) },
        setProgressBar (): void { },
        setTouchBar (): void { },
        setOpacity (): void { },
        flashFrame (): void { },
        moveTop (): void { win()?.setFocus().catch(() => {}) },
        center (): void { win()?.center().catch(() => {}) },
        webContents: {
            openDevTools (): void { win()?.openDevtools?.().catch?.(() => {}) },
            closeDevTools (): void { },
            send (channel: string, ...args: any[]): void { ipcEmitFromHost(channel, ...args) },
            setZoomFactor (): void { },
            on (): void { },
            once (): void { },
            executeJavaScript (code: string): Promise<any> { return Promise.resolve(eval(code)) },
        },
        on (): void { },
        once (): void { },
        removeListener (): void { },
    }
}

/* Wire window-manager events into the renderer's ipc bus once the DOM is ready. */
export function initElectronShim (): void {
    refreshScreens().catch(() => {})
    window.addEventListener('resize', () => { refreshScreens().catch(() => {}) })
}

export default {
    ipcRenderer,
    shell,
    clipboard,
    dialog,
    screen,
    app,
    nativeTheme,
    powerSaveBlocker,
    globalShortcut,
    autoUpdater,
    TouchBar,
    Menu,
    MenuItem,
    BrowserWindow,
}
