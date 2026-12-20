/* System information fetched from the Node sidecar at startup. */

export const system = {
    platform: 'linux' as string,
    arch: 'x64' as string,
    release: '' as string,
    homedir: '/' as string,
    tmpdir: '/tmp' as string,
    username: '' as string,
    hostname: '' as string,
    configDir: '' as string,
    configPath: '' as string,
    executable: '' as string,
    appVersion: '1.0.238' as string,
    env: {} as Record<string, string>,
    cwd: '/' as string,
}

export function applySystemInfo (info: any): void {
    Object.assign(system, info || {})
}