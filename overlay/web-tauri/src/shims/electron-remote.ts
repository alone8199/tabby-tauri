import * as electron from './electron'

export const app = electron.app
export const screen = electron.screen
export const dialog = electron.dialog
export const globalShortcut = electron.globalShortcut
export const autoUpdater = electron.autoUpdater
export const powerSaveBlocker = electron.powerSaveBlocker
export const TouchBar = electron.TouchBar
export const BrowserWindow = electron.BrowserWindow
export const Menu = electron.Menu
export const MenuItem = electron.MenuItem
export const nativeTheme = electron.nativeTheme

export function getGlobal (name: string): any {
    if (name === 'process') {
        return (window as any).process
    }
    return (window as any)[name]
}

export function getCurrentWindow (): any {
    return electron.createWindowFacade()
}
