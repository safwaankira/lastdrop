// Read-only: how many identical run(1) actions does a ChallengeSponsor budget buy under each way of setting gas?
//   npm run plan -- <address>                 uses that address's remaining budget
//   npm run plan -- <address> --budget 0.01   uses a stated budget instead (the address only supplies the gas estimate)
import { ethers } from 'ethers';
import { ADDR, loadEnv, makeProvider, cliErrors, UsageError } from '../src/config.mjs';
cliErrors();
import { actionsFor } from '../src/fit.mjs';
import { appIface, challengeSponsor, estimateSponsoredGas } from '../src/chain.mjs';

const env = loadEnv(); const provider = makeProvider(env);
const args = process.argv.slice(2); const bi = args.indexOf('--budget');
const stated = bi < 0 ? null : ethers.parseEther(args[bi + 1]);
const sender = args.find((a) => a.startsWith('0x')) || (env.PRIVATE_KEY_A ? new ethers.Wallet(env.PRIVATE_KEY_A).address : null);
if (!sender) throw new UsageError('usage: npm run plan -- <address> [--budget <PHRS>]   (or set PRIVATE_KEY_A in .env)');
const data = appIface.encodeFunctionData('run', [1]);
const [block, gasPrice, fee, onchain] = await Promise.all([provider.getBlock('latest'), provider.send('eth_gasPrice', []), provider.getFeeData(), challengeSponsor(provider).remainingBudgetWei(sender)]);
const est = await estimateSponsoredGas(provider, { sender, to: ADDR.referenceApp, data, payer: ADDR.challengeSponsor });
if (est === null) { console.log(JSON.stringify({ sender, remainingWei: String(onchain), note: 'no estimate: this sender has no quota on ChallengeSponsor' })); process.exit(0); }
const budget = stated ?? onchain, base = block.baseFeePerGas, gp = BigInt(gasPrice);
const rows = [
  ['kit-sizer: estimate + 20%, max(1 gwei, eth_gasPrice)', (est * 120n + 99n) / 100n, gp > 10n ** 9n ? gp : 10n ** 9n],
  ['ethers-default: estimate, getFeeData().maxFeePerGas', est, fee.maxFeePerGas],
  ['exact-fit: estimate, base fee', est, base],
].map(([how, gasLimit, maxFeePerGas]) => ({ how, gasLimit: String(gasLimit), maxFeePerGas: String(maxFeePerGas), reserveWei: String(gasLimit * maxFeePerGas), actions: String(actionsFor({ remainingWei: budget, gasLimit, maxFeePerGas, baseFeePerGas: base })) }));
console.log(JSON.stringify({ sender, block: block.number, budgetWei: String(budget), budgetSource: stated ? 'stated with --budget' : 'remainingBudgetWei on-chain', gasEstimate: String(est), rows }, null, 2));
