/*
  ============================================================
   ClimaLab - Estação Meteorológica em Escala Reduzida
   Arduino UNO + ESP-01 (Wi-Fi) + 3x DHT22 + microSD + RTC DS1307
  ============================================================

  A cada período (definido no app):
   1. Lê os 3 sensores DHT22 (base, meio e topo) algumas vezes e tira a média de cada um.
   2. Grava a leitura no cartão microSD com data e hora do RTC (backup, funciona sem internet).
   3. Envia ao servidor caseiro com o TOKEN do dispositivo.
   4. O servidor responde com o período escolhido no app e o Arduino passa a usá-lo.

  LIGAÇÕES
   ESP-01 (3,3 V! use regulador AMS1117-3.3; 5 V queima o módulo)
     VCC e CH_PD/EN -> 3,3 V | GND -> GND
     TX -> pino 2 do UNO
     RX -> pino 3 do UNO pelo divisor:  pino 3 --[1k]--+-- RX ;  RX --[2k]-- GND
   DHT22 (cada um com resistor 10k entre DATA e 5 V)
     BASE -> pino 5 | MEIO -> pino 6 | TOPO -> pino 7
   Módulo microSD (SPI):  CS -> 10 | MOSI -> 11 | MISO -> 12 | SCK -> 13 | VCC 5 V | GND
   RTC DS1307 (I2C):      SDA -> A4 | SCL -> A5 | VCC 5 V | GND

  BIBLIOTECAS (Gerenciador de Bibliotecas da IDE):
   - "DHT sensor library" (Adafruit)  - "RTClib" (Adafruit)  - SD (já vem com a IDE)

  PRIMEIRO USO DO ESP-01: ele vem em 115200 baud. Use o sketch auxiliar no fim
  deste arquivo e envie uma vez:  AT+UART_DEF=9600,8,1,0,0
*/

#include <SoftwareSerial.h>
#include <SPI.h>
#include <SD.h>
#include <Wire.h>
#include <RTClib.h>
#include <DHT.h>
#include <EEPROM.h>

// ------------------- CONFIGURAÇÕES -------------------
// Wi-Fi, senha, IP do servidor e token ficam em credenciais.h (fora do GitHub).
// Modelo: credenciais.exemplo.txt (copie para credenciais.h e preencha).
// Obs.: o token vai na URL em HTTP simples. Use só na rede de casa.
#include "credenciais.h"

#define PINO_BASE 5
#define PINO_MEIO 6
#define PINO_TOPO 7
#define SD_CS     10
#define AMOSTRAS  3        // leituras por sensor que entram na média
#define EEPROM_HORA 0      // onde fica guardada a hora da compilação já usada no RTC (4 bytes)
// -----------------------------------------------------

SoftwareSerial esp(2, 3);
DHT dht[3] = { DHT(PINO_BASE, DHT22), DHT(PINO_MEIO, DHT22), DHT(PINO_TOPO, DHT22) };
RTC_DS1307 rtc;

float temp[3], umid[3];
bool  ok[3];
bool  sdOk = false, rtcOk = false;
bool  rtcValido = false;   // false = o RTC perdeu a hora (pilha acabou)
unsigned long intervaloSeg = 60;
unsigned long ultimoEnvio = 0;
bool primeiraVez = true;

// ---------- ESP-01: envia comando AT e espera resposta ----------
bool enviarAT(const char* cmd, const char* esperado, unsigned long timeout) {
  while (esp.available()) esp.read();
  esp.println(cmd);
  unsigned long t0 = millis();
  size_t pos = 0, tam = strlen(esperado);
  while (millis() - t0 < timeout) {
    while (esp.available()) {
      char c = esp.read();
      if (c == esperado[pos]) { if (++pos == tam) return true; }
      else pos = (c == esperado[0]) ? 1 : 0;
    }
  }
  return false;
}

// Acrescenta texto ao comando AT. Com escapar=true, põe "\" antes de " , e \ (exigido pelo firmware AT).
// Devolve false se não couber no buffer.
bool juntar(char* dst, size_t tam, size_t& pos, const char* txt, bool escapar) {
  for (; *txt; txt++) {
    if (escapar && (*txt == '"' || *txt == ',' || *txt == '\\')) {
      if (pos + 1 >= tam) return false;
      dst[pos++] = '\\';
    }
    if (pos + 1 >= tam) return false;
    dst[pos++] = *txt;
  }
  dst[pos] = 0;
  return true;
}

bool conectarWiFi() {
  Serial.println(F("[ESP] Testando modulo..."));
  if (!enviarAT("AT", "OK", 2000)) { Serial.println(F("[ESP] Sem resposta. Confira fios e baud (9600).")); return false; }
  enviarAT("AT+CWMODE=1", "OK", 2000);
  enviarAT("AT+CIPMUX=0", "OK", 2000);
  // SSID tem até 32 e senha até 63 caracteres; com os "\" de escape cabe em 140
  char cmd[140];
  size_t pos = 0;
  bool cabe = juntar(cmd, sizeof(cmd), pos, "AT+CWJAP=\"", false) && juntar(cmd, sizeof(cmd), pos, WIFI_SSID, true)
           && juntar(cmd, sizeof(cmd), pos, "\",\"", false)      && juntar(cmd, sizeof(cmd), pos, WIFI_SENHA, true)
           && juntar(cmd, sizeof(cmd), pos, "\"", false);
  if (!cabe) { Serial.println(F("[ESP] Nome ou senha do Wi-Fi grandes demais.")); return false; }
  Serial.println(F("[ESP] Conectando ao Wi-Fi..."));
  if (enviarAT(cmd, "OK", 20000)) { Serial.println(F("[ESP] Wi-Fi conectado!")); return true; }
  Serial.println(F("[ESP] Falha no Wi-Fi."));
  return false;
}

// ---------- Lê os 3 sensores e calcula a média de cada um ----------
void lerSensores() {
  float sT[3] = {0, 0, 0}, sU[3] = {0, 0, 0};
  int n[3] = {0, 0, 0};
  for (int a = 0; a < AMOSTRAS; a++) {
    for (int i = 0; i < 3; i++) {
      float t = dht[i].readTemperature(), u = dht[i].readHumidity();
      if (!isnan(t) && !isnan(u)) { sT[i] += t; sU[i] += u; n[i]++; }
    }
    delay(2100);                         // DHT22 precisa de ~2 s entre leituras
  }
  for (int i = 0; i < 3; i++) {
    ok[i] = n[i] > 0;
    if (ok[i]) { temp[i] = sT[i] / n[i]; umid[i] = sU[i] / n[i]; }
  }
}

// ---------- Acrescenta "&t1=..&u1=.." (só dos sensores que funcionaram) no fim de buf ----------
void montarParametros(char* buf, size_t tam) {
  char t[8], u[8], parte[32];
  for (int i = 0; i < 3; i++) {
    if (!ok[i]) continue;
    dtostrf(temp[i], 1, 1, t); dtostrf(umid[i], 1, 1, u);
    snprintf(parte, sizeof(parte), "&t%d=%s&u%d=%s", i + 1, t, i + 1, u);
    strncat(buf, parte, tam - strlen(buf) - 1);
  }
}

// ---------- Envia ao servidor ----------
// Devolve: >0 = intervalo em s | -1 = salvo, sem intervalo | 0 = não conectou
//          -2 = token recusado | -3 = servidor recusou (400, 404, 500...)
long enviarAoServidor() {
  // Monta o pedido direto em req (sem buffer extra: o UNO tem só 2 KB de RAM)
  char req[220];
  snprintf(req, sizeof(req), "GET /api/leitura?k=%s", TOKEN_DISPOSITIVO);
  montarParametros(req, sizeof(req));
  size_t usado = strlen(req);
  snprintf(req + usado, sizeof(req) - usado, "&sd=%d HTTP/1.0\r\nHost: %s\r\n\r\n", sdOk ? 1 : 0, SERVIDOR_IP);

  char cmd[64];
  snprintf(cmd, sizeof(cmd), "AT+CIPSTART=\"TCP\",\"%s\",%d", SERVIDOR_IP, SERVIDOR_PORTA);
  if (!enviarAT(cmd, "OK", 6000)) { enviarAT("AT+CIPCLOSE", "OK", 1000); return 0; }
  snprintf(cmd, sizeof(cmd), "AT+CIPSEND=%d", (int)strlen(req));
  if (!enviarAT(cmd, ">", 4000)) { enviarAT("AT+CIPCLOSE", "OK", 1000); return 0; }
  esp.print(req);

  // Lê a resposta. O ESP mistura mensagens próprias ("SEND OK", "+IPD,123:"), então
  // só começamos a interpretar depois de achar "HTTP/1." (início da resposta do servidor).
  // Formato: HTTP/1.1 200 OK ... \r\n\r\n<intervalo>
  const char* marca = "HTTP/1.";
  const char* fimCab = "\r\n\r\n";
  uint8_t pm = 0, p = 0, pulo = 0;
  bool achouHttp = false, noCorpo = false, acabou = false;
  char corpo[12]; uint8_t n = 0;
  char status[4] = {0}; uint8_t ns = 0;
  unsigned long t0 = millis();
  while (millis() - t0 < 5000 && !acabou) {
    while (esp.available()) {
      char c = esp.read();
      if (!achouHttp) {
        if (c == marca[pm]) { if (++pm == 7) achouHttp = true; } else pm = (c == 'H') ? 1 : 0;
      } else if (!noCorpo) {
        if (pulo < 2) { pulo++; continue; }                         // pula "1 " de "HTTP/1.1 "
        if (ns < 3 && c >= '0' && c <= '9') status[ns++] = c;       // código: 200, 403...
        if (c == fimCab[p]) { if (++p == 4) noCorpo = true; } else p = (c == '\r') ? 1 : 0;
      } else if (c >= '0' && c <= '9' && n < sizeof(corpo) - 1) {
        corpo[n++] = c;
      } else if (n > 0) { acabou = true; break; }
    }
  }
  corpo[n] = 0;
  enviarAT("AT+CIPCLOSE", "OK", 1000);
  if (strcmp(status, "403") == 0) { Serial.println(F("[SERVIDOR] TOKEN recusado! Confira TOKEN_DISPOSITIVO.")); return -2; }
  if (!noCorpo) return 0;
  if (strcmp(status, "200") != 0) {                    // só 200 quer dizer que a leitura foi salva
    Serial.print(F("[SERVIDOR] Recusou a leitura. Codigo HTTP: ")); Serial.println(status);
    return -3;
  }
  return n ? atol(corpo) : -1;
}

// ---------- Liga (ou religa) o cartão microSD ----------
bool ligarSD() {
  SD.end();                              // fecha o que ficou aberto de antes
  return SD.begin(SD_CS);
}

// ---------- Backup no microSD (CSV) ----------
void gravarSD(bool enviado) {
  if (!sdOk) return;
  File f = SD.open("CLIMALAB.CSV", FILE_WRITE);
  if (!f) {                              // falha passageira? religa o cartão e tenta mais uma vez
    sdOk = ligarSD();
    if (sdOk) f = SD.open("CLIMALAB.CSV", FILE_WRITE);
  }
  if (!f) { sdOk = false; Serial.println(F("[SD] Erro ao abrir arquivo. Tenta de novo no proximo ciclo.")); return; }
  if (f.size() == 0) f.println(F("data_hora,t_base,u_base,t_meio,u_meio,t_topo,u_topo,enviado"));
  char dh[20] = "sem_rtc";
  if (rtcOk && !rtcValido) strcpy_P(dh, PSTR("rtc_invalido"));
  else if (rtcOk) {
    DateTime d = rtc.now();
    snprintf(dh, sizeof(dh), "%04d-%02d-%02d %02d:%02d:%02d", d.year(), d.month(), d.day(), d.hour(), d.minute(), d.second());
  }
  f.print(dh);
  for (int i = 0; i < 3; i++) {
    f.print(',');
    if (ok[i]) { f.print(temp[i], 1); f.print(','); f.print(umid[i], 1); } else f.print(F("NaN,NaN"));
  }
  f.print(','); f.println(enviado ? 1 : 0);
  f.close();
}

// ---------- RTC: acerta a hora só logo depois de gravar o sketch ----------
// A hora da compilação só serve na 1a vez que este sketch liga. Se o RTC parar depois
// (pilha acabou), essa hora já é velha: o RTC fica parado e o CSV marca "rtc_invalido".
// Para acertar de novo: troque a pilha e grave o sketch outra vez.
void iniciarRTC() {
  rtcValido = rtc.isrunning();
  if (rtcValido) { Serial.println(F("[RTC] OK")); return; }
  uint32_t compilado = DateTime(F(__DATE__), F(__TIME__)).unixtime();
  uint32_t usado;
  EEPROM.get(EEPROM_HORA, usado);
  if (usado != compilado) {              // sketch recém-gravado: a hora da compilação é boa
    rtc.adjust(DateTime(compilado));
    EEPROM.put(EEPROM_HORA, compilado);
    rtcValido = true;
    Serial.println(F("[RTC] hora acertada pela compilacao"));
  } else {
    Serial.println(F("[RTC] perdeu a hora (pilha?). CSV vai marcar rtc_invalido. Troque a pilha e grave o sketch de novo."));
  }
}

void setup() {
  Serial.begin(9600);
  esp.begin(9600);
  for (int i = 0; i < 3; i++) dht[i].begin();
  Serial.println(F("=== ClimaLab ==="));

  rtcOk = rtc.begin();
  if (rtcOk) iniciarRTC();
  else Serial.println(F("[RTC] nao encontrado"));

  sdOk = SD.begin(SD_CS);
  Serial.println(sdOk ? F("[SD] OK") : F("[SD] cartao nao encontrado (tenta de novo a cada ciclo)"));

  for (int tent = 0; tent < 3 && !conectarWiFi(); tent++) delay(5000);   // sem Wi-Fi, continua gravando no SD
}

void loop() {
  if (!primeiraVez && millis() - ultimoEnvio < intervaloSeg * 1000UL) return;
  primeiraVez = false;
  ultimoEnvio = millis();

  // Cartão falhou antes (ou não estava lá)? Tenta ligar de novo a cada ciclo
  if (!sdOk) {
    sdOk = ligarSD();
    if (sdOk) Serial.println(F("[SD] cartao voltou a funcionar"));
  }

  lerSensores();
  for (int i = 0; i < 3; i++) {
    static const char* nomes[3] = { "Base", "Meio", "Topo" };
    Serial.print(F("[SENSOR] ")); Serial.print(nomes[i]); Serial.print(F(": "));
    if (ok[i]) { Serial.print(temp[i], 1); Serial.print(F(" C  ")); Serial.print(umid[i], 1); Serial.println(F(" %")); }
    else Serial.println(F("falha"));
  }

  bool algumOk = ok[0] || ok[1] || ok[2];
  long resp = algumOk ? enviarAoServidor() : 0;
  bool enviado = resp > 0 || resp == -1;               // só conta quando o servidor respondeu 200
  gravarSD(enviado);

  if (!algumOk) Serial.println(F("[SENSOR] Nenhum sensor respondeu."));
  else if (resp == 0) { Serial.println(F("[SERVIDOR] Falha no envio. Reconectando...")); conectarWiFi(); }
  else if (resp == -2 || resp == -3) Serial.println(F("[SERVIDOR] Leitura nao salva no servidor (ficou so no SD)."));
  else if (resp >= 15 && (unsigned long)resp != intervaloSeg) {
    intervaloSeg = resp;
    Serial.print(F("[APP] Novo periodo: ")); Serial.print(intervaloSeg); Serial.println(F(" s"));
  } else if (enviado) Serial.println(F("[SERVIDOR] OK"));
}

/*
  ===== SKETCH AUXILIAR: ajustar o ESP-01 para 9600 baud (usar UMA vez) =====
  Grave, abra o Monitor Serial em 9600 com "Ambos NL & CR", digite AT
  e depois AT+UART_DEF=9600,8,1,0,0

  #include <SoftwareSerial.h>
  SoftwareSerial esp(2, 3);
  void setup(){ Serial.begin(9600); esp.begin(115200); }
  void loop(){
    if (esp.available()) Serial.write(esp.read());
    if (Serial.available()) esp.write(Serial.read());
  }
*/
