const { timingSafeEqual } = require('node:crypto');

function parseHost(host) {
  if (typeof host !== 'string' || host.length > 255 || /[,\s/@\\]/.test(host)) return null;
  let url;
  try { url = new URL(`http://${host}`); } catch { return null; }
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null;
  return { hostname: url.hostname.toLowerCase(), port: url.port };
}

function isLoopbackHost(host, port) {
  const parsed = parseHost(host);
  if (!parsed || parsed.port !== String(port)) return false;
  return parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]';
}

function sameOriginRequest(req, port) {
  const host = req?.headers?.host;
  const origin = req?.headers?.origin;
  if (!isLoopbackHost(host, port) || typeof origin !== 'string' || origin.length > 512) return false;
  try {
    const url = new URL(origin);
    const parsedHost = parseHost(host);
    return url.protocol === 'http:' && !url.username && !url.password
      && url.hostname.toLowerCase() === parsedHost?.hostname
      && url.port === parsedHost?.port;
  } catch { return false; }
}

function hasSessionToken(expected, supplied) {
  if (typeof expected !== 'string' || typeof supplied !== 'string') return false;
  const left = Buffer.from(expected), right = Buffer.from(supplied);
  return left.length === right.length && left.length > 0 && timingSafeEqual(left, right);
}

module.exports = { isLoopbackHost, sameOriginRequest, hasSessionToken };
