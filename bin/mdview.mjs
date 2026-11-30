#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
// mdview is galley's docs view, under the name it had before it joined galley. Agents, skills and shells still run it.
import { runDocs } from "../lib/docs/main.mjs";

await runDocs(process.argv.slice(2));
