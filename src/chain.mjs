// Chain access for the agent: sponsor preview, gas estimate, send, and fee attribution.
import { ethers } from 'ethers';
import { ADDR, CHAIN_ID, EXPLORER } from './config.mjs';
import { signSponsored } from './tx53.mjs';

export const DECISIONS = ['Approved', 'Paused', 'WrongChain', 'SenderMismatch', 'NotSingleCall', 'WrongTarget', 'NonZeroValue', 'WrongSelector', 'GasLimitTooHigh', 'InsufficientBudget'];
const CTX = '(uint256 chainId,address sender,uint64 nonce,uint64 gasLimit,uint256 maxFeePerGas,uint256 maxPriorityFeePerGas,(address to,uint256 value,bytes data)[] calls,bytes payerData)';
const SPONSOR_ABI = [
  `function checkPayment(${CTX} ctx) view returns (uint8 decision, uint256 reserveWei, uint256 remainingWei)`,
  'function remainingBudgetWei(address) view returns (uint256)',
  'function maxGasLimitPerTx() view returns (uint64)',
  'event QuotaReserved(address indexed sender, uint64 indexed nonce, uint256 reservedWei, uint256 remainingWei)',
];
export const sponsorIface = new ethers.Interface(SPONSOR_ABI);
export const appIface = new ethers.Interface(['function run(uint256) returns (uint256)', 'function ping() returns (bool)']);

export function challengeSponsor(provider) {
  return new ethers.Contract(ADDR.challengeSponsor, SPONSOR_ABI, provider);
}

export async function chainState(provider, sender) {
  const [block, nonce, balance] = await Promise.all([provider.getBlock('latest'), provider.getTransactionCount(sender), provider.getBalance(sender)]);
  return { baseFeePerGas: block.baseFeePerGas, blockNumber: block.number, nonce, balance };
}

/** The sponsor's own read-only answer for these exact fields. */
export async function previewPayment(provider, { sender, nonce, gasLimit, maxFeePerGas, to, data, value = 0n, payerData = '0x' }) {
  const r = await challengeSponsor(provider).checkPayment([CHAIN_ID, sender, nonce, gasLimit, maxFeePerGas, 0, [[to, value, data]], payerData]);
  return { decision: DECISIONS[Number(r[0])], approved: Number(r[0]) === 0, reserveWei: r[1], remainingWei: r[2] };
}

/** Thrown when the RPC itself failed (rate limit, timeout, bad URL). Never treated as a revert or a decline. */
export class RpcError extends Error {}

// Atlantic answers a reverted or declined simulation with JSON-RPC error code 3 ("execution reverted"),
// The check reads that code directly: ethers labels any failed eth_call or eth_estimateGas CALL_EXCEPTION,
// rate limits included, so its label is not used. Everything else (rate limit, timeout, bad URL, unknown error)
// is an RPC failure and says nothing about the target or the sponsor.
function nodeRefused(e) {
  return (e?.info?.error?.code ?? e?.error?.code) === 3;
}

/** Gas the whole sponsored transaction needs, willPay included. Null if the node refuses to estimate it. */
export async function estimateSponsoredGas(provider, { sender, to, data, payer, ceiling = 300000n }) {
  try {
    return BigInt(await provider.send('eth_estimateGas', [{ from: sender, to, data, value: '0x0', type: '0x53', payer, payerData: '0x', gas: ethers.toQuantity(ceiling) }]));
  } catch (e) {
    if (nodeRefused(e)) return null;
    throw new RpcError(`eth_estimateGas failed: ${e.shortMessage || e.message}`);
  }
}

/** Would the target call itself revert? Checked before any quota is reserved. */
export async function targetReverts(provider, { sender, to, data }) {
  try { await provider.call({ from: sender, to, data }); return false; } catch (e) {
    if (nodeRefused(e)) return true;
    throw new RpcError(`eth_call failed: ${e.shortMessage || e.message}`);
  }
}

/**
 * Sends one 0x53 transaction and reports who paid, from the sender's balance one block before
 * and at the receipt block. receipt.payer is recorded but never used for attribution: it names
 * the requested sponsor even when the sender was charged.
 */
export async function sendAndAttribute(provider, wallet, tx, { timeoutMs = 90000 } = {}) {
  const { raw, hash } = signSponsored({ chainId: CHAIN_ID, ...tx }, wallet);
  const out = { value: String(tx.value ?? 0), payerData: tx.payerData ?? '0x', hash, explorer: `${EXPLORER}/tx/${hash}`, sender: wallet.address, payer: tx.payer, nonce: tx.nonce, gasLimit: String(tx.gasLimit), maxFeePerGas: String(tx.maxFeePerGas) };
  try { await provider.send('eth_sendRawTransaction', [raw]); }
  catch (e) { return { ...out, outcome: 'REJECTED_BEFORE_INCLUSION', rpcError: String(e.error?.message || e.shortMessage || e.message).slice(0, 200) }; }
  const t0 = Date.now(); let rc = null;
  while (!rc && Date.now() - t0 < timeoutMs) { rc = await provider.send('eth_getTransactionReceipt', [hash]); if (!rc) await new Promise((r) => setTimeout(r, 1500)); }
  if (!rc) return { ...out, outcome: 'INCONCLUSIVE_TIMEOUT', note: 'No receipt yet. The nonce may still be pending: check this hash before sending again.' };
  const block = Number(rc.blockNumber);
  const [before, after] = await Promise.all([provider.getBalance(wallet.address, block - 1), provider.getBalance(wallet.address, block)]);
  const fee = BigInt(rc.gasUsed) * BigInt(rc.effectiveGasPrice);
  const senderPaidWei = before - after;
  const reserved = rc.logs.map((l) => { try { return sponsorIface.parseLog(l); } catch { return null; } }).find((l) => l?.name === 'QuotaReserved');
  return {
    ...out, outcome: 'INCLUDED', block, status: Number(rc.status), type: rc.type, gasUsed: Number(rc.gasUsed), feeWei: String(fee),
    senderBalanceBefore: String(before), senderBalanceAfter: String(after), senderPaidWei: String(senderPaidWei),
    feePaidBy: senderPaidWei === 0n ? 'sponsor' : senderPaidWei === fee ? 'sender' : 'unclear',
    receiptPayerField: rc.payer ?? null,
    sponsorApproved: Boolean(reserved),
    quotaReservedWei: reserved ? String(reserved.args.reservedWei) : '0',
    quotaRemainingWei: reserved ? String(reserved.args.remainingWei) : null,
    classification: reserved ? (Number(rc.status) === 1 ? 'APPROVED_TARGET_OK' : 'APPROVED_TARGET_REVERTED') : 'SPONSOR_DECLINED',
  };
}
