// ClimaLab - gera o QR Code do site em SVG e PNG (pasta Downloads).
// Uso:  node gerar_qr.js https://endereco-do-site
const fs = require('fs');
const path = require('path');
const os = require('os');
const zlib = require('zlib');
const qrcode = require('./www/qrcode.js');

const url = (process.argv[2] || '').trim();
if (!/^https:\/\/[^\s]+$/.test(url)) {
  console.error('Uso: node gerar_qr.js https://endereco-do-site');
  process.exit(1);
}

const qr = qrcode(0, 'M');
qr.addData(url);
qr.make();
const n = qr.getModuleCount();
const borda = 4;
const total = n + borda * 2;
const destino = process.argv[3] || path.join(os.homedir(), 'Downloads');

// ---- SVG (vetor: fica nítido em qualquer tamanho, ideal para slide e impressão)
let caminho = '';
for (let y = 0; y < n; y++)
  for (let x = 0; x < n; x++)
    if (qr.isDark(y, x)) caminho += `M${x + borda} ${y + borda}h1v1h-1z`;
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="1000" height="1000" shape-rendering="crispEdges">` +
  `<rect width="100%" height="100%" fill="#ffffff"/><path d="${caminho}" fill="#0B2550"/></svg>\n`;
fs.writeFileSync(path.join(destino, 'qrcode-climalab.svg'), svg);

// ---- PNG (1200 px aprox.), montado à mão para não precisar instalar nada
const escala = Math.floor(1200 / total);
const lado = total * escala;
const cor = { claro: [255, 255, 255], escuro: [0x0B, 0x25, 0x50] };
const linhas = Buffer.alloc((lado * 3 + 1) * lado);
for (let py = 0; py < lado; py++) {
  const o = py * (lado * 3 + 1);
  linhas[o] = 0;
  const my = Math.floor(py / escala) - borda;
  for (let px = 0; px < lado; px++) {
    const mx = Math.floor(px / escala) - borda;
    const escuro = mx >= 0 && my >= 0 && mx < n && my < n && qr.isDark(my, mx);
    const c = escuro ? cor.escuro : cor.claro;
    linhas.set(c, o + 1 + px * 3);
  }
}
const crcTab = Array.from({ length: 256 }, (_, k) => { let c = k; for (let i = 0; i < 8; i++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b) => { let c = 0xffffffff; for (const v of b) c = crcTab[(c ^ v) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const bloco = (tipo, dados) => {
  const t = Buffer.from(tipo);
  const tam = Buffer.alloc(4); tam.writeUInt32BE(dados.length);
  const c = Buffer.alloc(4); c.writeUInt32BE(crc(Buffer.concat([t, dados])));
  return Buffer.concat([tam, t, dados, c]);
};
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(lado, 0); ihdr.writeUInt32BE(lado, 4);
ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  bloco('IHDR', ihdr),
  bloco('IDAT', zlib.deflateSync(linhas, { level: 9 })),
  bloco('IEND', Buffer.alloc(0)),
]);
fs.writeFileSync(path.join(destino, 'qrcode-climalab.png'), png);

console.log('QR Code de ' + url);
console.log('Salvo em: ' + path.join(destino, 'qrcode-climalab.png') + ' e .svg');
