// Type a note into a running sketch; EEPROM remembers it on the next run.
// Each line you type replaces the saved note, and the note file is written
// when the run ends gracefully (Ctrl-C or --duration). Try it:
//   node dist/cli.js run examples/eeprom-remember.ino          # type a line, then Ctrl-C
//   node dist/cli.js run examples/eeprom-remember.ino          # the note comes back
//   node dist/cli.js run examples/eeprom-remember.ino --fresh-eeprom   # blank slate
#include <EEPROM.h>

const int MAGIC_ADDR = 0; // 0xa5 marks "a note is stored"
const int LEN_ADDR = 1;   // note length in bytes
const int DATA_ADDR = 2;  // note bytes start here
const int MAX_NOTE = 250; // generous cap; a longer line is truncated

char note[MAX_NOTE];
int noteLen = 0;

void setup() {
  Serial.begin(9600);
  if (EEPROM.read(MAGIC_ADDR) == 0xa5) {
    int len = EEPROM.read(LEN_ADDR);
    Serial.print("Remembered from last run: ");
    for (int i = 0; i < len; i++) Serial.print((char)EEPROM.read(DATA_ADDR + i));
    Serial.println();
  } else {
    Serial.println("Nothing saved yet.");
  }
  Serial.println("Type a line and hit Enter to save it. Ctrl-C exits (saving).");
}

void loop() {
  while (Serial.available() > 0) {
    char c = Serial.read();
    if (c == '\r') continue; // cooked terminals map CR to LF; pipes may carry both
    if (c != '\n') {
      if (noteLen < MAX_NOTE) note[noteLen++] = c;
      continue;
    }
    if (noteLen == 0) continue; // empty line: nothing to save
    for (int i = 0; i < noteLen; i++) EEPROM.update(DATA_ADDR + i, note[i]);
    EEPROM.update(LEN_ADDR, (uint8_t)noteLen);
    EEPROM.update(MAGIC_ADDR, 0xa5); // magic last: it commits the note
    Serial.print("Saved: ");
    for (int i = 0; i < noteLen; i++) Serial.print(note[i]);
    Serial.println();
    noteLen = 0; // ready for the next line
  }
}