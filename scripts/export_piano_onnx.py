#!/usr/bin/env python3
"""
Reproducible ONNX export & verification script for LumiKeys piano transcription.

Exports the note-only acoustic branch of ByteDance's High-Resolution Piano
Transcription model (Regress_onset_offset_frame_velocity_CRNN, MIT license,
MAESTRO-trained, note F1 = 0.9677) to browser-ready ONNX (opset 17) suitable
for onnxruntime-web (WebGPU + WASM).

Design choices for browser deployment:
  1. Strips the 3 unused pedal sub-models (~18.3M params) and keeps STFT +
     Log-Mel extraction outside the ONNX graph (~4.4M frozen DFT/mel params),
     reducing the model from 42.95M -> 20.22M parameters.
  2. Fuses eval-mode BatchNorm layers (bn0 into elementwise scale+bias,
     conv+bn via constant folding, fc5+bn5 into Linear weights/bias) and
     provides fixed batch=1 zero initial hidden states for BiGRUs so the
     exported graph uses only standard, WebGPU/WASM-friendly ONNX opset 17 ops.
  3. Exports & benchmarks:
       - FP32 reference            (piano_pro_fp32.onnx)
       - FP16 weight-compressed    (piano_pro_fp16.onnx)  [final -> piano_pro.onnx]
       - INT8 dynamic quantized    (piano_pro_int8.onnx)
     The FP16 weight-compressed variant stores all large weights as IEEE FP16
     (~40.5 MB / ~38.6 MiB) and casts them to FP32 via constant-folded Cast
     nodes at session init — halving download size without requiring WebGPU's
     optional `shader-f16` extension or FP16 CPU/WASM kernels (full-FP16 compute
     segfaults ORT 1.32's CPU extended FP16 graph optimizer and fails on GPUs
     lacking `shader-f16`).
  4. Verifies operator compliance, numerical accuracy (max abs error, MAE,
     cosine similarity, decoded MIDI note parity), file sizes, and latency on
     a real 10-second solo piano recording.

Usage:
  .tools/piano-onnx-venv/bin/python scripts/export_piano_onnx.py
"""

from __future__ import annotations

import argparse
import os
import shutil
import time
import urllib.request
from pathlib import Path
from typing import Dict, List, Tuple

import librosa
import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper
import onnxruntime as ort
from onnxruntime.quantization import QuantType, quantize_dynamic
import soundfile as sf
import torch
import torch.nn as nn
import torch.nn.functional as F

from piano_transcription_inference.models import (
    AcousticModelCRnn8Dropout,
    Regress_onset_offset_frame_velocity_CRNN,
)
from piano_transcription_inference.utilities import RegressionPostProcessor


# ---------------------------------------------------------------------------
# Official ByteDance checkpoint & real piano verification clip
# ---------------------------------------------------------------------------
ZENODO_CHECKPOINT_URL = (
    "https://zenodo.org/record/4034264/files/"
    "CRNN_note_F1%3D0.9677_pedal_F1%3D0.9186.pth?download=1"
)
DEFAULT_CHECKPOINT_PATH = Path(
    ".tools/checkpoints/CRNN_note_F1=0.9677_pedal_F1=0.9186.pth"
)
DEFAULT_AUDIO_PATH = Path(".tools/test_audio/piano_10s.wav")
DEFAULT_EXPORT_DIR = Path(".tools/export")
DEFAULT_FINAL_PATH = DEFAULT_EXPORT_DIR / "piano_pro.onnx"

# Audio preprocessing contract (exact match to torchlibrosa / ByteDance)
SAMPLE_RATE = 16000
N_FFT = 2048
WIN_LENGTH = 2048
HOP_LENGTH = 160  # sample_rate // frames_per_second (100 fps)
N_MELS = 229
F_MIN = 30.0
F_MAX = 8000.0  # sample_rate // 2
SEGMENT_SECONDS = 10
SEGMENT_SAMPLES = SAMPLE_RATE * SEGMENT_SECONDS  # 160000
SEGMENT_FRAMES = SEGMENT_SAMPLES // HOP_LENGTH + 1  # 1001 (center=True)
FRAMES_PER_SECOND = 100
CLASSES_NUM = 88
BEGIN_NOTE = 21  # A0
VELOCITY_SCALE = 128
LOG_REF = 1.0
LOG_AMIN = 1e-10
LOG_TOP_DB = None

# Operators known to be standard ai.onnx ops supported by onnxruntime-web
# (WebGPU EP + WASM EP fallback for recurrent / dynamic-quantized ops).
ORT_WEB_STANDARD_OPS = {
    "Add",
    "AveragePool",
    "BatchNormalization",
    "Cast",
    "Concat",
    "Constant",
    "ConstantOfShape",
    "Conv",
    "ConvInteger",
    "DequantizeLinear",
    "DynamicQuantizeLinear",
    "GRU",
    "Gather",
    "Gemm",
    "Identity",
    "MatMul",
    "MatMulInteger",
    "Mul",
    "QuantizeLinear",
    "Relu",
    "Reshape",
    "Shape",
    "Sigmoid",
    "Slice",
    "Sqrt",
    "Squeeze",
    "Sub",
    "Transpose",
    "Unsqueeze",
}


# ---------------------------------------------------------------------------
# Eval-mode fused, browser-friendly PyTorch wrapper
# ---------------------------------------------------------------------------
def fuse_conv_bn(conv: nn.Conv2d, bn: nn.BatchNorm2d) -> nn.Conv2d:
    """Fold eval-mode BatchNorm2d into Conv2d weights and bias."""
    fused = nn.Conv2d(
        in_channels=conv.in_channels,
        out_channels=conv.out_channels,
        kernel_size=conv.kernel_size,
        stride=conv.stride,
        padding=conv.padding,
        dilation=conv.dilation,
        groups=conv.groups,
        bias=True,
    )
    with torch.no_grad():
        scale = bn.weight / torch.sqrt(bn.running_var + bn.eps)
        w = conv.weight * scale.reshape(-1, 1, 1, 1)
        b_conv = (
            conv.bias
            if conv.bias is not None
            else torch.zeros(conv.out_channels, dtype=w.dtype)
        )
        b = (b_conv - bn.running_mean) * scale + bn.bias
        fused.weight.copy_(w)
        fused.bias.copy_(b)
    return fused


def fuse_linear_bn1d(linear: nn.Linear, bn: nn.BatchNorm1d) -> nn.Linear:
    """Fold eval-mode BatchNorm1d into Linear weights and bias."""
    fused = nn.Linear(linear.in_features, linear.out_features, bias=True)
    with torch.no_grad():
        scale = bn.weight / torch.sqrt(bn.running_var + bn.eps)
        w = linear.weight * scale.reshape(-1, 1)
        b_lin = (
            linear.bias
            if linear.bias is not None
            else torch.zeros(linear.out_features, dtype=w.dtype)
        )
        b = (b_lin - bn.running_mean) * scale + bn.bias
        fused.weight.copy_(w)
        fused.bias.copy_(b)
    return fused


class FusedConvBlock(nn.Module):
    def __init__(self, conv_block: nn.Module):
        super().__init__()
        self.conv1 = fuse_conv_bn(conv_block.conv1, conv_block.bn1)
        self.conv2 = fuse_conv_bn(conv_block.conv2, conv_block.bn2)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        x = F.relu(self.conv1(x))
        x = F.relu(self.conv2(x))
        x = F.avg_pool2d(x, kernel_size=(1, 2))
        return x


class FusedAcousticBranch(nn.Module):
    """Eval-mode equivalent of AcousticModelCRnn8Dropout for batch_size=1."""

    def __init__(self, branch: AcousticModelCRnn8Dropout):
        super().__init__()
        self.conv_block1 = FusedConvBlock(branch.conv_block1)
        self.conv_block2 = FusedConvBlock(branch.conv_block2)
        self.conv_block3 = FusedConvBlock(branch.conv_block3)
        self.conv_block4 = FusedConvBlock(branch.conv_block4)
        self.fc5 = fuse_linear_bn1d(branch.fc5, branch.bn5)
        self.gru = branch.gru
        self.fc = branch.fc
        # Fixed zero initial hidden state for batch_size=1 avoids dynamic
        # Shape/ConstantOfShape ops during ONNX export.
        self.register_buffer("h0", torch.zeros(4, 1, 256, dtype=torch.float32))

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        x = self.conv_block1(x)
        x = self.conv_block2(x)
        x = self.conv_block3(x)
        x = self.conv_block4(x)
        # (1, 128, T, 14) -> (1, T, 128, 14) -> (1, T, 1792)
        x = x.transpose(1, 2).reshape(1, -1, 1792)
        x = F.relu(self.fc5(x))
        x, _ = self.gru(x, self.h0)
        return torch.sigmoid(self.fc(x))


class NoteAcousticONNXWrapper(nn.Module):
    """
    Browser-ready acoustic wrapper around Regress_onset_offset_frame_velocity_CRNN.

    Input:
      logmel: (1, 1, T, 229) float32 log-mel spectrogram in dB:
              10 * log10(max(power_spec @ mel_filterbank.T, 1e-10))

    Outputs (each (1, T, 88) float32 in [0, 1]):
      reg_onset_output
      reg_offset_output
      frame_output
      velocity_output
    """

    def __init__(self, note_model: Regress_onset_offset_frame_velocity_CRNN):
        super().__init__()
        bn0 = note_model.bn0
        with torch.no_grad():
            scale = bn0.weight / torch.sqrt(bn0.running_var + bn0.eps)
            bias = bn0.bias - bn0.running_mean * scale
        self.register_buffer("bn0_scale", scale.reshape(1, 1, 1, N_MELS).clone())
        self.register_buffer("bn0_bias", bias.reshape(1, 1, 1, N_MELS).clone())

        self.frame_model = FusedAcousticBranch(note_model.frame_model)
        self.reg_onset_model = FusedAcousticBranch(note_model.reg_onset_model)
        self.reg_offset_model = FusedAcousticBranch(note_model.reg_offset_model)
        self.velocity_model = FusedAcousticBranch(note_model.velocity_model)

        self.reg_onset_gru = note_model.reg_onset_gru
        self.reg_onset_fc = note_model.reg_onset_fc
        self.frame_gru = note_model.frame_gru
        self.frame_fc = note_model.frame_fc

        self.register_buffer("onset_h0", torch.zeros(2, 1, 256, dtype=torch.float32))
        self.register_buffer("frame_h0", torch.zeros(2, 1, 256, dtype=torch.float32))

    def forward(
        self, logmel: torch.Tensor
    ) -> Tuple[torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor]:
        x = logmel * self.bn0_scale + self.bn0_bias

        frame_output = self.frame_model(x)
        reg_onset_output = self.reg_onset_model(x)
        reg_offset_output = self.reg_offset_model(x)
        velocity_output = self.velocity_model(x)

        # Velocity-conditioned onset regression
        x_onset = torch.cat(
            (reg_onset_output, torch.sqrt(reg_onset_output) * velocity_output), dim=2
        )
        x_onset, _ = self.reg_onset_gru(x_onset, self.onset_h0)
        reg_onset_output = torch.sigmoid(self.reg_onset_fc(x_onset))

        # Onset & offset conditioned frame activation
        x_frame = torch.cat(
            (frame_output, reg_onset_output, reg_offset_output), dim=2
        )
        x_frame, _ = self.frame_gru(x_frame, self.frame_h0)
        frame_output = torch.sigmoid(self.frame_fc(x_frame))

        return reg_onset_output, reg_offset_output, frame_output, velocity_output


# ---------------------------------------------------------------------------
# Pure NumPy / Librosa reference preprocessing (mirrors JS WebAudio contract)
# ---------------------------------------------------------------------------
def compute_logmel_numpy(waveform: np.ndarray) -> np.ndarray:
    """
    Reference CPU log-mel computation matching ByteDance / torchlibrosa exactly.

    Args:
      waveform: 1-D float32 mono PCM array at 16 kHz.

    Returns:
      logmel: float32 array of shape (1, 1, T, 229).
    """
    waveform = np.asarray(waveform, dtype=np.float32)
    # Reflect-pad by n_fft // 2 on both sides (matches center=True, pad_mode='reflect')
    padded = np.pad(waveform, (N_FFT // 2, N_FFT // 2), mode="reflect")
    # Frame into (T, n_fft) with hop_length=160
    n_frames = 1 + (len(padded) - N_FFT) // HOP_LENGTH
    frames = np.lib.stride_tricks.as_strided(
        padded,
        shape=(n_frames, N_FFT),
        strides=(padded.strides[0] * HOP_LENGTH, padded.strides[0]),
    ).copy()
    # Periodic Hann window: 0.5 - 0.5 * cos(2*pi*n / N_FFT), n=0..N_FFT-1
    window = (0.5 - 0.5 * np.cos(2.0 * np.pi * np.arange(N_FFT) / N_FFT)).astype(
        np.float32
    )
    windowed = frames * window[None, :]
    # Unnormalized real FFT -> power spectrum (T, 1025)
    spec = np.fft.rfft(windowed, n=N_FFT, axis=1)
    power = (spec.real ** 2 + spec.imag ** 2).astype(np.float32)
    # Slaney mel filterbank (librosa default: htk=False, norm='slaney')
    mel_basis = librosa.filters.mel(
        sr=SAMPLE_RATE,
        n_fft=N_FFT,
        n_mels=N_MELS,
        fmin=F_MIN,
        fmax=F_MAX,
        htk=False,
        norm="slaney",
    ).astype(np.float32)  # (229, 1025)
    mel_power = power @ mel_basis.T  # (T, 229)
    # power_to_db with ref=1.0, amin=1e-10, top_db=None
    logmel = 10.0 * np.log10(np.maximum(mel_power, LOG_AMIN)).astype(np.float32)
    return logmel[None, None, :, :]


# ---------------------------------------------------------------------------
# ONNX Precision Conversions
# ---------------------------------------------------------------------------
def convert_weights_to_fp16_storage(
    fp32_model: onnx.ModelProto, min_elements: int = 64
) -> onnx.ModelProto:
    """
    Compress FP32 model initializers (>= min_elements) to IEEE FLOAT16 storage
    while preserving FP32 compute via Cast(to=FLOAT) nodes.

    Benefits for onnxruntime-web (WebGPU + WASM):
      - Cuts .onnx file size in half (~38.6 MiB / ~40.5 MB).
      - Constant-folded once at InferenceSession.create(), so zero runtime Cast
        overhead during inference.
      - Works on 100% of WebGPU devices (does NOT require `shader-f16`) AND
        100% of WASM CPUs (including FP32 GRU fallback).
      - Preserves full FP32 accumulation precision across 1001-step BiGRUs.
    """
    model = onnx.ModelProto()
    model.CopyFrom(fp32_model)
    graph = model.graph

    # Find initializers eligible for FP16 storage
    converted_map: Dict[str, str] = {}
    new_initializers = []
    cast_nodes = []

    for init in graph.initializer:
        if init.data_type == TensorProto.FLOAT:
            arr = numpy_helper.to_array(init)
            if arr.size >= min_elements:
                fp16_name = f"{init.name}__fp16"
                arr_fp16 = np.clip(arr, -65504.0, 65504.0).astype(np.float16)
                new_initializers.append(
                    numpy_helper.from_array(arr_fp16, name=fp16_name)
                )
                cast_node = helper.make_node(
                    "Cast",
                    inputs=[fp16_name],
                    outputs=[init.name],
                    name=f"CastWeight_{len(cast_nodes)}_{init.name}",
                    to=TensorProto.FLOAT,
                )
                cast_nodes.append(cast_node)
                converted_map[init.name] = fp16_name
                continue
        new_initializers.append(init)

    del graph.initializer[:]
    graph.initializer.extend(new_initializers)

    # Prepend Cast nodes before compute nodes so topological order is valid
    existing_nodes = list(graph.node)
    del graph.node[:]
    graph.node.extend(cast_nodes)
    graph.node.extend(existing_nodes)

    # Remove value_info entries that might conflict, then re-infer shapes
    del graph.value_info[:]
    onnx.checker.check_model(model)
    return model


def convert_to_int8_dynamic(fp32_path: Path, int8_path: Path) -> None:
    """Apply ONNX Runtime dynamic INT8 weight quantization (MatMul/Conv/GRU)."""
    quantize_dynamic(
        model_input=str(fp32_path),
        model_output=str(int8_path),
        weight_type=QuantType.QUInt8,
        per_channel=False,
    )
    onnx.checker.check_model(str(int8_path))


# ---------------------------------------------------------------------------
# Inspection, Verification & Benchmarking
# ---------------------------------------------------------------------------
def inspect_onnx_model(model_path: Path) -> Dict:
    model = onnx.load(str(model_path))
    onnx.checker.check_model(model)

    domains_and_ops = sorted(
        {(n.domain if n.domain else "ai.onnx", n.op_type) for n in model.graph.node}
    )
    non_standard_domains = [
        (d, op) for (d, op) in domains_and_ops if d != "ai.onnx"
    ]
    unsupported_ops = [
        op for (d, op) in domains_and_ops if d == "ai.onnx" and op not in ORT_WEB_STANDARD_OPS
    ]
    aten_ops = [op for (_, op) in domains_and_ops if "aten" in op.lower()]

    def _fmt_vi(vi):
        t = vi.type.tensor_type
        dtype_name = TensorProto.DataType.Name(t.elem_type)
        dims = [
            d.dim_param if d.dim_param else d.dim_value for d in t.shape.dim
        ]
        return {"name": vi.name, "dtype": dtype_name, "shape": dims}

    size_bytes = model_path.stat().st_size
    opset_versions = [(o.domain or "ai.onnx", o.version) for o in model.opset_import]

    # Inspect initializer dtype breakdown
    init_dtypes: Dict[str, int] = {}
    for init in model.graph.initializer:
        dt = TensorProto.DataType.Name(init.data_type)
        init_dtypes[dt] = init_dtypes.get(dt, 0) + 1

    return {
        "path": str(model_path),
        "size_bytes": size_bytes,
        "size_mb_decimal": size_bytes / 1e6,
        "size_mib": size_bytes / (1024 * 1024),
        "ir_version": model.ir_version,
        "opsets": opset_versions,
        "node_count": len(model.graph.node),
        "op_types": sorted({op for (_, op) in domains_and_ops}),
        "non_standard_domains": non_standard_domains,
        "unsupported_ops": unsupported_ops,
        "aten_ops": aten_ops,
        "init_dtypes": init_dtypes,
        "inputs": [_fmt_vi(i) for i in model.graph.input],
        "outputs": [_fmt_vi(o) for o in model.graph.output],
    }


def cosine_similarity(a: np.ndarray, b: np.ndarray) -> float:
    a_flat = a.astype(np.float64).ravel()
    b_flat = b.astype(np.float64).ravel()
    denom = np.linalg.norm(a_flat) * np.linalg.norm(b_flat)
    if denom == 0:
        return 1.0
    return float(np.dot(a_flat, b_flat) / denom)


def decode_notes(output_dict: Dict[str, np.ndarray]) -> List[Dict]:
    post = RegressionPostProcessor(
        frames_per_second=FRAMES_PER_SECOND,
        classes_num=CLASSES_NUM,
        onset_threshold=0.3,
        offset_threshold=0.3,
        frame_threshold=0.1,
        pedal_offset_threshold=0.2,
    )
    # Strip trailing center=True extra frame (1001 -> 1000) just like inference.py
    trimmed = {k: v[0, :-1, :] for k, v in output_dict.items()}
    note_events, _ = post.output_dict_to_midi_events(trimmed)
    return note_events


def note_event_agreement(ref_notes: List[Dict], cand_notes: List[Dict], tol_sec: float = 0.05) -> Dict:
    """Compute note-level F1 (same pitch, onset within tol_sec) between two decoded lists."""
    matched = 0
    used = set()
    for rn in ref_notes:
        best_j = None
        best_dt = tol_sec + 1.0
        for j, cn in enumerate(cand_notes):
            if j in used or cn["midi_note"] != rn["midi_note"]:
                continue
            dt = abs(cn["onset_time"] - rn["onset_time"])
            if dt <= tol_sec and dt < best_dt:
                best_dt = dt
                best_j = j
        if best_j is not None:
            used.add(best_j)
            matched += 1
    precision = matched / len(cand_notes) if cand_notes else 1.0
    recall = matched / len(ref_notes) if ref_notes else 1.0
    f1 = (2 * precision * recall / (precision + recall)) if (precision + recall) > 0 else 0.0
    return {
        "ref_notes": len(ref_notes),
        "cand_notes": len(cand_notes),
        "matched": matched,
        "f1_50ms": f1,
    }


def verify_and_benchmark(
    model_path: Path,
    logmel_np: np.ndarray,
    pt_outputs: Dict[str, np.ndarray],
    pt_notes: List[Dict],
    warmup: int = 1,
    runs: int = 3,
    check_constant_folding: bool = False,
) -> Dict:
    info = inspect_onnx_model(model_path)
    remaining_casts = None
    if check_constant_folding:
        so_cf = ort.SessionOptions()
        so_cf.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_BASIC
        opt_path = model_path.with_suffix(".opt_check.onnx")
        so_cf.optimized_model_filepath = str(opt_path)
        _ = ort.InferenceSession(
            str(model_path), sess_options=so_cf, providers=["CPUExecutionProvider"]
        )
        if opt_path.exists():
            opt_model = onnx.load(str(opt_path))
            remaining_casts = sum(1 for n in opt_model.graph.node if n.op_type == "Cast")
            opt_path.unlink(missing_ok=True)

    so = ort.SessionOptions()
    so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL

    t0 = time.perf_counter()
    sess = ort.InferenceSession(
        str(model_path), sess_options=so, providers=["CPUExecutionProvider"]
    )
    init_ms = (time.perf_counter() - t0) * 1000.0

    input_name = sess.get_inputs()[0].name
    output_names = [o.name for o in sess.get_outputs()]

    for _ in range(warmup):
        sess.run(output_names, {input_name: logmel_np})

    latencies = []
    ort_vals = None
    for _ in range(runs):
        t_start = time.perf_counter()
        ort_vals = sess.run(output_names, {input_name: logmel_np})
        latencies.append((time.perf_counter() - t_start) * 1000.0)

    ort_dict = dict(zip(output_names, ort_vals))

    metrics = {}
    for k in output_names:
        diff = np.abs(pt_outputs[k] - ort_dict[k])
        metrics[k] = {
            "max_abs_err": float(np.max(diff)),
            "mean_abs_err": float(np.mean(diff)),
            "cosine_sim": cosine_similarity(pt_outputs[k], ort_dict[k]),
        }

    # Check numerical sanity (no NaN/Inf, strictly inside [0, 1] sigmoid range)
    finite_and_bounded = all(
        bool(np.all(np.isfinite(v)) and np.min(v) >= 0.0 and np.max(v) <= 1.0)
        for v in ort_vals
    )

    # Test silence input (log10(1e-10)*10 = -100 dB) for stability / false positives
    silence_logmel = np.full((1, 1, 201, N_MELS), -100.0, dtype=np.float32)
    silence_out = sess.run(output_names, {input_name: silence_logmel})
    silence_ok = all(bool(np.all(np.isfinite(o))) for o in silence_out)
    silence_max_onset = float(np.max(silence_out[0]))

    # Test dynamic sequence lengths (5s: T=501 and 15s: T=1501)
    short_out = sess.run(output_names, {input_name: logmel_np[:, :, :501, :]})
    long_logmel = np.concatenate([logmel_np, logmel_np[:, :, :500, :]], axis=2)
    long_out = sess.run(output_names, {input_name: long_logmel})
    dynamic_ok = (
        all(o.shape == (1, 501, CLASSES_NUM) for o in short_out)
        and all(o.shape == (1, 1501, CLASSES_NUM) for o in long_out)
    )

    cand_notes = decode_notes(ort_dict)
    note_parity = note_event_agreement(pt_notes, cand_notes)

    return {
        "info": info,
        "session_init_ms": init_ms,
        "mean_infer_ms": float(np.mean(latencies)),
        "min_infer_ms": float(np.min(latencies)),
        "metrics": metrics,
        "note_parity": note_parity,
        "finite_and_bounded": finite_and_bounded,
        "silence_ok": silence_ok,
        "silence_max_onset": silence_max_onset,
        "dynamic_t_ok": dynamic_ok,
        "remaining_casts_after_ort_opt": remaining_casts,
    }


def ensure_checkpoint(checkpoint_path: Path) -> Path:
    if checkpoint_path.exists() and checkpoint_path.stat().st_size > 160_000_000:
        return checkpoint_path
    checkpoint_path.parent.mkdir(parents=True, exist_ok=True)
    print(f"Downloading official ByteDance checkpoint to {checkpoint_path} ...")
    urllib.request.urlretrieve(ZENODO_CHECKPOINT_URL, checkpoint_path)
    return checkpoint_path


def load_test_audio(audio_path: Path) -> np.ndarray:
    if not audio_path.exists():
        raise FileNotFoundError(
            f"Verification audio not found at {audio_path}. "
            f"Provide a real 10s piano clip with --audio."
        )
    audio, sr = sf.read(str(audio_path), dtype="float32")
    if audio.ndim > 1:
        audio = audio.mean(axis=1)
    if sr != SAMPLE_RATE:
        audio = librosa.resample(audio, orig_sr=sr, target_sr=SAMPLE_RATE)
    # Trim or zero-pad to exact 10s segment (160,000 samples)
    if len(audio) >= SEGMENT_SAMPLES:
        audio = audio[:SEGMENT_SAMPLES]
    else:
        audio = np.pad(audio, (0, SEGMENT_SAMPLES - len(audio)))
    return audio.astype(np.float32)


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Export & verify ByteDance note-only piano transcription model to ONNX."
    )
    parser.add_argument(
        "--checkpoint", type=Path, default=DEFAULT_CHECKPOINT_PATH
    )
    parser.add_argument("--audio", type=Path, default=DEFAULT_AUDIO_PATH)
    parser.add_argument("--export-dir", type=Path, default=DEFAULT_EXPORT_DIR)
    parser.add_argument("--final-output", type=Path, default=DEFAULT_FINAL_PATH)
    parser.add_argument(
        "--final-variant",
        choices=["fp16", "int8"],
        default="fp16",
        help="Variant copied to --final-output (default: fp16 weight-compressed for universal WebGPU+WASM support).",
    )
    args = parser.parse_args()

    args.export_dir.mkdir(parents=True, exist_ok=True)
    ckpt_path = ensure_checkpoint(args.checkpoint)

    print("=" * 78)
    print("1. Loading official ByteDance note-only CRNN checkpoint")
    print("=" * 78)
    # Official 2020 Zenodo checkpoint stores nested dict; weights_only=False is required.
    ckpt = torch.load(str(ckpt_path), map_location="cpu", weights_only=False)
    note_sd = (
        ckpt["model"]["note_model"]
        if isinstance(ckpt.get("model"), dict) and "note_model" in ckpt["model"]
        else ckpt["model"]
    )

    orig_model = Regress_onset_offset_frame_velocity_CRNN(
        frames_per_second=FRAMES_PER_SECOND, classes_num=CLASSES_NUM
    )
    orig_model.load_state_dict(note_sd, strict=True)
    orig_model.eval()

    wrapper = NoteAcousticONNXWrapper(orig_model).eval()
    acoustic_params = sum(p.numel() for p in wrapper.parameters())
    print(f"Loaded note-only acoustic wrapper: {acoustic_params:,} parameters")

    print("\n" + "=" * 78)
    print("2. Preparing real 10-second piano clip & verifying preprocessing parity")
    print("=" * 78)
    audio_10s = load_test_audio(args.audio)
    print(
        f"Loaded audio: {args.audio} | samples={len(audio_10s)} "
        f"({len(audio_10s)/SAMPLE_RATE:.2f}s @ {SAMPLE_RATE} Hz)"
    )

    with torch.no_grad():
        waveform_t = torch.from_numpy(audio_10s[None, :])  # (1, 160000)
        t0 = time.perf_counter()
        orig_out_dict = orig_model(waveform_t)
        pt_ms = (time.perf_counter() - t0) * 1000.0
        pt_logmel = orig_model.logmel_extractor(
            orig_model.spectrogram_extractor(waveform_t)
        ).numpy()
        wrapper_out = wrapper(torch.from_numpy(pt_logmel))

    np_logmel = compute_logmel_numpy(audio_10s)
    preproc_max_err = float(np.max(np.abs(pt_logmel - np_logmel)))
    preproc_mean_err = float(np.mean(np.abs(pt_logmel - np_logmel)))
    print(
        f"Log-mel shape: {np_logmel.shape} | "
        f"NumPy vs torchlibrosa max_err={preproc_max_err:.3e}, mean_err={preproc_mean_err:.3e}"
    )

    out_keys = [
        "reg_onset_output",
        "reg_offset_output",
        "frame_output",
        "velocity_output",
    ]
    pt_outputs = {k: orig_out_dict[k].numpy() for k in out_keys}
    pt_notes = decode_notes(pt_outputs)
    print(f"Original PyTorch CPU forward (10s): {pt_ms:.1f} ms | Decoded notes: {len(pt_notes)}")

    # Verify fused PyTorch wrapper vs original PyTorch model
    print("Fused PyTorch wrapper vs original PyTorch (same logmel):")
    for k, w_t in zip(out_keys, wrapper_out):
        err = float(np.max(np.abs(pt_outputs[k] - w_t.numpy())))
        print(f"  {k:20s}: max_abs_err = {err:.3e}")

    # Verify original PyTorch outputs vs wrapper fed with NumPy/JS-equivalent logmel
    with torch.no_grad():
        wrapper_from_np = wrapper(torch.from_numpy(np_logmel))
    print("Fused PyTorch wrapper (NumPy/JS logmel) vs original PyTorch (end-to-end waveform):")
    for k, w_t in zip(out_keys, wrapper_from_np):
        err = float(np.max(np.abs(pt_outputs[k] - w_t.numpy())))
        cos = cosine_similarity(pt_outputs[k], w_t.numpy())
        print(f"  {k:20s}: max_abs_err = {err:.3e} | cos_sim = {cos:.8f}")

    print("\n" + "=" * 78)
    print("3. Exporting ONNX variants (opset 17)")
    print("=" * 78)
    fp32_path = args.export_dir / "piano_pro_fp32.onnx"
    fp16_path = args.export_dir / "piano_pro_fp16.onnx"
    int8_path = args.export_dir / "piano_pro_int8.onnx"

    dummy_input = torch.from_numpy(np_logmel)
    torch.onnx.export(
        wrapper,
        (dummy_input,),
        str(fp32_path),
        opset_version=17,
        do_constant_folding=True,
        input_names=["logmel"],
        output_names=out_keys,
        dynamic_axes={
            "logmel": {2: "time_steps"},
            "reg_onset_output": {1: "time_steps"},
            "reg_offset_output": {1: "time_steps"},
            "frame_output": {1: "time_steps"},
            "velocity_output": {1: "time_steps"},
        },
        dynamo=False,
    )
    fp32_model = onnx.load(str(fp32_path))
    # Fix concrete batch=1 dimension on graph outputs (PyTorch GRU symbolic
    # export otherwise emits placeholder names like Sigmoid..._dim_0).
    for out_vi in fp32_model.graph.output:
        dims = out_vi.type.tensor_type.shape.dim
        dims[0].ClearField("dim_param")
        dims[0].dim_value = 1
    onnx.checker.check_model(fp32_model)
    onnx.save(fp32_model, str(fp32_path))
    print(f"Exported FP32 reference:       {fp32_path}")

    # FP16 weight-compressed (FP16 weights + FP32 compute via constant-folded Cast)
    fp16_model = convert_weights_to_fp16_storage(fp32_model)
    onnx.save(fp16_model, str(fp16_path))
    print(f"Exported FP16 weight-storage:  {fp16_path}")

    # INT8 dynamic quantization (for size/accuracy/speed comparison)
    convert_to_int8_dynamic(fp32_path, int8_path)
    print(f"Exported INT8 dynamic quant:   {int8_path}")

    print("\n" + "=" * 78)
    print("4. Verifying & benchmarking all ONNX variants against original PyTorch")
    print("   (End-to-end: original PyTorch waveform -> ONNX fed NumPy/JS logmel)")
    print("=" * 78)
    variants = [
        ("fp32", fp32_path, False),
        ("fp16", fp16_path, True),
        ("int8", int8_path, False),
    ]

    results = {}
    for name, path, check_cf in variants:
        print(f"\n--- Variant: {name} ({path.name}) ---")
        res = verify_and_benchmark(
            path,
            np_logmel,
            pt_outputs,
            pt_notes,
            warmup=1,
            runs=3,
            check_constant_folding=check_cf,
        )
        results[name] = res
        info = res["info"]
        print(
            f"  Size: {info['size_mb_decimal']:.2f} MB ({info['size_mib']:.2f} MiB) | "
            f"IR={info['ir_version']} | Opsets={info['opsets']} | Nodes={info['node_count']}"
        )
        print(f"  Ops ({len(info['op_types'])}): {', '.join(info['op_types'])}")
        print(f"  Init dtypes: {info['init_dtypes']}")
        print(
            f"  Compliance: non_std_domains={info['non_standard_domains']}, "
            f"unsupported={info['unsupported_ops']}, aten={info['aten_ops']}, "
            f"dynamic_T_ok={res['dynamic_t_ok']}, finite_0_1={res['finite_and_bounded']}, "
            f"silence_ok={res['silence_ok']} (max_onset={res['silence_max_onset']:.4f})"
        )
        if res["remaining_casts_after_ort_opt"] is not None:
            print(
                f"  Cast nodes remaining after ORT_ENABLE_BASIC: "
                f"{res['remaining_casts_after_ort_opt']} (0 means 100% constant-folded at init)"
            )
        print(
            f"  Timing (10s segment, CPU ORT): init={res['session_init_ms']:.1f} ms | "
            f"infer_mean={res['mean_infer_ms']:.1f} ms (min={res['min_infer_ms']:.1f} ms)"
        )
        for k in out_keys:
            m = res["metrics"][k]
            print(
                f"  {k:20s}: max_err={m['max_abs_err']:.5f} | "
                f"mae={m['mean_abs_err']:.6f} | cos_sim={m['cosine_sim']:.7f}"
            )
        np_stat = res["note_parity"]
        print(
            f"  Decoded MIDI note parity (50ms tol): "
            f"ref={np_stat['ref_notes']}, cand={np_stat['cand_notes']}, "
            f"matched={np_stat['matched']}, F1={np_stat['f1_50ms']:.4f}"
        )

    # Copy chosen final variant to .tools/export/piano_pro.onnx and enforce gates
    variant_paths = {
        "fp16": fp16_path,
        "int8": int8_path,
    }
    chosen_src = variant_paths[args.final_variant]
    chosen_res = results[args.final_variant]
    chosen_info = chosen_res["info"]

    assert not chosen_info["non_standard_domains"], "Non-standard ONNX domains detected!"
    assert not chosen_info["unsupported_ops"], "Unsupported ONNX ops detected!"
    assert not chosen_info["aten_ops"], "ATen ops detected!"
    assert chosen_res["dynamic_t_ok"], "Dynamic time_steps verification failed!"
    assert chosen_res["finite_and_bounded"], "Output NaN/Inf or out-of-[0,1] values detected!"
    assert chosen_res["silence_ok"] and chosen_res["silence_max_onset"] < 0.30, (
        "Silence stability failed (exceeded onset_threshold=0.30)!"
    )
    assert chosen_info["size_bytes"] <= 45 * 1024 * 1024, "Final model exceeds 45 MiB!"
    if args.final_variant == "fp16":
        assert chosen_res["remaining_casts_after_ort_opt"] == 0, "FP16 weight Casts were not constant-folded!"
        assert chosen_res["note_parity"]["f1_50ms"] >= 0.995, "MIDI note parity below 0.995!"

    args.final_output.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(chosen_src, args.final_output)
    final_info = inspect_onnx_model(args.final_output)

    print("\n" + "=" * 78)
    print(f"5. ALL VERIFICATION GATES PASSED -> Saved to: {args.final_output}")
    print(
        f"   Variant: {args.final_variant} | "
        f"Size: {final_info['size_mb_decimal']:.2f} MB ({final_info['size_mib']:.2f} MiB)"
    )
    print("   Inputs: ", final_info["inputs"])
    print("   Outputs:", final_info["outputs"])
    print("=" * 78)


if __name__ == "__main__":
    main()
