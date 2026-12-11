// npm run agent -- --account A --actions 12 --strategy exact-fit --cap 0.0005 [--broadcast] [--out evidence/x.json]
import fs from 'node:fs';
import { ethers } from 'ethers';
import { ADDR, loadEnv, makeProvider, wallet, cliErrors, UsageError } from '../src/config.mjs';
cliErrors();
import { appIface } from '../src/chain.mjs';
import { runSession } from '../src/agent.mjs';

const arg = (k, d = null) => { const i = process.argv.indexOf(`--${k}`); return i < 0 ? d : process.argv[i + 1]; };
const env = loadEnv(); const provider = makeProvider(env);
const w = wallet(env, arg('account', 'A'));
const n = Number(arg('actions', '3'));
const actions = Array.from({ length: n }, (_, i) => ({ to: ADDR.referenceApp, data: appIface.encodeFunctionData('run', [i + 1]) }));
const cap = arg('cap'); const out = arg('out');
const session = await runSession({ provider, wallet: w, actions, strategy: arg('strategy', 'exact-fit'), sessionCapWei: cap ? ethers.parseEther(cap) : null, broadcast: process.argv.includes('--broadcast'), log: (s) => console.error(JSON.stringify(s)) });
const json = JSON.stringify(session, null, 2);
if (out) fs.writeFileSync(out, json + '\n');
const { steps, ...summary } = session;
console.log(JSON.stringify(summary, null, 2));
