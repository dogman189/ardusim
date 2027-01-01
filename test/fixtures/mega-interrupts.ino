// Two INT paths: pin 2  -> INT4 (PE4, EICRB 0x6A)
//                pin 21 -> INT0 (PD0, EICRA 0x69)
const uint8_t PIN_A = 2;
const uint8_t PIN_B = 21;

volatile uint32_t countA = 0;
volatile uint32_t countB = 0;

void onA() { countA++; }
void onB() { countB++; }

void setup() {
  Serial.begin(9600);
  pinMode(PIN_A, INPUT);
  pinMode(PIN_B, INPUT);
  attachInterrupt(digitalPinToInterrupt(PIN_A), onA, FALLING);
  attachInterrupt(digitalPinToInterrupt(PIN_B), onB, FALLING);
}

void loop() {
  static uint32_t lastA = 0, lastB = 0;
  if (countA != lastA) { lastA = countA; Serial.print("A:"); Serial.println(countA); }
  if (countB != lastB) { lastB = countB; Serial.print("B:"); Serial.println(countB); }
  delay(10);
}
