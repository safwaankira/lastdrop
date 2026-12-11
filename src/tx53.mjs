// Pharos sponsored transaction (EIP-2718 type 0x53), written from
// PharosNetwork/pharos-proposal proposals/sponsored_transaction.md.
import { ethers } from 'ethers';

const q = (v) => ethers.toBeArray(BigInt(v)); // RLP scalar: minimal big-endian, 0 -> empty

/** The 11 fields the sender signs, in spec order. */
export function unsignedFields(tx) {
  return [
    q(tx.chainId), q(tx.nonce), q(tx.maxPriorityFeePerGas ?? 0), q(tx.maxFeePerGas), q(tx.gasLimit),
    tx.to ?? '0x', q(tx.value ?? 0), tx.data ?? '0x', [], tx.payer, tx.payerData ?? '0x',
  ];
}

export function senderDigest(tx) {
  return ethers.keccak256(ethers.concat(['0x53', ethers.encodeRlp(unsignedFields(tx))]));
}

/** Signs as sender. Returns the raw 14-field envelope and its hash. */
export function signSponsored(tx, wallet) {
  const fields = unsignedFields(tx);
  const sig = wallet.signingKey.sign(senderDigest(tx));
  const raw = ethers.concat(['0x53', ethers.encodeRlp([...fields, q(sig.yParity), q(sig.r), q(sig.s)])]);
  return { raw, hash: ethers.keccak256(raw) };
}

/** Decodes a raw 0x53 envelope and recovers the sender. */
export function decodeSponsored(raw) {
  const bytes = ethers.getBytes(raw);
  if (bytes[0] !== 0x53) throw new Error('not a 0x53 transaction');
  const f = ethers.decodeRlp(ethers.hexlify(bytes.slice(1)));
  if (f.length !== 14) throw new Error(`expected 14 fields, got ${f.length}`);
  const n = (h) => (h === '0x' ? 0n : BigInt(h));
  const tx = {
    chainId: n(f[0]), nonce: n(f[1]), maxPriorityFeePerGas: n(f[2]), maxFeePerGas: n(f[3]), gasLimit: n(f[4]),
    to: f[5] === '0x' ? null : ethers.getAddress(f[5]), value: n(f[6]), data: f[7], payer: ethers.getAddress(f[9]), payerData: f[10],
  };
  const sig = ethers.Signature.from({ yParity: Number(n(f[11])), r: ethers.zeroPadValue(f[12], 32), s: ethers.zeroPadValue(f[13], 32) });
  tx.sender = ethers.recoverAddress(senderDigest(tx), sig);
  return tx;
}
