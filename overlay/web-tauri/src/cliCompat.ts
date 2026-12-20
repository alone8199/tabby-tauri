/*
 * Lightweight replacement for app/lib/cli.ts `parseArgs` (which depends on
 * yargs and tries to load locale files from disk, unavailable in the WebView).
 * Produces the same argv shape for the CLI commands Tabby's handlers consume.
 */
export function parseCliArgs (argv: string[], cwd: string): any {
    const args = argv[0] && argv[0].includes('node') ? argv.slice(2) : argv.slice(1)
    const result: any = { _: [], debug: false, hidden: false }
    const positionals: string[] = []
    let escape = false
    let directoryOption: string | undefined

    for (let i = 0; i < args.length; i++) {
        const a = args[i]
        if (a === '--') {
            positionals.push(...args.slice(i + 1))
            break
        }
        if (a === '-d' || a === '--debug') {
            result.debug = true
        } else if (a.startsWith('--debug=')) {
            result.debug = a.substring(8) !== 'false'
        } else if (a === '--hidden') {
            result.hidden = true
        } else if (a.startsWith('--hidden=')) {
            result.hidden = a.substring(9) !== 'false'
        } else if (a === '-e' || a === '--escape') {
            escape = true
        } else if (a.startsWith('--escape=')) {
            escape = a.substring(9) !== 'false'
        } else if (a === '--directory' && i + 1 < args.length) {
            directoryOption = args[++i]
        } else if (a.startsWith('--directory=')) {
            directoryOption = a.substring(12)
        } else if (a === '--version' || a === '-v' || a === '--help' || a === '-h') {
            // Ignored in GUI mode
        } else {
            positionals.push(a)
        }
    }

    const op = positionals[0]
    if (!op) {
        result._ = []
        return result
    }

    switch (op) {
        case 'open':
            result._ = ['open']
            result.directory = positionals[1] ?? directoryOption ?? cwd
            break
        case 'run':
        case '/k':
            result._ = ['run']
            result.command = positionals.slice(1)
            break
        case 'profile':
            result._ = ['profile']
            result.profileName = positionals[1]
            break
        case 'paste':
            result._ = ['paste']
            result.escape = escape
            result.text = positionals.length > 1 ? positionals.slice(1).join(' ') : ''
            break
        case 'recent':
            result._ = ['recent']
            result.profileNumber = positionals[1] !== undefined ? Number(positionals[1]) : undefined
            break
        case 'quickConnect':
            result._ = ['quickConnect']
            result.providerId = positionals[1]
            result.query = positionals[2]
            break
        default:
            // Positional path / script (OpenPathCLIHandler)
            result._ = positionals
            break
    }
    return result
}
