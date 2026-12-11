// The reusable piece: size a sponsored transaction so it fits what is left of a quota.
//
// A sponsor cannot know gasUsed inside willPay, so it reserves an upfront amount:
//   'limit-x-maxfee'     reserve = gasLimit * maxFeePerGas        (ChallengeSponsor, read from its source)
//   'limit-x-effective'  reserve = gasLimit * effectiveGasPrice   (FaucetSponsor, measured on-chain)
// Either way the sender controls both factors, so the sender decides how far a quota goes.

export const UNIT = { LIMIT_X_MAXFEE: 'limit-x-maxfee', LIMIT_X_EFFECTIVE: 'limit-x-effective' };

/** Wei a sponsor reserves for one transaction under the given accounting unit. */
export function reserveWei({ gasLimit, maxFeePerGas, baseFeePerGas, maxPriorityFeePerGas = 0n, unit }) {
  if (unit === UNIT.LIMIT_X_EFFECTIVE) {
    const tip = maxPriorityFeePerGas < maxFeePerGas - baseFeePerGas ? maxPriorityFeePerGas : maxFeePerGas - baseFeePerGas;
    return gasLimit * (baseFeePerGas + tip);
  }
  return gasLimit * maxFeePerGas;
}

/**
 * Smallest reservation that still executes: gasLimit = gasNeeded, maxFeePerGas = base fee.
 * gasNeeded is the node's estimate (the lowest limit that executes), which is above gasUsed.
 * Returns fits=false with a reason instead of a transaction that would be declined.
 */
export function fitGasLimit({ remainingWei, gasNeeded, baseFeePerGas, maxGasLimitPerTx = null, unit = UNIT.LIMIT_X_MAXFEE }) {
  const gasLimit = BigInt(gasNeeded);
  const maxFeePerGas = BigInt(baseFeePerGas);
  if (gasLimit <= 0n || maxFeePerGas <= 0n) throw new RangeError('gasNeeded and baseFeePerGas must be positive');
  const reserve = reserveWei({ gasLimit, maxFeePerGas, baseFeePerGas: maxFeePerGas, unit });
  const base = { gasLimit, maxFeePerGas, maxPriorityFeePerGas: 0n, reserveWei: reserve, remainingWei: BigInt(remainingWei) };
  if (maxGasLimitPerTx !== null && gasLimit > BigInt(maxGasLimitPerTx)) return { ...base, fits: false, reason: 'GAS_LIMIT_ABOVE_SPONSOR_CAP', actionsLeft: 0n };
  if (BigInt(remainingWei) < reserve) return { ...base, fits: false, reason: 'QUOTA_TOO_SMALL_FOR_NEXT_ACTION', actionsLeft: 0n };
  return { ...base, fits: true, reason: null, actionsLeft: BigInt(remainingWei) / reserve };
}

/** How many identical actions a quota buys for a given way of setting gas. */
export function actionsFor({ remainingWei, gasLimit, maxFeePerGas, baseFeePerGas, unit = UNIT.LIMIT_X_MAXFEE }) {
  const r = reserveWei({ gasLimit: BigInt(gasLimit), maxFeePerGas: BigInt(maxFeePerGas), baseFeePerGas: BigInt(baseFeePerGas), unit });
  return r === 0n ? 0n : BigInt(remainingWei) / r;
}

/**
 * A (gasLimit, maxFeePerGas) pair whose reservation is the smallest amount above `remainingWei`
 * that the allowed ranges can express. Used only to test a sponsor's quota edge.
 */
export function smallestOvershoot({ remainingWei, minGasLimit, maxGasLimit, minFee, maxFee }) {
  const R = BigInt(remainingWei);
  let best = null;
  for (let g = BigInt(maxGasLimit); g >= BigInt(minGasLimit); g--) {
    const f = R / g + 1n;
    if (f < BigInt(minFee) || f > BigInt(maxFee)) continue;
    const over = g * f - R;
    if (best === null || over < best.overWei) best = { gasLimit: g, maxFeePerGas: f, reserveWei: g * f, overWei: over };
    if (over === 1n) break;
  }
  return best;
}
