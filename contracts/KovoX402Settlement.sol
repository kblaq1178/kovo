// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

/// @title KovoX402Settlement
/// @notice Settles x402 payments in native BNB (tBNB on BSC Testnet). The payer sends the price
///         with `pay`; the contract records the payer's nonce, forwards the whole value to the
///         recipient, and emits `PaymentSettled`, which the seller checks before serving the data.
/// @dev    No owner, no storage of funds, no upgrades. Each (payer, nonce) pays once.
contract KovoX402Settlement {
    /// @notice Whether a payer has already used a nonce.
    mapping(address => mapping(bytes32 => bool)) public usedNonces;

    event PaymentSettled(address indexed payer, address indexed recipient, uint256 amount, bytes32 indexed nonce, bytes32 resourceCommitment);

    /// @param recipient    who receives the payment (the seller)
    /// @param nonce        the seller's challenge nonce
    /// @param expiry       the challenge's expiry (unix seconds); later calls revert
    /// @param resourceCommitment keccak256(resource || nonce || salt), with a salt that only the payer
    ///                           and the seller know, so the chain does not reveal which resource was paid for
    function pay(address payable recipient, bytes32 nonce, uint256 expiry, bytes32 resourceCommitment) external payable {
        require(msg.value > 0, "KovoX402: zero value");
        require(recipient != address(0), "KovoX402: zero recipient");
        require(block.timestamp <= expiry, "KovoX402: expired");
        require(!usedNonces[msg.sender][nonce], "KovoX402: nonce used");

        usedNonces[msg.sender][nonce] = true;

        (bool ok, ) = recipient.call{value: msg.value}("");
        require(ok, "KovoX402: transfer failed");

        emit PaymentSettled(msg.sender, recipient, msg.value, nonce, resourceCommitment);
    }
}
