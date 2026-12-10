// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @notice Escrow can only pay the named buyer or seller. Pausing cannot block exits.
contract EscrowManager is AccessControl, Pausable, ReentrancyGuard {
    using SafeERC20 for IERC20;
    bytes32 public constant ARBITRATOR_ROLE = keccak256("ARBITRATOR_ROLE");
    bytes32 public constant PAUSER_ROLE = keccak256("PAUSER_ROLE");
    bytes32 public constant TOKEN_MANAGER_ROLE = keccak256("TOKEN_MANAGER_ROLE");
    enum State { None, Created, Funded, RefundRequested, Disputed, Released, Refunded, Resolved, Cancelled }
    struct Escrow { address buyer; address seller; address token; uint256 amount; uint64 expiry; State state; }
    mapping(bytes32 => Escrow) public escrows;
    mapping(address => bool) public approvedTokens;
    error InvalidAddress(); error InvalidAmount(); error InvalidExpiry(); error InvalidState(); error Unauthorized(); error DuplicateEscrow(); error TransferFailed(); error UnsupportedTokenBehavior(); error InvalidShare(); error TokenNotApproved();
    event TokenApprovalChanged(address indexed token, bool approved);
    event EscrowCreated(bytes32 indexed id, address indexed buyer, address indexed seller, address token, uint256 amount, uint64 expiry);
    event EscrowStateChanged(bytes32 indexed id, State state);
    event DisputeResolved(bytes32 indexed id, uint16 buyerBps, uint256 buyerAmount, uint256 sellerAmount);
    constructor(address admin, address arbitrator) {
        if (admin == address(0) || arbitrator == address(0)) revert InvalidAddress();
        _grantRole(DEFAULT_ADMIN_ROLE, admin); _grantRole(PAUSER_ROLE, admin); _grantRole(TOKEN_MANAGER_ROLE, admin); _grantRole(ARBITRATOR_ROLE, arbitrator);
    }
    function setTokenApproval(address token, bool approved) external onlyRole(TOKEN_MANAGER_ROLE) {
        if (token == address(0) || token.code.length == 0) revert InvalidAddress();
        approvedTokens[token] = approved; emit TokenApprovalChanged(token, approved);
    }
    function pause() external onlyRole(PAUSER_ROLE) { _pause(); }
    function unpause() external onlyRole(PAUSER_ROLE) { _unpause(); }
    function createEscrow(bytes32 id, address seller, address token, uint256 amount, uint64 expiry) external whenNotPaused {
        if (id == bytes32(0) || address(bytes20(id)) != msg.sender) revert InvalidAddress();
        if (escrows[id].state != State.None) revert DuplicateEscrow();
        if (seller == address(0) || seller == msg.sender || seller == address(this) || (token != address(0) && token.code.length == 0)) revert InvalidAddress();
        if (token != address(0) && !approvedTokens[token]) revert TokenNotApproved();
        if (amount == 0) revert InvalidAmount();
        if (expiry <= block.timestamp) revert InvalidExpiry();
        escrows[id] = Escrow(msg.sender, seller, token, amount, expiry, State.Created);
        emit EscrowCreated(id, msg.sender, seller, token, amount, expiry);
    }
    function fundEscrow(bytes32 id) external payable nonReentrant whenNotPaused {
        Escrow storage e = escrows[id];
        if (msg.sender != e.buyer) revert Unauthorized();
        if (e.state != State.Created) revert InvalidState();
        if (block.timestamp >= e.expiry) revert InvalidExpiry();
        e.state = State.Funded;
        if (e.token == address(0)) { if (msg.value != e.amount) revert InvalidAmount(); }
        else {
            if (msg.value != 0) revert InvalidAmount();
            if (!approvedTokens[e.token]) revert TokenNotApproved();
            uint256 payerBefore = IERC20(e.token).balanceOf(msg.sender);
            uint256 vaultBefore = IERC20(e.token).balanceOf(address(this));
            IERC20(e.token).safeTransferFrom(msg.sender, address(this), e.amount);
            uint256 payerAfter = IERC20(e.token).balanceOf(msg.sender);
            uint256 vaultAfter = IERC20(e.token).balanceOf(address(this));
            if (payerAfter > payerBefore || payerBefore - payerAfter != e.amount || vaultAfter < vaultBefore || vaultAfter - vaultBefore != e.amount) revert UnsupportedTokenBehavior();
        }
        emit EscrowStateChanged(id, State.Funded);
    }
    function cancelUnfunded(bytes32 id) external {
        Escrow storage e = escrows[id]; if (msg.sender != e.buyer) revert Unauthorized(); if (e.state != State.Created) revert InvalidState();
        e.state = State.Cancelled; emit EscrowStateChanged(id, State.Cancelled);
    }
    function confirmDelivery(bytes32 id) external nonReentrant {
        Escrow storage e = escrows[id]; if (msg.sender != e.buyer) revert Unauthorized(); if (e.state != State.Funded && e.state != State.RefundRequested) revert InvalidState();
        e.state = State.Released; _transfer(e.token, e.seller, e.amount); emit EscrowStateChanged(id, State.Released);
    }
    function requestRefund(bytes32 id) external {
        Escrow storage e = escrows[id]; if (msg.sender != e.buyer) revert Unauthorized(); if (e.state != State.Funded) revert InvalidState();
        e.state = State.RefundRequested; emit EscrowStateChanged(id, State.RefundRequested);
    }
    function acceptRefund(bytes32 id) external nonReentrant {
        Escrow storage e = escrows[id]; if (msg.sender != e.seller) revert Unauthorized(); if (e.state != State.RefundRequested) revert InvalidState();
        e.state = State.Refunded; _transfer(e.token, e.buyer, e.amount); emit EscrowStateChanged(id, State.Refunded);
    }
    function refundExpired(bytes32 id) external nonReentrant {
        Escrow storage e = escrows[id]; if (msg.sender != e.buyer) revert Unauthorized();
        if (e.state != State.Funded && e.state != State.RefundRequested) revert InvalidState(); if (block.timestamp < e.expiry) revert InvalidExpiry();
        e.state = State.Refunded; _transfer(e.token, e.buyer, e.amount); emit EscrowStateChanged(id, State.Refunded);
    }
    function dispute(bytes32 id) external {
        Escrow storage e = escrows[id]; if (msg.sender != e.buyer && msg.sender != e.seller) revert Unauthorized();
        if (e.state != State.Funded && e.state != State.RefundRequested) revert InvalidState();
        e.state = State.Disputed; emit EscrowStateChanged(id, State.Disputed);
    }
    /// @dev Arbitrators can only allocate escrowed funds between the two original parties.
    function resolveDispute(bytes32 id, uint16 buyerBps) external onlyRole(ARBITRATOR_ROLE) nonReentrant {
        Escrow storage e = escrows[id]; if (e.state != State.Disputed) revert InvalidState(); if (buyerBps > 10_000) revert InvalidShare();
        e.state = State.Resolved; uint256 buyerAmount = Math.mulDiv(e.amount, buyerBps, 10_000); uint256 sellerAmount = e.amount - buyerAmount;
        if (buyerAmount > 0) _transfer(e.token, e.buyer, buyerAmount); if (sellerAmount > 0) _transfer(e.token, e.seller, sellerAmount);
        emit DisputeResolved(id, buyerBps, buyerAmount, sellerAmount); emit EscrowStateChanged(id, State.Resolved);
    }
    function _transfer(address token, address to, uint256 amount) internal {
        if (token == address(0)) { (bool ok,) = payable(to).call{value: amount}(""); if (!ok) revert TransferFailed(); }
        else {
            uint256 vaultBefore = IERC20(token).balanceOf(address(this)); uint256 recipientBefore = IERC20(token).balanceOf(to);
            IERC20(token).safeTransfer(to, amount);
            uint256 vaultAfter = IERC20(token).balanceOf(address(this)); uint256 recipientAfter = IERC20(token).balanceOf(to);
            if (vaultAfter > vaultBefore || vaultBefore - vaultAfter != amount || recipientAfter < recipientBefore || recipientAfter - recipientBefore != amount) revert UnsupportedTokenBehavior();
        }
    }
}
