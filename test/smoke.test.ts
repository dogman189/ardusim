import { test } from "node:test";
import assert from "node:assert/strict";
import { version } from "../dist/version.js";

test("version is a string", () => {
  assert.equal(typeof version, "string");
  assert.ok(version.length > 0);
});
