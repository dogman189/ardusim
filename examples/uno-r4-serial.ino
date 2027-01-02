// Uno R4 Minima (Renesas RA4M1) Serial example (SCI9 over QEMU stdio).
// Serial is wired to the UART path (build uses -DNO_USB), not USB-CDC.
// Run:
//   ardusim run examples/uno-r4-serial.ino --chip uno-r4
void setup() {
  Serial.begin(9600);
}

void loop() {
  static uint32_t last = 0;
  if (millis() - last >= 1000) {
    last = millis();
    Serial.print("millis=");
    Serial.println(millis());
  }
}
