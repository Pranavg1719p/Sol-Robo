/*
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
#include <HTTPClient.h>
#include <WiFiClient.h>
#include <WiFiClientSecure.h>
#include <WebServer.h>
#include <Preferences.h>

// ---- DEFAULT WI-FI & SOL SERVER SETTINGS (Also updatable over USB Serial) ----
const char* DEFAULT_SSID    = "YOUR_WIFI_NAME";
const char* DEFAULT_PASS    = "YOUR_WIFI_PASSWORD";
const char* DEFAULT_HOST    = "192.168.1.7";
const int   DEFAULT_PORT    = 3000;
const bool  DEFAULT_USE_TLS = false;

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
    Serial.printf("[ESP32-CAM] Sensor READY! PID=0x%04x fmt=%d xclk=%dMHz size=%d psram=%d\n",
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
    Serial.printf("[ESP32-CAM] Mode '%s' failed: 0x%x\n", modes[i].label, err);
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
  Serial.printf("[ESP32-CAM] Connecting to Wi-Fi: %s\n", cfgSsid.c_str());

  int tries = 0;
  while (WiFi.status() != WL_CONNECTED && tries < 40) {
    digitalWrite(STATUS_LED_PIN, tries % 2);
    delay(300);
    Serial.print(".");
    tries++;
  }
  if (WiFi.status() == WL_CONNECTED) {
    digitalWrite(STATUS_LED_PIN, LOW); // Solid ON = Connected
    Serial.printf("\n[ESP32-CAM] Wi-Fi Ready! IP: %s\n", WiFi.localIP().toString().c_str());
  } else {
    digitalWrite(STATUS_LED_PIN, HIGH);
    Serial.println("\n[ESP32-CAM] Wi-Fi timeout. Send WIFI:ssid|pass|host|port|0 over Serial (115200).");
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
  String line = Serial.readStringUntil('\n');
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

  if (began) {
    http.addHeader("Content-Type", "image/jpeg");
    int code = http.POST(jpgBuf, jpgLen);
    if (code <= 0) {
      Serial.printf("[ESP32-CAM] Upload failed (%d) -> %s\n", code, url.c_str());
    }
    http.end();
  }

  releaseCapturedFrame(jpgBuf, fb, mustFree);
}

void setup() {
  WRITE_PERI_REG(RTC_CNTL_BROWN_OUT_REG, 0); // Prevent false USB brownout resets
  Serial.begin(115200);
  delay(200);
  Serial.println("\n[ESP32-CAM] Booting SOL Robot Eyes v2...");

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
      "<h3>SOL ESP32-CAM ONLINE</h3><img src='/capture' style='width:320px;border:1px solid #444'/>"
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
