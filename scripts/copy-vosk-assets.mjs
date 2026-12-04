import { cp, mkdir } from "node:fs/promises";
import { resolve } from "node:path";

const publicDir = resolve("public");
await mkdir(publicDir, { recursive: true });

const source = resolve("node_modules/vosk-browser/dist");
const destination = resolve(publicDir, "vosk");
await mkdir(destination, { recursive: true });
await cp(source, destination, { recursive: true });

await cp(
  resolve("coi-serviceworker.js"),
  resolve(publicDir, "coi-serviceworker.js")
);

console.log("Copied Vosk browser runtime and COOP/COEP service worker assets.");
