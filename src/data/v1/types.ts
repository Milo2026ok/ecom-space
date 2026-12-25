export type WeaponId = "108" | "109" | "110" | "111" | "112" | "113" | "114";
export interface Timing {
  sourceUpdatedAt: string;
  executedAt: string;
  contentCutoffAt: string;
}
export interface Brief extends Timing {
  id: string;
  level: "ignore" | "watch" | "action";
  label: string;
  title: string;
  verdict: string;
  reason: string;
  tags: string[];
  publishedAt: string;
  version: string;
}
export interface Weapon {
  id: WeaponId;
  cipher: WeaponId;
  name: string;
  route: `/try/${WeaponId}-${string}/`;
  trigger: string;
  painTags: ("最贵" | "最烦" | "防赔")[];
  format: string;
  trial: string;
  proIncludes: string[];
  cliSkill: 1 | 2 | 3 | null;
  pricing: {
    trial: 0;
    currency: "CNY";
    earlyAnnual: number;
    annual: number;
    shopAnnual: number;
  };
}
export interface Cipher {
  cipher: WeaponId;
  weaponId: WeaponId;
  name: string;
  route: Weapon["route"];
  command: `/quceku ${WeaponId}`;
  summary: string;
}
export interface CaseStudy {
  id: string;
  background: string;
  experience: string;
  tools: string;
  path: string;
  avoidIf: string;
}
export type FixtureMap = {
  "108": typeof import("./fixtures/108.json") & Timing;
  "109": typeof import("./fixtures/109.json") & Timing;
  "110": typeof import("./fixtures/110.json") & Timing;
  "111": typeof import("./fixtures/111.json") & Timing;
  "112": typeof import("./fixtures/112.json") & Timing;
  "113": typeof import("./fixtures/113.json") & Timing;
  "114": typeof import("./fixtures/114.json") & Timing;
};
