/*
 * ============================================================================
 *  SOL ROBOT CHASSIS — ESP32 DevKit + Red L298N (gold-P169) + Laser (v3)
 *  ZERO EXTRA LIBRARIES NEEDED! (Uses built-in ESP32 WiFi + HTTPClient)
 *
 *  IMPORTANT WI-FI NOTE: ESP32 ONLY CONNECTS TO 2.4 GHz WI-FI!
 *    - iPhone Hotspot  : Enable "Maximize Compatibility"
 *    - Android/Laptop  : Set Hotspot Band to "2.4 GHz" (NOT 5 GHz!)
 *
 *  BLUE LED (GPIO 2) STATUS:
 *    - Fast Blinking : Connecting to Wi-Fi
 *    - Slow Blinking : Wi-Fi OK, waiting for SOL Server
 *    - SOLID ON      : Connected & Live with SOL Server!
 *
 *  ARDUINO IDE SETTINGS:
 *    - Delete/replace EVERYTHING in a fresh sketch (File -> New Sketch)
 *    - Board        : ESP32 Dev Module
 *    - Upload Speed : 115200
 * ============================================================================
 */

#include <WiFi.h>
#include <HTTPClient.h>
#include <WiFiClient.h>
#include <WiFiClientSecure.h>
#include <Preferences.h>

// ---- DEFAULT WI-FI & SOL SERVER SETTINGS (Also updatable over USB Serial) ----
const char* DEFAULT_SSID    = "YOUR_WIFI_NAME";
const char* DEFAULT_PASS    = "YOUR_WIFI_PASSWORD";
const char* DEFAULT_HOST    = "192.168.1.7";
const int   DEFAULT_PORT    = 3000;
const bool  DEFAULT_USE_TLS = false;

// ---- EXACT PINOUT FOR GOLD-P169 / RED L298N MOTOR DRIVER + LASER DIODE ----
const int ENA = 14; // Left motor PWM speed
const int IN1 = 27;
const int IN2 = 26;

const int ENB = 32; // Right motor PWM speed
const int IN3 = 25;
const int IN4 = 33;

const int LASER_PIN = 4;  // Red Laser Diode (+) pin
const int LED_PIN   = 2;  // On-board blue status LED

const int PWM_FREQ = 1000;
const int PWM_RES  = 8; // 0..255

Preferences prefs;
WiFiClient plainClient;
WiFiClientSecure secureClient;
HTTPClient pollHttp;

String cfgSsid;
String cfgPass;
String cfgHost;
int    cfgPort = 3000;
bool   cfgTls  = false;

unsigned long lastCommandMs = 0;
unsigned long lastPollMs    = 0;
unsigned long lastLogMs     = 0;
bool motorsActive   = false;
bool serverLinked   = false;
int  lastHttpCode   = 0;
int  lastAppLeft    = 9999;
int  lastAppRight   = 9999;
bool lastAppLaser   = false;

void writePwm(int pin, int ch, int value) {
  int val = constrain(value, 0, 255);
#if defined(ESP_ARDUINO_VERSION) && ESP_ARDUINO_VERSION >= ESP_ARDUINO_VERSION_VAL(3, 0, 0)
  ledcWrite(pin, val);
#else
  ledcWrite(ch, val);
#endif
}

void setMotorSide(int pinA, int pinB, int pwmPin, int pwmCh, int speed) {
  int mag = constrain(abs(speed), 0, 255);
  if (speed > 18) {
    digitalWrite(pinA, HIGH);
    digitalWrite(pinB, LOW);
  } else if (speed < -18) {
    digitalWrite(pinA, LOW);
    digitalWrite(pinB, HIGH);
  } else {
    digitalWrite(pinA, LOW);
    digitalWrite(pinB, LOW);
    mag = 0;
  }
  writePwm(pwmPin, pwmCh, mag);
}

void applyRobotState(int leftSpeed, int rightSpeed, bool laserOn) {
  setMotorSide(IN1, IN2, ENA, 0, leftSpeed);
  setMotorSide(IN3, IN4, ENB, 1, rightSpeed);
  digitalWrite(LASER_PIN, laserOn ? HIGH : LOW);
  motorsActive = (abs(leftSpeed) > 18 || abs(rightSpeed) > 18);
  lastCommandMs = millis();

  if (leftSpeed != lastAppLeft || rightSpeed != lastAppRight || laserOn != lastAppLaser) {
    lastAppLeft = leftSpeed;
    lastAppRight = rightSpeed;
    lastAppLaser = laserOn;
    Serial.printf("[MOTOR] L=%d R=%d LASER=%d\n", leftSpeed, rightSpeed, laserOn ? 1 : 0);
  }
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

  // If sketch defaults were edited & re-flashed, apply them cleanly over stale NVS!
  if (prevDefSig != curDefSig && String(DEFAULT_SSID) != "YOUR_WIFI_NAME") {
    cfgSsid = DEFAULT_SSID;
    cfgPass = DEFAULT_PASS;
    cfgHost = DEFAULT_HOST;
    cfgPort = DEFAULT_PORT;
    cfgTls  = DEFAULT_USE_TLS;
    saveConfig(cfgSsid, cfgPass, cfgHost, cfgPort, cfgTls, curDefSig);
  }
}

String buildPollUrl() {
  bool includePort = !((cfgTls && cfgPort == 443) || (!cfgTls && cfgPort == 80));
  String portSuffix = includePort ? (":" + String(cfgPort)) : "";
  return String(cfgTls ? "https://" : "http://") + cfgHost + portSuffix +
         "/api/hardware/esp32-poll?ip=" + WiFi.localIP().toString() +
         "&rssi=" + String(WiFi.RSSI());
}

void scan24GhzHint() {
  Serial.println("[SOL-ESP32] Scanning visible 2.4 GHz Wi-Fi networks nearby...");
  int n = WiFi.scanNetworks();
  if (n <= 0) {
    Serial.println("[SOL-ESP32] No 2.4 GHz networks found! Make sure Hotspot is set to 2.4 GHz (NOT 5 GHz).");
    return;
  }
  bool matched = false;
  for (int i = 0; i < n && i < 10; i++) {
    String found = WiFi.SSID(i);
    if (found == cfgSsid) matched = true;
    Serial.printf("   - %s (%d dBm)\n", found.c_str(), WiFi.RSSI(i));
  }
  if (!matched) {
    Serial.printf("[SOL-ESP32] WARNING: '%s' NOT found on 2.4 GHz! Enable 2.4 GHz / Maximize Compatibility on hotspot.\n", cfgSsid.c_str());
  } else {
    Serial.printf("[SOL-ESP32] Found '%s' — double check the Wi-Fi PASSWORD!\n", cfgSsid.c_str());
  }
}

void connectWifi() {
  WiFi.disconnect(true, true);
  delay(120);
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);
  WiFi.begin(cfgSsid.c_str(), cfgPass.c_str());
  Serial.printf("[SOL-ESP32] Connecting 2.4GHz Wi-Fi: %s\n", cfgSsid.c_str());

  int tries = 0;
  while (WiFi.status() != WL_CONNECTED && tries < 28) {
    digitalWrite(LED_PIN, tries % 2);
    delay(300);
    Serial.print(".");
    tries++;
  }
  digitalWrite(LED_PIN, LOW);

  if (WiFi.status() == WL_CONNECTED) {
    Serial.printf("\n[SOL-ESP32] Wi-Fi OK! ESP32 IP: %s\n", WiFi.localIP().toString().c_str());
    Serial.printf("[SOL-ESP32] Target SOL Server: %s\n", buildPollUrl().c_str());
  } else {
    Serial.printf("\n[SOL-ESP32] Wi-Fi timeout (status=%d).\n", (int)WiFi.status());
    scan24GhzHint();
  }
}

void pollSolServer() {
  if (WiFi.status() != WL_CONNECTED) return;

  String url = buildPollUrl();
  bool began = false;
  pollHttp.setReuse(false);
  pollHttp.setTimeout(1200);

  if (cfgTls) {
    secureClient.setInsecure();
    began = pollHttp.begin(secureClient, url);
  } else {
    began = pollHttp.begin(plainClient, url);
  }

  if (!began) {
    serverLinked = false;
    lastHttpCode = -100;
    return;
  }

  int code = pollHttp.GET();
  lastHttpCode = code;

  if (code == 200) {
    String body = pollHttp.getString();
    pollHttp.end();

    int left  = extractJsonInt(body, "left", 0);
    int right = extractJsonInt(body, "right", 0);
    bool laser = extractJsonInt(body, "laser", 0) == 1;
    applyRobotState(left, right, laser);

    if (!serverLinked) {
      serverLinked = true;
      Serial.println("[SOL-ESP32] LINKED TO SOL SERVER! Ready for Motor & Laser control.");
    }
    digitalWrite(LED_PIN, HIGH); // SOLID BLUE LED = Connected!
  } else {
    pollHttp.end();
    serverLinked = false;
    digitalWrite(LED_PIN, (millis() / 450) % 2); // Slow blink = waiting on server
    if (millis() - lastLogMs > 5000) {
      lastLogMs = millis();
      Serial.printf("[SOL-ESP32] Server unreachable (HTTP=%d) URL=%s\n", code, url.c_str());
    }
  }
}

void handleSerialCommands() {
  if (!Serial.available()) return;
  String line = Serial.readStringUntil('\n');
  line.trim();
  if (line.startsWith("M:")) {
    int left = 0, right = 0, laser = 0, pan = 90, tilt = 90;
    if (sscanf(line.c_str() + 2, "%d,%d,%d,%d,%d", &left, &right, &laser, &pan, &tilt) >= 3) {
      applyRobotState(left, right, laser == 1);
    }
  } else if (line == "TEST") {
    Serial.println("[TEST] Spinning Forward + Laser ON for 1.2s...");
    applyRobotState(200, 200, true);
    delay(1200);
    applyRobotState(0, 0, false);
    Serial.println("[TEST] Done.");
  } else if (line.startsWith("WIFI:")) {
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
      String curDefSig = String(DEFAULT_SSID) + "|" + DEFAULT_HOST + "|" + String(DEFAULT_PORT) + "|" + String(DEFAULT_USE_TLS ? 1 : 0);
      saveConfig(s, pw, h, pt, tls, curDefSig);
      Serial.println("[SOL-ESP32] Wi-Fi config saved! Rebooting...");
      delay(300);
      ESP.restart();
    }
  } else if (line == "STATUS") {
    Serial.printf("[SOL-ESP32] WiFi=%d IP=%s Linked=%d HTTP=%d Host=%s:%d TLS=%d\n",
                  (int)WiFi.status(), WiFi.localIP().toString().c_str(),
                  serverLinked ? 1 : 0, lastHttpCode, cfgHost.c_str(), cfgPort, cfgTls ? 1 : 0);
  }
}

void setup() {
  Serial.begin(115200);
  delay(200);
  Serial.println("\n[SOL-ESP32] Booting Motor Controller v3 (Zero-Lib)...");

  pinMode(IN1, OUTPUT);
  pinMode(IN2, OUTPUT);
  pinMode(IN3, OUTPUT);
  pinMode(IN4, OUTPUT);
  pinMode(LASER_PIN, OUTPUT);
  pinMode(LED_PIN, OUTPUT);
  digitalWrite(LED_PIN, LOW);

#if defined(ESP_ARDUINO_VERSION) && ESP_ARDUINO_VERSION >= ESP_ARDUINO_VERSION_VAL(3, 0, 0)
  ledcAttach(ENA, PWM_FREQ, PWM_RES);
  ledcAttach(ENB, PWM_FREQ, PWM_RES);
#else
  ledcSetup(0, PWM_FREQ, PWM_RES);
  ledcAttachPin(ENA, 0);
  ledcSetup(1, PWM_FREQ, PWM_RES);
  ledcAttachPin(ENB, 1);
#endif

  applyRobotState(0, 0, false);
  loadConfig();
  connectWifi();
}

void loop() {
  handleSerialCommands();

  if (WiFi.status() != WL_CONNECTED) {
    serverLinked = false;
    digitalWrite(LED_PIN, (millis() / 220) % 2); // Fast blink = no Wi-Fi
    static unsigned long lastWifiRetry = 0;
    if (millis() - lastWifiRetry > 10000) {
      lastWifiRetry = millis();
      connectWifi();
    }
    return;
  }

  unsigned long now = millis();
  if (now - lastPollMs >= 95) { // ~10Hz rock-solid HTTP poll without saturating hotspot NAT
    lastPollMs = now;
    pollSolServer();
  }

  // Failsafe: Stop DC motors if no command within 1.8s while running
  if (motorsActive && (millis() - lastCommandMs > 1800)) {
    applyRobotState(0, 0, digitalRead(LASER_PIN) == HIGH);
  }
}
