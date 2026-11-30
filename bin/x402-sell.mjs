#!/usr/bin/env node
// Task 10: the sell command surface lives in src/sell/cli.js; this file binds
// the process to it and turns the returned number into the exit status.
import { runSellCli } from "../src/sell/cli.js";

process.exitCode = await runSellCli(process.argv.slice(2));