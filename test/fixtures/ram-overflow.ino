volatile char big[3000];

void setup() {
  Serial.begin(9600);
  big[0] = 1;
}

void loop() {
  Serial.println((int)big[0]);
  delay(1000);
}
