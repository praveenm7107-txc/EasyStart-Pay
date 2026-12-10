// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
interface IPaymentRecords { function payments(bytes32 id) external view returns (address sender, address recipient, address token, uint256 amount, uint64 timestamp); }

/// @notice Refunds are voluntarily funded by the original recipient; arbitrary transfers cannot be reversed.
contract RefundManager is ReentrancyGuard {
    using SafeERC20 for IERC20;
    enum State { None, Requested, Authorized, Executed, Rejected, Cancelled }
    struct Refund { bytes32 originalReference; address buyer; address merchant; address token; uint256 amount; State state; }
    IPaymentRecords public immutable processor;
    uint256 public nextRefundId = 1;
    mapping(uint256 => Refund) public refunds;
    mapping(bytes32 => uint256) public reservedAmount;
    error InvalidProcessor(); error PaymentNotFound(); error Unauthorized(); error InvalidAmount(); error InvalidState(); error TransferFailed(); error UnsupportedTokenBehavior();
    event RefundRequested(uint256 indexed id, bytes32 indexed originalReference, address indexed buyer, uint256 amount);
    event RefundStateChanged(uint256 indexed id, State state);
    constructor(address processorAddress) { if (processorAddress == address(0) || processorAddress.code.length == 0) revert InvalidProcessor(); processor = IPaymentRecords(processorAddress); }
    function requestRefund(bytes32 originalReference, uint256 amount) external returns (uint256 id) {
        (address buyer, address merchant, address token, uint256 originalAmount,) = processor.payments(originalReference);
        if (buyer == address(0)) revert PaymentNotFound(); if (msg.sender != buyer) revert Unauthorized();
        if (amount == 0 || amount > originalAmount - reservedAmount[originalReference]) revert InvalidAmount();
        reservedAmount[originalReference] += amount; id = nextRefundId++; refunds[id] = Refund(originalReference, buyer, merchant, token, amount, State.Requested);
        emit RefundRequested(id, originalReference, buyer, amount);
    }
    function authorizeRefund(uint256 id) external { Refund storage r = refunds[id]; if (msg.sender != r.merchant) revert Unauthorized(); if (r.state != State.Requested) revert InvalidState(); r.state = State.Authorized; emit RefundStateChanged(id, State.Authorized); }
    function rejectRefund(uint256 id) external { Refund storage r = refunds[id]; if (msg.sender != r.merchant) revert Unauthorized(); if (r.state != State.Requested) revert InvalidState(); r.state = State.Rejected; reservedAmount[r.originalReference] -= r.amount; emit RefundStateChanged(id, State.Rejected); }
    function cancelRefund(uint256 id) external { Refund storage r = refunds[id]; if (msg.sender != r.buyer) revert Unauthorized(); if (r.state != State.Requested && r.state != State.Authorized) revert InvalidState(); r.state = State.Cancelled; reservedAmount[r.originalReference] -= r.amount; emit RefundStateChanged(id, State.Cancelled); }
    function executeRefund(uint256 id) external payable nonReentrant {
        Refund storage r = refunds[id]; if (msg.sender != r.merchant) revert Unauthorized(); if (r.state != State.Authorized) revert InvalidState();
        r.state = State.Executed;
        if (r.token == address(0)) { if (msg.value != r.amount) revert InvalidAmount(); (bool ok,) = payable(r.buyer).call{value: r.amount}(""); if (!ok) revert TransferFailed(); }
        else {
            if (msg.value != 0) revert InvalidAmount();
            uint256 merchantBefore = IERC20(r.token).balanceOf(msg.sender); uint256 buyerBefore = IERC20(r.token).balanceOf(r.buyer);
            IERC20(r.token).safeTransferFrom(msg.sender, r.buyer, r.amount);
            uint256 merchantAfter = IERC20(r.token).balanceOf(msg.sender); uint256 buyerAfter = IERC20(r.token).balanceOf(r.buyer);
            if (merchantAfter > merchantBefore || merchantBefore - merchantAfter != r.amount || buyerAfter < buyerBefore || buyerAfter - buyerBefore != r.amount) revert UnsupportedTokenBehavior();
        }
        emit RefundStateChanged(id, State.Executed);
    }
}
