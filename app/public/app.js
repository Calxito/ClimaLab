/* =========================================================
   ClimaLab — app web
   Fala com o servidor caseiro (server.js) pela API /api/*.
   Aberto direto do arquivo (sem servidor), entra em MODO DEMONSTRAÇÃO
   com dados simulados (útil para apresentar o protótipo).
   ========================================================= */
'use strict';

// ============================================================
//  PREENCHA COM SEUS DADOS (exigência da LGPD, arts. 9º e 41)
//  Eles aparecem nos Termos de Uso e na Política de Privacidade.
//  TODO (PENDENTE): trocar nome e email pelos dados reais do responsável
//  antes de colocar o app em uso público. Enquanto começarem com
//  "[PENDENTE", os documentos mostram o aviso de pendência e o console avisa.
// ============================================================
const RESPONSAVEL = {
  nome: '[PENDENTE: NOME DO RESPONSÁVEL PELO PROJETO]',
  email: '[PENDENTE: e-mail de contato do responsável]',
  cidade: 'Cuiabá/MT',
  data: '20 de novembro de 2026',
};
// Deve ser IGUAL a VERSAO_TERMOS no server.js
const VERSAO_TERMOS = '2026-11-20';
if (Object.values(RESPONSAVEL).some(v => String(v).startsWith('[PENDENTE')))
  console.warn('ClimaLab: dados do responsável (LGPD) ainda pendentes em app.js → RESPONSAVEL.');
// Endereço e convite do Tailscale NÃO ficam mais no código (não vão para o GitHub).
// Eles ficam no arquivo .env do servidor (ENDERECO_TAILSCALE / CONVITE_TAILSCALE),
// e o servidor os entrega em GET /config.js como window.CLIMALAB_CONFIG.
// Sem o config.js (modo demonstração, offline, servidor antigo) os dois ficam vazios e o app funciona igual.
//  - ENDERECO_TAILSCALE: endereço do ClimaLab no Tailscale (no servidor: tailscale serve status). Vazio = só o endereço aberto.
//  - CONVITE_TAILSCALE: convite opcional (login.tailscale.com/admin/machines → servidor → "..." → Share…).
//    Vazio = o QR de ajuda leva para baixar o Tailscale e você libera o acesso da pessoa no painel.
const CFG = (typeof window.CLIMALAB_CONFIG === 'object' && window.CLIMALAB_CONFIG) || {};
const ENDERECO_TAILSCALE = typeof CFG.enderecoTailscale === 'string' ? CFG.enderecoTailscale.trim() : '';
const CONVITE_TAILSCALE = typeof CFG.conviteTailscale === 'string' ? CFG.conviteTailscale.trim() : '';

let DEMO = false, config = null, periodo = 'dia', ultimoTs = 0, alertaLocal = {}, pedidoGraficos = 0;
const $ = id => document.getElementById(id);

// ---------- Modo demonstração (dados simulados de Cuiabá) ----------
const demo = (() => {
  const cfg = { intervalo: 60, alertas: { ativo: true, tempMax: 38, tempMin: 15, umidMin: 30, umidMax: 85, ntfyTopico: '' } };
  const clima = ts => {
    const d = new Date(ts), h = d.getHours() + d.getMinutes() / 60;
    const dia = Math.floor(ts / 864e5);
    const base = 27 + 3 * Math.sin(dia * 1.7);
    const t = base + 6 * Math.sin((h - 9) / 24 * 2 * Math.PI) + Math.sin(ts / 9e5) * .6;
    const u = Math.max(18, Math.min(92, 62 - (t - 27) * 3.2 + Math.cos(dia) * 6));
    return { t: +t.toFixed(1), u: +u.toFixed(1) };
  };
  const hist = p => {
    const op = { dia: [864e5, 18e5], semana: [6048e5, 108e5], mes: [2592e6, 864e5] }[p];
    const out = []; const ag = Date.now();
    for (let ts = Math.floor((ag - op[0]) / op[1]) * op[1]; ts <= ag; ts += op[1]) {
      const c = clima(ts + op[1] / 2); let mn = c.t, mx = c.t;
      if (p === 'mes') { mn = clima(ts + 6 * 36e5).t; mx = clima(ts + 15 * 36e5).t; c.t = +((mn + mx) / 2).toFixed(1); }
      out.push({ ts, ...c, tMin: mn, tMax: mx });
    }
    return out;
  };
  return {
    atual: () => { const c = clima(Date.now());
      return { usuario: 'demonstração', ultima: { ts: Date.now(), ...c, sd: true, s: [{ t: +(c.t + .5).toFixed(1), u: +(c.u + 2).toFixed(1) }, c, { t: +(c.t - .5).toFixed(1), u: +(c.u - 1).toFixed(1) }] }, online: true, config: cfg, alertas: [] }; },
    historico: hist,
    salvar: n => { if (n.intervalo) cfg.intervalo = n.intervalo; if (n.alertas) Object.assign(cfg.alertas, n.alertas); return cfg; }
  };
})();

// ---------- API ----------
async function api(caminho, opcoes) {
  if (DEMO) {
    if (caminho === '/api/atual') return demo.atual();
    if (caminho.startsWith('/api/historico')) return demo.historico(new URL(caminho, location.href).searchParams.get('periodo'));
    if (caminho === '/api/config') return demo.salvar(JSON.parse(opcoes.body));
    return { ok: true };
  }
  let r;
  try { r = await fetch(caminho, { credentials: 'same-origin', ...opcoes }); }
  catch { throw new Error('Sem conexão com o servidor'); }
  if (r.status === 401 && caminho !== '/api/login' && !opcoes?.semRedirecionar) { mostrarLogin(); throw new Error('login'); }
  const dados = await r.json().catch(() => ({}));
  if (r.status === 403 && dados.precisaAceitar) { mostrarAceite(); throw new Error('login'); }
  if (!r.ok) throw new Error(dados.erro || 'Erro ' + r.status);
  return dados;
}
const postJSON = (caminho, corpo, extra) => api(caminho, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo || {}), ...extra });

// ---------- Login e aceite dos termos ----------
let timerAtual = null;
function pararAtualizacao() { clearInterval(timerAtual); timerAtual = null; }
// Apaga da página os dados da sessão anterior (lista de usuários, e-mail, alertas...),
// para que outra pessoa que entre no mesmo aparelho não veja nada do usuário anterior.
function limparSessao() {
  $('cardAdmin').hidden = true;
  $('listaUsuarios').replaceChildren();
  $('iEmail').textContent = '--';
  $('iUsuario').textContent = '--';
  ['nuUsuario', 'nuEmail', 'nuSenha', 'senhaAtual', 'senhaNova', 'senhaExcluir', 'aTopico'].forEach(id => { if ($(id)) $(id).value = ''; });
  $('listaAlertas').innerHTML = '<div class="vazio">Nenhum alerta ainda</div>';
  ['gTemp', 'gUmid', 'miniGraf'].forEach(id => { const c = $(id); c._dados = c._redesenhar = null; c._sel = null; c.getContext('2d').clearRect(0, 0, c.width, c.height); });
  alertaLocal = {}; config = null; ultimoTs = 0; pedidoGraficos++;
}
function mostrarLogin() {
  limparSessao();
  $('telaAceite').classList.remove('show');
  telaSenha('login');
  $('login').classList.add('show'); pararAtualizacao();
  setTimeout(() => $('lUsuario').focus(), 50);
}
// Alterna entre: login | esqueci (pedir código) | redefinir (digitar código e nova senha)
function telaSenha(qual) {
  $('formLogin').hidden = qual !== 'login';
  $('formEsqueci').hidden = qual !== 'esqueci';
  $('formRedefinir').hidden = qual !== 'redefinir';
  ['lErro', 'eErro', 'rErro'].forEach(id => { $(id).textContent = ''; });
  const id = { esqueci: 'eId', redefinir: 'rId', login: 'lUsuario' }[qual];
  if (qual !== 'login' && !$(id).value) $(id).value = $('lUsuario').value || $('eId').value;
  setTimeout(() => $(qual === 'redefinir' && $('rId').value ? 'rCodigo' : id).focus(), 50);
}
$('formEsqueci').onsubmit = async e => {
  e.preventDefault(); $('eErro').textContent = '';
  const botao = e.submitter; if (botao) botao.disabled = true;
  try {
    const r = await postJSON('/api/esqueci', { identificador: $('eId').value.trim() });
    $('rId').value = $('eId').value.trim();
    telaSenha('redefinir');
    $('rDica').textContent = r.mensagem + ' O código vale por 30 minutos.';
  } catch (err) { $('eErro').textContent = err.message; }
  finally { if (botao) botao.disabled = false; }
};
$('formRedefinir').onsubmit = async e => {
  e.preventDefault(); $('rErro').textContent = '';
  if ($('rNova').value !== $('rConf').value) { $('rErro').textContent = 'As duas senhas não são iguais.'; return; }
  try {
    await postJSON('/api/redefinir', { identificador: $('rId').value.trim(), codigo: $('rCodigo').value, nova: $('rNova').value });
    const quem = $('rId').value.trim();
    ['rCodigo', 'rNova', 'rConf'].forEach(id => { $(id).value = ''; });
    telaSenha('login');
    if (!quem.includes('@')) $('lUsuario').value = quem;
    toast('Senha nova salva ✔ Entre com ela.');
    $('lSenha').focus();
  } catch (err) { $('rErro').textContent = err.message; }
};

// ---------- Conta e painel do administrador ----------
// Só o administrador muda alertas e período (o servidor também confere e responde 403).
let souAdmin = false;
const CAMPOS_ADMIN = ['aAtivo', 'aTmax', 'aTmin', 'aUmin', 'aUmax', 'aTopico', 'intervaloCustom'];
function aplicarPermissoes() {
  const bloquear = !DEMO && !souAdmin;
  CAMPOS_ADMIN.forEach(id => { const el = $(id); if (el) el.disabled = bloquear; });
  document.querySelectorAll('#chipsIntervalo .chip').forEach(c => { c.disabled = bloquear; });
  // aviso visível no topo dos cartões de alertas e de período
  ['aAtivo', 'chipsIntervalo'].forEach(id => {
    const card = $(id)?.closest('.card'); if (!card) return;
    let aviso = card.querySelector('.aviso-admin');
    if (bloquear && !aviso) {
      aviso = document.createElement('p'); aviso.className = 'aviso-admin';
      aviso.textContent = '🔒 Só o administrador pode alterar estas configurações.';
      card.prepend(aviso);
    } else if (!bloquear && aviso) aviso.remove();
  });
}
function avisoSoAdmin() {
  if (DEMO || souAdmin) return false;
  toast('Só o administrador pode mudar os alertas e o período de leitura'); return true;
}
async function carregarConta() {
  if (DEMO) return;
  $('cardAdmin').hidden = true; // só aparece de novo se o servidor confirmar que é admin
  souAdmin = false; aplicarPermissoes();
  try {
    const eu = await api('/api/eu');
    $('iEmail').textContent = eu.email || 'não cadastrado';
    $('cardAdmin').hidden = !eu.admin;
    souAdmin = !!eu.admin; aplicarPermissoes();
    if (eu.admin) carregarUsuarios();
  } catch {}
}
function desenharUsuarios(dados) {
  $('seloEmail').textContent = dados.emailConfigurado ? 'e-mail ativo' : 'e-mail não configurado';
  $('seloEmail').classList.toggle('aviso', !dados.emailConfigurado);
  $('dicaEmail').hidden = dados.emailConfigurado;
  // montado com textContent: nomes e e-mails nunca viram código na página
  $('listaUsuarios').replaceChildren(...dados.usuarios.map(u => {
    const item = document.createElement('div'); item.className = 'usuario-item';
    const quem = document.createElement('div'); quem.className = 'quem';
    const nome = document.createElement('b'); nome.textContent = u.usuario; quem.append(nome);
    if (u.admin) { const et = document.createElement('span'); et.className = 'etiqueta'; et.textContent = 'admin'; quem.append(et); }
    const mail = document.createElement('small'); mail.textContent = u.email || '⚠ sem e-mail (não consegue recuperar a senha)'; quem.append(mail);
    const acoes = document.createElement('div'); acoes.className = 'acoes-u';
    const bEmail = document.createElement('button'); bEmail.type = 'button'; bEmail.textContent = 'E-mail';
    bEmail.onclick = () => editarEmail(u); acoes.append(bEmail);
    if (!u.admin) {
      const bRem = document.createElement('button'); bRem.type = 'button'; bRem.className = 'remover'; bRem.textContent = 'Remover';
      bRem.onclick = () => removerUsuario(u.usuario); acoes.append(bRem);
    }
    item.append(quem, acoes); return item;
  }));
}
async function carregarUsuarios() {
  try { desenharUsuarios(await api('/api/admin/usuarios')); } catch (e) { if (e.message !== 'login') toast(e.message); }
}
async function editarEmail(u) {
  const novo = prompt(`Novo e-mail de "${u.usuario}":`, u.email || '');
  if (novo === null) return;
  try { await postJSON('/api/admin/usuarios/email', { usuario: u.usuario, email: novo.trim() }); toast('E-mail atualizado ✔'); carregarUsuarios(); carregarConta(); }
  catch (e) { if (e.message !== 'login') toast(e.message); }
}
async function removerUsuario(nome) {
  if (!confirm(`Remover a conta "${nome}"? A pessoa perde o acesso na hora. Não dá para desfazer.`)) return;
  try { await postJSON('/api/admin/usuarios/remover', { usuario: nome }); toast(`Conta "${nome}" removida`); carregarUsuarios(); }
  catch (e) { if (e.message !== 'login') toast(e.message); }
}
$('formNovoUsuario').onsubmit = async e => {
  e.preventDefault();
  try {
    await postJSON('/api/admin/usuarios', { usuario: $('nuUsuario').value.trim(), email: $('nuEmail').value.trim(), senha: $('nuSenha').value });
    toast(`Conta "${$('nuUsuario').value.trim()}" criada ✔`);
    ['nuUsuario', 'nuEmail', 'nuSenha'].forEach(id => { $(id).value = ''; });
    carregarUsuarios();
  } catch (err) { if (err.message !== 'login') toast(err.message); }
};
async function emailTeste() {
  toast('Enviando…');
  try { const r = await postJSON('/api/admin/email-teste'); toast(r.mensagem + ' ✔'); }
  catch (e) { if (e.message !== 'login') toast(e.message); }
}
function mostrarAceite() {
  $('login').classList.remove('show');
  $('chkAceite').checked = false; $('btnAceitar').disabled = true; $('aceiteErro').textContent = '';
  $('telaAceite').classList.add('show'); pararAtualizacao();
}
function entrarNoApp() {
  $('login').classList.remove('show'); $('telaAceite').classList.remove('show');
  iniciar();
}
$('formLogin').onsubmit = async e => {
  e.preventDefault(); $('lErro').textContent = '';
  try {
    const r = await postJSON('/api/login', { usuario: $('lUsuario').value.trim(), senha: $('lSenha').value });
    $('lSenha').value = '';
    if (r.precisaAceitar) mostrarAceite(); else entrarNoApp();
  } catch (err) { $('lErro').textContent = err.message; $('lSenha').value = ''; }
};
$('chkAceite').onchange = e => { $('btnAceitar').disabled = !e.target.checked; };
async function aceitar() {
  $('aceiteErro').textContent = '';
  try { await postJSON('/api/aceitar-termos', { versao: VERSAO_TERMOS, aceito: true }); entrarNoApp(); }
  catch (e) { if (e.message !== 'login') $('aceiteErro').textContent = e.message; }
}
async function sair() {
  if (DEMO) return toast('Modo demonstração');
  try { await postJSON('/api/logout'); } catch {}
  mostrarLogin();
}

// ---------- Conta: trocar senha, baixar dados, excluir ----------
$('formSenha').onsubmit = async e => {
  e.preventDefault();
  if (DEMO) return toast('Modo demonstração');
  try {
    await postJSON('/api/senha', { atual: $('senhaAtual').value, nova: $('senhaNova').value });
    $('senhaAtual').value = $('senhaNova').value = '';
    toast('Senha alterada ✔ Os outros aparelhos foram desconectados.');
  } catch (err) { if (err.message !== 'login') toast(err.message); }
};
async function baixarArquivo(caminho, nome) {
  if (DEMO) return toast('No modo demonstração não há dados para baixar');
  try {
    const r = await fetch(caminho, { credentials: 'same-origin' });
    if (r.status === 401) return mostrarLogin();
    if (r.status === 403) return mostrarAceite();
    if (!r.ok) throw new Error('Erro ' + r.status);
    const url = URL.createObjectURL(await r.blob());
    const a = document.createElement('a'); a.href = url; a.download = nome; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('Arquivo baixado ✔');
  } catch (e) { toast(e.message.startsWith('Erro') ? e.message : 'Sem conexão com o servidor'); }
}
function mostrarExclusao(sim) {
  $('formExcluir').hidden = !sim; $('btnQueroExcluir').hidden = sim;
  if (sim) $('senhaExcluir').focus(); else $('senhaExcluir').value = '';
}
$('formExcluir').onsubmit = async e => {
  e.preventDefault();
  if (DEMO) return toast('Modo demonstração');
  try {
    await postJSON('/api/excluir-conta', { senha: $('senhaExcluir').value }, { semRedirecionar: true });
    mostrarExclusao(false); toast('Conta excluída. Seus dados foram apagados.'); mostrarLogin();
  } catch (err) { toast(err.message); }
};

// ---------- Documentos legais ----------
const TITULOS = { termos: 'Termos de Uso', privacidade: 'Política de Privacidade', cookies: 'Política de Cookies' };
function abrirDoc(nome) {
  const t = $('doc-' + nome); if (!t) return;
  const corpo = $('docCorpo'); corpo.replaceChildren(t.content.cloneNode(true));
  corpo.querySelectorAll('[data-resp]').forEach(el => { el.textContent = RESPONSAVEL[el.dataset.resp] || ''; });
  $('docTitulo').textContent = TITULOS[nome];
  $('janelaDoc').classList.add('show'); corpo.scrollTop = 0;
}
const fecharDoc = () => $('janelaDoc').classList.remove('show');
$('janelaDoc').addEventListener('click', e => { if (e.target === $('janelaDoc')) fecharDoc(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') fecharDoc(); });

// ---------- Aviso de cookies (só essenciais: é informativo) ----------
const CHAVE_COOKIES = 'climalab_aviso_cookies';
try { if (localStorage.getItem(CHAVE_COOKIES) !== '1') $('avisoCookies').classList.add('show'); } catch { $('avisoCookies').classList.add('show'); }
function cookiesOk() { try { localStorage.setItem(CHAVE_COOKIES, '1'); } catch {} $('avisoCookies').classList.remove('show'); }

// ---------- Instalar o app (PWA) ----------
let pedidoInstalacao = null, swFalhou = false;
const ehIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.userAgent.includes('Macintosh') && navigator.maxTouchPoints > 1);
const ehAndroid = /Android/i.test(navigator.userAgent);
const instalado = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); pedidoInstalacao = e; atualizarInstalar(); });
window.addEventListener('appinstalled', () => { pedidoInstalacao = null; toast('ClimaLab instalado ✔'); atualizarInstalar(); });
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => { swFalhou = true; atualizarInstalar(); });
}
async function instalar() {
  if (!pedidoInstalacao) return ir('instalar');
  pedidoInstalacao.prompt();
  await pedidoInstalacao.userChoice;
  pedidoInstalacao = null; atualizarInstalar();
}
function atualizarInstalar() {
  $('btnInstalarTopo').classList.toggle('show', !instalado() && (!!pedidoInstalacao || ehIOS));
  const caixa = $('instalarEstado');
  let html;
  if (DEMO) html = '<div class="aviso">No modo demonstração (arquivo aberto direto) não dá para instalar. Abra pelo endereço do servidor.</div>';
  else if (instalado()) html = '<div class="ok-msg">✔ O ClimaLab já está instalado neste aparelho.</div>';
  else if (pedidoInstalacao) html = '';
  else if (!window.isSecureContext || swFalhou)
    html = '<div class="aviso"><b>Este endereço não permite instalar daqui.</b> O navegador só instala apps com um certificado HTTPS confiável. ' +
           (ENDERECO_TAILSCALE ? 'Toque em <b>Instalar o app</b>: ele abre o endereço seguro do Tailscale, onde a instalação funciona.</div>'
                               : 'Use o endereço do <b>Tailscale</b> (termina em <code>.ts.net</code>) ou instale o certificado do Caddy no aparelho (veja o LEIAME).</div>');
  else html = '<p class="dica" style="margin:0">' + (ehIOS ? 'No iPhone, a instalação é pelo botão Compartilhar do Safari: veja o passo a passo abaixo.' : 'Siga o passo a passo do seu aparelho.') + '</p>';
  // As duas opções sempre à mão: instalar o app e baixar o Tailscale
  if (!DEMO && !instalado()) {
    const seguro = window.isSecureContext && !swFalhou;
    const ts = ENDERECO_TAILSCALE.replace(/\/+$/, '');
    let botao = '';
    if (pedidoInstalacao) botao = '<button class="btn" data-acao="instalar" type="button">⬇ Instalar o app</button>';
    else if (!seguro && ts && ts !== location.origin) botao = `<a class="btn" href="${ts}">⬇ Instalar o app</a>`;
    else if (seguro) botao = '<button class="btn" data-acao="verPassos" type="button">⬇ Como instalar</button>';
    const tsBotao = ts ? `<a class="btn btn-sec" href="${CONVITE_TAILSCALE.trim() || 'https://tailscale.com/download'}" target="_blank" rel="noopener noreferrer">⬇ Baixar o Tailscale</a>` : '';
    html += `<div class="botoes-instalar">${botao}${tsBotao}</div>` +
            (ts ? '<p class="dica" style="margin:8px 0 0">Para usar fora de casa, o aparelho precisa do <b>Tailscale</b> instalado e ligado.</p>' : '');
  }
  caixa.innerHTML = html;
  $('passosAndroid').classList.toggle('destaque', ehAndroid);
  $('passosIOS').classList.toggle('destaque', ehIOS);
  $('passosPC').classList.toggle('destaque', !ehAndroid && !ehIOS);
}
// ---------- QR Codes: Tailscale (de qualquer lugar) ou o endereço aberto agora ----------
let qrEscolhido = '';

function opcoesQR() {
  const aberto = location.protocol === 'file:' ? '' : location.origin;
  const ts = ENDERECO_TAILSCALE.replace(/\/+$/, '');
  return [
    ts && { id: 'tailscale', rotulo: 'De qualquer lugar (Tailscale)', url: ts },
    aberto && aberto !== ts && { id: 'casa', rotulo: ts ? 'No Wi-Fi de casa' : 'Este endereço', url: aberto },
  ].filter(Boolean);
}
function qrPara(img, texto) {
  if (typeof qrcode !== 'function') return;
  try { const q = qrcode(0, 'M'); q.addData(texto); q.make(); img.src = q.createDataURL(5, 2); } catch {}
}
function desenharQR() {
  const opcoes = opcoesQR();
  if (!opcoes.length) { $('qrEndereco').textContent = 'Abra pelo endereço do servidor'; return; }
  const opcao = opcoes.find(o => o.id === qrEscolhido) || opcoes[0];
  qrEscolhido = opcao.id;
  $('qrEndereco').textContent = opcao.url;
  qrPara($('qrImg'), opcao.url);
  const botoes = $('qrOpcoes');
  botoes.hidden = opcoes.length < 2;
  botoes.innerHTML = opcoes.map(o =>
    `<button type="button" data-acao="escolherQR:${o.id}" aria-pressed="${o.id === opcao.id}" class="${o.id === opcao.id ? 'ativo' : ''}">${o.rotulo}</button>`).join('');
  $('qrTexto').textContent = opcao.id === 'tailscale'
    ? 'Aponte a câmera do celular para o código. Funciona no 4G ou em qualquer Wi-Fi, com o app Tailscale ligado no celular.'
    : 'Aponte a câmera do celular para o código. Ele abre este mesmo endereço, e aí é só seguir os passos do seu aparelho.';
  // Ajuda para quem ainda não tem o Tailscale
  const ajuda = $('ajudaTailscale');
  ajuda.hidden = opcao.id !== 'tailscale';
  if (!ajuda.hidden) {
    const link = CONVITE_TAILSCALE.trim() || 'https://tailscale.com/download';
    qrPara($('qrTailscale'), link);
    $('linkTailscale').href = link;
    $('linkTailscale').textContent = CONVITE_TAILSCALE ? '⬇ Abrir convite do Tailscale' : '⬇ Baixar o Tailscale';
    $('passosTailscale').innerHTML = CONVITE_TAILSCALE
      ? '<li>Aceite o convite e crie sua conta (pode entrar com o Google).</li><li>Baixe o app <b>Tailscale</b>, entre com a mesma conta e ligue a chave.</li><li>Volte e leia o primeiro código: o ClimaLab abre.</li>'
      : '<li>Baixe o app <b>Tailscale</b> e crie sua conta (pode entrar com o Google).</li><li>Mande o e-mail da conta para o administrador do ClimaLab liberar seu acesso.</li><li>Com a chave do Tailscale ligada, leia o primeiro código: o ClimaLab abre.</li>';
  }
}
function escolherQR(id) { qrEscolhido = id; desenharQR(); }
function verPassos() { $(ehIOS ? 'passosIOS' : ehAndroid ? 'passosAndroid' : 'passosPC').scrollIntoView({ behavior: 'smooth', block: 'start' }); }

// ---------- Utilidades ----------
const fmtHora = ts => new Date(ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
const fmtIntervalo = s => s < 60 ? `${s} s` : s < 3600 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(s % 3600 ? 1 : 0)} h`;
function toast(msg) { const t = $('toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(t._t); t._t = setTimeout(() => t.classList.remove('show'), 3200); }
function saudacao() { const h = new Date().getHours(); $('saud').textContent = h < 12 ? 'Bom dia!' : h < 18 ? 'Boa tarde!' : 'Boa noite!'; }

// ---------- Gráfico (canvas, sem bibliotecas) ----------
function grafico(canvas, dados, chave, cor, unidade, compacto, per = periodo) {
  const dpr = window.devicePixelRatio || 1, W = canvas.clientWidth, H = canvas.clientHeight;
  if (!W || !H) return;
  canvas.width = W * dpr; canvas.height = H * dpr;
  const c = canvas.getContext('2d'); c.scale(dpr, dpr); c.clearRect(0, 0, W, H);
  canvas._redesenhar = () => grafico(canvas, dados, chave, cor, unidade, compacto, per);
  if (!dados.length) { c.fillStyle = '#8E9AB0'; c.font = '13px "Plus Jakarta Sans", sans-serif'; c.textAlign = 'center'; c.fillText('Sem dados neste período', W / 2, H / 2); return; }
  const pad = compacto ? { l: 6, r: 6, t: 10, b: 18 } : { l: 34, r: 10, t: 12, b: 24 };
  const vals = dados.map(d => d[chave]);
  let mn = Math.min(...vals), mx = Math.max(...vals); const folga = Math.max(1, (mx - mn) * .15); mn -= folga; mx += folga;
  const x = i => pad.l + (dados.length === 1 ? (W - pad.l - pad.r) / 2 : i * (W - pad.l - pad.r) / (dados.length - 1));
  const y = v => pad.t + (1 - (v - mn) / (mx - mn)) * (H - pad.t - pad.b);
  c.font = '10.5px "Plus Jakarta Sans", sans-serif'; c.fillStyle = '#8E9AB0'; c.strokeStyle = '#EDF1F7'; c.lineWidth = 1;
  if (!compacto) for (let k = 0; k <= 3; k++) { const v = mn + (mx - mn) * k / 3, yy = y(v); c.beginPath(); c.moveTo(pad.l, yy); c.lineTo(W - pad.r, yy); c.stroke(); c.textAlign = 'right'; c.fillText(v.toFixed(0), pad.l - 6, yy + 3); }
  // rótulos do eixo X
  c.textAlign = 'center'; const nRot = compacto ? 4 : 5;
  for (let k = 0; k < nRot; k++) {
    const i = Math.round(k * (dados.length - 1) / (nRot - 1)); const d = new Date(dados[i].ts);
    const txt = per === 'mes' && !compacto ? d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })
              : per === 'semana' && !compacto ? d.toLocaleDateString('pt-BR', { weekday: 'short' }).replace('.', '') : fmtHora(dados[i].ts);
    c.fillText(txt, Math.min(Math.max(x(i), pad.l + 14), W - pad.r - 14), H - 5);
  }
  // área
  const g = c.createLinearGradient(0, pad.t, 0, H - pad.b); g.addColorStop(0, cor + '55'); g.addColorStop(1, cor + '00');
  c.beginPath(); dados.forEach((d, i) => i ? c.lineTo(x(i), y(d[chave])) : c.moveTo(x(i), y(d[chave])));
  c.lineTo(x(dados.length - 1), H - pad.b); c.lineTo(x(0), H - pad.b); c.closePath(); c.fillStyle = g; c.fill();
  // linha
  c.beginPath(); dados.forEach((d, i) => i ? c.lineTo(x(i), y(d[chave])) : c.moveTo(x(i), y(d[chave])));
  c.strokeStyle = cor; c.lineWidth = 2.5; c.lineJoin = 'round'; c.stroke();
  if (dados.length === 1) { c.fillStyle = cor; c.beginPath(); c.arc(x(0), y(dados[0][chave]), 5, 0, 7); c.fill(); } // só 1 leitura: mostra um ponto
  // tooltip
  if (canvas._sel != null && dados[canvas._sel]) {
    const i = canvas._sel, d = dados[i], xx = x(i), yy = y(d[chave]);
    c.strokeStyle = '#C9D2E3'; c.setLineDash([4, 4]); c.beginPath(); c.moveTo(xx, pad.t); c.lineTo(xx, H - pad.b); c.stroke(); c.setLineDash([]);
    c.fillStyle = '#fff'; c.strokeStyle = cor; c.lineWidth = 3; c.beginPath(); c.arc(xx, yy, 5, 0, 7); c.fill(); c.stroke();
    const quando = per === 'dia' ? fmtHora(d.ts) : new Date(d.ts).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: per === 'semana' ? '2-digit' : undefined, minute: per === 'semana' ? '2-digit' : undefined });
    const txt = `${d[chave].toFixed(1)}${unidade} · ${quando}`; c.font = 'bold 11.5px "Plus Jakarta Sans", sans-serif';
    const tw = c.measureText(txt).width + 16, tx = Math.min(Math.max(xx - tw / 2, 2), W - tw - 2);
    c.fillStyle = '#0B2550'; c.beginPath(); c.roundRect(tx, 0, tw, 22, 8); c.fill(); c.fillStyle = '#fff'; c.textAlign = 'left'; c.fillText(txt, tx + 8, 15);
  }
  canvas._dados = dados; canvas._x = x;
}
function ativarToque(canvas) {
  const sel = e => { if (!canvas._dados) return; const r = canvas.getBoundingClientRect(); const px = (e.touches ? e.touches[0].clientX : e.clientX) - r.left;
    let best = 0, bd = 1e9; canvas._dados.forEach((_, i) => { const dd = Math.abs(canvas._x(i) - px); if (dd < bd) { bd = dd; best = i; } }); canvas._sel = best; canvas._redesenhar(); };
  canvas.addEventListener('pointermove', sel); canvas.addEventListener('pointerdown', sel);
  canvas.addEventListener('pointerleave', () => { canvas._sel = null; canvas._redesenhar && canvas._redesenhar(); });
}
['gTemp', 'gUmid'].forEach(id => ativarToque($(id)));

// ---------- Tela inicial ----------
async function atualizarAtual() {
  try {
    const r = await api('/api/atual');
    config = r.config;
    const st = $('status');
    st.className = 'status ' + (DEMO ? 'demo' : r.online ? 'on' : '');
    st.querySelector('span').textContent = DEMO ? 'demonstração' : r.online ? 'online' : 'estação offline';
    $('iModo').textContent = DEMO ? 'Demonstração (simulado)' : 'Servidor caseiro';
    $('iIntervalo').textContent = fmtIntervalo(config.intervalo);
    $('iAlertas').textContent = config.alertas.ativo ? 'Ativados' : 'Desligados';
    $('iUsuario').textContent = r.usuario || '--';
    if (r.ultima) {
      const { t, u, ts } = r.ultima;
      $('vTemp').innerHTML = `${t.toFixed(1).replace('.', ',')}<sup>°C</sup>`; $('vUmid').innerHTML = `${Math.round(u)}<sup>%</sup>`;
      $('vTempSub').textContent = t >= 35 ? 'Muito quente' : t >= 30 ? 'Quente' : t >= 22 ? 'Agradável' : 'Fresco';
      $('vUmidSub').textContent = u < 20 ? 'Emergência (seca)' : u < 30 ? 'Atenção: ar seco' : u < 60 ? 'Adequada' : 'Ar úmido';
      $('iUltima').textContent = fmtHora(ts);
      // sensores: s = [base, meio, topo]
      const sens = r.ultima.s || [];
      [['sBase', sens[0]], ['sMeio', sens[1]], ['sTopo', sens[2]]].forEach(([id, v]) => {
        const el = $(id); el.classList.toggle('falha', !!sens.length && !v);
        el.querySelector('b').textContent = v ? v.t.toFixed(1).replace('.', ',') + '°' : sens.length ? 'falha' : '--';
        el.querySelector('span').textContent = v ? Math.round(v.u) + '%' : '--';
      });
      const ok = sens.filter(Boolean).length;
      $('seloSensores').textContent = sens.length ? `${ok} DHT22 ativo${ok === 1 ? '' : 's'}` : '--';
      $('seloSensores').classList.toggle('aviso', sens.length && ok < 3);
      $('iSD').textContent = r.ultima.sd ? 'Ativo' : 'Sem cartão';
      $('iSD').style.color = r.ultima.sd ? 'var(--ok)' : 'var(--perigo)';
      verificarAlertaNavegador(t, u);
      if (ts !== ultimoTs) { ultimoTs = ts; carregarMini(); }
    }
    preencherAlertas(r.alertas || []);
  } catch (e) {
    if (e.message !== 'login') { const st = $('status'); st.className = 'status'; st.querySelector('span').textContent = 'sem conexão'; }
  }
}
async function carregarMini() {
  try {
    const d = await api('/api/historico?periodo=dia');
    grafico($('miniGraf'), d, 't', '#F0802A', '°C', true, 'dia');
  } catch {}
}

// ---------- Gráficos ----------
// Cada pedido ganha um número (pedidoGraficos): se o usuário trocar de aba antes da resposta chegar,
// a resposta antiga é descartada (não sobrescreve o período escolhido depois).
async function carregarGraficos() {
  const p = periodo, meu = ++pedidoGraficos;
  let d;
  try { d = await api('/api/historico?periodo=' + p); }
  catch (e) {
    if (meu === pedidoGraficos && e.message !== 'login') toast(e.message + ' — os gráficos podem estar desatualizados');
    return;
  }
  if (meu !== pedidoGraficos || p !== periodo) return; // resposta de um período que não está mais na tela
  $('gTemp')._sel = $('gUmid')._sel = null;
  grafico($('gTemp'), d, 't', '#F0802A', '°C', false, p); grafico($('gUmid'), d, 'u', '#2B8BE6', '%', false, p);
  const est = (k, f = 1) => { if (!d.length) return ['--', '--', '--']; const v = d.map(x => x[k]);
    return [Math.min(...v), v.reduce((a, b) => a + b, 0) / v.length, Math.max(...v)].map(n => n.toFixed(f)); };
  const tmin = d.length ? Math.min(...d.map(x => x.tMin ?? x.t)).toFixed(1) : '--';
  const tmax = d.length ? Math.max(...d.map(x => x.tMax ?? x.t)).toFixed(1) : '--';
  const [, tm] = est('t'); const [um0, um, um1] = est('u', 0);
  $('rTmin').textContent = tmin + '°'; $('rTmed').textContent = tm + '°'; $('rTmax').textContent = tmax + '°';
  $('rUmin').textContent = um0 + '%'; $('rUmed').textContent = um + '%'; $('rUmax').textContent = um1 + '%';
}
$('abasPeriodo').onclick = e => { const b = e.target.closest('button'); if (!b) return;
  document.querySelectorAll('#abasPeriodo button').forEach(x => x.classList.toggle('ativo', x === b)); periodo = b.dataset.p; carregarGraficos(); };

// ---------- Alertas ----------
function preencherFormAlertas() {
  const a = config.alertas; $('aAtivo').checked = a.ativo; $('aTmax').value = a.tempMax; $('aTmin').value = a.tempMin;
  $('aUmin').value = a.umidMin; $('aUmax').value = a.umidMax;
  // Para quem não é admin o servidor não manda o tópico (só diz se está configurado)
  $('aTopico').value = a.ntfyTopico || '';
  $('aTopico').placeholder = (!souAdmin && !DEMO && a.ntfyConfigurado) ? 'configurado pelo administrador' : 'ex.: climalab-estacao-8472xk';
}
function preencherAlertas(lista) {
  // monta com textContent (nunca innerHTML com dados vindos do servidor)
  const caixa = $('listaAlertas');
  if (!lista.length) { caixa.innerHTML = '<div class="vazio">Nenhum alerta ainda</div>'; return; }
  caixa.replaceChildren(...lista.map(a => {
    const item = document.createElement('div'); item.className = 'alerta-item';
    const bola = document.createElement('div'); bola.className = 'bola'; bola.textContent = '!';
    const txt = document.createElement('div'); const b = document.createElement('b'); b.textContent = a.titulo;
    const sp = document.createElement('span'); sp.textContent = `${a.msg} · ${fmtHora(a.ts)}`;
    txt.append(b, document.createElement('br'), sp); item.append(bola, txt); return item;
  }));
}
async function salvarAlertas() {
  if (avisoSoAdmin()) return false;
  // Campo vazio NÃO pode virar 0 (com o + unário, '' vira 0 e o alerta dispararia o tempo todo)
  const num = id => { const v = $(id).value.trim(); return v === '' ? NaN : Number(v.replace(',', '.')); };
  const alertas = { ativo: $('aAtivo').checked, tempMax: num('aTmax'), tempMin: num('aTmin'), umidMin: num('aUmin'), umidMax: num('aUmax'), ntfyTopico: $('aTopico').value.trim() };
  if (![alertas.tempMax, alertas.tempMin, alertas.umidMin, alertas.umidMax].every(Number.isFinite)) { toast('Preencha todos os limites com números'); return false; }
  if (alertas.tempMin < -40 || alertas.tempMax > 80) { toast('Temperatura: use valores entre -40 e 80 °C'); return false; }
  if (alertas.umidMin < 0 || alertas.umidMax > 100) { toast('Umidade: use valores entre 0 e 100%'); return false; }
  if (alertas.tempMin >= alertas.tempMax) { toast('"Temperatura abaixo de" precisa ser menor que "Temperatura acima de"'); return false; }
  if (alertas.umidMin >= alertas.umidMax) { toast('"Umidade abaixo de" precisa ser menor que "Umidade acima de"'); return false; }
  try { config = await postJSON('/api/config', { alertas }); alertaLocal = {}; toast('Alertas salvos ✔'); atualizarAtual(); return true; }
  catch (e) { if (e.message !== 'login') toast(e.message); return false; }
}
async function testarPush() {
  if (DEMO) return toast('No modo demonstração o push não é enviado');
  if (!(await salvarAlertas())) return;
  try { await postJSON('/api/teste-push'); toast('Push de teste enviado — confira o app ntfy'); } catch (e) { toast(e.message); }
}
async function permitirNotif() {
  if (!('Notification' in window)) return toast('Este navegador não suporta notificações');
  const p = await Notification.requestPermission(); toast(p === 'granted' ? 'Avisos do navegador ativados ✔' : 'Permissão negada');
}
function verificarAlertaNavegador(t, u) { // aviso extra enquanto o app está aberto
  if (!config?.alertas.ativo) return; const a = config.alertas;
  const regras = { tempMax: [t > a.tempMax, `Temperatura alta: ${t.toFixed(1)} °C`], tempMin: [t < a.tempMin, `Temperatura baixa: ${t.toFixed(1)} °C`],
                   umidMin: [u < a.umidMin, `Umidade baixa: ${Math.round(u)}%`], umidMax: [u > a.umidMax, `Umidade alta: ${Math.round(u)}%`] };
  for (const [k, [disp, msg]] of Object.entries(regras)) {
    if (disp && !alertaLocal[k]) { toast('⚠️ ' + msg); try { if (Notification.permission === 'granted') new Notification('ClimaLab', { body: msg }); } catch {} }
    alertaLocal[k] = disp;
  }
}

// ---------- Período de leitura ----------
let intervaloEscolhido = null;
$('chipsIntervalo').onclick = e => { const b = e.target.closest('.chip'); if (!b) return; intervaloEscolhido = +b.dataset.s; $('intervaloCustom').value = ''; marcarChip(); };
$('intervaloCustom').oninput = e => { intervaloEscolhido = +e.target.value; marcarChip(); };
function marcarChip() { document.querySelectorAll('#chipsIntervalo .chip').forEach(c => c.classList.toggle('ativo', +c.dataset.s === (intervaloEscolhido ?? config?.intervalo))); }
async function salvarIntervalo() {
  if (avisoSoAdmin()) return;
  const s = intervaloEscolhido ?? config?.intervalo;
  if (!(s >= 15)) return toast('O período mínimo é 15 segundos');
  try { config = await postJSON('/api/config', { intervalo: s });
        toast(`Período alterado para ${fmtIntervalo(config.intervalo)} ✔`); atualizarAtual(); } catch (e) { if (e.message !== 'login') toast(e.message); }
}

// ---------- Navegação ----------
function ir(t) {
  document.querySelectorAll('.tela').forEach(s => s.classList.toggle('ativa', s.id === 't-' + t));
  document.querySelectorAll('nav button').forEach(b => b.classList.toggle('ativo', b.dataset.t === t || (t === 'instalar' && b.dataset.t === 'ajustes')));
  window.scrollTo(0, 0);
  if (t === 'graficos') carregarGraficos();
  if (t === 'alertas' && config) preencherFormAlertas();
  if (t === 'ajustes') { intervaloEscolhido = null; marcarChip(); }
  if (t === 'inicio') carregarMini();
  if (t === 'instalar') { atualizarInstalar(); desenharQR(); }
}
document.querySelector('nav').onclick = e => { const b = e.target.closest('button'); if (b) ir(b.dataset.t); };
window.addEventListener('resize', () => { ['gTemp', 'gUmid', 'miniGraf'].forEach(id => $(id)._redesenhar && $(id)._redesenhar()); });

// Todos os botões com data-acao (substitui os antigos onclick="..." no HTML, que a política de segurança bloqueia)
const ACOES = {
  ir, testarPush, permitirNotif, salvarAlertas, salvarIntervalo, sair, instalar, aceitar, cookiesOk, telaSenha, emailTeste, escolherQR, verPassos,
  doc: abrirDoc, fecharDoc,
  baixarDados: () => baixarArquivo('/api/meus-dados', 'climalab-meus-dados.json'),
  baixarCSV: () => baixarArquivo('/api/leituras.csv', 'climalab-leituras.csv'),
  mostrarExclusao: () => mostrarExclusao(true), cancelarExclusao: () => mostrarExclusao(false),
};
document.addEventListener('click', e => {
  const el = e.target.closest('[data-acao]'); if (!el) return;
  const [nome, arg] = el.dataset.acao.split(':');
  if (ACOES[nome]) { e.preventDefault(); ACOES[nome](arg); }
});

// ---------- Botão "mostrar senha" (olho) em todos os campos de senha ----------
const OLHO = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
const OLHO_FECHADO = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.9 17.9A10.4 10.4 0 0 1 12 19c-6.5 0-10-7-10-7a18.5 18.5 0 0 1 5.1-5.9M9.9 5.2A9.1 9.1 0 0 1 12 5c6.5 0 10 7 10 7a18.6 18.6 0 0 1-2.2 3.2M14.1 14.1a3 3 0 1 1-4.2-4.2"/><path d="M2 2l20 20"/></svg>';
document.querySelectorAll('input[type=password]').forEach(inp => {
  const caixa = document.createElement('div');
  caixa.className = 'campo-senha';
  inp.parentNode.insertBefore(caixa, inp);
  caixa.appendChild(inp);
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'ver-senha'; b.innerHTML = OLHO;
  b.setAttribute('aria-label', 'Mostrar senha'); b.title = 'Mostrar senha';
  b.addEventListener('click', () => {
    const mostrar = inp.type === 'password';
    inp.type = mostrar ? 'text' : 'password';
    b.innerHTML = mostrar ? OLHO_FECHADO : OLHO;
    b.setAttribute('aria-label', mostrar ? 'Esconder senha' : 'Mostrar senha'); b.title = b.getAttribute('aria-label');
    inp.focus();
  });
  caixa.appendChild(b);
  // ao enviar o formulário, esconde de novo (o navegador não guarda senha visível)
  inp.form?.addEventListener('submit', () => { inp.type = 'password'; b.innerHTML = OLHO; });
});

// ---------- Início ----------
DEMO = location.protocol === 'file:';
function iniciar() {
  saudacao();
  carregarConta();
  atualizarAtual().then(() => { if (!$('login').classList.contains('show')) carregarMini(); });
  clearInterval(timerAtual);
  timerAtual = setInterval(atualizarAtual, 10000); // "tempo real": atualiza a cada 10 s
}
async function verificarConta() {
  if (DEMO) return iniciar();
  try {
    const r = await api('/api/eu', { semRedirecionar: true });
    if (r.precisaAceitar) mostrarAceite(); else iniciar();
  } catch (e) {
    if (e.message === 'login') return;
    // 401 (semRedirecionar) cai aqui como erro comum; sem servidor, avisa na própria tela de login
    mostrarLogin();
    if (e.message === 'Sem conexão com o servidor') $('lErro').textContent = e.message;
  }
}
atualizarInstalar();
verificarConta();
