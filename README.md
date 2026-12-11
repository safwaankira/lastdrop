# Last Drop

An agent loop for Pharos native sponsored transactions (type `0x53`) that sizes every transaction to the quota it has left, and stops with a named reason instead of sending one the sponsor would decline.

**Measured on Atlantic, same account, same 0.0005 PHRS session cap, same call:** a default client completed **1** sponsored action. Last Drop completed **12**. Neither had a transaction declined.

Track 3 (minimal gasless agent loop) of the Build Gasless on Pharos challenge. Chain ID 688689.

## Why this matters

A sponsor cannot see `gasUsed` inside `willPay`, so it reserves quota upfront from fields the sender chooses. ChallengeSponsor reserves `gasLimit × maxFeePerGas`. A client that pads gas by 20% and takes `eth_gasPrice` (10 gwei on Atlantic, where the base fee is 1 gwei) reserves 12 times more quota per action than the call needs. The sponsor's pool is charged only `gasUsed × effectiveGasPrice`, so the extra reservation buys nothing: it just ends the session early.

And when the quota does run out, a declined `0x53` is still included and the **sender** pays for it, while the receipt's `payer` field keeps naming the sponsor. An agent with little or no balance should never find the quota edge by hitting it.

| How gas is set for `run(1)` | gasLimit | maxFeePerGas | Actions from A's 0.02 PHRS budget |
| :--- | ---: | ---: | ---: |
| `eth_gasPrice`, estimate + 20% | 49,383 | 10 gwei | 40 |
| 2× base fee, estimate + 20% | 49,383 | 2 gwei | 202 |
| base fee, estimate + 20% | 49,383 | 1 gwei | 404 |
| **exact-fit: estimate, base fee** | 41,152 | 1 gwei | **486** |

These counts come from `npm run plan`, which is read-only. The two session rows below were sent on-chain.

## Quick start

```bash
npm ci
npm test                         # offline: fit maths, 0x53 encoding, the proposal's test vector
cp .env.example .env             # add PRIVATE_KEY_A / _B / _C for your own Atlantic accounts
npm run plan                     # read-only: actions your quota buys under each gas setting
npm run agent -- --account A --actions 5                 # dry run, sends nothing
npm run agent -- --account A --actions 5 --broadcast     # sends up to 5 sponsored actions
npm run verify                   # dry run of every boundary case
npm run verify -- --broadcast    # sends them and writes evidence/boundaries.json
```

Everything is a dry run until `--broadcast` is passed. The only dependency is `ethers` 6.17.0. Use a ZAN or Alchemy RPC URL in `.env` for repeated runs; the public RPC allows 500 requests per 5 minutes.

## The loop

1. **Activation check.** A sender with nonce 0 and no balance does not exist on Atlantic yet. The loop stops with `NEEDS_ONE_TIME_ACTIVATION` and says to fund the address once.
2. **Quota check.** Reads `remainingBudgetWei(sender)`. Zero stops with `NO_SPONSOR_QUOTA` before anything is signed.
3. **Preflight.** `eth_call` on the target (a call that would revert is never sent, because an approved revert still spends quota), then `eth_estimateGas` with the `payer` field so the estimate includes `willPay`.
4. **Fit.** `fitGasLimit()` sets `gasLimit` to the estimate and `maxFeePerGas` to the base fee, and answers `fits: false` if the reservation exceeds what is left.
5. **Sponsor preview.** Asks the sponsor's read-only `checkPayment` for the exact fields about to be signed.
6. **Send and attribute.** Signs the 14-field envelope, waits for the receipt, and reads who paid from the sender's balance at block N-1 and N.
7. **Stop with a reason:** `ALL_ACTIONS_DONE`, `SESSION_CAP_REACHED`, `QUOTA_EXHAUSTED`, `NO_SPONSOR_QUOTA`, `TARGET_WOULD_REVERT`, `SPONSOR_WOULD_DECLINE` or `UNEXPECTED_RESULT`. On exhaustion it lists the fallbacks: wait, stop, or self-pay, and offers self-pay only when the sender's balance covers it.

No model is called anywhere. The session cap (`--cap`) is enforced in `src/agent.mjs` before each send.

## Reuse it

`src/fit.mjs` has no chain dependency:

```js
import { fitGasLimit, UNIT } from './src/fit.mjs';
const plan = fitGasLimit({ remainingWei, gasNeeded, baseFeePerGas, maxGasLimitPerTx: 300000n, unit: UNIT.LIMIT_X_MAXFEE });
if (!plan.fits) handle(plan.reason); // QUOTA_TOO_SMALL_FOR_NEXT_ACTION | GAS_LIMIT_ABOVE_SPONSOR_CAP
```

It supports both accounting units seen on Atlantic: `limit-x-maxfee` (ChallengeSponsor, from its source) and `limit-x-effective` (FaucetSponsor, measured below). `src/tx53.mjs` is a standalone `0x53` signer and decoder that reproduces the proposal's test vector.

| File | What it holds |
| :--- | :--- |
| [src/fit.mjs](src/fit.mjs) | `fitGasLimit`, `actionsFor`, `reserveWei`, `smallestOvershoot` |
| [src/agent.mjs](src/agent.mjs) | the loop, stop reasons, fallbacks, session cap |
| [src/chain.mjs](src/chain.mjs) | sponsor preview, sponsored gas estimate, send, balance-delta attribution |
| [src/tx53.mjs](src/tx53.mjs) | type `0x53` encode, sign, decode |
| [scripts/verify-boundaries.mjs](scripts/verify-boundaries.mjs) | the boundary cases below |

## On-chain evidence (Atlantic, 11 Dec 2026)

Sponsor: ChallengeSponsor `0xfa219F1493D5ee63cEbC266327E40F0A299D431B`. Target: ReferenceApp `0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983`. Raw records are in [evidence/](evidence/).

### Initial snapshot (block 34369562)

| Account | Address | ChallengeSponsor budget | Balance |
| :--- | :--- | ---: | ---: |
| A | `0x821B0bA7Ab9100cf81cfbE7B19dFb919aF3Eb44D` | 0.018971 | 0.019979 |
| B | `0xc7DC0001fe81A62Ba6bF1ACCBf28EE121A5919Da` | 0.01 | 0.019979 |
| C | `0xa21110E1eE010B70EbB5C7905Bb5Dc171B296562` | 0 | 0.019944 |

A started the day at 0.02 PHRS; the two sessions and one first test below ran before this snapshot.

### Two sessions, one cap

| Session | Actions completed | Quota reserved | Declined | Sender paid | Stop reason | Transactions |
| :--- | ---: | ---: | ---: | ---: | :--- | :--- |
| default client | 1 | 0.000494 | 0 | 0 | `SESSION_CAP_REACHED` | [`0xf184a06e…`](https://atlantic.pharosscan.xyz/tx/0xf184a06eded21aba3fd474e06f9aeec1dc31d924346477caf6f3ee7d5c18b010) |
| Last Drop | 12 | 0.000494 | 0 | 0 | `SESSION_CAP_REACHED` | [`0x255298ac…`](https://atlantic.pharosscan.xyz/tx/0x255298acc87157bdb2f8305844ac5a8ba4cb1c9b25460f6032ae7beac467739a) [`0x448fef7d…`](https://atlantic.pharosscan.xyz/tx/0x448fef7d7a337a9d745b66c91f0415a379d70ab1530660b7d719c4c59f2fc0c5) [`0xc7be3ffd…`](https://atlantic.pharosscan.xyz/tx/0xc7be3ffd4881fe74f7924dd68ded369e6bd77a2406d3f0dc79e0e0a8802171fd) [`0x26204a30…`](https://atlantic.pharosscan.xyz/tx/0x26204a30f389649a6994276757b416669a2af3ceff3925debdb9606a84d15eae) [`0x5ab47df2…`](https://atlantic.pharosscan.xyz/tx/0x5ab47df274d59f96c98b671e60112e12c72942fe7493d53ec63f46a1d9456b75) [`0x5bf54aba…`](https://atlantic.pharosscan.xyz/tx/0x5bf54aba01e3e45d498c8dcd1c784c06441e5b48facfae70059a4fd2b8e5f36b) [`0xcba50f31…`](https://atlantic.pharosscan.xyz/tx/0xcba50f319236514909ba07da5c01e27e89e8a72ef5d3650cdff23f17abf6e548) [`0xa863f6ff…`](https://atlantic.pharosscan.xyz/tx/0xa863f6ff4bf94eb75460b78d2a291e3b5e2bfeb8a9b99ef699ae1f9a3f2e3a7c) [`0x0911d69a…`](https://atlantic.pharosscan.xyz/tx/0x0911d69ae6b317203835bd0d2dffdbf70aaea30d46d8363f00cb084e40a520d4) [`0x09ca7e84…`](https://atlantic.pharosscan.xyz/tx/0x09ca7e848fd2236e0562d4aac56e40f5c7aa3102488d54f4d337e75ae0864ce0) [`0xb54744eb…`](https://atlantic.pharosscan.xyz/tx/0xb54744eb3f9c2e26c2c040c832021392c41502b52b1c5eafc4f1263bb34821ec) [`0xe1df56e0…`](https://atlantic.pharosscan.xyz/tx/0xe1df56e0166d86f77dc2062bcfcbbdcb6a21caff843f90faf754f6f1bccc81e3) |

Every one of the 13 transactions used 34,266 gas. The default client reserved 493,830 gwei of quota for it; Last Drop reserved 41,152.

### Boundary cases

| ID | Case | Result | Fee paid by | A budget | B budget | Evidence |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| A1 | Identity isolation: C (no quota) names the sponsor | declined, included, status 0 | sender C, 28612000000000 wei | unchanged | unchanged | [`0xc665b86d…`](https://atlantic.pharosscan.xyz/tx/0xc665b86d9d2554e0f9a43cd82d3f230145a82b3031e7c693c2fe4a8ea0f16fe9) |
| A2 | Call isolation: A swaps the selector to `ping()` | declined, included, status 0 | sender A, 27983000000000 wei | unchanged | unchanged | [`0xac0d6925…`](https://atlantic.pharosscan.xyz/tx/0xac0d6925907b774f8050a7eb69e67d0fbd56fbf06edf1b010545beee4d8b0bf9) |
| A3 | Gas cap: gasLimit 300,001 vs 300,000 | `GasLimitTooHigh` vs `Approved` | n/a | n/a | n/a | preview at block 34369585 |
| A4 | Budget edge: reserve 100000 wei under vs 5 wei over the remaining budget | `Approved` vs `InsufficientBudget` | n/a | n/a | n/a | preview at block 34369585 |
| B1 | Fee attribution: A calls `run(0)`, approved, target reverts | status 0, quota reserved 41152000000000 wei | sponsor (A paid 0) | reduced by the reserve | unchanged | [`0x4214a4c8…`](https://atlantic.pharosscan.xyz/tx/0x4214a4c888e8200a164b6eb5baf4d01ffd34d2e06cd1bfbf93b08ebb5f59168d) |
| CTL | Control: B runs `run(1)` sized by `fitGasLimit` | status 1 | sponsor (B paid 0) | unchanged | reduced by exactly 41152000000000 wei | [`0x8c7b93f8…`](https://atlantic.pharosscan.xyz/tx/0x8c7b93f82fea9a97ffc67773422a02db1d5e2ea8b48407b386615db56f1f01a0) |

A3 and A4 are the sponsor's own `checkPayment` answers for stated inputs. A4 is preview-only on purpose: reaching it on-chain would mean draining a budget that cannot be topped up, and its fee values sit above the vault's gas-price cap.

### Final snapshot (block 34369605)

| Account | ChallengeSponsor budget | Balance |
| :--- | ---: | ---: |
| A | 0.01893 | 0.019951 |
| B | 0.009959 | 0.019979 |
| C | 0 | 0.019916 |

### The quota edge on FaucetSponsor, to one gas unit

Run from account C against FaucetSponsor `0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356` (daily allowance 0.01 PHRS), the only sponsor where an allowance could be used up without spending a fixed budget.

| Step | gasLimit | maxFeePerGas | Result | Sender paid | Transaction |
| :--- | ---: | ---: | :--- | ---: | :--- |
| valid sponsored | 100,000 | 1 gwei | approved: 100000000000000 reserved, 9900000000000000 left | 0 wei | [`0x18db2b6c…`](https://atlantic.pharosscan.xyz/tx/0x18db2b6c7077856c245f28adf69dda156e6cf14c94de44ccd02b61c492077bed) |
| over daily quota (reserve 0.0102 > 0.01) | 510,000 | 20 gwei | approved: 510000000000000 reserved, 9390000000000000 left (maxFee was 20 gwei: reserve used the 1 gwei effective price) | 0 wei | [`0xc35bc0a6…`](https://atlantic.pharosscan.xyz/tx/0xc35bc0a66c8019f85e67bf379dbc0d9f3a43f761e1fc9331f9ebbf750e12e6a3) |
| drain quota to 0.00039 (gasLimit 9,000,000) | 9,000,000 | 1 gwei | approved: 9000000000000000 reserved, 390000000000000 left | 0 wei | [`0xb268498b…`](https://atlantic.pharosscan.xyz/tx/0xb268498b1cc212b073472c3b6b0412e591b8548402c0d8f78859e33ca79a53bf) |
| 1 gas over remaining quota (390,001) | 390,001 | 1 gwei | declined, included: declined: 390001 gas x 1 gwei is 1 gwei-gas above what was left | 34872000000000 wei | [`0x48a1b27d…`](https://atlantic.pharosscan.xyz/tx/0x48a1b27d24ab1c1de2328dfb4476eddf41a36f18bb2591bb7a67a197e29dacea) |
| exactly remaining quota (390,000) | 390,000 | 1 gwei | approved: 390000000000000 reserved, 0 left | 0 wei | [`0xf6771828…`](https://atlantic.pharosscan.xyz/tx/0xf6771828687ef3ded0bda8322bf00bf3fd39c4e8ad48e2bc53e169a4fee3201e) |

With 390,000 gwei of allowance left, 390,001 gas was declined and 390,000 was approved. The second row set `maxFeePerGas` to 20 gwei and was still charged at 1 gwei, so FaucetSponsor reserved `gasLimit × effective price` here, unlike ChallengeSponsor.

## Fee attribution

Fees are attributed from the sender's balance at the block before the receipt and at the receipt block, never from `receipt.payer` and never from the shared vault.

- **Approved, target succeeds** (CTL, all 13 session transactions): sender balance change 0. The sponsor's vault settles `gasUsed × effectiveGasPrice` (34,266 gwei per action), while the sender's quota drops by the upfront reserve (41,152 gwei at exact fit).
- **Approved, target reverts** (B1): the receipt has status 0 and a `QuotaReserved` log. A's balance change is 0 and A's budget drops by the full reserve. The sponsor paid for a call that did nothing, which is documented protocol behaviour.
- **Declined by the sponsor** (A1, A2, the 390,001 row): the receipt has status 0 and no `QuotaReserved` log. The sender's balance drops by exactly `gasUsed × effectiveGasPrice` and no budget moves. `receipt.payer` still shows the sponsor's address in all three.
- **B's reserved quota stayed intact** through A1, A2 and B1 (`budgetsBefore.B === budgetsAfter.B` in each record) and moved only for B's own control transaction.

A status-0 receipt alone cannot tell the second case from the third. The `QuotaReserved` log and the sender's balance can.

## Expected behaviour, not vulnerabilities

Nothing here is reported as a vulnerability. Two observations differ from the draft proposal and are recorded as such:

- The proposal says a transaction whose payer authorization fails is invalid and commits no fee charge. On Atlantic it is included with status 0 and the sender is charged. The challenge guide states this.
- The receipt's `payer` field names the requested payer even when the sender paid.

Both were published first by [ELLA0VICTOR/silo](https://github.com/ELLA0VICTOR/silo); the transactions above reproduce them independently.

## Limits

- The agent's action here is `ReferenceApp.run(n)`, the only call ChallengeSponsor allows. Any `{ to, data }` list works against a sponsor that allows it.
- `gasLimit` equal to the node's estimate succeeded in 14 of 14 sponsored calls. A call whose gas use depends on state that changes between estimate and inclusion needs a margin; pass a larger `gasNeeded`.
- A preview that approves can still be declined if another transaction from the same sender lands first. The loop sends one transaction at a time for that reason.
- The concurrent-request bonus case is not attempted.
- FaucetSponsor's accounting unit is inferred from five transactions, not from source.

## Built with

Written for this challenge between 8 and 11 Dec 2026. The transaction format follows [PharosNetwork/pharos-proposal](https://github.com/PharosNetwork/pharos-proposal/blob/main/proposals/sponsored_transaction.md). Contract addresses, the `checkPayment` interface and the `payer` field for `eth_estimateGas` were read from the organiser's [starter kit](https://github.com/code-tsao/pharos-sponsored-tx-challenge-starter-kit); no code was copied from it. Built with AI coding assistance. MIT licence.
