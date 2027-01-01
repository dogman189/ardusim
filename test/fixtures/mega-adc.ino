void setup() {
  Serial.begin(9600);
  Serial.print("a0:");  Serial.println(analogRead(A0));
  Serial.print("a10:"); Serial.println(analogRead(A10));
}

void loop() {}
