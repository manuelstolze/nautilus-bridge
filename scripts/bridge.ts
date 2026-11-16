#!/usr/bin/env node

import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { main } from "../src/stations/helm/helm.ts";

export * from "../src/stations/helm/helm.ts";

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  void main().then((code) => {
    process.exitCode = code;
  });
}
