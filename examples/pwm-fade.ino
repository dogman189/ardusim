void setup() {
  Serial.begin(9600);
}

void loop() {
  for (int duty = 0; duty <= 250; duty += 5) {
    analogWrite(9, duty);
    Serial.println(duty);
    delay(20);
  }
}
