# Private TLS routes for Publikator

Opt-in deployment profile for #303. Use an existing local OpenResty image with the stream and ssl_preread modules. No application rebuild, host port, TLS key or provider token is needed. The service is a separate instance and does not change the main OpenResty configuration.

1. Inspect the intended Compose network. Require an internal bridge with the single Publikator client, a fixed client IPv4 and a free listener IPv4 distinct from the bridge gateway. Record the current image and preserve a verified application backup. Check that no deliveries, retries or READY schedules can fire during setup.
2. Select exact provider sets. Before enabling sheets, pause automatic apply, automatic READY and writeback, then confirm saved settings. The gateway only restricts destinations, not API methods. Do not select drive unless it is required. Do not combine with the MAX CONNECT dispatcher for the same service.
3. Run the renderer with the network name, subnet, client and listener addresses, local image ID, a new output directory and explicit providers. Example using shell variables set by the operator:

```sh
python3 deploy/provider-gateway/render.py --network "$NET" --subnet "$SUBNET" \
  --client "$CLIENT" --listener "$LISTENER" --image "$IMAGE_ID" \
  --output "$OUT" --providers telegram vk max
docker compose -p publikator-provider -f "$OUT/compose.json" config -q
docker compose -p publikator-provider -f "$OUT/compose.json" up -d
```

If Docker has exhausted its default pools, verify an unused private subnet against existing networks and routes, then add `--outbound-subnet "$FREE_SUBNET"` to the render command. Use a distinct subnet at least as large as a /29. The application must stay off this outbound network.

4. Rehearse on an isolated internal network first. Check known provider TLS with the application's own trust settings, refused unknown SNI, refusal of a second client, unchanged direct routing and a blocked unrelated destination. Verify the same policy after deployment. Use the existing credential inspector without publishing. For Sheets first review the read-only preview. Verify each requested action separately before enabling automation.
5. Roll back with `docker compose -p publikator-provider -f "$OUT/compose.json" down`. The external runtime bridge and application data stay intact. Restore earlier source settings only when appropriate.

DNS is resolved at render time. All answers must be public IPv4. Re-render into a fresh directory and re-test if the provider rotates addresses. Docker aliases direct only the selected names to the internal listener. SNI maps to a fixed address and port, never a client-provided destination. The TLS endpoint is still the provider and the original client validates the certificate. No HTTP headers are logged. This is not an HTTP authorization layer and does not grant publishing rights or support arbitrary upload hosts. VK media destinations require separate validation once a legitimate user grant is available.

Run `python3 scripts/provider-gateway-test.py` for offline regression. Production credentials, private deployment addresses and generated files stay off GitHub.
