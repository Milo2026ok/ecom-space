import { cpSync, existsSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');
const repoSkillsPublic = resolve(pkgRoot, '..', '..', 'skills-public');
const stagedSkillsPublic = join(pkgRoot, 'skills-public');

const isClean = process.argv.includes('--clean');

if (isClean) {
  if (existsSync(stagedSkillsPublic)) {
    rmSync(stagedSkillsPublic, { recursive: true, force: true });
  }
} else {
  if (!existsSync(join(repoSkillsPublic, 'skills')) || !existsSync(join(repoSkillsPublic, 'VERSION'))) {
    console.error(`Cannot stage skills-public: missing source at ${repoSkillsPublic}`);
    process.exit(1);
  }
  rmSync(stagedSkillsPublic, { recursive: true, force: true });
  cpSync(repoSkillsPublic, stagedSkillsPublic, { recursive: true, force: true });
}
