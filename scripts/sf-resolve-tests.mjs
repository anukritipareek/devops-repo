#!/usr/bin/env node
/**
 * Detect changed Apex from an SGD delta, resolve test classes from apex-test-mapping.yml/json,
 * and emit GitHub Actions outputs:
 *   - has_delta
 *   - test_level
 *   - tests
 *   - apex_components
 *   - manifest_path
 *   - pre_destructive_path
 *   - post_destructive_path
 *
 * Rules:
 *   - If changed Apex exists and mapping is missing for any changed component -> FAIL.
 *   - If no changed Apex -> NoTestRun (ALL environments).
 */

import fs from "node:fs";
import path from "node:path";
import process from "node:process";

function usageAndExit(code = 2) {
  console.error(
    [
      "Usage: sf-resolve-tests.mjs --app-repo-dir <path> --delta-dir <path> --source-dir force-app",
      "                         [--mapping-file <path>] --manifest-path <path>",
      "                         [--pre-destructive-path <path>] [--post-destructive-path <path>]",
    ].join("\n")
  );
  process.exit(code);
}

function getArg(name) {
  const idx = process.argv.indexOf(name);
  if (idx === -1) return "";
  return process.argv[idx + 1] ?? "";
}

function fileExists(p) {
  try {
    return !!p && fs.existsSync(p) && fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function dirExists(p) {
  try {
    return !!p && fs.existsSync(p) && fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function normalizeCsv(list) {
  return Array.from(new Set(list.filter(Boolean))).sort().join(",");
}

function writeGhOutput(key, value) {
  const outFile = process.env.GITHUB_OUTPUT;
  if (!outFile) return;
  fs.appendFileSync(outFile, `${key}=${value}\n`);
}

function logList(title, items) {
  console.log(title);
  if (!items.length) {
    console.log(" - <none>");
    return;
  }
  for (const it of items) console.log(` - ${it}`);
}

// Very small YAML parser for the supported mapping formats (avoid extra deps).
// Supported YAML styles:
// 1) Flat mapping:
//    MyClass:
//      - MyClassTest
// 2) Nested:
//    classes:
//      MyClass: [MyClassTest]
//    triggers:
//      MyTrigger:
//        - MyTriggerTest
function parseSimpleYaml(yamlText) {
  const lines = yamlText
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.replace(/\t/g, "  "));

  const root = {};
  let currentTopKey = null; // e.g. "classes" or "triggers"
  let currentKey = null; // component name under currentTopKey or root

  function ensureObj(target, key) {
    if (!Object.prototype.hasOwnProperty.call(target, key) || typeof target[key] !== "object") {
      target[key] = {};
    }
    return target[key];
  }

  for (let raw of lines) {
    const line = raw.replace(/#.*/, ""); // strip comments
    if (!line.trim()) continue;

    const indent = line.match(/^ */)?.[0]?.length ?? 0;
    const trimmed = line.trim();

    // key: [a, b]
    const inlineArr = trimmed.match(/^([^:]+):\s*\[(.*)\]\s*$/);
    if (inlineArr && indent >= 0) {
      const key = inlineArr[1].trim();
      const arr = inlineArr[2]
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);

      if (indent === 0) {
        // Might be "classes:" or actual component
        if (key === "classes" || key === "triggers") {
          currentTopKey = key;
          currentKey = null;
        } else {
          root[key] = arr;
          currentTopKey = null;
          currentKey = null;
        }
      } else if (indent === 2 && (currentTopKey === "classes" || currentTopKey === "triggers")) {
        ensureObj(root, currentTopKey)[key] = arr;
        currentKey = key;
      }
      continue;
    }

    // key:
    const keyOnly = trimmed.match(/^([^:]+):\s*$/);
    if (keyOnly) {
      const key = keyOnly[1].trim();
      if (indent === 0) {
        if (key === "classes" || key === "triggers") {
          currentTopKey = key;
          currentKey = null;
          ensureObj(root, key);
        } else {
          currentTopKey = null;
          currentKey = key;
          root[key] = [];
        }
      } else if (indent === 2 && (currentTopKey === "classes" || currentTopKey === "triggers")) {
        currentKey = key;
        ensureObj(root, currentTopKey)[key] = [];
      }
      continue;
    }

    // - item
    const listItem = trimmed.match(/^- (.+)\s*$/);
    if (listItem) {
      const item = listItem[1].trim().replace(/^["']|["']$/g, "");
      if (currentTopKey && currentKey) {
        root[currentTopKey][currentKey].push(item);
      } else if (currentKey) {
        root[currentKey].push(item);
      }
      continue;
    }
  }

  return root;
}

function loadMapping(appRepoDir, explicitMappingFile) {
  const candidates = [];
  if (explicitMappingFile && explicitMappingFile.trim()) {
    candidates.push(path.isAbsolute(explicitMappingFile) ? explicitMappingFile : path.join(appRepoDir, explicitMappingFile));
  } else {
    candidates.push(path.join(appRepoDir, "apex-test-mapping.yml"));
    candidates.push(path.join(appRepoDir, "apex-test-mapping.yaml"));
    candidates.push(path.join(appRepoDir, "apex-test-mapping.json"));
  }

  const found = candidates.find(fileExists);
  if (!found) {
    return { file: "", mapping: null };
  }

  const text = fs.readFileSync(found, "utf8");
  if (found.endsWith(".json")) {
    return { file: found, mapping: JSON.parse(text) };
  }
  return { file: found, mapping: parseSimpleYaml(text) };
}

function getMappingBucket(mapping) {
  // Accept either:
  //  - flat: { ComponentName: [Test1, Test2] }
  //  - nested: { classes: {...}, triggers: {...} }
  const classes = mapping?.classes && typeof mapping.classes === "object" ? mapping.classes : null;
  const triggers = mapping?.triggers && typeof mapping.triggers === "object" ? mapping.triggers : null;

  const flat = mapping && typeof mapping === "object" ? mapping : null;
  return { flat, classes, triggers };
}

function resolveTestsForComponent(name, kind, buckets) {
  // kind: "class" | "trigger"
  // Prefer nested buckets if present.
  if (kind === "class" && buckets.classes && Array.isArray(buckets.classes[name])) return buckets.classes[name];
  if (kind === "trigger" && buckets.triggers && Array.isArray(buckets.triggers[name])) return buckets.triggers[name];
  if (buckets.flat && Array.isArray(buckets.flat[name])) return buckets.flat[name];
  return null;
}

const appRepoDir = getArg("--app-repo-dir");
const deltaDir = getArg("--delta-dir");
const sourceDir = getArg("--source-dir") || "force-app";
const mappingFileArg = getArg("--mapping-file");
const manifestPath = getArg("--manifest-path");
const preDestructivePath = getArg("--pre-destructive-path");
const postDestructivePath = getArg("--post-destructive-path");

if (!appRepoDir || !deltaDir || !manifestPath) usageAndExit();
if (!dirExists(appRepoDir)) {
  console.error(`app repo dir not found: ${appRepoDir}`);
  process.exit(2);
}
if (!dirExists(deltaDir)) {
  console.error(`delta dir not found: ${deltaDir}`);
  process.exit(2);
}
if (!fileExists(manifestPath)) {
  console.error(`manifest not found: ${manifestPath}`);
  process.exit(2);
}

// Detect Apex from delta
const classesDir = path.join(deltaDir, sourceDir, "main", "default", "classes");
const triggersDir = path.join(deltaDir, sourceDir, "main", "default", "triggers");

function listFiles(dir, ext) {
  if (!dirExists(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(ext))
    .map((f) => path.join(dir, f));
}

const changedClassFiles = listFiles(classesDir, ".cls").filter((f) => !path.basename(f).endsWith("Test.cls"));
const changedTriggerFiles = listFiles(triggersDir, ".trigger");

const changedClasses = changedClassFiles.map((f) => path.basename(f, ".cls"));
const changedTriggers = changedTriggerFiles.map((f) => path.basename(f, ".trigger"));

const apexComponents = [
  ...changedClasses.map((n) => `Class:${n}`),
  ...changedTriggers.map((n) => `Trigger:${n}`),
].sort();

console.log("--- Apex components detected from delta ---");
logList("Apex classes:", changedClasses);
logList("Apex triggers:", changedTriggers);

let testLevel = "NoTestRun";
let tests = [];

if (changedClasses.length || changedTriggers.length) {
  const { file: mappingFileUsed, mapping } = loadMapping(appRepoDir, mappingFileArg);
  if (!mapping) {
    console.error("Changed Apex detected, but no apex-test-mapping.yml/json was found.");
    console.error("Expected one of: apex-test-mapping.yml | apex-test-mapping.yaml | apex-test-mapping.json (or pass --mapping-file).");
    process.exit(1);
  }

  console.log(`Using mapping file: ${mappingFileUsed}`);
  const buckets = getMappingBucket(mapping);

  const missing = [];
  const resolved = new Set();

  for (const cls of changedClasses) {
    const mapped = resolveTestsForComponent(cls, "class", buckets);
    if (!mapped || !mapped.length) missing.push(`Class:${cls}`);
    else mapped.forEach((t) => resolved.add(t));
  }
  for (const trg of changedTriggers) {
    const mapped = resolveTestsForComponent(trg, "trigger", buckets);
    if (!mapped || !mapped.length) missing.push(`Trigger:${trg}`);
    else mapped.forEach((t) => resolved.add(t));
  }

  if (missing.length) {
    console.error("Missing Apex test mappings for changed components:");
    for (const m of missing) console.error(` - ${m}`);
    process.exit(1);
  }

  testLevel = "RunSpecifiedTests";
  tests = Array.from(resolved).sort();
}

console.log("--- Test selection ---");
console.log(`Test level selected: ${testLevel}`);
logList("Test classes to execute:", tests);

// Emit outputs for GitHub Actions
writeGhOutput("has_delta", "true");
writeGhOutput("test_level", testLevel);
writeGhOutput("tests", normalizeCsv(tests));
writeGhOutput("apex_components", normalizeCsv(apexComponents));
writeGhOutput("manifest_path", manifestPath);
writeGhOutput("pre_destructive_path", fileExists(preDestructivePath) ? preDestructivePath : "");
writeGhOutput("post_destructive_path", fileExists(postDestructivePath) ? postDestructivePath : "");


