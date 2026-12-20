/* `windows-native-registry` emulation backed by the sidecar (reg.exe on Windows). */
import { syncRpc } from '../bridge'

export const HK: Record<string, string> = {
    CR: 'HKCR',
    CU: 'HKCU',
    LM: 'HKLM',
    U: 'HKU',
    CC: 'HKCC',
    HKCR: 'HKCR',
    HKCU: 'HKCU',
    HKLM: 'HKLM',
    HKU: 'HKU',
    HKCC: 'HKCC',
}

export const REG: Record<string, string> = {
    SZ: 'REG_SZ',
    EXPAND_SZ: 'REG_EXPAND_SZ',
    BINARY: 'REG_BINARY',
    DWORD: 'REG_DWORD',
    MULTI_SZ: 'REG_MULTI_SZ',
    QWORD: 'REG_QWORD',
}

export function getRegistryKey (hive: any, keyPath: string): Record<string, { type: string, value: any }> | null {
    try {
        return syncRpc('winreg.getKey', { hive, path: keyPath })
    } catch (_) {
        return null
    }
}

export function getRegistryValue (hive: any, keyPath: string, name: string): any {
    const key = getRegistryKey(hive, keyPath)
    if (!key || !Object.prototype.hasOwnProperty.call(key, name)) {
        return null
    }
    return key[name] ? key[name].value : null
}

export function listRegistrySubkeys (hive: any, keyPath: string): string[] {
    try {
        return syncRpc('winreg.listSubkeys', { hive, path: keyPath }) || []
    } catch (_) {
        return []
    }
}

export function createRegistryKey (hive: any, keyPath: string): boolean {
    try { return !!syncRpc('winreg.createKey', { hive, path: keyPath }) } catch (_) { return false }
}

export function setRegistryValue (hive: any, keyPath: string, name: string, type: any, value: any): boolean {
    try { return !!syncRpc('winreg.setValue', { hive, path: keyPath, name, type, value }) } catch (_) { return false }
}

export function deleteRegistryKey (hive: any, keyPath: string): boolean {
    try { return !!syncRpc('winreg.deleteKey', { hive, path: keyPath }) } catch (_) { return false }
}

export function deleteRegistryValue (hive: any, keyPath: string, name: string): boolean {
    try { return !!syncRpc('winreg.deleteValue', { hive, path: keyPath, name }) } catch (_) { return false }
}

export default {
    HK, REG, getRegistryKey, getRegistryValue, listRegistrySubkeys, createRegistryKey, setRegistryValue, deleteRegistryKey, deleteRegistryValue,
}
