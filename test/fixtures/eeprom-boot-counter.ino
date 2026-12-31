// Counts boots: each run increments EEPROM address 0 and prints the count.
// A blank EEPROM (all 0xff) reads back as 0, so the first run prints
// "boot 1" and every later run increments — state that survives restarts.
#include <EEPROM.h>

void setup() {
  Serial.begin(9600);
  uint8_t count = EEPROM.read(0);
  if (count == 0xFF) count = 0;
  count++;
  EEPROM.update(0, count);
  Serial.print("boot ");
  Serial.println(count);
}

void loop() {}
