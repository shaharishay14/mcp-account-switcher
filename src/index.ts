#!/usr/bin/env node
import { main } from "./cli.js";
import { safeMessage } from "./redact.js";

main(process.argv.slice(2)).catch((err: unknown) => {
  console.error(safeMessage(err));
  process.exit(1);
});
