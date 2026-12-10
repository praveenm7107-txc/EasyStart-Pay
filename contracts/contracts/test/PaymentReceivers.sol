// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;
import {PaymentProcessor} from "../PaymentProcessor.sol";
contract RejectingReceiver { receive() external payable { revert("no thanks"); } }
contract ReentrantReceiver {
    PaymentProcessor public immutable processor;
    bool public reentrySucceeded;
    constructor(PaymentProcessor target) { processor = target; }
    receive() external payable {
        bytes32 nested = bytes32(bytes.concat(bytes20(address(this)), bytes12(keccak256("nested"))));
        try processor.payNative{value: 1}(address(0x1234), nested, uint64(block.timestamp + 60)) { reentrySucceeded = true; } catch { reentrySucceeded = false; }
    }
}
