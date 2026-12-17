// Writes wrangler.deploy.jsonc: a copy of wrangler.jsonc with the real deploy values.
// The values come from the environment (Workers Builds build variables, or a .env.deploy file).
// See docs/00_setup.md, step d. Run by the npm deploy and db scripts.
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { buildDeployConfig } from './deploy-config.js';

const root = new URL('../', import.meta.url);
const outputUrl = new URL('wrangler.deploy.jsonc', root);

try {
    // Remove the old file first, so that a failed run never leaves a stale one.
    rmSync(outputUrl, { force: true });
    const template = readFileSync(new URL('wrangler.jsonc', root), 'utf8');
    writeFileSync(outputUrl, buildDeployConfig(template, process.env));
} catch (error) {
    console.error(`write-deploy-config: ${error.message}`);
    process.exit(1);
}
