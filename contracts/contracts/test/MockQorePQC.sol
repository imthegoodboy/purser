// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice Test double for QoreChain's PQC precompiles, installed with
///         `setCode` at 0x…0a01 (pqcVerify) and 0x…0a02 (pqcKeyStatus).
///
///         The local simulated chain cannot run ML-DSA-87, so the tests verify
///         each (public key, signature, message) triple with the real ML-DSA-87
///         implementation first and then `allow` exactly that triple here. If
///         the contract under test rebuilds a different message, the lookup
///         misses and verification fails, so the tests still prove the contract
///         rebuilds the signed bytes exactly.
contract MockQorePQC {
    mapping(address => bytes) private _keys;
    /// 0 means "ML-DSA-87" (1) for any registered key.
    mapping(address => uint8) private _algorithm;
    mapping(bytes32 => bool) private _valid;

    function setKey(address account, bytes calldata pubkey) external {
        _keys[account] = pubkey;
        delete _algorithm[account];
    }

    /// Report another algorithm id for a registered key.
    function setAlgorithm(address account, uint8 algorithmId) external {
        _algorithm[account] = algorithmId;
    }

    function allow(bytes calldata pubkey, bytes calldata signature, bytes calldata message) external {
        _valid[keccak256(abi.encode(pubkey, signature, message))] = true;
    }

    function pqcVerify(bytes calldata pubkey, bytes calldata signature, bytes calldata message)
        external
        view
        returns (bool)
    {
        return _valid[keccak256(abi.encode(pubkey, signature, message))];
    }

    function pqcKeyStatus(address account) external view returns (bool, uint8, bytes memory) {
        bytes memory k = _keys[account];
        if (k.length == 0) return (false, 0, k);
        uint8 alg = _algorithm[account];
        return (true, alg == 0 ? 1 : alg, k);
    }
}
