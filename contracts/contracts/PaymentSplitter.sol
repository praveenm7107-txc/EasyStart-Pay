// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;
import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @notice Split deposits become pull-based credits; a rejecting recipient cannot block others.
contract PaymentSplitter is AccessControl, ReentrancyGuard {
    using SafeERC20 for IERC20;
    uint256 public constant MAX_RECIPIENTS = 32;
    bytes32 public constant TOKEN_MANAGER_ROLE = keccak256("TOKEN_MANAGER_ROLE");
    mapping(address => bool) public approvedTokens;
    mapping(address => mapping(address => uint256)) public credits; // token => recipient => base units
    mapping(bytes32 => bool) public processed;
    error InvalidReference(); error InvalidRecipients(); error InvalidShares(); error InvalidAmount(); error InvalidToken(); error DuplicateReference(); error NothingToWithdraw(); error TransferFailed(); error UnsupportedTokenBehavior(); error TokenNotApproved();
    event TokenApprovalChanged(address indexed token, bool approved);
    event DistributionCreated(bytes32 indexed referenceId, address indexed sender, address indexed token, uint256 total);
    event CreditCreated(bytes32 indexed referenceId, address indexed recipient, uint256 amount);
    event Withdrawn(address indexed recipient, address indexed token, uint256 amount);
    constructor(address admin) { if (admin == address(0)) revert InvalidRecipients(); _grantRole(DEFAULT_ADMIN_ROLE, admin); _grantRole(TOKEN_MANAGER_ROLE, admin); }
    function setTokenApproval(address token, bool approved) external onlyRole(TOKEN_MANAGER_ROLE) {
        if (token == address(0) || token.code.length == 0) revert InvalidToken(); approvedTokens[token] = approved; emit TokenApprovalChanged(token, approved);
    }
    function splitNative(bytes32 referenceId, address[] calldata recipients, uint16[] calldata shares) external payable nonReentrant {
        if (msg.value == 0) revert InvalidAmount(); _validate(referenceId, recipients, shares); _allocate(referenceId, address(0), msg.value, recipients, shares);
    }
    function splitToken(bytes32 referenceId, address token, uint256 amount, address[] calldata recipients, uint16[] calldata shares) external nonReentrant {
        if (token == address(0) || token.code.length == 0) revert InvalidToken(); if (amount == 0) revert InvalidAmount(); _validate(referenceId, recipients, shares);
        if (!approvedTokens[token]) revert TokenNotApproved();
        uint256 payerBefore = IERC20(token).balanceOf(msg.sender); uint256 vaultBefore = IERC20(token).balanceOf(address(this));
        IERC20(token).safeTransferFrom(msg.sender, address(this), amount);
        uint256 payerAfter = IERC20(token).balanceOf(msg.sender); uint256 vaultAfter = IERC20(token).balanceOf(address(this));
        if (payerAfter > payerBefore || payerBefore - payerAfter != amount || vaultAfter < vaultBefore || vaultAfter - vaultBefore != amount) revert UnsupportedTokenBehavior();
        _allocate(referenceId, token, amount, recipients, shares);
    }
    function withdraw(address token) external nonReentrant {
        uint256 amount = credits[token][msg.sender]; if (amount == 0) revert NothingToWithdraw(); credits[token][msg.sender] = 0;
        if (token == address(0)) { (bool ok,) = payable(msg.sender).call{value: amount}(""); if (!ok) revert TransferFailed(); }
        else {
            uint256 vaultBefore = IERC20(token).balanceOf(address(this)); uint256 recipientBefore = IERC20(token).balanceOf(msg.sender);
            IERC20(token).safeTransfer(msg.sender, amount);
            uint256 vaultAfter = IERC20(token).balanceOf(address(this)); uint256 recipientAfter = IERC20(token).balanceOf(msg.sender);
            if (vaultAfter > vaultBefore || vaultBefore - vaultAfter != amount || recipientAfter < recipientBefore || recipientAfter - recipientBefore != amount) revert UnsupportedTokenBehavior();
        }
        emit Withdrawn(msg.sender, token, amount);
    }
    function _validate(bytes32 referenceId, address[] calldata recipients, uint16[] calldata shares) internal view {
        if (referenceId == bytes32(0) || address(bytes20(referenceId)) != msg.sender) revert InvalidReference(); if (processed[referenceId]) revert DuplicateReference();
        if (recipients.length == 0 || recipients.length > MAX_RECIPIENTS || recipients.length != shares.length) revert InvalidRecipients();
        uint256 total;
        for (uint256 i; i < recipients.length; ++i) { if (recipients[i] == address(0) || recipients[i] == address(this)) revert InvalidRecipients(); if (shares[i] == 0) revert InvalidShares(); total += shares[i]; for (uint256 j; j < i; ++j) if (recipients[i] == recipients[j]) revert InvalidRecipients(); }
        if (total != 10_000) revert InvalidShares();
    }
    function _allocate(bytes32 referenceId, address token, uint256 amount, address[] calldata recipients, uint16[] calldata shares) internal {
        processed[referenceId] = true; uint256 allocated;
        for (uint256 i; i < recipients.length; ++i) { uint256 part = i == recipients.length - 1 ? amount - allocated : Math.mulDiv(amount, shares[i], 10_000); allocated += part; credits[token][recipients[i]] += part; emit CreditCreated(referenceId, recipients[i], part); }
        emit DistributionCreated(referenceId, msg.sender, token, amount);
    }
}
