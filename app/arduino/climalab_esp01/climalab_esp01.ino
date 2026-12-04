/*
  ============================================================
   ClimaLab - ESP-01 (ESP8266) programado direto (sem firmware AT)
   Placa na Arduino IDE: "Generic ESP8266 Module"
  ============================================================

  O que faz:
   1. Conecta no Wi-Fi (só 2,4 GHz).
   2. Recebe do Arduino UNO, pela serial (9600), uma linha assim:
        L,t_base,u_base,t_meio,u_meio,t_topo,u_topo,sd
        ex.:  L,25.3,61.0,25.1,60.2,nan,nan,1      (nan = sensor com falha)
   3. Monta o JSON e faz POST para o servidor do ClimaLab (porta 4411, com o TOKEN).
   4. Devolve ao UNO:   #R,<codigo HTTP>,<intervalo em ms>
        ex.:  #R,200,60000     -> deu certo; medir de novo daqui a 60 s
      Códigos negativos = não chegou ao servidor:
        -100 sem Wi-Fi | -2 linha incompleta | -1..-11 erro de conexão do ESP (servidor desligado, IP errado...)
      Também avisa quando o Wi-Fi conecta ou cai:  #W,Wi-Fi conectado

  IMPORTANTE: a serial do ESP é a conversa com o UNO. Não coloque Serial.print de teste
  neste código: o UNO ignora o que não começa com "#", mas pode atrapalhar uma resposta.

  GRAVAR: GPIO0 no GND, ligar, gravar; depois GPIO0 em 3,3 V e religar.
*/

#include <ESP8266WiFi.h>
#include <ESP8266HTTPClient.h>

// ------------------- CONFIGURAÇÕES -------------------
// Wi-Fi e token ficam em credenciais.h (fora do GitHub). Modelo: credenciais.exemplo.txt
#include "credenciais.h"
const char* URL_SERVIDOR = "http://192.168.1.120:4411/api/leitura";   // porta exclusiva da estação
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

// Recebe "t_base,u_base,t_meio,u_meio,t_topo,u_topo,sd" (sem o "L,")
void tratarLeitura(char* dados) {
  char* campo[7];
  int k = 0;
  for (char* s = strtok(dados, ","); s && k < 7; s = strtok(NULL, ",")) campo[k++] = s;
  if (k < 7) { responder(-2, 0); return; }

  // {"sensores":[{"temperatura":25.3,"umidade":61.0},null,{...}],"sd":true}
  String json = F("{\"sensores\":[");
  for (int i = 0; i < 3; i++) {
    if (i) json += ',';
    const char* ct = campo[2 * i];
    const char* cu = campo[2 * i + 1];
    float t = atof(ct), u = atof(cu);
    bool ok = ct[0] && cu[0] && !isnan(t) && !isnan(u) && strcmp(ct, "nan") != 0 && strcmp(cu, "nan") != 0;
    if (ok) {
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
      if (linha[0] == 'L' && linha[1] == ',') tratarLeitura(linha + 2);
      continue;
    }
    if (nLinha < sizeof(linha) - 1) linha[nLinha++] = c;
    else nLinha = 0;             // linha grande demais: descarta
  }
  delay(5);                      // deixa o Wi-Fi trabalhar
}
