// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice Test payee that refuses every transfer of value.
contract RejectingPayee {
    error NoThanks();

    receive() external payable {
        revert NoThanks();
    }
}
