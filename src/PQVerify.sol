// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IQorePQC} from "./interfaces/IQorePQC.sol";

/// @title PQVerify
/// @notice Fail-closed wrapper around QoreChain's ML-DSA-87 `pqcVerify` precompile.
/// @dev A precompile that is compiled in but not listed in `active_static_precompiles` answers every
///      call with success and EMPTY return data instead of reverting. A plain high-level Solidity call
///      would then either revert with an opaque decode error or, worse, be mistaken for success by
///      hand-rolled code. This library uses a raw staticcall and requires exactly one 32-byte word
///      back, so an inactive or missing precompile can never approve a signature.
library PQVerify {
    address internal constant PQC_VERIFY = 0x0000000000000000000000000000000000000a01;

    uint256 internal constant PUBKEY_LENGTH = 2592; // ML-DSA-87
    uint256 internal constant SIGNATURE_LENGTH = 4627; // ML-DSA-87

    error PQPrecompileUnavailable();
    error PQBadKeyLength(uint256 length);
    error PQBadSignatureLength(uint256 length);

    /// @notice Returns true only if the precompile is live and says the signature is valid.
    /// @dev Reverts if the precompile is unavailable or the input sizes are wrong.
    function verify(bytes memory pubkey, bytes memory signature, bytes memory message)
        internal
        view
        returns (bool)
    {
        if (pubkey.length != PUBKEY_LENGTH) revert PQBadKeyLength(pubkey.length);
        if (signature.length != SIGNATURE_LENGTH) revert PQBadSignatureLength(signature.length);

        (bool ok, bytes memory ret) =
            PQC_VERIFY.staticcall(abi.encodeCall(IQorePQC.pqcVerify, (pubkey, signature, message)));
        // Inactive precompile: ok == true, ret.length == 0. Treat as hard failure, never as "valid".
        if (!ok || ret.length != 32) revert PQPrecompileUnavailable();

        uint256 word = abi.decode(ret, (uint256));
        return word == 1;
    }
}
