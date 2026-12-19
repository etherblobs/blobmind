// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// Test double for a smart account (a leanSPHINCS wallet, or an EOA that has
/// delegated code). Calls made through it have msg.sender = this contract and
/// tx.origin = the outer sender, which is what a SENDER frame looks like to a
/// target contract. Used to prove the registry has no EOA-only assumptions.
contract ContractWallet {
    address public immutable signer;

    constructor(address signer_) {
        signer = signer_;
    }

    function execute(address target, uint256 value, bytes calldata data) external payable returns (bytes memory ret) {
        require(msg.sender == signer, "not signer");
        bool ok;
        (ok, ret) = target.call{value: value}(data);
        if (!ok) {
            assembly {
                revert(add(ret, 32), mload(ret))
            }
        }
    }

    receive() external payable {}
}
