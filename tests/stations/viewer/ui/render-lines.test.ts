import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { Box, Text } from "ink";
import { renderLines } from "./render-lines.ts";

const h = React.createElement;

test("the test renderer returns the given number of lines, each filled to the width", () => {
  const lines = renderLines(
    h(Box, { flexDirection: "column" }, h(Text, null, "one"), h(Text, null, "\u001b[1mtwo\u001b[0m")),
    6,
    3,
  );
  assert.equal(lines.length, 3);
  assert.equal(lines[0], "one   ");
  assert.match(lines[1], /two/);
  assert.equal(lines[2], "      ");
});
