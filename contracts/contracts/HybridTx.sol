// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title HybridTx
/// @notice Reads a QoreChain native (Cosmos-lane) transaction that carries the
///         hybrid secp256k1 + ML-DSA-87 signature extension, entirely from
///         calldata, and rebuilds the values a contract needs to check it:
///
///         - the memo (TxBody field 2),
///         - the ML-DSA-87 signature (TxBody field 1023, `PQCHybridSignature`),
///         - the exact bytes the ML-DSA-87 key signed ("hybrid sign bytes v2"):
///             "qorechain-pqc-hybrid-v2" || be64(len chainId) || chainId
///             || be32(len body') || body' || be32(len authInfo) || authInfo
///           where body' is the TxBody with the PQC extension field removed,
///         - the native transaction hash: sha256 of the TxRaw encoding
///             0x0a len body || 0x12 len authInfo || 0x1a len signature.
///
///         The ML-DSA-87 signature itself is checked by the caller through the
///         QoreChain `pqcVerify` precompile.
library HybridTx {
    error MalformedTx();
    error MissingPqcSignature();
    error DuplicatePqcSignature();
    error UnsupportedPqcAlgorithm(uint256 algorithmId);
    error UnexpectedPqcSignatureLength(uint256 length);

    /// FIPS 204: every ML-DSA-87 signature is exactly this long.
    uint256 internal constant ML_DSA_87_SIGNATURE_BYTES = 4627;

    /// keccak256 of the extension's protobuf type URL.
    bytes32 private constant PQC_EXT_TYPE_HASH = keccak256("/qorechain.pqc.v1.PQCHybridSignature");

    /// Domain prefix of the v2 hybrid sign bytes (x/pqc/types.HybridSignBytes).
    bytes private constant SIGN_BYTES_DOMAIN = "qorechain-pqc-hybrid-v2";

    /// `algorithm_id` of ML-DSA-87 (Dilithium-5) in the PQC module.
    uint256 internal constant ALG_ML_DSA_87 = 1;

    uint256 private constant FIELD_MEMO = 2;
    uint256 private constant FIELD_EXTENSION_OPTIONS = 1023;

    struct Parsed {
        /// The bytes the ML-DSA-87 key signed.
        bytes signBytes;
        /// sha256 of the TxRaw: the transaction hash explorers show.
        bytes32 txHash;
        /// Offsets of the memo inside `body` (empty when the tx has no memo).
        uint256 memoStart;
        uint256 memoEnd;
        /// Offsets of the ML-DSA-87 signature inside `body`.
        uint256 sigStart;
        uint256 sigEnd;
    }

    /// @param body         TxRaw.body_bytes, with the PQC extension still inside.
    /// @param authInfo     TxRaw.auth_info_bytes.
    /// @param classicalSig TxRaw.signatures[0] (the 64-byte secp256k1 r||s).
    /// @param chainId      The native chain id, e.g. "qorechain-diana".
    function parse(
        bytes calldata body,
        bytes calldata authInfo,
        bytes calldata classicalSig,
        bytes memory chainId
    ) internal pure returns (Parsed memory p) {
        uint256 len = body.length;
        uint256 pos;
        uint256 extStart;
        uint256 extEnd;
        bool found;

        while (pos < len) {
            uint256 fieldStart = pos;
            uint256 key;
            (key, pos) = _varint(body, pos);
            uint256 num = key >> 3;
            uint256 wire = key & 7;

            if (wire == 2) {
                uint256 l;
                (l, pos) = _varint(body, pos);
                if (l > len - pos) revert MalformedTx();
                uint256 end = pos + l;

                if (num == FIELD_MEMO) {
                    p.memoStart = pos;
                    p.memoEnd = end;
                } else if (num == FIELD_EXTENSION_OPTIONS) {
                    (bool isPqc, uint256 sigStart, uint256 sigEnd) = _readExtension(body, pos, end);
                    if (isPqc) {
                        if (found) revert DuplicatePqcSignature();
                        found = true;
                        extStart = fieldStart;
                        extEnd = end;
                        p.sigStart = sigStart;
                        p.sigEnd = sigEnd;
                    }
                }
                pos = end;
            } else if (wire == 0) {
                (, pos) = _varint(body, pos);
            } else if (wire == 1) {
                pos += 8;
            } else if (wire == 5) {
                pos += 4;
            } else {
                revert MalformedTx();
            }
        }
        if (pos != len) revert MalformedTx();
        if (!found) revert MissingPqcSignature();

        bytes memory bodyWithoutExt = bytes.concat(body[:extStart], body[extEnd:]);
        p.signBytes = abi.encodePacked(
            SIGN_BYTES_DOMAIN,
            uint64(chainId.length),
            chainId,
            uint32(bodyWithoutExt.length),
            bodyWithoutExt,
            uint32(authInfo.length),
            authInfo
        );
        p.txHash = sha256(
            abi.encodePacked(
                bytes1(0x0a),
                _encodeVarint(len),
                body,
                bytes1(0x12),
                _encodeVarint(authInfo.length),
                authInfo,
                bytes1(0x1a),
                _encodeVarint(classicalSig.length),
                classicalSig
            )
        );
    }

    /// Reads one `extension_options` entry (a protobuf `Any`). Returns whether
    /// it is the PQC hybrid signature and, if so, where its signature bytes are.
    function _readExtension(bytes calldata body, uint256 start, uint256 end)
        private
        pure
        returns (bool isPqc, uint256 sigStart, uint256 sigEnd)
    {
        bool typeMatches;
        uint256 valueStart;
        uint256 valueEnd;
        uint256 pos = start;

        while (pos < end) {
            uint256 key;
            (key, pos) = _varint(body, pos);
            if (key & 7 != 2) revert MalformedTx();
            uint256 l;
            (l, pos) = _varint(body, pos);
            if (l > end - pos) revert MalformedTx();
            uint256 num = key >> 3;
            if (num == 1) {
                typeMatches = keccak256(body[pos:pos + l]) == PQC_EXT_TYPE_HASH;
            } else if (num == 2) {
                valueStart = pos;
                valueEnd = pos + l;
            }
            pos += l;
        }
        if (pos != end) revert MalformedTx();
        if (!typeMatches) return (false, 0, 0);

        // PQCHybridSignature { uint32 algorithm_id = 1; bytes pqc_signature = 2; bytes pqc_public_key = 3; }
        uint256 algorithmId;
        pos = valueStart;
        while (pos < valueEnd) {
            uint256 key;
            (key, pos) = _varint(body, pos);
            uint256 num = key >> 3;
            uint256 wire = key & 7;
            if (wire == 0) {
                uint256 v;
                (v, pos) = _varint(body, pos);
                if (num == 1) algorithmId = v;
            } else if (wire == 2) {
                uint256 l;
                (l, pos) = _varint(body, pos);
                if (l > valueEnd - pos) revert MalformedTx();
                if (num == 2) {
                    sigStart = pos;
                    sigEnd = pos + l;
                }
                pos += l;
            } else {
                revert MalformedTx();
            }
        }
        if (pos != valueEnd) revert MalformedTx();
        if (algorithmId != ALG_ML_DSA_87) revert UnsupportedPqcAlgorithm(algorithmId);
        if (sigEnd == sigStart) revert MissingPqcSignature();
        if (sigEnd - sigStart != ML_DSA_87_SIGNATURE_BYTES) revert UnexpectedPqcSignatureLength(sigEnd - sigStart);
        return (true, sigStart, sigEnd);
    }

    /// Protobuf base-128 varint, at most 10 bytes.
    function _varint(bytes calldata data, uint256 pos) private pure returns (uint256 value, uint256 next) {
        uint256 shift;
        for (uint256 i; i < 10; ++i) {
            if (pos >= data.length) revert MalformedTx();
            uint8 b = uint8(data[pos++]);
            value |= uint256(b & 0x7f) << shift;
            if (b & 0x80 == 0) return (value, pos);
            shift += 7;
        }
        revert MalformedTx();
    }

    function _encodeVarint(uint256 value) private pure returns (bytes memory out) {
        bytes memory buf = new bytes(10);
        uint256 n;
        while (value >= 0x80) {
            buf[n++] = bytes1(uint8(value & 0x7f) | 0x80);
            value >>= 7;
        }
        buf[n++] = bytes1(uint8(value));
        out = new bytes(n);
        for (uint256 i; i < n; ++i) out[i] = buf[i];
    }
}
