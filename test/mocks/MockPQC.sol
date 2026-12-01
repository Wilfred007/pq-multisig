// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Test double for the QoreChain `pqcVerify` precompile, etched at 0x...0a01.
/// @dev Real ML-DSA-87 cannot run in Solidity, so this mock models the one property the multisig
///      relies on: only the holder of a key's SECRET can make a signature that verifies under that
///      key's public bytes. The test registers (pubkey -> secret); a valid "signature" is
///      keccak256(secret, message) padded to the real 4627-byte length.
contract MockPQC {
    mapping(bytes32 => bytes32) public secretOf; // keccak256(pubkey) => secret

    function register(bytes calldata pubkey, bytes32 secret) external {
        secretOf[keccak256(pubkey)] = secret;
    }

    function pqcVerify(bytes calldata pubkey, bytes calldata signature, bytes calldata message)
        external
        view
        returns (bool)
    {
        bytes32 secret = secretOf[keccak256(pubkey)];
        if (secret == bytes32(0) || signature.length < 32) return false;
        return bytes32(signature[:32]) == keccak256(abi.encodePacked(secret, message));
    }
}
