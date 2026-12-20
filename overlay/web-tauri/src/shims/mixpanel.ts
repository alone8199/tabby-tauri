/* No-op analytics stub: Tabby's homeBase service imports mixpanel-node statically,
 * which drags in an entire HTTP/TLS stack that has no business in the webview. */
export function init (_token?: string, _config?: any): any {
    return { track: () => {}, track_pageview: () => {}, identify: () => {}, people: { set: () => {} }, register: () => {} }
}
export function track (..._args: any[]): void {}
