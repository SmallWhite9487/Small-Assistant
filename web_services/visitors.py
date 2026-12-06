from __future__ import annotations

import ipaddress
import json
from pathlib import Path
import threading
import time

from modules.atomic import atomic_text_writer
from .common import ApiError, DEVICE_CODE, USER_DATA


class VisitorService:
    ACTIVE_SECONDS = 300

    def __init__(self, path: Path | None = None) -> None:
        self.path = path if path is not None else USER_DATA / "HWID-IP.json"
        self.lock = threading.Lock()
        self.active: dict[str, float] = {}

    def _read(self) -> dict[str, list[str]]:
        try:
            with self.path.open(encoding="utf-8") as file:
                records = json.load(file)
        except FileNotFoundError:
            return {}
        except (OSError, ValueError) as error:
            raise ApiError("Could not read access records.", 500) from error
        if not isinstance(records, dict) or any(
            not isinstance(code, str) or not code
            or not isinstance(ips, list)
            or any(not isinstance(ip, str) or not ip for ip in ips)
            for code, ips in records.items()
        ):
            raise ApiError("Access records are invalid.", 500)
        return records

    def _prune(self, now: float) -> None:
        self.active = {
            code: seen for code, seen in self.active.items()
            if now - seen < self.ACTIVE_SECONDS
        }

    def record(self, code: str, address: str | None) -> None:
        if not DEVICE_CODE.fullmatch(code):
            raise ApiError("Invalid visitor device code.", 500)
        try:
            ip = str(ipaddress.ip_address(address or ""))
        except ValueError as error:
            raise ApiError("Could not determine the visitor IP address.", 500) from error
        with self.lock:
            records = self._read()
            ips = records.setdefault(code, [])
            if ip not in ips:
                ips.append(ip)
                try:
                    with atomic_text_writer(self.path) as file:
                        json.dump(records, file, ensure_ascii=False, indent=2)
                        file.write("\n")
                except OSError as error:
                    raise ApiError("Could not save access records.", 500) from error
            now = time.monotonic()
            self._prune(now)
            self.active[code] = now

    def summary(self) -> dict[str, int]:
        with self.lock:
            self._prune(time.monotonic())
            return {"online": len(self.active)}
