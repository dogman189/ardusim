// Uno R4 Minima (Renesas RA4M1) blink example.
// Run:
//   ardusim run examples/uno-r4-blink.ino --chip uno-r4 --pins 13
void setup() {
  pinMode(LED_BUILTIN, OUTPUT);
}

void loop() {
  digitalWrite(LED_BUILTIN, HIGH);
  delay(1000);
  digitalWrite(LED_BUILTIN, LOW);
  delay(1000);
}
