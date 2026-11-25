from app.schemas.measurements import (
    MeasurementItem,
    MeasurementSummary,
    MeasurementValidationResult,
)

# Plausible physiological bounds and expected units
_MEASUREMENT_RULES: dict[str, tuple[str, float, float, float]] = {
    # type: (expected_unit, min_val, max_val, min_confidence)
    "heart_rate": ("bpm", 30.0, 220.0, 40.0),
    "breathing_rate": ("br/min", 4.0, 60.0, 45.0),
    "hrv_rmssd": ("ms", 1.0, 300.0, 50.0),
}


def validate_measurement_summary(summary: MeasurementSummary) -> MeasurementValidationResult:
    """
    Validates a measurement summary before Health LLM explanation or history storage.
    Never treats simulated, unavailable, calibrating, or out-of-range metrics as valid.
    """
    rejected_reasons: list[str] = []
    valid_measurements: list[MeasurementItem] = []
    quality_notes = list(summary.quality_notes)

    if summary.source == "development_simulation":
        rejected_reasons.append(
            "Simulated development measurements cannot be used for live physiological explanations."
        )
        return MeasurementValidationResult(
            eligible_for_explanation=False,
            valid_measurements=[],
            rejected_reasons=rejected_reasons,
            quality_notes=quality_notes,
        )

    for item in summary.measurements:
        rule = _MEASUREMENT_RULES.get(item.measurement_type)
        if rule is None:
            rejected_reasons.append(f"Unsupported measurement type: {item.measurement_type}")
            continue

        expected_unit, min_val, max_val, min_conf = rule
        if item.unit != expected_unit:
            rejected_reasons.append(
                f"{item.measurement_type} reported unexpected unit '{item.unit}' (expected '{expected_unit}')."
            )
            continue

        if item.source != "smartspectra_live":
            rejected_reasons.append(
                f"{item.measurement_type} has non-live source '{item.source}'."
            )
            continue

        if item.validity != "valid":
            rejected_reasons.append(
                f"{item.measurement_type} validity is '{item.validity}'."
            )
            continue

        if item.value is None or not (min_val <= item.value <= max_val):
            rejected_reasons.append(
                f"{item.measurement_type} value ({item.value}) is outside plausible bounds [{min_val}, {max_val}]."
            )
            continue

        if item.signal_quality is not None and item.signal_quality < min_conf:
            rejected_reasons.append(
                f"{item.measurement_type} confidence ({item.signal_quality}%) is below minimum reliability threshold ({min_conf}%)."
            )
            continue

        valid_measurements.append(item)

    eligible = len(valid_measurements) > 0
    if not eligible and not rejected_reasons:
        rejected_reasons.append("No valid physiological measurements were supplied.")

    return MeasurementValidationResult(
        eligible_for_explanation=eligible,
        valid_measurements=valid_measurements,
        rejected_reasons=rejected_reasons,
        quality_notes=quality_notes,
    )


def extract_calibrating_live_measurements(summary: MeasurementSummary) -> list[MeasurementItem]:
    """
    Returns live optical readings that have a plausible numeric value but low ('calibrating')
    confidence so conversational Health AI can discuss them transparently with accuracy caveats.
    Never returns simulated, unavailable, or physiologically implausible values.
    """
    if summary.source != "smartspectra_live":
        return []

    calibrating: list[MeasurementItem] = []
    for item in summary.measurements:
        rule = _MEASUREMENT_RULES.get(item.measurement_type)
        if rule is None:
            continue
        expected_unit, min_val, max_val, _ = rule
        if (
            item.source == "smartspectra_live"
            and item.validity == "calibrating"
            and item.unit == expected_unit
            and item.value is not None
            and (min_val <= item.value <= max_val)
        ):
            calibrating.append(item)
    return calibrating
