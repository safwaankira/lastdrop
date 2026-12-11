import test from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import { fitGasLimit, actionsFor, reserveWei, smallestOvershoot, UNIT } from '../src/fit.mjs';
import { signSponsored, decodeSponsored } from '../src/tx53.mjs';

const GWEI = 10n ** 9n;

test('reserve units differ when maxFee is above the base fee', () => {
  const a = { gasLimit: 510000n, maxFeePerGas: 20n * GWEI, baseFeePerGas: GWEI };
  assert.equal(reserveWei({ ...a, unit: UNIT.LIMIT_X_MAXFEE }), 10200000n * GWEI);
  assert.equal(reserveWei({ ...a, unit: UNIT.LIMIT_X_EFFECTIVE }), 510000n * GWEI); // matches tx 0xc35bc0a6 on Atlantic
});

test('fit refuses instead of sending a transaction that would be declined', () => {
  const ok = fitGasLimit({ remainingWei: 41152n * GWEI, gasNeeded: 41152n, baseFeePerGas: GWEI });
  assert.equal(ok.fits, true); assert.equal(ok.actionsLeft, 1n);
  const no = fitGasLimit({ remainingWei: 41152n * GWEI - 1n, gasNeeded: 41152n, baseFeePerGas: GWEI });
  assert.equal(no.fits, false); assert.equal(no.reason, 'QUOTA_TOO_SMALL_FOR_NEXT_ACTION');
  const cap = fitGasLimit({ remainingWei: 10n ** 18n, gasNeeded: 300001n, baseFeePerGas: GWEI, maxGasLimitPerTx: 300000n });
  assert.equal(cap.reason, 'GAS_LIMIT_ABOVE_SPONSOR_CAP');
});

test('same budget, different gas settings', () => {
  const b = { remainingWei: 2n * 10n ** 16n, baseFeePerGas: GWEI };
  assert.equal(actionsFor({ ...b, gasLimit: 49383n, maxFeePerGas: 10n * GWEI }), 40n);
  assert.equal(actionsFor({ ...b, gasLimit: 41152n, maxFeePerGas: GWEI }), 486n);
});

test('smallestOvershoot lands just above the remaining quota', () => {
  const R = 19342187000000000n;
  const o = smallestOvershoot({ remainingWei: R, minGasLimit: 41152n, maxGasLimit: 300000n, minFee: GWEI, maxFee: 10n ** 12n });
  assert.ok(o.reserveWei > R && o.overWei <= 300000n);
});

test('0x53 envelope round-trips and recovers the sender', () => {
  const w = ethers.Wallet.createRandom();
  const tx = { chainId: 688689n, nonce: 7n, maxFeePerGas: GWEI, gasLimit: 41152n, to: '0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983', data: '0xa444f5e90000000000000000000000000000000000000000000000000000000000000001', payer: '0xfa219F1493D5ee63cEbC266327E40F0A299D431B' };
  const { raw } = signSponsored(tx, w);
  const d = decodeSponsored(raw);
  assert.equal(d.sender, w.address); assert.equal(d.payer, tx.payer); assert.equal(d.gasLimit, 41152n);
});

test('spec vector: sender digest of the proposal example', () => {
  const { raw } = { raw: '0x53f8aa82053980010a82c3508080826000c0941563915e194d8cfba1943570603f7606a3115508b8418db884349cab407ff72e20e2210dce9c197fb20972669e5229c63b6797a9786813be0756a50d40116344bea784813e3edc06c12297b69c28bb517609c3da324f0001a095792930f25103b264d0214d94b1474761e60ac682fcf4fb872025f7fc0464d0a04ada0eb20f64b5be56c19f9c34fcf026079129a9393da5d5171ab398a1d441eb' };
  const d = decodeSponsored(raw);
  assert.equal(d.sender.toLowerCase(), '0x19e7e376e7c213b7e7e7e46cc70a5dd086daff2a');
  assert.equal(ethers.keccak256(raw), '0xc66e09ea428485b2dbf61a7c74b39acaf302aa8670b3dd7d4f212c06709607fe');
});
