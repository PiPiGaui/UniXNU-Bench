"""Pydantic v2 models for UniXNU-Bench REST API v1 (supports full & single-mode runs)."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field, model_validator


OsFamily = Literal["macOS", "iPadOS", "iOS", "Android", "HarmonyOS", "Windows", "Linux", "Other"]
GpuBackend = Literal["NativeMetal", "VulkanCompat", "WebGL2", "WebGPU", "CUDA", "MultiGPU-CUDA", "Software", "None"]
ClusterRole = Literal["Prime", "P", "E"]
RunMode = Literal["overall", "cpu_single", "cpu_multi", "memory", "gpu", "extreme"]


class CpuCluster(BaseModel):
    role: ClusterRole
    count: int = Field(ge=1, le=64)
    microarch: str = Field(min_length=1, max_length=64)
    max_mhz: int | None = Field(default=None, ge=100, le=8000)


class OsInfo(BaseModel):
    family: OsFamily = "Other"
    version: str = Field(default="", max_length=32)
    build: str = Field(default="", max_length=32)
    kernel_version: str = Field(default="", max_length=256)
    page_size_bytes: Literal[4096, 16384] = 4096
    spoofed_model: str = Field(default="", max_length=64)


class HardwareProbe(BaseModel):
    dt_compatible: list[str] = Field(default_factory=list, max_length=32)
    dt_model: str = Field(default="", max_length=128)
    cpu_compatibles: list[str] = Field(default_factory=list, max_length=64)
    cpu_clusters: list[CpuCluster] = Field(default_factory=list, max_length=8)
    arm_io_compatibles: list[str] = Field(default_factory=list, max_length=64)
    midr_el1: list[str] = Field(default_factory=list, max_length=64)
    isa_features: list[str] = Field(default_factory=list, max_length=64)
    cpu_cores: int = Field(default=8, ge=1, le=256)
    ram_mb: int = Field(default=8192, ge=512, le=2097152)
    gpu_name: str = Field(default="", max_length=180)
    gpu_renderer: str = Field(default="", max_length=256)
    gpu_backend: GpuBackend = "None"
    gpu_count: int = Field(default=1, ge=1, le=64)
    vram_gb: int = Field(default=0, ge=0, le=16384)
    user_agent: str = Field(default="", max_length=300)
    ua_model: str = Field(default="", max_length=128)
    arch: str = Field(default="", max_length=32)
    cpu_brand: str = Field(default="", max_length=160)
    is_hackintosh: bool = False
    ioreg_text: str = Field(default="", max_length=4096)
    browser_cores: int | None = Field(default=None, ge=1, le=256)
    capabilities: dict[str, object] = Field(default_factory=dict)
    claimed_soc: str = Field(default="", max_length=64)
    claimed_device: str = Field(default="", max_length=128)


class SubtestMetric(BaseModel):
    score: int = Field(ge=1, le=50000000)
    value: float = Field(ge=0, allow_inf_nan=False)
    unit: str = Field(min_length=1, max_length=24)


class BenchmarkScores(BaseModel):
    cpu_single: int | None = Field(default=None, ge=50, le=500000)
    cpu_multi: int | None = Field(default=None, ge=50, le=10000000)
    memory: int | None = Field(default=None, ge=50, le=5000000)
    gpu: int | None = Field(default=None, ge=50, le=50000000)
    extreme: int | None = Field(default=None, ge=50, le=50000000)
    subtests: dict[str, SubtestMetric] = Field(default_factory=dict)

    @model_validator(mode="after")
    def require_at_least_one_score(self) -> "BenchmarkScores":
        if all(v is None for v in (self.cpu_single, self.cpu_multi, self.memory, self.gpu, self.extreme)):
            raise ValueError("At least one benchmark score must be provided")
        return self


class SubmissionCreate(BaseModel):
    schema_version: Literal["1.0"] = "1.0"
    mode: RunMode = "overall"
    client_version: str = Field(default="web-2.3", min_length=1, max_length=32)
    submitter: str = Field(default="anonymous", max_length=64)
    board_repo: str = Field(default="", max_length=160)
    board_name: str = Field(default="", max_length=64)
    probe_token: str = Field(default="", max_length=128)
    bench_ticket: str = Field(default="", max_length=128)
    proof_hash: str = Field(default="", max_length=128)
    notes: str = Field(default="", max_length=280)
    os: OsInfo
    hardware: HardwareProbe
    scores: BenchmarkScores


class SocResolveRequest(BaseModel):
    dt_compatible: list[str] = Field(default_factory=list, max_length=32)
    dt_model: str = ""
    ioreg_text: str = Field(default="", max_length=4096)
    cpu_compatibles: list[str] = Field(default_factory=list)
    arm_io_compatibles: list[str] = Field(default_factory=list)
    midr_el1: list[str] = Field(default_factory=list)
    isa_features: list[str] = Field(default_factory=list)
    gpu_renderer: str = ""
    gpu_name: str = ""
    user_agent: str = ""
    ua_model: str = ""
    os_family: str = ""
    board_hint: str = ""
    soc_hint: str = ""
    kernel_version: str = ""
    page_size_bytes: int = 4096
    arch: str = ""
    cpu_brand: str = ""
    is_hackintosh: bool = False
    claimed_soc: str = ""
    claimed_device: str = ""


class SocResolution(BaseModel):
    soc_id: str
    soc_name: str
    soc_name_zh: str
    soc_vendor: str
    board_codename: str
    device_name: str
    device_name_zh: str
    spoofed_apple_board: str
    is_unixnu: bool
    platform_type: str = ""
    confidence: Literal["high", "medium", "low"]
    method: str
    gpu_hint: str
    core_layout_hint: str
    process_node: str
    isa_check: Literal["passed", "partial", "unverified"]
    warnings: list[str] = Field(default_factory=list)
