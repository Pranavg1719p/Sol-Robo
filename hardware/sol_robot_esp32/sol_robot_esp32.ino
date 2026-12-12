/*
 * ============================================================================
 *  SOL ROBOT CHASSIS — ESP32 DevKit + Gold-P169/L298N + 0.96" OLED (v4.4)
 *  ZERO EXTRA LIBRARIES NEEDED! (Uses built-in WiFi, HTTPClient, Wire)
 *
 *  v4.4 UPGRADES:
 *    - Dual-Core Non-Blocking HTTPS Keep-Alive Polling (Core 0) + Smooth 30FPS
 *      Cut-to-Cut OLED Rendering (Core 1) — ZERO frame drops on Cloud Run TLS!
 *    - Auto-Links BOTH App URLs (ais-dev & ais-pre) automatically based on
 *      whichever URL your iPhone/Controller has open!
 *    - Full Cut-to-Cut 128x64 Armored Scaled Single Eye (y=0..63, x=0..127)
 *      with edge-to-edge overlays (Normal, Dance, Meditate, Follow, Alert/Study,
 *      R-P-S, Tic-Tac-Toe, Control/RC, Win, & Confused/Spiral)
 *    - Zero Servos: 100% Differential DC Motor Rotations & Raghav Slow-Mo Glides
 *
 *  VERIFIED WIRING:
 *    - Gold-P169 / L298N (KEEP ENA & ENB CAPS ON!):
 *        IN1 = GPIO 25 | IN2 = GPIO 26  (Left Motor)
 *        IN3 = GPIO 27 | IN4 = GPIO 14  (Right Motor)
 *    - Laser Diode (+)   : GPIO 4
 *    - On-board Blue LED : GPIO 2
 *    - 0.96" I2C OLED    : SDA = GPIO 21 | SCL = GPIO 22 (VCC -> 3.3V, Addr 0x3C)
 *
 *  ARDUINO IDE SETTINGS:
 *    - Board        : ESP32 Dev Module
 *    - Upload Speed : 115200
 * ============================================================================
 */

#include <WiFi.h>
#include <HTTPClient.h>
#include <WiFiClient.h>
#include <WiFiClientSecure.h>
#include <Preferences.h>
#include <Wire.h>
#include <math.h>
#include "soc/soc.h"
#include "soc/rtc_cntl_reg.h"

#ifndef M_PI
#define M_PI 3.14159265358979323846
#endif

// ---- DEFAULT WI-FI & SOL SERVER SETTINGS (Update via Hardware Flasher or USB Serial) ----
const char* DEFAULT_SSID    = "YOUR_WIFI_SSID";
const char* DEFAULT_PASS    = "YOUR_WIFI_PASSWORD";
const char* DEFAULT_HOST    = "sol-robot.local";
const char* ALT_HOST        = "sol-robot.local";
const int   DEFAULT_PORT    = 3000;
const bool  DEFAULT_USE_TLS = false;

// ---- VERIFIED PINOUT FOR GOLD-P169 / RED L298N (KEEP ENA & ENB CAPS ON!) ----
const int IN1 = 25; // Left motor +
const int IN2 = 26; // Left motor -
const int IN3 = 27; // Right motor +
const int IN4 = 14; // Right motor -

// ---- LASER, STATUS LED & 0.96" I2C OLED ----
const int LASER_PIN = 4;
const int LED_PIN   = 2;
const int OLED_SDA  = 21;
const int OLED_SCL  = 22;

const int PWM_FREQ = 500;
const int PWM_RES  = 8;

Preferences prefs;
WiFiClient plainClient;
WiFiClientSecure secureClient;
HTTPClient pollHttp;

WiFiClient probePlainClient;
WiFiClientSecure probeSecureClient;
HTTPClient probeHttp;

String cfgSsid;
String cfgPass;
String cfgHost;
String activeHost;
int    cfgPort = 443;
bool   cfgTls  = true;

unsigned long lastCommandMs       = 0;
unsigned long lastLogMs           = 0;
unsigned long lastOledMs          = 0;
unsigned long lastMotorRampMs     = 0;
unsigned long serialOverrideUntil = 0;

bool motorsActive         = false;
bool serverLinked         = false;
int  lastHttpCode         = 0;
int  lastAppLeft          = 9999;
int  lastAppRight         = 9999;
bool lastAppLaser         = false;

// ---- FLUID PWM ACCELERATION & RAGHAV SLOW-MO CHOREOGRAPHY STATE ----
float curLeftPwm          = 0.0f;
float curRightPwm         = 0.0f;
int   targetLeftPwm       = 0;
int   targetRightPwm      = 0;
bool  fluidSlowMoRamp     = false;
bool  raghavSequenceActive = false;
bool  raghavManualSerial  = false;
unsigned long raghavStartMs = 0;

// ---- DUAL-CORE THREAD-SAFE POLL STATE ----
portMUX_TYPE stateMux = portMUX_INITIALIZER_UNLOCKED;
TaskHandle_t pollTaskHandle = nullptr;

volatile uint32_t polledSeq     = 0;
uint32_t lastAppliedSeq         = 0;
volatile int  polledLeft        = 0;
volatile int  polledRight       = 0;
volatile bool polledLaser       = false;
volatile int  polledRaghav      = 0;
volatile int  polledPhaseMs     = 0;
volatile int  polledLookX       = 0;
volatile int  polledLookY       = 0;
volatile int  polledUi          = 0;
volatile bool polledLinked      = false;
volatile int  polledHttpCode    = 0;
char          polledEye[24]     = "idle";
char          polledHost[96]    = "";

// ---- OLED STATE & ZERO-LIBRARY SSD1306 (128x64 I2C) ----
uint8_t oledAddr = 0x3C;
bool oledReady   = false;
uint8_t oledBuf[1024];

String currentEye  = "idle";
int    eyeLookX    = 0;
int    eyeLookY    = 0;

void oledCmd(uint8_t c) {
  if (!oledReady) return;
  Wire.beginTransmission(oledAddr);
  Wire.write((uint8_t)0x00);
  Wire.write(c);
  Wire.endTransmission();
}

void oledClear() {
  memset(oledBuf, 0, sizeof(oledBuf));
}

void oledPixel(int x, int y, bool on = true) {
  if (x < 0 || x >= 128 || y < 0 || y >= 64) return;
  int idx = x + (y >> 3) * 128;
  uint8_t bit = (uint8_t)(1 << (y & 7));
  if (on) oledBuf[idx] |= bit;
  else oledBuf[idx] &= ~bit;
}

void oledDrawRect(int x, int y, int w, int h, bool on = true) {
  for (int xx = x; xx < x + w; xx++) {
    oledPixel(xx, y, on);
    oledPixel(xx, y + h - 1, on);
  }
  for (int yy = y; yy < y + h; yy++) {
    oledPixel(x, yy, on);
    oledPixel(x + w - 1, yy, on);
  }
}

void oledFlush() {
  if (!oledReady) return;
  for (uint8_t page = 0; page < 8; page++) {
    oledCmd((uint8_t)(0xB0 + page));
    oledCmd(0x00);
    oledCmd(0x10);
    for (int col = 0; col < 128; col += 16) {
      Wire.beginTransmission(oledAddr);
      Wire.write((uint8_t)0x40);
      Wire.write(&oledBuf[page * 128 + col], 16);
      Wire.endTransmission();
    }
  }
}

bool probeI2cAddr(uint8_t addr) {
  Wire.beginTransmission(addr);
  return Wire.endTransmission() == 0;
}

void initOled() {
  Wire.begin(OLED_SDA, OLED_SCL);
  Wire.setClock(400000);
  if (probeI2cAddr(0x3C)) {
    oledAddr = 0x3C;
    oledReady = true;
  } else if (probeI2cAddr(0x3D)) {
    oledAddr = 0x3D;
    oledReady = true;
  } else {
    oledReady = false;
    Serial.println("[OLED] No I2C SSD1306 detected at 0x3C/0x3D (running headless cleanly).");
    return;
  }

  const uint8_t initSeq[] = {
    0xAE, 0xD5, 0x80, 0xA8, 0x3F, 0xD3, 0x00, 0x40,
    0x8D, 0x14, 0x20, 0x02, 0xA1, 0xC8, 0xDA, 0x12,
    0x81, 0xCF, 0xD9, 0xF1, 0xDB, 0x40, 0xA4, 0xA6, 0xAF
  };
  for (size_t i = 0; i < sizeof(initSeq); i++) {
    oledCmd(initSeq[i]);
  }
  oledClear();
  oledFlush();
  Serial.printf("[OLED] 0.96in 128x64 Cut-to-Cut Eye READY at 0x%02X (SDA=%d SCL=%d)\n", oledAddr, OLED_SDA, OLED_SCL);
}

void oledFillCircleF(float cx, float cy, float r, bool on = true) {
  int ir = (int)ceilf(r);
  float r2 = r * r;
  int icx = (int)roundf(cx);
  int icy = (int)roundf(cy);
  for (int dy = -ir; dy <= ir; dy++) {
    for (int dx = -ir; dx <= ir; dx++) {
      if ((float)(dx * dx + dy * dy) <= r2) {
        oledPixel(icx + dx, icy + dy, on);
      }
    }
  }
}

void drawOledLineSoft(float x0, float y0, float x1, float y1, int thickness = 1, bool on = true) {
  int steps = max(abs((int)roundf(x1 - x0)), abs((int)roundf(y1 - y0)));
  if (steps == 0) {
    oledFillCircleF(x0, y0, max(0.0f, (thickness - 1) * 0.5f), on);
    return;
  }
  float rad = max(0.0f, (thickness - 1) * 0.48f);
  for (int i = 0; i <= steps; i++) {
    float t = (float)i / (float)steps;
    float x = x0 + (x1 - x0) * t;
    float y = y0 + (y1 - y0) * t;
    if (rad <= 0.4f) oledPixel((int)roundf(x), (int)roundf(y), on);
    else oledFillCircleF(x, y, rad, on);
  }
}

void drawTinyStar(int sx, int sy, int arm) {
  oledPixel(sx, sy, true);
  for (int i = 1; i <= arm; i++) {
    oledPixel(sx - i, sy, true);
    oledPixel(sx + i, sy, true);
    oledPixel(sx, sy - i, true);
    oledPixel(sx, sy + i, true);
  }
  if (arm >= 3) {
    oledPixel(sx - 1, sy - 1, true);
    oledPixel(sx + 1, sy - 1, true);
    oledPixel(sx - 1, sy + 1, true);
    oledPixel(sx + 1, sy + 1, true);
  }
}

void drawCornerBrackets(int pad, int len) {
  drawOledLineSoft((float)pad, (float)pad, (float)(pad + len), (float)pad, 2, true);
  drawOledLineSoft((float)pad, (float)pad, (float)pad, (float)(pad + len), 2, true);
  drawOledLineSoft((float)(127 - pad - len), (float)pad, (float)(127 - pad), (float)pad, 2, true);
  drawOledLineSoft((float)(127 - pad), (float)pad, (float)(127 - pad), (float)(pad + len), 2, true);
  drawOledLineSoft((float)pad, (float)(63 - pad), (float)(pad + len), (float)(63 - pad), 2, true);
  drawOledLineSoft((float)pad, (float)(63 - pad - len), (float)pad, (float)(63 - pad), 2, true);
  drawOledLineSoft((float)(127 - pad - len), (float)(63 - pad), (float)(127 - pad), (float)(63 - pad), 2, true);
  drawOledLineSoft((float)(127 - pad), (float)(63 - pad - len), (float)(127 - pad), (float)(63 - pad), 2, true);
}

void drawMusicNote(float nx, float ny) {
  oledFillCircleF(nx, ny + 8.0f, 2.3f, true);
  oledFillCircleF(nx + 7.5f, ny + 7.0f, 2.3f, true);
  drawOledLineSoft(nx + 2.0f, ny + 8.0f, nx + 2.0f, ny + 1.0f, 1, true);
  drawOledLineSoft(nx + 9.5f, ny + 7.0f, nx + 9.5f, ny, 1, true);
  drawOledLineSoft(nx + 2.0f, ny + 1.0f, nx + 9.5f, ny, 2, true);
  drawOledLineSoft(nx + 2.0f, ny + 3.0f, nx + 9.5f, ny + 2.0f, 1, true);
}

void drawExclamation(int ex, int ey, int h, int slant) {
  drawOledLineSoft((float)ex, (float)ey, (float)(ex - slant), (float)(ey + h - 4), 2, true);
  oledFillCircleF((float)(ex - slant), (float)(ey + h), 1.25f, true);
}

void drawQuestionMark(float qx, float qy, int scale) {
  if (scale > 1) {
    drawOledLineSoft(qx - 2.0f, qy, qx + 2.0f, qy, 2, true);
    drawOledLineSoft(qx + 2.0f, qy, qx + 3.0f, qy + 3.0f, 2, true);
    drawOledLineSoft(qx + 3.0f, qy + 3.0f, qx, qy + 6.0f, 2, true);
    drawOledLineSoft(qx, qy + 6.0f, qx, qy + 8.0f, 2, true);
    oledFillCircleF(qx, qy + 11.0f, 1.25f, true);
  } else {
    drawOledLineSoft(qx - 1.0f, qy, qx + 2.0f, qy, 1, true);
    int ix = (int)roundf(qx);
    int iy = (int)roundf(qy);
    oledPixel(ix + 2, iy + 1, true);
    oledPixel(ix + 2, iy + 2, true);
    oledPixel(ix + 1, iy + 3, true);
    oledPixel(ix, iy + 4, true);
    oledPixel(ix, iy + 5, true);
    oledPixel(ix, iy + 7, true);
  }
}

void drawDizzySwirl(float cx, float cy, float phase) {
  for (int i = 0; i < 24; i++) {
    float ang = (float)i * 0.48f + phase;
    float r = 0.6f + (float)i * 0.2f;
    oledPixel((int)roundf(cx + cosf(ang) * r), (int)roundf(cy + sinf(ang) * r), true);
  }
}

void drawOmSymbol(int ox, int oy) {
  drawOledLineSoft((float)(ox + 1), (float)(oy + 2), (float)(ox + 3), (float)(oy + 2), 1, true);
  oledPixel(ox + 4, oy + 3, true);
  oledPixel(ox + 3, oy + 4, true);
  drawOledLineSoft((float)(ox + 1), (float)(oy + 5), (float)(ox + 4), (float)(oy + 5), 1, true);
  oledPixel(ox + 5, oy + 6, true);
  oledPixel(ox + 5, oy + 7, true);
  drawOledLineSoft((float)(ox + 1), (float)(oy + 8), (float)(ox + 4), (float)(oy + 8), 1, true);
  oledPixel(ox, oy + 7, true);
  drawOledLineSoft((float)(ox + 5), (float)(oy + 5), (float)(ox + 7), (float)(oy + 5), 1, true);
  oledPixel(ox + 8, oy + 4, true);
  oledPixel(ox + 9, oy + 5, true);
  oledPixel(ox + 9, oy + 6, true);
  drawOledLineSoft((float)(ox + 7), (float)(oy + 7), (float)(ox + 8), (float)(oy + 7), 1, true);
  drawOledLineSoft((float)(ox + 4), (float)oy, (float)(ox + 6), (float)(oy + 1), 1, true);
  oledPixel(ox + 5, oy - 1, true);
}

void drawPixelTextMixed(const char* str, int tx, int ty) {
  static const uint8_t G_R[5] = { 14, 9, 14, 10, 9 };
  static const uint8_t G_P[5] = { 14, 9, 14, 8, 8 };
  static const uint8_t G_S[5] = { 7, 8, 6, 1, 14 };
  static const uint8_t G_T[5] = { 7, 2, 2, 2, 2 };
  static const uint8_t G_i[5] = { 2, 0, 2, 2, 2 };
  static const uint8_t G_c[5] = { 0, 3, 4, 4, 3 };
  static const uint8_t G_a[5] = { 0, 3, 5, 5, 3 };
  static const uint8_t G_o[5] = { 0, 2, 5, 5, 2 };
  static const uint8_t G_e[5] = { 0, 2, 7, 4, 3 };
  static const uint8_t G_D[5] = { 0, 0, 3, 0, 0 };

  int cx = tx;
  for (int i = 0; str[i] != '\0'; i++) {
    const uint8_t* g = nullptr;
    int w = 3;
    switch (str[i]) {
      case 'R': g = G_R; w = 4; break;
      case 'P': g = G_P; w = 4; break;
      case 'S': g = G_S; w = 4; break;
      case 'T': g = G_T; w = 3; break;
      case 'i': g = G_i; w = 3; break;
      case 'c': g = G_c; w = 3; break;
      case 'a': g = G_a; w = 3; break;
      case 'o': g = G_o; w = 3; break;
      case 'e': g = G_e; w = 3; break;
      case '-': g = G_D; w = 2; break;
      default: break;
    }
    if (g) {
      for (int r = 0; r < 5; r++) {
        for (int c = 0; c < w; c++) {
          if (g[r] & (1 << (w - 1 - c))) oledPixel(cx + c, ty + r, true);
        }
      }
      cx += w + 1;
    } else {
      cx += 3;
    }
  }
}

void drawMiniHandRock(int x, int y, bool active) {
  if (active) oledDrawRect(x - 2, y - 2, 12, 12, true);
  else oledDrawRect(x - 1, y - 1, 10, 10, true);
  for (int yy = 2; yy <= 7; yy++) {
    for (int xx = 1; xx <= 7; xx++) {
      if ((yy == 2 && (xx == 1 || xx == 7)) || (yy == 7 && (xx == 1 || xx == 7))) continue;
      oledPixel(x + xx, y + yy, true);
    }
  }
  oledPixel(x + 3, y + 3, false);
  oledPixel(x + 5, y + 3, false);
  drawOledLineSoft((float)(x + 2), (float)(y + 5), (float)(x + 6), (float)(y + 5), 1, false);
}

void drawMiniHandPaper(int x, int y, bool active) {
  if (active) oledDrawRect(x - 2, y - 2, 12, 12, true);
  else oledDrawRect(x - 1, y - 1, 10, 10, true);
  drawOledLineSoft((float)(x + 2), (float)(y + 2), (float)(x + 2), (float)(y + 5), 1, true);
  drawOledLineSoft((float)(x + 4), (float)(y + 1), (float)(x + 4), (float)(y + 5), 1, true);
  drawOledLineSoft((float)(x + 6), (float)(y + 1), (float)(x + 6), (float)(y + 5), 1, true);
  drawOledLineSoft((float)(x + 7), (float)(y + 2), (float)(x + 7), (float)(y + 5), 1, true);
  for (int yy = 5; yy <= 7; yy++) {
    for (int xx = 2; xx <= 7; xx++) oledPixel(x + xx, y + yy, true);
  }
  oledPixel(x + 1, y + 5, true);
}

void drawMiniHandScissors(int x, int y, bool active) {
  if (active) oledDrawRect(x - 2, y - 2, 12, 12, true);
  else oledDrawRect(x - 1, y - 1, 10, 10, true);
  drawOledLineSoft((float)(x + 2), (float)(y + 1), (float)(x + 4), (float)(y + 5), 1, true);
  drawOledLineSoft((float)(x + 6), (float)(y + 1), (float)(x + 4), (float)(y + 5), 1, true);
  for (int yy = 5; yy <= 7; yy++) {
    for (int xx = 2; xx <= 6; xx++) oledPixel(x + xx, y + yy, true);
  }
}

void drawTttMiniX(int cx, int cy) {
  drawOledLineSoft((float)(cx - 2), (float)(cy - 2), (float)(cx + 2), (float)(cy + 2), 1, true);
  drawOledLineSoft((float)(cx + 2), (float)(cy - 2), (float)(cx - 2), (float)(cy + 2), 1, true);
}

void drawTttMiniO(int cx, int cy) {
  for (int d = -2; d <= 2; d++) {
    oledPixel(cx + d, cy - 2, true);
    oledPixel(cx + d, cy + 2, true);
    oledPixel(cx - 2, cy + d, true);
    oledPixel(cx + 2, cy + d, true);
  }
  oledPixel(cx - 2, cy - 2, false);
  oledPixel(cx + 2, cy - 2, false);
  oledPixel(cx - 2, cy + 2, false);
  oledPixel(cx + 2, cy + 2, false);
}

void drawTttMiniBoard(int bx, int by, unsigned long now) {
  drawOledLineSoft((float)(bx + 10), (float)by, (float)(bx + 10), (float)(by + 29), 1, true);
  drawOledLineSoft((float)(bx + 20), (float)by, (float)(bx + 20), (float)(by + 29), 1, true);
  drawOledLineSoft((float)bx, (float)(by + 10), (float)(bx + 29), (float)(by + 10), 1, true);
  drawOledLineSoft((float)bx, (float)(by + 20), (float)(bx + 29), (float)(by + 20), 1, true);

  int step = (int)((now / 520) % 5);
  drawTttMiniX(bx + 5, by + 5);
  drawTttMiniO(bx + 15, by + 5);
  if (step >= 1) drawTttMiniO(bx + 5, by + 25);
  if (step >= 2) drawTttMiniX(bx + 15, by + 15);
  if (step >= 3) drawTttMiniX(bx + 25, by + 25);
  if (step >= 4) drawTttMiniO(bx + 25, by + 15);
}

// Cut-to-cut enlarged high-detail armored scaled mecha-dragon eye (fills 128x64 edge-to-edge)
// irisMode: 0=normal, 1=reticle, 2=victory, 3=spiral, 4=closed
void drawScaledEye(
  float ex, float ey, float halfW, float topArch, float botArch,
  float lidClose, float tiltLid,
  float irisX, float irisY, float irisR, float pupilR,
  int irisMode, float spiralPhase, bool crescentMoon
) {
  int xMin = max(0, (int)roundf(ex - halfW));
  int xMax = min(127, (int)roundf(ex + halfW));
  int16_t topY[128];
  int16_t botY[128];

  for (int x = xMin; x <= xMax; x++) {
    float u = ((float)x - ex) / halfW;
    float arch = max(0.0f, 1.0f - u * u);
    float skewTop = u * -3.6f;
    float skewBot = u * -2.2f;

    float openT = ey - arch * topArch + skewTop;
    float openB = ey + arch * botArch + skewBot;
    float closed = ey + 4.0f + arch * 6.5f + skewBot;

    float closeAmt = constrain(lidClose + u * tiltLid, -0.12f, 1.0f);
    int curT = (int)roundf(openT + (closed - openT) * closeAmt);
    int curB = (int)roundf(openB);

    topY[x] = min(curT, curB);
    botY[x] = curB;
  }

  float px = ex + irisX;
  float py = ey + irisY;

  if (irisMode != 4) {
    for (int x = xMin + 1; x < xMax; x++) {
      int yT = max(0, (int)topY[x] + 1);
      int yB = min(63, (int)botY[x] - 1);
      if (yT > yB) continue;

      for (int y = yT; y <= yB; y++) {
        float dx = (float)x - px;
        float dy = (float)y - py;
        float dist = hypotf(dx, dy);

        if (irisMode == 2) {
          float u = ((float)x - ex) / halfW;
          if (fabsf(u) < 0.84f) {
            oledPixel(x, y, true);
          } else if (fabsf(u) < 0.93f && ((x + y) & 1) == 0) {
            oledPixel(x, y, true);
          }
          float cx = (float)x - ex;
          float cy = (float)y - (ey + 1.0f);
          if (fabsf(cx) <= 19.0f) {
            float chevY = -10.5f + fabsf(cx) * 0.78f;
            if (fabsf(cy - chevY) <= 3.1f) {
              oledPixel(x, y, false);
            }
          }
        } else if (irisMode == 1) {
          if (dist <= irisR) {
            if (dist >= irisR - 2.9f) {
              bool onAxis = (fabsf(dx) < 1.5f || fabsf(dy) < 1.5f);
              oledPixel(x, y, !onAxis || dist >= irisR - 1.4f);
            } else if (dist >= 6.0f && dist <= 8.6f) {
              oledPixel(x, y, true);
            } else if (dist <= 2.3f) {
              oledPixel(x, y, true);
            }
          } else if (fabsf((float)x - ex) > halfW * 0.46f && y > topY[x] + 2 && y < botY[x] - 2) {
            if (((x + y) & 1) == 0 && dist <= irisR + 8.0f) oledPixel(x, y, true);
          }
        } else if (irisMode == 3) {
          if (dist <= irisR) {
            float ang = atan2f(dy, dx);
            float spiralWave = sinf(dist * 1.32f - ang * 2.0f + spiralPhase);
            oledPixel(x, y, dist > 2.2f && spiralWave <= 0.14f);
          } else if (fabsf((float)x - ex) > halfW * 0.50f && y > topY[x] + 2 && y < botY[x] - 2) {
            if (((x + y) & 1) == 0 && dist <= irisR + 7.0f) oledPixel(x, y, true);
          }
        } else {
          if (dist <= irisR) {
            bool underLidShadow = (y <= topY[x] + 2 && dist < irisR - 1.4f && dist > pupilR + 1.2f);
            if (dist > pupilR) {
              if (underLidShadow && ((x + y) & 1) == 0) {
                oledPixel(x, y, false);
              } else if (crescentMoon && dist > irisR - 2.2f && dx > 0.0f) {
                oledPixel(x, y, false);
              } else {
                oledPixel(x, y, true);
              }
            } else {
              bool specMain = hypotf(dx - pupilR * 0.42f, dy + pupilR * 0.42f) <= 3.0f;
              bool specMini = hypotf(dx + pupilR * 0.38f, dy - pupilR * 0.36f) <= 1.45f;
              if (specMain || specMini) oledPixel(x, y, true);
            }
          } else if (fabsf((float)x - ex) > halfW * 0.48f && y > topY[x] + 2 && y < botY[x] - 2) {
            bool cornerEdge = fabsf((float)x - ex) > halfW * 0.76f;
            if (dist <= irisR + 8.0f) {
              if (cornerEdge ? ((x & 1) == 0 && (y & 1) == 0) : ((x + y) & 1) == 0) {
                oledPixel(x, y, true);
              }
            }
          }
        }
      }
    }
  }

  for (int x = xMin; x <= xMax; x++) {
    int yb = botY[x];
    oledPixel(x, yb, true);
    oledPixel(x, yb + 1, true);
    float u = ((float)x - ex) / halfW;
    if (fabsf(u) < 0.78f && fabsf(u) > 0.06f) {
      oledPixel(x, min(63, yb + 4), true);
    }
    if (fabsf(u) < 0.50f) {
      oledPixel(x, min(63, yb + 6), (x % 4) != 0);
    }
  }
  drawOledLineSoft((float)(xMax - 1), (float)(botY[xMax] - 1), (float)min(127, xMax + 7), (float)(botY[xMax] - 6), 2, true);
  drawOledLineSoft((float)max(0, xMin - 5), (float)(botY[xMin] + 2), (float)xMin, (float)botY[xMin], 1, true);

  for (int x = max(0, xMin - 4); x <= min(127, xMax + 7); x++) {
    float ux = ((float)x - ex) / halfW;
    float arch = max(0.0f, 1.0f - ux * ux);
    int baseY =
      (x <= xMax && x >= xMin)
        ? topY[x]
        : (x > xMax)
        ? topY[xMax] - (int)roundf((float)(x - xMax) * 1.1f)
        : topY[xMin] + (int)roundf((float)(xMin - x) * 0.65f);
    float wingBoost = (x > xMax - 9) ? 2.0f : 0.0f;
    int shellH = max(3, (int)roundf(3.8f + arch * 8.4f + wingBoost));

    for (int h = 0; h <= shellH; h++) {
      int yy = baseY - h;
      if (yy < 0 || yy > 63) continue;

      if (h <= 1 || h >= shellH - 1) {
        oledPixel(x, yy, true);
      } else {
        int row = h / 3;
        int hInRow = h % 3;
        int stagger = (row & 1) ? 4 : 0;
        int cellX = (((x + stagger) % 8) + 8) % 8;
        bool isDarkSeam =
          (hInRow == 0 && (cellX == 0 || cellX == 7 || cellX == 3)) ||
          (hInRow == 2 && cellX == 0) ||
          (hInRow == 1 && cellX == 4);
        oledPixel(x, yy, !isDarkSeam);
      }
    }
  }

  int leftFlecksX = max(4, xMin - 2);
  int leftFlecksY = max(6, (int)topY[constrain(xMin, 0, 127)] - 5);
  oledPixel(leftFlecksX - 4, leftFlecksY + 2, true);
  oledPixel(leftFlecksX - 3, leftFlecksY + 2, true);
  oledPixel(leftFlecksX - 3, leftFlecksY + 1, true);
  oledPixel(leftFlecksX - 6, leftFlecksY + 5, true);
  oledPixel(leftFlecksX - 5, leftFlecksY + 5, true);

  int rightFlecksX = min(121, xMax + 2);
  int rightFlecksY = max(8, (int)topY[constrain(xMax, 0, 127)] - 10);
  oledPixel(rightFlecksX + 2, rightFlecksY, true);
  oledPixel(rightFlecksX + 3, rightFlecksY, true);
  oledPixel(rightFlecksX + 3, rightFlecksY + 1, true);
  oledPixel(rightFlecksX + 5, rightFlecksY + 3, true);
}

void renderOledEye(unsigned long now) {
  if (!oledReady) return;

  static float smoothLookX = 0.0f;
  static float smoothLookY = 0.0f;
  static float smoothLid   = 0.0f;
  static float smoothEx    = 62.0f;
  static float smoothEy    = 35.0f;

  String anim = currentEye;
  int lx = constrain(eyeLookX, -100, 100);
  int ly = constrain(eyeLookY, -100, 100);

  float targetLid = 0.0f;
  float tiltLid   = 0.0f;
  float targetEx  = 62.0f;
  float targetEy  = 35.0f;
  float targetPx  = ((float)lx * 13.0f) / 100.0f;
  float targetPy  = ((float)ly * 7.0f) / 100.0f;
  float irisR     = 20.5f;
  float pupilR    = 9.5f;
  float halfW     = 54.0f;
  float topArch   = 23.0f;
  float botArch   = 21.0f;
  int irisMode    = 0;

  if (anim == "meditate") {
    targetLid = 1.0f;
    irisMode = 4;
    halfW = 55.0f;
    targetEy = 34.0f + sinf((float)now * 0.0018f) * 2.0f;
  } else if (anim == "dance") {
    float beat = sinf((float)now * 0.013f);
    halfW = 51.0f;
    topArch = 22.0f - fabsf(beat) * 2.6f;
    botArch = 20.0f - fabsf(beat) * 2.0f;
    irisR = 19.5f;
    pupilR = 9.0f;
    targetEy = 35.0f + beat * 2.5f;
    targetPx = cosf((float)now * 0.0065f) * 6.5f + ((float)lx * 5.0f) / 100.0f;
    targetPy = beat * 2.2f + ((float)ly * 3.0f) / 100.0f;
  } else if (anim == "follow") {
    float autoScan = (lx == 0 && ly == 0) ? sinf((float)now * 0.0022f) * 11.5f : 0.0f;
    targetEx = 60.0f;
    halfW = 53.0f;
    irisR = 20.0f;
    pupilR = 9.2f;
    targetPx = ((float)lx * 15.0f) / 100.0f + autoScan;
    targetPy = ((float)ly * 8.0f) / 100.0f;
  } else if (anim == "alert" || anim == "study") {
    targetEx = 63.0f;
    halfW = 50.0f;
    topArch = 22.0f;
    botArch = 20.0f;
    irisR = 19.5f;
    targetLid = -0.06f;
    irisMode = 1;
    if (anim == "study") {
      targetPx = sinf((float)now * 0.0026f) * 10.5f + ((float)lx * 5.0f) / 100.0f;
    } else {
      targetPx = sinf((float)now * 0.014f) * 6.5f + ((float)lx * 6.0f) / 100.0f;
    }
  } else if (anim == "rps" || anim == "rps_rock" || anim == "rps_paper" || anim == "rps_scissors") {
    targetEx = 62.0f;
    targetEy = 25.0f;
    halfW = 54.0f;
    topArch = 17.0f;
    botArch = 16.0f;
    targetLid = 0.42f;
    tiltLid = 0.14f;
    irisR = 16.0f;
    pupilR = 7.2f;
    targetPx = sinf((float)now * 0.0035f) * 6.5f + 2.0f;
    targetPy = 2.6f;
  } else if (anim == "tictactoe") {
    targetEx = 46.0f;
    targetEy = 27.0f;
    halfW = 42.0f;
    topArch = 18.0f;
    botArch = 16.0f;
    targetLid = 0.42f;
    tiltLid = 0.12f;
    irisR = 15.5f;
    pupilR = 7.0f;
    targetPx = 8.0f + sinf((float)now * 0.004f) * 3.0f;
    targetPy = 2.4f;
  } else if (anim == "control") {
    targetEx = 52.0f;
    targetEy = 35.0f;
    halfW = 47.0f;
    topArch = 22.0f;
    botArch = 20.0f;
    irisR = 19.0f;
    pupilR = 8.6f;
    targetPx = ((float)lx * 14.0f) / 100.0f;
    targetPy = ((float)ly * 7.0f) / 100.0f;
  } else if (anim == "win") {
    targetEx = 62.0f;
    halfW = 54.0f;
    targetEy = 35.0f + sinf((float)now * 0.01f) * 2.0f;
    irisMode = 2;
  } else if (anim == "confused" || anim == "wall" || anim == "sad") {
    irisMode = 3;
    halfW = 50.0f;
    topArch = 22.0f;
    botArch = 20.0f;
    irisR = 19.5f;
    targetEx = 62.0f + (anim == "sad" ? 0.0f : sinf((float)now * 0.025f) * 1.2f);
    targetEy = 35.0f + (anim == "sad" ? 2.0f : 0.0f);
    targetLid = (anim == "sad") ? 0.22f : -0.05f;
  } else if (anim == "wink") {
    float winkWave = (sinf((float)now * 0.0055f) + 1.0f) * 0.5f;
    targetLid = (winkWave > 0.35f) ? 0.92f : 0.0f;
  } else {
    unsigned long cycle = now % 5600;
    if (cycle < 110) targetLid = sinf(((float)cycle / 110.0f) * (float)M_PI);
    else if (cycle > 240 && cycle < 350) targetLid = sinf(((float)(cycle - 240) / 110.0f) * (float)M_PI);
    else targetLid = 0.0f;

    targetPx = sinf((float)now * 0.0012f) * 8.0f + ((float)lx * 7.0f) / 100.0f;
    targetPy = cosf((float)now * 0.0009f) * 3.0f + ((float)ly * 4.0f) / 100.0f;
  }

  smoothLookX += (targetPx - smoothLookX) * 0.24f;
  smoothLookY += (targetPy - smoothLookY) * 0.24f;
  smoothLid   += (targetLid - smoothLid) * 0.32f;
  smoothEx    += (targetEx - smoothEx) * 0.22f;
  smoothEy    += (targetEy - smoothEy) * 0.22f;

  oledClear();

  drawScaledEye(
    smoothEx, smoothEy, halfW, topArch, botArch,
    smoothLid, tiltLid,
    smoothLookX, smoothLookY, irisR, pupilR,
    (smoothLid > 0.88f) ? 4 : irisMode,
    (float)now * 0.016f,
    anim == "follow"
  );

  if (anim == "meditate") {
    float b1 = 18.0f - fmodf((float)now / 75.0f, 14.0f);
    float b2 = 16.0f - fmodf((float)(now + 450) / 85.0f, 14.0f);
    oledFillCircleF(7.0f, b1, 2.2f, true);
    oledFillCircleF(7.0f, b1, 1.0f, false);
    oledFillCircleF(120.0f, b2, 2.3f, true);
    oledFillCircleF(120.0f, b2, 1.1f, false);
    oledFillCircleF(11.0f, 46.0f - fmodf((float)now / 90.0f, 10.0f), 1.1f, true);
    drawOmSymbol(114, 51);
  } else if (anim == "dance") {
    float nBob = cosf((float)now * 0.013f) * 2.4f;
    drawMusicNote(114.0f, 2.0f + nBob);
    drawTinyStar(5, 6, ((now / 180) % 2 == 0) ? 3 : 2);
    drawOledLineSoft(5.0f, 29.0f, 2.0f, 34.0f, 1, true);
    drawOledLineSoft(2.0f, 34.0f, 5.0f, 39.0f, 1, true);
    drawOledLineSoft(1.0f, 27.0f, 0.0f, 34.0f, 1, true);
    drawOledLineSoft(0.0f, 34.0f, 1.0f, 41.0f, 1, true);

    drawOledLineSoft(119.0f, 43.0f, 124.0f, 38.0f, 1, true);
    drawOledLineSoft(124.0f, 38.0f, 124.0f, 48.0f, 1, true);
    drawOledLineSoft(121.0f, 50.0f, 126.0f, 45.0f, 1, true);
    drawOledLineSoft(126.0f, 45.0f, 124.0f, 54.0f, 1, true);
  } else if (anim == "follow") {
    int dirSign = (smoothLookX < -2.0f) ? -1 : 1;
    float pulse = sinf((float)now * 0.012f) * 2.5f;
    float ax = (dirSign > 0) ? (109.0f + pulse) : (18.0f - pulse);
    drawOledLineSoft(ax, 57.0f, ax + 11.0f * dirSign, 57.0f, 2, true);
    drawOledLineSoft(ax + 11.0f * dirSign, 57.0f, ax + 7.0f * dirSign, 54.0f, 2, true);
    drawOledLineSoft(ax + 11.0f * dirSign, 57.0f, ax + 7.0f * dirSign, 60.0f, 2, true);
  } else if (anim == "alert" || anim == "study") {
    drawCornerBrackets(0, 10);
    bool flash = ((now / 160) % 2) == 0;
    drawExclamation(8, 6, flash ? 12 : 10, 1);
    drawExclamation(115, 6, flash ? 12 : 10, -1);
    drawExclamation(122, 8, flash ? 11 : 9, -1);
  } else if (anim == "rps" || anim == "rps_rock" || anim == "rps_paper" || anim == "rps_scissors") {
    drawPixelTextMixed("R-P-S", 14, 54);
    drawMiniHandRock(62, 51, anim == "rps_rock");
    drawMiniHandPaper(84, 51, anim == "rps_paper");
    drawMiniHandScissors(106, 51, anim == "rps_scissors");
  } else if (anim == "tictactoe") {
    drawTttMiniBoard(95, 14, now);
    drawPixelTextMixed("Tic-Tac-Toe", 14, 55);
  } else if (anim == "control") {
    int jx = 117;
    int jy = 13;
    int tipX = jx + (int)roundf(((float)lx * 3.5f) / 100.0f);
    int tipY = jy - 7 + (int)roundf(((float)ly * 2.5f) / 100.0f);
    drawOledLineSoft((float)(jx - 6), (float)(jy + 3), (float)(jx + 6), (float)(jy + 3), 2, true);
    drawOledLineSoft((float)(jx - 3), (float)(jy + 1), (float)(jx + 3), (float)(jy + 1), 2, true);
    drawOledLineSoft((float)jx, (float)(jy + 2), (float)tipX, (float)tipY, 2, true);
    oledFillCircleF((float)tipX, (float)tipY, 2.4f, true);

    int dx = 117;
    int dy = 52;
    drawOledLineSoft((float)dx, (float)(dy - 7), (float)(dx - 2), (float)(dy - 4), ly < -25 ? 2 : 1, true);
    drawOledLineSoft((float)dx, (float)(dy - 7), (float)(dx + 2), (float)(dy - 4), ly < -25 ? 2 : 1, true);
    drawOledLineSoft((float)dx, (float)(dy + 7), (float)(dx - 2), (float)(dy + 4), ly > 25 ? 2 : 1, true);
    drawOledLineSoft((float)dx, (float)(dy + 7), (float)(dx + 2), (float)(dy + 4), ly > 25 ? 2 : 1, true);
    drawOledLineSoft((float)(dx - 7), (float)dy, (float)(dx - 4), (float)(dy - 2), lx < -25 ? 2 : 1, true);
    drawOledLineSoft((float)(dx - 7), (float)dy, (float)(dx - 4), (float)(dy + 2), lx < -25 ? 2 : 1, true);
    drawOledLineSoft((float)(dx + 7), (float)dy, (float)(dx + 4), (float)(dy - 2), lx > 25 ? 2 : 1, true);
    drawOledLineSoft((float)(dx + 7), (float)dy, (float)(dx + 4), (float)(dy + 2), lx > 25 ? 2 : 1, true);
    oledFillCircleF((float)(dx + (int)roundf(((float)lx * 3.0f) / 100.0f)),
                    (float)(dy + (int)roundf(((float)ly * 3.0f) / 100.0f)), 1.6f, true);
  } else if (anim == "win") {
    bool f = ((now / 160) % 2) == 0;
    drawTinyStar(5, 7, f ? 4 : 2);
    drawTinyStar(122, 7, f ? 4 : 2);
    drawTinyStar(6, 56, f ? 2 : 3);
    drawTinyStar(121, 56, f ? 2 : 3);
    oledPixel(14, 16, true);
    oledPixel(17, 11, f);
    oledPixel(113, 16, true);
    oledPixel(110, 11, f);
    oledPixel(64, 3, f);
    oledPixel(14, 49, !f);
    oledPixel(113, 49, !f);
  } else if (anim == "confused" || anim == "wall" || anim == "sad") {
    float bob = sinf((float)now * 0.008f) * 1.8f;
    drawQuestionMark(6.0f, 4.0f + bob, 2);
    drawQuestionMark(17.0f, 16.0f - bob * 0.6f, 1);
    drawQuestionMark(119.0f, 44.0f - bob, 2);
    drawDizzySwirl(118.0f, 10.0f, (float)now * 0.012f);
  } else {
    bool tw = ((now / 260) % 2) == 0;
    drawTinyStar(5, 5, tw ? 3 : 2);
    drawTinyStar(11, 16, tw ? 1 : 2);
    drawTinyStar(121, 57, tw ? 3 : 2);
    drawTinyStar(122, 9, tw ? 1 : 2);
  }

  oledFlush();
}

void writePwm(int pin, int ch, int value) {
  int val = constrain(value, 0, 255);
#if defined(ESP_ARDUINO_VERSION) && ESP_ARDUINO_VERSION >= ESP_ARDUINO_VERSION_VAL(3, 0, 0)
  ledcWrite(pin, val);
#else
  ledcWrite(ch, val);
#endif
}

void setMotorSideRaw(int pinA, int chA, int pinB, int chB, float speedFloat, bool fluidMode) {
  float absSpd = fabsf(speedFloat);
  int mag = 0;
  if (fluidMode) {
    if (absSpd > 6.0f) {
      mag = constrain((int)roundf(absSpd), 0, 255);
    }
  } else {
    mag = constrain((int)roundf(absSpd), 0, 255);
    if (mag > 15) {
      mag = (mag >= 210) ? 255 : max(112, mag);
    }
  }

  if (speedFloat > (fluidMode ? 6.0f : 15.0f)) {
    writePwm(pinA, chA, mag);
    writePwm(pinB, chB, 0);
  } else if (speedFloat < -(fluidMode ? 6.0f : 15.0f)) {
    writePwm(pinA, chA, 0);
    writePwm(pinB, chB, mag);
  } else {
    writePwm(pinA, chA, 0);
    writePwm(pinB, chB, 0);
  }
}

void updateFluidMotorRamp(unsigned long now) {
  if (now - lastMotorRampMs < 20) return; // 50Hz smooth motor ramp
  lastMotorRampMs = now;

  bool isSlowMo = (raghavSequenceActive || fluidSlowMoRamp);
  float diffL = (float)targetLeftPwm - curLeftPwm;
  float diffR = (float)targetRightPwm - curRightPwm;

  if (isSlowMo) {
    float stepL = constrain(diffL * 0.16f, -6.5f, 6.5f);
    float stepR = constrain(diffR * 0.16f, -6.5f, 6.5f);
    if (fabsf(diffL) < 1.5f) curLeftPwm = (float)targetLeftPwm;
    else curLeftPwm += stepL;

    if (fabsf(diffR) < 1.5f) curRightPwm = (float)targetRightPwm;
    else curRightPwm += stepR;
  } else {
    float stepL = constrain(diffL, -52.0f, 52.0f);
    float stepR = constrain(diffR, -52.0f, 52.0f);
    curLeftPwm += stepL;
    curRightPwm += stepR;
  }

  setMotorSideRaw(IN1, 0, IN2, 1, curLeftPwm, isSlowMo);
  setMotorSideRaw(IN3, 2, IN4, 3, curRightPwm, isSlowMo);
}

void applyRobotState(int leftSpeed, int rightSpeed, bool laserOn) {
  targetLeftPwm  = constrain(leftSpeed, -255, 255);
  targetRightPwm = constrain(rightSpeed, -255, 255);
  if (!raghavSequenceActive && !fluidSlowMoRamp) {
    curLeftPwm  = (float)targetLeftPwm;
    curRightPwm = (float)targetRightPwm;
    setMotorSideRaw(IN1, 0, IN2, 1, curLeftPwm, false);
    setMotorSideRaw(IN3, 2, IN4, 3, curRightPwm, false);
  }
  digitalWrite(LASER_PIN, laserOn ? HIGH : LOW);
  motorsActive = (abs(targetLeftPwm) > 15 || abs(targetRightPwm) > 15 || fabsf(curLeftPwm) > 12.0f || fabsf(curRightPwm) > 12.0f);
  lastCommandMs = millis();

  if (targetLeftPwm != lastAppLeft || targetRightPwm != lastAppRight || laserOn != lastAppLaser) {
    lastAppLeft = targetLeftPwm;
    lastAppRight = targetRightPwm;
    lastAppLaser = laserOn;
    Serial.printf("[MOTOR] L=%d R=%d LASER=%d RAGHAV=%d\n",
                  targetLeftPwm, targetRightPwm, laserOn ? 1 : 0, raghavSequenceActive ? 1 : 0);
  }
}

void startRaghavSlowMo(long phaseOffsetMs = 0, bool manualSerial = false) {
  bool wasActive = raghavSequenceActive;
  raghavSequenceActive = true;
  fluidSlowMoRamp = true;
  raghavManualSerial = manualSerial;
  long safeOffset = phaseOffsetMs >= 0 ? phaseOffsetMs : 0;
  raghavStartMs = millis() - (unsigned long)safeOffset;
  currentEye = "dance";
  lastCommandMs = millis();
  if (!wasActive) {
    Serial.printf("[RAGHAV] Slow-Mo sequence ACTIVE (Differential DC motor glides, phase=%ldms)\n", safeOffset);
  }
}

void stopRaghavSlowMo() {
  if (!raghavSequenceActive && !fluidSlowMoRamp) return;
  raghavSequenceActive = false;
  fluidSlowMoRamp = false;
  raghavManualSerial = false;
  targetLeftPwm = 0;
  targetRightPwm = 0;
  Serial.println("[RAGHAV] Slow-Mo sequence STOPPED.");
}

// Bezubaan (Slowed & Reverbed) pure differential DC motor + OLED choreographer (Zero Servos!)
void runRaghavSlowMoStep(unsigned long now) {
  if (!raghavSequenceActive) return;

  float sec = fmodf(((float)(now - raghavStartMs)) / 1000.0f, 34.50f);
  if (sec < 0.0f) sec = 0.0f;

  // Breath Pause before instrumental drop -> Dramatic Slow-Mo Isolation Freeze!
  if (sec >= 20.65f && sec < 21.85f) {
    float dropFrac = constrain((sec - 20.65f) / 1.20f, 0.0f, 1.0f);
    targetLeftPwm  = 0;
    targetRightPwm = 0;
    eyeLookX = 0;
    eyeLookY = (int)roundf(40.0f - dropFrac * 80.0f);
    lastCommandMs = now;
    motorsActive = (fabsf(curLeftPwm) > 10.0f || fabsf(curRightPwm) > 10.0f);
    return;
  }

  bool isInstrumental = (sec >= 21.85f);
  eyeLookX = constrain((int)roundf(88.0f * sinf(sec * 0.78f)), -100, 100);
  eyeLookY = constrain((int)roundf(55.0f * sinf(sec * 1.18f + 0.6f)), -100, 100);

  float phraseSec = isInstrumental ? 0.95f : 1.35f;
  float rawStepF  = sec / phraseSec;
  int   phraseIdx = ((int)floorf(rawStepF)) % 10;
  float phase     = rawStepF - floorf(rawStepF);
  float waveEnv   = 0.5f - 0.5f * cosf(phase * 2.0f * (float)M_PI);

  int baseL = 0;
  int baseR = 0;
  if (!isInstrumental) {
    switch (phraseIdx) {
      case 0: baseL =  136; baseR =  136; break;
      case 1: baseL = -132; baseR =  142; break;
      case 2: baseL =    0; baseR =    0; break;
      case 3: baseL =  142; baseR = -132; break;
      case 4: baseL = -130; baseR = -130; break;
      case 5: baseL = -126; baseR =  146; break;
      case 6: baseL =    0; baseR =    0; break;
      case 7: baseL =  146; baseR = -126; break;
      case 8: baseL =  138; baseR =  138; break;
      default: baseL = -130; baseR = -130; break;
    }
  } else {
    switch (phraseIdx) {
      case 0: baseL =  164; baseR =  164; break;
      case 1: baseL = -156; baseR =  156; break;
      case 2: baseL = -160; baseR = -160; break;
      case 3: baseL =  156; baseR = -156; break;
      case 4: baseL =    0; baseR =    0; break;
      case 5: baseL =  168; baseR =  168; break;
      case 6: baseL = -160; baseR =  160; break;
      case 7: baseL = -158; baseR = -158; break;
      case 8: baseL =  160; baseR = -160; break;
      default: baseL =   0; baseR =    0; break;
    }
  }

  float scale = 0.35f + 0.65f * waveEnv;
  targetLeftPwm  = (baseL == 0) ? 0 : (int)roundf((float)baseL * scale);
  targetRightPwm = (baseR == 0) ? 0 : (int)roundf((float)baseR * scale);
  motorsActive = (baseL != 0 || baseR != 0 || fabsf(curLeftPwm) > 10.0f || fabsf(curRightPwm) > 10.0f);
  lastCommandMs = now;
}

int extractJsonInt(const String& json, const char* key, int fallback) {
  String pattern = String("\"") + key + "\":";
  int idx = json.indexOf(pattern);
  if (idx < 0) return fallback;
  int start = idx + pattern.length();
  while (start < (int)json.length() && (json[start] == ' ' || json[start] == '\t')) start++;
  if (start >= (int)json.length()) return fallback;
  if (json.substring(start).startsWith("true")) return 1;
  if (json.substring(start).startsWith("false")) return 0;
  return json.substring(start).toInt();
}

String extractJsonString(const String& json, const char* key, const String& fallback) {
  String pattern = String("\"") + key + "\":\"";
  int idx = json.indexOf(pattern);
  if (idx < 0) return fallback;
  int start = idx + pattern.length();
  int end = json.indexOf('\"', start);
  if (end <= start) return fallback;
  return json.substring(start, end);
}

void saveConfig(const String& s, const String& p, const String& h, int pt, bool tls, const String& defSig) {
  prefs.begin("solbot", false);
  prefs.putString("ssid", s);
  prefs.putString("pass", p);
  prefs.putString("host", h);
  prefs.putInt("port", pt);
  prefs.putBool("tls", tls);
  if (defSig.length() > 0) prefs.putString("dsig", defSig);
  prefs.end();
}

void loadConfig() {
  String curDefSig = String(DEFAULT_SSID) + "|" + DEFAULT_HOST + "|" + String(DEFAULT_PORT) + "|" + String(DEFAULT_USE_TLS ? 1 : 0);
  prefs.begin("solbot", true);
  String prevDefSig = prefs.getString("dsig", "");
  cfgSsid = prefs.getString("ssid", DEFAULT_SSID);
  cfgPass = prefs.getString("pass", DEFAULT_PASS);
  cfgHost = prefs.getString("host", DEFAULT_HOST);
  cfgPort = prefs.getInt("port", DEFAULT_PORT);
  cfgTls  = prefs.getBool("tls", DEFAULT_USE_TLS);
  prefs.end();

  if (prevDefSig != curDefSig && String(DEFAULT_SSID) != "YOUR_WIFI_NAME") {
    cfgSsid = DEFAULT_SSID;
    cfgPass = DEFAULT_PASS;
    cfgHost = DEFAULT_HOST;
    cfgPort = DEFAULT_PORT;
    cfgTls  = DEFAULT_USE_TLS;
    saveConfig(cfgSsid, cfgPass, cfgHost, cfgPort, cfgTls, curDefSig);
  }
  activeHost = cfgHost;
  strlcpy(polledHost, activeHost.c_str(), sizeof(polledHost));
}

String buildPollUrlForHost(const String& hostName) {
  bool includePort = !((cfgTls && cfgPort == 443) || (!cfgTls && cfgPort == 80));
  String portSuffix = includePort ? (":" + String(cfgPort)) : "";
  return String(cfgTls ? "https://" : "http://") + hostName + portSuffix +
         "/api/hardware/esp32-poll?ip=" + WiFi.localIP().toString() +
         "&rssi=" + String(WiFi.RSSI());
}

void connectWifiSync(int maxTries = 22) {
  WiFi.disconnect(true, true);
  delay(80);
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);
  WiFi.begin(cfgSsid.c_str(), cfgPass.c_str());
  Serial.printf("[SOL-ESP32] Connecting 2.4GHz Wi-Fi: %s\n", cfgSsid.c_str());

  int tries = 0;
  while (WiFi.status() != WL_CONNECTED && tries < maxTries) {
    digitalWrite(LED_PIN, tries % 2);
    renderOledEye(millis());
    delay(220);
    Serial.print(".");
    tries++;
  }
  digitalWrite(LED_PIN, LOW);

  if (WiFi.status() == WL_CONNECTED) {
    Serial.printf("\n[SOL-ESP32] Wi-Fi OK! ESP32 IP: %s\n", WiFi.localIP().toString().c_str());
    Serial.printf("[SOL-ESP32] Primary SOL URL: %s\n", buildPollUrlForHost(activeHost).c_str());
  } else {
    Serial.printf("\n[SOL-ESP32] Wi-Fi connecting in background (status=%d)...\n", (int)WiFi.status());
  }
}

bool probeAltHost(const String& candidateHost, String& outEye, int& outUi, int& outRaghav) {
  String url = buildPollUrlForHost(candidateHost);
  probeHttp.setReuse(false);
  probeHttp.setConnectTimeout(3000);
  probeHttp.setTimeout(3500);

  bool began = false;
  if (cfgTls) {
    probeSecureClient.setInsecure();
    began = probeHttp.begin(probeSecureClient, url);
  } else {
    began = probeHttp.begin(probePlainClient, url);
  }
  if (!began) return false;

  int code = probeHttp.GET();
  if (code != 200) {
    probeHttp.end();
    return false;
  }
  String body = probeHttp.getString();
  probeHttp.end();

  outEye = extractJsonString(body, "eye", "idle");
  outUi = extractJsonInt(body, "ui", 0);
  outRaghav = extractJsonInt(body, "raghav", 0);
  return true;
}

// Core 0 background network task: HTTP/HTTPS Keep-Alive polling + ais-dev <-> ais-pre auto-switch
void networkPollTask(void* param) {
  (void)param;
  unsigned long lastWifiAttemptMs = 0;
  unsigned long lastAltProbeMs = 0;
  unsigned long lastFailLogMs = 0;
  int consecFails = 0;

  pollHttp.setReuse(true);
  pollHttp.setConnectTimeout(3500);
  pollHttp.setTimeout(4000);

  for (;;) {
    if (WiFi.status() != WL_CONNECTED) {
      portENTER_CRITICAL(&stateMux);
      polledLinked = false;
      polledHttpCode = -1;
      portEXIT_CRITICAL(&stateMux);

      if (millis() - lastWifiAttemptMs > 9000) {
        lastWifiAttemptMs = millis();
        WiFi.mode(WIFI_STA);
        WiFi.setSleep(false);
        WiFi.begin(cfgSsid.c_str(), cfgPass.c_str());
      }
      vTaskDelay(pdMS_TO_TICKS(250));
      continue;
    }

    String url = buildPollUrlForHost(activeHost);
    bool began = false;
    if (cfgTls) {
      secureClient.setInsecure();
      began = pollHttp.begin(secureClient, url);
    } else {
      began = pollHttp.begin(plainClient, url);
    }

    int code = -100;
    if (began) {
      code = pollHttp.GET();
    }

    if (code == 200) {
      consecFails = 0;
      String body = pollHttp.getString();

      int left = extractJsonInt(body, "left", 0);
      int right = extractJsonInt(body, "right", 0);
      bool laser = extractJsonInt(body, "laser", 0) == 1;
      int raghavFlag = extractJsonInt(body, "raghav", 0);
      int phaseMs = extractJsonInt(body, "phaseMs", 0);
      int lookX = extractJsonInt(body, "lookX", 0);
      int lookY = extractJsonInt(body, "lookY", 0);
      int uiActive = extractJsonInt(body, "ui", 0);
      String eyeStr = extractJsonString(body, "eye", "idle");

      portENTER_CRITICAL(&stateMux);
      polledLeft = left;
      polledRight = right;
      polledLaser = laser;
      polledRaghav = raghavFlag;
      polledPhaseMs = phaseMs;
      polledLookX = lookX;
      polledLookY = lookY;
      polledUi = uiActive;
      strlcpy(polledEye, eyeStr.c_str(), sizeof(polledEye));
      strlcpy(polledHost, activeHost.c_str(), sizeof(polledHost));
      polledHttpCode = 200;
      polledLinked = true;
      polledSeq++;
      portEXIT_CRITICAL(&stateMux);

      // If current URL has no active iPhone UI and is idle, check the alternate URL (ais-dev <-> ais-pre)
      bool dualCandidate = (cfgHost == DEFAULT_HOST || cfgHost == ALT_HOST);
      bool idleAndNoUi = (uiActive == 0 && eyeStr == "idle" && raghavFlag == 0 && abs(left) <= 15 && abs(right) <= 15);
      if (dualCandidate && idleAndNoUi && (millis() - lastAltProbeMs >= 2600)) {
        lastAltProbeMs = millis();
        String otherHost = (activeHost == DEFAULT_HOST) ? String(ALT_HOST) : String(DEFAULT_HOST);
        String altEye;
        int altUi = 0;
        int altRaghav = 0;
        if (probeAltHost(otherHost, altEye, altUi, altRaghav)) {
          if (altUi == 1 || altEye != "idle" || altRaghav == 1) {
            pollHttp.end();
            activeHost = otherHost;
            Serial.printf("[SOL-ESP32] Switched to active iPhone URL: %s (ui=%d eye=%s)\n",
                          activeHost.c_str(), altUi, altEye.c_str());
          }
        }
      }

      vTaskDelay(pdMS_TO_TICKS(85));
    } else {
      pollHttp.end();
      consecFails++;
      portENTER_CRITICAL(&stateMux);
      polledLinked = false;
      polledHttpCode = code;
      portEXIT_CRITICAL(&stateMux);

      if (millis() - lastFailLogMs > 5000) {
        lastFailLogMs = millis();
        Serial.printf("[SOL-ESP32] Poll retry (HTTP=%d) Host=%s\n", code, activeHost.c_str());
      }

      // Failover between Dev URL <-> Shared URL if reachable error happens twice
      if (consecFails >= 2 && (cfgHost == DEFAULT_HOST || cfgHost == ALT_HOST)) {
        consecFails = 0;
        activeHost = (activeHost == DEFAULT_HOST) ? String(ALT_HOST) : String(DEFAULT_HOST);
      }

      vTaskDelay(pdMS_TO_TICKS(500));
    }
  }
}

void syncPolledStateOnMainCore() {
  uint32_t seqSnap;
  int left, right, raghavFlag, phaseMs, lookX, lookY, code;
  bool laser, linked;
  char eyeBuf[24];

  portENTER_CRITICAL(&stateMux);
  seqSnap = polledSeq;
  left = polledLeft;
  right = polledRight;
  laser = polledLaser;
  raghavFlag = polledRaghav;
  phaseMs = polledPhaseMs;
  lookX = polledLookX;
  lookY = polledLookY;
  linked = polledLinked;
  code = polledHttpCode;
  strlcpy(eyeBuf, polledEye, sizeof(eyeBuf));
  portEXIT_CRITICAL(&stateMux);

  lastHttpCode = code;
  if (!linked) {
    serverLinked = false;
    return;
  }

  if (seqSnap != lastAppliedSeq) {
    lastAppliedSeq = seqSnap;

    if (!serverLinked) {
      serverLinked = true;
      Serial.printf("[SOL-ESP32] LINKED TO SOL SERVER (%s)! Motors + 0.96in OLED Live.\n", polledHost);
    }

    if (millis() >= serialOverrideUntil && !raghavManualSerial) {
      currentEye = String(eyeBuf);
    }

    if (raghavFlag == 1) {
      if (!raghavSequenceActive) {
        startRaghavSlowMo(phaseMs, false);
      } else if (!raghavManualSerial) {
        unsigned long localPhase = (millis() - raghavStartMs) % 34500UL;
        if (abs((long)localPhase - (long)(phaseMs % 34500)) > 900L) {
          raghavStartMs = millis() - (unsigned long)(phaseMs % 34500);
        }
      }
      digitalWrite(LASER_PIN, laser ? HIGH : LOW);
      lastCommandMs = millis();
    } else {
      if (raghavSequenceActive && !raghavManualSerial && millis() >= serialOverrideUntil) {
        stopRaghavSlowMo();
      }
      if (millis() >= serialOverrideUntil) {
        eyeLookX = lookX;
      }
      if (millis() >= serialOverrideUntil) {
        eyeLookY = lookY;
      }

      bool serverHasActive = (abs(left) > 15 || abs(right) > 15 || laser);
      if (serverHasActive || (millis() >= serialOverrideUntil && !raghavManualSerial)) {
        applyRobotState(left, right, laser);
      }
    }
  }
}

void handleSerialCommands() {
  if (!Serial.available()) return;
  String line = Serial.readStringUntil('\n');
  line.trim();
  if (line.length() == 0) return;

  if (line.startsWith("M:") || line.startsWith("m:")) {
    int left = 0, right = 0, laser = 0, pan = 90, tilt = 90;
    int parsed = sscanf(line.c_str() + 2, "%d,%d,%d,%d,%d", &left, &right, &laser, &pan, &tilt);
    if (parsed >= 3) {
      stopRaghavSlowMo();
      if (abs(left) > 15 || abs(right) > 15 || laser == 1) {
        serialOverrideUntil = millis() + 4500;
      } else {
        serialOverrideUntil = 0;
      }
      applyRobotState(left, right, laser == 1);
    }
  } else if (line == "RAGHAV" || line == "DANCE_RAGHAV" || line.startsWith("RAGHAV:")) {
    long offset = 0;
    if (line.startsWith("RAGHAV:")) {
      offset = line.substring(7).toInt();
    }
    serialOverrideUntil = millis() + 36000;
    startRaghavSlowMo(offset, true);
  } else if (line == "STOP_DANCE" || line == "STOP" || line == "stop") {
    serialOverrideUntil = 0;
    stopRaghavSlowMo();
    applyRobotState(0, 0, false);
  } else if (line.startsWith("EYE:")) {
    String arg = line.substring(4);
    arg.trim();
    serialOverrideUntil = millis() + 8000;
    int c1 = arg.indexOf(',');
    if (c1 > 0) {
      currentEye = arg.substring(0, c1);
      currentEye.trim();
      String rest = arg.substring(c1 + 1);
      int c2 = rest.indexOf(',');
      if (c2 > 0) {
        eyeLookX = constrain(rest.substring(0, c2).toInt(), -100, 100);
        eyeLookY = constrain(rest.substring(c2 + 1).toInt(), -100, 100);
      } else {
        eyeLookX = constrain(rest.toInt(), -100, 100);
      }
    } else {
      currentEye = arg;
    }
  } else if (line == "TEST_OLED") {
    const char* anims[] = { "idle", "dance", "meditate", "follow", "alert", "rps_rock", "tictactoe", "control", "win", "confused" };
    for (int i = 0; i < 10; i++) {
      currentEye = anims[i];
      for (int f = 0; f < 22; f++) {
        renderOledEye(millis());
        delay(33);
      }
    }
    currentEye = "idle";
  } else if (line == "TEST" || line == "test") {
    Serial.println("[TEST] Forward + Laser ON for 2.0s...");
    serialOverrideUntil = millis() + 2200;
    applyRobotState(220, 220, true);
    delay(2000);
    serialOverrideUntil = 0;
    applyRobotState(0, 0, false);
    Serial.println("[TEST] Done.");
  } else if (line.startsWith("WIFI:")) {
    String body = line.substring(5);
    int p1 = body.indexOf('|');
    int p2 = body.indexOf('|', p1 + 1);
    int p3 = body.indexOf('|', p2 + 1);
    int p4 = body.indexOf('|', p3 + 1);
    if (p1 > 0 && p2 > p1 && p3 > p2) {
      String s = body.substring(0, p1);
      String pw = body.substring(p1 + 1, p2);
      String h = body.substring(p2 + 1, p3);
      int pt = p4 > p3 ? body.substring(p3 + 1, p4).toInt() : body.substring(p3 + 1).toInt();
      bool tls = p4 > p3 ? (body.substring(p4 + 1).toInt() == 1) : true;
      if (pt <= 0) pt = tls ? 443 : 3000;
      String curDefSig = String(DEFAULT_SSID) + "|" + DEFAULT_HOST + "|" + String(DEFAULT_PORT) + "|" + String(DEFAULT_USE_TLS ? 1 : 0);
      saveConfig(s, pw, h, pt, tls, curDefSig);
      Serial.println("[SOL-ESP32] Wi-Fi config saved! Rebooting...");
      delay(300);
      ESP.restart();
    }
  } else if (line == "STATUS" || line == "status") {
    Serial.printf("[SOL-ESP32] v4.4 WiFi=%d IP=%s Linked=%d HTTP=%d Host=%s OLED=%d Eye=%s L=%d R=%d Raghav=%d\n",
                  (int)WiFi.status(), WiFi.localIP().toString().c_str(),
                  serverLinked ? 1 : 0, lastHttpCode, activeHost.c_str(),
                  oledReady ? 1 : 0, currentEye.c_str(),
                  targetLeftPwm, targetRightPwm, raghavSequenceActive ? 1 : 0);
  }
}

void setup() {
  WRITE_PERI_REG(RTC_CNTL_BROWN_OUT_REG, 0);

  Serial.begin(115200);
  Serial.setTimeout(50);
  delay(150);
  Serial.println("\n[SOL-ESP32] Booting v4.4 (Dual-Core HTTPS Keep-Alive + Cut-to-Cut 0.96in OLED + Differential Motors)...");

  pinMode(LASER_PIN, OUTPUT);
  pinMode(LED_PIN, OUTPUT);
  digitalWrite(LED_PIN, LOW);

#if defined(ESP_ARDUINO_VERSION) && ESP_ARDUINO_VERSION >= ESP_ARDUINO_VERSION_VAL(3, 0, 0)
  ledcAttach(IN1, PWM_FREQ, PWM_RES);
  ledcAttach(IN2, PWM_FREQ, PWM_RES);
  ledcAttach(IN3, PWM_FREQ, PWM_RES);
  ledcAttach(IN4, PWM_FREQ, PWM_RES);
#else
  ledcSetup(0, PWM_FREQ, PWM_RES); ledcAttachPin(IN1, 0);
  ledcSetup(1, PWM_FREQ, PWM_RES); ledcAttachPin(IN2, 1);
  ledcSetup(2, PWM_FREQ, PWM_RES); ledcAttachPin(IN3, 2);
  ledcSetup(3, PWM_FREQ, PWM_RES); ledcAttachPin(IN4, 3);
#endif

  initOled();
  applyRobotState(0, 0, false);
  renderOledEye(millis());
  loadConfig();
  connectWifiSync(22);

  // Pin HTTPS polling to Core 0 so Core 1 OLED + PWM ramp stays 100% tear-free
  xTaskCreatePinnedToCore(
    networkPollTask,
    "sol_poll",
    10240,
    nullptr,
    1,
    &pollTaskHandle,
    0
  );
}

void loop() {
  unsigned long now = millis();
  handleSerialCommands();
  syncPolledStateOnMainCore();

  if (raghavSequenceActive) {
    if (raghavManualSerial && now >= serialOverrideUntil) {
      stopRaghavSlowMo();
    } else {
      runRaghavSlowMoStep(now);
    }
  }
  updateFluidMotorRamp(now);

  // Smooth ~30 FPS Cut-to-Cut 0.96" OLED Scaled Single-Eye Animation
  if (now - lastOledMs >= 33) {
    lastOledMs = now;
    renderOledEye(now);
  }

  if (WiFi.status() != WL_CONNECTED) {
    digitalWrite(LED_PIN, (now / 220) % 2);
  } else {
    digitalWrite(LED_PIN, serverLinked ? HIGH : ((now / 450) % 2));
  }

  // Failsafe: Stop DC motors if no active command within 1.8s
  if (motorsActive && !raghavSequenceActive && now >= serialOverrideUntil && (now - lastCommandMs > 1800)) {
    applyRobotState(0, 0, digitalRead(LASER_PIN) == HIGH);
  }
}
