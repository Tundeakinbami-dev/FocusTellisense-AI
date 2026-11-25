from datetime import datetime, timezone
import json
import sqlite3
import uuid
from typing import Protocol
from app.schemas.chat import ChatMessage, ConversationDetail, ConversationSummary
from app.schemas.health import HealthReference
from app.schemas.measurements import MeasurementItem, MeasurementSummary
from app.schemas.sessions import SessionRecord, UserSettingsSchema

try:
    from sqlalchemy import Boolean, ForeignKey, Integer, String, Text, create_engine, select
    from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, sessionmaker

    HAS_SQLALCHEMY = True
except ImportError:
    HAS_SQLALCHEMY = False


class RepositoryProtocol(Protocol):
    def get_settings(self, user_id: str = "local-default-user") -> UserSettingsSchema: ...
    def update_settings(
        self, settings: UserSettingsSchema, user_id: str = "local-default-user"
    ) -> UserSettingsSchema: ...
    def save_session(
        self, summary: MeasurementSummary, user_id: str = "local-default-user"
    ) -> SessionRecord: ...
    def list_sessions(self, user_id: str = "local-default-user") -> list[SessionRecord]: ...
    def delete_session(self, session_id: str, user_id: str = "local-default-user") -> bool: ...
    def delete_all_sessions(self, user_id: str = "local-default-user") -> int: ...
    def create_conversation(
        self, user_id: str, title: str, session_id: str | None = None
    ) -> ConversationSummary: ...
    def list_conversations(self, user_id: str) -> list[ConversationSummary]: ...
    def get_conversation(
        self, user_id: str, conversation_id: str
    ) -> ConversationDetail | None: ...
    def add_chat_message(
        self,
        user_id: str,
        conversation_id: str,
        role: str,
        content: str,
        urgent_warning: str | None = None,
        references: list[HealthReference] | None = None,
        used_measurements: list[MeasurementItem] | None = None,
    ) -> ChatMessage | None: ...
    def delete_conversation(self, user_id: str, conversation_id: str) -> bool: ...


def _sqlite_path_from_url(database_url: str) -> str:
    if database_url.startswith("sqlite:///"):
        return database_url.removeprefix("sqlite:///")
    return "./focustellisense_health.db"


class SqliteFallbackRepository:
    """Zero-dependency stdlib sqlite3 repository with per-user isolation."""

    def __init__(self, database_url: str) -> None:
        self._db_path = _sqlite_path_from_url(database_url)
        self._init_schema()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self._db_path, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        return conn

    def _table_columns(self, conn: sqlite3.Connection, table_name: str) -> set[str]:
        rows = conn.execute(f"PRAGMA table_info({table_name})").fetchall()
        return {str(row["name"]) for row in rows}

    def _migrate_legacy_tables(self, conn: sqlite3.Connection) -> None:
        settings_cols = self._table_columns(conn, "user_settings")
        if settings_cols and "user_id" not in settings_cols:
            conn.execute("ALTER TABLE user_settings RENAME TO user_settings_legacy")
            conn.execute(
                """
                CREATE TABLE user_settings (
                    user_id TEXT PRIMARY KEY,
                    history_enabled INTEGER NOT NULL DEFAULT 0,
                    ai_sharing_consented INTEGER NOT NULL DEFAULT 0,
                    auto_explain_enabled INTEGER NOT NULL DEFAULT 0,
                    preferred_language TEXT NOT NULL DEFAULT 'english',
                    reminder_enabled INTEGER NOT NULL DEFAULT 1,
                    reminder_time TEXT NOT NULL DEFAULT '13:00'
                )
                """
            )
            legacy_rows = conn.execute("SELECT * FROM user_settings_legacy").fetchall()
            for idx, row in enumerate(legacy_rows):
                uid = "local-default-user" if idx == 0 else f"legacy-user-{idx}"
                conn.execute(
                    """
                    INSERT OR IGNORE INTO user_settings (
                        user_id, history_enabled, ai_sharing_consented, auto_explain_enabled,
                        preferred_language, reminder_enabled, reminder_time
                    ) VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        uid,
                        int(row["history_enabled"]),
                        int(row["ai_sharing_consented"]),
                        int(row["auto_explain_enabled"]),
                        "english",
                        int(row["reminder_enabled"]),
                        str(row["reminder_time"]),
                    ),
                )
            conn.execute("DROP TABLE user_settings_legacy")
        elif settings_cols and "preferred_language" not in settings_cols:
            conn.execute(
                "ALTER TABLE user_settings ADD COLUMN preferred_language TEXT NOT NULL DEFAULT 'english'"
            )

        session_cols = self._table_columns(conn, "sessions")
        if session_cols and "user_id" not in session_cols:
            conn.execute(
                "ALTER TABLE sessions ADD COLUMN user_id TEXT NOT NULL DEFAULT 'local-default-user'"
            )

    def _init_schema(self) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS user_settings (
                    user_id TEXT PRIMARY KEY,
                    history_enabled INTEGER NOT NULL DEFAULT 0,
                    ai_sharing_consented INTEGER NOT NULL DEFAULT 0,
                    auto_explain_enabled INTEGER NOT NULL DEFAULT 0,
                    preferred_language TEXT NOT NULL DEFAULT 'english',
                    reminder_enabled INTEGER NOT NULL DEFAULT 1,
                    reminder_time TEXT NOT NULL DEFAULT '13:00'
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS sessions (
                    session_id TEXT PRIMARY KEY,
                    user_id TEXT NOT NULL,
                    started_at TEXT NOT NULL,
                    ended_at TEXT NOT NULL,
                    duration_seconds INTEGER NOT NULL,
                    source TEXT NOT NULL,
                    has_valid_measurements INTEGER NOT NULL,
                    summary_json TEXT NOT NULL,
                    created_at TEXT NOT NULL
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS conversations (
                    conversation_id TEXT PRIMARY KEY,
                    user_id TEXT NOT NULL,
                    title TEXT NOT NULL,
                    session_id TEXT,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS conversation_messages (
                    message_id TEXT PRIMARY KEY,
                    conversation_id TEXT NOT NULL,
                    role TEXT NOT NULL,
                    content TEXT NOT NULL,
                    urgent_warning TEXT,
                    references_json TEXT NOT NULL DEFAULT '[]',
                    used_measurements_json TEXT NOT NULL DEFAULT '[]',
                    created_at TEXT NOT NULL
                )
                """
            )
            self._migrate_legacy_tables(conn)
            conn.commit()

    def get_settings(self, user_id: str = "local-default-user") -> UserSettingsSchema:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM user_settings WHERE user_id = ?", (user_id,)
            ).fetchone()
            if row is None:
                defaults = UserSettingsSchema()
                self.update_settings(defaults, user_id)
                return defaults
            return UserSettingsSchema(
                history_enabled=bool(row["history_enabled"]),
                ai_sharing_consented=bool(row["ai_sharing_consented"]),
                auto_explain_enabled=bool(row["auto_explain_enabled"]),
                preferred_language=str(row["preferred_language"]),
                reminder_enabled=bool(row["reminder_enabled"]),
                reminder_time=str(row["reminder_time"]),
            )

    def update_settings(
        self, settings: UserSettingsSchema, user_id: str = "local-default-user"
    ) -> UserSettingsSchema:
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO user_settings (
                    user_id, history_enabled, ai_sharing_consented, auto_explain_enabled,
                    preferred_language, reminder_enabled, reminder_time
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(user_id) DO UPDATE SET
                    history_enabled = excluded.history_enabled,
                    ai_sharing_consented = excluded.ai_sharing_consented,
                    auto_explain_enabled = excluded.auto_explain_enabled,
                    preferred_language = excluded.preferred_language,
                    reminder_enabled = excluded.reminder_enabled,
                    reminder_time = excluded.reminder_time
                """,
                (
                    user_id,
                    int(settings.history_enabled),
                    int(settings.ai_sharing_consented),
                    int(settings.auto_explain_enabled),
                    settings.preferred_language,
                    int(settings.reminder_enabled),
                    settings.reminder_time,
                ),
            )
            conn.commit()
        return settings

    def save_session(
        self, summary: MeasurementSummary, user_id: str = "local-default-user"
    ) -> SessionRecord:
        created_at = datetime.now(timezone.utc).isoformat()
        payload_json = summary.model_dump_json()
        with self._connect() as conn:
            conn.execute(
                """
                INSERT OR REPLACE INTO sessions (
                    session_id, user_id, started_at, ended_at, duration_seconds,
                    source, has_valid_measurements, summary_json, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    summary.session_id,
                    user_id,
                    summary.started_at,
                    summary.ended_at,
                    summary.duration_seconds,
                    summary.source,
                    int(summary.has_valid_measurements),
                    payload_json,
                    created_at,
                ),
            )
            conn.commit()
        return SessionRecord(
            session_id=summary.session_id,
            started_at=summary.started_at,
            ended_at=summary.ended_at,
            duration_seconds=summary.duration_seconds,
            source=summary.source,
            has_valid_measurements=summary.has_valid_measurements,
            summary=summary,
            created_at=created_at,
        )

    def list_sessions(self, user_id: str = "local-default-user") -> list[SessionRecord]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM sessions WHERE user_id = ? ORDER BY created_at DESC", (user_id,)
            ).fetchall()
        records: list[SessionRecord] = []
        for row in rows:
            summary = MeasurementSummary.model_validate(json.loads(row["summary_json"]))
            records.append(
                SessionRecord(
                    session_id=str(row["session_id"]),
                    started_at=str(row["started_at"]),
                    ended_at=str(row["ended_at"]),
                    duration_seconds=int(row["duration_seconds"]),
                    source=str(row["source"]),
                    has_valid_measurements=bool(row["has_valid_measurements"]),
                    summary=summary,
                    created_at=str(row["created_at"]),
                )
            )
        return records

    def delete_session(self, session_id: str, user_id: str = "local-default-user") -> bool:
        with self._connect() as conn:
            cursor = conn.execute(
                "DELETE FROM sessions WHERE session_id = ? AND user_id = ?",
                (session_id, user_id),
            )
            conn.commit()
            return cursor.rowcount > 0

    def delete_all_sessions(self, user_id: str = "local-default-user") -> int:
        with self._connect() as conn:
            cursor = conn.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))
            conn.commit()
            return cursor.rowcount

    def create_conversation(
        self, user_id: str, title: str, session_id: str | None = None
    ) -> ConversationSummary:
        conv_id = str(uuid.uuid4())
        now = datetime.now(timezone.utc).isoformat()
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO conversations (conversation_id, user_id, title, session_id, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (conv_id, user_id, title, session_id, now, now),
            )
            conn.commit()
        return ConversationSummary(
            conversation_id=conv_id,
            user_id=user_id,
            title=title,
            session_id=session_id,
            created_at=now,
            updated_at=now,
            message_count=0,
        )

    def list_conversations(self, user_id: str) -> list[ConversationSummary]:
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT c.*, COUNT(m.message_id) AS msg_count
                FROM conversations c
                LEFT JOIN conversation_messages m ON c.conversation_id = m.conversation_id
                WHERE c.user_id = ?
                GROUP BY c.conversation_id
                ORDER BY c.updated_at DESC
                """,
                (user_id,),
            ).fetchall()
        return [
            ConversationSummary(
                conversation_id=str(row["conversation_id"]),
                user_id=str(row["user_id"]),
                title=str(row["title"]),
                session_id=row["session_id"],
                created_at=str(row["created_at"]),
                updated_at=str(row["updated_at"]),
                message_count=int(row["msg_count"]),
            )
            for row in rows
        ]

    def get_conversation(
        self, user_id: str, conversation_id: str
    ) -> ConversationDetail | None:
        with self._connect() as conn:
            conv = conn.execute(
                "SELECT * FROM conversations WHERE conversation_id = ? AND user_id = ?",
                (conversation_id, user_id),
            ).fetchone()
            if conv is None:
                return None
            msg_rows = conn.execute(
                "SELECT * FROM conversation_messages WHERE conversation_id = ? ORDER BY created_at ASC",
                (conversation_id,),
            ).fetchall()

        messages = [
            ChatMessage(
                message_id=str(r["message_id"]),
                conversation_id=str(r["conversation_id"]),
                role=r["role"],  # type: ignore[arg-type]
                content=str(r["content"]),
                created_at=str(r["created_at"]),
                urgent_warning=r["urgent_warning"],
                references=[
                    HealthReference.model_validate(item)
                    for item in json.loads(r["references_json"] or "[]")
                ],
                used_measurements=[
                    MeasurementItem.model_validate(item)
                    for item in json.loads(r["used_measurements_json"] or "[]")
                ],
            )
            for r in msg_rows
        ]
        return ConversationDetail(
            conversation_id=str(conv["conversation_id"]),
            user_id=str(conv["user_id"]),
            title=str(conv["title"]),
            session_id=conv["session_id"],
            created_at=str(conv["created_at"]),
            updated_at=str(conv["updated_at"]),
            message_count=len(messages),
            messages=messages,
        )

    def add_chat_message(
        self,
        user_id: str,
        conversation_id: str,
        role: str,
        content: str,
        urgent_warning: str | None = None,
        references: list[HealthReference] | None = None,
        used_measurements: list[MeasurementItem] | None = None,
    ) -> ChatMessage | None:
        with self._connect() as conn:
            conv = conn.execute(
                "SELECT conversation_id FROM conversations WHERE conversation_id = ? AND user_id = ?",
                (conversation_id, user_id),
            ).fetchone()
            if conv is None:
                return None

            msg_id = str(uuid.uuid4())
            now = datetime.now(timezone.utc).isoformat()
            refs_list = references or []
            meas_list = used_measurements or []
            conn.execute(
                """
                INSERT INTO conversation_messages (
                    message_id, conversation_id, role, content, urgent_warning,
                    references_json, used_measurements_json, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    msg_id,
                    conversation_id,
                    role,
                    content,
                    urgent_warning,
                    json.dumps([r.model_dump() for r in refs_list]),
                    json.dumps([m.model_dump() for m in meas_list]),
                    now,
                ),
            )
            conn.execute(
                "UPDATE conversations SET updated_at = ? WHERE conversation_id = ?",
                (now, conversation_id),
            )
            conn.commit()
        return ChatMessage(
            message_id=msg_id,
            conversation_id=conversation_id,
            role=role,  # type: ignore[arg-type]
            content=content,
            created_at=now,
            urgent_warning=urgent_warning,
            references=refs_list,
            used_measurements=meas_list,
        )

    def delete_conversation(self, user_id: str, conversation_id: str) -> bool:
        with self._connect() as conn:
            conv = conn.execute(
                "SELECT conversation_id FROM conversations WHERE conversation_id = ? AND user_id = ?",
                (conversation_id, user_id),
            ).fetchone()
            if conv is None:
                return False
            conn.execute(
                "DELETE FROM conversation_messages WHERE conversation_id = ?", (conversation_id,)
            )
            conn.execute(
                "DELETE FROM conversations WHERE conversation_id = ? AND user_id = ?",
                (conversation_id, user_id),
            )
            conn.commit()
            return True


if HAS_SQLALCHEMY:

    class Base(DeclarativeBase):
        pass

    class UserSettingsModel(Base):
        __tablename__ = "user_settings"
        user_id: Mapped[str] = mapped_column(String(128), primary_key=True)
        history_enabled: Mapped[bool] = mapped_column(Boolean, default=False)
        ai_sharing_consented: Mapped[bool] = mapped_column(Boolean, default=False)
        auto_explain_enabled: Mapped[bool] = mapped_column(Boolean, default=False)
        preferred_language: Mapped[str] = mapped_column(String(40), default="english")
        reminder_enabled: Mapped[bool] = mapped_column(Boolean, default=True)
        reminder_time: Mapped[str] = mapped_column(String(8), default="13:00")

    class SessionModel(Base):
        __tablename__ = "sessions"
        session_id: Mapped[str] = mapped_column(String(128), primary_key=True)
        user_id: Mapped[str] = mapped_column(String(128), index=True)
        started_at: Mapped[str] = mapped_column(String(64))
        ended_at: Mapped[str] = mapped_column(String(64))
        duration_seconds: Mapped[int] = mapped_column(Integer)
        source: Mapped[str] = mapped_column(String(64))
        has_valid_measurements: Mapped[bool] = mapped_column(Boolean)
        summary_json: Mapped[str] = mapped_column(Text)
        created_at: Mapped[str] = mapped_column(String(64))

    class ConversationModel(Base):
        __tablename__ = "conversations"
        conversation_id: Mapped[str] = mapped_column(String(128), primary_key=True)
        user_id: Mapped[str] = mapped_column(String(128), index=True)
        title: Mapped[str] = mapped_column(String(120))
        session_id: Mapped[str | None] = mapped_column(String(128), nullable=True)
        created_at: Mapped[str] = mapped_column(String(64))
        updated_at: Mapped[str] = mapped_column(String(64))

    class ConversationMessageModel(Base):
        __tablename__ = "conversation_messages"
        message_id: Mapped[str] = mapped_column(String(128), primary_key=True)
        conversation_id: Mapped[str] = mapped_column(
            String(128), ForeignKey("conversations.conversation_id", ondelete="CASCADE"), index=True
        )
        role: Mapped[str] = mapped_column(String(16))
        content: Mapped[str] = mapped_column(Text)
        urgent_warning: Mapped[str | None] = mapped_column(Text, nullable=True)
        references_json: Mapped[str] = mapped_column(Text, default="[]")
        used_measurements_json: Mapped[str] = mapped_column(Text, default="[]")
        created_at: Mapped[str] = mapped_column(String(64))

    class SqlAlchemySessionRepository:
        """PostgreSQL-ready SQLAlchemy repository with per-user isolation."""

        def __init__(self, database_url: str) -> None:
            connect_args = (
                {"check_same_thread": False} if database_url.startswith("sqlite") else {}
            )
            self._engine = create_engine(database_url, connect_args=connect_args)
            Base.metadata.create_all(self._engine)
            self._session_factory = sessionmaker(bind=self._engine, expire_on_commit=False)

        def get_settings(self, user_id: str = "local-default-user") -> UserSettingsSchema:
            with self._session_factory() as db:
                row = db.get(UserSettingsModel, user_id)
                if row is None:
                    defaults = UserSettingsSchema()
                    db.add(UserSettingsModel(user_id=user_id, **defaults.model_dump()))
                    db.commit()
                    return defaults
                return UserSettingsSchema(
                    history_enabled=row.history_enabled,
                    ai_sharing_consented=row.ai_sharing_consented,
                    auto_explain_enabled=row.auto_explain_enabled,
                    preferred_language=row.preferred_language,
                    reminder_enabled=row.reminder_enabled,
                    reminder_time=row.reminder_time,
                )

        def update_settings(
            self, settings: UserSettingsSchema, user_id: str = "local-default-user"
        ) -> UserSettingsSchema:
            with self._session_factory() as db:
                row = db.get(UserSettingsModel, user_id)
                if row is None:
                    row = UserSettingsModel(user_id=user_id, **settings.model_dump())
                    db.add(row)
                else:
                    row.history_enabled = settings.history_enabled
                    row.ai_sharing_consented = settings.ai_sharing_consented
                    row.auto_explain_enabled = settings.auto_explain_enabled
                    row.preferred_language = settings.preferred_language
                    row.reminder_enabled = settings.reminder_enabled
                    row.reminder_time = settings.reminder_time
                db.commit()
                return settings

        def save_session(
            self, summary: MeasurementSummary, user_id: str = "local-default-user"
        ) -> SessionRecord:
            created_at = datetime.now(timezone.utc).isoformat()
            payload_json = summary.model_dump_json()
            with self._session_factory() as db:
                existing = db.get(SessionModel, summary.session_id)
                if existing is None:
                    db.add(
                        SessionModel(
                            session_id=summary.session_id,
                            user_id=user_id,
                            started_at=summary.started_at,
                            ended_at=summary.ended_at,
                            duration_seconds=summary.duration_seconds,
                            source=summary.source,
                            has_valid_measurements=summary.has_valid_measurements,
                            summary_json=payload_json,
                            created_at=created_at,
                        )
                    )
                elif existing.user_id == user_id:
                    existing.started_at = summary.started_at
                    existing.ended_at = summary.ended_at
                    existing.duration_seconds = summary.duration_seconds
                    existing.source = summary.source
                    existing.has_valid_measurements = summary.has_valid_measurements
                    existing.summary_json = payload_json
                    existing.created_at = created_at
                db.commit()
            return SessionRecord(
                session_id=summary.session_id,
                started_at=summary.started_at,
                ended_at=summary.ended_at,
                duration_seconds=summary.duration_seconds,
                source=summary.source,
                has_valid_measurements=summary.has_valid_measurements,
                summary=summary,
                created_at=created_at,
            )

        def list_sessions(self, user_id: str = "local-default-user") -> list[SessionRecord]:
            with self._session_factory() as db:
                rows = db.scalars(
                    select(SessionModel)
                    .where(SessionModel.user_id == user_id)
                    .order_by(SessionModel.created_at.desc())
                ).all()
                return [
                    SessionRecord(
                        session_id=row.session_id,
                        started_at=row.started_at,
                        ended_at=row.ended_at,
                        duration_seconds=row.duration_seconds,
                        source=row.source,
                        has_valid_measurements=row.has_valid_measurements,
                        summary=MeasurementSummary.model_validate(json.loads(row.summary_json)),
                        created_at=row.created_at,
                    )
                    for row in rows
                ]

        def delete_session(self, session_id: str, user_id: str = "local-default-user") -> bool:
            with self._session_factory() as db:
                row = db.get(SessionModel, session_id)
                if row is None or row.user_id != user_id:
                    return False
                db.delete(row)
                db.commit()
                return True

        def delete_all_sessions(self, user_id: str = "local-default-user") -> int:
            with self._session_factory() as db:
                rows = db.scalars(
                    select(SessionModel).where(SessionModel.user_id == user_id)
                ).all()
                count = len(rows)
                for row in rows:
                    db.delete(row)
                db.commit()
                return count

        def create_conversation(
            self, user_id: str, title: str, session_id: str | None = None
        ) -> ConversationSummary:
            conv_id = str(uuid.uuid4())
            now = datetime.now(timezone.utc).isoformat()
            with self._session_factory() as db:
                db.add(
                    ConversationModel(
                        conversation_id=conv_id,
                        user_id=user_id,
                        title=title,
                        session_id=session_id,
                        created_at=now,
                        updated_at=now,
                    )
                )
                db.commit()
            return ConversationSummary(
                conversation_id=conv_id,
                user_id=user_id,
                title=title,
                session_id=session_id,
                created_at=now,
                updated_at=now,
                message_count=0,
            )

        def list_conversations(self, user_id: str) -> list[ConversationSummary]:
            with self._session_factory() as db:
                convs = db.scalars(
                    select(ConversationModel)
                    .where(ConversationModel.user_id == user_id)
                    .order_by(ConversationModel.updated_at.desc())
                ).all()
                results: list[ConversationSummary] = []
                for conv in convs:
                    msgs = db.scalars(
                        select(ConversationMessageModel).where(
                            ConversationMessageModel.conversation_id == conv.conversation_id
                        )
                    ).all()
                    results.append(
                        ConversationSummary(
                            conversation_id=conv.conversation_id,
                            user_id=conv.user_id,
                            title=conv.title,
                            session_id=conv.session_id,
                            created_at=conv.created_at,
                            updated_at=conv.updated_at,
                            message_count=len(msgs),
                        )
                    )
                return results

        def get_conversation(
            self, user_id: str, conversation_id: str
        ) -> ConversationDetail | None:
            with self._session_factory() as db:
                conv = db.get(ConversationModel, conversation_id)
                if conv is None or conv.user_id != user_id:
                    return None
                msg_rows = db.scalars(
                    select(ConversationMessageModel)
                    .where(ConversationMessageModel.conversation_id == conversation_id)
                    .order_by(ConversationMessageModel.created_at.asc())
                ).all()
                messages = [
                    ChatMessage(
                        message_id=r.message_id,
                        conversation_id=r.conversation_id,
                        role=r.role,  # type: ignore[arg-type]
                        content=r.content,
                        created_at=r.created_at,
                        urgent_warning=r.urgent_warning,
                        references=[
                            HealthReference.model_validate(i)
                            for i in json.loads(r.references_json or "[]")
                        ],
                        used_measurements=[
                            MeasurementItem.model_validate(i)
                            for i in json.loads(r.used_measurements_json or "[]")
                        ],
                    )
                    for r in msg_rows
                ]
                return ConversationDetail(
                    conversation_id=conv.conversation_id,
                    user_id=conv.user_id,
                    title=conv.title,
                    session_id=conv.session_id,
                    created_at=conv.created_at,
                    updated_at=conv.updated_at,
                    message_count=len(messages),
                    messages=messages,
                )

        def add_chat_message(
            self,
            user_id: str,
            conversation_id: str,
            role: str,
            content: str,
            urgent_warning: str | None = None,
            references: list[HealthReference] | None = None,
            used_measurements: list[MeasurementItem] | None = None,
        ) -> ChatMessage | None:
            with self._session_factory() as db:
                conv = db.get(ConversationModel, conversation_id)
                if conv is None or conv.user_id != user_id:
                    return None
                msg_id = str(uuid.uuid4())
                now = datetime.now(timezone.utc).isoformat()
                refs_list = references or []
                meas_list = used_measurements or []
                db.add(
                    ConversationMessageModel(
                        message_id=msg_id,
                        conversation_id=conversation_id,
                        role=role,
                        content=content,
                        urgent_warning=urgent_warning,
                        references_json=json.dumps([r.model_dump() for r in refs_list]),
                        used_measurements_json=json.dumps([m.model_dump() for m in meas_list]),
                        created_at=now,
                    )
                )
                conv.updated_at = now
                db.commit()
                return ChatMessage(
                    message_id=msg_id,
                    conversation_id=conversation_id,
                    role=role,  # type: ignore[arg-type]
                    content=content,
                    created_at=now,
                    urgent_warning=urgent_warning,
                    references=refs_list,
                    used_measurements=meas_list,
                )

        def delete_conversation(self, user_id: str, conversation_id: str) -> bool:
            with self._session_factory() as db:
                conv = db.get(ConversationModel, conversation_id)
                if conv is None or conv.user_id != user_id:
                    return False
                msgs = db.scalars(
                    select(ConversationMessageModel).where(
                        ConversationMessageModel.conversation_id == conversation_id
                    )
                ).all()
                for m in msgs:
                    db.delete(m)
                db.delete(conv)
                db.commit()
                return True


def create_repository(database_url: str) -> RepositoryProtocol:
    if HAS_SQLALCHEMY:
        return SqlAlchemySessionRepository(database_url)
    return SqliteFallbackRepository(database_url)
