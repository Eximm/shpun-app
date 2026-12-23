"""Runs the real haproxy-apply and bridge.py on a copy in a temp directory.

haproxy, systemctl and install are stubbed (flock too where it is missing), so
no live service or /etc file is touched.
Run: python deploy/haproxy-bridge/test_bridge.py
"""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
SH = shutil.which("sh")
OLD = "global\nbackend a\n    server s 1.1.1.1:1\n"
SITE = "backend site\n    http-request return status 200 file /x/globe.webp if { path /globe.webp }  # глобус\n"


def sha(text):
    return hashlib.sha256(text.encode()).hexdigest()


@unittest.skipUnless(SH, "needs a POSIX sh")
class BridgeTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.d = Path(tmp.name)
        (self.d / "bin").mkdir()
        self.cfg = self.d / "haproxy.cfg"
        self.write(self.cfg, OLD)
        text = (HERE / "haproxy-apply").read_text(encoding="utf-8")
        for real, copy in (("/etc/haproxy/haproxy.cfg", self.cfg),
                           ("/etc/haproxy/backups", self.d / "backups"),
                           ("/run/lock/shpun-haproxy-apply.lock", self.d / "lock")):
            self.assertIn(real, text)
            text = text.replace(real, '"%s"' % copy.as_posix())
        self.helper = self.d / "haproxy-apply"
        self.write(self.helper, text)
        self.stub("haproxy", "exit 0")
        self.stub("systemctl", 'echo "$1" >> "%s"' % (self.d / "systemctl.log").as_posix())
        self.stub("install", 'dst=; for a; do src=$dst; dst=$a; done; cp "$src" "$dst"')
        if not shutil.which("flock"):
            self.stub("flock", "exit 0")

    def write(self, path, text):
        path.write_bytes(text.encode())

    def read(self):
        return self.cfg.read_bytes().decode()

    def stub(self, name, body):
        path = self.d / "bin" / name
        self.write(path, "#!/bin/sh\n%s\n" % body)
        path.chmod(0o755)

    def env(self):
        return {**os.environ, "PATH": str(self.d / "bin") + os.pathsep + os.environ["PATH"]}

    def apply(self, stdin):
        r = subprocess.run([SH, self.helper.as_posix(), "apply"], input=stdin.encode(),
                           capture_output=True, env=self.env(), timeout=60)
        self.assertEqual(r.returncode, 0, r.stderr)
        return r.stdout.decode()

    def reloaded(self):
        log = self.d / "systemctl.log"
        return log.exists() and "reload" in log.read_text()

    def test_applies_current_version_and_backs_it_up(self):
        out = self.apply("expect-sha256 %s\n%s" % (sha(OLD), OLD + SITE))
        self.assertTrue(out.startswith("APPLIED "), out)
        self.assertEqual(self.read(), OLD + SITE)
        self.assertEqual([b.read_bytes().decode() for b in (self.d / "backups").iterdir()], [OLD])
        self.assertTrue(self.reloaded())

    def test_stale_copy_is_refused(self):
        self.write(self.cfg, OLD + SITE)
        self.assertEqual(self.apply("expect-sha256 %s\n%s" % (sha(OLD), OLD)), "ERROR: config_changed\n")
        self.assertEqual(self.read(), OLD + SITE)
        self.assertFalse(self.reloaded())

    def test_file_without_hash_is_refused(self):
        for head in ("", "expect-sha256 \n", "expect-sha256 zz\n", "expect-sha256 %s x\n" % sha(OLD)):
            self.assertEqual(self.apply(head + OLD), "ERROR: base_hash_required\n")
        self.assertEqual(self.read(), OLD)
        self.assertFalse(self.reloaded())

    def test_edit_during_validation_is_kept(self):
        self.stub("haproxy", 'echo "# by hand" >> "%s"' % self.cfg.as_posix())
        self.assertEqual(self.apply("expect-sha256 %s\n%s" % (sha(OLD), OLD + SITE)), "ERROR: config_changed\n")
        self.assertEqual(self.read(), OLD + "# by hand\n")
        self.assertFalse(self.reloaded())

    def test_invalid_config_is_refused(self):
        self.stub("haproxy", "echo bad line; exit 1")
        self.assertIn("validation failed\nbad line", self.apply("expect-sha256 %s\nnope\n" % sha(OLD)))
        self.assertEqual(self.read(), OLD)
        self.assertFalse(self.reloaded())

    def test_failed_reload_rolls_back(self):
        self.stub("systemctl", "exit 1")
        self.assertIn("ERROR: reload failed", self.apply("expect-sha256 %s\n%s" % (sha(OLD), OLD + SITE)))
        self.assertEqual(self.read(), OLD)

    def bridge(self, **req):
        # `sudo -n HELPER <verb>` becomes `sh <copy of the helper> <verb>`.
        code = (HERE / "bridge.py").read_text(encoding="utf-8")
        self.assertEqual(code.count('["sudo","-n",HELPER,'), 2)
        path = self.d / "bridge.py"
        self.write(path, code.replace('["sudo","-n",HELPER,', "[%r,%r," % (SH, self.helper.as_posix())))
        r = subprocess.run([sys.executable, str(path)], input=json.dumps(req, ensure_ascii=False).encode(),
                           capture_output=True, env=self.env(), timeout=60)
        return json.loads(r.stdout)

    def test_bridge_round_trip_and_stale_hash(self):
        self.write(self.cfg, OLD + SITE)
        raw = self.bridge(action="get-config")["raw"]
        self.assertEqual(raw, OLD + SITE)
        new = raw.replace("1.1.1.1", "2.2.2.2")
        self.assertIn("APPLIED", self.bridge(action="apply-config", config=new, baseHash=sha(raw))["raw"])
        self.assertEqual(self.read(), new)
        self.assertEqual(self.bridge(action="apply-config", config=OLD, baseHash=sha(raw))["raw"], "ERROR: config_changed\n")
        self.assertEqual(self.bridge(action="apply-config", config=OLD), {"ok": False, "error": "base_hash_required"})
        self.assertEqual(self.read(), new)


if __name__ == "__main__":
    unittest.main()
