/*
  ClimaLab - configuração inicial
  Cria/atualiza o usuário do app e gera o TOKEN do Arduino.

  Uso:   node setup.js
         node setup.js --novo-token     (gera outro token para o Arduino)
*/
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const readline = require('readline');

const PASTA_DADOS = process.env.PASTA_DADOS || path.join(__dirname, 'dados');
const ARQ = path.join(PASTA_DADOS, 'segredos.json');
fs.mkdirSync(PASTA_DADOS, { recursive: true });

let segredos = { usuarios: [], tokenArduino: '' };
try { segredos = JSON.parse(fs.readFileSync(ARQ, 'utf8')); } catch {}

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

(async () => {
  console.log('\n=== ClimaLab - configuração ===\n');
  if (!process.argv.includes('--novo-token')) {
    const usuario = (await perguntar('Usuário do app: ')).trim();
    if (!/^[A-Za-z0-9._-]{3,32}$/.test(usuario)) { console.log('Usuário inválido (3 a 32 letras/números).'); process.exit(1); }
    const senha = await perguntarSenha('Senha (mín. 8 caracteres): ');
    if (senha.length < 8) { console.log('Senha muito curta.'); process.exit(1); }
    const conf = await perguntarSenha('Repita a senha: ');
    if (senha !== conf) { console.log('As senhas não conferem.'); process.exit(1); }
    const sal = crypto.randomBytes(16);
    const hash = crypto.scryptSync(senha, sal, 64).toString('hex');
    segredos.usuarios = segredos.usuarios.filter(u => u.usuario !== usuario);
    segredos.usuarios.push({ usuario, sal: sal.toString('hex'), hash });
    console.log(`Usuário "${usuario}" salvo.`);
  }
  if (!segredos.tokenArduino || process.argv.includes('--novo-token')) {
    segredos.tokenArduino = crypto.randomBytes(16).toString('hex');
  }
  fs.writeFileSync(ARQ, JSON.stringify(segredos, null, 2), { mode: 0o600 });
  console.log('\nTOKEN do Arduino (copie para TOKEN_DISPOSITIVO no .ino):');
  console.log('   ' + segredos.tokenArduino + '\n');
  console.log('Pronto! Reinicie o servidor se ele já estiver rodando.\n');
  rl.close();
})();
