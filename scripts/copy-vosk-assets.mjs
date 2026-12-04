import { cp, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
const source = resolve("node_modules/vosk-browser/dist");
const destination = resolve("public/vosk");
await mkdir(destination, { recursive: true });
await cp(source, destination, { recursive: true });
console.log("Copied Vosk browser runtime assets.");
