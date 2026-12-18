# Controller nodes

## Start with one controller

Enter your own controller URL at installation or set `server_url` in the
Agent configuration. This works without a list of alternative origins.
The public Agent ships with `TRUSTED_ORIGINS = ()`. With this empty tuple,
`--select-controller-node` exits with status 2 without making a request,
and transport failures leave the selected URL unchanged.

## Manual changes

The controller administrator configures 2–10 trusted HTTPS origins for the same
backend, then selects one online agent and a destination. Each origin must
serve the Agent API directly over port 443, with a certificate trusted by the
device. Manual changes keep the existing configuration and enrollment.

Agent 0.8.66 supports changes between DNS names. With controller 0.8.72
and Agent 0.8.67 or later, a public IPv4 address in dotted decimal form can
also be the current or destination node. The Agent advertises both
`controller_node.switch.v1` and `controller_node.ipv4.v1` for these changes.
The IP endpoint must serve a certificate whose IP address subject alternative
name matches that address, including when the client sends no server name.
Configure certificate renewal on the endpoint before putting it into service.

The Agent verifies a one-time challenge anonymously on the destination. Only
the following authenticated heartbeat can confirm the move. The old origin
stays active until the matching acknowledgment is received and the local
record is committed. On failure or interrupted confirmation, the Agent
reports failure at the previous origin and continues there. Starting in 0.8.69,
transport outages can trigger the independent failover described below.
Older controllers simply omit the offer.

The private, authenticated record sits beside the configured identity file.
For `state.json` its name is `.state.json.controller-node`. It is bound to the
configured origin and the enrolled credentials. A different device, rotated
credential or changed bootstrap origin cannot reuse the override. Keep the
identity file and its permissions intact. A controller switch does not move
an agent between independent installations or databases.

## Check latency once

Agent 0.8.68 advertises `controller_node.latency.v1`. An administrator
requests one check for an online device from the controller. At its next
accepted heartbeat, that device receives one request ID and the controller's
configured list of 2–10 HTTPS origins. No timer, UI refresh or login starts a
check. No change to the selected node, enrollment or saved settings is needed.

Each origin gets a single anonymous `GET /api/health` in a separate session
with certificate verification, redirects disabled and a four-second limit.
The displayed milliseconds include DNS, connection setup, TLS and reading
the health response. A timeout, invalid health document, connection failure,
HTTP error or certificate error is reported separately for each origin.
The next authenticated heartbeat returns the completed batch. A lost
acknowledgment only retries reporting those results. The controller request
expires after 90 seconds.

## Initial selection and outage recovery (0.8.69)

Before building a private distribution, set `TRUSTED_ORIGINS` in
`agent/bootstrap_origins.py` to a tuple of 1–10 unique HTTPS origins
for the same controller. Use lowercase hostnames or public IPv4 addresses
with no path, port or trailing slash. Automatic failover needs at least
two entries. Keep deployment-specific settings out of public commits.

In automatic mode, a fresh installation calls `--select-controller-node`.
Only the trusted list supplies probe targets. The Agent checks all listed
origins in parallel, once each, within six seconds. Equal millisecond
readings use list order. The chosen URL is saved before enrollment. Keep it
on retries. Giving an explicit URL bypasses automatic selection.

For a registered identity with a trusted bootstrap and active origin, a
connection error, timeout, TLS failure or HTTP 502/503/504 schedules the next
ordinary heartbeat at the next listed origin. One request is sent per cycle,
with normal certificate checks. The Agent does not repeat the speed test
or enrollment. Authentication failures, rate limits and explicit application
rejections do not trigger failover. A valid fresh heartbeat commits the
route via the signed record described above. If all nodes fail, subsequent
heartbeats keep cycling and the saved route stays intact. A failed manual
switch first returns to the previous node. A healthy node stays selected
until a manual switch or another outage.
