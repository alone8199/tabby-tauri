import * as path from 'path'
import * as fs from 'fs'
import { Injectable } from '@angular/core'
import { HostAppService, Platform, ConfigService } from 'tabby-core'
import { ElectronService } from '../services/electron.service'

import { Shell } from 'tabby-local'
import { WindowsBaseShellProvider } from './windowsBase'

/** @hidden */
@Injectable()
export class WindowsStockShellsProvider extends WindowsBaseShellProvider {
    constructor (
        hostApp: HostAppService,
        config: ConfigService,
        private electron: ElectronService,
    ) {
        super(hostApp, config)
    }

    async provide (): Promise<Shell[]> {
        if (this.hostApp.platform !== Platform.Windows) {
            return []
        }

        const exeDir = path.dirname(this.electron.app.getPath('exe'))
        const clinkCandidates = process.env.TABBY_DEV ? [
            path.join(exeDir, '..', '..', '..', 'extras', 'clink', `clink_${process.arch}.exe`),
        ] : [
            // Tauri bundle: resources live next to the executable
            path.join(exeDir, 'extras', 'clink', `clink_${process.arch}.exe`),
            path.join(exeDir, 'resources', 'extras', 'clink', `clink_${process.arch}.exe`),
        ]
        const clinkPath = clinkCandidates.find(p => fs.existsSync(p)) || ''
        const shells: Shell[] = []
        if (fs.existsSync(clinkPath)) {
            shells.push({
                id: 'clink',
                name: 'CMD (clink)',
                command: 'cmd.exe',
                args: ['/k', clinkPath, 'inject'],
                env: {
                    // Tell clink not to emulate ANSI handling
                    WT_SESSION: '0',
                },
                icon: require('../icons/clink.svg'),
                shellType: 'cmd',
            })
        }
        shells.push(
            {
                id: 'cmd',
                name: 'CMD (stock)',
                command: 'cmd.exe',
                env: {},
                icon: require('../icons/cmd.svg'),
                shellType: 'cmd',
            },
        )

        const powershellPath = await this.findExecutable([
            `${process.env.SystemRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`,
            `${process.env.SystemRoot}\\System32\\powershell.exe`,
        ], 'powershell.exe')
        if (powershellPath) {
            shells.push({
                id: 'powershell',
                name: 'PowerShell',
                command: powershellPath,
                args: ['-nologo'],
                icon: require('../icons/powershell.svg'),
                env: this.getEnvironment(),
                shellType: 'powershell',
            })
        }

        return shells
    }
}
