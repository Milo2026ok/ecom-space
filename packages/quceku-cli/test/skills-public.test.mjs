import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const skillsPublic = resolve(__dirname, '..', '..', '..', 'skills-public');

const FORBIDDEN_TERMS = ['开发中', '待实现', 'TODO', 'FIXME', '占位符'];

test('skills-public metadata, marketplace, UPDATE.json, and all 5 SKILL.md files are complete and clean', () => {
  assert.equal(readFileSync(resolve(skillsPublic, 'VERSION'), 'utf8').trim(), '1.0.0');

  const updateJson = JSON.parse(readFileSync(resolve(skillsPublic, 'UPDATE.json'), 'utf8'));
  assert.equal(updateJson.version, '1.0.0');
  assert.equal(updateJson.skills.length, 5);

  const marketplace = JSON.parse(
    readFileSync(resolve(skillsPublic, '.claude-plugin', 'marketplace.json'), 'utf8'),
  );
  assert.equal(marketplace.plugins.length, 1);
  assert.equal(marketplace.plugins[0].skills.length, 5);

  const plugin = JSON.parse(readFileSync(resolve(skillsPublic, '.claude-plugin', 'plugin.json'), 'utf8'));
  assert.equal(plugin.version, '1.0.0');

  const archiveContract = readFileSync(
    resolve(skillsPublic, 'shared', 'references', 'archive-contract.md'),
    'utf8',
  );
  assert.equal(archiveContract.includes('~/.quceku/'), true);

  const readme = readFileSync(resolve(skillsPublic, 'README.md'), 'utf8');
  assert.equal(readme.includes('WorkBuddy'), true);
  assert.equal(readme.includes('豆包办公'), true);
  assert.equal(readme.includes('千问办公'), true);
  assert.equal(readme.includes('npx -y skills add'), true);

  for (const name of ['quceku', 'quceku-brief', 'quceku-ops-board', 'quceku-sku-margin', 'quceku-return-pxi']) {
    const skillPath = resolve(skillsPublic, 'skills', name, 'SKILL.md');
    assert.equal(existsSync(skillPath), true, `missing ${skillPath}`);
    const content = readFileSync(skillPath, 'utf8');
    assert.match(content, /^---\r?\nname:\s*.+\r?\ndescription:\s*.+\r?\n---/);
    for (const bad of FORBIDDEN_TERMS) {
      assert.equal(content.includes(bad), false, `${name}/SKILL.md contains forbidden term: ${bad}`);
    }
  }
});
