import * as fsp from './fs-promises'
import { syncRpc } from '../bridge'

export const stat = fsp.stat
export const lstat = fsp.lstat
export const readFile = fsp.readFile
export const writeFile = fsp.writeFile
export const readdir = fsp.readdir
export const realpath = fsp.realpath
export const mkdir = fsp.mkdir
export const unlink = fsp.unlink
export const rename = fsp.rename
export const access = fsp.access
export const appendFile = fsp.appendFile
export const copyFile = fsp.copyFile
export const rm = fsp.rm
export const rmdir = fsp.rmdir
export const chmod = async (_p: string, _mode: any): Promise<void> => { }
export async function exists (p: string): Promise<boolean> {
    return !!syncRpc('fs.existsSync', { path: String(p) })
}
export default { stat, lstat, readFile, writeFile, readdir, realpath, mkdir, unlink, rename, access, appendFile, copyFile, exists, chmod }
