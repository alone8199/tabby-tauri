import { rpc } from '../bridge'

export function execFile (file: string, args?: string[], options?: any): Promise<[string, string]> {
    return rpc('app.execFile', { file, args: args || [], options: options || {} }).then((r: any) => {
        if (r.error) {
            const err: any = new Error(r.error)
            err.code = r.code
            err.stdout = r.stdout
            err.stderr = r.stderr
            throw err
        }
        return [r.stdout || '', r.stderr || ''] as [string, string]
    })
}

export function exec (command: string, options?: any): Promise<[string, string]> {
    return rpc('app.execShell', { command, options: options || {} }).then((r: any) => {
        if (r.error) {
            const err: any = new Error(r.error)
            err.code = r.code
            err.stdout = r.stdout
            err.stderr = r.stderr
            throw err
        }
        return [r.stdout || '', r.stderr || ''] as [string, string]
    })
}

export default { execFile, exec }
