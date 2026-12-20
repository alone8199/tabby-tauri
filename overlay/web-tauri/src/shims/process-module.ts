const proc = (window as any).process || {}
export const platform = proc.platform
export const env = proc.env
export const nextTick = proc.nextTick || ((fn: any, ...args: any[]) => Promise.resolve().then(() => fn(...args)))
export const cwd = proc.cwd || (() => '/')
export const versions = proc.versions || {}
export const version = proc.version || ''
export const argv = proc.argv || []
export const browser = true
export default proc
