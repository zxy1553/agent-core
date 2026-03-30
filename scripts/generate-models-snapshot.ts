#!/usr/bin/env npx ts-node
/**
 * Build-time script to generate a models.dev snapshot.
 *
 * This fetches the latest models.dev data and saves it as a bundled JSON file
 * that gets included in the build. This eliminates runtime network requests
 * and removes the startup latency from models.dev API calls.
 *
 * Usage:
 *   npx ts-node scripts/generate-models-snapshot.ts
 *
 * Or add to package.json:
 *   "prebuild": "npx ts-node scripts/generate-models-snapshot.ts"
 */

import * as fs from 'fs';
import * as path from 'path';

const MODELS_DEV_URL = 'https://models.dev/api.json';
const OUTPUT_FILE = path.join(__dirname, '..', 'src', 'models-snapshot.json');
const FETCH_TIMEOUT_MS = 30_000; // 30 seconds for build-time fetch

async function main() {
  console.log('📦 Fetching models.dev data...');

  try {
    const response = await fetch(MODELS_DEV_URL, {
      headers: { 'User-Agent': 'agent-core-build/1.0' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }

    const text = await response.text();
    const data = JSON.parse(text);
    const providerCount = Object.keys(data).length;

    // Write with metadata
    const snapshot = {
      _meta: {
        generatedAt: new Date().toISOString(),
        source: MODELS_DEV_URL,
        providerCount,
      },
      data,
    };

    fs.writeFileSync(OUTPUT_FILE, JSON.stringify(snapshot, null, 2), 'utf-8');
    console.log(`✅ Models snapshot saved: ${OUTPUT_FILE}`);
    console.log(`   Provider count: ${providerCount}`);
    console.log(`   File size: ${(fs.statSync(OUTPUT_FILE).size / 1024).toFixed(1)} KB`);

  } catch (err) {
    console.error('❌ Failed to fetch models.dev:', err);
    console.error('   Build will use existing snapshot if available.');
    process.exit(1);
  }
}

main();
