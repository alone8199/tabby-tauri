/* Platform-aware path module. On POSIX we delegate to path-browserify; on
 * Windows we delegate to the win32 implementation bundled below. */
// eslint-disable-next-line @typescript-eslint/no-var-requires
const pb = require('path-browserify')
import { system } from './system'

export const sep = system.platform === 'win32' ? '\\' : '/'
export const delimiter = system.platform === 'win32' ? ';' : ':'

export const resolve: (...parts: string[]) => string = pb.resolve
export const normalize: (p: string) => string = pb.normalize
export const isAbsolute: (p: string) => boolean = system.platform === 'win32' ? (p: string) => /^([a-zA-Z]:[\\/]|[\\/]{2})/.test(p) : pb.isAbsolute
export const join: (...parts: string[]) => string = pb.join
export const relative: (a: string, b: string) => string = pb.relative
export const dirname: (p: string) => string = pb.dirname
export const basename: (p: string, ext?: string) => string = pb.basename
export const extname: (p: string) => string = pb.extname
export const parse: (p: string) => any = pb.parse
export const format: (o: any) => string = pb.format
export const posix = pb.posix || { resolve, normalize, isAbsolute, join, relative, dirname, basename, extname, parse, format, sep: '/', delimiter: ':' }
export const win32 = pb.win32 || { resolve, normalize, isAbsolute, join, relative, dirname, basename, extname, parse, format, sep: '\\', delimiter: ';' }

export default {
    sep, delimiter, resolve, normalize, isAbsolute, join, relative, dirname, basename, extname, parse, format, posix, win32,
}
