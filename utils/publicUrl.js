const { AsyncLocalStorage } = require('async_hooks');

const requestBase = new AsyncLocalStorage();

const configuredUrl = () => (process.env.SERVER_URL || '').replace(/\/+$/, '');

const bindRequestBase = (req, res, next) => {
    const host = req.headers.host || '';
    const isLocal = /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host);
    let base = configuredUrl();
    if (host && !isLocal) {
        const forwarded = req.headers['x-forwarded-proto'];
        const proto = (forwarded || req.protocol || 'http').split(',')[0].trim();
        base = `${proto}://${host}`.replace(/\/+$/, '');
    }
    requestBase.run(base, () => next());
};

const publicServerUrl = () => requestBase.getStore() || configuredUrl();

module.exports = { bindRequestBase, publicServerUrl };
