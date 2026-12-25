#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const entry = resolve(__dirname, '..', 'dist', 'cli.js');

if (!existsSync(entry)) {
  console.error('quceku-cli 尚未编译，请先在 packages/quceku-cli 目录执行：npm run build');
  process.exit(1);
}

const { main } = await import(pathToFileURL(entry).href);
const code = await main(process.argv.slice(2));
process.exit(typeof code === 'number' ? code : 0);
