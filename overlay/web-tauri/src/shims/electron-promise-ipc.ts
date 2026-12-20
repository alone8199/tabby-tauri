import { rpc } from '../bridge'

export const RendererProcessType = undefined as any

export default {
    send (channel: string, ...args: any[]): Promise<any> {
        return rpc(`promiseIpc.${channel}`, { args })
    },
}
