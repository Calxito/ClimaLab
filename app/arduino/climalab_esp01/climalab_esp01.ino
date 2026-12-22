/*
  ============================================================
   ClimaLab - ESP-01 (ESP8266) programado direto (sem firmware AT)
   Placa na Arduino IDE: "Generic ESP8266 Module"
  ============================================================

  O que faz:
   1. Conecta no Wi-Fi (só 2,4 GHz).
   2. Recebe do Arduino UNO, pela serial (9600), uma linha assim:
        L,t_base,u_base,t_meio,u_meio,t_topo,u_topo,sd*XX
        ex.:  L,25.3,61.0,25.1,60.2,nan,nan,1*50   (nan = sensor com falha)
      XX = checksum: XOR (em hexadecimal) de todos os caracteres antes do '*'.
      Linha com checksum errado ou número estragado é recusada (não vai lixo ao servidor).
   3. Monta o JSON e faz POST para o servidor do ClimaLab (porta 4411, com o TOKEN).
   4. Devolve ao UNO:   #R,<codigo HTTP>,<intervalo em ms>
        ex.:  #R,200,60000     -> deu certo; medir de novo daqui a 60 s
      Códigos negativos = não chegou ao servidor:
        -100 sem Wi-Fi | -2 linha incompleta ou estragada | -1..-11 erro de conexão do ESP (servidor desligado, IP errado...)
      Também avisa quando o Wi-Fi conecta ou cai:  #W,Wi-Fi conectado

  IMPORTANTE: a serial do ESP é a conversa com o UNO. Não coloque Serial.print de teste
  neste código: o UNO ignora o que não começa com "#", mas pode atrapalhar uma resposta.

  GRAVAR: GPIO0 no GND, ligar, gravar; depois GPIO0 em 3,3 V e religar.
*/

#include <ESP8266WiFi.h>
#include <ESP8266HTTPClient.h>

// ------------------- CONFIGURAÇÕES -------------------
// Wi-Fi, token e endereço do servidor (URL_SERVIDOR) ficam em credenciais.h (fora do GitHub).
// Modelo: credenciais.exemplo.txt
// Obs.: o envio é HTTP simples (sem criptografia). Use só na rede de casa; se a rede for
// compartilhada com outras pessoas, gere um token novo no servidor de vez em quando.
#include "credenciais.h"
// -----------------------------------------------------

char linha[96];
uint8_t nLinha = 0;
int wifiAvisado = -1;            // -1 = ainda não avisou o UNO

void responder(int codigo, unsigned long intervaloMs) {
  Serial.print(F("#R,"));
  Serial.print(codigo);
  Serial.print(',');
  Serial.println(intervaloMs);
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
  char* campo[8];
  int k = 0;
  for (char* s = strtok(dados, ","); s && k < 8; s = strtok(NULL, ",")) campo[k++] = s;
  if (k != 7) { responder(-2, 0); return; }                      // tem que ter exatamente 7 campos
  if (strcmp(campo[6], "0") != 0 && strcmp(campo[6], "1") != 0) { responder(-2, 0); return; }

  // {"sensores":[{"temperatura":25.3,"umidade":61.0},null,{...}],"sd":true}
  String json = F("{\"sensores\":[");
  for (int i = 0; i < 3; i++) {
    if (i) json += ',';
    const char* ct = campo[2 * i];
    const char* cu = campo[2 * i + 1];
    float t = 0, u = 0;
    int rt = lerCampo(ct, t), ru = lerCampo(cu, u);
    if (rt < 0 || ru < 0) { responder(-2, 0); return; }           // número estragado: recusa a linha
    if (rt == 1 && ru == 1) {
      json += F("{\"temperatura\":"); json += String(t, 1);
      json += F(",\"umidade\":");     json += String(u, 1);
      json += '}';
    } else {
      json += F("null");
    }
  }
  json += F("],\"sd\":");
  json += (campo[6][0] == '1') ? F("true") : F("false");
  json += '}';

  if (WiFi.status() != WL_CONNECTED) { responder(-100, 0); return; }

  WiFiClient client;
  HTTPClient http;
  http.setTimeout(5000);
  if (!http.begin(client, URL_SERVIDOR)) { responder(-1, 0); return; }
  http.addHeader(F("Content-Type"), F("application/json"));
  http.addHeader(F("X-Token"), TOKEN_DISPOSITIVO);
  int codigo = http.POST(json);

  // Resposta do servidor: {"ok":true,"intervalo":60000}
  unsigned long intervalo = 0;
  if (codigo == 200) {
    String r = http.getString();
    int i = r.indexOf(F("\"intervalo\":"));
    if (i >= 0) intervalo = strtoul(r.c_str() + i + 12, NULL, 10);
  }
  http.end();
  responder(codigo, intervalo);
}

void setup() {
  Serial.begin(9600);
  WiFi.persistent(false);        // não regrava a senha na memória flash a cada ligada
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_SENHA);
}

void loop() {
  // Avisa o UNO quando o Wi-Fi conecta ou cai
  int conectado = WiFi.status() == WL_CONNECTED ? 1 : 0;
  if (conectado != wifiAvisado) {
    wifiAvisado = conectado;
    Serial.print(F("#W,"));
    Serial.println(conectado ? F("Wi-Fi conectado") : F("Wi-Fi desconectado"));
  }

  // Junta os caracteres até o fim da linha
  while (Serial.available()) {
    char c = Serial.read();
    if (c == '\r') continue;
    if (c == '\n') {
      linha[nLinha] = 0;
      nLinha = 0;
      if (linha[0] == 'L' && linha[1] == ',') {
        if (conferirChecksum(linha) == 1) tratarLeitura(linha + 2);
        else responder(-2, 0);                                     // linha estragada no caminho
      }
      continue;
    }
    if (nLinha < sizeof(linha) - 1) linha[nLinha++] = c;
    else nLinha = 0;             // linha grande demais: descarta
  }
  delay(5);                      // deixa o Wi-Fi trabalhar
}
