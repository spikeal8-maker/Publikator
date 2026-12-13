"""Offline checks for the deployment generator. No providers contacted."""
import runpy
from pathlib import Path
import unittest

generate = runpy.run_path(str(Path(__file__).resolve().parents[1] / "deploy/provider-gateway/render.py"))["generate"]


def render(**overrides):
    args = dict(network="example_runtime", subnet="172.24.0.0/28", client="172.24.0.2",
                listener="172.24.0.3", image="sha256:" + "a"*64, providers=["vk","max"],
                resolve=lambda host: ["93.184.216.34"])
    return generate(**{**args, **overrides})


class PrivateGateway(unittest.TestCase):
    def test_isolation(self):
        conf, compose = render()
        server = compose["services"]["gateway"]
        aliases = server["networks"]["runtime"]["aliases"]
        self.assertEqual(aliases, sorted(["api.vk.com","oauth.vk.com","platform-api2.max.ru","iu.oneme.ru","omub.okcdn.ru"]))
        self.assertEqual(conf.count(":443;"), len(aliases)+1)
        for host in aliases:
            self.assertIn(f"{host} 93.184.216.34:443;", conf)
        for expected in ('default "";', "listen 172.24.0.3:443;", "allow 172.24.0.2;", "deny all;",
                         "ssl_preread on;", "proxy_next_upstream off;", "proxy_pass $target;"):
            self.assertIn(expected,conf)
        for forbidden in ("resolver ", "ssl_certificate", "googleapis", "telegram", "access_log", "*"):
            self.assertNotIn(forbidden,conf)
        self.assertNotIn("ports",server)
        self.assertNotIn("environment",server)
        self.assertTrue(server["read_only"])
        self.assertEqual(server["cap_drop"],["ALL"])
        self.assertEqual(server["user"],"65534:65534")

    def test_optional_private_uplink(self):
        _, cfg = render(outbound_subnet="10.24.0.0/29")
        self.assertEqual(cfg["networks"]["outbound"]["ipam"]["config"], [{"subnet":"10.24.0.0/29"}])
        self.assertEqual(render()[1]["networks"]["outbound"], {})
        for bad in ("172.24.0.0/16","10.24.0.0/31","8.8.8.0/24"):
            with self.assertRaises(ValueError):
                render(outbound_subnet=bad)

    def test_explicit_groups_only(self):
        _, cfg = render(providers=["sheets","telegram"])
        self.assertEqual(cfg["services"]["gateway"]["networks"]["runtime"]["aliases"],
                         ["api.telegram.org","oauth2.googleapis.com","sheets.googleapis.com"])

    def test_public_web_explicit_only(self):
        old, project = render()
        web, updated = render(enable_public_web=True)
        self.assertNotIn("preread_by_lua", old)
        self.assertEqual(project, updated)
        for line in old.splitlines():
            if "proxy_pass" not in line:
                self.assertIn(line,web)
        for token in ["lua_add_variable $web_destination;", "127.0.0.11", "if not public(row.address)",
                      "if not name_ok(name)", 'selected..":443"', "proxy_pass $web_destination;"]:
            self.assertIn(token, web)
        self.assertNotIn("proxy_pass $target;",web)
        self.assertEqual(web.count("listen "),1)

    def test_cloud_opt_in(self):
        for provider, host in (("polza","polza.ai"),("openai","api.openai.com"),("deepseek","api.deepseek.com")):
            conf, compose = render(providers=[provider])
            self.assertEqual(compose["services"]["gateway"]["networks"]["runtime"]["aliases"], [host])
            self.assertIn(host, conf)
            with self.assertRaises(ValueError):
                render(providers=[provider],resolve=lambda _: ["192.168.10.5"])

    def test_fail_closed(self):
        for invalid in ("127.0.0.1","169.254.169.254","10.0.0.2","100.65.1.1","198.18.0.1",
                        "192.0.2.1","224.2.2.2","::1","0.0.0.0","255.255.255.255"):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                render(resolve=lambda host: ["93.184.216.34",invalid])
        for bad in (dict(client="172.24.0.3"),dict(client="172.24.1.1"),dict(listener="0.0.0.0"),
                    dict(image="latest"),dict(network="bad;"),dict(providers=[]),
                    dict(providers=["*.vk.com"]),dict(resolve=lambda host: [])):
            with self.assertRaises(ValueError):
                render(**bad)


if __name__ == "__main__":
    unittest.main()
