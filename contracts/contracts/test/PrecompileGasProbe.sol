// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice Measures what the precompile doubles cost per call, so the gas
///         report can separate QoreGuard's own cost from the mocks' (the mock
///         pqcKeyStatus reads a 2,592-byte key from 81 storage slots; the real
///         precompile has its own price, set by the chain).
contract PrecompileGasProbe {
    address private constant PQC_VERIFY = 0x0000000000000000000000000000000000000a01;
    address private constant PQC_KEY_STATUS = 0x0000000000000000000000000000000000000a02;

    function probe(address account, bytes calldata pubkey, bytes calldata signature, bytes calldata message)
        external
        view
        returns (uint256 keyStatusGas, uint256 verifyGas)
    {
        bytes memory keyCall = abi.encodeWithSignature("pqcKeyStatus(address)", account);
        bytes memory verifyCall = abi.encodeWithSignature("pqcVerify(bytes,bytes,bytes)", pubkey, signature, message);
        uint256 g = gasleft();
        (bool ok1,) = PQC_KEY_STATUS.staticcall(keyCall);
        keyStatusGas = g - gasleft();
        g = gasleft();
        (bool ok2,) = PQC_VERIFY.staticcall(verifyCall);
        verifyGas = g - gasleft();
        require(ok1 && ok2, "probe failed");
    }
}
