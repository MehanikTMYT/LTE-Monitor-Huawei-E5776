from __future__ import annotations

import subprocess
import re
import unittest
from unittest.mock import patch

import app


STATUS_XML = b"""<?xml version="1.0" encoding="UTF-8"?>
<response>
  <ConnectionStatus>901</ConnectionStatus>
  <SignalStrength>50</SignalStrength>
  <SignalIcon>3</SignalIcon>
  <CurrentNetworkType>19</CurrentNetworkType>
  <RoamingStatus>0</RoamingStatus>
  <BatteryStatus>0</BatteryStatus>
  <BatteryLevel>4</BatteryLevel>
  <BatteryPercent>100</BatteryPercent>
  <CurrentWifiUser>2</CurrentWifiUser>
  <TotalWifiUser>10</TotalWifiUser>
</response>"""

TRAFFIC = {
    "CurrentConnectTime": "707",
    "CurrentUpload": "114135370",
    "CurrentDownload": "250731229",
    "CurrentDownloadRate": "955833",
    "CurrentUploadRate": "30275",
}


class MonitorTests(unittest.TestCase):
    def test_layout_editor_covers_all_dashboard_widgets(self) -> None:
        html = (app.WEB_ROOT / "index.html").read_text(encoding="utf-8")
        layout_ids = re.findall(r'data-layout-id="([^"]+)"', html)
        self.assertEqual(len(layout_ids), 11)
        self.assertEqual(len(set(layout_ids)), len(layout_ids))
        self.assertIn('id="layoutButton"', html)
        script = (app.WEB_ROOT / "app.js").read_text(encoding="utf-8")
        styles = (app.WEB_ROOT / "styles.css").read_text(encoding="utf-8")
        self.assertIn("scheduleMasonryLayout", script)
        self.assertIn("grid-auto-flow: dense", styles)
        self.assertIn("detachTarget", script)
        self.assertIn("attachTarget", script)
        self.assertIn("mergeTargetGroups", script)
        self.assertIn("groupDashboardWidgets", script)
        self.assertIn("moveWidgetWithinDashboardGroup", script)
        self.assertIn("commitDashboardGroupRename", script)
        self.assertIn("WIDGET_GROUP_STORAGE_KEY", script)
        self.assertIn("dashboard-widget-group", styles)
        self.assertIn("dashboard-group-row", styles)
        self.assertIn("widget-drop-above", styles)
        self.assertIn("route-size-4", styles)
        self.assertIn("--target-columns", styles)
        self.assertIn("TARGET_LAYOUT_STORAGE_KEY", script)

    def test_bilingual_readmes_link_to_each_other(self) -> None:
        root = app.SOURCE_ROOT
        english = (root / "README.md").read_text(encoding="utf-8")
        russian = (root / "README.ru.md").read_text(encoding="utf-8")
        self.assertIn("[Русский](README.ru.md)", english)
        self.assertIn("[English](README.md)", russian)
        self.assertIn(app.APP_VERSION, english)
        self.assertIn(app.APP_VERSION, russian)

    def test_parse_old_huawei_status(self) -> None:
        parsed = app.parse_xml_response(STATUS_XML)
        self.assertEqual(parsed["ConnectionStatus"], "901")
        self.assertEqual(parsed["SignalIcon"], "3")
        self.assertEqual(parsed["CurrentNetworkType"], "19")

    def test_parse_api_error(self) -> None:
        with self.assertRaisesRegex(RuntimeError, "100002"):
            app.parse_xml_response(b"<error><code>100002</code></error>")

    @patch("app.platform.system", return_value="Windows")
    @patch("app.subprocess.run")
    def test_russian_windows_ping_parser(self, run_mock, _system_mock) -> None:
        run_mock.return_value = subprocess.CompletedProcess(
            args=[],
            returncode=0,
            stdout="Ответ от 1.1.1.1: число байт=32 время=47мс TTL=56",
            stderr="",
        )
        result = app.icmp_ping("1.1.1.1", 900)
        self.assertTrue(result["ok"])
        self.assertEqual(result["ms"], 47)

    def test_assessment_detects_icmp_filtering(self) -> None:
        targets = [
            {
                "id": "router",
                "icmp": {"ok": True, "ms": 2},
                "tcp": {"ok": True, "ms": 1},
            },
            {
                "id": "cloudflare",
                "icmp": {"ok": False, "ms": None},
                "tcp": {"ok": True, "ms": 48},
            },
        ]
        result = app.build_assessment(
            router_ok=True,
            connection_code=901,
            signal_icon=3,
            targets=targets,
        )
        self.assertEqual(result["level"], "warn")
        self.assertIn("ICMP", result["title"])

    @patch("app.tcp_ping", return_value={"ok": True, "ms": 41, "status": "ok", "port": 53})
    @patch("app.icmp_ping", return_value={"ok": True, "ms": 38, "status": "ok"})
    @patch("app.fetch_router_xml")
    def test_collect_snapshot(self, fetch_mock, _icmp_mock, _tcp_mock) -> None:
        status = app.parse_xml_response(STATUS_XML)
        fetch_mock.side_effect = lambda _url, endpoint: status if endpoint.endswith("/status") else TRAFFIC
        snapshot = app.collect_snapshot()
        self.assertTrue(snapshot["router_ok"])
        self.assertEqual(snapshot["network"], "LTE")
        self.assertEqual(snapshot["signal_icon"], 3)
        self.assertEqual(snapshot["battery_status"], 0)
        self.assertEqual(snapshot["battery_level"], 4)
        self.assertEqual(snapshot["battery_percent"], 100)
        self.assertAlmostEqual(snapshot["download_mbps"], 7.65, places=2)
        self.assertEqual(len(snapshot["targets"]), 4)


if __name__ == "__main__":
    unittest.main()
