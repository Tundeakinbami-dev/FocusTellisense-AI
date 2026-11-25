from pydantic import BaseModel, Field
from app.schemas.measurements import MeasurementItem, MeasurementSummary


class HealthReference(BaseModel):
    topic_id: str
    title: str
    summary: str
    source_note: str


class ExplainSessionRequest(BaseModel):
    ai_sharing_consented: bool
    preferred_language: str = Field(default="english", max_length=40)
    session_summary: MeasurementSummary
    session_changes_summary: str | None = Field(default=None, max_length=500)


class ExplainSessionResponse(BaseModel):
    session_id: str
    what_measurements_represent: str
    how_they_relate: str
    session_changes_note: str
    quality_limitations: str
    questions_for_doctor: list[str]
    references: list[HealthReference]
    disclaimer: str
    preferred_language: str = "english"
    model_used: str


class AskHealthQuestionRequest(BaseModel):
    question: str = Field(..., min_length=3, max_length=1000)
    ai_sharing_consented: bool = False
    preferred_language: str = Field(default="english", max_length=40)
    session_summary: MeasurementSummary | None = None


class AskHealthQuestionResponse(BaseModel):
    answer: str
    urgent_warning: str | None = None
    used_measurements: list[MeasurementItem] = Field(default_factory=list)
    limitations: str
    questions_for_doctor: list[str]
    references: list[HealthReference]
    disclaimer: str
    preferred_language: str = "english"
    model_used: str


class InsightsResponse(BaseModel):
    status: str  # "available" | "insufficient_history" | "history_disabled"
    session_count: int
    summary: str
    averages: dict[str, float] = Field(default_factory=dict)
    disclaimer: str
