# AI usage

I built Gildado Labs with **Claude Code** (Anthropic) as a coding assistant in the terminal. This file
explains what the AI did, what I did, and how the work was checked.

## What the AI did

- **Research.** Read the QoreChain docs (quickstart, testnet, EVM precompiles, EVM window reference,
  post-quantum signing) and the hackathon rules, then summarised what the project needed.
- **Contracts.** Wrote `PQMultisig.sol`, the fail-closed `pqcVerify` wrapper (`PQVerify.sol`), the mock
  precompile, the Foundry test suite (24 tests including fuzzing) and the deploy script.
- **Tooling.** Wrote `contracts/scripts/pq.mjs` (ML-DSA-87 keygen, signing and a live precompile check)
  and `setup-env.sh`, which builds `.env` and the PQ keys from my testnet recovery phrase.
- **Frontend.** Built the Vite + viem dashboard (five screens) in a visual style I supplied, including
  in-browser ML-DSA-87 signing and the Q-Day drill.
- **Docs.** Drafted the README.
- **Demo video tooling.** Wrote scripts that recorded the real app on testnet and added captions. These
  scripts were removed from the repo after the video was made.

## What I did

- Chose the **Post-Quantum dApp** category and the multisig treasury idea, and decided on the three-tier
  security model (Small / Large / Critical) after going through the trade-offs.
- Supplied the visual design for the frontend and decided how it was split into screens.
- Set up everything on testnet: the QoreX wallet, the coin-60 accounts, faucet funds, PQ key
  registration and the EVM authorisation windows needed for each deployment and transaction.
- Tested the app myself from the frontend, end to end, on the live testnet. My testing found a real bug:
  a double click on Execute sent the transaction twice and failed with `ProposalClosed`. I also found
  that old proposals showed the wrong tier label. Both were then fixed.
- Asked for and checked the changes along the way, including the project rename to Gildado Labs.
- Wrote and recorded the narration for the demo video.

## How the work was checked

- `forge test` passes all 24 tests, including the Q-Day test where an attacker holds every owner's
  ECDSA key.
- Before relying on `pqcVerify`, we called it on the live testnet with real ML-DSA-87 signatures. It
  returns `true` for a valid signature and `false` for a tampered signature, a wrong message or a short
  signature.
- Every tier was run on QoreChain testnet with real transactions. The transaction hashes are listed in
  the README.
- GitHub Actions runs the tests on every push.
