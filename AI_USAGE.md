# AI usage

> DRAFT: review and rewrite this in your own words before submitting. Keep it accurate.

## Tools
- Claude Code (Anthropic), used as a coding agent in the terminal.

## Workflow
1. **Research:** the agent read the QoreChain docs (quickstart, testnet, EVM precompiles, EVM window
   reference, post-quantum signing) and the hackathon prize/rules pages, and summarised the
   requirements and open questions.
2. **Design:** compared project ideas for the Post-Quantum dApp category. The human picked the
   multisig treasury and the tier model (Small / Large / Critical) after discussing trade-offs.
3. **Implementation:** the agent wrote the contracts, the fail-closed `pqcVerify` wrapper, the mock
   precompile, the Foundry test suite, the deploy script and the ML-DSA tooling script.
4. **Verification:** the agent ran `forge test` (24 tests incl. fuzzing) and fixed failing tests,
   and probed the live testnet precompile with real ML-DSA-87 signatures to confirm its behaviour
   (raw-message verification, `false` on bad input) before relying on it.

## AI-generated work
- `contracts/` (contracts, tests, deploy script, PQ tooling), `frontend/`, first drafts of `README.md` and this file.

## Human contribution
- Chose the category, the project and the security model; set the scope for the deadline.
- Set up accounts, wallets, testnet funds and PQ key registration; ran the testnet deployment and demo.
- Reviewed the code and threat model, made the final decisions, recorded the video.
- _(add anything else you did or changed)_
