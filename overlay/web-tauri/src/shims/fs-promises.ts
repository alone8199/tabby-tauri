import * as fs from './fs'

export const stat = fs.promises.stat
export const lstat = fs.promises.lstat
export const readFile = fs.promises.readFile
export const writeFile = fs.promises.writeFile
export const readdir = fs.promises.readdir
export const realpath = fs.promises.realpath
export const mkdir = fs.promises.mkdir
export const unlink = fs.promises.unlink
export const rename = fs.promises.rename
export const access = fs.promises.access
export const appendFile = fs.promises.appendFile
export const copyFile = fs.promises.copyFile
export const rmdir = (p: string, _opts?: any) => fs.promises.unlink(p)
export const rm = (p: string) => fs.promises.unlink(p)
export const mkdtemp = async (_prefix: string): Promise<string> => { throw new Error('mkdtemp is not supported') }
export const constants = fs.constants
export const open = async (_p: string): Promise<any> => { throw new Error('fs.open is not supported') }
export default { stat, lstat, readFile, writeFile, readdir, realpath, mkdir, unlink, rename, access, appendFile, copyFile, rmdir, rm, constants }
