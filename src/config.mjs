import fs from 'node:fs';
import { ethers } from 'ethers';

export const CHAIN_ID = 688689n;
export const ADDR = {
  challengeSponsor: '0xfa219F1493D5ee63cEbC266327E40F0A299D431B',
  faucetSponsor: '0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356',
  referenceApp: '0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983',
};
export const EXPLORER = 'https://atlantic.pharosscan.xyz';

/** Reads KEY=VALUE lines from the file named by LASTDROP_ENV (default ./.env) without printing them. */
export function loadEnv() {
  const file = process.env.LASTDROP_ENV || '.env';
  const env = { ...process.env };
  if (fs.existsSync(file)) {
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && !(m[1] in process.env)) env[m[1]] = m[2];
    }
  }
  return env;
}

export function makeProvider(env = loadEnv()) {
  const url = env.PHAROS_RPC_URL || 'https://atlantic.dplabs-internal.com';
  return new ethers.JsonRpcProvider(url, Number(CHAIN_ID), { staticNetwork: true });
}

export function wallet(env, name) {
  const key = env[`PRIVATE_KEY_${name}`];
  if (!key) throw new Error(`PRIVATE_KEY_${name} is not set (see .env.example)`);
  return new ethers.Wallet(key.startsWith('0x') ? key : `0x${key}`);
}
