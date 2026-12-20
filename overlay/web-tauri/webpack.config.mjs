import * as fs from 'fs'
import * as path from 'path'
import * as url from 'url'
import { createRequire } from 'module'
import wp from 'webpack'
import { AngularWebpackPlugin } from '@ngtools/webpack'
import { createEs2015LinkerPlugin } from '@angular/compiler-cli/linker/babel'

const __dirname = url.fileURLToPath(new URL('.', import.meta.url))
const require = createRequire(import.meta.url)
const up = (...p) => path.resolve(__dirname, '..', ...p)
const here = (...p) => path.resolve(__dirname, ...p)

const linkerPlugin = createEs2015LinkerPlugin({
    linkerJitMode: true,
    fileSystem: {
        resolve: path.resolve,
        exists: fs.existsSync,
        dirname: path.dirname,
        relative: path.relative,
        readFile: fs.readFileSync,
    },
})

function resolvePkg (name, extra = []) {
    const paths = [
        here('node_modules'),
        up('web', 'node_modules'),
        up('app', 'node_modules'),
        up('tabby-electron', 'node_modules'),
        up('tabby-ssh', 'node_modules'),
        up('tabby-local', 'node_modules'),
        up('node_modules'),
        ...extra,
    ]
    return require.resolve(name, { paths })
}

const alias = {
    // esm5 build of this package subclasses an ES2015 Angular class using __extends(), which throws in native ES classes
    'ngx-translate-messageformat-compiler$': up('tabby-core', 'node_modules', 'ngx-translate-messageformat-compiler', 'fesm2015', 'ngx-translate-messageformat-compiler.js'),
    'mixpanel$': path.join(__dirname, 'src/shims/mixpanel.ts'),
    // Original Tabby packages are compiled straight from source so that a
    // single bundle contains one copy of every DI token and class.
    'tabby-core': up('tabby-core', 'src', 'index.ts'),
    'tabby-terminal': up('tabby-terminal', 'src', 'index.ts'),
    'tabby-settings': up('tabby-settings', 'src', 'index.ts'),
    'tabby-local': up('tabby-local', 'src', 'index.ts'),
    'tabby-linkifier': up('tabby-linkifier', 'src', 'index.ts'),
    'tabby-community-color-schemes': up('tabby-community-color-schemes', 'src', 'index.ts'),
    'tabby-tauri': up('tabby-tauri', 'src', 'index.ts'),
    'tabby-ssh': up('tabby-ssh', 'src', 'index.ts'),
    'tabby-telnet': up('tabby-telnet', 'src', 'index.ts'),
    'tabby-serial': up('tabby-serial', 'src', 'index.ts'),
    'tabby-plugin-manager': up('tabby-plugin-manager', 'src', 'index.ts'),
    'tabby-auto-sudo-password': up('tabby-auto-sudo-password', 'src', 'index.ts'),

    // Electron API emulation backed by Tauri + the Node sidecar
    'electron$': here('src', 'shims', 'electron.ts'),
    '@electron/remote$': here('src', 'shims', 'electron-remote.ts'),
    'electron-promise-ipc$': here('src', 'shims', 'electron-promise-ipc.ts'),

    // Node core modules emulated over sidecar RPC
    'fs$': here('src', 'shims', 'fs.ts'),
    'fs/promises$': here('src', 'shims', 'fs-promises.ts'),
    'mz/fs$': here('src', 'shims', 'mz-fs.ts'),
    'mz/child_process$': here('src', 'shims', 'mz-child_process.ts'),
    'child_process$': here('src', 'shims', 'child_process.ts'),
    'os$': here('src', 'shims', 'os.ts'),
    'path$': here('src', 'shims', 'path.ts'),
    'net$': here('src', 'shims', 'net.ts'),
    'crypto$': here('src', 'shims', 'crypto.ts'),
    'keytar$': here('src', 'shims', 'keytar.ts'),
    'russh$': here('src', 'shims', 'russh.ts'),
    'fontmanager-redux$': here('src', 'shims', 'fontmanager-redux.ts'),
    'native-process-working-directory$': here('src', 'shims', 'misc-stubs.ts'),
    'macos-native-processlist$': here('src', 'shims', 'misc-stubs.ts'),
    'windows-native-registry$': here('src', 'shims', 'misc-stubs.ts'),
    '@tabby-gang/windows-process-tree': here('src', 'shims', 'misc-stubs.ts'),
    '@luminati-io/socksv5$': here('src', 'shims', 'misc-stubs.ts'),
    'tmp-promise$': here('src', 'shims', 'misc-stubs.ts'),
    'tmp$': here('src', 'shims', 'misc-stubs.ts'),
    '@serialport/bindings$': here('src', 'shims', 'misc-stubs.ts'),
    '@serialport/bindings-cpp$': here('src', 'shims', 'misc-stubs.ts'),
    'tls$': here('src', 'shims', 'misc-stubs.ts'),
    'dns$': here('src', 'shims', 'misc-stubs.ts'),
    'http$': here('src', 'shims', 'misc-stubs.ts'),
    'https$': here('src', 'shims', 'misc-stubs.ts'),
    'querystring$': here('src', 'shims', 'misc-stubs.ts'),
    'tty$': here('src', 'shims', 'misc-stubs.ts'),
    'module$': here('src', 'shims', 'misc-stubs.ts'),

    // Browserify replacements
    'stream$': resolvePkg('stream-browserify'),
    'util$': resolvePkg('util/util.js'),
    'assert$': resolvePkg('assert'),
    'buffer$': resolvePkg('buffer'),
    'events$': resolvePkg('events'),
    'url$': resolvePkg('url'),
    'zlib$': resolvePkg('browserify-zlib'),
    'constants$': resolvePkg('constants-browserify/constants.json'),
    'string_decoder$': resolvePkg('string_decoder'),
    'readline$': here('src', 'shims', 'readline.ts'),
    'process$': here('src', 'shims', 'process-module.ts'),
}

export default () => ({
    name: 'tabby-tauri-frontend',
    target: 'web',
    mode: process.env.TABBY_DEV ? 'development' : 'production',
    context: __dirname,
    entry: {
        bundle: here('src', 'entry.ts'),
    },
    devtool: process.env.TABBY_DEV ? 'source-map' : false,
    optimization: {
        minimize: false,
    },
    output: {
        path: here('dist'),
        filename: '[name].js',
        pathinfo: true,
        publicPath: 'auto',
    },
    resolve: {
        extensions: ['.ts', '.js'],
        modules: [
            'node_modules',
            here('node_modules'),
            up('app', 'node_modules'),
            up('web', 'node_modules'),
            up('tabby-electron', 'node_modules'),
            up('tabby-ssh', 'node_modules'),
            up('tabby-local', 'node_modules'),
            up('tabby-core', 'node_modules'),
            up('node_modules'),
        ],
        alias,
        fallback: {
            'process/browser': false,
            'fs': false,
        },
    },
    resolveLoader: {
        modules: [
            here('node_modules'),
            up('node_modules'),
            up('app', 'node_modules'),
        ],
    },
    ignoreWarnings: [/Failed to parse source map/, /Critical dependency/, /the request of a dependency is an expression/],
    module: {
        rules: [
            {
                test: /\.js$/,
                enforce: 'pre',
                use: {
                    loader: 'source-map-loader',
                    options: {
                        filterSourceMappingUrl: (url, resourcePath) => /node_modules/.test(resourcePath) && !resourcePath.includes('xterm') ? false : true,
                    },
                },
            },
            {
                test: /\.(m?)js$/,
                loader: 'babel-loader',
                options: {
                    plugins: [linkerPlugin],
                    compact: false,
                    cacheDirectory: true,
                },
                resolve: {
                    fullySpecified: false,
                },
            },
            {
                test: /\.ts$/,
                use: [{ loader: '@ngtools/webpack' }],
            },
            {
                test: /\.pug$/,
                use: [
                    'apply-loader',
                    { loader: 'pug-loader', options: { pretty: true } },
                ],
            },
            { test: /\.scss$/, use: ['@tabby-gang/to-string-loader', 'css-loader', 'sass-loader'], include: /(theme.*|component)\.scss/ },
            { test: /\.scss$/, use: ['style-loader', 'css-loader', 'sass-loader'], exclude: /(theme.*|component)\.scss/ },
            { test: /\.css$/, use: ['@tabby-gang/to-string-loader', 'css-loader'], include: /component\.css/ },
            { test: /\.css$/, use: ['style-loader', 'css-loader'], exclude: /component\.css/ },
            { test: /\.yaml$/, use: ['yaml-loader'] },
            { test: /\.svg/, use: ['svg-inline-loader'] },
            {
                test: /\.(eot|otf|woff|woff2|ogg)(\?v=[0-9]\.[0-9]\.[0-9])?$/,
                type: 'asset',
            },
            { test: /\.ttf$/, type: 'asset/inline' },
            {
                test: /\.po$/,
                use: [
                    { loader: 'json-loader' },
                    { loader: 'po-gettext-loader' },
                ],
            },
            {
                test: /\.(png|jpg|jpeg|gif)(\?v=[0-9]\.[0-9]\.[0-9])?$/,
                type: 'asset',
            },
            { test: /[\\/]schemes[\\/]/, type: 'asset/source' },
            { test: /lib[\\/]xterm-addon-image-worker\.js$/i, type: 'asset/source' },
        ],
    },
    externals: [],
    plugins: [
        new wp.NormalModuleReplacementPlugin(/^node:/, resource => {
            resource.request = resource.request.replace(/^node:/, '')
        }),
        new AngularWebpackPlugin({
            tsconfig: here('tsconfig.json'),
            directTemplateLoading: false,
            jitMode: true,
        }),
        {
            // Emit the Tauri entry page (preload polyfills + bundle.js) into dist/
            apply (compiler) {
                compiler.hooks.thisCompilation.tap('TabbyIndexHtml', compilation => {
                    compilation.hooks.processAssets.tap(
                        { name: 'TabbyIndexHtml', stage: wp.Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL },
                        () => {
                            compilation.fileDependencies.add(here('index.html'))
                            compilation.emitAsset('index.html', new wp.sources.RawSource(fs.readFileSync(here('index.html'))))
                        },
                    )
                })
            },
        },
    ],
})