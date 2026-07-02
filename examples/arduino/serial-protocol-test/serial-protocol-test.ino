/*
  Serial Protocol Test Firmware

  Purpose:
  - Safe bench-test firmware for the Stream Interaction Engine serial connector.
  - Responds to HELLO, PING, CMD, and RESET using the JSON-lines protocol.
  - Does not activate real hardware by default.

  Safety:
  - Keep actuators, pumps, relays, and water devices disconnected for first tests.
  - This sketch only logs and acknowledges commands unless you extend it yourself.
*/

String lineBuffer = "";

void setup() {
  Serial.begin(115200);
  while (!Serial && millis() < 3000) {
    delay(10);
  }
}

void loop() {
  while (Serial.available() > 0) {
    char c = static_cast<char>(Serial.read());
    if (c == '\r') {
      continue;
    }
    if (c == '\n') {
      if (lineBuffer.length() > 0) {
        handleLine(lineBuffer);
        lineBuffer = "";
      }
      continue;
    }
    lineBuffer += c;
  }
}

void handleLine(const String& line) {
  String type = jsonString(line, "\"type\":\"");
  int protocolVersion = jsonInt(line, "\"protocolVersion\":", 1);

  if (type == "HELLO") {
    sendReady(protocolVersion);
    return;
  }

  if (type == "PING") {
    String pingId = jsonString(line, "\"pingId\":\"");
    sendPong(protocolVersion, pingId);
    return;
  }

  if (type == "RESET") {
    String commandId = jsonString(line, "\"commandId\":\"");
    enterSafeState();
    sendAck(protocolVersion, commandId);
    return;
  }

  if (type == "CMD") {
    String commandId = jsonString(line, "\"commandId\":\"");
    sendAck(protocolVersion, commandId);
    return;
  }

  sendError(protocolVersion, jsonString(line, "\"commandId\":\""), "unknown_message_type");
}

void enterSafeState() {
  // Intentionally blank for the test sketch.
  // Add pin resets here only after bench validation.
}

void sendReady(int protocolVersion) {
  Serial.print("{\"type\":\"READY\",\"protocolVersion\":");
  Serial.print(protocolVersion);
  Serial.print(",\"deviceId\":\"arduino-test\",\"supportedCommands\":[\"RESET\",\"PING\",\"CMD\"],\"sentAt\":\"");
  Serial.print(millis());
  Serial.println("\"}");
}

void sendPong(int protocolVersion, const String& pingId) {
  Serial.print("{\"type\":\"PONG\",\"protocolVersion\":");
  Serial.print(protocolVersion);
  Serial.print(",\"pingId\":\"");
  Serial.print(pingId);
  Serial.print("\",\"deviceId\":\"arduino-test\",\"sentAt\":\"");
  Serial.print(millis());
  Serial.println("\"}");
}

void sendAck(int protocolVersion, const String& commandId) {
  Serial.print("{\"type\":\"ACK\",\"protocolVersion\":");
  Serial.print(protocolVersion);
  Serial.print(",\"commandId\":\"");
  Serial.print(commandId);
  Serial.print("\",\"deviceId\":\"arduino-test\",\"sentAt\":\"");
  Serial.print(millis());
  Serial.println("\"}");
}

void sendError(int protocolVersion, const String& commandId, const String& reason) {
  Serial.print("{\"type\":\"ERR\",\"protocolVersion\":");
  Serial.print(protocolVersion);
  Serial.print(",\"commandId\":\"");
  Serial.print(commandId);
  Serial.print("\",\"reason\":\"");
  Serial.print(reason);
  Serial.print("\",\"deviceId\":\"arduino-test\",\"sentAt\":\"");
  Serial.print(millis());
  Serial.println("\"}");
}

String jsonString(const String& source, const String& key) {
  int start = source.indexOf(key);
  if (start < 0) {
    return "";
  }
  start += key.length();
  int end = source.indexOf('"', start);
  if (end < 0) {
    return "";
  }
  return source.substring(start, end);
}

int jsonInt(const String& source, const String& key, int fallbackValue) {
  int start = source.indexOf(key);
  if (start < 0) {
    return fallbackValue;
  }
  start += key.length();
  int end = start;
  while (end < source.length() && isDigit(source[end])) {
    end += 1;
  }
  if (end == start) {
    return fallbackValue;
  }
  return source.substring(start, end).toInt();
}
