/* Platform-aware path module mirroring Node's `path` (posix + win32).
 * On POSIX we delegate to path-browserify; on Windows we use a full port of
 * Node's win32 implementation so drive letters, backslashes and UNC paths
 * behave exactly like the original Electron app. */
// eslint-disable-next-line @typescript-eslint/no-var-requires
const pb = require('path-browserify')
import { system } from './system'

function isWin (): boolean {
    try {
        const p = (globalThis as any).process
        if (p && typeof p.platform === 'string') {
            return p.platform === 'win32'
        }
    } catch (_) { }
    return system.platform === 'win32'
}

const CHAR_UPPER_A = 65
const CHAR_LOWER_A = 97
const CHAR_UPPER_Z = 90
const CHAR_LOWER_Z = 122
const CHAR_DOT = 46
const CHAR_SLASH = 47
const CHAR_BACKSLASH = 92
const CHAR_COLON = 58
const CHAR_QUESTION = 63

function isSep (code: number): boolean {
    return code === CHAR_SLASH || code === CHAR_BACKSLASH
}

function isDeviceRoot (code: number): boolean {
    return (code >= CHAR_UPPER_A && code <= CHAR_UPPER_Z) || (code >= CHAR_LOWER_A && code <= CHAR_LOWER_Z)
}

function cwdWin (): string {
    try {
        const p = (globalThis as any).process
        if (p && typeof p.cwd === 'function') {
            const c = p.cwd()
            if (typeof c === 'string' && c && !(c === '/' && system.cwd && system.cwd.length > 1)) {
                return c
            }
        }
    } catch (_) { }
    if (system.cwd && system.cwd.length > 1) {
        return system.cwd
    }
    return 'C:\\'
}

function normalizeString (p: string, allowAboveRoot: boolean, separator: string, sepFn: (code: number) => boolean): string {
    let res = ''
    let lastSegmentLength = 0
    let lastSlash = -1
    let dots = 0
    let code = 0
    for (let i = 0; i <= p.length; ++i) {
        if (i < p.length) {
            code = p.charCodeAt(i)
        } else if (sepFn(code)) {
            break
        } else {
            code = CHAR_SLASH
        }

        if (sepFn(code)) {
            if (lastSlash === i - 1 || dots === 1) {
                // NOOP
            } else if (dots === 2) {
                if (res.length < 2 || lastSegmentLength !== 2 ||
                    res.charCodeAt(res.length - 1) !== CHAR_DOT ||
                    res.charCodeAt(res.length - 2) !== CHAR_DOT) {
                    if (res.length > 2) {
                        const lastSlashIndex = res.lastIndexOf(separator)
                        if (lastSlashIndex === -1) {
                            res = ''
                            lastSegmentLength = 0
                        } else {
                            res = res.slice(0, lastSlashIndex)
                            lastSegmentLength = res.length - 1 - res.lastIndexOf(separator)
                        }
                        lastSlash = i
                        dots = 0
                        continue
                    } else if (res.length !== 0) {
                        res = ''
                        lastSegmentLength = 0
                        lastSlash = i
                        dots = 0
                        continue
                    }
                }
                if (allowAboveRoot) {
                    res += res.length > 0 ? `${separator}..` : '..'
                    lastSegmentLength = 2
                }
            } else {
                if (res.length > 0) {
                    res += `${separator}${p.slice(lastSlash + 1, i)}`
                } else {
                    res = p.slice(lastSlash + 1, i)
                }
                lastSegmentLength = i - lastSlash - 1
            }
            lastSlash = i
            dots = 0
        } else if (code === CHAR_DOT && dots !== -1) {
            ++dots
        } else {
            dots = -1
        }
    }
    return res
}

function winResolve (...args: string[]): string {
    let resolvedDevice = ''
    let resolvedTail = ''
    let resolvedAbsolute = false

    for (let i = args.length - 1; i >= -1; i--) {
        let p: string
        if (i >= 0) {
            p = args[i]
            if (typeof p !== 'string') {
                throw new TypeError(`The "paths[${i}]" argument must be of type string`)
            }
            if (p.length === 0) {
                continue
            }
        } else if (resolvedDevice.length === 0) {
            p = cwdWin()
        } else {
            let envCwd: string | undefined
            try { envCwd = (globalThis as any).process?.env?.[`=${resolvedDevice}`] } catch (_) { }
            p = envCwd || cwdWin()
            if (p === undefined || (p.slice(0, 2).toLowerCase() !== resolvedDevice.toLowerCase() && p.charCodeAt(2) === CHAR_BACKSLASH)) {
                p = `${resolvedDevice}\\`
            }
        }

        const len = p.length
        let rootEnd = 0
        let device = ''
        let isAbsolute = false
        const code = p.charCodeAt(0)

        if (len === 1) {
            if (isSep(code)) {
                rootEnd = 1
                isAbsolute = true
            }
        } else if (isSep(code)) {
            isAbsolute = true

            if (isSep(p.charCodeAt(1))) {
                let j = 2
                let last = j
                while (j < len && !isSep(p.charCodeAt(j))) {
                    j++
                }
                if (j < len && j !== last) {
                    const firstPart = p.slice(last, j)
                    last = j
                    while (j < len && isSep(p.charCodeAt(j))) {
                        j++
                    }
                    if (j < len && j !== last) {
                        last = j
                        while (j < len && !isSep(p.charCodeAt(j))) {
                            j++
                        }
                        if (j === len || j !== last) {
                            device = `\\\\${firstPart}\\${p.slice(last, j)}`
                            rootEnd = j
                        }
                    }
                }
            } else {
                rootEnd = 1
            }
        } else if (isDeviceRoot(code) && p.charCodeAt(1) === CHAR_COLON) {
            device = p.slice(0, 2)
            rootEnd = 2
            if (len > 2 && isSep(p.charCodeAt(2))) {
                isAbsolute = true
                rootEnd = 3
            }
        }

        if (device.length > 0) {
            if (resolvedDevice.length > 0) {
                if (device.toLowerCase() !== resolvedDevice.toLowerCase()) {
                    continue
                }
            } else {
                resolvedDevice = device
            }
        }

        if (resolvedAbsolute) {
            if (resolvedDevice.length > 0) {
                break
            }
        } else {
            resolvedTail = `${p.slice(rootEnd)}\\${resolvedTail}`
            resolvedAbsolute = isAbsolute
            if (isAbsolute && resolvedDevice.length > 0) {
                break
            }
        }
    }

    resolvedTail = normalizeString(resolvedTail, !resolvedAbsolute, '\\', isSep)

    return resolvedAbsolute
        ? `${resolvedDevice}\\${resolvedTail}`
        : `${resolvedDevice}${resolvedTail}` || '.'
}

function winNormalize (p: string): string {
    const len = p.length
    if (len === 0) {
        return '.'
    }
    let rootEnd = 0
    let device: string | undefined
    let isAbsolute = false
    const code = p.charCodeAt(0)

    if (len === 1) {
        return code === CHAR_SLASH ? '\\' : p
    }
    if (isSep(code)) {
        isAbsolute = true
        if (isSep(p.charCodeAt(1))) {
            let j = 2
            let last = j
            while (j < len && !isSep(p.charCodeAt(j))) {
                j++
            }
            if (j < len && j !== last) {
                const firstPart = p.slice(last, j)
                last = j
                while (j < len && isSep(p.charCodeAt(j))) {
                    j++
                }
                if (j < len && j !== last) {
                    last = j
                    while (j < len && !isSep(p.charCodeAt(j))) {
                        j++
                    }
                    if (j === len) {
                        return `\\\\${firstPart}\\${p.slice(last)}\\`
                    }
                    if (j !== last) {
                        device = `\\\\${firstPart}\\${p.slice(last, j)}`
                        rootEnd = j
                    }
                }
            }
        } else {
            rootEnd = 1
        }
    } else if (isDeviceRoot(code) && p.charCodeAt(1) === CHAR_COLON) {
        device = p.slice(0, 2)
        rootEnd = 2
        if (len > 2 && isSep(p.charCodeAt(2))) {
            isAbsolute = true
            rootEnd = 3
        }
    }

    let tail = rootEnd < len ? normalizeString(p.slice(rootEnd), !isAbsolute, '\\', isSep) : ''
    if (tail.length === 0 && !isAbsolute) {
        tail = '.'
    }
    if (tail.length > 0 && isSep(p.charCodeAt(len - 1))) {
        tail += '\\'
    }
    if (device === undefined) {
        return isAbsolute ? `\\${tail}` : tail
    }
    return isAbsolute ? `${device}\\${tail}` : `${device}${tail}`
}

function winIsAbsolute (p: string): boolean {
    const len = p.length
    if (len === 0) {
        return false
    }
    const code = p.charCodeAt(0)
    return isSep(code) || (len > 2 && isDeviceRoot(code) && p.charCodeAt(1) === CHAR_COLON && isSep(p.charCodeAt(2)))
}

function winJoin (...args: string[]): string {
    if (args.length === 0) {
        return '.'
    }
    let joined: string | undefined
    let firstPart = ''
    for (let i = 0; i < args.length; ++i) {
        const arg = args[i]
        if (typeof arg !== 'string') {
            throw new TypeError(`The "paths[${i}]" argument must be of type string`)
        }
        if (arg.length > 0) {
            if (joined === undefined) {
                joined = firstPart = arg
            } else {
                joined += `\\${arg}`
            }
        }
    }
    if (joined === undefined) {
        return '.'
    }
    let needsReplace = true
    let slashCount = 0
    if (isSep(firstPart.charCodeAt(0))) {
        ++slashCount
        const firstLen = firstPart.length
        if (firstLen > 1 && isSep(firstPart.charCodeAt(1))) {
            ++slashCount
            if (firstLen > 2) {
                if (isSep(firstPart.charCodeAt(2))) {
                    ++slashCount
                } else {
                    needsReplace = false
                }
            }
        }
    }
    if (needsReplace) {
        while (slashCount < joined.length && isSep(joined.charCodeAt(slashCount))) {
            slashCount++
        }
        if (slashCount >= 2) {
            joined = `\\${joined.slice(slashCount)}`
        }
    }
    return winNormalize(joined)
}

function winRelative (from: string, to: string): string {
    if (from === to) {
        return ''
    }
    const fromOrig = winResolve(from)
    const toOrig = winResolve(to)
    if (fromOrig === toOrig) {
        return ''
    }
    from = fromOrig.toLowerCase()
    to = toOrig.toLowerCase()
    if (from === to) {
        return ''
    }
    if (fromOrig.length !== from.length || toOrig.length !== to.length) {
        const fromSplit = fromOrig.split('\\')
        const toSplit = toOrig.split('\\')
        if (fromSplit[fromSplit.length - 1] === '') {
            fromSplit.pop()
        }
        if (toSplit[toSplit.length - 1] === '') {
            toSplit.pop()
        }
        const fromLen = fromSplit.length
        const toLen = toSplit.length
        const length = fromLen < toLen ? fromLen : toLen
        let i = 0
        for (; i < length; i++) {
            if (fromSplit[i].toLowerCase() !== toSplit[i].toLowerCase()) {
                break
            }
        }
        if (i === 0) {
            return toOrig
        } else if (i === length) {
            if (toLen > length) {
                return toSplit.slice(i).join('\\')
            }
            if (fromLen > length) {
                return '..\\'.repeat(fromLen - 1 - i) + '..'
            }
            return ''
        }
        return '..\\'.repeat(fromLen - i) + toSplit.slice(i).join('\\')
    }

    let fromStart = 0
    while (fromStart < from.length && from.charCodeAt(fromStart) === CHAR_BACKSLASH) {
        fromStart++
    }
    let fromEnd = from.length
    while (fromEnd - 1 > fromStart && from.charCodeAt(fromEnd - 1) === CHAR_BACKSLASH) {
        fromEnd--
    }
    const fromLen = fromEnd - fromStart

    let toStart = 0
    while (toStart < to.length && to.charCodeAt(toStart) === CHAR_BACKSLASH) {
        toStart++
    }
    let toEnd = to.length
    while (toEnd - 1 > toStart && to.charCodeAt(toEnd - 1) === CHAR_BACKSLASH) {
        toEnd--
    }
    const toLen = toEnd - toStart

    const length = fromLen < toLen ? fromLen : toLen
    let lastCommonSep = -1
    let i = 0
    for (; i < length; i++) {
        const fromCode = from.charCodeAt(fromStart + i)
        if (fromCode !== to.charCodeAt(toStart + i)) {
            break
        } else if (fromCode === CHAR_BACKSLASH) {
            lastCommonSep = i
        }
    }
    if (i !== length) {
        if (lastCommonSep === -1) {
            return toOrig
        }
    } else {
        if (toLen > length) {
            if (to.charCodeAt(toStart + i) === CHAR_BACKSLASH) {
                return toOrig.slice(toStart + i + 1)
            }
            if (i === 2) {
                return toOrig.slice(toStart + i)
            }
        }
        if (fromLen > length) {
            if (from.charCodeAt(fromStart + i) === CHAR_BACKSLASH) {
                lastCommonSep = i
            } else if (i === 2) {
                lastCommonSep = 3
            }
        }
        if (lastCommonSep === -1) {
            lastCommonSep = 0
        }
    }
    let out = ''
    for (i = fromStart + lastCommonSep + 1; i <= fromEnd; ++i) {
        if (i === fromEnd || from.charCodeAt(i) === CHAR_BACKSLASH) {
            out += out.length === 0 ? '..' : '\\..'
        }
    }
    toStart += lastCommonSep
    if (out.length > 0) {
        return `${out}${toOrig.slice(toStart, toEnd)}`
    }
    if (toOrig.charCodeAt(toStart) === CHAR_BACKSLASH) {
        ++toStart
    }
    return toOrig.slice(toStart, toEnd)
}

function winToNamespacedPath (p: string): string {
    if (typeof p !== 'string' || p.length === 0) {
        return p
    }
    const resolvedPath = winResolve(p)
    if (resolvedPath.length <= 2) {
        return p
    }
    if (resolvedPath.charCodeAt(0) === CHAR_BACKSLASH) {
        if (resolvedPath.charCodeAt(1) === CHAR_BACKSLASH) {
            const code = resolvedPath.charCodeAt(2)
            if (code !== CHAR_QUESTION && code !== CHAR_DOT) {
                return `\\\\?\\UNC\\${resolvedPath.slice(2)}`
            }
        }
    } else if (isDeviceRoot(resolvedPath.charCodeAt(0)) && resolvedPath.charCodeAt(1) === CHAR_COLON && resolvedPath.charCodeAt(2) === CHAR_BACKSLASH) {
        return `\\\\?\\${resolvedPath}`
    }
    return resolvedPath
}

function winDirname (p: string): string {
    const len = p.length
    if (len === 0) {
        return '.'
    }
    let rootEnd = -1
    let offset = 0
    const code = p.charCodeAt(0)

    if (len === 1) {
        return isSep(code) ? p : '.'
    }

    if (isSep(code)) {
        rootEnd = offset = 1
        if (isSep(p.charCodeAt(1))) {
            let j = 2
            let last = j
            while (j < len && !isSep(p.charCodeAt(j))) {
                j++
            }
            if (j < len && j !== last) {
                last = j
                while (j < len && isSep(p.charCodeAt(j))) {
                    j++
                }
                if (j < len && j !== last) {
                    last = j
                    while (j < len && !isSep(p.charCodeAt(j))) {
                        j++
                    }
                    if (j === len) {
                        return p
                    }
                    if (j !== last) {
                        rootEnd = offset = j + 1
                    }
                }
            }
        }
    } else if (isDeviceRoot(code) && p.charCodeAt(1) === CHAR_COLON) {
        rootEnd = len > 2 && isSep(p.charCodeAt(2)) ? 3 : 2
        offset = rootEnd
    }

    let end = -1
    let matchedSlash = true
    for (let i = len - 1; i >= offset; --i) {
        if (isSep(p.charCodeAt(i))) {
            if (!matchedSlash) {
                end = i
                break
            }
        } else {
            matchedSlash = false
        }
    }
    if (end === -1) {
        if (rootEnd === -1) {
            return '.'
        }
        end = rootEnd
    }
    return p.slice(0, end)
}

function winBasename (p: string, suffix?: string): string {
    let start = 0
    let end = -1
    let matchedSlash = true

    if (p.length >= 2 && isDeviceRoot(p.charCodeAt(0)) && p.charCodeAt(1) === CHAR_COLON) {
        start = 2
    }

    if (suffix !== undefined && suffix.length > 0 && suffix.length <= p.length) {
        if (suffix === p) {
            return ''
        }
        let extIdx = suffix.length - 1
        let firstNonSlashEnd = -1
        for (let i = p.length - 1; i >= start; --i) {
            const code = p.charCodeAt(i)
            if (isSep(code)) {
                if (!matchedSlash) {
                    start = i + 1
                    break
                }
            } else {
                if (firstNonSlashEnd === -1) {
                    matchedSlash = false
                    firstNonSlashEnd = i + 1
                }
                if (extIdx >= 0) {
                    if (code === suffix.charCodeAt(extIdx)) {
                        if (--extIdx === -1) {
                            end = i
                        }
                    } else {
                        extIdx = -1
                        end = firstNonSlashEnd
                    }
                }
            }
        }
        if (start === end) {
            end = firstNonSlashEnd
        } else if (end === -1) {
            end = p.length
        }
        return p.slice(start, end)
    }

    for (let i = p.length - 1; i >= start; --i) {
        if (isSep(p.charCodeAt(i))) {
            if (!matchedSlash) {
                start = i + 1
                break
            }
        } else if (end === -1) {
            matchedSlash = false
            end = i + 1
        }
    }
    if (end === -1) {
        return ''
    }
    return p.slice(start, end)
}

function winExtname (p: string): string {
    let start = 0
    let startDot = -1
    let startPart = 0
    let end = -1
    let matchedSlash = true
    let preDotState = 0

    if (p.length >= 2 && p.charCodeAt(1) === CHAR_COLON && isDeviceRoot(p.charCodeAt(0))) {
        start = startPart = 2
    }

    for (let i = p.length - 1; i >= start; --i) {
        const code = p.charCodeAt(i)
        if (isSep(code)) {
            if (!matchedSlash) {
                startPart = i + 1
                break
            }
            continue
        }
        if (end === -1) {
            matchedSlash = false
            end = i + 1
        }
        if (code === CHAR_DOT) {
            if (startDot === -1) {
                startDot = i
            } else if (preDotState !== 1) {
                preDotState = 1
            }
        } else if (startDot !== -1) {
            preDotState = -1
        }
    }

    if (startDot === -1 || end === -1 || preDotState === 0 ||
        (preDotState === 1 && startDot === end - 1 && startDot === startPart + 1)) {
        return ''
    }
    return p.slice(startDot, end)
}

function formatExt (ext: string | undefined): string {
    return ext ? `${ext[0] === '.' ? '' : '.'}${ext}` : ''
}

function formatImpl (sep: string, pathObject: any): string {
    if (pathObject === null || typeof pathObject !== 'object') {
        throw new TypeError('The "pathObject" argument must be of type object')
    }
    const dir = pathObject.dir || pathObject.root
    const base = pathObject.base || `${pathObject.name || ''}${formatExt(pathObject.ext)}`
    if (!dir) {
        return base
    }
    return dir === pathObject.root ? `${dir}${base}` : `${dir}${sep}${base}`
}

function winFormat (pathObject: any): string {
    return formatImpl('\\', pathObject)
}

function winParse (p: string): any {
    const ret = { root: '', dir: '', base: '', ext: '', name: '' }
    if (p.length === 0) {
        return ret
    }
    const len = p.length
    let rootEnd = 0
    let code = p.charCodeAt(0)

    if (len === 1) {
        if (isSep(code)) {
            ret.root = ret.dir = p
            return ret
        }
        ret.base = ret.name = p
        return ret
    }
    if (isSep(code)) {
        rootEnd = 1
        if (isSep(p.charCodeAt(1))) {
            let j = 2
            let last = j
            while (j < len && !isSep(p.charCodeAt(j))) {
                j++
            }
            if (j < len && j !== last) {
                last = j
                while (j < len && isSep(p.charCodeAt(j))) {
                    j++
                }
                if (j < len && j !== last) {
                    last = j
                    while (j < len && !isSep(p.charCodeAt(j))) {
                        j++
                    }
                    if (j === len) {
                        rootEnd = j
                    } else if (j !== last) {
                        rootEnd = j + 1
                    }
                }
            }
        }
    } else if (isDeviceRoot(code) && p.charCodeAt(1) === CHAR_COLON) {
        if (len <= 2) {
            ret.root = ret.dir = p
            return ret
        }
        rootEnd = 2
        if (isSep(p.charCodeAt(2))) {
            if (len === 3) {
                ret.root = ret.dir = p
                return ret
            }
            rootEnd = 3
        }
    }
    if (rootEnd > 0) {
        ret.root = p.slice(0, rootEnd)
    }

    let startDot = -1
    let startPart = rootEnd
    let end = -1
    let matchedSlash = true
    let i = len - 1
    let preDotState = 0

    for (; i >= rootEnd; --i) {
        code = p.charCodeAt(i)
        if (isSep(code)) {
            if (!matchedSlash) {
                startPart = i + 1
                break
            }
            continue
        }
        if (end === -1) {
            matchedSlash = false
            end = i + 1
        }
        if (code === CHAR_DOT) {
            if (startDot === -1) {
                startDot = i
            } else if (preDotState !== 1) {
                preDotState = 1
            }
        } else if (startDot !== -1) {
            preDotState = -1
        }
    }

    if (end !== -1) {
        if (startDot === -1 || preDotState === 0 ||
            (preDotState === 1 && startDot === end - 1 && startDot === startPart + 1)) {
            ret.base = ret.name = p.slice(startPart, end)
        } else {
            ret.name = p.slice(startPart, startDot)
            ret.base = p.slice(startPart, end)
            ret.ext = p.slice(startDot, end)
        }
    }

    if (startPart > 0 && startPart !== rootEnd) {
        ret.dir = p.slice(0, startPart - 1)
    } else {
        ret.dir = ret.root
    }

    return ret
}

export const win32 = {
    sep: '\\',
    delimiter: ';',
    resolve: winResolve,
    normalize: winNormalize,
    isAbsolute: winIsAbsolute,
    join: winJoin,
    relative: winRelative,
    toNamespacedPath: winToNamespacedPath,
    dirname: winDirname,
    basename: winBasename,
    extname: winExtname,
    format: winFormat,
    parse: winParse,
}

export const posix = {
    sep: '/',
    delimiter: ':',
    resolve: (...args: string[]) => pb.resolve(...args),
    normalize: (p: string) => pb.normalize(p),
    isAbsolute: (p: string) => pb.isAbsolute(p),
    join: (...args: string[]) => pb.join(...args),
    relative: (a: string, b: string) => pb.relative(a, b),
    toNamespacedPath: (p: string) => p,
    dirname: (p: string) => pb.dirname(p),
    basename: (p: string, ext?: string) => pb.basename(p, ext),
    extname: (p: string) => pb.extname(p),
    format: (o: any) => pb.format(o),
    parse: (p: string) => pb.parse(p),
}

export const sep = isWin() ? '\\' : '/'
export const delimiter = isWin() ? ';' : ':'

export const resolve = (...args: string[]): string => isWin() ? winResolve(...args) : pb.resolve(...args)
export const normalize = (p: string): string => isWin() ? winNormalize(p) : pb.normalize(p)
export const isAbsolute = (p: string): boolean => isWin() ? winIsAbsolute(p) : pb.isAbsolute(p)
export const join = (...args: string[]): string => isWin() ? winJoin(...args) : pb.join(...args)
export const relative = (a: string, b: string): string => isWin() ? winRelative(a, b) : pb.relative(a, b)
export const toNamespacedPath = (p: string): string => isWin() ? winToNamespacedPath(p) : p
export const dirname = (p: string): string => isWin() ? winDirname(p) : pb.dirname(p)
export const basename = (p: string, ext?: string): string => isWin() ? winBasename(p, ext) : pb.basename(p, ext)
export const extname = (p: string): string => isWin() ? winExtname(p) : pb.extname(p)
export const parse = (p: string): any => isWin() ? winParse(p) : pb.parse(p)
export const format = (o: any): string => isWin() ? winFormat(o) : pb.format(o)

export default {
    sep, delimiter, resolve, normalize, isAbsolute, join, relative, toNamespacedPath, dirname, basename, extname, parse, format, posix, win32,
}
