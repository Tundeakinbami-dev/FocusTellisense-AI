from datetime import datetime
from typing import Literal
from pydantic import BaseModel, Field, field_validator

MeasurementType = Literal["heart_rate", "breathing_rate", "hrv_rmssd"]
MeasurementUnit = Literal["bpm", "br/min", "ms"]
MeasurementValidity = Literal["valid", "calibrating", "insufficient", "unavailable"]
MeasurementSource = Literal["smartspectra_live", "development_simulation"]


class MeasurementItem(BaseModel):
    session_id: str = Field(..., min_length=1, max_length=128)
    captured_at: str = Field(..., min_length=10, max_length=64)
    measurement_type: MeasurementType
    value: float | None = None
    unit: MeasurementUnit
    signal_quality: float | None = Field(default=None, ge=0.0, le=100.0)
    stable: bool = False
    validity: MeasurementValidity
    source: MeasurementSource

    @field_validator("captured_at")
    @classmethod
    def validate_iso_timestamp(cls, raw: str) -> str:
        normalized = raw.replace("Z", "+00:00")
        datetime.fromisoformat(normalized)
        return raw


class MeasurementSummary(BaseModel):
    session_id: str = Field(..., min_length=1, max_length=128)
    started_at: str
    ended_at: str
    duration_seconds: int = Field(..., ge=0)
    source: MeasurementSource
    measurements: list[MeasurementItem]
    has_valid_measurements: bool = False
    quality_notes: list[str] = Field(default_factory=list)


class MeasurementValidationResult(BaseModel):
    eligible_for_explanation: bool
    valid_measurements: list[MeasurementItem] = Field(default_factory=list)
    rejected_reasons: list[str] = Field(default_factory=list)
    quality_notes: list[str] = Field(default_factory=list)
