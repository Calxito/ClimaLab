/*
  ============================================================
   ClimaLab - Arduino UNO (versão com ESP-01 programado direto)
   Arduino UNO + ESP-01 + 3x DHT22 + microSD + RTC DS1307
  ============================================================

  A cada período (escolhido no app, em Ajustes):
   1. Lê os 3 DHT22 (base, meio e topo) algumas vezes e tira a média de cada um.
   2. Manda ao ESP-01:   L,t_base,u_base,t_meio,u_meio,t_topo,u_topo,sd*XX
      XX = checksum: XOR (em hexadecimal) de todos os caracteres antes do '*'.
      Se um fio com ruído estragar a linha, o ESP percebe e não envia lixo ao servidor.
   3. O ESP-01 envia ao servidor e responde:   #R,<codigo HTTP>,<intervalo em ms>
      200 = deu certo. O intervalo vem do app; o UNO passa a usá-lo sozinho.
   4. Grava a leitura no microSD (backup), com a hora do RTC e se foi enviada.
      Se o cartão falhar, o UNO tenta ligá-lo de novo no próximo ciclo.
      Se o RTC perder a hora (pilha acabou), a coluna data_hora fica "rtc_invalido".

  LIGAÇÕES
   ESP-01 (3,3 V! regulador AMS1117-3.3 a partir do 5 V; NÃO use o 3,3 V do UNO)
     VCC e CH_PD/EN -> 3,3 V do regulador | GND -> GND comum
     Capacitor de 10 a 100 µF entre VCC e GND do ESP
     RST e GPIO0 -> 3,3 V no uso normal (GPIO0 no GND só para gravar)
     TX do ESP -> pino 2 do UNO (direto)
     RX do ESP <- pino 3 do UNO pelo divisor:  pino 3 --[1k]--+-- RX ;  RX --[2k]-- GND
   DHT22 (cada um com resistor 10k entre DATA e 5 V)
     BASE -> pino 5 | MEIO -> pino 6 | TOPO -> pino 7
   Módulo microSD (SPI):  CS -> 10 | MOSI -> 11 | MISO -> 12 | SCK -> 13 | VCC 5 V | GND
   RTC DS1307 (I2C):      SDA -> A4 | SCL -> A5 | VCC 5 V | GND

  BIBLIOTECAS: "DHT sensor library" e "RTClib" (Adafruit); SD já vem com a IDE.
  Monitor Serial: 9600.
*/

#include <SoftwareSerial.h>
#include <SPI.h>
#include <SD.h>
#include <Wire.h>
#include <RTClib.h>
#include <DHT.h>
#include <EEPROM.h>

#define PINO_BASE 5
#define PINO_MEIO 6
#define PINO_TOPO 7
#define SD_CS     10
#define AMOSTRAS  3                 // leituras por sensor que entram na média
#define INTERVALO_MIN 15000UL       // o servidor não deixa menos que 15 s
#define ESPERA_ESP    12000UL       // tempo máximo esperando a resposta do ESP-01
#define EEPROM_HORA   0             // onde fica guardada a hora da compilação já usada no RTC (4 bytes)

SoftwareSerial esp(2, 3);           // RX = D2 (TX do ESP), TX = D3 (RX do ESP, pelo divisor)
DHT dht[3] = { DHT(PINO_BASE, DHT22), DHT(PINO_MEIO, DHT22), DHT(PINO_TOPO, DHT22) };
RTC_DS1307 rtc;

float temp[3], umid[3];
bool  ok[3];
bool  sdOk = false, rtcOk = false;
bool  rtcValido = false;            // false = o RTC perdeu a hora (pilha acabou)
unsigned long intervalo = 60000UL;  // em ms; o servidor manda o valor escolhido no app
unsigned long ultimoCiclo = 0;
bool primeiraVez = true;

char linha[48];
uint8_t nLinha = 0;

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

// ---------- Manda a linha para o ESP-01 (com checksum no fim) ----------
void enviarAoEsp() {
  char msg[56], num[8];
  msg[0] = 'L'; msg[1] = 0;
  for (int i = 0; i < 3; i++) {
    strcat(msg, ",");
    if (ok[i]) {
      dtostrf(temp[i], 1, 1, num); strcat(msg, num); strcat(msg, ",");
      dtostrf(umid[i], 1, 1, num); strcat(msg, num);
    } else strcat_P(msg, PSTR("nan,nan"));
  }
  strcat(msg, sdOk ? ",1" : ",0");

  byte soma = 0;                         // checksum = XOR de todos os caracteres
  for (char* p = msg; *p; p++) soma ^= *p;

  while (esp.available()) esp.read();   // limpa restos antigos
  esp.print(msg);
  esp.print('*');
  if (soma < 16) esp.print('0');
  esp.println(soma, HEX);
}

// ---------- Espera "#R,codigo,intervalo" do ESP. Devolve o código HTTP (0 = ESP não respondeu) ----------
int esperarResposta() {
  unsigned long t0 = millis();
  nLinha = 0;
  while (millis() - t0 < ESPERA_ESP) {
    while (esp.available()) {
      char c = esp.read();
      if (c == '\r') continue;
      if (c != '\n') { if (nLinha < sizeof(linha) - 1) linha[nLinha++] = c; continue; }
      linha[nLinha] = 0;
      nLinha = 0;
      if (strncmp(linha, "#W,", 3) == 0) { Serial.print(F("[ESP] ")); Serial.println(linha + 3); continue; }
      if (strncmp(linha, "#R,", 3) != 0) continue;          // lixo de inicialização do ESP: ignora

      int codigo = atoi(linha + 3);
      char* v = strchr(linha + 3, ',');
      if (codigo == 200 && v) {
        unsigned long novo = strtoul(v + 1, NULL, 10);
        if (novo >= INTERVALO_MIN && novo != intervalo) {
          intervalo = novo;
          Serial.print(F("[APP] Novo periodo: ")); Serial.print(intervalo / 1000); Serial.println(F(" s"));
        }
      }
      return codigo;
    }
  }
  return 0;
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

  delay(3000);                         // dá tempo do ESP-01 ligar e conectar no Wi-Fi
}

void loop() {
  if (!primeiraVez && millis() - ultimoCiclo < intervalo) return;
  primeiraVez = false;
  ultimoCiclo = millis();

  // Cartão falhou antes (ou não estava lá)? Tenta ligar de novo a cada ciclo
  if (!sdOk) {
    sdOk = ligarSD();
    if (sdOk) Serial.println(F("[SD] cartao voltou a funcionar"));
  }

  lerSensores();
  static const char* const nomes[3] = { "Base", "Meio", "Topo" };
  for (int i = 0; i < 3; i++) {
    Serial.print(F("[SENSOR] ")); Serial.print(nomes[i]); Serial.print(F(": "));
    if (ok[i]) { Serial.print(temp[i], 1); Serial.print(F(" C  ")); Serial.print(umid[i], 1); Serial.println(F(" %")); }
    else Serial.println(F("falha"));
  }

  if (!(ok[0] || ok[1] || ok[2])) {
    Serial.println(F("[SENSOR] Nenhum sensor respondeu. Confira os fios dos DHT22."));
    gravarSD(false);
    return;
  }

  enviarAoEsp();
  int codigo = esperarResposta();
  gravarSD(codigo == 200);

  Serial.print(F("[SERVIDOR] ")); Serial.print(codigo);
  if (codigo == 200)       Serial.println(F(" OK - leitura salva"));
  else if (codigo == 0)    Serial.println(F(" - o ESP-01 nao respondeu (fios TX/RX, alimentacao 3,3 V, GPIO0 em 3,3 V)"));
  else if (codigo == -100) Serial.println(F(" - ESP-01 sem Wi-Fi (nome/senha da rede, so 2,4 GHz)"));
  else if (codigo == 403)  Serial.println(F(" - TOKEN recusado: confira TOKEN_DISPOSITIVO no codigo do ESP-01"));
  else if (codigo == 400)  Serial.println(F(" - servidor recusou os dados (valores fora da faixa)"));
  else if (codigo == -2)   Serial.println(F(" - a linha chegou estragada no ESP (fios TX/RX, ruido); ficou so no SD"));
  else if (codigo < 0)     Serial.println(F(" - nao chegou ao servidor (IP, porta 4411, servidor ligado?)"));
  else                     Serial.println(F(" - erro no servidor"));
}
