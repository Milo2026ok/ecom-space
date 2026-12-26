import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');
const skillsPublic = resolve(pkgRoot, '..', '..', 'skills-public');

const FORBIDDEN_TERMS = [
  '开发中',
  '待实现',
  'TODO',
  'FIXME',
  '占位符',
  '武器库',
  '防身库',
  'PersonalMemoryData',
  '8765',
];

const EXPECTED_SKILLS = [
  'quceku',
  'quceku-brief',
  'quceku-ops-board',
  'quceku-sku-margin',
  'quceku-return-pxi',
  'quceku-library',
  'quceku-graph',
];

test('skills-public V2 metadata, marketplace, UPDATE.json, and all 7 SKILL.md files are complete and clean', () => {
  assert.equal(readFileSync(resolve(skillsPublic, 'VERSION'), 'utf8').trim(), '2.0.0');

  const updateJson = JSON.parse(readFileSync(resolve(skillsPublic, 'UPDATE.json'), 'utf8'));
  assert.equal(updateJson.version, '2.0.0');
  assert.equal(updateJson.skills.length, 7);

  const marketplace = JSON.parse(
    readFileSync(resolve(skillsPublic, '.claude-plugin', 'marketplace.json'), 'utf8'),
  );
  assert.equal(marketplace.metadata.version, '2.0.0');
  assert.equal(marketplace.plugins.length, 1);
  assert.equal(marketplace.plugins[0].skills.length, 7);

  const plugin = JSON.parse(readFileSync(resolve(skillsPublic, '.claude-plugin', 'plugin.json'), 'utf8'));
  assert.equal(plugin.version, '2.0.0');
  assert.equal(plugin.skills.length, 7);

  const archiveContract = readFileSync(
    resolve(skillsPublic, 'shared', 'references', 'archive-contract.md'),
    'utf8',
  );
  assert.equal(archiveContract.includes('~/.quceku/'), true);
  assert.equal(archiveContract.includes('~/.quceku/library/'), true);
  assert.equal(archiveContract.includes('~/.quceku/pm/store/'), true);

  const readme = readFileSync(resolve(skillsPublic, 'README.md'), 'utf8');
  assert.equal(readme.includes('WorkBuddy'), true);
  assert.equal(readme.includes('豆包办公'), true);
  assert.equal(readme.includes('千问办公'), true);
  assert.equal(readme.includes('Claude Code'), true);
  assert.equal(readme.includes('Codex'), true);
  assert.equal(readme.includes('quceku mcp'), true);
  assert.equal(readme.includes('npx -y skills add'), true);

  for (const bad of FORBIDDEN_TERMS) {
    assert.equal(readme.includes(bad), false, `skills-public/README.md contains forbidden term: ${bad}`);
    assert.equal(archiveContract.includes(bad), false, `archive-contract.md contains forbidden term: ${bad}`);
  }

  for (const name of EXPECTED_SKILLS) {
    const skillPath = resolve(skillsPublic, 'skills', name, 'SKILL.md');
    assert.equal(existsSync(skillPath), true, `missing ${skillPath}`);
    const content = readFileSync(skillPath, 'utf8');
    assert.match(content, /^---\r?\nname:\s*.+\r?\ndescription:\s*.+\r?\n---/);
    for (const bad of FORBIDDEN_TERMS) {
      assert.equal(content.includes(bad), false, `${name}/SKILL.md contains forbidden term: ${bad}`);
    }
  }
});

test('packages/quceku-cli README.md exists and package files manifest is pack-ready', () => {
  const pkgReadme = resolve(pkgRoot, 'README.md');
  assert.equal(existsSync(pkgReadme), true, 'missing packages/quceku-cli/README.md');
  const readmeText = readFileSync(pkgReadme, 'utf8');
  assert.equal(readmeText.includes('quceku clip'), true);
  assert.equal(readmeText.includes('quceku mcp'), true);
  assert.equal(readmeText.includes('quceku graph'), true);

  // Verify staging script stages all 7 skills cleanly and cleans up
  execFileSync(process.execPath, [resolve(pkgRoot, 'scripts', 'stage-skills.mjs')], { cwd: pkgRoot });
  try {
    assert.equal(existsSync(resolve(pkgRoot, 'skills-public', 'VERSION')), true);
    for (const name of EXPECTED_SKILLS) {
      assert.equal(existsSync(resolve(pkgRoot, 'skills-public', 'skills', name, 'SKILL.md')), true);
    }
  } finally {
    execFileSync(process.execPath, [resolve(pkgRoot, 'scripts', 'stage-skills.mjs'), '--clean'], { cwd: pkgRoot });
  }
});
