import { readFileSync, writeFileSync } from "node:fs";

const manifestPath = "io.github.nalhin.t3code-streamdeck.sdPlugin/manifest.json";
const { version } = JSON.parse(readFileSync("package.json", "utf8"));
const manifest = readFileSync(manifestPath, "utf8");
writeFileSync(manifestPath, manifest.replace(/"Version": "[\d.]+"/, `"Version": "${version}.0"`));
