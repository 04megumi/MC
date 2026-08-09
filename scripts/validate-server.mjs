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
console.log(`Empty auxiliary: ${report.emptyAuxiliaryRegions.length}`);

if (!report.valid) {
  console.error(validationError(report));
  for (const file of [...report.invalidJars, ...report.invalidRegions].slice(0, 20)) console.error(`- ${file}`);
  process.exitCode = 1;
} else {
  console.log('Integrity check passed.');
}

if (report.emptyAuxiliaryRegions.length) {
  console.warn('Warning: empty POI/entity region files were found. They do not contain terrain and will not block migration.');
  for (const file of report.emptyAuxiliaryRegions.slice(0, 10)) console.warn(`- ${file}`);
}
