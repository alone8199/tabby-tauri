export class Socket {
    constructor (_opts?: any) { }
    connect (): void { throw new Error('net.Socket is not supported in the WebView') }
    on (): this { return this }
    once (): this { return this }
    end (): this { return this }
    write (): boolean { return false }
    destroy (): this { return this }
    setNoDelay (): void { }
    setTimeout (): void { }
    static isIP (): number { return 0 }
}

export function createServer (_listener?: any): any {
    throw new Error('net.createServer is not supported in the WebView')
}

export const isIP = (): number => 0

export default { Socket, createServer, isIP }
