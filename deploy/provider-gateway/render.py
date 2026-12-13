"""Generate a private, fixed-destination TLS passthrough for Publikator.

No credentials or application configuration are read by this tool.
"""
import argparse
import ipaddress
import json
from pathlib import Path
import re
import socket

PROVIDERS = {
    "polza": ("polza.ai",),
    "openai": ("api.openai.com",),
    "deepseek": ("api.deepseek.com",),
    "telegram": ("api.telegram.org",),
    "vk": ("api.vk.com", "oauth.vk.com"),
    "max": ("platform-api2.max.ru", "iu.oneme.ru", "omub.okcdn.ru"),
    "sheets": ("oauth2.googleapis.com", "sheets.googleapis.com"),
    "drive": ("oauth2.googleapis.com", "www.googleapis.com"),
}
PRIVATE = tuple(map(ipaddress.ip_network, ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")))
SPECIAL = tuple(map(ipaddress.ip_network, (
    "0.0.0.0/8", "100.64.0.0/10", "192.0.0.0/24", "192.88.99.0/24",
    "198.18.0.0/15", "224.0.0.0/4", "240.0.0.0/4"
)))


def ipv4(host):
    return [x[4][0] for x in socket.getaddrinfo(host, 443, socket.AF_INET, socket.SOCK_STREAM)]


def pin(host, resolve):
    addresses = [ipaddress.IPv4Address(x) for x in resolve(host)]
    if not addresses or any(not ip.is_global or any(ip in net for net in SPECIAL) for ip in addresses):
        raise ValueError(f"No safe public IPv4 for {host}")
    return str(addresses[0])


def public_web(conf):
    """Opt into public HTTPS on the existing listener, retaining every pinned route."""
    if any(conf.count(token) != 1 for token in ("stream {", "proxy_pass $target;",
                                                "ssl_preread on;", 'default "";', "deny all;")):
        raise ValueError("Unexpected gateway configuration")
    hook = Path(__file__).with_name("public-web.conf").read_text(encoding="utf-8")
    return conf.replace("stream {", "stream {\n    lua_add_variable $web_destination;").replace(
        "        proxy_pass $target;", hook + "        proxy_pass $web_destination;")


def generate(network, subnet, client, listener, image, providers, resolve=ipv4, outbound_subnet=None, enable_public_web=False):
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}", network):
        raise ValueError("Invalid network name")
    if not re.fullmatch(r"sha256:[a-f0-9]{64}", image):
        raise ValueError("Use the full local OpenResty image ID")
    lan = ipaddress.IPv4Network(subnet)
    if lan.prefixlen > 29 or not any(lan.subnet_of(net) for net in PRIVATE):
        raise ValueError("Use a private IPv4 subnet")
    for address in (client, listener):
        ip = ipaddress.IPv4Address(address)
        if ip not in lan or ip in (lan.network_address, lan.broadcast_address):
            raise ValueError("Expected a host on the runtime subnet")
    if client == listener or not providers or set(providers) - PROVIDERS.keys():
        raise ValueError("Invalid peers or providers")
    outbound = {}
    if outbound_subnet:
        uplink = ipaddress.IPv4Network(outbound_subnet)
        if uplink.prefixlen > 29 or lan.overlaps(uplink) or not any(uplink.subnet_of(net) for net in PRIVATE):
            raise ValueError("Use a distinct private uplink subnet")
        outbound = {"ipam": {"config": [{"subnet": str(uplink)}]}}
    hosts = sorted({h for provider in providers for h in PROVIDERS[provider]})
    routes = "\n".join(f"        {h} {pin(h,resolve)}:443;" for h in hosts)
    conf = f"""worker_processes 1;
pid /tmp/nginx.pid;
error_log stderr crit;
events {{ worker_connections 512; }}
stream {{
    map $ssl_preread_server_name $target {{
        default "";
{routes}
    }}
    server {{
        listen {listener}:443;
        allow {client};
        deny all;
        ssl_preread on;
        preread_timeout 5s;
        proxy_connect_timeout 10s;
        proxy_timeout 150s;
        proxy_next_upstream off;
        proxy_pass $target;
    }}
}}
"""
    compose = {"services": {"gateway": {
        "image": image, "pull_policy": "never", "restart": "unless-stopped",
        "user": "65534:65534", "read_only": True, "cap_drop": ["ALL"],
        "security_opt": ["no-new-privileges:true"], "pids_limit": 24, "mem_limit": "64m",
        "sysctls": {"net.ipv4.ip_unprivileged_port_start": "443"},
        "tmpfs": ["/tmp:rw,noexec,nosuid,nodev,size=8m,mode=1777"],
        "entrypoint": ["/usr/local/openresty/nginx/sbin/nginx"],
        "command": ["-e", "stderr", "-p", "/tmp/", "-c", "/etc/publikator-stream.conf", "-g", "daemon off;"],
        "volumes": ["./stream.conf:/etc/publikator-stream.conf:ro"],
        "networks": {"runtime": {"ipv4_address": listener, "aliases": hosts}, "outbound": {}}
    }}, "networks": {"runtime": {"external": True, "name": network}, "outbound": outbound}}
    return (public_web(conf) if enable_public_web else conf), compose


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("network", "subnet", "client", "listener", "image", "output"):
        parser.add_argument("--" + name, required=True)
    parser.add_argument("--outbound-subnet", help="Unused private CIDR when Docker address pools are exhausted")
    parser.add_argument("--enable-public-web", action="store_true", help="Allow public HTTPS by SNI only on the private listener")
    parser.add_argument("--providers", nargs="+", required=True, choices=PROVIDERS)
    args = vars(parser.parse_args())
    out = Path(args.pop("output"))
    conf, compose = generate(**args)
    out.mkdir(mode=0o700, exist_ok=False)
    for name, data in (("stream.conf", conf), ("compose.json", json.dumps(compose, indent=2))):
        target = out / name
        target.write_text(data + "\n", encoding="utf-8")
        target.chmod(0o644)
