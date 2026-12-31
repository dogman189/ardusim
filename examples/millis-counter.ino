// millis-counter.ino — keystone example: proves Timer0-driven millis() on the
// hand-assembled ATmega328P. Prints millis() once per simulated second.
void setup() {
  Serial.begin(9600);
}

void loop() {
  static uint32_t last = 0;
  if (millis() - last >= 1000) {
    last = millis();
    Serial.println(millis());
  }
}
