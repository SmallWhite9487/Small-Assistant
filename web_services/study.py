from __future__ import annotations

import csv
import os
import secrets
import string
import tempfile
import threading
from pathlib import Path

from modules.weights import MAX_WEIGHT, MIN_WEIGHT
from .common import ApiError, DEVICE_CODE, PROFILE_NAME, USER_DATA, USER_WEIGHTS


class UserDataService:
    """Named cross-device profiles containing ratings, weights, and answer times."""

    ALPHABET = string.ascii_uppercase + string.digits
    RATINGS = {"again": 1, "hard": 2, "good": 3, "easy": 4}

    def __init__(self, directory: Path | None = None) -> None:
        self.directory = directory or USER_DATA
        self.lock = threading.Lock()

    @staticmethod
    def valid_code(code: object) -> bool:
        return isinstance(code, str) and DEVICE_CODE.fullmatch(code) is not None

    @staticmethod
    def _valid_profile_name(name: object) -> bool:
        return isinstance(name, str) and PROFILE_NAME.fullmatch(name) is not None

    def _profile_path(self, name: str) -> Path:
        if not self._valid_profile_name(name):
            raise ApiError("Profile names must use 1 to 15 English letters or numbers.")
        return self.directory / f"{name}.csv"

    def new_code(self) -> str:
        while True:
            code = "".join(secrets.choice(self.ALPHABET) for _ in range(6))
            if not (USER_WEIGHTS / f"{code}.csv").exists() and not (self.directory / f"{code}.csv").exists():
                return code

    def _read_rows(self, path: Path) -> dict[str, tuple[int, float, float]]:
        records: dict[str, tuple[int, float, float]] = {}
        try:
            with path.open("r", newline="", encoding="utf-8") as file:
                for row in csv.reader(file):
                    if len(row) != 4:
                        continue
                    try:
                        rating = int(row[1])
                        weight = float(row[2])
                        duration = float(row[3])
                    except ValueError:
                        continue
                    if row[0] and 0 <= rating <= 4 and MIN_WEIGHT <= weight <= MAX_WEIGHT and duration >= 0:
                        records[row[0]] = (rating, weight, duration)
        except OSError as error:
            raise ApiError(f"Could not read your learning data: {error}", 500) from error
        return records

    def _read_profile(self, name: str) -> tuple[list[str], dict[str, tuple[int, float, float]]]:
        path = self._profile_path(name)
        try:
            with path.open("r", newline="", encoding="utf-8") as file:
                reader = csv.reader(file)
                devices = next(reader, [])
                if not devices or not all(self.valid_code(device) for device in devices):
                    raise ApiError("Profile data is invalid.", 500)
                records = self._read_records(reader)
        except OSError as error:
            raise ApiError(f"Could not read your learning data: {error}", 500) from error
        return list(dict.fromkeys(devices)), records

    @staticmethod
    def _read_records(rows) -> dict[str, tuple[int, float, float]]:
        records: dict[str, tuple[int, float, float]] = {}
        for row in rows:
            if len(row) != 4:
                continue
            try:
                rating = int(row[1])
                weight = float(row[2])
                duration = float(row[3])
            except ValueError:
                continue
            if row[0] and 0 <= rating <= 4 and MIN_WEIGHT <= weight <= MAX_WEIGHT and duration >= 0:
                records[row[0]] = (rating, weight, duration)
        return records

    def _legacy_records(self, code: str) -> dict[str, tuple[int, float, float]]:
        path = self.directory / f"{code}.csv"
        if path.exists():
            return self._read_rows(path)
        path = USER_WEIGHTS / f"{code}.csv"
        records: dict[str, tuple[int, float, float]] = {}
        if not path.exists():
            return records
        try:
            with path.open("r", newline="", encoding="utf-8") as file:
                for row in csv.reader(file):
                    if len(row) < 2 or row[0] == "uuid":
                        continue
                    try:
                        weight = float(row[1])
                    except ValueError:
                        continue
                    if MIN_WEIGHT <= weight <= MAX_WEIGHT:
                        records[row[0]] = (0, weight, 0.0)
        except OSError as error:
            raise ApiError(f"Could not migrate your weights: {error}", 500) from error
        return records

    def _write_profile(self, name: str, devices: list[str], records: dict[str, tuple[int, float, float]]) -> None:
        self.directory.mkdir(parents=True, exist_ok=True)
        path = self._profile_path(name)
        handle, temporary = tempfile.mkstemp(dir=self.directory, suffix=".tmp")
        try:
            with os.fdopen(handle, "w", newline="", encoding="utf-8") as file:
                writer = csv.writer(file)
                writer.writerow(devices)
                for word_id, (rating, weight, duration) in records.items():
                    writer.writerow((word_id, rating, f"{weight:.6f}", f"{duration:.3f}"))
            os.replace(temporary, path)
        except OSError as error:
            Path(temporary).unlink(missing_ok=True)
            raise ApiError(f"Could not save your learning data: {error}", 500) from error

    def profile_for_device(self, code: str) -> str | None:
        if not self.valid_code(code) or not self.directory.exists():
            return None
        for path in self.directory.glob("*.csv"):
            if not self._valid_profile_name(path.stem):
                continue
            try:
                with path.open(newline="", encoding="utf-8") as file:
                    devices = next(csv.reader(file), [])
            except OSError as error:
                raise ApiError(f"Could not read profile data: {error}", 500) from error
            if devices and all(self.valid_code(device) for device in devices) and code in devices:
                return path.stem
        return None

    def profiles(self) -> list[str]:
        if not self.directory.exists():
            return []
        profiles = []
        for path in self.directory.glob("*.csv"):
            if not self._valid_profile_name(path.stem):
                continue
            try:
                with path.open(newline="", encoding="utf-8") as file:
                    devices = next(csv.reader(file), [])
            except OSError as error:
                raise ApiError(f"Could not read profile data: {error}", 500) from error
            if devices and all(self.valid_code(device) for device in devices):
                profiles.append(path.stem)
        return sorted(profiles, key=str.casefold)

    def create_profile(self, name: object, code: str) -> str:
        if not self.valid_code(code):
            raise ApiError("Invalid device code.", 400)
        if not self._valid_profile_name(name):
            raise ApiError("Use 1 to 15 English letters or numbers for the profile name.")
        profile = str(name)
        with self.lock:
            if any(existing.casefold() == profile.casefold() for existing in self.profiles()):
                raise ApiError("That profile name is already in use.", 409)
            records = self._legacy_records(code)
            self._write_profile(profile, [code], records)
            legacy_path = self.directory / f"{code}.csv"
            if legacy_path != self._profile_path(profile):
                legacy_path.unlink(missing_ok=True)
        return profile

    def select_profile(self, name: object, code: str) -> str:
        if not self.valid_code(code):
            raise ApiError("Invalid device code.", 400)
        if not self._valid_profile_name(name):
            raise ApiError("Invalid profile name.")
        profile = str(name)
        with self.lock:
            devices, records = self._read_profile(profile)
            if code not in devices:
                devices.append(code)
                self._write_profile(profile, devices, records)
        return profile

    def _active_profile(self, code: str) -> str:
        profile = self.profile_for_device(code)
        if not profile:
            raise ApiError("Choose or create a learning profile first.", 409)
        return profile

    @staticmethod
    def _duration(value: object) -> float:
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise ApiError("duration must be a number.")
        duration = float(value)
        if not 0 <= duration <= 3600:
            raise ApiError("duration must be between 0 and 3600 seconds.")
        return duration

    def weights(self, code: str, valid_ids: set[str]) -> dict[str, float]:
        with self.lock:
            profile = self.profile_for_device(code)
            if not profile:
                return {}
            _, data = self._read_profile(profile)
            return {
                word_id: record[1]
                for word_id, record in data.items()
                if word_id in valid_ids
            }

    def set_weight(self, code: str, word_id: str, value: object) -> float:
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise ApiError("Weight must be a number.")
        weight = float(value)
        if not MIN_WEIGHT <= weight <= MAX_WEIGHT:
            raise ApiError(f"Weight must be between {MIN_WEIGHT} and {MAX_WEIGHT}.")
        with self.lock:
            profile = self._active_profile(code)
            devices, records = self._read_profile(profile)
            rating, _, duration = records.get(word_id, (0, 1.0, 0.0))
            records[word_id] = (rating, weight, duration)
            self._write_profile(profile, devices, records)
        return weight

    def reset(self, code: str) -> None:
        with self.lock:
            try:
                profile = self._active_profile(code)
                devices, _ = self._read_profile(profile)
                self._write_profile(profile, devices, {})
            except OSError as error:
                raise ApiError(f"Could not reset your learning data: {error}", 500) from error

    def grade(self, code: str, word_id: str, rating: object, correct: object, duration: object) -> dict:
        if rating not in self.RATINGS:
            raise ApiError("rating must be again, hard, good, or easy.")
        if not isinstance(correct, bool):
            raise ApiError("correct must be true or false.")
        seconds = self._duration(duration)
        changes = {
            "again": 0.30,
            "hard": 0.20,
            "good": -0.10 if correct else 0.10,
            "easy": -0.20,
        }
        with self.lock:
            profile = self._active_profile(code)
            devices, records = self._read_profile(profile)
            _, previous_weight, _ = records.get(word_id, (0, 1.0, 0.0))
            weight = min(MAX_WEIGHT, max(MIN_WEIGHT, previous_weight * (1 + changes[rating])))
            record = (self.RATINGS[rating], weight, seconds)
            records[word_id] = record
            self._write_profile(profile, devices, records)
        return {"rating": record[0], "weight": record[1], "duration": record[2]}

    def statistics(self, code: str, word_ids: set[str]) -> dict:
        with self.lock:
            profile = self.profile_for_device(code)
            if not profile:
                records = {}
            else:
                _, data = self._read_profile(profile)
                records = {
                    word_id: record
                    for word_id, record in data.items()
                    if word_id in word_ids
                }
        rated = [record for record in records.values() if record[0] > 0]
        ratings = {}
        for name, value in self.RATINGS.items():
            matching = [record[2] for record in rated if record[0] == value]
            ratings[name] = {
                "count": len(matching),
                "average_duration": sum(matching) / len(matching) if matching else 0,
            }
        return {
            "total": len(word_ids),
            "reviewed": len(rated),
            "average_duration": sum(record[2] for record in rated) / len(rated) if rated else 0,
            "ratings": ratings,
        }
