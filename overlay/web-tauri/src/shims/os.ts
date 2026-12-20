import { system } from './system'

export function platform (): string { return system.platform }
export function arch (): string { return system.arch }
export function type (): string { return system.platform === 'win32' ? 'Windows_NT' : (system.platform === 'darwin' ? 'Darwin' : 'Linux') }
export function release (): string { return system.release || '10.0.0' }
export function homedir (): string { return system.homedir }
export function tmpdir (): string { return system.tmpdir || '/tmp' }
export function hostname (): string { return system.hostname }
export function endianness (): string { return 'LE' }
export function EOL (): string { return system.platform === 'win32' ? '\r\n' : '\n' }
export function cpus (): any[] { return [{ model: 'CPU', speed: 2000 }] }
export function totalmem (): number { return 8 * 1024 * 1024 * 1024 }
export function freemem (): number { return 4 * 1024 * 1024 * 1024 }
export function userInfo (): any {
    return { username: system.username, homedir: system.homedir, shell: system.env.SHELL || '/bin/sh', uid: 1000, gid: 1000 }
}
export const constants = {
    errno: {},
    signals: { SIGHUP: 1, SIGINT: 2, SIGKILL: 9, SIGTERM: 15, SIGQUIT: 3, SIGSTOP: 19 },
    EOL: '\n',
}

export default {
    platform, arch, type, release, homedir, tmpdir, hostname, endianness, EOL, cpus, totalmem, freemem, userInfo, constants,
}
