// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;
import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";

/// @notice Stores only non-sensitive business references and verification state.
contract MerchantRegistry is AccessControl {
    bytes32 public constant VERIFIER_ROLE = keccak256("VERIFIER_ROLE");
    enum Status { None, Pending, Verified, Rejected, Suspended }
    struct Merchant { bytes32 businessReference; Status status; uint64 updatedAt; }
    mapping(address => Merchant) public merchants;
    error InvalidAddress(); error InvalidReference(); error AlreadyRegistered(); error NotRegistered(); error InvalidStatus();
    event MerchantRegistered(address indexed merchant, bytes32 indexed businessReference);
    event MerchantReferenceChanged(address indexed merchant, bytes32 indexed businessReference);
    event VerificationChanged(address indexed merchant, Status status, address indexed verifier);
    constructor(address admin, address verifier) {
        if (admin == address(0) || verifier == address(0)) revert InvalidAddress();
        _grantRole(DEFAULT_ADMIN_ROLE, admin); _grantRole(VERIFIER_ROLE, verifier);
    }
    function register(bytes32 businessReference) external {
        if (businessReference == bytes32(0)) revert InvalidReference(); if (merchants[msg.sender].status != Status.None) revert AlreadyRegistered();
        merchants[msg.sender] = Merchant(businessReference, Status.Pending, uint64(block.timestamp)); emit MerchantRegistered(msg.sender, businessReference);
    }
    function updateReference(bytes32 businessReference) external {
        if (businessReference == bytes32(0)) revert InvalidReference(); Merchant storage m = merchants[msg.sender]; if (m.status == Status.None) revert NotRegistered();
        m.businessReference = businessReference; m.status = Status.Pending; m.updatedAt = uint64(block.timestamp); emit MerchantReferenceChanged(msg.sender, businessReference);
    }
    function setVerification(address merchant, Status status) external onlyRole(VERIFIER_ROLE) {
        Merchant storage m = merchants[merchant]; if (m.status == Status.None) revert NotRegistered(); if (status != Status.Verified && status != Status.Rejected && status != Status.Suspended) revert InvalidStatus();
        m.status = status; m.updatedAt = uint64(block.timestamp); emit VerificationChanged(merchant, status, msg.sender);
    }
}
