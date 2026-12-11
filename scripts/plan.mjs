// Read-only: how many identical actions does an account's remaining quota buy under each way of setting gas?
import { ethers } from 'ethers';
import { ADDR, loadEnv, makeProvider } from '../src/config.mjs';
import { actionsFor } from '../src/fit.mjs';
import { appIface, challengeSponsor, estimateSponsoredGas } from '../src/chain.mjs';

const env = loadEnv(); const provider = makeProvider(env);
const sender = process.argv[2] || (env.PRIVATE_KEY_A ? new ethers.Wallet(env.PRIVATE_KEY_A).address : null);
if (!sender) { console.error('usage: npm run plan -- <address>'); process.exit(1); }
const data = appIface.encodeFunctionData('run', [1]);
const [block, gasPrice, remaining] = await Promise.all([provider.getBlock('latest'), provider.send('eth_gasPrice', []), challengeSponsor(provider).remainingBudgetWei(sender)]);
const est = await estimateSponsoredGas(provider, { sender, to: ADDR.referenceApp, data, payer: ADDR.challengeSponsor });
if (est === null) { console.log(JSON.stringify({ sender, remainingWei: String(remaining), note: 'no estimate: this sender has no quota on ChallengeSponsor' })); process.exit(0); }
const base = block.baseFeePerGas, padded = (est * 12000n + 9999n) / 10000n;
const rows = [
  ['eth_gasPrice + 20% gas pad', padded, BigInt(gasPrice)],
  ['2x base fee + 20% gas pad', padded, base * 2n],
  ['base fee + 20% gas pad', padded, base],
  ['exact-fit (estimate, base fee)', est, base],
].map(([how, gasLimit, maxFeePerGas]) => ({ how, gasLimit: String(gasLimit), maxFeePerGas: String(maxFeePerGas), actions: String(actionsFor({ remainingWei: remaining, gasLimit, maxFeePerGas, baseFeePerGas: base })) }));
console.log(JSON.stringify({ sender, block: block.number, remainingWei: String(remaining), gasEstimate: String(est), rows }, null, 2));
