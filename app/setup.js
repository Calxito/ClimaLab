/*
  ClimaLab - configuração inicial (rodar no servidor)

  Uso:   node setup.js                 cria/atualiza um usuário ADMINISTRADOR e mostra o token do Arduino
         node setup.js --novo-token    gera outro token para o Arduino
         node setup.js --email         configura o envio de e-mails ("esqueci minha senha") pelo Gmail
         node setup.js --importar < lista.txt   cadastra em lote as linhas  email;senha  (contas comuns)
                                       (no Windows use o cadastrar_usuarios.bat, que faz tudo sozinho)

  No Docker:  docker compose run --rm climalab node setup.js [opção]

  Quem é criado aqui é administrador: vê, no app, o painel "Usuários" para criar as outras contas.
*/
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const readline = require('readline');

const PASTA_DADOS = process.env.PASTA_DADOS || path.join(__dirname, 'dados');
const ARQ = path.join(PASTA_DADOS, 'segredos.json');
const ARQ_EMAIL = path.join(PASTA_DADOS, 'email.json');
fs.mkdirSync(PASTA_DADOS, { recursive: true });

function lerSegredos() {
  try { return JSON.parse(fs.readFileSync(ARQ, 'utf8')); } catch { return { usuarios: [], tokenArduino: '' }; }
}
let segredos = lerSegredos();
const novoToken = () => crypto.randomBytes(16).toString('hex');   // 32 caracteres

// Relê o segredos.json logo antes de gravar e aplica só a mudança feita aqui.
// Assim não desfaz o que o app mudou enquanto a pessoa digitava (senha nova, conta excluída...).
function gravarSegredos(alterar) {
  const atual = lerSegredos();
  if (!Array.isArray(atual.usuarios)) atual.usuarios = [];
  alterar(atual);
  if (typeof atual.tokenArduino !== 'string' || atual.tokenArduino.length < 32) atual.tokenArduino = novoToken();   // sem token vazio
  const tmp = ARQ + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(atual, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, ARQ);
  segredos = atual;
}

const EMAIL_VALIDO_LOTE = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}$/;
// ---- Cadastro em lote: lê "email;senha" por linha da entrada padrão ----
// A pessoa entra no app com o e-mail. O nome de usuário é tirado do e-mail (maria.silva@... -> maria.silva).
if (process.argv.includes('--importar')) {
  const VALIDO = EMAIL_VALIDO_LOTE;
  const existe = x => segredos.usuarios.some(u => u.usuario.toLowerCase() === x.toLowerCase() || (u.email || '').toLowerCase() === x.toLowerCase());
  let criados = 0, erros = 0;
  const novos = [];
  fs.readFileSync(0, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).forEach((bruta, i) => {
    const linha = bruta.trim(), num = i + 1;
    if (!linha || linha.startsWith('#')) return;
    const p = linha.indexOf(';');                       // tudo depois do primeiro ";" é a senha
    if (p < 0) { console.log(`  linha ${num}: ignorada (use  email;senha)`); erros++; return; }
    const email = linha.slice(0, p).trim().toLowerCase(), senha = linha.slice(p + 1).trim();
    if (!VALIDO.test(email)) { console.log(`  linha ${num}: e-mail inválido (${email.slice(0, 60)})`); erros++; return; }
    if (existe(email)) { console.log(`  linha ${num}: ${email} já tem conta (não mudei nada)`); return; }
    if (senha.length < 8 || senha.length > 200) { console.log(`  linha ${num}: ${email}: a senha precisa ter de 8 a 200 caracteres`); erros++; return; }
    const base = (email.split('@')[0].replace(/[^A-Za-z0-9._-]/g, '').slice(0, 28) || 'usuario').padEnd(3, '0');
    let usuario = base, n = 2;
    while (existe(usuario)) usuario = base + n++;
    const sal = crypto.randomBytes(16);
    const conta = { usuario, email, admin: false, sal: sal.toString('hex'), hash: crypto.scryptSync(senha, sal, 64).toString('hex') };
    segredos.usuarios.push(conta); novos.push(conta);
    console.log(`  OK  ${email}  (entra com o e-mail; usuário: ${usuario})`);
    criados++;
  });
  if (criados) {
    // Relê o arquivo e só acrescenta as contas novas (sem repetir usuário ou e-mail)
    gravarSegredos(sg => {
      const ja = x => sg.usuarios.some(u => u.usuario.toLowerCase() === x.toLowerCase() || (u.email || '').toLowerCase() === x.toLowerCase());
      for (const c of novos) if (!ja(c.usuario) && !ja(c.email)) sg.usuarios.push(c);
    });
  }
  console.log(`\n${criados} conta(s) criada(s), ${erros} linha(s) com problema.`);
  process.exit(erros ? 2 : 0);
}

const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
const linhas = rl[Symbol.asyncIterator]();
let mudo = false;
rl._writeToOutput = s => { if (!mudo) rl.output.write(s); };
async function perguntar(q, oculto = false) {
  rl.output.write(q);
  mudo = oculto;                      // não mostra a senha na tela
  const { value } = await linhas.next();
  mudo = false;
  if (oculto) rl.output.write('\n');
  return value || '';
}
const perguntarSenha = q => perguntar(q, true);
const EMAIL_VALIDO = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}$/;
const sair = msg => { console.log(msg); rl.close(); process.exit(1); };

async function configurarEmail() {
  console.log('\n=== ClimaLab - envio de e-mails (Gmail) ===\n');
  console.log('Você vai precisar de uma "senha de app" do Google (16 letras):');
  console.log('  1. Ative a verificação em 2 etapas: https://myaccount.google.com/security');
  console.log('  2. Crie a senha de app em: https://myaccount.google.com/apppasswords');
  console.log('A senha de app NÃO é a senha normal do Gmail.\n');
  const usuario = (await perguntar('Endereço Gmail que vai ENVIAR os e-mails: ')).trim().toLowerCase();
  if (!EMAIL_VALIDO.test(usuario)) sair('E-mail inválido.');
  const senha = (await perguntarSenha('Senha de app (não aparece enquanto digita): ')).replace(/\s/g, '');
  if (senha.length < 8) sair('Senha de app muito curta.');
  const host = (await perguntar('Servidor SMTP [Enter = smtp.gmail.com]: ')).trim() || 'smtp.gmail.com';
  fs.writeFileSync(ARQ_EMAIL, JSON.stringify({ host, porta: 465, usuario, senha, remetente: usuario }, null, 2), { mode: 0o600 });
  console.log('\nE-mail configurado! No app, entre como administrador e vá em');
  console.log('Ajustes → Usuários → "Enviar e-mail de teste" para conferir.\n');
}

async function criarUsuario() {
  const usuario = (await perguntar('Usuário do app (administrador): ')).trim();
  if (!/^[A-Za-z0-9._-]{3,32}$/.test(usuario)) sair('Usuário inválido (3 a 32 letras/números, sem espaços).');
  const atual = segredos.usuarios.find(u => u.usuario === usuario);
  const sugestao = atual?.email ? ` [Enter = ${atual.email}]` : '';
  const email = ((await perguntar(`E-mail (para "esqueci minha senha")${sugestao}: `)).trim().toLowerCase()) || atual?.email || '';
  if (email && !EMAIL_VALIDO.test(email)) sair('E-mail inválido.');
  if (email && segredos.usuarios.some(u => u.usuario !== usuario && (u.email || '').toLowerCase() === email)) sair('Esse e-mail já está em outra conta.');
  const senha = await perguntarSenha('Senha (mín. 8 caracteres): ');
  if (senha.length < 8) sair('Senha muito curta.');
  const conf = await perguntarSenha('Repita a senha: ');
  if (senha !== conf) sair('As senhas não conferem.');
  const sal = crypto.randomBytes(16);
  const hash = crypto.scryptSync(senha, sal, 64).toString('hex');
  return { usuario, email, admin: true, sal: sal.toString('hex'), hash };
}

(async () => {
  if (process.argv.includes('--email')) { await configurarEmail(); rl.close(); return; }
  console.log('\n=== ClimaLab - configuração ===\n');
  const admin = process.argv.includes('--novo-token') ? null : await criarUsuario();
  gravarSegredos(sg => {
    if (admin) {
      // confere de novo o e-mail: o app pode ter cadastrado esse e-mail enquanto a pessoa digitava
      if (admin.email && sg.usuarios.some(u => u.usuario !== admin.usuario && (u.email || '').toLowerCase() === admin.email)) sair('Esse e-mail já está em outra conta.');
      sg.usuarios = sg.usuarios.filter(u => u.usuario !== admin.usuario);
      sg.usuarios.push(admin);
    }
    if (process.argv.includes('--novo-token')) sg.tokenArduino = novoToken();
  });
  if (admin) console.log(`Administrador "${admin.usuario}" salvo.`);
  console.log('\nTOKEN do Arduino (copie para TOKEN_DISPOSITIVO no .ino):');
  console.log('   ' + segredos.tokenArduino + '\n');
  console.log('Pronto! O servidor em execução passa a usar as mudanças sozinho (não precisa reiniciar).\n');
  rl.close();
})();
