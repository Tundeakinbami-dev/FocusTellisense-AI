from app.schemas.measurements import MeasurementItem, MeasurementSummary
from app.services.measurement_validator import validate_measurement_summary


def _make_item(
    measurement_type: str = "heart_rate",
    value: float | None = 72.0,
    unit: str = "bpm",
    quality: float | None = 88.0,
    validity: str = "valid",
    source: str = "smartspectra_live",
) -> MeasurementItem:
    return MeasurementItem(
        session_id="sess-1",
        captured_at="2026-11-25T08:00:00Z",
        measurement_type=measurement_type,  # type: ignore[arg-type]
        value=value,
        unit=unit,  # type: ignore[arg-type]
        signal_quality=quality,
        stable=(validity == "valid"),
        validity=validity,  # type: ignore[arg-type]
        source=source,  # type: ignore[arg-type]
    )


def test_accepts_valid_live_measurements() -> None:
    summary = MeasurementSummary(
        session_id="sess-1",
        started_at="2026-11-25T08:00:00Z",
        ended_at="2026-11-25T08:00:45Z",
        duration_seconds=45,
        source="smartspectra_live",
        measurements=[
            _make_item("heart_rate", 72.0, "bpm", 90.0),
            _make_item("breathing_rate", 14.5, "br/min", 85.0),
            _make_item("hrv_rmssd", 44.0, "ms", 82.0),
        ],
        has_valid_measurements=True,
    )
    result = validate_measurement_summary(summary)
    assert result.eligible_for_explanation is True
    assert len(result.valid_measurements) == 3
    assert result.rejected_reasons == []


def test_rejects_simulation_measurements() -> None:
    summary = MeasurementSummary(
        session_id="sim-1",
        started_at="2026-11-25T08:00:00Z",
        ended_at="2026-11-25T08:00:45Z",
        duration_seconds=45,
        source="development_simulation",
        measurements=[_make_item("heart_rate", 72.0, "bpm", 95.0, source="development_simulation")],
        has_valid_measurements=False,
    )
    result = validate_measurement_summary(summary)
    assert result.eligible_for_explanation is False
    assert result.valid_measurements == []
    assert any("Simulated" in r for r in result.rejected_reasons)


def test_rejects_out_of_range_and_calibrating_measurements() -> None:
    summary = MeasurementSummary(
        session_id="bad-1",
        started_at="2026-11-25T08:00:00Z",
        ended_at="2026-11-25T08:00:45Z",
        duration_seconds=45,
        source="smartspectra_live",
        measurements=[
            _make_item("heart_rate", 450.0, "bpm", 90.0, "valid"),
            _make_item("breathing_rate", 15.0, "br/min", 25.0, "calibrating"),
            _make_item("hrv_rmssd", None, "ms", None, "unavailable"),
        ],
        has_valid_measurements=False,
    )
    result = validate_measurement_summary(summary)
    assert result.eligible_for_explanation is False
    assert len(result.rejected_reasons) == 3
