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
const tls = require('tls');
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
const ARQ_ACEITES = path.join(PASTA_DADOS, 'aceites.json');   // quem aceitou os Termos/Privacidade e quando (LGPD)
// Versão dos Termos de Uso e da Política de Privacidade. Ao mudar os textos, mude esta data
// (e a mesma em public/app.js): todos aceitam de novo no próximo acesso.
const VERSAO_TERMOS = '2026-11-20';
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
// scrypt assíncrono: calcula o hash sem travar o servidor (nem o do Arduino) enquanto isso
const scrypt = require('util').promisify(crypto.scrypt);
const hashSenha = (senha, sal) => scrypt(senha, Buffer.from(sal, 'hex'), 64);
const iguais = (a, b) => a.length === b.length && crypto.timingSafeEqual(a, b);
// Token do Arduino precisa ter pelo menos 32 caracteres (o setup.js gera 32). Vazio ou curto = recusado.
const tokenValido = t => typeof t === 'string' && t.length >= 32;
if (!tokenValido(segredos.tokenArduino)) {
  console.error('\n[ERRO] Token do Arduino ausente ou curto demais. Rode:  node setup.js --novo-token\n');
  process.exit(1);
}
// Se o setup.js (cadastro em lote, novo administrador) mexeu no arquivo, relê sem precisar reiniciar
let mtimeSegredos = 0;
try { mtimeSegredos = fs.statSync(ARQ_SEGREDOS).mtimeMs; } catch {}
function recarregarSegredos() {
  try {
    const m = fs.statSync(ARQ_SEGREDOS).mtimeMs;
    if (m !== mtimeSegredos) { segredos = JSON.parse(fs.readFileSync(ARQ_SEGREDOS, 'utf8')); mtimeSegredos = m; }
  } catch {}
}
async function senhaConfere(usuario, senha) {
  const u = segredos.usuarios.find(x => x.usuario === usuario);
  const sal = u ? u.sal : '00'.repeat(16);                   // gasta o mesmo tempo mesmo se o usuário não existir
  const h = await hashSenha(String(senha || '').slice(0, 1000), sal);
  return !!u && iguais(h, Buffer.from(u.hash, 'hex'));
}
// Lê o token na hora (relendo o segredos.json): assim o --novo-token vale sem reiniciar
function tokenArduinoAtual() {
  recarregarSegredos();
  return tokenValido(segredos.tokenArduino) ? Buffer.from(segredos.tokenArduino) : null;
}
const tokenConfere = k => { const t = tokenArduinoAtual(); return !!t && iguais(Buffer.from(String(k || '')), t); };

// Altera o segredos.json relendo o arquivo antes (assim não apaga usuários criados pelo setup.js
// enquanto o servidor estava rodando). Grava num arquivo temporário e troca, para nunca corromper.
function modificarSegredos(alterar) {
  const atual = JSON.parse(fs.readFileSync(ARQ_SEGREDOS, 'utf8'));
  alterar(atual);
  const tmp = ARQ_SEGREDOS + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(atual, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, ARQ_SEGREDOS);
  segredos = atual;
  try { mtimeSegredos = fs.statSync(ARQ_SEGREDOS).mtimeMs; } catch {}
}
const novoHash = async senha => { const sal = crypto.randomBytes(16); return { sal: sal.toString('hex'), hash: (await scrypt(senha, sal, 64)).toString('hex') }; };

// Grava num arquivo temporário e troca: se o servidor cair no meio, o arquivo antigo continua inteiro
function gravarSeguro(arq, texto, modo) {
  const tmp = arq + '.tmp';
  fs.writeFileSync(tmp, texto, modo ? { mode: modo } : undefined);
  fs.renameSync(tmp, arq);
}
// Lê um JSON de dados. Se estiver corrompido, avisa no log e guarda uma cópia .bak (não perde nada)
function lerArquivoJSON(arq) {
  let texto;
  try { texto = fs.readFileSync(arq, 'utf8'); } catch { return null; }   // ainda não existe
  try { return JSON.parse(texto); }
  catch (e) {
    console.error(`[ERRO] ${path.basename(arq)} está corrompido (${e.message}). Cópia guardada em ${path.basename(arq)}.bak`);
    try { fs.copyFileSync(arq, arq + '.bak'); } catch {}
    return null;
  }
}

// ---------------- Aceite dos Termos/Privacidade (LGPD) ----------------
let aceites = lerArquivoJSON(ARQ_ACEITES) || {};
const salvarAceites = () => gravarSeguro(ARQ_ACEITES, JSON.stringify(aceites, null, 2), 0o600);
const aceitouTermos = usuario => aceites[usuario]?.versao === VERSAO_TERMOS;

// ---------------- Usuários: administrador e e-mail ----------------
// Quem foi criado pelo setup.js (no servidor) é administrador. Quem o administrador cria pelo app, não.
const acharUsuario = nome => segredos.usuarios.find(x => x.usuario === nome);
const ehAdmin = nome => { const u = acharUsuario(nome); return !!u && u.admin !== false; };
const EMAIL_VALIDO = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}$/;
const USUARIO_VALIDO = /^[A-Za-z0-9._-]{3,32}$/;
// Acha a conta pelo nome de usuário OU pelo e-mail (sem diferenciar maiúsculas)
function acharPorIdentificador(id) {
  const x = String(id || '').trim().toLowerCase();
  if (!x) return null;
  return segredos.usuarios.find(u => u.usuario.toLowerCase() === x || (u.email && u.email.toLowerCase() === x)) || null;
}

// ---------------- Envio de e-mail (Gmail ou qualquer SMTP com SSL na porta 465) ----------------
// A configuração (com a "senha de app" do Gmail) fica em dados/email.json, criada no servidor com:
//   docker compose run --rm climalab node setup.js --email
const ARQ_EMAIL = path.join(PASTA_DADOS, 'email.json');
function configEmail() { try { const c = JSON.parse(fs.readFileSync(ARQ_EMAIL, 'utf8')); return c.host && c.usuario && c.senha ? c : null; } catch { return null; } }
const b64 = t => Buffer.from(t, 'utf8').toString('base64');

function enviarEmail(para, assunto, texto) {
  const cfg = configEmail();
  if (!cfg) return Promise.reject(new Error('Envio de e-mail não configurado no servidor'));
  if (!EMAIL_VALIDO.test(para)) return Promise.reject(new Error('E-mail do destinatário inválido'));
  const remetente = cfg.remetente || cfg.usuario;
  const corpo = [
    `From: "ClimaLab" <${remetente}>`,
    `To: <${para}>`,
    `Subject: =?UTF-8?B?${b64(assunto)}?=`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${crypto.randomBytes(12).toString('hex')}@climalab>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    b64(texto).replace(/.{1,76}/g, '$&\r\n').trimEnd(),
  ].join('\r\n');
  // Conversa SMTP: cada passo = [código esperado do servidor, o que responder]
  const passos = [
    [220, 'EHLO climalab'], [250, 'AUTH LOGIN'], [334, b64(cfg.usuario)], [334, b64(cfg.senha)],
    [235, `MAIL FROM:<${remetente}>`], [250, `RCPT TO:<${para}>`], [250, 'DATA'], [354, corpo + '\r\n.'],
  ];
  return new Promise((ok, falha) => {
    const opc = { host: cfg.host, port: +cfg.porta || 465, servername: cfg.host, timeout: 15000 };
    if (process.env.SMTP_CA_ARQUIVO) opc.ca = fs.readFileSync(process.env.SMTP_CA_ARQUIVO);   // CA própria (usado em testes)
    let etapa = 0, buf = '', fim = false;
    const terminar = (erro) => { if (fim) return; fim = true; erro ? (s.destroy(), falha(erro)) : ok(); };
    const s = tls.connect(opc);
    s.setEncoding('utf8');
    s.on('timeout', () => terminar(new Error('Servidor de e-mail não respondeu')));
    s.on('error', e => terminar(new Error('Falha na conexão com o servidor de e-mail: ' + e.code)));
    // Servidor fechou a conexão no meio da conversa (no sucesso, "fim" já é true e isto é ignorado)
    s.on('close', () => terminar(new Error('O servidor de e-mail fechou a conexão')));
    s.on('data', d => {
      buf += d;
      let m;
      while ((m = buf.match(/^(\d{3})([ -])([^\r\n]*)\r?\n/))) {
        buf = buf.slice(m[0].length);
        if (m[2] === '-') continue;                          // resposta de várias linhas: espera a última
        const codigo = +m[1];
        if (etapa === passos.length) {                         // resposta ao fim da mensagem
          if (codigo !== 250) return terminar(new Error(`Servidor de e-mail recusou a mensagem (${codigo})`));
          s.end('QUIT\r\n'); return terminar();
        }
        const [esperado, resposta] = passos[etapa];
        if (codigo !== esperado) {
          const motivo = etapa >= 2 && etapa <= 4 ? 'usuário ou senha de app do e-mail incorretos' : `código ${codigo}`;
          return terminar(new Error('Servidor de e-mail recusou: ' + motivo));
        }
        s.write(resposta + '\r\n'); etapa++;
      }
    });
  });
}

// ---------------- "Esqueci minha senha": código de 8 letras enviado por e-mail ----------------
// Código em vez de link: funciona em qualquer endereço do app (casa ou Tailscale) e não pode ser
// desviado por um cabeçalho "Host" falso. Vale 30 minutos e aceita no máximo 5 tentativas.
const codigosReset = new Map();     // usuario -> { hash, expira, tentativas }
const pedidosReset = new Map();     // 'ip:..' / 'u:..' -> { n, ate }   (limite de pedidos por hora)
const ALFABETO = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';  // sem 0/O e 1/I, que confundem
const normalizarCodigo = c => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const hashCodigo = c => crypto.createHash('sha256').update(normalizarCodigo(c)).digest();
function podePedirReset(chave, limite) {
  const agora = Date.now(), p = pedidosReset.get(chave);
  const atual = p && p.ate > agora ? p : { n: 0, ate: agora + 3600e3 };
  if (atual.n >= limite) return false;
  atual.n++; pedidosReset.set(chave, atual); return true;
}
setInterval(() => {
  const agora = Date.now();
  for (const [k, c] of codigosReset) if (c.expira < agora) codigosReset.delete(k);
  for (const [k, p] of pedidosReset) if (p.ate < agora) pedidosReset.delete(k);
}, 600e3).unref();

// ---------------- Configuração do sistema ----------------
const CONFIG_PADRAO = {
  intervalo: 60,
  alertas: { ativo: true, tempMax: 38, tempMin: 15, umidMin: 30, umidMax: 85, ntfyTopico: '' }
};
let config = structuredClone(CONFIG_PADRAO);
{
  const lido = lerArquivoJSON(ARQ_CONFIG);
  if (lido && typeof lido === 'object')
    config = { ...config, ...lido, alertas: { ...config.alertas, ...(lido.alertas || {}) } };
}
const salvarConfig = () => gravarSeguro(ARQ_CONFIG, JSON.stringify(config, null, 2));
// Quem não é administrador não vê o tópico do ntfy (só se ele está configurado ou não)
const configPara = usuario => ehAdmin(usuario) ? config
  : { ...config, alertas: { ...config.alertas, ntfyTopico: undefined, ntfyConfigurado: !!config.alertas.ntfyTopico } };

// ---------------- Leituras ----------------
// Lê linha por linha: uma linha estragada (ex.: queda de energia no meio da gravação) é pulada,
// sem jogar fora o resto do histórico.
let leituras = [];
{
  let texto = '';
  try { texto = fs.readFileSync(ARQ_LEITURAS, 'utf8'); } catch {}
  let ruins = 0;
  for (const linha of texto.split('\n')) {
    if (!linha.trim()) continue;
    try {
      const l = JSON.parse(linha);
      if (l && typeof l.ts === 'number' && typeof l.t === 'number' && typeof l.u === 'number') leituras.push(l); else ruins++;
    } catch { ruins++; }
  }
  if (ruins) console.error(`[AVISO] ${ruins} linha(s) inválida(s) em leituras.jsonl foram ignoradas`);
  leituras.sort((a, b) => a.ts - b.ts);
  // Se a última linha ficou pela metade, começa a próxima leitura numa linha nova
  if (texto && !texto.endsWith('\n')) {
    try { fs.appendFileSync(ARQ_LEITURAS, '\n'); } catch (e) { console.error('[ERRO] leituras.jsonl:', e.message); }
  }
}
function limparAntigas() {
  try {
    const limite = Date.now() - UM_MES_MS;
    if (leituras.length && leituras[0].ts < limite) {
      const novas = leituras.filter(l => l.ts >= limite);
      gravarSeguro(ARQ_LEITURAS, novas.map(l => JSON.stringify(l)).join('\n') + (novas.length ? '\n' : ''));
      leituras = novas;
    }
  } catch (e) {
    console.error('[ERRO] Não consegui apagar as leituras antigas:', e.message);   // tenta de novo daqui a 6 h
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

// IP de quem fez o pedido. Atrás do Caddy/Tailscale usamos o ÚLTIMO item do X-Forwarded-For,
// que é o adicionado pelo proxy de confiança. O primeiro item pode ser inventado por quem faz o pedido
// (e assim escaparia do bloqueio contra força bruta).
const ipDe = req => (CONFIAR_PROXY && req.headers['x-forwarded-for']?.split(',').pop().trim()) || req.socket.remoteAddress;
const bloqueado = chave => { const t = tentativas.get(chave); return t && t.n >= 5 && t.ate > Date.now() ? t.ate : 0; };
function registrarFalha(chave) {
  const t = tentativas.get(chave);
  const n = (t && t.ate > Date.now() ? t.n : 0) + 1;
  tentativas.set(chave, { n, ate: Date.now() + 15 * 60e3 });
  return n;
}
// Atraso crescente por CONTA (vindo de qualquer IP). Em vez de travar a conta (o que deixaria qualquer
// pessoa bloquear o login de outra), depois de 5 erros as tentativas dessa conta entram numa fila:
// uma de cada vez, com espera de 2 s, 3 s, ... até 10 s. O dono ainda entra; quem tenta adivinhar fica lento.
const filaLogin = new Map();               // usuario -> horário livre para a próxima tentativa
const esperar = ms => new Promise(ok => setTimeout(ok, ms));
async function atrasoDaConta(usuario) {
  const t = tentativas.get('u:' + usuario);
  const n = t && t.ate > Date.now() ? t.n : 0;
  if (n < 5) return true;
  const agora = Date.now();
  const vez = Math.max(agora, filaLogin.get(usuario) || 0);
  if (vez - agora > 60e3) return false;    // fila longa demais: pede para tentar daqui a pouco
  filaLogin.set(usuario, vez + Math.min(n - 3, 10) * 1000);
  await esperar(vez - agora);
  return true;
}
setInterval(() => { const agora = Date.now(); for (const [k, v] of filaLogin) if (v < agora) filaLogin.delete(k); }, 600e3).unref();
// Apaga os contadores de erro de uma conta (senha nova pelo código, conta excluída)
function liberarBloqueiosDaConta(usuario) {
  const conta = usuario.toLowerCase();
  for (const k of tentativas.keys())
    if (k === 'u:' + conta || k === 'conta:' + usuario || k.startsWith('ui:' + conta + '|')) tentativas.delete(k);
  filaLogin.delete(conta);
}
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
  // Só roda código e fontes do próprio app (nada de script embutido nem de terceiros)
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; worker-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
};
function enviar(res, status, corpo, tipo = 'application/json', extra = {}) {
  res.writeHead(status, { 'Content-Type': tipo, 'Cache-Control': 'no-store', ...CABECALHOS_SEGURANCA, ...extra });
  res.end(typeof corpo === 'string' || Buffer.isBuffer(corpo) ? corpo : JSON.stringify(corpo));
}
function lerJSON(req, limite = 4096) {
  return new Promise((ok, erro) => {
    if (!(req.headers['content-type'] || '').startsWith('application/json')) return erro(new Error('tipo'));
    let corpo = '', grande = false;
    // Pedido grande demais: para de guardar (sem gastar memória) e responde com erro no final.
    // O requestTimeout (15 s) impede que alguém fique mandando dados para sempre.
    req.on('data', c => { if (grande) return; corpo += c; if (corpo.length > limite) { grande = true; corpo = ''; } });
    req.on('end', () => { if (grande) return erro(new Error('grande')); try { ok(JSON.parse(corpo)); } catch { erro(new Error('json')); } });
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
const TIPOS = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.svg': 'image/svg+xml',
                '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json',
                '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };
// Arquivos que não mudam (fontes, ícones, biblioteca do QR) podem ficar em cache por 7 dias
const CACHE_LONGO = /^\/(fonts|icones|vendor)\//;

const servidorApp = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const rota = url.pathname;
  try {
    if (req.method !== 'GET' && !origemValida(req)) return enviar(res, 403, { erro: 'Origem não permitida' });
    if (rota.startsWith('/api/')) recarregarSegredos();   // contas cadastradas pelo setup.js aparecem na hora

    // ---- Login ----
    if (rota === '/api/login' && req.method === 'POST') {
      const { usuario: u, senha } = await lerJSON(req);
      const digitado = String(u || '').slice(0, 254);
      const usuario = acharPorIdentificador(digitado)?.usuario || digitado;   // aceita o usuário ou o e-mail
      // bloqueio por IP e por usuário+IP: 5 erros = 15 minutos.
      // Por conta (de qualquer IP): atraso crescente, sem travar o dono da conta.
      const ip = ipDe(req), conta = usuario.toLowerCase();
      const chaves = ['ip:' + ip, 'ui:' + conta + '|' + ip];
      const ate = Math.max(...chaves.map(bloqueado));
      if (ate) return enviar(res, 429, { erro: `Muitas tentativas. Tente de novo em ${Math.ceil((ate - Date.now()) / 60000)} min.` });
      if (!await atrasoDaConta(conta)) return enviar(res, 429, { erro: 'Muitas tentativas nesta conta. Tente de novo em 1 min.' });
      if (!await senhaConfere(usuario, senha)) {
        const n = Math.max(...chaves.map(registrarFalha));
        const nConta = registrarFalha('u:' + conta);
        console.log(`[SEGURANÇA] Login falhou (${n}x deste IP, ${nConta}x na conta) para "${usuario.replace(/[^\w.-]/g, '?')}" de ${ip}`);
        return enviar(res, 401, { erro: 'Usuário ou senha incorretos' });
      }
      chaves.forEach(k => tentativas.delete(k));
      const id = crypto.randomBytes(32).toString('hex');
      sessoes.set(id, { usuario, expira: Date.now() + DIAS_SESSAO * 864e5 });
      return enviar(res, 200, { ok: true, usuario, precisaAceitar: !aceitouTermos(usuario), versaoTermos: VERSAO_TERMOS },
        undefined, { 'Set-Cookie': cookieSessao(id, DIAS_SESSAO * 86400) });
    }
    if (rota === '/api/logout' && req.method === 'POST') {
      const id = lerCookie(req, 'climalab_sessao'); if (id) sessoes.delete(id);
      return enviar(res, 200, { ok: true }, undefined, { 'Set-Cookie': cookieSessao('', 0) });
    }

    // ---- Esqueci minha senha (sem login) ----
    if (rota === '/api/esqueci' && req.method === 'POST') {
      const { identificador } = await lerJSON(req);
      // A resposta é SEMPRE a mesma: assim ninguém descobre quais usuários ou e-mails existem
      const resposta = { ok: true, mensagem: 'Se existir uma conta com esses dados e um e-mail cadastrado, enviamos um código. Confira sua caixa de entrada e o spam.' };
      if (!configEmail()) return enviar(res, 503, { erro: 'A recuperação por e-mail ainda não foi configurada. Fale com o administrador.' });
      if (!podePedirReset('ip:' + ipDe(req), 10)) return enviar(res, 429, { erro: 'Muitos pedidos. Tente de novo em 1 hora.' });
      const u = acharPorIdentificador(identificador);
      if (u && u.email && podePedirReset('u:' + u.usuario, 3)) {
        const codigo = Array.from({ length: 8 }, () => ALFABETO[crypto.randomInt(ALFABETO.length)]).join('');
        codigosReset.set(u.usuario, { hash: hashCodigo(codigo), expira: Date.now() + 30 * 60e3, tentativas: 0 });
        const legivel = codigo.slice(0, 4) + '-' + codigo.slice(4);
        enviarEmail(u.email, 'ClimaLab: código para criar uma nova senha',
          `Olá, ${u.usuario}!\n\nRecebemos um pedido para criar uma nova senha no ClimaLab.\n\n` +
          `Seu código é:  ${legivel}\n\nEle vale por 30 minutos. Abra o ClimaLab, toque em "Esqueci minha senha" → "Já tenho um código" e digite o código.\n\n` +
          `Se você não pediu isso, ignore este e-mail: sua senha continua a mesma.\n\n— ClimaLab · Estação Meteorológica`)
          .then(() => console.log(`[SENHA] Código de recuperação enviado para a conta "${u.usuario}"`))
          .catch(e => console.log(`[SENHA] Falha ao enviar e-mail para "${u.usuario}": ${e.message}`));
      }
      return enviar(res, 200, resposta);
    }

    if (rota === '/api/redefinir' && req.method === 'POST') {
      const { identificador, codigo, nova } = await lerJSON(req);
      const invalido = () => enviar(res, 400, { erro: 'Código inválido ou expirado. Peça um novo código.' });
      if (typeof nova !== 'string' || nova.length < 8 || nova.length > 200) return enviar(res, 400, { erro: 'A nova senha precisa ter de 8 a 200 caracteres' });
      const u = acharPorIdentificador(identificador);
      const pendente = u && codigosReset.get(u.usuario);
      if (!pendente || pendente.expira < Date.now() || pendente.tentativas >= 5) return invalido();
      if (!iguais(hashCodigo(codigo), pendente.hash)) { pendente.tentativas++; return invalido(); }
      codigosReset.delete(u.usuario);
      const h = await novoHash(nova);
      modificarSegredos(sg => { const x = sg.usuarios.find(y => y.usuario === u.usuario); if (x) Object.assign(x, h); });
      for (const [k, x] of sessoes) if (x.usuario === u.usuario) sessoes.delete(k);    // desconecta todos os aparelhos
      liberarBloqueiosDaConta(u.usuario);                                              // libera o bloqueio de login
      console.log(`[SENHA] Conta "${u.usuario}" criou uma nova senha pelo código do e-mail`);
      return enviar(res, 200, { ok: true });
    }

    // ---- API protegida ----
    if (rota.startsWith('/api/')) {
      const s = sessaoDe(req);
      if (!s) return enviar(res, 401, { erro: 'Faça login' });

      // ---- Conta e LGPD (funcionam mesmo antes de aceitar os termos) ----
      if (rota === '/api/eu' && req.method === 'GET')
        return enviar(res, 200, { usuario: s.usuario, email: acharUsuario(s.usuario)?.email || '', admin: ehAdmin(s.usuario),
                                  precisaAceitar: !aceitouTermos(s.usuario), versaoTermos: VERSAO_TERMOS });

      if (rota === '/api/aceitar-termos' && req.method === 'POST') {
        const { versao, aceito } = await lerJSON(req);
        if (versao !== VERSAO_TERMOS) return enviar(res, 409, { erro: 'Os termos foram atualizados. Recarregue a página.' });
        if (aceito !== true) return enviar(res, 400, { erro: 'É preciso aceitar para usar o app.' });
        aceites[s.usuario] = { versao: VERSAO_TERMOS, em: new Date().toISOString() };
        salvarAceites();
        return enviar(res, 200, { ok: true });
      }

      if (rota === '/api/meus-dados' && req.method === 'GET') {
        // Acesso e portabilidade (LGPD art. 18): tudo o que o servidor guarda sobre esta conta
        const minhas = [...sessoes.values()].filter(x => x.usuario === s.usuario).map(x => ({ expira: new Date(x.expira).toISOString() }));
        return enviar(res, 200, {
          geradoEm: new Date().toISOString(),
          conta: { usuario: s.usuario, email: acharUsuario(s.usuario)?.email || null, administrador: ehAdmin(s.usuario),
                   observacao: 'A senha é guardada só como hash irreversível (scrypt) e por isso não aparece aqui.' },
          aceiteTermos: aceites[s.usuario] || null,
          sessoesAtivas: minhas,
          configuracoesDaEstacao: configPara(s.usuario),
          leituras: { quantidade: leituras.length, guardadasPor: '31 dias', exportar: '/api/leituras.csv' }
        }, 'application/json', { 'Content-Disposition': `attachment; filename="climalab-meus-dados.json"` });
      }

      // Senha atual pedida em "trocar senha" e "excluir conta": mesmo limite do login (5 erros = 15 min)
      const conferirSenhaAtual = async senha => {
        const chaves = ['ip:' + ipDe(req), 'conta:' + s.usuario];
        const ate = Math.max(...chaves.map(bloqueado));
        if (ate) { enviar(res, 429, { erro: `Muitas tentativas. Tente de novo em ${Math.ceil((ate - Date.now()) / 60000)} min.` }); return false; }
        if (await senhaConfere(s.usuario, senha)) { tentativas.delete('conta:' + s.usuario); return true; }
        const n = Math.max(...chaves.map(registrarFalha));
        console.log(`[SEGURANÇA] Senha atual errada (${n}x) na conta "${s.usuario}" de ${ipDe(req)}`);
        enviar(res, 401, { erro: 'Senha atual incorreta' });
        return false;
      };

      if (rota === '/api/senha' && req.method === 'POST') {
        const { atual, nova } = await lerJSON(req);
        if (!await conferirSenhaAtual(atual)) return;
        if (typeof nova !== 'string' || nova.length < 8 || nova.length > 200) return enviar(res, 400, { erro: 'A nova senha precisa ter de 8 a 200 caracteres' });
        const h = await novoHash(nova);
        modificarSegredos(sg => { const u = sg.usuarios.find(x => x.usuario === s.usuario); if (u) Object.assign(u, h); });
        const meu = lerCookie(req, 'climalab_sessao');
        for (const [k, x] of sessoes) if (x.usuario === s.usuario && k !== meu) sessoes.delete(k);   // desconecta outros aparelhos
        console.log(`[SEGURANÇA] Senha alterada por "${s.usuario}"`);
        return enviar(res, 200, { ok: true });
      }

      if (rota === '/api/excluir-conta' && req.method === 'POST') {
        // Eliminação (LGPD art. 18, VI): apaga a conta, o aceite e as sessões na hora
        const { senha } = await lerJSON(req);
        if (!await conferirSenhaAtual(senha)) return;
        modificarSegredos(sg => { sg.usuarios = sg.usuarios.filter(x => x.usuario !== s.usuario); });
        delete aceites[s.usuario]; salvarAceites();
        codigosReset.delete(s.usuario); liberarBloqueiosDaConta(s.usuario);   // código de "esqueci a senha" deixa de valer
        for (const [k, x] of sessoes) if (x.usuario === s.usuario) sessoes.delete(k);
        console.log(`[LGPD] Conta "${s.usuario}" excluída a pedido do titular`);
        return enviar(res, 200, { ok: true }, undefined, { 'Set-Cookie': cookieSessao('', 0) });
      }

      // ---- Daqui para baixo, só depois de aceitar os Termos e a Privacidade ----
      if (!aceitouTermos(s.usuario)) return enviar(res, 403, { erro: 'aceite', precisaAceitar: true, versaoTermos: VERSAO_TERMOS });

      if (rota === '/api/leituras.csv' && req.method === 'GET') {
        // Exporta as leituras (abre no Excel). Separador ";" e vírgula decimal, padrão brasileiro.
        const num = v => v == null ? '' : String(v).replace('.', ',');
        const linhas = ['data_hora;temp_media_C;umid_media_pct;base_C;base_pct;meio_C;meio_pct;topo_C;topo_pct;microSD'];
        for (const l of leituras) {
          const sn = l.s || [];
          linhas.push([new Date(l.ts).toLocaleString('pt-BR', { timeZone: 'America/Cuiaba' }), num(l.t), num(l.u),
            ...[0, 1, 2].flatMap(i => [num(sn[i]?.t), num(sn[i]?.u)]), l.sd ? 'sim' : 'nao'].join(';'));
        }
        return enviar(res, 200, '﻿' + linhas.join('\r\n'), 'text/csv; charset=utf-8',
          { 'Content-Disposition': 'attachment; filename="climalab-leituras.csv"' });
      }

      // ---- Painel do administrador (só quem foi criado no servidor pelo setup.js) ----
      if (rota.startsWith('/api/admin/')) {
        if (!ehAdmin(s.usuario)) return enviar(res, 403, { erro: 'Somente o administrador pode fazer isso' });
        const lista = () => segredos.usuarios.map(u => ({ usuario: u.usuario, email: u.email || '', admin: u.admin !== false, aceitouTermos: aceitouTermos(u.usuario) }));

        if (rota === '/api/admin/usuarios' && req.method === 'GET')
          return enviar(res, 200, { usuarios: lista(), emailConfigurado: !!configEmail() });

        if (rota === '/api/admin/usuarios' && req.method === 'POST') {
          const { usuario, email, senha } = await lerJSON(req);
          const nome = String(usuario || '').trim(), mail = String(email || '').trim().toLowerCase();
          if (!USUARIO_VALIDO.test(nome)) return enviar(res, 400, { erro: 'Usuário: use 3 a 32 letras, números, ponto, - ou _ (sem espaços e sem acentos)' });
          if (!EMAIL_VALIDO.test(mail)) return enviar(res, 400, { erro: 'E-mail inválido' });
          if (typeof senha !== 'string' || senha.length < 8 || senha.length > 200) return enviar(res, 400, { erro: 'A senha precisa ter de 8 a 200 caracteres' });
          if (acharPorIdentificador(nome) || acharPorIdentificador(mail)) return enviar(res, 409, { erro: 'Já existe uma conta com esse usuário ou e-mail' });
          const h = await novoHash(senha);
          if (acharPorIdentificador(nome) || acharPorIdentificador(mail)) return enviar(res, 409, { erro: 'Já existe uma conta com esse usuário ou e-mail' });
          modificarSegredos(sg => { sg.usuarios.push({ usuario: nome, email: mail, admin: false, ...h }); });
          console.log(`[ADMIN] "${s.usuario}" criou a conta "${nome}"`);
          return enviar(res, 200, { usuarios: lista() });
        }

        if (rota === '/api/admin/usuarios/email' && req.method === 'POST') {
          const { usuario, email } = await lerJSON(req);
          const mail = String(email || '').trim().toLowerCase();
          const alvo = acharUsuario(usuario);
          if (!alvo) return enviar(res, 404, { erro: 'Usuário não encontrado' });
          // Trocar o e-mail de OUTRO administrador permitiria tomar a conta dele pelo "Esqueci minha senha"
          if (alvo.admin !== false && usuario !== s.usuario) return enviar(res, 403, { erro: 'O e-mail de outro administrador só pode ser alterado no servidor' });
          if (!EMAIL_VALIDO.test(mail)) return enviar(res, 400, { erro: 'E-mail inválido' });
          const dono = acharPorIdentificador(mail);
          if (dono && dono.usuario !== usuario) return enviar(res, 409, { erro: 'Esse e-mail já está em outra conta' });
          modificarSegredos(sg => { const u = sg.usuarios.find(x => x.usuario === usuario); if (u) u.email = mail; });
          return enviar(res, 200, { usuarios: lista() });
        }

        if (rota === '/api/admin/usuarios/remover' && req.method === 'POST') {
          const { usuario } = await lerJSON(req);
          if (usuario === s.usuario) return enviar(res, 400, { erro: 'Para apagar a sua própria conta, use "Excluir minha conta"' });
          const alvo = acharUsuario(usuario);
          if (!alvo) return enviar(res, 404, { erro: 'Usuário não encontrado' });
          if (alvo.admin !== false) return enviar(res, 400, { erro: 'Contas de administrador só podem ser removidas no servidor' });
          modificarSegredos(sg => { sg.usuarios = sg.usuarios.filter(x => x.usuario !== usuario); });
          delete aceites[usuario]; salvarAceites(); codigosReset.delete(usuario);
          for (const [k, x] of sessoes) if (x.usuario === usuario) sessoes.delete(k);
          console.log(`[ADMIN] "${s.usuario}" removeu a conta "${usuario}"`);
          return enviar(res, 200, { usuarios: lista() });
        }

        if (rota === '/api/admin/email-teste' && req.method === 'POST') {
          const meu = acharUsuario(s.usuario)?.email;
          if (!meu) return enviar(res, 400, { erro: 'Cadastre primeiro o SEU e-mail na lista de usuários' });
          try {
            await enviarEmail(meu, 'ClimaLab: teste de e-mail', 'Se você recebeu esta mensagem, o envio de e-mails do ClimaLab está funcionando.\n\n— ClimaLab');
            return enviar(res, 200, { ok: true, mensagem: `E-mail de teste enviado para ${meu}` });
          } catch (e) { return enviar(res, 502, { erro: e.message }); }
        }
        return enviar(res, 404, { erro: 'Rota não encontrada' });
      }

      if (rota === '/api/atual' && req.method === 'GET') {
        const ultima = leituras[leituras.length - 1] || null;
        const online = !!ultima && Date.now() - ultima.ts < config.intervalo * 1000 * 2.5 + 60e3;
        return enviar(res, 200, { usuario: s.usuario, ultima, online, config: configPara(s.usuario), alertas: ultimosAlertas });
      }
      if (rota === '/api/historico' && req.method === 'GET') return enviar(res, 200, historico(url.searchParams.get('periodo')));
      // Mudar a configuração da estação e testar o push: só o administrador
      if ((rota === '/api/config' || rota === '/api/teste-push') && req.method === 'POST' && !ehAdmin(s.usuario))
        return enviar(res, 403, { erro: 'Somente o administrador pode fazer isso' });
      if (rota === '/api/config' && req.method === 'POST') {
        const novo = await lerJSON(req);
        if (!novo || typeof novo !== 'object') return enviar(res, 400, { erro: 'Requisição inválida' });
        const cfg = structuredClone(config);   // muda uma cópia: se algum valor for inválido, nada é aplicado
        if (novo.intervalo !== undefined) {
          const i = numEntre(novo.intervalo, 15, 86400);
          if (i === null) return enviar(res, 400, { erro: 'Intervalo deve estar entre 15 s e 24 h' });
          cfg.intervalo = Math.round(i);
        }
        if (novo.alertas && typeof novo.alertas === 'object') {
          const a = novo.alertas, c = cfg.alertas;
          if (a.ativo !== undefined) c.ativo = !!a.ativo;
          for (const [k, min, max] of [['tempMax', -40, 80], ['tempMin', -40, 80], ['umidMin', 0, 100], ['umidMax', 0, 100]])
            if (a[k] !== undefined) { const v = numEntre(a[k], min, max); if (v === null) return enviar(res, 400, { erro: `Valor inválido: ${k}` }); c[k] = v; }
          if (a.ntfyTopico !== undefined) {
            const tp = String(a.ntfyTopico).trim();
            if (tp && !/^[A-Za-z0-9_-]{6,64}$/.test(tp)) return enviar(res, 400, { erro: 'Tópico: use 6 a 64 letras, números, - ou _' });
            c.ntfyTopico = tp;
          }
        }
        config = cfg;
        salvarConfig();
        return enviar(res, 200, config);
      }
      if (rota === '/api/teste-push' && req.method === 'POST') {
        enviarPush('Teste ClimaLab', 'Se você recebeu isso, o push está funcionando!');
        return enviar(res, 200, { ok: true });
      }
      return enviar(res, 404, { erro: 'Rota não encontrada' });
    }

    // ---- /config.js: endereço e convite do Tailscale vindos do .env (público: o app usa antes do login) ----
    if (rota === '/config.js' && (req.method === 'GET' || req.method === 'HEAD')) {
      const dados = JSON.stringify({
        enderecoTailscale: process.env.ENDERECO_TAILSCALE || '',
        conviteTailscale: process.env.CONVITE_TAILSCALE || ''
      }).replace(/</g, '\\u003c');                         // impede fechar o <script> com "</script>"
      return enviar(res, 200, `window.CLIMALAB_CONFIG = ${dados};\n`, 'application/javascript; charset=utf-8', { 'Cache-Control': 'no-cache' });
    }

    // ---- Arquivos do app (a página carrega e mostra a tela de login se precisar) ----
    if (req.method !== 'GET' && req.method !== 'HEAD') return enviar(res, 405, 'Método não permitido', 'text/plain');
    const arq = path.normalize(path.join(PASTA_PUBLICA, rota === '/' ? 'index.html' : decodeURIComponent(rota)));
    if (!arq.startsWith(PASTA_PUBLICA + path.sep)) return enviar(res, 403, 'Proibido', 'text/plain');
    fs.readFile(arq, (err, dados) => {
      if (err) return enviar(res, 404, 'Não encontrado', 'text/plain');
      enviar(res, 200, dados, TIPOS[path.extname(arq)] || 'application/octet-stream',
        CACHE_LONGO.test(rota) ? { 'Cache-Control': 'public, max-age=604800' } : {});
    });
  } catch (e) {
    enviar(res, 400, { erro: 'Requisição inválida' });
  }
});
servidorApp.requestTimeout = 15000;
servidorApp.headersTimeout = 10000;

// =====================================================================
//  SERVIDOR DO ARDUINO (só /api/leitura com token)
//
//  POST /api/leitura   (ESP-01 programado direto, firmware ClimaLab)
//    Cabeçalhos: Content-Type: application/json  e  X-Token: TOKEN
//    Corpo: {"temperatura":25.3,"umidade":61.0}                       (1 sensor)
//       ou  {"sensores":[{"temperatura":..,"umidade":..}, null, {..}],"sd":true}  ([base, meio, topo]; null = falhou)
//    Responde 200 {"ok":true,"intervalo":60000}  (intervalo em MILISSEGUNDOS, escolhido no app)
//
//  GET /api/leitura?k=TOKEN&t1=&u1=&t2=&u2=&t3=&u3=&sd=1   (versão antiga, ESP-01 com firmware AT)
//    Responde com o intervalo em SEGUNDOS, em texto puro.
// =====================================================================
// Sensor válido = temperatura e umidade dentro da faixa do DHT22; senão, null (sensor com falha)
const sensorOk = (t, u) => (t !== null && u !== null ? { t, u } : null);
const numJSON = (v, min, max) => (typeof v === 'number' ? numEntre(v, min, max) : null);   // no JSON só aceita número de verdade

function registrarLeitura(sensores, sd) {
  const validos = sensores.filter(Boolean);
  if (!validos.length) return null;
  const l = {
    ts: Date.now(),
    t: +(validos.reduce((a, s) => a + s.t, 0) / validos.length).toFixed(1),
    u: +(validos.reduce((a, s) => a + s.u, 0) / validos.length).toFixed(1),
    s: sensores,                     // [base, meio, topo]
    sd: !!sd
  };
  leituras.push(l);
  fs.appendFileSync(ARQ_LEITURAS, JSON.stringify(l) + '\n');
  console.log(`[ARDUINO] ${new Date().toLocaleString('pt-BR')}  média ${l.t} °C  ${l.u} %  (${validos.length}/3 sensores)`);
  verificarAlertas(l.t, l.u);
  return l;
}

const servidorArduino = http.createServer(async (req, res) => {
  const fim = (status, txt) => { res.writeHead(status, { 'Content-Type': 'text/plain', Connection: 'close' }); res.end(txt); };
  const json = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json', Connection: 'close' }); res.end(JSON.stringify(obj)); };
  try {
    const url = new URL(req.url, 'http://x');
    if (url.pathname !== '/api/leitura') return fim(404, 'erro');

    // ---- POST com JSON (ESP-01 programado direto) ----
    if (req.method === 'POST') {
      if (!tokenConfere(req.headers['x-token'])) {
        console.log(`[SEGURANÇA] Token inválido de ${req.socket.remoteAddress}`);
        return json(403, { erro: 'token' });
      }
      let corpo;
      try { corpo = await lerJSON(req, 1024); } catch { return json(400, { erro: 'Envie JSON com Content-Type: application/json' }); }
      if (!corpo || typeof corpo !== 'object') return json(400, { erro: 'JSON inválido' });
      let sensores;
      if (Array.isArray(corpo.sensores)) {
        sensores = [0, 1, 2].map(i => {
          const s = corpo.sensores[i];
          return s && typeof s === 'object' ? sensorOk(numJSON(s.temperatura, -40, 80), numJSON(s.umidade, 0, 100)) : null;
        });
      } else {
        sensores = [sensorOk(numJSON(corpo.temperatura, -40, 80), numJSON(corpo.umidade, 0, 100)), null, null];
      }
      if (!registrarLeitura(sensores, corpo.sd === true))
        return json(400, { erro: 'temperatura (-40 a 80) e umidade (0 a 100) precisam ser números' });
      return json(200, { ok: true, intervalo: config.intervalo * 1000 });
    }

    // ---- GET antigo (firmware AT) ----
    if (req.method !== 'GET') return fim(405, 'erro');
    if (!tokenConfere(url.searchParams.get('k'))) {
      console.log(`[SEGURANÇA] Token inválido de ${req.socket.remoteAddress}`);
      return fim(403, 'token');
    }
    // Até 3 sensores; sensor com falha (ou fora da faixa do DHT22) é ignorado
    const sensores = [];
    for (let i = 1; i <= 3; i++)
      sensores.push(sensorOk(numEntre(url.searchParams.get('t' + i), -40, 80), numEntre(url.searchParams.get('u' + i), 0, 100)));
    // compatibilidade com o formato mais antigo (t=&u=)
    if (sensores.every(s => !s)) sensores[0] = sensorOk(numEntre(url.searchParams.get('t'), -40, 80), numEntre(url.searchParams.get('u'), 0, 100));
    if (!registrarLeitura(sensores, url.searchParams.get('sd') === '1')) return fim(400, 'erro');
    fim(200, String(config.intervalo));
  } catch (e) {
    fim(400, 'erro');
  }
});
servidorArduino.requestTimeout = 10000;

// Erro inesperado: registra no log antes de sair (o Docker reinicia o servidor)
process.on('uncaughtException', e => { console.error('[ERRO FATAL]', e); process.exit(1); });

servidorApp.listen(PORTA_APP, HOST_APP, () => console.log(`[APP] http://${HOST_APP}:${PORTA_APP}  (use o Caddy/HTTPS na frente)`));
servidorArduino.listen(PORTA_ARDUINO, process.env.HOST_ARDUINO || '0.0.0.0', () => {
  const ips = Object.values(require('os').networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i.address);
  console.log(`[ARDUINO] porta ${PORTA_ARDUINO} — no .ino use SERVIDOR_IP = ${ips.map(i => `"${i}"`).join(' ou ')}`);
});
