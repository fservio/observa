import contextlib
import datetime as dt
import os
from pathlib import Path
import runpy
import socket
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

import capture


class NetworkPolicy(unittest.TestCase):
    def test_absolute_deadline_and_certificate_hostname(self):
        connector = socket.create_connection
        for host, slow, expected in [("radio.test", False, 200), ("radio.test", True, None),
                                      ("different.test", False, None)]:
            with self.subTest(host=host, slow=slow), tempfile.TemporaryDirectory() as scratch:
                cert, key = Path(scratch)/"cert.pem", Path(scratch)/"key.pem"
                subprocess.run(["openssl","req","-x509","-newkey","rsa:2048","-nodes","-days","1",
                                "-subj","/CN=radio.test","-addext","subjectAltName=DNS:radio.test",
                                "-keyout",str(key),"-out",str(cert)],check=True,capture_output=True)
                server = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
                server.load_cert_chain(cert,key)
                client = ssl.create_default_context(cafile=str(cert))
                with socket.socket() as listener:
                    listener.bind(("127.0.0.1",0))
                    port=listener.getsockname()[1]
                    listener.listen()
                    listener.settimeout(2)
                    def respond():
                        with contextlib.suppress(OSError):
                            raw,_=listener.accept()
                            with raw,server.wrap_socket(raw,server_side=True) as conn:
                                conn.recv(4096)
                                if slow:
                                    for byte in b"HTTP/1.1 200 OK":
                                        conn.send(bytes([byte]))
                                        time.sleep(.08)
                                else:
                                    conn.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok")
                    worker=threading.Thread(target=respond,daemon=True)
                    worker.start()
                    # Test transport only uses localhost and a test CA. Production still rejects loopback.
                    with patch("capture.allowed_destinations",return_value={host:["127.0.0.1"]}), \
                         patch("capture.deadline_resolve",return_value=["127.0.0.1"]), \
                         patch("capture.ssl.create_default_context",return_value=client), \
                         patch("capture.socket.create_connection",side_effect=lambda addr,t:connector((addr[0],port),t)):
                        start=time.monotonic()
                        if expected:
                            with capture.request("https://"+host+"/test",timeout=.35) as response:
                                self.assertEqual(response.status,expected)
                                self.assertEqual(response.read(),b"ok")
                        else:
                            with self.assertRaises((OSError, ValueError, capture.http.client.HTTPException)):
                                with capture.request("https://"+host+"/test",timeout=.35):
                                    self.fail("TLS or deadline permitted unexpected content")
                        self.assertLess(time.monotonic()-start,.8)
                    worker.join(timeout=2)

    def test_linux_decoder_denies_socket_syscall(self):
        wrapper=Path(capture.__file__).with_name("decode_sandbox.py")
        code="import os,socket,runpy,sys; " \
             "os.execv=lambda *_: socket.socket(); runpy.run_path(sys.argv[1])"
        command=subprocess.run([sys.executable,"-c",code,str(wrapper)],capture_output=True)
        self.assertNotEqual(command.returncode,0)
        self.assertIn(b"PermissionError",command.stderr)
        self.assertIn(b"Operation not permitted",command.stderr)

    def test_retention_survives_outbox_reopen(self):
        with tempfile.TemporaryDirectory() as scratch:
            path=Path(scratch)/"outbox.sqlite"
            store=capture.Outbox(path,8_000_000)
            audio=capture.canonical(b"\x00\x00"*240000)
            past=capture.iso(dt.datetime.now(capture.UTC)-dt.timedelta(days=3))
            meta={"recordingId":"a"*32,"receivedAt":past,"audioHash":capture.digest(audio)}
            store.add(meta,audio)
            store.expire()
            reopened=capture.Outbox(path,8_000_000)
            self.assertEqual(reopened.status()["pending"],0)
            self.assertEqual(reopened.status()["discarded"],1)
            self.assertGreater(reopened.status()["physical_files_bytes"],0)
