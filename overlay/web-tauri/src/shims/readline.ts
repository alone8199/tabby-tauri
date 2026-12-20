/* Minimal browser replacement for Node's `readline` (only the helpers used by
 * CLI-ish dependencies such as winston/cliff progress bars). */
import { EventEmitter } from 'events'

function out (stream: any, data: string): void {
    try {
        if (stream && typeof stream.write === 'function') { stream.write(data) }
    } catch (_) { }
}

/* Mirror Node's TTY helpers: emit ANSI sequences to the given output stream.
 * Tabby's terminal tab spinner (cli-spinner) relies on these to redraw the
 * current line instead of appending garbage to the terminal. */
export function clearLine (stream: any, dir?: number, cb?: () => void): void {
    out(stream, dir === -1 ? '\x1b[1K' : dir === 1 ? '\x1b[0K' : '\x1b[2K')
    if (typeof cb === 'function') { cb() }
}
export function clearScreenDown (stream: any, cb?: () => void): void {
    out(stream, '\x1b[0J')
    if (typeof cb === 'function') { cb() }
}
export function cursorTo (stream: any, x: number, y?: any, cb?: () => void): void {
    if (typeof y === 'function') { cb = y; y = undefined }
    if (typeof y === 'number') {
        out(stream, `\x1b[${(y | 0) + 1};${(x | 0) + 1}H`)
    } else {
        out(stream, `\x1b[${(x | 0) + 1}G`)
    }
    if (typeof cb === 'function') { cb() }
}
export function moveCursor (stream: any, dx: number, dy: number, cb?: () => void): void {
    if (dx < 0) { out(stream, `\x1b[${-dx}D`) } else if (dx > 0) { out(stream, `\x1b[${dx}C`) }
    if (dy < 0) { out(stream, `\x1b[${-dy}A`) } else if (dy > 0) { out(stream, `\x1b[${dy}B`) }
    if (typeof cb === 'function') { cb() }
}
export function emitKeypressEvents (..._args: any[]): void {}

export function createInterface (opts: any = {}): any {
    const rl: any = new EventEmitter()
    rl.question = (_q: string, cb: (a: string) => void) => {
        if (opts.input?.isTTY === false) { rl.close() }
        cb('')
    }
    rl.close = () => {}
    rl.write = () => {}
    rl.setPrompt = () => {}
    rl.prompt = () => {}
    rl.pause = () => rl
    rl.resume = () => rl
    return rl
}

export default { clearLine, clearScreenDown, cursorTo, moveCursor, emitKeypressEvents, createInterface }
