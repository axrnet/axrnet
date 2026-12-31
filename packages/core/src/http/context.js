export class Context {
    request;
    url;
    params;
    route;
    responseHeaders = new Headers();
    requestId;
    container;
    values = new Map();
    constructor(request, route, options = {}) {
        this.request = request;
        this.url = new URL(request.url);
        this.params = route.params;
        this.route = route;
        this.container = options.container;
        this.requestId = options.requestId ?? createRequestId(request);
        this.responseHeaders.set('x-request-id', this.requestId);
    }
    get method() { return this.request.method.toUpperCase(); }
    get pathname() { return this.url.pathname; }
    json(data, init = {}) { return Response.json(data, init); }
    text(data, init = {}) {
        const headers = new Headers(init.headers);
        if (!headers.has('content-type'))
            headers.set('content-type', 'text/plain; charset=utf-8');
        return new Response(data, { ...init, headers });
    }
    redirect(location, status = 302) {
        return Response.redirect(location, status);
    }
    setHeader(name, value) { this.responseHeaders.set(name, value); }
    set(key, value) { this.values.set(key, value); }
    get(key) { return this.values.get(key); }
}
function createRequestId(request) {
    const supplied = request.headers.get('x-request-id');
    if (supplied && /^[A-Za-z0-9._-]{1,128}$/.test(supplied))
        return supplied;
    return globalThis.crypto.randomUUID();
}
//# sourceMappingURL=context.js.map