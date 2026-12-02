# Gildado Labs: a quantum-safe multisig treasury for QoreChain

An M-of-N multisig whose **dangerous actions need a post-quantum signature**. Everyday small payments work
like a normal multisig (ECDSA). Anything large, any contract call, and any change to the wallet itself
also needs an **ML-DSA-87** signature, verified on chain by QoreChain's `pqcVerify` precompile.

> **The pitch:** an attacker who steals *every* owner's ECDSA key (the Q-Day scenario) can move at most
> the daily budget in small transfers. They cannot drain the treasury, change owners, raise limits,
> call contracts or swap in their own post-quantum key.

Built for the *Build Before Q-Day* hackathon, **Post-Quantum dApp** category.

## How it works

| Tier | What | Needs |
|---|---|---|
| **Small** | Plain QOR transfer (no calldata) ≤ `smallTxLimit`, within the rolling 24h `dailyLimit` | M-of-N ECDSA confirmations |
| **Large** | Bigger transfers, **any** contract call (ERC-20 transfer/approve, ...), or a small transfer after the daily budget is spent | M-of-N ECDSA + **1 ML-DSA-87 signature** from a confirming owner |
| **Critical** | Calls to the wallet itself: add/remove owner, threshold, limits, timelock, reset PQ key | M-of-N ECDSA + **1 ML-DSA-87 signature** + **timelock** |

Flow: `propose` → `confirm` (until threshold) → `execute(id, pqSigner, pqPubKey, pqSig)`.

- **What gets signed:** `pqDigest(id) = keccak256(TYPEHASH, chainId, wallet, id, to, value, keccak256(data))`.
  It's bound to chain, wallet, proposal and exact contents, so it can't be replayed elsewhere. Owners sign the raw 32 bytes.
- **Key storage:** only `keccak256(pubkey)` is stored per owner. The 2,592-byte key is passed in calldata
  at execution (~41k gas instead of ~1.8M gas of storage).
- **Key rotation:** `rotatePQKey` needs a signature from the *current* PQ key, so a stolen ECDSA key can't
  replace it. A lost PQ key is reset by the other owners via a Critical proposal (`setOwnerPQKey`).
- **Fail-closed precompile:** on QoreChain an inactive precompile returns *success with empty data*.
  `PQVerify` uses a raw `staticcall` and requires exactly 32 bytes back, so an inactive precompile
  (e.g. on mainnet today) **blocks** PQ actions instead of approving them.
- **Removed owners** stop counting toward confirmations immediately.

## Threat model

| Attacker has | Can do | Cannot do |
|---|---|---|
| Every owner's ECDSA key | Small transfers up to `dailyLimit` per day; cancel/spam proposals (griefing) | Large transfers, contract calls, owner/limit/timelock changes, PQ key swap |
| One owner's PQ key only | Nothing on its own (still needs M-of-N ECDSA confirmations) | Anything |
| ECDSA keys + one owner's PQ key | Everything, after the timelock for Critical changes | Bypass the timelock; other owners can `cancel` a malicious queued change |

**Defence in depth with QoreChain's scoped EVM window:** after deploying (which needs an *unscoped*
window), each owner opens a window **scoped to the wallet address** (`--allowed-targets <wallet>`), with
short duration and a low transaction/value cap. A leaked ECDSA key is then useless outside this wallet,
and inside it the tiers above apply.

## Verified against the live testnet precompile

`node contracts/scripts/pq.mjs check-precompile <key>` sends `eth_call`s to `pqcVerify` (`0x…0a01`) on
`https://evm-testnet.qore.host` with a fresh ML-DSA-87 signature from `@qorechain/pqc`:

```
valid signature    -> ...0001
tampered signature -> ...0000
wrong message      -> ...0000
short signature    -> ...0000
```

So the precompile verifies the raw message bytes exactly as signed by `@qorechain/pqc`, and returns
`false` (does not revert) for bad input. The contract handles both outcomes.

## Live on QoreChain testnet

**PQMultisig:** `0xAF348a8C92F3d86eAd2c359CD10f93A348e5aF02` (diana, EVM chain ID 9800), 2-of-3.
Owners: `0x5fB063477686cc6b711B0bd5db701d19232374Fa` (qor1t7cxx3mksmxxkugmp02akuqary3jxa86z6mtlx),
`0x85bd6EEB27d32Eb4d0f541e9Be0Da8077601E1E3` (qor1sk7ka6e86vhtf584g85murdgqamqrc0ryzrysv),
`0xeA6AEe4c401116bb3e358d0482FBe4807695990D`.

Every tier exercised from the frontend with real transactions:

| Step | Result | Tx |
|---|---|---|
| Deploy | 2.50M gas | `0x4cf8d6d6005aa9e746e1c3f827a8328fc6ddfcf7465bf6910e55734a39cc2e79` |
| **Small** #0: 0.5 QOR, ECDSA approvals only | executed, 125k gas | `0x2d620ca204e41e90586b9b720b148ec8007788246472d1bff3fd4eb57ffd7f77` |
| **Large** #1: 2 QOR without PQ | refused: `PQSignatureRequired` | (simulation) |
| **Large** #1: 2 QOR + ML-DSA-87 signature | executed, 317k gas: real `pqcVerify` on chain | `0x9ba00e6925963de0299681c59ecd0b7501882ccbe9718fb7ccbc5ef23be1545f` |
| **Critical** #3: `setLimits(0.25, 1)` before timelock | refused: `TimelockActive` | (simulation) |
| **Critical** #3: after 300 s timelock + ML-DSA-87 | executed, 327k gas | `0xf0e8332d777161f2a0c611ba75d224646e2757215200bde2d13ca0bf139d25fe` |
| **Q-Day drill**: all ECDSA keys, attacker's own PQ key | 5/5 paths refused; max loss 0.5 of 6 QOR today (8.3%) | (simulations) |

## Tests

```bash
cd contracts && forge test -vv
```

24 tests, including fuzzing. Highlights:

- `test_QDay_AttackerWithAllEcdsaKeysCannotDrain`: with all three ECDSA keys stolen, every drain path
  fails and the salami attack is capped at the daily limit (97% of funds survive day one).
- `test_InactivePrecompileFailsClosed`: empty precompile, no funds move.
- `test_Large_RejectsReplayFromAnotherProposal`, `..._RejectsSignatureFromWrongSecret`, `..._RejectsUnregisteredKey`, `..._PQSignerMustHaveConfirmed`.
- `test_Critical_NeedsTimelockAndPQ`, `test_Critical_UnqueuedProposalMustQueueFirst` (lowering the threshold can't skip the timelock).
- `test_RotatePQKey_RequiresOldKey`, `test_RemovedOwnerConfirmationStopsCounting`.
- `testFuzz_EcdsaOnlyOutflowNeverExceedsDailyLimit`.

Unit tests swap the precompile for `test/mocks/MockPQC.sol` (real ML-DSA can't run in the EVM test
runner); real-signature behaviour is covered by the live check above and the testnet run below.

## Run it on QoreChain testnet (diana, EVM chain ID 9800)

**One-time setup per owner**
1. QoreX extension: unlock, tap the version number 7 times, then **Switch to testnet (diana)**.
2. Add an **Ethereum (coin 60)** account. Get testnet QOR from the faucet. Register the PQ key (0.09 QOR).
3. Build `.env` and the multisig ML-DSA-87 keys in one go (from the repo root):
   ```bash
   (cd contracts && npm install) && bash contracts/scripts/setup-env.sh
   ```
   It reads the QoreX recovery phrase silently, derives the coin-60 accounts, checks them, generates
   `keys/alice.json` etc. and writes `.env`. Both are git-ignored. **Testnet only.**

**Deploy** (open an EVM window with "Any contract" in QoreX first)
```bash
set -a && source .env && set +a
cd contracts && forge script script/Deploy.s.sol --rpc-url diana --private-key $DEPLOYER_KEY --broadcast
```

**Use** (each owner: window scoped to the wallet address)
```bash
W=<wallet address>
# Large transfer of 5 QOR
cast send $W "propose(address,uint256,bytes)" <to> 5ether 0x --private-key $ALICE_KEY
cast send $W "confirm(uint256)" 0 --private-key $BOB_KEY
D=$(cast call $W "pqDigest(uint256)(bytes32)" 0)
SIG=$(node contracts/scripts/pq.mjs sign alice $D)
PUB=$(node contracts/scripts/pq.mjs pubkey alice)
cast send $W "execute(uint256,address,bytes,bytes)" 0 <alice> $PUB $SIG --private-key $ALICE_KEY
```
A Small transfer executes with `execute(id, 0x0000000000000000000000000000000000000000, 0x, 0x)`.

Gas: one PQ-verified execution costs roughly 85–90k gas for `pqcVerify` plus ~75k for the key and signature calldata.

## Frontend

`frontend/`: a Vite + viem dashboard in five screens (Home, Treasury, Proposals, Q-Day drill, Activity).

- Propose / confirm / queue / execute / cancel, with a live **tier preview** while you type.
- **ML-DSA-87 signing in the browser** with `@qorechain/pqc` when a Large or Critical proposal executes.
- **"Try without PQ"** and the **Q-Day drill** run read-only simulations against the live contract and
  show each attack being refused (`PQSignatureRequired`, `PQKeyMismatch`, `NotSelf`, ...).
- Live **EVM window** status per account (from `/qorechain/pqc/v1/evm_window`).

```bash
cd frontend && npm install && npm run dev   # http://127.0.0.1:5173
```

For local testnet testing the dev server serves the Alice/Bob/Carol keys from `../.env` and `../keys/`
(created by `contracts/scripts/setup-env.sh`) on `127.0.0.1` only. `npm run dev` re-exports the ABI from
`contracts/out`, so run `forge build` in `contracts/` first. This is not part of a production build. A
browser wallet plus a PQ key file also works.

## Repo layout

```
contracts/                        Foundry project (smart contracts)
  src/PQMultisig.sol              the wallet
  src/PQVerify.sol                fail-closed pqcVerify wrapper
  src/interfaces/IQorePQC.sol     precompile interfaces
  test/PQMultisig.t.sol           Foundry tests (+ mocks/MockPQC.sol)
  script/Deploy.s.sol             testnet deployment
  scripts/pq.mjs                  ML-DSA-87 keygen / sign / live precompile check
  scripts/setup-env.sh            builds .env + keys/ from the QoreX recovery phrase
frontend/                         Vite + viem dashboard (5 screens)
  index.html, src/main.js, src/style.css, src/orbs.js, vite.config.js
.env.example                      shared config (real .env and keys/ live here, git-ignored)
```

## Credits

- [`@qorechain/pqc`](https://github.com/qorechain/qorechain-pqc) (Apache-2.0): ML-DSA-87 keygen and signing
- [`@noble/hashes`](https://github.com/paulmillr/noble-hashes) (MIT): keccak-256
- [`forge-std`](https://github.com/foundry-rs/forge-std) (MIT/Apache-2.0) and [Foundry](https://getfoundry.sh)
- QoreChain docs: EVM precompiles, EVM window reference, post-quantum signing

## License

MIT, see [LICENSE](LICENSE).
