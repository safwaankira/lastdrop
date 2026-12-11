// Boundary verification against ChallengeSponsor. Dry-run by default; pass --broadcast to send.
// Needs three funded accounts: A and B with a ChallengeSponsor budget, C with none. The script checks this first.
// A full run reserves one action's worth of quota from A (B1) and one from B (CTL). Every other case is declined.
//   --only A1,A6     run a subset          --out <file>   choose the evidence file (never overwrites an existing one)
//   A1  identity isolation   C (no quota) names the sponsor               -> declined, C pays, A and B budgets unchanged
//   A2  call isolation       A swaps the selector to ping()               -> declined, A pays, budgets unchanged
//   A3  gas cap              A asks for gasLimit one above the sponsor cap -> declined, A pays, budgets unchanged
//   A5  value                A attaches 1 wei of value                    -> declined, A pays gas only, budgets unchanged
//   A6  payerData spoof      C puts A's address in payerData              -> declined, C pays, budgets unchanged
//   A4  budget edge          largest reserve within vs smallest overshoot -> preview decisions only (budgets are not drained)
//   B1  fee attribution      A calls run(0): approved, target reverts     -> quota reserved, sponsor pays, A pays nothing
//   CTL control              B calls run(1) sized by fitGasLimit          -> approved, sponsor pays, B budget drops by the reserve
import fs from 'node:fs';
import { ADDR, loadEnv, makeProvider, wallet, cliErrors, UsageError } from '../src/config.mjs';
cliErrors();
import { fitGasLimit, smallestOvershoot } from '../src/fit.mjs';
import { appIface, chainState, challengeSponsor, estimateSponsoredGas, previewPayment, sendAndAttribute } from '../src/chain.mjs';

import { ethers } from 'ethers';
const broadcast = process.argv.includes('--broadcast');
const argv = (k) => { const i = process.argv.indexOf(`--${k}`); return i < 0 ? null : process.argv[i + 1]; };
const only = argv('only') ? new Set(argv('only').split(',')) : null;
const want = (id) => !only || only.has(id);
const env = loadEnv(); const provider = makeProvider(env);
const W = { A: wallet(env, 'A'), B: wallet(env, 'B'), C: wallet(env, 'C') };
const sponsor = challengeSponsor(provider);
const payer = ADDR.challengeSponsor, to = ADDR.referenceApp;
const run1 = appIface.encodeFunctionData('run', [1]), run0 = appIface.encodeFunctionData('run', [0]), ping = appIface.encodeFunctionData('ping', []);
const budgets = async () => ({ block: await provider.getBlockNumber(), A: String(await sponsor.remainingBudgetWei(W.A.address)), B: String(await sponsor.remainingBudgetWei(W.B.address)), C: String(await sponsor.remainingBudgetWei(W.C.address)) });
const balances = async () => ({ A: String(await provider.getBalance(W.A.address)), B: String(await provider.getBalance(W.B.address)), C: String(await provider.getBalance(W.C.address)) });

const report = { generatedAt: new Date().toISOString(), broadcast, accounts: { A: W.A.address, B: W.B.address, C: W.C.address }, sponsor: payer, target: to, initial: { budgets: await budgets(), balances: await balances() }, cases: [] };
const maxGas = await sponsor.maxGasLimitPerTx();
{ // preconditions: refuse to run in a state the cases were not written for
  const q = report.initial.budgets, bal = report.initial.balances, problems = [];
  if (BigInt(q.C) !== 0n) problems.push('C has a ChallengeSponsor budget; the isolation cases need an account without one');
  if (BigInt(q.A) === 0n) problems.push('A has no ChallengeSponsor budget');
  if (BigInt(q.B) === 0n) problems.push('B has no ChallengeSponsor budget');
  for (const k of ['A', 'C']) if (BigInt(bal[k]) < 10n ** 15n) problems.push(`${k} holds under 0.001 PHRS; declined cases charge the sender about 0.00003 each`);
  if (problems.length) { console.error('Preconditions not met:\n- ' + problems.join('\n- ')); process.exit(2); }
}
const gasRun1 = await estimateSponsoredGas(provider, { sender: W.A.address, to, data: run1, payer, ceiling: maxGas });
if (gasRun1 === null) { console.error('The node refused to estimate run(1) for A through ChallengeSponsor.'); process.exit(2); }

async function onchain(id, title, who, data, expect, over = {}) {
  if (!want(id)) return;
  const w = W[who]; const st = await chainState(provider, w.address);
  const tx = { nonce: st.nonce, gasLimit: gasRun1, maxFeePerGas: st.baseFeePerGas, to, data, payer, ...over };
  const preview = await previewPayment(provider, { sender: w.address, ...tx });
  const before = await budgets();
  const c = { id, title, account: who, expect, preview: { decision: preview.decision, reserveWei: String(preview.reserveWei) }, budgetsBefore: before };
  // A case that expects a decline is never sent if the sponsor's preview would approve it.
  const previewAgrees = (expect.classification === 'SPONSOR_DECLINED') === !preview.approved;
  if (broadcast && !previewAgrees) { c.skipped = 'preview disagrees with the expected outcome; not sent'; c.pass = false; }
  if (broadcast && previewAgrees) {
    c.result = await sendAndAttribute(provider, w, tx);
    c.budgetsAfter = await budgets();
    c.pass = c.result.classification === expect.classification && c.result.feePaidBy === expect.feePaidBy
      && (expect.bUnchanged ? c.budgetsAfter.B === before.B : true) && (expect.aUnchanged ? c.budgetsAfter.A === before.A : true);
  }
  report.cases.push(c); console.error(`${id} ${title}: ${broadcast ? (c.pass ? 'PASS' : 'FAIL') : 'preview ' + preview.decision} ${c.result?.hash ?? ''}`);
}

await onchain('A1', 'identity isolation: C has no quota', 'C', run1, { classification: 'SPONSOR_DECLINED', feePaidBy: 'sender', aUnchanged: true, bUnchanged: true });
await onchain('A2', 'call isolation: A uses selector ping()', 'A', ping, { classification: 'SPONSOR_DECLINED', feePaidBy: 'sender', aUnchanged: true, bUnchanged: true });

const DECLINED = { classification: 'SPONSOR_DECLINED', feePaidBy: 'sender', aUnchanged: true, bUnchanged: true };
await onchain('A3', 'gas cap: gasLimit one above maxGasLimitPerTx', 'A', run1, DECLINED, { gasLimit: maxGas + 1n });
await onchain('A5', 'value: A attaches 1 wei', 'A', run1, DECLINED, { value: 1n });
await onchain('A6', "payerData spoof: C claims A's address", 'C', run1, DECLINED, { payerData: ethers.AbiCoder.defaultAbiCoder().encode(['address'], [W.A.address]) });

if (want('A4')) { // A4: the sponsor's own read-only decisions for exact inputs
  const st = await chainState(provider, W.A.address); const R = await sponsor.remainingBudgetWei(W.A.address);
  const ask = (gasLimit, maxFeePerGas) => previewPayment(provider, { sender: W.A.address, nonce: st.nonce, gasLimit, maxFeePerGas, to, data: run1 });
  // exact: gasLimit * fee == R is not always expressible, so use the largest reserve <= R and the smallest > R at one gas limit
  const g = maxGas, fUnder = R / g, over = smallestOvershoot({ remainingWei: R, minGasLimit: gasRun1, maxGasLimit: maxGas, minFee: st.baseFeePerGas, maxFee: 10n ** 13n });
  if (over === null) { console.error('A4 skipped: no fee in range overshoots this budget'); }
  else {
  const under = await ask(g, fUnder), above = await ask(over.gasLimit, over.maxFeePerGas);
  report.cases.push({ id: 'A4', title: 'budget edge: largest reserve within the budget vs smallest overshoot', account: 'A', block: st.blockNumber, remainingWei: String(R),
    within: { gasLimit: String(g), maxFeePerGas: String(fUnder), reserveWei: String(g * fUnder), underByWei: String(R - g * fUnder), decision: under.decision },
    over: { gasLimit: String(over.gasLimit), maxFeePerGas: String(over.maxFeePerGas), reserveWei: String(over.reserveWei), overByWei: String(over.overWei), decision: above.decision },
    note: 'Preview only. These fee values are above the vault gas-price cap, so they test the policy arithmetic, not a broadcast.', pass: under.approved && above.decision === 'InsufficientBudget' });
  console.error(`A4 within=${under.decision} over(+${over.overWei} wei)=${above.decision}`);
  }
}

await onchain('B1', 'fee attribution: approved call whose target reverts', 'A', run0, { classification: 'APPROVED_TARGET_REVERTED', feePaidBy: 'sponsor', bUnchanged: true });

if (want('CTL')) { // control: B, sized by the helper
  const st = await chainState(provider, W.B.address); const R = await sponsor.remainingBudgetWei(W.B.address);
  const est = await estimateSponsoredGas(provider, { sender: W.B.address, to, data: run1, payer, ceiling: maxGas });
  const plan = fitGasLimit({ remainingWei: R, gasNeeded: est, baseFeePerGas: st.baseFeePerGas, maxGasLimitPerTx: maxGas });
  const before = await budgets();
  const c = { id: 'CTL', title: 'control: B runs one clean sponsored action', account: 'B', plan: { gasLimit: String(plan.gasLimit), maxFeePerGas: String(plan.maxFeePerGas), reserveWei: String(plan.reserveWei), fits: plan.fits }, budgetsBefore: before };
  if (broadcast && plan.fits) {
    c.result = await sendAndAttribute(provider, W.B, { nonce: st.nonce, gasLimit: plan.gasLimit, maxFeePerGas: plan.maxFeePerGas, to, data: run1, payer });
    c.budgetsAfter = await budgets();
    c.pass = c.result.classification === 'APPROVED_TARGET_OK' && c.result.feePaidBy === 'sponsor' && BigInt(before.B) - BigInt(c.budgetsAfter.B) === plan.reserveWei;
  }
  report.cases.push(c); console.error(`CTL ${broadcast ? (c.pass ? 'PASS' : 'FAIL') : 'preview fits=' + plan.fits} ${c.result?.hash ?? ''}`);
}

report.final = { budgets: await budgets(), balances: await balances() };
report.allPass = broadcast ? report.cases.every((c) => c.pass) : null;
report.only = only ? [...only] : null;
const stamp = report.generatedAt.replace(/[-:]/g, '').slice(0, 15);
const out = argv('out') || (broadcast ? `evidence/boundaries-${stamp}.json` : `evidence/dry-run-${stamp}.json`);
if (fs.existsSync(out)) { console.error(`${out} exists; pass a different --out`); process.exit(2); }
fs.writeFileSync(out, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ out, allPass: report.allPass, cases: report.cases.map((c) => ({ id: c.id, pass: c.pass ?? null, hash: c.result?.hash })) }, null, 2));
