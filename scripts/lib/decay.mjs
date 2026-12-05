/**
 * lib/decay.mjs — 遗忘曲线的唯一实现
 *
 * 2026-11-25 晚抽出来：build-board 和 memory-decay 各写一份 decayT/decayF，
 * 那天数值漂过一次（1+3S vs 0.8+2.2S），两处得改两遍。
 * **改参数只改这里**，别在别的脚本里复制公式。
 *
 *   f(t) = t ≤ T ? r + (1−r)·(1 − (t/T)²)  :  r·(T/t)       t 单位：天
 *   T(S) = 365·(T0 + TK·S)                        S = 当前有效强度（基础分 + 激励），0–1
 *   r    = 保底 3%（抛物线走完接到双曲尾巴，继续往下走，不硬停在 r）
 *   T90  = T·√(0.1/(1−r))                        掉到 0.9 的时间（FSRS 里稳定性的口径）
 */
export const RESERVE = 0.03
export const T0 = 0.8
export const TK = 2.2

const clamp01 = (v) => Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0))

/** 归零时间（天） */
export const decayT = (S) => 365 * (T0 + TK * clamp01(S))

/** 遗忘倍率：距「有效年龄」days 天后还剩几成
 *
 * 2026-11-25 晚改（GLM 指出的问题，主人转过来）：原来是
 *   f = r + (1−r)·max(0, 1−(t/T)²)
 * t ≥ T 时括号里是 0，f 恒等于 r —— 那不是「趋近 r」，是**硬截断在 r**，
 * 沉底的点永远停在 0.03 不动，跟「沉底记忆不能一直堆」正好相反。
 * 所以 t > T 之后接一条双曲尾巴（t=T 处连续，t=2T 时 r/2），让它继续往下走。
 */
export const decayF = (S, days) => {
  const T = decayT(S)
  const t = Math.max(0, Number(days) || 0)
  if (t <= T) return RESERVE + (1 - RESERVE) * (1 - (t / T) ** 2)
  return RESERVE * (T / t) // 双曲尾巴：0.03 → 0.015 → 0.006 … 永不归零，但一直在降
}

/** 掉到 0.9 需要多少天 */
export const decayT90 = (S) => Math.round(decayT(S) * Math.sqrt(0.1 / (1 - RESERVE)))

/** 一条记忆的「有效年龄」：距最近一次命中；从没命中过就是写下至今；兜底写下至今的 30% */
export const baseAge = (sinceHitDays, sinceWriteDays) =>
  Math.max(Number(sinceHitDays) || 0, (Number(sinceWriteDays) || 0) * 0.3, 0)

/** 衰减后的分数 */
export const decayed = (score, S, days) => score * decayF(S, days)
