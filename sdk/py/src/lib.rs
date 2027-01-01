//! In-process `PyO3` zero-copy Python bindings for the `nfoldx` Verifiable Core:
//! - `VeriPack`: canonical float-free framing, `merkleize_chunks`, `RedactedMultiproof`
//! - `VeriVM`: lock-free disjoint `LanePool`, `VerificationMode`, GIL-free Wasm execution
//! - `VeriTrie`: `O(1)` persistent `CowArt` fork, byte-metered `DeltaOverlay` with nested marks,
//!   and offline `StateProof` / `DiffProof` verification.

use pyo3::exceptions::PyValueError;
use pyo3::prelude::*;
use pyo3::types::PyBytes;
use std::sync::Arc;
use veripack::{
    build_redacted_multiproof as vp_build_redacted_multiproof,
    merkleize_chunks as vp_merkleize_chunks,
    verify_redacted_multiproof as vp_verify_redacted_multiproof, ByteList, Chunk,
    RedactedMultiproof as CoreRedactedMultiproof, VeriPack, CHUNK_BYTES,
};
use veritrie::{
    anchored_diff_proof_to_json, anchored_proof_to_json, AnchoredDiffProof, AnchoredMerkleProof,
    ArtRoot, BlockHeaderAnchor, CowArt as CoreCowArt, DeltaMark as CoreDeltaMark,
    DeltaOverlay as CoreDeltaOverlay, Merkleizer, ValueTag, PROOF_VERSION,
};
use verivm::{
    ExecutionOutcome as CoreExecutionOutcome, LanePool as CoreLanePool, VeriVm as CoreVeriVm,
    VeriVmLane, VerificationMode,
};

const MAX_FRAME_FIELDS: usize = 4096;

fn parse_chunk32(bytes: &[u8], label: &str) -> PyResult<Chunk> {
    if bytes.len() != CHUNK_BYTES {
        return Err(PyValueError::new_err(format!(
            "{label} must be exactly 32 bytes, got {}",
            bytes.len()
        )));
    }
    let mut out = [0u8; CHUNK_BYTES];
    out.copy_from_slice(bytes);
    Ok(out)
}

fn parse_lane(lane: &str) -> PyResult<VeriVmLane> {
    match lane {
        "standard" | "Standard" => Ok(VeriVmLane::Standard),
        "exit_critical" | "ExitCritical" => Ok(VeriVmLane::ExitCritical),
        other => Err(PyValueError::new_err(format!(
            "invalid lane '{other}'; expected 'standard' or 'exit_critical'"
        ))),
    }
}

fn parse_mode(mode: &str, sample_every: u64) -> PyResult<VerificationMode> {
    match mode {
        "fast" | "Fast" => Ok(VerificationMode::Fast),
        "sampled_oracle" | "SampledOracle" => Ok(VerificationMode::SampledOracle { sample_every }),
        "dual_oracle_strict" | "DualOracleStrict" => Ok(VerificationMode::DualOracleStrict),
        other => Err(PyValueError::new_err(format!(
            "invalid mode '{other}'; expected 'fast', 'sampled_oracle', or 'dual_oracle_strict'"
        ))),
    }
}

// ============================================================================
// VeriPack bindings (canonical float-free codec + RedactedMultiproof)
// ============================================================================

/// Encode a canonical float-free `VeriPack` frame of byte fields:
/// `[u32 field_count LE] ([u32 field_len LE][field_bytes])*`.
#[pyfunction]
fn encode_veripack_frame<'py>(
    py: Python<'py>,
    fields: Vec<Bound<'py, PyBytes>>,
) -> PyResult<Bound<'py, PyBytes>> {
    if fields.len() > MAX_FRAME_FIELDS {
        return Err(PyValueError::new_err("field count exceeds frame limit"));
    }
    let total_bytes: usize = 4 + fields.iter().map(|f| 4 + f.as_bytes().len()).sum::<usize>();
    let mut out = Vec::with_capacity(total_bytes);
    out.extend_from_slice(&(fields.len() as u32).to_le_bytes());
    for field in fields {
        let bytes = field.as_bytes();
        let len = u32::try_from(bytes.len())
            .map_err(|_| PyValueError::new_err("field length exceeds u32"))?;
        out.extend_from_slice(&len.to_le_bytes());
        out.extend_from_slice(bytes);
    }
    Ok(PyBytes::new(py, &out))
}

/// Decode a canonical `VeriPack` frame of byte fields with strict trailing-byte rejection.
#[pyfunction]
fn decode_veripack_frame<'py>(py: Python<'py>, data: &[u8]) -> PyResult<Vec<Bound<'py, PyBytes>>> {
    if data.len() < 4 {
        return Err(PyValueError::new_err("truncated VeriPack frame header"));
    }
    let count = u32::from_le_bytes([data[0], data[1], data[2], data[3]]) as usize;
    if count > MAX_FRAME_FIELDS {
        return Err(PyValueError::new_err("field count exceeds frame limit"));
    }
    let mut pos = 4usize;
    let mut fields = Vec::with_capacity(count);
    for _ in 0..count {
        if pos + 4 > data.len() {
            return Err(PyValueError::new_err("truncated VeriPack field length"));
        }
        let len = u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]])
            as usize;
        pos += 4;
        if pos + len > data.len() {
            return Err(PyValueError::new_err("truncated VeriPack field payload"));
        }
        fields.push(PyBytes::new(py, &data[pos..pos + len]));
        pos += len;
    }
    if pos != data.len() {
        return Err(PyValueError::new_err(
            "non-canonical trailing bytes in VeriPack frame",
        ));
    }
    Ok(fields)
}

/// Compute canonical SHA-256 `ByteList::hash_tree_root` for an arbitrary byte slice.
#[pyfunction]
fn hash_field_bytes<'py>(py: Python<'py>, data: &[u8]) -> Bound<'py, PyBytes> {
    let root = ByteList(data.to_vec()).hash_tree_root();
    PyBytes::new(py, &root)
}

/// Compute canonical SHA-256 Merkle root over a list of 32-byte field chunks.
#[pyfunction]
fn merkleize_chunks<'py>(
    py: Python<'py>,
    chunks: Vec<Bound<'py, PyBytes>>,
) -> PyResult<Bound<'py, PyBytes>> {
    let mut parsed = Vec::with_capacity(chunks.len());
    for (i, c) in chunks.iter().enumerate() {
        parsed.push(parse_chunk32(c.as_bytes(), &format!("chunk[{i}]"))?);
    }
    let root = vp_merkleize_chunks(&parsed);
    Ok(PyBytes::new(py, &root))
}

#[pyclass(name = "RedactedMultiproof")]
#[derive(Clone)]
struct PyRedactedMultiproof {
    inner: CoreRedactedMultiproof,
}

#[pymethods]
impl PyRedactedMultiproof {
    #[getter]
    fn revealed<'py>(&self, py: Python<'py>) -> Vec<(usize, Bound<'py, PyBytes>)> {
        self.inner
            .revealed
            .iter()
            .map(|(g, chunk)| (*g, PyBytes::new(py, chunk)))
            .collect()
    }

    #[getter]
    fn redacted_siblings<'py>(&self, py: Python<'py>) -> Vec<(usize, Bound<'py, PyBytes>)> {
        self.inner
            .redacted_siblings
            .iter()
            .map(|(g, chunk)| (*g, PyBytes::new(py, chunk)))
            .collect()
    }

    fn verify(&self, expected_root: &[u8]) -> PyResult<bool> {
        let root = parse_chunk32(expected_root, "expected_root")?;
        Ok(vp_verify_redacted_multiproof(&self.inner, &root))
    }
}

#[pyfunction]
fn build_redacted_multiproof<'py>(
    chunks: Vec<Bound<'py, PyBytes>>,
    revealed_indices: Vec<usize>,
) -> PyResult<PyRedactedMultiproof> {
    let mut parsed = Vec::with_capacity(chunks.len());
    for (i, c) in chunks.iter().enumerate() {
        parsed.push(parse_chunk32(c.as_bytes(), &format!("chunk[{i}]"))?);
    }
    let inner = vp_build_redacted_multiproof(&parsed, &revealed_indices)
        .map_err(|e| PyValueError::new_err(format!("{e:?}")))?;
    Ok(PyRedactedMultiproof { inner })
}

#[pyfunction]
fn verify_redacted_multiproof(
    proof: &PyRedactedMultiproof,
    expected_root: &[u8],
) -> PyResult<bool> {
    proof.verify(expected_root)
}

// ============================================================================
// VeriVM bindings (LanePool + VerificationMode + GIL-free pooled execution)
// ============================================================================

#[pyclass(name = "LanePool")]
struct PyLanePool {
    inner: Arc<CoreLanePool>,
}

#[pymethods]
impl PyLanePool {
    #[new]
    fn new(standard_cap: usize, exit_cap: usize) -> Self {
        Self {
            inner: Arc::new(CoreLanePool::new(standard_cap, exit_cap)),
        }
    }

    fn active_counts(&self) -> (usize, usize) {
        self.inner.active_counts()
    }
}

#[pyclass(name = "ExecutionOutcome")]
struct PyExecutionOutcome {
    inner: CoreExecutionOutcome,
}

#[pymethods]
impl PyExecutionOutcome {
    #[getter]
    fn result_i32(&self) -> i32 {
        self.inner.trace.result_i32
    }

    #[getter]
    fn fuel_used(&self) -> u64 {
        self.inner.trace.fuel_used
    }

    #[getter]
    fn dynamic_fuel_used(&self) -> u64 {
        self.inner.trace.dynamic_fuel_used
    }

    #[getter]
    fn oracle_verified(&self) -> bool {
        self.inner.oracle_verified
    }

    #[getter]
    fn trace_commitment<'py>(&self, py: Python<'py>) -> Bound<'py, PyBytes> {
        PyBytes::new(py, &self.inner.trace.trace_commitment)
    }
}

#[pyclass(name = "VeriVm")]
struct PyVeriVm {
    inner: Arc<CoreVeriVm>,
}

#[pymethods]
impl PyVeriVm {
    #[new]
    fn new() -> PyResult<Self> {
        let vm = CoreVeriVm::new().map_err(|e| PyValueError::new_err(format!("{e:?}")))?;
        Ok(Self {
            inner: Arc::new(vm),
        })
    }

    fn cached_module_count(&self) -> (usize, usize) {
        self.inner.cached_module_count()
    }

    #[pyo3(signature = (pool, wasm_bytes, entrypoint, arg0, arg1, lane="standard", mode="fast", sample_every=1, sequence_id=0, fuel_limit=100_000, pre_state_root=None, tx_batch_root=None, post_state_root=None))]
    #[allow(clippy::too_many_arguments)]
    fn execute_pooled_i32_pair(
        &self,
        py: Python<'_>,
        pool: &PyLanePool,
        wasm_bytes: &[u8],
        entrypoint: &str,
        arg0: i32,
        arg1: i32,
        lane: &str,
        mode: &str,
        sample_every: u64,
        sequence_id: u64,
        fuel_limit: u64,
        pre_state_root: Option<&[u8]>,
        tx_batch_root: Option<&[u8]>,
        post_state_root: Option<&[u8]>,
    ) -> PyResult<PyExecutionOutcome> {
        let lane_enum = parse_lane(lane)?;
        let mode_enum = parse_mode(mode, sample_every)?;
        let pre = match pre_state_root {
            Some(b) => parse_chunk32(b, "pre_state_root")?,
            None => [0u8; 32],
        };
        let tx = match tx_batch_root {
            Some(b) => parse_chunk32(b, "tx_batch_root")?,
            None => verivm::sha256_bytes(wasm_bytes),
        };
        let post = match post_state_root {
            Some(b) => parse_chunk32(b, "post_state_root")?,
            None => pre,
        };
        let vm = Arc::clone(&self.inner);
        let pool_arc = Arc::clone(&pool.inner);
        let outcome = py
            .allow_threads(move || {
                vm.execute_pooled_i32_pair(
                    &pool_arc,
                    lane_enum,
                    mode_enum,
                    sequence_id,
                    wasm_bytes,
                    entrypoint,
                    arg0,
                    arg1,
                    fuel_limit,
                    pre,
                    tx,
                    post,
                )
            })
            .map_err(|e| PyValueError::new_err(format!("{e:?}")))?;
        Ok(PyExecutionOutcome { inner: outcome })
    }

    /// Execute a batch of `(arg0, arg1)` pairs with the GIL released across the entire batch.
    #[pyo3(signature = (pool, wasm_bytes, entrypoint, pairs, lane="standard", mode="fast", sample_every=1, fuel_limit=100_000))]
    #[allow(clippy::too_many_arguments)]
    fn execute_batch_i32_pair(
        &self,
        py: Python<'_>,
        pool: &PyLanePool,
        wasm_bytes: &[u8],
        entrypoint: &str,
        pairs: Vec<(i32, i32)>,
        lane: &str,
        mode: &str,
        sample_every: u64,
        fuel_limit: u64,
    ) -> PyResult<Vec<PyExecutionOutcome>> {
        let lane_enum = parse_lane(lane)?;
        let mode_enum = parse_mode(mode, sample_every)?;
        let tx = verivm::sha256_bytes(wasm_bytes);
        let vm = Arc::clone(&self.inner);
        let pool_arc = Arc::clone(&pool.inner);
        let outcomes = py
            .allow_threads(move || -> Result<Vec<CoreExecutionOutcome>, verivm::VeriVmError> {
                let mut out = Vec::with_capacity(pairs.len());
                for (seq, (a, b)) in pairs.into_iter().enumerate() {
                    out.push(vm.execute_pooled_i32_pair(
                        &pool_arc,
                        lane_enum,
                        mode_enum,
                        seq as u64,
                        wasm_bytes,
                        entrypoint,
                        a,
                        b,
                        fuel_limit,
                        [0u8; 32],
                        tx,
                        [0u8; 32],
                    )?);
                }
                Ok(out)
            })
            .map_err(|e| PyValueError::new_err(format!("{e:?}")))?;
        Ok(outcomes
            .into_iter()
            .map(|inner| PyExecutionOutcome { inner })
            .collect())
    }
}

// ============================================================================
// VeriTrie bindings (O(1) CowArt fork + DeltaOverlay + offline proofs)
// ============================================================================

#[pyclass(name = "StateProof")]
struct PyStateProof {
    inner: AnchoredMerkleProof,
}

#[pymethods]
impl PyStateProof {
    #[getter]
    fn is_inclusion(&self) -> bool {
        self.inner.proof.is_inclusion
    }

    #[getter]
    fn value_redacted(&self) -> bool {
        self.inner.value_redacted
    }

    #[getter]
    fn state_root<'py>(&self, py: Python<'py>) -> Bound<'py, PyBytes> {
        PyBytes::new(py, &self.inner.anchor.state_root)
    }

    #[getter]
    fn value<'py>(&self, py: Python<'py>) -> Bound<'py, PyBytes> {
        PyBytes::new(py, &self.inner.value)
    }

    fn verify(&self) -> bool {
        Merkleizer::verify_state_proof(&self.inner)
    }

    fn to_json(&self) -> String {
        anchored_proof_to_json(&self.inner)
    }
}

#[pyclass(name = "DiffProof")]
struct PyDiffProof {
    inner: AnchoredDiffProof,
}

#[pymethods]
impl PyDiffProof {
    #[getter]
    fn pre_state_root<'py>(&self, py: Python<'py>) -> Bound<'py, PyBytes> {
        PyBytes::new(py, &self.inner.proof.pre_state_root)
    }

    #[getter]
    fn post_state_root<'py>(&self, py: Python<'py>) -> Bound<'py, PyBytes> {
        PyBytes::new(py, &self.inner.anchor.state_root)
    }

    #[getter]
    fn mutation_count(&self) -> usize {
        self.inner.proof.mutations.len()
    }

    fn verify(&self) -> bool {
        Merkleizer::verify_diff_proof(&self.inner)
    }

    fn to_json(&self) -> String {
        anchored_diff_proof_to_json(&self.inner)
    }
}

#[pyclass(name = "CowArt")]
struct PyCowArt {
    art: CoreCowArt,
    root: ArtRoot,
}

#[pymethods]
impl PyCowArt {
    #[new]
    fn new() -> Self {
        Self {
            art: CoreCowArt::new(),
            root: ArtRoot::default(),
        }
    }

    /// O(1) persistent copy-on-write fork (Arc root clone).
    fn fork(&self) -> Self {
        Self {
            art: CoreCowArt::new(),
            root: self.root.clone(),
        }
    }

    fn put(&mut self, key: &[u8], value: &[u8]) {
        self.root = self.art.upsert(&self.root, key, value);
    }

    fn get<'py>(&self, py: Python<'py>, key: &[u8]) -> Option<Bound<'py, PyBytes>> {
        self.art.get(&self.root, key).map(|v| PyBytes::new(py, &v))
    }

    fn delete(&mut self, key: &[u8]) -> bool {
        let (next, removed) = self.art.remove(&self.root, key);
        self.root = next;
        removed
    }

    fn __len__(&self) -> usize {
        self.root.len()
    }

    fn root_hash<'py>(&self, py: Python<'py>) -> Bound<'py, PyBytes> {
        let hash = Merkleizer::compute_root(&self.root);
        PyBytes::new(py, &hash)
    }

    #[pyo3(signature = (key, block_num=1, redact_value=false))]
    fn prove_state(&self, key: &[u8], block_num: u32, redact_value: bool) -> PyStateProof {
        let state_root = Merkleizer::compute_root(&self.root);
        let existing = self.art.get(&self.root, key);
        let (proof, value, entry_hash) = match existing {
            Some(v) => {
                let eh = veritrie::merkle::hash_entry(key, ValueTag::Bytes, &v);
                (Merkleizer::prove_inclusion(&self.root, key), v, eh)
            }
            None => (
                Merkleizer::prove_non_inclusion(&self.root, key),
                Vec::new(),
                [0u8; 32],
            ),
        };
        let is_redacted = redact_value && proof.is_inclusion;
        let inner = AnchoredMerkleProof {
            version: PROOF_VERSION.to_string(),
            anchor: BlockHeaderAnchor {
                block_num,
                block_id: format!("{block_num:08x}"),
                producer: "nfoldx-py".to_string(),
                state_root,
                header_signature: String::new(),
            },
            value_tag: ValueTag::Bytes,
            value: if is_redacted { Vec::new() } else { value },
            value_redacted: is_redacted,
            entry_hash,
            proof,
        };
        PyStateProof { inner }
    }

    #[pyo3(signature = (other, block_num=1))]
    fn diff_proof(&self, other: &PyCowArt, block_num: u32) -> PyDiffProof {
        let post_root = Merkleizer::compute_root(&other.root);
        let anchor = BlockHeaderAnchor {
            block_num,
            block_id: format!("{block_num:08x}"),
            producer: "nfoldx-py".to_string(),
            state_root: post_root,
            header_signature: String::new(),
        };
        let inner = Merkleizer::prove_diff_roots(&self.root, &other.root, anchor);
        PyDiffProof { inner }
    }
}

#[pyclass(name = "DeltaMark")]
#[derive(Clone, Copy)]
struct PyDeltaMark {
    inner: CoreDeltaMark,
}

#[pyclass(name = "DeltaOverlay")]
struct PyDeltaOverlay {
    inner: CoreDeltaOverlay,
}

#[pymethods]
impl PyDeltaOverlay {
    #[new]
    #[pyo3(signature = (quota_bytes=16_777_216))]
    fn new(quota_bytes: usize) -> Self {
        Self {
            inner: CoreDeltaOverlay::new(quota_bytes),
        }
    }

    fn put(&mut self, key: &[u8], value: &[u8]) -> PyResult<()> {
        self.inner
            .upsert(key, value)
            .map_err(|e| PyValueError::new_err(format!("{e:?}")))
    }

    fn delete(&mut self, key: &[u8]) -> PyResult<()> {
        self.inner
            .remove(key)
            .map_err(|e| PyValueError::new_err(format!("{e:?}")))
    }

    fn get<'py>(&self, py: Python<'py>, base: &PyCowArt, key: &[u8]) -> Option<Bound<'py, PyBytes>> {
        self.inner
            .get(&base.art, &base.root, key)
            .map(|v| PyBytes::new(py, &v))
    }

    fn mark(&self) -> PyDeltaMark {
        PyDeltaMark {
            inner: self.inner.mark(),
        }
    }

    fn rollback_to(&mut self, mark: &PyDeltaMark) {
        self.inner.rollback_to(mark.inner);
    }

    #[getter]
    fn used_bytes(&self) -> usize {
        self.inner.used_bytes()
    }

    #[getter]
    fn quota_bytes(&self) -> usize {
        self.inner.quota_bytes()
    }

    fn commit_to(&self, base: &PyCowArt) -> PyCowArt {
        let next_root = self.inner.commit_to(&base.art, &base.root);
        PyCowArt {
            art: CoreCowArt::new(),
            root: next_root,
        }
    }
}

#[pymodule]
fn _native(m: &Bound<'_, PyModule>) -> PyResult<()> {
    // VeriPack
    m.add_function(wrap_pyfunction!(encode_veripack_frame, m)?)?;
    m.add_function(wrap_pyfunction!(decode_veripack_frame, m)?)?;
    m.add_function(wrap_pyfunction!(hash_field_bytes, m)?)?;
    m.add_function(wrap_pyfunction!(merkleize_chunks, m)?)?;
    m.add_function(wrap_pyfunction!(build_redacted_multiproof, m)?)?;
    m.add_function(wrap_pyfunction!(verify_redacted_multiproof, m)?)?;
    m.add_class::<PyRedactedMultiproof>()?;

    // VeriVM
    m.add_class::<PyLanePool>()?;
    m.add_class::<PyExecutionOutcome>()?;
    m.add_class::<PyVeriVm>()?;

    // VeriTrie
    m.add_class::<PyCowArt>()?;
    m.add_class::<PyStateProof>()?;
    m.add_class::<PyDiffProof>()?;
    m.add_class::<PyDeltaMark>()?;
    m.add_class::<PyDeltaOverlay>()?;
    Ok(())
}
