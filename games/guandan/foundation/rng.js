// 可替换随机源：默认 Math.random；对打台/单测通过 setRng() 注入固定种子，
// 让结果可复现（1 档 noise 0.6 时随机性很强，不固定就无法比较）。
let RNG = () => Math.random();
export function setRng(fn) { RNG = fn || (() => Math.random()); }
export const rnd = () => RNG();

export const TIERS = [
  { id: 1, key: 'novice',     name: '入门', desc: '只会出最小的牌，不爱用炸弹' },
  { id: 2, key: 'basic',      name: '普通', desc: '会拆牌型，偶尔留大牌' },
  { id: 3, key: 'skilled',    name: '熟练', desc: '算手数，炸弹时机合理' },
  { id: 4, key: 'expert',     name: '高手', desc: '记牌、配合队友、残局收口' },
  { id: 5, key: 'master',     name: '大师', desc: '全量记牌 + 对手推断，几乎不失误' },
];
