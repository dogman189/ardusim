// Echo every byte received on Serial back out — type at the terminal and
// hit Enter to see the round trip:
//   ardusim run examples/serial-echo.ino
void setup() {
  Serial.begin(9600);
}

void loop() {
  while (Serial.available() > 0) {
    char c = Serial.read();
    if (c == '\r') {
      continue; // cooked terminals map CR to LF; pipes may carry both
    }
    if (c == '\n') {
      Serial.println();
    } else {
      Serial.write(c);
    }
  }
}
