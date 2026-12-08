from __future__ import annotations

import asyncio
import io
import json
import os
import tempfile
from pathlib import Path

import edge_tts
from aiohttp import ClientError
from edge_tts.exceptions import EdgeTTSException
from mutagen import MutagenError
from mutagen.mp3 import MP3

from modules.ai_service import AIService
from modules.atomic import atomic_text_writer
from modules.data_paths import DATA_DIR
from modules.prompts import load_prompt
from .common import ApiError
from .reading import ReadingService, _clean_response, _questions, _required_text


VOICES = {
    "female": "ja-JP-NanamiNeural",
    "male": "ja-JP-KeitaNeural",
}
LEGACY_VOICES = {"ja-JP-AoiNeural": VOICES["female"], "ja-JP-DaichiNeural": VOICES["male"]}
ALLOWED_VOICES = frozenset(VOICES.values())
MAX_AUDIO_SIZE = 10_000_000


def _dialogue(settings: dict, selected: dict) -> dict:
    prompt = json.dumps({
        "level": settings["level"], "topic": settings["topic"],
        "speakers": ["A", "B"] if settings["mode"] == "dialogue" else ["A"],
        "reference_words": selected["words"], "reference_grammar": selected["grammar"],
    }, ensure_ascii=False)
    line_schema = {
        "type": "object",
        "properties": {"speaker": {"type": "string"}, "text": {"type": "string"}},
        "required": ["speaker", "text"], "additionalProperties": False,
    }
    speaker_schema = {
        "type": "object",
        "properties": {"id": {"type": "string"}, "gender": {"type": "string", "enum": ["female", "male"]}},
        "required": ["id", "gender"], "additionalProperties": False,
    }
    schema = {
        "type": "object",
        "properties": {"title": {"type": "string"}, "lines": {"type": "array", "items": line_schema},
                       "speakers": {"type": "array", "items": speaker_schema}},
        "required": ["title", "lines", "speakers"], "additionalProperties": False,
    }
    result = _clean_response(AIService.generate_response(
        prompt, load_prompt("listening_dialogue"), settings["provider"],
        json_mode=True, json_format=schema,
    ))
    lines = result.get("lines")
    if not isinstance(lines, list) or not 1 <= len(lines) <= 30:
        raise ApiError("The AI returned an invalid listening script.", 502)
    allowed = {"A", "B"} if settings["mode"] == "dialogue" else {"A"}
    speakers = result.get("speakers")
    if not isinstance(speakers, list) or len(speakers) != len(allowed):
        raise ApiError("The AI returned invalid listening speakers.", 502)
    assigned = {}
    for speaker in speakers:
        if not isinstance(speaker, dict):
            raise ApiError("The AI returned invalid listening speakers.", 502)
        name, gender = speaker.get("id"), speaker.get("gender")
        if (not isinstance(name, str) or name not in allowed or name in assigned
                or not isinstance(gender, str) or gender not in VOICES):
            raise ApiError("The AI returned invalid listening speakers.", 502)
        assigned[name] = VOICES[gender]
    cleaned = []
    for line in lines:
        if not isinstance(line, dict) or not isinstance(line.get("speaker"), str) or line["speaker"] not in allowed:
            raise ApiError("The AI returned an invalid listening speaker.", 502)
        cleaned.append({"speaker": line["speaker"], "text": _required_text(line, "text", 500)})
    if {line["speaker"] for line in cleaned} != allowed:
        raise ApiError("The AI did not use all requested speakers.", 502)
    text = "\n".join(line["text"] for line in cleaned)
    if len(text) > 4000:
        raise ApiError("The AI returned a listening script that is too long.", 502)
    return {"title": _required_text(result, "title", 200), "text": text, "lines": cleaned, "voices": assigned}


async def _synthesize_audio(article: dict) -> tuple[bytes, float]:
    voices = {
        speaker: LEGACY_VOICES.get(voice, voice)
        for speaker, voice in article["voices"].items()
    }
    if any(voice not in ALLOWED_VOICES for voice in voices.values()):
        raise ApiError("The listening voice assignment is invalid.", 500)
    pitches = {}
    seen = set()
    for speaker in sorted(voices):
        voice = voices[speaker]
        pitches[speaker] = "+20Hz" if voice in seen else "+0Hz"
        seen.add(voice)
    audio = bytearray()
    duration = 0.0
    try:
        for line in article["lines"]:
            speaker = line["speaker"]
            if speaker not in voices:
                raise ApiError("The listening voice assignment is invalid.", 500)
            part = bytearray()
            speech = edge_tts.Communicate(line["text"], voices[speaker], pitch=pitches[speaker])
            async for chunk in speech.stream():
                if chunk["type"] == "audio":
                    part.extend(chunk["data"])
                    if len(audio) + len(part) > MAX_AUDIO_SIZE:
                        raise ApiError("Edge TTS returned audio that is too large.", 502)
            if len(part) < 2 or part[0] != 0xff or part[1] & 0xe0 != 0xe0:
                raise ApiError("Edge TTS returned invalid audio.", 502)
            try:
                info = MP3(io.BytesIO(part)).info
            except (MutagenError, OSError, ValueError) as error:
                raise ApiError("Edge TTS returned invalid audio.", 502) from error
            if (info.length <= 0 or info.bitrate != 48000
                    or info.sample_rate != 24000 or info.channels != 1):
                raise ApiError("Edge TTS returned incompatible audio.", 502)
            audio.extend(part)
            duration += info.length
    except (ClientError, EdgeTTSException, TimeoutError, OSError) as error:
        raise ApiError("Edge TTS could not generate audio. Please try again.", 502) from error
    if not audio:
        raise ApiError("Edge TTS returned empty audio.", 502)
    return bytes(audio), duration


def _synthesize(article: dict) -> tuple[bytes, float]:
    return asyncio.run(_synthesize_audio(article))


class ListeningService(ReadingService):
    def __init__(self, user_data, words, grammar, directory: Path | None = None) -> None:
        super().__init__(user_data, words, grammar, directory or DATA_DIR / "Listening")
        self.progress_directory = Path(user_data.directory) / "listening"

    def _audio_path(self, record_id: str) -> Path:
        self._path(record_id)
        return self.directory / (record_id + ".mp3")

    def _read(self, profile: str, record_id: str) -> dict:
        record = super()._read(profile, record_id)
        played = record.setdefault("audio_played", False)
        if type(played) is not bool:
            raise ApiError("The listening progress is invalid.", 500)
        return record

    def _write(self, profile: str, record: dict) -> None:
        super()._write(profile, {key: value for key, value in record.items() if key != "audio_played"})

    def _write_progress(self, profile: str, record: dict) -> None:
        try:
            with atomic_text_writer(self._progress_path(profile, record["id"])) as file:
                json.dump({key: record[key] for key in ("progress", "finished", "last_score", "audio_played")},
                          file, ensure_ascii=False, indent=2)
        except OSError as error:
            raise ApiError("Could not save listening progress.", 500) from error

    @staticmethod
    def _public(record: dict) -> dict:
        result = ReadingService._public(record)
        if not record.get("finished") and record.get("article"):
            result["article"] = {"title": record["article"]["title"]}
        return result

    @staticmethod
    def _settings(data: dict) -> dict:
        mode = data.get("mode")
        if not isinstance(mode, str) or mode not in {"dialogue", "monologue"}:
            raise ApiError("Choose dialogue or monologue.")
        settings = ReadingService._settings({**data, "grammar_count": 0})
        settings["mode"] = mode
        return settings

    def list(self, code: str) -> list[dict]:
        profile = self._profile(code)
        with self.lock:
            records = self._records(profile)
        return [
            {"id": record["id"], "level": record["settings"]["level"], "status": record["status"],
             "title": record["article"]["title"] if record["article"] else "",
             "created_at": record["created_at"], "last_score": record["last_score"],
             "audio": record.get("audio")}
            for record in sorted(records, key=lambda item: item["created_at"], reverse=True)
        ]

    def generate(self, code: str, record_id: str, stage: str) -> dict:
        expected = {"article": "draft", "questions": "article", "audio": "audio"}
        if stage not in expected:
            raise ApiError("Unknown listening generation step.")
        profile = self._profile(code)
        pending_key = (record_id, stage)
        with self.lock:
            record = self._read(profile, record_id)
            if record_id in self.inflight:
                raise ApiError("This exercise is already being generated.", 409)
            if record["status"] != expected[stage]:
                raise ApiError("This generation step is not available.", 409)
            self.inflight.add(record_id)
        try:
            result = self.pending.get(pending_key)
            if result is None:
                try:
                    if stage == "article":
                        result = _dialogue(record["settings"], record["selected"])
                    elif stage == "questions":
                        result = _questions(record["settings"], record["article"])
                    else:
                        result = _synthesize(record["article"])
                except ValueError as error:
                    raise ApiError(str(error), 502) from error
                except OSError as error:
                    raise ApiError("The generation service could not be reached.", 502) from error
            with self.lock:
                if stage == "article":
                    record["article"] = result
                    record["status"] = "article"
                elif stage == "questions":
                    record["questions"] = result
                    record["progress"] = [None] * len(result)
                    record["status"] = "audio"
                else:
                    audio, duration = result
                    try:
                        self.directory.mkdir(parents=True, exist_ok=True)
                        fd, temporary = tempfile.mkstemp(prefix=".listening-", dir=self.directory)
                        try:
                            with os.fdopen(fd, "wb") as file:
                                file.write(audio)
                                file.flush()
                                os.fsync(file.fileno())
                            os.replace(temporary, self._audio_path(record_id))
                        finally:
                            Path(temporary).unlink(missing_ok=True)
                    except OSError as error:
                        self.pending[pending_key] = result
                        raise ApiError("Could not save listening audio.", 500) from error
                    record["audio"] = {"size": len(audio), "duration": round(duration, 1)}
                    record["status"] = "ready"
                try:
                    self._write(profile, record)
                except ApiError:
                    self.pending[pending_key] = result
                    raise
                self.pending.pop(pending_key, None)
                return self._public(record)
        finally:
            with self.lock:
                self.inflight.discard(record_id)

    def audio_once(self, code: str, record_id: str) -> bytes:
        profile = self._profile(code)
        with self.lock:
            record = self._read(profile, record_id)
            path = self._audio_path(record_id)
            if record["status"] != "ready" or not path.is_file():
                raise ApiError("Listening audio is not available.", 404)
            if record["audio_played"]:
                raise ApiError("This attempt's audio has already been played.", 409)
            try:
                audio = path.read_bytes()
            except OSError as error:
                raise ApiError("Could not read listening audio.", 500) from error
            record["audio_played"] = True
            self._write_progress(profile, record)
            return audio

    def hint(self, code: str, record_id: str) -> list[dict]:
        profile = self._profile(code)
        with self.lock:
            record = self._read(profile, record_id)
            if record["status"] != "ready":
                raise ApiError("The listening hint is not available.", 409)
            return record["article"]["lines"]

    def retake(self, code: str, record_id: str) -> dict:
        profile = self._profile(code)
        with self.lock:
            record = self._read(profile, record_id)
            if record["status"] != "ready":
                raise ApiError("This exercise cannot be restarted.", 409)
            record["finished"] = False
            record["progress"] = [None] * len(record["questions"])
            record["audio_played"] = False
            self._write_progress(profile, record)
            return self._public(record)

    def delete(self, code: str, record_id: str) -> None:
        with self.lock:
            path = self._audio_path(record_id)
            super().delete(code, record_id)
            try:
                path.unlink(missing_ok=True)
            except OSError as error:
                raise ApiError("Could not delete the listening audio.", 500) from error
            self.pending.pop((record_id, "audio"), None)
