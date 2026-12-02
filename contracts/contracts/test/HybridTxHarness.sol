// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {HybridTx} from "../HybridTx.sol";

/// @notice Exposes HybridTx.parse so the tests can compare its output with an
///         independent decoder and feed it malformed transactions directly.
contract HybridTxHarness {
    function parse(bytes calldata body, bytes calldata authInfo, bytes calldata classicalSig, string calldata chainId)
        external
        pure
        returns (HybridTx.Parsed memory)
    {
        return HybridTx.parse(body, authInfo, classicalSig, bytes(chainId));
    }
}
