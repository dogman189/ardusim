volatile int count = 0;

void setup() {
  Serial.begin(9600);
  pinMode(2, INPUT_PULLUP);
  attachInterrupt(digitalPinToInterrupt(2), onFall, FALLING);
}

void loop() {
  static int last = -1;
  if (count != last) {
    last = count;
    Serial.print("count:");
    Serial.println(count);
  }
}

void onFall() {
  count++;
}
