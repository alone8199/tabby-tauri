import { rpc } from '../bridge'

export interface ExecResult { stdout: string, stderr: string, code: number }

export function execFile (file: string, args: any, options?: any, callback?: any): void {
    if (typeof args === 'function') {
        callback = args
        args = []
        options = {}
    } else if (typeof options === 'function') {
        callback = options
        options = {}
    }
    rpc('app.execFile', { file, args: args || [], options: options || {} }).then(
        (r: any) => {
            const err: any = r.error ? new Error(r.error) : null
            if (err) {
                err.code = r.code
                err.stdout = r.stdout
                err.stderr = r.stderr
            }
            callback?.(err, r.stdout, r.stderr)
        },
        e => callback?.(e, '', ''),
    )
}

export function exec (command: string, options?: any, callback?: any): any {
    if (typeof options === 'function') {
        callback = options
        options = {}
    }
    const child: any = { pid: 0, kill: () => {} }
    rpc('app.execShell', { command, options: options || {} }).then(
        (r: any) => {
            const err: any = r.error ? new Error(r.error) : null
            callback?.(err, r.stdout, r.stderr)
        },
        e => callback?.(e, '', ''),
    )
    return child
}

export function spawn (_file: string, _args?: any, _options?: any): any {
    throw new Error('child_process.spawn is not supported in the WebView; use the sidecar')
}

export function execSync (_command: string): any {
    throw new Error('child_process.execSync is not supported in the WebView')
}

export function spawnSync (_file: string, _args?: any, _options?: any): any {
    return { status: 1, stdout: '', stderr: '', error: new Error('spawnSync is not supported in the WebView'), pid: 0, output: [null, '', ''] }
}

export default { execFile, exec, spawn, execSync, spawnSync }
