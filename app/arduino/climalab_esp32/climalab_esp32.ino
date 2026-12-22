/*
  ============================================================
   ClimaLab - ESP32 (ponte Wi-Fi da estação)
   Placa na Arduino IDE: "ESP32 Dev Module"
  ============================================================

  Faz o mesmo papel do ESP-01, com a MESMA conversa com o Arduino UNO
  (o código do UNO, climalab_uno.ino, não muda):

   UNO -> ESP32 (9600):  L,t_base,u_base,t_meio,u_meio,t_topo,u_topo,sd*XX
                         (XX = checksum: XOR em hexadecimal de todos os caracteres antes do '*')
   ESP32 -> UNO:         #R,<codigo HTTP>,<intervalo em ms>   e   #W,<estado do Wi-Fi>

  Ligação (veja o LEIAME):
   UNO D3 (TX)  --[divisor 1k/2k]-->  ESP32 GPIO16 (RX2)     <- o UNO fala em 5 V, o ESP32 aguenta só 3,3 V
   UNO D2 (RX)  <--------------------  ESP32 GPIO17 (TX2)
   UNO GND      ---------------------  ESP32 GND

  O ESP32 tem USB próprio: o Monitor Serial (115200) mostra em português o que está acontecendo,
  sem atrapalhar a conversa com o UNO.
*/

#include <WiFi.h>
#include <HTTPClient.h>

// ------------------- CONFIGURAÇÕES -------------------
// Wi-Fi, token e endereço do servidor (URL_SERVIDOR) ficam em credenciais.h (fora do GitHub).
// Modelo: credenciais.exemplo.txt
// Obs.: o envio é HTTP simples (sem criptografia). Use só na rede de casa; se a rede for
// compartilhada com outras pessoas, gere um token novo no servidor de vez em quando.
#include "credenciais.h"
const int PINO_RX = 16;   // recebe do UNO (D3), pelo divisor de tensão
const int PINO_TX = 17;   // envia para o UNO (D2)
const unsigned long ESPERA_WIFI = 120000;   // sem Wi-Fi por 2 min: recomeça a conexão
// -----------------------------------------------------

HardwareSerial uno(2);    // UART2 do ESP32
char linha[96];
uint8_t nLinha = 0;
int wifiAvisado = -1;
unsigned long ultimaTentativaWifi = 0;

void responder(int codigo, unsigned long intervaloMs) {
  uno.print("#R,");
  uno.print(codigo);
  uno.print(',');
  uno.println(intervaloMs);
}

// Confere o "*XX" do fim da linha e corta ele fora.
// Devolve 1 = certo, 0 = errado, -1 = linha sem checksum
int conferirChecksum(char* l) {
  char* ast = strrchr(l, '*');
  if (!ast) return -1;
  uint8_t soma = 0;
  for (char* p = l; p < ast; p++) soma ^= (uint8_t)*p;
  char* fim;
  unsigned long lido = strtoul(ast + 1, &fim, 16);
  if (strlen(ast + 1) != 2 || *fim != 0 || lido != soma) return 0;
  *ast = 0;
  return 1;
}

// Converte um campo. Devolve 1 = número, 0 = "nan" (sensor com falha), -1 = texto estragado
int lerCampo(const char* s, float& v) {
  if (strcmp(s, "nan") == 0) return 0;
  char* fim;
  v = strtod(s, &fim);
  if (fim == s || *fim != 0 || isnan(v) || isinf(v)) return -1;
  return 1;
}

// Recebe "t_base,u_base,t_meio,u_meio,t_topo,u_topo,sd" (sem o "L," e sem o "*XX")
void tratarLeitura(char* dados) {
  Serial.print("[UNO] leitura recebida: ");
  Serial.println(dados);

  char* campo[8];
  int k = 0;
  for (char* s = strtok(dados, ","); s && k < 8; s = strtok(NULL, ",")) campo[k++] = s;
  if (k != 7) { Serial.println("[ERRO] linha incompleta"); responder(-2, 0); return; }
  if (strcmp(campo[6], "0") != 0 && strcmp(campo[6], "1") != 0) {
    Serial.println("[ERRO] campo do SD estragado"); responder(-2, 0); return;
  }

  // {"sensores":[{"temperatura":25.3,"umidade":61.0},null,{...}],"sd":true}
  String json = "{\"sensores\":[";
  for (int i = 0; i < 3; i++) {
    if (i) json += ',';
    const char* ct = campo[2 * i];
    const char* cu = campo[2 * i + 1];
    float t = 0, u = 0;
    int rt = lerCampo(ct, t), ru = lerCampo(cu, u);
    if (rt < 0 || ru < 0) { Serial.println("[ERRO] numero estragado na linha"); responder(-2, 0); return; }
    if (rt == 1 && ru == 1) {
      json += "{\"temperatura\":"; json += String(t, 1);
      json += ",\"umidade\":";     json += String(u, 1);
      json += '}';
    } else {
      json += "null";
    }
  }
  json += "],\"sd\":";
  json += (campo[6][0] == '1') ? "true" : "false";
  json += '}';

  if (WiFi.status() != WL_CONNECTED) {
    Serial.println("[ERRO] sem Wi-Fi, leitura nao enviada");
    responder(-100, 0);
    return;
  }

  HTTPClient http;
  http.setTimeout(5000);
  if (!http.begin(URL_SERVIDOR)) { responder(-1, 0); return; }
  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-Token", TOKEN_DISPOSITIVO);
  int codigo = http.POST(json);

  unsigned long intervalo = 0;
  if (codigo == 200) {
    String r = http.getString();
    int i = r.indexOf("\"intervalo\":");
    if (i >= 0) intervalo = strtoul(r.c_str() + i + 12, NULL, 10);
  }
  http.end();

  Serial.print("[SERVIDOR] ");
  Serial.print(codigo);
  if (codigo == 200)      Serial.println(" - leitura salva");
  else if (codigo == 403) Serial.println(" - token errado (confira o credenciais.h)");
  else if (codigo < 0)    Serial.println(" - servidor nao encontrado (desligado ou IP errado)");
  else                    Serial.println(" - erro no servidor");

  responder(codigo, intervalo);
}

void setup() {
  Serial.begin(115200);
  uno.begin(9600, SERIAL_8N1, PINO_RX, PINO_TX);
  delay(300);
  Serial.println();
  Serial.println("=== ClimaLab - ESP32 ===");
  Serial.print("Conectando no Wi-Fi ");
  Serial.println(WIFI_SSID);

  WiFi.persistent(false);
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_SENHA);
  ultimaTentativaWifi = millis();
}

// Trata uma linha "L,...". Do UNO o checksum é obrigatório; no teste pelo Monitor Serial é opcional.
void tratarLinha(char* l, bool exigirChecksum) {
  int ck = conferirChecksum(l);
  if (ck == 0 || (ck < 0 && exigirChecksum)) {
    Serial.println("[ERRO] linha estragada (checksum nao confere)");
    responder(-2, 0);
    return;
  }
  tratarLeitura(l + 2);
}

void loop() {
  // Avisa o UNO (e o Monitor Serial) quando o Wi-Fi conecta ou cai
  int conectado = WiFi.status() == WL_CONNECTED ? 1 : 0;
  if (conectado != wifiAvisado) {
    wifiAvisado = conectado;
    uno.print("#W,");
    uno.println(conectado ? "Wi-Fi conectado" : "Wi-Fi desconectado");
    if (conectado) { Serial.print("[WIFI] conectado. IP do ESP32: "); Serial.println(WiFi.localIP()); }
    else Serial.println("[WIFI] desconectado (rede precisa ser 2,4 GHz)");
  }
  // O autoReconnect já tenta sozinho. Só recomeça a conexão do zero depois de 2 min
  // seguidos sem Wi-Fi (cortar antes atrapalha roteador lento ou sinal fraco).
  if (conectado) ultimaTentativaWifi = millis();
  else if (millis() - ultimaTentativaWifi > ESPERA_WIFI) {
    ultimaTentativaWifi = millis();
    Serial.println("[WIFI] muito tempo sem conexao, tentando de novo");
    WiFi.disconnect();
    WiFi.begin(WIFI_SSID, WIFI_SENHA);
  }

  // Junta os caracteres que chegam do UNO até o fim da linha
  while (uno.available()) {
    char c = uno.read();
    if (c == '\r') continue;
    if (c == '\n') {
      linha[nLinha] = 0;
      nLinha = 0;
      if (linha[0] == 'L' && linha[1] == ',') tratarLinha(linha, true);
      continue;
    }
    if (nLinha < sizeof(linha) - 1) linha[nLinha++] = c;
    else nLinha = 0;
  }

  // Teste sem o UNO: digite a linha "L,..." no Monitor Serial (115200) e ela é tratada igual
  // (aqui o "*XX" no fim é opcional; ex.: L,25.3,61.0,25.1,60.2,nan,nan,1)
  static char linhaPc[96];
  static uint8_t nPc = 0;
  while (Serial.available()) {
    char c = Serial.read();
    if (c == '\r') continue;
    if (c == '\n') {
      linhaPc[nPc] = 0;
      nPc = 0;
      if (linhaPc[0] == 'L' && linhaPc[1] == ',') tratarLinha(linhaPc, false);
      continue;
    }
    if (nPc < sizeof(linhaPc) - 1) linhaPc[nPc++] = c;
    else nPc = 0;
  }
  delay(5);
}
