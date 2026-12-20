import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function text(path) {
  return readFileSync(join(root, path), "utf8");
}

function exists(path) {
  return existsSync(join(root, path));
}

const manifest = JSON.parse(text("manifest.webmanifest"));
assert.equal(manifest.id, "./");
assert.equal(manifest.start_url, "./");
assert.equal(manifest.scope, "./");
assert.equal(manifest.display, "standalone");
assert.ok(manifest.display_override.includes("standalone"));
for (const icon of manifest.icons) {
  assert.ok(exists(icon.src), `missing icon: ${icon.src}`);
}

const html = text("index.html");
assert.match(html, /rel="manifest" href="\.\/manifest\.webmanifest"/);
assert.match(html, /navigator\.serviceWorker\.register\("\.\/sw\.js"\)/);
// Per BL-011 / openclaw precedent: pattern-only, no hardcoded number — the
// html<->sw lockstep check below catches actual version drift.
for (const asset of ["startup.js", "audio.js", "music-session-adapter.js", "scenery.js", "sketch.js"]) {
  assert.match(
    html,
    new RegExp(`${asset.replace(/\./g, "\\.")}\\?v=stack-\\d+`),
    `missing html asset marker: ${asset}?v=stack-N`
  );
}
assert.match(html, /data-share-link/);
assert.match(html, /Hazama FM/);
assert.match(html, /OpenClaw/);

const sw = text("sw.js");
assert.match(sw, /const CACHE_PREFIX = "namima-pwa"/);
// Per BL-011 / openclaw precedent: pattern-only, no hardcoded number — the
// flexible drift check below catches actual version-cache drift.
assert.match(sw, /const VERSION = `\$\{CACHE_PREFIX\}-v\d+`/);
for (const asset of ["startup.js", "audio.js", "music-session-adapter.js", "scenery.js", "sketch.js"]) {
  assert.match(
    sw,
    new RegExp(`"${asset.replace(/\./g, "\\.")}\\?v=stack-\\d+"`),
    `missing sw precache asset: ${asset}?v=stack-N`
  );
}

const precacheBlock = sw.match(/const PRECACHE_URLS = \[([\s\S]*?)\];/);
assert.ok(precacheBlock, "missing PRECACHE_URLS");
for (const [, url] of precacheBlock[1].matchAll(/"([^"]+)"/g)) {
  if (url === "./") continue;
  assert.ok(exists(url.split("?")[0]), `missing precache target: ${url}`);
}

// sw.js carries two cache identifiers that must move in lockstep (see
// AGENTS.md "Cache buster discipline"): the VERSION suffix (namima-pwa-vN)
// and the asset cache-buster query (?v=stack-M). If bumped separately they
// drift and serve stale assets, so assert N === M loudly here.
const versionMatch = sw.match(/const VERSION = `\$\{CACHE_PREFIX\}-v(\d+)`/);
assert.ok(versionMatch, "missing VERSION declaration in sw.js");
const versionNumber = Number(versionMatch[1]);
const bustNumbers = new Set(
  [...sw.matchAll(/\?v=stack-(\d+)/g)].map(([, n]) => Number(n))
);
assert.ok(bustNumbers.size > 0, "missing ?v=stack-N cache-buster in sw.js");
assert.equal(
  bustNumbers.size,
  1,
  `inconsistent ?v=stack-N values in sw.js: ${[...bustNumbers].join(", ")}`
);
const bustNumber = [...bustNumbers][0];
assert.equal(
  versionNumber,
  bustNumber,
  `sw.js cache identifiers drifted: VERSION is namima-pwa-v${versionNumber} ` +
    `but assets use ?v=stack-${bustNumber} — bump both to the same number`
);

// index.html must carry the same ?v=stack-N as sw.js, or the precache and the
// page load different copies of the same asset.
const htmlBustNumbers = new Set(
  [...html.matchAll(/\?v=stack-(\d+)/g)].map(([, n]) => Number(n))
);
assert.equal(
  htmlBustNumbers.size,
  1,
  `inconsistent ?v=stack-N values in index.html: ${[...htmlBustNumbers].join(", ")}`
);
assert.equal(
  [...htmlBustNumbers][0],
  bustNumber,
  `index.html and sw.js cache busters drifted: html ?v=stack-${[...htmlBustNumbers][0]} ` +
    `vs sw ?v=stack-${bustNumber} — bump both to the same number`
);

const audio = text("audio.js");
const sketch = text("sketch.js");
assert.match(audio, /panic/);
assert.match(audio, /releaseVoices/);
assert.match(sketch, /quietForPageLifecycle/);
assert.match(sketch, /visibilitychange/);
assert.match(sketch, /pagehide/);
assert.match(sketch, /freeze/);

// Model an update on the shared Pages origin, then reopen from a scene
// bookmark without the network. Never accept an older asset by pathname.
const scope = "https://quietbriony.github.io/namima/";
const scripts = [...html.matchAll(/<script crossorigin="anonymous" src="(https:[^"]+)"/g)].map(match => match[1]);
assert.equal(scripts.length, 2);
assert.match(html, /id="sceneNote" href="https:\/\/music-stack\.pages\.dev\/lyric-lab\.html\?listen=water#listen-notes"/);
const hooks = {}, stores = new Map();
let unavailable = "", takesOver = 0;
const key = input => new URL(input.url || input,scope).href;
const caches = {
  keys: async () => [...stores.keys()],
  delete: async name => stores.delete(name),
  async open(name) {
    if (!stores.has(name)) stores.set(name,new Map());
    const data = stores.get(name);
    return {
      add: async request => {
        if (unavailable && key(request).includes(unavailable)) throw Error("missing " + unavailable);
        data.set(key(request),new Response(key(request)));
      },
      put: async (req,res) => data.set(key(req),res),
      match: async (req,opts) => {
        const k = key(req);
        return data.get(k) || (opts?.ignoreSearch ? [...data].find(([u]) => u.split("?")[0] === k.split("?")[0])?.[1] : undefined);
      }
    };
  }
};
vm.runInNewContext(sw,{
  self:{registration:{scope},location:new URL(scope),clients:{claim(){}},skipWaiting(){ takesOver++; },addEventListener(name,fn){hooks[name]=fn;}},
  caches,Request,Response,AbortController,URL,setTimeout,clearTimeout,console,
  fetch:async () => { throw Error("offline"); }
});
function dispatch(type,request) {
  let response;
  hooks[type]({request,waitUntil(p){response=p;},respondWith(p){response=p;}});
  return response;
}
const previous = (await caches.open("namima-pwa-v0-runtime"));
await previous.put(scripts[0],new Response("first visit"));
await caches.open("another-app-cache");
unavailable = "audio.js";
await assert.rejects(dispatch("install"), /missing audio/);
assert.equal(takesOver,0);
unavailable = scripts[0];
await dispatch("install");
await dispatch("activate");
assert.equal(takesOver,1);
assert(!stores.has("namima-pwa-v0-runtime") && stores.has("another-app-cache"));
const offline = (url,mode="cors") => dispatch("fetch",{url:key(url),method:"GET",headers:new Headers(),mode});
assert.equal(await (await offline(scripts[0])).text(),"first visit");
assert.equal(await (await offline(scripts[1])).text(),scripts[1]);
assert.equal(await (await offline("?scene=garden_morning&view=orbit","navigate")).text(),scope+"index.html");
assert.ok((await offline("audio.js?v=stack-"+versionNumber)).ok);
await assert.rejects(offline("audio.js?v=stack-0"),/offline/);
assert.equal(offline(scripts[1]+"?foo"),undefined);
assert.equal(offline("https://quietbriony.github.io/chill/"),undefined);
console.log("Namima PWA: static contract, safe upgrade and offline scene, audio and visuals passed");
