// Read-only account and quota snapshot at a block (default: latest).
//   node scripts/snapshot.mjs [--block N] [--out file] 0xA 0xB 0xC     (addresses default to the keys in .env)
import fs from 'node:fs';
import { ethers } from 'ethers';
import { ADDR, loadEnv, makeProvider, cliErrors, UsageError } from '../src/config.mjs';
cliErrors();
import { challengeSponsor } from '../src/chain.mjs';

const env = loadEnv(); const provider = makeProvider(env);
const args = process.argv.slice(2); const opt = (k) => { const i = args.indexOf(`--${k}`); return i < 0 ? null : args[i + 1]; };
let addrs = args.filter((a) => /^0x[0-9a-fA-F]{40}$/.test(a));
if (!addrs.length) addrs = ['A', 'B', 'C'].filter((k) => env[`PRIVATE_KEY_${k}`]).map((k) => new ethers.Wallet(env[`PRIVATE_KEY_${k}`]).address);
if (!addrs.length) throw new UsageError('No accounts: pass addresses, or set PRIVATE_KEY_A / _B / _C in .env.');
const block = opt('block') ? Number(opt('block')) : await provider.getBlockNumber();
const sponsor = challengeSponsor(provider);
const header = await provider.getBlock(block);
const accounts = [];
for (const [i, a] of addrs.entries()) {
  accounts.push({ label: 'ABC'[i] ?? String(i), address: a,
    nonce: await provider.getTransactionCount(a, block), balanceWei: String(await provider.getBalance(a, block)),
    challengeSponsorBudgetWei: String(await sponsor.remainingBudgetWei(a, { blockTag: block })) });
}
const snap = { block, blockTime: new Date(header.timestamp * 1000).toISOString(), sponsor: ADDR.challengeSponsor, accounts };
if (opt('out')) fs.writeFileSync(opt('out'), JSON.stringify(snap, null, 2) + '\n');
console.log(JSON.stringify(snap, null, 2));
