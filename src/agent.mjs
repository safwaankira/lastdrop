// Last Drop: an agent loop that never sends a sponsored transaction its quota cannot cover.
//
//   CHECK_ACTIVATION -> PREFLIGHT -> FIT -> SEND -> ATTRIBUTE -> (next action | stop with a named reason)
//
// The rules decide; nothing here calls a model. The session cap is enforced in code.
import { ADDR } from './config.mjs';
import { fitGasLimit } from './fit.mjs';
import { RpcError, chainState, challengeSponsor, estimateSponsoredGas, previewPayment, sendAndAttribute, targetReverts } from './chain.mjs';

export const STOP = {
  NOT_ACTIVATED: 'NEEDS_ONE_TIME_ACTIVATION',
  NO_QUOTA: 'NO_SPONSOR_QUOTA',
  QUOTA_EXHAUSTED: 'QUOTA_EXHAUSTED',
  SESSION_CAP: 'SESSION_CAP_REACHED',
  TARGET_WOULD_REVERT: 'TARGET_WOULD_REVERT',
  SPONSOR_DECLINED_PREVIEW: 'SPONSOR_WOULD_DECLINE',
  UNEXPECTED: 'UNEXPECTED_RESULT',
  RPC: 'RPC_ERROR',
  DONE: 'ALL_ACTIONS_DONE',
};

/** What the caller can do next. Self-pay is offered only when the sender can actually afford it. */
export function fallback(reason, { balance, selfPayCostWei }) {
  if (reason === STOP.NOT_ACTIVATED) return ['Fund this address once on Atlantic (any transfer creates the account), then rerun.'];
  if (reason === STOP.DONE || reason === STOP.SESSION_CAP) return [];
  const options = ['WAIT: keep the remaining actions queued until the sponsor grants more quota'];
  if (selfPayCostWei !== null && balance >= selfPayCostWei) options.push(`SELF_PAY: sender holds enough to pay about ${selfPayCostWei} wei per action as a normal type-2 transaction`);
  else options.push('SELF_PAY unavailable: sender balance does not cover one action, so do not attempt it');
  options.push('STOP: report the unfinished actions to the operator');
  return options;
}

/**
 * strategy 'exact-fit'       gasLimit = node estimate, maxFeePerGas = base fee
 * strategy 'ethers-default'  gasLimit = node estimate, maxFeePerGas = provider.getFeeData() (stock ethers v6)
 * strategy 'kit-sizer'       gasLimit = estimate + 20%, maxFeePerGas = max(1 gwei, eth_gasPrice). This reimplements the
 *                            sizing rule of the organiser's starter kit (lib/gas_sizer.mjs) as a baseline. 'naive' is an alias.
 */
export async function runSession(opts) {
  try { return await runSessionInner(opts); } catch (e) {
    const transport = ['NETWORK_ERROR', 'SERVER_ERROR', 'TIMEOUT', 'UNKNOWN_ERROR', 'BAD_DATA', 'ECONNREFUSED', 'ENOTFOUND', 'ECONNRESET', 'ETIMEDOUT'];
    if (!(e instanceof RpcError) && !transport.includes(e?.code) && !transport.includes(e?.cause?.code)) throw e;
    return { sender: opts.wallet.address, strategy: opts.strategy ?? 'exact-fit', stopReason: STOP.RPC, detail: String(e.shortMessage || e.message).slice(0, 200), fallback: ['RETRY: the RPC failed, nothing was decided about the target or the sponsor. Check any hash already sent before retrying.'] };
  }
}

async function runSessionInner({ provider, wallet, actions, strategy = 'exact-fit', sessionCapWei = null, broadcast = false, log = () => {} }) {
  const sender = wallet.address, payer = ADDR.challengeSponsor;
  const sponsor = challengeSponsor(provider);
  const maxGasLimitPerTx = await sponsor.maxGasLimitPerTx();
  const session = { sender, payer, strategy, broadcast, sessionCapWei: sessionCapWei === null ? null : String(sessionCapWei), steps: [], reservedWei: 0n, declined: 0, senderPaidWei: 0n };
  const finish = async (reason, extra = {}) => {
    const st = await chainState(provider, sender);
    const remaining = await sponsor.remainingBudgetWei(sender);
    Object.assign(session, {
      stopReason: reason, actionsCompleted: session.steps.filter((s) => s.classification === 'APPROVED_TARGET_OK').length,
      actionsRequested: actions.length, quotaRemainingWei: String(remaining), reservedWei: String(session.reservedWei), senderPaidWei: String(session.senderPaidWei),
      fallback: fallback(reason, { balance: st.balance, selfPayCostWei: extra.selfPayCostWei ?? null }), ...extra,
    });
    delete session.selfPayCostWei;
    return session;
  };

  let st = await chainState(provider, sender);
  if (st.nonce === 0 && st.balance === 0n) return finish(STOP.NOT_ACTIVATED);
  if ((await sponsor.remainingBudgetWei(sender)) === 0n) {
    // No sponsored estimate exists without quota, so price self-pay from the plain call.
    let selfPayCostWei = null;
    try { selfPayCostWei = (await provider.estimateGas({ from: sender, to: actions[0].to, data: actions[0].data })) * st.baseFeePerGas; } catch { /* target reverts */ }
    return finish(STOP.NO_QUOTA, { selfPayCostWei });
  }

  for (const [i, action] of actions.entries()) {
    st = await chainState(provider, sender);
    const remaining = await sponsor.remainingBudgetWei(sender);
    if (await targetReverts(provider, { sender, ...action })) return finish(STOP.TARGET_WOULD_REVERT, { atAction: i });
    const est = await estimateSponsoredGas(provider, { sender, ...action, payer, ceiling: maxGasLimitPerTx });
    if (est === null) return finish(STOP.SPONSOR_DECLINED_PREVIEW, { atAction: i, detail: 'node refused to estimate the sponsored call' });

    let plan;
    if (strategy !== 'exact-fit') {
      const kit = strategy === 'kit-sizer' || strategy === 'naive';
      if (!kit && strategy !== 'ethers-default') throw new Error(`unknown strategy ${strategy}`);
      const gasLimit = kit ? (est * 120n + 99n) / 100n : est;
      const networkGasPrice = BigInt(await provider.send('eth_gasPrice', []));
      const maxFeePerGas = kit ? (networkGasPrice > 10n ** 9n ? networkGasPrice : 10n ** 9n) : (await provider.getFeeData()).maxFeePerGas;
      const reserve = gasLimit * maxFeePerGas;
      plan = { gasLimit, maxFeePerGas, reserveWei: reserve, fits: remaining >= reserve, reason: remaining >= reserve ? null : 'QUOTA_TOO_SMALL_FOR_NEXT_ACTION' };
    } else {
      if (!st.baseFeePerGas) return finish(STOP.UNEXPECTED, { atAction: i, detail: 'latest block reports no base fee' });
      plan = fitGasLimit({ remainingWei: remaining, gasNeeded: est, baseFeePerGas: st.baseFeePerGas, maxGasLimitPerTx });
    }
    const selfPayCostWei = est * st.baseFeePerGas;
    if (!plan.fits) return finish(STOP.QUOTA_EXHAUSTED, { atAction: i, detail: plan.reason, nextReserveWei: String(plan.reserveWei), selfPayCostWei });
    if (sessionCapWei !== null && session.reservedWei + plan.reserveWei > BigInt(sessionCapWei)) return finish(STOP.SESSION_CAP, { atAction: i, nextReserveWei: String(plan.reserveWei) });

    const preview = await previewPayment(provider, { sender, nonce: st.nonce, gasLimit: plan.gasLimit, maxFeePerGas: plan.maxFeePerGas, ...action });
    if (!preview.approved) return finish(STOP.SPONSOR_DECLINED_PREVIEW, { atAction: i, detail: preview.decision, selfPayCostWei });

    const step = { action: i, gasEstimate: String(est), gasLimit: String(plan.gasLimit), maxFeePerGas: String(plan.maxFeePerGas), reserveWei: String(plan.reserveWei), quotaBeforeWei: String(remaining) };
    if (!broadcast) { session.steps.push({ ...step, classification: 'DRY_RUN_WOULD_SEND' }); session.reservedWei += plan.reserveWei; log(step); continue; }

    const res = await sendAndAttribute(provider, wallet, { nonce: st.nonce, gasLimit: plan.gasLimit, maxFeePerGas: plan.maxFeePerGas, to: action.to, data: action.data, payer });
    session.steps.push({ ...step, ...res });
    log({ ...step, hash: res.hash, classification: res.classification, feePaidBy: res.feePaidBy });
    if (res.outcome !== 'INCLUDED') return finish(STOP.UNEXPECTED, { atAction: i, detail: res.outcome });
    session.reservedWei += BigInt(res.quotaReservedWei);
    session.senderPaidWei += BigInt(res.senderPaidWei);
    if (res.classification === 'SPONSOR_DECLINED') session.declined += 1;
    if (res.classification !== 'APPROVED_TARGET_OK') return finish(STOP.UNEXPECTED, { atAction: i, detail: res.classification });
  }
  return finish(STOP.DONE);
}
