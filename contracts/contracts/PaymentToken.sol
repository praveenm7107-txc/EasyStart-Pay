// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
/// @notice Fixed-supply demonstration token. It has no fiat backing or redemption promise.
contract PaymentToken is ERC20 {
    error InvalidRecipient();
    constructor(address recipient, uint256 initialSupply) ERC20("EasyStart Test Token", "ESTT") {
        if (recipient == address(0)) revert InvalidRecipient();
        _mint(recipient, initialSupply);
    }
}
