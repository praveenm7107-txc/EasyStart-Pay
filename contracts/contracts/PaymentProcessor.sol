// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @notice Testnet payment routing. References are globally unique per deployment and must be bound to the payer address.
/// @dev No administrative withdrawal exists: funds are forwarded atomically to the recipient.
contract PaymentProcessor is AccessControl, Pausable, ReentrancyGuard {
    using SafeERC20 for IERC20;
    bytes32 public constant TOKEN_MANAGER_ROLE = keccak256("TOKEN_MANAGER_ROLE");
    bytes32 public constant PAUSER_ROLE = keccak256("PAUSER_ROLE");

    struct Payment { address sender; address recipient; address token; uint256 amount; uint64 timestamp; }
    mapping(bytes32 => Payment) public payments;
    mapping(address => bool) public approvedTokens;

    error InvalidAddress();
    error InvalidAmount();
    error InvalidReference();
    error DuplicateReference();
    error PaymentExpired();
    error TokenNotApproved();
    error UnsupportedTokenBehavior();
    error NativeTransferFailed();

    event PaymentProcessed(bytes32 indexed referenceId, address indexed sender, address indexed recipient, address token, uint256 amount);
    event TokenApprovalChanged(address indexed token, bool approved);

    constructor(address admin) {
        if (admin == address(0)) revert InvalidAddress();
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(TOKEN_MANAGER_ROLE, admin);
        _grantRole(PAUSER_ROLE, admin);
    }
    function setTokenApproval(address token, bool approved) external onlyRole(TOKEN_MANAGER_ROLE) {
        if (token == address(0) || token.code.length == 0) revert InvalidAddress();
        approvedTokens[token] = approved;
        emit TokenApprovalChanged(token, approved);
    }
    function pause() external onlyRole(PAUSER_ROLE) { _pause(); }
    function unpause() external onlyRole(PAUSER_ROLE) { _unpause(); }

    function payNative(address recipient, bytes32 referenceId, uint64 deadline) external payable nonReentrant whenNotPaused {
        _record(recipient, address(0), msg.value, referenceId, deadline);
        (bool success,) = payable(recipient).call{value: msg.value}("");
        if (!success) revert NativeTransferFailed();
        emit PaymentProcessed(referenceId, msg.sender, recipient, address(0), msg.value);
    }
    function payToken(address token, address recipient, uint256 amount, bytes32 referenceId, uint64 deadline) external nonReentrant whenNotPaused {
        if (!approvedTokens[token]) revert TokenNotApproved();
        _record(recipient, token, amount, referenceId, deadline);
        uint256 senderBefore = IERC20(token).balanceOf(msg.sender);
        uint256 recipientBefore = IERC20(token).balanceOf(recipient);
        IERC20(token).safeTransferFrom(msg.sender, recipient, amount);
        uint256 senderAfter = IERC20(token).balanceOf(msg.sender);
        uint256 recipientAfter = IERC20(token).balanceOf(recipient);
        if (senderAfter > senderBefore || senderBefore - senderAfter != amount || recipientAfter < recipientBefore || recipientAfter - recipientBefore != amount) revert UnsupportedTokenBehavior();
        emit PaymentProcessed(referenceId, msg.sender, recipient, token, amount);
    }
    function _record(address recipient, address token, uint256 amount, bytes32 referenceId, uint64 deadline) internal {
        if (recipient == address(0) || recipient == msg.sender || recipient == address(this)) revert InvalidAddress();
        if (amount == 0) revert InvalidAmount();
        if (referenceId == bytes32(0) || address(bytes20(referenceId)) != msg.sender) revert InvalidReference();
        if (payments[referenceId].sender != address(0)) revert DuplicateReference();
        if (block.timestamp > deadline) revert PaymentExpired();
        payments[referenceId] = Payment(msg.sender, recipient, token, amount, uint64(block.timestamp));
    }
}
