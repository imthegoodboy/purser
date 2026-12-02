// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice Test payee that calls back into QoreGuard while receiving a
///         payment (any calldata the test chooses: another `pay`, a
///         `postNote`, a `setPolicy`). It records what the reentrant call
///         returned and then accepts the payment, so the test can check that
///         the guard refused the reentry with `ReentrantCall`.
contract ReentrantPayee {
    address public immutable guard;
    bytes public payload;
    bool public attempted;
    bool public reentryOk;
    bytes public reentryResult;
    uint256 public received;

    constructor(address guard_) {
        guard = guard_;
    }

    function setPayload(bytes calldata payload_) external {
        payload = payload_;
    }

    receive() external payable {
        received += msg.value;
        if (attempted || payload.length == 0) return;
        attempted = true;
        (bool ok, bytes memory ret) = guard.call(payload);
        reentryOk = ok;
        reentryResult = ret;
    }
}
