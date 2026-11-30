#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
if (process.argv[2] === "docs") {
  const { runDocs } = await import("../lib/docs/main.mjs");
  await runDocs(process.argv.slice(3), { name: "galley docs" });
} else {
  await import("../lib/main.mjs");
}
