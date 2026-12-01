// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {PQVerify} from "./PQVerify.sol";

/// @title PQMultisig
/// @notice An M-of-N multisig treasury for QoreChain where large and administrative actions need a
///         post-quantum (ML-DSA-87) signature, verified on chain through the `pqcVerify` precompile.
///
/// Risk tiers
///   SMALL    plain native transfer (no calldata) <= smallTxLimit, inside the rolling daily budget.
///            Needs M-of-N ECDSA confirmations only.
///   LARGE    anything else that leaves the wallet: bigger transfers, any contract call (ERC-20
///            transfers, approvals, ...), or a small transfer once the daily budget is spent.
///            Needs M-of-N ECDSA confirmations + one ML-DSA-87 signature from a confirming owner.
///   CRITICAL calls to the wallet itself (owners, threshold, limits, timelock, PQ keys).
///            Needs M-of-N ECDSA confirmations + one ML-DSA-87 signature + a timelock.
///
/// Threat model in one line: an attacker holding EVERY owner's ECDSA key can move at most
/// `dailyLimit` per day in transfers of at most `smallTxLimit`, and nothing else.
contract PQMultisig {
    // ---------------------------------------------------------------- types

    enum Tier {
        Small,
        Large,
        Critical
    }

    struct Proposal {
        address to;
        uint256 value;
        bytes data;
        address proposer;
        uint64 queuedAt; // when confirmations first reached the threshold (0 = not yet)
        bool executed;
        bool cancelled;
    }

    // ------------------------------------------------------------- constants

    bytes32 public constant EXECUTE_TYPEHASH = keccak256("PQMultisig.execute.v1");
    bytes32 public constant ROTATE_TYPEHASH = keccak256("PQMultisig.rotate.v1");
    uint256 public constant MAX_OWNERS = 20;
    uint256 public constant DAY = 1 days;

    // ----------------------------------------------------------------- state

    address[] internal _owners;
    mapping(address => bool) public isOwner;
    /// @notice keccak256 of each owner's ML-DSA-87 public key. Storing the hash keeps the 2592-byte key
    ///         in calldata (~41k gas) instead of storage (~1.8M gas per owner).
    mapping(address => bytes32) public pqKeyHash;
    mapping(address => uint256) public rotationNonce;

    uint256 public threshold;
    uint256 public smallTxLimit;
    uint256 public dailyLimit;
    uint256 public timelockDelay;

    uint256 public spentToday;
    uint256 public dayStart;

    Proposal[] internal _proposals;
    mapping(uint256 => mapping(address => bool)) public confirmed;

    // ---------------------------------------------------------------- events

    event Deposit(address indexed from, uint256 amount);
    event Proposed(
        uint256 indexed id, address indexed proposer, address to, uint256 value, bytes data, Tier tier
    );
    event Confirmed(uint256 indexed id, address indexed owner);
    event Revoked(uint256 indexed id, address indexed owner);
    event Queued(uint256 indexed id, uint64 queuedAt);
    event Cancelled(uint256 indexed id, address indexed owner);
    event Executed(uint256 indexed id, Tier tier, bool pqVerified, address pqSigner);
    event OwnerAdded(address indexed owner, bytes32 pqKeyHash);
    event OwnerRemoved(address indexed owner);
    event ThresholdChanged(uint256 threshold);
    event LimitsChanged(uint256 smallTxLimit, uint256 dailyLimit);
    event TimelockChanged(uint256 delay);
    event PQKeySet(address indexed owner, bytes32 pqKeyHash);

    // ---------------------------------------------------------------- errors

    error NotOwner();
    error NotSelf();
    error BadConfig();
    error UnknownProposal();
    error ProposalClosed();
    error AlreadyConfirmed();
    error NotConfirmed();
    error BelowThreshold();
    error TimelockActive(uint256 readyAt);
    error DailyLimitExceeded(uint256 remaining);
    error PQSignatureRequired();
    error PQSignerInvalid();
    error PQKeyMismatch();
    error PQSignatureInvalid();
    error CallFailed(bytes reason);

    // ------------------------------------------------------------- modifiers

    modifier onlyOwner() {
        if (!isOwner[msg.sender]) revert NotOwner();
        _;
    }

    /// Admin functions run only as a proposal the wallet executes on itself (CRITICAL tier).
    modifier onlySelf() {
        if (msg.sender != address(this)) revert NotSelf();
        _;
    }

    // ----------------------------------------------------------- constructor

    /// @param owners_      initial owners (EVM addresses of their coin-60 accounts)
    /// @param keyHashes_   keccak256 of each owner's ML-DSA-87 public key, same order as owners_
    constructor(
        address[] memory owners_,
        bytes32[] memory keyHashes_,
        uint256 threshold_,
        uint256 smallTxLimit_,
        uint256 dailyLimit_,
        uint256 timelockDelay_
    ) {
        uint256 n = owners_.length;
        if (n == 0 || n > MAX_OWNERS || keyHashes_.length != n) revert BadConfig();
        for (uint256 i; i < n; ++i) {
            _addOwner(owners_[i], keyHashes_[i]);
        }
        _setThreshold(threshold_);
        _setLimits(smallTxLimit_, dailyLimit_);
        timelockDelay = timelockDelay_;
        dayStart = block.timestamp;
        emit TimelockChanged(timelockDelay_);
    }

    receive() external payable {
        emit Deposit(msg.sender, msg.value);
    }

    // -------------------------------------------------------- proposal flow

    /// @notice Propose a call. The proposer's confirmation is counted automatically.
    function propose(address to, uint256 value, bytes calldata data) external onlyOwner returns (uint256 id) {
        id = _proposals.length;
        _proposals.push(
            Proposal({
                to: to,
                value: value,
                data: data,
                proposer: msg.sender,
                queuedAt: 0,
                executed: false,
                cancelled: false
            })
        );
        emit Proposed(id, msg.sender, to, value, data, tierOf(id));
        _confirm(id);
    }

    function confirm(uint256 id) external onlyOwner {
        _open(id);
        _confirm(id);
    }

    function revoke(uint256 id) external onlyOwner {
        _open(id);
        if (!confirmed[id][msg.sender]) revert NotConfirmed();
        confirmed[id][msg.sender] = false;
        emit Revoked(id, msg.sender);
    }

    /// @notice Start the timelock for a proposal that reached the threshold without a fresh confirmation
    ///         (e.g. after the threshold was lowered).
    function queue(uint256 id) external onlyOwner {
        Proposal storage p = _open(id);
        if (confirmationCount(id) < threshold) revert BelowThreshold();
        if (p.queuedAt == 0) {
            p.queuedAt = uint64(block.timestamp);
            emit Queued(id, p.queuedAt);
        }
    }

    /// @notice Any owner may cancel an open proposal. A thief with ECDSA keys can therefore delay
    ///         the wallet (griefing) but can never move funds beyond the SMALL tier.
    function cancel(uint256 id) external onlyOwner {
        Proposal storage p = _open(id);
        p.cancelled = true;
        emit Cancelled(id, msg.sender);
    }

    /// @notice Execute a proposal that has enough confirmations.
    /// @param pqSigner  a confirming owner whose ML-DSA-87 key signs `pqDigest(id)`; ignored (pass
    ///                  address(0) and empty bytes) for a SMALL proposal inside the daily budget.
    /// @param pqPubKey  that owner's full 2592-byte public key (must hash to pqKeyHash[pqSigner])
    /// @param pqSig     4627-byte ML-DSA-87 signature over abi.encodePacked(pqDigest(id))
    function execute(uint256 id, address pqSigner, bytes calldata pqPubKey, bytes calldata pqSig)
        external
        onlyOwner
    {
        Proposal storage p = _open(id);
        if (confirmationCount(id) < threshold) revert BelowThreshold();

        Tier tier = tierOf(id);

        if (tier == Tier.Critical) {
            // queuedAt can be 0 if the threshold was lowered after the last confirmation: the
            // timelock must start first (call queue), it is never skipped.
            if (p.queuedAt == 0) revert TimelockActive(type(uint256).max);
            uint256 readyAt = uint256(p.queuedAt) + timelockDelay;
            if (block.timestamp < readyAt) revert TimelockActive(readyAt);
        }

        bool usePQ = tier != Tier.Small || pqSig.length != 0;
        if (usePQ) {
            if (pqSig.length == 0) revert PQSignatureRequired();
            _checkPQ(id, pqSigner, pqPubKey, pqSig);
        } else {
            _spendFromDailyBudget(p.value);
        }

        p.executed = true; // effects before interaction (re-entrancy safe)
        emit Executed(id, tier, usePQ, usePQ ? pqSigner : address(0));

        (bool ok, bytes memory ret) = p.to.call{value: p.value}(p.data);
        if (!ok) revert CallFailed(ret);
    }

    // ----------------------------------------------------- PQ key rotation

    /// @notice An owner rotates their own PQ key. Requires a signature from the CURRENT PQ key, so a
    ///         stolen ECDSA key alone cannot swap in an attacker-controlled PQ key.
    function rotatePQKey(bytes32 newKeyHash, bytes calldata oldPubKey, bytes calldata sig)
        external
        onlyOwner
    {
        if (newKeyHash == bytes32(0)) revert BadConfig();
        if (keccak256(oldPubKey) != pqKeyHash[msg.sender]) revert PQKeyMismatch();
        bytes32 digest = rotateDigest(msg.sender, newKeyHash);
        if (!PQVerify.verify(oldPubKey, sig, abi.encodePacked(digest))) revert PQSignatureInvalid();
        rotationNonce[msg.sender]++;
        pqKeyHash[msg.sender] = newKeyHash;
        emit PQKeySet(msg.sender, newKeyHash);
    }

    // ----------------------------------------------- admin (CRITICAL tier)

    function addOwner(address owner, bytes32 keyHash) external onlySelf {
        if (_owners.length >= MAX_OWNERS) revert BadConfig();
        _addOwner(owner, keyHash);
    }

    function removeOwner(address owner) external onlySelf {
        if (!isOwner[owner] || _owners.length - 1 < threshold) revert BadConfig();
        isOwner[owner] = false;
        delete pqKeyHash[owner];
        uint256 n = _owners.length;
        for (uint256 i; i < n; ++i) {
            if (_owners[i] == owner) {
                _owners[i] = _owners[n - 1];
                _owners.pop();
                break;
            }
        }
        emit OwnerRemoved(owner);
    }

    function changeThreshold(uint256 threshold_) external onlySelf {
        _setThreshold(threshold_);
    }

    function setLimits(uint256 smallTxLimit_, uint256 dailyLimit_) external onlySelf {
        _setLimits(smallTxLimit_, dailyLimit_);
    }

    function setTimelock(uint256 delay) external onlySelf {
        timelockDelay = delay;
        emit TimelockChanged(delay);
    }

    /// @notice Recovery path for an owner who lost their PQ key: the other owners reset it through a
    ///         CRITICAL proposal (PQ-signed by another owner + timelock).
    function setOwnerPQKey(address owner, bytes32 keyHash) external onlySelf {
        if (!isOwner[owner] || keyHash == bytes32(0)) revert BadConfig();
        pqKeyHash[owner] = keyHash;
        rotationNonce[owner]++;
        emit PQKeySet(owner, keyHash);
    }

    // ----------------------------------------------------------------- views

    function owners() external view returns (address[] memory) {
        return _owners;
    }

    function proposalCount() external view returns (uint256) {
        return _proposals.length;
    }

    function getProposal(uint256 id) external view returns (Proposal memory) {
        if (id >= _proposals.length) revert UnknownProposal();
        return _proposals[id];
    }

    /// @notice Confirmations from CURRENT owners only (removed owners stop counting).
    function confirmationCount(uint256 id) public view returns (uint256 count) {
        uint256 n = _owners.length;
        for (uint256 i; i < n; ++i) {
            if (confirmed[id][_owners[i]]) ++count;
        }
    }

    function tierOf(uint256 id) public view returns (Tier) {
        if (id >= _proposals.length) revert UnknownProposal();
        Proposal storage p = _proposals[id];
        if (p.to == address(this)) return Tier.Critical;
        if (p.data.length == 0 && p.value <= smallTxLimit) return Tier.Small;
        return Tier.Large;
    }

    /// @notice How much the SMALL tier may still spend in the current 24h window.
    function remainingDailyBudget() public view returns (uint256) {
        if (block.timestamp >= dayStart + DAY) return dailyLimit;
        return spentToday >= dailyLimit ? 0 : dailyLimit - spentToday;
    }

    /// @notice The 32-byte digest an owner signs with ML-DSA-87 to approve proposal `id`.
    ///         Bound to the chain, this wallet, the proposal id and its exact contents, so a signature
    ///         cannot be replayed on another proposal, wallet or chain. Off chain, sign the raw 32 bytes.
    function pqDigest(uint256 id) public view returns (bytes32) {
        if (id >= _proposals.length) revert UnknownProposal();
        Proposal storage p = _proposals[id];
        return keccak256(
            abi.encode(EXECUTE_TYPEHASH, block.chainid, address(this), id, p.to, p.value, keccak256(p.data))
        );
    }

    function rotateDigest(address owner, bytes32 newKeyHash) public view returns (bytes32) {
        return keccak256(
            abi.encode(ROTATE_TYPEHASH, block.chainid, address(this), owner, newKeyHash, rotationNonce[owner])
        );
    }

    // -------------------------------------------------------------- internal

    function _open(uint256 id) internal view returns (Proposal storage p) {
        if (id >= _proposals.length) revert UnknownProposal();
        p = _proposals[id];
        if (p.executed || p.cancelled) revert ProposalClosed();
    }

    function _confirm(uint256 id) internal {
        if (confirmed[id][msg.sender]) revert AlreadyConfirmed();
        confirmed[id][msg.sender] = true;
        emit Confirmed(id, msg.sender);
        Proposal storage p = _proposals[id];
        if (p.queuedAt == 0 && confirmationCount(id) >= threshold) {
            p.queuedAt = uint64(block.timestamp);
            emit Queued(id, p.queuedAt);
        }
    }

    function _checkPQ(uint256 id, address signer, bytes calldata pubKey, bytes calldata sig) internal view {
        if (!isOwner[signer] || !confirmed[id][signer]) revert PQSignerInvalid();
        bytes32 expected = pqKeyHash[signer];
        if (expected == bytes32(0) || keccak256(pubKey) != expected) revert PQKeyMismatch();
        if (!PQVerify.verify(pubKey, sig, abi.encodePacked(pqDigest(id)))) revert PQSignatureInvalid();
    }

    function _spendFromDailyBudget(uint256 amount) internal {
        if (block.timestamp >= dayStart + DAY) {
            dayStart = block.timestamp;
            spentToday = 0;
        }
        uint256 remaining = dailyLimit > spentToday ? dailyLimit - spentToday : 0;
        if (amount > remaining) revert DailyLimitExceeded(remaining);
        spentToday += amount;
    }

    function _addOwner(address owner, bytes32 keyHash) internal {
        if (owner == address(0) || owner == address(this) || isOwner[owner] || keyHash == bytes32(0)) {
            revert BadConfig();
        }
        isOwner[owner] = true;
        pqKeyHash[owner] = keyHash;
        _owners.push(owner);
        emit OwnerAdded(owner, keyHash);
    }

    function _setThreshold(uint256 threshold_) internal {
        if (threshold_ == 0 || threshold_ > _owners.length) revert BadConfig();
        threshold = threshold_;
        emit ThresholdChanged(threshold_);
    }

    function _setLimits(uint256 smallTxLimit_, uint256 dailyLimit_) internal {
        if (smallTxLimit_ > dailyLimit_) revert BadConfig();
        smallTxLimit = smallTxLimit_;
        dailyLimit = dailyLimit_;
        emit LimitsChanged(smallTxLimit_, dailyLimit_);
    }
}
