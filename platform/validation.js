// 统一输入校验 helper（L2 平台层）.
// 服务端第二道防线：前端 esc() 负责输出转义，这里在【入库前】把 HTML 注入的
// 源头字符挡在门外，防止非浏览器客户端（API 直调）写入脏昵称/用户名。
//
// 设计要点：
// - 单一出口：4 处入口（auth claim/register、account 改昵称、emailauth 注册）
//   共用本 helper，避免每处各写正则导致口径漂移。
// - 白名单按「码点」放行，不用黑名单：CJK / 字母 / 数字 / 空格 / 常见标点 / emoji。
// - 明确拒绝 < > & " ' 及控制字符 —— 它们正是 HTML 注入与属性逃逸的根源。
//   （' 与 " 也一并拒绝，避免将来有人把值拼进单/双引号属性里。）
// - 长度口径沿用各入口原样：昵称 1-16，用户名 3-20；helper 统一先 String()
//   再校验，顺手修掉 register 原来对 number 直接读 .length 的挂死 bug。

// 允许集（按 Unicode 码点，用 u 标志）：
//   \p{Script=Han} 汉字 · \p{Script=Hiragana} 平假名 · \p{Script=Katakana} 片假名
//   \p{Script=Hangul} 韩文 · \p{L} 其他字母（拉丁/希腊/西里尔等）
//   \p{N} 数字（含全角数字等） · 空格 · 常见标点 · \p{Extended_Pictographic} emoji
// 标点集：_ - · （）() 以及 , 。 ， 、 ： : ； ; ！ ! ？ ? ~ ～ @ # % + = 等常见中英标点。
// 拒绝集未单独列正则——凡不在上述白名单里的码点（< > & " ' 控制字符等）一律不通过。
const ALLOWED = /^[\p{L}\p{N} _\-.·（）()、，,。：:；;！!？?~～@#%+=*\/\p{Extended_Pictographic}]+$/u;

/**
 * 校验展示名（昵称/用户名）是否在允许字符集内且长度合规。
 * @param {*} value 原始输入（可能是 number/null/undefined/对象）
 * @param {{min:number, max:number, label:string}} opts 长度范围与错误标签
 * @returns {{ok:true, value:string} | {ok:false, error:string}}
 */
export function validateName(value, { min, max, label }) {
  // 必须先 String()，否则 number 没有 .length（原来的 register bug）。
  const s = value === undefined || value === null ? '' : String(value).trim();
  if (s.length < min || s.length > max) {
    return { ok: false, error: `${label}需 ${min}-${max} 个字符` };
  }
  if (!ALLOWED.test(s)) {
    return { ok: false, error: `${label}含非法字符` };
  }
  return { ok: true, value: s };
}

export function validateNickname(value) {
  return validateName(value, { min: 1, max: 16, label: '昵称' });
}

export function validateUsername(value) {
  return validateName(value, { min: 3, max: 20, label: '用户名' });
}

// 供测试/审计：直接暴露字符判定，便于验证允许集与拒绝集。
export function isAllowedName(value) {
  const s = value === undefined || value === null ? '' : String(value);
  return ALLOWED.test(s);
}
