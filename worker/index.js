import { EventEmitter } from 'node:events';
import orders from '../api/admin/orders.js';
import agentSend from '../api/meta/whatsapp/agent-send.js';
import consent from '../api/meta/whatsapp/consent.js';
import crm from '../api/meta/whatsapp/crm.js';
import onboarding from '../api/meta/whatsapp/onboarding.js';
import send from '../api/meta/whatsapp/send.js';
import tasks from '../api/meta/whatsapp/tasks.js';
import webhook from '../api/meta/whatsapp/webhook.js';
import produto from '../api/produto.js';
import qr from '../api/qr.js';
import selecao from '../api/selecao.js';
import sitemap from '../api/sitemap.js';

const routes = {
  '/api/admin/orders': orders,
  '/api/meta/whatsapp/agent-send': agentSend,
  '/api/meta/whatsapp/consent': consent,
  '/api/meta/whatsapp/crm': crm,
  '/api/meta/whatsapp/onboarding': onboarding,
  '/api/meta/whatsapp/send': send,
  '/api/meta/whatsapp/tasks': tasks,
  '/api/meta/whatsapp/webhook': webhook,
  '/api/produto': produto,
  '/api/qr': qr,
  '/api/selecao': selecao,
  '/api/sitemap': sitemap,
};

async function run(handler, request, env) {
  for (const [k, v] of Object.entries(env || {})) if (typeof v === 'string') process.env[k] = v;
  const url = new URL(request.url);
  const raw = Buffer.from(await request.arrayBuffer());
  const req = new EventEmitter();
  req.method = request.method;
  req.url = url.pathname + url.search;
  req.headers = Object.fromEntries(request.headers.entries());
  req.query = Object.fromEntries(url.searchParams.entries());
  try { req.body = raw.length ? JSON.parse(raw.toString('utf8')) : {}; } catch { req.body = {}; }
  req.rawBody = raw;
  req.destroy = () => {};
  let status = 200; const headers = new Headers(); let body = null; let resolveDone;
  const done = new Promise(r => { resolveDone = r; });
  const res = {
    setHeader: (k, v) => { headers.set(k, String(v)); return res; },
    getHeader: k => headers.get(k),
    status(c) { status = c; return res; },
    json(o) { headers.set('content-type', 'application/json'); body = JSON.stringify(o); resolveDone(); return res; },
    send(o) { body = typeof o==='object'&&o!==null&&!Buffer.isBuffer(o)?JSON.stringify(o):o; if(typeof o==='object')headers.set('content-type','application/json'); resolveDone(); return res; },
    end(o) { if (o !== undefined) body = o; resolveDone(); return res; },
  };
  Object.defineProperty(res, 'statusCode', { get: () => status, set: c => { status = c; } });
  req.res = res;
  const result = handler(req, res);
  // webhook reads raw stream
  queueMicrotask(() => { if (raw.length) req.emit('data', raw); req.emit('end'); });
  if (result instanceof Promise) result.catch(e => { status = 500; body = JSON.stringify({ error: String(e?.message || e) }); resolveDone(); });
  await done;
  if (body instanceof Response) return body;
  return new Response(body, { status, headers });
}

async function handle(request, env) {
  const url = new URL(request.url);
  let path = url.pathname.replace(/\/$/, '') || '/';
  const rewrites = [
    [/^\/p\/([^/]+)$/, '/api/produto', 'sku'],
    [/^\/s\/([^/]+)$/, '/api/selecao', 'ids'],
    [/^\/qr\/([^/]+)$/, '/api/qr', 'sku'],
  ];
  for (const [re, dest, key] of rewrites) {
    const m = path.match(re);
    if (m) { url.searchParams.set(key, decodeURIComponent(m[1])); path = dest;
      return run(routes[path], new Request(url, request), env); }
  }
  if (path === '/sitemap.xml') path = '/api/sitemap';
  if (path === '/status' || path.startsWith('/status/') || path === '/api/og-status' || path === '/api/og-selecao')
    return Response.redirect(new URL('/og-image.jpg', url), 302);
  const handler = routes[path];
  if (handler) return run(handler, request, env);
  return null;
}

export default {
  async fetch(request, env) {
    const handled = await handle(request, env);
    if (handled) return handled;
    const res = await env.ASSETS.fetch(request);
    // Soft-404: rota que não existe respondia 200 + home. A tela já avisa
    // "Esse link não existe"; agora o status também é 404 de verdade.
    // Rotas reais: /, /paginaN, /admin/*, /lab/* e arquivos com extensão.
    const path = new URL(request.url).pathname;
    const real = path === '/' || /^\/pagina\d*\/?$/i.test(path) || /^\/pagina\/\d+\/?$/i.test(path)
      || path.startsWith('/admin/') || path.startsWith('/lab/') || /\.[a-z0-9]+$/i.test(path);
    if (!real && res.status === 200) return new Response(res.body, { status: 404, headers: res.headers });
    return res;
  },
};
