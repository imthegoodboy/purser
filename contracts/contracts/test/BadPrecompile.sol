// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice Test double for a misbehaving precompile: answers every call with
///         64 bytes (two words, the first one `true`). QoreGuard must not read
///         that as a valid signature.
contract BadPrecompile {
    fallback() external {
        assembly {
            mstore(0, 1)
            mstore(32, 1)
            return(0, 64)
        }
    }
}
