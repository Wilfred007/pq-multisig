// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice QoreChain post-quantum precompiles (see docs.qorechain.io/developer-guide/evm-precompiles).
/// @dev PQC Verify lives at 0x...0a01 and PQC Key Status at 0x...0a02. Both are active on testnet
///      (qorechain-diana, EVM chain ID 9800) and inactive on mainnet as of Nov 2026.
interface IQorePQC {
    /// @param pubkey    ML-DSA-87 public key, 2592 bytes
    /// @param signature ML-DSA-87 signature, 4627 bytes
    /// @param message   the signed message bytes
    function pqcVerify(bytes calldata pubkey, bytes calldata signature, bytes calldata message)
        external
        view
        returns (bool valid);

    /// @notice On-chain PQ key registered for a QoreChain account. algorithmId 1 = ML-DSA-87.
    function pqcKeyStatus(address account)
        external
        view
        returns (bool registered, uint8 algorithmId, bytes memory pubkey, bool possessionProven);
}
