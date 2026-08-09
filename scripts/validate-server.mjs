#!/usr/bin/env node
import path from 'node:path';
import process from 'node:process';
import { validateServerData, validationError } from '../src/server-validator.js';

const directory = path.resolve(process.argv[2] || 'server');
const report = await validateServerData(directory);

console.log(`Server directory: ${directory}`);
console.log(`JAR files:       ${report.jarFiles}`);
console.log(`Region files:    ${report.regionFiles}`);
console.log(`Damaged JARs:    ${report.invalidJars.length}`);
console.log(`Damaged regions: ${report.invalidRegions.length}`);

if (!report.valid) {
  console.error(validationError(report));
  for (const file of [...report.invalidJars, ...report.invalidRegions].slice(0, 20)) console.error(`- ${file}`);
  process.exitCode = 1;
} else {
  console.log('Integrity check passed.');
}

