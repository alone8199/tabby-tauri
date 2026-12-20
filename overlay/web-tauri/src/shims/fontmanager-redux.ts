import { syncRpc } from '../bridge'

export function getAvailableFontsSync (): any[] {
    try {
        const fonts: string[] = syncRpc('fonts.list') || []
        return fonts.map(f => ({ family: f, name: f, path: '', style: 'Regular' }))
    } catch (e) {
        return []
    }
}

export function getAvailableFonts (cb: (fonts: any[]) => void): void {
    cb(getAvailableFontsSync())
}

export default { getAvailableFonts, getAvailableFontsSync }
