#!/usr/bin/env node
// Task 9: the command surface lives in src/buy/cli.js; this file only binds the
// process to it and lets the returned number become the exit status. An agent
// branches on that number, so nothing else here may write one.
import { runCli } from "../src/buy/cli.js";

process.exitCode = await runCli(process.argv.slice(2));
