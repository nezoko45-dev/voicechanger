import { mkdir, cp } from "node:fs/promises";
import { resolve } from "node:path";
const publicDir = resolve("public");
await mkdir(publicDir, { recursive: true });
await cp(resolve("coi-serviceworker.js"), resolve(publicDir, "coi-serviceworker.js"));
console.log("Copied COOP/COEP service worker asset.");
