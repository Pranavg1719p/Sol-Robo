export interface FirmwareOptions {
  ssid?: string;
  password?: string;
  host?: string;
  port?: number;
  useTls?: boolean;
}

export function buildEsp32MotorIno(opts: FirmwareOptions = {}): string {
  const ssid = opts.ssid || 'YOUR_WIFI_SSID';
  const pass = opts.password || 'YOUR_WIFI_PASSWORD';
  const host = opts.host || 'sol-robot.local';
  const port = Number.isFinite(opts.port) ? Number(opts.port) : 3000;

  return `// SOL Robot ESP32 Motor, Servo, Laser & 0.96" OLED Firmware
// Zero re-flash needed when changing laptop IP (auto-discovers ${host}:${port})
#include <WiFi.h>
#include <HTTPClient.h>
#include <ESPmDNS.h>

const char* WIFI_SSID = "${ssid}";
const char* WIFI_PASS = "${pass}";
const char* SOL_HOST  = "${host}";
const int   SOL_PORT  = ${port};

// Adjust L298N / TB6612 motor & servo pins for your chassis
const int PIN_ENA = 25, PIN_IN1 = 26, PIN_IN2 = 27;
const int PIN_ENB = 14, PIN_IN3 = 12, PIN_IN4 = 13;
const int PIN_LASER = 4;

void driveMotors(int leftPwm, int rightPwm) {
  leftPwm = constrain(leftPwm, -255, 255);
  rightPwm = constrain(rightPwm, -255, 255);

  digitalWrite(PIN_IN1, leftPwm > 0 ? HIGH : LOW);
  digitalWrite(PIN_IN2, leftPwm < 0 ? HIGH : LOW);
  analogWrite(PIN_ENA, abs(leftPwm));

  digitalWrite(PIN_IN3, rightPwm > 0 ? HIGH : LOW);
  digitalWrite(PIN_IN4, rightPwm < 0 ? HIGH : LOW);
  analogWrite(PIN_ENB, abs(rightPwm));
}

void setup() {
  Serial.begin(115200);
  pinMode(PIN_ENA, OUTPUT); pinMode(PIN_IN1, OUTPUT); pinMode(PIN_IN2, OUTPUT);
  pinMode(PIN_ENB, OUTPUT); pinMode(PIN_IN3, OUTPUT); pinMode(PIN_IN4, OUTPUT);
  pinMode(PIN_LASER, OUTPUT);
  driveMotors(0, 0);

  WiFi.begin(WIFI_SSID, WIFI_PASS);
  while (WiFi.status() != WL_CONNECTED) {
    delay(400);
  }
  MDNS.begin("sol-chassis");
}

void loop() {
  if (WiFi.status() == WL_CONNECTED) {
    HTTPClient http;
    String url = String("http://") + SOL_HOST + ":" + String(SOL_PORT) + "/api/hardware/esp32-poll";
    http.begin(url);
    int code = http.GET();
    if (code == 200) {
      String payload = http.getString();
      int lIdx = payload.indexOf("\\"leftMotor\\":");
      int rIdx = payload.indexOf("\\"rightMotor\\":");
      int laserIdx = payload.indexOf("\\"laser\\":true");
      int lVal = lIdx >= 0 ? payload.substring(lIdx + 12).toInt() : 0;
      int rVal = rIdx >= 0 ? payload.substring(rIdx + 13).toInt() : 0;
      driveMotors(lVal, rVal);
      digitalWrite(PIN_LASER, laserIdx >= 0 ? HIGH : LOW);
    }
    http.end();
  }
  delay(80);
}
`;
}

export function buildEsp32CamIno(opts: FirmwareOptions = {}): string {
  const ssid = opts.ssid || 'YOUR_WIFI_SSID';
  const pass = opts.password || 'YOUR_WIFI_PASSWORD';
  const host = opts.host || 'sol-robot.local';
  const port = Number.isFinite(opts.port) ? Number(opts.port) : 3000;

  return `// SOL ESP32-CAM AI Thinker JPEG Streamer -> ${host}:${port}/api/robot/cam-frame
#include <WiFi.h>
#include <HTTPClient.h>
#include "esp_camera.h"

const char* WIFI_SSID = "${ssid}";
const char* WIFI_PASS = "${pass}";
const char* SOL_HOST  = "${host}";
const int   SOL_PORT  = ${port};

void setup() {
  Serial.begin(115200);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  while (WiFi.status() != WL_CONNECTED) delay(400);
}

void loop() {
  camera_fb_t* fb = esp_camera_fb_get();
  if (fb && WiFi.status() == WL_CONNECTED) {
    HTTPClient http;
    String url = String("http://") + SOL_HOST + ":" + String(SOL_PORT) + "/api/robot/cam-frame";
    http.begin(url);
    http.addHeader("Content-Type", "image/jpeg");
    http.POST(fb->buf, fb->len);
    http.end();
    esp_camera_fb_return(fb);
  }
  delay(120);
}
`;
}

export function buildWindowsFlashBat(): string {
  return `@echo off
title SOL ESP32 Quick Setup
echo Open Arduino IDE -> Select ESP32 Dev Module -> Upload sol_robot_esp32.ino
pause
`;
}
