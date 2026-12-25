/** Minimal DevTools client for the app's WebView, with real touch input through adb. */
import { execFileSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const PORT = 9333;
const CORS = {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': '*',
    'access-control-allow-headers': '*, authorization',
    'access-control-expose-headers': '*',
};

export const adb = (...args) => execFileSync('adb', args, { maxBuffer: 64e6, stdio: ['ignore', 'pipe', 'ignore'] });
export const sh = (cmd) => adb('shell', cmd).toString().trim();

export async function until(what, fn, ms = 20000) {
    const end = Date.now() + ms;
    let last;
    while (Date.now() < end) {
        try {
            last = await fn();
            if (last) return last;
        } catch (e) {
            last = e.message;
        }
        await sleep(250);
    }
    throw new Error(`Timed out waiting for ${what} (last: ${last})`);
}

/**
 * Capacitor routes GET fetches through a URL that its native side answers, which DevTools can't
 * reliably intercept. In tests, request the real URL instead.
 */
function bypassNativeProxy() {
    const name = window.CapacitorWebFetch ? 'CapacitorWebFetch' : 'fetch';
    const original = window[name].bind(window);
    window[name] = (resource, options) => {
        const url = new URL(resource?.url ?? resource, location.href);
        const real = url.pathname.startsWith('/_capacitor_http_interceptor_') && url.searchParams.get('u');
        return real ? original(real, { ...options, credentials: 'omit' }) : original(resource, options);
    };
}

export class WebView {
    #id = 0;
    #calls = new Map();

    static async attach(pkg, { onRequest, onLog, beforeLoad }) {
        const target = await until(
            'the WebView',
            async () => {
                const pid = sh(`pidof ${pkg}`);
                adb('forward', `tcp:${PORT}`, `localabstract:webview_devtools_remote_${pid}`);
                const targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
                return targets.find((t) => t.url.startsWith('https://localhost'));
            },
            40000
        );
        const view = new WebView();
        view.offset = JSON.parse(target.description);
        view.ws = new WebSocket(target.webSocketDebuggerUrl);
        await new Promise((resolve, reject) => {
            view.ws.onopen = resolve;
            view.ws.onerror = () => reject(new Error('Could not attach to the WebView'));
        });
        view.ws.onmessage = (m) => view.#receive(JSON.parse(m.data), onRequest, onLog);
        view.ws.onclose = () => {
            for (const { reject } of view.#calls.values()) reject(new Error('The app went away'));
        };
        await view.send('Runtime.enable');
        await view.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
        await view.send('Page.enable');
        await view.send('Page.addScriptToEvaluateOnNewDocument', { source: `(${bypassNativeProxy})()` });
        // Interception only applies to documents loaded after it is switched on.
        await view.eval(beforeLoad);
        await view.eval(() => (window.__beforeReload = true));
        await view.send('Page.reload');
        await until('the reload', () => view.eval(() => !window.__beforeReload && document.readyState === 'complete'));
        return view;
    }

    close() {
        this.ws.close();
    }

    send(method, params = {}) {
        if (this.ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error('The app went away'));
        const id = ++this.#id;
        this.ws.send(JSON.stringify({ id, method, params }));
        return new Promise((resolve, reject) => this.#calls.set(id, { resolve, reject }));
    }

    #receive({ id, result, error, method, params }, onRequest, onLog) {
        if (id) {
            const call = this.#calls.get(id);
            this.#calls.delete(id);
            if (error) call?.reject(new Error(error.message));
            else call?.resolve(result);
        } else if (method === 'Fetch.requestPaused') {
            void this.#answer(params, onRequest);
        } else if (method === 'Runtime.exceptionThrown') {
            const d = params.exceptionDetails;
            onLog('exception', d.exception?.description || d.text);
        } else if (method === 'Runtime.consoleAPICalled') {
            onLog(params.type, params.args.map((a) => a.value ?? a.description ?? '').join(' '));
        }
    }

    async #answer({ requestId, request }, onRequest) {
        const reply = onRequest(request);
        const failed = () => {}; // The request may be gone already (navigation, seek).
        if (!reply) return this.send('Fetch.continueRequest', { requestId }).catch(failed);
        if (reply.offline)
            return this.send('Fetch.failRequest', { requestId, errorReason: 'InternetDisconnected' }).catch(failed);
        return this.send('Fetch.fulfillRequest', {
            requestId,
            responseCode: reply.status ?? 200,
            responseHeaders: Object.entries({ ...CORS, ...reply.headers }).map(([name, value]) => ({
                name,
                value: String(value),
            })),
            body: Buffer.from(reply.body ?? '').toString('base64'),
        }).catch(failed);
    }

    /** Runs fn(...args) in the page and returns its (awaited) result. */
    async eval(fn, ...args) {
        const { result, exceptionDetails } = await this.send('Runtime.evaluate', {
            expression: `(${fn})(...${JSON.stringify(args)})`,
            awaitPromise: true,
            returnByValue: true,
        });
        if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
        return result.value;
    }

    /**
     * Waits until the element is visible, still, and not covered by anything, then touches the
     * screen there. `text` narrows a selector to the first element containing it; `within` picks a child.
     */
    async tap(selector, { text = '', within = '' } = {}) {
        let previous = '';
        const point = await until(`tappable ${selector} ${text} ${within}`, async () => {
            const at = await this.eval(
                (sel, txt, child) => {
                    let el = [...document.querySelectorAll(sel)].find((e) => e.textContent.includes(txt));
                    if (el && child) el = el.querySelector(child);
                    if (!el) throw new Error('not in the page');
                    el.scrollIntoView({ block: 'center' });
                    const r = el.getBoundingClientRect();
                    if (!r.width || !r.height) throw new Error('not visible');
                    const x = r.left + r.width / 2;
                    const y = r.top + r.height / 2;
                    const top = document.elementFromPoint(x, y);
                    if (!top || !(el.contains(top) || top.contains(el)))
                        throw new Error(`covered by ${top?.id || top?.className || top?.tagName}`);
                    return { x: x * devicePixelRatio, y: y * devicePixelRatio };
                },
                selector,
                text,
                within
            );
            const key = JSON.stringify(at);
            const still = key === previous;
            previous = key;
            return still && at;
        });
        sh(`input tap ${Math.round(point.x + this.offset.screenX)} ${Math.round(point.y + this.offset.screenY)}`);
    }

    waitFor(selector, text = '') {
        return until(`${selector} ${text}`, () =>
            this.eval(
                (sel, txt) =>
                    [...document.querySelectorAll(sel)].some((e) => e.offsetParent && e.textContent.includes(txt)),
                selector,
                text
            )
        );
    }
}
