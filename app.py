#!/usr/bin/env python3
"""Local Huawei LTE dashboard for Windows 11.

The application intentionally uses only the Python standard library. It reads
the two read-only HiLink endpoints available on older Huawei E5776 firmware,
measures ICMP/TCP latency, and serves a local dashboard on 127.0.0.1.
"""

from __future__ import annotations

import argparse
import csv
import io
import json
import mimetypes
import os
import platform
import re
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
import xml.etree.ElementTree as ET
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any


APP_VERSION = "1.8.0"
SOURCE_ROOT = Path(__file__).resolve().parent
FROZEN = bool(getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"))
BUNDLE_ROOT = Path(getattr(sys, "_MEIPASS", SOURCE_ROOT))
WEB_ROOT = BUNDLE_ROOT / "web"

if FROZEN:
    DATA_ROOT = Path(os.environ.get("LOCALAPPDATA", Path.home())) / "LTE Monitor"
else:
    DATA_ROOT = SOURCE_ROOT

try:
    DATA_ROOT.mkdir(parents=True, exist_ok=True)
except OSError:
    DATA_ROOT = Path.home() / ".lte-monitor"
    DATA_ROOT.mkdir(parents=True, exist_ok=True)

SETTINGS_PATH = DATA_ROOT / "settings.json"

DEFAULT_SETTINGS: dict[str, Any] = {
    "router_url": "http://192.168.1.1",
    "interval_ms": 2500,
    "ping_timeout_ms": 1100,
    "history_limit": 360,
}

EXTERNAL_TARGETS = (
    {"id": "cloudflare", "label": "Cloudflare", "host": "1.1.1.1", "tcp_port": 53},
    {"id": "google", "label": "Google", "host": "8.8.8.8", "tcp_port": 53},
    {"id": "yandex", "label": "Яндекс", "host": "77.88.8.8", "tcp_port": 53},
)

NETWORK_TYPES = {
    0: "Нет сети",
    1: "GSM",
    2: "GPRS",
    3: "EDGE",
    4: "3G",
    5: "HSDPA",
    6: "HSUPA",
    7: "HSPA",
    9: "HSPA+",
    17: "HSPA+ 64QAM",
    18: "HSPA+ MIMO",
    19: "LTE",
    41: "UMTS",
    44: "HSPA",
    45: "HSPA+",
    46: "DC-HSPA+",
    64: "HSPA",
    65: "HSPA+",
    101: "LTE",
}

CONNECTION_STATES = {
    900: "Подключение",
    901: "Подключено",
    902: "Отключено",
    903: "Отключение",
    904: "Ошибка подключения",
}

EXECUTOR = ThreadPoolExecutor(max_workers=12, thread_name_prefix="lte-monitor")
NO_PROXY_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def clamp(value: int, low: int, high: int) -> int:
    return max(low, min(high, value))


def as_int(value: Any, default: int | None = None) -> int | None:
    try:
        if value is None or value == "":
            return default
        return int(float(str(value).replace(",", ".")))
    except (TypeError, ValueError):
        return default


def as_float(value: Any, default: float = 0.0) -> float:
    try:
        if value is None or value == "":
            return default
        return float(str(value).replace(",", "."))
    except (TypeError, ValueError):
        return default


def normalize_settings(candidate: dict[str, Any]) -> dict[str, Any]:
    router_url = str(candidate.get("router_url", DEFAULT_SETTINGS["router_url"])).strip()
    if not router_url:
        router_url = DEFAULT_SETTINGS["router_url"]
    if not router_url.startswith(("http://", "https://")):
        router_url = "http://" + router_url

    parsed = urllib.parse.urlsplit(router_url)
    if not parsed.hostname:
        raise ValueError("Некорректный адрес роутера")

    interval_ms = clamp(as_int(candidate.get("interval_ms"), 2500) or 2500, 1000, 15000)
    timeout_ms = clamp(as_int(candidate.get("ping_timeout_ms"), 1100) or 1100, 300, 5000)
    history_limit = clamp(as_int(candidate.get("history_limit"), 360) or 360, 60, 2000)

    return {
        "router_url": router_url.rstrip("/"),
        "interval_ms": interval_ms,
        "ping_timeout_ms": timeout_ms,
        "history_limit": history_limit,
    }


def load_settings() -> dict[str, Any]:
    try:
        saved = json.loads(SETTINGS_PATH.read_text(encoding="utf-8"))
        if isinstance(saved, dict):
            return normalize_settings({**DEFAULT_SETTINGS, **saved})
    except (OSError, ValueError, json.JSONDecodeError):
        pass
    return dict(DEFAULT_SETTINGS)


def save_settings(settings: dict[str, Any]) -> None:
    temporary = SETTINGS_PATH.with_suffix(".json.tmp")
    temporary.write_text(
        json.dumps(settings, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    os.replace(temporary, SETTINGS_PATH)


def parse_xml_response(payload: bytes | str) -> dict[str, str]:
    root = ET.fromstring(payload)
    if root.tag == "error":
        code = root.findtext("code", default="unknown")
        message = root.findtext("message", default="")
        raise RuntimeError(f"Huawei API: {code} {message}".strip())
    if root.tag != "response":
        raise RuntimeError(f"Неожиданный XML-ответ: {root.tag}")
    return {child.tag: (child.text or "").strip() for child in root}


def fetch_router_xml(router_url: str, endpoint: str, timeout_seconds: float = 3.0) -> dict[str, str]:
    url = f"{router_url.rstrip('/')}/{endpoint.lstrip('/')}"
    request = urllib.request.Request(
        url,
        headers={
            "Accept": "application/xml,text/xml,*/*",
            "User-Agent": f"LTE-Monitor/{APP_VERSION}",
            "X-Requested-With": "XMLHttpRequest",
            "Cache-Control": "no-cache",
        },
    )
    try:
        with NO_PROXY_OPENER.open(request, timeout=timeout_seconds) as response:
            return parse_xml_response(response.read())
    except urllib.error.HTTPError as error:
        raise RuntimeError(f"Роутер вернул HTTP {error.code}") from error
    except urllib.error.URLError as error:
        reason = getattr(error, "reason", error)
        raise RuntimeError(f"Роутер недоступен: {reason}") from error


def icmp_ping(host: str, timeout_ms: int) -> dict[str, Any]:
    system = platform.system().lower()
    if system == "windows":
        command = ["ping", "-n", "1", "-w", str(timeout_ms), host]
        process_timeout = timeout_ms / 1000 + 1.0
    else:
        timeout_seconds = max(1, int((timeout_ms + 999) / 1000))
        command = ["ping", "-c", "1", "-W", str(timeout_seconds), host]
        process_timeout = timeout_seconds + 1.0

    try:
        completed = subprocess.run(
            command,
            capture_output=True,
            text=True,
            errors="replace",
            timeout=process_timeout,
            check=False,
            creationflags=(getattr(subprocess, "CREATE_NO_WINDOW", 0) if system == "windows" else 0),
        )
    except FileNotFoundError:
        return {"ok": False, "ms": None, "status": "unavailable"}
    except subprocess.TimeoutExpired:
        return {"ok": False, "ms": None, "status": "timeout"}
    except OSError as error:
        return {"ok": False, "ms": None, "status": "error", "error": str(error)}

    output = f"{completed.stdout}\n{completed.stderr}"
    match = re.search(
        r"(?:time|время)\s*[=<]\s*([\d.,]+)\s*(?:ms|мс)",
        output,
        flags=re.IGNORECASE,
    )
    if match:
        milliseconds = float(match.group(1).replace(",", "."))
        return {"ok": True, "ms": max(1, round(milliseconds)), "status": "ok"}
    if completed.returncode == 0:
        return {"ok": True, "ms": None, "status": "ok"}
    return {"ok": False, "ms": None, "status": "loss"}


def tcp_ping(host: str, port: int, timeout_ms: int) -> dict[str, Any]:
    started = time.perf_counter()
    try:
        with socket.create_connection((host, port), timeout=timeout_ms / 1000):
            elapsed_ms = max(1, round((time.perf_counter() - started) * 1000))
            return {"ok": True, "ms": elapsed_ms, "status": "ok", "port": port}
    except socket.timeout:
        return {"ok": False, "ms": None, "status": "timeout", "port": port}
    except OSError as error:
        return {
            "ok": False,
            "ms": None,
            "status": "error",
            "port": port,
            "error": str(error),
        }


def successful_latency(check: dict[str, Any] | None) -> int | None:
    if check and check.get("ok") and check.get("ms") is not None:
        return as_int(check.get("ms"))
    return None


def build_assessment(
    *,
    router_ok: bool,
    connection_code: int | None,
    signal_icon: int | None,
    targets: list[dict[str, Any]],
) -> dict[str, Any]:
    router_target = next((target for target in targets if target["id"] == "router"), None)
    externals = [target for target in targets if target["id"] != "router"]
    router_icmp = successful_latency(router_target.get("icmp") if router_target else None)
    external_icmp_ok = [target for target in externals if target.get("icmp", {}).get("ok")]
    external_tcp_ok = [target for target in externals if target.get("tcp", {}).get("ok")]
    external_latencies = [
        latency
        for target in externals
        for latency in [successful_latency(target.get("tcp")) or successful_latency(target.get("icmp"))]
        if latency is not None
    ]

    notes: list[str] = []
    level = "good"
    title = "Соединение работает нормально"

    if not router_ok:
        return {
            "level": "bad",
            "title": "Роутер не отвечает",
            "notes": ["Проверьте Wi‑Fi и адрес роутера в настройках панели."],
        }

    if connection_code != 901:
        level = "bad"
        title = CONNECTION_STATES.get(connection_code or -1, "Мобильное соединение не готово")
        notes.append("LTE-сеанс не находится в состоянии «Подключено».")

    if router_icmp is not None and router_icmp > 15:
        level = "warn" if level != "bad" else level
        title = "Задержка внутри Wi‑Fi" if level != "bad" else title
        notes.append(f"До роутера {router_icmp} мс — для локального Wi‑Fi это много.")

    if externals and not external_icmp_ok and external_tcp_ok:
        level = "warn" if level != "bad" else level
        title = "ICMP ограничен, TCP работает" if level != "bad" else title
        notes.append("Оператор или LTE-очередь отбрасывает ping, но обычные соединения проходят.")
    elif externals and not external_tcp_ok and not external_icmp_ok:
        level = "bad"
        title = "Внешняя сеть не отвечает"
        notes.append("Роутер доступен, но все внешние ICMP и TCP-проверки завершились неудачно.")

    if signal_icon is not None and signal_icon <= 2:
        if level == "good":
            level = "warn"
            title = "Слабый LTE-сигнал"
        notes.append("Уровень 2/5 или ниже: попробуйте другое окно или направленную антенну.")
    elif signal_icon is not None and signal_icon >= 4:
        notes.append("Уровень LTE 4/5 или выше.")

    if external_latencies:
        average_latency = round(sum(external_latencies) / len(external_latencies))
        if average_latency > 140:
            if level == "good":
                level = "warn"
                title = "Высокая внешняя задержка"
            notes.append(f"Средняя TCP/ICMP-задержка около {average_latency} мс.")

    if not notes:
        notes.append("Wi‑Fi, LTE-сеанс и внешние TCP-проверки доступны.")

    return {"level": level, "title": title, "notes": notes}


class MonitorState:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self.settings = load_settings()
        self.history: deque[dict[str, Any]] = deque(maxlen=self.settings["history_limit"])

    def get_settings(self) -> dict[str, Any]:
        with self._lock:
            return dict(self.settings)

    def update_settings(self, candidate: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            new_settings = normalize_settings({**self.settings, **candidate})
            if new_settings["history_limit"] != self.settings["history_limit"]:
                self.history = deque(self.history, maxlen=new_settings["history_limit"])
            self.settings = new_settings
            save_settings(new_settings)
            return dict(new_settings)

    def append(self, snapshot: dict[str, Any]) -> None:
        with self._lock:
            self.history.append(snapshot)

    def get_history(self) -> list[dict[str, Any]]:
        with self._lock:
            return list(self.history)


STATE = MonitorState()


def collect_snapshot() -> dict[str, Any]:
    settings = STATE.get_settings()
    router_url = settings["router_url"]
    timeout_ms = settings["ping_timeout_ms"]
    parsed_router = urllib.parse.urlsplit(router_url)
    router_host = parsed_router.hostname or "192.168.1.1"
    router_port = parsed_router.port or (443 if parsed_router.scheme == "https" else 80)

    target_specs = [
        {"id": "router", "label": "Роутер", "host": router_host, "tcp_port": router_port},
        *[dict(target) for target in EXTERNAL_TARGETS],
    ]

    futures: dict[str, Any] = {
        "status": EXECUTOR.submit(fetch_router_xml, router_url, "/api/monitoring/status"),
        "traffic": EXECUTOR.submit(fetch_router_xml, router_url, "/api/monitoring/traffic-statistics"),
    }

    for target in target_specs:
        futures[f"icmp:{target['id']}"] = EXECUTOR.submit(icmp_ping, target["host"], timeout_ms)
        futures[f"tcp:{target['id']}"] = EXECUTOR.submit(
            tcp_ping,
            target["host"],
            target["tcp_port"],
            timeout_ms,
        )

    errors: list[str] = []
    status: dict[str, str] = {}
    traffic: dict[str, str] = {}

    try:
        status = futures["status"].result(timeout=4.0)
    except Exception as error:  # noqa: BLE001 - converted to user-facing diagnostic
        errors.append(str(error))

    try:
        traffic = futures["traffic"].result(timeout=4.0)
    except Exception as error:  # noqa: BLE001
        errors.append(str(error))

    targets: list[dict[str, Any]] = []
    for spec in target_specs:
        target = dict(spec)
        for check_type in ("icmp", "tcp"):
            try:
                target[check_type] = futures[f"{check_type}:{spec['id']}"].result(timeout=2.0)
            except Exception as error:  # noqa: BLE001
                target[check_type] = {
                    "ok": False,
                    "ms": None,
                    "status": "error",
                    "error": str(error),
                }
        targets.append(target)

    connection_code = as_int(status.get("ConnectionStatus"))
    network_code = as_int(status.get("CurrentNetworkType"))
    signal_icon = as_int(status.get("SignalIcon"))
    signal_strength = as_int(status.get("SignalStrength"))
    session_seconds = as_int(traffic.get("CurrentConnectTime"), 0) or 0

    download_mbps = round(as_float(traffic.get("CurrentDownloadRate")) * 8 / 1_000_000, 2)
    upload_mbps = round(as_float(traffic.get("CurrentUploadRate")) * 8 / 1_000_000, 2)
    current_download_bytes = as_int(traffic.get("CurrentDownload"), 0) or 0
    current_upload_bytes = as_int(traffic.get("CurrentUpload"), 0) or 0

    router_ok = bool(status)
    assessment = build_assessment(
        router_ok=router_ok,
        connection_code=connection_code,
        signal_icon=signal_icon,
        targets=targets,
    )

    snapshot: dict[str, Any] = {
        "timestamp": datetime.now().astimezone().isoformat(timespec="seconds"),
        "router_ok": router_ok,
        "connection_code": connection_code,
        "connection": CONNECTION_STATES.get(
            connection_code if connection_code is not None else -1,
            f"Код {connection_code}",
        ),
        "network_code": network_code,
        "network": NETWORK_TYPES.get(
            network_code if network_code is not None else -1,
            f"Тип {network_code}",
        ),
        "signal_icon": signal_icon,
        "signal_strength": signal_strength,
        "session_seconds": session_seconds,
        "download_mbps": download_mbps,
        "upload_mbps": upload_mbps,
        "download_bytes": current_download_bytes,
        "upload_bytes": current_upload_bytes,
        "wifi_users": as_int(status.get("CurrentWifiUser")),
        "wifi_users_max": as_int(status.get("TotalWifiUser")),
        "battery_status": as_int(status.get("BatteryStatus")),
        "battery_level": as_int(status.get("BatteryLevel")),
        "battery_percent": as_int(status.get("BatteryPercent")),
        "roaming": as_int(status.get("RoamingStatus"), 0) == 1,
        "targets": targets,
        "assessment": assessment,
        "errors": errors,
    }
    STATE.append(snapshot)
    return snapshot


def history_as_csv(history: list[dict[str, Any]]) -> bytes:
    stream = io.StringIO(newline="")
    fields = [
        "timestamp",
        "network",
        "connection",
        "signal_icon",
        "signal_strength_percent",
        "battery_percent",
        "battery_level",
        "battery_status",
        "download_mbps",
        "upload_mbps",
        "session_seconds",
        "router_icmp_ms",
        "cloudflare_icmp_ms",
        "cloudflare_tcp_ms",
        "google_icmp_ms",
        "google_tcp_ms",
        "yandex_icmp_ms",
        "yandex_tcp_ms",
        "assessment",
    ]
    writer = csv.DictWriter(stream, fieldnames=fields)
    writer.writeheader()
    for sample in history:
        target_map = {target["id"]: target for target in sample.get("targets", [])}

        def latency(target_id: str, kind: str) -> Any:
            return (target_map.get(target_id, {}).get(kind) or {}).get("ms", "")

        writer.writerow(
            {
                "timestamp": sample.get("timestamp", ""),
                "network": sample.get("network", ""),
                "connection": sample.get("connection", ""),
                "signal_icon": sample.get("signal_icon", ""),
                "signal_strength_percent": sample.get("signal_strength", ""),
                "battery_percent": sample.get("battery_percent", ""),
                "battery_level": sample.get("battery_level", ""),
                "battery_status": sample.get("battery_status", ""),
                "download_mbps": sample.get("download_mbps", ""),
                "upload_mbps": sample.get("upload_mbps", ""),
                "session_seconds": sample.get("session_seconds", ""),
                "router_icmp_ms": latency("router", "icmp"),
                "cloudflare_icmp_ms": latency("cloudflare", "icmp"),
                "cloudflare_tcp_ms": latency("cloudflare", "tcp"),
                "google_icmp_ms": latency("google", "icmp"),
                "google_tcp_ms": latency("google", "tcp"),
                "yandex_icmp_ms": latency("yandex", "icmp"),
                "yandex_tcp_ms": latency("yandex", "tcp"),
                "assessment": sample.get("assessment", {}).get("title", ""),
            }
        )
    return ("\ufeff" + stream.getvalue()).encode("utf-8")


class DashboardHandler(BaseHTTPRequestHandler):
    server_version = "LTE-Monitor"

    def log_message(self, fmt: str, *args: Any) -> None:
        if getattr(self.server, "verbose", False):
            super().log_message(fmt, *args)

    def send_bytes(
        self,
        payload: bytes,
        *,
        content_type: str,
        status: HTTPStatus = HTTPStatus.OK,
        headers: dict[str, str] | None = None,
    ) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; connect-src 'self'")
        if headers:
            for name, value in headers.items():
                self.send_header(name, value)
        self.end_headers()
        self.wfile.write(payload)

    def send_json(self, data: Any, status: HTTPStatus = HTTPStatus.OK) -> None:
        payload = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self.send_bytes(payload, content_type="application/json; charset=utf-8", status=status)

    def do_GET(self) -> None:  # noqa: N802 - BaseHTTPRequestHandler API
        parsed = urllib.parse.urlsplit(self.path)
        path = parsed.path

        if path == "/api/snapshot":
            try:
                self.send_json(collect_snapshot())
            except Exception as error:  # noqa: BLE001
                self.send_json({"error": str(error)}, HTTPStatus.INTERNAL_SERVER_ERROR)
            return
        if path == "/api/history":
            self.send_json({"history": STATE.get_history()})
            return
        if path == "/api/settings":
            self.send_json({"settings": STATE.get_settings(), "version": APP_VERSION})
            return
        if path == "/api/export.csv":
            filename = f"lte-monitor-{datetime.now():%Y%m%d-%H%M%S}.csv"
            self.send_bytes(
                history_as_csv(STATE.get_history()),
                content_type="text/csv; charset=utf-8",
                headers={"Content-Disposition": f'attachment; filename="{filename}"'},
            )
            return

        relative = "index.html" if path in ("", "/") else path.lstrip("/")
        candidate = (WEB_ROOT / relative).resolve()
        try:
            candidate.relative_to(WEB_ROOT.resolve())
        except ValueError:
            self.send_error(HTTPStatus.NOT_FOUND)
            return
        if not candidate.is_file():
            self.send_error(HTTPStatus.NOT_FOUND)
            return
        content_type, _ = mimetypes.guess_type(candidate.name)
        if candidate.suffix == ".js":
            content_type = "text/javascript"
        self.send_bytes(
            candidate.read_bytes(),
            content_type=f"{content_type or 'application/octet-stream'}; charset=utf-8",
        )

    def do_POST(self) -> None:  # noqa: N802
        parsed = urllib.parse.urlsplit(self.path)
        if parsed.path == "/api/shutdown":
            self.send_json({"ok": True})
            threading.Thread(target=self.server.shutdown, daemon=True).start()
            return
        if parsed.path != "/api/settings":
            self.send_error(HTTPStatus.NOT_FOUND)
            return
        try:
            content_length = int(self.headers.get("Content-Length", "0"))
            if content_length > 65_536:
                raise ValueError("Слишком большой запрос")
            payload = json.loads(self.rfile.read(content_length) or b"{}")
            if not isinstance(payload, dict):
                raise ValueError("Ожидался JSON-объект")
            settings = STATE.update_settings(payload)
            self.send_json({"settings": settings})
        except (ValueError, json.JSONDecodeError) as error:
            self.send_json({"error": str(error)}, HTTPStatus.BAD_REQUEST)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Локальная панель Huawei LTE")
    parser.add_argument("--host", default="127.0.0.1", help="Адрес локального сервера")
    parser.add_argument("--port", type=int, default=8765, help="Порт локального сервера")
    parser.add_argument("--no-browser", action="store_true", help="Не открывать браузер автоматически")
    parser.add_argument("--verbose", action="store_true", help="Показывать HTTP-запросы")
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    url = f"http://{args.host}:{args.port}/"

    try:
        server = ThreadingHTTPServer((args.host, args.port), DashboardHandler)
    except OSError as error:
        # A second launch should focus the already running dashboard instead of
        # creating a confusing traceback or another background process.
        if getattr(error, "winerror", None) == 10048 or error.errno in (48, 98, 10048):
            if not args.no_browser:
                webbrowser.open(url)
            return
        raise

    server.verbose = args.verbose  # type: ignore[attr-defined]

    if sys.stdout is not None:
        print(f"LTE Monitor {APP_VERSION}")
        print(f"Панель: {url}")
        print("Остановка: Ctrl+C")

    if not args.no_browser:
        threading.Timer(0.7, lambda: webbrowser.open(url)).start()

    try:
        server.serve_forever(poll_interval=0.25)
    except KeyboardInterrupt:
        if sys.stdout is not None:
            print("\nОстановка…")
    finally:
        server.server_close()
        EXECUTOR.shutdown(wait=False, cancel_futures=True)


if __name__ == "__main__":
    main()
