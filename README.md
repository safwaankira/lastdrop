# Last Drop

An agent loop for Pharos native sponsored transactions (type `0x53`) that sizes each transaction to the quota it has left, and stops with a named reason instead of sending one the sponsor would decline.

**Measured on Atlantic: same account, same call, same 0.0005 PHRS session cap.**

| Gas sizing | Sponsored actions completed |
| :--- | ---: |
| Challenge starter kit's sizer (estimate + 20%, `eth_gasPrice`) | 1 |
| Stock ethers v6 fee data (estimate, 2 gwei) | 6 |
| Last Drop (estimate, base fee) | **12** |

No transaction in any of the three sessions was declined. All 19 used 34,266 gas.

Track 3 (minimal gasless agent loop) of the Build Gasless on Pharos challenge. Chain ID 688689.

## What this adds

The starter kit's notes already say that ChallengeSponsor reserves `gasLimit × maxFeePerGas` upfront and that an inflated `gasLimit` wastes quota. Last Drop adds three things on top of that:

- **The fee is the larger lever.** On Atlantic the base fee is 1 gwei, `eth_gasPrice` returns 10 gwei and ethers suggests a 2 gwei `maxFeePerGas`. A sender who copies either into a sponsored transaction reserves 12 or 2 times the quota per action, for the same gas used. `fitGasLimit()` sets `maxFeePerGas` to the base fee and `gasLimit` to the node's estimate.
- **A loop that stops before the edge.** A declined `0x53` is still included and the sender pays for it, so an agent should not find the end of its quota by hitting it. The loop checks the quota, the target call and the sponsor's own preview before signing, and returns one of nine named stop reasons with the fallbacks that are actually available.
- **Measured numbers** for all of the above, with every transaction linked below.

## Check it in a minute, no keys needed

```bash
npm ci && npm test
node scripts/snapshot.mjs --block 34367563 0x821B0bA7Ab9100cf81cfbE7B19dFb919aF3Eb44D 0xc7DC0001fe81A62Ba6bF1ACCBf28EE121A5919Da 0xa21110E1eE010B70EbB5C7905Bb5Dc171B296562
npm run plan -- 0x821B0bA7Ab9100cf81cfbE7B19dFb919aF3Eb44D --budget 0.01
```

The first line runs the offline tests. The second re-reads the initial snapshot from chain history. The third recomputes the sizing table from a live gas estimate. All three are read-only.

## Quick start

```bash
npm ci
npm test                                   # offline: fit maths, 0x53 encoding, the proposal's test vector
cp .env.example .env                       # PRIVATE_KEY_A / _B / _C for your Atlantic accounts
npm run snapshot                           # read-only: nonce, balance and ChallengeSponsor budget of A, B, C
npm run plan -- --budget 0.01              # read-only: actions a 0.01 PHRS budget buys under each sizing
npm run agent -- --account A --actions 5                # dry run, sends nothing
npm run agent -- --account A --actions 5 --broadcast    # sends up to 5 sponsored actions
npm run verify                             # dry run of every boundary case
npm run verify -- --broadcast              # sends them, writes evidence/boundaries-<time>.json
```

Everything is a dry run until `--broadcast` is passed. The only dependency is `ethers` 6.17.0. Set a ZAN or Alchemy URL as `PHAROS_RPC_URL` for repeated runs; the challenge guide gives the public RPC's limit as 500 requests per 5 minutes.

**What a reviewer's accounts need.** A and B each need a ChallengeSponsor budget and C needs none, the roles the challenge guide gives its A/B/C accounts. `npm run verify` checks this first and exits if it does not hold. A full `--broadcast` run reserves one action of quota from A (41,152 gwei) and one from B; the five declined cases cost the sender about 28,000 gwei of gas each and no quota. Evidence files are never overwritten.

### `npm run plan -- --budget 0.01`

| Sizing | gasLimit | maxFeePerGas | Reserve per action | Actions from 0.01 PHRS |
| :--- | ---: | ---: | ---: | ---: |
| kit-sizer | 49,383 | 10 gwei | 493,830 gwei | 20 |
| ethers-default | 41,152 | 2 gwei | 82,304 gwei | 121 |
| exact-fit | 41,152 | 1 gwei | 41,152 gwei | 243 |

This table is arithmetic on a stated budget and a live gas estimate; it sends nothing. Without `--budget` the command uses the address's current remaining budget, so its counts will differ. The session table further down is what was actually sent.

## The loop

1. **Activation check.** A sender with nonce 0 and no balance does not exist on Atlantic yet. Stops with `NEEDS_ONE_TIME_ACTIVATION` and says to fund the address once.
2. **Quota check.** Reads `remainingBudgetWei(sender)`. Zero stops with `NO_SPONSOR_QUOTA` before anything is signed.
3. **Preflight.** `eth_call` on the target (a call that would revert is not sent, because an approved revert still spends quota), then `eth_estimateGas` with the `payer` field so the estimate includes `willPay`.
4. **Fit.** `fitGasLimit()` returns the reservation, or `fits: false` with a reason if it exceeds what is left.
5. **Sponsor preview.** Asks the sponsor's read-only `checkPayment` about the exact fields about to be signed.
6. **Send and attribute.** Signs the 14-field envelope, waits for the receipt, and reads who paid from the sender's balance at block N-1 and block N.
7. **Stop with a reason:** `ALL_ACTIONS_DONE`, `SESSION_CAP_REACHED`, `QUOTA_EXHAUSTED`, `NO_SPONSOR_QUOTA`, `NEEDS_ONE_TIME_ACTIVATION`, `TARGET_WOULD_REVERT`, `SPONSOR_WOULD_DECLINE`, `RPC_ERROR` or `UNEXPECTED_RESULT`. On exhaustion it lists the fallbacks (wait, stop, self-pay) and offers self-pay only when the sender's balance covers it.

A simulation counts as a revert or a decline only when the node answers "execution reverted"; any other failure (rate limit, timeout, bad URL) stops with `RPC_ERROR`. No model is called anywhere; the rules decide. The session cap (`--cap`) is enforced in `src/agent.mjs` before each send.

## Reuse it

`src/fit.mjs` has no chain dependency:

```js
import { fitGasLimit, UNIT } from './src/fit.mjs';
const plan = fitGasLimit({ remainingWei, gasNeeded, baseFeePerGas, maxGasLimitPerTx: 300000n, unit: UNIT.LIMIT_X_MAXFEE });
if (!plan.fits) handle(plan.reason); // QUOTA_TOO_SMALL_FOR_NEXT_ACTION | GAS_LIMIT_ABOVE_SPONSOR_CAP
```

| File | What it holds |
| :--- | :--- |
| [src/fit.mjs](src/fit.mjs) | `fitGasLimit`, `actionsFor`, `reserveWei`, `smallestOvershoot` |
| [src/agent.mjs](src/agent.mjs) | the loop, stop reasons, fallbacks, session cap, the two baseline sizings |
| [src/chain.mjs](src/chain.mjs) | sponsor preview, sponsored gas estimate, send, balance-delta attribution |
| [src/tx53.mjs](src/tx53.mjs) | type `0x53` encode, sign, decode; reproduces the proposal's test vector |
| [scripts/verify-boundaries.mjs](scripts/verify-boundaries.mjs) | the boundary cases below |
| [scripts/snapshot.mjs](scripts/snapshot.mjs) | account and quota snapshot at any block |

## On-chain evidence (Atlantic, 11 Dec 2026)

Sponsor: ChallengeSponsor `0xfa219F1493D5ee63cEbC266327E40F0A299D431B`. Target: ReferenceApp `0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983`. Raw records are in [evidence/](evidence/).

### Initial snapshot: block 34367563, before any transaction below

| Account | Address | Nonce | ChallengeSponsor budget | Balance |
| :--- | :--- | ---: | ---: | ---: |
| A | `0x821B0bA7Ab9100cf81cfbE7B19dFb919aF3Eb44D` | 1 | 0.02 | 0.019979 |
| B | `0xc7DC0001fe81A62Ba6bF1ACCBf28EE121A5919Da` | 1 | 0.01 | 0.019979 |
| C | `0xa21110E1eE010B70EbB5C7905Bb5Dc171B296562` | 1 | 0 | 0.019979 |

Read from chain history with `node scripts/snapshot.mjs --block 34367563`. Balances and budgets are in PHRS.

### Three sessions, one 0.0005 PHRS cap, account A

| Sizing | gasLimit | maxFeePerGas | Reserve per action (gwei) | Actions | Quota reserved | Declined | Transactions |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | :--- |
| kit-sizer | 49383 | 10 gwei | 493,830 | **1** | 0.000494 | 0 | [`0xf184a06e…`](https://atlantic.pharosscan.xyz/tx/0xf184a06eded21aba3fd474e06f9aeec1dc31d924346477caf6f3ee7d5c18b010) |
| ethers-default | 41152 | 2 gwei | 82,304 | **6** | 0.000494 | 0 | [`0xa61d90f7…`](https://atlantic.pharosscan.xyz/tx/0xa61d90f765422e173b6a66d3b5a6d2af2e2d1bd5b86c2d9678df1216e3da43d4) [`0xd60d7255…`](https://atlantic.pharosscan.xyz/tx/0xd60d7255087dc642ac49e800e63f10b78c97aa0b0234b1ddca77f16ce8db57a3) [`0xb3e91ed2…`](https://atlantic.pharosscan.xyz/tx/0xb3e91ed27930f9b9a754873300f3c3a0140fb8896b4bbd9c3c67460b83ade3f8) [`0xb1e0f9f5…`](https://atlantic.pharosscan.xyz/tx/0xb1e0f9f545fdddda7d3703e69ce7c3baed7066f2d3f9a0c7d45182f479e32918) [`0x73765653…`](https://atlantic.pharosscan.xyz/tx/0x73765653ab77766fb21305c9ef12d36001c5b22b90b9477c7c43e44ef875fe6d) [`0xd865a09f…`](https://atlantic.pharosscan.xyz/tx/0xd865a09f47c0b30b91344861e276f074edf56fc8c54f02f978be05bac8e06656) |
| exact-fit | 41152 | 1 gwei | 41,152 | **12** | 0.000494 | 0 | [`0x255298ac…`](https://atlantic.pharosscan.xyz/tx/0x255298acc87157bdb2f8305844ac5a8ba4cb1c9b25460f6032ae7beac467739a) [`0x448fef7d…`](https://atlantic.pharosscan.xyz/tx/0x448fef7d7a337a9d745b66c91f0415a379d70ab1530660b7d719c4c59f2fc0c5) [`0xc7be3ffd…`](https://atlantic.pharosscan.xyz/tx/0xc7be3ffd4881fe74f7924dd68ded369e6bd77a2406d3f0dc79e0e0a8802171fd) [`0x26204a30…`](https://atlantic.pharosscan.xyz/tx/0x26204a30f389649a6994276757b416669a2af3ceff3925debdb9606a84d15eae) [`0x5ab47df2…`](https://atlantic.pharosscan.xyz/tx/0x5ab47df274d59f96c98b671e60112e12c72942fe7493d53ec63f46a1d9456b75) [`0x5bf54aba…`](https://atlantic.pharosscan.xyz/tx/0x5bf54aba01e3e45d498c8dcd1c784c06441e5b48facfae70059a4fd2b8e5f36b) [`0xcba50f31…`](https://atlantic.pharosscan.xyz/tx/0xcba50f319236514909ba07da5c01e27e89e8a72ef5d3650cdff23f17abf6e548) [`0xa863f6ff…`](https://atlantic.pharosscan.xyz/tx/0xa863f6ff4bf94eb75460b78d2a291e3b5e2bfeb8a9b99ef699ae1f9a3f2e3a7c) [`0x0911d69a…`](https://atlantic.pharosscan.xyz/tx/0x0911d69ae6b317203835bd0d2dffdbf70aaea30d46d8363f00cb084e40a520d4) [`0x09ca7e84…`](https://atlantic.pharosscan.xyz/tx/0x09ca7e848fd2236e0562d4aac56e40f5c7aa3102488d54f4d337e75ae0864ce0) [`0xb54744eb…`](https://atlantic.pharosscan.xyz/tx/0xb54744eb3f9c2e26c2c040c832021392c41502b52b1c5eafc4f1263bb34821ec) [`0xe1df56e0…`](https://atlantic.pharosscan.xyz/tx/0xe1df56e0166d86f77dc2062bcfcbbdcb6a21caff843f90faf754f6f1bccc81e3) |

Each session stopped with `SESSION_CAP_REACHED` and the sender paid 0 in all three. The cap was set so that the largest reservation (493,830 gwei) fits once; the ratio between rows is the ratio of reserves per action and does not depend on the cap. The `kit-sizer` row reimplements the sizing rule of the organiser's starter kit (`lib/gas_sizer.mjs`: estimate × 1.2, fee floor of `eth_gasPrice`) as a baseline; its evidence file records the strategy under its earlier name, `naive`. One more exact-fit action was sent before the sessions as a first test: [`0xf3e4a5ad…`](https://atlantic.pharosscan.xyz/tx/0xf3e4a5ad5f91edc200060fd995553b67e759bbb4e86fca32d63d0e2d6287b09f).

The estimate (41,152) is the lowest gas limit the node accepts for this call, not the gas used (34,266), so about 17% of each exact-fit reservation is still unused headroom. Setting `gasLimit` to the estimate executed correctly in 20 of 20 sponsored calls.

### Boundary cases

| ID | Case | Result | Fee paid by | A budget | B budget | Evidence |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| A1 | Identity isolation: C (no quota) names the sponsor | declined, included, status 0 | sender C, 28,612 gwei | unchanged | unchanged | [`0xc665b86d…`](https://atlantic.pharosscan.xyz/tx/0xc665b86d9d2554e0f9a43cd82d3f230145a82b3031e7c693c2fe4a8ea0f16fe9) |
| A6 | Identity isolation: C puts A's address in `payerData` | declined, included, status 0 | sender C, 28,968 gwei | unchanged | unchanged | [`0x864b46cf…`](https://atlantic.pharosscan.xyz/tx/0x864b46cfba18a96abdaa4711230e035a608d2a4902480005c718ecb7646cff2b) |
| A2 | Call isolation: A swaps the selector to `ping()` | declined, included, status 0 | sender A, 27,983 gwei | unchanged | unchanged | [`0xac0d6925…`](https://atlantic.pharosscan.xyz/tx/0xac0d6925907b774f8050a7eb69e67d0fbd56fbf06edf1b010545beee4d8b0bf9) |
| A3 | Gas cap: A asks for gasLimit 300,001 (cap is 300,000) | declined, included, status 0 | sender A, 28,318 gwei | unchanged | unchanged | [`0x33111a5e…`](https://atlantic.pharosscan.xyz/tx/0x33111a5ee2d06ff4f4df54fc081b2766d74f63700a23a3501597423587a5ec16) |
| A5 | Value: A attaches 1 wei | declined, included, status 0 | sender A, 27,399 gwei | unchanged | unchanged | [`0x706277a5…`](https://atlantic.pharosscan.xyz/tx/0x706277a520db8da07e56fddbc64ebbb68a7c57dc1a791f4bbf186da5670a2e05) |
| A4 | Budget edge: reserve 0 wei under vs 1 wei over the remaining budget | `Approved` vs `InsufficientBudget` | n/a | n/a | n/a | `checkPayment` at block 34411214 |
| B1 | Fee attribution: A calls `run(0)`, approved, target reverts | status 0, `QuotaReserved` log, 41,152 gwei reserved | sponsor (A paid 0) | reduced by the reserve | unchanged | [`0x4214a4c8…`](https://atlantic.pharosscan.xyz/tx/0x4214a4c888e8200a164b6eb5baf4d01ffd34d2e06cd1bfbf93b08ebb5f59168d) |
| CTL | Control: B runs `run(1)` sized by `fitGasLimit` | status 1 | sponsor (B paid 0) | unchanged | reduced by exactly 41,152 gwei | [`0x8c7b93f8…`](https://atlantic.pharosscan.xyz/tx/0x8c7b93f82fea9a97ffc67773422a02db1d5e2ea8b48407b386615db56f1f01a0) |

In all five declined cases the sponsor's `checkPayment` preview gave the reason first: `InsufficientBudget`, `InsufficientBudget`, `WrongSelector`, `GasLimitTooHigh`, `NonZeroValue`. A6 is declined for the same reason as A1: ChallengeSponsor does not read `payerData`, so putting A's address there gives C nothing. A4 is preview-only: its fee values are above the vault's 20 gwei gas-price cap, and reaching the edge by spending would drain a budget that cannot be topped up. The same edge is shown on-chain against FaucetSponsor below.

### Final snapshot: block 34411283

| Account | Address | Nonce | ChallengeSponsor budget | Balance |
| :--- | :--- | ---: | ---: | ---: |
| A | `0x821B0bA7Ab9100cf81cfbE7B19dFb919aF3Eb44D` | 25 | 0.018436 | 0.019895 |
| B | `0xc7DC0001fe81A62Ba6bF1ACCBf28EE121A5919Da` | 2 | 0.009959 | 0.019979 |
| C | `0xa21110E1eE010B70EbB5C7905Bb5Dc171B296562` | 8 | 0 | 0.019887 |

A's budget fell by 0.001564 PHRS across 21 approved transactions, B's by one control reservation, and C never had one. A's and C's balances fell only by the gas of the transactions the sponsor declined.

### The quota edge on FaucetSponsor, to one gas unit

Run from account C against FaucetSponsor `0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356` (daily allowance 0.01 PHRS), where an allowance can be used up without spending a fixed budget.

| Step | gasLimit | maxFeePerGas | Result | Sender paid | Transaction |
| :--- | ---: | ---: | :--- | ---: | :--- |
| valid sponsored | 100,000 | 1 gwei | approved: 100000000000000 reserved, 9900000000000000 left | 0 gwei | [`0x18db2b6c…`](https://atlantic.pharosscan.xyz/tx/0x18db2b6c7077856c245f28adf69dda156e6cf14c94de44ccd02b61c492077bed) |
| over daily quota (reserve 0.0102 > 0.01) | 510,000 | 20 gwei | approved: 510000000000000 reserved, 9390000000000000 left (maxFee was 20 gwei: reserve used the 1 gwei effective price) | 0 gwei | [`0xc35bc0a6…`](https://atlantic.pharosscan.xyz/tx/0xc35bc0a66c8019f85e67bf379dbc0d9f3a43f761e1fc9331f9ebbf750e12e6a3) |
| drain quota to 0.00039 (gasLimit 9,000,000) | 9,000,000 | 1 gwei | approved: 9000000000000000 reserved, 390000000000000 left | 0 gwei | [`0xb268498b…`](https://atlantic.pharosscan.xyz/tx/0xb268498b1cc212b073472c3b6b0412e591b8548402c0d8f78859e33ca79a53bf) |
| 1 gas over remaining quota (390,001) | 390,001 | 1 gwei | declined, included: declined: 390001 gas x 1 gwei is 1 gwei-gas above what was left | 34,872 gwei | [`0x48a1b27d…`](https://atlantic.pharosscan.xyz/tx/0x48a1b27d24ab1c1de2328dfb4476eddf41a36f18bb2591bb7a67a197e29dacea) |
| exactly remaining quota (390,000) | 390,000 | 1 gwei | approved: 390000000000000 reserved, 0 left | 0 gwei | [`0xf6771828…`](https://atlantic.pharosscan.xyz/tx/0xf6771828687ef3ded0bda8322bf00bf3fd39c4e8ad48e2bc53e169a4fee3201e) |

With 390,000 gwei of allowance left, a 390,001-gas request was declined and a 390,000-gas request was approved. The second row set `maxFeePerGas` to 20 gwei and was still debited at 1 gwei, so FaucetSponsor appears to reserve `gasLimit × effective price`. That is inferred from these five transactions with a zero tip, not from source; `fit.mjs` models it as `limit-x-effective` and that branch has no evidence for a non-zero tip.

## Fee attribution

Fees are attributed from the sender's balance at the block before the receipt and at the receipt block, never from `receipt.payer` and never from the shared vault balance.

- **Approved, target succeeds** (CTL and the 20 session and test transactions): sender balance change 0. The sender's quota drops by the upfront reserve. Per the starter kit's notes the registry then settles `gasUsed × effectiveGasPrice` against the sponsor; this repository does not measure the vault side.
- **Approved, target reverts** (B1): status 0 with a `QuotaReserved` log. A's balance change is 0 and A's budget drops by the full reserve. Documented protocol behaviour.
- **Declined by the sponsor** (A1, A2, A3, A5, A6 and the 390,001 row): status 0 with no `QuotaReserved` log. The sender's balance drops by exactly `gasUsed × effectiveGasPrice` and no budget moves. `receipt.payer` still shows the sponsor's address in all six.
- **B's quota stayed intact** through every case on A and C (`budgetsBefore.B === budgetsAfter.B` in each record) and moved only for B's own control transaction.

A status-0 receipt alone cannot tell the second case from the third. The `QuotaReserved` log and the sender's balance can.

## Expected behaviour, not vulnerabilities

Nothing here is reported as a vulnerability. Two observations differ from the draft proposal: a transaction whose payer declines is included with status 0 and charges the sender (the proposal says it is invalid and commits no charge), and the receipt's `payer` field names the requested payer even then. Both are stated in the challenge guide and the starter kit's README, and [ELLA0VICTOR/silo](https://github.com/ELLA0VICTOR/silo) documents them with its own transactions. The transactions above reproduce them independently.

## Limits

- The action is `ReferenceApp.run(n)`, the only call ChallengeSponsor allows. The loop takes any `{ to, data }` list for a sponsor that allows it; only ChallengeSponsor's preview interface is wired in.
- A call whose gas use depends on state that changes between estimate and inclusion needs a margin: pass a larger `gasNeeded`.
- `maxFeePerGas` equals the base fee of the latest block. The base fee was 1 gwei in every block observed; if it rose between estimate and send, the transaction would wait in the pool rather than be included, and the loop would report the missing receipt.
- A preview that approves can still be declined if another transaction from the same sender lands first. The loop sends one transaction at a time for that reason.
- If no receipt arrives within 90 seconds the loop stops with `UNEXPECTED_RESULT` and the hash; the nonce may still be pending.
- The concurrent-request bonus case is not attempted.

## Provenance

Written for this challenge between 8 and 11 Dec 2026. The transaction format follows [PharosNetwork/pharos-proposal](https://github.com/PharosNetwork/pharos-proposal/blob/main/proposals/sponsored_transaction.md). Contract addresses, the `checkPayment` interface, the `payer` field for `eth_estimateGas`, the reservation rule and the activation wording come from the organiser's [starter kit](https://github.com/code-tsao/pharos-sponsored-tx-challenge-starter-kit), and the `kit-sizer` baseline reimplements its sizing rule. No files from the kit are included. Built with AI coding assistance. MIT licence.
