/*
  ClimaLab - Servidor da Estação Meteorológica
  =============================================
  Node.js 18+ — sem dependências externas.

  Duas portas, por segurança:
   - PORTA_APP (3000): app web + API do app. Exige LOGIN.
       Deve ficar atrás do Caddy (HTTPS) e não ser exposta diretamente.
   - PORTA_ARDUINO (3001): SÓ aceita /api/leitura com o TOKEN do dispositivo.
       Fica aberta apenas na rede local de casa (nunca no roteador!).

  Primeiro uso:   node setup.js        (cria usuário/senha e o token do Arduino)
  Iniciar:        node server.js
*/
'use strict';
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// ---------------- Configuração por variáveis de ambiente ----------------
const PORTA_APP = +process.env.PORTA_APP || 3000;
const PORTA_ARDUINO = +process.env.PORTA_ARDUINO || 3001;
const HOST_APP = process.env.HOST_APP || '127.0.0.1';         // no Docker: 0.0.0.0
const COOKIE_SEGURO = process.env.COOKIE_SEGURO === '1';       // 1 quando atrás de HTTPS
const CONFIAR_PROXY = process.env.CONFIAR_PROXY === '1';       // 1 quando atrás do Caddy
const DIAS_SESSAO = 7;

const PASTA_DADOS = process.env.PASTA_DADOS || path.join(__dirname, 'dados');
const ARQ_LEITURAS = path.join(PASTA_DADOS, 'leituras.jsonl');
const ARQ_CONFIG = path.join(PASTA_DADOS, 'config.json');
const ARQ_SEGREDOS = path.join(PASTA_DADOS, 'segredos.json');
const PASTA_PUBLICA = path.join(__dirname, 'public');
const UM_MES_MS = 31 * 24 * 3600e3;

fs.mkdirSync(PASTA_DADOS, { recursive: true });

// ---------------- Segredos (usuário, senha com hash, token do Arduino) ----------------
let segredos;
try { segredos = JSON.parse(fs.readFileSync(ARQ_SEGREDOS, 'utf8')); }
catch {
  console.error('\n[ERRO] Nenhum usuário configurado. Rode primeiro:  node setup.js\n');
  process.exit(1);
}
const hashSenha = (senha, sal) => crypto.scryptSync(senha, Buffer.from(sal, 'hex'), 64);
const iguais = (a, b) => a.length === b.length && crypto.timingSafeEqual(a, b);
function senhaConfere(usuario, senha) {
  const u = segredos.usuarios.find(x => x.usuario === usuario);
  const sal = u ? u.sal : '00'.repeat(16);                   // gasta o mesmo tempo mesmo se o usuário não existir
  const h = hashSenha(String(senha || ''), sal);
  return !!u && iguais(h, Buffer.from(u.hash, 'hex'));
}
const tokenArduino = Buffer.from(segredos.tokenArduino);

// ---------------- Configuração do sistema ----------------
const CONFIG_PADRAO = {
  intervalo: 60,
  alertas: { ativo: true, tempMax: 38, tempMin: 15, umidMin: 30, umidMax: 85, ntfyTopico: '' }
};
let config = structuredClone(CONFIG_PADRAO);
try {
  const lido = JSON.parse(fs.readFileSync(ARQ_CONFIG, 'utf8'));
  config = { ...config, ...lido, alertas: { ...config.alertas, ...(lido.alertas || {}) } };
} catch {}
const salvarConfig = () => fs.writeFileSync(ARQ_CONFIG, JSON.stringify(config, null, 2));

// ---------------- Leituras ----------------
let leituras = [];
try { leituras = fs.readFileSync(ARQ_LEITURAS, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch {}
function limparAntigas() {
  const limite = Date.now() - UM_MES_MS;
  if (leituras.length && leituras[0].ts < limite) {
    leituras = leituras.filter(l => l.ts >= limite);
    fs.writeFileSync(ARQ_LEITURAS, leituras.map(l => JSON.stringify(l)).join('\n') + '\n');
  }
}
limparAntigas();
setInterval(limparAntigas, 6 * 3600e3).unref();

// ---------------- Alertas / Push (ntfy) ----------------
const estadoAlerta = {};
let ultimosAlertas = [];
function enviarPush(titulo, msg) {
  ultimosAlertas.unshift({ ts: Date.now(), titulo, msg });
  ultimosAlertas = ultimosAlertas.slice(0, 20);
  console.log(`[ALERTA] ${titulo} - ${msg}`);
  const topico = config.alertas.ntfyTopico;
  if (!topico) return;
  const req = https.request({
    hostname: 'ntfy.sh', path: '/' + encodeURIComponent(topico), method: 'POST', timeout: 8000,
    headers: { Title: titulo.normalize('NFD').replace(/[̀-ͯ]/g, ''), Priority: 'high', Tags: 'seedling' }
  });
  req.on('error', e => console.log('[PUSH] erro:', e.message));
  req.on('timeout', () => req.destroy());
  req.end(msg);
}
function verificarAlertas(t, u) {
  const a = config.alertas;
  if (!a.ativo) return;
  const regras = [
    ['tempMax', t > a.tempMax, 'Temperatura alta', `Temperatura chegou a ${t.toFixed(1)} °C (limite ${a.tempMax} °C)`],
    ['tempMin', t < a.tempMin, 'Temperatura baixa', `Temperatura caiu para ${t.toFixed(1)} °C (limite ${a.tempMin} °C)`],
    ['umidMin', u < a.umidMin, 'Umidade baixa', `Umidade em ${u.toFixed(0)}% (limite ${a.umidMin}%). Avalie a irrigação.`],
    ['umidMax', u > a.umidMax, 'Umidade alta', `Umidade em ${u.toFixed(0)}% (limite ${a.umidMax}%). Risco de fungos.`]
  ];
  for (const [chave, disparou, titulo, msg] of regras) {
    if (disparou && !estadoAlerta[chave]) enviarPush(titulo, msg);
    estadoAlerta[chave] = disparou;
  }
}

// ---------------- Histórico agregado ----------------
function historico(periodo) {
  const op = { dia: [24 * 3600e3, 30 * 60e3], semana: [7 * 24 * 3600e3, 3 * 3600e3], mes: [30 * 24 * 3600e3, 24 * 3600e3] };
  const [janela, bloco] = op[periodo] || op.dia;
  const inicio = Date.now() - janela, grupos = new Map();
  for (const l of leituras) {
    if (l.ts < inicio) continue;
    const k = Math.floor(l.ts / bloco) * bloco;
    const g = grupos.get(k) || { ts: k, sT: 0, sU: 0, n: 0, tMin: Infinity, tMax: -Infinity };
    g.sT += l.t; g.sU += l.u; g.n++; g.tMin = Math.min(g.tMin, l.t); g.tMax = Math.max(g.tMax, l.t);
    grupos.set(k, g);
  }
  return [...grupos.values()].sort((a, b) => a.ts - b.ts)
    .map(g => ({ ts: g.ts, t: +(g.sT / g.n).toFixed(1), u: +(g.sU / g.n).toFixed(1), tMin: g.tMin, tMax: g.tMax }));
}

// ---------------- Sessões e proteção contra força bruta ----------------
const sessoes = new Map();                 // id -> { usuario, expira }
const tentativas = new Map();              // ip -> { n, ate }
setInterval(() => {
  const agora = Date.now();
  for (const [k, s] of sessoes) if (s.expira < agora) sessoes.delete(k);
  for (const [k, t] of tentativas) if (t.ate < agora) tentativas.delete(k);
}, 3600e3).unref();

const ipDe = req => (CONFIAR_PROXY && req.headers['x-forwarded-for']?.split(',')[0].trim()) || req.socket.remoteAddress;
function lerCookie(req, nome) {
  const m = (req.headers.cookie || '').match(new RegExp('(?:^|;\\s*)' + nome + '=([^;]+)'));
  return m ? m[1] : null;
}
function sessaoDe(req) {
  const id = lerCookie(req, 'climalab_sessao');
  const s = id && sessoes.get(id);
  if (!s || s.expira < Date.now()) return null;
  return s;
}
function cookieSessao(valor, maxAge) {
  return `climalab_sessao=${valor}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${COOKIE_SEGURO ? '; Secure' : ''}`;
}

// ---------------- Utilidades HTTP ----------------
const CABECALHOS_SEGURANCA = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
};
function enviar(res, status, corpo, tipo = 'application/json', extra = {}) {
  res.writeHead(status, { 'Content-Type': tipo, 'Cache-Control': 'no-store', ...CABECALHOS_SEGURANCA, ...extra });
  res.end(typeof corpo === 'string' || Buffer.isBuffer(corpo) ? corpo : JSON.stringify(corpo));
}
function lerJSON(req, limite = 4096) {
  return new Promise((ok, erro) => {
    if (!(req.headers['content-type'] || '').startsWith('application/json')) return erro(new Error('tipo'));
    let corpo = '';
    req.on('data', c => { corpo += c; if (corpo.length > limite) { erro(new Error('grande')); req.destroy(); } });
    req.on('end', () => { try { ok(JSON.parse(corpo)); } catch { erro(new Error('json')); } });
  });
}
// Bloqueia pedidos de outros sites (CSRF): o Origin, se existir, tem de ser o próprio host
function origemValida(req) {
  const origem = req.headers.origin;
  if (!origem) return true;
  const host = (CONFIAR_PROXY && req.headers['x-forwarded-host']) || req.headers.host;
  try { return new URL(origem).host === host; } catch { return false; }
}
const numEntre = (v, min, max) => { if (v === null || v === undefined || v === '') return null; const n = Number(v); return Number.isFinite(n) && n >= min && n <= max ? n : null; };

// =====================================================================
//  SERVIDOR DO APP (com login)
// =====================================================================
const TIPOS = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
                '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };

const servidorApp = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const rota = url.pathname;
  try {
    if (req.method !== 'GET' && !origemValida(req)) return enviar(res, 403, { erro: 'Origem não permitida' });

    // ---- Login ----
    if (rota === '/api/login' && req.method === 'POST') {
      const ip = ipDe(req), t = tentativas.get(ip);
      if (t && t.n >= 5 && t.ate > Date.now())
        return enviar(res, 429, { erro: `Muitas tentativas. Tente de novo em ${Math.ceil((t.ate - Date.now()) / 60000)} min.` });
      const { usuario, senha } = await lerJSON(req);
      if (!senhaConfere(String(usuario || ''), senha)) {
        const n = (t && t.ate > Date.now() ? t.n : 0) + 1;
        tentativas.set(ip, { n, ate: Date.now() + 15 * 60e3 });
        console.log(`[SEGURANÇA] Login falhou (${n}x) de ${ip}`);
        return enviar(res, 401, { erro: 'Usuário ou senha incorretos' });
      }
      tentativas.delete(ip);
      const id = crypto.randomBytes(32).toString('hex');
      sessoes.set(id, { usuario, expira: Date.now() + DIAS_SESSAO * 864e5 });
      return enviar(res, 200, { ok: true, usuario }, undefined, { 'Set-Cookie': cookieSessao(id, DIAS_SESSAO * 86400) });
    }
    if (rota === '/api/logout' && req.method === 'POST') {
      const id = lerCookie(req, 'climalab_sessao'); if (id) sessoes.delete(id);
      return enviar(res, 200, { ok: true }, undefined, { 'Set-Cookie': cookieSessao('', 0) });
    }

    // ---- API protegida ----
    if (rota.startsWith('/api/')) {
      const s = sessaoDe(req);
      if (!s) return enviar(res, 401, { erro: 'Faça login' });

      if (rota === '/api/atual' && req.method === 'GET') {
        const ultima = leituras[leituras.length - 1] || null;
        const online = !!ultima && Date.now() - ultima.ts < config.intervalo * 1000 * 2.5 + 60e3;
        return enviar(res, 200, { usuario: s.usuario, ultima, online, config, alertas: ultimosAlertas });
      }
      if (rota === '/api/historico' && req.method === 'GET') return enviar(res, 200, historico(url.searchParams.get('periodo')));
      if (rota === '/api/config' && req.method === 'POST') {
        const novo = await lerJSON(req);
        if (novo.intervalo !== undefined) {
          const i = numEntre(novo.intervalo, 15, 86400);
          if (i === null) return enviar(res, 400, { erro: 'Intervalo deve estar entre 15 s e 24 h' });
          config.intervalo = Math.round(i);
        }
        if (novo.alertas && typeof novo.alertas === 'object') {
          const a = novo.alertas, c = config.alertas;
          if (a.ativo !== undefined) c.ativo = !!a.ativo;
          for (const [k, min, max] of [['tempMax', -40, 80], ['tempMin', -40, 80], ['umidMin', 0, 100], ['umidMax', 0, 100]])
            if (a[k] !== undefined) { const v = numEntre(a[k], min, max); if (v === null) return enviar(res, 400, { erro: `Valor inválido: ${k}` }); c[k] = v; }
          if (a.ntfyTopico !== undefined) {
            const tp = String(a.ntfyTopico).trim();
            if (tp && !/^[A-Za-z0-9_-]{6,64}$/.test(tp)) return enviar(res, 400, { erro: 'Tópico: use 6 a 64 letras, números, - ou _' });
            c.ntfyTopico = tp;
          }
        }
        salvarConfig();
        return enviar(res, 200, config);
      }
      if (rota === '/api/teste-push' && req.method === 'POST') {
        enviarPush('Teste ClimaLab', 'Se você recebeu isso, o push está funcionando!');
        return enviar(res, 200, { ok: true });
      }
      return enviar(res, 404, { erro: 'Rota não encontrada' });
    }

    // ---- Arquivos do app (a página carrega e mostra a tela de login se precisar) ----
    if (req.method !== 'GET' && req.method !== 'HEAD') return enviar(res, 405, 'Método não permitido', 'text/plain');
    const arq = path.normalize(path.join(PASTA_PUBLICA, rota === '/' ? 'index.html' : decodeURIComponent(rota)));
    if (!arq.startsWith(PASTA_PUBLICA + path.sep)) return enviar(res, 403, 'Proibido', 'text/plain');
    fs.readFile(arq, (err, dados) => {
      if (err) return enviar(res, 404, 'Não encontrado', 'text/plain');
      enviar(res, 200, dados, TIPOS[path.extname(arq)] || 'application/octet-stream');
    });
  } catch (e) {
    enviar(res, 400, { erro: 'Requisição inválida' });
  }
});
servidorApp.requestTimeout = 15000;
servidorApp.headersTimeout = 10000;

// =====================================================================
//  SERVIDOR DO ARDUINO (só /api/leitura com token)
//  GET /api/leitura?k=TOKEN&t1=&u1=&t2=&u2=&t3=&u3=&sd=1
//  Responde com o intervalo (segundos) em texto puro.
// =====================================================================
const servidorArduino = http.createServer((req, res) => {
  const fim = (status, txt) => { res.writeHead(status, { 'Content-Type': 'text/plain', Connection: 'close' }); res.end(txt); };
  const url = new URL(req.url, 'http://x');
  if (req.method !== 'GET' || url.pathname !== '/api/leitura') return fim(404, 'erro');

  const k = Buffer.from(url.searchParams.get('k') || '');
  if (!iguais(k, tokenArduino)) {
    console.log(`[SEGURANÇA] Token inválido de ${req.socket.remoteAddress}`);
    return fim(403, 'token');
  }
  // Até 3 sensores; sensor com falha (ou fora da faixa do DHT22) é ignorado
  const sensores = [];
  for (let i = 1; i <= 3; i++) {
    const t = numEntre(url.searchParams.get('t' + i), -40, 80), u = numEntre(url.searchParams.get('u' + i), 0, 100);
    sensores.push(t !== null && u !== null ? { t, u } : null);
  }
  // compatibilidade com o formato antigo (t=&u=)
  if (sensores.every(s => !s)) {
    const t = numEntre(url.searchParams.get('t'), -40, 80), u = numEntre(url.searchParams.get('u'), 0, 100);
    if (t !== null && u !== null) sensores[0] = { t, u };
  }
  const validos = sensores.filter(Boolean);
  if (!validos.length) return fim(400, 'erro');

  const l = {
    ts: Date.now(),
    t: +(validos.reduce((a, s) => a + s.t, 0) / validos.length).toFixed(1),
    u: +(validos.reduce((a, s) => a + s.u, 0) / validos.length).toFixed(1),
    s: sensores,                     // [base, meio, topo]
    sd: url.searchParams.get('sd') === '1'
  };
  leituras.push(l);
  fs.appendFileSync(ARQ_LEITURAS, JSON.stringify(l) + '\n');
  console.log(`[ARDUINO] ${new Date().toLocaleString('pt-BR')}  média ${l.t} °C  ${l.u} %  (${validos.length}/3 sensores)`);
  verificarAlertas(l.t, l.u);
  fim(200, String(config.intervalo));
});
servidorArduino.requestTimeout = 10000;

servidorApp.listen(PORTA_APP, HOST_APP, () => console.log(`[APP] http://${HOST_APP}:${PORTA_APP}  (use o Caddy/HTTPS na frente)`));
servidorArduino.listen(PORTA_ARDUINO, '0.0.0.0', () => {
  const ips = Object.values(require('os').networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i.address);
  console.log(`[ARDUINO] porta ${PORTA_ARDUINO} — no .ino use SERVIDOR_IP = ${ips.map(i => `"${i}"`).join(' ou ')}`);
});
