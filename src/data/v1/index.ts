import briefData from "./briefs.json";
import weaponData from "./weapons.json";
import caseData from "./cases.json";
import cipherData from "./ciphers.json";
import f108 from "./fixtures/108.json";
import f109 from "./fixtures/109.json";
import f110 from "./fixtures/110.json";
import f111 from "./fixtures/111.json";
import f112 from "./fixtures/112.json";
import f113 from "./fixtures/113.json";
import f114 from "./fixtures/114.json";
import type {
  Brief,
  Weapon,
  Cipher,
  CaseStudy,
  FixtureMap,
  WeaponId,
} from "./types";
export type * from "./types";
export const briefs = briefData as Brief[];
export const weapons = weaponData as Weapon[];
export const cases: CaseStudy[] = caseData;
export const ciphers = cipherData as Cipher[];
export const fixtures: FixtureMap = {
  108: f108,
  109: f109,
  110: f110,
  111: f111,
  112: f112,
  113: f113,
  114: f114,
};

export function validateV1() {
  const errors: string[] = [];
  const ids = Object.keys(fixtures) as WeaponId[];
  if (weapons.length !== 7 || ciphers.length !== 7 || ids.length !== 7)
    errors.push("registry size");
  for (const id of ids) {
    const w = weapons.find((x) => x.id === id),
      c = ciphers.find((x) => x.cipher === id),
      f = fixtures[id];
    if (
      !w ||
      !c ||
      w.cipher !== id ||
      c.weaponId !== id ||
      c.name !== w.name ||
      c.route !== w.route ||
      !w.route.startsWith("/try/" + id + "-") ||
      c.command !== "/quceku " + id ||
      w.cliSkill !== (Number(id) < 111 ? Number(id) - 107 : null) ||
      !w.proIncludes.length ||
      !w.trial ||
      !f.fictional ||
      f.weaponId !== id
    )
      errors.push(id);
  }
  for (const t of [...briefs, ...Object.values(fixtures)]) {
    if (!(
      Date.parse(t.sourceUpdatedAt) <= Date.parse(t.contentCutoffAt) &&
      Date.parse(t.contentCutoffAt) <= Date.parse(t.executedAt)
    ))
      errors.push("timing");
  }
  if (
    ["ignore", "watch", "action"].some(
      (level) =>
        !briefs.some(
          (b) =>
            b.level === level &&
            b.reason &&
            b.verdict &&
            b.version &&
            Date.parse(b.publishedAt),
        ),
    )
  )
    errors.push("brief");
  if (!cases.length || cases.some((c) => !c.avoidIf.trim()))
    errors.push("avoidIf");
  const json = JSON.stringify({ briefs, weapons, cases, ciphers, fixtures });
  if (
    /开发中|待实现|参考|占位|TODO|FIXME|1[3-9]\d{9}|[\w.-]+@[\w.-]+\.[a-z]+|手机号|收货地址|ECOM-PRO-|secret|token|privateKey/i.test(
      json,
    )
  )
    errors.push("public copy");
  return errors;
}
