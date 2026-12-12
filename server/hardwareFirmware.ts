export interface FirmwareConfigOptions {
  ssid?: string;
  password?: string;
  host?: string;
  port?: number;
  useTls?: boolean;
}

function escapeCString(val: string): string {
  return String(val || '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/[\r\n]/g, '');
}

function sanitizeHostOption(raw?: string): string {
  let clean = String(raw || '').trim();
  clean = clean.replace(/^(https?:\/\/|wss?:\/\/)+/i, '');
  clean = clean.split('/')[0] || '';
  const colonIdx = clean.indexOf(':');
  if (colonIdx > 0) {
    clean = clean.slice(0, colonIdx);
  }
  return clean.trim();
}

export function buildEsp32CamIno(opts: FirmwareConfigOptions = {}): string {
  const ssid = escapeCString(opts.ssid || 'YOUR_WIFI_SSID');
  const password = escapeCString(opts.password || 'YOUR_WIFI_PASSWORD');
  const host = escapeCString(sanitizeHostOption(opts.host) || 'sol-robot.local');
  const useTls = opts.useTls !== undefined ? Boolean(opts.useTls) : host.endsWith('.run.app') || host.endsWith('.trycloudflare.com');
  const port = Number.isFinite(opts.port) && Number(opts.port) > 0 ? Math.round(Number(opts.port)) : useTls ? 443 : 3000;

  return `/*
 * ============================================================================
 *  SOL ROBOT EYES — ESP32-CAM (AI-Thinker) + ESP32-CAM-MB Firmware (v2)
 *  Rewritten clean firmware supporting ALL AI-Thinker camera sensors:
 *    - JPEG sensors     : OV2640 / OV3660 / OV5640
 *    - Non-JPEG sensors : OV7670 / GC0308 / OV7725 / BF3005 (fixes 0x106!)
 *
 *  ARDUINO IDE SETTINGS:
 *    - Board            : AI Thinker ESP32-CAM
 *    - Partition Scheme : Huge APP (3MB No OTA/1MB SPIFFS)
 *    - PSRAM            : Enabled (or Disabled — auto-handled in code)
 *    - Upload Speed     : 115200
 *
 *  IF UPLOAD PAUSES AT "Connecting...":
 *    Hold IO0 button on ESP32-CAM-MB -> tap RST once -> release IO0.
 *
 *  OPTIONAL USB SERIAL WI-FI UPDATE (115200 baud, no re-flash needed):
 *    Send: WIFI:<ssid>|<pass>|<server_host>|<port>|<0_or_1_https>
 * ============================================================================
 */

#include "esp_camera.h"
#include "img_converters.h"
#include "soc/soc.h"
#include "soc/rtc_cntl_reg.h"
#include <string.h>
#include <WiFi.h>
#include <ESPmDNS.h>
#include <HTTPClient.h>
#include <WiFiClient.h>
#include <WiFiClientSecure.h>
#include <WebServer.h>
#include <Preferences.h>

// ---- DEFAULT WI-FI & SOL SERVER SETTINGS (Also updatable over USB Serial) ----
const char* DEFAULT_SSID    = "${ssid}";
const char* DEFAULT_PASS    = "${password}";
const char* DEFAULT_HOST    = "${host}";
const int   DEFAULT_PORT    = ${port};
const bool  DEFAULT_USE_TLS = ${useTls ? 'true' : 'false'};

// ---- AI-Thinker ESP32-CAM Pin Map ----
#define PWDN_GPIO_NUM     32
#define RESET_GPIO_NUM    -1
#define XCLK_GPIO_NUM      0
#define SIOD_GPIO_NUM     26
#define SIOC_GPIO_NUM     27
#define Y9_GPIO_NUM       35
#define Y8_GPIO_NUM       34
#define Y7_GPIO_NUM       39
#define Y6_GPIO_NUM       36
#define Y5_GPIO_NUM       21
#define Y4_GPIO_NUM       19
#define Y3_GPIO_NUM       18
#define Y2_GPIO_NUM        5
#define VSYNC_GPIO_NUM    25
#define HREF_GPIO_NUM     23
#define PCLK_GPIO_NUM     22
#define STATUS_LED_PIN    33  // Small rear red LED (active LOW)
#define FLASH_LED_PIN      4  // Bright white LED (kept OFF)

Preferences prefs;
WebServer camServer(80);
WiFiClient plainClient;
WiFiClientSecure secureClient;

String cfgSsid;
String cfgPass;
String cfgHost;
int    cfgPort = 3000;
bool   cfgTls  = false;
bool   cameraReady = false;

unsigned long lastFrameSentMs = 0;
const unsigned long FRAME_INTERVAL_MS = 90; // ~11 FPS smooth FPV + AI vision

void loadConfig() {
  prefs.begin("solcam", true);
  cfgSsid = prefs.getString("ssid", DEFAULT_SSID);
  cfgPass = prefs.getString("pass", DEFAULT_PASS);
  cfgHost = prefs.getString("host", DEFAULT_HOST);
  cfgPort = prefs.getInt("port", DEFAULT_PORT);
  cfgTls  = prefs.getBool("tls", DEFAULT_USE_TLS);
  prefs.end();
}

void saveConfig(const String& s, const String& p, const String& h, int pt, bool tls) {
  prefs.begin("solcam", false);
  prefs.putString("ssid", s);
  prefs.putString("pass", p);
  prefs.putString("host", h);
  prefs.putInt("port", pt);
  prefs.putBool("tls", tls);
  prefs.end();
}

void powerCycleSensor() {
#if PWDN_GPIO_NUM >= 0
  pinMode(PWDN_GPIO_NUM, OUTPUT);
  digitalWrite(PWDN_GPIO_NUM, HIGH);
  delay(100);
  digitalWrite(PWDN_GPIO_NUM, LOW);
  delay(100);
#endif
}

esp_err_t tryCameraInit(pixformat_t pixFmt, int xclkHz, framesize_t frameSize, uint8_t fbCount, bool forceDram) {
  camera_config_t config;
  memset(&config, 0, sizeof(config));

  config.ledc_channel = LEDC_CHANNEL_0;
  config.ledc_timer   = LEDC_TIMER_0;
  config.pin_d0       = Y2_GPIO_NUM;
  config.pin_d1       = Y3_GPIO_NUM;
  config.pin_d2       = Y4_GPIO_NUM;
  config.pin_d3       = Y5_GPIO_NUM;
  config.pin_d4       = Y6_GPIO_NUM;
  config.pin_d5       = Y7_GPIO_NUM;
  config.pin_d6       = Y8_GPIO_NUM;
  config.pin_d7       = Y9_GPIO_NUM;
  config.pin_xclk     = XCLK_GPIO_NUM;
  config.pin_pclk     = PCLK_GPIO_NUM;
  config.pin_vsync    = VSYNC_GPIO_NUM;
  config.pin_href     = HREF_GPIO_NUM;
  config.pin_sccb_sda = SIOD_GPIO_NUM;
  config.pin_sccb_scl = SIOC_GPIO_NUM;
  config.pin_pwdn     = PWDN_GPIO_NUM;
  config.pin_reset    = RESET_GPIO_NUM;
  config.xclk_freq_hz = xclkHz;
  config.pixel_format = pixFmt;
  config.frame_size   = frameSize;
  config.jpeg_quality = 14;
  config.fb_count     = fbCount;
  config.grab_mode    = (fbCount > 1) ? CAMERA_GRAB_LATEST : CAMERA_GRAB_WHEN_EMPTY;
  config.fb_location  = (!forceDram && psramFound()) ? CAMERA_FB_IN_PSRAM : CAMERA_FB_IN_DRAM;

  esp_err_t err = esp_camera_init(&config);
  if (err != ESP_OK) {
    esp_camera_deinit();
    delay(80);
    return err;
  }

  sensor_t* s = esp_camera_sensor_get();
  if (s) {
    Serial.printf("[ESP32-CAM] Sensor READY! PID=0x%04x fmt=%d xclk=%dMHz size=%d psram=%d\\n",
                  s->id.PID, (int)pixFmt, xclkHz / 1000000, (int)frameSize, psramFound() ? 1 : 0);
    s->set_brightness(s, 1);
    s->set_saturation(s, 0);
  }
  return ESP_OK;
}

bool initCamera() {
  bool hasPsram = psramFound();
  framesize_t jpgSize = hasPsram ? FRAMESIZE_QVGA : FRAMESIZE_QQVGA;
  uint8_t jpgBufs     = hasPsram ? 2 : 1;

  struct ModeAttempt {
    pixformat_t fmt;
    int xclk;
    framesize_t size;
    uint8_t bufs;
    bool forceDram;
    const char* label;
  };

  ModeAttempt modes[] = {
    { PIXFORMAT_JPEG,      20000000, jpgSize,         jpgBufs, false, "JPEG 20MHz" },
    { PIXFORMAT_JPEG,      10000000, FRAMESIZE_QQVGA, 1,       false, "JPEG 10MHz QQVGA" },
    { PIXFORMAT_RGB565,    10000000, jpgSize,         1,       false, "RGB565 10MHz" },
    { PIXFORMAT_RGB565,    10000000, FRAMESIZE_QQVGA, 1,       true,  "RGB565 10MHz QQVGA DRAM" },
    { PIXFORMAT_YUV422,    10000000, FRAMESIZE_QQVGA, 1,       true,  "YUV422 10MHz QQVGA" },
    { PIXFORMAT_GRAYSCALE, 10000000, FRAMESIZE_QQVGA, 1,       true,  "GRAYSCALE 10MHz QQVGA" }
  };

  const int count = sizeof(modes) / sizeof(modes[0]);
  for (int i = 0; i < count; i++) {
    powerCycleSensor();
    esp_err_t err = tryCameraInit(modes[i].fmt, modes[i].xclk, modes[i].size, modes[i].bufs, modes[i].forceDram);
    if (err == ESP_OK) {
      return true;
    }
    Serial.printf("[ESP32-CAM] Mode '%s' failed: 0x%x\\n", modes[i].label, err);
  }

  Serial.println("[ESP32-CAM] ERROR: No camera mode succeeded. Re-seat the ribbon cable latch and check 5V USB power.");
  return false;
}

bool captureJpegFrame(uint8_t** outBuf, size_t* outLen, camera_fb_t** outFb, bool* mustFree) {
  *outBuf = nullptr;
  *outLen = 0;
  *outFb  = nullptr;
  *mustFree = false;

  camera_fb_t* fb = esp_camera_fb_get();
  if (!fb) return false;

  if (fb->format == PIXFORMAT_JPEG) {
    *outBuf = fb->buf;
    *outLen = fb->len;
    *outFb  = fb;
    *mustFree = false;
    return true;
  }

  // Software-encode RGB565 / YUV422 / GRAYSCALE sensor frames into standard JPEG
  bool ok = frame2jpg(fb, 76, outBuf, outLen);
  esp_camera_fb_return(fb);
  *mustFree = true;
  if (!ok || !*outBuf || *outLen == 0) {
    if (*outBuf) free(*outBuf);
    *outBuf = nullptr;
    return false;
  }
  return true;
}

void releaseCapturedFrame(uint8_t* buf, camera_fb_t* fb, bool mustFree) {
  if (mustFree && buf) {
    free(buf);
  }
  if (fb) {
    esp_camera_fb_return(fb);
  }
}

void connectWifi() {
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);
  WiFi.begin(cfgSsid.c_str(), cfgPass.c_str());
  Serial.printf("[ESP32-CAM] Connecting to Wi-Fi: %s\\n", cfgSsid.c_str());

  int tries = 0;
  while (WiFi.status() != WL_CONNECTED && tries < 40) {
    digitalWrite(STATUS_LED_PIN, tries % 2);
    delay(300);
    Serial.print(".");
    tries++;
  }
  if (WiFi.status() == WL_CONNECTED) {
    digitalWrite(STATUS_LED_PIN, LOW); // Solid ON = Connected
    Serial.printf("\\n[SOL-ESP32-CAM] Wi-Fi Ready! IP: %s\\n", WiFi.localIP().toString().c_str());
    MDNS.begin("sol-esp32-cam");
    IPAddress mdnsIp = MDNS.queryHost("sol-robot", 1000);
    if (mdnsIp != IPAddress(0, 0, 0, 0)) {
      cfgHost = mdnsIp.toString();
      cfgPort = 3000;
      cfgTls = false;
      Serial.printf("[SOL-ESP32-CAM] mDNS auto-discovered laptop: http://%s:3000\\n", cfgHost.c_str());
    }
  } else {
    digitalWrite(STATUS_LED_PIN, HIGH);
    Serial.println("\\n[SOL-ESP32-CAM] Wi-Fi timeout. Send WIFI:ssid|pass|host|port|0 over Serial (115200).");
  }
}

void handleLocalCapture() {
  if (!cameraReady) {
    camServer.send(503, "text/plain", "Camera sensor initializing or not detected");
    return;
  }
  uint8_t* jpgBuf = nullptr;
  size_t jpgLen = 0;
  camera_fb_t* fb = nullptr;
  bool mustFree = false;

  if (!captureJpegFrame(&jpgBuf, &jpgLen, &fb, &mustFree)) {
    camServer.send(503, "text/plain", "Camera capture failed");
    return;
  }
  camServer.sendHeader("Access-Control-Allow-Origin", "*");
  camServer.send_P(200, "image/jpeg", (const char*)jpgBuf, jpgLen);
  releaseCapturedFrame(jpgBuf, fb, mustFree);
}

void handleSerialConfig() {
  if (!Serial.available()) return;
  String line = Serial.readStringUntil('\\n');
  line.trim();
  if (line.startsWith("WIFI:")) {
    // Format: WIFI:ssid|pass|host|port|tls(0/1)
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
      bool tls = p4 > p3 ? (body.substring(p4 + 1).toInt() == 1) : false;
      if (pt <= 0) pt = tls ? 443 : 3000;
      saveConfig(s, pw, h, pt, tls);
      Serial.println("[ESP32-CAM] Saved Wi-Fi config! Rebooting...");
      delay(300);
      ESP.restart();
    }
  } else if (line == "FLASH_ON") {
    digitalWrite(FLASH_LED_PIN, HIGH);
  } else if (line == "FLASH_OFF") {
    digitalWrite(FLASH_LED_PIN, LOW);
  }
}

void pushFrameToSolServer() {
  if (!cameraReady || WiFi.status() != WL_CONNECTED) return;

  uint8_t* jpgBuf = nullptr;
  size_t jpgLen = 0;
  camera_fb_t* fb = nullptr;
  bool mustFree = false;

  if (!captureJpegFrame(&jpgBuf, &jpgLen, &fb, &mustFree)) return;

  HTTPClient http;
  http.setReuse(false);
  http.setTimeout(1800);

  bool includePort = !((cfgTls && cfgPort == 443) || (!cfgTls && cfgPort == 80));
  String portSuffix = includePort ? (":" + String(cfgPort)) : "";
  String url = String(cfgTls ? "https://" : "http://") + cfgHost + portSuffix + "/api/robot/cam-frame";
  bool began = false;
  if (cfgTls) {
    secureClient.setInsecure();
    began = http.begin(secureClient, url);
  } else {
    began = http.begin(plainClient, url);
  }

  static int camFailCount = 0;
  if (began) {
    http.addHeader("Content-Type", "image/jpeg");
    int code = http.POST(jpgBuf, jpgLen);
    if (code == 200) {
      camFailCount = 0;
    } else {
      camFailCount++;
      if (code <= 0) {
        Serial.printf("[ESP32-CAM] Upload failed (%d) -> %s\\n", code, url.c_str());
      }
      if (camFailCount >= 5) {
        camFailCount = 0;
        IPAddress mdnsIp = MDNS.queryHost("sol-robot", 900);
        if (mdnsIp != IPAddress(0, 0, 0, 0)) {
          cfgHost = mdnsIp.toString();
          cfgPort = 3000;
          cfgTls = false;
          Serial.printf("[ESP32-CAM] Auto-switched to mDNS laptop: %s:3000\\n", cfgHost.c_str());
        }
      }
    }
    http.end();
  }

  releaseCapturedFrame(jpgBuf, fb, mustFree);
}

void setup() {
  WRITE_PERI_REG(RTC_CNTL_BROWN_OUT_REG, 0); // Prevent false USB brownout resets
  Serial.begin(115200);
  delay(200);
  Serial.println("\\n[ESP32-CAM] Booting SOL Robot Eyes v2...");

  pinMode(STATUS_LED_PIN, OUTPUT);
  pinMode(FLASH_LED_PIN, OUTPUT);
  digitalWrite(FLASH_LED_PIN, LOW);
  digitalWrite(STATUS_LED_PIN, HIGH);

  loadConfig();
  cameraReady = initCamera();
  connectWifi();

  camServer.on("/", []() {
    camServer.send(200, "text/html",
      "<html><body style='background:#000;color:#fff;font-family:sans-serif;text-align:center'>"
      "<h3>SOL ESP32-CAM ONLINE</h3><img src='/capture' alt='SOL ESP32-CAM Live' style='width:320px;border:1px solid #444'/>"
      "<script>setInterval(()=>{document.querySelector('img').src='/capture?t='+Date.now()},250)</script></body></html>");
  });
  camServer.on("/capture", handleLocalCapture);
  camServer.begin();
}

void loop() {
  handleSerialConfig();
  camServer.handleClient();

  if (!cameraReady) {
    static unsigned long lastCamRetry = 0;
    if (millis() - lastCamRetry > 6000) {
      lastCamRetry = millis();
      Serial.println("[ESP32-CAM] Retrying camera initialization...");
      cameraReady = initCamera();
    }
    return;
  }

  if (WiFi.status() != WL_CONNECTED) {
    static unsigned long lastRetry = 0;
    if (millis() - lastRetry > 6000) {
      lastRetry = millis();
      connectWifi();
    }
    return;
  }

  unsigned long now = millis();
  if (now - lastFrameSentMs >= FRAME_INTERVAL_MS) {
    lastFrameSentMs = now;
    pushFrameToSolServer();
  }
}
`;
}

export function buildEsp32MotorIno(opts: FirmwareConfigOptions = {}): string {
  const ssid = escapeCString(opts.ssid || 'YOUR_WIFI_SSID');
  const password = escapeCString(opts.password || 'YOUR_WIFI_PASSWORD');
  const host = escapeCString(sanitizeHostOption(opts.host) || 'sol-robot.local');
  const altHostRaw = host.startsWith('ais-dev-')
    ? host.replace(/^ais-dev-/, 'ais-pre-')
    : host.startsWith('ais-pre-')
    ? host.replace(/^ais-pre-/, 'ais-dev-')
    : host;
  const altHost = escapeCString(altHostRaw);
  const useTls =
    opts.useTls !== undefined
      ? Boolean(opts.useTls)
      : host.endsWith('.run.app') || host.endsWith('.trycloudflare.com') || host.endsWith('.ngrok-free.app');
  const port = Number.isFinite(opts.port) && Number(opts.port) > 0 ? Math.round(Number(opts.port)) : useTls ? 443 : 3000;

  return `/*
 * ============================================================================
 *  SOL ROBOT CHASSIS — ESP32 DevKit + Gold-P169/L298N + 0.96" OLED (v5.0)
 *  ZERO EXTRA LIBRARIES NEEDED! (Uses built-in WiFi, ESPmDNS, HTTPClient, Wire)
 *
 *  v5.0 UPGRADES:
 *    - ZERO RE-CODING ACROSS LAPTOPS: Auto-discovers sol-robot.local on either
 *      Windows or Linux over mDNS (plus failover to saved/tunnel host).
 *    - SILENT 20 kHz Ultrasonic Motor PWM (fixes 500Hz loud buzz/whine!).
 *    - 70ms Anti-Stall Kickstart + L298N Running Torque Floor (MIN_RUN_PWM=92)
 *      so motors spin smoothly at 20%-30% speed instead of stalling & humming.
 *    - Instant GPIO 14 (IN4 Right Motor) / 25 / 26 / 27 / 4 hardware pulldown
 *      on line 1 of setup() so right motor NEVER spins by itself on boot/unplug.
 *    - Auto Host Sanitizer + Global Speed % Governor + Persistent Laser.
 *    - Dual-Core Non-Blocking Poll (Core 0) + 30FPS Cut-to-Cut OLED (Core 1).
 *
 *  VERIFIED WIRING:
 *    - Gold-P169 / L298N (KEEP ENA & ENB CAPS ON!):
 *        IN1 = GPIO 25 | IN2 = GPIO 26  (Left Motor)
 *        IN3 = GPIO 27 | IN4 = GPIO 14  (Right Motor)
 *    - Laser Diode (+)   : GPIO 4 (GND -> GND)
 *    - On-board Blue LED : GPIO 2
 *    - 0.96" I2C OLED    : SDA = GPIO 21 | SCL = GPIO 22 (VCC -> 3.3V, Addr 0x3C)
 *
 *  ARDUINO IDE SETTINGS:
 *    - Board        : ESP32 Dev Module
 *    - Upload Speed : 115200
 * ============================================================================
 */

#include <WiFi.h>
#include <ESPmDNS.h>
#include <HTTPClient.h>
#include <WiFiClient.h>
#include <WiFiClientSecure.h>
#include <Preferences.h>
#include <Wire.h>
#include <math.h>
#include "driver/gpio.h"
#include "soc/soc.h"
#include "soc/rtc_cntl_reg.h"

#ifndef M_PI
#define M_PI 3.14159265358979323846
#endif

// ---- DEFAULT WI-FI & SOL CLOUD SERVER SETTINGS ----
const char* DEFAULT_SSID    = "${ssid}";
const char* DEFAULT_PASS    = "${password}";
const char* DEFAULT_HOST    = "${host}";
const char* ALT_HOST        = "${altHost}";
const int   DEFAULT_PORT    = ${port};
const bool  DEFAULT_USE_TLS = ${useTls ? 'true' : 'false'};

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

const int PWM_FREQ     = 20000; // 20 kHz Ultrasonic — silent (eliminates 500Hz motor whine/buzz)
const int PWM_RES      = 8;
const int MIN_RUN_PWM  = 92;    // Overcomes L298N ~2V voltage drop so low-speed 20-30% spins instead of buzzing
const int KICK_PWM     = 165;   // Brief 70ms start pulse to break gear static friction on launch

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
int    cfgPort    = 443;
bool   cfgTls     = true;
int    activePort = 3000;
bool   activeTls  = false;
bool   mdnsStarted = false;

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
bool manualLaserHold      = false;
bool lastServerLaserRaw   = false;
int  speedPct             = 30;

// ---- FLUID PWM ACCELERATION, ANTI-STALL KICK & RAGHAV SLOW-MO STATE ----
float curLeftPwm          = 0.0f;
float curRightPwm         = 0.0f;
int   targetLeftPwm       = 0;
int   targetRightPwm      = 0;
bool  leftWasStopped      = true;
bool  rightWasStopped     = true;
unsigned long leftKickUntilMs  = 0;
unsigned long rightKickUntilMs = 0;
bool  fluidSlowMoRamp     = false;
bool  raghavSequenceActive = false;
bool  raghavManualSerial  = false;
unsigned long raghavStartMs     = 0;
unsigned long raghavMoveStartMs = 0;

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
volatile int  polledSpeedPct    = 30;
volatile int  polledUi          = 0;
volatile bool polledLinked      = false;
volatile int  polledHttpCode    = 0;
char          polledEye[24]     = "idle";
char          polledHost[96]    = "";

void forceAllMotorPinsLowImmediate() {
  const int pins[5] = { IN1, IN2, IN3, IN4, LASER_PIN };
  for (int i = 0; i < 5; i++) {
    gpio_num_t g = (gpio_num_t)pins[i];
    gpio_reset_pin(g);
    gpio_set_direction(g, GPIO_MODE_OUTPUT);
    gpio_set_pull_mode(g, GPIO_PULLDOWN_ONLY);
    gpio_set_level(g, 0);
    pinMode(pins[i], OUTPUT);
    digitalWrite(pins[i], LOW);
  }
}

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
  Serial.printf("[OLED] 0.96in 128x64 Cut-to-Cut Eye READY at 0x%02X (SDA=%d SCL=%d)\\n", oledAddr, OLED_SDA, OLED_SCL);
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
  for (int i = 0; str[i] != '\\0'; i++) {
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
    false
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

int computeEffectiveSpinPwm(float absSpd, bool& wasStopped, unsigned long& kickUntilMs, unsigned long now) {
  if (absSpd <= 4.0f) {
    wasStopped = true;
    kickUntilMs = 0;
    return 0;
  }
  if (wasStopped) {
    wasStopped = false;
    kickUntilMs = now + 70UL; // 70ms static-friction break pulse so wheels start quietly without humming
  }
  int mapped = MIN_RUN_PWM + (int)roundf(((absSpd - 4.0f) * (float)(255 - MIN_RUN_PWM)) / 251.0f);
  mapped = constrain(mapped, MIN_RUN_PWM, 255);
  if (kickUntilMs > now && mapped < KICK_PWM) {
    return KICK_PWM;
  }
  return mapped;
}

void setMotorSideRaw(int pinA, int chA, int pinB, int chB, float speedFloat, bool isLeftSide) {
  unsigned long now = millis();
  float absSpd = fabsf(speedFloat);
  int mag = isLeftSide
    ? computeEffectiveSpinPwm(absSpd, leftWasStopped, leftKickUntilMs, now)
    : computeEffectiveSpinPwm(absSpd, rightWasStopped, rightKickUntilMs, now);

  if (mag == 0) {
    writePwm(pinA, chA, 0);
    writePwm(pinB, chB, 0);
  } else if (speedFloat > 4.0f) {
    writePwm(pinA, chA, mag);
    writePwm(pinB, chB, 0);
  } else {
    writePwm(pinA, chA, 0);
    writePwm(pinB, chB, mag);
  }
}

void updateFluidMotorRamp(unsigned long now) {
  if (now - lastMotorRampMs < 20) return;
  lastMotorRampMs = now;

  if (targetLeftPwm == 0) {
    curLeftPwm = 0.0f; // Crisp zero on STOP so motors never linger in low-PWM stall buzz
  } else {
    float diffL = (float)targetLeftPwm - curLeftPwm;
    float stepL = constrain(diffL * 0.30f, -10.0f, 10.0f);
    if (fabsf(diffL) < 2.0f) curLeftPwm = (float)targetLeftPwm;
    else curLeftPwm += stepL;
  }

  if (targetRightPwm == 0) {
    curRightPwm = 0.0f;
  } else {
    float diffR = (float)targetRightPwm - curRightPwm;
    float stepR = constrain(diffR * 0.30f, -10.0f, 10.0f);
    if (fabsf(diffR) < 2.0f) curRightPwm = (float)targetRightPwm;
    else curRightPwm += stepR;
  }

  setMotorSideRaw(IN1, 0, IN2, 1, curLeftPwm, true);
  setMotorSideRaw(IN3, 2, IN4, 3, curRightPwm, false);
}

void applyRobotState(int leftSpeed, int rightSpeed, bool laserOn) {
  targetLeftPwm  = constrain(leftSpeed, -255, 255);
  targetRightPwm = constrain(rightSpeed, -255, 255);
  bool effectiveLaser = laserOn || manualLaserHold;
  digitalWrite(LASER_PIN, effectiveLaser ? HIGH : LOW);
  motorsActive = (abs(targetLeftPwm) > 4 || abs(targetRightPwm) > 4 || fabsf(curLeftPwm) > 4.0f || fabsf(curRightPwm) > 4.0f);
  lastCommandMs = millis();

  if (targetLeftPwm != lastAppLeft || targetRightPwm != lastAppRight || effectiveLaser != lastAppLaser) {
    lastAppLeft = targetLeftPwm;
    lastAppRight = targetRightPwm;
    lastAppLaser = effectiveLaser;
    Serial.printf("[MOTOR] L=%d R=%d LASER=%d RAGHAV=%d SPD=%d%%\\n",
                  targetLeftPwm, targetRightPwm, effectiveLaser ? 1 : 0, raghavSequenceActive ? 1 : 0, speedPct);
  }
}

void startRaghavSlowMo(long phaseOffsetMs = 0, bool manualSerial = false) {
  bool wasActive = raghavSequenceActive;
  raghavSequenceActive = true;
  fluidSlowMoRamp = true;
  raghavManualSerial = manualSerial;
  raghavMoveStartMs = 0;
  long safeOffset = phaseOffsetMs >= 0 ? phaseOffsetMs : 0;
  raghavStartMs = millis() - (unsigned long)safeOffset;
  currentEye = "dance";
  lastCommandMs = millis();
  if (!wasActive) {
    Serial.printf("[RAGHAV] Slow-Mo sequence ACTIVE (20-30%% balance-safe glides, phase=%ldms)\\n", safeOffset);
  }
}

void stopRaghavSlowMo() {
  if (!raghavSequenceActive && !fluidSlowMoRamp) return;
  raghavSequenceActive = false;
  fluidSlowMoRamp = false;
  raghavManualSerial = false;
  raghavMoveStartMs = 0;
  targetLeftPwm = 0;
  targetRightPwm = 0;
  Serial.println("[RAGHAV] Slow-Mo sequence STOPPED.");
}

// Bezubaan (Slowed & Reverbed) pure differential DC motor + OLED choreographer (Zero Servos! 20%-30% balance governed)
void runRaghavSlowMoStep(unsigned long now) {
  if (!raghavSequenceActive) return;

  float sec = fmodf(((float)(now - raghavStartMs)) / 1000.0f, 34.50f);
  if (sec < 0.0f) sec = 0.0f;

  if (sec >= 20.65f && sec < 21.85f) {
    float dropFrac = constrain((sec - 20.65f) / 1.20f, 0.0f, 1.0f);
    raghavMoveStartMs = 0;
    targetLeftPwm  = 0;
    targetRightPwm = 0;
    eyeLookX = 0;
    eyeLookY = (int)roundf(40.0f - dropFrac * 80.0f);
    lastCommandMs = now;
    motorsActive = (fabsf(curLeftPwm) > 4.0f || fabsf(curRightPwm) > 4.0f);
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

  if (baseL == 0 && baseR == 0) {
    raghavMoveStartMs = 0;
    targetLeftPwm = 0;
    targetRightPwm = 0;
  } else {
    if (raghavMoveStartMs == 0) {
      raghavMoveStartMs = now;
    }
    unsigned long moveDur = now - raghavMoveStartMs;
    float ceilFrac = constrain((float)speedPct / 100.0f, 0.15f, 1.0f);
    float startFrac = (speedPct <= 35) ? min(0.20f, ceilFrac) : (ceilFrac * 0.65f);
    float speedFrac = startFrac;
    if (moveDur >= 3000UL) {
      float extra = constrain((float)(moveDur - 3000UL) / 1200.0f, 0.0f, 1.0f);
      speedFrac = startFrac + (ceilFrac - startFrac) * extra;
    }
    float startEnv = (moveDur < 280UL)
      ? (0.45f + 0.55f * ((float)moveDur / 280.0f))
      : (0.85f + 0.15f * waveEnv);
    float finalScale = speedFrac * startEnv;
    targetLeftPwm  = (int)roundf((float)baseL * finalScale);
    targetRightPwm = (int)roundf((float)baseR * finalScale);
  }
  motorsActive = (baseL != 0 || baseR != 0 || fabsf(curLeftPwm) > 4.0f || fabsf(curRightPwm) > 4.0f);
  lastCommandMs = now;
}

int extractJsonInt(const String& json, const char* key, int fallback) {
  String pattern = String("\\"") + key + "\\":";
  int idx = json.indexOf(pattern);
  if (idx < 0) return fallback;
  int start = idx + pattern.length();
  while (start < (int)json.length() && (json[start] == ' ' || json[start] == '\\t')) start++;
  if (start >= (int)json.length()) return fallback;
  if (json.substring(start).startsWith("true")) return 1;
  if (json.substring(start).startsWith("false")) return 0;
  return json.substring(start).toInt();
}

String extractJsonString(const String& json, const char* key, const String& fallback) {
  String pattern = String("\\"") + key + "\\":\\"";
  int idx = json.indexOf(pattern);
  if (idx < 0) return fallback;
  int start = idx + pattern.length();
  int end = json.indexOf('\\"', start);
  if (end <= start) return fallback;
  return json.substring(start, end);
}

String sanitizeHostString(String h) {
  h.trim();
  while (true) {
    if (h.startsWith("https://"))      h = h.substring(8);
    else if (h.startsWith("http://"))  h = h.substring(7);
    else if (h.startsWith("wss://"))   h = h.substring(6);
    else if (h.startsWith("ws://"))    h = h.substring(5);
    else break;
  }
  int slashIdx = h.indexOf('/');
  if (slashIdx >= 0) h = h.substring(0, slashIdx);
  int colonIdx = h.indexOf(':');
  if (colonIdx > 0) h = h.substring(0, colonIdx);
  h.trim();
  return h;
}

void saveConfig(const String& s, const String& p, const String& h, int pt, bool tls, const String& defSig) {
  String cleanH = sanitizeHostString(h);
  prefs.begin("solbot", false);
  prefs.putString("ssid", s);
  prefs.putString("pass", p);
  prefs.putString("host", cleanH);
  prefs.putInt("port", pt);
  prefs.putBool("tls", tls);
  if (defSig.length() > 0) prefs.putString("dsig", defSig);
  prefs.end();
}

void loadConfig() {
  String curDefSig = String(DEFAULT_SSID) + "|" + sanitizeHostString(String(DEFAULT_HOST)) + "|" + String(DEFAULT_PORT) + "|" + String(DEFAULT_USE_TLS ? 1 : 0);
  prefs.begin("solbot", true);
  String prevDefSig = prefs.getString("dsig", "");
  cfgSsid = prefs.getString("ssid", DEFAULT_SSID);
  cfgPass = prefs.getString("pass", DEFAULT_PASS);
  cfgHost = prefs.getString("host", DEFAULT_HOST);
  cfgPort = prefs.getInt("port", DEFAULT_PORT);
  cfgTls  = prefs.getBool("tls", DEFAULT_USE_TLS);
  prefs.end();

  String cleanedHost = sanitizeHostString(cfgHost);
  bool repairedDirtyHost = (cleanedHost != cfgHost) || (cleanedHost.length() == 0);
  if (cleanedHost.length() == 0) {
    cleanedHost = sanitizeHostString(String(DEFAULT_HOST));
  }
  cfgHost = cleanedHost;

  if ((cfgHost.endsWith(".run.app") || cfgHost.endsWith(".trycloudflare.com") || cfgHost.endsWith(".ngrok-free.app")) && !cfgTls) {
    cfgTls = true;
    cfgPort = 443;
    repairedDirtyHost = true;
  }

  if (prevDefSig != curDefSig && String(DEFAULT_SSID) != "YOUR_WIFI_NAME") {
    cfgSsid = DEFAULT_SSID;
    cfgPass = DEFAULT_PASS;
    cfgHost = sanitizeHostString(String(DEFAULT_HOST));
    cfgPort = DEFAULT_PORT;
    cfgTls  = DEFAULT_USE_TLS;
    saveConfig(cfgSsid, cfgPass, cfgHost, cfgPort, cfgTls, curDefSig);
  } else if (repairedDirtyHost) {
    saveConfig(cfgSsid, cfgPass, cfgHost, cfgPort, cfgTls, curDefSig);
  }
  activeHost = cfgHost;
  activePort = cfgPort;
  activeTls  = cfgTls;
  strlcpy(polledHost, activeHost.c_str(), sizeof(polledHost));
}

String buildPollUrlForTarget(const String& hostName, int portNum, bool useTlsFlag) {
  String cleanH = sanitizeHostString(hostName);
  bool includePort = !((useTlsFlag && portNum == 443) || (!useTlsFlag && portNum == 80));
  String portSuffix = includePort ? (":" + String(portNum)) : "";
  return String(useTlsFlag ? "https://" : "http://") + cleanH + portSuffix +
         "/api/hardware/esp32-poll?ip=" + WiFi.localIP().toString() +
         "&rssi=" + String(WiFi.RSSI());
}

bool tryResolveSolMdns(String& outIp) {
  if (WiFi.status() != WL_CONNECTED) return false;
  if (!mdnsStarted) {
    mdnsStarted = MDNS.begin("sol-esp32");
  }
  if (!mdnsStarted) return false;
  IPAddress found = MDNS.queryHost("sol-robot", 950);
  if (found != IPAddress(0, 0, 0, 0)) {
    outIp = found.toString();
    return true;
  }
  return false;
}

void connectWifiSync(int maxTries = 22) {
  WiFi.disconnect(true, true);
  delay(80);
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);
  WiFi.begin(cfgSsid.c_str(), cfgPass.c_str());
  Serial.printf("[SOL-ESP32] Connecting 2.4GHz Wi-Fi: %s\\n", cfgSsid.c_str());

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
    Serial.printf("\\n[SOL-ESP32] Wi-Fi OK! ESP32 IP: %s\\n", WiFi.localIP().toString().c_str());
    String mdnsIp;
    if (tryResolveSolMdns(mdnsIp)) {
      activeHost = mdnsIp;
      activePort = 3000;
      activeTls  = false;
      Serial.printf("[SOL-ESP32] mDNS auto-discovered laptop: http://%s:3000\\n", activeHost.c_str());
    }
    Serial.printf("[SOL-ESP32] Primary SOL URL: %s\\n", buildPollUrlForTarget(activeHost, activePort, activeTls).c_str());
  } else {
    Serial.printf("\\n[SOL-ESP32] Wi-Fi connecting in background (status=%d)...\\n", (int)WiFi.status());
  }
}

bool probeAltHost(const String& candidateHost, int portNum, bool useTlsFlag, String& outEye, int& outUi, int& outRaghav) {
  String url = buildPollUrlForTarget(candidateHost, portNum, useTlsFlag);
  probeHttp.setReuse(false);
  probeHttp.setConnectTimeout(2500);
  probeHttp.setTimeout(3000);

  bool began = false;
  if (useTlsFlag) {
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

void networkPollTask(void* param) {
  (void)param;
  unsigned long lastWifiAttemptMs = 0;
  unsigned long lastAltProbeMs = 0;
  unsigned long lastFailLogMs = 0;
  int consecFails = 0;

  pollHttp.setReuse(true);
  pollHttp.setConnectTimeout(3000);
  pollHttp.setTimeout(3500);

  for (;;) {
    if (WiFi.status() != WL_CONNECTED) {
      mdnsStarted = false;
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

    String url = buildPollUrlForTarget(activeHost, activePort, activeTls);
    bool began = false;
    if (activeTls) {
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
      int spdPct = constrain(extractJsonInt(body, "speedPct", 30), 15, 100);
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
      polledSpeedPct = spdPct;
      polledUi = uiActive;
      strlcpy(polledEye, eyeStr.c_str(), sizeof(polledEye));
      strlcpy(polledHost, activeHost.c_str(), sizeof(polledHost));
      polledHttpCode = 200;
      polledLinked = true;
      polledSeq++;
      portEXIT_CRITICAL(&stateMux);

      String cleanAlt = sanitizeHostString(String(ALT_HOST));
      String cleanDef = sanitizeHostString(String(DEFAULT_HOST));
      bool cloudDualCandidate = activeTls && (activeHost.startsWith("ais-dev-") || activeHost.startsWith("ais-pre-")) && cleanAlt != cleanDef;
      bool idleAndNoUi = (uiActive == 0 && eyeStr == "idle" && raghavFlag == 0 && abs(left) <= 4 && abs(right) <= 4);
      if (cloudDualCandidate && idleAndNoUi && (millis() - lastAltProbeMs >= 2600)) {
        lastAltProbeMs = millis();
        String otherHost = (activeHost == cleanDef) ? cleanAlt : cleanDef;
        String altEye;
        int altUi = 0;
        int altRaghav = 0;
        if (probeAltHost(otherHost, activePort, activeTls, altEye, altUi, altRaghav)) {
          if (altUi == 1 || altEye != "idle" || altRaghav == 1) {
            pollHttp.end();
            activeHost = otherHost;
            Serial.printf("[SOL-ESP32] Switched to active SOL URL: %s\\n", activeHost.c_str());
          }
        }
      }

      vTaskDelay(pdMS_TO_TICKS(85));
    } else {
      pollHttp.end();
      secureClient.stop();
      plainClient.stop();
      consecFails++;
      portENTER_CRITICAL(&stateMux);
      polledLinked = false;
      polledHttpCode = code;
      portEXIT_CRITICAL(&stateMux);

      if (millis() - lastFailLogMs > 5000) {
        lastFailLogMs = millis();
        Serial.printf("[SOL-ESP32] Poll retry (HTTP=%d) URL=%s\\n", code, url.c_str());
      }

      // Zero-Reconfig Failover: automatically scan mDNS sol-robot.local (Windows or Linux laptop!), then saved host / ALT_HOST
      if (consecFails >= 2) {
        consecFails = 0;
        String mdnsIp;
        if (tryResolveSolMdns(mdnsIp) && mdnsIp != activeHost) {
          activeHost = mdnsIp;
          activePort = 3000;
          activeTls  = false;
          Serial.printf("[SOL-ESP32] Auto-switched via mDNS -> http://%s:3000\\n", activeHost.c_str());
        } else {
          String cleanAlt = sanitizeHostString(String(ALT_HOST));
          String cleanDef = sanitizeHostString(String(DEFAULT_HOST));
          if (activeHost != cleanDef && cleanDef.length() > 0) {
            activeHost = cleanDef;
            activePort = cfgPort;
            activeTls  = cfgTls;
          } else if (cleanAlt != cleanDef && cleanAlt.length() > 0) {
            activeHost = cleanAlt;
            activePort = cfgPort;
            activeTls  = cfgTls;
          }
        }
      }

      vTaskDelay(pdMS_TO_TICKS(450));
    }
  }
}

void syncPolledStateOnMainCore() {
  uint32_t seqSnap;
  int left, right, raghavFlag, phaseMs, lookX, lookY, spdPct, code;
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
  spdPct = polledSpeedPct;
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
    speedPct = constrain(spdPct, 15, 100);

    if (laser != lastServerLaserRaw) {
      lastServerLaserRaw = laser;
      manualLaserHold = false;
    }

    if (!serverLinked) {
      serverLinked = true;
      Serial.printf("[SOL-ESP32] LINKED TO SOL SERVER (%s)! Motors + 0.96in OLED Live.\\n", polledHost);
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
      digitalWrite(LASER_PIN, (laser || manualLaserHold) ? HIGH : LOW);
      lastCommandMs = millis();
    } else {
      if (raghavSequenceActive && !raghavManualSerial && millis() >= serialOverrideUntil) {
        stopRaghavSlowMo();
      }
      if (millis() >= serialOverrideUntil) {
        eyeLookX = lookX;
        eyeLookY = lookY;
      }

      bool serverHasActive = (abs(left) > 4 || abs(right) > 4 || laser);
      if (serverHasActive || (millis() >= serialOverrideUntil && !raghavManualSerial)) {
        applyRobotState(left, right, laser);
      }
    }
  }
}

void handleSerialCommands() {
  if (!Serial.available()) return;
  String line = Serial.readStringUntil('\\n');
  line.trim();
  if (line.length() == 0) return;

  if (line.startsWith("M:") || line.startsWith("m:")) {
    int left = 0, right = 0, laser = 0, pan = 90, tilt = 90;
    int parsed = sscanf(line.c_str() + 2, "%d,%d,%d,%d,%d", &left, &right, &laser, &pan, &tilt);
    if (parsed >= 3) {
      stopRaghavSlowMo();
      if (abs(left) > 4 || abs(right) > 4 || laser == 1) {
        serialOverrideUntil = millis() + 4500;
      } else {
        serialOverrideUntil = 0;
      }
      applyRobotState(left, right, laser == 1);
    }
  } else if (line == "LASER:1" || line == "LASER_ON") {
    manualLaserHold = true;
    digitalWrite(LASER_PIN, HIGH);
    lastAppLaser = true;
    Serial.println("[LASER] ON (GPIO 4 = HIGH)");
  } else if (line == "LASER:0" || line == "LASER_OFF") {
    manualLaserHold = false;
    digitalWrite(LASER_PIN, LOW);
    lastAppLaser = false;
    Serial.println("[LASER] OFF (GPIO 4 = LOW)");
  } else if (line.startsWith("SPEED:")) {
    speedPct = constrain(line.substring(6).toInt(), 15, 100);
    Serial.printf("[SPEED] Global Speed set to %d%%\\n", speedPct);
  } else if (line == "RAGHAV" || line == "DANCE_RAGHAV" || line.startsWith("RAGHAV:")) {
    long offset = 0;
    if (line.startsWith("RAGHAV:")) {
      offset = line.substring(7).toInt();
    }
    serialOverrideUntil = millis() + 36000;
    startRaghavSlowMo(offset, true);
  } else if (line == "STOP_DANCE" || line == "STOP" || line == "stop") {
    serialOverrideUntil = 0;
    manualLaserHold = false;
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
    const char* anims[] = { "idle", "dance", "meditate", "alert", "rps_rock", "tictactoe", "control", "win", "confused" };
    for (int i = 0; i < 9; i++) {
      currentEye = anims[i];
      for (int f = 0; f < 22; f++) {
        renderOledEye(millis());
        delay(33);
      }
    }
    currentEye = "idle";
  } else if (line == "TEST" || line == "test") {
    int testPwm = constrain((int)roundf(180.0f * (float)speedPct / 100.0f), 36, 220);
    Serial.printf("[TEST] Gentle %d%% Forward (PWM=%d) + Laser ON for 2.0s...\\n", speedPct, testPwm);
    serialOverrideUntil = millis() + 2400;
    applyRobotState(testPwm, testPwm, true);
    unsigned long t0 = millis();
    while (millis() - t0 < 2000) {
      updateFluidMotorRamp(millis());
      delay(15);
    }
    serialOverrideUntil = 0;
    applyRobotState(0, 0, false);
    curLeftPwm = 0.0f;
    curRightPwm = 0.0f;
    setMotorSideRaw(IN1, 0, IN2, 1, 0.0f, true);
    setMotorSideRaw(IN3, 2, IN4, 3, 0.0f, true);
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
      String h = sanitizeHostString(body.substring(p2 + 1, p3));
      int pt = p4 > p3 ? body.substring(p3 + 1, p4).toInt() : body.substring(p3 + 1).toInt();
      bool tls = p4 > p3 ? (body.substring(p4 + 1).toInt() == 1) : true;
      if (pt <= 0) pt = tls ? 443 : 3000;
      String curDefSig = String(DEFAULT_SSID) + "|" + sanitizeHostString(String(DEFAULT_HOST)) + "|" + String(DEFAULT_PORT) + "|" + String(DEFAULT_USE_TLS ? 1 : 0);
      saveConfig(s, pw, h, pt, tls, curDefSig);
      Serial.printf("[SOL-ESP32] Saved Wi-Fi=%s Host=%s:%d TLS=%d! Rebooting...\\n", s.c_str(), h.c_str(), pt, tls ? 1 : 0);
      delay(300);
      ESP.restart();
    }
  } else if (line == "STATUS" || line == "status") {
    Serial.printf("[SOL-ESP32] v4.6 (20kHz) WiFi=%d IP=%s Linked=%d HTTP=%d Host=%s:%d TLS=%d OLED=%d Eye=%s L=%d R=%d Spd=%d%% Laser=%d Raghav=%d\\n",
                  (int)WiFi.status(), WiFi.localIP().toString().c_str(),
                  serverLinked ? 1 : 0, lastHttpCode, activeHost.c_str(), cfgPort, cfgTls ? 1 : 0,
                  oledReady ? 1 : 0, currentEye.c_str(),
                  targetLeftPwm, targetRightPwm, speedPct, digitalRead(LASER_PIN) == HIGH ? 1 : 0, raghavSequenceActive ? 1 : 0);
  }
}

void setup() {
  forceAllMotorPinsLowImmediate();
  WRITE_PERI_REG(RTC_CNTL_BROWN_OUT_REG, 0);

  Serial.begin(115200);
  Serial.setTimeout(50);
  delay(150);
  Serial.println("\\n[SOL-ESP32] Booting v4.6 (Silent 20kHz PWM + Anti-Stall Kickstart + GPIO14 Lock + Cut-to-Cut OLED)...");

  pinMode(LASER_PIN, OUTPUT);
  digitalWrite(LASER_PIN, LOW);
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

  writePwm(IN1, 0, 0);
  writePwm(IN2, 1, 0);
  writePwm(IN3, 2, 0);
  writePwm(IN4, 3, 0);
  curLeftPwm = 0.0f;
  curRightPwm = 0.0f;
  targetLeftPwm = 0;
  targetRightPwm = 0;

  initOled();
  applyRobotState(0, 0, false);
  renderOledEye(millis());
  loadConfig();
  connectWifiSync(22);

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

  if (now - lastOledMs >= 33) {
    lastOledMs = now;
    renderOledEye(now);
  }

  if (WiFi.status() != WL_CONNECTED) {
    digitalWrite(LED_PIN, (now / 220) % 2);
  } else {
    digitalWrite(LED_PIN, serverLinked ? HIGH : ((now / 450) % 2));
  }

  if (motorsActive && !raghavSequenceActive && now >= serialOverrideUntil && (now - lastCommandMs > 1800)) {
    applyRobotState(0, 0, digitalRead(LASER_PIN) == HIGH);
  }
}
`;
}

export function buildWindowsFlashBat(): string {
  return `@echo off
setlocal enabledelayedexpansion
title SOL ESP32 & ESP32-CAM 1-Click Firmware Flasher
color 0F

echo ============================================================================
echo   SOL ROBOT — WINDOWS 1-CLICK ESP32 COMPILER (.bin) & FLASHER
echo ============================================================================
echo.

set "WORK_DIR=%~dp0"
set "CLI_DIR=%LOCALAPPDATA%\\sol-arduino-cli"
set "CLI_EXE=%CLI_DIR%\\arduino-cli.exe"

if not exist "%CLI_DIR%" mkdir "%CLI_DIR%"

if not exist "%CLI_EXE%" (
    echo [1/4] Downloading official Arduino CLI for Windows...
    powershell -Command "Invoke-WebRequest -Uri 'https://downloads.arduino.cc/arduino-cli/arduino-cli_latest_Windows_64bit.zip' -OutFile '%CLI_DIR%\\cli.zip'"
    powershell -Command "Expand-Archive -Path '%CLI_DIR%\\cli.zip' -DestinationPath '%CLI_DIR%' -Force"
    del "%CLI_DIR%\\cli.zip"
)

echo [2/4] Preparing ESP32 board core (zero extra libraries required!)...
netsh advfirewall firewall add rule name="SOL Robot Port 3000" dir=in action=allow protocol=TCP localport=3000 >nul 2>&1
"%CLI_EXE%" config init --overwrite >nul 2>&1
"%CLI_EXE%" config set board_manager.additional_urls https://espressif.github.io/arduino-esp32/package_esp32_index.json
"%CLI_EXE%" core update-index
"%CLI_EXE%" core install esp32:esp32

echo.
echo [3/4] Scanning connected USB COM ports...
"%CLI_EXE%" board list
echo.
set /p COM_PORT="Enter COM Port (example: COM3 or COM5): "

echo.
echo Which board are you flashing right now?
echo   [1] ESP32-CAM (with ESP32-CAM-MB USB board) - sol_esp32_cam.ino
echo   [2] ESP32 DevKit Motor Controller (L298N)   - sol_robot_esp32.ino
echo.
set /p BOARD_CHOICE="Enter 1 or 2: "

if "%BOARD_CHOICE%"=="1" (
    set "SKETCH_DIR=%WORK_DIR%sol_esp32_cam"
    set "SKETCH_FILE=%WORK_DIR%sol_esp32_cam.ino"
    set "FQBN=esp32:esp32:esp32cam:PartitionScheme=huge_app"
    set "BIN_OUT=%WORK_DIR%flash_bin_cam"
    echo.
    echo TIP: If upload sticks at "Connecting...", hold IO0 on ESP32-CAM-MB, tap RST, then release IO0!
) else (
    set "SKETCH_DIR=%WORK_DIR%sol_robot_esp32"
    set "SKETCH_FILE=%WORK_DIR%sol_robot_esp32.ino"
    set "FQBN=esp32:esp32:esp32"
    set "BIN_OUT=%WORK_DIR%flash_bin_motor"
)

if exist "%WORK_DIR%hardware\\sol_esp32_cam\\sol_esp32_cam.ino" if "%BOARD_CHOICE%"=="1" if not exist "%SKETCH_FILE%" (
    set "SKETCH_DIR=%WORK_DIR%hardware\\sol_esp32_cam"
)
if exist "%WORK_DIR%hardware\\sol_robot_esp32\\sol_robot_esp32.ino" if "%BOARD_CHOICE%"=="2" if not exist "%SKETCH_FILE%" (
    set "SKETCH_DIR=%WORK_DIR%hardware\\sol_robot_esp32"
)

if not exist "%SKETCH_DIR%" mkdir "%SKETCH_DIR%"
if exist "%SKETCH_FILE%" copy /Y "%SKETCH_FILE%" "%SKETCH_DIR%\\" >nul
if not exist "%BIN_OUT%" mkdir "%BIN_OUT%"

echo.
echo [4/4] Compiling firmware binary (.bin) and flashing %COM_PORT%...
"%CLI_EXE%" compile --fqbn %FQBN% --output-dir "%BIN_OUT%" "%SKETCH_DIR%"
if errorlevel 1 (
    echo.
    echo ERROR: Compilation failed! Check errors above.
    pause
    exit /b 1
)

echo.
echo Compiled .bin saved inside: %BIN_OUT%
echo Uploading to %COM_PORT%...
"%CLI_EXE%" upload -p %COM_PORT% --fqbn %FQBN% --input-dir "%BIN_OUT%"
if errorlevel 1 (
    echo.
    echo ERROR: Upload failed! Make sure Serial Monitor is closed and check COM port.
    echo If using ESP32-CAM-MB: hold IO0 button, tap RST, and run again!
    pause
    exit /b 1
)

echo.
echo ============================================================================
echo   SUCCESS! Firmware flashed to %COM_PORT%!
echo   Unplug & plug back USB (or press RST) and check SOL Server Console.
echo ============================================================================
pause
`;
}
