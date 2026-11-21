/* ClimaLab — service worker (necessário para o app ser instalável)
   - Arquivos do app: busca primeiro na rede (sempre a versão nova); sem rede, usa a cópia guardada.
   - /api/*: NUNCA é guardado (dados ao vivo e dados de login não ficam no aparelho).
   Ao mudar arquivos do app, aumente o número da VERSAO. */
'use strict';
const VERSAO = 'climalab-v4';
const ARQUIVOS = [
  '/', '/app.js', '/vendor/qrcode.js', '/manifest.webmanifest',
  '/icones/icone-192.png', '/icones/icone-512.png', '/icones/favicon-64.png',
  '/fonts/jakarta-400.woff2', '/fonts/jakarta-500.woff2', '/fonts/jakarta-600.woff2',
  '/fonts/jakarta-700.woff2', '/fonts/jakarta-800.woff2',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSAO).then(c => c.addAll(ARQUIVOS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(chaves => Promise.all(chaves.filter(k => k !== VERSAO).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  e.respondWith(
    fetch(e.request)
      .then(resp => {
        if (resp.ok) { const copia = resp.clone(); caches.open(VERSAO).then(c => c.put(e.request, copia)); }
        return resp;
      })
      .catch(() => caches.match(e.request).then(r => r || (e.request.mode === 'navigate' ? caches.match('/') : undefined)))
  );
});
