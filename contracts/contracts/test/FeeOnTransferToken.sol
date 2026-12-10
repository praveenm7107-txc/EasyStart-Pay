// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
/// @dev Deliberately non-standard test fixture, never deploy as a payment asset.
contract FeeOnTransferToken is ERC20 {
    bool public feeEnabled;
    constructor(address owner) ERC20("Fee fixture", "FEE") { _mint(owner, 10000); }
    function setFeeEnabled(bool enabled) external { feeEnabled = enabled; }
    function _update(address from, address to, uint256 amount) internal override {
        if (feeEnabled && from != address(0) && to != address(0) && amount > 1) {
            super._update(from, to, amount - 1); super._update(from, address(0), 1);
        } else super._update(from, to, amount);
    }
}
