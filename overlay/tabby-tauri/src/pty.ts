import { rpc, onEvent, b64ToBytes } from '../../web-tauri/src/bridge'
import { ChildProcess, PTYInterface, PTYProxy } from 'tabby-local'

/**
 * PTY provider backed by the Node sidecar (node-pty over there).
 * Same contract as ElectronPTYInterface from tabby-electron.
 */
export class TauriPTYInterface extends PTYInterface {
    async spawn (...options: any[]): Promise<PTYProxy> {
        const [command, args, ptyOptions] = options
        const result = await rpc('pty.spawn', { command, args, options: ptyOptions })
        if (result.error) {
            throw new Error(result.error)
        }
        return new TauriPTYProxy(result.id)
    }

    async restore (id: string): Promise<TauriPTYProxy | null> {
        const exists = await rpc('pty.exists', { id })
        if (exists) {
            return new TauriPTYProxy(id)
        }
        return null
    }
}

export class TauriPTYProxy extends PTYProxy {
    private subscriptions: { event: string, unsubscribe: () => void }[] = []
    private truePID: Promise<number>

    constructor (
        private id: string,
    ) {
        super()
        this.truePID = new Promise(async (resolve) => {
            await new Promise(r => setTimeout(r, 2000))
            // Read the PID only now: on Windows, node-pty connects ConPTY asynchronously
            // and reports PID 0 until it has, which would hide every child process.
            let pid = await this.getPID()
            try {
                // Retrieve any possible single children now that shell has fully started
                let processes = await this.getChildProcessesInternal(pid)
                while (pid && processes.length === 1) {
                    if (!processes[0].pid) {
                        break
                    }
                    pid = processes[0].pid
                    processes = await this.getChildProcessesInternal(pid)
                }
            } finally {
                resolve(pid)
            }
        })
        this.truePID = this.truePID.catch(() => this.getPID())
    }

    getID (): string {
        return this.id
    }

    getTruePID (): Promise<number> {
        return this.truePID
    }

    async getPID (): Promise<number> {
        return (await rpc('pty.getPid', { id: this.id })) ?? 0
    }

    subscribe (event: string, handler: (..._: any[]) => void): void {
        const channel = `pty.${event}`
        if (event === 'data') {
            // Tell the sidecar we are listening now; it buffers output until then
            rpc('pty.start', { id: this.id }).catch(() => {})
        }
        const unsubscribe = onEvent(channel, msg => {
            if (msg.sessionId !== this.id) {
                return
            }
            if (event === 'data') {
                handler(b64ToBytes(msg.data))
            } else if (event === 'exit') {
                handler({ exitCode: msg.exitCode, signal: msg.signal })
            } else {
                handler()
            }
        })
        this.subscriptions.push({ event: channel, unsubscribe })
    }

    ackData (length: number): void {
        rpc('pty.ackData', { id: this.id, length }).catch(() => {})
    }

    unsubscribeAll (): void {
        for (const s of this.subscriptions) {
            s.unsubscribe()
        }
        this.subscriptions = []
    }

    async resize (columns: number, rows: number): Promise<void> {
        await rpc('pty.resize', { id: this.id, columns, rows }).catch(() => {})
    }

    async write (data: Buffer): Promise<void> {
        const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
        let binary = ''
        const chunk = 0x8000
        for (let i = 0; i < bytes.length; i += chunk) {
            binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk) as any)
        }
        rpc('pty.write', { id: this.id, data: btoa(binary) }).catch(() => {})
    }

    async kill (signal?: string): Promise<void> {
        await rpc('pty.kill', { id: this.id, signal }).catch(() => {})
    }

    async getChildProcesses (): Promise<ChildProcess[]> {
        return this.getChildProcessesInternal(await this.getTruePID())
    }

    async getChildProcessesInternal (truePID: number): Promise<ChildProcess[]> {
        if (!truePID) {
            return []
        }
        try {
            return await rpc('pty.childProcesses', { id: this.id })
        } catch (error) {
            console.warn('Could not list child processes:', error)
            return []
        }
    }

    async getWorkingDirectory (): Promise<string | null> {
        try {
            return await rpc('pty.cwd', { id: this.id })
        } catch (error) {
            return null
        }
    }
}