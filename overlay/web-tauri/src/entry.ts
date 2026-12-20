/*
 * Entry point of the Tabby Tauri frontend.
 *
 * This is the original Tabby Angular application (tabby-core, tabby-terminal,
 * tabby-settings, tabby-local, ...) wired to the Tauri platform plugin
 * (tabby-tauri) instead of the Electron platform plugin (tabby-electron).
 */

import './preload'
import 'zone.js'
import 'core-js/proposals/reflect-metadata'
import 'core-js/features/array/flat'
import 'rxjs'

import '../../app/src/global.scss'
import '../../app/src/toastr.scss'

import * as yaml from 'js-yaml'
import { enableProdMode } from '@angular/core'
import { platformBrowserDynamic } from '@angular/platform-browser-dynamic'

import { getRootModule } from '../../app/src/app.module'
import { BOOTSTRAP_DATA, ProfilesService } from 'tabby-core'
import TabbyCoreModule, { bootstrap as CoreBootstrap } from 'tabby-core'
import TabbyTerminalModule from 'tabby-terminal'
import TabbySettingsModule from 'tabby-settings'
import TabbyCommunityColorSchemesModule from 'tabby-community-color-schemes'
import LocalTerminalModule from 'tabby-local'
import TabbyLinkifierModule from 'tabby-linkifier'
import TauriModule from 'tabby-tauri'
import TabbySSHModule from 'tabby-ssh'
import TabbyPluginManagerModule from 'tabby-plugin-manager'
import TabbyAutoSudoPasswordModule from 'tabby-auto-sudo-password'

import { parseCliArgs } from './cliCompat'
import { parseTabbyURL, isTabbyURL } from '../../app/lib/urlHandler'
import { connectBridge, rpc, tauriWindow } from './bridge'
import { applySystemInfo } from './shims/system'
import { initWindowEventBridge, ipcEmitFromHost } from './shims/ipc'
import { initElectronShim } from './shims/electron'

function log (...args: any[]): void {
    console.log('[tabby-tauri]', ...args)
}

async function boot (): Promise<void> {
    log('connecting to sidecar...')
    await connectBridge()
    const info = await rpc('system.info')
    applySystemInfo(info)
    log('system info', { platform: info.platform, configDir: info.configDir })

    const proc = (window as any).process
    proc.platform = info.platform
    proc.arch = info.arch
    proc.env = info.env || {}
    proc.execPath = info.executable
    proc.cwd = (): string => info.cwd

    initWindowEventBridge()
    initElectronShim()

    // Second-instance launches (e.g. Explorer "Open Tabby here" while Tabby is
    // already running) are forwarded here by tauri-plugin-single-instance.
    try {
        const ev = (window as any).__TAURI__ && (window as any).__TAURI__.event
        if (ev && typeof ev.listen === 'function') {
            ev.listen('tabby-cli', (event: any) => {
                try {
                    const payload = event && event.payload || {}
                    const argv: string[] = Array.isArray(payload.argv) ? payload.argv : []
                    const cwd: string = payload.cwd || info.cwd || '/'
                    if (!argv.length) { return }
                    const urlArg = argv.find(arg => isTabbyURL(arg))
                    if (urlArg) {
                        ipcEmitFromHost('cli', parseTabbyURL(urlArg, cwd), cwd, true)
                    } else {
                        ipcEmitFromHost('cli', parseCliArgs(argv, cwd), cwd, true)
                    }
                } catch (e) {
                    console.error('[tabby-tauri] forwarded CLI handling failed', e)
                }
            }).catch((e: any) => console.warn('[tabby-tauri] could not listen for tabby-cli', e))
        }
    } catch (e) {
        console.warn('[tabby-tauri] event listener setup failed', e)
    }

    let configStore: any = {}
    try {
        const content = await rpc('config.load')
        if (content) {
            configStore = yaml.load(content) || {}
        }
    } catch (e) {
        console.error('Could not load config', e)
    }

    const bootstrapData = {
        config: configStore,
        executable: info.executable,
        isMainWindow: true,
        windowID: 1,
        installedPlugins: [],
        userPluginsPath: '',
    }

    const plugins: { name: string, module: any, bootstrap?: any }[] = [
        { name: 'tabby-core', module: TabbyCoreModule, bootstrap: CoreBootstrap },
        { name: 'tabby-terminal', module: TabbyTerminalModule },
        { name: 'tabby-settings', module: TabbySettingsModule },
        { name: 'tabby-community-color-schemes', module: TabbyCommunityColorSchemesModule },
        { name: 'tabby-local', module: LocalTerminalModule },
        { name: 'tabby-linkifier', module: TabbyLinkifierModule },
        { name: 'tabby-ssh', module: TabbySSHModule },
        { name: 'tabby-plugin-manager', module: TabbyPluginManagerModule },
        { name: 'tabby-auto-sudo-password', module: TabbyAutoSudoPasswordModule },
        { name: 'tabby-tauri', module: TauriModule },
    ]

    const pluginModules: any[] = []
    for (const p of plugins) {
        const mod = p.module as any
        const ctor = mod.default || mod
        const ngModule = typeof ctor.forRoot === 'function' ? ctor.forRoot() : ctor
        ngModule.pluginName = p.name
        ngModule.bootstrap = p.bootstrap
        pluginModules.push(ngModule)
    }

    enableProdMode()
    window['pluginModules'] = pluginModules

    const module = getRootModule(pluginModules)
    window['rootModule'] = module
    const moduleRef = await platformBrowserDynamic([
        { provide: BOOTSTRAP_DATA, useValue: bootstrapData },
    ]).bootstrapModule(module)
    window['moduleRef'] = moduleRef

    // Tell the renderer the window is now visible and focused (mirrors the
    // events Electron's main process sends after showing a BrowserWindow).
    setTimeout(() => {
        ipcEmitFromHost('host:became-main-window')
        ipcEmitFromHost('host:window-shown')
        ipcEmitFromHost('host:window-focused')
    }, 0)
    log('bootstrapped')

    // Deliver CLI arguments (same contract as Electron's window.passCliArguments):
    // `tabby open <dir>`, `tabby run <cmd>`, `tabby <path>`, `tabby://...`.
    const winLabel = (tauriWindow() && tauriWindow().label) || 'main'
    if (winLabel === 'main') {
        setTimeout(() => {
            try {
                const cliArgv: string[] = Array.isArray(info.argv) && info.argv.length ? info.argv : [proc.execPath || 'tabby']
                const cliCwd: string = info.appCwd || info.cwd || '/'
                const urlArg = cliArgv.find(arg => isTabbyURL(arg))
                if (urlArg) {
                    ipcEmitFromHost('cli', parseTabbyURL(urlArg, cliCwd), cliCwd, false)
                } else {
                    ipcEmitFromHost('cli', parseCliArgs(cliArgv, cliCwd), cliCwd, false)
                }
            } catch (e) {
                console.error('[tabby-tauri] CLI handling failed', e && e.stack || e)
            }
        }, 100)
    }

    // Open profiles passed via TABBY_OPEN (comma separated quick-connect strings,
    // e.g. "user@host:2222" or "ssh:user@host") on startup.
    const autoOpen = (proc.env && (proc.env.TABBY_OPEN || proc.env.TABBY_AUTO_OPEN)) || ''
    if (autoOpen) {
        setTimeout(async () => {
            try {
                const profiles = moduleRef.injector.get(ProfilesService)
                for (const raw of String(autoOpen).split(',')) {
                    let q = raw.trim()
                    if (!q) { continue }
                    if (q.startsWith('ssh://')) { q = q.substring(6) }
                    else if (q.startsWith('ssh:')) { q = q.substring(4) }
                    const profile = await profiles.quickConnect(q)
                    if (profile) {
                        await profiles.launchProfile(profile)
                    }
                }
            } catch (e) {
                console.error('[tabby-tauri] TABBY_OPEN failed', e)
            }
        }, 300)
    }
}

boot().catch(err => {
    console.error('[tabby-tauri] boot failed', err)
    const title = document.querySelector('.tabby-title')
    if (title) {
        title.innerHTML = 'Tabby <small style="color:#e66;font-size:14px">failed to start</small>'
    }
    const pre = document.createElement('pre')
    pre.style.cssText = 'position:fixed;bottom:10px;left:10px;right:10px;color:#f88;font-size:11px;white-space:pre-wrap;max-height:40vh;overflow:auto;z-index:99999'
    pre.textContent = String(err && (err.stack || err))
    document.body.appendChild(pre)
})