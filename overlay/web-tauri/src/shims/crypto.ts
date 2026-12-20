/* Thin wrapper over crypto-browserify with the extra methods Tabby expects. */
// eslint-disable-next-line @typescript-eslint/no-var-requires
const cb = require('crypto-browserify')

function secureRandomBytes (size: number): any {
    const bytes = new Uint8Array(size)
    const c = (window as any).crypto || (window as any).msCrypto
    if (c && c.getRandomValues) {
        c.getRandomValues(bytes)
    } else {
        for (let i = 0; i < size; i++) { bytes[i] = Math.floor(Math.random() * 256) }
    }
    return (window as any).Buffer.from(bytes)
}

export const createHash = cb.createHash
export const createHmac = cb.createHmac
export const createCipheriv = cb.createCipheriv
export const createDecipheriv = cb.createDecipheriv
export const createSign = cb.createSign
export const createVerify = cb.createVerify
export const createDiffieHellman = cb.createDiffieHellman
export const createECDH = cb.createECDH
export const randomBytes = cb.randomBytes ? (size: number, cbk?: any) => {
    const out = secureRandomBytes(size)
    if (cbk) { cbk(null, out); return undefined }
    return out
} : secureRandomBytes
export const pbkdf2 = cb.pbkdf2
export const randomUUID = (): string => {
    const b = secureRandomBytes(16)
    b[6] = (b[6] & 0x0f) | 0x40
    b[8] = (b[8] & 0x3f) | 0x80
    const h = b.toString('hex')
    return `${h.substr(0, 8)}-${h.substr(8, 4)}-${h.substr(12, 4)}-${h.substr(16, 4)}-${h.substr(20, 12)}`
}
export function getHashes (): string[] {
    return ['sha1', 'sha224', 'sha256', 'sha384', 'sha512', 'md5', 'rmd160']
}
export function timingSafeEqual (a: any, b: any): boolean {
    const ba = (window as any).Buffer.from(a)
    const bb = (window as any).Buffer.from(b)
    return ba.equals(bb)
}
export const constants = cb.constants || {}

export default {
    createHash, createHmac, createCipheriv, createDecipheriv, randomBytes, pbkdf2, randomUUID, getHashes, timingSafeEqual, constants,
}
