#include <EEPROM.h>

void setup() {
  Serial.begin(9600);
  EEPROM.update(4000, 0xA5);
  Serial.print("eeprom:");
  Serial.println(EEPROM.read(4000));
}

void loop() {}
